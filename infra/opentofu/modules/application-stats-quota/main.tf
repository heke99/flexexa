terraform {
  required_version = "~> 1.12.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.62"
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}
data "aws_vpc" "selected" {
  id = var.vpc_id
}
data "aws_subnet" "private_a" {
  id = sort(tolist(var.private_subnet_ids))[0]
}
data "aws_subnet" "private_b" {
  id = sort(tolist(var.private_subnet_ids))[1]
}
data "aws_iam_openid_connect_provider" "vercel" {
  arn = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/${local.issuer}"
}

locals {
  private_subnets = [data.aws_subnet.private_a, data.aws_subnet.private_b]
  private_cidrs   = { eu-north-1a = "10.40.10.0/24", eu-north-1b = "10.40.11.0/24" }
  name            = "flexexa-dev-application-stats-quota"
  issuer          = "oidc.vercel.com/div3rsa"
  aud             = "https://vercel.com/div3rsa"
  subject         = "owner:div3rsa:project:flexexa:environment:preview"
  fn_arn          = "arn:aws:lambda:eu-north-1:938095765653:function:${local.name}"
  eni_actions = [
    "ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces", "ec2:DescribeSubnets",
    "ec2:DeleteNetworkInterface", "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses",
  ]
}

resource "terraform_data" "dev_boundary" {
  lifecycle {
    precondition {
      condition = (
        data.aws_caller_identity.current.account_id == "938095765653" &&
        data.aws_region.current.region == "eu-north-1" &&
        lookup(data.aws_vpc.selected.tags, "Name", null) == "flexexa-dev-vpc" &&
        data.aws_vpc.selected.cidr_block == "10.40.0.0/16" &&
        toset([for subnet in local.private_subnets : subnet.availability_zone]) == toset(keys(local.private_cidrs)) &&
        alltrue([for subnet in local.private_subnets :
          subnet.vpc_id == var.vpc_id &&
          subnet.cidr_block == lookup(local.private_cidrs, subnet.availability_zone, null) &&
          lookup(subnet.tags, "Tier", null) == "private" &&
          !subnet.map_public_ip_on_launch
        ])
      )
      error_message = "F-42 candidate is scoped to the reviewed Flexexa development AWS account, VPC and private subnets."
    }
    precondition {
      condition     = contains(data.aws_iam_openid_connect_provider.vercel.client_id_list, local.aud)
      error_message = "The existing Vercel OIDC provider must already accept the reviewed audience."
    }
  }
}

resource "aws_security_group" "lambda" {
  name       = "${local.name}-lambda"
  vpc_id     = var.vpc_id
  depends_on = [terraform_data.dev_boundary]
}

resource "aws_security_group" "cache" {
  name       = "${local.name}-cache"
  vpc_id     = var.vpc_id
  depends_on = [terraform_data.dev_boundary]
}

resource "aws_vpc_security_group_ingress_rule" "cache_from_lambda" {
  security_group_id            = aws_security_group.cache.id
  referenced_security_group_id = aws_security_group.lambda.id
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
}

resource "aws_vpc_security_group_egress_rule" "lambda_to_cache" {
  security_group_id            = aws_security_group.lambda.id
  referenced_security_group_id = aws_security_group.cache.id
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
}

resource "aws_elasticache_subnet_group" "cache" {
  name       = local.name
  subnet_ids = var.private_subnet_ids
  depends_on = [terraform_data.dev_boundary]
}

resource "aws_elasticache_parameter_group" "cache" {
  name   = local.name
  family = "valkey8"
  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }
  depends_on = [terraform_data.dev_boundary]
}

resource "aws_elasticache_user" "lambda" {
  user_id       = local.name
  user_name     = local.name
  engine        = "valkey"
  access_string = "on ~flexexa:{application-stats:preview}:* -@all +eval +get +set +time"
  authentication_mode {
    type = "iam"
  }
  depends_on = [terraform_data.dev_boundary]
}

resource "aws_elasticache_user_group" "cache" {
  user_group_id = local.name
  engine        = "valkey"
  user_ids      = [aws_elasticache_user.lambda.user_id]
}

resource "aws_elasticache_replication_group" "cache" {
  replication_group_id       = local.name
  description                = "Dedicated development application statistics budget"
  engine                     = "valkey"
  engine_version             = "8.1"
  node_type                  = "cache.t4g.small"
  port                       = 6379
  num_cache_clusters         = 1
  cluster_mode               = "disabled"
  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  transit_encryption_mode    = "required"
  subnet_group_name          = aws_elasticache_subnet_group.cache.name
  security_group_ids         = [aws_security_group.cache.id]
  parameter_group_name       = aws_elasticache_parameter_group.cache.name
  user_group_ids             = [aws_elasticache_user_group.cache.id]
}

resource "aws_cloudwatch_log_group" "lambda" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 14
  depends_on        = [terraform_data.dev_boundary]
}

resource "aws_iam_role" "lambda" {
  name = "${local.name}-runtime"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole"
    }]
  })
  depends_on = [terraform_data.dev_boundary]
}

resource "aws_iam_role_policy" "lambda" {
  name = local.name
  role = aws_iam_role.lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow", Action = "elasticache:Connect"
        Resource = [aws_elasticache_replication_group.cache.arn, aws_elasticache_user.lambda.arn]
      },
      {
        Effect   = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.lambda.arn}:*"
      },
      {
        Effect = "Allow", Action = local.eni_actions, Resource = "*"
      },
      {
        Effect    = "Deny", Action = local.eni_actions, Resource = "*"
        Condition = { ArnEquals = { "lambda:SourceFunctionArn" = local.fn_arn } }
      },
    ]
  })
}

resource "aws_lambda_function" "bridge" {
  function_name                  = local.name
  role                           = aws_iam_role.lambda.arn
  filename                       = var.lambda_zip
  source_code_hash               = filebase64sha256(var.lambda_zip)
  runtime                        = "nodejs24.x"
  handler                        = "index.handler"
  publish                        = true
  timeout                        = 3
  reserved_concurrent_executions = var.reserved_concurrency
  vpc_config {
    subnet_ids         = var.private_subnet_ids
    security_group_ids = [aws_security_group.lambda.id]
  }
  environment {
    variables = {
      FLEXEXA_APPLICATION_STATS_CACHE_HOST      = aws_elasticache_replication_group.cache.primary_endpoint_address
      FLEXEXA_APPLICATION_STATS_CACHE_NAME      = aws_elasticache_replication_group.cache.id
      FLEXEXA_APPLICATION_STATS_CACHE_USER      = aws_elasticache_user.lambda.user_name
      FLEXEXA_APPLICATION_STATS_QUOTA_NAMESPACE = "preview"
      FLEXEXA_APPLICATION_STATS_CLIENT_LIMIT    = tostring(var.client_limit)
      FLEXEXA_APPLICATION_STATS_GLOBAL_LIMIT    = tostring(var.global_limit)
    }
  }
  depends_on = [aws_iam_role_policy.lambda, aws_vpc_security_group_egress_rule.lambda_to_cache]
}

resource "aws_lambda_alias" "live" {
  name             = "live"
  function_name    = aws_lambda_function.bridge.function_name
  function_version = aws_lambda_function.bridge.version
}

resource "aws_iam_role" "invoke" {
  name       = "${local.name}-invoke"
  depends_on = [terraform_data.dev_boundary]
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow", Principal = { Federated = data.aws_iam_openid_connect_provider.vercel.arn }
      Action = "sts:AssumeRoleWithWebIdentity"
      Condition = { StringEquals = {
        "${local.issuer}:aud" = local.aud
        "${local.issuer}:sub" = local.subject
      } }
    }]
  })
}

resource "aws_iam_role_policy" "invoke" {
  name = local.name
  role = aws_iam_role.invoke.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow", Action = "lambda:InvokeFunction", Resource = aws_lambda_alias.live.arn
    }]
  })
}
