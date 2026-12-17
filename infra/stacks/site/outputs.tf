output "lists_kv_namespace_id" {
  description = "ID of the KV namespace the Worker binds as LISTS (pinned in wrangler.jsonc)."
  value       = cloudflare_workers_kv_namespace.lists.id
}
