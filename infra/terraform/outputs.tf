output "api_url" {
  description = "Base URL of the API. Services live at <api_url>/<service>/v1/..."
  value       = aws_apigatewayv2_api.main.api_endpoint
}

output "identity_callback_url" {
  description = "Register this as a Redirect URI in the Entra app registration."
  value       = "${aws_apigatewayv2_api.main.api_endpoint}/identity/v1/auth/callback"
}

output "event_bus_name" {
  value = aws_cloudwatch_event_bus.main.name
}

output "event_dlq_url" {
  description = "Check this queue for events that failed all retries."
  value       = aws_sqs_queue.events_dlq.id
}

output "bucket_names" {
  value = { for k, b in aws_s3_bucket.this : k => b.bucket }
}

output "cloudfront_domain" {
  description = "Domain that serves signed library media URLs."
  value       = aws_cloudfront_distribution.library.domain_name
}

output "cloudfront_private_key_secret_name" {
  description = "Put the CloudFront private key here (see secrets.tf)."
  value       = aws_secretsmanager_secret.cloudfront_private_key.name
}

output "ecr_repositories" {
  value = { for k, r in aws_ecr_repository.service : k => r.repository_url }
}

output "ecs_cluster" {
  value = aws_ecs_cluster.main.name
}

output "lambda_functions" {
  value = {
    guard   = aws_lambda_function.guard.function_name
    catalog = aws_lambda_function.catalog.function_name
  }
}

output "github_deploy_role_arn" {
  description = "Save as the AWS_DEPLOY_ROLE_ARN secret in the matching GitHub environment."
  value       = aws_iam_role.github_deploy.arn
}

output "ingest_webhook_secret_name" {
  description = "Secret the email and SMS providers must send as X-Webhook-Secret. Read it with aws secretsmanager get-secret-value."
  value       = aws_secretsmanager_secret.ingest_webhook.name
}

output "dsql_endpoint" {
  description = "Aurora DSQL address. Create the tables with: npm run db:migrate -- --dsql <this value>"
  value       = local.dsql_endpoint
}

output "dsql_cluster_arn" {
  value = aws_dsql_cluster.main.arn
}

output "portal_bucket" {
  description = "The portal deploy workflow syncs the built site here."
  value       = local.portal_enabled ? aws_s3_bucket.portal[0].bucket : null
}

output "portal_distribution_id" {
  description = "The portal deploy workflow invalidates this CloudFront cache after each deploy."
  value       = local.portal_enabled ? aws_cloudfront_distribution.portal[0].id : null
}

output "portal_url" {
  value = local.portal_enabled ? (local.portal_has_cert ? "https://${var.portal_domain}" : "https://${aws_cloudfront_distribution.portal[0].domain_name}") : null
}

output "portal_dns_records" {
  description = "Add both as CNAME records at the domain's DNS host (GoDaddy). Names are shown in full; GoDaddy wants the part before the domain."
  value = local.portal_enabled ? {
    certificate_validation = {
      type  = "CNAME"
      name  = tolist(aws_acm_certificate.portal[0].domain_validation_options)[0].resource_record_name
      value = tolist(aws_acm_certificate.portal[0].domain_validation_options)[0].resource_record_value
    }
    portal = {
      type  = "CNAME"
      name  = var.portal_domain
      value = aws_cloudfront_distribution.portal[0].domain_name
    }
  } : null
}
