# Open and click tracking for mail (both configuration sets). SES rewrites links and adds a pixel when a configuration set
# publishes OPEN or CLICK events. A custom redirect domain makes the links show the club's name instead of awstrack.me.
# SES HTTPS tracking domain = CloudFront in front of the SES tracking host, passing the Host header through:
#   https://docs.aws.amazon.com/ses/latest/dg/configure-custom-open-click-domains.html
# Tracking host for us-east-2 (r.us-east-2.awstrack.me): https://docs.aws.amazon.com/general/latest/gr/ses.html#ses_tracking_domains
#
# Three applies, because DNS is at GoDaddy and AWS must see each record first:
#   1. defaults. Creates the certificate (pending) and the CloudFront site on its *.cloudfront.net name. No mail changes.
#   2. mail_tracking_certificate_validated = true. Waits for the certificate, puts the domain on the site.
#   3. mail_tracking_enabled = true. Mail then carries the pixel and rewritten links.

locals {
  mail_tracking          = var.mail_tracking_domain != ""
  mail_tracking_on_site  = local.mail_tracking && var.mail_tracking_certificate_validated
  mail_tracking_ses_host = "r.${var.aws_region}.awstrack.me"
}

check "mail_tracking_steps_in_order" {
  assert {
    condition     = !var.mail_tracking_enabled || (local.mail_tracking && var.mail_tracking_certificate_validated)
    error_message = "mail_tracking_enabled needs mail_tracking_domain set and mail_tracking_certificate_validated = true."
  }
}

resource "aws_acm_certificate" "mail_tracking" {
  provider          = aws.us_east_1
  count             = local.mail_tracking ? 1 : 0
  domain_name       = var.mail_tracking_domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate_validation" "mail_tracking" {
  provider        = aws.us_east_1
  count           = local.mail_tracking_on_site ? 1 : 0
  certificate_arn = aws_acm_certificate.mail_tracking[0].arn
}

# The tracking host answers by the Host header (it finds the SES region and message from the path), so the viewer's Host is
# forwarded (AllViewer) and nothing is cached. Only GET and HEAD: the pixel and the redirect.
resource "aws_cloudfront_distribution" "mail_tracking" {
  count           = local.mail_tracking ? 1 : 0
  enabled         = true
  comment         = "${local.name} mail open and click tracking (SES redirect host)"
  price_class     = "PriceClass_100"
  http_version    = "http2and3"
  is_ipv6_enabled = true
  aliases         = local.mail_tracking_on_site ? [var.mail_tracking_domain] : []

  origin {
    domain_name = local.mail_tracking_ses_host
    origin_id   = "ses-tracking"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  default_cache_behavior {
    target_origin_id       = "ses-tracking"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = false

    # AWS managed policies: CachingDisabled, AllViewer (forwards the Host header, query string and cookies).
    cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
    origin_request_policy_id = "216adef6-5c7f-47e4-b989-5492eafa07d3"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = local.mail_tracking_on_site ? false : true
    acm_certificate_arn            = local.mail_tracking_on_site ? aws_acm_certificate_validation.mail_tracking[0].certificate_arn : null
    ssl_support_method             = local.mail_tracking_on_site ? "sni-only" : null
    minimum_protocol_version       = local.mail_tracking_on_site ? "TLSv1.2_2021" : null
  }
}

output "mail_tracking_dns_records" {
  description = "Add both as CNAME records at GoDaddy (name without .flatheadrapids.com). The first is for step 2, the second for step 3."
  value = local.mail_tracking ? {
    certificate_validation = {
      type  = "CNAME"
      name  = tolist(aws_acm_certificate.mail_tracking[0].domain_validation_options)[0].resource_record_name
      value = tolist(aws_acm_certificate.mail_tracking[0].domain_validation_options)[0].resource_record_value
    }
    tracking_host = {
      type  = "CNAME"
      name  = var.mail_tracking_domain
      value = aws_cloudfront_distribution.mail_tracking[0].domain_name
    }
  } : null
}
