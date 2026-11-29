# Five Express services on Fargate. No load balancer (an ALB is about $16/month
# each): API Gateway reaches the tasks through a VPC link and Cloud Map.
# Tasks run in default-VPC public subnets with a public IP so they can pull
# images and reach Supabase without a NAT gateway (about $32/month). Their
# security group only accepts traffic from the VPC link, so the public IP is
# not reachable from the internet.

resource "aws_ecs_cluster" "main" {
  name = local.name

  setting {
    name  = "containerInsights"
    value = "disabled" # extra metrics cost money; CloudWatch logs are enough for now
  }
}

resource "aws_service_discovery_private_dns_namespace" "main" {
  name = "${local.name}.local"
  vpc  = data.aws_vpc.default.id
}

resource "aws_service_discovery_service" "service" {
  for_each = local.services
  name     = each.key

  dns_config {
    namespace_id   = aws_service_discovery_private_dns_namespace.main.id
    routing_policy = "MULTIVALUE"

    # SRV records carry the port, which API Gateway needs.
    dns_records {
      ttl  = 10
      type = "SRV"
    }
  }

  # Custom health checks are reported by ECS. The old failure_threshold setting is no longer used by AWS.
  health_check_custom_config {}

  # AWS does not echo the empty block back, so without this every plan
  # would replace all five services.
  lifecycle {
    ignore_changes = [health_check_custom_config]
  }
}

resource "aws_security_group" "vpc_link" {
  name        = "${local.name}-vpc-link"
  description = "API Gateway VPC link"
  vpc_id      = data.aws_vpc.default.id

  egress {
    description = "To service tasks"
    from_port   = 0
    to_port     = 65535
    protocol    = "tcp"
    cidr_blocks = [data.aws_vpc.default.cidr_block]
  }
}

resource "aws_security_group" "tasks" {
  name        = "${local.name}-tasks"
  description = "Fargate service tasks"
  vpc_id      = data.aws_vpc.default.id

  dynamic "ingress" {
    for_each = local.services
    content {
      description     = "${ingress.key} from API Gateway"
      from_port       = ingress.value.port
      to_port         = ingress.value.port
      protocol        = "tcp"
      security_groups = [aws_security_group.vpc_link.id]
    }
  }

  egress {
    description = "Outbound: ECR, Secrets Manager, AWS APIs, Supabase"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_cloudwatch_log_group" "service" {
  for_each          = local.services
  name              = "/ecs/${local.name}/${each.key}"
  retention_in_days = var.log_retention_days
}

locals {
  common_env = {
    NODE_ENV            = "production"
    AWS_REGION          = var.aws_region
    AWS_EVENTBRIDGE_BUS = aws_cloudwatch_event_bus.main.name
    DSQL_ENDPOINT       = local.dsql_endpoint
    ENTRA_TENANT_ID     = var.entra_tenant_id
    ENTRA_CLIENT_ID     = var.entra_client_id
  }

  service_env = {
    identity = {
      ALLOWED_REDIRECT_URIS = var.allowed_redirect_uris
      SERVICE_BASE_URL      = "${aws_apigatewayv2_api.main.api_endpoint}/identity/v1"
    }
    ingest = {
      AWS_S3_QUARANTINE_BUCKET = aws_s3_bucket.this["quarantine"].bucket
      AWS_S3_STAGING_BUCKET    = aws_s3_bucket.this["staging"].bucket
    }
    guard = {
      AWS_S3_QUARANTINE_BUCKET = aws_s3_bucket.this["quarantine"].bucket
      AWS_S3_STAGING_BUCKET    = aws_s3_bucket.this["staging"].bucket
      REKOGNITION_THRESHOLD    = tostring(var.rekognition_threshold)
    }
    consent = {}
    catalog = {
      AWS_S3_STAGING_BUCKET      = aws_s3_bucket.this["staging"].bucket
      AWS_S3_ASSETS_BUCKET       = aws_s3_bucket.this["library"].bucket
      AWS_CLOUDFRONT_DOMAIN      = aws_cloudfront_distribution.library.domain_name
      AWS_CLOUDFRONT_KEY_PAIR_ID = var.cloudfront_public_key_pem == "" ? "" : aws_cloudfront_public_key.signing[0].id
    }
  }

  service_secrets = {
    identity = {
      ENTRA_CLIENT_SECRET = aws_secretsmanager_secret.entra_client_secret.arn
    }
    ingest = {
      INGEST_WEBHOOK_SECRET = aws_secretsmanager_secret.ingest_webhook.arn
    }
    guard   = {}
    consent = {}
    catalog = {
      AWS_CLOUDFRONT_PRIVATE_KEY = aws_secretsmanager_secret.cloudfront_private_key.arn
    }
  }
}

resource "aws_ecs_task_definition" "service" {
  for_each                 = local.services
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.task_cpu
  memory                   = var.task_memory
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.task[each.key].arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64" # CI builds amd64 images on ubuntu-latest
  }

  container_definitions = jsonencode([{
    name      = each.key
    image     = "${aws_ecr_repository.service[each.key].repository_url}:latest"
    essential = true

    portMappings = [{ containerPort = each.value.port, protocol = "tcp" }]

    environment = [
      for k, v in merge(local.common_env, local.service_env[each.key], local.db_user_env[each.key], { PORT = tostring(each.value.port) }) :
      { name = k, value = v }
    ]

    secrets = [
      for k, arn in local.service_secrets[each.key] : { name = k, valueFrom = arn }
    ]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.service[each.key].name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = each.key
      }
    }
  }])
}

resource "aws_ecs_service" "service" {
  for_each        = local.services
  name            = each.key
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.service[each.key].arn
  desired_count   = lookup(var.service_desired_counts, each.key, var.service_desired_count)
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = data.aws_subnets.default.ids
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = true
  }

  service_registries {
    registry_arn   = aws_service_discovery_service.service[each.key].arn
    container_name = each.key
    container_port = each.value.port
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
}
