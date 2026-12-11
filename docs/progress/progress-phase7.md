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
