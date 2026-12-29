# Editing in the browser

Editors add, change and delete records at `/edit`, and admins manage who can edit at `/admin/members` and see every change to any record at `/admin/audit`. This page explains how that is put together, how sign-in and roles work, and how to add a kind of record.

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

This does not meet the Identity rule in `CLAUDE.md`, which says every `/edit/*` route must verify the sign-in token. It is a deliberate exception for local use, kept until test mode is removed (see `docs/backlog.md`). Every environment in AWS uses `EDIT_MODE=jwt`.

## Preview

Each edit form posts to `/edit/:entity/preview` (or `/edit/:entity/:id/preview`). The preview service (`src/services/editing/preview-service.ts`) builds the same details the reader's page uses, with the typed values in place of the saved ones, and only reads. The page carries `page.preview` in its view model and `noindex, nofollow`. Save (`/save`) and continue editing (`/continue`) send back a payload signed by `src/editing/preview-signing.ts`.

The payload holds the typed text, the kind of record, its id, the actor and the time it was made. It is signed, not encrypted, and is refused if it was changed, is older than 30 minutes, or was made for another actor or record. In test mode every editor is the same actor, so a payload isn’t tied to one person. With `EDIT_MODE=jwt` it is tied to the signed-in editor's email. Values are parsed again with the normal form checks on save. The signing key is `PREVIEW_SIGNING_SECRET` (at least 32 characters), needed whenever editing is on (`EDIT_MODE=test` or `jwt`).

## Long-form pages

Policies, guidance, service guides and other long-form pages (the `pages` table) aren't edited in the Hub. Their markdown will live in a separate content repository, where changes are made and reviewed as pull requests. Phase 16 (see `docs/build-plan.md`) syncs those files and their images into the database: the content repository uploads to S3, a Lambda calls `POST /internal/content-sync` on the Hub, and the Hub writes the changes as `system:content_sync`. The Hub stores the markdown and renders it through `src/lib/markdown.ts`.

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

The end-to-end tests of sign-in (`test/e2e/signed-in-*.spec.ts`) run against a third app with `EDIT_MODE=jwt` on its own freshly seeded database (`test/e2e/support/serve-signed-in.ts`). It signs people in with a mock OIDC server that stands in for Google (`test/e2e/support/serve-oidc.ts`), and most tests set the `HUB_SESSION` cookie directly, signed by a key pair made when the tests start (`test/e2e/support/tokens.ts`).

## Sign-in and roles (`EDIT_MODE=jwt`)

With `EDIT_MODE=jwt` and sign-in set up, everyone signs in to read the Hub, not only to edit it. Every request except static files (`/assets` and `public/`), `/health`, `/sign-in` and `/sign-out` must have a valid session (`requireRole(identity, "viewer")` in `src/app.ts`). `/edit/*` and `/admin/*` are then checked again for their role:

1. **Who is it?** `src/editing/jwt-identity.ts` reads the `HUB_SESSION` cookie and checks it with `src/editing/jwt-verifier.ts`. No token, or a token that fails any check, sends a GET straight to sign-in, which comes back to the page asked for. Anything else, and a sign-in that fails, gives a 401 page with a "Sign in" button (after a form post it comes back to `/edit`).
2. **What may they do?** The email from the token is looked up in `users` (`repos.users.getByEmail`, case doesn't matter). Someone with no row is a `viewer`. `requireRole(identity, minimum)` in `src/editing/editor-identity.ts` lets the request through only for a known role at or above the minimum: `/edit/*` needs `editor`, `/admin/*` needs `admin`. A lower role, or one the code doesn't know, gives a 403 that says to ask a Hub admin.

The role is looked up on every request, so removing someone or lowering their role stops them on their next request, however long their token has left.

If the token has a name that differs from the person's stored name, the stored name is updated, with an audit entry. Every change is recorded with the email as `actor_subject` and the name as `actor_name`. Read pages for one record (tools, instances, vendors, services, policies and guidance) say "Last edited by Jane Smith on 9 December 2026", from the latest audit entry. When the change has no name, or the system made it (the seed, the data migration or test mode), they only give the date. Emails are never shown on read pages.

Below that, a "Change history" section lists the record's latest 20 changes, newest first, with who made each one and when, named the same way. For an update it shows the value before and after for each field that changed. Only fields on the record's edit form are shown, with the form's labels, because the audit entry holds the whole row. Long-form pages have no edit form, so their history only says who changed them and when. A field that links to another record (a tool's vendor, an instance's tool) shows the linked record's id, not its name.

### Signing in with Google

The app signs people in itself, with OpenID Connect (`src/editing/sign-in/` and `src/routes/sign-in.ts`):

1. `GET /sign-in?returnTo=<path>` makes a new state, nonce and PKCE verifier, keeps them and the checked `returnTo` path in a short-lived `SIGN_IN` cookie (`HttpOnly`, `SameSite=Lax`, path `/sign-in`, 10 minutes), and sends the browser to Google. With one allowed domain it also sends Google's `hd` hint.
2. Google sends the browser back to `GET /sign-in/callback`. The app clears the `SIGN_IN` cookie, checks the state, swaps the code for Google's ID token (with the client secret and PKCE verifier), and checks the token with `jose` against Google's published keys: signature (RS256 only), `iss`, `aud`, `exp`, `iat` and `azp`. Then it checks the nonce, that `email_verified` is true, and that both the email's domain and Google's `hd` claim are in `SIGN_IN_ALLOWED_DOMAINS`. `hd` is only set for accounts that GDS manages, so a personal Google account made with a work email address can't sign in.
3. The app sets its own `HUB_SESSION` cookie and sends the person back to `returnTo`. `returnTo` is only ever a path on the Hub.
4. `POST /sign-out` (the "Sign out" button on `/edit` and on the permission-denied page, so someone without the editor role can switch accounts) clears the `HUB_SESSION` cookie and shows "You have signed out", not the home page, which would sign them straight back in. The app keeps no list of sessions, so a copy of the cookie taken before sign-out still works until it expires (at most 8 hours, or 3 for editors and admins). To stop someone at once, lower their role or remove them in `/admin/members`.

A sign-in that fails for any reason (cancelled, wrong state or nonce, a token that fails a check, or an account at another domain) gives the 401 page and logs the reason, never the token or email. Every response is `Cache-Control: no-store`.

The routes only use the `SignInProvider` interface (`src/editing/sign-in/sign-in-provider.ts`). Another OIDC provider is a change to its settings. A provider that isn't OIDC is a new implementation of the interface, and the routes, session, roles and audit don't change.

### The session

The `HUB_SESSION` cookie is an RS256 JWT that the app signs with `EDIT_JWT_PRIVATE_KEY` and checks with the public key made from it. It holds the email, the name, `iss`, `aud`, `iat`, `exp` and `auth_time` (when the person signed in). A session ends 8 hours after signing in (`src/editing/sign-in/session.ts`). An editor or admin must sign in again 3 hours after signing in: after that their token is treated as missing, and so is a token with no `auth_time` (`src/editing/jwt-identity.ts`). The role is still read from `users` on every request.

The 3 hours is how long a leaver can keep editing after their Google account is suspended, unless they are also removed from `users`. Whether Google asks for a password again when someone signs in again depends on the Google Workspace session settings, not the app.

### Settings

| Variable                  | Description                                                                                                       |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `EDIT_MODE`               | `jwt`                                                                                                             |
| `EDIT_JWT_PRIVATE_KEY`    | RSA private key (PEM, at least 2048 bits) that signs the `HUB_SESSION` cookie. Line breaks may be written as `\n` |
| `EDIT_JWT_ISSUER`         | The `iss` of the `HUB_SESSION` cookie                                                                             |
| `EDIT_JWT_AUDIENCE`       | The `aud` of the `HUB_SESSION` cookie, such as the Hub's host                                                     |
| `PREVIEW_SIGNING_SECRET`  | At least 32 characters, as for test mode                                                                          |
| `SIGN_IN_CLIENT_ID`       | The Google OAuth client's ID                                                                                      |
| `SIGN_IN_CLIENT_SECRET`   | The Google OAuth client's secret                                                                                  |
| `SIGN_IN_ALLOWED_DOMAINS` | The email domains that can sign in, separated by commas                                                           |
| `HUB_URL`                 | The Hub's address as people see it, with no path. The callback is `<HUB_URL>/sign-in/callback`                    |
| `SIGN_IN_ISSUER`          | Optional. `https://accounts.google.com` unless set. The tests use a mock server                                   |

The app doesn't start if any of the first five is missing, or if the key isn't an RSA private key of at least 2048 bits. The `SIGN_IN_*` settings and `HUB_URL` are all set or none: with none, `/sign-in` is page not found and the `HUB_SESSION` cookie has to be set another way (see below). The issuer and `HUB_URL` must be `https`, except to `localhost` outside production. The messages name the setting, never its value.

### Try it locally

There are three ways, from quickest to closest to real.

**1. Sign in with the mock Google server (no Google account needed).** It signs in anyone who clicks "Sign in", with no password, as the person you choose. It only listens on `localhost` and refuses to run with `NODE_ENV=production`.

```bash
docker compose up -d db
npm run db:migrate && npm run db:seed      # the seed's people: admin, editor, viewer
npm run dev:token -- eden.editor@example.com   # once: makes .local-keys/ and prints the EDIT_JWT_* lines
MOCK_SIGN_IN_EMAIL=avery.admin@example.com npm run dev:mock-sign-in   # in its own terminal
```

Then add these to `.env` (with the `EDIT_JWT_*` lines that `dev:token` printed, and remove any old `EDIT_JWT_PUBLIC_KEY`), and start the app with `node --env-file=.env --import tsx src/server.ts` (`npm run dev` doesn't read `.env`):

```bash
EDIT_MODE=jwt
PREVIEW_SIGNING_SECRET=<output of: openssl rand -hex 32>
SIGN_IN_ISSUER=http://localhost:9400
SIGN_IN_CLIENT_ID=hub-local
SIGN_IN_CLIENT_SECRET=local-only
SIGN_IN_ALLOWED_DOMAINS=example.com
HUB_URL=http://localhost:3000
```

Go to http://localhost:3000/edit, which sends you to sign in. To try another role, stop the mock server, start it again with another `MOCK_SIGN_IN_EMAIL` (`eden.editor@example.com` or `val.viewer@example.com`), and sign out and in again. Without `MOCK_SIGN_IN_EMAIL` it signs in the editor.

**2. Sign in with real Google.** In a Google Cloud project you may use, make an OAuth client of type "Web application" with the authorised redirect URI `http://localhost:3000/sign-in/callback`. Use its ID and secret as `SIGN_IN_CLIENT_ID` and `SIGN_IN_CLIENT_SECRET`, remove `SIGN_IN_ISSUER` (it is Google unless set), and set `SIGN_IN_ALLOWED_DOMAINS` to your organisation's domains. Give yourself a role with `npm run grant-admin -- <your email>`. Never commit the client secret: keep it in `.env`, which git ignores.

**3. Set the cookie by hand.** To try roles without any sign-in, `npm run dev:token` makes `HUB_SESSION` cookies signed with a key pair on your machine:

```bash
npm run dev:token -- eden.editor@example.com "Eden Editor"
```

The first run makes a key pair in `.local-keys/` (git-ignored). Every run prints the lines to add to `.env` (`EDIT_MODE=jwt` and the three `EDIT_JWT_*` settings, including the private key) and then the token. Restart the app after changing `.env`, then set a cookie called `HUB_SESSION` with the token as its value for the Hub's address, for example in your browser's developer tools. Use the seed's people to try each role: `avery.admin@example.com` (admin), `eden.editor@example.com` (editor) and `val.viewer@example.com` (viewer).

The tokens use the issuer `gds-hub-local`, so they can't pass the check in a real environment. The script refuses to run with `NODE_ENV=production`, and the tokens last 8 hours (editors and admins must make a new one after 3).

### Going live

The app has everything it needs. Sign-in only switches on once its settings exist, so an environment without them stays as it is.

What changes for people:

- **Readers:** they sign in with their GDS Google account to read the Hub, and again 8 hours later.
- **Editors:** like readers, they pick their GDS Google account and come back to the page they were on, and sign in again 3 hours later. Only people an admin has listed can edit. In test mode, anyone on the network can.
- **Admins:** they decide who can edit at `/admin/members`. Removing someone stops them on their next request.
- **Sessions:** readers sign in again 8 hours after signing in, editors and admins 3 hours after.
- **Leavers:** removing someone from `/admin/members` stops them at once, on their next request. If they are only suspended in Google, they can keep editing for up to 3 hours, and reading for up to 8. Remove leavers from `/admin/members` as part of offboarding.

To go live in an environment:

1. **Register the Hub with Google.** Someone who manages GDS's Google Cloud makes an OAuth client of type "Web application", internal to the organisation, with the redirect URI `https://<hub address>/sign-in/callback`. This gives a client ID (not secret) and a client secret.
2. **Store two secrets in Secrets Manager:** the client secret, and a new RSA private key (2048 bits or more) that signs the session cookie, for example from `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048`. Never put either in this repository.
3. **Give the app its settings and switch off test mode** (see "The infrastructure", below).
4. **Make the first admin** with `grant-admin` as a one-off task (see "The first admin"). They add everyone else at `/admin/members`.
5. **Check it works:** the app logs "sign-in provider is ready" when it starts; an admin, an editor and a viewer each see what they should; and an account outside the allowed domains is refused.

Each environment (development now, pre-prod and prod later) has its own Google client, secrets and first admin.

#### The infrastructure

- **In the infrastructure repository:** the two secrets for each environment, `<name>-app-sign-in-client-secret` and `<name>-app-session-key`, as for the preview secret, and the execution role's permission to read them. An administrator sets their values.
- **In this repository's Terraform:** `edit_mode` in `environments/<environment>/main.tf` picks `off`, `test` or `jwt`. With `jwt`, the environment looks the two secrets up and the service module passes them to the app as `SIGN_IN_CLIENT_SECRET` and `EDIT_JWT_PRIVATE_KEY`, with `PREVIEW_SIGNING_SECRET` as before. `SIGN_IN_CLIENT_ID`, `SIGN_IN_ALLOWED_DOMAINS` and `HUB_URL` come from the environment's `terraform.tfvars`, never a public file. `EDIT_JWT_ISSUER` is `gds-hub-<environment>` and `EDIT_JWT_AUDIENCE` is the host in `HUB_URL`. The module refuses to change the service if any of them is missing.
- **CloudFront** sends every path except `/assets/*` to the app uncached, with cookies and query strings (`modules/cdn`). A cached page would skip the sign-in check (see `docs/backlog.md`).

Agree these with the team first:

- ADR-FD005, because sign-in in the app replaces the planned Lambda@Edge.
- The Hub's address. The Google redirect URI and `HUB_URL` depend on it, so a custom domain later means updating both.
- Leavers: removing someone from `/admin/members` stops them at once. A person only suspended in Google can keep editing for up to 3 hours, and reading for up to 8.

### Managing members

Admins manage people at `/admin/members` (linked from `/edit` for admins only). They can add someone by email with an optional name and a role, change someone's role and remove someone. Removing a person makes them a viewer. Every change goes through `repos.users`, so it is audited. The rules are in `src/services/admin/member-admin-service.ts`:

- the email must be an email address, is lower-cased, and can't already be a member
- an admin can't change their own role or remove themselves
- the last admin can't be demoted or removed. The admins are locked for the rest of the change, so two admins can't remove each other at the same time
- the admin making a change must still be an admin when it is saved, so one demoted while their request was under way is refused

### The audit log

Admins see every change to any record at `/admin/audit` (linked from `/admin/members`), newest first, 50 a page. Each change opens at `/admin/audit/<id>` and shows who made it, when, and each changed field before and after. The pages only read `audit_log`; nothing can be changed there.

### The first admin

A database that isn't seeded, such as the deployed development database, has no admins. Make the first one with:

```bash
npm run grant-admin -- someone@example.gov.uk
```

It adds the person as an admin, or raises their role to admin, audited as `system:grant_admin`. It doesn't log the email. In the Docker image, run it as a one-off task with `node dist/db/scripts/grant-admin.js <email>`. Like edits made in test mode, a `system:` audit entry makes `db:reset` refuse the database afterwards.

### The development environment

The development environment in AWS uses sign-in (`edit_mode = "jwt"` in `infrastructure/terraform/environments/development/main.tf`). Its Google OAuth client's redirect URI is `<hub_url>/sign-in/callback`. The deploy build writes `terraform.tfvars` from the `TFVARS` secret (`.codebuild/deploy.yml`), so `sign_in_client_id`, `sign_in_allowed_domains` and `hub_url` must be in that secret as well as in any local copy.

After the first deploy with sign-in, make the first admin with a one-off run of the schema migration task definition, overriding its command with `node dist/db/scripts/grant-admin.js <email>`. That task has the database settings and nothing else.
