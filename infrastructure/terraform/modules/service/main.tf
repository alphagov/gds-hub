# The cluster, the app service (ECS Express Mode) and the two one-off task
# definitions. All three run the same image, with the same database settings.
#
# The database user and password come from the RDS-managed secret's JSON keys.
# ECS reads them when a task starts, so they never appear in Terraform state.
#
# The deploy pipeline sets the images. It applies the schema migration's image
# first, runs that task, then applies the service's image, so the schema is
# always migrated before new code starts serving. The data migration task
# definition keeps a placeholder: an administrator registers a revision by hand.

locals {
  database_environment = {
    NODE_ENV      = "production"
    AWS_REGION    = var.region
    DATABASE_HOST = var.database_address
    DATABASE_PORT = tostring(var.database_port)
    DATABASE_NAME = var.database_name
  }

  # Test mode lets anyone who can reach the service edit, without signing in.
  # In production mode the app needs it asked for twice.
  test_mode_editing_environment = {
    EDIT_MODE                     = "test"
    ALLOW_UNAUTHENTICATED_EDITING = "yes"
  }

  # Sign-in: everyone signs in with the OIDC provider to read, and the role
  # decides who can edit. The app refuses to start unless all of these are set.
  sign_in_environment = {
    EDIT_MODE               = "jwt"
    EDIT_JWT_ISSUER         = var.edit_jwt_issuer
    EDIT_JWT_AUDIENCE       = var.edit_jwt_audience
    SIGN_IN_CLIENT_ID       = var.sign_in_client_id
    SIGN_IN_ALLOWED_DOMAINS = var.sign_in_allowed_domains
    HUB_URL                 = var.hub_url
  }

  # Everything sign-in needs, checked before the service is changed.
  sign_in_settings = [
    var.sign_in_client_secret_arn,
    var.session_key_arn,
    var.sign_in_client_id,
    var.sign_in_allowed_domains,
    var.hub_url,
    var.edit_jwt_issuer,
    var.edit_jwt_audience,
  ]

  # The content sync: the app turns the endpoint on only when it has every one
  # of these, so they are given together or not at all.
  content_sync_environment = {
    CONTENT_SYNC_ENVIRONMENT   = var.content_sync_environment
    CONTENT_SYNC_BUCKET        = var.content_sync_upload_bucket
    CONTENT_SYNC_ASSETS_BUCKET = var.content_sync_assets_bucket
    CONTENT_SYNC_PUBLIC_KEY    = var.content_sync_public_key
    CONTENT_SYNC_KEY_ID        = var.content_sync_key_id
    CONTENT_SYNC_ISSUER        = var.content_sync_issuer
    CONTENT_SYNC_AUDIENCE      = var.content_sync_audience
  }

  app_environment = merge(
    local.database_environment,
    {
      PORT             = tostring(var.container_port)
      TRUST_PROXY_HOPS = tostring(var.trust_proxy_hops)
    },
    var.edit_mode == "test" ? local.test_mode_editing_environment : {},
    var.edit_mode == "jwt" ? local.sign_in_environment : {},
    var.content_sync_enabled ? local.content_sync_environment : {},
  )

  database_secrets = {
    DATABASE_USER     = "${var.database_secret_arn}:username::"
    DATABASE_PASSWORD = "${var.database_secret_arn}:password::"
  }

  # Only the service gets the editing secrets. The one-off tasks never edit.
  # Previews are signed whenever editing is on, with or without sign-in.
  app_secrets = merge(
    local.database_secrets,
    var.edit_mode != "off" ? { PREVIEW_SIGNING_SECRET = var.preview_signing_secret_arn } : {},
    var.edit_mode == "jwt" ? {
      SIGN_IN_CLIENT_SECRET = var.sign_in_client_secret_arn
      EDIT_JWT_PRIVATE_KEY  = var.session_key_arn
    } : {},
  )

  # The tag doesn't need to exist. The data migration keeps it until a revision
  # is registered by hand, and the schema migration until the first deploy.
  placeholder_image      = "${var.ecr_repository_url}:bootstrap"
  schema_migration_image = coalesce(var.schema_migration_image, local.placeholder_image)
}

resource "aws_ecs_cluster" "this" {
  name = var.name

  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

# The app

resource "aws_ecs_express_gateway_service" "this" {
  count = var.create_service ? 1 : 0

  service_name            = var.name
  cluster                 = aws_ecs_cluster.this.name
  execution_role_arn      = var.execution_role_arn
  infrastructure_role_arn = var.infrastructure_role_arn
  task_role_arn           = var.app_task_role_arn

  cpu                   = var.cpu
  cpu_architecture      = var.cpu_architecture
  memory                = var.memory
  health_check_path     = var.health_check_path
  wait_for_steady_state = true

  primary_container {
    image          = var.app_image
    container_port = var.container_port

    aws_logs_configuration {
      log_group         = var.app_log_group_name
      log_stream_prefix = "app"
    }

    dynamic "environment" {
      for_each = nonsensitive(toset(keys(local.app_environment)))

      content {
        name  = environment.key
        value = local.app_environment[environment.key]
      }
    }

    dynamic "secret" {
      for_each = nonsensitive(toset(keys(local.app_secrets)))

      content {
        name       = secret.key
        value_from = local.app_secrets[secret.key]
      }
    }
  }

  network_configuration {
    subnets         = var.subnet_ids
    security_groups = [var.security_group_id]
  }

  scaling_target {
    min_task_count            = var.min_task_count
    max_task_count            = var.max_task_count
    auto_scaling_metric       = "AVERAGE_CPU"
    auto_scaling_target_value = 60
  }

  lifecycle {
    precondition {
      condition     = var.app_image != ""
      error_message = "Set app_image to the image digest before setting create_service to true."
    }

    precondition {
      condition     = var.edit_mode == "off" || var.preview_signing_secret_arn != null
      error_message = "Editing (edit_mode \"test\" or \"jwt\") needs preview_signing_secret_arn."
    }

    precondition {
      condition     = var.edit_mode != "jwt" || alltrue([for value in local.sign_in_settings : value != null && value != ""])
      error_message = "edit_mode \"jwt\" needs sign_in_client_secret_arn, session_key_arn, sign_in_client_id, sign_in_allowed_domains, hub_url, edit_jwt_issuer and edit_jwt_audience."
    }

    precondition {
      condition     = !var.content_sync_enabled || alltrue([for value in values(local.content_sync_environment) : value != null && value != ""])
      error_message = "content_sync_enabled needs content_sync_environment, content_sync_upload_bucket, content_sync_assets_bucket, content_sync_public_key, content_sync_key_id, content_sync_issuer and content_sync_audience."
    }

    precondition {
      condition     = var.edit_mode != "jwt" || can(regex("^https://[^/?#]+$", coalesce(var.hub_url, "-")))
      error_message = "hub_url must be the Hub's https address, with no path or trailing slash."
    }
  }
}

# Schema migration: run by the deploy build (.codebuild/deploy.yml) before the
# service is updated.
# It uses the app's task role, which has no access to S3.

resource "aws_ecs_task_definition" "schema_migration" {
  family                   = "${var.name}-schema-migration"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.migration_task_cpu
  memory                   = var.migration_task_memory
  execution_role_arn       = var.execution_role_arn
  task_role_arn            = var.app_task_role_arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.cpu_architecture
  }

  container_definitions = jsonencode([
    {
      name      = "schema-migration"
      image     = local.schema_migration_image
      essential = true
      command   = ["node", "dist/db/scripts/migrate.js"]

      environment = [for key, value in local.database_environment : { name = key, value = value }]
      secrets     = [for key, value in local.database_secrets : { name = key, valueFrom = value }]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = var.schema_migration_log_group_name
          "awslogs-region"        = var.region
          "awslogs-stream-prefix" = "schema-migration"
        }
      }
    }
  ])
}

# Data migration: run by hand by a developer, with a command override for
# inventory, load or verify. The default command fails on purpose, so starting
# the task without an override doesn't start the web app.

resource "aws_ecs_task_definition" "data_migration" {
  family                   = "${var.name}-data-migration"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.migration_task_cpu
  memory                   = var.migration_task_memory
  execution_role_arn       = var.execution_role_arn
  task_role_arn            = var.data_migration_task_role_arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.cpu_architecture
  }

  container_definitions = jsonencode([
    {
      name      = "data-migration"
      image     = local.placeholder_image
      essential = true
      command   = ["node", "-e", "console.error('Give this task a command override.'); process.exit(1)"]

      environment = [for key, value in local.database_environment : { name = key, value = value }]
      secrets     = [for key, value in local.database_secrets : { name = key, valueFrom = value }]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = var.data_migration_log_group_name
          "awslogs-region"        = var.region
          "awslogs-stream-prefix" = "data-migration"
        }
      }
    }
  ])
}
