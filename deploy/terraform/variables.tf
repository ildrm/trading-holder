variable "project_name" {
  type    = string
  default = "madar"
}

variable "environment" {
  type = string
  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "Environment must be staging or production."
  }
}

variable "aws_region" {
  type    = string
  default = "eu-central-1"
}

variable "domain_name" {
  type = string
}

variable "certificate_arn" {
  type = string
}

variable "route53_zone_id" {
  type        = string
  default     = ""
  description = "Optional Route 53 hosted-zone ID used to create the application alias."
}

variable "api_image" {
  type = string
}

variable "web_image" {
  type = string
}

variable "api_desired_count" {
  type    = number
  default = 2
}

variable "web_desired_count" {
  type    = number
  default = 2
}

variable "worker_desired_count" {
  type    = number
  default = 1
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.medium"
}

variable "webhook_allowed_hosts" {
  type        = string
  default     = ""
  description = "Comma-separated HTTPS webhook host allowlist."
}

variable "alarm_notification_arn" {
  type        = string
  default     = ""
  description = "Optional SNS topic or compatible action ARN for production alarms."
}
