# Phase 10: Search

**Date:** 2026-12-14
**Status:** code written, checks to run on the host. In the sandbox `npm run lint` (ESLint and Prettier) and `npm run typecheck` pass. `npm test`, `npm run test:e2e`, the new migration and the p95 benchmark could not run (see Blockers), so the developer runs them on the host. The p95 benchmark has been run there: **p95 58.2 ms** (limit 200 ms).

## Done when

- A title match ranks above a body match: written (`test/integration/search.test.ts`), not yet run.
- p95 query time is under 200 ms: benchmark written (`test/integration/search-performance.test.ts`, 3,000 seeded pages, 8 queries including a common word and a phrase, none matching more than a quarter of the pages), run on the host on 2026-12-15 and passed. **Measured: p95 58.2 ms, median 42.7 ms, over 160 searches of 3,000 pages** (limit 200 ms). Also check against migrated data on the host.
- The search page passes axe: pages added to `test/e2e/accessibility.spec.ts` (empty, results, no results, too short), with and without scripts. Not yet run.
- A query under two characters is not searched and the page says so: unit and e2e tests written, not yet run.
- Search works with JavaScript off: the form is a plain `GET`, and the e2e suite's no-script project covers it.

## What was built

- `GET /search?q=&page=`, `Cache-Control: no-store`. No `q` shows the page with the layout's search box and a prompt. The query has control characters turned into spaces, is trimmed, has runs of whitespace collapsed, must be at least 2 characters and is cut at 100.
- Too-short query: status 400, GOV.UK error summary and inline error "Enter at least 2 characters". With JavaScript on, the script in `public/javascripts/application.js` shows the same summary, moves focus to it and sends nothing. The form has no `minlength`. The server passes the message and the length to the script through data attributes, so there is one source.
- One ranked list, twenty results a page with GOV.UK pagination. Each result has a type label and a snippet with `<mark>` around matching words.
- Migration `0007` adds the `pg_trgm` extension and trigram indexes on names and titles. Migration `0006` recreates `search_index` without `WHERE status = 'published'` and adds a last column, `entity_subtype` (the page type for pages, `NULL` otherwise).
- Type filter: a "Filter by type" drop-down directly under the search box (a plain `GET` form with an "Apply filter" button, so it works without JavaScript). It offers "All" and each kind that has results, with counts, and takes one choice (`type=`). The h2 gives the count and the filter, for example "25 results for “pipeline” in Tools". The choices come from `RESULT_KINDS` in `search-service.ts`, so adding a kind there adds it to the filter. Filters are a list, not a single case: to add another, add a column to `search_index` (a migration), a column in `FILTER_COLUMNS` in the repository, an entry in `SEARCH_FILTERS` and `FILTER_VALUES` in the service and its copy in `FILTER_COPY` in the presenter. The repository gives each filter's counts with the other filters applied, and the form, heading and page links are made from the list.
- Title highlighting: the repository returns `titleMarked` (`ts_headline` over the title, `HighlightAll=true`, the same private-use markers as snippets). The presenter splits it into `titleParts` and the template wraps matches in `<mark>`, so no HTML comes from the database. Browsing returns the plain title.
- Result list styling: results are a plain list (`govuk-list`) with a small grey type label under the linked title and 15px between results (`.app-search-results` in `application.css`).
- Browse mode: with no words and a type chosen, the repository treats every record as a match, in title order, with the first 200 characters as the snippet. See "Filter placement and browsing".
- Migration `0008` adds a last column, `kind`, to `search_index`: the entity type, or for pages the page type. The repository filters and groups on it, so the service has no table-specific rules. One grouped query gives the count for every kind, and the total for the chosen kind comes from it. A page number past the last page redirects to the last page, so an old link still shows results.
- `db:reset` now drops `pg_trgm` before the migrations schema, so a reset database can be migrated again.
- Ownership levels and pages of type `general` or `whats_new` have no read page, so the repository leaves them out rather than showing a result that goes nowhere. This keeps totals and paging correct.
- Contracts and suppliers are not in the index (commercial information).
- The old `src/routes/pages.ts` (a placeholder search route) is replaced by `src/routes/search.ts`.

## Key files

- `drizzle/0006_search_page_type.sql`, `drizzle/0007_search_fuzzy.sql`, `drizzle/0008_search_kind.sql`, `drizzle/meta/_journal.json`, `drizzle/meta/0006_snapshot.json` to `0008_snapshot.json` (written by hand: `db:generate` can't run in the sandbox)
- `src/db/schema/search.ts`, `src/repositories/search-repository.ts`
- `src/services/search/search-service.ts`, `src/presenters/search.ts`, `src/routes/search.ts`, `views/pages/search.njk`
- `public/javascripts/application.js`, `public/stylesheets/application.css`
- `src/app.ts` (`search` is a required dependency), `src/server.ts`, `src/view-models.ts`
- Tests: `test/unit/search-*.test.ts`, `test/unit/search-fixtures.ts`, `test/integration/search.test.ts`, `test/integration/search-performance.test.ts`, `test/integration/schema.test.ts`, `test/e2e/search.spec.ts`, `test/e2e/accessibility.spec.ts`

## Search service API

`createSearchService({ search })` returns `{ search(query, page, filters?) }`, for a query that has passed `parseSearchQuery(raw)` (which gives `none`, `too_short` or `ok` with the cleaned text), a page number from `parsePageNumber` and filters from `parseSearchFilters`. The query may be empty when a filter is given (browsing). It gives `{ total, page, pageSize, results, filters, facets }`, where each result has a `kind`, `title`, `titleMarked`, `href` and a `snippet` made of `{ text, match }` parts. There is no HTML in the snippet: the template adds `<mark>`, so nothing is output unescaped. The ranking is `websearch_to_tsquery('english', q)` with `ts_rank_cd` scaled to under 1 (normalisation 32), plus 1 when every typed word appears in the title or name (including from the middle of a word), then title, type and id for a stable order.

## How to make a new table searchable

1. Add a `search_vector` generated column to the table (weights A for the title or name, B for the summary, C for the body) and a GIN index, in a migration.
2. In a migration, recreate the `search_index` view with another `UNION ALL` branch, keeping the column order (new columns go last).
3. Add the type to `SEARCHABLE_ENTITY_TYPES` in `src/db/schema/search.ts`.
4. Add it to `RESULT_PATHS` in the service (a compile error until you do) and to `KIND_LABELS` in the presenter.
5. If it has no read page, leave it out in the repository filter.
6. Add a test to `test/integration/search.test.ts`.

## Decisions

- **One search box on every page, in the layout, below the navigation.** It is a full-width input and button, not a menu item. `/search` shows the same box in the same place, then an h1 "Search results", an h2 with the number of results and the list. The too-short error summary is also in the layout. It works offline and without JavaScript, and has one design to test.
- **One ranked list with type labels**, not grouped by type: simpler and keeps ranking meaningful.
- **English stemming, plus partial words.** Plain words also match the start of longer words in any text ("cha" finds "chat"), and any part of a name or title ("cha" finds "Exchange"). Summaries and bodies use full-text search only, so every part of the query goes through an index. Quoted phrases, `OR` and `-word` keep their web search meaning with whole words only. Names and titles also match a word close to the one typed (a small typing mistake), using the `pg_trgm` extension that ships with PostgreSQL, through migration `0007`, which runs `CREATE EXTENSION pg_trgm` and adds a trigram index to each name or title. The database role that runs migrations must be allowed to create it (it is a trusted extension, so the database owner can). Bodies get no typo or middle-of-word matching: that would need trigram indexes on the bodies.
- **Two-character rule in both places.** The server always checks. The script is only a convenience, so a request is not sent for a short query.
- **`ts_headline` runs only on the page shown**, not on every match, because it re-reads each body.
- **Match markers are private-use characters** that `ts_headline` puts around words, then split into plain parts, so no HTML is produced by the database.
- **The view lost its `published` filter now** (step one of dropping `pages.status`). The app already ignores the column, so old and new code both work with the new view.
- **Markdown syntax is not stripped** from page bodies before indexing. Deferred to the content sync (`docs/backlog.md`).

## Steps to run on the host

```sh
docker compose up -d db
npm run db:migrate # applies 0006, 0007 and 0008
npm run db:seed
npm run lint && npm run typecheck && npm test && npm run test:e2e
npm run check:no-migration-data
npm run check:no-aws-identifiers
```

Ask before `npm run db:reset`. The e2e tests read the synthetic seed, so run `db:seed` first on an empty database. Run `npx vitest run test/integration/search-performance.test.ts` on its own and note the p95 it reports on a failure. The test prints the p95 and median on a pass as well. Then try a few searches against a database loaded with the migrated data, and record the slowest.

## Blockers

No packages are missing. Not run in the sandbox: Vitest, Playwright and anything that needs the database, because the native bindings are for macOS and `DATABASE_URL` is not set.

## Follow-ups

- Drop `pages.status`, the enum and `pageFields.status` in a later release (backlog).
- Strip markdown syntax from indexed page bodies with the content sync (backlog).
- Typo tolerance for page bodies, if readers need it: trigram indexes on the bodies (backlog).
- Show matches for contracts and suppliers only if a permitted audience is agreed (Phase 12 or later).

## Filter placement and browsing

- The type filter sits directly below the search box and shows on `/search` with no words typed.
- With no words, choosing a type lists every record of that type in title order, with the first 200 characters as the snippet and no marked words. The summary reads, for example, "25 results in Tools".
- An empty or unknown `type` in the address is redirected to the canonical address, so choosing "All" leaves no `type=` behind.
- If choosing a type seems to do nothing, restart the dev server and run `npm run db:migrate` so migration 0008 (the `kind` column) is applied, then press "Apply filter".
