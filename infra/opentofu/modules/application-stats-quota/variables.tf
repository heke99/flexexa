variable "vpc_id" {
  type = string
}

variable "private_subnet_ids" {
  type = set(string)
  validation {
    condition     = length(var.private_subnet_ids) == 2
    error_message = "Use the two approved Flexexa development private subnets."
  }
}

variable "lambda_zip" {
  type        = string
  description = "Path to the reviewed immutable Lambda bridge ZIP."
}

variable "client_limit" {
  type = number
  validation {
    condition     = var.client_limit >= 1 && var.client_limit <= 9999999 && floor(var.client_limit) == var.client_limit
    error_message = "Provide a positive integer client budget per minute."
  }
}

variable "global_limit" {
  type = number
  validation {
    condition     = var.global_limit >= var.client_limit && var.global_limit <= 9999999 && floor(var.global_limit) == var.global_limit
    error_message = "Provide an integer budget greater than or equal to the client budget per minute."
  }
}

variable "reserved_concurrency" {
  type = number
  validation {
    condition     = var.reserved_concurrency >= 1 && var.reserved_concurrency <= 50 && floor(var.reserved_concurrency) == var.reserved_concurrency
    error_message = "Set the isolated development Lambda concurrency from 1 to 50."
  }
}
