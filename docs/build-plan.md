# GDS Hub re-write: MVP build plan

This file drives the build. Claude Code works on **one phase per session**.

## How to run a phase

1. Start a clean session (`/clear`).
2. Run the phase's **Before the session** commands yourself, outside the sandbox. Claude Code has no access to npm, Docker Hub or GitHub.
3. Paste the phase's **Prompt**. Claude Code proposes a plan; approve it before any code is written.
4. Don't move on until every **Done when** item passes.
5. Claude Code finishes with the project skills in `.claude/skills` (see `CLAUDE.md`, Working agreement): `phase-handover`, `security-scan`, then `pre-commit-review`, and writes the commit message. You commit, push the branch and open the pull request.
6. If a phase grows too big, stop at a green test run, write the handover note and continue in a new session labelled "part b".

### Session rules (every phase)

- Start with the `phase-handover` skill, which reads this phase's section, `docs/progress/progress.md` and the previous phase's handover.
- Never run `npm install`, `npx` downloads, `docker pull` or `git push`. If a package is missing, stop and list it in the phase's `docs/progress/progress-phase<N>.md`.
- Only touch the files the phase needs. Put out-of-scope ideas in `docs/backlog.md`.
- Write tests first where practical. Name tests after the behaviour they check, never after requirement IDs.
- Playwright tests cover user-facing behaviour only. Vitest covers functions and modules.
- If a phase adds a check, a service or a browser, update `.github/workflows/test.yml` in the same phase (what it runs is in the README).
- Finish in the order set in `CLAUDE.md` (Working agreement): green checks, `phase-handover`, `security-scan`, `pre-commit-review`, then the commit message.

## MVP scope at a glance

- **Viewing:** anyone inside the WAF IP allow-list who has signed in with Google. The app signs people in itself (see `docs/editing.md`).
- **Editing:** the app signs people in with Google (OIDC) and sets its own `HUB_SESSION` cookie holding an RS256 JWT with the user's email and name (see `docs/editing.md`). Every `/edit/*` and `/admin/*` route verifies the JWT (signature, expiry, issuer and audience), reads the email and refuses requests with no token, an invalid token or no email (401). The email is recorded in every audit entry, with the name from the token when there is one.
- **Roles are in the MVP (Phase 7b).** People are listed in `users` with the role `viewer`, `editor` or `admin`, and someone with no row is a viewer. `/edit/*` needs `editor` and `/admin/*` needs `admin`. Admins manage people at `/admin/members`. Saves publish straight away.
- **Google is the only identity provider in the MVP.** Moving to another provider (Phase 7) comes after the MVP.

## Requirement IDs

These are for planning only. Never put them in test names, test descriptions or code comments.

| ID       | Requirement                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| R01      | Developers can see what tools they can use and how to access them                                                     |
| R02      | Audit log for all data changes, with previous values                                                                  |
| R03      | Readers know when information was last updated                                                                        |
| R04      | Owners of shared technical services have a place for guidance                                                         |
| R05      | Developers can read a policy to check they comply                                                                     |
| R06      | Non-technical tool managers can update their information                                                              |
| R07      | Technical writers can update Hub content (markdown)                                                                   |
| R08      | The data model represents SaaS tool instances                                                                         |
| R09      | InfoSec can publish policies                                                                                          |
| R10      | Writers can preview before going live                                                                                 |
| R11      | The team is told when the Hub is down; users see maintenance notices                                                  |
| R12      | Content is searchable                                                                                                 |
| R13      | Uses the GOV.UK Design System                                                                                         |
| R14      | Backed by a database                                                                                                  |
| R15      | Editable through the web interface                                                                                    |
| R16      | Server-side rendered                                                                                                  |
| C03      | Edits are attributable to a named person (email from the sign-in token)                                               |
| PP1–PP6  | Avoid: confusing navigation, inefficient search, no update timeline, inflexible templates, no monitoring, long builds |
| C01, C02 | Access control and role-based permissions (roles in Phase 7b; identity provider sign-in in Phase 7)                   |

## Phase overview

| Phase | Name                                    | Requirements          | Depends on                              |
| ----- | --------------------------------------- | --------------------- | --------------------------------------- |
| P0    | Foundations and tooling                 | PP6                   | none                                    |
| P1    | GOV.UK shell and server-side rendering  | R13, R16, PP1, PP4    | P0                                      |
| P2    | Schema, schema migrations and seed      | R08, R14              | P0                                      |
| P3    | Repositories and audit service          | R02, R03, C03         | P2                                      |
| P4    | Read journeys                           | R01, PP1              | P1, P3                                  |
| P5    | Hub data migration                      | All existing content  | P2, P3, P4                              |
| P6    | Content pages                           | R04, R05, R09, PP4    | P4, P5                                  |
| P8    | Web editing                             | R06, R07, R15, C03    | P6                                      |
| P9    | Preview                                 | R10                   | P8                                      |
| P9b   | Read-only long-form pages               | R12 (prepares search) | P9                                      |
| P10   | Search                                  | R12, PP2              | P6                                      |
| P11   | Freshness and change history            | R02, R03, PP3         | P8                                      |
| P12   | Caching static assets                   | Viewer flows          | P8                                      |
| P13   | Infrastructure as code                  | R14                   | P0 (can run alongside P1–P12)           |
| P14   | CI/CD pipeline                          | PP6                   | P13                                     |
| P15   | Monitoring and alerting                 | R11, PP5              | P13, P14                                |
| P16a  | Content repository and uploads          | R04, R05, R07, R09    | none (manifest format agreed with P16c) |
| P16b  | Content sync infrastructure             | R14                   | P13, P14                                |
| P16c  | Content sync in the Hub                 | R02, R07, R12         | P9b, P10, P16a (manifest format)        |
| P7a/b | Roles and editor access                 | C01, C02              | P8                                      |
| P7    | Identity provider (**future, not MVP**) | C01, C02              | MVP live                                |

The phase numbers are unchanged, so Phase 8 still follows Phase 6.

---

## Phase 0: Foundations and tooling

**Goal:** a runnable, tested, containerised Express and TypeScript skeleton.
**Out of scope:** UI, database schema, AWS resources.

### Done when

- `docker compose up` serves `/health`.
- Lint, typecheck and both test suites pass.
- The Docker image builds in under 60 seconds locally.

**Handover:** folder conventions, script names, config module API.

---

## Phase 1: GOV.UK shell and server-side rendering

**Goal:** every page renders server-side through one GOV.UK Frontend layout that passes accessibility checks.
**Out of scope:** data-driven content (use placeholder pages).

### Done when

- Placeholder pages render with GOV.UK styling.
- axe finds zero violations.
- Pages work with JavaScript turned off.

**Handover:** layout block names, view-model convention, how to add a route and template.

---

## Phase 2: Schema, schema migrations and seed

**Goal:** the data model in Drizzle, with schema migrations, search columns and synthetic seed data.
**Out of scope:** repositories, routes, audit logic, importing real content.

### Done when

- `db:reset` runs cleanly against a fresh Postgres.
- The foreign key test passes.
- There are no credential columns in the schema.

**Handover:** table list, enum names, search view columns, seed commands.

---

## Phase 3: Repositories and audit service

**Goal:** one typed data-access layer that audits every create, update and delete in the same transaction.
**Out of scope:** HTTP routes and UI.

### Done when

- All writes go through repositories (enforced by lint).
- The audit tests pass, including the rollback case.

**Handover:** repository API signatures and how an Actor is built.

---

## Phase 4: Read journeys

**Goal:** developers can browse to any tool and see how to get access.
**Out of scope:** editing, policies, search.

### Done when

- Access instructions for any seeded tool are reachable in 3 clicks or fewer.
- axe passes on every page type.

**Handover:** route table, view-model names, reusable partials.

---

## Phase 5: Hub data migration

**Goal:** repeatable tooling (the `migrate:*` scripts, not the database schema migrations) that moves all current Hub content into PostgreSQL early. It reads two inputs, the built HTML and the YAML data files, is tested separately for each kind of input (content pages, YAML data, listings, redirects) and **never commits migrated data**.
**Sandbox boundary:** Claude Code has no access to the real Hub source or built HTML. It builds and tests against synthetic fixtures only. You run everything against real content yourself, after the session.
**Out of scope:** changing content during the data migration; hosting images and downloads (listed in the report and decided separately).

### Done when

- **In the session:** tests pass on fixtures for every kind of input, including a second run that changes nothing. `docs/migration.md` lists every manual step.
- **Outside the sandbox:** every built page and YAML file is accounted for; the real-data check passes for each kind of input; the manual-review list is agreed with content owners; the Phase 4 pages run on migrated data.
- **Both:** `check:no-migration-data` passes.

**Handover:** script options, required settings, mapping files, manual-review process, cut-over checklist.

---

## Phase 6: Content pages (policies and service guidance)

**Goal:** long-form, owned, dated content for policies and shared-service guidance.
**Out of scope:** editing.

### Done when

- Seeded policies and guides render accessibly.
- The XSS tests pass.
- A migrated page of each page type renders, and old URLs redirect.

**Handover:** markdown helper API and page-type routes.

---

## Phase 8: Web editing

**Goal:** signed-in editors can create, edit and delete any entity in the browser using accessible GOV.UK forms.
**Editor identity (MVP):** no identity provider. Express verifies the sign-in JWT (signature, `exp`, `iss`, `aud`), reads the email and records it in the audit log. It never just decodes the token. Saves publish straight away. Phase 8 was delivered in test mode, and the JWT checks came with Phase 7b and sign-in in the app.
**Out of scope:** preview, cache invalidation, roles and draft approval.

### Done when

- Every entity supports create, update and delete in the browser.
- Each change produces an audit row recording the editor's email.
- Error states pass axe.
- Edit requests without a token, or with no email in it, are refused.
- Edit requests with a forged, wrongly signed, expired or wrong-audience token are refused. Tests sign tokens with keys generated during the test.

**Handover:** how to add a new editable entity (configuration only).

---

## Phase 9: Preview

**Goal:** editors see exactly how a change will look before it goes live.

### Done when

- Preview never writes to the database.
- A tampered payload is rejected.

**Handover:** preview flag in view models and the signing helper.

---

## Phase 9b: Read-only long-form pages

**Goal:** cleanup before search. Long-form pages (the `pages` table) are no longer edited or previewed in the Hub, because their markdown will live in a separate content repository and be synced into the database in Phase 16. Phases 8 and 9 still cover tools, instances, vendors and services.
**Out of scope:** the sync itself, and any schema change (the `pages.status` column stops being read by the app, and is dropped later).

### Done when

- `/edit/pages` and every address under it give page not found, and write nothing.
- The edit index and preview cover tools, instances, vendors and services only.
- Every page in the database is shown on the read pages, whatever its stored status.
- The `markdown` field kind is removed.

**Handover:** what the sync must write (`status` stays `published`) and the two-step removal of `pages.status`.

---

## Phase 10: Search

**Goal:** fast, ranked search across every content type.
**Out of scope:** vector or AI search.

### Done when

- A title match ranks above a body match.
- p95 query time is under 200 ms.
- The search page passes axe.
- A query of fewer than two characters (after trimming) is not searched, and the page says so.
- Search works with JavaScript off.

**Handover:** search service API and how to make a new table searchable.

### Plan (agreed)

- **Design:** a "Search" link in the header goes to `/search`. The search form is at the top of that page, with the current query filled in. There is no menu or toggle. Searching works the same with and without JavaScript, apart from where the two-character check runs. Results are one ranked list, each with a label for its type.
- **Query:** `GET /search?q=`, `Cache-Control: no-store`. The query is trimmed, must be at least two characters and is capped in length. No `q` shows the form only. A query that is too short shows the GOV.UK error summary and the inline error "Enter at least 2 characters" (status 400) and is not searched. That server-side check is the only one with JavaScript off. With JavaScript on, a small script on the search form runs the same check on submit, shows the same GOV.UK error summary and inline error, moves focus to the summary and sends no request. The form has no `minlength` attribute, so the browser's own message never shows. The server's check stays for every request regardless, and both use the same trimmed length rule. Postgres `english` stemming only, with no typo matching.
- **Repository and service:** a search repository (the only code that reads `search_index`) ranks with `websearch_to_tsquery` and `ts_rank_cd` over the A/B/C weights, and pages the results. `ts_headline` runs only on the page of results being shown. The service maps each entity type to its URL, and a test fails if a searchable type has no mapping. Contracts and suppliers stay out of the index.
- **Migration:** recreate `search_index` without `WHERE status = 'published'` (step one of dropping `pages.status`, see `docs/backlog.md`).
- **Tests:** unit (query rules, URL mapping, route, escaping), integration (title above body, page bodies found, excluded tables), e2e with JavaScript on (a short query shows the error and sends no request) and off (the same error comes from the server), axe on the form, results, no-results and too-short states, and a seeded benchmark of 3,000 pages, no query matching more than a quarter of them, asserting p95 under 200 ms, with the measured figure recorded in the handover. The developer also checks p95 against migrated data on their machine, because the sandbox never has the real inputs.
- **Deferred:** stripping markdown syntax from indexed text (with the content sync, Phase 16c), and typo tolerance.
- **Changed while building:** there is no "Search" link in the header. A search box sits on every page instead, with a "Filter by type" drop-down on the results page, and names and titles have typo matching (migrations `0007` and `0008`). See `docs/progress/progress-phase10.md`.

---

## Phase 11: Freshness and change history

**Goal:** readers see how current content is and what changed, when and by whom.
**Out of scope:** restoring old versions.

### Done when

- After an edit, history shows the previous value.
- The "Last updated" date changes.
- axe passes.

**Handover:** partial names and the staleness setting.

---

## Phase 12: Caching static assets

**Goal:** CloudFront caches static assets (the JavaScript, CSS, fonts, etc.) and nothing else. Every page, including read pages, bypasses the cache and goes to the app, so sign-in is checked on every request. Saved changes appear straight away, so nothing needs invalidating.
**Out of scope:** caching read pages. CloudFront can't check the `HUB_SESSION` cookie, so a cached page would be served without the sign-in check.

### Done when

- Static assets have versioned names and a long `max-age`, and CloudFront caches them.
- CloudFront's default behaviour has caching disabled, and only `/assets/*` uses a caching policy.
- The header policy tests pass: no page response, and no `/edit/*`, `/admin/*`, preview or `/search` response, can be cached by a shared cache.

**Handover:** which paths are cached, the cache policies and how asset names are versioned.

---

## Phase 13: Infrastructure as code

**Goal:** repeatable pre-prod and prod environments.
**Out of scope:** pipelines (Phase 14), alarms (Phase 15), identity provider resources (future).

### Done when

- `terraform validate` passes for both environments.
- A platform engineer has reviewed the plan.
- The load balancer is not reachable directly.
- The app's sign-in settings and secrets are set in both environments.

**Handover:** outputs (distribution ID, ECR URL, secret ARNs) and per-environment variables.

---

## Phase 13a: Running the app on AWS (development)

**Goal:** the app runs in the development AWS account on ECS Express Mode behind CloudFront, connected to RDS over verified TLS, with the database schema migrated by a one-off task.
**Out of scope:** the deploy workflow and the Hub data migration run (Part 2), pre-prod and prod, a custom domain, and making the load balancer internal.

### Done when

- The image builds for `linux/arm64` and includes the RDS CA bundle and `drizzle/`.
- The app builds its database URL from `DATABASE_*` parts with `sslmode=verify-full`, and trusts the load balancer as set by `TRUST_PROXY_HOPS`.
- The schema migration task runs to exit code 0 against RDS.
- `/health` passes through the service URL from an allowed IP, and the WAF is associated.
- The app is served through CloudFront's `*.cloudfront.net` domain to allowed IPs only, the Express URL refuses requests that don't come through CloudFront, and `TRUST_PROXY_HOPS` counts both proxies.

**Handover:** the manual first-deploy steps and the first-apply check results, in `docs/progress/progress-phase13a.md`.

---

## Phase 14: CI/CD pipeline

**Goal:** merges to main automatically deploy. Pull requests are already tested by `.github/workflows/test.yml` (added after Phase 0); this phase builds on it rather than replacing it.
**Out of scope:** per-PR preview environments, and production (there is only a development environment so far).
**Note:** the account bootstrap, the IAM roles and the CodeBuild pipeline are managed in a separate private infrastructure repository. This repository keeps the service infrastructure, the buildspecs and the workflows that start builds.

### Done when

- Every pull request is tested, and a pull request from this repository that changes a path in `.github/release-paths` also runs a read-only Terraform plan in AWS, whose output isn't visible in GitHub.
- A merge to main runs the full tests, then deploys to development automatically from AWS (CodeBuild), with no stored AWS keys.
- A rollback to an earlier commit on main is one manual workflow run.

**Handover:** workflow names, required secrets and variables, one-off setup, rollback steps.

---

## Phase 15: Monitoring and alerting

**Goal:** the team and product managers find out quickly when the Hub is unhealthy or in maintenance.
**Out of scope:** a full observability platform.

### Done when

- A test alarm reaches the email subscribers.
- The maintenance banner can be switched on through configuration.
- The runbook exists.

**Handover:** alarm names, SNS topic, maintenance procedure.

---

## Phase 16, parts a, b and c: content sync

**Goal:** long-form pages (policies, guidance, service guides, general pages and What's new) and the images they use are written and reviewed in a private content repository, `gds-hub-content`, and reach the Hub's database in both environments, audited like any other change.
**Out of scope:** editing pages in the Hub again, preview environments for each pull request, showing the GitHub person who merged a change, and dropping `pages.status`. The sync writes `published` until that two-step removal is done.

### Design (agreed)

- **The content repository only uploads.** Its workflows sign in to AWS with OIDC. They put new objects, stored by their SHA-256, and then a manifest of every file at that commit, into a private upload bucket in the target account. The upload role can't read, list, delete or overwrite anything, and can't reach the Hub.
- **Development:** syncs on every pull request, and by hand from any branch, into the development account. A weekly scheduled run resets development's synced pages to `main`.
- **Production:** syncs on every merge to `main`, with no approval step, into the production account. The production role trusts only the production environment on `main`.
- **The trigger:** writing the manifest fires an S3 event. A Lambda **outside the VPC** checks it against the manifest schema, signs a short-lived token with a KMS key, and POSTs it to `POST /internal/content-sync` on the Express URL, with a sync header of its own. The regional WAF accepts that header only on that endpoint and refuses every other `/internal/*` request. CloudFront blocks `/internal/*`, and its own origin value never opens it.
  - The Lambda runs outside the VPC because the VPC has no NAT gateway and the app has no internal address. Running it inside would cost about $70 a month or more for no security gain.
- **The Hub does the work:**
  - It verifies the token (fixed algorithm and key, signature, `iss`, `aud`, `exp` and single-use `jti`) and returns 202, with `Cache-Control: no-store`.
  - It decides which modes each environment accepts (production: `apply` only, always with the removal limit). It refuses a run that isn't newer than the last one applied, and caps files and bytes for each run.
  - In the background, it reads only the changed files from S3, checks every page and image, and writes through `repos.pages` and redirects in one transaction, as `system:content_sync`.
  - Each run is recorded in `content_sync_runs`. An unchanged page writes nothing.
- **Images:**
  - PNG, JPEG, WebP or GIF, checked by their bytes, with alt text and size limits. SVG is refused.
  - The Hub copies accepted images to a private assets bucket, and rewrites the markdown's links to `/content-assets/<section>/<path>`. The Hub itself serves them there, only to people who are signed in, with nosniff, a CSP with `sandbox` and `private` caching. The bucket is never reached any other way, and CloudFront doesn't forward to it, so an image can't be fetched without signing in. (Changed for DX-395: CloudFront can't check the `HUB_SESSION` cookie, so a CloudFront route to the bucket would have been open to anyone on the IP allow-list.) Image metadata and size limits are left to a later change.
- **Production only moves forward:** its workflow uploads only from the tip of `main`. Rolling back means reverting and merging.
- **Detection:** refused tokens, replayed tokens, refused manifests and failed runs are logged and alerted on, never logging tokens, header values or content. Only the Lambda's role can sign with the KMS key.
- **ADR:** the design is recorded in `docs/gds-hub-adr.md` before any part starts.
- **Sections:** the Hub owns the list of sections. The content repository keeps a copy (`schema/sections.json`), and both sides refuse anything they don't know.

### Part a: the content repository

- **Where:** the new private `gds-hub-content` repository.
- **What:**
  - the folder layout;
  - the check (front matter, folders, slugs, redirects, HTML, images and alt text);
  - the manifest and its schema;
  - the upload, with a dry run;
  - three workflows (`check.yml`, `sync-development.yml` and `sync-production.yml`), CODEOWNERS and a README with the runbook.
- **Done when:**
  - The check passes on invented samples and fails on hand-written bad fixtures.
  - A dry run gives the same manifest for the same commit every time.
  - There are no identifiers or real content in the repository.
  - The workflows meet the GitHub hardening rules: actions pinned to full SHAs, `permissions: {}` by default, untrusted values only through `env:`, and fork pull requests get no OIDC token.

### Part b: infrastructure

- **`gds-hub-infra`, which holds all the new AWS resources:**
  - the upload roles (put-only) and their OIDC trust;
  - the upload and assets buckets;
  - the KMS signing key, which only the Lambda's role can sign with;
  - the Lambda (a placeholder until part c), its trigger, dead-letter queue, log group and alarms;
  - the Lambda's role, and the app task role's new permissions;
  - the sync header secret and its value, readable by the deploy role for the WAF rule;
  - the upload and assets buckets' names, published to SSM, for the app's settings.
- **This repository, in the existing `modules/cdn` and `modules/edge`:**
  - the regional WAF rules;
  - CloudFront blocking `/internal/*`.

  Values are read from `gds-hub-infra` by name at apply time, and every output is `sensitive = true`.

- **What the two repositories share (names only):**
  - The secret is `<name>-content-sync-header`: a plain string of at least 32 characters, sent as the `x-content-sync` header.
  - The SSM parameters are `/hub/<environment>/content-sync/upload-bucket-name` and `/hub/<environment>/content-sync/assets-bucket-name`, holding the buckets' names for the app's `CONTENT_SYNC_BUCKET` and `CONTENT_SYNC_ASSETS_BUCKET` settings.
  - The deploy and plan roles may read the secret and both parameters.
  - The assets bucket has no public access and no bucket policy for CloudFront. Only the app's task role can read and write it.
  - This stack's `content_sync` switch, in `environments/development/main.tf`, turns the sync on once `gds-hub-infra` has applied and the Lambda's `content_sync_public_key`, `content_sync_key_id`, `content_sync_issuer` and `content_sync_audience` are in the environment's tfvars. The switch then gives the service all seven `CONTENT_SYNC_*` settings, reading the bucket names from SSM. It is a code change, so turning it on is reviewed.

- **Prerequisite:** production's service Terraform, which doesn't exist yet.
- **Done when:**
  - Both repositories' plans show only the expected changes, and a platform engineer has reviewed the role, bucket and key policies.
  - The upload role can put a new object but can't read, list, delete or overwrite one, or be assumed from another branch or environment.
  - `/internal/*` is refused through CloudFront. On the Express URL, the sync header works only on `POST /internal/content-sync`, and CloudFront's origin value doesn't open `/internal/*`.
  - An image in the assets bucket is served by the app at `/content-assets/*` to someone signed in, and the bucket refuses direct access.

### Part c: the Hub app

- **What:**
  - the shared core (validator, planner, apply and the `content_sync` system actor);
  - the endpoint, its token check and background job;
  - the `content_sync_runs` and `jti` tables, as an additive migration;
  - image checks, copying, link rewriting and the `/content-assets/*` route that serves them to people who are signed in (DX-395);
  - the Lambda's code (`src/lambda/content-sync/`).
- **Done when:**
  - Unit tests cover the validator, planner, token check, link rewriting and the image route (signed out, signed in, and addresses that aren't an image's).
  - Integration tests show:
    - one audit row for each real change, and none for an unchanged file;
    - moves write redirects;
    - a reset leaves other data alone;
    - a failure writes nothing;
    - a replayed `jti` is refused;
    - an older run is refused, and production refuses `reset`;
    - a manifest that breaks its schema writes nothing.
  - A synthetic manifest applied twice changes nothing the second time.
  - Lint, typecheck, test and test:e2e are green.

**Before the session:** for part a, create the private repository. For part c, add `@aws-sdk/client-kms` and agree part a's manifest schema. For part b, `gds-hub-infra` changes go through its own reviewed workflows, so this repository's session writes them up as a specification for that repository.
**Handover:** the manifest schema, the token claims and key, workflow names and the environment secrets each needs, the runbook for a failed sync, and the first-sync steps. The first sync needs today's pages exported into the content repository first, by the developer.

---

## Phase 7, parts a and b: roles and editor access

- **Part a:** the `user_role` enum and the `users` table, with an audited repository and seed people in each role.
- **Part b:** `EDIT_MODE=jwt` verifies the `HUB_SESSION` token on every request and looks the email up in `users`. `requireRole` denies by default: no verified identity is 401, a lower or unknown role is 403. Admins manage members at `/admin/members`, which can't remove or demote the last admin or the admin using it. `npm run grant-admin` makes the first admin, and `npm run dev:token` makes local tokens. Read pages say who last edited them.
- **Done when:** the role checks, members pages, `grant-admin` and "last edited by" are covered by unit, integration and Playwright tests (with and without JavaScript, and axe on the members pages), and `docs/editing.md` has the token spec.
- **Sign-in:** the app signs people in with Google itself (`/sign-in`, `/sign-in/callback`, `/sign-out`). The `SignInProvider` interface keeps the routes independent of Google.
- **Infrastructure:** the development environment uses sign-in (`edit_mode = "jwt"`), with the Google client secret and session key from Secrets Manager. See "Going live" in `docs/editing.md`.

## Future (not MVP): Phase 7, identity provider

Do not start until the MVP is live. When picked up, this phase moves sign-in from Google to the chosen identity provider, through the `SignInProvider` interface. Roles, `requireRole`, `/admin/members` and `grant-admin` already exist (Phase 7b) and are kept.

- **Identity provider:** Entra ID SSO with the DSIT tenant (preferred) or a Cognito user pool in our AWS account (fallback), selected by `IDP_PROVIDER=entra|cognito` and built behind one provider-neutral interface in `src/auth/`, as a new `EditorIdentityProvider`.
- **Sign-in:** `openid-client` with authorisation code and PKCE. Routes `/auth/sign-in`, `/auth/callback` and `/auth/sign-out`. An encrypted, HTTP-only session cookie lasting 8 hours.
- **Roles:** stay in `users`. An identity provider that needs tenant and object IDs adds them in an additive migration.
- **Draft approval:** drafts and admin-only publishing are switched on (the `content_status` enum already exists).
- **Infrastructure:** Phase 13 Terraform gains the Entra secrets or the Cognito user pool. Phase 14 CI runs the auth E2E tests against `oauth2-mock-server`.
