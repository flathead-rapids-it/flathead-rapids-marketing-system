# Daily copies of the database that a mistake cannot reach.
# DSQL already keeps three live copies, but a bad update or a delete lands in all
# three at once. A backup is a dated copy you can restore from.
#
# Restore: AWS Console -> AWS Backup -> Backup vaults -> <vault> -> pick a recovery
# point -> Restore. That makes a NEW cluster; point DSQL_ENDPOINT at it.

resource "aws_backup_vault" "main" {
  name = "${local.name}-backups"
}

resource "aws_backup_plan" "database" {
  name = "${local.name}-database"

  rule {
    rule_name         = "daily"
    target_vault_name = aws_backup_vault.main.name
    schedule          = "cron(0 9 * * ? *)" # 09:00 UTC = 2-3 AM in Montana
    start_window      = 60
    completion_window = 180

    lifecycle {
      delete_after = var.backup_retention_days
    }
  }
}

data "aws_iam_policy_document" "backup_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["backup.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "backup" {
  name               = "${local.name}-backup"
  assume_role_policy = data.aws_iam_policy_document.backup_assume.json
}

resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_iam_role_policy_attachment" "restore" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores"
}

resource "aws_backup_selection" "database" {
  name         = "${local.name}-database"
  plan_id      = aws_backup_plan.database.id
  iam_role_arn = aws_iam_role.backup.arn
  resources    = [aws_dsql_cluster.main.arn]
}
