// Exit 0 when Mailflow's server drafter is running (its heartbeat is under
// 30 minutes old), so the Mac's scheduled job (scripts/autodraft.sh) stands
// down instead of drafting the same threads twice. Exit 1 otherwise.
import { createClient } from "@supabase/supabase-js";
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const { data } = await sb.from("cron_health").select("last_run_at,last_result").eq("job_name", "drafter-tick").maybeSingle();
const fresh = data && Date.now() - Date.parse(data.last_run_at) < 30 * 60e3 && !(data.last_result as { error?: string } | null)?.error;
console.log(fresh ? `server drafter alive (${data!.last_run_at})` : "server drafter not running");
process.exit(fresh ? 0 : 1);
