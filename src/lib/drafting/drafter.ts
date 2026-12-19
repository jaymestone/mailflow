/* eslint-disable @typescript-eslint/no-explicit-any -- Gmail API payloads and loosely typed Supabase rows */
// The reply drafter, shared by scripts/draftReplies.ts (run by hand) and the
// server tick (src/lib/drafting/drafterTick.ts, which runs it twice a day on
// Vercel so it doesn't depend on Jayme's Mac being awake or a Claude session
// being open — the session crons died twice, Nov 2 and Dec 2 2026).
//
// Drafts replies, in Jayme's voice, to venue replies waiting on him, as Gmail
// drafts in the existing stone@ thread. Nothing is sent: each draft opens
// with an approval line, and the studio send slots only send drafts where
// Jayme deleted it (send_gmail_drafts' requireRemoved).
import { PLACEHOLDER, linkForm, parseTerms, formUrlFor } from "./contractForm";
import { decisionPrompt, loadDeals, parseDecide, updateDeal, type Deals } from "./deals";
import { ROSTER } from "./prompt";
import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAccessToken, encodeHeaderWord } from "@/lib/gmail/client";
import { systemPrompt, examplesFor, historyFor, routingFor } from "@/lib/drafting/prompt";
import { loadCalendars, calendarFor, dealFor, type Calendars } from "@/lib/drafting/calendar";

export const APPROVE_PREFIX = "▶ DELETE THIS LINE TO APPROVE";
export const DEFAULT_WHEN = "SENDS 11AM, 2PM OR 5PM";
// A venue that wrote last and then went quiet this long gets a check-in.
export const STALE_DAYS = 12;
const OWN = /@jaymestone(agency)?\.com$|@followupthen\.com$|^noreply@|^no-reply@/i; // Jayme's own addresses + his reminder service
const MODEL = "claude-opus-5-5";

// reply: the venue wrote last, within `days`.
// followups: Jayme wrote last, more than `days` ago, no answer → check-in.
// catchup: same selection as followups, but drafts REPLIES where Gmail shows
//   the venue actually wrote last (Mailflow still has Jayme last).
export type DraftMode = "reply" | "followups" | "catchup";
export type DraftResult = { venue: string; convId?: string; draftId?: string; threadId?: string; needsYou?: string; skipped?: string; body?: string; createdAt?: string; mode?: DraftMode; retry?: boolean };

export type DrafterContext = {
  supabase: SupabaseClient;
  /** Jayme's yes / no / hold calls on deals (deals.ts). */
  deals?: Deals;
  anthropic: Anthropic;
  token: string;
  acctId: string;
  system: string;
  calendars: Calendars;
  routingSnap: any;
  drafted: Set<string>; // stone@ thread ids that already have a draft
  approveLine: string;
  dry?: boolean;
  /** Per-call limit on the Anthropic request (server ticks need one). */
  callTimeoutMs?: number;
};

type Msg = { from: string; to: string; cc: string; date: string; subject: string; messageId: string; references: string; text: string };

const header = (m: any, n: string) => (m.payload.headers || []).find((h: any) => h.name.toLowerCase() === n.toLowerCase())?.value || "";
const part = (p: any, type: string): string => { if (!p) return ""; if (p.mimeType === type && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8"); for (const c of p.parts || []) { const t = part(c, type); if (t) return t; } return ""; };
const htmlText = (h: string) => h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n").replace(/<blockquote[\s\S]*$/i, "").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\n{3,}/g, "\n\n").trim();
const plain = (p: any): string => part(p, "text/plain") || htmlText(part(p, "text/html"));
const addrs = (v: string) => (v.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) || []).map((a) => a.toLowerCase());
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const toText = (b: string) => b.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1 <$2>");
const toHtml = (b: string) => b.split(/\n{2,}/).map((p) => `<div>${esc(p).replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>').replace(/\n/g, "<br>")}</div>`).join("<div><br></div>");
const SIG = "Kindly,\n\n◙◙◙   Jayme Stone\n◙◙◙   303.495.0989\n◙◙◙   jaymestone.com\n◙◙◙   instigator / integrator";
const SIG_HTML = 'Kindly,<br><br>◙◙◙&nbsp;&nbsp; Jayme Stone<br>◙◙◙&nbsp;&nbsp; 303.495.0989<br>◙◙◙&nbsp;&nbsp; <a href="https://www.jaymestone.com">jaymestone.com</a><br>◙◙◙&nbsp;&nbsp; instigator / integrator';

/** Four-figure fees have no comma: "$2400", not "$2,400" (Jayme's house style). */
export const noFeeComma = (t: string) => t.replace(/\$(\d),(\d{3})(?![,\d])/g, "$$$1$2");

export async function gmail(token: string, path: string, init?: RequestInit) {
  let last = "";
  for (let k = 0; k < 4; k++) {
    const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    if (r.ok) return r.json();
    last = `Gmail ${path.slice(0, 60)} ${r.status}: ${(await r.text()).slice(0, 200)}`;
    // Quota and transient errors: back off and retry. Anything else is real.
    if (!(r.status === 429 || r.status === 403 && /rate|quota/i.test(last) || r.status >= 500)) break;
    await new Promise((x) => setTimeout(x, 2000 * (k + 1)));
  }
  throw new Error(last);
}

export async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}

/** Every stone@ thread id that already has a draft. */
export async function draftedThreads(token: string): Promise<Set<string>> {
  const drafted = new Set<string>();
  let pageToken = "";
  do { const d = await gmail(token, `drafts?maxResults=500${pageToken ? `&pageToken=${pageToken}` : ""}`); for (const x of d.drafts || []) drafted.add(x.message.threadId); pageToken = d.nextPageToken || ""; } while (pageToken);
  return drafted;
}

export async function loadDrafterContext(supabase: SupabaseClient, opts: { when?: string; dry?: boolean; callTimeoutMs?: number; anthropic?: Anthropic } = {}): Promise<DrafterContext> {
  const calendars = await loadCalendars(); // fail loudly: never draft dates blind
  const routingSnap = (await supabase.from("app_settings").select("value").eq("key", "routing_snapshot").maybeSingle()).data?.value ?? null;
  const { data: acct } = await supabase.from("connected_accounts").select("id").eq("email_address", "stone@jaymestone.com").single();
  const token = await getAccessToken(supabase, acct!.id);
  return {
    supabase, token, acctId: acct!.id, calendars, routingSnap, deals: await loadDeals(supabase),
    anthropic: opts.anthropic ?? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }),
    system: systemPrompt(),
    drafted: await draftedThreads(token),
    approveLine: `${APPROVE_PREFIX} ${opts.when || DEFAULT_WHEN}`,
    dry: opts.dry, callTimeoutMs: opts.callTimeoutMs,
  };
}

/** app_settings key: conversations that never get a follow-up draft. */
export const NO_FOLLOWUP_KEY = "drafter_no_followup";

const CONV_COLS = "id,venue,artist,status,status_override,thread_key,gmail_thread_ids,last_message_at,contact_id,gist,sheet_note,sheet_dates,contacts(email,city,state,country,lat,lng)";

/** The conversations a drafting pass should look at, most recent first. */
export async function selectConversations(supabase: SupabaseClient, opts: { mode: DraftMode; days: number; onlyVenues?: string[]; exclude?: Set<string>; limit?: number; log?: (s: string) => void }): Promise<any[]> {
  const { mode, days } = opts;
  const log = opts.log ?? (() => {});
  const since = new Date(Date.now() - days * 864e5).toISOString();
  let cq = supabase.from("conversations").select(CONV_COLS).eq("is_live", true);
  cq = mode !== "reply" ? cq.eq("last_direction", "outbound").lt("last_message_at", since) : cq.eq("last_direction", "inbound").gte("last_message_at", since);
  const { data: convs, error } = await cq.order("last_message_at", { ascending: false });
  if (error) throw new Error(`conversations: ${error.message}`);
  // Threads whose draft went stale (rankDrafts.ts) are redrafted whatever
  // their age, then dropped from the queue.
  let extra: any[] = [];
  if (mode === "reply") {
    const { data: q } = await supabase.from("app_settings").select("value").eq("key", "drafter_redraft").maybeSingle();
    const threads = (q?.value as string[] | null) ?? [];
    if (threads.length) {
      const { data: rc } = await supabase.from("conversations").select(CONV_COLS).eq("is_live", true).eq("last_direction", "inbound").overlaps("gmail_thread_ids", threads);
      extra = (rc || []).filter((c: any) => !(convs || []).some((x: any) => x.id === c.id));
      await supabase.from("app_settings").upsert({ key: "drafter_redraft", value: [] }, { onConflict: "key" });
      log(`${extra.length} stale-draft threads queued for a redraft`);
    }
  }
  let todo = [...(convs || []), ...extra].filter((c: any) => !/@jaymestone(agency)?\.com::/.test(c.thread_key) && (c.status_override || c.status) !== "parked");
  if (opts.exclude?.size) todo = todo.filter((c: any) => !opts.exclude!.has(String(c.venue || "").toLowerCase()));
  // Threads Jayme said to stop following up on (Chandler Center/Samir and
  // Green Box/Jorge & Sam, Dec 14 2026: "you keep making drafts"). A thread
  // can't just be parked when it also carries a confirmed show (Green Box
  // has the Tropicales' Jul 17 close), so the list lives in app_settings
  // as [{ id: conversationId, why }]. Their own replies still get drafts.
  if (mode !== "reply") {
    const { data: skip } = await supabase.from("app_settings").select("value").eq("key", NO_FOLLOWUP_KEY).maybeSingle();
    const ids = new Set(((skip?.value as { id: string }[] | null) ?? []).map((x) => x.id));
    if (ids.size) todo = todo.filter((c: any) => !ids.has(c.id));
  }
  if (opts.onlyVenues?.length) todo = todo.filter((c: any) => opts.onlyVenues!.some((v) => String(c.venue || "").toLowerCase().includes(v)));
  if (mode === "followups") {
    // Don't stack a check-in on top of a campaign email this venue just got or is about to get.
    const GEN = /@(gmail|yahoo|hotmail|aol|outlook|icloud|comcast|me|msn|live|mac|earthlink|sbcglobal|att|bellsouth)\./i;
    const org = (e: string) => (GEN.test(e) ? e.toLowerCase() : e.split("@")[1]?.toLowerCase());
    const { data: camps } = await supabase.from("campaigns").select("id,status");
    const live = (camps || []).filter((x) => x.status === "active" || x.status === "draft").map((x) => x.id);
    const { data: mem } = await supabase.from("campaign_members").select("contact_id,added_at,contacts(email)").in("campaign_id", live).gte("added_at", new Date(Date.now() - 21 * 864e5).toISOString());
    const busy = new Set((mem || []).map((m: any) => org(m.contacts?.email || "")).filter(Boolean));
    const before = todo.length;
    todo = todo.filter((c: any) => !busy.has(org(c.contacts?.email || String(c.thread_key).split("::")[0])));
    log(`${before - todo.length} skipped: in a campaign added in the last 3 weeks`);
  }
  // Jayme, Dec 2 2026: a venue's first email can sit in its own thread while
  // the deal moves on in another one (New London Barn), or the venue passes
  // in a second thread (IBA Boston). Skip a conversation when the same person
  // has a newer conversation about the same venue, or a newer pass.
  // Same person = same contact_id, or the same sender in thread_key. Not same
  // artist: JP manages Summer and runs several separate Summer deals at once.
  {
    const person = (c: any) => {
      const p = c.contact_id || String(c.thread_key || "").split("::")[0].toLowerCase();
      return !p || /jaymestone|jayme-inbox/.test(p) ? "" : p;
    };
    const byPerson = new Map<string, any[]>();
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from("conversations").select("id,contact_id,thread_key,venue,sheet_interest,gist,last_message_at").range(from, from + 999);
      for (const r of data || []) { const k = person(r); if (k) byPerson.set(k, [...(byPerson.get(k) || []), r]); }
      if (!data || data.length < 1000) break;
    }
    const norm = (v: unknown) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const superseded = (c: any) => (byPerson.get(person(c)) || []).some((n) =>
      n.id !== c.id && String(n.last_message_at) > String(c.last_message_at) &&
      ((c.venue && norm(n.venue) === norm(c.venue)) || n.sheet_interest === "declined" || /\bpass(ed|es)?\b|not (the )?right fit|declin/i.test(n.gist || "")));
    const before = todo.length;
    todo = todo.filter((c: any) => !person(c) || !superseded(c));
    if (before - todo.length) log(`${before - todo.length} skipped: a newer thread with the same contact exists`);
  }
  return todo.slice(0, opts.limit ?? Infinity);
}

/** Conversations by id, with the columns draftOne needs (server ticks keep only ids between runs). */
export async function conversationsById(supabase: SupabaseClient, ids: string[]): Promise<any[]> {
  if (!ids.length) return [];
  const { data, error } = await supabase.from("conversations").select(CONV_COLS).in("id", ids);
  if (error) throw new Error(`conversations: ${error.message}`);
  const byId = new Map((data || []).map((c: any) => [c.id, c]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

async function ask(ctx: DrafterContext, content: string): Promise<string> {
  const res = await ctx.anthropic.messages.create(
    { model: MODEL, max_tokens: 2000, thinking: { type: "adaptive" }, system: [{ type: "text", text: ctx.system, cache_control: { type: "ephemeral" } }], messages: [{ role: "user", content }] },
    ctx.callTimeoutMs ? { timeout: ctx.callTimeoutMs, maxRetries: 0 } : undefined,
  );
  return res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("").trim();
}

/** Draft (or skip) one conversation. Never throws; errors come back as `skipped`. */
export async function draftOne(ctx: DrafterContext, c: any, mode: DraftMode, days: number): Promise<DraftResult> {
  const followups = mode === "followups";
  const catchup = mode === "catchup";
  const base = { venue: c.venue, convId: c.id, mode };
  try {
    const ids: string[] = c.gmail_thread_ids || [];
    const { data: inb } = await ctx.supabase.from("inbound_messages").select("gmail_thread_id,received_at").eq("connected_account_id", ctx.acctId).in("gmail_thread_id", ids).order("received_at", { ascending: false }).limit(1);
    const threadId = inb?.[0]?.gmail_thread_id;
    if (!threadId) return { ...base, skipped: "no stone@ thread" };
    if (ctx.drafted.has(threadId)) return { ...base, skipped: "already has a draft" };
    const t = await gmail(ctx.token, `threads/${threadId}?format=full`);
    const msgs: Msg[] = t.messages.map((m: any) => ({ from: header(m, "From"), to: header(m, "To"), cc: header(m, "Cc"), date: header(m, "Date"), subject: header(m, "Subject"), messageId: header(m, "Message-ID"), references: header(m, "References"), text: plain(m.payload).split(/\r?\nOn [^\n]{5,120}wrote:|\r?\n>|\r?\nFrom: /)[0].trim().slice(0, 2500) }));
    const last = msgs[msgs.length - 1];
    const jaymeLast = addrs(last.from).some((a) => OWN.test(a));
    if (!followups && jaymeLast) return { ...base, skipped: catchup ? "Jayme wrote last (follow-up case)" : "Jayme wrote last in Gmail" };
    if (followups && !jaymeLast) return { ...base, skipped: "venue wrote last — covered by replies" };
    // Check-ins only when Jayme's own last message (per Gmail, not Mailflow's
    // record) is older than `days` — a nudge days after his own follow-up
    // reads as a duplicate (ArtYard, Oct 2026).
    if (followups) {
      const lastMs = Date.parse(last.date);
      if (!Number.isNaN(lastMs) && Date.now() - lastMs < days * 864e5) return { ...base, skipped: "Jayme followed up recently" };
    }
    const transcript = msgs.slice(-10).map((m) => `From: ${m.from}\nDate: ${m.date}\n\n${m.text}`).join("\n\n-----\n\n");
    const deal = ctx.deals?.[c.id];
    const intro = `Venue: ${c.venue}${c.artist ? ` (artist discussed: ${c.artist})` : ""}\nThread (oldest first):\n\n${transcript}${decisionPrompt(deal)}`;
    let textOut = await ask(ctx, `${intro}${examplesFor(transcript)}${historyFor(c.contacts)}${routingFor(ctx.routingSnap, c.id, c.contacts)}${dealFor(c)}${calendarFor(ctx.calendars, `${c.artist ?? ""} ${c.gist ?? ""} ${transcript}`)}\n\n${followups ? `Jayme wrote the last message ${Math.round((Date.now() - Date.parse(c.last_message_at)) / 864e5)} days ago and hasn't heard back. Draft a short, friendly check-in (1–3 sentences) that picks up exactly where things were left — e.g. "Just checking back to see if you've had a chance to consider…" — without repeating the pitch. Answer SKIP if no follow-up is needed yet: the venue already has everything and said when they'll decide or get back (e.g. "we'll know in December", "I start on fall in January", "booked through spring, circle back then") and that time hasn't arrived; or they said they'll be in touch after a step that hasn't happened. Don't bug anyone who doesn't need a nudge. If Jayme's last message was a sign-off like "I'll check in when someone on the roster is headed your way" and there's nothing specific to follow up on, answer SKIP.` : "Draft Jayme's reply to the last message."}`);
    let m = textOut.match(/NEEDS_YOU:\s*(.*)\n-{3,}\n([\s\S]*)/);
    if (!m) return { ...base, skipped: "model output unparsed" };
    // The venue wrote last but went quiet ("I'll send some emails and get
    // back to you soon"). Replies used to say "no reply needed" and
    // follow-ups only look where Jayme wrote last, so Garfield High School
    // sat 20 days in the briefing (Jayme, Dec 10 2026).
    const theirAge = (Date.now() - Date.parse(last.date)) / 864e5;
    if (/^SKIP\b/i.test(m[2].trim()) && !followups && !jaymeLast && theirAge >= STALE_DAYS) {
      textOut = await ask(ctx, `${intro}${dealFor(c)}\n\nThe venue wrote the last message ${Math.round(theirAge)} days ago and nothing has happened since. If they said they'd look into something, check with someone, or get back to Jayme, draft a short, friendly check-in (1–3 sentences) that picks up exactly where they left it, e.g. "Just checking back to see if you've had a chance to…". Answer SKIP if it was a pass, if they named a later time that hasn't arrived yet, or if nothing is pending on their side.`);
      m = textOut.match(/NEEDS_YOU:\s*(.*)\n-{3,}\n([\s\S]*)/);
      if (!m) return { ...base, skipped: "model output unparsed (stale check-in)" };
    }
    let needs = m[1].trim(); let body = noFeeComma(m[2].trim());
    if (/^SKIP\b/i.test(body)) return { ...base, skipped: "no reply needed" };
    // A deal waiting on Jayme's yes goes to his list, not into a draft. So
    // does any acceptance he hasn't said yes to (and no form is created).
    const decide = parseDecide(body) ?? (PLACEHOLDER.test(body) && deal?.decision !== "Yes" ? { artist: c.artist ?? "", date: "", terms: needs } : null);
    if (decide && deal?.decision !== "Yes") {
      if (ctx.dry) return { ...base, needsYou: needs, skipped: "dry run: DECIDE " + JSON.stringify(decide) };
      if (!deal) await updateDeal(ctx.supabase, c.id, () => ({ convId: c.id, threadId, venue: c.venue, artist: decide.artist, date: decide.date, terms: decide.terms, link: `https://mail.google.com/mail/u/?authuser=stone@jaymestone.com#all/${threadId}`, queuedAt: new Date().toISOString() }));
      return { ...base, skipped: deal ? `deal already decided: ${deal.decision ?? "waiting"}` : "deal queued for Jayme's decision" };
    }
    if (ctx.dry) return { ...base, needsYou: needs, skipped: "dry run: " + body.slice(0, 120) };
    // Another pass (the Mac job, a manual run) may have drafted this thread meanwhile.
    if ((await draftedThreads(ctx.token)).has(threadId)) return { ...base, skipped: "already has a draft" };
    const lastTheirs = [...msgs].reverse().find((x) => !addrs(x.from).some((a) => OWN.test(a)))!;
    const to = addrs(lastTheirs.from)[0];
    // Acceptances: create the Contract Engine form and link it (contractForm.ts).
    if (PLACEHOLDER.test(body) && deal?.decision === "Yes") {
      try {
        const termsOut = await ask(ctx, `${intro}${dealFor(c)}\n\nJayme is accepting this offer. Reply with only JSON: {"artist": exact roster name, "venue": venue or series name as the contract should show it, "showDate": "YYYY-MM-DD", "guarantee": number in dollars or null, "contactName": the booker's full name or null, "lodging": "none" if the agreed deal has no lodging (or is all-inclusive), {"rooms": n, "nights": n} if the emails agreed hotel rooms, or null if lodging was never settled}. Use null for anything the thread doesn't state; never guess the date or the lodging.`);
        const terms = parseTerms(termsOut, ROSTER);
        if (!terms) throw new Error("terms unclear");
        body = linkForm(body, await formUrlFor(ctx.supabase, c.id, terms, to));
      } catch (e) {
        needs = `${/^none$/i.test(needs) ? "" : needs + "; "}form not created (${(e as Error).message}), replace [FORM LINK]`;
      }
    }
    const none = /^none$/i.test(needs);
    const approve = none ? ctx.approveLine : `${ctx.approveLine} — NEEDS YOU: ${needs}`;
    const cc = [...new Set(msgs.flatMap((x) => [...addrs(x.from), ...addrs(x.to), ...addrs(x.cc)]))].filter((a) => a !== to && !OWN.test(a) && !/mailer-daemon|noreply|no-reply/.test(a));
    const subject = /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`;
    const boundary = `dr_${Math.random().toString(36).slice(2)}`;
    const raw = [`From: Jayme Stone <stone@jaymestone.com>`, `To: ${to}`, ...(cc.length ? [`Cc: ${cc.join(", ")}`] : []), `Subject: ${encodeHeaderWord(subject)}`, `In-Reply-To: ${last.messageId}`, `References: ${[last.references, last.messageId].filter(Boolean).join(" ")}`, "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
      `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", `${approve}\n\n${toText(body)}\n\n${SIG}\n`,
      `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", `<div dir="ltr"><div><b>${esc(approve)}</b></div><div><br></div>${toHtml(body)}<div><br></div><div>${SIG_HTML}</div></div>`, `--${boundary}--`, ""].join("\r\n");
    const d = await gmail(ctx.token, "drafts", { method: "POST", body: JSON.stringify({ message: { threadId, raw: Buffer.from(raw).toString("base64url") } }) });
    ctx.drafted.add(threadId);
    if (deal?.decision && !deal.draftedAt) await updateDeal(ctx.supabase, c.id, (x) => (x ? { ...x, draftedAt: new Date().toISOString() } : x));
    return { ...base, draftId: d.id, threadId, needsYou: none ? undefined : needs, body, createdAt: new Date().toISOString() };
  } catch (e: any) {
    const msg = String(e?.message || e).slice(0, 160);
    // Timeouts and overloads are worth another try on a later tick.
    const retry = /timed? ?out|timeout|overloaded|529|rate|quota|ECONNRESET|fetch failed/i.test(msg);
    return { ...base, skipped: "error: " + msg, retry };
  }
}
