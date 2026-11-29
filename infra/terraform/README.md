# Phase 1 infrastructure (Terraform)

Creates the AWS resources for services 01–05 and the upload portal. Microsoft Entra ID is the only non-AWS dependency and is configured outside Terraform.

## What it builds

| File | Resources |
|------|-----------|
| `s3.tf` | 4 private buckets: `quarantine` (7-day expiry), `staging` (30-day), `library` (versioned), `consent` (versioned) |
| `cloudfront.tf` | Signed-URL CDN for the library bucket (Origin Access Control, no public S3) |
| `portal.tf` | Upload portal: private bucket, CloudFront, certificate for `portal_domain` |
| `eventbridge.tf` | Event bus, rules for Guard and Catalog, retries, dead-letter queue |
| `lambda.tf` | Media Guard and Media Catalog event handlers |
| `lambda_api.tf` | The five web APIs as Lambdas, one IAM role each |
| `apigw.tf` | HTTP API with a route per service: `/<service>/v1/...`, throttled |
| `service_config.tf` | Settings and secret names per service |
| `dsql.tf` | Aurora DSQL database cluster (no password, no network setup) |
| `backup.tf` | Daily AWS Backup of the database, kept 35 days |
| `secrets.tf` | Secrets Manager entries for the Entra secret, webhook secret, CloudFront key |
| `iam.tf` | Least-privilege permissions per function |
| `github_oidc.tf` | Keyless deploy role for GitHub Actions |
| `imports.tf` | Adopts the hand-made staging DSQL cluster |

## Cost design

- Everything that runs is a Lambda (ADR 0005). Nothing bills for compute while idle.
- No load balancer, no NAT gateway, no VPC. Lambdas on arm64. Short log retention. CloudFront `PriceClass_100`.
- Idle cost is about $2–3 a month, mostly the 3 secrets.

## Apply

You need an AWS session (`aws login`) and Terraform 1.10 or newer (the S3 state lock needs it). AWS provider 6.x reads an `aws login` session.

**Region.** Flathead Rapids' AWS organization only allows **us-east-2**. The portal certificate is made in us-east-1, which CloudFront requires and the organization allows.

```bash
scripts/bootstrap-state.sh          # once: the encrypted state bucket
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars   # fill in the Entra IDs
terraform init -backend-config="bucket=frys-terraform-state-<account-id>"
terraform plan
terraform apply
```

Then, once per environment:

1. Create the tables: `npm run db:migrate -- --dsql <dsql_endpoint output>`.
2. Create the per-service database roles: `node scripts/db-roles.mjs --dsql <endpoint> --account <id>`. Keep `db_service_roles = true`.
3. Add the two `portal_dns_records` at the DNS host. When the certificate shows Issued, set `portal_certificate_validated = true` and apply again.
4. In GitHub, environment `staging`: secret `AWS_DEPLOY_ROLE_ARN`, and variables `PORTAL_BUCKET`, `PORTAL_DISTRIBUTION_ID`, `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `INGEST_URL`.
5. Run the **Deploy Lambdas** and **Deploy Upload Portal** workflows.
6. Add the portal address to the Entra app as a Single-page application redirect URI.
7. (Optional) Signed library URLs: generate a key pair, put the public key in `cloudfront_public_key_pem`, then store the private key with the command in `secrets.tf`.

## Known gaps

- `entra_client_secret` ends up in Terraform state. State is in a private, encrypted, versioned bucket. The portal does not need the secret; the identity service's server-side sign-in routes still ask for it.
- A backup restore has not been tested yet.
