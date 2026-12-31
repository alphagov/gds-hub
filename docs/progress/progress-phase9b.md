# Phase 9b: Read-only long-form pages

**Date:** 2026-12-14
**Status:** code complete. Lint, typecheck, `npm test` and `npm run test:e2e` all pass in the sandbox (checked 2026-12-31).

## Done when

The Phase 9b **Done when** list in `docs/build-plan.md` is met, and the tests pass:

- `/edit/pages` and everything under it fall through to page not found: the `pages` entry is gone from `EDIT_ENTITIES`, and the routes only know the keys in it. `edit-routes.test.ts` checks GET and POST for each address, and that `writes` stays empty.
- The edit index, the preview service and the presenters cover tools, instances, vendors and services only.
- Read pages no longer filter on `status`.
- The `markdown` field kind is removed.

## What was built

- Removed the `pages` entry, the `markdown` field kind (`MarkdownField`, its form parsing and its textarea) and the `publishedAtField` setting with `withPublishedAt`, which only pages used.
- Removed the pages case from the preview service (`blankPage`, `sectionOf`, `ownerChosen`), the `pages/content-page.njk` preview variant and the "not shown to readers" and "Save draft" banner variants. The preview banner always says "Save".
- Read side: `ContentReadRepository` no longer filters on `pages.status`. Its methods are now `listPages`, `findPage` and `listServiceGuides` (were `publishedPages`, `publishedPage` and `publishedServiceGuides`).
- The seed's draft "On-call handbook" guide is now an ordinary published guide, so it shows on the service page, in the guidance list and in search.
- Tests: page editing and preview tests were removed or pointed at tools. New tests check that `/edit/pages/*` is not found (unit and e2e), that a page stored as `draft` is still listed and found, that the search view still hides a page whose status is not `published`, and that content pages have no edit links.
- Docs: README, `docs/editing.md` (the "Drafts" section is now "Long-form pages"), Phase 9b in `docs/build-plan.md`, `docs/backlog.md`.

## Key files

- `src/editing/entities.ts`, `src/editing/form.ts`, `src/presenters/edit.ts`
- `src/services/editing/edit-service.ts`, `src/services/editing/preview-service.ts`, `src/presenters/preview.ts`, `src/routes/edit.ts`
- `src/repositories/content-read-repository.ts`, `src/services/content/content-service.ts`
- `src/db/seed/seed-data.ts`, `src/db/schema/content.ts`, `src/db/schema/search.ts` (comments only)
- Tests: `test/unit/editing/*`, `test/unit/content-*`, `test/integration/content-read.test.ts`, `test/integration/schema.test.ts`, `test/e2e/editing.spec.ts`, `test/e2e/content.spec.ts`, `test/e2e/accessibility.spec.ts`

## Decisions

- **Remove `pages` from the registry rather than add a read-only flag.** The registry is configuration, so removal gives page not found everywhere with no route code. A bookmarked `/edit/pages/...` gets the normal 404, with no redirect.
- **Stop reading `status` in application code only.** The `search_index` view still has `WHERE status = 'published'`, and `pages.status` defaults to `published`, so nothing needs a migration. Whatever syncs pages must not write `draft`, or the page is readable but missing from search. The view and column change is two steps (see Follow-ups), as `CLAUDE.md` requires.
- **`pageFields.status` and `CONTENT_STATUSES` stay.** The data migration validates and writes pages through `pageFields` (a strict schema), so removing `status` would reject existing `migration-data/` records. They go with the column.
- **`repos.pages` stays.** The loader, the seed and the future sync write through it, so audit behaviour is unchanged.
- **The seed draft became a published guide** with new text, rather than being deleted, so the service page still has a guide to test with.
- **Versions: the audit log is the history.** A page is one row holding its latest content, so read pages and search can only show the latest version. Earlier versions are in `audit_log` (full row before and after, changed fields, actor, time, change summary), and the full history is in the content repository. This needed no schema change. `content-read.test.ts` checks that only the latest content is shown after two updates, and that the audit entries hold each earlier version. The sync must pass a change summary on every page write.
- **Test mode pages.** Pages created through test mode editing in a local database can now only change through the loader or the seed.

## Steps to check the phase

```sh
docker compose up -d db
npm run db:reset        # the seed changed (the on-call guide is published); ask before resetting a database you want to keep
npm run lint && npm run typecheck && npm test && npm run test:e2e
npm run check:no-migration-data
npm run check:no-aws-identifiers
```

## Blockers and missing packages

No packages need adding.

## Follow-ups

- **Content sync (a later phase, in `docs/backlog.md`):** API or webhook, authentication of the call, front matter mapping, slug and redirect handling, removed files, reindexing. It must pass a change summary on each write, so the audit log can be shown to people. It must write `status = 'published'`.
- **Remove `pages.status` (Phase 10 or the sync):** first recreate `search_index` without the status filter and release it, then drop the column and the `content_status` enum, and remove `status` from `pageFields`.
- **Phase 10:** `body_markdown` is indexed as raw markdown. Strip the syntax if results are noisy, and only run `ts_headline` on the top few results.
- **Developer:** agree the wording of Phase 9b in `docs/build-plan.md`. Delete `content-repo-plan.md` or add it to `.gitignore`, because it is untracked and could be committed by accident.
