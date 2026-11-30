#!/usr/bin/env bash
# KAM TEAM HRIS - web edition, local development server.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f .env ]; then
  echo "No .env file found. Copy .env.example to .env and fill in your Supabase settings." >&2
  exit 1
fi
[ -d node_modules ] || npm install --omit=dev --ignore-scripts
exec node src/server.js
