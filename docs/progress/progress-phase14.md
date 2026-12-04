# Phase 14: CI/CD pipeline

**Date:** 2026-11-30, updated 2026-12-04
**Status:** code and documentation complete. Lint, typecheck, Vitest, Playwright, `check:no-migration-data` and `check:no-aws-identifiers` ran in the sandbox. Terraform can't run in the sandbox. On the host, the developer ran `terraform fmt`, `validate` and `plan` for this stack and the infrastructure repository's stacks, and applied the hand-over to the infrastructure repository. **Since run:** the Deploy workflow and its CodeBuild build have deployed development, most recently by hand on 2026-12-04 with the rollout settings in [Deploys shorten the canary's waits](#decisions). The first-run checks are in [Steps to run on the host](#steps-to-run-on-the-host).

## What was built

- **Two workflows that reach AWS only through official actions**, pinned by SHA: `aws-actions/configure-aws-credentials` (OIDC, no stored keys) and `aws-actions/aws-codebuild-run-build`. The run action has `hide-cloudwatch-logs`, so the build's output never reaches the public Actions log. A failure shows only "Build status: FAILED".
  - `plan.yml`: on every pull request that changes a path in `.github/release-paths` (see [Only changes that matter run the pipelines](#decisions)), a `Terraform checks` job runs `terraform fmt -check` and `validate` in GitHub, with no AWS access or secrets (`hashicorp/setup-terraform`, and the only shell steps in `plan.yml`). Once they pass, for a pull request from this repository that isn't Dependabot's, it starts a read-only plan build.
  - `deploy.yml`: on a push to main that changes a path in `.github/release-paths`, runs `test.yml`, then starts the deploy build.
  - `changes.yml`: called by both. Runs `npm run ci:release-changes` (`scripts/ci/`, unit tested in `test/unit/ci/release-changes.test.ts`), which compares the pull request or push with what was there before and says whether a path in `.github/release-paths` changed. It reads the list as it was before the change, so a change can't narrow the list that judges it by accident; a pull request that edits the workflow or script itself is for the reviewers (CODEOWNERS covers `.github/` and `scripts/`). The job installs dependencies with `npm ci --ignore-scripts` like the tests, with `setup-node`'s npm download cache, and has no secrets.
- **Two buildspecs**, in `.codebuild/`, of plain commands. The environment's name comes from the workflow's matrix (`ENVIRONMENT`), the Terraform version is in `.terraform-version` (which tfenv, mise and asdf read too), and `TFVARS` and `TF_BACKEND` are filled from Secrets Manager by the project. CodeBuild's `amazonlinux-aarch64-standard:4.0` image has the AWS CLI, `jq`, `git` and Docker (checked in the image's Dockerfile). Terraform is downloaded from HashiCorp's release site and checked against a SHA-256 kept in `.codebuild/terraform.sha256`, so the build trusts nothing from the network. See [Terraform version and checksum](#terraform-version-and-checksum). Provider binaries are checked against the committed `.terraform.lock.hcl`.
  - `plan.yml`: `plan` against the real state, with the images running now. Nothing is saved or applied.
  - `deploy.yml`: build and push the image tagged with the commit (an existing tag is reused), apply the schema migration's new image, run the migration and stop if it fails, apply the service's new image (Terraform waits for the rollout), then smoke test `/health` and `/policies`. If anything fails after the service starts changing, including the smoke test, `post_build` logs an error and puts the service back on its previous image. The build stays failed, and the migration stays, which two-step schema changes allow.
- **Terraform owns both images again.** The `ignore_changes` on the service image is gone, and the schema migration task definition takes `schema_migration_image`. The deploy applies twice: first with the new migration image and the service's current one, so the schema is migrated before new code serves. The `service_image` output feeds the first apply. Because Terraform owns the images, an apply by hand must pass the images running now (the `service_image` and `schema_migration_image` outputs), so leave both out of `terraform.tfvars`, and an apply without them fails; see [Applying this stack by hand](#applying-this-stack-by-hand).
- **IAM, the pipeline and the bootstrap moved to a separate private infrastructure repository** (2026-12-02). It holds the account bootstrap (state bucket, GitHub OIDC provider, data migration bucket), the runtime roles the service and tasks run as, the CodeBuild projects with their roles, log groups, input secrets and GitHub trigger roles, and the roles people assume to work in the account. Its own workflows plan and apply them. This repository keeps the service infrastructure, the buildspecs and the workflows that start builds. `modules/iam`, `modules/pipeline`, `bootstrap/` and `modules/deploy-role` are removed from here.
- **The development stack reads the runtime role ARNs from SSM Parameter Store** (`/hub/development/roles/<role>`), which the infrastructure repository publishes. The values are sensitive, so they stay out of plan output. The stack has no other link to that repository: the two share only names.
- **The hand-over is applied.** The infrastructure repository imported the runtime roles and the data migration bucket, and this stack forgot them with `removed` blocks, so nothing was destroyed or recreated. The `removed` blocks are deleted now that they've been applied. The old deploy role that GitHub Actions assumed directly (`modules/deploy-role`) was destroyed.
- **`test.yml`** can be called by `deploy.yml`, and gained a `docker` job (build without pushing) and `check:no-aws-identifiers`.
- **`npm run check:no-aws-identifiers`** (`scripts/ci/`) fails if a tracked file holds an AWS account ID, in an ARN or an ECR registry address. AWS's example ID is allowed. The pre-commit hook (`.githooks/pre-commit`) runs it after `check:no-migration-data`.
- **Editing is on in development, in test mode** (2026-12-03). The service runs with `EDIT_MODE=test` and `ALLOW_UNAUTHENTICATED_EDITING=yes`, and gets `PREVIEW_SIGNING_SECRET` from Secrets Manager. It's switched by `test_mode_editing` in `environments/development/main.tf`. The one-off tasks don't get these settings.

## Key files

- `.github/workflows/plan.yml`, `deploy.yml`, `test.yml`
- `.codebuild/plan.yml`, `.codebuild/deploy.yml`
- `.codebuild/terraform.sha256`, `.terraform-version`
- `infrastructure/terraform/environments/development/`: role ARNs from SSM, the preview secret lookup, `test_mode_editing`, the `rollout` settings, new outputs (`service_image`, `schema_migration_image`, `one_off_task_network_configuration`, `origin_verify_secret`, `rollout`)
- `infrastructure/terraform/modules/service/`: image variables and test mode editing
- `infrastructure/terraform/modules/edge/`: `prevent_destroy` on the web ACL association
- `scripts/ci/`, `test/unit/ci/`, `.githooks/pre-commit`, `CODEOWNERS`

## Decisions

- **Everything that touches AWS runs in CodeBuild.** GitHub only starts it. The alternative, running ECR, ECS and Express actions on the runner, would put task and service ARNs and the load balancer's hostname in public logs.
- **GitHub environments decide who can start what.** `development-plan` (all branches) holds a role that can only start the read-only plan build. `development` (main only) holds the role for the deploy build. A branch rule doesn't match pull request runs, so `development-plan` must allow all branches.
- **Pull requests from forks and Dependabot get the checks, not the plan.** They don't get the environment's secrets, so the plan job is skipped rather than failing; it checks both the pull request's author and the run's actor. `terraform fmt` and `validate` still run, so a Dependabot provider update is formatted and validated against its new lock file before it can merge. Semver-major updates are ignored.
- **The plan takes no state lock** (`-lock=false`). With `use_lockfile` the lock is an S3 object, so locking needs write access, and a pull request check shouldn't be able to block a deploy.
- **Buildspecs are in the repo, not Terraform.** They are reviewed like code and easy to read. The deploy project builds the commit the workflow ran for, which is on main. The plan build's role is read-only.
- **Rollback is a re-run.** It also applies that commit's Terraform, so to undo an infrastructure change, roll forward instead. Re-running an earlier Deploy run deploys that run's commit. GitHub allows re-runs for 30 days, and ECR keeps only the newest `images_to_keep` images: an older image is rebuilt from its commit, not reused. For anything older, revert and merge. A manual input for a SHA would need a check that the commit is on main, which needs a shell.
- **A failed deploy rolls back only the image.** The first apply also applies the commit's configuration and infrastructure changes, and those stay; fix a failure they cause by rolling forward. The migration waits up to about 30 minutes.
- **Only changes that matter run the pipelines** (2026-12-04). `.github/workflows/changes.yml` compares the pull request or push with what was there before and says whether any path in `.github/release-paths` changed. `plan.yml` and `deploy.yml` both call it and skip their jobs (the checks and plan; the tests and deploy) when nothing did. The list is an allow list: the image's inputs, the infrastructure, `.terraform-version`, `.codebuild` and the pipeline's own workflows. A new kind of file doesn't run anything until it is added, so documentation, tests and Claude configuration need no upkeep. If something that matters is forgotten, run the Deploy workflow by hand. It is a skipped job, not a path filter on the workflow, because a skipped workflow leaves a required status check pending and blocks the merge. A manual run, and a push whose previous commit can't be found, always release. The plan runs for image-only changes too, because both workflows share the one list: it shows no changes. If the comparison fails, both workflows run everything, so a failure can't skip a required check. The comparison is with the previous push, not with what is deployed, so after a failed deploy a later push that changes nothing released doesn't retry it: run the Deploy workflow by hand. To roll back, re-run a run that deployed: a re-run of a skipped run is skipped again.
- **Deploys don't queue.** One runs at a time and is never cancelled half way, but GitHub keeps only the newest waiting deploy. A deploy's tests run in their own concurrency group, so a merge can't cancel them.
- **Roles and the pipeline are defined in a private repository.** This repository can be open about how the service is built and run without publishing who can do what in the account, and changes to roles get their own review and approval there. It doesn't change what a deploy can do: the deploy build still runs this repository's buildspec.
- **The two repositories share names, not values.** This stack reads role ARNs from SSM by a path built from the environment name, and the execution role reads the database secret by the prefix RDS gives the secrets it manages, because the account hosts only the Hub. So neither repository needs the other's outputs before its first apply.
- **The deploy role can't write IAM.** It can pass the environment's existing roles to ECS (needed to register task definitions and run the migration), read IAM and read the role parameters, nothing more. It can still change ECS, ECR, EC2, RDS, WAF, CloudFront and load balancer resources, because the deploy applies the whole stack. Its EC2, RDS, ECS, ECR, load balancer, log, WAF and CloudFront actions are limited to the regions in `allowed_regions` (this region and us-east-1, which IAM uses for CloudFront and global web ACLs). Narrow it further to ECS and ECR if infrastructure changes are ever applied outside the deploy.
- **Deploys shorten the canary's waits** (2026-12-04). Express Mode always deploys with a canary, and its strategy can't be changed. By default it waited 3 minutes after moving 5% of traffic and 3 more after moving the rest. Its target groups needed 5 health checks 30 seconds apart before a new task took traffic, and old tasks drained for 300 seconds. Development finds breakage before production would, so the deploy build's step 4 sets both waits to 1 minute, checks every 10 seconds with 2 to pass and 3 to fail, and drains for 30 seconds. The values are the `rollout` local in the environment's `main.tf`, so a production environment can choose its own. Express Mode doesn't expose these settings, so the build sets them on the ECS service (`update-service`, changing only the two waits) and on both target groups directly. The developer tried this by hand on 2026-12-04 with both waits at 0: `update-service` didn't start a deployment, the next deploy kept the values, and it was about 8 minutes faster. The waits were then set to 1 minute each, as a small buffer, so expect about 6 minutes faster. The build sets them on every deploy anyway, in case they drift. The trade-off: the canary's alarm rollback has a minute at each step instead of three, so at most it catches an obvious failure, not a slow one. Whether it can fire within a minute depends on the alarm Express Mode created (its period and evaluation periods), which hasn't been checked. The smoke test and post_build's rollback are the rest of the protection. The unhealthy threshold stays at 3, not 2, because the service has no health check grace period. The build stops before changing anything if the load balancer doesn't have exactly two target groups, so it can't change another Express service's.
- **The smoke test calls the service directly** with the `X-Origin-Verify` header, because CloudFront only admits the allow-listed addresses, which CodeBuild isn't on.
- **Pipeline and role changes are made in the infrastructure repository.** The deploy role can read the pipeline's CodeBuild projects but not change them, and can't change roles.
- **Nothing in the pipeline touches the data migration bucket.** It is managed in the infrastructure repository's bootstrap, which only an administrator applies. The deploy role has no S3 access beyond the state, the plan role can read only this environment's state, and no Terraform the pipeline runs has the bucket in its state.
- **Test mode editing in development is visible to everyone who can reach it.** Anyone on the allow-list can edit without signing in, and edits are recorded as the test mode actor. This is so editing can be tried before sign-in is delivered; switch it off then.
- **The preview secret is created in the infrastructure repository.** This stack's deploy role can't create secrets, and the execution role that reads it is defined there. Terraform creates the secret but not its value, as with the pipeline's input secrets, so the value never enters state. This stack looks the secret up by name.
- **`alb_arn` is pinned in development.** Any change to the service, which is every deploy, makes Terraform defer the load balancer lookup to apply. The web ACL association would then be replaced, leaving the load balancer without it for a moment. Setting `alb_arn` keeps the association's ARN known. The association also has `prevent_destroy`, so a plan that would replace it fails instead.
- **Teardown order.** The service no longer has `depends_on` on the roles, because they're in another stack. Destroy the service in this stack before its roles are removed.
- **The data migration task definition keeps its placeholder image.** An administrator registers a revision by hand, as `docs/migration.md` describes.

## Steps to run on the host

Values are secrets: read them with `terraform output -raw <name>` into shell variables and never print them.

Done on 2026-12-02 and 2026-12-03:

- The infrastructure repository's bootstrap and development stacks applied, importing the runtime roles and the data migration bucket.
- This stack applied, forgetting them and destroying the old deploy role. `terraform plan` shows no changes.
- The five pipeline variables (`github_oidc_provider_arn`, `github_repository`, `github_subject_prefix`, `state_bucket_name`, `migration_bucket_name`) removed from the real `terraform.tfvars`.
- The preview signing secret created in the infrastructure repository, with its value set.
- `alb_arn` pinned, `app_image` removed from the real `terraform.tfvars`, and the file put in the pipeline's variables secret again.

The sections below are for changes later, and for a new environment.

If this stack's `terraform.tfvars` or `backend.hcl` changes, put it in the pipeline's secrets again. The secret names are outputs of the infrastructure repository's development stack.

```sh
cd infrastructure/terraform/environments/development
aws secretsmanager put-secret-value \
  --secret-id "<terraform_variables_secret_name output of the infrastructure repository>" \
  --secret-string file://terraform.tfvars
aws secretsmanager put-secret-value \
  --secret-id "<terraform_backend_secret_name output of the infrastructure repository>" \
  --secret-string file://backend.hcl
```

### Switching on editing in development

Before the deploy that first runs with `test_mode_editing = true`:

1. In the infrastructure repository, create the preview signing secret (no value), named `<environment's name prefix>-app-preview-signing` as this stack expects, allow the execution role to read it, and allow the apply role to manage it. The bootstrap part of that is applied locally.
2. Set its value once, without printing it:

```sh
aws secretsmanager put-secret-value \
  --secret-id "<preview_signing_secret_name output of the infrastructure repository>" \
  --secret-string "$(openssl rand -hex 32)"
```

Until both are done, this stack's plan fails to find the secret, or the service's tasks fail to start.

### Pinning the load balancer ARN

Do this before merging, and before any deploy:

```sh
cd infrastructure/terraform/environments/development
terraform output -raw load_balancer_arn    # copy into alb_arn in terraform.tfvars; don't paste it anywhere else
```

Then put `terraform.tfvars` in the pipeline's variables secret again (above). A new environment leaves `alb_arn` empty for the apply that creates the service, then sets it.

### Applying this stack by hand

The pipeline sets both images on every deploy, so leave `app_image` and `schema_migration_image` out of `terraform.tfvars`. Then an apply that doesn't pass them fails the service's `app_image` check, instead of putting the service back on an old image. Pass the images running now:

```sh
cd infrastructure/terraform/environments/development
terraform apply \
  -var "app_image=$(terraform output -raw service_image)" \
  -var "schema_migration_image=$(terraform output -raw schema_migration_image)"
```

Until the first deploy after this change has recorded `schema_migration_image`, pass `"$(terraform output -raw ecr_repository_url):bootstrap"` for it: the task still has that placeholder. The first deploy of a new environment is as in `docs/progress/progress-phase13a.md`, except that the schema migration task gets its image from `-var "schema_migration_image=<image>"`, not from a revision registered by hand.

### GitHub environments

Check these are set in GitHub (Settings, Environments) before opening the pull request. The values are outputs of the infrastructure repository's development stack.

1. **`development-plan`:** deployment branches **all branches**, no reviewers. Secrets `AWS_ROLE_ARN` (`plan_role_arn`), `CODEBUILD_PROJECT` (`plan_project_name`) and `AWS_REGION` (this stack's `region`).
2. **`development`:** deployment branches **main only**. Secrets `AWS_ROLE_ARN` (`deploy_role_arn`), `CODEBUILD_PROJECT` (`deploy_project_name`) and `AWS_REGION`.
3. **Branch protection on main:** require a pull request, the `Test` jobs and `Terraform checks`. Don't require `Terraform plan`: it runs as `Terraform plan (development)`, but GitHub reports a skipped matrix job without the suffix, so a Dependabot or fork pull request could never meet that requirement.
4. **Check the trust subject.** The roles trust `repo:<owner>/<repo>:environment:<name>`. A repository created after 15 July 2026 uses an immutable form with owner and repository IDs. If the first run fails to assume the role, set `github_subject_prefix` in the infrastructure repository.

Before the first run, verify the Terraform checksum as described in [Terraform version and checksum](#terraform-version-and-checksum).

Then check, in this order:

1. Open a pull request from a branch in this repository. `Terraform plan` passes in GitHub and shows no AWS output. The plan is in the CodeBuild logs.
2. Open a Dependabot pull request, or re-run one. Confirm `Terraform checks` and `Test` run and `Terraform plan` is skipped.
3. Merge. `Deploy` runs `Test`, then the deploy. In the CodeBuild logs, check the migration's exit code, and that `/health` and `/policies` pass.
4. Search a finished run's GitHub log for the account ID and for `arn:aws`. Nothing should appear.
5. Roll back: re-run an earlier Deploy run. It should reuse that commit's image.

Things I couldn't confirm without AWS or GitHub, so look for them on the first runs:

- CodeBuild cloning this public repository without a GitHub credential. The run action's README doesn't say. If the build fails to import the source, add a CodeConnections connection or a source credential.
- The run action hiding all build output, and what it prints on a failure (it should say only that the build failed).
- The Terraform download matching its checksum.
- The region limit not blocking the deploy: an `AccessDenied` on a CloudFront or WAF call would mean IAM evaluated it in another region, so add that region to `allowed_regions`.
- The deploy role's permissions being enough for `terraform apply` and `ecs run-task` (an `AccessDenied` shows in the build logs; add what is missing in the infrastructure repository).
- `jq` being in the CodeBuild image. Step 4 is the first to use it. Amazon Linux standard images include it.
- The plan role reading the role parameters from SSM.
- The OIDC subject format for this repository's trigger roles.

## Checks

Run in the sandbox on 2026-12-03, after rebasing onto main:

| Check                              | Result                                 |
| ---------------------------------- | -------------------------------------- |
| `npm run lint`                     | Passes.                                |
| `npm run typecheck`                | Passes.                                |
| `npm test`                         | 63 files and 1,099 tests pass.         |
| `npm run test:e2e`                 | 175 pass, 6 are skipped and none fail. |
| `npm run check:no-migration-data`  | Passes.                                |
| `npm run check:no-aws-identifiers` | Passes.                                |

Run by the developer on the host on 2026-12-03:

| Check                             | Result                                                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `terraform fmt -check -recursive` | Passes, in this repository and the infrastructure repository.                                                                            |
| `terraform validate`              | Passes for this stack and the infrastructure repository's stacks.                                                                        |
| `terraform plan`                  | After the hand-over, no changes. With editing on and `alb_arn` pinned, only the service and the CloudFront distribution update in place. |

## Terraform version and checksum

The builds install the Terraform version in `.terraform-version`. They download `terraform_<version>_linux_arm64.zip` from `releases.hashicorp.com` and check it with `sha256sum --check` against `.codebuild/terraform.sha256`, which holds one line: `<sha-256>  terraform.zip`. A different download fails the build before anything else runs.

**Where the current hash came from.** Claude read it on 2026-11-30 from the `linux_arm64` line of `https://releases.hashicorp.com/terraform/1.12.2/terraform_1.12.2_SHA256SUMS`, fetched over HTTPS. It could not check HashiCorp's signature on that file in the sandbox. **Verify it yourself before the first run** with the steps below.

**To verify the hash, and to upgrade Terraform** (change `.terraform-version` and `.codebuild/terraform.sha256` together, in one pull request). These are HashiCorp's own [verification steps](https://developer.hashicorp.com/terraform/install#verify-the-integrity-of-the-download), for Terraform. Their examples use other products, so check every URL says `terraform`.

```sh
VERSION=$(cat .terraform-version)    # or the new version
BASE=https://releases.hashicorp.com/terraform/$VERSION

curl -s https://www.hashicorp.com/.well-known/pgp-key.txt | gpg --import
curl -Os $BASE/terraform_${VERSION}_linux_arm64.zip
curl -Os $BASE/terraform_${VERSION}_SHA256SUMS
curl -Os $BASE/terraform_${VERSION}_SHA256SUMS.sig

gpg --verify terraform_${VERSION}_SHA256SUMS.sig terraform_${VERSION}_SHA256SUMS
gpg --fingerprint security@hashicorp.com
shasum -a 256 -c terraform_${VERSION}_SHA256SUMS --ignore-missing

# Exactly what the build does, against the hash in the repository:
cp terraform_${VERSION}_linux_arm64.zip terraform.zip
shasum -a 256 -c .codebuild/terraform.sha256
```

- **`Good signature`** from "HashiCorp Security" is the pass. The warning that the key "is not certified with a trusted signature" is expected, because the key isn't in your web of trust. What establishes trust is the fingerprint: compare the one `gpg --fingerprint` prints with the one on <https://www.hashicorp.com/security>.
- **`terraform_<version>_linux_arm64.zip: OK`** from the `SHA256SUMS` check shows the download matches the signed list. The last check shows the hash in the repository matches the download.
- **To upgrade**, put the `linux_arm64` line's hash in `.codebuild/terraform.sha256` as `<hash>  terraform.zip`. A reviewer can repeat the same steps. Dependabot doesn't update either file.

## Blockers and missing packages

No packages are missing. No code blockers.

## Follow-ups

In `docs/backlog.md`:

- Look up the load balancer by a tag that identifies this service, and drop the edge module's module-level `depends_on`, so `alb_arn` needn't be pinned. Also stop every deploy planning a CloudFront update because the service's endpoint is unknown at plan time (Phase 14).
- Switch off test mode editing in development once sign-in is delivered (Phase 7).
- Run the plan build without internet access (Phase 14).
- Make `check:no-aws-identifiers` check the staged version of each file, as `check:no-migration-data` does (Phase 14).
- Add a production environment to the pipeline: a second environment directory here and in the infrastructure repository, and an entry in the workflows' matrices (Phase 14, when branching is decided).
- Scan the Terraform with tflint and checkov or Trivy (Phase 13a, for a later phase).

## Done when

- Every pull request is tested, and a same-repository pull request that changes a release path runs the read-only plan: built, not yet run in AWS. The release-path rules are unit tested, and the runner was run by hand against a scratch repository (documentation and tests only, then with `src`). The workflows' use of its output isn't tested until the first pull request and merge after it run in GitHub.
- A merge to main runs the tests and deploys to development: built, not yet run in AWS.
- A rollback is one manual run: built, not yet run in AWS.
