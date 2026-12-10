// Draft replies, in Jayme's voice, to venue replies waiting on him, as Gmail
// drafts in the existing stone@ thread, never sent. The logic lives in
// src/lib/drafting/drafter.ts; Mailflow's server runs it twice a day
// (src/lib/drafting/drafterTick.ts). This is the hand-run version.
//
//   npx tsx --env-file=.env.local scripts/draftReplies.ts --days 7 [--limit N] [--dry] [--slow]
//     [--when "SENDS 11AM, 2PM OR 5PM"] [--followups | --catchup]
//     [--venues "a,b"] [--exclude "Name,Name"]
//
// --followups: threads where Jayme wrote last more than --days ago with no
//   answer; drafts a short check-in instead of a reply.
// --catchup: same selection as --followups, but drafts REPLIES where Gmail
//   shows the venue actually wrote last (Mailflow still has Jayme last).
// Writes results to .draft-replies.json (.draft-followups.json, .draft-catchup.json).
import { createClient } from "@supabase/supabase-js";
import { appendFileSync, writeFileSync } from "fs";
import { loadDrafterContext, selectConversations, draftOne, pool, type DraftMode, type DraftResult } from "../src/lib/drafting/drafter";
export { APPROVE_PREFIX } from "../src/lib/drafting/drafter";

const args = process.argv.slice(2);
const arg = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const days = Number(arg("--days") || 7);
const limit = arg("--limit") ? Number(arg("--limit")) : Infinity;
const mode: DraftMode = args.includes("--catchup") ? "catchup" : args.includes("--followups") ? "followups" : "reply";
const list = (v?: string) => (v || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

(async () => {
  const ctx = await loadDrafterContext(supabase, { when: arg("--when") || "FOR MONDAY", dry: args.includes("--dry") });
  const todo = await selectConversations(supabase, { mode, days, limit, onlyVenues: list(arg("--venues")), exclude: new Set(list(arg("--exclude"))), log: console.log });
  const out: DraftResult[] = [];
  await pool(todo, args.includes("--slow") ? 2 : 6, async (c) => {
    const r = await draftOne(ctx, c, mode, days);
    out.push(r);
    if (r.draftId) {
      // Keep every original so Jayme's edits can be compared against it later.
      appendFileSync(".draft-originals.jsonl", JSON.stringify({ draft_id: r.draftId, thread_id: r.threadId, venue: r.venue, mode, needs_you: r.needsYou ?? null, body: r.body, created_at: r.createdAt }) + "\n");
      console.log(`DRAFT ${r.venue}${r.needsYou ? "  [NEEDS YOU: " + r.needsYou + "]" : ""}`);
    }
  });
  writeFileSync(mode === "catchup" ? ".draft-catchup.json" : mode === "followups" ? ".draft-followups.json" : ".draft-replies.json", JSON.stringify(out, null, 1));
  const made = out.filter((o) => o.draftId);
  console.log(`\n${made.length} drafts, ${made.filter((o) => o.needsYou).length} need a decision, ${out.length - made.length} skipped`);
  for (const o of out.filter((o) => o.skipped)) console.log(`  skipped ${o.venue}: ${o.skipped}`);
})().catch((e) => { console.error(e); process.exit(1); });
