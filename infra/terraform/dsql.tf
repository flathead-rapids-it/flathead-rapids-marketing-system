# Aurora DSQL: serverless Postgres-compatible database, replicated over three zones.
# There is no server, no network setup and no password. Services connect over TLS to a
# public address and prove who they are with IAM (a 15-minute token made from their role).
# Cost is per use, and about nothing while idle.

resource "aws_dsql_cluster" "main" {
  # On everywhere. A deleted cluster takes its data with it. To remove one on purpose,
  # turn this off, apply, then destroy.
  deletion_protection_enabled = true

  tags = {
    Name = "${local.name}-dsql"
  }
}

locals {
  # The address services connect to: <cluster id>.dsql.<region>.on.aws
  dsql_endpoint = "${aws_dsql_cluster.main.identifier}.dsql.${var.aws_region}.on.aws"
}

# Who may sign in is set in iam.tf. Every service runs with its own IAM role.
# Per-service sign-in (var.db_service_roles). Admin may do anything; a service role
# may only use the tables scripts/db-roles.mjs granted it.
locals {
  dsql_connect_action = var.db_service_roles ? "dsql:DbConnect" : "dsql:DbConnectAdmin"
  db_user_env         = { for k in keys(local.services) : k => var.db_service_roles ? { DSQL_USER = "frys_${k}" } : {} }
}
