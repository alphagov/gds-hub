variable "region" {
  description = "AWS region for the development environment."
  type        = string
  default     = "eu-west-2"
}

variable "allowed_cidrs" {
  description = "IPv4 address ranges allowed to reach the service through CloudFront. Set them only in the git-ignored terraform.tfvars."
  type        = list(string)
  sensitive   = true
}

variable "create_service" {
  description = "Create the Express service and the CloudFront distribution, and attach the WAF. Leave false for the first apply; set true once the first image is pushed and the schema migrated."
  type        = bool
  default     = false
}

variable "app_image" {
  description = "The image the service runs, by digest. Needed when create_service is true. The deploy pipeline sets it on every deploy; once it does, leave it out of terraform.tfvars and pass it with -var when applying by hand."
  type        = string
  default     = ""
}

variable "schema_migration_image" {
  description = "The image the schema migration task runs, by digest. The deploy pipeline sets it on every deploy. Leave null for the placeholder."
  type        = string
  default     = null
}

variable "alb_arn" {
  description = "ARN of the load balancer Express Mode created. Set it once the service exists (the load_balancer_arn output), so a deploy never replaces the web ACL association. Leave empty only for the apply that creates the service."
  type        = string
  default     = ""
}

variable "rotate_database_password" {
  description = "Leave RDS's automatic rotation of the master password on. Off in development, because running tasks keep the old password until they restart."
  type        = bool
  default     = false
}

variable "database_deletion_protection" {
  description = "Stop the database being deleted."
  type        = bool
  default     = false
}

variable "sign_in_client_id" {
  description = "The Google OAuth client's ID (SIGN_IN_CLIENT_ID)."
  type        = string
  sensitive   = true
}

variable "sign_in_allowed_domains" {
  description = "Email domains that may sign in, separated by commas (SIGN_IN_ALLOWED_DOMAINS)."
  type        = string
  sensitive   = true
}

variable "hub_url" {
  description = "The Hub's https address as people see it, with no path (HUB_URL). The Google client's redirect URI is this followed by /sign-in/callback."
  type        = string
  sensitive   = true
}

# The content sync's settings that don't come from the infrastructure
# repository's SSM parameters. They are only needed once local.content_sync in
# main.tf is true, so they default to null and the plan refuses to go on
# without them only then. They describe the sync Lambda's signing key and token.

variable "content_sync_public_key" {
  description = "The PEM public key (P-256) of the KMS key the sync Lambda signs its token with (CONTENT_SYNC_PUBLIC_KEY)."
  type        = string
  default     = null
  sensitive   = true
}

variable "content_sync_key_id" {
  description = "The ID of that KMS key (CONTENT_SYNC_KEY_ID)."
  type        = string
  default     = null
  sensitive   = true
}

variable "content_sync_issuer" {
  description = "The iss of the sync Lambda's token (CONTENT_SYNC_ISSUER)."
  type        = string
  default     = null
  sensitive   = true
}

variable "content_sync_audience" {
  description = "The aud of the sync Lambda's token (CONTENT_SYNC_AUDIENCE)."
  type        = string
  default     = null
  sensitive   = true
}
