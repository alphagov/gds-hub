variable "name" {
  description = "Prefix for resource names, for example \"hub-development\"."
  type        = string
}

variable "region" {
  description = "AWS region, passed to the app and the logs."
  type        = string
}

variable "subnet_ids" {
  description = "IDs of the public subnets for the load balancer and tasks (from the network module). Express Mode needs at least two."
  type        = list(string)
}

variable "security_group_id" {
  description = "ID of the security group for tasks (from the security module)."
  type        = string
}

variable "execution_role_arn" {
  description = "ARN of the ECS execution role."
  type        = string
  sensitive   = true
}

variable "infrastructure_role_arn" {
  description = "ARN of the Express Mode infrastructure role."
  type        = string
  sensitive   = true
}

variable "app_task_role_arn" {
  description = "ARN of the app's task role. The schema migration task uses it too."
  type        = string
  sensitive   = true
}

variable "data_migration_task_role_arn" {
  description = "ARN of the data migration task's role."
  type        = string
  sensitive   = true
}

variable "edit_mode" {
  description = "How editing works (EDIT_MODE). \"off\": nobody can edit. \"test\": anyone who can reach the service can edit, without signing in; for development only. \"jwt\": everyone signs in with the OIDC provider to read, and editors and admins can edit."
  type        = string
  default     = "off"

  validation {
    condition     = contains(["off", "test", "jwt"], var.edit_mode)
    error_message = "edit_mode must be \"off\", \"test\" or \"jwt\"."
  }
}

variable "preview_signing_secret_arn" {
  description = "ARN of the Secrets Manager secret that signs previews (PREVIEW_SIGNING_SECRET, at least 32 characters). Needed whenever edit_mode isn't \"off\". The execution role must be allowed to read it."
  type        = string
  default     = null
  sensitive   = true
}

variable "sign_in_client_secret_arn" {
  description = "ARN of the Secrets Manager secret holding the OIDC client secret (SIGN_IN_CLIENT_SECRET). Needed when edit_mode is \"jwt\". The execution role must be allowed to read it."
  type        = string
  default     = null
  sensitive   = true
}

variable "session_key_arn" {
  description = "ARN of the Secrets Manager secret holding the PEM RSA private key that signs the HUB_SESSION cookie (EDIT_JWT_PRIVATE_KEY). Needed when edit_mode is \"jwt\". The execution role must be allowed to read it."
  type        = string
  default     = null
  sensitive   = true
}

variable "sign_in_client_id" {
  description = "The OIDC client ID (SIGN_IN_CLIENT_ID). Needed when edit_mode is \"jwt\"."
  type        = string
  default     = null
  sensitive   = true
}

variable "sign_in_allowed_domains" {
  description = "Email domains that may sign in, separated by commas (SIGN_IN_ALLOWED_DOMAINS). Needed when edit_mode is \"jwt\"."
  type        = string
  default     = null
  sensitive   = true
}

variable "hub_url" {
  description = "The Hub's https address as people see it, with no path (HUB_URL). The sign-in callback is made from it. Needed when edit_mode is \"jwt\"."
  type        = string
  default     = null
  sensitive   = true
}

variable "edit_jwt_issuer" {
  description = "The iss of the HUB_SESSION cookie (EDIT_JWT_ISSUER). Needed when edit_mode is \"jwt\"."
  type        = string
  default     = null
}

variable "edit_jwt_audience" {
  description = "The aud of the HUB_SESSION cookie (EDIT_JWT_AUDIENCE), such as the Hub's host. Needed when edit_mode is \"jwt\"."
  type        = string
  default     = null
  sensitive   = true
}

variable "database_address" {
  description = "The database's endpoint name (from the database module)."
  type        = string
  sensitive   = true
}

variable "database_port" {
  description = "The database's port (from the database module)."
  type        = number
}

variable "database_name" {
  description = "Name of the database (from the database module)."
  type        = string
}

variable "database_secret_arn" {
  description = "ARN of the secret RDS manages for the master user (from the database module)."
  type        = string
  sensitive   = true
}

variable "ecr_repository_url" {
  description = "URL of the ECR repository (from the storage module)."
  type        = string
}

variable "app_log_group_name" {
  description = "Name of the app's log group (from the storage module)."
  type        = string
}

variable "schema_migration_log_group_name" {
  description = "Name of the schema migration task's log group (from the storage module)."
  type        = string
}

variable "data_migration_log_group_name" {
  description = "Name of the data migration task's log group (from the storage module)."
  type        = string
}

variable "create_service" {
  description = "Create the Express service. Leave false until the first image has been pushed and the schema migrated."
  type        = bool
  default     = false
}

variable "app_image" {
  description = "Image the service runs, by digest, for example \"<repository url>@sha256:...\". Needed when create_service is true. The deploy pipeline sets it on every deploy."
  type        = string
  default     = ""
}

variable "schema_migration_image" {
  description = "Image the schema migration task runs, by digest. The deploy pipeline sets it on every deploy. Leave null for the placeholder."
  type        = string
  default     = null
}

variable "container_port" {
  description = "Port the app listens on."
  type        = number
  default     = 3000
}

variable "health_check_path" {
  description = "Path the load balancer checks."
  type        = string
  default     = "/health"
}

variable "cpu" {
  description = "CPU units for each app task (1024 is one vCPU)."
  type        = number
  default     = 512
}

variable "cpu_architecture" {
  description = "CPU architecture of the app and migration tasks. The image must be built for it."
  type        = string
  default     = "ARM64"

  validation {
    condition     = contains(["ARM64", "X86_64"], var.cpu_architecture)
    error_message = "cpu_architecture must be ARM64 or X86_64."
  }
}

variable "memory" {
  description = "Memory in MiB for each app task."
  type        = number
  default     = 1024
}

variable "min_task_count" {
  description = "Fewest app tasks."
  type        = number
  default     = 1
}

variable "max_task_count" {
  description = "Most app tasks."
  type        = number
  default     = 2
}

variable "trust_proxy_hops" {
  description = "How many proxies sit in front of the app (CloudFront and the load balancer are two). Read by the app as TRUST_PROXY_HOPS."
  type        = number
  default     = 1
}

variable "migration_task_cpu" {
  description = "CPU units for the migration tasks."
  type        = number
  default     = 512
}

variable "migration_task_memory" {
  description = "Memory in MiB for the migration tasks."
  type        = number
  default     = 1024
}

variable "content_sync_enabled" {
  description = "Give the service the content sync's settings (the CONTENT_SYNC_ variables), which turns on POST /internal/content-sync in the app. The app needs all of them or none, so every content_sync_ value below is needed when this is true. The one-off tasks never get them."
  type        = bool
  default     = false
}

variable "content_sync_environment" {
  description = "The environment the sync is for, \"development\" or \"production\" (CONTENT_SYNC_ENVIRONMENT). A manifest for any other environment is refused."
  type        = string
  default     = null

  validation {
    condition     = var.content_sync_environment == null || contains(["development", "production"], coalesce(var.content_sync_environment, "-"))
    error_message = "content_sync_environment must be \"development\" or \"production\"."
  }
}

variable "content_sync_upload_bucket" {
  description = "Name of the upload bucket the content repository writes to (CONTENT_SYNC_BUCKET)."
  type        = string
  default     = null
  sensitive   = true
}

variable "content_sync_assets_bucket" {
  description = "Name of the private bucket the sync copies images to and the app serves them from (CONTENT_SYNC_ASSETS_BUCKET)."
  type        = string
  default     = null
  sensitive   = true
}

variable "content_sync_public_key" {
  description = "The PEM public key (P-256) of the KMS key the Lambda signs its token with (CONTENT_SYNC_PUBLIC_KEY)."
  type        = string
  default     = null
  sensitive   = true
}

variable "content_sync_key_id" {
  description = "The ID of that KMS key, which the token names in its header (CONTENT_SYNC_KEY_ID)."
  type        = string
  default     = null
  sensitive   = true
}

variable "content_sync_issuer" {
  description = "The iss of the Lambda's token (CONTENT_SYNC_ISSUER)."
  type        = string
  default     = null
  sensitive   = true
}

variable "content_sync_audience" {
  description = "The aud of the Lambda's token (CONTENT_SYNC_AUDIENCE)."
  type        = string
  default     = null
  sensitive   = true
}
