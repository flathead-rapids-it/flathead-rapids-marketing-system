# The credentials Lambda (Settings > Credentials): its own role, its own function, its own API Gateway routes behind the
# same path /ads/v1/credentials. Same pattern as the kill Lambda. Review H2: the ads web API keeps no secret access.
# Code: services/13-ads-manager/src/credentials/ (handler dist/credentials-api.handler, entry src/credentials-api.ts).
# The function starts from the placeholder of ads.tf; the deploy workflow ships the real code (needs ads-credentials in its list).
# Admin only is checked inside the function (the Entra token role), not by API Gateway.
# NOT applied by the pull request that added this file.
#
# DB role: signs in as frys_ads_api (scripts/lib/db-roles.mjs lists this role under ads_api). The routes use only ad_audit
# (read and insert, see routes/credentials.ts and namesFor in routes/common.ts). Run scripts/db-roles.mjs after the apply so the
# sign-in mapping exists, or the page answers 500.

locals {
  ads_credentials_name = "${local.name}-ads-credentials"
}

resource "aws_iam_role" "ads_credentials" {
  name               = "${local.ads_credentials_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "ads_credentials_logs" {
  role       = aws_iam_role.ads_credentials.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Database only (audit rows, names). Secrets: ads-credentials.tf. No queue, no kill invoke, no other service.
data "aws_iam_policy_document" "ads_credentials" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
}

resource "aws_iam_role_policy" "ads_credentials" {
  name   = "ads-credentials"
  role   = aws_iam_role.ads_credentials.id
  policy = data.aws_iam_policy_document.ads_credentials.json
}

resource "aws_cloudwatch_log_group" "ads_credentials" {
  name              = "/aws/lambda/${local.ads_credentials_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "ads_credentials" {
  function_name = local.ads_credentials_name
  role          = aws_iam_role.ads_credentials.arn
  runtime       = "nodejs22.x"
  handler       = "dist/credentials-api.handler"
  architectures = ["arm64"]
  timeout       = 29 # API Gateway gives up at 30 seconds; a Check makes one or two platform calls of 10 s at most
  memory_size   = 256

  filename         = data.archive_file.ads_placeholder.output_path
  source_code_hash = data.archive_file.ads_placeholder.output_base64sha256

  environment {
    variables = merge(
      local.api_common_env,
      local.ads_api_db_user, # frys_ads_api: can read and insert ad_audit, cannot write flags, accounts, refs or spend
      local.credentials_env,
      { DB_POOL_MAX = "1" }, # no ADS_ENABLED here: this function never changes a platform
    )
  }

  depends_on = [aws_cloudwatch_log_group.ads_credentials, aws_iam_role_policy.ads_credentials]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

# The placeholder zip of ads.tf has no dist/credentials-api.js: the function answers 503 until the first deploy, like the others.

# More specific routes win over ANY /ads/v1/{proxy+} (ads.tf), so these two go to this function and nothing else changes.
resource "aws_apigatewayv2_integration" "ads_credentials" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.ads_credentials.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 29000
}

resource "aws_apigatewayv2_route" "ads_credentials" {
  for_each  = toset(["ANY /ads/v1/credentials", "ANY /ads/v1/credentials/{proxy+}"])
  api_id    = aws_apigatewayv2_api.main.id
  route_key = each.key
  target    = "integrations/${aws_apigatewayv2_integration.ads_credentials.id}"
}

resource "aws_lambda_permission" "ads_credentials_from_gateway" {
  for_each      = { plain = "ads/v1/credentials", proxy = "ads/v1/credentials/{proxy+}" }
  statement_id  = "AllowApiGateway-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ads_credentials.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*/${each.value}"
}

# A failed start-up or an unhandled error means the page may be broken. A refused (not admin) caller is a normal answer, not an error.
resource "aws_cloudwatch_metric_alarm" "ads_credentials_errors" {
  alarm_name          = "${local.ads_credentials_name}-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.ads_credentials.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.ads_alarm_actions
}
