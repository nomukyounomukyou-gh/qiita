resource "oci_functions_application" "intake" {
  compartment_id             = var.compartment_id
  display_name               = "${var.name}-intake"
  subnet_ids                 = [oci_core_subnet.tiers["app"].id]
  network_security_group_ids = [oci_core_network_security_group.tiers["worker"].id]
  shape                      = "GENERIC_X86"
  freeform_tags              = local.tags
}

resource "oci_functions_function" "intake" {
  count              = local.function_enabled ? 1 : 0
  application_id     = oci_functions_application.intake.id
  display_name       = "detect-exceptions"
  memory_in_mbs      = 512
  timeout_in_seconds = 60
  config = {
    DB_USER           = "BOARD_WORKER"
    DB_PASSWORD       = var.db_worker_password
    DB_CONNECT_STRING = local.db_string
    DB_SCHEMA         = "BOARD_APP"
    OBJECT_BUCKET     = oci_objectstorage_bucket.incoming.name
    OBJECT_NAMESPACE  = data.oci_objectstorage_namespace.current.namespace
  }
  source_details {
    source_type = "ARCHIVE"
    handler     = "index.js"
    archive_source_details {
      archive_source_type = "DIRECT_ARCHIVE"
      archive_file        = filebase64(var.function_archive_path)
    }
    runtime_config {
      runtime_config_type    = "FUNCTION_UPDATE"
      functions_runtime_name = "node24.ol9"
    }
  }
  freeform_tags = local.tags
}

resource "oci_events_rule" "intake" {
  count          = local.function_enabled ? 1 : 0
  compartment_id = var.compartment_id
  display_name   = "${var.name}-object-create"
  description    = "Run intake for new CSV files under incoming/"
  is_enabled     = var.enable_events
  condition = jsonencode({
    eventType = ["com.oraclecloud.objectstorage.createobject"]
    data = {
      resourceName      = ["incoming/*.csv"]
      additionalDetails = { bucketName = [oci_objectstorage_bucket.incoming.name] }
    }
  })
  actions {
    actions {
      action_type = "FAAS"
      function_id = oci_functions_function.intake[0].id
      is_enabled  = true
    }
  }
  depends_on = [oci_identity_policy.workloads]
}

resource "oci_logging_log_group" "workloads" {
  compartment_id = var.compartment_id
  display_name   = "${var.name}-logs"
  freeform_tags  = local.tags
}

resource "oci_logging_log" "functions" {
  display_name       = "intake-invoke"
  log_group_id       = oci_logging_log_group.workloads.id
  log_type           = "SERVICE"
  is_enabled         = true
  retention_duration = 30
  configuration {
    source {
      service     = "functions"
      resource    = oci_functions_application.intake.id
      category    = "invoke"
      source_type = "OCISERVICE"
    }
  }
}

resource "oci_container_instances_container_instance" "web" {
  count               = local.web_enabled ? 1 : 0
  availability_domain = var.availability_domain
  compartment_id      = var.compartment_id
  display_name        = "${var.name}-web"
  shape               = "CI.Standard.E4.Flex"
  shape_config {
    ocpus         = 1
    memory_in_gbs = 2
  }
  vnics {
    subnet_id             = oci_core_subnet.tiers["app"].id
    is_public_ip_assigned = false
    nsg_ids               = [oci_core_network_security_group.tiers["web"].id]
  }
  containers {
    display_name = "web"
    image_url    = var.web_image
    environment_variables = {
      PORT              = "8080"
      DB_USER           = "BOARD_APP"
      DB_PASSWORD       = var.db_app_password
      DB_CONNECT_STRING = local.db_string
    }
  }
  container_restart_policy = "ALWAYS"
  freeform_tags            = local.tags
  depends_on               = [oci_identity_policy.workloads]
}

data "oci_core_vnic" "web" {
  count   = local.web_enabled ? 1 : 0
  vnic_id = one(oci_container_instances_container_instance.web[0].vnics).vnic_id
}

resource "oci_load_balancer_load_balancer" "edge" {
  compartment_id             = var.compartment_id
  display_name               = "${var.name}-edge"
  shape                      = "flexible"
  subnet_ids                 = [oci_core_subnet.tiers["edge"].id]
  network_security_group_ids = [oci_core_network_security_group.tiers["edge"].id]
  is_private                 = false
  shape_details {
    minimum_bandwidth_in_mbps = 10
    maximum_bandwidth_in_mbps = 10
  }
  freeform_tags = local.tags
}

resource "oci_load_balancer_backend_set" "web" {
  load_balancer_id = oci_load_balancer_load_balancer.edge.id
  name             = "web"
  policy           = "ROUND_ROBIN"
  health_checker {
    protocol    = "HTTP"
    port        = 8080
    url_path    = "/healthz"
    return_code = 200
  }
}

resource "oci_load_balancer_listener" "http" {
  load_balancer_id         = oci_load_balancer_load_balancer.edge.id
  name                     = "demo-http"
  default_backend_set_name = oci_load_balancer_backend_set.web.name
  port                     = 80
  protocol                 = "HTTP"
}

resource "oci_load_balancer_backend" "web" {
  count            = local.web_enabled ? 1 : 0
  backendset_name  = oci_load_balancer_backend_set.web.name
  load_balancer_id = oci_load_balancer_load_balancer.edge.id
  ip_address       = data.oci_core_vnic.web[0].private_ip_address
  port             = 8080
}
