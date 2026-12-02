locals {
  buckets = {
    quarantine = "${local.name}-media-quarantine-${local.account_id}" # anonymous uploads, until Media Guard clears them
    staging    = "${local.name}-media-staging-${local.account_id}"    # authenticated uploads and cleared files, before cataloging
    library    = "${local.name}-media-library-${local.account_id}"    # permanent catalog storage, served via CloudFront only
    consent    = "${local.name}-consent-docs-${local.account_id}"     # signed consent PDFs for minors
  }
}

resource "aws_s3_bucket" "this" {
  for_each = local.buckets
  bucket   = each.value
}

resource "aws_s3_bucket_public_access_block" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# Refuse any non-TLS request.
data "aws_iam_policy_document" "tls_only" {
  for_each = aws_s3_bucket.this

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [each.value.arn, "${each.value.arn}/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

# Library bucket also needs a CloudFront read statement, so its policy is
# assembled in cloudfront.tf. The other buckets use the TLS-only policy as is.
resource "aws_s3_bucket_policy" "tls_only" {
  for_each = { for k, v in aws_s3_bucket.this : k => v if k != "library" }
  bucket   = each.value.id
  policy   = data.aws_iam_policy_document.tls_only[each.key].json

  depends_on = [aws_s3_bucket_public_access_block.this]
}

# Keep history on the buckets where an overwrite or delete would hurt.
resource "aws_s3_bucket_versioning" "keep_history" {
  for_each = { for k, v in aws_s3_bucket.this : k => v if contains(["library", "consent"], k) }
  bucket   = each.value.id

  versioning_configuration {
    status = "Enabled"
  }
}

# Cost control: quarantine and staging are temporary holding areas.
resource "aws_s3_bucket_lifecycle_configuration" "quarantine" {
  bucket = aws_s3_bucket.this["quarantine"].id

  rule {
    id     = "expire-uncleared-uploads"
    status = "Enabled"
    filter {}

    expiration {
      days = 7
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "staging" {
  bucket = aws_s3_bucket.this["staging"].id

  rule {
    id     = "expire-uncataloged-files"
    status = "Enabled"
    filter {}

    expiration {
      days = 30
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "library" {
  bucket = aws_s3_bucket.this["library"].id

  rule {
    id     = "tier-old-media-and-trim-versions"
    status = "Enabled"
    filter {}

    transition {
      days          = 90
      storage_class = "INTELLIGENT_TIERING"
    }

    noncurrent_version_expiration {
      noncurrent_days = 30
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  # Rendered Reels and their posters (reels.tf). Meta copies a posted Reel, so the file is only needed until
  # then. The rule above removes old versions 30 days after this one makes them noncurrent.
  rule {
    id     = "expire-reel-renders"
    status = "Enabled"

    filter {
      prefix = "reels/"
    }

    expiration {
      days = 90
    }
  }

  depends_on = [aws_s3_bucket_versioning.keep_history]
}

# Browsers upload straight to S3 (multipart) so the API never carries file bytes.
resource "aws_s3_bucket_cors_configuration" "uploads" {
  for_each = { for k, v in aws_s3_bucket.this : k => v if contains(["quarantine", "staging"], k) }
  bucket   = each.value.id

  cors_rule {
    allowed_methods = ["PUT", "POST", "GET", "HEAD"]
    allowed_origins = split(",", var.allowed_redirect_uris)
    allowed_headers = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}
