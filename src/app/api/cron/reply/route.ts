import { NextResponse, after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runReplyPollTick } from "@/lib/reply/tick";
import { recordHeartbeat } from "@/lib/health/heartbeat";
import { runDrafterTick } from "@/lib/drafting/drafterTick";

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
  return NextResponse.json(result);
}
