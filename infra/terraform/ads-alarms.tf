# Ads manager (slice A3b): alarms for the executor queue and the executor, and the shared SNS target.
# Without a topic the alarms show in the CloudWatch console only (like face_scan_dlq).

variable "ads_alarm_topic_arn" {
  description = "SNS topic ARN notified by the ads alarms (kill errors, executor errors, dead-letter queue). Empty = console only. Set before the production apply."
  type        = string
  default     = ""
}

locals {
  ads_alarm_actions = var.ads_alarm_topic_arn == "" ? [] : [var.ads_alarm_topic_arn]
}

# One failed try sends the message here (maxReceiveCount 1), and the job row stays "running" until the sweep resets it.
resource "aws_cloudwatch_metric_alarm" "ads_jobs_dlq" {
  alarm_name          = "${local.name}-ads-jobs-dlq-not-empty"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.ads_jobs_dlq.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.ads_alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "ads_executor_errors" {
  alarm_name          = "${local.ads_executor_name}-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.ads_executor.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.ads_alarm_actions
}
