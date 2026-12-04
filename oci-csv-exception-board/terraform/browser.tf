variable "enable_https_demo" {
  type    = bool
  default = false
}

resource "oci_core_network_security_group" "https_demo" {
  count          = var.enable_https_demo ? 1 : 0
  compartment_id = var.compartment_id
  vcn_id         = oci_core_vcn.app.id
  display_name   = "${var.name}-https-demo"
  freeform_tags  = local.tags
}

resource "oci_core_network_security_group_security_rule" "https_demo" {
  for_each = var.enable_https_demo ? {
    client       = { group = oci_core_network_security_group.https_demo[0].id, direction = "INGRESS", peer = var.demo_cidr, kind = "CIDR_BLOCK", port = 443 }
    to_web       = { group = oci_core_network_security_group.https_demo[0].id, direction = "EGRESS", peer = oci_core_network_security_group.tiers["web"].id, kind = "NETWORK_SECURITY_GROUP", port = 8080 }
    from_gateway = { group = oci_core_network_security_group.tiers["web"].id, direction = "INGRESS", peer = oci_core_network_security_group.https_demo[0].id, kind = "NETWORK_SECURITY_GROUP", port = 8080 }
  } : {}
  network_security_group_id = each.value.group
  direction                 = each.value.direction
  protocol                  = "6"
  source                    = each.value.direction == "INGRESS" ? each.value.peer : null
  source_type               = each.value.direction == "INGRESS" ? each.value.kind : null
  destination               = each.value.direction == "EGRESS" ? each.value.peer : null
  destination_type          = each.value.direction == "EGRESS" ? each.value.kind : null
  tcp_options {
    destination_port_range {
      min = each.value.port
      max = each.value.port
    }
  }
}

resource "oci_apigateway_gateway" "https_demo" {
  count                      = var.enable_https_demo ? 1 : 0
  compartment_id             = var.compartment_id
  display_name               = "${var.name}-https-demo"
  endpoint_type              = "PUBLIC"
  subnet_id                  = oci_core_subnet.tiers["edge"].id
  network_security_group_ids = [oci_core_network_security_group.https_demo[0].id]
  freeform_tags              = local.tags
}

resource "oci_apigateway_deployment" "https_demo" {
  count          = var.enable_https_demo && local.web_enabled ? 1 : 0
  compartment_id = var.compartment_id
  display_name   = "${var.name}-https-demo"
  gateway_id     = oci_apigateway_gateway.https_demo[0].id
  path_prefix    = "/"
  specification {
    routes {
      path    = "/"
      methods = ["GET"]
      backend {
        type = "HTTP_BACKEND"
        url  = "http://${data.oci_core_vnic.web[0].private_ip_address}:8080/"
      }
    }
    routes {
      path    = "/api/cases/{id}"
      methods = ["PATCH"]
      backend {
        type = "HTTP_BACKEND"
        url  = "http://${data.oci_core_vnic.web[0].private_ip_address}:8080/api/cases/$${request.path[id]}"
      }
    }
    routes {
      path    = "/{path*}"
      methods = ["GET"]
      backend {
        type = "HTTP_BACKEND"
        url  = "http://${data.oci_core_vnic.web[0].private_ip_address}:8080/$${request.path[path]}"
      }
    }
  }
  freeform_tags = local.tags
}

output "https_app_url" {
  value = try(oci_apigateway_deployment.https_demo[0].endpoint, null)
}
