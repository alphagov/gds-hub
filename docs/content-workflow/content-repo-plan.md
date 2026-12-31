# Plan: sync long-form pages through S3, a Lambda and a Hub API endpoint

Status: agreed, and partly built. Rewritten 2026-12-16 for option 7 in `options.md`, which replaces the earlier ECS task design. The earlier example repository was dropped. The diagrams are in `content-sync-flow.md`.

- **Built in this repository:** this repository's part of 16b (the regional WAF and CloudFront rules) and the Hub's part of 16c: the endpoint, token check, planner, background runs, images and the `/content-assets/*` route. The service module can pass the `CONTENT_SYNC_*` settings to ECS, but development has them switched off (`content_sync = false`) until the rest exists. See `docs/progress/progress-phase16.md`.
- **Not built yet:** the content repository (16a, pending, to be delivered in future), the AWS resources in `gds-hub-infra` (16b) and the Lambda's code (16c, waiting for `@aws-sdk/client-kms`).

## Context

Long-form pages (the `pages` table: `policy`, `service_guide`, `guidance`, `general`, `whats_new`) move to a separate, **private** repository, `gds-hub-content`, of `.md` files and the images they use. When a change is made, it has to reach the Hub's database and show at the right address, with the right breadcrumbs, images and search results.

### Requirements

1. **The content repository only uploads to S3.** Its workflows have a role that can do nothing else. They never reach the Hub, its database or anything in its network.
2. **Upload only what changed:** pages and images.
3. **A Lambda calls an API endpoint on the Hub app,** and the app writes to the database.
4. **Keep the audit trail exactly as it works today.**
   - Every change to `pages` goes through `repos.pages` and writes an `audit_log` row in the same transaction. Each row holds the full row before and after, the changed fields, the actor, a request ID and a change summary.
   - A change that changes nothing writes nothing.
   - "Last edited" on the read pages keeps working.
5. **Images referenced in the markdown display correctly.**
6. **Two environments, in separate AWS accounts:**
   - **Development** syncs on every pull request, and can be run by hand from any branch. A weekly scheduled run resets development's pages to `main`.
   - **Production** syncs on every merge to `main`, with no approval step.
7. **Secure first, then cheap, then fast.**

## Decisions

- **2026-12-16: the Lambda runs outside the VPC.** It calls the app's Express URL with its own sync header and a KMS-signed token, and `/internal/*` is blocked at CloudFront. A Lambda inside the VPC would need a NAT gateway (about $80 a month for both accounts) for no security gain, or endpoints and an internal route to the app (about $70 a month, and ECS Express Mode may not allow it).
- **2026-12-17: security review.** The controls it asked for are written into this plan, mainly in "Security controls". The main ones:
  - the sync has its own origin credential, valid only for the sync endpoint;
  - assets get their own response headers;
  - production only moves forward;
  - the manifest is strictly checked;
  - sync jobs are bounded;
  - an ADR records the design.

## Findings that shape the design

- **The app has no internal address.**
  - The Express load balancer is public. The regional WAF (`modules/edge`) blocks any request without CloudFront's secret `X-Origin-Verify` header, and CloudFront's WAF applies the IP allow-list. The app applies Google sign-in.
  - The app's tasks run in the public subnets, and the VPC has **no NAT gateway**. The private subnets only hold RDS and have no route out.
  - A Lambda inside the VPC therefore can't reach the app, S3 or KMS without a NAT gateway or VPC endpoints, which cost money in each account. There is no service discovery to reach the tasks directly.
- **The app can already reach S3:** the tasks' security group allows HTTPS out, and they have public IPs.
- **CloudFront caches only `/assets/*` today.** Content images need no new behaviour: the app serves them, behind sign-in (DX-395), so they pass through the default one and are never cached by CloudFront.
- **What the audit code accepts** (`src/repositories/repository.ts`, `src/services/audit/actor.ts`, `src/presenters/last-edited.ts`):
  - It accepts a person's email address or a `SYSTEM_ACTORS` name.
  - A system actor's changes show as "Last edited on DATE".
- **One new dependency on the app side,** `express-rate-limit`, for the endpoint's rate limit. `js-yaml`, `zod`, `marked`, `sanitize-html` and `@aws-sdk/client-s3` were already there. The Lambda's KMS signing needs `@aws-sdk/client-kms`, which is not a dependency yet: the developer adds it.

## The design

See `content-sync-flow.md` for the diagrams.

### 1. What the workflow uploads

It uploads to the upload bucket, in the environment's own account:

- **Objects, stored by their content:** `objects/<sha256>` for every page and image file in the commit that S3 doesn't already have.
  - The upload uses `PutObject` with `If-None-Match: *`, so an existing object is never overwritten. The role needs no read or list access.
  - An object that already exists returns 412, which the workflow treats as "already there". Only changed or new files are actually sent.
- **A manifest, written last:** `manifests/<environment>/<commit sha>.json`. It lists every file at that commit:
  - its path, its SHA-256, its size and its kind (page or image);
  - the commit SHA, the PR number and the first line of the commit message;
  - the mode: `apply`, or `reset` for the weekly run.
- **A full manifest every time, small uploads every time.** The manifest is a few KB even for thousands of pages. Because it's complete, the app can work out what was removed or moved, and a missed or failed sync is put right by the next one. Only files the database doesn't already have at that SHA-256 are read and written.

### 2. The Lambda

- **Trigger:** an S3 event for `manifests/*`.
- **Runs outside the VPC,** so it reaches S3, KMS and the Express URL with no NAT gateway or endpoints.
- **What it does:**
  1. Checks the manifest against its schema (see "Security controls") and its size.
  2. Signs a short-lived token with an asymmetric KMS key (`kms:Sign`). The claims are `iss` (the Lambda), `aud` (the app), `exp` (5 minutes), `jti` (a single-use ID), and the manifest key with its SHA-256.
  3. POSTs the token to `/internal/content-sync` on the Express URL, with the sync header, a value of its own that it reads from Secrets Manager. It never holds CloudFront's `X-Origin-Verify` value.
  4. Treats a 202 as success. On a failure, it lets the S3 event retry (twice), then sends the event to a dead-letter queue with an alarm.
- **Permissions:** read `manifests/*`, sign with one KMS key, read one secret, send to the dead-letter queue. Nothing else.

### 3. The endpoint on the Hub app

`POST /internal/content-sync`:

- **Only reachable by the sync.**
  - CloudFront's web ACL blocks `/internal/*`.
  - The regional WAF accepts the sync header only on `POST /internal/content-sync`, and refuses any other request to `/internal/*`, whichever header it carries.
  - The sync header doesn't let anything reach the rest of the app.
- **Verifies the token** against the KMS public key, which comes from config.
  - It checks the signature, `iss`, `aud`, `exp` and `jti`. The `jti` must not have been seen before, which needs a small table.
  - The algorithm and key ID are fixed. `none` and any shared-secret (HS) algorithm are refused.
  - Anything else gets 401. The check doesn't depend on the load balancer being unreachable, as `CLAUDE.md` requires.
  - The route is not under `/edit/*` and doesn't use the sign-in session.
- **Accepts the job and returns 202,** then works in the background, so a large sync isn't limited by the load balancer's idle timeout.
  - It records the job in a new `content_sync_runs` table: commit, manifest, status, counts and errors. This is a schema change, made additively.
  - One sync runs at a time, enforced with a database advisory lock. A new job replaces one still waiting for the same environment, so at most one is queued.
  - Each run gets a sequence number for its environment, from the manifest's upload time as S3 records it. A run that isn't newer than the last one applied is recorded and refused.
  - On startup, the app marks any run left "running" (for example by a deploy) as failed and releases its lock.
  - Responses are `Cache-Control: no-store`.
- **The work:**
  1. Download the manifest and check its SHA-256.
  2. Work out what changed, compared with `pages`.
  3. Download only the changed objects from S3 and check each SHA-256.
  4. Validate every changed page with the Hub's rules, and every image (see "Images").
  5. Apply everything in **one transaction** through `repos.pages` and `repos.redirects`. The actor is `system:content_sync`.
  6. Copy accepted images to the assets bucket.
- **Modes for each environment.** The Hub's own config says which modes it accepts: development `apply` and `reset`, production `apply` only. The limit on how many pages one sync may remove always applies on production.
- **Limits for each run:** the number of files, each file's size and the total bytes are capped. Images are copied as streams, not held in memory.
- **All or nothing.** If anything fails, nothing is written, the run is marked failed, and an alarm fires. The next sync tries the whole manifest again.
- **The app's task role gains:** read on the upload bucket, and read and write on the assets bucket. Nothing is cached by CloudFront, so it needs no invalidation permission.

### 4. Images

- **Where they live:** images sit next to the pages, in `images/<section>/...`, and are referenced with relative paths: `![Diagram of the process](../images/policies/approval-flow.png)`.
- **Alt text:** every image must have it. The check refuses an image with none, for WCAG 2.2 AA.
- **Allowed images:** PNG, JPEG, WebP and GIF, up to a set size such as 5 MB.
  - The file type is checked from the file's own bytes, not its name.
  - **SVG is refused,** because it can carry script.
  - The app sets `Content-Type` itself. Nothing the uploader sends is trusted.
- **Serving (changed for DX-395):** the app copies an accepted image to a private assets bucket under the image's own path, `images/<section>/...`, and serves it itself at `/content-assets/<section>/...`, after the same sign-in check as every page. CloudFront does not forward to the bucket: it can't check the `HUB_SESSION` cookie, so a route straight to the bucket would be open to anyone on the IP allow-list. The bucket is reached only by the app's task role.
  - The image route sets its own headers: `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'none'`, `Cross-Origin-Resource-Policy: same-origin` and `Cache-Control: private`, so no shared cache keeps it.
  - The `Content-Type` comes from the extension, which the sync has checked against the file's first bytes. Nothing in the bucket's own metadata is trusted.
  - An image's address is its path, so a changed image replaces the old one at the same address. Browsers keep it for at most five minutes.
- **Rewriting links:** when the page is synced, the relative path in the markdown is rewritten to `/content-assets/<section>/...`. A relative link that isn't to an image in the manifest fails the sync. Links to other sites and links starting with `/` are left alone, so migrated pages keep working. `src/lib/markdown.ts` still sanitises everything on render.
- **An image that doesn't exist** in the manifest fails the check and the sync.
- **Metadata:** photos can carry personal data, such as a location. DX-395 doesn't strip it, because this is an internal site with little traffic; stripping it is in `docs/backlog.md`.
- **Migrated pages:** they link to images under `MIGRATION_ASSET_BASE_PATH`. `src/lib/markdown.ts` is not narrowed to `/content-assets/`, so those keep working until they move.

## The workflows in the content repository

There are three. Every one pins actions to full commit SHAs, sets `permissions: {}` at the top, and passes untrusted values (branch names, PR titles, commit messages) only through `env:`, never `${{ }}` inside `run:`. CODEOWNERS covers `.github/workflows/`.

### `check.yml`, on pull requests

- **Permissions:** `contents: read`, no AWS access.
- **What it checks:** front matter, type and folder, slugs, redirects, raw HTML, image references, image types and sizes, and alt text.
- **Required to pass** before merging.

### `sync-development.yml`, on pull requests, by hand from any branch, and weekly

- **Triggers:**
  - `pull_request`, for opened, synchronised and reopened pull requests;
  - `workflow_dispatch`, from any branch;
  - `schedule`, weekly, for example early on Monday.
- **Job:** in the `content-development` environment, whose deployment branches are **all branches**. Permissions are `contents: read` and `id-token: write`. Concurrency is `content-development`, without cancelling a run in progress.
- **Steps:**
  1. Check every page.
  2. Upload new objects.
  3. Upload the manifest, with `mode: apply` for a pull request or a run by hand, or `mode: reset` for the schedule.
- **The weekly reset:** it checks out `main` and uploads its manifest with `mode: reset`.
  - The app then makes development's synced pages match `main` exactly. Pages from pull requests that were never merged are removed or put back, each change audited.
  - It only touches pages that came from the content repository, never tools, services or other data.
- **Role:** `content-upload-development`, in the development account. It can only:
  - `s3:PutObject` on `objects/*` and `manifests/development/*` in the development upload bucket;
  - with the `If-None-Match` condition on `objects/*` where IAM supports it, or with bucket versioning and a lifecycle rule otherwise.
- **Trust policy:** the audience, plus the subject `repo:<owner>@<owner-id>/<repo>@<repo-id>:environment:content-development`, in the immutable format for repositories created after 15 July 2026. Its `job_workflow_ref` must be `sync-development.yml`.

### `sync-production.yml`, on merge to `main`

- **Triggers:** `push` to `main`, and `workflow_dispatch` (only allowed from `main` by the environment).
- **Job:** in the `content-production` environment, with deployment branches `main` only and **no required reviewers**. Permissions are `contents: read` and `id-token: write`. Concurrency is `content-production`, without cancelling a run in progress.
- **Steps:** the same as development, with `mode: apply`. Before uploading, it checks that its commit is still the tip of `main` (`git ls-remote origin refs/heads/main`), and stops if not. Re-running an old run then changes nothing.
- **Rolling back:** revert the change and merge the revert. Never re-run an older sync.
- **Role:** `content-upload-production`, in the production account, limited to the production upload bucket.
- **Trust policy:** the subject `...:environment:content-production`, and `job_workflow_ref` of `sync-production.yml@refs/heads/main`.

### Is running development from any branch safe?

It is a reasonable risk, with these limits in place.

**What a person with write access could do**, by pushing a branch or editing the workflow on their branch (a pull request runs its own version of the workflow):

- upload any content to development, without review;
- use the development upload role.

**What limits it**

- **The role:** it can only put new objects in one development bucket, under two prefixes. It can't read, list, delete or overwrite, and it can't reach the Hub, its network or production.
- **The production role:** it trusts only the `content-production` environment on `main`, so a branch can't get it. It's in another account.
- **The app's checks:** everything uploaded is checked by the app before it is written: the token, the SHA-256 of every file, the front matter, raw HTML and image types. Markdown is sanitised on render, so the worst case is unreviewed content on the development site, which only people inside the allow-list can see. Each change is audited with its commit and PR, and the weekly reset removes it.
- **The repository:** it's private.
  - Keep "Run workflows from fork pull requests" and "Send secrets and write tokens to fork pull requests" **off**, enforced by an organisation policy or ruleset so they can't be switched on by accident. A fork's pull request then gets no OIDC token, so it can't upload.
  - Allow forking only if needed.
- **Bucket size:** the bucket keeps everything uploaded. A lifecycle rule expires objects no manifest still uses after a set time, with versioning on. Storage costs are pennies.

**What isn't covered**

- **A person with write access could upload large files to fill the bucket.** The app ignores anything a manifest doesn't use, and object size limits and an S3 storage alarm make it visible.
- **Two open pull requests share one development site,** so the last one to sync wins until the next sync or the weekly reset. This is acceptable for development. Preview environments for each pull request are out of scope.

## Security controls

These come from the security review on 2026-12-17. Each part's "Done when" checks them.

- **Its own origin credential.** The sync uses its own header value, accepted by the regional WAF only on `POST /internal/content-sync`. CloudFront's `X-Origin-Verify` value stays only with CloudFront and never opens `/internal/*`. The KMS-signed token is the app's own check on top.
- **The manifest is checked strictly,** by both the Lambda and the Hub, against `schema/manifest.schema.json`:
  - each SHA-256 is 64 lower-case hex characters;
  - paths are relative and normalised, with no `..`, backslashes or leading `/`, and only in listed folders;
  - there are caps on the number of files and each file's size;
  - the kind is page or image, and the mode is `apply` or `reset`.
- **Modes and limits belong to the Hub,** not the uploader. Production accepts `apply` only, and the removal limit always applies there.
- **Production only moves forward.** The workflow uploads only from the tip of `main`, and the Hub refuses a run that isn't newer than the last one applied.
- **Sync work is bounded.** At most one job is queued for each environment. Runs have file and byte limits, and images are streamed. Interrupted runs are marked failed on startup. If this proves too heavy for the web tasks, run the job as a one-off ECS task started by the endpoint instead (open question 1).
- **Assets have their own headers,** set by the app's image route.
- **Images:** the type comes from the bytes and SVG is refused. Metadata isn't removed yet (see `docs/backlog.md`).
- **KMS:**
  - only the Lambda's role can `kms:Sign`, and the key policy has no wildcard principals;
  - CloudTrail alerts on any other caller;
  - the Hub fixes the algorithm and key ID.
- **Logging and alerting:**
  - log and alert on refused tokens (401s), replayed `jti`s, refused manifests, failed runs and the dead-letter queue;
  - never log the token, either header value or page content;
  - the Lambda's log groups have retention set;
  - CloudTrail covers the new roles and key in both accounts.
- **Responses:** `/internal/*` is `Cache-Control: no-store`.
- **Repository settings:** the fork settings that must stay off are enforced by an organisation policy or ruleset.
- **To check before 16b:** whether IAM can enforce `If-None-Match` on `PutObject`. If it can't, the bucket keeps versions, and the Hub's SHA-256 check still refuses a changed object.
- **ADR:** the design is recorded in `docs/gds-hub-adr.md` (Content sync): the Lambda outside the VPC, the KMS-signed token, the sync's own origin credential, and the new components outside ADR-FD004.

## Keeping the audit trail

Every write goes through `repos.pages.create`, `update` and `remove`, and `repos.redirects`, inside one transaction. So each audit row is written in the same transaction as its change, as today.

- **Who:** add `content_sync: "system:content_sync"` to `SYSTEM_ACTORS`. Read pages show "Last edited on DATE". The GitHub person behind the change isn't a verified Hub identity, so it doesn't go in `actor_subject`.
- **Why and where from:**
  - `change_summary`: "Content repository: #<PR> at <short SHA>: <first line>", trimmed and stripped of control characters. A weekly reset is labelled "Content repository: reset to <short SHA>".
  - `request_id`: the `content_sync_runs` ID, which links back to the commit and the workflow run.
  - On development, the PR number, commit and message come from whatever was uploaded, so `content_sync_runs` records them as given by the uploader. On production, they come from the workflow on `main`.
- **The person:** changes are recorded as `system:content_sync`, so the person behind each one is in GitHub's history. Keep the content repository's pull requests and GitHub's audit log for at least as long as `audit_log`.
- **What:** `before`, `after` and `changed_fields` are filled in by the repository. An unchanged page writes nothing and adds no audit row.
- **Moves and removals:** a move is an `update` of the slug plus a redirect, and a removal is a `remove`, each audited with the full row.
- **Images** aren't in `pages`. The pages that use them record the change of address in their markdown, so a changed image shows in the page's audit row as a changed `body_markdown`.

## Sections and folders

The Hub owns the list of sections: the `page_type` enum, `SECTIONS` in `src/site-map.ts`, the routes and the breadcrumbs. The content repository keeps one copy, `schema/sections.json`. Both sides fail closed:

- **A folder the content repository doesn't list:** the check refuses it.
- **A type this Hub environment doesn't have:** the app refuses the whole sync before writing.
- **To add a section:** the Hub first, in both environments, then the content repository.
- **To remove a section:** the content first, synced to both environments, then the Hub, in two steps.

## Shared core

- **Front matter:** title, `type`, summary, owner, owner contact, `service` for service guides, last reviewed, published and `redirect_from`.
  - The slug is the file name, kebab-case and at most 160 characters.
  - The section comes from `type`, which must agree with the folder. Breadcrumbs and the address follow from `type`.
- **Validator:** `zod` and `js-yaml`, in the app, used by the endpoint. The content repository's check uses a copy, or later calls the Hub's from the public repository at a pinned commit.
- **Planner:** compares a manifest with `pages`. It is a pure function, so it can be unit tested.
- **Apply:** one transaction, audited, as above.
- **First sync:** export today's pages into the content repository first, outside the sandbox, so the first sync removes nothing by accident. A safety limit refuses a sync that would remove more than a set share of pages, unless it is a weekly reset or run by hand with an override.

## Phases

The work is split into three parts. 16a and 16b are what the team asked for. 16c is the Hub app's side, which neither covers: the endpoint, the sync core and the Lambda's code. It could be folded into 16b, but it's the largest part and is application code, not infrastructure.

| Phase | What                                                                                               | Where                                                                                 | Depends on                                                                        | Days         |
| ----- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------ |
| 16a   | Content repository: layout, images, checks, the manifest and the three workflows that upload to S3 | `gds-hub-content` (new, private)                                                      | Nothing to build. 16b to upload for real                                          | 3 to 5       |
| 16b   | Infrastructure: buckets, roles, the Lambda's resources, KMS, CloudFront and WAF, in both accounts  | `gds-hub-infra` (all new AWS resources); this repository (WAF and CloudFront changes) | Production's service Terraform (only development exists in this repository today) | 4 to 7       |
| 16c   | Hub app: the endpoint, the sync core, image handling on the Hub and the Lambda's code              | This repository                                                                       | 16a's manifest format. 16b to run end to end                                      | 11 to 16     |
|       | **Total**                                                                                          |                                                                                       |                                                                                   | **18 to 28** |

16a and 16c can run side by side once the manifest format is agreed, which is 16a's first step. Approvals in `gds-hub-infra` are on top of these estimates.

### Phase 16a: the content repository

**Goal:** a private `gds-hub-content` repository whose workflows check every page and image, and upload only what changed, with a manifest, to the right account's upload bucket.

**In scope**

- **Layout:** section folders matching `schema/sections.json`, images in `images/<section>/`, the front matter schema, and invented sample pages and images only.
- **The check** (`scripts/validate.mjs`, plain Node with no dependencies):
  - front matter, type and folder, slugs, redirects and raw HTML;
  - images: every reference resolves to a file in the repository, alt text is present, the type is PNG, JPEG, WebP or GIF by its bytes, SVG is refused, and size limits hold.
- **The manifest** (`scripts/manifest.mjs`): every file's path, SHA-256, size and kind, plus the commit, PR number, first line of the commit message and mode (`apply` or `reset`). Its format is written down in `schema/manifest.schema.json`, because 16c reads it.
- **The upload** (`scripts/upload.sh` or a step in the workflows):
  - `PutObject` with `If-None-Match: *` for each object, treating 412 as "already there";
  - the manifest last;
  - `--dry-run` writes the manifest locally without AWS.
- **The three workflows:**
  - `check.yml`: pull requests, read-only.
  - `sync-development.yml`: pull requests, by hand from any branch, and weekly with `mode: reset` from `main`.
  - `sync-production.yml`: merges to `main`.
  - All of them are pinned to full SHAs, with `permissions: {}` at the top and untrusted values only through `env:`. The AWS settings are environment secrets in `content-development` and `content-production`.
- **CODEOWNERS, branch protection settings, Dependabot for Actions, README and runbook:** re-running a sync, the weekly reset, adding a section, and the fork settings that must stay off.

**Out of scope:** any AWS resource (16b), anything on the Hub (16c), and exporting today's pages (the developer does this before the first real sync).

**Done when**

- The check passes on the samples and fails, with a clear message, on hand-written bad fixtures: each front matter rule, HTML, a missing image, missing alt text, an SVG, a renamed non-image file and an oversized image.
- `--dry-run` gives the same manifest for the same commit every time, and the manifest passes its schema.
- `sync-production.yml` stops when its commit is no longer the tip of `main`.
- No identifiers or real content in the repository. Every placeholder is marked.
- A review of the workflows against the GitHub hardening list in this plan finds nothing.

**Before the session:** create the private repository. Decide whether the session builds it in a folder of this repository (then the developer moves it) or in a clone of it. The ADR for this design (see "Security controls") is agreed before any Phase 16 part starts.

### Phase 16b: infrastructure

**Goal:** in each account, the AWS resources the workflows upload to and the Lambda runs with, each with least privilege.

**Where:** almost all of it is in the private `gds-hub-infra`, through its reviewed plan and apply workflows. It is private, it's applied by an administrator, and it already holds the roles and secrets. This repository has only the parts of its existing `cdn` and `edge` modules that the deploy pipeline already applies.

| `gds-hub-infra`                                                                                                                                                                                            | This repository                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Upload role (put-only) and its OIDC trust, for each environment                                                                                                                                            | Regional WAF (`modules/edge`): allow the sync header on `POST /internal/content-sync` only; block every other `/internal/*` request |
| Upload and assets buckets: encryption, versioning, public access blocked, TLS only, lifecycle rules, bucket policies (the assets bucket has no policy for CloudFront: only the app's task role reaches it) | CloudFront (`modules/cdn`): block `/internal/*`                                                                                     |
| KMS signing key; only the Lambda's role can sign                                                                                                                                                           | Reads the sync header value from `gds-hub-infra`, by name, at apply time                                                            |
| The Lambda (a placeholder until 16c), its S3 trigger (off until 16c), dead-letter queue, log group and alarms                                                                                              |                                                                                                                                     |
| The Lambda's role; the app task role's new permissions (read the upload bucket, read and write the assets bucket)                                                                                          |                                                                                                                                     |
| The sync header secret, with its generated value; the deploy role may read that one secret, for the WAF rule                                                                                               |                                                                                                                                     |
| The buckets' names, published to SSM like the role ARNs                                                                                                                                                    |                                                                                                                                     |
| CloudTrail alert on any other `kms:Sign` caller                                                                                                                                                            |                                                                                                                                     |

**Rules:** nothing in this repository names a bucket, role or key, or holds a value. Every new output is `sensitive = true`.

**Out of scope:** the Lambda's code and the endpoint (16c), the content repository (16a), and production, which has no service Terraform yet.

**Done when**

- Both repositories' plans for development show only the new resources and the WAF and CloudFront changes, and a platform engineer has reviewed the role, bucket and key policies.
- From a test workflow run, the upload role can put a new object but can't read, list, delete or overwrite one, and can't be assumed from another branch or environment.
- `/internal/*` through CloudFront is refused. On the Express URL, the sync header works only on `POST /internal/content-sync`, and CloudFront's origin value doesn't open `/internal/*`.
- An image put in the assets bucket by hand is served at `/content-assets/*` by the app to someone signed in, is refused when signed out, and the bucket refuses direct access.
- Only the Lambda's role can sign with the KMS key.

**Before the session:** this repository's session changes `modules/cdn`, `modules/edge` and the development stack, and lists what `gds-hub-infra` must add, in the Phase 16 handover. `gds-hub-infra` is changed in its own repository.

### Phase 16c: the Hub app

**Goal:** the endpoint and the Lambda that turn a manifest into audited page changes.

**In scope**

- **The shared core** described above: validator, planner, apply and the `content_sync` system actor.
- **`POST /internal/content-sync`:**
  - the token check (signature, `iss`, `aud`, `exp` and single-use `jti`);
  - 202 and a background job, with `content_sync_runs` and a `jti` table as an additive migration;
  - an advisory lock, at most one queued job, a sequence number for each environment, and recovery of interrupted runs;
  - the `apply` and `reset` modes, allowed per environment;
  - the strict manifest schema, the limits for each run, the fixed token algorithm, and logging without secrets;
- **Images on the Hub:** check the bytes, copy to the assets bucket, rewrite links, and serve them at `/content-assets/*` to people who are signed in.
- **The Lambda's code** (`src/lambda/content-sync/`): checks the manifest, signs with KMS, POSTs, and leaves failures to S3 retries and the dead-letter queue.
- **Tests:**
  - unit tests for the validator, planner, token check and link rewriting;
  - integration tests: one audit row for each real change, none for an unchanged file, moves write redirects, a reset leaves other data alone, a failure writes nothing, a replayed `jti` is refused, an older run is refused, production refuses `reset`, and a manifest that breaks the schema writes nothing.

**Out of scope:** the infrastructure (16b) and the content repository (16a).

**Done when:** the tests above pass. A synthetic manifest applied twice changes nothing the second time. Lint, typecheck, test and test:e2e are green. The security scan and pre-commit review have been done.

**Before the session:** the developer adds `@aws-sdk/client-kms`. The manifest schema from 16a is agreed. Decide how the Lambda's code, built here, reaches the function in `gds-hub-infra`: an administrator's apply, or one narrow permission for the deploy role to update that function's code.

## Cost

Running costs are under about $5 a month for both accounts.

- **Lambda:** a few seconds a sync, within the free tier.
- **KMS:** about $1 a month for each key.
- **Secrets Manager:** about $0.40 a month for each secret.
- **S3:** pennies.
- **CloudFront:** image requests are passed to the app, at its normal rates, and not cached.

The app does the work in the tasks it already runs. Putting the Lambda inside the VPC would add a NAT gateway or endpoints in each account, about $70 a month or more, which is why it runs outside.

## Out of scope

- Preview environments for each pull request.
- Editing pages in the Hub again.
- Dropping `pages.status`. The sync writes `published` until the two-step removal is done.
- Showing the GitHub person who merged a change ("Last edited by NAME").
- Moving the app behind an internal load balancer. That would let the Lambda run inside the VPC, but it is a change to the whole service.

## Decided

1. **Where the sync job runs:** in the web app's background, with the limits in "Security controls".
2. **Images:** PNG, JPEG, WebP and GIF, checked by their bytes, with SVG refused, in `images/<section>/`. Nothing is re-encoded, so no image library is added. Metadata, size and pixel limits are in `docs/backlog.md`.
3. **The weekly reset:** its day and time are set in `sync-development.yml` (Phase 16a). Clearing the upload bucket's unused objects is left to its lifecycle rule.
4. **Removed files:** the page is removed, but only if the last successful run applied it, and within the removal limit. A moved page keeps its old address as a redirect.
5. **First sync:** today's pages are exported into the content repository first, by the developer, so the first sync removes nothing by accident.
6. **Phase 16c:** kept as its own phase.

## Housekeeping

This file and `content-sync-flow.md` are tracked and committed with the plan. They hold no identifiers, only placeholders. `options.md`, which compares the options considered, is a local note and is git-ignored.
