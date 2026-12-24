# Ads kill switch (slice K1): extras for the kill Lambda that A3 created in ads.tf.
# The Lambda, its role and its secret access are in ads.tf. This file only adds an alarm.
# Code: services/13-ads-manager/src/kill/ (handler dist/kill/index.handler).
#
# A failed start-up or an unhandled error of the kill function means a pause may not have happened.
# A refused caller is NOT an error (the function answers FORBIDDEN normally), so this stays quiet for those.
# The alarm has no action yet: it shows in the CloudWatch console, like face_scan_dlq.
resource "aws_cloudwatch_metric_alarm" "ads_kill_errors" {
  alarm_name          = "${local.ads_kill_name}-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.ads_kill.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
}
