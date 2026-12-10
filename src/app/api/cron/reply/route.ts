import { NextResponse, after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runReplyPollTick } from "@/lib/reply/tick";
import { recordHeartbeat } from "@/lib/health/heartbeat";
import { runDrafterTick } from "@/lib/drafting/drafterTick";
import { runFitTick } from "@/lib/fit/fitCheck";

// The reply poll itself stays well under cron-job.org's 30 s ceiling. The
// reply drafter rides on this tick *after* the response is sent (so the
// caller's 30 s cut-off can't kill it), and needs up to 300 s.
export const maxDuration = 300;

export async function POST(request: Request) {
  const secret = request.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createAdminClient();
  const result = await runReplyPollTick(admin);
  await recordHeartbeat(admin, "reply-poll-tick", result);
  // Twice-daily reply drafting (src/lib/drafting/drafterTick.ts). Kept apart
  // from the reply poll so a failure here can't mask reply health.
  after(async () => {
    let r: unknown;
    try { r = await runDrafterTick(admin); }
    catch (err) { r = { error: err instanceof Error ? err.message : String(err) }; }
    await recordHeartbeat(admin, "drafter-tick", r);
  });
  // The artist fit check (src/lib/fit/fitCheck.ts): judges pairings the send
  // engine is holding, so they can go (or be stopped) on the next send tick.
  after(async () => {
    let r: unknown;
    try { r = await runFitTick(admin, { budgetMs: 150_000 }); }
    catch (err) { r = { error: err instanceof Error ? err.message : String(err) }; }
    await recordHeartbeat(admin, "fit-tick", r);
  });
  return NextResponse.json(result);
}
