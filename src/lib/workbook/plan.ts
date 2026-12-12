/** Pure decisions for the booking spreadsheet: where a lead goes on an
 * artist's workbook, how dates and venue names compare, and what a Master
 * booking says. No I/O here, so every rule is testable. See tick.ts for the
 * pass that reads the sheet, applies these, and writes back. */

import type { Cell } from "./sheets";

export const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export const norm = (s: unknown) =>
  String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]/g, "");

/** One venue under two spellings: "Roxbury Arts Group" and "Roxbury Arts
 * Group (Fiddlers festival)" -- one name containing the other counts. */
export function sameVenue(a: unknown, b: unknown): boolean {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x)));
}

/** "CPAC" for "Community Performing Arts Center": an all-caps short name
 * made of the other's initials. Only ever used together with a matching
 * city, never on its own. */
export function initialsMatch(a: string, b: string): boolean {
  if (sameVenue(a, b)) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const letters = short.replace(/\s/g, "");
  if (!/^[A-Z&]{3,6}$/.test(letters)) return false;
  const initials = long.split(/[^A-Za-z]+/).filter((w) => w && !/^(the|of|and|at|for)$/i.test(w)).map((w) => w[0].toUpperCase()).join("");
  return initials.startsWith(letters.replace(/[^A-Z]/g, "").slice(0, 2));
}

/** Master's date text -> [startISO, endISO]: "Mar 17, 2027", "Aug 7-8, 2027",
 * "Sept 12, 2027", "July 30-Aug 2, 2027". Null when unreadable. */
export function parseMasterDate(text: string): [string, string] | null {
  const m = text.trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:\s*[-–]\s*(?:([A-Za-z]{3})[a-z]*\.?\s+)?(\d{1,2}))?,?\s*(\d{4})/);
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1].toLowerCase());
  const mo2 = m[3] ? MONTHS.indexOf(m[3].toLowerCase()) : mo;
  if (mo < 0 || mo2 < 0) return null;
  const iso = (mi: number, d: string) => `${m[5]}-${String(mi + 1).padStart(2, "0")}-${d.padStart(2, "0")}`;
  return [iso(mo, m[2]), iso(mo2, m[4] ?? m[2])];
}

export function eachDay(start: string, end: string | null): string[] {
  const out: string[] = [];
  for (let t = Date.parse(start + "T00:00:00Z"); t <= Date.parse((end ?? start) + "T00:00:00Z") && out.length < 21; t += 864e5)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Sheets date serial (days since 1899-12-30) <-> ISO date. */
export const serialToIso = (n: number) => new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 864e5).toISOString().slice(0, 10);

export const fmtDay = (iso: string) =>
  new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
export const fmtRange = (d: { start: string; end: string | null }) =>
  d.end && d.end !== d.start ? `${fmtDay(d.start)} – ${fmtDay(d.end)}, ${d.start.slice(0, 4)}` : `${fmtDay(d.start)}, ${d.start.slice(0, 4)}`;
// No thousands comma: "$3000" (Jayme, Dec 5 2026).
export const money = (n: number | null | undefined) => (n == null ? "" : `$${Math.round(n)}`);

export const STATUS_FOR_KIND: Record<string, string> = { confirmed: "Confirmed", hold: "Hold", offered: "Inquiry", asked_about: "Inquiry" };

export type Booking = { status: string; artist: string; dateText: string; range: [string, string] | null; venue: string; city: string; state: string };

const STATES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE",
  "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA",
  kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
  alberta: "AB", "british columbia": "BC", manitoba: "MB", "new brunswick": "NB", "newfoundland and labrador": "NL", "nova scotia": "NS",
  ontario: "ON", "prince edward island": "PE", quebec: "QC", saskatchewan: "SK", yukon: "YT",
};

/** Master's Venue Address -> city and state, from Jayme's hand-entered
 * "Medical Lake, WA" or Contract Engine's appended "12 Main St, Mars Hill,
 * North Carolina 28754". A trailing country and a ZIP/postcode are dropped.
 * (Same rules as contract-engine/src/master-rows.js.) */
export function cityStateFromAddress(address: unknown): { city: string; state: string } {
  let parts = String(address ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (parts.length > 2 && /^[A-Za-z][A-Za-z .]{3,}$/.test(parts[parts.length - 1]) && !STATES[parts[parts.length - 1].toLowerCase()]) parts = parts.slice(0, -1);
  if (parts.length < 2) return { city: parts[0] ?? "", state: "" };
  const last = parts[parts.length - 1].replace(/\s+[A-Z]?\d[\dA-Z -]*$/, "").trim();
  return { city: parts[parts.length - 2], state: STATES[last.toLowerCase()] ?? last };
}

export function readBookings(masterRows: Cell[][]): Booking[] {
  return masterRows
    .filter((r) => r[0] && !/cancel/i.test(String(r[0])) && r[1] && r[3])
    .map((r) => {
      const { city, state } = cityStateFromAddress(r[6]);
      return { status: String(r[0]), artist: String(r[1]).trim(), dateText: String(r[2] ?? ""), range: parseMasterDate(String(r[2] ?? "")), venue: String(r[3]).trim(), city, state };
    });
}

/** An artist's workbook tab, as the plan sees it: its rows, and where each
 * day of the year lives (found by the date in column A, so a row Jayme
 * inserts never shifts a lead onto the wrong day). Mutated as leads are
 * placed, so two leads in one pass never share a row. */
export type Workbook = { tab: string; grid: Cell[][]; rowOfIso: Map<string, number> };

export function toWorkbook(tab: string, grid: Cell[][]): Workbook {
  // Only the calendar above the "no date yet" section: a lead's timing down
  // there can itself be a date ("Sun, Oct 10, 2027", or a past year), and
  // read as a day row it turned into a phantom Routing stop.
  const rowOfIso = new Map<string, number>();
  for (let i = 1; i < grid.length; i++) {
    const a = grid[i]?.[0];
    if (typeof a === "string" && /INTERESTED VENUES|^Target Window$/i.test(a.trim())) break;
    if (typeof a === "number") rowOfIso.set(serialToIso(a), i + 1);
  }
  return { tab, grid, rowOfIso };
}

const cell = (wb: Workbook, row: number, col: number) => String(wb.grid[row - 1]?.[col] ?? "").trim();

/** Jayme's own marker for a day he wants filled ("Fill in" in the venue
 * column, Nov 2026) -- an open day, not a booking. Treated as taken, it sent
 * every North Carolina reply about Apr 9-11 to "no date yet". */
export const isPlaceholder = (v: unknown) => /^(fill( in)?|open|tbd|\?+)$/i.test(String(v ?? "").trim());
const venueAt = (wb: Workbook, row: number) => (isPlaceholder(cell(wb, row, 2)) ? "" : cell(wb, row, 2));

/** A day the band can't take (Jayme, Nov 19 2026: interest and offers kept
 * landing on Little Mercies' Apr 8 and Apr 10, which were already their own
 * shows, and the own show disappeared under them). Blocked when the artist
 * marked the day in H ("Booked (own show)" / "Unavailable"), or the row is a
 * Confirmed booking. Returns how to name it, or "". */
export function blockedDay(wb: Workbook, row: number): string {
  const avail = cell(wb, row, 7);
  if (/booked|unavailable/i.test(avail)) {
    if (/unavailable/i.test(avail)) return "artist unavailable";
    const what = [cell(wb, row, 9), cell(wb, row, 8)].filter(Boolean).join(", ");
    return `own show${what ? `: ${what}` : ""}`;
  }
  // Since Dec 5 2026 the column takes free text ("Tentative", "teaching"...):
  // anything the artist wrote there means the day isn't free.
  if (avail) return `artist: ${avail}${cell(wb, row, 8) ? ` (${cell(wb, row, 8)})` : ""}`;
  if (/^confirmed$/i.test(cell(wb, row, 1)) && venueAt(wb, row)) return `booked: ${venueAt(wb, row)}`;
  return "";
}
/** What already occupies a day: another venue, or a blocked day. */
const takenAt = (wb: Workbook, row: number) => {
  const b = blockedDay(wb, row);
  return b ? b : venueAt(wb, row);
};

/** The first row of the "no date yet" section that is free. */
function nextBottomRow(wb: Workbook): number {
  const header = wb.grid.findIndex((r) => /^Target Window$/i.test(String(r[0] ?? "").trim()));
  let row = header >= 0 ? header + 2 : Math.max(...[...wb.rowOfIso.values(), 1]) + 4;
  while (wb.grid[row - 1]?.some((v) => String(v ?? "").trim())) row++;
  return row;
}

function setRow(wb: Workbook, row: number, fromCol: number, values: Cell[]) {
  while (wb.grid.length < row) wb.grid.push([]);
  const r = wb.grid[row - 1];
  values.forEach((v, i) => (r[fromCol + i] = v));
}

export type Lead = {
  venue: string;
  city: string;
  state: string;
  fee: number | null;
  artists: string[];
  dates: { start: string; end: string | null; kind: string; artist?: string | null }[];
  window: string | null;
  interest: string;
  routingArea: string | null;
  note: string;
  nextStep: string | null;
  /** The artist note/nextStep belong to; null = every artist on the lead. */
  noteArtist?: string | null;
};

/**
 * The lead as one artist's workbook should see it. A thread about two artists
 * carries one terms note; when it belongs to the other artist, this artist's
 * row gets no note (Mineral Point, Dec 12 2026: the Little Mercies' "$3500
 * agreed" showed on Summer Camargo's Sep 11 hold).
 */
export function leadFor(lead: Lead, artist: string): Lead {
  if (!lead.noteArtist || lead.noteArtist === artist || !lead.artists.includes(lead.noteArtist)) return lead;
  return { ...lead, note: "", nextStep: null, fee: null };
}

export type Placement =
  | { artist: string; tab: string; row: number; venue: string; note: string; kind: "dated" | "undated" }
  | { artist: string; kind: "exists" | "booked" | "withdrawn"; venue: string };

export type Write = { range: string; values: Cell[][] };

/** Where one lead goes on one artist's workbook, the first time.
 *
 * - A venue already on the sheet under any spelling stays Jayme's entry.
 * - A venue with an upcoming booking in Master is a stale thread (CPAC's
 *   "holding pattern" email after the show was confirmed), unless the
 *   reply plainly looks past that booking.
 * - Dates go on their day rows only if every day is free; otherwise the
 *   whole lead goes to "no date yet" with a note saying which days clash.
 */
export function placeLead(opts: { artist: string; wb: Workbook; lead: Lead; bookings: Booking[]; today: string }): { placement: Placement; writes: Write[] } {
  const { artist, wb, lead, bookings, today } = opts;
  const present = wb.grid.find((r, i) => i > 0 && sameVenue(r[2], lead.venue));
  if (present) return { placement: { artist, kind: "exists", venue: lead.venue }, writes: [] };

  const booked = bookings.find(
    (b) =>
      b.artist === artist &&
      (sameVenue(b.venue, lead.venue) || (lead.city && norm(b.city) === norm(lead.city) && norm(b.state) === norm(lead.state) && initialsMatch(b.venue, lead.venue))),
  );
  if (booked && booked.range && booked.range[1] >= today && !lead.window && lead.interest !== "talk_later")
    return { placement: { artist, kind: "booked", venue: lead.venue }, writes: [] };
  const bookedNote = booked ? `Booked: ${booked.venue} ${booked.dateText}` : "";

  // A fee on a thread about two artists is the thread's total, not this one's.
  const fee = lead.artists.length > 1 ? "" : money(lead.fee);
  const note = joinNote(bookedNote, lead.note, nextPart(lead.nextStep));
  // A "confirmed" date that is really another venue's booking -- the pitch
  // said "booked at Blue Waters Aug 7-8" and the summariser read it as this
  // venue's date -- would block those days and push the lead to the bottom.
  const mine = lead.dates.filter(
    (d) =>
      d.kind !== "declined" &&
      (!d.artist || d.artist === artist) &&
      !(d.kind === "confirmed" && bookings.some((b) => b.artist === artist && b.range && b.range[0] <= (d.end ?? d.start) && d.start <= b.range[1] && !sameVenue(b.venue, lead.venue))),
  );
  const taken: string[] = [];
  const writes: Write[] = [];
  let firstRow = 0;
  // More than three separate options is a menu. It used to stay in "no date
  // yet", which hid Falcon Bowl's seven October dates from Jayme (Nov 14).
  // Now a menu fills only the days that are free, each marked as one option;
  // taken days keep their venue and the rest show in K and Date Options.
  const menu = mine.length > 3 ? `1 of ${mine.length} dates` : "";
  for (const d of mine) {
    const days = eachDay(d.start, d.end).filter((iso) => wb.rowOfIso.has(iso));
    if (!days.length) continue;
    const busy = days.filter((iso) => takenAt(wb, wb.rowOfIso.get(iso)!));
    if (busy.length) {
      taken.push(...busy.map((iso) => fmtDay(iso)));
      continue;
    }
    days.forEach((iso, i) => {
      const row = wb.rowOfIso.get(iso)!;
      const values: Cell[] = [STATUS_FOR_KIND[d.kind] ?? "Inquiry", lead.venue, lead.city, lead.state, i === 0 && !firstRow ? fee : "", i === 0 && !firstRow ? joinNote(bookedNote, lead.note, menu, nextPart(lead.nextStep)) : ""];
      setRow(wb, row, 1, values);
      writes.push({ range: `'${wb.tab}'!B${row}:G${row}`, values: [values] });
      if (!firstRow) firstRow = row;
    });
  }
  if (firstRow) return { placement: { artist, tab: wb.tab, row: firstRow, venue: lead.venue, note: joinNote(bookedNote, lead.note, menu, nextPart(lead.nextStep)), kind: "dated" }, writes };

  const when = [...mine.map(fmtRange), lead.window ?? "", lead.interest === "if_routing" ? `If routing near ${lead.routingArea ?? lead.city}` : ""]
    .filter(Boolean)
    .join(" · ");
  const fullNote = taken.length ? joinNote(bookedNote, lead.note, `taken: ${taken.join(", ")}`, nextPart(lead.nextStep)) : note;
  const row = nextBottomRow(wb);
  // Inquiry, not Prospective: the venue has expressed interest. Prospective
  // is Jayme's own word for a possibility he spotted, with no interest
  // expressed yet (his definitions, 2026-10-08), so this never writes it.
  const values: Cell[] = [when || "No date yet", "Inquiry", lead.venue, lead.city, lead.state, fee, fullNote];
  setRow(wb, row, 0, values);
  return {
    placement: { artist, tab: wb.tab, row, venue: lead.venue, note: fullNote, kind: "undated" },
    writes: [{ range: `'${wb.tab}'!A${row}:G${row}`, values: [values] }],
  };
}

/** Moves a lead this pipeline put in "no date yet" onto its day rows, once
 * the thread has turned into an offer or a hold (Jayme, 2026-11-06: the
 * workbooks "don't seem updated" -- every West Coast offer that came in after
 * a venue's first reply was still sitting at the bottom). Only firm dates
 * (hold / offered) of three days or fewer move: "open Aug 12-30" stays a
 * note, not 19 rows. The old row is cleared only if Jayme hasn't touched it;
 * if he has, or the days are taken, nothing changes. */
export function promoteLead(opts: { artist: string; wb: Workbook; prior: Extract<Placement, { row: number }>; lead: Lead; bookings: Booking[]; today: string }): { placement: Placement; writes: Write[] } | null {
  const { artist, wb, prior, lead, bookings, today } = opts;
  if (prior.kind !== "undated") return null;
  const old = wb.grid[prior.row - 1] ?? [];
  if (!sameVenue(old[2], prior.venue) || String(old[6] ?? "") !== prior.note) return null;
  const dates = lead.dates.filter((d) => (d.kind === "hold" || d.kind === "offered") && eachDay(d.start, d.end).length <= 3);
  // A menu of options ("Aug 11, 12, 19, 22, 25 or 26") isn't a date: spread
  // over the calendar it pushed real offers off their days (Porter, Nov 6).
  // Up to three days, or a menu of single dates (filled where free, see placeLead).
  const total = dates.reduce((n, d) => n + eachDay(d.start, d.end).length, 0);
  const isMenu = dates.length > 3 && dates.length <= 12 && total <= 16 && dates.every((d) => eachDay(d.start, d.end).length <= 2);
  if (!dates.length || (total > 3 && !isMenu)) return null;
  const snapshot = wb.grid.map((r) => (r ? [...r] : r));
  wb.grid[prior.row - 1] = [];
  const res = placeLead({ artist, wb, lead: { ...lead, dates }, bookings, today });
  if (res.placement.kind !== "dated") {
    wb.grid.splice(0, wb.grid.length, ...snapshot);
    return null;
  }
  res.writes.push({ range: `'${wb.tab}'!A${prior.row}:G${prior.row}`, values: [["", "", "", "", "", "", ""]] });
  return res;
}

/** Workbook notes are terse fragments joined by " · " (Jayme, Nov 19:
 * "money first, offer or quote, maybe the next step ... I don't want to
 * read a whole sentence"). */
export const joinNote = (...parts: (string | null | undefined)[]): string => parts.map((p) => (p ?? "").trim()).filter(Boolean).join(" · ");
export const nextPart = (step?: string | null): string => (step?.trim() ? `next: ${step.trim()}` : "");
/** The parts of a note the pipeline added itself (a Master booking, a date
 * menu, days already taken), carried over when the summary part refreshes. */
export function carriedParts(note: string): { booked: string; extra: string[] } {
  const parts = note.split(" · ");
  return {
    booked: parts.find((p) => p.startsWith("Booked: ")) ?? "",
    extra: parts.filter((p) => /^1 of \d+ dates$|^taken: /.test(p)),
  };
}

/** Takes a lead back off the sheet once the venue has passed (Lake City
 * Arts, Nov 6: still an Inquiry on Charlie's July 14 a week after Ingrid
 * said no). Only rows this pipeline wrote and Jayme hasn't touched are
 * cleared -- judged by the first row's note being exactly what was written;
 * day rows after the first carry the venue but no note. */
export function withdrawLead(wb: Workbook, p: Extract<Placement, { row: number }>): Write[] {
  const first = wb.grid[p.row - 1] ?? [];
  if (!sameVenue(first[2], p.venue) || String(first[6] ?? "") !== p.note) return [];
  if (p.kind === "undated") {
    wb.grid[p.row - 1] = [];
    return [{ range: `'${wb.tab}'!A${p.row}:G${p.row}`, values: [["", "", "", "", "", "", ""]] }];
  }
  const writes: Write[] = [];
  for (const row of wb.rowOfIso.values()) {
    const r = wb.grid[row - 1] ?? [];
    if (!sameVenue(r[2], p.venue) || !/^(Inquiry|Hold)$/.test(String(r[1] ?? ""))) continue;
    if (row !== p.row && String(r[6] ?? "").trim()) continue;
    for (let c = 1; c <= 6; c++) r[c] = "";
    writes.push({ range: `'${wb.tab}'!B${row}:G${row}`, values: [["", "", "", "", "", ""]] });
  }
  return writes;
}

/** Refreshes the note on a row this pipeline wrote earlier -- but only while
 * the row still holds that venue and the note is exactly what was written.
 * Anything Jayme changed, moved or deleted is his, and stays. */
export function refreshNote(wb: Workbook, p: Extract<Placement, { row: number }>, newNote: string): Write | null {
  if (newNote === p.note) return null;
  const row = wb.grid[p.row - 1] ?? [];
  if (!sameVenue(row[2], p.venue) || String(row[6] ?? "") !== p.note) return null;
  row[6] = newNote;
  return { range: `'${wb.tab}'!G${p.row}`, values: [[newNote]] };
}

/** One venue's date for one artist, for the "on / off the table" columns. */
export type TableEntry = { venue: string; start: string; end: string | null; kind: string; fee: number | null; off: false | "passed" | "not now"; city?: string; state?: string; note?: string };

const KIND_LABEL: Record<string, string> = { confirmed: "confirmed", hold: "hold", offered: "open for them", asked_about: "asked" };
/** Longer than this is a season ("April 2027"), not a date to show per day.
 * A range only asked about is usually the pitch's own window ("between
 * April 1 and 15"), so it shows only when it's a few days. */
const maxTableDays = (kind: string) => (kind === "asked_about" || kind === "declined" ? 4 : 15);

/** Columns K:L of a workbook's calendar, rebuilt in full each pass (Jayme,
 * Nov 10: "update all the workbooks with dates that are on and off the
 * table so I can see clearly the routing possibilities"). Column C holds one
 * venue per day, so every other venue talking about that day -- asked,
 * offered or held -- is listed in K, and venues that passed on it in L. */
export function tableColumns(wb: Workbook, entries: TableEntry[]): Write {
  const rows = [...wb.rowOfIso.values()];
  const last = Math.max(...rows, 1);
  const on = new Map<number, string[]>();
  const offMap = new Map<number, string[]>();
  for (const e of entries) {
    const days = eachDay(e.start, e.end);
    if (days.length > maxTableDays(e.kind)) continue;
    const off = e.kind === "declined" ? "passed" : e.off;
    for (const iso of days) {
      const row = wb.rowOfIso.get(iso);
      if (!row) continue;
      if (!off && sameVenue(cell(wb, row, 2), e.venue)) continue;
      // A booked day isn't on the table for anyone else (Jayme, Nov 19).
      if (!off && blockedDay(wb, row)) continue;
      const label = off ? `${e.venue} (${off})` : `${e.venue} (${[KIND_LABEL[e.kind] ?? "asked", money(e.fee)].filter(Boolean).join(", ")})`;
      const m = off ? offMap : on;
      const list = m.get(row) ?? [];
      if (!list.some((x) => x.startsWith(e.venue + " ("))) list.push(label);
      m.set(row, list);
    }
  }
  const values: Cell[][] = [["On the table", "Off the table"]];
  for (let row = 2; row <= last; row++) values.push([(on.get(row) ?? []).join(" · "), (offMap.get(row) ?? []).join(" · ")]);
  return { range: `'${wb.tab}'!K1:L${last}`, values };
}

/** Moves a lead this pipeline put on day rows once the thread settles on a
 * different firm date (Kennedy Center, Nov 14 2026: Yasmin asked about Apr
 * 1-3, settled on Apr 15, and the Apr 1-2 rows stayed until Jayme cleared
 * them by hand). Only when every firm date (hold / offered / confirmed,
 * three days or fewer) is off the old rows, and only if Jayme hasn't
 * touched them. */
export function relocateLead(opts: { artist: string; wb: Workbook; prior: Extract<Placement, { row: number }>; lead: Lead; bookings: Booking[]; today: string }): { placement: Placement; writes: Write[] } | null {
  const { artist, wb, prior, lead, bookings, today } = opts;
  if (prior.kind !== "dated") return null;
  const ours = lead.dates.filter((d) => (!d.artist || d.artist === artist) && ["hold", "offered", "confirmed"].includes(d.kind));
  // A confirmed date settles it: the offers that led there are history
  // (Marigny Opera House, Nov 19 2026: confirmed Amanda Jan 24, and the
  // Jan 20 offer kept the lead stuck as an Inquiry on Jan 20).
  const confirmed = ours.filter((d) => d.kind === "confirmed");
  const firm = confirmed.length ? confirmed : ours;
  const days = firm.flatMap((d) => eachDay(d.start, d.end));
  if (!days.length || days.length > 3) return null;
  const oldIsos = [...wb.rowOfIso].filter(([, row]) => sameVenue(cell(wb, row, 2), prior.venue)).map(([iso]) => iso);
  if (!oldIsos.length || days.some((d) => oldIsos.includes(d))) return null;
  const snapshot = wb.grid.map((r) => (r ? [...r] : r));
  const cleared = withdrawLead(wb, prior);
  if (!cleared.length) return null;
  const res = placeLead({ artist, wb, lead: { ...lead, dates: firm }, bookings, today });
  if (res.placement.kind !== "dated") {
    wb.grid.splice(0, wb.grid.length, ...snapshot);
    return null;
  }
  return { placement: res.placement, writes: [...cleared, ...res.writes] };
}

/** Takes an earlier dated placement back off any day that has since become
 * blocked -- the artist marked an own show or unavailability in H (Jayme,
 * Nov 19 2026: COCA and Folkmoot sat on Little Mercies' Apr 8 and Apr 10,
 * both own shows). Only rows this pipeline wrote and Jayme hasn't touched:
 * the first row's note must be exactly what was written, later rows carry
 * no note. If the venue keeps other days, only the blocked ones are cleared;
 * if none are left, the lead goes to "no date yet" naming the clash. */
export function evictBlocked(opts: { artist: string; wb: Workbook; prior: Extract<Placement, { row: number }>; lead: Lead; bookings: Booking[]; today: string }): { placement: Placement; writes: Write[] } | null {
  const { artist, wb, prior, lead, bookings, today } = opts;
  if (prior.kind !== "dated") return null;
  const mineRows = [...wb.rowOfIso].filter(([, row]) => sameVenue(cell(wb, row, 2), prior.venue));
  const untouched = (row: number) => /^(Inquiry|Hold)$/.test(cell(wb, row, 1)) && (row === prior.row ? cell(wb, row, 6) === prior.note.trim() : !cell(wb, row, 6));
  const blocked = mineRows.filter(([, row]) => /booked|unavailable/i.test(cell(wb, row, 7)) && untouched(row));
  if (!blocked.length) return null;
  const clashes = blocked.map(([iso, row]) => `${fmtDay(iso)} (${blockedDay(wb, row)})`);
  const writes: Write[] = blocked.map(([, row]) => {
    const r = wb.grid[row - 1] ?? [];
    for (let c = 1; c <= 6; c++) r[c] = "";
    return { range: `'${wb.tab}'!B${row}:G${row}`, values: [["", "", "", "", "", ""]] };
  });
  const left = mineRows.filter(([iso]) => !blocked.some(([b]) => b === iso));
  if (left.length) {
    const firstRow = left[0][1];
    let note = prior.note;
    if (blocked.some(([, row]) => row === prior.row)) {
      // The note lived on a cleared row: carry it to the first remaining one, if that's empty.
      if (!cell(wb, firstRow, 6)) {
        wb.grid[firstRow - 1][6] = note;
        writes.push({ range: `'${wb.tab}'!G${firstRow}`, values: [[note]] });
      } else note = cell(wb, firstRow, 6);
    }
    return { placement: { ...prior, row: firstRow, note }, writes };
  }
  // Nothing left on the calendar: "no date yet", with the clash named.
  const res = placeLead({ artist, wb, lead, bookings, today });
  if (res.placement.kind === "undated" && !/taken: /.test(res.placement.note)) {
    // placeLead found no clash (its dates moved on); still say why it's here.
    const row = res.placement.row;
    const note = joinNote(res.placement.note, `taken: ${clashes.join(", ")}`);
    wb.grid[row - 1][6] = note;
    res.writes[0].values[0][6] = note;
    res.placement = { ...res.placement, note };
  }
  return { placement: res.placement, writes: [...writes, ...res.writes] };
}

/** Raises Inquiry / Hold to Confirmed on a lead's own rows once the thread
 * confirms that day (Blue Strawberry, Nov 19 2026: Amanda confirmed Feb 24,
 * still an Inquiry). Only rows this pipeline wrote and Jayme hasn't touched. */
export function confirmStatus(opts: { artist: string; wb: Workbook; prior: Extract<Placement, { row: number }>; lead: Lead }): Write[] {
  const { artist, wb, prior, lead } = opts;
  if (prior.kind !== "dated" || !sameVenue(cell(wb, prior.row, 2), prior.venue) || cell(wb, prior.row, 6) !== prior.note.trim()) return [];
  const days = lead.dates.filter((d) => d.kind === "confirmed" && (!d.artist || d.artist === artist)).flatMap((d) => eachDay(d.start, d.end));
  const writes: Write[] = [];
  for (const iso of days) {
    const row = wb.rowOfIso.get(iso);
    if (!row || !sameVenue(cell(wb, row, 2), prior.venue) || !/^(Inquiry|Hold)$/.test(cell(wb, row, 1))) continue;
    wb.grid[row - 1][1] = "Confirmed";
    writes.push({ range: `'${wb.tab}'!B${row}`, values: [["Confirmed"]] });
  }
  return writes;
}

/** Turns the "On the table" text from tableColumns into a short count with a
 * dropdown listing each competing option separately (Jayme, Nov 19 2026:
 * "a visible flag for options in the same day, and maybe a dropdown to see
 * those offers separately"). Selecting an item changes nothing; the list is
 * for reading. Returns the K values to write and the validation requests
 * (every calendar cell in K is reset first, so stale lists never linger). */
export function tableDropdowns(w: Write, sheetId: number): { write: Write; requests: unknown[] } {
  const values = w.values.map((r) => [...r]);
  const requests: unknown[] = [
    { setDataValidation: { range: { sheetId, startRowIndex: 1, endRowIndex: values.length, startColumnIndex: 10, endColumnIndex: 11 } } },
  ];
  for (let i = 1; i < values.length; i++) {
    const items = String(values[i][0] ?? "").split(" · ").map((s) => s.trim()).filter(Boolean);
    if (!items.length) continue;
    const summary = `${items.length} option${items.length > 1 ? "s" : ""}`;
    values[i][0] = summary;
    requests.push({
      setDataValidation: {
        range: { sheetId, startRowIndex: i, endRowIndex: i + 1, startColumnIndex: 10, endColumnIndex: 11 },
        rule: { condition: { type: "ONE_OF_LIST", values: [summary, ...items].map((v) => ({ userEnteredValue: v })) }, strict: false, showCustomUi: true },
      },
    });
  }
  return { write: { range: w.range, values }, requests };
}

/** One competing option for a day, as the Venue Name dropdown offers it. */
export type DayChoice = { row: number; venue: string; status: string; city: string; state: string; fee: string; note: string };

const STRENGTH: Record<string, number> = { confirmed: 4, hold: 3, offered: 2, asked_about: 1 };

/** Every venue talking about a day other than the one in Venue Name, with
 * what the row would show if Jayme picked it there (Jayme, Nov 19 2026: "have
 * the dropdown ... change the contents of the city and state so everything
 * matches and I can compare the offers one by one"). Strongest first:
 * confirmed, hold, offer, ask; then the higher fee. Same limits as "On the
 * table": passed or "not now" venues and booked days are left out. */
export function dayChoices(wb: Workbook, entries: TableEntry[]): Map<number, DayChoice[]> {
  const out = new Map<number, (DayChoice & { rank: number; feeN: number })[]>();
  for (const e of entries) {
    if (e.off || e.kind === "declined") continue;
    const days = eachDay(e.start, e.end);
    if (days.length > maxTableDays(e.kind)) continue;
    for (const iso of days) {
      const row = wb.rowOfIso.get(iso);
      if (!row || blockedDay(wb, row) || sameVenue(cell(wb, row, 2), e.venue)) continue;
      const list = out.get(row) ?? [];
      if (list.some((x) => sameVenue(x.venue, e.venue))) continue;
      list.push({ row, venue: e.venue, status: STATUS_FOR_KIND[e.kind] ?? "Inquiry", city: e.city ?? "", state: e.state ?? "", fee: money(e.fee), note: e.note ?? "", rank: STRENGTH[e.kind] ?? 0, feeN: e.fee ?? 0 });
      out.set(row, list);
    }
  }
  const sorted = new Map<number, DayChoice[]>();
  for (const [row, list] of out) sorted.set(row, list.sort((a, b) => b.rank - a.rank || b.feeN - a.feeN).map(({ rank, feeN, ...c }) => c));
  return sorted;
}

/** Puts a Venue Name dropdown (C) on each day with competing options: the
 * venue showing now first, then the others. Typing any other venue still
 * works (not strict). Every calendar cell in C is reset first. */
export function venueDropdowns(wb: Workbook, choices: Map<number, DayChoice[]>, sheetId: number): unknown[] {
  const last = Math.max(...wb.rowOfIso.values(), 1);
  const requests: unknown[] = [{ setDataValidation: { range: { sheetId, startRowIndex: 1, endRowIndex: last, startColumnIndex: 2, endColumnIndex: 3 } } }];
  for (const [row, list] of choices) {
    const current = cell(wb, row, 2);
    const items = [...new Set([current, ...list.map((c) => c.venue)].filter(Boolean))];
    requests.push({ setDataValidation: { range: { sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 2, endColumnIndex: 3 }, rule: { condition: { type: "ONE_OF_LIST", values: items.map((v) => ({ userEnteredValue: v })) }, strict: false, showCustomUi: true } } });
  }
  return requests;
}

/** Safety net for the Venue Name dropdown (Jayme, Nov 19: "I don't want to
 * end up mismatching a venue to a city and not realizing"). If a day row's
 * Venue Name says one venue but City/State are another option's for that
 * same day, the switch only half-happened: the row is refilled with the
 * named venue's own status, city, state, fee and note. Rows whose city
 * matches no other option are left alone -- that may be his own correction. */
export function repairSwitchedRows(wb: Workbook, entries: TableEntry[]): Write[] {
  const writes: Write[] = [];
  const onDay = new Map<number, TableEntry[]>();
  for (const e of entries) {
    if (e.off || e.kind === "declined") continue;
    const days = eachDay(e.start, e.end);
    if (days.length > maxTableDays(e.kind)) continue;
    for (const iso of days) {
      const row = wb.rowOfIso.get(iso);
      if (row) onDay.set(row, [...(onDay.get(row) ?? []), e]);
    }
  }
  const same = (a: string, b: string | undefined) => norm(a) === norm(b ?? "");
  for (const [row, list] of onDay) {
    if (!/^(Inquiry|Hold)$/.test(cell(wb, row, 1))) continue;
    const shown = list.find((e) => sameVenue(cell(wb, row, 2), e.venue));
    if (!shown?.city) continue;
    const city = cell(wb, row, 3), state = cell(wb, row, 4);
    if (same(city, shown.city) && same(state, shown.state)) continue;
    const other = list.some((e) => e !== shown && !sameVenue(e.venue, shown.venue) && e.city && same(city, e.city) && same(state, e.state));
    if (!other) continue;
    const values: Cell[] = [STATUS_FOR_KIND[shown.kind] ?? "Inquiry", shown.city, shown.state ?? "", money(shown.fee), shown.note ?? ""];
    const r = wb.grid[row - 1] ?? (wb.grid[row - 1] = []);
    r[1] = values[0]; r[3] = values[1]; r[4] = values[2]; r[5] = values[3]; r[6] = values[4];
    writes.push({ range: `'${wb.tab}'!B${row}`, values: [[values[0]]] }, { range: `'${wb.tab}'!D${row}:G${row}`, values: [values.slice(1)] });
  }
  return writes;
}

/** Own shows show their place in City/State like every other booking
 * (Jayme, Nov 19: "put the city and state in the column the other entries
 * are in so it's easier to see"). The band's mirror gives Where (I) as
 * "Panama City FL" on the first day only; later days of the same run
 * inherit it. Only empty City/State cells are filled. */
export function ownShowPlaces(wb: Workbook): Write[] {
  const writes: Write[] = [];
  let carry: [string, string] | null = null;
  const rows = [...wb.rowOfIso.values()].sort((a, b) => a - b);
  for (const row of rows) {
    if (!/booked/i.test(cell(wb, row, 7))) { carry = null; continue; }
    const where = cell(wb, row, 8);
    const m = where.match(/^(.*?),?\s+([A-Z]{2})$/);
    if (m) carry = [m[1].trim(), m[2]];
    else if (where) carry = [where, ""];
    if (!carry || cell(wb, row, 3) || cell(wb, row, 4)) continue;
    const r = wb.grid[row - 1] ?? (wb.grid[row - 1] = []);
    r[3] = carry[0]; r[4] = carry[1];
    writes.push({ range: `'${wb.tab}'!D${row}:E${row}`, values: [[carry[0], carry[1]]] });
  }
  return writes;
}

/** First line of every options pop-up; how the tick recognises its own notes
 * (a note Jayme writes by hand on a Venue Name cell is never touched). */
export const OPTIONS_NOTE_HEAD = "OPTIONS FOR THIS DAY";

/** Hover pop-up on Venue Name (C) for a day with competing options (Jayme,
 * Dec 4 2026: switching venues one by one was "janky and not easy to use";
 * he wanted to "see the whole thing" — venue, city and state, details — and
 * compare without switching). Lists the venue showing in the row first, then
 * every other option, strongest first, each as one block:
 *
 *   ▸ Firehouse — Columbia, MD
 *     Hold · $5000 · offer in · next: confirm
 *
 * Returns updateCells requests: a note for every day with options, and a
 * blank note for rows whose old options note no longer applies. */
export function optionNotes(wb: Workbook, choices: Map<number, DayChoice[]>, sheetId: number, ownNotes: Set<number>): unknown[] {
  const requests: unknown[] = [];
  // Same pop-up on Venue Name (C) and on the "N options" count (K).
  const setNote = (row: number, note: string) => {
    for (const col of [2, 10])
      requests.push({ updateCells: { range: { sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: col, endColumnIndex: col + 1 }, rows: [{ values: [{ note }] }], fields: "note" } });
  };
  const block = (venue: string, city: string, state: string, status: string, fee: string, note: string, showing: boolean) => {
    const where = [city, state].filter(Boolean).join(", ");
    const head = `▸ ${venue}${where ? ` — ${where}` : ""}${showing ? "  (showing)" : ""}`;
    const detail = [status, fee, note].map((s) => String(s ?? "").trim()).filter(Boolean).join(" · ");
    return detail ? `${head}\n   ${detail}` : head;
  };
  for (const [row, list] of choices) {
    if (!list.length) continue;
    const current = cell(wb, row, 2);
    const lines = [`${OPTIONS_NOTE_HEAD} (${list.length + (current ? 1 : 0)})${current ? "" : " · none placed yet"}`];
    if (current) lines.push(block(current, cell(wb, row, 3), cell(wb, row, 4), cell(wb, row, 1), cell(wb, row, 5), cell(wb, row, 6), true));
    for (const c of list) lines.push(block(c.venue, c.city, c.state, c.status, c.fee, c.note, false));
    setNote(row, lines.join("\n\n"));
  }
  for (const row of ownNotes) if (!choices.get(row)?.length) setNote(row, "");
  return requests;
}
