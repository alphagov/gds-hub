output "cluster_name" {
  description = "Name of the ECS cluster."
  value       = aws_ecs_cluster.this.name
  sensitive   = true
}

output "cluster_arn" {
  description = "ARN of the ECS cluster."
  value       = aws_ecs_cluster.this.arn
  sensitive   = true
}

output "service_arn" {
  description = "ARN of the Express service, or null while create_service is false."
  value       = one(aws_ecs_express_gateway_service.this[*].service_arn)
  sensitive   = true
}

output "service_url" {
  description = "Address of the service's load balancer, or null while create_service is false."
  value       = try(aws_ecs_express_gateway_service.this[0].ingress_paths[0].endpoint, null)
  sensitive   = true
}

output "schema_migration_task_family" {
  description = "Family of the schema migration task definition. The deploy build runs it."
  value       = aws_ecs_task_definition.schema_migration.family
  sensitive   = true
}

output "data_migration_task_family" {
  description = "Family of the data migration task definition."
  value       = aws_ecs_task_definition.data_migration.family
  sensitive   = true
}

output "service_image" {
  description = "Image the service runs now, or null while create_service is false. The deploy build passes it back unchanged while it applies the schema migration's image."
  value       = try(aws_ecs_express_gateway_service.this[0].primary_container[0].image, null)
  sensitive   = true
}

output "schema_migration_image" {
  description = "Image the schema migration task definition runs now. Pass it back when applying by hand, so the task keeps its image."
  value       = local.schema_migration_image
  sensitive   = true
}
