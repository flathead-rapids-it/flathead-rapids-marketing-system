# Portal hosting: one private S3 bucket + CloudFront site per portal (var.portals).
# The portals are plain static files (Next.js static export). No servers.
#
# Two applies per new portal, because AWS must see the DNS validation record
# before the certificate can be used:
#   1. certificate_validated = false. Creates the bucket, the CloudFront site
#      (reachable at its *.cloudfront.net name) and a pending certificate.
#      Output "portal_dns_records" lists both records to add at GoDaddy.
#   2. certificate_validated = true. Waits for the certificate, then puts the
#      domain on the site.

locals {
  portals          = var.portals
  portals_has_cert = { for k, p in var.portals : k => p.certificate_validated }
  # The upload portal kept its first names; later portals add their key.
  portal_bucket_name = { for k, p in var.portals : k => k == "upload" ? "${local.name}-portal-${local.account_id}" : "${local.name}-${k}-portal-${local.account_id}" }
  portal_oac_name    = { for k, p in var.portals : k => k == "upload" ? "${local.name}-portal" : "${local.name}-${k}-portal" }
}

# ------------------------------------------------------------------ bucket

resource "aws_s3_bucket" "portal" {
  for_each = local.portals
  bucket   = local.portal_bucket_name[each.key]
}

resource "aws_s3_bucket_public_access_block" "portal" {
  for_each                = local.portals
  bucket                  = aws_s3_bucket.portal[each.key].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "portal" {
  for_each = local.portals
  bucket   = aws_s3_bucket.portal[each.key].id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "portal" {
  for_each = local.portals
  bucket   = aws_s3_bucket.portal[each.key].id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

data "aws_iam_policy_document" "portal_bucket" {
  for_each = local.portals

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.portal[each.key].arn, "${aws_s3_bucket.portal[each.key].arn}/*"]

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
    resources = ["${aws_s3_bucket.portal[each.key].arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      # The upload bucket also serves the unsubscribe page through the unsubscribe host (mail-unsubscribe.tf).
      values = concat([aws_cloudfront_distribution.portal[each.key].arn], each.key == "upload" ? aws_cloudfront_distribution.mail_unsub[*].arn : [])
    }
  }
}

resource "aws_s3_bucket_policy" "portal" {
  for_each   = local.portals
  bucket     = aws_s3_bucket.portal[each.key].id
  policy     = data.aws_iam_policy_document.portal_bucket[each.key].json
  depends_on = [aws_s3_bucket_public_access_block.portal]
}

# ------------------------------------------------------------------ certificate
# CloudFront only accepts certificates from us-east-1.

resource "aws_acm_certificate" "portal" {
  provider          = aws.us_east_1
  for_each          = local.portals
  domain_name       = each.value.domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate_validation" "portal" {
  provider        = aws.us_east_1
  for_each        = { for k, v in local.portals_has_cert : k => v if v }
  certificate_arn = aws_acm_certificate.portal[each.key].arn
}

# ------------------------------------------------------------------ CloudFront

# S3 has no "index.html for a folder" when read through CloudFront, so pages like
# /library/ would 403. This tiny function adds index.html before the request reaches S3.
resource "aws_cloudfront_function" "portal_index" {
  name    = "${local.name}-portal-index"
  runtime = "cloudfront-js-2.0"
  comment = "Serve <path>/index.html for folder-style portal URLs"
  publish = true
  code    = <<-JS
    function handler(event) {
      var r = event.request;
      var last = r.uri.split('/').pop();
      if (r.uri.endsWith('/')) r.uri += 'index.html';
      else if (last.indexOf('.') === -1) r.uri += '/index.html';
      return r;
    }
  JS
}

# Looked up by name so a mistyped ID cannot slip in.
data "aws_cloudfront_response_headers_policy" "security_headers" {
  name = "Managed-SecurityHeadersPolicy"
}

resource "aws_cloudfront_origin_access_control" "portal" {
  for_each                          = local.portals
  name                              = local.portal_oac_name[each.key]
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "portal" {
  for_each            = local.portals
  enabled             = true
  comment             = "${local.name} ${each.key} portal"
  default_root_object = "index.html"
  price_class         = "PriceClass_100"
  http_version        = "http2and3"
  is_ipv6_enabled     = true
  aliases             = local.portals_has_cert[each.key] ? [each.value.domain] : []

  origin {
    domain_name              = aws_s3_bucket.portal[each.key].bucket_regional_domain_name
    origin_id                = "portal"
    origin_access_control_id = aws_cloudfront_origin_access_control.portal[each.key].id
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

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.portal_index.arn
    }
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
    cloudfront_default_certificate = local.portals_has_cert[each.key] ? false : true
    acm_certificate_arn            = local.portals_has_cert[each.key] ? aws_acm_certificate_validation.portal[each.key].certificate_arn : null
    ssl_support_method             = local.portals_has_cert[each.key] ? "sni-only" : null
    minimum_protocol_version       = local.portals_has_cert[each.key] ? "TLSv1.2_2021" : null
  }
}

# The upload portal was a single portal before var.portals.
moved {
  from = aws_s3_bucket.portal[0]
  to   = aws_s3_bucket.portal["upload"]
}

moved {
  from = aws_s3_bucket_public_access_block.portal[0]
  to   = aws_s3_bucket_public_access_block.portal["upload"]
}

moved {
  from = aws_s3_bucket_ownership_controls.portal[0]
  to   = aws_s3_bucket_ownership_controls.portal["upload"]
}

moved {
  from = aws_s3_bucket_server_side_encryption_configuration.portal[0]
  to   = aws_s3_bucket_server_side_encryption_configuration.portal["upload"]
}

moved {
  from = aws_s3_bucket_policy.portal[0]
  to   = aws_s3_bucket_policy.portal["upload"]
}

moved {
  from = aws_acm_certificate.portal[0]
  to   = aws_acm_certificate.portal["upload"]
}

moved {
  from = aws_acm_certificate_validation.portal[0]
  to   = aws_acm_certificate_validation.portal["upload"]
}

moved {
  from = aws_cloudfront_origin_access_control.portal[0]
  to   = aws_cloudfront_origin_access_control.portal["upload"]
}

moved {
  from = aws_cloudfront_distribution.portal[0]
  to   = aws_cloudfront_distribution.portal["upload"]
}
