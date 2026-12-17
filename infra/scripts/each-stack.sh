#!/usr/bin/env bash
# Run validate, plan or apply against every stack, dependencies first.
#
# plan and apply use the R2 state backend, so they need the credentials listed
# in infra/README.md (GitHub repository secrets in CI).
set -euo pipefail
cd "$(dirname "$0")/.."

command="${1:?usage: each-stack.sh validate|plan|apply}"

for stack in site; do
  dir="stacks/$stack"
  echo "::group::$command $stack"
  case "$command" in
    validate)
      tofu -chdir="$dir" init -backend=false -input=false
      tofu -chdir="$dir" validate
      ;;
    plan)
      tofu -chdir="$dir" init -backend-config=../../backend.r2.hcl -input=false
      tofu -chdir="$dir" plan -lock=false -input=false
      ;;
    apply)
      tofu -chdir="$dir" init -backend-config=../../backend.r2.hcl -input=false
      tofu -chdir="$dir" apply -auto-approve -input=false
      ;;
    *)
      echo "unknown command: $command" >&2
      exit 1
      ;;
  esac
  echo "::endgroup::"
done
