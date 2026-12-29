# Phase 16, parts b and c: content sync

**Date:** 2026-12-18
**Status:** code written, checks to run on the host. In the sandbox `npm run lint` and `npm run typecheck` pass. Vitest can't start here (no Linux `rolldown` binding), so the new unit tests were run through a `node:test` shim instead: 75 pass, including the route and S3 store tests. The integration test (`test/integration/content-sync.test.ts`), the rest of `npm test`, `npm run test:e2e`, the migration and Terraform could not run (no database, no Terraform), so the developer runs them on the host.

## Done when (part c)

- Unit tests cover the validator, planner and token check: written and run through the shim. Link rewriting: built in DX-395 (see Images).
- Integration tests: written, not yet run. They cover one audit row for each real change and none for an unchanged file, moves writing redirects, a reset leaving other data alone, a failure writing nothing, a replayed `jti`, an older run, production refusing `reset`, and a manifest that breaks its schema.
- A synthetic manifest applied twice changes nothing the second time: in the integration test.
- Lint and typecheck green; test and test:e2e to run on the host.
- Not built here: CloudFront invalidation (nothing is cached) and the Lambda's code. Images were added by DX-395: see Images below.

## What was built

- **Part b, this repository:**
  - The regional WAF allows `POST /internal/content-sync` only with the sync header, and blocks every other `/internal` path before the CloudFront rule.
  - CloudFront blocks `/internal/*`. (It also had a `/content-assets/*` behaviour on the assets bucket. DX-395 removed it: the app serves images instead. See Images below.)
  - Development reads the header secret from `gds-hub-infra`. `local.content_sync = false` keeps the allow rule off. All new AWS resources are in `gds-hub-infra`.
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
  - Migration `0010` (additive): `content_sync_runs` and `content_sync_seen_jtis`.

## Key files

- `src/routes/content-sync.ts`, `src/services/content-sync/content-sync-service.ts`
- `src/content-sync/` (manifest, front matter, token, planner, object store, S3 store)
- `src/repositories/content-sync-repository.ts`, `src/db/schema/content-sync.ts`, `drizzle/0010_content_sync.sql`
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

| Variable                     | What                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `CONTENT_SYNC_ENVIRONMENT`   | `development` or `production`                                                |
| `CONTENT_SYNC_BUCKET`        | The upload bucket's name, from `gds-hub-infra`                               |
| `CONTENT_SYNC_ASSETS_BUCKET` | The private assets bucket's name, where images are copied to and served from |
| `CONTENT_SYNC_PUBLIC_KEY`    | The KMS signing key's public key, PEM                                        |
| `CONTENT_SYNC_KEY_ID`        | The key ID the Lambda puts in the token header                               |
| `CONTENT_SYNC_ISSUER`        | The token's `iss`                                                            |
| `CONTENT_SYNC_AUDIENCE`      | The token's `aud`                                                            |

The task role needs `s3:GetObject` on the upload bucket and `s3:GetObject` and `s3:PutObject` on the assets bucket (in `gds-hub-infra`).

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
- `@aws-sdk/client-cloudfront`: only if something CloudFront-cached needs invalidating. Images aren't cached, so DX-395 doesn't need it.
- Vitest and Playwright can't run in the sandbox (no Linux `rolldown` binding), and there's no database or Terraform.

## Follow-ups

- Images: done in DX-395 (below). `markdown.ts` is deliberately not limited to `/content-assets/` images, so migrated pages keep theirs.
- The Lambda's code, once `@aws-sdk/client-kms` is added (Phase 16c).
- Strip markdown syntax from indexed page text (Phase 16c, from Phase 10).
- Two renames in one run that reuse each other's names (x to y and w to x) keep the right pages but lose the redirect from w, because `x.md` matches the page `x` by slug before by content (Phase 16c, in `docs/backlog.md`).
- Runbook for a failed sync, and the first-sync steps (Phase 16c handover).

## Images (DX-395)

**Date:** 2026-12-29
**Status:** code written and checked in the sandbox with `express-rate-limit` installed. `npm run lint`, `npm run typecheck`, the full `npm test` (1,706 tests, including the image unit tests, the sync with images against a real database and the image route) and `npm run test:e2e` (247 passed, 8 skipped) all pass, as do `npm run check:no-migration-data` and `npm run check:no-aws-identifiers`. No Terraform is installed here, so the Terraform change was only read: run `terraform fmt -check -recursive` and `terraform validate` in `environments/development` on the host.

### What was built

- **Images are served by the app,** at `/content-assets/<section>/<path>`, after the sign-in check every page has. CloudFront no longer forwards to the bucket, so an image can't be fetched without signing in. The route and its service:
  - look only at addresses that match the manifest's image-path pattern, so `..` and other sections can't get through;
  - takes the content type from the extension, never from the bucket;
  - sets `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'none'`, `Cross-Origin-Resource-Policy: same-origin` and `Cache-Control: private, max-age=300`;
  - is page not found when the image is missing or the app has no assets bucket, and a 500 when the bucket can't be read.
- **The sync copies images.** For each image in the manifest that changed (every one in a reset) it reads the object from the upload bucket, checks its size and SHA-256, checks its first bytes against its extension (PNG, JPEG, GIF or WebP; SVG is still refused) and writes it to the assets bucket at the image's own path, as `image/png` and so on. This happens after the plan is known to be good and before the database transaction, so a refused run copies nothing.
- **Links are rewritten.** `../images/policies/chart.png` in a page becomes `/content-assets/policies/chart.png` before the page is compared and stored. A relative link that isn't to an image in the same manifest, or that has a query, fragment, backslash or `%`, refuses the run. Links to other sites and links starting with `/` are left alone.
- **Applied files include images,** so the next run copies only changed ones. The planner still sees only page files.
- **New setting:** `CONTENT_SYNC_ASSETS_BUCKET`, with the other `CONTENT_SYNC_` settings: all or none.
- **Terraform:** the `/content-assets/*` behaviour, origin access control, response headers policy, their variables, the assets bucket domain lookup and the `cloudfront_distribution_arn` output were removed from `modules/cdn` and the development stack.

### Key files

- `src/routes/content-assets.ts`, `src/services/content-sync/content-asset-service.ts`, `src/content-sync/images.ts`, `src/content-sync/image-links.ts`
- `src/content-sync/object-store.ts` and `s3-object-store.ts` (`ContentAssetStore`, `s3AssetStore`)
- `src/services/content-sync/content-sync-service.ts` (`copyImages`, image-aware `readDrafts` and `processRun`)
- `src/config.ts`, `src/app.ts`, `src/server.ts`
- `infrastructure/terraform/modules/cdn`, `environments/development`
- Tests: `test/unit/content-assets-routes.test.ts`, `test/unit/content-asset-service.test.ts`, `test/unit/content-sync/images.test.ts`, `image-links.test.ts`, `s3-object-store.test.ts`, `test/integration/content-sync.test.ts` ("a sync with images")

### Decisions

- **The app serves images, not CloudFront.** Sign-in is in the app, and CloudFront can't verify the `HUB_SESSION` token (no Lambda@Edge, and a CloudFront Function can't check an RS256 signature). A route straight to the bucket would be open to anyone on the IP allow-list who knew a path. The cost is that images pass through the app, which suits an internal site with little traffic.
- **Images are keyed by path, not hash.** Readable links and no extra mapping. A changed image replaces the old one, and browsers keep it for five minutes at most. It means a development pull request can change an image another open pull request uses; development is only a preview.
- **No new package.** The file type is checked from the first bytes, and nothing is re-encoded, so no image library is needed. Metadata, size and pixel limits are left out on purpose (backlog).
- **`markdown.ts` is unchanged.** It still allows `https` images and relative links, so migrated pages that link to `MIGRATION_ASSET_BASE_PATH` keep working.
- **No Playwright test.** The end-to-end servers have no assets bucket, and a test-only store would be a new code path in the production server. The route's sign-in behaviour is tested over real HTTP in Vitest instead.
- **Pages that aren't read again.** A page whose file hasn't changed isn't downloaded, so it isn't re-checked if a later manifest drops an image it links to (backlog).

### Steps to run on the host

```sh
docker compose up -d db
npm install
npm run lint && npm run typecheck
npm test
npm run db:seed && npm run test:e2e
npm run check:no-aws-identifiers && npm run check:no-migration-data
cd infrastructure/terraform && terraform fmt -check -recursive
cd environments/development && terraform validate && terraform plan
```

With `content_sync = false`, the plan should show the content-assets origin, behaviour, origin access control and response headers policy are not in it (they were never created while the switch was off), and the `cloudfront_distribution_arn` output is gone.

### Blockers and missing packages

No packages are missing. `express-rate-limit` is a dependency and is installed in the sandbox now.

### What `gds-hub-infra` must do

- Create the assets bucket: private, public access blocked, TLS only, encrypted, versioned. No bucket policy for CloudFront, and no origin access control.
- App task role: `s3:GetObject` on the upload bucket, and `s3:GetObject` and `s3:PutObject` on the assets bucket. No CloudFront invalidation permission.
- Publish the upload and assets bucket names to SSM (`/hub/<environment>/content-sync/upload-bucket-name` and `.../assets-bucket-name`). The `assets-bucket-domain` parameter isn't read any more.
- Passing the bucket names and the other `CONTENT_SYNC_*` settings to the service is done: see Passing the settings to ECS below.

### Follow-ups

- Pass the `CONTENT_SYNC_*` settings to the ECS service: done, but switched off (see Passing the settings to ECS).
- Delete unused images, and re-check pages when an image leaves the manifest (backlog, DX-395).
- Image metadata and size limits (backlog, DX-395).
- A Playwright test for images, if the end-to-end servers get an assets bucket (backlog, DX-395).
- The content repository's check should enforce alt text and the allowed extensions (Phase 16a).

## Passing the settings to ECS (DX-395)

**Date:** 2026-12-29

**Status:** Terraform and docs only, switched off. `content_sync` stays `false`, so a plan should show no change to the service. No Terraform is installed in the sandbox, so `terraform fmt -check -recursive` and `terraform validate` have not run: the developer runs both on the host. Lint, typecheck, `npm test`, `npm run test:e2e` and the two `check:` scripts were run in the sandbox because the repository changed (see the commit message for the results).

### What was built

- `modules/service`: `content_sync_enabled` and the seven `content_sync_*` variables. When it is true, the service (not the one-off tasks) gets the `CONTENT_SYNC_*` environment variables. A precondition refuses the plan if any is missing, because the app needs all of them or none.
- `environments/development`: when `local.content_sync` is true, the two bucket names are read from `/hub/development/content-sync/upload-bucket-name` and `.../assets-bucket-name`. `CONTENT_SYNC_ENVIRONMENT` is the stack's own environment name. Four values come from the environment's tfvars: `content_sync_public_key`, `content_sync_key_id`, `content_sync_issuer` and `content_sync_audience`. Placeholders are in `terraform.tfvars.example`.

### Decisions

- **tfvars, not SSM, for the four values.** They describe the sync Lambda's signing key and token, which no stack publishes yet. They go in the `TFVARS` secret as `allowed_cidrs` and `sign_in_client_id` do, so nothing is committed. They default to `null`, so a plan works without them until the switch is on.
- **The switch is a code change.** `local.content_sync` stays a local, so turning the sync on is an explicit, reviewed edit.
- **Plain environment values, not ECS secrets.** None of the seven is a credential: the key is a public key. This also means the execution role needs no new permission.

### Steps to run on the host

```sh
cd infrastructure/terraform
terraform fmt -check -recursive
cd environments/development
terraform init -backend=false
terraform validate
```

With the switch off, `terraform plan` against the real state should show no change to the service.

### Turning the sync on later

1. The infrastructure repository's change is merged and applied: bootstrap locally first, then the environments stack. An administrator creates the header secret by hand (see that repository's README).
2. The sync Lambda and its KMS key exist. Add the four `content_sync_*` values to the `TFVARS` secret.
3. Change `content_sync = false` to `true` in `environments/development/main.tf`, and check the plan before it applies.

### Blockers and missing packages

No packages are missing. Terraform isn't installed in the sandbox.

### Follow-ups

- The Lambda, its KMS key, and the content repository's upload role (Phase 16a, outside this repository).
- Turn `content_sync` on once the steps above are done (Phase 16c).
- Production: the same values in its tfvars, once a production stack exists (backlog).
