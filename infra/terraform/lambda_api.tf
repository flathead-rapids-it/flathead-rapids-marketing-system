# The five web APIs on AWS Lambda. They cost nothing while idle; each request
# is billed by the millisecond. API Gateway calls them directly, so no VPC link,
# no service discovery and no always-on container are needed.
#
# var.api_backend picks what the API routes to:
#   "ecs"    - the Fargate containers (the old setup)
#   "lambda" - these functions
# Switch to "lambda" only after the deploy workflow has shipped real code.

data "archive_file" "api_placeholder" {
  type        = "zip"
  output_path = "${path.module}/.api-placeholder.zip"

  source {
    filename = "dist/api.js"
    content  = "exports.handler = async () => ({ statusCode: 503, body: 'placeholder: deploy real code' });\n"
  }
}

locals {
  use_lambda_api = var.api_backend == "lambda"

  # Lambda sets AWS_REGION itself and refuses it as a setting.
  api_common_env = { for k, v in local.common_env : k => v if k != "AWS_REGION" }

  api_env = {
    for k, s in local.services : k => merge(
      local.api_common_env,
      local.service_env[k],
      {
        # Secrets are read at start-up by @frys/lambda-http, not stored here.
        SECRET_ARNS = jsonencode(local.service_secrets[k])
        DB_POOL_MAX = "2"
      },
      var.db_service_roles ? { DSQL_USER = "frys_${k}" } : {},
    )
  }
}

resource "aws_iam_role" "api" {
  for_each           = local.services
  name               = "${local.name}-${each.key}-api"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "api_logs" {
  for_each   = local.services
  role       = aws_iam_role.api[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Same permissions the service had as a container (iam.tf, "task").
resource "aws_iam_role_policy" "api" {
  for_each = local.services
  name     = each.key
  role     = aws_iam_role.api[each.key].id
  policy   = data.aws_iam_policy_document.task[each.key].json
}

# Each function may read only its own secrets.
data "aws_iam_policy_document" "api_secrets" {
  for_each = { for k, v in local.service_secrets : k => v if length(v) > 0 }

  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = values(each.value)
  }
}

resource "aws_iam_role_policy" "api_secrets" {
  for_each = data.aws_iam_policy_document.api_secrets
  name     = "secrets"
  role     = aws_iam_role.api[each.key].id
  policy   = each.value.json
}

resource "aws_cloudwatch_log_group" "api_lambda" {
  for_each          = local.services
  name              = "/aws/lambda/${local.name}-${each.key}-api"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "api" {
  for_each      = local.services
  function_name = "${local.name}-${each.key}-api"
  role          = aws_iam_role.api[each.key].arn
  runtime       = "nodejs22.x"
  handler       = "dist/api.handler"
  architectures = ["arm64"]
  timeout       = 29 # API Gateway gives up at 30 seconds
  memory_size   = 512

  filename         = data.archive_file.api_placeholder.output_path
  source_code_hash = data.archive_file.api_placeholder.output_base64sha256

  environment {
    variables = local.api_env[each.key]
  }

  depends_on = [aws_cloudwatch_log_group.api_lambda]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_permission" "api_from_gateway" {
  for_each      = local.services
  statement_id  = "AllowApiGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*/${each.value.path}/v1/{proxy+}"
}

resource "aws_apigatewayv2_integration" "lambda" {
  for_each               = local.services
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api[each.key].invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 29000
}
