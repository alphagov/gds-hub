# GDS Hub

GDS Hub is an internal documentation tool for the Government Digital Service (GDS). It is a server-rendered web app backed by a database, and content can be edited in the browser.

This repository is a rewrite of the current Hub. It is being built in phases, which are set out in [docs/build-plan.md](docs/build-plan.md). It has:

- read pages for the catalogue (capabilities, tools, instances, vendors, services and business units) and for policies and guidance
- search across the catalogue, policies and guidance
- editing in the browser for tools, instances, vendors and services, with a preview before saving
- Google sign-in in the app, with `viewer`, `editor` and `admin` roles, and admin pages for members and the audit log
- "Last edited by" and a change history on read pages
- the data migration from the current Hub
- the app's side of the content sync, which brings long-form pages and their images in from a content repository
- Terraform and pipelines that deploy to a development environment in AWS

## Technology

- Node.js 24 and TypeScript (strict mode, ES modules)
- Express 5, with Nunjucks and the GOV.UK Design System (`govuk-frontend`)
- PostgreSQL 18, with Drizzle ORM
- Vitest for unit tests, and Playwright with axe for end-to-end and accessibility tests
- Docker and Docker Compose
- Terraform, and AWS ECS Express Mode behind CloudFront

## Before you start

You need:

- [Node.js 24](https://nodejs.org/) and npm
- [Docker](https://docs.docker.com/get-docker/) with Docker Compose
- Playwright installed locally. `npx playwright install`

Install the dependencies:

```bash
npm install
```

## Run the app with Docker

This builds the app image and starts two containers, one for the app and one for the PostgreSQL database (`db`):

```bash
docker compose up -d
```

Check it is running:

```bash
curl http://localhost:3000/health
```

You should get a response like:

```json
{ "status": "ok", "version": "local", "uptime": 12 }
```

To stop everything, run `docker compose down`. Add `-v` to delete the database volume as well.

### Try editing in the browser

Editing is off by default. To try it, add these lines to `.env` (create it with `cp .env.example .env` if you haven't):

```
EDIT_MODE=test
ALLOW_UNAUTHENTICATED_EDITING=yes
PREVIEW_SIGNING_SECRET=<a secret of at least 32 characters>
```

You can make the secret with `openssl rand -hex 32`. Keep it out of git.

Then load the sample data and restart the app, so it picks up the new values:

```bash
set -a; . ./.env; set +a
npm run db:reset
docker compose up -d --build
```

Open <http://localhost:3000/edit>. Anyone who can reach the app can edit while this is on, so only do this on your own machine. Remove these lines (or leave them blank) and run `docker compose up -d` again to switch editing off. See [Editing and sign-in](#editing-and-sign-in).

## Run the app locally for development

1. Copy the example environment file:

   ```bash
   cp .env.example .env
   ```

2. Start the database container only, because the app runs on your machine at port 3000:

   ```bash
   docker compose up -d db
   ```

   If the app container is already running from [Run the app with Docker](#run-the-app-with-docker), stop it first with `docker compose stop app`.

3. Load the environment variables

   ```bash
   set -a; . ./.env; set +a
   ```

4. Create the tables and load the synthetic sample data:

   ```bash
   npm run db:reset
   ```

5. Start the app in watch mode:

   ```bash
   npm run dev
   ```

The app restarts when you change a file in `src/`. It runs at <http://localhost:3000>.

### With mise

If you use [mise](https://mise.jdx.dev/), `mise.toml` sets the Node version, and reads the Terraform version from `.terraform-version`. It also has three tasks:

| Task                | What it does                                                                         |
| ------------------- | ------------------------------------------------------------------------------------ |
| `mise run db`       | Starts the database container and waits until it is healthy                          |
| `mise run db:reset` | Starts the database, copies `.env.example` to `.env` if needed, then runs `db:reset` |
| `mise run dev`      | Starts the database, loads `.env` and runs `npm run dev`                             |

## Running Claude in the sandbox

Claude Code runs in the [GDS Claude Policy Sandbox Kit](https://github.com/alphagov/gds-claude-sbx-kit) with this repo's mixin in `.sbx/hub-dev`, so it can run lint, typecheck and the tests itself.

You need [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) (`sbx`) 0.54.0 or newer, set up as the kit's README describes: the Locked-Down policy, `kit.allowedSources` and the `bedrock-token` secret.

1. Start the database on your Mac:

   ```bash
   docker compose up -d db
   ```

2. From the repo root, start Claude:

   ```bash
   .sbx/claude-sandbox.sh
   ```

   The first run creates a sandbox called `hub-dev`, which takes about a minute and a half. Later runs reattach to it. Use `.sbx/claude-sandbox.sh --recreate` to start again from scratch.

When the sandbox is created, it installs:

- a Linux `node_modules`, with `npm ci --ignore-scripts`. It's kept in a sandbox volume, so your Mac's `node_modules` isn't changed
- Chromium and its system libraries, matching the Playwright version in `package-lock.json`

Node 24 comes with the base kit. Inside the sandbox, `localhost:5432` is the database on your Mac, and `DATABASE_URL` is set to the same value as CI.

The extra download sites are only open while the sandbox is being created. Once Claude is running, the sandbox can reach your Mac's port 5432, but it can't reach any site the base kit doesn't allow, or the npm registry. If a dependency is missing, add it on your Mac, then run `.sbx/claude-sandbox.sh --recreate`.

The database is the one on your Mac, so the sandbox uses your local data. `npm run db:seed` refuses a database that already has data, and `npm run db:reset` refuses to drop data the seed didn't create.

## Database

`npm run db:reset` is all you need to get a local database ready for development. It applies the migrations and loads synthetic sample data (made-up values only). Run it again whenever you want to start from a clean, seeded database. It reads `DATABASE_URL` from `.env`.

| Command               | What it does                                                      |
| --------------------- | ----------------------------------------------------------------- |
| `npm run db:reset`    | Drops the app's tables, applies the migrations and seeds the data |
| `npm run db:generate` | Generates a new migration from changes to the Drizzle schema      |
| `npm run db:migrate`  | Applies pending migrations only, without seeding or dropping      |
| `npm run db:seed`     | Loads the synthetic sample data only                              |

`db:reset` and `db:seed` only run against a local database (`localhost`, `127.0.0.1`, `[::1]` or `db`). `db:reset` also checks what is in the database before it drops anything. It refuses if the database has tables this app doesn't create, imported data, or rows with no audit record of being created. If it refuses, run `docker compose down -v` to delete the database volume, then start the database again with `docker compose up -d db` and run `npm run db:reset`.

Schema changes must be two-step: a migration must work with the code that is still running. To drop or rename a column, release code that stops using it first, then remove it in a later migration. After changing the schema, run `npm run db:generate` and commit the generated SQL.

### Database users

The migrations (`drizzle/0009_database_roles.sql`) make two database users besides the owner, so the running app can't change the schema or the audit log:

| User                           | Used by                                          | Can                                                          |
| ------------------------------ | ------------------------------------------------ | ------------------------------------------------------------ |
| the owner (the RDS master)     | the schema and data migration tasks              | everything                                                   |
| `hub_app`                      | the web app in AWS                               | read and write the app's tables, but only add to `audit_log` |
| `hub_ecs_task_role_assignment` | the one-off ECS task that makes someone an admin | read and change `users`, and add audit entries               |

Neither new user has a password. In AWS they sign in with a token from the task's IAM role (`DATABASE_AUTH=iam`). A task role needs `rds-db:connect` for the user it signs in as. Until the service module sets `DATABASE_AUTH=iam`, the app in AWS still connects as the owner. A local or CI database is unchanged: it keeps using `DATABASE_URL`, and the users exist but can't be signed in to. The migration needs a user who can create roles, which the local Docker database and the RDS master both are.

When a migration adds a table, `hub_app` gets read and write access to it automatically. Anything else needs a grant in the migration.

## Migrating data from the current Hub

The migration loads the current Hub's built HTML and YAML data files into the database. See [docs/migration.md](docs/migration.md) for the steps, and [docs/migration-validation.md](docs/migration-validation.md) to check it works without the real files.

- Use a separate, empty database for migrated data. The loader refuses any database that has ever been seeded, so seed data and migrated data never mix.
- `npm run migrate:load` is a dry run unless you add `--apply`.
- Never commit the inputs, the reports or any migrated data. `npm run check:no-migration-data` checks this before every commit (install the hook once with `npm run hooks:install`) and in CI.

## Configuration

All configuration comes from environment variables. The app checks them when it starts. If a value is missing or invalid, it lists every problem and refuses to start.

| Variable                                                                                                                                                                          | Default                       | Description                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                                                                                                                        | `development`                 | `development`, `test` or `production`                                                                                                                                                                                                                                                                                                                          |
| `PORT`                                                                                                                                                                            | `3000`                        | Port the app listens on                                                                                                                                                                                                                                                                                                                                        |
| `LOG_LEVEL`                                                                                                                                                                       | `info`                        | `debug`, `info`, `warn` or `error`                                                                                                                                                                                                                                                                                                                             |
| `APP_VERSION`                                                                                                                                                                     | `dev`                         | Version reported by `/health`                                                                                                                                                                                                                                                                                                                                  |
| `DATABASE_URL`                                                                                                                                                                    | none                          | A `postgres://` or `postgresql://` connection URL. Required unless the `DATABASE_*` parts below are set                                                                                                                                                                                                                                                        |
| `DATABASE_HOST`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`                                                                                                            | none                          | Instead of `DATABASE_URL`, set all four (ECS passes them). The app builds the URL and verifies the server certificate                                                                                                                                                                                                                                          |
| `DATABASE_PORT`                                                                                                                                                                   | `5432`                        | Port for the database parts                                                                                                                                                                                                                                                                                                                                    |
| `DATABASE_AUTH`                                                                                                                                                                   | `password`                    | `password`, or `iam` to sign in with an AWS token. With `iam` set `DATABASE_HOST`, `DATABASE_NAME`, `DATABASE_USER` and `AWS_REGION`, not a password or `DATABASE_URL`                                                                                                                                                                                         |
| `AWS_REGION`                                                                                                                                                                      | none                          | The AWS region of the database. Needed with `DATABASE_AUTH=iam` (ECS sets it)                                                                                                                                                                                                                                                                                  |
| `EDIT_MODE`                                                                                                                                                                       | `off`                         | `off`, `test` or `jwt`. See [Editing](#editing-and-sign-in)                                                                                                                                                                                                                                                                                                    |
| `ALLOW_UNAUTHENTICATED_EDITING`                                                                                                                                                   | none                          | `yes`. Also needed for `EDIT_MODE=test` when `NODE_ENV=production`                                                                                                                                                                                                                                                                                             |
| `TRUST_PROXY_HOPS`                                                                                                                                                                | `0`                           | Number of proxies in front of the app, a whole number from 0. Set it to `2` behind CloudFront and the load balancer so `req.ip` is the client address                                                                                                                                                                                                          |
| `PREVIEW_SIGNING_SECRET`                                                                                                                                                          | none                          | At least 32 characters. Needed when `EDIT_MODE` is `test` or `jwt`                                                                                                                                                                                                                                                                                             |
| `EDIT_JWT_PRIVATE_KEY`, `EDIT_JWT_ISSUER`, `EDIT_JWT_AUDIENCE`                                                                                                                    | none                          | Needed when `EDIT_MODE=jwt`: the key that signs the `HUB_SESSION` cookie (PEM), and its issuer and audience. See [docs/editing.md](docs/editing.md)                                                                                                                                                                                                            |
| `SIGN_IN_CLIENT_ID`, `SIGN_IN_CLIENT_SECRET`, `SIGN_IN_ALLOWED_DOMAINS`, `HUB_URL`                                                                                                | none                          | Google sign-in, with `EDIT_MODE=jwt`. All or none. See [docs/editing.md](docs/editing.md)                                                                                                                                                                                                                                                                      |
| `SIGN_IN_ISSUER`                                                                                                                                                                  | `https://accounts.google.com` | The OIDC provider's issuer. Change it for another OIDC provider, or for the mock sign-in server locally                                                                                                                                                                                                                                                        |
| `CONTENT_SYNC_ENVIRONMENT`, `CONTENT_SYNC_BUCKET`, `CONTENT_SYNC_ASSETS_BUCKET`, `CONTENT_SYNC_PUBLIC_KEY`, `CONTENT_SYNC_KEY_ID`, `CONTENT_SYNC_ISSUER`, `CONTENT_SYNC_AUDIENCE` | none                          | Turns on `POST /internal/content-sync` for the content sync. All or none: the environment (`development` or `production`), the upload bucket, the private bucket the images are copied to and served from, the KMS signing key's public key (PEM, P-256) and its key ID, and the token's issuer and audience. Leave them out and the address is page not found |

Docker Compose also reads these from `.env`:

| Variable                        | Default | Description                                                      |
| ------------------------------- | ------- | ---------------------------------------------------------------- |
| `APP_HOST_PORT`                 | `3000`  | Port on your machine that serves the app                         |
| `DB_HOST_PORT`                  | `5432`  | Port on your machine that serves PostgreSQL                      |
| `EDIT_MODE`                     | blank   | Passed to the app container. See [Editing](#editing-and-sign-in) |
| `ALLOW_UNAUTHENTICATED_EDITING` | blank   | Passed to the app container. Needed as well as `EDIT_MODE=test`  |
| `PREVIEW_SIGNING_SECRET`        | blank   | Passed to the app container. Needed as well as `EDIT_MODE=test`  |
| `EDIT_JWT_*`                    | blank   | Passed to the app container. Needed as well as `EDIT_MODE=jwt`   |
| `SIGN_IN_*`, `HUB_URL`          | blank   | Passed to the app container. Google sign-in                      |

The app container only gets the variables listed in `docker-compose.yml`, so a new setting in `.env` has no effect in Docker until it is added there.

Never commit `.env` or any real credentials. In AWS, secrets come from Secrets Manager.

## Editing and sign-in

Editing in the browser is off by default (`EDIT_MODE=off`): every `/edit` and `/admin` address gives page not found. There are two ways to switch it on.

**`EDIT_MODE=jwt`, with sign-in.** This is what every environment in AWS uses. With the `SIGN_IN_*` settings, everyone signs in with Google at `/sign-in` to read the Hub, as well as to edit it. The app checks the `HUB_SESSION` cookie on every request except static files, `/health`, `/sign-in` and `/sign-out`. Editors and admins can edit, and admins manage who can edit at `/admin/members` and see every change at `/admin/audit`. To try it locally, sign in with the mock Google server (`npm run dev:mock-sign-in`) or a real Google client, or set the cookie with `npm run dev:token`. The steps are in [docs/editing.md](docs/editing.md#try-it-locally), with the token spec, the roles, `grant-admin` and how to add an editable kind of record.

**`EDIT_MODE=test`, without sign-in.** For trying editing on your own machine. Anyone who can reach the app can add, change and delete tools, instances, vendors and services. Every edit page says so, every change is recorded in the audit log as `system:unauthenticated_test_mode`, and nobody is an admin. `EDIT_MODE=test` stops the app starting in production unless `ALLOW_UNAUTHENTICATED_EDITING=yes` is also set, and the Docker image runs in production mode. Any other value of `EDIT_MODE` stops the app starting.

Policies, guidance and other long-form pages can't be edited in the Hub: they come from the content repository (see [docs/editing.md](docs/editing.md#long-form-pages)).

Every edit form has a Preview button. It shows the real page with what you typed, and saves nothing. From the preview you can save and publish, or go back and keep editing. The typed values travel in a signed payload that lasts 30 minutes and only works for the actor and record it was made for, so `PREVIEW_SIGNING_SECRET` must be set whenever editing is on. In test mode everyone is the same actor, so a copied payload works for anyone.

## Scripts

| Command                    | What it does                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `npm run dev`              | Starts the app in watch mode                                                                      |
| `npm run build`            | Compiles TypeScript from `src/` to `dist/`                                                        |
| `npm start`                | Runs the compiled app from `dist/`                                                                |
| `npm run lint`             | Runs ESLint and checks formatting with Prettier                                                   |
| `npm run format`           | Fixes formatting with Prettier                                                                    |
| `npm run typecheck`        | Type-checks the app, the tests, the CI scripts and the config files                               |
| `npm test`                 | Runs the Vitest unit and integration tests (the integration tests need the database)              |
| `npm run all-checks`       | Runs lint, typecheck, `npm test` and `npm run test:e2e`, stopping at the first failure            |
| `npm run test:e2e`         | Builds the app, starts the test servers on ports 3100 to 3103 and runs the Playwright tests       |
| `npm run db:reset`         | Sets up the local database with migrations and sample data                                        |
| `npm run dev:token`        | Prints a local sign-in token for `EDIT_MODE=jwt`. See [docs/editing.md](docs/editing.md)          |
| `npm run dev:mock-sign-in` | Starts a mock Google sign-in server on `localhost:9400`. See [docs/editing.md](docs/editing.md)   |
| `npm run grant-admin`      | Makes someone an admin, for the first admin in a database. See [docs/editing.md](docs/editing.md) |

The other database commands are in [Database](#database). The `migrate:*` and `check:no-migration-data` commands are in [docs/migration.md](docs/migration.md). `npm run check:no-aws-identifiers` fails if a file holds an AWS account ID in an ARN or an ECR registry address; CI and the pre-commit hook run it.

Before you open a pull request, run:

```bash
npm run all-checks
```

The same checks run on every pull request in GitHub Actions ([.github/workflows/test.yml](.github/workflows/test.yml)), and must pass before the pull request can be merged. Every pull request that changes the image, the infrastructure or the pipelines also runs `terraform fmt` and `validate` (`plan.yml`), and pull requests from this repository then run a read-only Terraform plan in AWS, and every such merge to main runs the tests and then deploys to development from AWS (`deploy.yml`). Those paths are listed in [.github/release-paths](.github/release-paths), the only list both workflows use: a change to nothing else (documentation, tests, Claude configuration) runs neither, and a new folder or file that goes into the image must be added to it. Running the Deploy workflow by hand always deploys. Neither shows AWS output in GitHub, because this repository is public. The workflow reads the Node version from `engines.node` in `package.json` and uses the same Postgres image as `docker-compose.yml`, so change those files rather than the workflow when versions change.

## Project structure

```
src/
  app.ts          builds the Express app (does not start a server)
  server.ts       loads config, starts the server and handles shutdown
  config.ts       reads and validates environment variables
  site-map.ts     section names, routes and asset addresses, shared by the app and the tests
  content-sync/   the content sync's manifest, front matter, token check, planner, images and S3 stores
  editing/        the editing forms, sign-in, sessions and roles: which records can be edited and who is editing
  db/             database schema, seed data and the db:* scripts
  migration/      the inventory, load and verify scripts for the current Hub's data
  lib/            shared code, such as the logger and the markdown renderer
  middleware/     Express middleware, such as request IDs and request logging
  routes/         route handlers
  presenters/     turn records into the typed view models templates use
  services/       what routes call, such as the catalogue, content, search and content sync services
  repositories/   the only code that talks to the database
  validation/     the Zod schemas shared by the editing forms and the data migration
  types/          TypeScript type declarations
views/            Nunjucks templates
public/           static files: the page script and stylesheets
drizzle/          the schema migrations, generated and hand-written SQL
test/
  unit/           Vitest tests (*.test.ts)
  integration/    Vitest tests that need Postgres
  e2e/            Playwright tests (*.spec.ts), and the test servers in e2e/support/
  fixtures/       synthetic inputs for the data migration tests
infrastructure/   Terraform for the service, CloudFront and the WAF
.codebuild/       what the plan and deploy builds run in AWS
.github/          the workflows, Dependabot and release-paths
scripts/ci/       the checks CI runs, such as check:no-aws-identifiers
.sbx/             the Claude Code sandbox mixin
docs/
  build-plan.md            the phased build plan
  progress/                progress.md (summary of each phase) and progress-phase<N>.md (full handover per phase)
  backlog.md               ideas that are out of scope for now
  editing.md               editing, sign-in, roles, members and the audit log
  migration.md             the data migration, locally and in AWS
  migration-validation.md  checking the data migration on the synthetic fixtures
  content-workflow/        the content sync's design and diagrams
  gds-hub-adr.md           the architecture decision record
  related-repositories.md  the other repositories the Hub depends on
  claude-skills.md         the project skills Claude Code uses at set points in each phase
```

Requests flow from routes to services to repositories to the database. Only repositories talk to the database, and every write creates an audit log entry.

## Logging

The app writes structured JSON logs, one line per entry, to standard output. Every request gets an ID. The app reuses a valid `X-Request-Id` header if one is sent, or makes a new ID, and returns it in the `X-Request-Id` response header. Each request's log entries include that ID, so you can trace a request through the logs.

Use the shared logger in `src/lib/logger.ts` rather than `console.log`.

## Troubleshooting

**`docker compose up` fails with "port is already allocated" or "address already in use"**

Another program on your machine is already using port 3000 or 5432, often a local PostgreSQL. Choose a different host port in `.env`:

```
DB_HOST_PORT=5433
DATABASE_URL=postgres://gdshub:gdshub@localhost:5433/gdshub
```

To find out what is using a port, run `lsof -nP -iTCP:5432 -sTCP:LISTEN`.

**The app exits straight away with "invalid configuration"**

A required environment variable is missing or invalid. The log message names each one. Check your `.env` file and make sure you loaded it into your shell.

**`/edit` gives page not found, or the app container exits straight away after you set `EDIT_MODE=test`**

Page not found means editing is off: the container didn't get `EDIT_MODE=test`. Check both variables are in `.env` and that you restarted with `docker compose up -d --build`. If the container exits, run `docker compose logs app`. The Docker image runs in production mode, so `EDIT_MODE=test` also needs `ALLOW_UNAUTHENTICATED_EDITING=yes`. Run `docker compose config` to see the values the container will get.

**Pages are empty or fail with "relation does not exist"**

The database isn't set up. Run `npm run db:reset`.

**`npm run db:reset` says "refusing to reset"**

The database holds something `db:reset` won't throw away, and the message says what. To start again, run `docker compose down -v`, then `docker compose up -d db` and `npm run db:reset`.

## Contributing

- Work follows the phases in [docs/build-plan.md](docs/build-plan.md).
- Write all user interface text in British English and follow the [GOV.UK style guide](https://www.gov.uk/guidance/style-guide).
- Every page must meet WCAG 2.2 AA and work without JavaScript.
- Never commit data from the current Hub, exports or database dumps. Tests use made-up sample data only.
- After each phase, add a handover note in `docs/progress/progress-phase<N>.md` and a summary in [docs/progress/progress.md](docs/progress/progress.md).
- Claude Code finishes each phase with the project skills in `.claude/skills`. See [docs/claude-skills.md](docs/claude-skills.md).

## Licence

[MIT licence](LICENCE)
