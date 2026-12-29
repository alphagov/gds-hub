# The development environment, built from the modules in dependency order:
#
#   network -> security -> database -> storage -> service -> cdn -> edge
#
# Each module takes only what the ones before it output. The roles the service
# and tasks run as, and the build pipeline, are managed outside this
# repository; this stack reads the role ARNs from SSM Parameter Store.
#
# The service, the CloudFront distribution and the WAF association are created
# in a second apply (create_service), once the first image has been pushed and
# the schema migrated.

locals {
  name        = "hub-development"
  environment = "development"

  # Everyone signs in with Google to read, and editors and admins can edit.
  # The settings that identify the Hub come from terraform.tfvars.
  edit_mode = "jwt"
  editing   = local.edit_mode != "off"
  sign_in   = local.edit_mode == "jwt"

  # The HUB_SESSION cookie's iss, and its aud, the Hub's host.
  edit_jwt_issuer   = "gds-hub-${local.environment}"
  edit_jwt_audience = trimprefix(var.hub_url, "https://")

  # The content sync (Phase 16). Its resources, its sync header secret and the
  # buckets are in the infrastructure repository. Set this to true once that
  # repository has applied them and the content_sync_ values are in the
  # environment's tfvars: this stack then gives the app its CONTENT_SYNC_
  # settings, reading the bucket names from SSM, and opens the sync endpoint in
  # the regional WAF. /internal/* is blocked for everyone else either way. The
  # images the sync copies are served by the app, not by CloudFront.
  content_sync = false

  # How fast the deploy build rolls out a new image (.codebuild/deploy.yml, step 4).
  # Development finds breakage before production would, so it waits 1 minute
  # after the canary and 1 after the full traffic shift: a short window for the
  # canary's alarm to roll back an obvious failure. Health checks are quick and
  # old tasks drain for 30 seconds. Express Mode's defaults are 3 and 3 minutes,
  # 30-second checks with 5 to pass, and 300 seconds. The service has no health
  # check grace period, so 3 failures, not 2, mark a task unhealthy.
  rollout = {
    canary_bake_minutes           = 1
    bake_minutes                  = 1
    health_check_interval_seconds = 10
    health_check_timeout_seconds  = 5
    healthy_threshold             = 2
    unhealthy_threshold           = 3
    deregistration_delay_seconds  = 30
  }
}

module "network" {
  source = "../../modules/network"

  name = local.name
}

module "security" {
  source = "../../modules/security"

  name   = local.name
  vpc_id = module.network.vpc_id
}

module "database" {
  source = "../../modules/database"

  name                   = local.name
  private_subnet_ids     = module.network.private_subnet_ids
  security_group_id      = module.security.database_security_group_id
  deletion_protection    = var.database_deletion_protection
  rotate_master_password = var.rotate_database_password
}

module "storage" {
  source = "../../modules/storage"

  name = local.name
}

# The app's secrets. The infrastructure repository creates them, allows the
# execution role to read them, and an administrator sets their values. The one
# that signs editing previews is needed whenever editing is on; the Google
# client secret and the key that signs the HUB_SESSION cookie only with sign-in.
data "aws_secretsmanager_secret" "preview_signing" {
  count = local.editing ? 1 : 0

  name = "${local.name}-app-preview-signing"
}

data "aws_secretsmanager_secret" "sign_in_client_secret" {
  count = local.sign_in ? 1 : 0

  name = "${local.name}-app-sign-in-client-secret"
}

data "aws_secretsmanager_secret" "session_key" {
  count = local.sign_in ? 1 : 0

  name = "${local.name}-app-session-key"
}

# The content sync's header value, from the infrastructure repository. The
# deploy and plan roles may read only this.
data "aws_secretsmanager_secret_version" "content_sync_header" {
  count = local.content_sync ? 1 : 0

  secret_id = "${local.name}-content-sync-header"
}

# The values are sensitive, so they stay out of plan output.
data "aws_ssm_parameter" "role" {
  for_each = toset(["execution", "infrastructure", "app-task", "data-migration-task"])

  name = "/hub/${local.environment}/roles/${each.key}"
}

# The content sync's bucket names, published by the infrastructure repository.
# The values are sensitive, so they stay out of plan output.
data "aws_ssm_parameter" "content_sync" {
  for_each = local.content_sync ? toset(["upload-bucket-name", "assets-bucket-name"]) : toset([])

  name = "/hub/${local.environment}/content-sync/${each.key}"
}

module "service" {
  source = "../../modules/service"

  name                            = local.name
  region                          = var.region
  subnet_ids                      = module.network.public_subnet_ids
  security_group_id               = module.security.tasks_security_group_id
  execution_role_arn              = data.aws_ssm_parameter.role["execution"].value
  infrastructure_role_arn         = data.aws_ssm_parameter.role["infrastructure"].value
  app_task_role_arn               = data.aws_ssm_parameter.role["app-task"].value
  data_migration_task_role_arn    = data.aws_ssm_parameter.role["data-migration-task"].value
  database_address                = module.database.address
  database_port                   = module.database.port
  database_name                   = module.database.database_name
  database_secret_arn             = module.database.master_user_secret_arn
  ecr_repository_url              = module.storage.ecr_repository_url
  app_log_group_name              = module.storage.app_log_group_name
  schema_migration_log_group_name = module.storage.schema_migration_log_group_name
  data_migration_log_group_name   = module.storage.data_migration_log_group_name
  create_service                  = var.create_service
  app_image                       = var.app_image
  schema_migration_image          = var.schema_migration_image
  edit_mode                       = local.edit_mode
  preview_signing_secret_arn      = one(data.aws_secretsmanager_secret.preview_signing[*].arn)
  sign_in_client_secret_arn       = one(data.aws_secretsmanager_secret.sign_in_client_secret[*].arn)
  session_key_arn                 = one(data.aws_secretsmanager_secret.session_key[*].arn)
  sign_in_client_id               = var.sign_in_client_id
  sign_in_allowed_domains         = var.sign_in_allowed_domains
  hub_url                         = var.hub_url
  edit_jwt_issuer                 = local.edit_jwt_issuer
  edit_jwt_audience               = local.edit_jwt_audience

  content_sync_enabled       = local.content_sync
  content_sync_environment   = local.environment
  content_sync_upload_bucket = try(data.aws_ssm_parameter.content_sync["upload-bucket-name"].value, null)
  content_sync_assets_bucket = try(data.aws_ssm_parameter.content_sync["assets-bucket-name"].value, null)
  content_sync_public_key    = var.content_sync_public_key
  content_sync_key_id        = var.content_sync_key_id
  content_sync_issuer        = var.content_sync_issuer
  content_sync_audience      = var.content_sync_audience

  # CloudFront and the load balancer both add to X-Forwarded-For.
  trust_proxy_hops = 2
}

module "cdn" {
  source = "../../modules/cdn"

  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  name                = local.name
  allowed_cidrs       = var.allowed_cidrs
  create_distribution = var.create_service
  origin_domain       = module.service.service_url
}

module "edge" {
  source = "../../modules/edge"

  name                   = local.name
  origin_verify_secret   = module.cdn.origin_verify_secret
  associate_with_service = var.create_service
  alb_arn                = var.alb_arn
  content_sync_enabled   = local.content_sync
  content_sync_header    = one(data.aws_secretsmanager_secret_version.content_sync_header[*].secret_string)

  # The load balancer lookup must wait until the service has created it, and
  # the web ACL must only start requiring CloudFront's header once the
  # distribution is deployed.
  depends_on = [module.service, module.cdn]
}
