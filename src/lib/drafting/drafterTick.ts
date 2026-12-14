// The reply drafter on Mailflow's server, so it doesn't depend on Jayme's
// Mac or a Claude session (session crons died Nov 2 and Dec 2 2026, and
// Garfield High School sat undrafted for 20 days).
//
// Two runs a day, at 8:47am and 3:47pm Denver time:
//   morning: replies to venue mail from the last 3 days (30 on Mondays, so
//            quiet "I'll get back to you" threads get a check-in), then
//            check-ins where Jayme wrote last 12+ days ago;
//   afternoon: replies from the last 3 days.
// Then the studio send slots are re-queued so approved drafts go out.
//
// cron-job.org cuts every request off at 30 s and one draft can take a minute,
// so a run is spread over ticks: each tick (riding on the 5-minute reply
// tick, after its response is sent) drafts a few threads and saves its place
// in app_settings "drafter_state". A lease keeps two ticks from overlapping.
// Set app_settings "drafter_enabled" to false to stop it without a deploy.
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadDrafterContext, selectConversations, conversationsById, draftOne, type DraftMode, type DraftResult } from "@/lib/drafting/drafter";
import { requeueStudioSlots } from "@/lib/drafting/studioSlots";
import { rankDrafts } from "@/lib/drafting/rankDrafts";

export const DRAFTER_STATE_KEY = "drafter_state";
export const DRAFTER_ENABLED_KEY = "drafter_enabled";
export const DRAFT_ORIGINALS_KEY = "draft_originals";
const TZ = "America/Denver";
const SLOTS = [{ name: "am", minute: 8 * 60 + 47 }, { name: "pm", minute: 15 * 60 + 47 }];
const START_CUTOFF_MS = 100_000; // no new thread after this; maxDuration is 300 s
const CALL_TIMEOUT_MS = 75_000; // per Claude call; a thread makes at most two
const LEASE_MS = 300_000;
const CONCURRENCY = 2;
const MAX_ATTEMPTS = 2;
const RANK_START_MS = 15_000; // ranking only starts on a fresh tick
const STALE_RUN_MS = 6 * 36e5; // an unfinished run older than this is dropped

type Step = { mode: DraftMode; days: number };
export type DrafterRun = {
  slot: string; // "2026-12-10 am"
  startedAt: string;
  steps: Step[];
  stepIdx: number;
  queue: string[] | null; // conversation ids left in this step (null = not selected yet)
  attempts: Record<string, number>;
  drafted: { venue: string; draftId: string; needsYou?: string }[];
  skipped: number;
  errors: { venue: string; error: string }[];
  finishedAt?: string;
  studio?: { tracked: number; slots: number } | { error: string };
  /** Drafts re-saved most important on top (rankDrafts.ts), the run's last step. */
  rank?: { ranked: number; resaved: number; skippedRecent: number } | { error: string };
};
export type DrafterState = { run?: DrafterRun; lockUntil?: string; history?: Omit<DrafterRun, "queue" | "attempts">[] };

/** Denver wall-clock date and minute of day. */
export function denverNow(now = new Date()): { date: string; minute: number; weekday: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute), weekday: p.weekday };
}

/** The most recent slot that has started today, if any. */
export function currentSlot(now = new Date()): { key: string; steps: Step[] } | null {
  const d = denverNow(now);
  const slot = [...SLOTS].reverse().find((s) => d.minute >= s.minute);
  if (!slot) return null;
  const steps: Step[] = slot.name === "am"
    ? [{ mode: "reply", days: d.weekday === "Mon" ? 30 : 3 }, { mode: "followups", days: 12 }]
    : [{ mode: "reply", days: 3 }];
  return { key: `${d.date} ${slot.name}`, steps };
}

async function getSetting<T>(supabase: SupabaseClient, key: string): Promise<T | undefined> {
  const { data, error } = await supabase.from("app_settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error(`${key}: ${error.message}`);
  return (data?.value ?? undefined) as T | undefined;
}
async function setSetting(supabase: SupabaseClient, key: string, value: unknown) {
  const { error } = await supabase.from("app_settings").upsert({ key, value }, { onConflict: "key" });
  if (error) throw new Error(`${key}: ${error.message}`);
}

export async function runDrafterTick(supabase: SupabaseClient, now = new Date()): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  if ((await getSetting(supabase, DRAFTER_ENABLED_KEY)) === false) return { status: "disabled" };
  const state: DrafterState = (await getSetting<DrafterState>(supabase, DRAFTER_STATE_KEY)) ?? {};
  if (state.lockUntil && Date.parse(state.lockUntil) > now.getTime()) return { status: "busy", slot: state.run?.slot };

  const slot = currentSlot(now);
  let run = state.run;
  const runStale = run && !run.finishedAt && now.getTime() - Date.parse(run.startedAt) > STALE_RUN_MS;
  if (slot && (!run || run.slot !== slot.key)) {
    run = { slot: slot.key, startedAt: now.toISOString(), steps: slot.steps, stepIdx: 0, queue: null, attempts: {}, drafted: [], skipped: 0, errors: [] };
  } else if (runStale) {
    run!.finishedAt = now.toISOString(); run!.errors.push({ venue: "-", error: "run abandoned after 6 hours" });
  }
  if (!run || run.finishedAt) {
    if (runStale) await setSetting(supabase, DRAFTER_STATE_KEY, { ...state, run, lockUntil: undefined });
    return { status: "idle", last: run?.slot, lastDrafted: run?.drafted.length };
  }

  // Take the lease before any slow work.
  state.run = run;
  state.lockUntil = new Date(now.getTime() + LEASE_MS).toISOString();
  await setSetting(supabase, DRAFTER_STATE_KEY, state);
  const save = () => setSetting(supabase, DRAFTER_STATE_KEY, state);
  let draftedThisTick = 0;
  try {
    const ctx = await loadDrafterContext(supabase, { callTimeoutMs: CALL_TIMEOUT_MS });
    const originals: unknown[] = [];
    while (run.stepIdx < run.steps.length && Date.now() - t0 < START_CUTOFF_MS) {
      const step = run.steps[run.stepIdx];
      if (!run.queue) {
        run.queue = (await selectConversations(supabase, { mode: step.mode, days: step.days })).map((c) => c.id);
        await save();
      }
      if (!run.queue.length) { run.stepIdx++; run.queue = null; await save(); continue; }
      // Draft a few threads in parallel while time allows.
      await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
        while (run.queue!.length && Date.now() - t0 < START_CUTOFF_MS) {
          const id = run.queue!.shift()!;
          const [c] = await conversationsById(supabase, [id]);
          if (!c) continue;
          const r: DraftResult = await draftOne(ctx, c, step.mode, step.days);
          run.attempts[id] = (run.attempts[id] || 0) + 1;
          if (r.draftId) {
            run.drafted.push({ venue: r.venue, draftId: r.draftId, ...(r.needsYou ? { needsYou: r.needsYou } : {}) });
            originals.push({ draft_id: r.draftId, thread_id: r.threadId, venue: r.venue, mode: step.mode, needs_you: r.needsYou ?? null, body: r.body, created_at: r.createdAt });
            draftedThisTick++;
          } else if (r.retry && run.attempts[id] < MAX_ATTEMPTS) run.queue!.push(id);
          else if (r.skipped?.startsWith("error")) run.errors.push({ venue: r.venue, error: r.skipped });
          else run.skipped++;
          await save();
        }
      }));
    }
    if (originals.length) {
      // Every original, so Jayme's edits can be compared against them later.
      const prev = (await getSetting<unknown[]>(supabase, DRAFT_ORIGINALS_KEY)) ?? [];
      await setSetting(supabase, DRAFT_ORIGINALS_KEY, [...prev, ...originals].slice(-500));
    }
    // Last step: order the Drafts folder by importance (Jayme, Dec 14 2026).
    // It takes a minute or two, so it gets a tick of its own.
    if (run.stepIdx >= run.steps.length && !run.rank && Date.now() - t0 < RANK_START_MS) {
      try { const r = await rankDrafts(supabase); run.rank = { ranked: r.ranked, resaved: r.resaved, skippedRecent: r.skippedRecent }; }
      catch (e) { run.rank = { error: String((e as Error)?.message || e).slice(0, 200) }; }
      await save();
    }
    if (run.stepIdx >= run.steps.length && run.rank) {
      try { run.studio = await requeueStudioSlots(supabase, run.drafted.map((d) => d.draftId)); }
      catch (e) { run.studio = { error: String((e as Error)?.message || e).slice(0, 200) }; }
      run.finishedAt = new Date().toISOString();
      const summary = { ...run } as Partial<DrafterRun>; delete summary.queue; delete summary.attempts;
      state.history = [summary as Omit<DrafterRun, "queue" | "attempts">, ...(state.history || [])].slice(0, 20);
    }
  } catch (e) {
    run.errors.push({ venue: "-", error: String((e as Error)?.message || e).slice(0, 200) });
    throw e;
  } finally {
    state.lockUntil = undefined;
    await save();
  }
  return { status: run.finishedAt ? "finished" : "working", slot: run.slot, step: run.stepIdx, left: run.queue?.length ?? null, draftedThisTick, drafted: run.drafted.length, errors: run.errors.length, ms: Date.now() - t0 };
}
