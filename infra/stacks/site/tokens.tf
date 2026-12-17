# Tokens for the repo, created with the bootstrap token (see infra/README.md).

data "cloudflare_account_api_token_permission_groups_list" "all" {
  account_id = var.account_id
  max_items  = 1000
}

locals {
  # Account-scoped permission groups by name, as the API names them ("Workers Scripts Write").
  account_permissions = {
    for group in data.cloudflare_account_api_token_permission_groups_list.all.result :
    group.name => group.id
    if contains(group.scopes, "com.cloudflare.api.account")
  }

  # Zone-scoped permission groups by name.
  zone_permissions = {
    for group in data.cloudflare_account_api_token_permission_groups_list.all.result :
    group.name => group.id
    if contains(group.scopes, "com.cloudflare.api.account.zone")
  }

  # What `wrangler deploy` and `wrangler preview` need for the Worker, its assets and LISTS.
  deploy_permissions = [
    "Workers Scripts Write",
    "Workers KV Storage Write",
    "Account Settings Read",
  ]

  # Wrangler attaches the custom domain timewalk.nwe.dev on deploy.
  deploy_zone_permissions = [
    "Workers Routes Write",
  ]
}

# The token's permissions and the zone they cover. A change here replaces the token, and the
# apply writes its new value into the repo.
resource "terraform_data" "deploy_permissions" {
  input = [local.deploy_permissions, local.deploy_zone_permissions, var.zone_name]
}

# The repo's CLOUDFLARE_API_TOKEN, which the Deploy workflow deploys and uploads Previews with.
resource "cloudflare_account_token" "deploy" {
  account_id = var.account_id
  name       = "github.com/${var.github_owner}/${var.github_repository} deploy"

  policies = [{
    effect            = "allow"
    permission_groups = [for name in local.deploy_permissions : { id = local.account_permissions[name] }]
    resources         = jsonencode({ "com.cloudflare.api.account.${var.account_id}" = "*" })
    }, {
    effect            = "allow"
    permission_groups = [for name in local.deploy_zone_permissions : { id = local.zone_permissions[name] }]
    resources         = jsonencode({ "com.cloudflare.api.account.zone.${data.cloudflare_zone.site.id}" = "*" })
  }]

  lifecycle {
    replace_triggered_by = [terraform_data.deploy_permissions]
  }
}

# The repo's CLOUDFLARE_API_TOKEN secret, rewritten whenever the token is replaced.
resource "github_actions_secret" "deploy_token" {
  repository  = var.github_repository
  secret_name = "CLOUDFLARE_API_TOKEN"
  value       = cloudflare_account_token.deploy.value
}
