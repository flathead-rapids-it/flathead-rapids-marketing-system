# One HTTP API fronts all services. Routes follow the servers block in each
# OpenAPI spec: /<service>/v1/<path>. Each goes to that service's Lambda (lambda_api.tf).

resource "aws_apigatewayv2_api" "main" {
  name          = local.name
  protocol_type = "HTTP"

  cors_configuration {
    # The unsubscribe page (served at the unsubscribe host) calls /mail/v1/public from the browser.
    allow_origins = concat(split(",", var.allowed_redirect_uris), var.mail_unsubscribe_domain == "" ? [] : ["https://${var.mail_unsubscribe_domain}"])
    allow_methods = ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]
    allow_headers = ["authorization", "content-type"]
    max_age       = 3600
  }
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/apigw/${local.name}"
  retention_in_days = var.log_retention_days
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.main.id
  name        = "$default"
  auto_deploy = true

  # Caps abuse of the anonymous upload path and keeps the bill predictable.
  default_route_settings {
    throttling_rate_limit  = 25
    throttling_burst_limit = 50
  }

  # The public mail routes (mail.tf) get their own, lower limits so a burst of mail-scanner hits on unsubscribe links
  # cannot use up the shared 25 per second.
  dynamic "route_settings" {
    for_each = var.mail_public_routes_enabled ? [1] : []
    content {
      route_key              = aws_apigatewayv2_route.mail_public[0].route_key
      throttling_rate_limit  = 5
      throttling_burst_limit = 10
    }
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api.arn
    format = jsonencode({
      requestId = "$context.requestId"
      ip        = "$context.identity.sourceIp"
      time      = "$context.requestTime"
      route     = "$context.routeKey"
      status    = "$context.status"
      latency   = "$context.responseLatency"
    })
  }
}

resource "aws_apigatewayv2_route" "service" {
  for_each = local.services

  api_id    = aws_apigatewayv2_api.main.id
  route_key = "ANY /${each.value.path}/v1/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.lambda[each.key].id}"
}
