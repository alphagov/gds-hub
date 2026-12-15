# Plan: remove editing and preview for long-form pages (read-only pages)

Status: plan only, nothing implemented. Local note, not for commit (see "Housekeeping").

## Context

Long-form content (the `pages` table: policy, service_guide, guidance, general, whats_new) will move to a separate repo of `.md` files. A later chunk of work will pull those files into the database (API or webhook), where they stay viewable and searchable. Nobody will edit or preview long-form pages in the Hub.

Editing and preview stay for tools, instances, vendors and services.

**This chunk:** remove the browser edit and preview paths for `pages` only. Reading stays exactly as it is. The sync itself is out of scope.

## What exists today (findings)

- `pages` is one of five entries in `EDIT_ENTITIES` (`src/editing/entities.ts`, the `pages:` entry, lines about 171 to 264). It is the **only** user of the `markdown` field kind.
- `src/routes/edit.ts` is generic over entity keys. It has two page-specific lines: `data.kind === "pages"` (about line 369 and 370) feeding `notShownToReaders` and `draft` into the preview presenter.
- `src/services/editing/preview-service.ts` has a `case "pages"` branch, `blankPage`, `sectionOf`, `ownerChosen` (team owning a page) and the `ContentService` and `catalogue` dependencies it needs for them.
- `src/presenters/preview.ts` has the `pages/content-page.njk` variant, the `notShownToReaders` and `draft` options, and the `presentContentPage` import.
- `EditEntityKey` and `EditRepositoryName` unions include `"pages"`. `createEditService` takes a `pages` repository.
- Read side is separate and untouched: `routes/content.ts`, `services/content`, `repositories/content-read-repository.ts`, `presenters/pages.ts`, `views/pages/content-page.njk`, `content-listing.njk`, `rendered-markdown.njk`, `lib/markdown.ts`.
- `repos.pages` (the audited write repository in `src/repositories/index.ts`) is also used by the data migration loader and the seed. Those are the current writers and the future sync will be one too, so **it stays**.
- Edit and preview tests that mention pages: `test/e2e/editing.spec.ts` ("an editor adds a policy...", "a draft page is saved but not shown...", others), `test/e2e/preview.spec.ts`, `test/e2e/accessibility.spec.ts` (`/edit/pages/new`), `test/unit/editing/{edit-form,edit-routes,preview-routes,preview-service,edit-fixtures}`, `test/integration/{edit-service,preview}.test.ts`.
- `README.md` says editors can "add, change and delete pages, tools, ..." and has a link to `docs/editing.md`, which does not exist in the repo (already broken, mention only).
- Nothing in the schema needs to change. No migration in this chunk.

## Design decisions

1. **Remove `pages` from the editable entities, rather than adding a "read-only" flag.** The registry is meant to be configuration. If `pages` is not in it, `/edit/pages`, `/edit/pages/new`, `/edit/pages/:id`, `/edit/pages/:id/delete` and `/edit/pages/preview` all fall through to the existing not-found handling, with no extra route code. Check this in the route tests rather than assume it.
2. **Keep the write repository `repos.pages`.** Only the browser edit path goes. Audit behaviour for loader, seed and the future sync is unchanged.
3. **Remove the page-specific preview code, not just stop reaching it.** Dead branches in `preview-service`, `presenters/preview.ts` and the route are removed so the code matches the behaviour. The generic preview mechanism (signing, payload, routes) stays for the other four kinds.
4. **Draft status still matters on the read side.** `status`, drafts and the `published` filter in `content-read-repository.ts` stay. The sync decides what to do with them later.
5. **Fail closed on old links.** A bookmarked `/edit/pages/...` gives the normal 404, with no redirect.

## Steps (tests first where practical)

1. **Tests that define the new behaviour**
   - Unit (`edit-routes`): `/edit/pages`, `/edit/pages/new`, `/edit/pages/:id`, `/edit/pages/:id/delete` give page not found for GET, and POST writes nothing. Same for `POST /edit/pages/preview`, `/edit/pages/preview/save` and the preview continue path (check exact paths in `routes/edit.ts`).
   - Unit: `/edit` index lists tools, instances, vendors and services and does not list pages.
   - Unit: the registry has exactly those four keys.
2. **Remove pages from editing**
   - `src/editing/entities.ts`: delete the `pages` entry, remove `"pages"` from `EditEntityKey` and `EditRepositoryName`, drop unused imports (`PAGE_TYPES`, `READER_PAGE_TYPES`, `CONTENT_STATUSES`, `pageFields` if nothing else uses them).
   - `src/services/editing/edit-service.ts`: drop `pages` from the repositories it takes. Update `server.ts` wiring and `createEditService` callers.
   - `src/routes/edit.ts`: remove the `data.kind === "pages"` lines.
3. **Remove pages from preview**
   - `preview-service.ts`: delete `case "pages"`, `blankPage`, `sectionOf`, `ownerChosen`, and the `content` dependency and imports if nothing else uses them. Check whether `createPreviewService(catalogue, content, ...)` in `app.ts` can drop its `content` argument.
   - `presenters/preview.ts`: remove the pages variant and the `notShownToReaders` and `draft` options and their rendering.
   - Remove any preview view-model or template pieces only the pages preview used (check `views/edit/` and `view-models.ts`).
4. **`markdown` field kind** (`entities.ts`, `form.ts`, `presenters/edit.ts`, `views/edit/form.njk`) is now unused. See open question 1.
5. **Update and delete tests** that covered the pages edit and preview (list above). Keep the generic coverage by pointing those tests at a remaining kind, such as vendors or tools, so edit and preview behaviour (stale update, validation errors, tampered payload) is still covered. Remove `/edit/pages/new` from the accessibility list. Add a read-side test confirming a seeded policy and guide still render at their addresses and are still no-edit (no edit links on content pages).
6. **Docs**
   - `README.md`: editing sections list tools, instances, vendors and services only. Note that long-form pages are no longer edited in the Hub.
   - `docs/build-plan.md`: add a short note that page editing and preview (Phases 8 and 9) no longer cover pages, and that a later phase adds the sync from the content repo. Needs the developer's agreement on wording.
   - `docs/backlog.md`: add the sync (API vs webhook, auth of the call, front matter mapping to `pages` columns, slug and redirect handling, deletion of removed files, search indexing) as a future item.
   - Per the working agreement: write `docs/progress/progress-phase<N>.md` once the phase number is agreed (open question 3).
7. **Finish in the project order:** lint, typecheck, test, test:e2e green; phase-handover; security-scan (findings in the conversation only); pre-commit-review; commit message, no commit.

## Out of scope

- Fetching or syncing `.md` files, any webhook or API, and any credentials for it.
- Schema changes. Dropping `pages` columns such as `status` or `ownerName` waits for the sync design. Any later removal must follow the two-step rule in CLAUDE.md.
- Search changes, and the migration loader's treatment of built HTML pages.
- Anything about roles or sign-in.

## Risks and checks

- **Hidden coupling:** other code may import the `pages` entry or page-only helpers (`pageFields`, `READER_PAGE_TYPES`). `READER_PAGE_TYPES` is also used by the read side, so it stays. Run `npm run typecheck` and lint after each step to find leftovers.
- **Test mode warning and `EDIT_MODE`:** the test-mode warning text, `PREVIEW_SIGNING_SECRET` and the README setup still apply to the remaining kinds, so none of that changes.
- **Public repo:** this change adds no config, no secrets and no CI changes. The security scan should still confirm the not-found behaviour of `/edit/pages/*` does not expose content or skip the editor check (the not-found for unknown kinds should come after `requireEditor`, not before it, so confirm which order the current routes use).
- **Cache:** `/edit/*` responses stay `no-store`. Removed routes should too, if they pass through the same middleware.

## Open questions for the developer

1. **`markdown` field kind:** remove it now (clean, nothing uses it) or keep it for tools that may need rich text later? Recommendation: remove it. It is easy to restore from git, and unused paths still need tests and a security review.
2. **Draft pages:** should the read side keep showing only `published` pages? Recommendation: yes, unchanged for now.
3. **Phase label:** is this a new phase (for example "Phase 6b" or a new number) or part of Phase 8, so the progress file and handover are named correctly?
4. **Existing data:** after this change, pages created through test-mode editing in local databases can only change through the loader or seed. Is that fine, given `db:reset` already refuses databases with test-mode edits?

## Housekeeping

- This file is untracked but not git-ignored, so it shows in `git status` and could be committed by accident. `.gitignore` already ignores `phase7-plan.md` and `infrastructure-plan.md` in the same way. I haven't touched `.gitignore`. Either add a line for this file, or delete it once the work is done.
