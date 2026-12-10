#!/bin/bash
# Backup for the server drafter (launchd: com.jaymestone.mailflow-drafter,
# 8:47 and 15:47). Mailflow's server normally does this (src/lib/drafting/
# drafterTick.ts); this only runs when the server's drafter heartbeat is
# missing or stale. Nothing sends without Jayme's approval.
export PATH=/opt/homebrew/bin:/usr/bin:/bin
cd /Users/jaymestone/mailflow || exit 1
echo "=== $(date) ==="
if npx tsx --env-file=.env.local scripts/serverDrafterAlive.mts; then exit 0; fi
WHEN="SENDS 11AM, 2PM OR 5PM"
# Replies to recent venue mail; Monday mornings look back 30 days.
if [ "$(date +%u)" = "1" ] && [ "$(date +%H)" -lt 12 ]; then DAYS=30; else DAYS=3; fi
npx tsx --env-file=.env.local scripts/draftReplies.ts --days $DAYS --slow --when "$WHEN"
# Check-ins where Jayme wrote last 12+ days ago (mornings only).
if [ "$(date +%H)" -lt 12 ]; then
  npx tsx --env-file=.env.local scripts/draftReplies.ts --followups --days 12 --slow --when "$WHEN"
fi
npx tsx --env-file=.env.local scripts/studioQueue.ts
