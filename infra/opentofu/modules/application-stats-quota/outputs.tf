output "lambda_alias_arn" {
  value = aws_lambda_alias.live.arn
}

output "invoke_role_arn" {
  value = aws_iam_role.invoke.arn
}
