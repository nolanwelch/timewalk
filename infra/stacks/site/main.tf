# Stateful resources the Worker binds to, whose lifetime outlives any deploy. The Worker itself,
# its custom domain and its Previews are deployed by wrangler (wrangler.jsonc).

data "cloudflare_zone" "site" {
  filter = {
    name = var.zone_name
  }
}

# Shared decklists, bound as LISTS. wrangler.jsonc pins this id: the namespace existed before
# this stack, so the first apply imports it rather than creating one.
resource "cloudflare_workers_kv_namespace" "lists" {
  account_id = var.account_id
  title      = "timewalk-LISTS"

  lifecycle {
    prevent_destroy = true
    # The title wrangler gave it when it provisioned the namespace; renaming changes nothing.
    ignore_changes = [title]
  }
}

import {
  to = cloudflare_workers_kv_namespace.lists
  id = "${var.account_id}/dff802535f8d4c659b283b39bf6c4691"
}
