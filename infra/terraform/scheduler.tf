# Scheduled posts. One EventBridge Scheduler one-time schedule per campaign channel.
# The Planner creates, moves and deletes the schedules. When one is due, Scheduler invokes
# the Planner Lambda with { source, campaign_id, channel }. Cost: nothing while idle.
#
# Wiring outside this file (two lines in lambda_api.tf): each API Lambda also gets
# local.scheduler_env[<service>] and local.scheduler_secrets[<service>].

locals {
  # Built from names, not from the function resource, so the function's own settings can name it.
  planner_function_arn = "arn:aws:lambda:${var.aws_region}:${local.account_id}:function:${local.name}-planner-api"

  # Scheduled posts have no signed-in user. The Planner calls Studio and Publisher with this shared
  # key instead (see verifyServiceToken in packages/auth-middleware). Only these three services get it.
  scheduler_secrets = {
    planner   = { SCHEDULER_SERVICE_KEY = aws_secretsmanager_secret.scheduler_key.arn }
    studio    = { SCHEDULER_SERVICE_KEY = aws_secretsmanager_secret.scheduler_key.arn }
    publisher = { SCHEDULER_SERVICE_KEY = aws_secretsmanager_secret.scheduler_key.arn }
  }

  scheduler_env = {
    planner = {
      SCHEDULE_GROUP       = aws_scheduler_schedule_group.posts.name
      SCHEDULER_ROLE_ARN   = aws_iam_role.scheduler.arn
      PLANNER_FUNCTION_ARN = local.planner_function_arn
    }
  }
}

resource "aws_scheduler_schedule_group" "posts" {
  name = "${local.name}-posts"
}

# The key. Generated here like the ingest webhook secret. It sits in Terraform state (private, encrypted).
resource "random_password" "scheduler_key" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "scheduler_key" {
  name                    = "${local.name}/scheduler-service-key"
  description             = "Lets the Planner post on schedule with no signed-in user"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "scheduler_key" {
  secret_id     = aws_secretsmanager_secret.scheduler_key.id
  secret_string = random_password.scheduler_key.result
}

data "aws_iam_policy_document" "scheduler_key_read" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.scheduler_key.arn]
  }
}

# Read the key. The planner, studio and publisher roles already have a "secrets" policy of their
# own (or none), so this is a separate policy per role.
resource "aws_iam_role_policy" "scheduler_key_read" {
  for_each = local.scheduler_secrets
  name     = "scheduler-key"
  role     = aws_iam_role.api[each.key].id
  policy   = data.aws_iam_policy_document.scheduler_key_read.json
}

# The role Scheduler assumes to call the Planner. It may do only that.
data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${local.name}-scheduler-invoke"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

data "aws_iam_policy_document" "scheduler_invoke" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [local.planner_function_arn]
  }
}

resource "aws_iam_role_policy" "scheduler_invoke" {
  name   = "invoke-planner"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler_invoke.json
}

# The Planner manages schedules in this group only, and may hand only the invoke role to Scheduler.
data "aws_iam_policy_document" "planner_scheduling" {
  statement {
    actions   = ["scheduler:CreateSchedule", "scheduler:UpdateSchedule", "scheduler:DeleteSchedule", "scheduler:GetSchedule"]
    resources = ["arn:aws:scheduler:${var.aws_region}:${local.account_id}:schedule/${aws_scheduler_schedule_group.posts.name}/*"]
  }
  statement {
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.scheduler.arn]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["scheduler.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "planner_scheduling" {
  name   = "scheduling"
  role   = aws_iam_role.api["planner"].id
  policy = data.aws_iam_policy_document.planner_scheduling.json
}
