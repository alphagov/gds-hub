# Phase 16, parts b and c: content sync

**Date:** 2026-12-18
**Status:** code written, checks to run on the host. In the sandbox `npm run lint` and `npm run typecheck` pass. Vitest can't start here (no Linux `rolldown` binding), so the new unit tests were run through a `node:test` shim instead: 75 pass, including the route and S3 store tests. The integration test (`test/integration/content-sync.test.ts`), the rest of `npm test`, `npm run test:e2e`, the migration and Terraform could not run (no database, no Terraform), so the developer runs them on the host.

## Done when (part c)

- Unit tests cover the validator, planner and token check: written and run through the shim. Link rewriting: not built (see Images).
- Integration tests: written, not yet run. They cover one audit row for each real change and none for an unchanged file, moves writing redirects, a reset leaving other data alone, a failure writing nothing, a replayed `jti`, an older run, production refusing `reset`, and a manifest that breaks its schema.
- A synthetic manifest applied twice changes nothing the second time: in the integration test.
- Lint and typecheck green; test and test:e2e to run on the host.
- Not built: images, CloudFront invalidation and the Lambda's code. See Blockers.

## What was built

- **Part b, this repository:**
  - The regional WAF allows `POST /internal/content-sync` only with the sync header, and blocks every other `/internal` path before the CloudFront rule.
  - CloudFront blocks `/internal/*`, and has a `/content-assets/*` behaviour on the private assets bucket with its own headers policy.
  - Development reads the header secret and the assets bucket domain from `gds-hub-infra`. `local.content_sync = false` keeps the allow rule and the behaviour off. All new AWS resources are in `gds-hub-infra`.
- **Part c:**
  - `POST /internal/content-sync`:
    - It reads a `Bearer` token from `Authorization` and never reads the body. Every response is `Cache-Control: no-store`.
    - Responses: 401 for any token refusal, the same for all; 202 with the run ID; 409 for a used token; 422 with the reason for a refused manifest; 503 with `Retry-After` when S3 can't be read.
    - It is rate limited with `express-rate-limit`: 30 requests a minute for each client address, counted in memory on each instance. Over the limit it answers 429 with `Retry-After`, before the token is checked.
    - It is only mounted when every `CONTENT_SYNC_*` setting is given; otherwise it is page not found.
  - **Token check:** ES256 through `node:crypto` only, with a fixed `kid`, `iss` and `aud`, at most five minutes' lifetime, a 30-second clock allowance, and the manifest key and SHA-256 in the claims.
  - **Service:**
    - It reads and checks the manifest against the signed hash, and records the `jti` and the run in one transaction, so a token is used up only once a run is recorded.
    - It processes in the background, one run at a time under an advisory lock, with at most one run waiting. A run left `running` is marked failed on the next pass.
    - All changes are written in one transaction through `repos.pages` and `repos.redirects` as `system:content_sync`.
  - **Planner:**
    - It creates, updates, moves (by matching hash or `redirect_from`) and removes pages.
    - It only removes pages the last successful run applied, with a removal limit on `apply` and on production.
    - A reset downloads every file, so it also puts back pages changed in the database.
    - Redirects from a live page's address, or to a removed page, are deleted, so redirects can't loop.
  - Migration `0009` (additive): `content_sync_runs` and `content_sync_seen_jtis`.

## Key files

- `src/routes/content-sync.ts`, `src/services/content-sync/content-sync-service.ts`
- `src/content-sync/` (manifest, front matter, token, planner, object store, S3 store)
- `src/repositories/content-sync-repository.ts`, `src/db/schema/content-sync.ts`, `drizzle/0009_content_sync.sql`
- `src/config.ts` (`CONTENT_SYNC_*`), `src/app.ts`, `src/server.ts`
- `infrastructure/terraform/modules/edge`, `modules/cdn`, `environments/development`
- Tests: `test/unit/content-sync/`, `test/unit/content-sync-routes.test.ts`, `test/unit/config.test.ts`, `test/integration/content-sync.test.ts`

## Decisions

- **Retries:** the `jti` is recorded in the same transaction as the run. A failed S3 read records nothing, so the Lambda can retry with the same token.
- **Same-second uploads:** S3's upload time orders runs, and an equal time is refused as not newer. Uploads happen a few times a month, so this was accepted.
- **First sync:** it runs against a development database with synthetic seed data and writes every page (about 1,000), so the sync doesn't try to keep database values the front matter leaves out.
- **Production never accepts `reset`,** in code, whatever the settings say. Allowed modes come from `CONTENT_SYNC_ENVIRONMENT`, not a separate setting.
- **Page bytes:** the pages in one manifest may add up to 64 MiB at most, far below the 512 MiB total, because a run holds them in memory on a task that also serves readers.
- **Images were left out:** rewriting links to `/content-assets/` before files can be copied would break images, and restricting `markdown.ts` now could break migrated `https` images. Image references in synced pages are left as they are.
- **Redirects:** the sync can create, repoint and remove any redirect, including migrated ones, through `redirect_from`, moves and removals. Each change is audited as `system:content_sync`. Production only syncs reviewed merges to `main`.
- **The Lambda's code will live in this repository** (`src/lambda/content-sync/`), because it shares the manifest schema and token claims. Its AWS resources are in `gds-hub-infra`.

## New environment variables

All or none. Partial settings stop the app starting.

| Variable                   | What                                           |
| -------------------------- | ---------------------------------------------- |
| `CONTENT_SYNC_ENVIRONMENT` | `development` or `production`                  |
| `CONTENT_SYNC_BUCKET`      | The upload bucket's name, from `gds-hub-infra` |
| `CONTENT_SYNC_PUBLIC_KEY`  | The KMS signing key's public key, PEM          |
| `CONTENT_SYNC_KEY_ID`      | The key ID the Lambda puts in the token header |
| `CONTENT_SYNC_ISSUER`      | The token's `iss`                              |
| `CONTENT_SYNC_AUDIENCE`    | The token's `aud`                              |

The task role needs `s3:GetObject` on the upload bucket (in `gds-hub-infra`).

## Steps to run on the host

```sh
docker compose up -d db
npm run lint && npm run typecheck
npm run db:migrate
npm test
npm run db:seed && npm run test:e2e
npm run check:no-aws-identifiers && npm run check:no-migration-data
cd infrastructure/terraform && terraform fmt -check -recursive
cd environments/development && terraform validate && terraform plan
```

With `content_sync = false`, the plan should show only the two `block-internal` rules, the regional `from-cloudfront` rule moving from priority 1 to 3, and the new sensitive output.

## Blockers and missing packages

- `@aws-sdk/client-kms`: needed for the Lambda's code.
- `@aws-sdk/client-cloudfront`: needed for CloudFront invalidation.
- An image library such as `sharp`: needed to check and re-encode images without metadata.
- Vitest and Playwright can't run in the sandbox (no Linux `rolldown` binding), and there's no database or Terraform.

## Follow-ups

- Images: copying, link rewriting and limiting `markdown.ts` to `/content-assets/` images, once the image library is added (Phase 16c).
- CloudFront invalidation and the Lambda's code, once their packages are added (Phase 16c).
- Strip markdown syntax from indexed page text (Phase 16c, from Phase 10).
- Two renames in one run that reuse each other's names (x to y and w to x) keep the right pages but lose the redirect from w, because `x.md` matches the page `x` by slug before by content (Phase 16c, in `docs/backlog.md`).
- Sign-in on every CloudFront behaviour, including `/content-assets/*` (Phase 16b, in `docs/backlog.md`).
- Runbook for a failed sync, and the first-sync steps (Phase 16c handover).
