# Progress log

A short summary of each completed phase. The full handover for each phase (what was built, key files, decisions, blockers and follow-ups) is in its own file, `docs/progress/progress-phase<N>.md`. The handover files for phases 0 to 6, 8, 9, 13a and 14 were removed in #46 (`b88550f`) and are in the git history. Some early summaries describe plans that later changed, and say so.

**The sandbox runs every check.** It has Node 24, a Linux `node_modules`, Chromium and the developer's database (see `CLAUDE.md`, Sandbox), so Claude Code runs lint, typecheck, `npm test`, `npm run test:e2e`, `db:generate` and the `check:` scripts itself. Only Terraform, AWS, Docker image builds and the real migration inputs need the developer's machine. Earlier phases were built before the sandbox could run Node, so their summaries say the developer ran the checks.

| Phase | Name                               | Date       | Status                                              | Handover                                                                         |
| ----- | ---------------------------------- | ---------- | --------------------------------------------------- | -------------------------------------------------------------------------------- |
| P0    | Foundations and tooling            | 2026-11-04 | Code complete                                       | removed in #46                                                                   |
| P1    | GOV.UK shell and SSR               | 2026-11-09 | Code complete                                       | removed in #46                                                                   |
| P2    | Schema, schema migrations and seed | 2026-11-10 | Code complete                                       | removed in #46                                                                   |
| P3    | Repositories and audit             | 2026-11-11 | Code complete                                       | removed in #46                                                                   |
| P4    | Read journeys                      | 2026-11-11 | Code complete                                       | removed in #46                                                                   |
| P5a   | Data migration: inventory          | 2026-11-11 | Code complete                                       | removed in #46                                                                   |
| P5b   | Data migration: load, verify       | 2026-11-12 | Code complete                                       | removed in #46                                                                   |
| P6    | Content pages                      | 2026-11-24 | Code complete                                       | removed in #46                                                                   |
| P8    | Web editing (test mode)            | 2026-11-25 | Code complete (JWT checks came in P7b)              | removed in #46                                                                   |
| P13a  | AWS first deploy (Part 1)          | 2026-11-26 | Code complete, running in development               | removed in #46                                                                   |
| P9    | Preview                            | 2026-11-27 | Code complete                                       | removed in #46                                                                   |
| P14   | CI/CD pipeline                     | 2026-11-30 | Code complete, deploying development                | removed in #46                                                                   |
| P7a   | User roles in the database         | 2026-12-09 | Code complete                                       | [progress-phase7.md](progress-phase7.md)                                         |
| P7b   | Editor access and last edited by   | 2026-12-10 | Code complete                                       | [progress-phase7.md](progress-phase7.md#part-b-editor-access-and-last-edited-by) |
| P9b   | Read-only long-form pages          | 2026-12-14 | Code complete                                       | [progress-phase9b.md](progress-phase9b.md)                                       |
| P10   | Search                             | 2026-12-14 | Code complete                                       | [progress-phase10.md](progress-phase10.md)                                       |
| P11   | Admin audit log                    | 2026-12-15 | Code complete, part of the phase                    | [progress-phase11.md](progress-phase11.md)                                       |
| P16bc | Content sync (this repository)     | 2026-12-18 | Code complete, switched off until the Lambda exists | [progress-phase16.md](progress-phase16.md)                                       |
| Other | Changes outside the phases         | 2026-12-23 | Code complete                                       | [below](#changes-outside-the-build-plan-phases)                                  |

## Phase 0: Foundations and tooling (2026-11-04)

- Express 5 and TypeScript (strict, ESM) skeleton with an app factory, Zod-validated config, a structured JSON logger behind a `Logger` interface, request IDs and `GET /health`.
- Vitest unit tests and a Playwright test for `/health`.
- Multi-stage Dockerfile on `node:24-alpine` and `docker-compose.yml` with `app` and `postgres:18-alpine`.
- The developer checked Vitest, the Docker image build and `docker compose up` on their machine. `@types/compression` was added afterwards.
- **Key follow-ups:** add `npm run check:no-migration-data` (and add it to the test workflow), choose a logging library, set `trust proxy` in Phase 13.
- **Pull request testing (added 2026-11-06):** `.github/workflows/test.yml` runs the checks on every pull request (see the README). The developer marks the three jobs as required checks in branch protection. See `progress-phase0.md` (removed in #46).
- **Security hardening (2026-11-06):** actions pinned to SHAs, `persist-credentials: false`, `npm ci --ignore-scripts`, Dependabot for actions, npm and Docker images. JWT verification is now a rule for Phase 8. Docker images pinned by digest. Outstanding: apply the repository settings, and change `@types/node` to `^24`.

## Phase 1: GOV.UK shell and server-side rendering (2026-11-09)

- GOV.UK Frontend 6.6 with Nunjucks server-side rendering (autoescape on). `layouts/base.njk` extends `govuk/template.njk` with the header, service navigation, a "Beta" phase banner, breadcrumbs and the footer. `content.njk` and `listing.njk` add overridable blocks.
- A typed render helper pairs each template with its view model. Section names, routes, asset URLs and error titles come from one place, `src/site-map.ts`, which the app and the tests share.
- Placeholder home and section pages. GOV.UK 403, 404 and 500 pages come from one central error handler. Unknown routes now get the HTML 404 page instead of JSON.
- A Content-Security-Policy with a per-request nonce for GOV.UK's inline script.
- Playwright runs everything with JavaScript on and off. axe (WCAG 2.2 AA tags) scans every route.
- **Verified by the developer:** lint, typecheck, Vitest and Playwright pass. See `progress-phase1.md` (removed in #46) for the layout blocks, view-model convention and how to add a route.

## Phase 2: Schema, schema migrations and seed (2026-11-10)

- Drizzle ORM schema in `src/db/schema/`, following the Section 6 data model and the developer's prototype schema, and checked against the current Hub's YAML structure (all inputs are in the git-ignored `db-reference-material/`). There are 16 tables:
  - **Catalogue:** `vendors`, `suppliers`, `tools`, `supplier_tools`, `contracts`, `ownership_levels`, `instances`, `capabilities`, `capability_tools`
  - **Organisation:** `product_team_services`, `product_team_service_instances`, `instance_capabilities`, `business_units`, `business_unit_product_team_services`
  - **Content and audit:** `pages`, `audit_log`
- No `admin_users`, `roles`, `active_admin_comments` or `versions`, and no credential columns (a test checks this).
- Five pg enums: `migration_status`, `engineering_or_business_tool`, `page_type`, `content_status` and `audit_action`.
- `bigint` identity keys throughout. `instances.target_ownership_level_id` and `business_units.parent_id` are now real `bigint` foreign keys.
- Section 6 additions: slugs on vendors and teams, `last_reviewed_at` (set by a person) alongside `updated_at`, flat `pages` with a globally unique slug, linked to a team, and `audit_log` with `before`, `after`, `changed_fields`, `actor_name` and `actor_subject`. `page_type` adds `whats_new` to Section 6's four values.
- `tools.vendor_id` and `instances.contract_id` are nullable. `instances.tool_id` was added, with a composite FK so that an instance's contract is always for the same tool.
- Hand-written `drizzle/0001_search.sql`: generated, weighted `search_vector` columns (A = title or name, B = summary or description, C = body) and GIN indexes on 8 tables (Section 6.4's six plus business units and ownership levels), plus the `search_index` UNION ALL view with `slug` and `snippet_source` (published pages only).
- `db:generate`, `db:migrate`, `db:seed` and `db:reset`. The seed is synthetic only and audited. The safety checks on reset and seed are in the README.
- `audit_log` is append-only (triggers in the hand-written `drizzle/0002_audit_log_append_only.sql`). Link columns must be `http` or `https` URLs, GitHub organisation names must be valid, and extra instance attributes must be text.
- Vitest integration tests (in `npm test`) create a throwaway database, migrate and seed it, and check foreign keys, RESTRICT and CASCADE, check constraints, the absence of credential columns and search ranking. CI now fails if the schema migrations are out of date with the schema.
- The developer generated `0000_init.sql` and ran the checks. See `progress-phase2.md` (removed in #46).
- **Open questions for Phase 5:** contracts need a supplier but the YAML has none; map the real migration status values; decide the primary business unit for teams in more than one unit.

## Phase 3: Repositories and audit service (2026-11-11)

- One typed data-access layer in `src/repositories`. `createRepository(table, entityType)` gives every data table `list`, `getById`, `getBySlug` (slug, or key where there's no slug), `create`, `update` and `remove`. `createRepositories(db)` binds them all, and its `transaction()` method groups several writes into one transaction.
- **Every write is audited in the same transaction.** The repository locks and reads the record as it was before, makes the change, sets `updated_at`, works out the changed fields and adds an `audit_log` entry. If the audit entry fails, the change is rolled back. An update that changes nothing writes nothing. Join-table rows the database would delete with a record are removed and audited first, and changes are dated by when they were made (not when their transaction started).
- `Actor` is `{ email, requestId? }`. `createActor` builds it from the editor's email (from the verified sign-in JWT; the plan then was a Lambda@Edge token, replaced by sign-in in the app), and `systemActor("data_migration")` gives `system:data_migration` for the migration. The email is stored as `actor_name` and `actor_subject`. `before` and `after` use camelCase field names.
- The audit service (`src/services/audit`) has `historyFor`, `recentChanges` and `lastUpdated`. The `ToolDetail` and `InstanceDetail` read models include contracts, suppliers, capabilities, ownership levels, and teams with their business units.
- `RepositoryError` reports failures by kind (`not_found`, `duplicate`, `in_use`, `invalid_reference`, `invalid_value`, `failed`), without the values involved.
- A lint rule stops anything outside `src/repositories` and `src/db` using the database.
- `audit_log.source_ip` was dropped (developer's decision). Nothing was deployed, so the schema migrations were squashed into a fresh baseline: `0000_init` (generated) plus the hand-written `0001_search` and `0002_audit_log_append_only`. Rebuild local databases with `npm run db:reset`. From now on schema migrations are append-only.
- The developer ran lint, typecheck and the tests, and they pass. See `progress-phase3.md` (removed in #46).

## Phase 4: Read journeys (2026-11-11)

- Read-only pages: home (capability groups), `/capabilities` and `/capabilities/:key`, `/tools` and `/tools/:slug`, `/instances/:slug`, `/vendors/:slug`, `/services` and `/services/:slug`, and `/business-units/:key`. They are built by routes, then the catalogue service, then the repositories. Presenters turn read models into typed view models, and templates only loop and test conditions.
- The tool page shows each instance with a `govukDetails` for Getting access, Authentication, User provisioning and Escalation contact. A `govukTag` shows its migration to DSIT identity. Access instructions are 3 clicks from the home page.
- Breadcrumbs on every page except home. The service navigation marks the page's section, including on instance, vendor and business unit pages.
- A left-hand contents on every page except error pages: capability groups and capabilities in weight order, without hidden ones (developer's decision). It's always shown on desktop, and opens and closes in a `govukDetails` on small screens, without JavaScript.
- New read models for capabilities, products, teams and services, business units, vendors and the services directory. Weights are respected throughout.
- Unknown or malformed slugs show the 404 page. Playwright covers the journeys and the contents on large and small screens, and axe scans every page type.
- CI migrates and seeds the e2e database. The seed gained weights and a hidden capability.
- The server's database pool has a connection timeout (5 seconds) and a statement timeout (10 seconds), so a slow database gives the 500 page instead of holding requests open. Idle connection errors are logged rather than stopping the server.
- The developer ran `npm run db:reset`, `npm run format` and the checks, and they pass. See `progress-phase4.md` (removed in #46).

## Phase 5a: Data migration inventory and extractor (2026-11-11)

- Tooling for the Hub data migration, from two plain folders outside the repo: the built HTML (`HUB_BUILD_DIR`) and the YAML data files (`HUB_DATA_DIR`). The old Hub's page sources aren't used, so the same tooling can later run against the built site in S3.
- `npm run migrate:inventory` accounts for every built page and data file, and reports pass or fail for each kind of input (`content`, `yaml`, `listing`, `redirect`, `unknown`).
  - Pages rendered from YAML are matched to their records and only become redirects, so nothing is migrated twice.
  - Hand-written pages are converted to markdown from the content area only, with links and image paths rewritten. Anything markdown can't show is flagged for manual review.
- YAML records are validated with shared Zod schemas, and every problem is collected. Each tool gets a placeholder instance, and a contract if it has commercial fields.
- Reports and logs hold paths, keys, counts and warnings only, never content.
- Tested on synthetic fixtures in the repo. The developer ran the inventory against the real Hub on their machine, and every kind of input passes with no validation issues. 11 items need manual review.
- Part b adds the loader, redirects, verify and `docs/migration.md`, which lists the manual steps. See `progress-phase5.md` (removed in #46).

## Phase 5b: Data migration loader, redirects and verify (2026-11-12)

- The migration reads its inputs from local folders or S3 (`s3://bucket/prefix/`) through the same code, so the run in AWS is the local command run as a one-off ECS task. Reports can go to S3 too.
- `npm run migrate:load` loads the plan through the repositories as `system:data_migration`, in one transaction. The rules it follows (dry run by default, edited records skipped, which databases it accepts) are in the README and `docs/migration.md`.
- `npm run migrate:verify` checks the database against the inputs and compares the new pages and redirects with the old site, using the app itself.
- A `redirects` table, served by a middleware on page not found. Real pages always win. `contracts.supplier_id` is now nullable.
- `docs/migration.md` lists every manual step, including the AWS run and the cut-over checklist.
- The tests were written first and agreed with the developer. The developer ran the checks, and migrated the real Hub into a local database and verified it, on their machine.
- `docs/migration-validation.md` lets reviewers run the whole migration on the synthetic fixtures, with the exact results to expect. See `progress-phase5.md` (removed in #46).

## Phase 6: Content pages (2026-11-24)

- `/policies`, `/policies/:slug`, `/guidance` and `/guidance/:slug` show published pages only. Guidance covers the `guidance` and `service_guide` page types, because the migration sends both there. A draft, a page of another type or a malformed slug gives the page not found page, and old addresses still redirect afterwards.
- `src/lib/markdown.ts` renders markdown with `marked`, sanitises it with a strict `sanitize-html` allow-list, then adds GOV.UK classes and heading ids. Its `SafeHtml` type is only made there, and one template partial outputs it. Tests fail if `| safe` appears anywhere else.
- Each page shows its owner (linked to the owning team when there is one), contact, last reviewed date ("Not recorded" if none) and an "On this page" list from the h2 headings. A service page lists its team's published service guides.
- New content repository, content service and presenters, following the catalogue's layers. `createApp` takes a `content` dependency.
- The XSS tests cover around 50 attack inputs. Playwright covers the seed journeys, and a second app on a database loaded from the migration fixtures (`gdshub_e2e_migrated`) covers a migrated policy, guidance page and service guide, and their old addresses. axe scans every new page type, with and without JavaScript.
- Out of scope, by decision: `/whats-new/:slug` and `/pages/:slug`. Migrated redirects to them still show page not found, and `migrate:verify` lists them under `waitingForPhase6`.
- The tests were written first and agreed with the developer. Lint, typecheck, Vitest and Playwright pass in the sandbox. See `progress-phase6.md` (removed in #46).

## Phase 8: Web editing in unauthenticated test mode (2026-11-25)

- Editors can add, change and delete pages, tools, instances, vendors and products, teams and services at `/edit`, using GOV.UK forms that work without JavaScript. Every change goes through a repository, so it creates its audit entry in the same transaction.
- **Editing does not check who is signed in.** It is off by default (see the README's Editing and sign-in), and every audit row is recorded as `system:unauthenticated_test_mode`. This is a deliberate exception to the JWT rule in `CLAUDE.md`, so the app can be released before Phase 7. The plan's JWT items were still to do then (since done in Phase 7b).
- Who is editing is decided by one swappable provider (`EditorIdentityProvider`). A provider that verifies a sign-in JWT can replace test mode by changing `src/server.ts` (since done: see Phase 7b and sign-in in the app, below). See [docs/editing.md](../editing.md).
- A form sends back when the record was loaded, so a save over someone else's change is refused (409) and nothing is overwritten. Cross-site writes are refused, and every `/edit/*` response is `no-store`.
- Each kind of record is configuration in `src/editing/entities.ts`, so adding one needs no new code.
- Lint, typecheck, Vitest, Playwright (with and without JavaScript, including axe) and `check:no-migration-data` pass in the sandbox. See `progress-phase8.md` (removed in #46).

## Phase 9: Preview (2026-11-27)

- Every edit form has a Preview button. It shows the real page with the typed values in place of the saved ones, a banner saying nothing is saved, and `noindex, nofollow`.
- Preview never writes. The banner offers save and publish, which saves through the normal edit service and audit entry, or continue editing, which gives the form back as it was typed.
- The values travel in a signed payload tied to the actor and the record (in test mode everyone is the same actor). It is refused if it was changed, has expired (30 minutes) or was made for another actor or record, and the values are checked again when saved.
- `PREVIEW_SIGNING_SECRET` is now needed when `EDIT_MODE=test`. The Terraform doesn't set it yet.
- Run `test:e2e` against `gdshub_e2e_seed`, not the general development database. The preview e2e tests no longer depend on the other project's writes.
- The JWT checks from Phase 8 are still to do (since done in Phase 7b). See `progress-phase9.md` (removed in #46).

## Before Phase 2: inputs to request

Supplied on 2026-11-10 in `db-reference-material/` (git-ignored) and used in Phase 2. The original request is kept below for reference.

The Phase 2 schema needs two inputs from the developer. They don't exist yet. When the Phase 2 session starts, check whether they've been supplied. If not, ask for them before proposing a plan, and don't design the schema without them.

- A structure-only summary of how the current static Hub is built. It should cover YAML files and fields, implied relationships and their cardinality (for example, tools used by more than one team), how templates combine data into pages, URL patterns and rough counts. Invented example values only.
- The developer's prototype schema, written in Ruby, to use as a starting point and translate to Drizzle. Where it differs from the relationships the YAML data implies, record the decision in the Phase 2 handover.

## Phase 13a: Running the app on AWS, Part 1 (2026-11-26)

- Terraform for the development account (network, RDS, secrets, ECR, IAM, WAF, Express service and migration task definitions, ARM64), applied except the Express service.
- The app builds its database URL from `DATABASE_*` parts with `sslmode=verify-full`. The image carries the RDS CA bundle (pinned SHA-256) and `drizzle/`.
- New `TRUST_PROXY_HOPS` setting, which development sets to 2 (CloudFront and the load balancer).
- CloudFront in front of the Express service (added 2026-11-27): the IP allow-list moved to a global web ACL, and the regional web ACL now only admits requests carrying CloudFront's secret origin header. Pages aren't cached; `/assets/*` is.
- The manual first-deploy steps are in the phase file. The deploy workflow (Part 2) doesn't exist yet.
- `docker build`, Terraform and AWS CLI steps are run by the developer. See `progress-phase13a.md` (removed in #46).

## Phase 14: CI/CD pipeline (2026-11-30)

- Pull requests from this repository run a read-only `terraform plan` in AWS (CodeBuild). A merge to main runs the full tests, then builds the image, applies the schema migrations, deploys and smoke tests the development environment, also in CodeBuild.
- The workflows reach AWS only through official actions (`aws-actions/configure-aws-credentials` and `aws-actions/aws-codebuild-run-build`). Their only shell steps are the Terraform checks (`terraform fmt` and `validate`, run in GitHub first, without secrets, including for Dependabot's pull requests), apart from `changes.yml`, which installs dependencies and runs an npm script. The skip rule (`.github/release-paths`) is in the README. The workflows start the builds and report pass or fail, and hide the build's logs because the repository is public. No AWS keys are stored: they sign in with OIDC through the `development-plan` and `development` GitHub environments.
- What the builds run is in `.codebuild/plan.yml` and `.codebuild/deploy.yml`, as plain commands. Terraform owns both images again, and the deploy applies the schema migration task's image first, runs the schema migration, then gives the service its image.
- IAM, the CodeBuild pipeline and the account bootstrap moved to a separate private infrastructure repository, with its own reviewed workflows. The development stack reads the runtime role ARNs from SSM Parameter Store. The existing roles and the data migration input bucket were handed over with `import` and `removed` blocks, without being destroyed, and the cut-over is applied. The deploy role can't write IAM.
- Editing is on in development in test mode, with the preview signing secret from Secrets Manager, so it can be tried before sign-in is delivered.
- If the smoke test fails, the deploy puts the service back on its previous image and fails.
- Deploys shorten Express Mode's canary waits from 3 minutes to 1 and use quick target group health checks and a short drain (2026-12-04), set by the deploy build from the environment's `rollout` values. That makes a deploy about 6 minutes faster. The canary's alarm rollback has a minute at each step, so at most it catches an obvious failure; the smoke test and rollback are the rest of the protection.
- Rolling back is re-running an earlier Deploy run, which reuses that commit's image.
- `test.yml` gained a Docker build job, and `npm run check:no-aws-identifiers` fails if a tracked file holds an AWS account ID in an ARN or an ECR registry address.
- Terraform `fmt`, `validate` and `plan` pass on the developer's machine, and the hand-over is applied. The workflows run for the first time on this branch's pull request and merge. The first-run checks are in `progress-phase14.md` (removed in #46).

## Phase 7a: User roles in the database (2026-12-09)

- A `user_role` enum (`viewer`, `editor`, `admin`) and a `users` table keyed on a lower-case email address, with an optional display name. It holds no credentials.
- Migration `0005` only adds an enum and a table, so it works with the code that is still running during a deploy. It was written by hand, and `db:generate` has since confirmed it (no schema changes).
- A `users` repository, so every change is audited in the same transaction. The synthetic seed adds three example people, one in each role, and `db:reset` covers the new table.
- Nothing reads the roles yet: sign-in for every user comes later, so there is no `requireRole`, members screen or identity change. The next steps are in `docs/backlog.md`.
- Lint, typecheck, Vitest and Playwright pass. See [progress-phase7.md](progress-phase7.md#steps-to-check-the-phase).

## Phase 7b: Editor access and "last edited by" (2026-12-10)

- `EDIT_MODE=jwt` verifies the sign-in token on every `/edit/*` and `/admin/*` request (planned as a Lambda@Edge token, then replaced by sign-in in the app) and reads the person's role from `users`. No valid token is 401, a viewer or unknown role is 403, `/edit` needs `editor` and `/admin` needs `admin`.
- Admins manage members at `/admin/members`. They can't remove or demote themselves or the last admin, and every change is audited.
- Read pages for one record say "Last edited by <name> on <date>", or only the date when the change has no name or the system made it.
- `npm run dev:token` makes local tokens, and `npm run grant-admin` makes the first admin. The token spec is in [docs/editing.md](../editing.md).
- Lint, typecheck, Vitest and the new Playwright tests pass. 4 older content tests fail only against the developer's out-of-date local database. See [progress-phase7.md](progress-phase7.md#part-b-editor-access-and-last-edited-by).
- Still to do then: sign-in and the infrastructure settings. Both are done (see below).

## Phase 9b: Read-only long-form pages (2026-12-14)

- Long-form pages (the `pages` table) are no longer edited or previewed in the Hub. Their markdown will live in a content repository and be synced into the database later. `/edit/pages/*` gives page not found.
- Removed the `pages` entry from the edit registry, the `markdown` field kind, `publishedAtField`, and the pages preview (banner variants, `blankPage`, `sectionOf`, `ownerChosen`). Editing and preview now cover tools, instances, vendors and services.
- Read pages show every page in the database. The app no longer reads `pages.status`, and the content read repository methods lost their `published` names.
- `search_index` still filters on `status = 'published'` and the column still defaults to it, so no migration was needed. Dropping the view filter and the column is a two-step follow-up, and the sync must not write `draft`.
- The seed's draft guide is now published. Tests were moved onto tools, and new tests cover the not-found routes, a stored draft still being shown and the search view filter.
- Lint, typecheck, `npm test` and `npm run test:e2e` pass. See [progress-phase9b.md](progress-phase9b.md).

## Phase 10: Search (2026-12-14)

- `/search?q=` searches tools, instances, vendors, capabilities, services, business units and policies, guidance and service guides in one ranked list, each result labelled by type. Title matches rank above summary matches, which rank above body matches. Matching words are marked in a snippet.
- One full-width search box, an input and a button, is in the layout below the navigation on every page (not a menu item). It is a plain `GET`, so it works without JavaScript. The results page shows an h1 "Search results", an h2 with the number of results and the list. A query under two characters (trimmed) is not searched: the server returns 400 with the GOV.UK error summary and inline error, and with JavaScript on a small script shows the same error and sends no request.
- A "Filter by type" drop-down (one choice, default All, listed from the kinds that have results) sits directly under the search box and limits results to one type. With a type chosen and no words, the page lists everything of that type (browse mode). Matched words are also marked in result titles, and each result has a small grey type label. Migration `0008` adds a `kind` column to `search_index` for it.
- A search repository is the only code that reads `search_index`; a search service maps each type to its page address, and a compile error stops a new searchable type without one. Contracts and suppliers stay out.
- Migration `0006` recreates `search_index` without the `published` filter and adds the page type, so results link to the right address. This is step one of dropping `pages.status`.
- Lint, typecheck, Vitest, Playwright and the migrations pass. The p95 benchmark (in `npm test`): p95 58.2 ms, median 42.7 ms over 160 searches of 3,000 pages (limit 200 ms). See [progress-phase10.md](progress-phase10.md).

## Phase 11: Admin audit log (2026-12-15)

- Admins see every change to any record at `/admin/audit`, newest first, 50 a page, linked from `/admin/members`.
- Each change opens at `/admin/audit/:id`: who, when, the summary, and each changed field before and after.
- The pages use the existing `/admin` role check and `no-store`, so there is no new access code. Viewers and editors get 403.
- There is no migration and no new dependency. The repository gained `find(id)` and an `offset`.
- Stacked on `rbac` (#64) and `editor-sign-in` (#63). Lint, typecheck, Vitest and Playwright pass. The staleness setting is still to do. History on read pages was added afterwards (see below). See [progress-phase11.md](progress-phase11.md).

## Phase 16, parts b and c: content sync (2026-12-18)

- The regional WAF allows only `POST /internal/content-sync` with the sync header, and blocks every other `/internal` path. CloudFront blocks `/internal/*`. All new AWS resources are in `gds-hub-infra`.
- `POST /internal/content-sync` checks an ES256 KMS-signed token with `node:crypto` and queues a run (202). It is mounted only when every `CONTENT_SYNC_*` setting is given.
- The endpoint is rate limited for each client address with `express-rate-limit` (new dependency, added 2026-12-21), and answers 429 over the limit.
- The service checks the manifest against the signed hash and records the token ID with the run, so a retry after a failed S3 read still works. It applies each run in the background, in one audited transaction, as `system:content_sync`.
- The planner creates, updates, moves and removes only content-repository pages, with a removal limit. A reset puts back pages changed in the database, production never accepts a reset, and redirects can't loop.
- Migration `0010` adds `content_sync_runs` and `content_sync_seen_jtis`.
- Images (DX-395): the sync copies them to a private assets bucket and rewrites page links, and the app serves them at `/content-assets/*` to people who are signed in. CloudFront no longer forwards to the bucket. See [progress-phase16.md](progress-phase16.md#images-dx-395).
- The service module and development stack can pass the `CONTENT_SYNC_*` settings to ECS, reading the bucket names from SSM. It is switched off until the Lambda and its signing key exist: see [progress-phase16.md](progress-phase16.md).
- Not built: CloudFront invalidation (pages aren't cached) and the Lambda's code (missing packages).
- Lint, typecheck, `npm test` and `npm run test:e2e` pass in the sandbox. Terraform is run by the developer. See [progress-phase16.md](progress-phase16.md).

## Changes outside the build-plan phases

Merged work from 2026-12-02 to 2026-12-23 that wasn't a phase of its own, so has no handover file. The commit messages have the detail.

- **Change summaries (2026-12-02):** every edit form has an optional "What you changed" box, saved as the audit entry's change summary.
- **Change history on read pages (2026-12-17):** read pages for one record end with a change history of its latest 20 changes, with the value before and after for each field on its edit form. Emails and system actors are never shown.
- **Google sign-in in the app (#63, DX-387, 2026-12-18):** the app signs people in with Google itself (OIDC with PKCE, state and nonce) and sets its own `HUB_SESSION` cookie, replacing the planned Lambda@Edge. The permission-denied page offers sign-out. See [docs/editing.md](../editing.md#signing-in-with-google).
- **Sign-in to read (#64, 2026-12-18):** with sign-in set up, everyone signs in to read the Hub. Editors and admins sign in again after 3 hours, readers after 8.
- **The new Hub's look (2026-12-18):** restyled to follow the old Hub, with full-width pages, a sidebar listing the site's sections, a blue header and a home page with one card per capability group.
- **Development on Google sign-in (2026-12-23):** the service module's `edit_mode` (`off`, `test` or `jwt`) replaced the test-mode switch, and development uses `jwt`, with its secrets from Secrets Manager.
- **Least-privilege database users (2026-12-23):** migration `0009` adds `hub_app` and `hub_ecs_task_role_assignment`, and `DATABASE_AUTH=iam` signs in with an RDS IAM token. The service still uses the master user until a later deploy (`docs/backlog.md`).
- **mise (2026-12-22):** `mise.toml` pins Node and has tasks for the database, `db:reset` and `npm run dev` (see the README).
- **Checks on 2026-12-31:** lint, typecheck, `npm test` (1,706 tests) and `npm run test:e2e` (247 passed, 8 skipped by design) all pass in the sandbox, as does `db:generate` (no schema changes).
