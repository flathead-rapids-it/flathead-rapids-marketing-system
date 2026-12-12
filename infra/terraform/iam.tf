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
  # Without ListBucket, S3 answers 403 (not NoSuchKey) for a file already moved, so a retry cannot skip the copy.
  statement {
    actions = ["s3:ListBucket"]
    resources = [
      aws_s3_bucket.this["quarantine"].arn,
      aws_s3_bucket.this["staging"].arn,
    ]
  }
  statement {
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/*"]
  }
  statement {
    actions   = ["rekognition:DetectLabels", "rekognition:DetectFaces"]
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

# ------------------------------------------------------------------ web API roles

# What each web API may do. Attached to its Lambda role in lambda_api.tf.
data "aws_iam_policy_document" "service" {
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

  # Upload identity: send the one-time code by email (SES) or text message (End User Messaging SMS).
  dynamic "statement" {
    for_each = each.key == "ingest" ? [1] : []
    content {
      actions   = ["ses:SendEmail", "sms-voice:SendTextMessage"]
      resources = ["*"]
    }
  }

  # Settings > Users and roles, federated mode: ask AWS STS for a signed token that Entra trusts instead of a secret.
  # Only the identity Lambda, and only when the owner chose federated. Needs "aws iam enable-outbound-web-identity-federation" once.
  dynamic "statement" {
    for_each = each.key == "identity" && var.roles_graph_auth == "federated" ? [1] : []
    content {
      actions   = ["sts:GetWebIdentityToken"]
      resources = ["*"] # this STS action has no resource to scope to
      # Only the audience Entra expects, and tokens that live 5 minutes at most.
      condition {
        test     = "ForAllValues:StringEquals"
        variable = "sts:IdentityTokenAudience"
        values   = ["api://AzureADTokenExchange"]
      }
      condition {
        test     = "Null"
        variable = "sts:IdentityTokenAudience"
        values   = ["false"]
      }
      condition {
        test     = "NumericLessThanEquals"
        variable = "sts:DurationSeconds"
        values   = ["300"]
      }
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

  # Asset Studio reads the originals, writes finished variants under variants/ and grid thumbnails under thumbs/ only,
  # and finds faces and subjects for smart crop.
  dynamic "statement" {
    for_each = each.key == "studio" ? [1] : []
    content {
      actions   = ["s3:GetObject"]
      resources = ["${aws_s3_bucket.this["library"].arn}/*"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "studio" ? [1] : []
    content {
      actions = ["s3:PutObject", "s3:DeleteObject"]
      resources = [
        "${aws_s3_bucket.this["library"].arn}/variants/*",
        "${aws_s3_bucket.this["library"].arn}/thumbs/*",   # library grid thumbnails
        "${aws_s3_bucket.this["library"].arn}/playback/*", # video playback copies: Delete forever removes them
        "${aws_s3_bucket.this["library"].arn}/posters/*",  # video poster frames
      ]
    }
  }

  dynamic "statement" {
    for_each = each.key == "studio" ? [1] : []
    content {
      actions   = ["rekognition:DetectFaces", "rekognition:DetectLabels"]
      resources = ["*"]
    }
  }
}
