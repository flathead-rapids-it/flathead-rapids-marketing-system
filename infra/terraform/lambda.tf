# The two event-driven services. Terraform creates the functions with a tiny
# placeholder so the infrastructure exists; the deploy workflow ships the real
# code with `aws lambda update-function-code`, and Terraform ignores that.
#
# Not in a VPC on purpose: DSQL, S3 and EventBridge all have public AWS endpoints,
# and a VPC would need a NAT gateway (about $32/month) to reach them.

data "archive_file" "placeholder" {
  type        = "zip"
  output_path = "${path.module}/.placeholder.zip"

  source {
    filename = "dist/lambda.js"
    content  = "exports.handler = async () => { throw new Error('placeholder: deploy real code'); };\n"
  }
}

locals {
  lambdas = {
    guard = {
      dir     = "03-media-guard"
      timeout = 60
      memory  = 256
      env = {
        AWS_S3_QUARANTINE_BUCKET = aws_s3_bucket.this["quarantine"].bucket
        AWS_S3_STAGING_BUCKET    = aws_s3_bucket.this["staging"].bucket
        AWS_EVENTBRIDGE_BUS      = aws_cloudwatch_event_bus.main.name
        REKOGNITION_THRESHOLD    = tostring(var.rekognition_threshold)
      }
    }
    catalog = {
      dir     = "05-media-catalog"
      timeout = 120
      memory  = 512
      env = {
        AWS_S3_QUARANTINE_BUCKET = aws_s3_bucket.this["quarantine"].bucket
        AWS_S3_STAGING_BUCKET    = aws_s3_bucket.this["staging"].bucket
        AWS_S3_ASSETS_BUCKET     = aws_s3_bucket.this["library"].bucket
        AWS_EVENTBRIDGE_BUS      = aws_cloudwatch_event_bus.main.name
      }
    }
    # Video playback copies (ffmpeg). Defined in playback.tf. Same code package as Asset Studio.
    playback = {
      dir     = "06-asset-studio"
      timeout = 900
      memory  = 3008
      env = {
        AWS_S3_ASSETS_BUCKET = aws_s3_bucket.this["library"].bucket
      }
    }
  }
}

resource "aws_cloudwatch_log_group" "lambda" {
  for_each          = local.lambdas
  name              = "/aws/lambda/${local.name}-${each.key}"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "guard" {
  function_name = "${local.name}-guard"
  role          = aws_iam_role.lambda["guard"].arn
  runtime       = "nodejs22.x"
  handler       = "dist/lambda.handler"
  architectures = ["arm64"] # about 20% cheaper than x86
  timeout       = local.lambdas.guard.timeout
  memory_size   = local.lambdas.guard.memory

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = merge(local.lambdas.guard.env, { DSQL_ENDPOINT = local.dsql_endpoint }, local.db_user_env["guard"])
  }

  depends_on = [aws_cloudwatch_log_group.lambda]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_function" "catalog" {
  function_name = "${local.name}-catalog"
  role          = aws_iam_role.lambda["catalog"].arn
  runtime       = "nodejs22.x"
  handler       = "dist/lambda.handler"
  architectures = ["arm64"]
  timeout       = local.lambdas.catalog.timeout
  memory_size   = local.lambdas.catalog.memory

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = merge(local.lambdas.catalog.env, { DSQL_ENDPOINT = local.dsql_endpoint }, local.db_user_env["catalog"])
  }

  depends_on = [aws_cloudwatch_log_group.lambda]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}
