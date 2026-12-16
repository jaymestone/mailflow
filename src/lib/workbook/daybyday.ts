import { sameVenue } from "./plan";
import type { OptionRow } from "./options";

/** "Day by day · <Artist>" tabs (Jayme, Dec 16 2026). They replaced the
 * workbooks as the view Jayme and the artists read. The workbook's hover
 * pop-ups hid competing options ("some of them aren't even appearing unless
 * I think to click"), and a calendar grid was the wrong shape: "it's really
 * important for me not to look at a typical calendar view, but to actually
 * look at everything consecutively in a spreadsheet". So: every day from
 * today to the end of the last workbook year, one row per option, the date
 * merged down the day's rows, colour by status, an orange edge where two or
 * more live options share a day. His rules:
 *   - everything on the sheet, never "+N other leads";
 *   - a Confirmed, own-show or unavailable day shows only that;
 *   - venue names short enough for one line;
 *   - the tab is generated, never edited: Jayme's copy has an Action
 *     dropdown (Remove / Hold / Confirmed) that the next pass applies;
 *     artists get a read-only copy and add their own dates on "My dates". */

const hex = (h: string) => ({ red: parseInt(h.slice(1, 3), 16) / 255, green: parseInt(h.slice(3, 5), 16) / 255, blue: parseInt(h.slice(5, 7), 16) / 255 });

// status -> [label, rank, ink, fill]
const ST: Record<string, [string, number, string, string]> = {
  "Booked (own show)": ["Own show", 0, "#6a1b9a", "#efe5f7"],
  Unavailable: ["Unavailable", 0, "#5f6368", "#e0e0e0"],
  Confirmed: ["Confirmed", 1, "#137333", "#ddf1e2"],
  Hold: ["Hold", 2, "#1558b0", "#dde9fb"],
  "Offer / open for them": ["Offer", 3, "#b06000", "#fdf0d5"],
  Asked: ["Asked", 4, "#5f6368", "#f1f3f4"],
};
const ORANGE = "#e37400";
export const ACTIONS = ["Remove", "Hold", "Confirmed"] as const;
/** What an untouched Action cell shows: a blank dropdown only shows its
 * arrow on hover, and Jayme couldn't find it ("I don't see an action
 * button"). Picking it again means "no change". */
export const NO_ACTION = "▾ change";
export type Override = { artist: string; iso: string; venue: string; action: (typeof ACTIONS)[number]; at: string };

export function dayByDayTab(artist: string): string {
  return `Day by day · ${artist.replace(/^The\s+/, "")}`;
}

const ALIAS: [RegExp, string][] = [
  [/^Charles H\. Wright Museum/, "Charles H. Wright Museum"],
  [/^Town of Leland/, "Town of Leland"],
  [/^Kitsap Fair/, "Kitsap Fair & Stampede"],
];

/** One line in a 250px column: drop parentheticals, a leading "The", any
 * " — subtitle", then cut at a word boundary under ~36 characters. */
export function shortVenue(v: string): string {
  for (const [re, name] of ALIAS) if (re.test(v)) return name;
  let x = v.replace(/\s*\([^)]*\)/g, "").replace(/^The /, "").split(/ — | – | - |: /)[0].trim();
  if (x.length > 38) {
    let out = "";
    for (const w of x.split(" ")) {
      if ((out + " " + w).trim().length > 36) break;
      out = (out + " " + w).trim();
    }
    x = out.replace(/[,&]$|\b(and|of|at|in|the|for)$/i, "").trim();
  }
  return x || v;
}

/** Jayme's Action picks, applied to the computed options. "none" is the
 * no-date-yet list. */
export function applyOverrides(rows: OptionRow[], overrides: Override[]): OptionRow[] {
  const out: OptionRow[] = [];
  for (const r of rows) {
    const o = [...overrides].reverse().find((x) => x.iso === r.iso && (x.venue === r.venue || sameVenue(x.venue, r.venue)));
    if (o?.action === "Remove") continue;
    if (o?.action === "Hold" || o?.action === "Confirmed") out.push({ ...r, status: o.action, rank: o.action === "Hold" ? 2 : 1, off: false });
    else out.push(r);
  }
  return out;
}

/** The days to show: live options only, firm days alone. */
export function dayByDayDays(rows: OptionRow[]): Map<string, OptionRow[]> {
  const out = new Map<string, OptionRow[]>();
  for (const r of rows) {
    if (r.off || !ST[r.status]) continue;
    out.set(r.iso, [...(out.get(r.iso) ?? []), r]);
  }
  for (const [iso, list] of out) {
    list.sort((a, b) => ST[a.status][1] - ST[b.status][1] || a.venue.localeCompare(b.venue));
    const firm = list.filter((r) => ST[r.status][1] <= 1);
    if (firm.length) out.set(iso, firm);
  }
  return out;
}

/** A venue with no date yet (the workbook's bottom list). */
export type Undated = { when: string; status: string; venue: string; where: string; fee: string; note: string };

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso + "T12:00:00Z").toLocaleString("en-US", { ...o, timeZone: "UTC" });
/** "$3,000" -> "$3000": no comma up to four digits (Jayme, Dec 16 2026). */
export const plainFee = (f: string) => (/^\d+(\.\d+)?$/.test(f.trim()) ? "$" + Math.round(Number(f)) : f).replace(/(?<![\d,])(\d),(\d{3})(?![\d,])/g, "$1$2");
const undatedStatus = (s: string) => (/hold/i.test(s) ? "Hold" : /confirm/i.test(s) ? "Confirmed" : /offer/i.test(s) ? "Offer / open for them" : "Asked");

/** batchUpdate requests that rewrite the whole tab (values, formats, merges,
 * row heights, the Action dropdowns). The tab must exist; whatever was on it
 * is cleared first. `editable` is Jayme's copy: an Action column on the left
 * and a hidden key column on the right. */
export function dayByDayRequests(opts: { artist: string; sheetId: number; rows: OptionRow[]; undated?: Undated[]; available?: Map<string, string>; today: string; end: string; updated: string; editable?: boolean }): unknown[] {
  const { artist, sheetId, today, end } = opts;
  const ed = opts.editable !== false;
  const off = ed ? 1 : 0; // column shift for the Action column
  const width = 8 + off + (ed ? 1 : 0); // + hidden key
  const days = dayByDayDays(opts.rows);
  type C = Record<string, unknown>;
  const C = (s: string, f: C = {}, tf: C = {}): C => ({ userEnteredValue: { stringValue: s }, userEnteredFormat: { wrapStrategy: "WRAP", verticalAlignment: "MIDDLE", horizontalAlignment: "LEFT", textFormat: { fontFamily: "Roboto", fontSize: 9, ...tf }, ...f } });
  const ink = (h: string) => ({ foregroundColorStyle: { rgbColor: hex(h) } });
  const actionCell = (): C => ({ ...C(NO_ACTION, { backgroundColor: hex("#f1f3f4") }, ink("#5f6368")), dataValidation: { condition: { type: "ONE_OF_LIST", values: [NO_ACTION, ...ACTIONS].map((v) => ({ userEnteredValue: v })) }, strict: true, showCustomUi: true } });
  const rows: C[][] = [];
  const merges: [number, number, number, number][] = [];
  const heights: number[] = [];
  const borders: [number, number, boolean][] = [];
  const full = (r: C[]) => (ed ? [C(""), ...r] : r);

  // Legend bar.
  let s = "";
  const runs: C[] = [];
  const put = (t: string, f: C) => { runs.push({ startIndex: s.length, format: f }); s += t; };
  put(`${artist.toUpperCase()} · DAY BY DAY   `, { bold: true, fontSize: 12, ...ink("#1f2a44") });
  for (const [label, , col] of Object.values(ST)) put(`■ ${label}   `, { bold: true, ...ink(col) });
  put("▌ orange edge = 2+ live options   ", { bold: true, ...ink(ORANGE) });
  put(`updated ${opts.updated}`, { italic: true, ...ink("#9aa0a6") });
  rows.push([{ ...C(s), textFormatRuns: runs }]);
  merges.push([0, 1, 0, width]);
  heights.push(32);
  const head = ["Date", "", "Status", "Venue", "Where", "Fee", "Where it stands", "Next step"];
  rows.push([...(ed ? ["Action"] : []), ...head, ...(ed ? ["key"] : [])].map((h) => C(h, { backgroundColor: hex("#1f2a44") }, { bold: true, ...ink("#ffffff") })));
  heights.push(24);

  const optionCells = (o: OptionRow, status: string, venue: string): C[] => {
    const [lab, , col, fill] = ST[status];
    const note = o.note.slice(0, 300);
    return [
      C(lab, { backgroundColor: hex(fill) }, { bold: true, ...ink(col) }),
      C(venue === lab ? "" : shortVenue(venue), {}, { bold: true, ...ink(col) }),
      C(o.where),
      C(plainFee(o.fee)),
      C(note, {}, ink("#5f6368")),
      C(o.next.slice(0, 150), {}, ink("#5f6368")),
    ];
  };

  let month = "";
  for (let iso = today; iso <= end; iso = addDays(iso, 1)) {
    if (iso.slice(0, 7) !== month) {
      month = iso.slice(0, 7);
      rows.push([C(fmt(iso, { month: "long", year: "numeric" }).toUpperCase(), { backgroundColor: hex("#e8eaed") }, { bold: true, fontSize: 10, ...ink("#1f2a44") })]);
      merges.push([rows.length - 1, rows.length, 0, width]);
      heights.push(24);
    }
    const list = days.get(iso) ?? [];
    const dow = new Date(iso + "T12:00:00Z").getUTCDay();
    const label = fmt(iso, { weekday: "short", month: "short", day: "numeric" });
    const contested = list.length >= 2 && ST[list[0].status][1] > 1;
    const top = rows.length;
    const n = Math.max(1, list.length);
    const lead = list[0] ? ST[list[0].status] : null;
    for (let i = 0; i < n; i++) {
      const o = list[i];
      const dateCell = i === 0
        ? C(label + (contested ? `\n${list.length} options` : ""), { backgroundColor: hex(contested ? "#fff4e0" : lead ? lead[3] : "#ffffff"), verticalAlignment: "TOP" }, { bold: dow === 5 || dow === 6 || list.length > 0, ...ink(contested ? "#b06000" : "#3c4043") })
        : C("");
      const edge = C("", { backgroundColor: hex(contested ? ORANGE : lead ? lead[2] : "#ffffff") });
      if (!o) {
        const avail = opts.available?.get(iso);
        rows.push(full(avail ? [dateCell, edge, C(""), C(avail.slice(0, 120), {}, { italic: true, ...ink("#137333") })] : [dateCell, edge]));
        heights.push(18);
        continue;
      }
      rows.push([...(ed ? [actionCell()] : []), dateCell, edge, ...optionCells(o, o.status, o.venue), ...(ed ? [C(`${iso}|${o.venue}`)] : [])]);
      heights.push(o.note.length > 62 ? 32 : 21);
    }
    if (n > 1) merges.push([top, top + n, off, off + 1], [top, top + n, off + 1, off + 2]);
    borders.push([top, top + n, dow === 1]);
  }

  // Venues talking with no date yet.
  const undated = (opts.undated ?? []).filter((u) => u.venue);
  if (undated.length) {
    rows.push([C("NO DATE YET · venues in touch without a date", { backgroundColor: hex("#e8eaed") }, { bold: true, fontSize: 10, ...ink("#1f2a44") })]);
    merges.push([rows.length - 1, rows.length, 0, width]);
    heights.push(24);
    for (const u of undated) {
      const st = undatedStatus(u.status);
      const o: OptionRow = { iso: "none", status: st, venue: u.venue, where: u.where, fee: u.fee, note: u.note, next: "", last: "", link: "", rank: 4, off: false };
      rows.push([...(ed ? [actionCell()] : []), C(u.when.slice(0, 60), { verticalAlignment: "TOP" }, ink("#3c4043")), C("", { backgroundColor: hex(ST[st][2]) }), ...optionCells(o, st, u.venue), ...(ed ? [C(`none|${u.venue}`)] : [])]);
      heights.push(u.note.length > 62 || u.when.length > 18 ? 32 : 21);
      borders.push([rows.length - 1, rows.length, false]);
    }
  }

  const line = (c: string, style = "SOLID") => ({ style, colorStyle: { rgbColor: hex(c) } });
  const range = (r0: number, r1: number, c0 = 0, c1 = width) => ({ sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
  const widths = [...(ed ? [70] : []), 96, 6, 78, 250, 140, 90, 330, 200, ...(ed ? [60] : [])];
  const reqs: unknown[] = [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { rowCount: rows.length + 10, columnCount: width, frozenRowCount: 2, hideGridlines: true } }, fields: "gridProperties(rowCount,columnCount,frozenRowCount,hideGridlines)" } },
    { unmergeCells: { range: { sheetId } } },
    { updateCells: { range: { sheetId }, fields: "userEnteredValue,userEnteredFormat,textFormatRuns,note,dataValidation" } },
    // Everything left-aligned, including anything typed in later.
    { repeatCell: { range: { sheetId }, cell: { userEnteredFormat: { horizontalAlignment: "LEFT", numberFormat: { type: "TEXT" } } }, fields: "userEnteredFormat(horizontalAlignment,numberFormat)" } },
    { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: rows.map((r) => ({ values: r })), fields: "userEnteredValue,userEnteredFormat,textFormatRuns,dataValidation" } },
    ...widths.map((px, i) => ({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: px }, fields: "pixelSize" } })),
    ...(ed ? [{ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: width - 1, endIndex: width }, properties: { hiddenByUser: true }, fields: "hiddenByUser" } }] : []),
    ...merges.map(([r0, r1, c0, c1]) => ({ mergeCells: { range: range(r0, r1, c0, c1), mergeType: "MERGE_ALL" } })),
    ...borders.map(([r0, r1, monday]) => ({ updateBorders: { range: range(r0, r1), top: monday ? line("#9aa0a6", "SOLID_MEDIUM") : line("#e0e0e0"), innerHorizontal: line("#f1f3f4") } })),
  ];
  for (let i = 0; i < heights.length; ) {
    let j = i;
    while (j < heights.length && heights[j] === heights[i]) j++;
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: "ROWS", startIndex: i, endIndex: j }, properties: { pixelSize: heights[i] }, fields: "pixelSize" } });
    i = j;
  }
  return reqs;
}

/** What the tab shows, for skipping a rewrite when nothing changed. */
export function dayByDayKey(rows: OptionRow[], undated: Undated[], today: string, end: string, available: Map<string, string> = new Map()): string {
  const days = dayByDayDays(rows);
  return JSON.stringify([4, today, end, [...available], [...days].map(([iso, l]) => [iso, l.map((r) => [r.status, r.venue, r.where, r.fee, r.note.slice(0, 300), r.next.slice(0, 150)])]), undated]);
}
