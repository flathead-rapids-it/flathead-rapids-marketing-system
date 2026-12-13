data "aws_caller_identity" "current" {}

locals {
  name       = "${var.name_prefix}-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id

  # One entry per web API. `path` becomes /<path>/v1/... on the API,
  # matching the servers block in each OpenAPI spec.
  services = {
    identity = { dir = "01-identity", path = "identity" }
    ingest   = { dir = "02-media-ingest", path = "ingest" }
    guard    = { dir = "03-media-guard", path = "guard" }
    consent  = { dir = "04-consent-rights", path = "consent" }
    catalog  = { dir = "05-media-catalog", path = "catalog" }
    # Phase 2. Keys are also the database role names (frys_<key>) and Lambda names.
    studio    = { dir = "06-asset-studio", path = "studio" }
    planner   = { dir = "07-campaign-planner", path = "campaigns" }
    publisher = { dir = "08-channel-publisher", path = "publisher" }
    analytics = { dir = "10-analytics", path = "analytics" } # analytics.tf
    mail      = { dir = "12-mail", path = "mail" }           # mail.tf (SES, queues, workers)
  }
}
