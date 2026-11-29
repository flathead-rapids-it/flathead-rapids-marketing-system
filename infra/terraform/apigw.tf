# One HTTP API fronts all services. Routes follow the servers block in each
# OpenAPI spec: /<service>/v1/<path>. The service sees only /<path>.

resource "aws_apigatewayv2_api" "main" {
  name          = local.name
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = split(",", var.allowed_redirect_uris)
    allow_methods = ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]
    allow_headers = ["authorization", "content-type"]
    max_age       = 3600
  }
}

resource "aws_apigatewayv2_vpc_link" "main" {
  name               = local.name
  subnet_ids         = data.aws_subnets.default.ids
  security_group_ids = [aws_security_group.vpc_link.id]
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

resource "aws_apigatewayv2_integration" "service" {
  for_each = local.services

  api_id             = aws_apigatewayv2_api.main.id
  integration_type   = "HTTP_PROXY"
  integration_method = "ANY"
  integration_uri    = aws_service_discovery_service.service[each.key].arn
  connection_type    = "VPC_LINK"
  connection_id      = aws_apigatewayv2_vpc_link.main.id

  request_parameters = {
    "overwrite:path" = "/$request.path.proxy"
  }
}

resource "aws_apigatewayv2_route" "service" {
  for_each = local.services

  api_id    = aws_apigatewayv2_api.main.id
  route_key = "ANY /${each.value.path}/v1/{proxy+}"
  target = "integrations/${local.use_lambda_api
    ? aws_apigatewayv2_integration.lambda[each.key].id
  : aws_apigatewayv2_integration.service[each.key].id}"
}
