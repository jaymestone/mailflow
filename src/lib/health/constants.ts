/** Shared by the Health page and the alert checker so the two can never
 * disagree about what "stale" means for a given job -- keeping this in one
 * place instead of copied into both. */
// replacement-research-tick is deliberately not included -- its actual
// expected cadence isn't documented anywhere in the code, and guessing one
// risks false "stale" alerts, which would undermine trust in this list
// faster than leaving a known gap.
export const EXPECTED_INTERVAL_MINUTES: Record<string, number> = {
  // Every 15 minutes since 2026-11-03 (was every minute; it had nothing
  // to do and was the biggest user of Vercel CPU when the Hobby plan
  // paused the deployment). Keep these in step with cron-job.org, or
  // the checker emails false "stale" alerts every few hours.
  "geocode-tick": 15,
  "send-engine-tick": 15,
  "reply-poll-tick": 5,
  // Runs every minute; 2 here means the alert fires after six minutes of
  // silence (the checker uses 3x), which tolerates a missed tick without
  // tolerating an outage. Added 2026-10-02 after this job's cron-job.org
  // schedule went missing and the board sat frozen for sixteen hours with
  // twenty booking replies invisible on it -- nothing watched this job, so
  // nothing said a word.
  "conversations-tick": 2,
  // The booking spreadsheet (artist workbooks, Leads, Routing), every 15
  // minutes. notion-sync-tick was watched here until the Notion board was
  // retired on 2026-10-08 in favour of this.
  // The reply drafter rides on the 5-minute reply tick (Dec 10 2026).
  "drafter-tick": 5,
  // The artist fit check rides on the same tick (Dec 10 2026).
  "fit-tick": 5,
  "workbook-tick": 60, // hourly since 2026-11-03, same reason as geocode
};
