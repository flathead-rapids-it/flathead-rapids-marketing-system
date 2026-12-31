# Mass email (the Mail module). Code: services/12-mail. Docs: docs/mail.md. Region: us-east-2 only (the org blocks the rest).
#
#   mail-api      : the web API (key `mail` in the services map in main.tf; role, log group, route and DB role come from
#                   there). Its extra permissions are in this file.
#   mail-send     : SQS worker, one message per recipient. Calls SES. Entry: services/12-mail/src/send-lambda.ts
#   mail-events   : SQS worker, reads SES bounce/complaint/delivery events.     Entry: src/events-lambda.ts
#   mail-sweeper  : every 5 minutes, repairs stuck rows and re-queues.          Entry: src/sweeper-lambda.ts
#   SES configuration sets: frys-marketing, frys-guaranteed (both send events to SNS -> SQS), frys-otp (reserved for the
#                   upload one-time codes; nothing uses it yet, see docs/mail.md).
#
# Terraform here is applied BY HAND (no CI job runs it): docs/mail.md, "Applying this". Nothing here sends mail. The send mode
# is "off" until the owner changes mail_send_mode and mail_go_live (variables.tf).
# The SES identity (flatheadrapids.com) and the account settings stay outside Terraform, as before.

locals {
  mail_name = "${local.name}-mail"

  # Built from the name so settings can name the function before it exists (same trick as the planner in scheduler.tf).
  mail_api_function_arn = "arn:aws:lambda:${var.aws_region}:${local.account_id}:function:${local.name}-mail-api"

  mail_config_sets = {
    marketing  = "frys-marketing"  # opt-out mail. Suppression: bounce and complaint.
    guaranteed = "frys-guaranteed" # cannot be opted out of. Suppression: bounce only.
    otp        = "frys-otp"        # upload one-time codes. Reserved, not wired (changing the ingest Lambda is a separate change).
  }

  # "live" is impossible until the owner's go-live flag is set: without it the effective mode drops to "off".
  mail_send_mode_effective = var.mail_send_mode == "live" && !var.mail_go_live ? "off" : var.mail_send_mode

  # Settings for the web API and the three workers.
  # MAIL_TRACKING is added only when tracking is on, so the Lambdas do not change until the owner flips mail_tracking_enabled.
  mail_env = merge({
    MAIL_ENV                   = var.mail_env
    MAIL_SEND_MODE             = local.mail_send_mode_effective
    MAIL_LIVE_OK               = var.mail_go_live ? "1" : "0"
    MAIL_CONFIG_SET_MARKETING  = local.mail_config_sets.marketing
    MAIL_CONFIG_SET_GUARANTEED = local.mail_config_sets.guaranteed
    MAIL_SEND_QUEUE_URL        = aws_sqs_queue.mail_send.url
    MAIL_FROM_ADDRESSES        = join(",", var.mail_from_addresses)
    MAIL_ALLOWED_RECIPIENTS    = join(",", var.mail_allowed_recipients)
    MAIL_TOKEN_KID             = var.mail_token_kid
    MAIL_PUBLIC_BASE_URL       = var.mail_public_base_url
    MAIL_SES_REGION            = var.aws_region
  }, var.mail_tracking_enabled ? { MAIL_TRACKING = "1" } : {})

  mail_workers = {
    send    = { timeout = 30, memory = 256, secrets = { MAIL_TOKEN_KEY = aws_secretsmanager_secret.mail_token_key.arn } }
    events  = { timeout = 60, memory = 256, secrets = {} }
    sweeper = { timeout = 60, memory = 256, secrets = {} }
  }
}

check "mail_live_needs_go_live" {
  assert {
    condition     = !(var.mail_send_mode == "live" && !var.mail_go_live)
    error_message = "mail_send_mode is live but mail_go_live is false. The mail Lambdas run in mode off until the go-live flag is set."
  }
}

# ------------------------------------------------------------------ unsubscribe token key

# HMAC key for unsubscribe and schedule tokens. JSON {"kid","key"} so a verifier can pick the right key by kid.
# The Terraform state holds the value (private, encrypted), like the scheduler key. Rotation steps: docs/mail.md.
resource "random_password" "mail_token_key" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "mail_token_key" {
  name                    = "${local.name}/mail-token-key"
  description             = "HMAC key for mail unsubscribe tokens. JSON with kid and key."
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "mail_token_key" {
  secret_id     = aws_secretsmanager_secret.mail_token_key.id
  secret_string = jsonencode({ kid = var.mail_token_kid, key = random_password.mail_token_key.result })
}

# The old key, accepted for verification during a rotation. Holds a harmless placeholder (kid "none", empty key) normally;
# the service must ignore a key that is empty.
resource "aws_secretsmanager_secret" "mail_token_key_previous" {
  name                    = "${local.name}/mail-token-key-previous"
  description             = "Previous mail token key, accepted while rotating. Placeholder normally."
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "mail_token_key_previous" {
  secret_id     = aws_secretsmanager_secret.mail_token_key_previous.id
  secret_string = jsonencode({ kid = "none", key = "" })

  lifecycle {
    ignore_changes = [secret_string] # a rotation puts the old key here by hand
  }
}

# ------------------------------------------------------------------ SES event pipe: config set -> SNS -> SQS (+ DLQ)

resource "aws_sns_topic" "mail_events" {
  name = "${local.mail_name}-events"
  # No SNS encryption: SES cannot publish to a topic that uses the AWS-managed SNS key. The queues behind it are encrypted.
}

data "aws_iam_policy_document" "mail_events_topic" {
  statement {
    sid       = "AllowSesPublish"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.mail_events.arn]
    principals {
      type        = "Service"
      identifiers = ["ses.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceAccount"
      values   = [local.account_id]
    }
    condition {
      test     = "StringLike"
      variable = "AWS:SourceArn"
      values   = ["arn:aws:ses:${var.aws_region}:${local.account_id}:*"]
    }
  }
}

resource "aws_sns_topic_policy" "mail_events" {
  arn    = aws_sns_topic.mail_events.arn
  policy = data.aws_iam_policy_document.mail_events_topic.json
}

resource "aws_sqs_queue" "mail_events_dlq" {
  name                      = "${local.mail_name}-events-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "mail_events" {
  name                       = "${local.mail_name}-events"
  visibility_timeout_seconds = 360 # six times the events Lambda timeout (60 s)
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.mail_events_dlq.arn
    maxReceiveCount     = 5
  })
}

data "aws_iam_policy_document" "mail_events_queue" {
  statement {
    sid       = "AllowOurTopic"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.mail_events.arn]
    principals {
      type        = "Service"
      identifiers = ["sns.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_sns_topic.mail_events.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "mail_events" {
  queue_url = aws_sqs_queue.mail_events.url
  policy    = data.aws_iam_policy_document.mail_events_queue.json
}

resource "aws_sns_topic_subscription" "mail_events" {
  topic_arn            = aws_sns_topic.mail_events.arn
  protocol             = "sqs"
  endpoint             = aws_sqs_queue.mail_events.arn
  raw_message_delivery = true

  depends_on = [aws_sqs_queue_policy.mail_events]
}

# ------------------------------------------------------------------ SES configuration sets

# Suppression is set per configuration set, not on the account, so upload codes (account default set) are not affected.
# Open and click tracking is off until mail_tracking_enabled (mail-tracking.tf). Then both sets get the custom redirect domain.
resource "aws_sesv2_configuration_set" "mail" {
  for_each               = local.mail_config_sets
  configuration_set_name = each.value

  reputation_options {
    reputation_metrics_enabled = true
  }

  sending_options {
    sending_enabled = true
  }

  suppression_options {
    suppressed_reasons = each.key == "marketing" ? ["BOUNCE", "COMPLAINT"] : ["BOUNCE"]
  }

  # Links and the pixel use our own https host (mail-tracking.tf). The otp set is never tracked.
  dynamic "tracking_options" {
    for_each = var.mail_tracking_enabled && each.key != "otp" ? [1] : []
    content {
      custom_redirect_domain = var.mail_tracking_domain
      https_policy           = "REQUIRE"
    }
  }

  # Provider reports max_delivery_seconds 0 -> null on every plan.
  lifecycle {
    ignore_changes = [delivery_options]
  }
}

# Events for the two mail sets. The OTP set has none: the ingest Lambda does not read events.
resource "aws_sesv2_configuration_set_event_destination" "mail" {
  for_each = { for k, v in local.mail_config_sets : k => v if k != "otp" }

  configuration_set_name = aws_sesv2_configuration_set.mail[each.key].configuration_set_name
  event_destination_name = "to-sns"

  event_destination {
    enabled              = true
    matching_event_types = concat(["SEND", "REJECT", "BOUNCE", "COMPLAINT", "DELIVERY", "DELIVERY_DELAY", "RENDERING_FAILURE"], var.mail_tracking_enabled ? ["OPEN", "CLICK"] : [])

    sns_destination {
      topic_arn = aws_sns_topic.mail_events.arn
    }
  }

  depends_on = [aws_sns_topic_policy.mail_events]
}

# ------------------------------------------------------------------ send queue

resource "aws_sqs_queue" "mail_send_dlq" {
  name                      = "${local.mail_name}-send-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

# One message per recipient. 4 tries, then the DLQ (design 8.1).
resource "aws_sqs_queue" "mail_send" {
  name                       = "${local.mail_name}-send"
  visibility_timeout_seconds = 180 # six times the send Lambda timeout (30 s)
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.mail_send_dlq.arn
    maxReceiveCount     = 4
  })
}

# ------------------------------------------------------------------ worker Lambdas

resource "aws_cloudwatch_log_group" "mail_worker" {
  for_each          = local.mail_workers
  name              = "/aws/lambda/${local.mail_name}-${each.key}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "mail_worker" {
  for_each           = local.mail_workers
  name               = "${local.mail_name}-${each.key}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "mail_worker_logs" {
  for_each   = local.mail_workers
  role       = aws_iam_role.mail_worker[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# What each worker may do. Database sign-in is limited by the frys_mail role (scripts/lib/db-roles.mjs).
data "aws_iam_policy_document" "mail_worker" {
  for_each = local.mail_workers

  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }

  dynamic "statement" {
    for_each = length(each.value.secrets) > 0 ? [1] : []
    content {
      actions   = ["secretsmanager:GetSecretValue"]
      resources = values(each.value.secrets)
    }
  }

  # send: takes messages off the send queue.
  dynamic "statement" {
    for_each = each.key == "send" ? [1] : []
    content {
      actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
      resources = [aws_sqs_queue.mail_send.arn]
    }
  }

  # events: takes SES events off the events queue.
  dynamic "statement" {
    for_each = each.key == "events" ? [1] : []
    content {
      actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
      resources = [aws_sqs_queue.mail_events.arn]
    }
  }

  # sweeper: puts stuck recipients back on the send queue. It never calls SES.
  dynamic "statement" {
    for_each = each.key == "sweeper" ? [1] : []
    content {
      actions   = ["sqs:SendMessage", "sqs:GetQueueAttributes"]
      resources = [aws_sqs_queue.mail_send.arn]
    }
  }
}

resource "aws_iam_role_policy" "mail_worker" {
  for_each = local.mail_workers
  name     = "mail-${each.key}"
  role     = aws_iam_role.mail_worker[each.key].id
  policy   = data.aws_iam_policy_document.mail_worker[each.key].json
}

resource "aws_lambda_function" "mail_worker" {
  for_each      = local.mail_workers
  function_name = "${local.mail_name}-${each.key}"
  role          = aws_iam_role.mail_worker[each.key].arn
  runtime       = "nodejs26.x"
  handler       = "dist/${each.key}-lambda.handler"
  architectures = ["arm64"]
  timeout       = each.value.timeout
  memory_size   = each.value.memory

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  # shortcut: no reserved_concurrent_executions. The limit was 10 when this was written (a reservation was refused); a live
  # check on 2026-12-13 shows 1000. The send rate is capped on the SQS mapping below (maximum_concurrency = 2) instead.
  # Upgrade: reserve concurrency for the send worker if the cap on the mapping is not enough.
  environment {
    variables = merge(
      local.api_common_env,
      local.db_user_env["mail"], # signs in as frys_mail
      local.mail_env,
      {
        DB_POOL_MAX = "1"
        SECRET_ARNS = jsonencode(each.value.secrets)
      },
    )
  }

  depends_on = [aws_cloudwatch_log_group.mail_worker]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

# maximum_concurrency = 2 caps parallel send runs without a reservation. Batch size 1: one recipient per run, so a failure
# retries exactly that recipient.
resource "aws_lambda_event_source_mapping" "mail_send" {
  event_source_arn = aws_sqs_queue.mail_send.arn
  function_name    = aws_lambda_function.mail_worker["send"].arn
  batch_size       = 1

  scaling_config {
    maximum_concurrency = 2
  }
}

resource "aws_lambda_event_source_mapping" "mail_events" {
  event_source_arn                   = aws_sqs_queue.mail_events.arn
  function_name                      = aws_lambda_function.mail_worker["events"].arn
  batch_size                         = 10
  maximum_batching_window_in_seconds = 5

  scaling_config {
    maximum_concurrency = 2
  }
}

# ------------------------------------------------------------------ SES send permission (narrow)

# Allowed: SendEmail from the listed From addresses, with the verified identity or the two mail configuration sets.
# While mail_go_live is false, also only to mail_allowed_recipients (a hard stop under any bug in the code).
# shortcut: IAM cannot force a configuration set to be named (no condition key for it in the SES docs I could read). The code
# must always pass one; the go-live script checks that. The kill drill in docs/mail.md covers the rest.
data "aws_iam_policy_document" "mail_ses_send" {
  statement {
    actions = ["ses:SendEmail"]
    resources = [
      "arn:aws:ses:${var.aws_region}:${local.account_id}:identity/flatheadrapids.com",
      aws_sesv2_configuration_set.mail["marketing"].arn,
      aws_sesv2_configuration_set.mail["guaranteed"].arn,
    ]
    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = var.mail_from_addresses
    }
    dynamic "condition" {
      for_each = var.mail_go_live ? [] : [1]
      content {
        test     = "ForAllValues:StringLike"
        variable = "ses:Recipients"
        values   = distinct(concat(["*@simulator.amazonses.com"], var.mail_allowed_recipients))
      }
    }
  }
}

resource "aws_iam_role_policy" "mail_ses_send_worker" {
  name   = "ses-send"
  role   = aws_iam_role.mail_worker["send"].id
  policy = data.aws_iam_policy_document.mail_ses_send.json
}

# The web API sends only test sends and uses the same narrow rule.
resource "aws_iam_role_policy" "mail_ses_send_api" {
  name   = "ses-send"
  role   = aws_iam_role.api["mail"].id
  policy = data.aws_iam_policy_document.mail_ses_send.json
}

# Kill lever, not attached to anything. In an emergency attach it to the send roles (docs/mail.md).
data "aws_iam_policy_document" "mail_send_deny" {
  statement {
    effect    = "Deny"
    actions   = ["ses:SendEmail", "ses:SendRawEmail", "ses:SendBulkEmail"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "mail_send_deny" {
  name        = "${local.name}-mail-send-deny"
  description = "Attach to the mail send roles to stop all mail at once. Not attached normally."
  policy      = data.aws_iam_policy_document.mail_send_deny.json
}

# ------------------------------------------------------------------ the web API's extra permissions

data "aws_iam_policy_document" "mail_api" {
  # Queue each recipient. The API never reads the queue.
  statement {
    actions   = ["sqs:SendMessage", "sqs:GetQueueAttributes"]
    resources = [aws_sqs_queue.mail_send.arn]
  }
  # Scheduled sends: this group only, and only the mail Scheduler role may be handed over.
  statement {
    actions   = ["scheduler:CreateSchedule", "scheduler:UpdateSchedule", "scheduler:DeleteSchedule", "scheduler:GetSchedule"]
    resources = ["arn:aws:scheduler:${var.aws_region}:${local.account_id}:schedule/${aws_scheduler_schedule_group.mail.name}/*"]
  }
  statement {
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.mail_scheduler.arn]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["scheduler.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "mail_api" {
  name   = "mail-extra" # not "mail": lambda_api.tf already writes "mail" on this role
  role   = aws_iam_role.api["mail"].id
  policy = data.aws_iam_policy_document.mail_api.json
}

# ------------------------------------------------------------------ public unsubscribe routes

# A separate route key so the public (no sign-in) paths can be throttled and switched off alone. The throttle is on the
# stage in apigw.tf (5 per second, burst 10). Off: the paths fall back to the signed-in route and answer 401.
resource "aws_apigatewayv2_route" "mail_public" {
  count = var.mail_public_routes_enabled ? 1 : 0

  api_id    = aws_apigatewayv2_api.main.id
  route_key = "ANY /mail/v1/public/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.lambda["mail"].id}"
}

resource "aws_lambda_permission" "mail_public_from_gateway" {
  count = var.mail_public_routes_enabled ? 1 : 0

  statement_id  = "AllowApiGatewayPublic"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api["mail"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*/mail/v1/public/{proxy+}"
}

# ------------------------------------------------------------------ schedules (sweeper, scheduled sends)

resource "aws_scheduler_schedule_group" "mail" {
  name = local.mail_name
}

resource "aws_iam_role" "mail_scheduler" {
  name               = "${local.mail_name}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

data "aws_iam_policy_document" "mail_scheduler" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [local.mail_api_function_arn, aws_lambda_function.mail_worker["sweeper"].arn]
  }
}

resource "aws_iam_role_policy" "mail_scheduler" {
  name   = "invoke-mail"
  role   = aws_iam_role.mail_scheduler.id
  policy = data.aws_iam_policy_document.mail_scheduler.json
}

resource "aws_scheduler_schedule" "mail_sweeper" {
  name                = "${local.mail_name}-sweeper"
  group_name          = aws_scheduler_schedule_group.mail.name
  schedule_expression = "rate(5 minutes)"
  state               = var.mail_sweeper_enabled ? "ENABLED" : "DISABLED"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.mail_worker["sweeper"].arn
    role_arn = aws_iam_role.mail_scheduler.arn
    input    = jsonencode({ action = "sweep" })
    retry_policy {
      maximum_retry_attempts = 0 # the next run is the retry
    }
  }
}

# ------------------------------------------------------------------ alarms
# Every mail alarm emails var.mail_alarm_email through this topic. The address must click the AWS confirmation email once.

resource "aws_sns_topic" "mail_alarms" {
  name = "${local.mail_name}-alarms"
}

resource "aws_sns_topic_subscription" "mail_alarms_email" {
  topic_arn = aws_sns_topic.mail_alarms.arn
  protocol  = "email"
  endpoint  = var.mail_alarm_email
}

resource "aws_cloudwatch_metric_alarm" "mail_dlq" {
  for_each = {
    send   = aws_sqs_queue.mail_send_dlq.name
    events = aws_sqs_queue.mail_events_dlq.name
  }
  alarm_name          = "${local.mail_name}-${each.key}-dlq-not-empty"
  alarm_description   = "A mail ${each.key} message failed all its tries and sits in the dead-letter queue."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = each.value }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.mail_alarms.arn]
  ok_actions          = [aws_sns_topic.mail_alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "mail_worker_errors" {
  for_each            = local.mail_workers
  alarm_name          = "${local.mail_name}-${each.key}-errors"
  alarm_description   = "The mail ${each.key} Lambda failed."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.mail_worker[each.key].function_name }
  statistic           = "Sum"
  period              = 900
  evaluation_periods  = 1
  threshold           = 3
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.mail_alarms.arn]
  ok_actions          = [aws_sns_topic.mail_alarms.arn]
}

# Account-wide SES rates (the upload codes count too, which is what we want to protect). Tight first-month limits:
# SES itself starts to review at 5% bounces and 0.1% complaints. The AWS/SES metrics are published per region.
resource "aws_cloudwatch_metric_alarm" "mail_bounce_rate" {
  alarm_name          = "${local.mail_name}-bounce-rate-3pct"
  alarm_description   = "SES bounce rate is over 3%. SES reviews the account at 5%. Pause sending (docs/mail.md, kill drill)."
  namespace           = "AWS/SES"
  metric_name         = "Reputation.BounceRate"
  statistic           = "Maximum"
  period              = 900
  evaluation_periods  = 1
  threshold           = 0.03
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.mail_alarms.arn]
  ok_actions          = [aws_sns_topic.mail_alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "mail_complaint_rate" {
  alarm_name          = "${local.mail_name}-complaint-rate-0-05pct"
  alarm_description   = "SES complaint rate is over 0.05%. SES reviews the account at 0.1%. Pause sending (docs/mail.md, kill drill)."
  namespace           = "AWS/SES"
  metric_name         = "Reputation.ComplaintRate"
  statistic           = "Maximum"
  period              = 900
  evaluation_periods  = 1
  threshold           = 0.0005
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.mail_alarms.arn]
  ok_actions          = [aws_sns_topic.mail_alarms.arn]
}
