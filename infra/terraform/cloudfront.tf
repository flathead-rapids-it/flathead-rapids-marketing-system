# Library media is private. CloudFront reads it through Origin Access Control,
# and viewers need a signed URL. The Catalog service signs the URLs, and only
# after its consent checks.

resource "aws_cloudfront_origin_access_control" "library" {
  name                              = "${local.name}-library"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_public_key" "signing" {
  count       = var.cloudfront_public_key_pem == "" ? 0 : 1
  name        = "${local.name}-signing"
  encoded_key = var.cloudfront_public_key_pem
}

resource "aws_cloudfront_key_group" "signing" {
  count = var.cloudfront_public_key_pem == "" ? 0 : 1
  name  = "${local.name}-signing"
  items = [aws_cloudfront_public_key.signing[0].id]
}

resource "aws_cloudfront_distribution" "library" {
  enabled         = true
  comment         = "${local.name} media library"
  price_class     = "PriceClass_100" # US, Canada, Europe: cheapest, fits a Montana audience
  http_version    = "http2and3"
  is_ipv6_enabled = true

  origin {
    domain_name              = aws_s3_bucket.this["library"].bucket_regional_domain_name
    origin_id                = "library"
    origin_access_control_id = aws_cloudfront_origin_access_control.library.id
  }

  default_cache_behavior {
    target_origin_id       = "library"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true

    # AWS managed policy: CachingOptimized
    cache_policy_id = "658327ea-f89d-4fab-a63d-7e88639e58f6"

    trusted_key_groups = var.cloudfront_public_key_pem == "" ? [] : [aws_cloudfront_key_group.signing[0].id]
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

data "aws_iam_policy_document" "library_bucket" {
  source_policy_documents = [data.aws_iam_policy_document.tls_only["library"].json]

  statement {
    sid       = "AllowCloudFrontRead"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.library.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "library" {
  bucket = aws_s3_bucket.this["library"].id
  policy = data.aws_iam_policy_document.library_bucket.json

  depends_on = [aws_s3_bucket_public_access_block.this]
}
