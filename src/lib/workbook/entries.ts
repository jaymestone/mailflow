import type { Workbook } from "./plan";
import type { OptionItem } from "./options";
import type { Cell } from "./sheets";

/** Dates people type in, now that the workbooks are hidden (Dec 16 2026):
 *   - "Add a date" in [MASTER] Tour Dates: Jayme's phone deals and holds,
 *     columns Artist | Date | End date | Status | Venue | City, ST | Fee | Notes;
 *   - "My dates" in each artist's Tour Dates file: their own shows and
 *     blackouts, columns Date | End date | Type | Venue | City, ST | Notes.
 * A plain list with no formatting to keep up; the Day by day tabs draw them.
 * They're laid over the (hidden) workbook grid in memory, so placement,
 * routing and busy-day checks keep working unchanged. */

export const ADD_TAB = "Add a date";
export const ADD_HEADER = ["Artist", "Date", "End date (optional)", "Status", "Venue", "City, ST", "Fee", "Notes"];
export const ADD_STATUSES = ["Confirmed", "Hold", "Offer", "Asked", "Own show", "Unavailable"];
export const MY_TAB = "My dates";
export const MY_HEADER = ["Date", "End date (optional)", "Type", "Venue", "City, ST", "Notes"];
export const MY_TYPES = ["Own show", "Unavailable", "Tentative", "Available"];

export type Entry = { artist: string; start: string; end: string; kind: "confirmed" | "hold" | "offered" | "asked_about" | "booked" | "unavailable" | "available"; tentative?: boolean; venue: string; where: string; fee: string; note: string };

/** A sheet date (serial number, or text like "Mar 5, 2027") as YYYY-MM-DD. */
export function isoOf(v: Cell | undefined, year = new Date().getUTCFullYear()): string {
  if (typeof v === "number" && v > 20000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10);
  const s = String(v ?? "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = Date.parse(/\d{4}/.test(s) ? s : `${s} ${year}`);
  return Number.isNaN(t) ? "" : new Date(t - new Date(t).getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
}

const KIND: Record<string, Entry["kind"]> = { confirmed: "confirmed", hold: "hold", offer: "offered", asked: "asked_about", "own show": "booked", tentative: "booked", unavailable: "unavailable", available: "available" };

export function parseAddRows(rows: Cell[][]): Entry[] {
  const out: Entry[] = [];
  for (const r of rows) {
    const artist = String(r[0] ?? "").trim();
    const start = isoOf(r[1]);
    const kind = KIND[String(r[3] ?? "").trim().toLowerCase()];
    if (!artist || !start || !kind) continue;
    out.push({ artist, start, end: isoOf(r[2]) || start, kind, venue: String(r[4] ?? "").trim(), where: String(r[5] ?? "").trim(), fee: String(r[6] ?? "").trim(), note: String(r[7] ?? "").trim() });
  }
  return out;
}

export function parseMyRows(artist: string, rows: Cell[][]): Entry[] {
  const out: Entry[] = [];
  for (const r of rows) {
    const start = isoOf(r[0]);
    const type = String(r[2] ?? "").trim().toLowerCase() || (String(r[3] ?? "").trim() ? "own show" : "unavailable");
    const kind = KIND[type] ?? "booked";
    if (!start) continue;
    out.push({ artist, start, end: isoOf(r[1]) || start, kind, tentative: type === "tentative", venue: String(r[3] ?? "").trim(), where: String(r[4] ?? "").trim(), fee: "", note: String(r[5] ?? "").trim() });
  }
  return out;
}

const days = (a: string, b: string) => {
  const out: string[] = [];
  for (let t = Date.parse(a + "T12:00:00Z"), e = Date.parse((b < a ? a : b) + "T12:00:00Z"); t <= e && out.length < 120; t += 864e5) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

/** Write entries onto the in-memory workbook grid: own shows and blackouts
 * into H:J, Jayme's bookings into B:G where the day's venue cell is free.
 * Returns the entries (or days) the grid couldn't hold, as Day by day items. */
export function overlayEntries(wb: Workbook, entries: Entry[]): OptionItem[] {
  const items: OptionItem[] = [];
  for (const e of entries) {
    if (e.kind === "available") continue; // a note, never a busy day
    const outside: string[] = [];
    for (const iso of days(e.start, e.end)) {
      const row = wb.rowOfIso.get(iso);
      const r = row ? (wb.grid[row - 1] ??= []) : null;
      if (r && (e.kind === "booked" || e.kind === "unavailable")) {
        r[7] = e.kind === "unavailable" ? "Unavailable" : e.tentative ? "Tentative" : "Booked (own show)";
        r[8] = e.where;
        r[9] = [e.venue, e.note].filter(Boolean).join(" · ");
      } else if (r && !String(r[2] ?? "").trim()) {
        const status = { confirmed: "Confirmed", hold: "Hold", offered: "Offer", asked_about: "Inquiry" }[e.kind as string] ?? "Inquiry";
        const [city, state] = e.where.split(/,\s*/);
        Object.assign(r, { 1: status, 2: e.venue, 3: city ?? "", 4: state ?? "", 5: e.fee, 6: e.note });
      } else outside.push(iso);
    }
    if (!outside.length) continue;
    const [city, state] = e.where.split(/,\s*/);
    for (const iso of outside)
      items.push({ venue: e.venue || (e.kind === "unavailable" ? "Unavailable" : "Own show"), city: city ?? "", state: state ?? "", fee: e.fee ? Number(e.fee.replace(/[^\d.]/g, "")) || null : null, kind: e.kind, start: iso, end: null, note: e.tentative ? ["Tentative", e.note].filter(Boolean).join(" · ") : e.note, next: "", last: "", link: "", off: false, exact: true });
  }
  return items;
}

/** "Available" lines (Amanda: "great time for us to do shows"): a note on
 * the day, never a block. */
export function availableNotes(entries: Entry[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of entries) if (e.kind === "available") for (const iso of days(e.start, e.end)) out.set(iso, ["Available", e.where, e.note].filter(Boolean).join(" · "));
  return out;
}

/** The workbook's "INTERESTED VENUES — NO DATE YET" list. */
export function undatedRows(wb: Workbook): { when: string; status: string; venue: string; where: string; fee: string; note: string }[] {
  const at = wb.grid.findIndex((r) => /^INTERESTED VENUES/i.test(String(r?.[0] ?? "")));
  if (at < 0) return [];
  return wb.grid.slice(at + 2).filter((r) => r && String(r[2] ?? "").trim()).map((r) => ({
    when: String(r[0] ?? "").trim(),
    status: String(r[1] ?? "").trim(),
    venue: String(r[2] ?? "").trim(),
    where: [r[3], r[4]].map((x) => String(x ?? "").trim()).filter(Boolean).join(", "),
    fee: String(r[5] ?? "").trim(),
    note: String(r[6] ?? "").trim(),
  }));
}
