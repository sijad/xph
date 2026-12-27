#!/usr/bin/env bash
# Release the newest version in CHANGELOG.md, unless it has a tag already.
# With --dry-run, print the version and its notes instead.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(awk '/^## [0-9]+\.[0-9]+\.[0-9]+$/ { print $2; exit }' CHANGELOG.md)
if [ -z "$version" ]; then
  echo 'CHANGELOG.md has no "## x.y.z" heading.' >&2
  exit 1
fi
notes=$(awk -v heading="## $version" '$0 == heading { found = 1; next } found && /^## / { exit } found' CHANGELOG.md)
if [ -z "${notes//[[:space:]]/}" ]; then
  echo "CHANGELOG.md has no notes for $version." >&2
  exit 1
fi

if [ "${1:-}" = --dry-run ]; then
  printf 'v%s\n%s\n' "$version" "$notes"
  exit
fi

existing=$(git ls-remote origin "refs/tags/v$version")
if [ -n "$existing" ]; then
  echo "v$version is already released."
  exit
fi
gh release create "v$version" --target "$(git rev-parse HEAD)" --title "v$version" --notes "$notes"
