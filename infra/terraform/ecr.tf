resource "aws_ecr_repository" "service" {
  for_each             = local.services
  name                 = "${var.name_prefix}-${each.value.dir}"
  image_tag_mutability = "MUTABLE" # deploys push a git-SHA tag and move "latest"
  force_delete         = var.environment != "production"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }
}

# Keep storage cost flat: only the 10 newest images per service.
resource "aws_ecr_lifecycle_policy" "service" {
  for_each   = aws_ecr_repository.service
  repository = each.value.name

  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 10 images"
      selection = {
        tagStatus   = "any"
        countType   = "imageCountMoreThan"
        countNumber = 10
      }
      action = { type = "expire" }
    }]
  })
}
