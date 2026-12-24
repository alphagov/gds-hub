# Setting up the production environment

The steps to create the production environment and deploy to it for the first time. Most of it goes through pull requests and the existing pipelines. Some one-off tasks need an admin with access to the production account. Each step says which.

This repository is public. Never paste a real value (account ID, ARN, resource ID, hostname, email, secret) into it, into a pull request or into a GitHub log. Read Terraform outputs into shell variables with `terraform output -raw <name>` and don't print them.

## What runs where

| Where                                    | What                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Infrastructure repository, its workflows | Roles, secrets (without values), CodeBuild projects, database permissions, the role task workflow    |
| This repository, `Deploy` and `plan.yml` | Image build, schema migration, every service change after the first                                  |
| An admin, locally (go-live day)          | Secret values, the environment's first deploy, the pipeline's Terraform settings, the data migration |

The admin does the first deploy because the deploy and plan builds only work on an environment whose service already exists (`.codebuild/deploy.yml`). They read outputs such as `service_image` that stay empty until then. From the second deploy on, everything goes through `Deploy`.

The admin needs the production account's admin role in the AWS CLI, Terraform at the version in `.terraform-version` and Docker that can build `linux/arm64`.

## Before you start

Merged to `main`:

1. The database users and IAM sign-in (migration `0009_database_roles`, `DATABASE_AUTH`).
2. The service module change that runs the app as `hub_app` with `DATABASE_AUTH=iam` and no master secret. This is in `modules/service`, so `environments/production` gets it when it is copied from development.
3. Optional: the role task that sets any role, its task definition and its workflow. Without it, the admin makes the first admin by hand (step 8).

Agreed with the team:

- **The Hub's address.** `HUB_URL` and the Google redirect URI depend on it. With the default `*.cloudfront.net` address, it isn't known until the first deploy, so the service starts with sign-in off and gets it in the first pipeline deploy (step 7). A custom domain needs `modules/cdn` to support one first.
- **Production's rollout speed.** Development waits 1 minute after the canary and 1 after the full traffic shift. Production should wait longer, for example Express Mode's defaults of 3 and 3.
- **Who approves production deploys.** This is set on the `production` GitHub environment.

## 1. Infrastructure repository: the account and roles

_Pull request and apply workflow in the infrastructure repository. Its account bootstrap, which the workflows depend on, is applied locally as that repository describes._

For the production account:

1. The runtime roles, with their ARNs in SSM Parameter Store at `/hub/production/roles/<key>`:
   - `execution`: pulls the image and reads the app's secrets and the RDS master secret.
   - `infrastructure`: for Express Mode.
   - `app-task`: the app and the schema migration task. Give it `rds-db:connect` on `arn:aws:rds-db:<region>:<account>:dbuser:*/hub_app`.
   - `data-migration-task`: as in `docs/migration.md`.
   - `role-assignment-task`: trusted by `ecs-tasks.amazonaws.com` with an `aws:SourceAccount` condition. Its only permission is `rds-db:connect` on `arn:aws:rds-db:<region>:<account>:dbuser:*/hub_ecs_task_role_assignment`.
2. The app's secrets, with no values: `hub-production-app-preview-signing`, `hub-production-app-sign-in-client-secret` and `hub-production-app-session-key`. The execution role can read them.
3. The CodeBuild plan and deploy projects, and the secrets they read `TFVARS` and `TF_BACKEND` from.
4. Trust for the `production` and `production-plan` GitHub environments in the deploy and plan roles.

The database permissions name the user but wildcard the database's resource ID, which doesn't exist until step 4. This removes a circular dependency between the two repositories: the permissions need the database, and the database's first deploy needs the roles. It's safe because the production account only ever has one database. If another database is ever added to that account, name the resource ID instead.

## 2. This repository: add the environment

_Pull request in this repository. `Test` and `Terraform checks` run on it._

1. Copy `infrastructure/terraform/environments/development` to `environments/production`, without `terraform.tfvars`, `backend.hcl` and `.terraform/`.
2. In `main.tf`, set `name = "hub-production"`, `environment = "production"`, `edit_mode = "off"` and the production `rollout` values.
3. Add the `production` directory to the validate step of `Terraform checks` in `.github/workflows/plan.yml`.

Don't add `production` to the plan or deploy matrices yet. Their builds fail until the service exists (step 7).

Merge it. The admin deploys from `main`.

## 3. Admin, locally: set the secret values

Without printing anything:

```sh
aws secretsmanager put-secret-value \
  --secret-id hub-production-app-preview-signing \
  --secret-string "$(openssl rand -hex 32)"

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out session-key.pem
aws secretsmanager put-secret-value \
  --secret-id hub-production-app-session-key \
  --secret-string file://session-key.pem
rm session-key.pem
```

The Google client secret comes in step 6.

## 4. Admin, locally: the first deploy

From an up-to-date `main`, in `infrastructure/terraform/environments/production`:

1. **Settings.** Make `terraform.tfvars` and `backend.hcl` from the `.example` files. Set `database_deletion_protection = true`, the production `allowed_cidrs` and `create_service = false`.
2. **First apply.** It creates the network, the database (with IAM sign-in on), ECR, the log groups, the WAF and the task definitions, but no service.

   ```sh
   terraform init -backend-config=backend.hcl
   terraform apply
   ```

3. **The first image.** Build it and push it to ECR, tagged with the commit. The pipeline builds every image after this one.

   ```sh
   REPOSITORY_URL=$(terraform output -raw ecr_repository_url)
   aws ecr get-login-password | docker login --username AWS --password-stdin "${REPOSITORY_URL%%/*}"
   docker build --platform linux/arm64 --build-arg APP_VERSION="$(git rev-parse --short HEAD)" --tag "$REPOSITORY_URL:$(git rev-parse HEAD)" .
   docker push "$REPOSITORY_URL:$(git rev-parse HEAD)"
   IMAGE="$REPOSITORY_URL@$(aws ecr describe-images --repository-name "${REPOSITORY_URL#*/}" --image-ids imageTag="$(git rev-parse HEAD)" --query 'imageDetails[0].imageDigest' --output text)"
   ```

4. **Schema migration.** This creates the tables and the `hub_app` and `hub_ecs_task_role_assignment` users. The task must stop with exit code 0, and its log must show `migrations applied`.

   ```sh
   terraform apply -var "schema_migration_image=$IMAGE"
   aws ecs run-task \
     --cluster "$(terraform output -raw cluster_name)" \
     --task-definition "$(terraform output -raw schema_migration_task_family)" \
     --launch-type FARGATE \
     --network-configuration "$(terraform output -raw one_off_task_network_configuration)"
   ```

5. **The service.** Set `create_service = true` in `terraform.tfvars` and apply. This creates the Express service, CloudFront and the WAF association. The app signs in to the database as `hub_app` with an IAM token.

   ```sh
   terraform apply -var "app_image=$IMAGE" -var "schema_migration_image=$IMAGE"
   ```

   If it doesn't become healthy, see [If the service doesn't start](#if-the-service-doesnt-start).

6. **Pin the load balancer.** Set `alb_arn` in `terraform.tfvars` to `terraform output -raw load_balancer_arn`, then apply again with the same `-var`s. Expect no changes.
7. **Check it.** From an allowed address, `/health` and `/policies` work through the CloudFront address (`terraform output -raw cloudfront_domain`). They give 403 from an address that isn't allowed, and from the Express address directly.

## 5. Google: register the Hub

_Someone who manages GDS's Google Cloud._

Make an internal OAuth client of type "Web application" for production, with the redirect URI `https://<hub address>/sign-in/callback`. Production has its own client, never development's.

## 6. Admin, locally: hand the settings to the pipeline

1. Set the Google client secret without printing it, or paste it in the AWS console:

   ```sh
   aws secretsmanager put-secret-value \
     --secret-id hub-production-app-sign-in-client-secret \
     --secret-string "<client secret>"
   ```

2. In `terraform.tfvars`, remove `app_image` (the pipeline passes it from now on), and set `sign_in_client_id`, `sign_in_allowed_domains` and `hub_url` (`https://<hub address>`, no trailing slash).
3. Put `terraform.tfvars` and `backend.hcl` in the pipeline's secrets (names from the infrastructure repository):

   ```sh
   aws secretsmanager put-secret-value --secret-id "<terraform variables secret name>" --secret-string file://terraform.tfvars
   aws secretsmanager put-secret-value --secret-id "<terraform backend secret name>" --secret-string file://backend.hcl
   ```

4. In GitHub, Settings, Environments:
   - `production-plan`: all branches, no reviewers. Secrets `AWS_ROLE_ARN` (the plan role), `CODEBUILD_PROJECT` (the plan project) and `AWS_REGION`.
   - `production`: `main` only, with the agreed required reviewers. Secrets `AWS_ROLE_ARN` (the deploy role), `CODEBUILD_PROJECT` (the deploy project) and `AWS_REGION`.

## 7. This repository: switch on sign-in and the pipeline

_Pull request in this repository, then `Deploy`._

1. Set `edit_mode = "jwt"` in `environments/production/main.tf`.
2. Add `production` to the matrices in `.github/workflows/plan.yml` and `.github/workflows/deploy.yml`.

On the pull request, `Terraform plan (production)` should show only the sign-in settings changing on the service. Merge it and approve the production deploy. `Deploy` builds the image, runs the schema migration, gives the service sign-in and runs the smoke test. Then:

- The app logs `sign-in provider is ready`, and an account outside the allowed domains is refused.
- The run's GitHub log has no account ID or `arn:aws` in it.

The matrix deploys development and production side by side, so production doesn't wait for development to pass. Its required reviewers are what hold it back.

## 8. Make the first admin

A new database has no admins. Either:

- _Infrastructure repository workflow:_ run the role task workflow with the email and `admin`, if it's merged. It signs in as `hub_ecs_task_role_assignment`.
- _Admin, locally:_ run the schema migration task definition with its command overridden to `node dist/db/scripts/grant-admin.js <email>`. It signs in as the master user.

Sign in as that person and check `/admin/members` opens. They add everyone else there.

## 9. Admin, locally: load the data

Run the data migration as described in `docs/migration.md`. It uses the data migration task definition and signs in as the master user.

## If the service doesn't start

In the app's log group:

- `PAM authentication failed for user "hub_app"`: the app task role is missing `rds-db:connect` for `hub_app` (step 1), or IAM sign-in is off on the database.
- `role "hub_app" does not exist`: the schema migration didn't run (step 4).
- `self-signed certificate` or `does not match certificate's altnames`: TLS to the database. Check the RDS CA bundle in the image.
- A configuration error naming `DATABASE_PASSWORD` or `DATABASE_URL`: the service is still being given the master secret, so the change in [Before you start](#before-you-start) item 2 isn't in this commit.

If the image build fails the RDS CA bundle checksum, AWS has rotated the bundle: download the new one, check its certificates and update the hash in the `Dockerfile`.

## After the first deploy

- **Every change goes through `Deploy`.** Changes to `terraform.tfvars` also mean putting it in the pipeline's variables secret again.
- **Roll forward, don't roll back past the switch to IAM.** A commit from before it can't sign in as `hub_app`, and its Terraform would give the app the master secret again.
- **Master password rotation** (`rotate_database_password`) no longer affects the app. The migration tasks read the secret when they start.
- **When a migration adds a table,** `hub_app` gets read and write access to it automatically. Anything else needs a grant in the migration.
