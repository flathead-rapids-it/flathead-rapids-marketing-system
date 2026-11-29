terraform {
  required_version = ">= 1.10" # use_lockfile in the S3 backend needs 1.10

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0" # 6.x reads "aws login" sessions; aws_dsql_cluster needs 5.95 or newer
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # State lives in an encrypted, versioned S3 bucket so it is not on one laptop.
  # State holds secret values (database URL, Entra client secret).
  # Create the bucket once with: scripts/bootstrap-state.sh
  # Then: terraform init -backend-config="bucket=frys-terraform-state-<account-id>"
  backend "s3" {
    key          = "marketing-system/terraform.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = "frys-marketing-system"
      Environment = var.environment
      ManagedBy   = "terraform"
      Org         = "flathead-rapids-youth-soccer"
    }
  }
}

# CloudFront only accepts certificates made in us-east-1. Used for the portal certificate only.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = {
      Project     = "frys-marketing-system"
      Environment = var.environment
      ManagedBy   = "terraform"
      Org         = "flathead-rapids-youth-soccer"
    }
  }
}
