# GitHub Actions signs in to AWS with a short-lived OIDC token. No long-lived
# AWS keys are stored in GitHub.

resource "aws_iam_openid_connect_provider" "github" {
  count          = var.create_github_oidc_provider ? 1 : 0
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

locals {
  github_oidc_provider_arn = (
    var.create_github_oidc_provider
    ? aws_iam_openid_connect_provider.github[0].arn
    : "arn:aws:iam::${local.account_id}:oidc-provider/token.actions.githubusercontent.com"
  )
}

data "aws_iam_policy_document" "github_assume" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.github_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Only this repo, and only jobs that run in this GitHub environment.
    # The repo uses GitHub's immutable subject (owner@id/repo@id), which survives
    # a rename. The plain name form is kept in case that setting is turned off.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values = compact([
        "repo:${var.github_repo}:environment:${var.environment}",
        var.github_oidc_subject_prefix == "" ? "" : "${var.github_oidc_subject_prefix}:environment:${var.environment}",
      ])
    }
  }
}

resource "aws_iam_role" "github_deploy" {
  name               = "${local.name}-github-deploy"
  assume_role_policy = data.aws_iam_policy_document.github_assume.json
}

data "aws_iam_policy_document" "github_deploy" {
  statement {
    # GetFunctionConfiguration lets the workflow wait for the update to finish.
    actions = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
    resources = concat(
      [aws_lambda_function.guard.arn, aws_lambda_function.catalog.arn, aws_lambda_function.playback.arn],
      [for f in aws_lambda_function.api : f.arn],
      [for f in aws_lambda_function.mail_worker : f.arn],                                                        # mail.tf: send, events and sweeper
      [aws_lambda_function.ads_api.arn, aws_lambda_function.ads_executor.arn, aws_lambda_function.ads_kill.arn, aws_lambda_function.ads_credentials.arn], # ads.tf, ads-credentials-lambda.tf
    )
  }

  # Portal deploy: upload the built site, then clear the CloudFront cache.
  statement {
    actions   = ["s3:ListBucket"]
    resources = [for b in aws_s3_bucket.portal : b.arn]
  }

  statement {
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = [for b in aws_s3_bucket.portal : "${b.arn}/*"]
  }

  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [for d in aws_cloudfront_distribution.portal : d.arn]
  }
}

resource "aws_iam_role_policy" "github_deploy" {
  name   = "deploy"
  role   = aws_iam_role.github_deploy.id
  policy = data.aws_iam_policy_document.github_deploy.json
}
