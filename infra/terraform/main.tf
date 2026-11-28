data "aws_caller_identity" "current" {}

data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

locals {
  name       = "${var.name_prefix}-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id

  # One entry per Fargate service. `path` becomes /<path>/v1/... on the API,
  # matching the servers block in each OpenAPI spec.
  services = {
    identity = { dir = "01-identity", port = 3001, path = "identity" }
    ingest   = { dir = "02-media-ingest", port = 3002, path = "ingest" }
    guard    = { dir = "03-media-guard", port = 3003, path = "guard" }
    consent  = { dir = "04-consent-rights", port = 3004, path = "consent" }
    catalog  = { dir = "05-media-catalog", port = 3005, path = "catalog" }
  }
}
