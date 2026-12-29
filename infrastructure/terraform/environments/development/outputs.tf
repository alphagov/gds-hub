# The deploy build in CodeBuild reads most of these with terraform output -raw.
# This repository is public and CI logs are publicly downloadable, so every
# output is marked sensitive. Add sensitive = true
# to any new output. Read values with terraform output -raw <name>.

output "region" {
  description = "AWS region."
  value       = var.region
  sensitive   = true
}

output "ecr_repository_url" {
  description = "URL of the ECR repository the workflow pushes to."
  value       = module.storage.ecr_repository_url
  sensitive   = true
}

output "cluster_name" {
  description = "Name of the ECS cluster."
  value       = module.service.cluster_name
  sensitive   = true
}

output "service_arn" {
  description = "ARN of the Express service, or null until create_service is true."
  value       = module.service.service_arn
  sensitive   = true
}

output "cloudfront_domain" {
  description = "The CloudFront distribution's *.cloudfront.net domain: the address to use for the Hub. Null until create_service is true."
  value       = module.cdn.domain_name
  sensitive   = true
}

output "service_url" {
  description = "Address of the service's load balancer, or null until create_service is true. It refuses requests that don't come through CloudFront."
  value       = module.service.service_url
  sensitive   = true
}

output "schema_migration_task_family" {
  description = "Family of the schema migration task definition."
  value       = module.service.schema_migration_task_family
  sensitive   = true
}

output "data_migration_task_family" {
  description = "Family of the data migration task definition."
  value       = module.service.data_migration_task_family
  sensitive   = true
}

output "public_subnet_ids" {
  description = "IDs of the public subnets, for one-off tasks."
  value       = module.network.public_subnet_ids
  sensitive   = true
}

output "tasks_security_group_id" {
  description = "ID of the security group for one-off tasks."
  value       = module.security.tasks_security_group_id
  sensitive   = true
}

output "database_address" {
  description = "The database's endpoint name."
  value       = module.database.address
  sensitive   = true
}

output "database_secret_arn" {
  description = "ARN of the RDS-managed secret holding the master user name and password."
  value       = module.database.master_user_secret_arn
  sensitive   = true
}

output "load_balancer_arn" {
  description = "ARN of the load balancer the web ACL is attached to, or null before the association exists."
  value       = module.edge.load_balancer_arn
  sensitive   = true
}

output "service_image" {
  description = "The image the service runs now, or null until create_service is true."
  value       = module.service.service_image
  sensitive   = true
}

output "schema_migration_image" {
  description = "The image the schema migration task runs now."
  value       = module.service.schema_migration_image
  sensitive   = true
}

output "one_off_task_network_configuration" {
  description = "The network configuration (AWS CLI shorthand) for running a one-off task: the schema migration."
  value       = "awsvpcConfiguration={subnets=[${join(",", module.network.public_subnet_ids)}],securityGroups=[${module.security.tasks_security_group_id}],assignPublicIp=ENABLED}"
  sensitive   = true
}

output "rollout" {
  description = "How fast the deploy build rolls out a new image: bake times, target group health checks and drain time. Read with terraform output -json."
  value       = local.rollout
  sensitive   = true
}

output "origin_verify_secret" {
  description = "Value of the X-Origin-Verify header the regional web ACL accepts. The deploy build's smoke test sends it to call the service directly."
  value       = module.cdn.origin_verify_secret
  sensitive   = true
}

output "cloudfront_distribution_arn" {
  description = "ARN of the CloudFront distribution, or null until create_service is true. The infrastructure repository's content assets bucket policy allows only this distribution."
  value       = module.cdn.distribution_arn
  sensitive   = true
}
