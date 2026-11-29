# ---------------------------------------------------------------- Lambda roles

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "lambda" {
  for_each           = local.lambdas
  name               = "${local.name}-${each.key}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "lambda_logs" {
  for_each   = aws_iam_role.lambda
  role       = each.value.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Media Guard: read and delete quarantined files, copy cleared ones to staging,
# call Rekognition, announce the verdict.
data "aws_iam_policy_document" "guard_lambda" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["s3:GetObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["quarantine"].arn}/*"]
  }
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.this["staging"].arn}/*"]
  }
  statement {
    actions   = ["rekognition:DetectModerationLabels"]
    resources = ["*"] # Rekognition detect APIs do not support resource-level scoping
  }
  statement {
    actions   = ["events:PutEvents"]
    resources = [aws_cloudwatch_event_bus.main.arn]
  }
}

resource "aws_iam_role_policy" "guard_lambda" {
  name   = "guard"
  role   = aws_iam_role.lambda["guard"].id
  policy = data.aws_iam_policy_document.guard_lambda.json
}

# Media Catalog: move files from quarantine (cleared anonymous uploads) or staging
# (signed-in uploads) into the library, then label them with Rekognition.
# Rekognition reads the file with this role, so the role needs GetObject on the library.
data "aws_iam_policy_document" "catalog_lambda" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions = ["s3:GetObject", "s3:DeleteObject"]
    resources = [
      "${aws_s3_bucket.this["quarantine"].arn}/*",
      "${aws_s3_bucket.this["staging"].arn}/*",
    ]
  }
  statement {
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/*"]
  }
  statement {
    actions   = ["rekognition:DetectLabels"]
    resources = ["*"]
  }
  statement {
    actions   = ["events:PutEvents"]
    resources = [aws_cloudwatch_event_bus.main.arn]
  }
}

resource "aws_iam_role_policy" "catalog_lambda" {
  name   = "catalog"
  role   = aws_iam_role.lambda["catalog"].id
  policy = data.aws_iam_policy_document.catalog_lambda.json
}

# ------------------------------------------------------------------ ECS roles

data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Execution role: lets ECS pull images, write logs, and read the secrets it
# injects into containers.
resource "aws_iam_role" "ecs_execution" {
  name               = "${local.name}-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "ecs_execution" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "ecs_execution_secrets" {
  statement {
    actions = ["secretsmanager:GetSecretValue"]
    resources = [
      aws_secretsmanager_secret.entra_client_secret.arn,
      aws_secretsmanager_secret.cloudfront_private_key.arn,
      aws_secretsmanager_secret.ingest_webhook.arn,
    ]
  }
}

resource "aws_iam_role_policy" "ecs_execution_secrets" {
  name   = "read-injected-secrets"
  role   = aws_iam_role.ecs_execution.id
  policy = data.aws_iam_policy_document.ecs_execution_secrets.json
}

# Task roles: what each running service may do. Least privilege per service.
resource "aws_iam_role" "task" {
  for_each           = local.services
  name               = "${local.name}-${each.key}-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

data "aws_iam_policy_document" "task" {
  for_each = local.services

  # Every service can announce events.
  statement {
    actions   = ["events:PutEvents"]
    resources = [aws_cloudwatch_event_bus.main.arn]
  }

  # Every service can sign in to the database. See the TODO in dsql.tf about narrowing this.
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }

  dynamic "statement" {
    for_each = each.key == "ingest" ? [1] : []
    content {
      actions = ["s3:PutObject", "s3:GetObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"]
      resources = [
        "${aws_s3_bucket.this["quarantine"].arn}/*",
        "${aws_s3_bucket.this["staging"].arn}/*",
      ]
    }
  }

  dynamic "statement" {
    for_each = each.key == "guard" ? [1] : []
    content {
      # The review screen shows the file; approve and reject move or delete it.
      actions   = ["s3:GetObject", "s3:DeleteObject"]
      resources = ["${aws_s3_bucket.this["quarantine"].arn}/*"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "guard" ? [1] : []
    content {
      actions   = ["s3:PutObject"]
      resources = ["${aws_s3_bucket.this["staging"].arn}/*"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "consent" ? [1] : []
    content {
      actions   = ["s3:PutObject", "s3:GetObject"]
      resources = ["${aws_s3_bucket.this["consent"].arn}/*"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "catalog" ? [1] : []
    content {
      actions   = ["s3:GetObject", "s3:DeleteObject"]
      resources = ["${aws_s3_bucket.this["library"].arn}/*"]
    }
  }
}

resource "aws_iam_role_policy" "task" {
  for_each = local.services
  name     = each.key
  role     = aws_iam_role.task[each.key].id
  policy   = data.aws_iam_policy_document.task[each.key].json
}
