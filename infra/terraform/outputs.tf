output "api_url" {
  description = "Base URL of the API. Services live at <api_url>/<service>/v1/..."
  value       = aws_apigatewayv2_api.main.api_endpoint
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

output "portal_buckets" {
  description = "Per portal: the deploy workflow uploads the built site here."
  value       = { for k, b in aws_s3_bucket.portal : k => b.bucket }
}

output "portal_distribution_ids" {
  description = "Per portal: the deploy workflow clears this CloudFront cache after each deploy."
  value       = { for k, d in aws_cloudfront_distribution.portal : k => d.id }
}

output "portal_urls" {
  value = { for k, p in var.portals : k => p.certificate_validated ? "https://${p.domain}" : "https://${aws_cloudfront_distribution.portal[k].domain_name}" }
}

output "portal_dns_records" {
  description = "Per portal: add both as CNAME records at GoDaddy. GoDaddy wants the name without .flatheadrapids.com."
  value = {
    for k, p in var.portals : k => {
      certificate_validation = {
        type  = "CNAME"
        name  = tolist(aws_acm_certificate.portal[k].domain_validation_options)[0].resource_record_name
        value = tolist(aws_acm_certificate.portal[k].domain_validation_options)[0].resource_record_value
      }
      portal = {
        type  = "CNAME"
        name  = p.domain
        value = aws_cloudfront_distribution.portal[k].domain_name
      }
    }
  }
}

output "meta_token_secret_name" {
  description = "Put the Meta system user token here (docs/meta-setup.md)."
  value       = aws_secretsmanager_secret.meta_token.name
}

output "graph_client_secret_name" {
  description = "Secret mode only: put the roles app's client secret here (docs/users-and-roles.md)."
  value       = aws_secretsmanager_secret.graph_client_secret.name
}
