variable "account_id" {
  description = "Cloudflare account that owns Timewalk's resources. Set with TF_VAR_account_id."
  type        = string
}

variable "zone_name" {
  description = "Zone the Worker's custom domain (timewalk.nwe.dev) is in."
  type        = string
  default     = "nwe.dev"
}

variable "github_owner" {
  description = "Owner of the repo whose secrets the apply writes."
  type        = string
  default     = "nolanwelch"
}

variable "github_repository" {
  description = "Repo whose secrets the apply writes."
  type        = string
  default     = "timewalk"
}

variable "github_app_id" {
  description = "App ID of the GitHub App timewalk-infra, which writes the repo's token secret."
  type        = string
}

variable "github_app_installation_id" {
  description = "ID of timewalk-infra's installation on the repo."
  type        = string
}

variable "github_app_private_key" {
  description = "timewalk-infra's private key: the PEM's contents, not its path."
  type        = string
  sensitive   = true
}
