terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.95" # aws_dsql_cluster arrived in 5.95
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

  # Local state is fine for a first apply. Before more than one person runs
  # this, move state to an encrypted S3 bucket. State holds secret values
  # (database URL, Entra client secret), so it must never be committed.
  #
  # backend "s3" {
  #   bucket       = "frys-terraform-state-<account-id>"
  #   key          = "marketing-system/terraform.tfstate"
  #   region       = "us-west-2"
  #   encrypt      = true
  #   use_lockfile = true
  # }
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
