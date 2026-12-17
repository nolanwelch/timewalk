# infra

OpenTofu configuration for Timewalk's Cloudflare resources and the tokens that deploy it.

## Layout

```
backend.r2.hcl          state-backend settings (R2 bucket timewalk-tofu-state)
stacks/
  site/                 LISTS, and the deploy token the Deploy workflow uses
scripts/each-stack.sh   runs validate/plan/apply over every stack
```

Each directory under `stacks/` is its own root module with its own state file
(`<stack>.tfstate` in the state bucket). Add a stack to the list in `scripts/each-stack.sh`.

`infra/` owns what outlives a deploy or carries authority: tokens, state and KV namespaces.
`wrangler.jsonc` owns what is attached to the Worker: its custom domain `timewalk.nwe.dev`, its
Preview URLs and its bindings.

## Tooling

OpenTofu is pinned in `mise.toml`. Run the tasks from `infra/`:

| Task                | What it does                                          |
| ------------------- | ----------------------------------------------------- |
| `mise run lint`     | `tofu fmt` check, and ASCII only (`scripts/ascii.sh`) |
| `mise run fix`      | apply `tofu fmt`                                      |
| `mise run validate` | validate every stack (no credentials needed)          |
| `mise run plan`     | plan every stack against real state                   |
| `mise run apply`    | lint, validate, then apply every stack                |

## Bootstrap (manual, once)

OpenTofu runs with credentials made by hand. Every other Cloudflare token is created by a stack,
which also writes it into the repo's secrets.

1. **State bucket.** Create the R2 bucket `timewalk-tofu-state`.
2. **Bootstrap token.** An account-owned token, so it doesn't depend on one person's account
   (**Manage Account > Account API Tokens > Create Token > Custom token**):

   | Resource       | Permissions              | Needed by                            |
   | -------------- | ------------------------ | ------------------------------------ |
   | Entire account | Account API Tokens: Edit | creating the deploy token            |
   | Entire account | Workers KV Storage: Edit | LISTS                                |
   | Zone `nwe.dev` | Zone: Read               | scoping the deploy token to the zone |

   When a stack needs a new kind of resource, add its permission here and to the token. A plan
   doesn't exercise write permissions, so a missing one first shows up as a 403 on apply. This
   token can create tokens with any permission, so treat it as admin.

3. **R2 state credentials.** An R2 API token with Object Read & Write on `timewalk-tofu-state`
   only. Its access key ID and secret access key are the S3 credentials.
4. **GitHub App `timewalk-infra`.** Owned by the repo's owner, with no webhook and one repository
   permission, Secrets: Read and write, installed on this repo only. Generate a private key.
5. **Repo settings** (Settings > Secrets and variables > Actions), at repository level so pull
   request plans can read them:

   | Kind     | Name                                                        | Holds                                     |
   | -------- | ----------------------------------------------------------- | ----------------------------------------- |
   | Secret   | `_MANUAL_CLOUDFLARE_BOOTSTRAP_TOKEN`                        | the bootstrap token                       |
   | Secret   | `_MANUAL_R2_ACCESS_KEY_ID`, `_MANUAL_R2_SECRET_ACCESS_KEY`  | the R2 state credentials                  |
   | Secret   | `_MANUAL_INFRA_APP_ID`, `_MANUAL_INFRA_APP_INSTALLATION_ID` | the GitHub App's ID and installation ID   |
   | Secret   | `_MANUAL_INFRA_APP_PRIVATE_KEY`                             | the App's private key: the PEM's contents |
   | Variable | `CLOUDFLARE_ACCOUNT_ID`                                     | the Cloudflare account ID                 |

**Every secret set by hand starts with `_MANUAL_`.** Every other secret, such as
`CLOUDFLARE_API_TOKEN`, is written by OpenTofu and never edited by hand.

To run a plan locally, export `CLOUDFLARE_API_TOKEN` (the bootstrap token),
`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
`AWS_ENDPOINT_URL_S3=https://<account_id>.r2.cloudflarestorage.com`, `TF_VAR_account_id`, and
`TF_VAR_github_app_id`, `TF_VAR_github_app_installation_id` and `TF_VAR_github_app_private_key`.

## Tokens

- The deploy token (`github.com/nolanwelch/timewalk deploy`) is a `cloudflare_account_token` with
  what `wrangler deploy` and `wrangler preview` need: Workers Scripts, Workers KV Storage, Account
  Settings Read, and Workers Routes on `nwe.dev` for the custom domain. Permission groups are
  looked up by name.
- A `github_actions_secret` writes it into the repo's `CLOUDFLARE_API_TOKEN` on every apply that
  creates or replaces it.
- Changing its permissions replaces it. Rotate it with `tofu apply -replace=cloudflare_account_token.deploy`.
- Token values are in state: anyone who can read `timewalk-tofu-state` can read every token, so
  keep access to the bucket as narrow as the bootstrap token's.

## Deploys

The `infra` job in the [Deploy workflow](../.github/workflows/deploy.yml):

- **Pull requests:** lint and validate, then `mise run plan`. Plan output is in the job log.
- **Push to `main`:** lint and validate, then `mise run apply`. The Worker deploy waits for it,
  so the token and LISTS exist before the deploy that uses them. Applies never run concurrently.

## LISTS

The shared-decklist namespace existed before this stack, and `wrangler.jsonc` pins its id. The
first apply imports it (the `import` block in `stacks/site/main.tf`); after that the block is a
no-op and can be deleted. It has `prevent_destroy`, so a change that would delete it fails the
apply instead.
