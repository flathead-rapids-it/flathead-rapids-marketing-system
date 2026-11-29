# Upload portal hosting: private S3 bucket, served by CloudFront at portal_domain.
# The portal is plain static files (Next.js static export). No servers.
#
# Two applies, because AWS must see the DNS validation record before the
# certificate can be used:
#   1. portal_certificate_validated = false (default). Creates the bucket, the
#      CloudFront distribution (reachable at its *.cloudfront.net name), and a
#      pending certificate. Outputs "portal_dns_records": add both at GoDaddy.
#   2. portal_certificate_validated = true. Waits for the certificate, then puts
#      portal_domain on the distribution.

locals {
  portal_enabled  = var.portal_domain != ""
  portal_has_cert = local.portal_enabled && var.portal_certificate_validated
}

# ------------------------------------------------------------------ bucket

resource "aws_s3_bucket" "portal" {
  count  = local.portal_enabled ? 1 : 0
  bucket = "${local.name}-portal-${local.account_id}"
}

resource "aws_s3_bucket_public_access_block" "portal" {
  count                   = local.portal_enabled ? 1 : 0
  bucket                  = aws_s3_bucket.portal[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "portal" {
  count  = local.portal_enabled ? 1 : 0
  bucket = aws_s3_bucket.portal[0].id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "portal" {
  count  = local.portal_enabled ? 1 : 0
  bucket = aws_s3_bucket.portal[0].id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

data "aws_iam_policy_document" "portal_bucket" {
  count = local.portal_enabled ? 1 : 0

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.portal[0].arn, "${aws_s3_bucket.portal[0].arn}/*"]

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

  statement {
    sid       = "AllowCloudFrontRead"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.portal[0].arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.portal[0].arn]
    }
  }
}

resource "aws_s3_bucket_policy" "portal" {
  count      = local.portal_enabled ? 1 : 0
  bucket     = aws_s3_bucket.portal[0].id
  policy     = data.aws_iam_policy_document.portal_bucket[0].json
  depends_on = [aws_s3_bucket_public_access_block.portal]
}

# ------------------------------------------------------------------ certificate
# CloudFront only accepts certificates from us-east-1.

resource "aws_acm_certificate" "portal" {
  provider          = aws.us_east_1
  count             = local.portal_enabled ? 1 : 0
  domain_name       = var.portal_domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate_validation" "portal" {
  provider        = aws.us_east_1
  count           = local.portal_has_cert ? 1 : 0
  certificate_arn = aws_acm_certificate.portal[0].arn
}

# ------------------------------------------------------------------ CloudFront

# Looked up by name so a mistyped ID cannot slip in.
data "aws_cloudfront_response_headers_policy" "security_headers" {
  name = "Managed-SecurityHeadersPolicy"
}

resource "aws_cloudfront_origin_access_control" "portal" {
  count                             = local.portal_enabled ? 1 : 0
  name                              = "${local.name}-portal"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "portal" {
  count               = local.portal_enabled ? 1 : 0
  enabled             = true
  comment             = "${local.name} upload portal"
  default_root_object = "index.html"
  price_class         = "PriceClass_100"
  http_version        = "http2and3"
  is_ipv6_enabled     = true
  aliases             = local.portal_has_cert ? [var.portal_domain] : []

  origin {
    domain_name              = aws_s3_bucket.portal[0].bucket_regional_domain_name
    origin_id                = "portal"
    origin_access_control_id = aws_cloudfront_origin_access_control.portal[0].id
  }

  default_cache_behavior {
    target_origin_id       = "portal"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true

    # AWS managed policies: CachingOptimized, and the standard security headers
    # (HSTS, nosniff, frame deny, referrer policy).
    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6"
    response_headers_policy_id = data.aws_cloudfront_response_headers_policy.security_headers.id
  }

  # A private bucket answers 403 for a missing file. Show the portal's 404 page.
  custom_error_response {
    error_code            = 403
    response_code         = 404
    response_page_path    = "/404.html"
    error_caching_min_ttl = 60
  }

  custom_error_response {
    error_code            = 404
    response_code         = 404
    response_page_path    = "/404.html"
    error_caching_min_ttl = 60
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = local.portal_has_cert ? false : true
    acm_certificate_arn            = local.portal_has_cert ? aws_acm_certificate_validation.portal[0].certificate_arn : null
    ssl_support_method             = local.portal_has_cert ? "sni-only" : null
    minimum_protocol_version       = local.portal_has_cert ? "TLSv1.2_2021" : null
  }
}
