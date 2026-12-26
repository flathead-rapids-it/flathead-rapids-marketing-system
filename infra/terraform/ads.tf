# Ads manager (service 13-ads-manager), slice A3: infrastructure SHELLS only. Everything is off by default.
# Design: .review/ads-geo-design.md as corrected by .review/ads-geo-review.md (3.3, 3.9, 4.1). Names: docs/ads-naming.md.
#
#   ads-api       web API (portal-facing). Reads and writes the DB, puts jobs on the queue, may invoke the kill Lambda.
#                 NO access to any secret, so a compromised portal session cannot read one. Settings > Credentials runs in
#                 its own function, ads-credentials (ads-credentials-lambda.tf), behind the same /ads/v1/credentials path.
#   ads-executor  the ONLY function that calls an ad platform to create or change things. Fed by the SQS queue.
#   ads-kill      SEPARATE function that pauses everything. Own role, own concurrency, invoked directly (never via the
#                 queue), so a pause never waits behind an in-flight create (review 4.1).
#
# Off switches, any one stops spend: var.ads_enabled and var.ads_live_allowed (Lambda settings, default false), the
# queue-to-executor mapping (var.ads_executor_enabled, default false), and the DB flags ad_flags (seeded false by A2).
# The functions start from a placeholder; the deploy workflow ships real code later (same as lambda_api.tf).
#
# Concurrency: this account has the 10-concurrency starter limit and AWS keeps 10 unreserved, so a reservation fails on
# apply (see reels.tf). The reservations are variables, default -1 (none). To still serialize the executor, the queue is
# FIFO and every job must carry MessageGroupId "ads": one message per group is in flight at a time. After a Service
# Quotas increase, set ads_executor_reserved_concurrency = 1 and ads_kill_reserved_concurrency = 1.

variable "ads_enabled" {
  description = "ADS_ENABLED setting on the ads Lambdas. false = the executor refuses every job. The DB flag ad_flags.ads_enabled is a second, separate switch."
  type        = bool
  default     = false
}

variable "ads_live_allowed" {
  description = "ADS_LIVE_ALLOWED setting on the ads Lambdas. false = objects may be created PAUSED but never set ACTIVE."
  type        = bool
  default     = false
}

variable "ads_executor_enabled" {
  description = "Connect the ads queue to the executor. false = jobs wait in the queue and nothing runs."
  type        = bool
  default     = false
}

variable "ads_executor_reserved_concurrency" {
  description = "Reserved concurrency for the ads executor. -1 = none (the starter account limit forbids a reservation). Set 1 after a quota increase."
  type        = number
  default     = -1
}

variable "ads_kill_reserved_concurrency" {
  description = "Reserved concurrency for the ads kill Lambda. -1 = none (the starter account limit forbids a reservation). Set 1 after a quota increase."
  type        = number
  default     = -1
}

locals {
  ads_api_name      = "${local.name}-ads-api"
  ads_executor_name = "${local.name}-ads-executor"
  ads_kill_name     = "${local.name}-ads-kill"
  # Two database roles (review H3, scripts/lib/db-roles.mjs). The API cannot write flags, accounts, refs or the money ledger.
  # Apply order: scripts/db-roles.mjs first (creates frys_ads_api), then this, then db-roles.mjs --ads-api-cutover yes.
  ads_db_user     = var.db_service_roles ? { DSQL_USER = "frys_ads" } : {}
  ads_api_db_user = var.db_service_roles ? { DSQL_USER = "frys_ads_api" } : {}

  ads_flag_env = {
    ADS_ENABLED      = tostring(var.ads_enabled)
    ADS_LIVE_ALLOWED = tostring(var.ads_live_allowed)
  }
  ads_secret_env = { ADS_SECRET_NAMES = jsonencode({ for k, s in aws_secretsmanager_secret.ads : k => s.name }) }
}

data "archive_file" "ads_placeholder" {
  type        = "zip"
  output_path = "${path.module}/.ads-placeholder.zip"

  source {
    filename = "dist/api.js"
    content  = "exports.handler = async () => ({ statusCode: 503, body: 'placeholder: deploy real code' });\n"
  }
  source {
    filename = "dist/executor.js"
    content  = "exports.handler = async () => { throw new Error('placeholder: deploy real code'); };\n"
  }
  source {
    filename = "dist/kill.js"
    content  = "exports.handler = async () => { throw new Error('placeholder: deploy real code'); };\n"
  }
}

# ------------------------------------------------------------------ queue

# FIFO: one job at a time per message group, standing in for reserved concurrency 1 (see top of file).
resource "aws_sqs_queue" "ads_jobs_dlq" {
  name                        = "${local.name}-ads-jobs-dlq.fifo"
  fifo_queue                  = true
  message_retention_seconds   = 1209600
  sqs_managed_sse_enabled     = true
  content_based_deduplication = false
}

resource "aws_sqs_queue" "ads_jobs" {
  name                        = "${local.name}-ads-jobs.fifo"
  fifo_queue                  = true
  content_based_deduplication = false
  visibility_timeout_seconds  = 720 # six times the executor timeout
  message_retention_seconds   = 345600
  sqs_managed_sse_enabled     = true

  # One try. A platform call whose result is unknown must never be retried by the queue (design 8.9).
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.ads_jobs_dlq.arn
    maxReceiveCount     = 1
  })
}

# ------------------------------------------------------------------ roles

resource "aws_iam_role" "ads_api" {
  name               = "${local.ads_api_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role" "ads_executor" {
  name               = "${local.ads_executor_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role" "ads_kill" {
  name               = "${local.ads_kill_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "ads_logs" {
  for_each = {
    api      = aws_iam_role.ads_api.name
    executor = aws_iam_role.ads_executor.name
    kill     = aws_iam_role.ads_kill.name
  }
  role       = each.value
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# API: database, put jobs on the queue, invoke the kill Lambda. No secrets (the Credentials page has its own role, ads-credentials.tf).
data "aws_iam_policy_document" "ads_api" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.ads_jobs.arn]
  }
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.ads_kill.arn]
  }
}

resource "aws_iam_role_policy" "ads_api" {
  name   = "ads-api"
  role   = aws_iam_role.ads_api.id
  policy = data.aws_iam_policy_document.ads_api.json
}

# Executor: database, take jobs off the queue, read the five ad credentials (and nothing else in Secrets Manager).
data "aws_iam_policy_document" "ads_executor" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
    resources = [aws_sqs_queue.ads_jobs.arn]
  }
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [for s in aws_secretsmanager_secret.ads : s.arn]
  }
  # X OAuth 2.0 refresh tokens are single use: the adapter must save each new one (adapters/x/oauth2.ts). Only the two X secrets.
  statement {
    actions   = ["secretsmanager:PutSecretValue"]
    resources = [for k, s in aws_secretsmanager_secret.ads : s.arn if startswith(k, "x")]
  }
}

# M6: the executor may read creative files under creatives/ and nothing else in the bucket. The code refuses other keys too
# (executor/deps.ts isCreativeKey). Nothing reads yet: consent is not wired, so every create is still refused.
data "aws_iam_policy_document" "ads_executor_creatives" {
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/creatives/*"]
  }
}

resource "aws_iam_role_policy" "ads_executor_creatives" {
  name   = "ads-executor-creatives"
  role   = aws_iam_role.ads_executor.id
  policy = data.aws_iam_policy_document.ads_executor_creatives.json
}

resource "aws_iam_role_policy" "ads_executor" {
  name   = "ads-executor"
  role   = aws_iam_role.ads_executor.id
  policy = data.aws_iam_policy_document.ads_executor.json
}

# Kill: database (flags and audit) and the five credentials. No queue, no other service.
data "aws_iam_policy_document" "ads_kill" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [for s in aws_secretsmanager_secret.ads : s.arn]
  }
  # X OAuth 2.0 refresh tokens are single use: the adapter must save each new one (adapters/x/oauth2.ts). Only the two X secrets.
  statement {
    actions   = ["secretsmanager:PutSecretValue"]
    resources = [for k, s in aws_secretsmanager_secret.ads : s.arn if startswith(k, "x")]
  }
}

resource "aws_iam_role_policy" "ads_kill" {
  name   = "ads-kill"
  role   = aws_iam_role.ads_kill.id
  policy = data.aws_iam_policy_document.ads_kill.json
}

# ------------------------------------------------------------------ functions

resource "aws_cloudwatch_log_group" "ads" {
  for_each          = toset([local.ads_api_name, local.ads_executor_name, local.ads_kill_name])
  name              = "/aws/lambda/${each.key}"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "ads_api" {
  function_name = local.ads_api_name
  role          = aws_iam_role.ads_api.arn
  runtime       = "nodejs22.x"
  handler       = "dist/api.handler"
  architectures = ["arm64"]
  timeout       = 29 # API Gateway gives up at 30 seconds
  memory_size   = 512

  filename         = data.archive_file.ads_placeholder.output_path
  source_code_hash = data.archive_file.ads_placeholder.output_base64sha256

  environment {
    variables = merge(
      local.api_common_env,
      local.ads_flag_env,
      local.ads_api_db_user,
      {
        DB_POOL_MAX          = "2"
        ADS_JOBS_QUEUE_URL   = aws_sqs_queue.ads_jobs.url
        ADS_KILL_FUNCTION    = local.ads_kill_name
        ADS_JOBS_MESSAGE_GRP = "ads" # every job message must carry this MessageGroupId
      },
    )
  }

  depends_on = [aws_cloudwatch_log_group.ads, aws_iam_role_policy.ads_api]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_function" "ads_executor" {
  function_name = local.ads_executor_name
  role          = aws_iam_role.ads_executor.arn
  runtime       = "nodejs22.x"
  handler       = "dist/executor.handler"
  architectures = ["arm64"]
  timeout       = 120
  memory_size   = 512

  reserved_concurrent_executions = var.ads_executor_reserved_concurrency

  filename         = data.archive_file.ads_placeholder.output_path
  source_code_hash = data.archive_file.ads_placeholder.output_base64sha256

  environment {
    variables = merge(
      local.api_common_env,
      local.ads_flag_env,
      local.ads_db_user,
      local.ads_secret_env,
      { DB_POOL_MAX = "1" },
    )
  }

  depends_on = [aws_cloudwatch_log_group.ads, aws_iam_role_policy.ads_executor]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_function" "ads_kill" {
  function_name = local.ads_kill_name
  role          = aws_iam_role.ads_kill.arn
  runtime       = "nodejs22.x"
  handler       = "dist/kill.handler"
  architectures = ["arm64"]
  timeout       = 120
  memory_size   = 512

  reserved_concurrent_executions = var.ads_kill_reserved_concurrency

  filename         = data.archive_file.ads_placeholder.output_path
  source_code_hash = data.archive_file.ads_placeholder.output_base64sha256

  environment {
    variables = merge(
      local.api_common_env,
      local.ads_db_user,
      local.ads_secret_env,
      local.ads_kill_owner_env, # break-glass key secret name (ads-kill-owner.tf)
      { DB_POOL_MAX = "1" },    # no ADS_ENABLED here: a pause must work whatever the flags say
    )
  }

  depends_on = [aws_cloudwatch_log_group.ads, aws_iam_role_policy.ads_kill]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

# Queue -> executor. Off until var.ads_executor_enabled. One message per batch.
resource "aws_lambda_event_source_mapping" "ads_executor" {
  event_source_arn = aws_sqs_queue.ads_jobs.arn
  function_name    = aws_lambda_function.ads_executor.arn
  batch_size       = 1
  enabled          = var.ads_executor_enabled
}

# ------------------------------------------------------------------ API Gateway

resource "aws_apigatewayv2_integration" "ads" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.ads_api.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 29000
}

resource "aws_apigatewayv2_route" "ads" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "ANY /ads/v1/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.ads.id}"
}

resource "aws_lambda_permission" "ads_api_from_gateway" {
  statement_id  = "AllowApiGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ads_api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*/ads/v1/{proxy+}"
}

output "ads_jobs_queue_url" {
  value       = aws_sqs_queue.ads_jobs.url
  description = "Ads job queue (FIFO). Every message needs MessageGroupId ads."
}
