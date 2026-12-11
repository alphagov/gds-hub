# Phase 7, part a: user roles in the database

**Date:** 2026-12-09

**Status:** code written, with the checks not yet run. `npm run lint` and `npm run typecheck` pass in the sandbox. `npm test`, `npm run test:e2e`, `npm run check:no-migration-data`, `npm run check:no-aws-identifiers` and `npm run db:generate` could not run in the sandbox, because its `node_modules` has the Mac `esbuild` and `rolldown` binaries and no Postgres is running. The developer must run them on the host (see "Steps to run on the host"). Nothing in the app's behaviour changes: no code reads the roles yet.

## Done when (from `docs/build-plan.md`)

Phase 7 is still listed under "Future (not MVP)" and has no **Done when** list. This part was narrowed by the developer to: the roles exist in the database, and nothing more. That is met in code, with the tests written but not run.

## What was built

- **A `user_role` enum** (`viewer`, `editor`, `admin`, lowest to highest) and a **`users` table** in `src/db/schema/identity.ts`: `id`, `email`, `display_name` (optional), `role` (default `viewer`) and the usual timestamps. It holds no credentials.
- **The email is the key.** It must be lower case, must look like an email address (the same loose rule as `createActor`), and is unique. The lower-case check means one person can't be added twice by changing the case, and a `system:` actor can never be a user.
- **Schema migration** `drizzle/0005_quiet_wardens.sql`. It only adds an enum and a table, so it works with the code that is still running during a deploy.
- **A `users` repository** (`repos.users`), so every create, update and delete writes an `audit_log` row in the same transaction, with entity type `user`.
- **Synthetic seed users:** three people on `example.com`, one in each role, each with a create audit entry. `users` is also in `APP_TABLES`, the entity types and the `db:reset` enum list, so reset and the "rows with no audit record" check cover it.
- **Tests, written first:** `test/integration/users.test.ts` (roles, uniqueness, case and format checks, audit entries, rollback, seed) and updated lists in `test/integration/schema.test.ts`.
- **A lint fix outside the phase:** `test/unit/data-access-imports.test.ts` failed lint because ESLint 10 types `calculateConfigForFile` as `any`. The result is now cast to a typed shape. The behaviour is the same.

## Key files

- `src/db/schema/identity.ts`, `src/db/schema/enums.ts`, `src/db/schema/index.ts`
- `src/db/entity-types.ts`, `src/db/tables.ts`, `src/db/reset.ts`
- `src/db/seed/seed.ts`, `src/db/seed/seed-data.ts`
- `src/repositories/index.ts`
- `drizzle/0005_quiet_wardens.sql`, `drizzle/meta/0005_snapshot.json`, `drizzle/meta/_journal.json`
- Tests: `test/integration/users.test.ts`, `test/integration/schema.test.ts`

## Decisions

- **Roles are only stored.** The developer said sign-in for every user comes later, so nothing checks a role yet: no `requireRole`, no change to `EditorIdentityProvider` or `Actor`, no members screen, no new config. `CLAUDE.md`'s Identity rule still says not to add `requireRole` or `role_assignments`, and it was not edited. The developer changes it when the role checks are built.
- **`viewer`, not `user`.** The lowest role is `viewer`. The enum is called `user_role` and the table `users`, because they describe people, not the role. Enum values can't be removed or renamed later, so these three are final.
- **`users` keyed on email, not `role_assignments`.** With no identity provider, the email is the only key, and one row per person with one role is enough. An identity provider that needs tenant and object IDs can add them in a later, additive migration.
- **Case rule in the database.** A check that the email is already lower case, plus a plain unique constraint, rather than a unique index on `lower(email)`. Writers must lower-case the address first (`createActor` already does).
- **Seed users are for local use and CI only.** `db:seed` still refuses a database that has data, and the deploy never seeds, so the deployed development database gets an empty `users` table. The developer decided how to handle a first admin there later.
- **Migration files were written by hand.** `npm run db:generate` couldn't run in the sandbox. The SQL, snapshot and journal entry follow the 0004 files' format and must be confirmed on the host.

## Steps to run on the host

```sh
docker compose up -d db
npm run db:generate   # must report no schema changes; if it writes anything, keep its output and delete the hand-written 0005 files
npm run lint && npm run typecheck && npm test
npm run db:reset && npm run test:e2e
npm run check:no-migration-data
npm run check:no-aws-identifiers
```

`db:reset` refuses a local database that has had a data migration loaded, or edits made in test mode (both are audited with a `system:` actor). If it refuses, drop the local database as the message says, or use a fresh one.

## Blockers and missing packages

No packages are missing. The sandbox's `node_modules` has Mac binaries only, so Vitest, Playwright, `db:generate` and the `check:*` scripts can't run there. Recreate the sandbox with `.sbx/claude-sandbox.sh --recreate` to get a Linux `node_modules`.

## Follow-ups

- **Phase 7, part b (in `docs/backlog.md`):** look a role up by email, add `requireRole` and apply it to `/edit/*`, add a members screen at `/admin/members` that can't remove the last admin, and add the one-off `grant-admin` task for the first admin in AWS. Update the Identity rule in `CLAUDE.md` and Phase 7 in `docs/build-plan.md` first.
- **Phase 7:** decide what a `viewer` can do beyond reading, and what role the test-mode editor has once roles are enforced.
- **Not done:** removing `ALLOW_UNAUTHENTICATED_EDITING`. The developer asked for it and no development environment needs it, but the change was blocked in the sandbox. It touches `src/config.ts` and its test, `docker-compose.yml`, `.env.example`, the README and the service Terraform.
- **Existing gap:** `db:reset` treats edits made in test mode as imported data, because their audit actor starts with `system:`. Not changed.

## Part b: editor access and "last edited by"

**Date:** 2026-12-10

**Status:** code complete. This session ran on the developer's Mac, not in the sandbox. `npm run lint`, `npm run typecheck`, `npm test` (1,284 tests, including the database tests), `npm run db:generate` (no schema changes), `npm run check:no-migration-data` and `npm run check:no-aws-identifiers` all pass. `npm run test:e2e`: 188 passed, 6 skipped and 4 failed. The 4 failures are in `content.spec.ts`. They come from the developer's local database, which was seeded before some seed data existed, and pass against a freshly seeded database. Run `npm run db:reset`, then `npm run test:e2e`, on the host to confirm.

### Done when

Phase 7b has no **Done when** list in `docs/build-plan.md` other than the one added this session. The plan for this part (`docs/plan.md`, steps 0 to 9) is met: token check, role checks, config and start-up, members pages, "last edited by", `dev:token` and `grant-admin`, end-to-end tests and docs. The one difference is that `require-role.test.ts` wasn't added, because `requireRole` is already covered in `test/unit/editing/editor-identity.test.ts`.

### What was built

- **`EDIT_MODE=jwt`.** `src/server.ts` uses `createJwtIdentity` with `createJwtVerifier` when the edit mode is `jwt`, and narrows by mode, so a missing setting can never fall back to test mode. The app doesn't start without the public key, issuer, audience and preview secret.
- **Members pages** at `/admin/members`, behind `requireRole(identity, "admin")`, with `no-store` and the cross-site write check. Admins can add someone (email, optional name, role), change a role and remove someone after confirming. The rules are in `src/services/admin/member-admin-service.ts`. Admins see a "Manage members" link on `/edit`.
- **"Last edited by"** on the tool, instance, vendor, service, policy and guidance pages, from `lastUpdatedBySlug` in the audit service, which runs alongside the page's own queries. It shows only the date when the change has no name, or when the system made it.
- **`npm run dev:token`** (local key pair in the git-ignored `.local-keys/`, issuer `gds-hub-local`, 8-hour tokens, refuses to run in production) and **`npm run grant-admin`** (audited as `system:grant_admin`).
- **End-to-end tests** against a third app with `EDIT_MODE=jwt`, on its own freshly seeded database `gdshub_e2e_signed_in`, with a key pair made for each run. They cover sign-in, viewer, editor and admin journeys and "last edited by", with and without JavaScript, plus axe on the members and sign-in error pages.
- **Docs:** `docs/editing.md` recreated (removed in #46, but still linked from the README, `CLAUDE.md` and the code) with the token spec, roles, members, `dev:token`, and `grant-admin`. Also updated the README, `docs/build-plan.md`, `docs/backlog.md`, `.env.example`, `docker-compose.yml` and a comment in `.github/workflows/test.yml`.
- **Lint fixes** in the part b tests written before this session (`jwt-verifier.test.ts`, `jwt-identity.test.ts`) and an unused `eslint-disable` in `actor.ts`.

### Key files

- `src/server.ts`, `src/app.ts`, `src/routes/admin.ts`, `src/routes/edit.ts`, `src/routes/catalogue.ts`, `src/routes/content.ts`, `src/routes/route-helpers.ts`
- `src/services/admin/member-admin-service.ts`, `src/services/audit/actor.ts`
- `src/presenters/admin.ts`, `src/presenters/last-edited.ts`, `src/presenters/edit.ts`, `src/view-models.ts`, `src/site-map.ts`
- `views/admin/*.njk`, `views/partials/last-edited.njk`, `views/layouts/base.njk`, `views/edit/index.njk`
- `src/editing/local-tokens.ts`, `src/db/scripts/dev-token.ts`, `src/db/scripts/grant-admin.ts`
- `playwright.config.ts`, `test/e2e/support/tokens.ts`, `test/e2e/support/serve-signed-in.ts`, `test/e2e/signed-in-*.spec.ts`
- Tests: `test/unit/admin-routes.test.ts`, `test/unit/last-edited.test.ts`, `test/unit/editing/local-tokens.test.ts`, `test/integration/member-admin.test.ts`, `test/integration/users.test.ts`

### Decisions

- **Self before last admin.** An admin can only ever be the last admin if they are the one making the change, so the "self" rule covers the normal case. The last-admin rule still matters for races, for example two admins removing each other at once. The admins are locked in the transaction (`lockAdmins`), and an integration test checks that one of two simultaneous removals is refused.
- **Links for your own row stay visible.** The admin's own row is marked "You". Trying to change or remove it shows the reason, rather than hiding the links without saying why.
- **Removing someone deletes their row.** They become a viewer. The audit log keeps their details.
- **The signed-in tests use their own database.** The developer's database can be seeded before the `users` seed existed, and `db:seed` refuses a database with data. A fresh database each run, like the migrated-content tests, means the tests don't depend on local state.
- **The e2e key pair lives in the environment.** Playwright loads its config in the runner and in each worker. The first load makes the pair and puts it in `process.env`, which the workers inherit. It is never written to disk.
- **"Last edited by" is optional in `createApp`.** Leave it out and the pages say nothing, so existing route tests didn't need changing. `server.ts` always passes the audit service, and a Playwright test checks the result.
- **`grant-admin` uses a `system:` actor**, as planned. As with edits in test mode, this makes `db:reset` refuse the database afterwards (logged in the backlog).

### Steps to run on the host

```sh
docker compose up -d db
npx playwright install chromium   # Playwright 1.65 needs Chromium build 1255
npm run db:reset                  # the local data is older than the seed; ask before resetting a database you want to keep
npm run lint && npm run typecheck && npm test && npm run test:e2e
npm run check:no-migration-data
npm run check:no-aws-identifiers
```

To try sign-in by hand: `npm run dev:token -- avery.admin@example.com "Avery Admin"`, add the printed lines to `.env`, restart the app and set the `TOKEN` cookie (see `docs/editing.md`).

### Blockers and missing packages

No packages are missing. Playwright's Chromium build 1255 isn't installed on the host (see Status).

### Follow-ups

- **Phase 7b, infrastructure (in `docs/backlog.md`):** build the new Lambda@Edge to the token spec and attach it to CloudFront. Add the `EDIT_JWT_*` settings to the service Terraform. Run `grant-admin` as a one-off task in development. Agree the token lifetime with the team.
- **Phase 7:** decide what a `viewer` can do beyond reading.
- **Later:** remove test mode and `ALLOW_UNAUTHENTICATED_EDITING` once every environment uses `EDIT_MODE=jwt`. Let `db:reset` accept databases whose only `system:` entries are from test mode or `grant-admin`.
- **Developer to decide:** whether to keep `docs/plan.md` (untracked) or delete it now that part b is built.
