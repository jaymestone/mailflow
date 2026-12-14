// Put the drafts that matter most at the top of stone@'s Drafts folder.
//
// Jayme, Dec 14 2026: "I have more email than I have time to answer... Could
// you try and have the drafts in order of importance, so if I don't get
// through them all in the day, I'm addressing the most important ones?"
//
// Gmail lists drafts newest-saved first, so after each drafter run we rank
// every draft still waiting for his approval and re-save them least
// important first. Content is untouched; only the save order changes.
//
// Only drafts that still carry the approval line are touched (approved ones
// are waiting for a studio slot), and never one saved in the last 20 minutes,
// in case Jayme is editing it.
import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAccessToken } from "@/lib/gmail/client";

const ACCOUNT = "stone@jaymestone.com";
const MODEL = "claude-sonnet-5-5";
const RECENT_EDIT_MS = 20 * 60_000;
const APPROVE = /DELETE THIS LINE TO APPROVE/;
export const DRAFT_RANK_KEY = "draft_rank";

export const STALE_SWEEP_KEY = "draft_stale_sweeps";
/** app_settings: stone@ thread ids the drafter should redraft on its next reply pass. */
export const REDRAFT_KEY = "drafter_redraft";

/**
 * When each draft was first written. Gmail's own save time moves whenever a
 * draft is re-saved (rankDrafts does that on purpose), so keep the earliest
 * time we know: the drafter's own record (draft_originals), the first time
 * rankDrafts saw it, or the save time.
 */
async function firstWritten(supabase: SupabaseClient): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  const take = (id: string, t: number) => { if (id && Number.isFinite(t) && (!m.has(id) || t < m.get(id)!)) m.set(id, t); };
  const { data: o } = await supabase.from("app_settings").select("value").eq("key", "draft_originals").maybeSingle();
  for (const x of ((o?.value as { draft_id: string; created_at: string }[] | null) ?? [])) take(x.draft_id, Date.parse(x.created_at));
  const { data: r } = await supabase.from("app_settings").select("value").eq("key", DRAFT_RANK_KEY).maybeSingle();
  for (const [id, t] of Object.entries(((r?.value as { firstSeen?: Record<string, number> } | null)?.firstSeen) ?? {})) take(id, t);
  return m;
}

export type RankedDraft = { draftId: string; tier: number; why: string; venue: string };

const RUBRIC = `You rank email drafts for Jayme Stone, a music booking agent with more email than time. He works top-down and may not finish, so the drafts that move money and real gigs forward must come first.

Tiers (1 = most important):
1. Closes or protects a booking now: accepting or confirming an offer, sending the contract form, answering a venue that has made an offer or confirmed a show, a hold or offer that could lapse, logistics for a confirmed show.
2. Numbers or dates actively on the table: countering, picking between dates, responding to a budget, asking a venue to hold dates.
3. An interested venue asked a real question or wants something (materials, dates, fee range) but nothing is on the table yet.
4. Follow-ups on live conversations that mention specific dates or artists.
5. Generic check-ins, thank-yous, acknowledgments and anything low-stakes.
Within a tier, put bigger fees, bigger or more prestigious venues and sooner shows first.

Return ONLY a JSON array in the order he should handle them, most important first: [{"draftId": "...", "tier": 1-5, "why": "<=8 words"}]. Include every draft exactly once.`;

const dec = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[] };
const textOf = (p: Part): string => { if (p.mimeType === "text/plain" && p.body?.data) return dec(p.body.data); for (const c of p.parts || []) { const r = textOf(c); if (r) return r; } return ""; };

async function gmail(token: string, path: string, init: RequestInit = {}): Promise<any> {
  for (let a = 0; a < 8; a++) {
    const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) } });
    if (r.ok) return r.status === 204 ? null : r.json();
    if (r.status === 404) return null;
    if (r.status !== 429 && r.status !== 403 && r.status < 500) throw new Error(`gmail ${path}: ${r.status} ${(await r.text()).slice(0, 150)}`);
    await new Promise((z) => setTimeout(z, 3000 * (a + 1)));
  }
  throw new Error(`gmail ${path}: gave up after retries`);
}

/** Rank the waiting drafts and re-save them so the most important is on top. */
export async function rankDrafts(supabase: SupabaseClient, opts: { anthropic?: Anthropic; dryRun?: boolean; now?: number } = {}): Promise<{ ranked: number; resaved: number; skippedRecent: number; stale: { draftId: string; threadId: string; subject: string; to: string; newer: string }[]; order: RankedDraft[] }> {
  const now = opts.now ?? Date.now();
  const { data: acct } = await supabase.from("connected_accounts").select("id").eq("email_address", ACCOUNT).single();
  if (!acct) throw new Error(`${ACCOUNT} not connected`);
  const token = await getAccessToken(supabase, acct.id);

  const ids: string[] = [];
  let pt = "";
  do {
    const r = await gmail(token, `drafts?maxResults=500${pt ? `&pageToken=${pt}` : ""}`);
    for (const d of r?.drafts || []) ids.push(d.id);
    pt = r?.nextPageToken || "";
  } while (pt);

  type D = { id: string; threadId: string; to: string; subject: string; body: string; saved: number };
  const drafts: D[] = [];
  let skippedRecent = 0;
  // Message ids rankDrafts itself last saved, so its own re-save isn't
  // mistaken for Jayme editing the draft.
  const { data: rk } = await supabase.from("app_settings").select("value").eq("key", DRAFT_RANK_KEY).maybeSingle();
  const ourSave: Record<string, string> = ((rk?.value as { ourSave?: Record<string, string> } | null)?.ourSave) ?? {};
  for (const id of ids) {
    const d = await gmail(token, `drafts/${id}?format=full`);
    if (!d?.message) continue;
    const text = textOf(d.message.payload).replace(/\r/g, "");
    if (!APPROVE.test(text)) continue; // approved: waiting for a studio slot
    const saved = Number(d.message.internalDate);
    if (now - saved < RECENT_EDIT_MS && ourSave[id] !== d.message.id) { skippedRecent++; continue; }
    const hd = (n: string) => d.message.payload.headers.find((h: { name: string }) => h.name.toLowerCase() === n)?.value || "";
    const body = text.split(/\n(On .{5,200}wrote:|>)/)[0].replace(/^.*DELETE THIS LINE TO APPROVE.*\n/m, "").split(/\nKindly,\s*\n/)[0].trim();
    drafts.push({ id, threadId: d.message.threadId, to: hd("to"), subject: hd("subject"), body: body.slice(0, 900), saved });
  }
  // Stale drafts: the thread moved on after the draft was written (the venue
  // wrote again, or Jayme answered it himself). The drafter skips any thread
  // that has a draft, so a stale one would sit there forever and block a
  // fresh reply (Albino Skunk, Dec 14 2026: Zig withdrew and Jayme had
  // already passed, but the Dec 10 "accept $5500" draft stayed on top).
  // Delete it so the next drafter pass reads the thread again.
  const first = await firstWritten(supabase);
  const stale: { draftId: string; threadId: string; subject: string; to: string; newer: string }[] = [];
  for (const d of [...drafts]) {
    const written = Math.min(first.get(d.id) ?? d.saved, d.saved);
    const t = await gmail(token, `threads/${d.threadId}?format=metadata&metadataHeaders=From`);
    const newer = (t?.messages || []).filter((m: any) => !(m.labelIds || []).includes("DRAFT") && Number(m.internalDate) > written + 60_000);
    if (!newer.length) continue;
    const from = newer.at(-1).payload.headers.find((h: { name: string }) => h.name === "From")?.value ?? "";
    stale.push({ draftId: d.id, threadId: d.threadId, subject: d.subject, to: d.to, newer: `${from} ${new Date(Number(newer.at(-1).internalDate)).toISOString().slice(0, 10)}` });
    drafts.splice(drafts.indexOf(d), 1);
    if (!opts.dryRun) await gmail(token, `drafts/${d.id}`, { method: "DELETE" });
  }
  // Threads where the venue wrote last get redrafted on the next pass,
  // however old the message is (the reply step only looks back 3 days).
  const redraft = stale.filter((x) => !/@jaymestone(agency)?\.com/i.test(x.newer)).map((x) => x.threadId);
  if (redraft.length && !opts.dryRun) {
    const { data: q } = await supabase.from("app_settings").select("value").eq("key", REDRAFT_KEY).maybeSingle();
    await supabase.from("app_settings").upsert({ key: REDRAFT_KEY, value: [...new Set([...((q?.value as string[]) ?? []), ...redraft])] }, { onConflict: "key" });
  }
  if (stale.length && !opts.dryRun) {
    const { data: prev } = await supabase.from("app_settings").select("value").eq("key", STALE_SWEEP_KEY).maybeSingle();
    await supabase.from("app_settings").upsert({ key: STALE_SWEEP_KEY, value: [...((prev?.value as unknown[]) ?? []), { at: new Date(now).toISOString(), stale }].slice(-30) }, { onConflict: "key" });
  }
  if (drafts.length < 2) return { ranked: drafts.length, resaved: 0, skippedRecent, stale, order: [] };

  // What Mailflow knows about each deal.
  const threadIds = drafts.map((d) => d.threadId);
  const { data: convs } = await supabase.from("conversations").select("venue,status,status_override,sheet_interest,fee_amount,sheet_note,sheet_dates,gist,gmail_thread_ids").overlaps("gmail_thread_ids", threadIds);
  const convByThread = new Map<string, any>();
  for (const c of convs ?? []) for (const t of c.gmail_thread_ids ?? []) convByThread.set(t, c);

  const listing = drafts.map((d) => {
    const c = convByThread.get(d.threadId);
    const dates = (c?.sheet_dates ?? []).map((x: any) => `${x.start}${x.end ? `–${x.end}` : ""} ${x.kind}${x.artist ? ` (${x.artist})` : ""}`).join("; ");
    return [`### draftId: ${d.id}`, `To: ${d.to} | Subject: ${d.subject}`,
      c ? `Deal: ${c.venue} | ${c.status_override || c.status} | ${c.sheet_interest ?? ""}${c.fee_amount ? ` | fee $${c.fee_amount}` : ""}${c.sheet_note ? ` | ${c.sheet_note}` : ""}${dates ? ` | dates: ${dates}` : ""}` : "Deal: (no record)",
      c?.gist ? `Summary: ${c.gist}` : "", `Draft:\n${d.body}`].filter(Boolean).join("\n");
  }).join("\n\n");

  const anthropic = opts.anthropic ?? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const res = await anthropic.messages.create({ model: MODEL, max_tokens: 8000, system: RUBRIC, messages: [{ role: "user", content: listing }] }, { timeout: 120_000 });
  const out = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
  const parsed = JSON.parse(out.slice(out.indexOf("["), out.lastIndexOf("]") + 1)) as { draftId: string; tier: number; why: string }[];

  // Keep the model's order; anything it dropped goes to the bottom.
  const byId = new Map(drafts.map((d) => [d.id, d]));
  const seen = new Set<string>();
  const order: RankedDraft[] = [];
  for (const p of parsed) if (byId.has(p.draftId) && !seen.has(p.draftId)) { seen.add(p.draftId); order.push({ draftId: p.draftId, tier: Math.min(5, Math.max(1, Number(p.tier) || 5)), why: String(p.why || "").slice(0, 80), venue: convByThread.get(byId.get(p.draftId)!.threadId)?.venue ?? byId.get(p.draftId)!.subject }); }
  for (const d of drafts) if (!seen.has(d.id)) order.push({ draftId: d.id, tier: 5, why: "unranked", venue: d.subject });

  let resaved = 0;
  const newSave: Record<string, string> = {};
  if (!opts.dryRun) {
    // Least important first, so the most important ends up newest (on top).
    for (const r of [...order].reverse()) {
      const d = byId.get(r.draftId)!;
      const raw = await gmail(token, `drafts/${r.draftId}?format=raw`);
      if (!raw?.message || Number(raw.message.internalDate) !== d.saved) continue; // edited since we read it
      const put = await gmail(token, `drafts/${r.draftId}`, { method: "PUT", body: JSON.stringify({ id: r.draftId, message: { threadId: d.threadId, raw: raw.message.raw } }) });
      if (put?.message?.id) newSave[r.draftId] = put.message.id;
      resaved++;
      await new Promise((z) => setTimeout(z, 1100)); // distinct save times
    }
    const firstSeen: Record<string, number> = {};
    for (const d of drafts) firstSeen[d.id] = Math.min(first.get(d.id) ?? d.saved, d.saved);
    for (const x of stale) delete firstSeen[x.draftId];
    await supabase.from("app_settings").upsert({ key: DRAFT_RANK_KEY, value: { at: new Date(now).toISOString(), order, firstSeen: { ...(((rk?.value as { firstSeen?: Record<string, number> } | null)?.firstSeen) ?? {}), ...firstSeen }, ourSave: newSave } }, { onConflict: "key" });
  }
  return { ranked: order.length, resaved, skippedRecent, stale, order };
}
