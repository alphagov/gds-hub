variable "name" {
  description = "Prefix for resource names, for example \"hub-development\"."
  type        = string
}

variable "origin_verify_secret" {
  description = "Value of the X-Origin-Verify header CloudFront sends: the cdn module's origin_verify_secret output."
  type        = string
  sensitive   = true
}

variable "associate_with_service" {
  description = "Attach the web ACL to the service's load balancer. Set it to the same value as the service module's create_service, so the load balancer exists."
  type        = bool
  default     = false
}

variable "alb_arn" {
  description = "ARN of the load balancer Express Mode created. Leave empty to look it up by its AmazonECSManaged tag, which only works when the service is first created: set it once the load balancer exists."
  type        = string
  default     = ""
}

variable "content_sync_enabled" {
  description = "Open POST /internal/content-sync to requests carrying content_sync_header. Every other /internal path stays closed either way."
  type        = bool
  default     = false
}

variable "content_sync_header" {
  description = "Value of the x-content-sync header the content sync's Lambda sends, from the infrastructure repository's secret. Needed when content_sync_enabled is true."
  type        = string
  default     = null
  sensitive   = true

  validation {
    condition     = var.content_sync_header == null || length(coalesce(var.content_sync_header, "")) >= 32
    error_message = "content_sync_header must be at least 32 characters."
  }
}
