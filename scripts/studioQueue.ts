// Re-queue the studio send slots for approved drafts (see
// src/lib/drafting/studioSlots.ts). The server drafter does this after each
// pass; run it by hand after drafting outside it.
//
//   npx tsx --env-file=.env.local scripts/studioQueue.ts [.draft-replies.json ...]
import { createClient } from "@supabase/supabase-js";
import { existsSync, readFileSync } from "fs";
import { requeueStudioSlots } from "../src/lib/drafting/studioSlots";

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const extra: string[] = [];
for (const f of process.argv.slice(2)) if (existsSync(f)) for (const o of JSON.parse(readFileSync(f, "utf8"))) if (o.draftId) extra.push(o.draftId);
requeueStudioSlots(supabase, extra)
  .then((r) => console.log(`${r.tracked} drafts tracked; ${r.slots} send slots queued`))
  .catch((e) => { console.error(e); process.exit(1); });
