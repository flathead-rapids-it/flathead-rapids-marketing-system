# The unsubscribe host (var.mail_unsubscribe_domain, for example unsubscribe.flatheadrapids.com).
# MAIL_PUBLIC_BASE_URL is this bare host. Every marketing mail links to two paths on it:
#   /unsubscribe/?t=<token>                    the page (static file of the upload portal, same S3 bucket)
#   /mail/v1/public/unsubscribe/<token>        the one-click POST (List-Unsubscribe header) and the API the page calls
# So one CloudFront site has two origins: the upload portal bucket, and the HTTP API for /mail/v1/public/*.
#
# Three applies, because DNS is at GoDaddy and AWS must see each record first (same pattern as mail-tracking.tf):
#   1. mail_unsubscribe_domain set. Creates the certificate (pending) and the CloudFront site on its *.cloudfront.net name.
#   2. mail_unsubscribe_certificate_validated = true. Waits for the certificate, puts the domain on the site.
#   3. Owner adds the final CNAME, the host is checked with curl, then mail_public_base_url is set.
# Nothing here changes mail_send_mode or mail_public_base_url.

locals {
  mail_unsub         = var.mail_unsubscribe_domain != ""
  mail_unsub_on_site = local.mail_unsub && var.mail_unsubscribe_certificate_validated
  mail_unsub_api     = replace(aws_apigatewayv2_api.main.api_endpoint, "https://", "")
}

check "mail_unsubscribe_steps_in_order" {
  assert {
    condition     = var.mail_public_base_url == "" || (local.mail_unsub_on_site && var.mail_public_base_url == "https://${var.mail_unsubscribe_domain}")
    error_message = "mail_public_base_url should be https://<mail_unsubscribe_domain> and only after mail_unsubscribe_certificate_validated = true (or leave it empty / use another host on purpose)."
  }
}

resource "aws_acm_certificate" "mail_unsub" {
  provider          = aws.us_east_1
  count             = local.mail_unsub ? 1 : 0
  domain_name       = var.mail_unsubscribe_domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate_validation" "mail_unsub" {
  provider        = aws.us_east_1
  count           = local.mail_unsub_on_site ? 1 : 0
  certificate_arn = aws_acm_certificate.mail_unsub[0].arn
}

data "aws_cloudfront_cache_policy" "caching_disabled" {
  name = "Managed-CachingDisabled"
}

# Forwards everything except Host: the HTTP API answers only for its own execute-api host name.
data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_distribution" "mail_unsub" {
  count           = local.mail_unsub ? 1 : 0
  enabled         = true
  comment         = "${local.name} mail unsubscribe host (page from the upload portal, API for /mail/v1/public)"
  price_class     = "PriceClass_100"
  http_version    = "http2and3"
  is_ipv6_enabled = true
  aliases         = local.mail_unsub_on_site ? [var.mail_unsubscribe_domain] : []

  origin {
    domain_name              = aws_s3_bucket.portal["upload"].bucket_regional_domain_name
    origin_id                = "portal"
    origin_access_control_id = aws_cloudfront_origin_access_control.portal["upload"].id
  }

  origin {
    domain_name = local.mail_unsub_api
    origin_id   = "api"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  # The page and its files: same behavior as the upload portal.
  default_cache_behavior {
    target_origin_id       = "portal"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true

    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized
    response_headers_policy_id = data.aws_cloudfront_response_headers_policy.security_headers.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.portal_index.arn
    }
  }

  # One-click POST and the page's calls. Never cached; the API sets no-store itself.
  ordered_cache_behavior {
    path_pattern             = "/mail/v1/public/*"
    target_origin_id         = "api"
    viewer_protocol_policy   = "https-only"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "POST", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    compress                 = false
    cache_policy_id          = data.aws_cloudfront_cache_policy.caching_disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
  }

  custom_error_response {
    error_code            = 403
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
    cloudfront_default_certificate = local.mail_unsub_on_site ? false : true
    acm_certificate_arn            = local.mail_unsub_on_site ? aws_acm_certificate_validation.mail_unsub[0].certificate_arn : null
    ssl_support_method             = local.mail_unsub_on_site ? "sni-only" : null
    minimum_protocol_version       = local.mail_unsub_on_site ? "TLSv1.2_2021" : null
  }
}

output "mail_unsubscribe_dns_records" {
  description = "Add both as CNAME records at GoDaddy (name without .flatheadrapids.com). The first is for step 2, the second for step 3."
  value = local.mail_unsub ? {
    certificate_validation = {
      type  = "CNAME"
      name  = tolist(aws_acm_certificate.mail_unsub[0].domain_validation_options)[0].resource_record_name
      value = tolist(aws_acm_certificate.mail_unsub[0].domain_validation_options)[0].resource_record_value
    }
    unsubscribe_host = {
      type  = "CNAME"
      name  = var.mail_unsubscribe_domain
      value = aws_cloudfront_distribution.mail_unsub[0].domain_name
    }
  } : null
}
