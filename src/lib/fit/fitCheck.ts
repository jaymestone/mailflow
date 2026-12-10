// The fit check: no campaign email naming an artist goes out until that
// artist has been judged a fit for that venue, on genre, region and fee
// scale (docs/artist-fit.md). Open dates or a curious click are never enough.
//
// Why: automatic pairings sent Summer Camargo (NYC jazz trumpet) to Eddie's
// Attic, a low-fee Southern folk room, and to the Hornby Festival, a small
// multi-arts festival on a BC island (Jayme, Dec 10 2026: "a total
// mismatch"). Each campaign script had its own genre screen and each missed
// something, so the check now sits in the send engine, where every campaign
// passes — whoever built it and however it chose the artists.
//
// Flow:
// 1. The send tick finds the artists an email names (artistsIn). Any pairing
//    without a verdict becomes a "pending" artist_fit row and the email waits.
// 2. The fit tick (riding on the 5-minute reply tick) judges pending rows
//    with Claude against docs/artist-fit.md.
// 3. "fit" sends on the next send tick. "no" and "unsure" pause the member
//    and list it in the morning briefing. Jayme can approve a held pairing
//    (verdict "approved"), which re-activates it (scripts/fitReview.mts).
import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { BRIEFING_REMINDERS_KEY, denverDate, type BriefingReminder } from "@/lib/research/harvestReferrals";

export const FIT_TABLE = "artist_fit";
export type Verdict = "pending" | "fit" | "no" | "unsure" | "approved" | "rejected";
export type FitRow = { contact_id: string; artist: string; verdict: Verdict; reason?: string | null; campaign_member_id?: string | null; checked_at?: string | null };
export const SENDABLE: Verdict[] = ["fit", "approved"];
const MODEL = "claude-opus-5-5";
const BATCH = 16; // contacts judged per tick
const CALL_TIMEOUT_MS = 60_000;
const REVIEW_REMINDER_ID = "fit-review";

/** What the send tick should do with an email naming these artists. */
export function gateDecision(artists: string[], verdicts: Map<string, Verdict>): { send: true } | { send: false; missing: string[]; held: string[] } {
  const missing = artists.filter((a) => !verdicts.has(a));
  const held = artists.filter((a) => verdicts.has(a) && !SENDABLE.includes(verdicts.get(a)!));
  return missing.length || held.length ? { send: false, missing, held } : { send: true };
}

/** artist_fit rows for these contacts, as contactId → (artist → verdict). */
export async function loadVerdicts(supabase: SupabaseClient, contactIds: string[]): Promise<Map<string, Map<string, Verdict>>> {
  const out = new Map<string, Map<string, Verdict>>();
  for (let i = 0; i < contactIds.length; i += 200) {
    const { data, error } = await supabase.from(FIT_TABLE).select("contact_id,artist,verdict").in("contact_id", contactIds.slice(i, i + 200));
    if (error) throw new Error(`artist_fit: ${error.message}`);
    for (const r of (data ?? []) as FitRow[]) {
      if (!out.has(r.contact_id)) out.set(r.contact_id, new Map());
      out.get(r.contact_id)!.set(r.artist, r.verdict);
    }
  }
  return out;
}

/** Queue pairings for judging. Existing verdicts are left alone. */
export async function queueForCheck(supabase: SupabaseClient, contactId: string, artists: string[], campaignMemberId: string) {
  if (!artists.length) return;
  const { error } = await supabase.from(FIT_TABLE).upsert(
    artists.map((artist) => ({ contact_id: contactId, artist, verdict: "pending", campaign_member_id: campaignMemberId })),
    { onConflict: "contact_id,artist", ignoreDuplicates: true },
  );
  if (error) throw new Error(`artist_fit: ${error.message}`);
}

let fitDoc: string | null = null;
function artistFitDoc(): string {
  if (fitDoc === null) {
    const p = join(process.cwd(), "docs", "artist-fit.md");
    if (!existsSync(p)) throw new Error("docs/artist-fit.md missing"); // never judge blind
    fitDoc = readFileSync(p, "utf8");
  }
  return fitDoc;
}

type Venue = { venue?: string | null; venue_type?: string | null; city?: string | null; state?: string | null; country?: string | null; capacity?: number | null; website?: string | null; notes?: string | null; email?: string | null };

/** Claude's verdict on each artist for one venue. */
export async function judgeFit(anthropic: Anthropic, v: Venue, artists: string[]): Promise<{ artist: string; verdict: "fit" | "no" | "unsure"; reason: string }[]> {
  const venue = [
    `Venue: ${v.venue || "(unknown)"}`,
    v.venue_type && `Type: ${v.venue_type}`,
    `Location: ${[v.city, v.state, v.country].filter(Boolean).join(", ") || "(unknown)"}`,
    v.capacity && `Capacity: ${v.capacity}`,
    v.website && `Website: ${v.website}`,
    v.email && `Booking email domain: ${v.email.split("@")[1]}`,
    v.notes && `Notes: ${String(v.notes).slice(0, 600)}`,
  ].filter(Boolean).join("\n");
  const res = await anthropic.messages.create(
    {
      model: MODEL, max_tokens: 3000, thinking: { type: "adaptive" },
      system: [{ type: "text", text: `You screen booking pitches for Jayme Stone's agency before they are sent. Judge whether each artist is a real fit for the venue, using what you know about the venue plus the guide below. A pitch that doesn't fit wastes the booker's time and Jayme's credibility, so be strict: answer "fit" only when genre, region/routing and fee scale all make sense, "no" when any clearly doesn't, and "unsure" when you can't tell what the venue programs or whether it can pay.\n\n${artistFitDoc()}`, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: `${venue}\n\nArtists to judge: ${artists.join("; ")}\n\nAnswer with only a JSON array, one object per artist: [{"artist": "<name exactly as given>", "verdict": "fit" | "no" | "unsure", "reason": "<one short sentence naming the venue's genre/scale and why>"}]` }],
    },
    { timeout: CALL_TIMEOUT_MS, maxRetries: 0 },
  );
  const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
  const json = text.slice(text.indexOf("["), text.lastIndexOf("]") + 1);
  const parsed = JSON.parse(json) as { artist: string; verdict: string; reason: string }[];
  return artists.map((a) => {
    const r = parsed.find((p) => p.artist?.toLowerCase() === a.toLowerCase());
    const verdict = r && ["fit", "no", "unsure"].includes(r.verdict) ? (r.verdict as "fit" | "no" | "unsure") : "unsure";
    return { artist: a, verdict, reason: r?.reason || "no verdict returned" };
  });
}

/** Judge pending pairings; pause and list the ones that don't fit. */
export async function runFitTick(supabase: SupabaseClient, opts: { anthropic?: Anthropic; budgetMs?: number } = {}): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  const budget = opts.budgetMs ?? 120_000;
  const { data: pending, error } = await supabase.from(FIT_TABLE).select("contact_id,artist,campaign_member_id").eq("verdict", "pending").order("created_at").limit(BATCH * 4);
  if (error) throw new Error(`artist_fit: ${error.message}`);
  if (!pending?.length) return { status: "idle" };
  const byContact = new Map<string, FitRow[]>();
  for (const r of pending as FitRow[]) if (byContact.size < BATCH || byContact.has(r.contact_id)) byContact.set(r.contact_id, [...(byContact.get(r.contact_id) || []), r]);
  const ids = [...byContact.keys()];
  const { data: contacts } = await supabase.from("contacts").select("id,venue,venue_type,city,state,country,capacity,website,notes,email").in("id", ids);
  const contactById = new Map((contacts ?? []).map((c: Venue & { id: string }) => [c.id, c]));
  const anthropic = opts.anthropic ?? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const counts = { fit: 0, no: 0, unsure: 0, errors: 0, paused: 0 };
  let changed = false;
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < ids.length && Date.now() - t0 < budget) {
      const contactId = ids[i++];
      const rows = byContact.get(contactId)!;
      const c = contactById.get(contactId);
      if (!c) { await supabase.from(FIT_TABLE).delete().eq("contact_id", contactId).eq("verdict", "pending"); continue; }
      try {
        const verdicts = await judgeFit(anthropic, c, rows.map((r) => r.artist));
        const now = new Date().toISOString();
        for (const v of verdicts) {
          counts[v.verdict]++;
          await supabase.from(FIT_TABLE).update({ verdict: v.verdict, reason: v.reason, checked_at: now }).eq("contact_id", contactId).eq("artist", v.artist).eq("verdict", "pending");
        }
        if (verdicts.some((v) => v.verdict !== "fit")) {
          changed = true;
          for (const mid of new Set(rows.map((r) => r.campaign_member_id).filter(Boolean))) {
            const { data: upd } = await supabase.from("campaign_members").update({ member_status: "paused" }).eq("id", mid!).eq("member_status", "active").select("id");
            counts.paused += upd?.length ?? 0;
          }
        }
      } catch {
        counts.errors++; // stays pending; retried next tick
      }
    }
  }));
  if (changed) await refreshReviewReminder(supabase);
  return { status: "checked", contacts: ids.length, ...counts, ms: Date.now() - t0 };
}

/** One morning-briefing item listing the pairings the fit check is holding. */
export async function refreshReviewReminder(supabase: SupabaseClient) {
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const { data: held } = await supabase.from(FIT_TABLE).select("contact_id,artist,verdict,reason,contacts(venue,city,state)").in("verdict", ["no", "unsure"]).gte("checked_at", since).order("checked_at", { ascending: false }).limit(200);
  const rows = (held ?? []) as unknown as (FitRow & { contacts: { venue?: string; city?: string; state?: string } | null })[];
  const line = (r: (typeof rows)[number]) => `${r.artist} → ${r.contacts?.venue || "?"}${r.contacts?.state ? ` (${[r.contacts.city, r.contacts.state].filter(Boolean).join(", ")})` : ""}: ${r.reason}`;
  const unsure = rows.filter((r) => r.verdict === "unsure");
  const no = rows.filter((r) => r.verdict === "no");
  const { data: setting } = await supabase.from("app_settings").select("value").eq("key", BRIEFING_REMINDERS_KEY).maybeSingle();
  let list = (((setting as { value?: unknown } | null)?.value ?? []) as BriefingReminder[]).filter((r) => r.id !== REVIEW_REMINDER_ID);
  if (rows.length) {
    const today = denverDate();
    list = [...list, {
      id: REVIEW_REMINDER_ID, from: today, until: denverDate(new Date(Date.now() + 3 * 864e5)),
      title: `Fit check held ${rows.length} pitch${rows.length === 1 ? "" : "es"}${unsure.length ? ` (${unsure.length} need your call)` : ""}`,
      note: [
        unsure.length ? `Need your call. Tell Claude "approve" or "drop" for each:\n${unsure.slice(0, 25).map(line).join("\n")}` : "",
        no.length ? `Stopped as mismatches (say if any should go anyway):\n${no.slice(0, 25).map(line).join("\n")}` : "",
      ].filter(Boolean).join("\n\n"),
    }];
  }
  await supabase.from("app_settings").upsert({ key: BRIEFING_REMINDERS_KEY, value: list }, { onConflict: "key" });
}
