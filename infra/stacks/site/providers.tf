# Authenticates with the bootstrap token, from the CLOUDFLARE_API_TOKEN environment variable.
provider "cloudflare" {}

# Authenticates as the GitHub App timewalk-infra, which writes this repo's token secret.
provider "github" {
  owner = var.github_owner
  app_auth {
    id              = var.github_app_id
    installation_id = var.github_app_installation_id
    pem_file        = var.github_app_private_key
  }
}
