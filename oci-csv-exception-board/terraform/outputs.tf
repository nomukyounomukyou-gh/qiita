output "region" {
  value = var.region
}
output "app_url" {
  value = local.web_enabled && var.enable_https_demo ? oci_apigateway_deployment.https_demo[0].endpoint : "http://${oci_load_balancer_load_balancer.edge.ip_address_details[0].ip_address}"
}
output "http_app_url" {
  value = "http://${oci_load_balancer_load_balancer.edge.ip_address_details[0].ip_address}"
}
output "load_balancer_id" {
  value = oci_load_balancer_load_balancer.edge.id
}
output "bucket_name" {
  value = oci_objectstorage_bucket.incoming.name
}
output "object_namespace" {
  value = data.oci_objectstorage_namespace.current.namespace
}
output "repository_name" {
  value = oci_artifacts_container_repository.web.display_name
}
output "adb_id" {
  value = oci_database_autonomous_database.app.id
}
output "function_id" {
  value = try(oci_functions_function.intake[0].id, null)
}
output "container_instance_id" {
  value = try(oci_container_instances_container_instance.web[0].id, null)
}
output "functions_log_id" {
  value = oci_logging_log.functions.id
}
