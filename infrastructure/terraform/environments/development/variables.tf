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
