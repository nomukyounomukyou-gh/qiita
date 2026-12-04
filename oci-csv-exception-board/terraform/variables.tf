variable "region" { type = string }
variable "identity_region" {
  type    = string
  default = null
}
variable "tenancy_ocid" { type = string }
variable "user_ocid" { type = string }
variable "fingerprint" { type = string }
variable "private_key_path" { type = string }
variable "compartment_id" { type = string }
variable "compartment_name" { type = string }
variable "availability_domain" { type = string }
variable "vcn_cidr" { type = string }
variable "public_subnet_cidr" { type = string }
variable "app_subnet_cidr" { type = string }
variable "db_subnet_cidr" { type = string }
variable "demo_cidr" {
  type = string
  validation {
    condition     = can(cidrnetmask(var.demo_cidr)) && endswith(var.demo_cidr, "/32")
    error_message = "Specify one approved demo client IPv4 address as /32."
  }
}
variable "name" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9]{2,11}$", var.name))
    error_message = "Use 3 to 12 lowercase alphanumeric characters starting with a letter."
  }
}
variable "db_admin_password" {
  type      = string
  sensitive = true
}
variable "db_app_password" {
  type      = string
  sensitive = true
}
variable "db_worker_password" {
  type      = string
  sensitive = true
}
variable "web_image" {
  type    = string
  default = ""
}
variable "function_archive_path" {
  type    = string
  default = ""
}
variable "enable_events" {
  type    = bool
  default = false
}
