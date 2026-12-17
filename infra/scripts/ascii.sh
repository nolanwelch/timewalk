#!/usr/bin/env bash
# Fail when a git-tracked text file holds a character outside ASCII, unless the
# file is exempt below. Binary files are skipped.
set -euo pipefail
cd "$(dirname "$0")/.."

# What may hold non-ASCII, one grep -E pattern over paths each, with why.
# None yet: add a pattern and a comment here.
exempt=(
)

files=$(git ls-files)
for pattern in ${exempt[@]+"${exempt[@]}"}; do
  files=$(grep -Ev -- "$pattern" <<<"$files" || true)
done

# In the C locale a bracket of raw bytes matches any byte above 0x7F.
high=$(printf '[\200-\377]')
found=$(tr '\n' '\0' <<<"$files" | LC_ALL=C xargs -0 grep -nI -- "$high" || true)
if [ -n "$found" ]; then
  echo "$found" >&2
  echo "Non-ASCII characters above. Use ASCII, or exempt the file in scripts/ascii.sh." >&2
  exit 1
fi
