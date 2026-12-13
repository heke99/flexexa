mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "938095765653" }
  }

  mock_data "aws_region" {
    defaults = { region = "eu-north-1" }
  }

  mock_data "aws_vpc" {
    defaults = {
      cidr_block = "10.40.0.0/16"
      tags       = { Name = "flexexa-dev-vpc" }
    }
  }
  mock_data "aws_subnet" {
    defaults = {
      vpc_id                  = "vpc-00000000000000001"
      availability_zone       = "eu-north-1b"
      cidr_block              = "10.40.11.0/24"
      tags                    = { Tier = "private" }
      map_public_ip_on_launch = false
    }
  }
  mock_data "aws_iam_openid_connect_provider" {
    defaults = { client_id_list = ["https://vercel.com/div3rsa"] }
  }
}

variables {
  vpc_id               = "vpc-00000000000000001"
  private_subnet_ids   = ["subnet-00000000000000001", "subnet-00000000000000002"]
  lambda_zip           = "main.tf" # Hash fixture only. The Lambda ZIP is tested separately.
  client_limit         = 2
  global_limit         = 8
  reserved_concurrency = 10
}

override_data {
  target = data.aws_subnet.private_a
  values = {
    vpc_id                  = "vpc-00000000000000001"
    availability_zone       = "eu-north-1a"
    cidr_block              = "10.40.10.0/24"
    tags                    = { Tier = "private" }
    map_public_ip_on_launch = false
  }
}

override_resource {
  target = aws_iam_role.lambda
  values = { arn = "arn:aws:iam::938095765653:role/flexexa-dev-application-stats-quota-runtime" }
}

override_resource {
  target = aws_lambda_alias.live
  values = { arn = "arn:aws:lambda:eu-north-1:938095765653:function:flexexa-dev-application-stats-quota:live" }
}

run "plan_only_in_reviewed_development_network" {
  command = plan

  assert {
    condition = (
      aws_lambda_function.bridge.publish &&
      aws_lambda_function.bridge.runtime == "nodejs24.x" &&
      toset(aws_lambda_function.bridge.vpc_config[0].subnet_ids) == toset(var.private_subnet_ids) &&
      aws_lambda_alias.live.name == "live" &&
      aws_lambda_function.bridge.reserved_concurrent_executions == var.reserved_concurrency
    )
    error_message = "Expected a versioned, concurrency-limited Lambda on both development subnets."
  }

  assert {
    condition = (
      aws_elasticache_replication_group.cache.transit_encryption_mode == "required" &&
      aws_elasticache_replication_group.cache.at_rest_encryption_enabled &&
      aws_elasticache_user.lambda.authentication_mode[0].type == "iam" &&
      aws_elasticache_user.lambda.access_string == "on ~flexexa:{application-stats:preview}:* -@all +eval +get +set +time" &&
      aws_vpc_security_group_ingress_rule.cache_from_lambda.from_port == 6379 &&
      aws_vpc_security_group_egress_rule.lambda_to_cache.to_port == 6379
    )
    error_message = "Expected encrypted Valkey and a restricted IAM user over the cache port."
  }
  assert {
    condition = jsondecode(aws_iam_role.invoke.assume_role_policy).Statement == [{
      Effect    = "Allow"
      Principal = { Federated = "arn:aws:iam::938095765653:oidc-provider/oidc.vercel.com/div3rsa" }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = { StringEquals = {
        "oidc.vercel.com/div3rsa:aud" = "https://vercel.com/div3rsa"
        "oidc.vercel.com/div3rsa:sub" = "owner:div3rsa:project:flexexa:environment:preview"
      } }
    }]
    error_message = "Expected the exact Flexexa preview OIDC trust grant."
  }

  assert {
    condition = jsondecode(aws_iam_role_policy.invoke.policy).Statement == [{
      Effect   = "Allow"
      Action   = "lambda:InvokeFunction"
      Resource = "arn:aws:lambda:eu-north-1:938095765653:function:flexexa-dev-application-stats-quota:live"
    }]
    error_message = "Expected one Invoke grant to the exact Lambda alias."
  }

}

run "reject_other_aws_accounts" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "999999999999" }
  }
  expect_failures = [terraform_data.dev_boundary]
}

run "reject_provider_without_reviewed_audience" {
  command = plan
  override_data {
    target = data.aws_iam_openid_connect_provider.vercel
    values = { client_id_list = ["https://vercel.com/other-team"] }
  }
  expect_failures = [terraform_data.dev_boundary]
}

run "reject_public_ip_subnet" {
  command = plan
  override_data {
    target = data.aws_subnet.private_b
    values = {
      vpc_id                  = "vpc-00000000000000001"
      availability_zone       = "eu-north-1b"
      cidr_block              = "10.40.11.0/24"
      tags                    = { Tier = "private" }
      map_public_ip_on_launch = true
    }
  }
  expect_failures = [terraform_data.dev_boundary]
}


run "reject_subnet_cidr_in_other_zone" {
  command = plan
  override_data {
    target = data.aws_subnet.private_b
    values = {
      vpc_id                  = "vpc-00000000000000001"
      availability_zone       = "eu-north-1b"
      cidr_block              = "10.40.10.0/24"
      tags                    = { Tier = "private" }
      map_public_ip_on_launch = false
    }
  }
  expect_failures = [terraform_data.dev_boundary]
}
