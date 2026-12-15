# Phase 11: Admin audit log

**Date:** 2026-12-15
**Status:** code complete for the admin audit log, which is one part of Phase 11. `npm run lint`, `npm run typecheck`, `npm test` and `npm run test:e2e` all pass on the developer's machine against the local database. The staleness setting and history on read pages are still to do.

The branch is stacked on `rbac` (#64, sign-in to read the Hub), which is stacked on `editor-sign-in` (#63, Google sign-in in the app). Merge those first.

## Done when

- After an edit, history shows the previous value: met. An admin opens a change at `/admin/audit/:id` and sees each changed field before and after. Unit, integration and Playwright tests cover it.
- The "Last updated" date changes: already met by Phase 7b ("Last edited by" on read pages).
- axe passes: met for `/admin/audit` and one entry (`signed-in-accessibility.spec.ts`).

## What was built

- `GET /admin/audit`: every change to any record, newest first, 50 a page, with Previous and Next links (`?page=`). Each row shows when, the record ("Tool: Slack"), the change (created, changed or deleted), who, and a link to the entry.
- `GET /admin/audit/:id`: who made the change, when, their email (or the system actor), the change summary, and a Field / Before / After table of the changed fields. Lists and objects are shown as JSON, and empty values as "None".
- A "View the audit log" link on `/admin/members`.
- `find(id)` and an `offset` on the audit log repository, and `entry(id)` and `offset` on the audit service.

## Key files

- `src/routes/admin.ts`: the two routes.
- `src/presenters/admin.ts`: `presentAuditLog` and `presentAuditEntry`.
- `views/admin/audit-log.njk` and `views/admin/audit-entry.njk`.
- `src/repositories/audit-log-repository.ts` and `src/services/audit/audit-service.ts`.

## Decisions

- **No new access code.** The pages sit under `/admin`, so the router's existing `requireRole("admin")`, `Cache-Control: no-store` and cross-site check cover them. Tests prove 401, 403 for viewers and editors, and 403 in test mode.
- **No new sign-in adaptor.** The pages only use `requireRole` and the actor, behind `EditorIdentityProvider`. Sign-in is already behind `SignInProvider` (#63), and the audit log stores the email, not anything specific to Google.
- **No migration.** The schema already stores the full row before and after. Ordering the whole table by `created_at` has no index (see Follow-ups).
- **Offset paging, with no total.** One extra row is fetched to know whether there is a next page. A page past the end, or a `page` that isn't a number, is page not found.
- **Full values, no diff.** Long values wrap and keep their line breaks (`.app-table--wrap`). A diff can come later if admins need one.
- **Admins see every type of record,** including contracts, suppliers and users (with emails). This is admin-only, as agreed with the developer.
- The presenter is tested through the rendered pages in `admin-routes.test.ts`, rather than in a separate presenter test.

## Steps to run on the host

```sh
npm run lint && npm run typecheck && npm test && npm run test:e2e
```

## Blockers and missing packages

No packages are missing. No blockers.

## Follow-ups

- Add an index on `audit_log (created_at, id)` if the list is slow against migrated data. Check with `EXPLAIN ANALYZE` first (Phase 11, backlog).
- Filter the audit log by record type, record or person, and link a record's read or edit page to its history (backlog).
- A diff view for long text, such as page bodies (backlog).
- The staleness setting and history on read pages (Phase 11).
