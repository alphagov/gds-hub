# Editing in the browser

Editors add, change and delete records at `/edit`, and admins manage who can edit at `/admin/members`. This page explains how that is put together, how sign-in and roles work, and how to add a kind of record.

## How it works

- `GET /edit` lists the kinds of record. `/edit/:entity` lists one kind, `/edit/:entity/new` and `/edit/:entity/:id` show the form, and `/edit/:entity/:id/delete` asks for confirmation. Each form and each delete posts back to the same address.
- Every response is `Cache-Control: no-store`, and so is every `/admin` response.
- A browser write that comes from another site is refused (`src/editing/cross-site.ts`).
- `src/editing/form.ts` reads the form, using the shared Zod schemas in `src/validation/catalogue.ts`, and gives either the values to save or a list of problems. Error messages never repeat what was typed.
- `src/services/editing/edit-service.ts` reads and writes through the repositories, so every write creates its audit entry in the same transaction.
- The form sends back when the record was loaded (`updatedAt`). If the record has changed since, the save is refused with a 409 and nothing is written (`RepositoryError("stale")`).
- Saving a record without changing anything writes nothing and says "You have not made any changes." With JavaScript, `public/javascripts/application.js` shows this without sending the form, when the form still shows the record as saved. Without JavaScript, or when the form is shown again with typed values, the server compares the values with the saved record (`sameAsSaved` in `src/editing/form.ts`) and gives the same message with a 400.
- A slug can be set when a record is added and can't be changed, because it forms the record's address.

## Test mode

`EDIT_MODE=test` switches editing on without checking who is editing (`src/editing/test-mode.ts`). Everyone is the system actor `system:unauthenticated_test_mode`, which is recorded in `audit_log.actor_name` and `actor_subject`. Nothing a person types is recorded as their identity. Everyone has the `editor` role, never `admin`, so nobody can manage members in test mode. In production the app only starts with `EDIT_MODE=test` if `ALLOW_UNAUTHENTICATED_EDITING=yes` is also set. Every edit page shows a warning while the editor is not verified.

With Docker Compose, the app container only receives the variables named in `docker-compose.yml`. `EDIT_MODE` and `ALLOW_UNAUTHENTICATED_EDITING` are passed through from your shell or `.env`, and are blank (editing off) if you set neither. The image runs with `NODE_ENV=production`, so both are needed. The steps are in the README under "Try editing in the browser".

This does not meet the Identity rule in `CLAUDE.md`, which says every `/edit/*` route must verify the Lambda@Edge JWT. It is a deliberate exception, kept until the new Lambda@Edge exists (see `docs/backlog.md`). Use `EDIT_MODE=jwt` wherever the token can be checked.

## Preview

Each edit form posts to `/edit/:entity/preview` (or `/edit/:entity/:id/preview`). The preview service (`src/services/editing/preview-service.ts`) builds the same details the reader's page uses, with the typed values in place of the saved ones, and only reads. The page carries `page.preview` in its view model and `noindex, nofollow`. Save (`/save`) and continue editing (`/continue`) send back a payload signed by `src/editing/preview-signing.ts`.

The payload holds the typed text, the kind of record, its id, the actor and the time it was made. It is signed, not encrypted, and is refused if it was changed, is older than 30 minutes, or was made for another actor or record. In test mode every editor is the same actor, so a payload isn’t tied to one person. With `EDIT_MODE=jwt` it is tied to the signed-in editor's email. Values are parsed again with the normal form checks on save. The signing key is `PREVIEW_SIGNING_SECRET` (at least 32 characters), needed whenever editing is on (`EDIT_MODE=test` or `jwt`).

## Long-form pages

Policies, guidance, service guides and other long-form pages (the `pages` table) aren't edited in the Hub. Their markdown will live in a separate content repository, where changes are made and reviewed as pull requests. A later phase syncs those files into the database, and the Hub stores the markdown and renders it through `src/lib/markdown.ts`.

- `/edit/pages` and every address under it give page not found, with no redirect. There is no page in the edit index and no preview for pages.
- Every page in the database is shown, with no draft or published state: what is there is what readers see (`src/repositories/content-read-repository.ts`).
- The `pages.status` column still exists, but the app no longer reads or sets it. Only the `search_index` view filters on it (`status = 'published'`), and the column defaults to `published`, so anything written without a status is searchable. Whatever syncs pages must not write `draft`. A later migration recreates the view without the filter and drops the column (two steps, see `CLAUDE.md`).
- A page is one row that always holds its latest content, so the read pages and search show the latest version and nothing else. Earlier versions are not copied anywhere else in the Hub: each update writes an `audit_log` entry in the same transaction, with the whole row before and after, the names of the fields that changed, the actor, the time and an optional change summary. The full history of the content is in the content repository. It is the source for the change history on the read pages (`historyBySlug` in `src/repositories/audit-log-repository.ts`).
- The sync must pass a change summary on every page write (for example the content repository's commit message, and a link or short SHA), because an entry without one can only say which fields changed. It should use a `system:` actor that names the sync, and only write pages whose content changed, as an update that changes nothing writes no entry.
- Pages are still written by the data migration loader, through `repos.pages`, and by the seed, which inserts them and writes their audit entries itself.

## Add a kind of record

Add an entry to `EDIT_ENTITIES` in `src/editing/entities.ts`:

1. Add the key to `EditEntityKey`, and the repository's name to `EditRepositoryName` if it is new.
2. Give the entry `singular`, `plural`, `description`, `repository`, `titleField` and `fields`. Each field has a `kind`, the column's `name`, a `label` and a `schema` (reuse the one in `src/validation/catalogue.ts`).
3. Set `keyFromSlug: true` if the table also has a `key` column that should match the slug.

The forms, routes, templates, service and index page read this entry, so no other code changes. The repository must exist in `src/repositories/index.ts` and be listed in `EditRepositories`. Add the new kind to the edit pages in `test/e2e/accessibility.spec.ts`.

The end-to-end tests of sign-in (`test/e2e/signed-in-*.spec.ts`) run against a third app with `EDIT_MODE=jwt` on its own freshly seeded database (`test/e2e/support/serve-signed-in.ts`), with tokens signed by a key pair made when the tests start (`test/e2e/support/tokens.ts`).

## Sign-in and roles (`EDIT_MODE=jwt`)

With `EDIT_MODE=jwt`, every `/edit/*` and `/admin/*` request is checked twice:

1. **Who is it?** `src/editing/jwt-identity.ts` reads the `TOKEN` cookie and checks it with `src/editing/jwt-verifier.ts`. No token, or a token that fails any check, gives a 401 page that links back to the Hub, so the Lambda@Edge signs them in again. The app never redirects to sign-in itself.
2. **What may they do?** The email from the token is looked up in `users` (`repos.users.getByEmail`, case doesn't matter). Someone with no row is a `viewer`. `requireRole(identity, minimum)` in `src/editing/editor-identity.ts` lets the request through only for a known role at or above the minimum: `/edit/*` needs `editor`, `/admin/*` needs `admin`. A lower role, or one the code doesn't know, gives a 403 that says to ask a Hub admin.

The role is looked up on every request, so removing someone or lowering their role stops them on their next request, however long their token has left.

If the token has a name that differs from the person's stored name, the stored name is updated, with an audit entry. Every change is recorded with the email as `actor_subject` and the name as `actor_name`. Read pages for one record (tools, instances, vendors, services, policies and guidance) say "Last edited by Jane Smith on 9 December 2026", from the latest audit entry. When the change has no name, or the system made it (the seed, the data migration or test mode), they only give the date. Emails are never shown on read pages.

Below that, a "Change history" section lists the record's latest 20 changes, newest first, with who made each one and when, named the same way. For an update it shows the value before and after for each field that changed. Only fields on the record's edit form are shown, with the form's labels, because the audit entry holds the whole row. Long-form pages have no edit form, so their history only says who changed them and when. A field that links to another record (a tool's vendor, an instance's tool) shows the linked record's id, not its name.

The app only has the **public** key. The private key, and the Google client secret, stay with the Lambda@Edge.

### The token

The Lambda@Edge sign-in must make tokens like this. The current Lambda's token doesn't match (it has no `iss`, `email` or `name`, and uses the request's Host header as `aud`), so a new one is needed before `EDIT_MODE=jwt` can be used in AWS.

| Part         | Value                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| Where        | Cookie `TOKEN`, with `HttpOnly`, `Secure` and `SameSite=Lax`                                                 |
| Algorithm    | RS256 only. A token with any other `alg`, including `none` and `HS256`, or with a `crit` header, is refused  |
| Key          | RSA, at least 2048 bits. The app is given the public key as PEM (`EDIT_JWT_PUBLIC_KEY`)                      |
| `iss`        | A fixed value, the same as `EDIT_JWT_ISSUER`                                                                 |
| `aud`        | The Hub's host, the same as `EDIT_JWT_AUDIENCE`. A list is accepted if it includes it                        |
| `email`      | The person's Google email address. Required                                                                  |
| `name`       | The person's name from Google. Optional                                                                      |
| `iat`, `exp` | When the token was made and when it stops working. `exp` is required. The lifetime should be hours, not days |
| `nbf`        | Optional. When the token starts working                                                                      |

The app allows 30 seconds of clock difference for `exp`, `nbf` and `iat`. The lifetime is how long a leaver's last token keeps working after their Google account is suspended, unless they are also removed from `users`.

### Settings

| Variable                 | Description                                                            |
| ------------------------ | ---------------------------------------------------------------------- |
| `EDIT_MODE`              | `jwt`                                                                  |
| `EDIT_JWT_PUBLIC_KEY`    | The Lambda@Edge public key, as PEM. Line breaks may be written as `\n` |
| `EDIT_JWT_ISSUER`        | The `iss` the tokens must have                                         |
| `EDIT_JWT_AUDIENCE`      | The `aud` the tokens must have                                         |
| `PREVIEW_SIGNING_SECRET` | At least 32 characters, as for test mode                               |

The app doesn't start if any of these is missing, or if the key isn't an RSA public key of at least 2048 bits. The messages name the setting, never its value.

### Try it locally

`npm run dev:token` makes tokens like the Lambda's, signed with a key pair on your machine:

```bash
npm run dev:token -- eden.editor@example.com "Eden Editor"
```

The first run makes a key pair in `.local-keys/` (git-ignored). Every run prints the lines to add to `.env` (`EDIT_MODE=jwt` and the three `EDIT_JWT_*` settings) and then the token. Restart the app after changing `.env`, then set a cookie called `TOKEN` with the token as its value for the Hub's address, for example in your browser's developer tools. Use the seed's people to try each role: `avery.admin@example.com` (admin), `eden.editor@example.com` (editor) and `val.viewer@example.com` (viewer).

The tokens use the issuer `gds-hub-local`, so they can't pass the check in a real environment. The script refuses to run with `NODE_ENV=production`, and the tokens last 8 hours.

### Managing members

Admins manage people at `/admin/members` (linked from `/edit` for admins only). They can add someone by email with an optional name and a role, change someone's role and remove someone. Removing a person makes them a viewer. Every change goes through `repos.users`, so it is audited. The rules are in `src/services/admin/member-admin-service.ts`:

- the email must be an email address, is lower-cased, and can't already be a member
- an admin can't change their own role or remove themselves
- the last admin can't be demoted or removed. The admins are locked for the rest of the change, so two admins can't remove each other at the same time
- the admin making a change must still be an admin when it is saved, so one demoted while their request was under way is refused

### The first admin

A database that isn't seeded, such as the deployed development database, has no admins. Make the first one with:

```bash
npm run grant-admin -- someone@example.gov.uk
```

It adds the person as an admin, or raises their role to admin, audited as `system:grant_admin`. It doesn't log the email. In the Docker image, run it as a one-off task with `node dist/db/scripts/grant-admin.js <email>`. Like edits made in test mode, a `system:` audit entry makes `db:reset` refuse the database afterwards.

### The development environment

The development environment in AWS runs in test mode, so editing can be tried there. To switch it off, set `test_mode_editing = false` in `infrastructure/terraform/environments/development/main.tf`.
