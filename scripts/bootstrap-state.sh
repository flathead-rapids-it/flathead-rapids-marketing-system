#!/usr/bin/env bash
# Creates the S3 bucket that holds Terraform state. Safe to run twice.
# Needs AWS sign-in first (aws login). Usage: scripts/bootstrap-state.sh [aws-profile]
set -euo pipefail

REGION=us-east-2
PROFILE_ARG=()
if [ "${1:-}" != "" ]; then PROFILE_ARG=(--profile "$1"); fi

ACCOUNT=$(aws "${PROFILE_ARG[@]}" sts get-caller-identity --query Account --output text)
BUCKET="frys-terraform-state-${ACCOUNT}"

if aws "${PROFILE_ARG[@]}" s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  echo "Bucket $BUCKET already exists."
else
  aws "${PROFILE_ARG[@]}" s3api create-bucket --bucket "$BUCKET" --region "$REGION" \
    --create-bucket-configuration "LocationConstraint=$REGION"
fi

aws "${PROFILE_ARG[@]}" s3api put-public-access-block --bucket "$BUCKET" \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws "${PROFILE_ARG[@]}" s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
aws "${PROFILE_ARG[@]}" s3api put-bucket-encryption --bucket "$BUCKET" \
  --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'

echo "Done. Next: terraform init -backend-config=\"bucket=$BUCKET\""
