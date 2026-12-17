import type { SupabaseClient } from "@supabase/supabase-js";
import { DECISIONS, DEALS_KEY, dealRows, loadDeals, type Decision } from "@/lib/drafting/deals";
import { batchClear, batchGet, batchUpdate, batchUpdateReplies, batchUpdateValues, type Cell } from "./sheets";

/** "Deals to decide" in [MASTER] Tour Dates (see drafting/deals.ts): one row
 * per offer the drafter held back for Jayme. He picks Yes / No / Hold in
 * column A; this records it and queues the thread for the next drafter run. */
export const DEALS_TAB = "Deals to decide";
const HEADER = ["Decision", "Artist", "Date", "Venue", "Terms", "Email", "Waiting since", "Drafted", "id"];

const hex = (h: string) => ({ red: parseInt(h.slice(1, 3), 16) / 255, green: parseInt(h.slice(3, 5), 16) / 255, blue: parseInt(h.slice(5, 7), 16) / 255 });
const nice = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : d);

export async function syncDealsTab(supabase: SupabaseClient, sheet: string, sheetIdOf: Map<string, number>, now = new Date()): Promise<{ decided: number; waiting: number }> {
  let sid = sheetIdOf.get(DEALS_TAB);
  if (sid === undefined) {
    const res = await batchUpdateReplies(sheet, [{ addSheet: { properties: { title: DEALS_TAB, index: 2, tabColor: hex("#c5221f"), gridProperties: { frozenRowCount: 1, columnCount: HEADER.length } } } }]);
    sid = res[0].addSheet.properties.sheetId as number;
    await batchUpdate(sheet, [
      { updateCells: { start: { sheetId: sid, rowIndex: 0, columnIndex: 0 }, rows: [{ values: HEADER.map((h) => ({ userEnteredValue: { stringValue: h }, userEnteredFormat: { backgroundColor: hex("#1f2a44"), horizontalAlignment: "LEFT", textFormat: { bold: true, foregroundColorStyle: { rgbColor: hex("#ffffff") } } } })) }], fields: "userEnteredValue,userEnteredFormat" } },
      { repeatCell: { range: { sheetId: sid, startRowIndex: 1 }, cell: { userEnteredFormat: { horizontalAlignment: "LEFT", verticalAlignment: "MIDDLE", wrapStrategy: "WRAP", numberFormat: { type: "TEXT" }, textFormat: { fontFamily: "Roboto", fontSize: 10 } } }, fields: "userEnteredFormat(horizontalAlignment,verticalAlignment,wrapStrategy,numberFormat,textFormat)" } },
      { setDataValidation: { range: { sheetId: sid, startRowIndex: 1, endRowIndex: 300, startColumnIndex: 0, endColumnIndex: 1 }, rule: { condition: { type: "ONE_OF_LIST", values: DECISIONS.map((v) => ({ userEnteredValue: v })) }, strict: true, showCustomUi: true } } },
      ...[90, 190, 110, 240, 320, 70, 110, 90, 40].map((px, i) => ({ updateDimensionProperties: { range: { sheetId: sid, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: px }, fields: "pixelSize" } })),
      { updateDimensionProperties: { range: { sheetId: sid, dimension: "COLUMNS", startIndex: 8, endIndex: 9 }, properties: { hiddenByUser: true }, fields: "hiddenByUser" } },
    ]);
  }
  // Jayme's picks.
  const [picked] = await batchGet(sheet, [`'${DEALS_TAB}'!A2:I300`]);
  const deals = await loadDeals(supabase);
  const redraft: string[] = [];
  let decided = 0;
  for (const r of picked ?? []) {
    const choice = String(r[0] ?? "").trim() as Decision;
    const d = deals[String(r[8] ?? "")];
    if (!d || !(DECISIONS as readonly string[]).includes(choice) || d.decision === choice) continue;
    d.decision = choice;
    d.decidedAt = now.toISOString();
    delete d.draftedAt;
    redraft.push(d.threadId);
    decided++;
  }
  if (decided) {
    await supabase.from("app_settings").upsert({ key: DEALS_KEY, value: deals }, { onConflict: "key" });
    const { data: q } = await supabase.from("app_settings").select("value").eq("key", "drafter_redraft").maybeSingle();
    const queue = [...new Set([...((q?.value as string[] | null) ?? []), ...redraft])];
    await supabase.from("app_settings").upsert({ key: "drafter_redraft", value: queue }, { onConflict: "key" });
  }
  // The list, undecided first.
  const rows = dealRows(deals, now.getTime());
  const values: Cell[][] = rows.map((d) => [d.decision ?? "", d.artist, nice(d.date), d.venue, d.terms, `=HYPERLINK("${d.link}","open")`, nice(d.queuedAt.slice(0, 10)), d.draftedAt ? "draft ready" : d.decision ? "next run" : "", d.convId]);
  await batchClear(sheet, [`'${DEALS_TAB}'!A2:I300`]);
  if (values.length) await batchUpdateValues(sheet, [{ range: `'${DEALS_TAB}'!A2`, values }], "USER_ENTERED");
  return { decided, waiting: rows.filter((d) => !d.decision).length };
}
