import { eachDay, sameVenue, type Booking, type Workbook } from "./plan";
import type { Cell } from "./sheets";

/** The Date Options tab (Jayme, Nov 14 2026): "Need to be able to see what
 * our inquiries are and what our options are" when several venues want the
 * same days. A workbook day row holds one venue; this lists every venue in
 * play for every date, one row each, grouped by artist and date. Rebuilt in
 * full each pass, like Leads and Routing. */

export type OptionItem = {
  venue: string;
  city: string;
  state: string;
  fee: number | null;
  kind: string; // confirmed | hold | offered | asked_about | declined
  start: string;
  end: string | null;
  note: string;
  next: string;
  last: string; // YYYY-MM-DD of last message
  link: string;
  off: false | "passed" | "not now";
  /** Typed by a person (Add a date / My dates): trust the kind as given,
   * and show it even outside the workbook's year. */
  exact?: boolean;
};

export type OptionRow = { iso: string; status: string; venue: string; where: string; fee: string; note: string; next: string; last: string; link: string; rank: number; off: boolean };

const LABEL: Record<string, [string, number]> = {
  booked: ["Booked (own show)", 0],
  unavailable: ["Unavailable", 0],
  confirmed: ["Confirmed", 1],
  hold: ["Hold", 2],
  offered: ["Offer / open for them", 3],
  asked_about: ["Asked", 4],
  passed: ["Passed", 8],
  "not now": ["Not now", 9],
};
/** A season ("April 2027") isn't a date; an asked range is usually the
 * pitch's own window. Same limits as the On the table column. */
/** "Offer should only be for formal offers. Otherwise they are asked"
 * (Jayme, Dec 16 2026): a venue naming a figure as its offer. Our own quote,
 * "no offer yet" or "asked for an offer" stay Asked. */
export function formalOffer(note: string): boolean {
  return /\$\d[\d,]*\s*(gtd\s*|guarantee\s*)?offer\b|offer(ed)?\s*(of\s*)?\$\d/i.test(note) && !/no offer|await(ing)? (an )?offer|ask(ed)? (for )?(an )?offer/i.test(note);
}
const maxDays = (kind: string) => (kind === "asked_about" || kind === "declined" ? 4 : 15);

const STOP = new Set(["the", "of", "and", "at", "&", "for", "a"]);
/** Two names for one venue on the same day: "West Genesee Central Schools
 * jazz festival" (the workbook) and "West Genesee Jazz Festival (West
 * Genesee High School)" (the thread) showed as two options (Jayme, Dec 16
 * 2026). Same first two significant words = same venue; only ever used
 * within one artist's day, where two different venues sharing them is
 * vanishingly unlikely. */
export function sameLead(a: string, b: string): boolean {
  const key = (v: string) => v.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w)).slice(0, 2);
  const [x, y] = [key(a), key(b)];
  return x.length === 2 && y.length === 2 && x[0] === y[0] && x[1] === y[1] && x.join("").length >= 8;
}

export function dateOptions(opts: { artist: string; wb: Workbook; items: OptionItem[]; bookings: Booking[]; today: string; threadVenues?: string[] }): OptionRow[] {
  const { artist, wb, items, bookings, today } = opts;
  // Venues Mailflow placed from an email thread: the thread's current dates
  // (items) are the truth, not the rows it once wrote into the workbook --
  // those went stale when a thread changed (Roots Revival, Dec 16 2026).
  const fromThread = (v: string) => (opts.threadVenues ?? []).some((t) => sameVenue(t, v) || sameLead(t, v));
  const rows: OptionRow[] = [];
  const add = (r: Omit<OptionRow, "rank" | "off" | "status"> & { key: string }) => {
    const [status, rank] = LABEL[r.key] ?? [r.key, 5];
    const same = rows.find((x) => x.iso === r.iso && (sameVenue(x.venue, r.venue) || sameLead(x.venue, r.venue)));
    if (same) {
      // One venue, one row per date: keep the firmest status and fill gaps.
      if (rank < same.rank) Object.assign(same, { status, rank, off: rank >= 8 });
      for (const k of ["where", "fee", "note", "next", "last", "link"] as const) if (!same[k] && r[k]) same[k] = r[k];
      return;
    }
    rows.push({ iso: r.iso, status, venue: r.venue, where: r.where, fee: r.fee, note: r.note, next: r.next, last: r.last, link: r.link, rank, off: rank >= 8 });
  };
  // The calendar itself: column C entries and the artist's own shows.
  for (const [iso, row] of wb.rowOfIso) {
    if (iso < today) continue;
    const r = wb.grid[row - 1] ?? [];
    const venue = String(r[2] ?? "").trim();
    if (venue && !/^(fill( in)?|open|tbd|\?+)$/i.test(venue) && !(fromThread(venue) && !/^(confirmed|hold|offer)/i.test(String(r[1] ?? "").trim()))) {
      const st = String(r[1] ?? "").trim().toLowerCase();
      add({ key: st === "confirmed" ? "confirmed" : st === "hold" ? "hold" : st === "offer" ? "offered" : "asked_about", iso, venue, where: [r[3], r[4]].filter(Boolean).join(", "), fee: String(r[5] ?? ""), note: String(r[6] ?? ""), next: "", last: "", link: "" });
    }
    const avail = String(r[7] ?? "").trim();
    if (/^unavail/i.test(avail)) add({ key: "unavailable", iso, venue: String(r[9] ?? "").trim() || "Unavailable", where: String(r[8] ?? ""), fee: "", note: "", next: "", last: "", link: "" });
    else if (avail) add({ key: "booked", iso, venue: String(r[9] ?? "").trim() || "Own show", where: String(r[8] ?? ""), fee: "", note: /^tentative/i.test(avail) ? "Tentative" : "", next: "", last: "", link: "" });
  }
  for (const b of bookings) {
    if (b.artist !== artist || !b.range) continue;
    for (const iso of eachDay(b.range[0], b.range[1])) if (iso >= today && wb.rowOfIso.has(iso)) add({ key: /confirm/i.test(b.status) ? "confirmed" : "hold", iso, venue: b.venue, where: [b.city, b.state].filter(Boolean).join(", "), fee: "", note: `Master: ${b.status}`, next: "", last: "", link: "" });
  }
  for (const it of items) {
    const days = eachDay(it.start, it.end);
    if (days.length > (it.exact ? 120 : maxDays(it.kind))) continue;
    let key = it.kind === "declined" ? "passed" : it.off || it.kind;
    // A venue naming its figure is an offer; anything else is an ask.
    if (!it.exact && (key === "offered" || key === "asked_about")) key = formalOffer(it.note) ? "offered" : "asked_about";
    for (const iso of days) {
      if (iso < today || (!it.exact && !wb.rowOfIso.has(iso))) continue;
      add({ key, iso, venue: it.venue, where: [it.city, it.state].filter(Boolean).join(", "), fee: it.fee == null ? "" : `$${it.fee}`, note: it.note, next: it.next, last: it.last, link: it.link });
    }
  }
  return rows.sort((a, b) => a.iso.localeCompare(b.iso) || a.rank - b.rank || a.venue.localeCompare(b.venue));
}

export const OPTIONS_HEADER = ["Date", "Status", "Venue", "Where", "Fee", "Where it stands", "Next step", "Last contact", "Email"];

const dayLabel = (iso: string) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Rows for the tab: an artist bar, then for each date a date line ("Thu,
 * Sep 30, 2027 · 3 in play") and its venues. Only dates with at least one
 * live option (not just passes) are shown, so the tab stays about choices. */
export function optionsBlock(artist: string, rows: OptionRow[]): { values: Cell[][]; kinds: ("artist" | "date" | "live" | "off")[] } {
  const values: Cell[][] = [];
  const kinds: ("artist" | "date" | "live" | "off")[] = [];
  const byDate = new Map<string, OptionRow[]>();
  for (const r of rows) byDate.set(r.iso, [...(byDate.get(r.iso) ?? []), r]);
  const dates = [...byDate].filter(([, rs]) => rs.some((r) => !r.off));
  if (!dates.length) return { values, kinds };
  values.push([artist.toUpperCase()]);
  kinds.push("artist");
  for (const [iso, rs] of dates) {
    const live = rs.filter((r) => !r.off).length;
    values.push([`${dayLabel(iso)}  ·  ${live} in play`]);
    kinds.push("date");
    for (const r of rs) {
      values.push(["", r.status, r.venue, r.where, r.fee, r.note.slice(0, 300), r.next.slice(0, 150), r.last, r.link]);
      kinds.push(r.off ? "off" : "live");
    }
  }
  values.push([]);
  kinds.push("off");
  return { values, kinds };
}
