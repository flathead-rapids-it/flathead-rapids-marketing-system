# Beat analyzer (design B2). A container-image Lambda (Python 3.12, arm64, librosa) that finds the beats in a
# Meta music preview. Code: services/11-beat-analyzer. The Publisher starts it with an async invoke.
# It reads one https preview file into /tmp, writes numbers to audio_beat_grids, and deletes the file. No S3.
#
# Order of first use (an image Lambda needs an image that already exists):
#   1. terraform apply with beat_image_uri = ""      -> creates the ECR repo, role, DLQ (no function yet)
#   2. run the "Deploy Beat Analyzer" workflow       -> builds the arm64 image, pushes it, prints the image URI
#   3. terraform apply -var beat_image_uri=<URI>     -> creates the function (later deploys use the workflow only)

variable "beat_image_uri" {
  description = "ECR image for the beat analyzer, for example <account>.dkr.ecr.us-east-2.amazonaws.com/frys-staging-beat-analyzer:<sha>. Empty = do not create the function yet. Later code updates go through the workflow, so changes here are ignored after creation."
  type        = string
  default     = ""
}

variable "beat_allowed_host_suffixes" {
  description = "Comma-separated host suffixes the analyzer may download from (Meta preview CDN hosts). Empty = the analyzer refuses every URL. The default is the Meta CDN suffix seen on all 25 preview URLs of a live Audio API response (video.fyyc*.fna.fbcdn.net); a suffix match, so other fbcdn.net hosts work too."
  type        = string
  default     = "fbcdn.net"
}

locals {
  beat_function_name = "${local.name}-beat-analyze"
}

resource "aws_ecr_repository" "beat" {
  name                 = "${local.name}-beat-analyzer"
  image_tag_mutability = "IMMUTABLE" # each build is tagged with its commit
  force_delete         = false

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "beat" {
  repository = aws_ecr_repository.beat.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 5 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 5 }
      action       = { type = "expire" }
    }]
  })
}

resource "aws_sqs_queue" "beat_dlq" {
  name                      = "${local.beat_function_name}-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_cloudwatch_log_group" "beat" {
  name              = "/aws/lambda/${local.beat_function_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "beat" {
  name               = "${local.beat_function_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "beat_logs" {
  role       = aws_iam_role.beat.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Database sign-in and the failure queue. Nothing else: no S3, no secrets, no events.
data "aws_iam_policy_document" "beat" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.beat_dlq.arn]
  }
}

resource "aws_iam_role_policy" "beat" {
  name   = "beat"
  role   = aws_iam_role.beat.id
  policy = data.aws_iam_policy_document.beat.json
}

resource "aws_lambda_function" "beat" {
  count         = var.beat_image_uri == "" ? 0 : 1
  function_name = local.beat_function_name
  role          = aws_iam_role.beat.arn
  package_type  = "Image"
  image_uri     = var.beat_image_uri
  architectures = ["arm64"]
  timeout       = 300 # cold start with torch took over 120 s; the grid is saved before torch runs, so only the second number waits
  memory_size   = 3008 # 2048 peaked at 1.7 GB with torch

  ephemeral_storage {
    size = 2048
  }

  # shortcut: no reserved_concurrent_executions (account limit is 10, see reels.tf). Set 2 after a quota increase.

  environment {
    variables = merge(
      { DSQL_ENDPOINT = local.dsql_endpoint, ALLOWED_HOST_SUFFIXES = var.beat_allowed_host_suffixes },
      var.db_service_roles ? { DSQL_USER = "frys_beat" } : {}, # without service roles the Lambda signs in as admin
    )
  }

  depends_on = [aws_cloudwatch_log_group.beat, aws_iam_role_policy.beat]

  lifecycle {
    ignore_changes = [image_uri] # the deploy workflow ships new images
  }
}

# Async invoke from the Publisher: one retry, then the DLQ.
resource "aws_lambda_function_event_invoke_config" "beat" {
  count                        = var.beat_image_uri == "" ? 0 : 1
  function_name                = aws_lambda_function.beat[0].function_name
  maximum_retry_attempts       = 1
  maximum_event_age_in_seconds = 900

  destination_config {
    on_failure {
      destination = aws_sqs_queue.beat_dlq.arn
    }
  }
}

# The Publisher API may start this one function and no other. Built from the name, so it works before the function exists.
data "aws_iam_policy_document" "publisher_beat" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = ["arn:aws:lambda:${var.aws_region}:${local.account_id}:function:${local.beat_function_name}"]
  }
}

resource "aws_iam_role_policy" "publisher_beat" {
  name   = "beat-invoke"
  role   = aws_iam_role.api["publisher"].id
  policy = data.aws_iam_policy_document.publisher_beat.json
}

# GitHub Actions: push images to this repo, and update this one function. Separate policy, github_oidc.tf is untouched.
data "aws_iam_policy_document" "github_deploy_beat" {
  statement {
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"] # this action does not support resource scoping
  }
  statement {
    actions = [
      "ecr:BatchCheckLayerAvailability", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload", "ecr:PutImage", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer",
    ]
    resources = [aws_ecr_repository.beat.arn]
  }
  statement {
    actions   = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
    resources = ["arn:aws:lambda:${var.aws_region}:${local.account_id}:function:${local.beat_function_name}"]
  }
}

resource "aws_iam_role_policy" "github_deploy_beat" {
  name   = "deploy-beat"
  role   = aws_iam_role.github_deploy.id
  policy = data.aws_iam_policy_document.github_deploy_beat.json
}
