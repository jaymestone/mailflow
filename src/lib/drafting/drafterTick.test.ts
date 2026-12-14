import { describe, it, expect, vi, beforeEach } from "vitest";

const drafted: string[] = [];
let failOnce = new Set<string>();
vi.mock("@/lib/drafting/drafter", () => ({
  loadDrafterContext: vi.fn(async () => ({})),
  selectConversations: vi.fn(async (_s: unknown, o: { mode: string }) => (o.mode === "reply" ? [{ id: "a" }, { id: "b" }, { id: "c" }] : [{ id: "f" }])),
  conversationsById: vi.fn(async (_s: unknown, ids: string[]) => ids.map((id) => ({ id, venue: `V-${id}` }))),
  draftOne: vi.fn(async (_c: unknown, c: { id: string; venue: string }, mode: string) => {
    if (failOnce.has(c.id)) { failOnce.delete(c.id); return { venue: c.venue, skipped: "error: timed out", retry: true }; }
    if (c.id === "b") return { venue: c.venue, skipped: "no reply needed" };
    drafted.push(`${mode}:${c.id}`);
    return { venue: c.venue, draftId: `d-${c.id}`, threadId: `t-${c.id}`, body: "hi", createdAt: "x" };
  }),
}));
const requeue = vi.fn(async () => ({ tracked: 3, slots: 6 }));
vi.mock("@/lib/drafting/studioSlots", () => ({ requeueStudioSlots: (...a: unknown[]) => requeue(...(a as [])) }));
vi.mock("@/lib/drafting/rankDrafts", () => ({ rankDrafts: async () => ({ ranked: 3, resaved: 3, skippedRecent: 0, order: [] }) }));

import { runDrafterTick, currentSlot, denverNow, DRAFTER_STATE_KEY, type DrafterState } from "./drafterTick";

function fakeSupabase(settings: Record<string, unknown>) {
  return {
    from: () => {
      let key = "";
      const q = {
        select: () => q,
        eq: (_c: string, v: string) => { key = v; return q; },
        maybeSingle: async () => ({ data: key in settings ? { value: JSON.parse(JSON.stringify(settings[key])) } : null, error: null }),
        upsert: async (row: { key: string; value: unknown }) => { settings[row.key] = JSON.parse(JSON.stringify(row.value ?? null)); return { error: null }; },
      };
      return q;
    },
  } as never;
}

// 2026-12-10 is a Thursday; Denver is UTC-7 in December.
const at = (denver: string) => new Date(`${denver}-07:00`);

describe("drafter slots", () => {
  it("reads Denver wall-clock time", () => {
    expect(denverNow(at("2026-12-10T08:47:00"))).toEqual({ date: "2026-12-10", minute: 527, weekday: "Thu" });
  });
  it("has no slot before 8:47, the morning slot until 15:47, then the afternoon", () => {
    expect(currentSlot(at("2026-12-10T08:46:00"))).toBeNull();
    expect(currentSlot(at("2026-12-10T08:47:00"))).toEqual({ key: "2026-12-10 am", steps: [{ mode: "reply", days: 3 }, { mode: "followups", days: 12 }] });
    expect(currentSlot(at("2026-12-10T15:47:00"))).toEqual({ key: "2026-12-10 pm", steps: [{ mode: "reply", days: 3 }] });
  });
  it("looks back 30 days on Monday mornings", () => {
    expect(currentSlot(at("2026-12-14T09:00:00"))?.steps[0]).toEqual({ mode: "reply", days: 30 });
  });
});

describe("runDrafterTick", () => {
  beforeEach(() => { drafted.length = 0; failOnce = new Set(); requeue.mockClear(); });

  it("runs the morning slot through both steps, re-queues send slots, and goes idle", async () => {
    const s: Record<string, unknown> = {};
    const r = await runDrafterTick(fakeSupabase(s), at("2026-12-10T08:50:00"));
    expect(r.status).toBe("finished");
    expect(drafted.sort()).toEqual(["followups:f", "reply:a", "reply:c"]);
    expect(requeue).toHaveBeenCalledOnce();
    const st = s[DRAFTER_STATE_KEY] as DrafterState;
    expect(st.lockUntil).toBeUndefined();
    expect(st.run?.skipped).toBe(1);
    expect(st.history?.[0].drafted).toHaveLength(3);
    expect((s.draft_originals as unknown[]).length).toBe(3);
    // Same slot again: nothing to do.
    expect((await runDrafterTick(fakeSupabase(s), at("2026-12-10T08:55:00"))).status).toBe("idle");
    expect(drafted).toHaveLength(3);
  });

  it("retries a timed-out thread once", async () => {
    failOnce = new Set(["a"]);
    const s: Record<string, unknown> = {};
    await runDrafterTick(fakeSupabase(s), at("2026-12-10T15:50:00"));
    expect(drafted.sort()).toEqual(["reply:a", "reply:c"]);
  });

  it("does nothing while another tick holds the lease, or when disabled", async () => {
    const s: Record<string, unknown> = { [DRAFTER_STATE_KEY]: { lockUntil: new Date(Date.now() + 60_000).toISOString() } };
    expect((await runDrafterTick(fakeSupabase(s))).status).toBe("busy");
    expect((await runDrafterTick(fakeSupabase({ drafter_enabled: false }), at("2026-12-10T09:00:00"))).status).toBe("disabled");
    expect(drafted).toHaveLength(0);
  });

  it("is idle before the first slot of the day", async () => {
    expect((await runDrafterTick(fakeSupabase({}), at("2026-12-10T07:00:00"))).status).toBe("idle");
  });
});
