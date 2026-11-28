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

# Who may sign in is set in iam.tf. Every service runs with its own IAM role (see iam.tf), and each gets
# permission to connect as the database's admin role.
#
# TODO (before real data): give each service its own database role with only the
# tables it owns (AWS IAM GRANT), and swap dsql:DbConnectAdmin for dsql:DbConnect.
# The admin role can read every service's tables, which breaks "each service owns its data".