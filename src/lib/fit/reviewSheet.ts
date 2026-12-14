// The fit check's "unsure" pairings as a tab Jayme can work through: the
// "Fit Check" tab in [MASTER] Tour Dates. He picks Approve or Drop in column
// A; the next fit tick applies it (approve re-activates the paused campaign
// member, drop removes it) and rewrites the tab with what's still open.
// Replaced a briefing note that pasted up to 50 raw verdict lines (Dec 14
// 2026: "very jumbled… sort of unreadable").
import type { SupabaseClient } from "@supabase/supabase-js";
import { batchClear, batchGet, batchUpdate, batchUpdateValues, getSheetTitles, sheetsConfigured, type Cell } from "@/lib/workbook/sheets";
import { MASTER_SPREADSHEET_ID as SHEET } from "@/lib/workbook/roster";

export const FIT_TAB = "Fit Check";
const HEADER = ["Your call", "Artist", "Venue", "Where", "Why it's unclear", "Campaign", "Email", "id"];

type Open = { contact_id: string; artist: string; reason: string | null; campaign: string; contacts: { venue?: string; city?: string; state?: string; email?: string } | null };

/** Apply one of Jayme's calls to a pairing. */
export async function applyCall(supabase: SupabaseClient, contactId: string, artist: string, call: "approve" | "drop"): Promise<void> {
  const { data } = await supabase.from("artist_fit").update({ verdict: call === "approve" ? "approved" : "rejected", checked_at: new Date().toISOString() }).eq("contact_id", contactId).eq("artist", artist).select("campaign_member_id");
  for (const r of data ?? []) {
    if (r.campaign_member_id) await supabase.from("campaign_members").update({ member_status: call === "approve" ? "active" : "removed" }).eq("id", r.campaign_member_id).eq("member_status", "paused");
  }
}

export async function openPairings(supabase: SupabaseClient): Promise<Open[]> {
  const out: Open[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("artist_fit").select("contact_id,artist,reason,contacts(venue,city,state,email)").eq("verdict", "unsure").order("artist").range(from, from + 999);
    if (error) throw new Error(`artist_fit: ${error.message}`);
    out.push(...((data ?? []) as unknown as Open[]));
    if ((data ?? []).length < 1000) break;
  }
  // Campaign names, so festival and dated-tour asks sort above the bulk re-pitch.
  const { data: ids } = await supabase.from("artist_fit").select("contact_id,artist,campaign_member_id").eq("verdict", "unsure").limit(5000);
  const mids = [...new Set((ids ?? []).map((r) => r.campaign_member_id).filter(Boolean))] as string[];
  const name = new Map<string, string>();
  for (let i = 0; i < mids.length; i += 200) {
    const { data } = await supabase.from("campaign_members").select("id,campaigns(name)").in("id", mids.slice(i, i + 200));
    for (const m of (data ?? []) as any[]) name.set(m.id, m.campaigns?.name ?? "");
  }
  const camp = new Map((ids ?? []).map((r) => [`${r.contact_id}|${r.artist}`, name.get(r.campaign_member_id as string) ?? ""]));
  for (const o of out) o.campaign = camp.get(`${o.contact_id}|${o.artist}`) ?? "";
  const rank = (c: string) => (/festival/i.test(c) ? 0 : /presenters & universities/i.test(c) ? 2 : 1);
  return out.sort((a, b) => rank(a.campaign) - rank(b.campaign) || a.campaign.localeCompare(b.campaign) || a.artist.localeCompare(b.artist) || (a.contacts?.venue ?? "").localeCompare(b.contacts?.venue ?? ""));
}

/** Apply decisions from the tab, then rewrite it with the open pairings. */
export async function syncFitSheet(supabase: SupabaseClient): Promise<{ applied: number; open: number; skipped?: string }> {
  if (!sheetsConfigured()) return { applied: 0, open: 0, skipped: "sheets not configured" };
  const titles = await getSheetTitles(SHEET);
  let tab = titles.find((t) => t.title === FIT_TAB);
  if (!tab) {
    await batchUpdate(SHEET, [{ addSheet: { properties: { title: FIT_TAB, gridProperties: { frozenRowCount: 1 } } } }]);
    tab = (await getSheetTitles(SHEET)).find((t) => t.title === FIT_TAB)!;
    await batchUpdate(SHEET, [
      { repeatCell: { range: { sheetId: tab.sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: "userEnteredFormat.textFormat.bold" } },
      { updateDimensionProperties: { range: { sheetId: tab.sheetId, dimension: "COLUMNS", startIndex: 7, endIndex: 8 }, properties: { hiddenByUser: true }, fields: "hiddenByUser" } },
      ...[[0, 110], [1, 210], [2, 260], [3, 150], [4, 520], [5, 300], [6, 230]].map(([i, px]) => ({ updateDimensionProperties: { range: { sheetId: tab!.sheetId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: px }, fields: "pixelSize" } })),
      { repeatCell: { range: { sheetId: tab.sheetId, startRowIndex: 1, startColumnIndex: 4, endColumnIndex: 5 }, cell: { userEnteredFormat: { wrapStrategy: "WRAP", verticalAlignment: "TOP" } }, fields: "userEnteredFormat(wrapStrategy,verticalAlignment)" } },
    ]);
  }
  const [rows] = await batchGet(SHEET, [`'${FIT_TAB}'!A2:H3000`]);
  let applied = 0;
  for (const r of rows ?? []) {
    const call = String(r[0] ?? "").trim().toLowerCase();
    const [contactId, artist] = String(r[7] ?? "").split("|");
    if (!contactId || !artist || !["approve", "drop"].includes(call)) continue;
    await applyCall(supabase, contactId, artist, call as "approve" | "drop");
    applied++;
  }
  const open = await openPairings(supabase);
  const want: Cell[][] = open.map((o) => ["", o.artist, o.contacts?.venue ?? "", [o.contacts?.city, o.contacts?.state].filter(Boolean).join(", "), o.reason ?? "", o.campaign, o.contacts?.email ?? "", `${o.contact_id}|${o.artist}`]);
  const have = (rows ?? []).map((r) => String(r[7] ?? "")).join("\n");
  if (applied || have !== want.map((w) => w[7]).join("\n") || !rows) {
    await batchClear(SHEET, [`'${FIT_TAB}'!A1:H3000`]);
    await batchUpdateValues(SHEET, [{ range: `'${FIT_TAB}'!A1`, values: [HEADER, ...want] }], "RAW");
    await batchUpdate(SHEET, [{ setDataValidation: { range: { sheetId: tab.sheetId, startRowIndex: 1, endRowIndex: Math.max(2, want.length + 1), startColumnIndex: 0, endColumnIndex: 1 }, rule: { condition: { type: "ONE_OF_LIST", values: [{ userEnteredValue: "Approve" }, { userEnteredValue: "Drop" }] }, showCustomUi: true, strict: true } } }]);
  }
  return { applied, open: open.length };
}

export const fitSheetUrl = async () => {
  const t = (await getSheetTitles(SHEET)).find((x) => x.title === FIT_TAB);
  return `https://docs.google.com/spreadsheets/d/${SHEET}/edit${t ? `#gid=${t.sheetId}` : ""}`;
};
