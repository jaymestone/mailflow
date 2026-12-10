// Send slots for approved drafts: every draft Claude wrote with the approval
// line goes out at the next slot (11am, 2pm, 5pm Eastern, weekdays) after
// Jayme deletes that line. Re-run after each drafting pass; it's idempotent.
// (Started as scripts/studioQueue.ts for the Oct 19–22 2026 studio days.)
//
// Collects draft ids from every earlier approval-gated send action plus every
// stone@ draft carrying the line, drops ids no longer in Drafts, then replaces
// the still-pending "Studio send" actions with one per slot over the next 8
// days, each holding the full set. A sent draft is a 404 ("gone") and one
// still carrying the line is left alone, so repeating ids across slots is safe.
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "crypto";
import { SCHEDULED_ACTIONS_KEY, type ScheduledAction } from "@/lib/scheduled/actions";
import { getAccessToken } from "@/lib/gmail/client";

const PREFIX = "DELETE THIS LINE TO APPROVE";
const LABEL = "Studio send";
// Drafts Jayme approved that must not go out as they stand (left in Drafts,
// just never queued). Reasons per id are in git history of
// scripts/studioQueue.ts. More can be added without a deploy in app_settings
// key "studio_hold" (a JSON array of draft ids).
// r-354559288257767374: Agoura, approved Nov 30 but the slots had run out; ask Jayme (Dec 10).
export const HOLD = new Set<string>(["r-354559288257767374", "r6328787296959607858", "r-6195247996152572181", "r1851312371149441737", "r5196637190981250465", "r-4258291861706802911", "r565363989798817417", "r5784438804164733191", "r4572213921624256945", "r744112268183237632", "r8166025192910134675", "r-4397569944107040575", "r3791544190220597490", "r-2562801165952940297", "r-5051901187876797546", "r-8642658863020843431", "r8428749754916689762"]);
export const STUDIO_HOLD_KEY = "studio_hold";

/** New York's hours behind UTC on that date (4 in EDT, 5 in EST). */
function nyOffset(d: Date): number {
  const ny = new Date(d.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const utc = new Date(d.toLocaleString("en-US", { timeZone: "UTC" }));
  return Math.round((utc.getTime() - ny.getTime()) / 36e5);
}

/** 11am, 2pm and 5pm Eastern on weekdays, from today through 8 days out. */
export function studioSlots(now = new Date()): string[] {
  const out: string[] = [];
  const today = new Date(now.toISOString().slice(0, 10) + "T12:00:00Z");
  for (let k = 0; k <= 8; k++) {
    const d = new Date(today.getTime() + k * 864e5);
    const dow = d.getUTCDay(); if (dow === 0 || dow === 6) continue;
    const off = nyOffset(d);
    for (const h of [11, 14, 17]) out.push(`${d.toISOString().slice(0, 10)}T${String(h + off).padStart(2, "0")}:00:00Z`);
  }
  return out;
}

export async function requeueStudioSlots(supabase: SupabaseClient, extraDraftIds: string[] = []): Promise<{ tracked: number; slots: number }> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", SCHEDULED_ACTIONS_KEY).maybeSingle();
  let actions: ScheduledAction[] = Array.isArray(data?.value) ? (data!.value as ScheduledAction[]) : [];
  const ids = new Set<string>(extraDraftIds);
  for (const a of actions) if (a.type === "send_gmail_drafts" && a.params.account === "stone@jaymestone.com" && a.params.requireRemoved?.includes(PREFIX)) a.params.draftIds.forEach((x) => ids.add(x));
  const { data: acct } = await supabase.from("connected_accounts").select("id").eq("email_address", "stone@jaymestone.com").single();
  const tok = await getAccessToken(supabase, acct!.id);
  const g = async (p: string) => {
    for (let k = 0; k < 6; k++) {
      const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${p}`, { headers: { Authorization: `Bearer ${tok}` } });
      if (r.ok) return r.json();
      await new Promise((x) => setTimeout(x, 3000 * (k + 1)));
    }
    throw new Error(`Gmail ${p.slice(0, 40)} failed`); // never prune against a failed listing
  };
  // Every stone@ draft carrying the approval line: only Claude's drafts have it.
  const list = await g("drafts?maxResults=500&q=" + encodeURIComponent(`"${PREFIX}"`));
  for (const d of list?.drafts || []) ids.add(d.id);
  // Drop ids no longer in Drafts (sent or removed) so each slot only reads live ones.
  const live = new Set<string>(); let pt = "";
  do { const r = await g(`drafts?maxResults=500${pt ? `&pageToken=${pt}` : ""}`); for (const d of r?.drafts || []) live.add(d.id); pt = r?.nextPageToken || ""; } while (pt);
  for (const id of [...ids]) if (!live.has(id)) ids.delete(id);
  const extraHold = (await supabase.from("app_settings").select("value").eq("key", STUDIO_HOLD_KEY).maybeSingle()).data?.value;
  for (const id of [...HOLD, ...(Array.isArray(extraHold) ? extraHold : [])]) ids.delete(String(id));
  const now = Date.now();
  const future = studioSlots().filter((s) => Date.parse(s) > now);
  actions = actions.filter((a) => !(a.label.startsWith(LABEL) && a.status === "pending"));
  for (const runAt of future)
    actions.push({ id: randomUUID(), label: `${LABEL} ${runAt.slice(5, 16)}Z — approved drafts (${ids.size} tracked)`, runAt, status: "pending", createdAt: new Date().toISOString(), type: "send_gmail_drafts", params: { account: "stone@jaymestone.com", draftIds: [...ids], requireRemoved: PREFIX } });
  const { error } = await supabase.from("app_settings").upsert({ key: SCHEDULED_ACTIONS_KEY, value: actions }, { onConflict: "key" });
  if (error) throw new Error(`scheduled_actions: ${error.message}`);
  return { tracked: ids.size, slots: future.length };
}
