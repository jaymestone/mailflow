#!/bin/bash
# Gives Mailflow the Contract Engine dashboard login (for auto-created
# acceptance forms): appends it to .env.local and adds it to Vercel.
set -e
cd "$(dirname "$0")/.."
SRC=~/Projects/contract-engine/.env
U=$(grep '^DASHBOARD_USER=' "$SRC" | cut -d= -f2- | tr -d '"')
P=$(grep '^DASHBOARD_PASSWORD=' "$SRC" | cut -d= -f2- | tr -d '"')
[ -n "$U" ] && [ -n "$P" ] || { echo "Couldn't find DASHBOARD_USER/PASSWORD in $SRC"; exit 1; }
if ! grep -q '^CONTRACT_ENGINE_URL=' .env.local; then
  printf '\nCONTRACT_ENGINE_URL=https://contracts.jaymestone.com\nCONTRACT_ENGINE_USER=%s\nCONTRACT_ENGINE_PASSWORD=%s\n' "$U" "$P" >> .env.local
  echo "Added to .env.local"
fi
printf '%s' "https://contracts.jaymestone.com" | vercel env add CONTRACT_ENGINE_URL production
printf '%s' "$U" | vercel env add CONTRACT_ENGINE_USER production
printf '%s' "$P" | vercel env add CONTRACT_ENGINE_PASSWORD production
echo "Done. Tell Claude, who will push a redeploy."
