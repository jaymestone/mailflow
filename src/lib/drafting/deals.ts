// Deals Jayme says yes, no or hold to (Jayme, Dec 17 2026): "the drafter
// doesn't set up a Contract Engine form unless I ask it to, or say that we're
// a yes to moving forward on a certain date… present me with a list of deals
// to say yes or no to, or to hold". Before this the drafter wrote acceptances
// whenever an offer looked like it met his ask, and created the Contract
// Engine form to link in them; San Jose Jazz got that form's reminders for a
// date he had only asked them to hold.
//
// The drafter now answers DECIDE for an offer that's ready for a yes. The
// deal lands here and on the "Deals to decide" tab in [MASTER] Tour Dates
// (written by the workbook tick). Jayme picks Yes / No / Hold there; the
// tick records it and queues the thread for the next drafter run, which
// drafts the acceptance (with the form), a pass, or a request to hold.
import type { SupabaseClient } from "@supabase/supabase-js";

export const DEALS_KEY = "deal_decisions";
export const DECISIONS = ["Yes", "No", "Hold"] as const;
export type Decision = (typeof DECISIONS)[number];
export type Deal = {
  convId: string;
  threadId: string;
  venue: string;
  artist: string;
  date: string; // as the drafter wrote it, e.g. "2027-03-28" or "Mar 28"
  terms: string;
  link: string;
  queuedAt: string;
  decision?: Decision;
  decidedAt?: string;
  draftedAt?: string;
};
export type Deals = Record<string, Deal>; // by conversation id

export async function loadDeals(supabase: SupabaseClient): Promise<Deals> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", DEALS_KEY).maybeSingle();
  return (data?.value as Deals | null) ?? {};
}

/** Read-modify-write one deal (the drafter runs two threads at once). */
export async function updateDeal(supabase: SupabaseClient, convId: string, patch: (d: Deal | undefined) => Deal | undefined): Promise<void> {
  const all = await loadDeals(supabase);
  const next = patch(all[convId]);
  if (next) all[convId] = next;
  else delete all[convId];
  await supabase.from("app_settings").upsert({ key: DEALS_KEY, value: all }, { onConflict: "key" });
}

/** "DECIDE: Summer Camargo · 2027-03-28 · $1000 + hotel, 90 min" */
export function parseDecide(body: string): { artist: string; date: string; terms: string } | null {
  const m = body.trim().match(/^DECIDE:\s*(.+)$/im);
  if (!m) return null;
  const [artist = "", date = "", ...rest] = m[1].split(/\s*·\s*/);
  return { artist: artist.trim(), date: date.trim(), terms: rest.join(" · ").trim() };
}

/** What the drafter is told about Jayme's call on this thread. */
export function decisionPrompt(d: Deal | undefined): string {
  if (!d?.decision) return "";
  const deal = `${d.artist} at ${d.venue}, ${d.date}${d.terms ? ` (${d.terms})` : ""}`;
  if (d.decision === "Yes") return `\n\nJAYME'S DECISION: YES to ${deal}. Draft the acceptance: restate the terms, and write exactly "Please fill out this form [FORM LINK]" (the link is filled in automatically) and that his assistant Anya will send an agreement.`;
  if (d.decision === "No") return `\n\nJAYME'S DECISION: NO to ${deal}. Draft a short, warm reply passing on it this time, leaving the door open. No reasons beyond what the thread already says.`;
  return `\n\nJAYME'S DECISION: HOLD on ${deal}. Draft a short reply asking them to hold the date a little longer while he confirms the rest of the routing. Don't accept, don't ask for anything else.`;
}

/** Rows for the "Deals to decide" tab: undecided first, then the last two weeks' decisions. */
export function dealRows(deals: Deals, now = Date.now()): Deal[] {
  const recent = (d: Deal) => !d.decidedAt || now - Date.parse(d.decidedAt) < 14 * 864e5;
  return Object.values(deals).filter(recent).sort((a, b) => Number(!!a.decision) - Number(!!b.decision) || a.queuedAt.localeCompare(b.queuedAt));
}
