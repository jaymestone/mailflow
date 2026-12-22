// Tells Contract Engine when Jayme's own email carrying a venue form link has
// gone out. That send is his yes: Contract Engine sends no form reminders and
// allows no approval for an agreement until it is recorded (Jayme, Dec 22
// 2026, after The Lucky Wolf and City Opera House got forms for deals he never
// accepted: "This can never happen again."). Runs on the 15-minute reconcile
// tick; reads stone@'s Sent mail from the last 2 days, so a missed tick heals.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAccessToken } from "@/lib/gmail/client";

const CE = process.env.CONTRACT_ENGINE_URL || "https://contracts.jaymestone.com";
const LINK = /contracts\.jaymestone\.com\/venue\/([A-Za-z0-9_-]{16})/g;
const DONE_KEY = "contract_link_sent_reported";

export async function reportSentFormLinks(supabase: SupabaseClient): Promise<{ scanned: number; reported: string[]; errors: string[] }> {
  const secret = process.env.LINK_SENT_SECRET;
  if (!secret) return { scanned: 0, reported: [], errors: ["LINK_SENT_SECRET not set"] };
  const { data: acct } = await supabase.from("connected_accounts").select("id").eq("email_address", "stone@jaymestone.com").single();
  if (!acct) return { scanned: 0, reported: [], errors: ["stone@ not connected"] };
  const tok = await getAccessToken(supabase, acct.id);
  const g = async (p: string) => {
    const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${p}`, { headers: { Authorization: `Bearer ${tok}` } });
    if (!r.ok) throw new Error(`Gmail ${r.status}`);
    return r.json();
  };
  const { data: doneRow } = await supabase.from("app_settings").select("value").eq("key", DONE_KEY).maybeSingle();
  const done = new Set<string>(Array.isArray(doneRow?.value) ? (doneRow!.value as string[]) : []);
  // Gmail doesn't index link targets, so search by Jayme's wording, then read the bodies.
  const q = 'in:sent newer_than:2d ("this form" OR "the form" OR "booking form" OR "contracts.jaymestone.com")';
  const list = await g(`messages?maxResults=50&q=${encodeURIComponent(q)}`);
  const reported: string[] = [], errors: string[] = [];
  let scanned = 0;
  for (const m of list.messages || []) {
    if (done.has(`msg:${m.id}`)) continue;
    const full = await g(`messages/${m.id}?format=full`);
    scanned++;
    if ((full.labelIds || []).includes("DRAFT")) continue;
    const parts: string[] = [];
    const walk = (p: any) => { if (p?.body?.data && /text\/(plain|html)/.test(p.mimeType)) parts.push(Buffer.from(p.body.data, "base64url").toString("utf8")); (p?.parts || []).forEach(walk); };
    walk(full.payload);
    // Only Jayme's own text, not the quoted history below it.
    const own = parts.map((t) => t.split(/<div class="gmail_quote|\nOn .{5,80} wrote:\n/)[0]).join("\n");
    const sentAt = new Date(Number(full.internalDate)).toISOString();
    let ok = true;
    for (const t of new Set([...own.matchAll(LINK)].map((x) => x[1]))) {
      try {
        const r = await fetch(`${CE}/api/agreement/${t}/link-sent`, { method: "POST", headers: { "Content-Type": "application/json", "X-Link-Secret": secret }, body: JSON.stringify({ sentAt, by: `stone@ message ${m.id}` }) });
        if (r.ok || r.status === 404) reported.push(t); else { ok = false; errors.push(`${t}: ${r.status}`); }
      } catch (e) { ok = false; errors.push(`${t}: ${e instanceof Error ? e.message : e}`); }
    }
    if (ok) done.add(`msg:${m.id}`);
  }
  await supabase.from("app_settings").upsert({ key: DONE_KEY, value: [...done].slice(-2000) });
  return { scanned, reported, errors };
}
