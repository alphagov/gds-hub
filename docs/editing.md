# Editing in the browser

Editors add, change and delete records at `/edit`. This page explains how that is put together, how to add a kind of record, and how to replace test mode when sign-in is ready.

## How it works

- `GET /edit` lists the kinds of record. `/edit/:entity` lists one kind, `/edit/:entity/new` and `/edit/:entity/:id` show the form, and `/edit/:entity/:id/delete` asks for confirmation. Each form and each delete posts back to the same address.
- Every response is `Cache-Control: no-store`.
- A browser write that comes from another site is refused (`src/editing/cross-site.ts`).
- `src/editing/form.ts` reads the form, using the shared Zod schemas in `src/validation/catalogue.ts`, and gives either the values to save or a list of problems. Error messages never repeat what was typed.
- `src/services/editing/edit-service.ts` reads and writes through the repositories, so every write creates its audit entry in the same transaction.
- The form sends back when the record was loaded (`updatedAt`). If the record has changed since, the save is refused with a 409 and nothing is written (`RepositoryError("stale")`).
- Saving a record without changing anything writes nothing and says "You have not made any changes." With JavaScript, `public/javascripts/application.js` shows this without sending the form, when the form still shows the record as saved. Without JavaScript, or when the form is shown again with typed values, the server compares the values with the saved record (`sameAsSaved` in `src/editing/form.ts`) and gives the same message with a 400.
- A slug can be set when a record is added and can't be changed, because it forms the record's address.

## Test mode

`EDIT_MODE=test` switches editing on without checking who is editing (`src/editing/test-mode.ts`). Everyone is the system actor `system:unauthenticated_test_mode`, which is recorded in `audit_log.actor_name` and `actor_subject`. Nothing a person types is recorded as their identity. In production the app only starts with `EDIT_MODE=test` if `ALLOW_UNAUTHENTICATED_EDITING=yes` is also set. Every edit page shows a warning while the editor is not verified.

With Docker Compose, the app container only receives the variables named in `docker-compose.yml`. `EDIT_MODE` and `ALLOW_UNAUTHENTICATED_EDITING` are passed through from your shell or `.env`, and are blank (editing off) if you set neither. The image runs with `NODE_ENV=production`, so both are needed. The steps are in the README under "Try editing in the browser".

This does not meet the Identity rule in `CLAUDE.md`, which says every `/edit/*` route must verify the Lambda@Edge JWT. It is a deliberate exception so editing can be released before sign-in is delivered. The JWT checks are still to do (see the Phase 8 handover).

## Preview

Each edit form posts to `/edit/:entity/preview` (or `/edit/:entity/:id/preview`). The preview service (`src/services/editing/preview-service.ts`) builds the same details the reader's page uses, with the typed values in place of the saved ones, and only reads. The page carries `page.preview` in its view model and `noindex, nofollow`. Save and publish (`/save`) and continue editing (`/continue`) send back a payload signed by `src/editing/preview-signing.ts`.

The payload holds the typed text, the kind of record, its id, the actor and the time it was made. It is signed, not encrypted, and is refused if it was changed, is older than 30 minutes, or was made for another actor or record. In test mode every editor is the same actor, so a payload isn’t tied to one person until a provider that verifies editors replaces test mode. Values are parsed again with the normal form checks on save. The signing key is `PREVIEW_SIGNING_SECRET` (at least 32 characters), needed when `EDIT_MODE=test`; any provider that replaces test mode needs it too.

## Drafts

Only pages have drafts. A page's `status` field is `draft` or `published`, and readers only see published pages (`src/repositories/content-read-repository.ts`). Tools, instances, vendors and services have no status: saving one makes it live straight away.

A draft is not a separate copy. Each page is one row, and its status is part of that row, so:

- a new page saved as a draft is saved but hidden from readers
- a draft saved as published goes live, and `publishedAt` is set the first time
- a published page saved as a draft is taken off the Hub straight away, and its address shows "Page not found" until it is published again. `publishedAt` stays as it was
- each save replaces the page's text. There is one draft at most, and no draft versions to go back to. The audit log keeps the values before each save, but they can't be restored from the editing pages

Only policies, guidance and service guides can be published for now. Other types of page can only be saved as drafts.

To see a change to a published page without taking it off the Hub, use Preview, which saves nothing. The preview's save button says "Save draft" when the typed status is draft, and "Save and publish" otherwise.

Keeping a page live while a draft of it is worked on, or keeping more than one draft, needs a separate draft or revision record. That is later work ("Draft approval" in `docs/build-plan.md`).

## Add a kind of record

Add an entry to `EDIT_ENTITIES` in `src/editing/entities.ts`:

1. Add the key to `EditEntityKey`, and the repository's name to `EditRepositoryName` if it is new.
2. Give the entry `singular`, `plural`, `description`, `repository`, `titleField` and `fields`. Each field has a `kind`, the column's `name`, a `label` and a `schema` (reuse the one in `src/validation/catalogue.ts`).
3. Set `keyFromSlug: true` if the table also has a `key` column that should match the slug.
4. Set `publishedAtField` to the column's name (for example `"publishedAt"`) if the record has a `status` field and a column for when it was first published. The edit service sets it the first time the status becomes `published` and never changes it after.

The forms, routes, templates, service and index page read this entry, so no other code changes. The repository must exist in `src/repositories/index.ts` and be listed in `EditRepositories`. Add the new kind to the edit pages in `test/e2e/accessibility.spec.ts`.

## Replace test mode with a verified provider

Who is editing is decided in one place, an `EditorIdentityProvider` (`src/editing/editor-identity.ts`). `src/server.ts` chooses the provider:

```ts
const editing = { identity: createTestModeIdentity(), service: createEditService(...) };
```

To verify editors:

1. Write a provider whose `identify(req)` verifies the Lambda@Edge JWT (the signature against the public key, then `exp`, `iss` and `aud`) and returns `{ actor: createActor({ email }), verified: true }`. It must reject or return `undefined` for anything it can't verify, and must not rely on the load balancer being unreachable directly. `undefined` gives a 403 and a rejection gives the 500 page.
2. Choose it in `src/server.ts`, for example from a new `EDIT_MODE` value (add it to `src/config.ts` and its tests).
3. Test it with tokens signed by keys generated during the test run.

When `verified` is true the test mode warning is not shown, and the request's ID is added to the actor for the audit log.

The development environment in AWS runs in test mode, so editing can be tried there. To switch it off, set `test_mode_editing = false` in `infrastructure/terraform/environments/development/main.tf`.
