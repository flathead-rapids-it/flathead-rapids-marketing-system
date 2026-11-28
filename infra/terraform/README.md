# Phase 1 infrastructure (Terraform)

Creates the AWS resources for services 01–05. Microsoft Entra ID is the only non-AWS dependency and is configured outside Terraform.

## What it builds

| File | Resources |
|------|-----------|
| `s3.tf` | 4 private buckets: `quarantine` (7-day expiry), `staging` (30-day), `library` (versioned), `consent` (versioned) |
| `cloudfront.tf` | Signed-URL CDN for the library bucket (Origin Access Control, no public S3) |
| `eventbridge.tf` | Event bus, rules for Guard and Catalog, retries, dead-letter queue |
| `lambda.tf` | Media Guard and Media Catalog functions (arm64, placeholder code) |
| `ecs.tf` | Fargate cluster and 5 services, Cloud Map, security groups |
| `apigw.tf` | HTTP API with a route per service: `/<service>/v1/...`, throttled |
| `ecr.tf` | One image repo per service, keeps the last 10 images |
| `dsql.tf` | Aurora DSQL database cluster (no password, no network setup) |
| `secrets.tf` | Secrets Manager entries for the Entra secret, webhook secret, CloudFront key |
| `iam.tf` | Least-privilege roles per Lambda and per service |
| `github_oidc.tf` | Keyless deploy role for GitHub Actions |

## Cost design

- No load balancer, no NAT gateway. Tasks use public subnets; their security group only accepts the API Gateway VPC link.
- `service_desired_count = 0` by default. Nothing runs, and nothing bills for compute, until you set it to `1`.
- Lambdas on arm64, outside a VPC. Short log retention. CloudFront `PriceClass_100`.
- Fargate does not scale to zero on its own. Each running service costs about $9/month for compute (0.25 vCPU, 512 MB) plus about $3.65/month for its public IPv4 address, so 5 services is about $63/month. That is above the Phase 1 estimate in `docs/roadmap.md`. To cut it, run fewer services early or move low-traffic ones to Lambda.

## First apply

You need an AWS session (`aws login`) and Terraform 1.6 or newer. This uses AWS provider 6.x, which can read an `aws login` session (version 5 cannot).

**Region.** Flathead Rapids' AWS organization only allows **us-east-2**. Every other region, including us-west-2 and us-east-1, is blocked by an organization policy. Certificates for CloudFront (which AWS requires in us-east-1), CloudFront itself, IAM and DNS still work.

**Checked against the real account.** `terraform plan` ran cleanly: 119 resources to add, 0 errors, 0 warnings. Nothing has been applied. The account has no existing GitHub sign-in provider and no clashing names.

**Import the database first.** The staging DSQL cluster was created by hand for the trial. Adopt it so Terraform does not make a second one (steps are in `docs/database.md`):

```bash
terraform import aws_dsql_cluster.main fzuirsh3m6z5mnxqctjzndnpey
```

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars   # fill in the Entra IDs
export TF_VAR_entra_client_secret='...'
terraform init
terraform plan
terraform apply
```

Then:

0. Create the database tables: `npm run db:migrate -- --dsql <dsql_endpoint output>` (see `docs/database.md`).
1. Add the `identity_callback_url` output as a Redirect URI in the Entra app registration.
2. In GitHub, create environments `staging` and `production`. In each, add the secret `AWS_DEPLOY_ROLE_ARN` from the `github_deploy_role_arn` output.
3. Run the `Deploy Service` workflow for each service to push images.
4. Set `service_desired_count = 1` and apply again.
5. (Optional) Signed library URLs: generate a key pair, put the public key in `cloudfront_public_key_pem`, then store the private key with the command in `secrets.tf`.

## Known gaps

- **Service Dockerfiles** build from the repo root: `docker build -f services/<name>/Dockerfile .` (CI builds all five).
- **Lambda code is not deployed by CI yet.** The functions run a placeholder until a workflow packages `dist/` and `node_modules` and calls `aws lambda update-function-code`.
- **State is local.** Before a second person applies, enable the S3 backend in `versions.tf`.
- `entra_client_secret` ends up in Terraform state. Keep state private and encrypted. (The database has no secret at all.)
- Every service connects to DSQL as the `admin` role. Narrow this before real data (see `docs/database.md`).
- This was checked with `terraform validate` only. It has not been planned or applied against a real account.
