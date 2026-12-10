// Pitches the fit check is holding (src/lib/fit/fitCheck.ts), and Jayme's
// calls on them.
//
//   npx tsx --env-file=.env.local scripts/fitReview.mts                 list held pairings
//   npx tsx --env-file=.env.local scripts/fitReview.mts approve "<venue>" "<artist>"
//   npx tsx --env-file=.env.local scripts/fitReview.mts drop "<venue>" "<artist>"
//
// approve: verdict "approved" and the paused campaign member is re-activated,
//   so it goes on the next send tick.
// drop: verdict "rejected"; the member is removed from that campaign.
import { createClient } from "@supabase/supabase-js";
import { refreshReviewReminder } from "../src/lib/fit/fitCheck";
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const [cmd, venue, artist] = process.argv.slice(2);
if (!cmd) {
  const { data } = await sb.from("artist_fit").select("verdict,artist,reason,checked_at,contacts(venue,city,state,email)").in("verdict", ["no", "unsure", "pending"]).order("verdict").order("checked_at", { ascending: false });
  for (const r of (data ?? []) as any[]) console.log(`${r.verdict.padEnd(7)} ${r.artist} → ${r.contacts?.venue} (${[r.contacts?.city, r.contacts?.state].filter(Boolean).join(", ")}) ${r.contacts?.email}: ${r.reason ?? ""}`);
  process.exit(0);
}
if (!["approve", "drop"].includes(cmd) || !venue || !artist) { console.error("usage: approve|drop <venue> <artist>"); process.exit(1); }
const { data: rows } = await sb.from("artist_fit").select("contact_id,artist,campaign_member_id,contacts!inner(venue,email)").ilike("contacts.venue", `%${venue}%`).ilike("artist", `%${artist}%`);
if (!rows?.length) { console.error("no matching pairing"); process.exit(1); }
for (const r of rows as any[]) {
  await sb.from("artist_fit").update({ verdict: cmd === "approve" ? "approved" : "rejected", checked_at: new Date().toISOString() }).eq("contact_id", r.contact_id).eq("artist", r.artist);
  if (r.campaign_member_id) await sb.from("campaign_members").update({ member_status: cmd === "approve" ? "active" : "removed" }).eq("id", r.campaign_member_id).eq("member_status", "paused");
  console.log(`${cmd === "approve" ? "approved" : "dropped"}: ${r.artist} → ${r.contacts.venue} (${r.contacts.email})`);
}
await refreshReviewReminder(sb);
process.exit(0);
