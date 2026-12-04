# Analytics (measurement). Code: services/10-analytics.
# The web API (analytics-api Lambda, role, log group, API Gateway route /analytics/v1/{proxy+}) comes from
# local.services in main.tf, the same as the other web APIs. Its database role is frys_analytics
# (scripts/lib/db-roles.mjs). It holds no secrets and makes no calls to Meta in M1.
# The collector Lambda, its schedule and its settings arrive in M2 (analytics-collector.tf).

output "analytics_api_url" {
  description = "Base URL of the analytics API (GET /health needs no sign-in)."
  value       = "${aws_apigatewayv2_api.main.api_endpoint}/analytics/v1"
}
