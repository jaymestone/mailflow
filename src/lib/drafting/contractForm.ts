// Fills "[FORM LINK]" in acceptance drafts with a real Contract Engine venue
// form. The drafter writes the placeholder; this pulls the agreed terms out of
// the thread, creates the agreement (POST /api/new-agreement on Contract
// Engine) and links it. One agreement per conversation + artist + date, kept
// in app_settings contract_forms so a redraft reuses the same link instead of
// creating a duplicate. Before Dec 14 2026 every acceptance shipped with the
// placeholder and Jayme had to make the form by hand.
import type { SupabaseClient } from "@supabase/supabase-js";

export const FORMS_KEY = "contract_forms";
export const PLACEHOLDER = /\[FORM LINK\]/i;

export type Terms = { artist: string; venue: string; showDate: string; guarantee: number | null; contactName: string | null };

/** Replace the placeholder with a markdown link (the drafter's link format). */
export function linkForm(body: string, url: string): string {
  return body
    .replace(/this form\s*\[FORM LINK\]/gi, `[this form](${url})`)
    .replace(/\[FORM LINK\]/gi, `[this form](${url})`);
}

/** Pull the agreed terms out of the model's JSON answer; null when anything essential is missing. */
export function parseTerms(text: string, roster: string[]): Terms | null {
  const j = text.match(/\{[\s\S]*\}/);
  if (!j) return null;
  let o: any;
  try { o = JSON.parse(j[0]); } catch { return null; }
  const artist = roster.find((r) => r.toLowerCase() === String(o.artist ?? "").trim().toLowerCase());
  const showDate = String(o.showDate ?? "");
  if (!artist || !/^\d{4}-\d{2}-\d{2}$/.test(showDate) || !String(o.venue ?? "").trim()) return null;
  const g = Number(String(o.guarantee ?? "").replace(/[$,\s]/g, ""));
  return { artist, venue: String(o.venue).trim(), showDate, guarantee: Number.isFinite(g) && g > 0 ? g : null, contactName: o.contactName ? String(o.contactName).trim() : null };
}

/** Create (or reuse) the agreement and return its venue-form URL. Throws with a short reason on failure. */
export async function formUrlFor(supabase: SupabaseClient, convId: string, terms: Terms, _venueEmail: string): Promise<string> {
  const base = process.env.CONTRACT_ENGINE_URL?.replace(/\/$/, "");
  const user = process.env.CONTRACT_ENGINE_USER, pass = process.env.CONTRACT_ENGINE_PASSWORD;
  if (!base || !user || !pass) throw new Error("Contract Engine not configured");
  const key = `${convId}|${terms.artist}|${terms.showDate}`;
  const { data } = await supabase.from("app_settings").select("value").eq("key", FORMS_KEY).maybeSingle();
  const forms = (data?.value as Record<string, { url: string; at: string }> | null) ?? {};
  if (forms[key]) return forms[key].url;
  const res = await fetch(`${base}/api/new-agreement`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` },
    // No venueEmail: Contract Engine starts form reminders from the day an
    // agreement with one is created, whether or not the draft ever went out.
    // San Jose Jazz got reminders for a Mar 28 acceptance Jayme never sent and
    // filled out the form for a date he'd only asked them to hold (Dec 2026).
    body: JSON.stringify({ artistName: terms.artist, venueName: terms.venue, showDate: terms.showDate, guarantee: terms.guarantee ?? undefined, venueContactName: terms.contactName ?? undefined }),
  });
  if (!res.ok) throw new Error(`Contract Engine ${res.status}`);
  const { venueUrl } = (await res.json()) as { venueUrl: string };
  forms[key] = { url: venueUrl, at: new Date().toISOString() };
  await supabase.from("app_settings").upsert({ key: FORMS_KEY, value: forms }, { onConflict: "key" });
  return venueUrl;
}
