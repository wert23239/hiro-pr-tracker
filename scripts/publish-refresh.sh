#!/bin/zsh
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

# Use the official GitHub CLI's operator login for the unattended publisher.
# Agent-managed OAuth credentials are a different app and may lack org access.
unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
export GH_CONFIG_DIR="${HIRO_GH_CONFIG_DIR:-/Users/clawman/.config/gh}"

ROOT="/Users/clawman/.openclaw/workspace/hiro-pr-tracker"
cd "$ROOT"

# Publish failures too, so the UI cannot silently pretend stale data is fresh.
trap 'node scripts/sync-state.js failure || true' ZERR
node scripts/sync-state.js begin || echo "Cloud relay unavailable; continuing GitHub refresh"
npm run refresh
node scripts/sync-state.js success || echo "Cloud relay unavailable; continuing encrypted publication"
trap - ZERR

git pull --ff-only origin main

current_hash="$(node - data/prs.json <<'NODE'
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "generatedAt")
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => [key, sortValue(child)])
  );
}

const value = sortValue(JSON.parse(readFileSync(process.argv[2], "utf8")));
process.stdout.write(createHash("sha256").update(JSON.stringify(value)).digest("hex"));
NODE
)"

hash_path="data/prs.hash"
if [[ -f "$hash_path" ]] && [[ "$(cat "$hash_path")" == "$current_hash" ]]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) no PR data changes"
  exit 0
fi

npm run encrypt
printf "%s\n" "$current_hash" > "$hash_path"

git add data/prs.enc.json "$hash_path"
if git diff --cached --quiet; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) no published data changes"
  exit 0
fi

git commit -m "Refresh PR tracker data"
git push origin main
