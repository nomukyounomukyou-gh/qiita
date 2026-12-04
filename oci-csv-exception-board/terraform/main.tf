locals {
  tags             = { Project = "csv-exception-board", Stage = "example" }
  public_cidr      = var.public_subnet_cidr
  app_cidr         = var.app_subnet_cidr
  db_cidr          = var.db_subnet_cidr
  web_enabled      = var.web_image != ""
  function_enabled = var.function_archive_path != ""
  db_string = one(distinct([
    for profile in oci_database_autonomous_database.app.connection_strings[0].profiles : profile.value
    if profile.tls_authentication == "SERVER" && upper(profile.consumer_group) == "LOW" && profile.host_format == "FQDN"
  ]))
  db_port = tonumber(regex("(?i)port\\s*=\\s*([0-9]+)", local.db_string)[0])
}

data "oci_objectstorage_namespace" "current" {
  compartment_id = var.compartment_id
}

data "oci_core_services" "all" {
  filter {
    name   = "name"
    values = ["All .* Services In Oracle Services Network"]
    regex  = true
  }
}

resource "oci_core_vcn" "app" {
  compartment_id = var.compartment_id
  display_name   = "${var.name}-vcn"
  cidr_blocks    = [var.vcn_cidr]
  dns_label      = var.name
  freeform_tags  = local.tags
}

resource "oci_core_internet_gateway" "edge" {
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.app.id
  display_name   = "${var.name}-igw"
}

resource "oci_core_service_gateway" "oracle" {
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.app.id
  display_name   = "${var.name}-sgw"
  services {
    service_id = one(data.oci_core_services.all.services).id
  }
}

resource "oci_core_route_table" "edge" {
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.app.id
  display_name   = "${var.name}-edge"
  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.edge.id
  }
}

resource "oci_core_route_table" "private" {
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.app.id
  display_name   = "${var.name}-private"
  route_rules {
    destination       = one(data.oci_core_services.all.services).cidr_block
    destination_type  = "SERVICE_CIDR_BLOCK"
    network_entity_id = oci_core_service_gateway.oracle.id
  }
}

resource "oci_core_security_list" "empty" {
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.app.id
  display_name   = "${var.name}-nsg-only"
}

resource "oci_core_subnet" "tiers" {
  for_each = {
    edge = local.public_cidr
    app  = local.app_cidr
    db   = local.db_cidr
  }
  compartment_id             = var.compartment_id
  vcn_id                     = oci_core_vcn.app.id
  display_name               = "${var.name}-${each.key}"
  cidr_block                 = each.value
  dns_label                  = each.key
  prohibit_public_ip_on_vnic = each.key != "edge"
  route_table_id             = each.key == "edge" ? oci_core_route_table.edge.id : oci_core_route_table.private.id
  security_list_ids          = [oci_core_security_list.empty.id]
}

resource "oci_core_network_security_group" "tiers" {
  for_each       = toset(["edge", "web", "worker", "db"])
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.app.id
  display_name   = "${var.name}-${each.key}"
}

locals {
  oracle_service = one(data.oci_core_services.all.services).cidr_block
  ingress = {
    demo     = { nsg = "edge", peer = var.demo_cidr, type = "CIDR_BLOCK", port = 80 }
    web      = { nsg = "web", peer = oci_core_network_security_group.tiers["edge"].id, type = "NETWORK_SECURITY_GROUP", port = 8080 }
    webdb    = { nsg = "db", peer = oci_core_network_security_group.tiers["web"].id, type = "NETWORK_SECURITY_GROUP", port = local.db_port }
    workerdb = { nsg = "db", peer = oci_core_network_security_group.tiers["worker"].id, type = "NETWORK_SECURITY_GROUP", port = local.db_port }
  }
  egress = {
    toweb    = { nsg = "edge", peer = oci_core_network_security_group.tiers["web"].id, type = "NETWORK_SECURITY_GROUP", port = 8080 }
    webdb    = { nsg = "web", peer = oci_core_network_security_group.tiers["db"].id, type = "NETWORK_SECURITY_GROUP", port = local.db_port }
    workerdb = { nsg = "worker", peer = oci_core_network_security_group.tiers["db"].id, type = "NETWORK_SECURITY_GROUP", port = local.db_port }
    websvc   = { nsg = "web", peer = local.oracle_service, type = "SERVICE_CIDR_BLOCK", port = 443 }
    worksvc  = { nsg = "worker", peer = local.oracle_service, type = "SERVICE_CIDR_BLOCK", port = 443 }
  }
}

resource "oci_core_network_security_group_security_rule" "ingress" {
  for_each                  = local.ingress
  network_security_group_id = oci_core_network_security_group.tiers[each.value.nsg].id
  direction                 = "INGRESS"
  protocol                  = "6"
  source                    = each.value.peer
  source_type               = each.value.type
  stateless                 = false
  tcp_options {
    destination_port_range {
      min = each.value.port
      max = each.value.port
    }
  }
}

resource "oci_core_network_security_group_security_rule" "egress" {
  for_each                  = local.egress
  network_security_group_id = oci_core_network_security_group.tiers[each.value.nsg].id
  direction                 = "EGRESS"
  protocol                  = "6"
  destination               = each.value.peer
  destination_type          = each.value.type
  stateless                 = false
  tcp_options {
    destination_port_range {
      min = each.value.port
      max = each.value.port
    }
  }
}

resource "oci_database_autonomous_database" "app" {
  compartment_id                      = var.compartment_id
  display_name                        = "${var.name}-atp"
  db_name                             = var.name
  admin_password                      = var.db_admin_password
  db_workload                         = "OLTP"
  compute_model                       = "ECPU"
  compute_count                       = 2
  data_storage_size_in_gb             = 20
  license_model                       = "LICENSE_INCLUDED"
  is_free_tier                        = false
  is_auto_scaling_enabled             = false
  is_auto_scaling_for_storage_enabled = false
  subnet_id                           = oci_core_subnet.tiers["db"].id
  nsg_ids                             = [oci_core_network_security_group.tiers["db"].id]
  private_endpoint_label              = var.name
  is_mtls_connection_required         = false
  freeform_tags                       = local.tags
}

resource "oci_objectstorage_bucket" "incoming" {
  compartment_id        = var.compartment_id
  namespace             = data.oci_objectstorage_namespace.current.namespace
  name                  = "${var.name}-intake"
  access_type           = "NoPublicAccess"
  object_events_enabled = true
  freeform_tags         = local.tags
}

resource "oci_artifacts_container_repository" "web" {
  compartment_id = var.compartment_id
  display_name   = "${var.name}/web"
  is_public      = false
  freeform_tags  = local.tags
}

resource "oci_identity_policy" "workloads" {
  provider       = oci.identity
  compartment_id = var.compartment_id
  name           = "${var.name}-workloads"
  description    = "Allow only the CSV exception board repo, intake and event route"
  statements = concat([
    "Allow any-user to read repos in compartment id ${var.compartment_id} where all {request.principal.type = 'computecontainerinstance', request.principal.compartment.id = '${var.compartment_id}', target.repo.name = '${oci_artifacts_container_repository.web.display_name}'}",
    ], local.function_enabled ? [
    "Allow any-user to read objects in compartment id ${var.compartment_id} where all {request.principal.type = 'fnfunc', request.principal.id = '${oci_functions_function.intake[0].id}', target.bucket.name = '${oci_objectstorage_bucket.incoming.name}'}",
    "Allow service cloudEvents to use functions-family in compartment id ${var.compartment_id} where target.function.id = '${oci_functions_function.intake[0].id}'",
  ] : [])
}
