import type { OptionRow } from "./options";

/** "Day by day · <Artist>" tabs (Jayme, Dec 16 2026). The workbook's hover
 * pop-ups hid competing options ("some of them aren't even appearing unless
 * I think to click"), and a calendar grid was the wrong shape: "it's really
 * important for me not to look at a typical calendar view, but to actually
 * look at everything consecutively in a spreadsheet". So: every day from
 * today to the end of the last workbook year, one row per option, the date
 * merged down the day's rows, colour by status, an orange edge where two or
 * more live options share a day. His rules from the preview:
 *   - everything on the sheet, never "+N other leads";
 *   - a Confirmed or own-show day shows only that booking;
 *   - venue names short enough for one line. */

const hex = (h: string) => ({ red: parseInt(h.slice(1, 3), 16) / 255, green: parseInt(h.slice(3, 5), 16) / 255, blue: parseInt(h.slice(5, 7), 16) / 255 });

// status -> [label, rank, ink, fill]
const ST: Record<string, [string, number, string, string]> = {
  "Booked (own show)": ["Own show", 0, "#6a1b9a", "#efe5f7"],
  Confirmed: ["Confirmed", 1, "#137333", "#ddf1e2"],
  Hold: ["Hold", 2, "#1558b0", "#dde9fb"],
  "Offer / open for them": ["Offer", 3, "#b06000", "#fdf0d5"],
  Asked: ["Asked", 4, "#5f6368", "#f1f3f4"],
};
const ORANGE = "#e37400";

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


/** The days to show: live options only, firm bookings alone on their day. */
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

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso + "T12:00:00Z").toLocaleString("en-US", { ...o, timeZone: "UTC" });

/** batchUpdate requests that rewrite the whole tab (values, formats, merges,
 * row heights). The tab must exist; whatever was on it is cleared first. */
export function dayByDayRequests(opts: { artist: string; sheetId: number; rows: OptionRow[]; today: string; end: string; updated: string }): unknown[] {
  const { artist, sheetId, today, end } = opts;
  const days = dayByDayDays(opts.rows);
  type C = Record<string, unknown>;
  const C = (s: string, f: C = {}, tf: C = {}): C => ({ userEnteredValue: { stringValue: s }, userEnteredFormat: { wrapStrategy: "WRAP", verticalAlignment: "MIDDLE", textFormat: { fontFamily: "Roboto", fontSize: 9, ...tf }, ...f } });
  const ink = (h: string) => ({ foregroundColorStyle: { rgbColor: hex(h) } });
  const rows: C[][] = [];
  const merges: [number, number, number, number][] = [];
  const heights: number[] = [];
  const borders: [number, number, boolean][] = [];

  // Legend bar.
  let s = "";
  const runs: C[] = [];
  const put = (t: string, f: C) => { runs.push({ startIndex: s.length, format: f }); s += t; };
  put(`${artist.toUpperCase()} · DAY BY DAY   `, { bold: true, fontSize: 12, ...ink("#1f2a44") });
  for (const [label, , col] of Object.values(ST)) put(`■ ${label}   `, { bold: true, ...ink(col) });
  put("▌ orange edge = 2+ live options   ", { bold: true, ...ink(ORANGE) });
  put(`updated ${opts.updated}`, { italic: true, ...ink("#9aa0a6") });
  rows.push([{ ...C(s), textFormatRuns: runs }]);
  merges.push([0, 1, 0, 8]);
  heights.push(32);
  rows.push(["Date", "", "Status", "Venue", "Where", "Fee", "Where it stands", "Next step"].map((h) => C(h, { backgroundColor: hex("#1f2a44") }, { bold: true, ...ink("#ffffff") })));
  heights.push(24);

  let month = "";
  for (let iso = today; iso <= end; iso = addDays(iso, 1)) {
    if (iso.slice(0, 7) !== month) {
      month = iso.slice(0, 7);
      rows.push([C(fmt(iso, { month: "long", year: "numeric" }).toUpperCase(), { backgroundColor: hex("#e8eaed") }, { bold: true, fontSize: 10, ...ink("#1f2a44") })]);
      merges.push([rows.length - 1, rows.length, 0, 8]);
      heights.push(24);
    }
    const list = days.get(iso) ?? [];
    const dow = new Date(iso + "T12:00:00Z").getUTCDay();
    const label = fmt(iso, { weekday: "short", month: "short", day: "numeric" });
    const contested = list.length >= 2 && ST[list[0].status][1] > 1;
    const top = rows.length;
    const n = Math.max(1, list.length);
    for (let i = 0; i < n; i++) {
      const o = list[i];
      const lead = list[0] ? ST[list[0].status] : null;
      const dateCell = i === 0
        ? C(label + (contested ? `\n${list.length} options` : ""), { backgroundColor: hex(contested ? "#fff4e0" : lead ? lead[3] : "#ffffff"), verticalAlignment: "TOP" }, { bold: dow === 5 || dow === 6 || list.length > 0, ...ink(contested ? "#b06000" : "#3c4043") })
        : C("");
      const edge = C("", { backgroundColor: hex(contested ? ORANGE : lead ? lead[2] : "#ffffff") });
      if (!o) {
        rows.push([dateCell, edge]);
        heights.push(18);
        continue;
      }
      const [lab, , col, fill] = ST[o.status];
      const note = o.note.slice(0, 300);
      rows.push([
        dateCell,
        edge,
        C(lab, { backgroundColor: hex(fill), horizontalAlignment: "CENTER" }, { bold: true, ...ink(col) }),
        C(shortVenue(o.venue), {}, { bold: true, ...ink(col) }),
        C(o.where),
        C(o.fee.replace(/(\d),(\d{3})/g, "$1$2")),
        C(note, {}, ink("#5f6368")),
        C(o.next.slice(0, 150), {}, ink("#5f6368")),
      ]);
      heights.push(note.length > 62 ? 32 : 21);
    }
    if (n > 1) merges.push([top, top + n, 0, 1], [top, top + n, 1, 2]);
    borders.push([top, top + n, dow === 1]);
  }

  const line = (c: string, style = "SOLID") => ({ style, colorStyle: { rgbColor: hex(c) } });
  const range = (r0: number, r1: number, c0 = 0, c1 = 8) => ({ sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
  const reqs: unknown[] = [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { rowCount: rows.length + 10, columnCount: 8, frozenRowCount: 2, hideGridlines: true } }, fields: "gridProperties(rowCount,columnCount,frozenRowCount,hideGridlines)" } },
    { unmergeCells: { range: { sheetId } } },
    { updateCells: { range: { sheetId }, fields: "userEnteredValue,userEnteredFormat,textFormatRuns,note" } },
    { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: rows.map((r) => ({ values: r })), fields: "userEnteredValue,userEnteredFormat,textFormatRuns" } },
    ...[96, 6, 78, 250, 140, 90, 330, 200].map((px, i) => ({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: px }, fields: "pixelSize" } })),
    ...merges.map(([r0, r1, c0, c1]) => ({ mergeCells: { range: range(r0, r1, c0, c1), mergeType: "MERGE_ALL" } })),
    ...borders.map(([r0, r1, monday]) => ({ updateBorders: { range: range(r0, r1), top: monday ? line("#9aa0a6", "SOLID_MEDIUM") : line("#e0e0e0"), innerHorizontal: line("#f1f3f4") } })),
  ];
  // Row heights, as runs of equal height.
  for (let i = 0; i < heights.length; ) {
    let j = i;
    while (j < heights.length && heights[j] === heights[i]) j++;
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: "ROWS", startIndex: i, endIndex: j }, properties: { pixelSize: heights[i] }, fields: "pixelSize" } });
    i = j;
  }
  return reqs;
}

/** What the tab shows, for skipping a rewrite when nothing changed. */
export function dayByDayKey(rows: OptionRow[], today: string, end: string): string {
  const days = dayByDayDays(rows);
  return JSON.stringify([today, end, [...days].map(([iso, l]) => [iso, l.map((r) => [r.status, r.venue, r.where, r.fee, r.note.slice(0, 300), r.next.slice(0, 150)])])]);
}
