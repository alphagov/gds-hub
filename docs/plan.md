# Plan: editor access and "last edited by" (Phase 7, part b)

## Goal

Only approved people can edit the Hub. Each page shows who last edited it and when.

- The app checks a signed token (JWT) on every edit and admin request. No valid token, no access.
- The `users` table lists people and their role: `viewer`, `editor` or `admin`. A person with no row is a `viewer`. Only editors and admins can edit.
- Admins use a page at `/admin/members` to add people, change their role and remove them. Only admins can see that page.
- The email from the token goes into every audit log entry.
- The app stores no passwords, tokens or keys.

## Out of scope

- Building the new Lambda@Edge, and attaching it to our CloudFront distribution. Logged in `docs/backlog.md`.
- Terraform for the token's public key. Development keeps running in test mode until the Lambda exists.
- Replacing Google sign-in with an identity provider (still Phase 7).
- Removing `ALLOW_UNAUTHENTICATED_EDITING` (a part a follow-up, separate change).
- Deciding what a `viewer` can do beyond reading. For now a viewer can read, and nothing more.

## The table from part a

Dagmara's table (`src/db/schema/identity.ts`, migration `drizzle/0005_quiet_wardens.sql`) is what we build on. It differs from the shape we first proposed:

```
users
  id            bigint identity, primary key
  email         varchar(255), not null, unique, must be lower case and look like an email
  display_name  varchar(255), optional
  role          enum user_role ('viewer', 'editor', 'admin'), not null, default 'viewer'
  created_at    timestamptz, not null, default now()
  updated_at    timestamptz, not null, default now()
```

What this changes in the plan:

- **Three roles, not two.** `viewer` is the lowest. Edit routes need `editor` or higher, the members page needs `admin`. A missing row and a `viewer` row are both refused.
- **The name is optional.** Code reads `displayName`, which may be null. "Last edited by" shows only the date when there is no name.
- **The repository exists.** `repos.users` already has `list`, `getById`, `create`, `update` and `remove`, each audited with entity type `user`. We add a `getByEmail` lookup instead of a new repository.
- **Seed users exist.** `avery.admin@example.com` (admin), `eden.editor@example.com` (editor) and `val.viewer@example.com` (viewer). Tests and the local token tool use these.
- **Emails must be lower-cased before writing**, because the database checks case rather than using a `lower(email)` index.

Real DevEx team members are added to a local database through the members page, after the first admin is made with the `grant-admin` task (step 6). Real names and emails are never committed, because this repository is public.

## The token spec

The future Lambda must make tokens like this. Until it exists, tests and local development make the same tokens with keys made on the developer's machine.

| Part         | Value                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Where        | Cookie `TOKEN`, with `HttpOnly`, `Secure`, `SameSite=Lax`                                                               |
| Algorithm    | RS256 only                                                                                                              |
| `iss`        | A fixed value, set in config (`EDIT_JWT_ISSUER`)                                                                        |
| `aud`        | The Hub's host, set in config (`EDIT_JWT_AUDIENCE`)                                                                     |
| `email`      | The person's Google email address                                                                                       |
| `name`       | The person's name from Google (optional)                                                                                |
| `iat`, `exp` | When the token was made and when it stops working. The lifetime is hours, not days (exact value to agree with the team) |

The token lifetime is how long a leaver's last token keeps working after IT suspends their Google account. Removing someone from `users` stops their editing on their next request, whatever the lifetime.

The app only gets the **public** key (`EDIT_JWT_PUBLIC_KEY`). The private key and the Google client secret stay with the Lambda.

## Steps and files

### 0. Before starting

- Update `CLAUDE.md`'s Identity section and Phase 7 in `docs/build-plan.md` first. Part a's rule still says not to add `requireRole`, role checks on routes or a members screen, and the backlog says the rule must change before this work starts.
- Run `npm run db:generate` and check it reports no schema changes. Part a's migration files were written by hand.

### 1. Token check

New file `src/editing/jwt-verifier.ts`.

- Splits the token, reads the header and refuses any algorithm except RS256.
- Checks the signature with the public key, using Node's built-in `crypto`.
- Checks `exp` and `nbf` (allowing 30 seconds for clock differences), `iss` and `aud`.
- Returns `email` (lower-cased) and `name`, or a refusal reason. Never returns a value from a token it could not check.

New test `test/unit/editing/jwt-verifier.test.ts`. Each test makes its own key pair. Cases: a good token, an expired token, a changed payload, a changed signature, `alg: none`, `alg: HS256`, wrong `iss`, wrong `aud`, missing email, a token signed by a different key, and a badly formed token.

### 2. Identity and role checks

New file `src/editing/jwt-identity.ts`, using the existing `EditorIdentityProvider` interface.

- Reads the `TOKEN` cookie, checks it (step 1), then looks up the email with `repos.users.getByEmail`.
- Returns the actor (email and name), `verified: true` and the person's role. No row means `viewer`.
- Returns nothing when there is no token or the token fails the check. That gives a 401, because we don't know who the person is.
- If the token has a name and it differs from the stored `displayName`, it updates the stored name, with an audit entry.

Changed files:

- `src/editing/editor-identity.ts`: add `role` (`viewer`, `editor` or `admin`) to `EditorIdentity`. Add `requireRole(minimum)`, which uses the enum's order and denies by default. No identity gives a 401. A known person with a lower role, or a role it doesn't recognise, gives a 403. `requireEditor` becomes `requireRole("editor")`.
- `src/middleware/error-handler.ts`, `src/site-map.ts`, `src/view-models.ts`: add a 401 page.
- New `views/errors/401.njk`: "Sign in to edit the Hub", with a link back to the Hub so the Lambda signs them in again.
- `views/errors/403.njk`: for edit and members pages, say "You do not have permission to edit. Ask a Hub admin for access."
- `src/editing/test-mode.ts`: test mode gives the role `editor`, never `admin`.
- `src/services/audit/actor.ts`: add an optional `name` to `Actor`.
- `src/repositories/audit-log-repository.ts`: write the name to `actor_name` when there is one. `actor_subject` stays the email.
- `src/repositories/index.ts`: add `getByEmail` to `repos.users`. It lower-cases the email before looking it up.

New tests: `test/unit/editing/jwt-identity.test.ts`, `test/unit/editing/require-role.test.ts`, and `getByEmail` cases in `test/integration/users.test.ts`.

### 3. Config and start-up

- `src/config.ts`: add `EDIT_MODE=jwt`, plus `EDIT_JWT_PUBLIC_KEY`, `EDIT_JWT_ISSUER` and `EDIT_JWT_AUDIENCE`. With `EDIT_MODE=jwt`, the app does not start if any of these is missing or the key is not a valid RSA public key. `PREVIEW_SIGNING_SECRET` is needed too, as it already is for test mode.
- `src/server.ts`: use the JWT provider when `EDIT_MODE=jwt`.
- `.env.example`, `docker-compose.yml`: add the new settings with empty values.
- `test/unit/config.test.ts`: new cases.

### 4. Members page

New files:

- `src/routes/admin.ts`: `GET /admin/members` lists people and their roles. `POST /admin/members` adds one (email, optional name, role). `GET` and `POST /admin/members/:id/role` change a role. `GET` and `POST /admin/members/:id/remove` ask for confirmation, then remove.
- `src/services/admin/member-admin-service.ts`: the rules. An admin can't remove or demote themselves, and the last admin can't be removed or demoted. The email must be a valid address, is lower-cased, and must not already be in the list.
- `src/presenters/admin.ts`: view models for the pages.
- `views/admin/members.njk`, `views/admin/change-role.njk`, `views/admin/remove.njk`: GOV.UK table, inputs, radios, buttons and error summary.

Changed files:

- `src/app.ts`: mount `/admin` behind `requireRole("admin")`, with `Cache-Control: no-store` and the existing cross-site check.
- `views/partials/edit-notices.njk` or the layout: show a "Manage members" link to admins only.

New tests: `test/unit/admin-routes.test.ts` and `test/unit/member-admin-service.test.ts`.

### 5. "Last edited by"

- Reuse `lastUpdated` in `src/services/audit/audit-service.ts`, which already exists but is not used.
- Pass the result to the read pages (tool, instance, vendor, service and content pages) through their presenters, as `lastEdited: { name, date }`.
- New partial `views/partials/last-edited.njk`: "Last edited by Jane Smith on 9 December 2026". When there is no name, or the change was made by the system (data migration, test mode), it only shows the date.
- Tests in `test/unit/presenters.test.ts` and the route tests.

### 6. Local token tool and first admin

New script `src/db/scripts/dev-token.ts` and an npm script `dev:token`.

- On first run, it makes a key pair in the git-ignored folder `.local-keys/` and prints the settings to add to `.env`.
- `npm run dev:token -- eden.editor@example.com` prints a token to paste into the browser as the `TOKEN` cookie.
- It refuses to run when `NODE_ENV=production`. It uses the issuer `gds-hub-local`, so its tokens can never pass a real environment's check.
- Add `.local-keys/` to `.gitignore`.

New script `src/db/scripts/grant-admin.ts` and an npm script `grant-admin`.

- `npm run grant-admin -- someone@example.gov.uk` adds the person as an admin, or raises their role to admin, through `repos.users` with a `system:` actor, so it is audited.
- This is how the first admin is made, locally and in the deployed development database, which is never seeded.

### 7. End-to-end tests

- `playwright.config.ts`: start a second test server with `EDIT_MODE=jwt` and a key pair made when the tests start.
- New `test/e2e/support/tokens.ts`: makes signed tokens for the seed users and sets the cookie.
- New `test/e2e/editor-access.spec.ts`:
  - "a person with no token is asked to sign in"
  - "a viewer is told to ask an admin for access"
  - "an editor can edit but cannot see manage members"
  - "an admin adds an editor, who can then edit"
  - "an admin cannot remove the last admin"
  - "a page shows who last edited it"
- `test/e2e/accessibility.spec.ts`: add the members pages.

### 8. Docs

- `CLAUDE.md`: rewrite the Identity section (done in step 0). Roles are now enforced for editing and the members page. Remove the ban on `requireRole`, role checks and a members screen. Keep the rules about checking the token and denying by default.
- `docs/build-plan.md`: move role enforcement into the MVP. Phase 7 becomes only "replace Lambda@Edge sign-in with an identity provider".
- `docs/editing.md`: the token spec, `EDIT_MODE=jwt`, how to use `dev:token` and `grant-admin`.
- `docs/backlog.md`: remove the part b item. Add: build the new Lambda@Edge, attach it to CloudFront, and add Terraform for the public key.
- `docs/progress/progress-phase7.md`: add a `## Part b: …` section. Update the summary in `docs/progress/progress.md`.

### 9. Finish

1. `lint`, `typecheck`, `test`, `test:e2e` and `check:no-migration-data` all pass.
2. Handover notes, security scan, pre-commit review.
3. Write the commit message. The developers commit and push.

## Why we made each decision

**Check the token in the app, not only at the edge.**
The load balancer can be reached without going through CloudFront, so a header or cookie could be faked. Checking the signature in the app means a fake token never works, wherever the request comes from.

**Write our own token check with Node's `crypto`, not a library.**
We can't add packages in this session. RS256 checking is a small amount of code with Node's built-in `crypto`. We only allow one algorithm, which blocks the known `alg: none` and HS256 attacks.

**Allow only RS256 and a public key.**
With a public key, the app can check tokens but can't make them. If the app is broken into, the attacker still can't create tokens for other people.

**Design the token now, before the Lambda.**
The old Lambda's token has no `iss`, `email` or `name`, and it uses the request's Host header as `aud`. We will build a new Lambda later. Writing the spec now means the app and the new Lambda will match.

**Build on part a's table, not a new one.**
Dagmara's `users` table and repository are merged. Reusing them, with one lookup added, means one source of truth and no second migration.

**Match people by email only.**
Email is unique and does not change. Names do change (for example after marriage). Matching on the name too would lock people out. We still store the name from the token, so pages can show it.

**One `requireRole` check that denies by default.**
The roles are ordered, so one check with a minimum role covers editing and the members page. Anything it doesn't recognise, including a missing row, is refused.

**Use the names from part a's backlog.**
`requireRole`, `/admin/members` and `grant-admin` are the names Dagmara logged, so the code matches what the team already expects.

**401 when we don't know who it is, 403 when we do.**
No token, or a bad or expired one, gives a 401: without a valid token we can't look the person up. A valid token for someone with no row or the `viewer` role gives a 403. The app never redirects, because sign-in is the Lambda's job. The app will rarely send a 401, because the Lambda sends people without a valid token to Google sign-in first.

**The WAF IP allow-list stays as the outer layer.**
Requests from outside the allowed IP ranges never reach the app. The token check and the role check still apply to every request from inside those ranges, so the allow-list is extra protection, not a replacement.

**An admin can't remove or demote the last admin, or themselves.**
Without this, the Hub could end up with nobody who can manage access, and fixing it would need someone to change the database by hand.

**A `grant-admin` task for the first admin.**
The members page needs an admin, and the deployed database is never seeded. An audited one-off task avoids editing the database by hand.

**Every change to `users` adds an audit entry.**
This is the project's rule for all writes, and part a's repository already does it. It also shows who gave or removed access, and when.

**Show the name in "last edited by", not the email.**
The name is easier to read, and it puts fewer email addresses on pages that everyone on the allow-list can see. The email stays in the audit log.

**Save the name in the audit entry when the change is made.**
If someone is later removed from `users`, or changes their name, the page still shows who made the change at the time.

**Test mode stays, but never gives admin.**
Development in AWS still runs in test mode until the Lambda exists. In test mode nobody is verified, so nobody should be able to manage access.

**A local token tool with its own issuer.**
Developers can try the editor and admin views before the Lambda exists. Its own issuer and git-ignored keys mean its tokens can't work in a real environment, and no keys are committed.

**Tests make their own keys.**
This repository and its CI logs are public. Keys made during the test run are thrown away afterwards, so nothing real can leak.
