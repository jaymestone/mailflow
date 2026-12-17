import { findPuzzles, isClosed, ROUTING_CLOSED_KEY, ROUTING_SNAPSHOT_KEY, type Closed, type PuzzleLead, type Stop as CalStop } from "@/lib/routing/clusters";
import type { SupabaseClient } from "@supabase/supabase-js";
import { batchClear, batchGet, batchUpdate, batchUpdateReplies, batchUpdateValues, getSheetTitles, getSpreadsheet, sheetsConfigured, type Cell } from "./sheets";
import { ARTIST_FILES, MASTER_SPREADSHEET_ID as SHEET, SHEET_ROSTER, workbookTab } from "./roster";
import { dateOptions, pendingDealsAsOffers, optionsBlock, OPTIONS_HEADER, type OptionItem, type OptionRow } from "./options";
import { ACTIONS, applyOverrides, dayByDayKey, dayByDayRequests, dayByDayTab, type Override } from "./daybyday";
import { syncDealsTab } from "./dealsTab";
import { loadDeals } from "@/lib/drafting/deals";
import { ADD_TAB, availableNotes, MY_TAB, overlayEntries, parseAddRows, parseMyRows, undatedRows, type Entry } from "./entries";
import { createHash } from "node:crypto";
import {
  eachDay,
  fmtDay,
  fmtRange,
  placeLead,
  leadFor,
  promoteLead,
  withdrawLead,
  relocateLead,
  evictBlocked,
  joinNote,
  repairSwitchedRows,
  ownShowPlaces,
  nextPart,
  carriedParts,
  confirmStatus,
  tableDropdowns,
  dayChoices,
  optionNotes,
  OPTIONS_NOTE_HEAD,
  venueDropdowns,
  isPlaceholder,
  tableColumns,
  type TableEntry,
  readBookings,
  refreshNote,
  sameVenue,
  toWorkbook,
  type Lead,
  type Placement,
  type Workbook,
  type Write,
} from "./plan";

/** Keeps the booking spreadsheet current with Mailflow's conversations.
 *
 * The pipeline Jayme works from now: each artist's 2027 workbook, a Leads
 * tab for interest with no artist named, and a Routing tab of interested
 * venues near every date already on an artist's calendar. Replaced the
 * Notion board, which put every reply in front of him and was too much.
 *
 * Each pass:
 *   1. reads the Leads tab's "Bring into" dropdown and assigns those leads;
 *   2. places conversations the summariser has re-read since the last pass
 *      onto the artist workbooks (placeLead), or refreshes the note on a row
 *      it wrote before (refreshNote) -- only empty rows are ever filled,
 *      and a row Jayme edited or deleted stays his;
 *   3. rebuilds Leads and Routing in full (both are this pass's own tabs).
 *
 * Bounded for cron-job.org's 30-second ceiling: a handful of Sheets calls
 * and one Supabase write per changed conversation. */

const RADIUS_MILES = 150;
const MAX_PER_ANCHOR = 12;
/** Stops this close together (days apart, miles apart) share one Routing block. */
const RUN_GAP_DAYS = 4;
const RUN_MILES = 100;
const OWN = /@(jaymestone\.com|jaymestoneagency\.com)$/i;
const INTEREST_LABEL: Record<string, string> = {
  specific_date: "Date on the table",
  artist_no_date: "Interested, no date",
  if_routing: "If routing nearby",
  general_roster: "General roster interest",
  talk_later: "Talk later",
};
const LEADS_HEADER = ["Venue", "City", "Interest", "Timing", "Near a booked date", "Contact", "Where it stands", "Next step", "Last contact", "Email", "Bring into", "id"];
const PICK_COL = 10; // "Bring into", K
const ID_COL = 11; // hidden conversation id, L
/** A light tint per region for its whole block on the Leads tab; the bar
 * uses a deeper shade of the same colour. */
const REGION_TINT: Record<string, { red: number; green: number; blue: number }> = {
  Northeast: { red: 0.93, green: 0.95, blue: 1 },
  Southeast: { red: 1, green: 0.95, blue: 0.9 },
  Midwest: { red: 0.94, green: 0.98, blue: 0.92 },
  "Mountain West": { red: 0.97, green: 0.94, blue: 1 },
  Southwest: { red: 1, green: 0.97, blue: 0.88 },
  "West Coast": { red: 0.91, green: 0.98, blue: 0.98 },
  Canada: { red: 1, green: 0.93, blue: 0.94 },
  Europe: { red: 0.95, green: 0.95, blue: 0.9 },
  Other: { red: 0.95, green: 0.95, blue: 0.95 },
};
const deeper = (c: { red: number; green: number; blue: number }) => ({ red: c.red * 0.86, green: c.green * 0.86, blue: c.blue * 0.86 });

const INTEREST_COLOR: Record<string, { red: number; green: number; blue: number }> = {
  if_routing: { red: 0.8, green: 0.92, blue: 0.8 },
  specific_date: { red: 0.8, green: 0.88, blue: 0.98 },
  artist_no_date: { red: 0.89, green: 0.85, blue: 0.96 },
  talk_later: { red: 0.99, green: 0.92, blue: 0.75 },
  general_roster: { red: 0.93, green: 0.93, blue: 0.93 },
};
const ROUTING_HEADER = ["Interested venue nearby", "City", "Miles", "Interest", "Contact", "Where it stands", "Email"];
/** One light colour per artist for the Routing section bars, so where one
 * artist's dates end and the next begin is visible at a glance. */
const ARTIST_COLOR: Record<string, { red: number; green: number; blue: number }> = {
  "The Little Mercies": { red: 0.85, green: 0.93, blue: 0.83 },
  Rakish: { red: 0.81, green: 0.89, blue: 0.97 },
  "Amanda Pascali": { red: 0.99, green: 0.89, blue: 0.8 },
  "Sam Reider": { red: 0.89, green: 0.85, blue: 0.96 },
  "Jorge Glem & Sam Reider": { red: 0.8, green: 0.93, blue: 0.92 },
  "Lily Henley": { red: 0.98, green: 0.85, blue: 0.9 },
  "Samir Langus": { red: 0.99, green: 0.95, blue: 0.78 },
  "Charlie & The Tropicales": { red: 0.98, green: 0.84, blue: 0.8 },
  "Summer Camargo": { red: 0.88, green: 0.88, blue: 0.97 },
  "Bonnie Paine": { red: 0.93, green: 0.9, blue: 0.84 },
};

export type WorkbookTickResult = {
  skipped?: string;
  assigned: number;
  placed: number;
  notesRefreshed: number;
  switchRepairs?: number;
  dayByDay?: number;
  dealsDecided?: number;
  dealsWaiting?: number;
  withdrawn: number;
  leads: number;
  routingRows: number;
  puzzles?: number;
  errors: string[];
};

type Conv = {
  id: string;
  thread_key: string;
  last_direction?: string | null;
  venue: string | null;
  region: string | null;
  fee_amount: number | null;
  last_message_at: string | null;
  contact_id: string | null;
  gmail_thread_ids: string[] | null;
  summarized_at: string | null;
  sheet_artists: string[] | null;
  sheet_dates: Lead["dates"] | null;
  sheet_window: string | null;
  sheet_interest: string | null;
  sheet_routing_area: string | null;
  sheet_note: string | null;
  sheet_note_artist: string | null;
  sheet_next_step: string | null;
  sheet_assigned_artist: string | null;
  sheet_placements: Placement[] | null;
  sheet_synced_at: string | null;
};
type Contact = { id: string; first_name: string | null; last_name: string | null; email: string; venue: string | null; city: string | null; state: string | null; lat: number | null; lng: number | null };
type Coord = { lat: number; lng: number };

/** A run's dates without weekdays: "Mar 17", "May 21–23", "Apr 30–May 2". */
export function compactRange(start: string, end: string): string {
  const md = (iso: string) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  if (start === end) return md(start);
  return start.slice(0, 7) === end.slice(0, 7) ? `${md(start)}–${Number(end.slice(8, 10))}` : `${md(start)}–${md(end)}`;
}

/** Open days without weekdays, grouped by month: "Apr 13, 14, 15 · May 1, 2". */
export function compactDays(isos: string[]): string {
  const byMonth = new Map<string, number[]>();
  for (const iso of isos) {
    const m = new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
    byMonth.set(m, [...(byMonth.get(m) ?? []), Number(iso.slice(8, 10))]);
  }
  return [...byMonth].map(([m, d]) => `${m} ${d.join(", ")}`).join(" · ");
}

const miles = (a: Coord, b: Coord) => {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
};
const key = (city: string | null | undefined, state: string | null | undefined) => `${String(city ?? "").trim().toLowerCase()}|${String(state ?? "").trim().toLowerCase()}`;

async function readAll<T>(supabase: SupabaseClient, table: string, cols: string, filter?: (q: any) => any): Promise<T[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out: T[] = [];
  for (let off = 0; ; off += 1000) {
    let q = supabase.from(table).select(cols).range(off, off + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw new Error(`workbook: reading ${table} -- ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < 1000) return out;
  }
}

export async function runWorkbookTick(supabase: SupabaseClient, opts: { now?: Date } = {}): Promise<WorkbookTickResult> {
  const started = Date.now();
  const now = opts.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const result: WorkbookTickResult = { assigned: 0, placed: 0, notesRefreshed: 0, withdrawn: 0, leads: 0, routingRows: 0, errors: [] };
  if (!sheetsConfigured()) return { ...result, skipped: "GOOGLE_SHEETS_* env vars are not set" };

  // ---- Read the sheet ------------------------------------------------------
  const titles = await getSheetTitles(SHEET);
  const sheetIdOf = new Map(titles.map((t) => [t.title, t.sheetId]));
  const years = [...new Set(titles.map((t) => (t.title.match(/ (\d{4}) Workbook$/) ?? [])[1]).filter(Boolean))].sort();
  const targets = SHEET_ROSTER.flatMap((artist) => years.map((y) => ({ artist: artist as string, tab: workbookTab(artist, y) }))).filter((t) => sheetIdOf.has(t.tab));
  // Formatted for Master and Leads (text as Jayme sees it), unformatted for
  // the workbooks so column A comes back as date serials.
  const [[masterRows, leadPicks], grids] = await Promise.all([
    batchGet(SHEET, ["Master!A2:G3000", "Leads!K2:L3000"]),
    batchGet(SHEET, targets.map((t) => `'${t.tab}'!A1:J1000`), "UNFORMATTED_VALUE"),
  ]);
  const bookings = readBookings(masterRows);
  const books = new Map<string, Workbook>(); // artist -> its (current-year-first) workbook
  targets.forEach((t, i) => {
    if (!books.has(t.artist)) books.set(t.artist, toWorkbook(t.tab, grids[i]));
  });

  // ---- 0. Typed dates and Jayme's Day by day picks (Dec 16 2026) -----------
  // The workbooks are hidden; people type dates into "Add a date" (Jayme)
  // and each artist's "My dates". Laid over the workbook grid in memory, so
  // everything below treats them as if they'd been typed into the workbook.
  const artists = [...books.keys()];
  const dayTabs = artists.map((a) => [a, dayByDayTab(a)] as const).filter(([, t]) => sheetIdOf.has(t));
  const [addRows, picks, myRows] = await Promise.all([
    sheetIdOf.has(ADD_TAB) ? batchGet(SHEET, [`'${ADD_TAB}'!A2:H1000`], "UNFORMATTED_VALUE").then((r) => r[0]) : Promise.resolve([] as Cell[][]),
    batchGet(SHEET, dayTabs.map(([, t]) => `'${t}'!A3:J3000`)),
    Promise.all(artists.map(async (artist) => {
      const id = ARTIST_FILES[artist];
      if (!id) return [] as Entry[];
      try {
        return parseMyRows(artist, (await batchGet(id, [`'${MY_TAB}'!A2:F1000`], "UNFORMATTED_VALUE"))[0]);
      } catch {
        return [] as Entry[]; // no My dates tab in that file
      }
    })),
  ]);
  const entries = [...parseAddRows(addRows), ...myRows.flat()];
  const manual = new Map<string, OptionItem[]>();
  const available = new Map<string, Map<string, string>>();
  for (const [artist, wb] of books) {
    const mine = entries.filter((e) => e.artist === artist);
    manual.set(artist, overlayEntries(wb, mine));
    available.set(artist, availableNotes(mine));
  }
  const overrides = ((await supabase.from("app_settings").select("value").eq("key", OVERRIDES_KEY).maybeSingle()).data?.value ?? []) as Override[];
  const picked = new Set<string>();
  dayTabs.forEach(([artist], i) => {
    for (const r of picks[i] ?? []) {
      const action = String(r[0] ?? "").trim();
      const key = String(r[9] ?? "");
      if (!(ACTIONS as readonly string[]).includes(action) || !key.includes("|")) continue;
      const [iso, ...v] = key.split("|");
      overrides.push({ artist, iso, venue: v.join("|"), action: action as Override["action"], at: now.toISOString() });
      picked.add(artist);
    }
  });
  if (picked.size) {
    const { error } = await supabase.from("app_settings").upsert({ key: OVERRIDES_KEY, value: overrides }, { onConflict: "key" });
    if (error) result.errors.push(`day by day picks: ${error.message}`);
  }

  // ---- 1. "Bring into" picks from the Leads tab ---------------------------
  for (const [artist, id] of leadPicks.filter((r) => r[0] && r[1]) as [string, string][]) {
    if (!books.has(artist)) continue;
    const { error } = await supabase.from("conversations").update({ sheet_assigned_artist: artist, sheet_synced_at: null }).eq("id", id);
    if (error) result.errors.push(`assign ${id}: ${error.message}`);
    else result.assigned++;
  }

  // ---- Mailflow's side -------------------------------------------------------
  const all = (
    await readAll<Conv>(
      supabase,
      "conversations",
      "id, thread_key, venue, region, fee_amount, last_message_at, last_direction, contact_id, gmail_thread_ids, summarized_at, sheet_artists, sheet_dates, sheet_window, sheet_interest, sheet_routing_area, sheet_note, sheet_note_artist, sheet_next_step, sheet_assigned_artist, sheet_placements, sheet_synced_at",
      (q) => q.eq("is_live", true),
    )
  );
  const passed = all.filter((c) => c.sheet_interest === "declined" && (c.sheet_placements ?? []).some((p) => "row" in p));
  const convs = all.filter((c) => c.sheet_interest && c.sheet_interest !== "declined" && !OWN.test(c.thread_key.split("::")[0]));
  const contactIds = [...new Set(convs.map((c) => c.contact_id).filter(Boolean))] as string[];
  const contactById = new Map<string, Contact>();
  for (let i = 0; i < contactIds.length; i += 200) {
    const { data } = await supabase.from("contacts").select("id, first_name, last_name, email, venue, city, state, lat, lng").in("id", contactIds.slice(i, i + 200));
    for (const c of (data ?? []) as Contact[]) contactById.set(c.id, c);
  }
  // A place with no coordinates of its own borrows any geocoded contact in
  // the same city -- plenty for a 150-mile radius.
  // Only the cities that need it are looked up; reading every geocoded
  // contact each tick was a large share of Mailflow's Supabase egress.
  const cityCoord = new Map<string, Coord>();
  const needCities = [...new Set([
    ...[...contactById.values()].filter((c) => c.lat == null && c.city).map((c) => c.city as string),
    // Booked days on the calendars (Master bookings and artists' own shows) are placed by city too.
    ...bookings.map((b) => b.city).filter(Boolean),
    ...[...books.values()].flatMap((wb) => wb.grid.map((r) => String(r?.[8] ?? "").split(",")[0].trim())).filter(Boolean),
  ])];
  for (let i = 0; i < needCities.length; i += 100) {
    const { data } = await supabase.from("contacts").select("city, state, lat, lng").in("city", needCities.slice(i, i + 100)).not("lat", "is", null);
    for (const c of (data ?? []) as Contact[]) if (c.city) cityCoord.set(key(c.city, c.state), { lat: c.lat!, lng: c.lng! });
  }
  const { data: accts } = await supabase.from("connected_accounts").select("id, email_address");
  const acctEmail = new Map((accts ?? []).map((a) => [a.id as string, a.email_address as string]));
  const firstThreads = convs.map((c) => c.gmail_thread_ids?.[0]).filter(Boolean) as string[];
  const threadAcct = new Map<string, string>();
  for (let i = 0; i < firstThreads.length; i += 200) {
    const { data } = await supabase.from("inbound_messages").select("gmail_thread_id, connected_account_id").in("gmail_thread_id", firstThreads.slice(i, i + 200));
    for (const m of data ?? []) threadAcct.set(m.gmail_thread_id, acctEmail.get(m.connected_account_id) ?? "");
  }

  const view = convs.map((c) => {
    const ct = c.contact_id ? contactById.get(c.contact_id) : undefined;
    const email = c.thread_key.split("::")[0];
    const venue = c.venue || ct?.venue || (/@(gmail|yahoo|hotmail|outlook|aol|icloud|me|mac|comcast|verizon|att|live|msn)\./i.test(email) ? email : email.split("@")[1]);
    const t = c.gmail_thread_ids?.[0];
    const acct = t ? threadAcct.get(t) : undefined;
    const lead: Lead = {
      venue,
      city: ct?.city ?? "",
      state: ct?.state ?? "",
      fee: c.fee_amount,
      artists: [...new Set([...(c.sheet_artists ?? []), ...(c.sheet_assigned_artist ? [c.sheet_assigned_artist] : [])])],
      dates: c.sheet_dates ?? [],
      window: c.sheet_window,
      interest: c.sheet_interest!,
      routingArea: c.sheet_routing_area,
      note: c.sheet_note ?? "",
      nextStep: c.sheet_next_step,
      noteArtist: c.sheet_note_artist,
    };
    return {
      c,
      lead,
      contactName: [ct?.first_name, ct?.last_name].filter((s) => s && s !== "Folks").join(" "),
      email,
      coord: ct?.lat != null ? { lat: ct.lat, lng: ct.lng! } : ct?.city ? cityCoord.get(key(ct.city, ct.state)) : undefined,
      link: acct && t ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(acct)}#all/${t}` : "",
    };
  });

  // ---- 2. Place or refresh what moved ---------------------------------------
  const writes: Write[] = [];
  // Venues that have since passed come off the sheet (rows Jayme hasn't touched).
  for (const c of passed) {
    const placements = (c.sheet_placements ?? []).map((p) => {
      const wb = books.get(p.artist);
      if (!("row" in p) || !wb || p.tab !== wb.tab) return p;
      const w = withdrawLead(wb, p);
      writes.push(...w);
      if (w.length) result.withdrawn++;
      return { artist: p.artist, kind: "withdrawn" as const, venue: p.venue };
    });
    const { error } = await supabase.from("conversations").update({ sheet_placements: placements, sheet_synced_at: now.toISOString() }).eq("id", c.id);
    if (error) result.errors.push(`${c.thread_key.slice(0, 40)}: ${error.message}`);
  }
  // Leads sitting on a day the band can't take (an own show the artist marked,
  // Jayme Nov 19) move off it, every pass -- the artist can mark a day long
  // after the lead was placed.
  for (const v of view) {
    const placements = [...(v.c.sheet_placements ?? [])];
    let moved = false;
    for (const prior of placements) {
      const wb = books.get(prior.artist);
      if (!wb || !("row" in prior) || prior.tab !== wb.tab) continue;
      const lead = leadFor(v.lead, prior.artist);
      const up = confirmStatus({ artist: prior.artist, wb, prior, lead });
      writes.push(...up);
      const res = evictBlocked({ artist: prior.artist, wb, prior, lead, bookings, today });
      if (!res) continue;
      placements.splice(placements.indexOf(prior), 1, res.placement);
      writes.push(...res.writes);
      result.placed++;
      moved = true;
    }
    if (!moved) continue;
    v.c.sheet_placements = placements;
    const { error } = await supabase.from("conversations").update({ sheet_placements: placements }).eq("id", v.c.id);
    if (error) result.errors.push(`evict ${v.c.thread_key.slice(0, 40)}: ${error.message}`);
  }
  for (const v of view) {
    const changed = !v.c.sheet_synced_at || (v.c.summarized_at && v.c.summarized_at > v.c.sheet_synced_at);
    if (!changed || !v.lead.artists.length) continue;
    const placements = [...(v.c.sheet_placements ?? [])];
    for (const artist of v.lead.artists) {
      const wb = books.get(artist);
      if (!wb) continue;
      const prior = placements.find((p) => p.artist === artist);
      const lead = leadFor(v.lead, artist);
      if (prior) {
        if ("row" in prior && prior.tab === wb.tab) {
          const moved = relocateLead({ artist, wb, prior, lead, bookings, today });
          if (moved) {
            placements.splice(placements.indexOf(prior), 1, moved.placement);
            writes.push(...moved.writes);
            result.placed++;
            continue;
          }
          const promoted = promoteLead({ artist, wb, prior, lead, bookings, today });
          if (promoted) {
            placements.splice(placements.indexOf(prior), 1, promoted.placement);
            writes.push(...promoted.writes);
            result.placed++;
            continue;
          }
          const kept = carriedParts(prior.note);
          const note = joinNote(kept.booked, lead.note, ...kept.extra, nextPart(lead.nextStep));
          const w = refreshNote(wb, prior, note);
          if (w) {
            writes.push(w);
            prior.note = note;
            result.notesRefreshed++;
          }
        }
        continue;
      }
      const { placement, writes: w } = placeLead({ artist, wb, lead, bookings, today });
      placements.push(placement);
      writes.push(...w);
      if (w.length) result.placed++;
    }
    v.c.sheet_placements = placements;
  }
  // ---- 2b. On / off the table: every venue talking about each day ---------
  const validationRequests: unknown[] = [];
  // Rows whose Venue Name already carries an options pop-up from an earlier
  // pass, so a pop-up whose options are gone gets cleared (and only those).
  const ownNotes = await readOptionNotes([...books.values()].map((wb) => wb.tab));
  // Rows for the hidden Venue Choices tab the Apps Script reads (see docs/venue-choices.gs).
  const choiceRows: Cell[][] = [];
  const { data: ddSetting } = await supabase.from("app_settings").select("value").eq("key", "workbook_venue_dropdown").maybeSingle();
  const venueDropdownsOn = ddSetting?.value === true || ddSetting?.value === "true";
  const optionValues: Cell[][] = [];
  const optionKinds: ("artist" | "date" | "live" | "off")[] = [];
  const optionArtists: string[] = [];
  const dayRows = new Map<string, OptionRow[]>();
  const pendingDeals = Object.values(await loadDeals(supabase)).filter((d) => d.decision !== "Yes");
  for (const [artist, wb] of books) {
    const entries: TableEntry[] = [];
    const items: OptionItem[] = [];
    for (const v of view) {
      const settled = v.lead.dates.some((d) => d.kind === "confirmed" && (d.artist ? d.artist === artist : v.lead.artists.includes(artist)));
      for (const d of v.lead.dates) {
        if (d.artist ? d.artist !== artist : !v.lead.artists.includes(artist)) continue;
        if (settled && d.kind !== "confirmed") continue;
        if (d.kind === "confirmed" && bookings.some((b) => b.artist === artist && b.range && b.range[0] <= (d.end ?? d.start) && d.start <= b.range[1] && !sameVenue(b.venue, v.lead.venue))) continue;
        items.push({ venue: v.lead.venue, city: v.lead.city, state: v.lead.state, fee: v.lead.artists.length > 1 ? null : v.lead.fee, kind: d.kind, start: d.start, end: d.end, note: leadFor(v.lead, artist).note, next: leadFor(v.lead, artist).nextStep ?? "", last: (v.c.last_message_at ?? "").slice(0, 10), link: v.link, off: v.lead.interest === "talk_later" ? "not now" : false });
      }
    }
    for (const c of all) if (c.sheet_interest === "declined" && c.venue) for (const d of c.sheet_dates ?? []) if (d.artist ? d.artist === artist : (c.sheet_artists ?? []).includes(artist)) items.push({ venue: c.venue, city: "", state: "", fee: null, kind: "declined", start: d.start, end: d.end, note: c.sheet_note_artist && c.sheet_note_artist !== artist ? "" : c.sheet_note ?? "", next: "", last: (c.last_message_at ?? "").slice(0, 10), link: "", off: "passed" });
    items.push(...(manual.get(artist) ?? []));
    const threadVenues = all.flatMap((c) => ((c.sheet_placements ?? []).some((p) => p.artist === artist && "row" in p) ? [c.venue ?? "", ...(c.sheet_placements ?? []).filter((p) => p.artist === artist).map((p) => p.venue ?? "")] : [])).filter(Boolean);
    const optionRows = applyOverrides(pendingDealsAsOffers(dateOptions({ artist, wb, items, bookings, today, threadVenues }), pendingDeals, artist), overrides.filter((o) => o.artist === artist));
    dayRows.set(artist, optionRows);
    const block = optionsBlock(artist, optionRows);
    if (block.values.length) { optionArtists.push(artist); optionValues.push(...block.values); optionKinds.push(...block.kinds); }
    const add = (venue: string, lead: Pick<Lead, "artists" | "dates" | "fee"> & Partial<Pick<Lead, "city" | "state" | "note" | "nextStep">>, off: TableEntry["off"]) => {
      const forArtist = (d: Lead["dates"][number]) => (d.artist ? d.artist === artist : lead.artists.includes(artist));
      // Once a venue confirms, its earlier offers are history (Marigny, Nov 19).
      const settled = lead.dates.some((d) => d.kind === "confirmed" && forArtist(d));
      for (const d of lead.dates) {
        if (!forArtist(d)) continue;
        if (settled && d.kind !== "confirmed") continue;
        // The pitch's anchor show read as this venue's date (see placeLead).
        if (d.kind === "confirmed" && bookings.some((b) => b.artist === artist && b.range && b.range[0] <= (d.end ?? d.start) && d.start <= b.range[1] && !sameVenue(b.venue, venue))) continue;
        entries.push({ venue, start: d.start, end: d.end, kind: d.kind, fee: lead.artists.length > 1 ? null : lead.fee, off, city: lead.city, state: lead.state, note: joinNote(lead.note, nextPart(lead.nextStep)) });
      }
    };
    // "Talk later" means not this time: the dates they discussed are off the table.
    for (const v of view) add(v.lead.venue, leadFor(v.lead, artist), v.lead.interest === "talk_later" ? "not now" : false);
    for (const c of all) if (c.sheet_interest === "declined" && c.venue) add(c.venue, { artists: c.sheet_artists ?? [], dates: c.sheet_dates ?? [], fee: null }, "passed");
    // K shows a count with every competing option in a dropdown (Nov 19).
    // Once the Venue Choices script is installed, the dropdown moves to
    // Venue Name (C) and picking a venue refills the row; K keeps the count.
    const dd = tableDropdowns(tableColumns(wb, entries), sheetIdOf.get(wb.tab) ?? -1);
    writes.push(dd.write);
    const sid = sheetIdOf.get(wb.tab);
    if (sid != null) {
      // The hover pop-ups (Dec 4) are retired: the Day by day tabs show every
      // option in the open (Dec 16). Passing no choices clears the old notes.
      validationRequests.push(...optionNotes(wb, new Map(), sid, ownNotes.get(wb.tab) ?? new Set()));
      if (venueDropdownsOn) {
        writes.push(...ownShowPlaces(wb));
        const repaired = repairSwitchedRows(wb, entries);
        writes.push(...repaired);
        result.switchRepairs = (result.switchRepairs ?? 0) + repaired.length / 2;
        const choices = dayChoices(wb, entries);
        validationRequests.push(dd.requests[0], ...venueDropdowns(wb, choices, sid));
        for (const list of choices.values()) for (const c of list) choiceRows.push([wb.tab, c.row, c.venue, c.status, c.city, c.state, c.fee, c.note]);
      } else validationRequests.push(dd.requests[0]); // no dropdowns: the options pop-up replaces them (Dec 4)
    }
  }
  if (writes.length) await batchUpdateValues(SHEET, writes, "RAW");
  await batchUpdate(SHEET, validationRequests);
  if (venueDropdownsOn) {
    await writeVenueChoices(sheetIdOf.get(CHOICES_TAB), choiceRows);
    await syncShowing(sheetIdOf.get(SHOWING_TAB), writes);
  }
  await writeDateOptions(sheetIdOf.get("Date Options"), optionValues, optionKinds, optionArtists);
  try {
    const deals = await syncDealsTab(supabase, SHEET, sheetIdOf, now);
    result.dealsDecided = deals.decided;
    result.dealsWaiting = deals.waiting;
  } catch (e) {
    result.errors.push(`deals tab: ${(e as Error).message}`);
  }
  try {
    result.dayByDay = await writeDayByDay(supabase, { titles, books, dayRows, available, overrides, picked, today, now, deadline: started + 18_000 });
  } catch (e) {
    result.errors.push(`day by day: ${(e as Error).message}`);
  }
  for (const v of view) {
    const changed = !v.c.sheet_synced_at || (v.c.summarized_at && v.c.summarized_at > v.c.sheet_synced_at);
    if (!changed) continue;
    const { error } = await supabase.from("conversations").update({ sheet_placements: v.c.sheet_placements ?? [], sheet_synced_at: now.toISOString() }).eq("id", v.c.id);
    if (error) result.errors.push(`${v.c.thread_key.slice(0, 40)}: ${error.message}`);
  }

  // ---- 3b. Routing: interested venues near every date on a calendar ---------
  // Laid out in blocks, one per date on an artist's calendar: a coloured bar
  // naming the stop and its open days, the interested venues under it, then
  // a blank row. A flat table repeated the same stop on every row, which
  // Jayme found hard to read.
  const routing: Cell[][] = [];
  const routingLinks: Cell[][] = [];
  type Segment = { text: string; style: "artist" | "dates" | "venue" | "status" | "city" | "sep" | "open" };
  const bars: { row: number; artist: string; segments: Segment[] }[] = [];
  const routingHot: number[] = []; // rows whose venue said "if you're routing nearby"
  // Every run on every calendar, for the Leads tab's "Near a booked date".
  const runIndex: { artist: string; when: string; coords: Coord[]; confirmed: boolean }[] = [];
  // Every stop on every calendar, for routing puzzles and the reply drafter.
  const allStops: CalStop[] = [];
  for (const [artist, wb] of books) {
    type Day = { venue: string; status: string; city: string; state: string };
    const cal = new Map<string, Day>();
    const unavailable = new Set<string>();
    for (const [iso, row] of wb.rowOfIso) {
      const r = wb.grid[row - 1] ?? [];
      const venue = isPlaceholder(r[2]) ? "" : String(r[2] ?? "").trim();
      if (venue) cal.set(iso, { venue, status: String(r[1] ?? "").trim() || "—", city: String(r[3] ?? ""), state: String(r[4] ?? "") });
      const avail = String(r[7] ?? "").trim();
      if (avail === "Unavailable") unavailable.add(iso);
      if (/^booked/i.test(avail) && !cal.has(iso)) {
        const [c = "", st = ""] = String(r[8] ?? "").split(",").map((x) => x.trim());
        cal.set(iso, { venue: "Artist's own show", status: "Booked by artist", city: c, state: st });
      }
    }
    for (const b of bookings.filter((b) => b.artist === artist && b.range))
      for (const iso of eachDay(b.range![0], b.range![1])) if (wb.rowOfIso.has(iso) && !cal.has(iso)) cal.set(iso, { venue: b.venue, status: b.status, city: b.city, state: b.state });

    const isos = [...wb.rowOfIso.keys()].sort();
    // Stops: consecutive days at one venue.
    type Stop = { i: number; j: number; day: Day; where: Coord };
    const stops: Stop[] = [];
    for (let i = 0; i < isos.length; i++) {
      const day = cal.get(isos[i]);
      if (!day || (i > 0 && cal.get(isos[i - 1]) && sameVenue(cal.get(isos[i - 1])!.venue, day.venue))) continue;
      let j = i;
      while (j + 1 < isos.length && cal.get(isos[j + 1]) && sameVenue(cal.get(isos[j + 1])!.venue, day.venue)) j++;
      // The day's own city first: a fuzzy name match can land on a venue's
      // agent elsewhere (Old Settlers in Austin matched an agent in Colorado).
      const where = cityCoord.get(key(day.city, day.state)) ?? (day.city ? undefined : view.find((v) => sameVenue(v.lead.venue, day.venue))?.coord);
      if (where) {
        stops.push({ i, j, day, where });
        allStops.push({ artist, start: isos[i], end: isos[j], venue: day.venue, city: day.city, state: day.state, status: day.status, coord: where });
      }
    }
    // Runs: stops within RUN_GAP_DAYS and RUN_MILES of the one before are one
    // block. Cottonwood (Fort Collins) then two Chautauqua nights (Boulder)
    // each listed the same Colorado venues; as one run they list them once.
    const runs: Stop[][] = [];
    for (const st of stops) {
      const last = runs[runs.length - 1]?.at(-1);
      if (last && st.i - last.j <= RUN_GAP_DAYS && miles(last.where, st.where) <= RUN_MILES) runs[runs.length - 1].push(st);
      else runs.push([st]);
    }
    for (const run of runs) {
      const i = run[0].i;
      const j = run[run.length - 1].j;
      const openIsos: string[] = [];
      for (let k = Math.max(0, i - 3); k <= Math.min(isos.length - 1, j + 3); k++) if (!cal.has(isos[k]) && !unavailable.has(isos[k])) openIsos.push(isos[k]);
      const near = view
        .filter((v) => v.coord && !run.some((st) => sameVenue(v.lead.venue, st.day.venue)) && (v.lead.artists.length === 0 || v.lead.artists.includes(artist)))
        .map((v) => ({ v, d: Math.min(...run.map((st) => miles(st.where, v.coord!))) }))
        .filter((n) => n.d <= RADIUS_MILES)
        .sort(
          (a, b) =>
            Number(b.v.lead.interest === "if_routing") - Number(a.v.lead.interest === "if_routing") ||
            Number(b.v.lead.artists.includes(artist)) - Number(a.v.lead.artists.includes(artist)) ||
            a.d - b.d,
        )
        .slice(0, MAX_PER_ANCHOR);
      runIndex.push({
        artist,
        when: compactRange(isos[i], isos[j]),
        coords: run.map((st) => st.where),
        // A run is confirmed if any of its shows is: a Confirmed row (Jayme's
        // or from Master) or a show the artist booked themselves.
        confirmed: run.some((st) => /^confirmed|booked by artist/i.test(st.day.status)),
      });
      if (!near.length) continue;
      const when = i === j ? fmtDay(isos[i]) : `${fmtDay(isos[i])} – ${fmtDay(isos[j])}`;
      // Each piece in its own style (see the bar formatting below): artist,
      // dates, venue and status, city, then the open days without weekdays.
      const segments: Segment[] = [
        { text: artist.toUpperCase(), style: "artist" },
        { text: "   ", style: "sep" },
        { text: when, style: "dates" },
      ];
      run.forEach((st, n) => {
        segments.push({ text: n === 0 ? "   " : "   /   ", style: "sep" });
        segments.push({ text: st.day.venue, style: "venue" });
        const label = [st.day.status === "—" ? "" : st.day.status, run.length > 1 ? fmtDay(isos[st.i]) : ""].filter(Boolean).join(", ");
        if (label) segments.push({ text: ` (${label})`, style: "status" });
        const place = [st.day.city, st.day.state].filter(Boolean).join(", ");
        if (place) segments.push({ text: `  ${place}`, style: "city" });
      });
      segments.push({ text: openIsos.length ? `\nOpen nearby: ${compactDays(openIsos)}` : "\nNo open days within 3 days either side", style: "open" });
      // Sheet row numbers: row 1 is the header, so routing[k] lands on row k + 2.
      bars.push({ row: routing.length + 2, artist, segments });
      routing.push([""]);
      routingLinks.push([""]);
      for (const n of near) {
        if (n.v.lead.interest === "if_routing") routingHot.push(routing.length + 2);
        routing.push([
          n.v.lead.venue,
          [n.v.lead.city, n.v.lead.state].filter(Boolean).join(", "),
          String(Math.round(n.d)),
          INTEREST_LABEL[n.v.lead.interest] ?? n.v.lead.interest,
          [n.v.contactName, n.v.email].filter(Boolean).join(" · "),
          n.v.lead.note,
        ]);
        routingLinks.push([n.v.link ? `=HYPERLINK("${n.v.link}","Open email")` : ""]);
        result.routingRows++;
      }
      routing.push([""]);
      routingLinks.push([""]);
    }
  }

  // ---- 3b. Leads: interest with no artist yet, by region ----------------------
  // Sections per region with a summary bar, the "if routing" venues first,
  // and for each venue the nearest dates already on any artist's calendar --
  // the connection Jayme would otherwise have to work out in his head.
  const order = ["if_routing", "specific_date", "artist_no_date", "talk_later", "general_roster"];
  const leads = view
    .filter((v) => !v.lead.artists.length)
    .sort(
      (a, b) =>
        (a.c.region ?? "zz").localeCompare(b.c.region ?? "zz") ||
        order.indexOf(a.lead.interest) - order.indexOf(b.lead.interest) ||
        a.lead.state.localeCompare(b.lead.state) ||
        a.lead.city.localeCompare(b.lead.city),
    );
  result.leads = leads.length;
  const leadRows: Cell[][] = [];
  const leadLinks: Cell[][] = [];
  const leadIds: Cell[][] = [];
  const regionBars: { row: number; end: number; region: string; text: string; split: number }[] = [];
  const leadRowAt: { row: number; interest: string }[] = [];
  const nearCells: { row: number; parts: { text: string; confirmed: boolean }[] }[] = [];
  for (const region of [...new Set(leads.map((v) => v.c.region ?? "Other"))]) {
    const group = leads.filter((v) => (v.c.region ?? "Other") === region);
    const count = (k: string) => group.filter((v) => v.lead.interest === k).length;
    const tally = [`${group.length} venue${group.length === 1 ? "" : "s"}`, ...order.filter((k) => count(k)).map((k) => `${count(k)} ${(INTEREST_LABEL[k] ?? k).toLowerCase()}`)].join(" · ");
    const title = region.toUpperCase();
    regionBars.push({ row: leadRows.length + 2, end: leadRows.length + 1 + group.length, region, text: `${title}   ${tally}`, split: title.length });
    leadRows.push([""]);
    leadLinks.push([""]);
    leadIds.push([""]);
    for (const v of group) {
      // ✓ confirmed, ○ prospective (inquiry, hold, offer); confirmed first.
      const parts = v.coord
        ? runIndex
            .map((r) => ({ r, d: Math.min(...r.coords.map((c) => miles(c, v.coord!))) }))
            .filter((n) => n.d <= RADIUS_MILES)
            .sort((a, b) => Number(b.r.confirmed) - Number(a.r.confirmed) || a.d - b.d)
            .slice(0, 3)
            .map((n) => ({ text: `${n.r.confirmed ? "✓" : "○"} ${n.r.artist} · ${n.r.when} · ${Math.round(n.d)} mi`, confirmed: n.r.confirmed }))
        : [];
      const near = parts.map((x) => x.text).join("\n");
      if (parts.length) nearCells.push({ row: leadRows.length + 2, parts });
      leadRowAt.push({ row: leadRows.length + 2, interest: v.lead.interest });
      leadRows.push([
        v.lead.venue,
        [v.lead.city, v.lead.state].filter(Boolean).join(", "),
        INTEREST_LABEL[v.lead.interest] ?? v.lead.interest,
        [v.lead.routingArea ? `Near ${v.lead.routingArea}` : "", ...v.lead.dates.map(fmtRange), v.lead.window ?? ""].filter(Boolean).join(" · "),
        near,
        [v.contactName, v.email].filter(Boolean).join("\n"),
        v.lead.note,
        v.lead.nextStep ?? "",
        (v.c.last_message_at ?? "").slice(0, 10),
      ]);
      leadLinks.push([v.link ? `=HYPERLINK("${v.link}","Open email")` : ""]);
      leadIds.push([v.c.id]);
    }
    leadRows.push([""]);
    leadLinks.push([""]);
    leadIds.push([""]);
  }

  // ---- Write Leads and Routing ----------------------------------------------
  // RAW, not USER_ENTERED: Sheets otherwise reads "Fri, May 21" as a date in
  // the current year and redraws its weekday. Only the links are formulas.
  await batchClear(SHEET, ["Leads!A1:N3000", "Routing!A1:L3000"]);
  await batchUpdateValues(
    SHEET,
    [
      { range: "Leads!A1", values: [LEADS_HEADER, ...leadRows] },
      { range: "Leads!L2", values: leadIds },
      { range: "Routing!A1", values: [ROUTING_HEADER, ...routing] },
    ],
    "RAW",
  );
  await batchUpdateValues(
    SHEET,
    [
      { range: "Leads!J2", values: leadLinks },
      { range: "Routing!G2", values: routingLinks },
    ],
    "USER_ENTERED",
  );
  // Routing blocks: reset last run's merges and colours, then draw this run's.
  const routingId = sheetIdOf.get("Routing");
  if (routingId !== undefined) {
    const all = { sheetId: routingId, startRowIndex: 0, endRowIndex: 3000, startColumnIndex: 0, endColumnIndex: 12 };
    const rowRange = (row: number, c0 = 0, c1 = ROUTING_HEADER.length) => ({ sheetId: routingId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: c0, endColumnIndex: c1 });
    await batchUpdate(SHEET, [
      { clearBasicFilter: { sheetId: routingId } },
      { unmergeCells: { range: all } },
      { repeatCell: { range: all, cell: { userEnteredFormat: { verticalAlignment: "TOP", wrapStrategy: "WRAP" } }, fields: "userEnteredFormat" } },
      { updateSheetProperties: { properties: { sheetId: routingId, gridProperties: { frozenRowCount: 1 } }, fields: "gridProperties.frozenRowCount" } },
      { repeatCell: { range: rowRange(1), cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.93, green: 0.93, blue: 0.93 }, verticalAlignment: "TOP" } }, fields: "userEnteredFormat(textFormat,backgroundColor,verticalAlignment)" } },
      ...[230, 140, 55, 150, 240, 460, 95].map((w, i) => ({
        updateDimensionProperties: { range: { sheetId: routingId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: w }, fields: "pixelSize" },
      })),
      ...bars.flatMap((b) => {
        const bg = ARTIST_COLOR[b.artist] ?? { red: 0.92, green: 0.92, blue: 0.92 };
        const deep = { red: bg.red * 0.42, green: bg.green * 0.42, blue: bg.blue * 0.42 };
        const STYLE: Record<Segment["style"], object> = {
          artist: { bold: true, fontSize: 12, foregroundColor: deep },
          dates: { bold: true, fontSize: 11, foregroundColor: { red: 0.1, green: 0.25, blue: 0.62 } },
          venue: { bold: true, fontSize: 11, foregroundColor: { red: 0.1, green: 0.1, blue: 0.1 } },
          status: { bold: false, fontSize: 10, foregroundColor: { red: 0.3, green: 0.3, blue: 0.3 } },
          city: { italic: true, fontSize: 10, foregroundColor: { red: 0.38, green: 0.38, blue: 0.38 } },
          sep: { fontSize: 11 },
          open: { bold: false, fontSize: 10, foregroundColor: { red: 0.25, green: 0.25, blue: 0.25 } },
        };
        let at = 0;
        const runs = b.segments.map((seg) => {
          const r = { startIndex: at, format: STYLE[seg.style] };
          at += seg.text.length;
          return r;
        });
        return [
          { mergeCells: { range: rowRange(b.row), mergeType: "MERGE_ALL" } },
          {
            updateCells: {
              range: rowRange(b.row, 0, 1),
              rows: [{ values: [{ userEnteredValue: { stringValue: b.segments.map((x) => x.text).join("") }, textFormatRuns: runs }] }],
              fields: "userEnteredValue,textFormatRuns",
            },
          },
          {
            repeatCell: {
              range: rowRange(b.row),
              cell: { userEnteredFormat: { backgroundColor: bg, wrapStrategy: "WRAP", verticalAlignment: "MIDDLE", padding: { top: 6, bottom: 6, left: 6, right: 6 } } },
              fields: "userEnteredFormat(backgroundColor,wrapStrategy,verticalAlignment,padding)",
            },
          },
        ];
      }),
      ...routingHot.map((row) => ({
        repeatCell: {
          range: rowRange(row, 3, 4),
          cell: { userEnteredFormat: { textFormat: { bold: true, foregroundColor: { red: 0.1, green: 0.45, blue: 0.2 } } } },
          fields: "userEnteredFormat.textFormat",
        },
      })),
    ]);
  }

  // Leads layout: region bars, interest chips, bold venues, italic next
  // steps, a "Bring into" dropdown on every venue row, the id column hidden.
  const leadsId = sheetIdOf.get("Leads");
  if (leadsId !== undefined) {
    const all = { sheetId: leadsId, startRowIndex: 0, endRowIndex: 3000, startColumnIndex: 0, endColumnIndex: 14 };
    const cells = (row: number, c0: number, c1: number) => ({ sheetId: leadsId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: c0, endColumnIndex: c1 });
    const col = (c: number) => ({ sheetId: leadsId, startRowIndex: 1, endRowIndex: 3000, startColumnIndex: c, endColumnIndex: c + 1 });
    const picks = { condition: { type: "ONE_OF_LIST", values: [...books.keys()].map((a) => ({ userEnteredValue: a })) }, strict: true, showCustomUi: true };
    await batchUpdate(SHEET, [
      { clearBasicFilter: { sheetId: leadsId } },
      { unmergeCells: { range: all } },
      { setDataValidation: { range: all } },
      { repeatCell: { range: all, cell: { userEnteredFormat: { verticalAlignment: "TOP", wrapStrategy: "WRAP", textFormat: { fontSize: 10 } } }, fields: "userEnteredFormat" } },
      { updateSheetProperties: { properties: { sheetId: leadsId, gridProperties: { frozenRowCount: 1 } }, fields: "gridProperties.frozenRowCount" } },
      { repeatCell: { range: cells(1, 0, LEADS_HEADER.length), cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.93, green: 0.93, blue: 0.93 } } }, fields: "userEnteredFormat(textFormat,backgroundColor)" } },
      ...[210, 130, 140, 170, 270, 210, 380, 230, 90, 90, 190, 60].map((w, i) => ({
        updateDimensionProperties: { range: { sheetId: leadsId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: w }, fields: "pixelSize" },
      })),
      { updateDimensionProperties: { range: { sheetId: leadsId, dimension: "COLUMNS", startIndex: ID_COL, endIndex: ID_COL + 1 }, properties: { hiddenByUser: true }, fields: "hiddenByUser" } },
      { repeatCell: { range: col(0), cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: 10 } } }, fields: "userEnteredFormat.textFormat" } },
      // Region tint first, so the interest chips and bars below paint over it.
      ...regionBars.map((b) => ({
        repeatCell: {
          range: { sheetId: leadsId, startRowIndex: b.row, endRowIndex: b.end + 1, startColumnIndex: 0, endColumnIndex: PICK_COL + 1 },
          cell: { userEnteredFormat: { backgroundColor: REGION_TINT[b.region] ?? REGION_TINT.Other } },
          fields: "userEnteredFormat.backgroundColor",
        },
      })),
      ...nearCells.map(({ row, parts }) => {
        let at = 0;
        const runs = parts.map((p, n) => {
          const r = {
            startIndex: at,
            format: p.confirmed
              ? { bold: true, fontSize: 10, foregroundColor: { red: 0.1, green: 0.45, blue: 0.2 } }
              : { bold: false, fontSize: 10, foregroundColor: { red: 0.42, green: 0.42, blue: 0.42 } },
          };
          at += p.text.length + (n < parts.length - 1 ? 1 : 0);
          return r;
        });
        return {
          updateCells: {
            range: cells(row, 4, 5),
            rows: [{ values: [{ userEnteredValue: { stringValue: parts.map((p) => p.text).join("\n") }, textFormatRuns: runs }] }],
            fields: "userEnteredValue,textFormatRuns",
          },
        };
      }),
      { repeatCell: { range: col(7), cell: { userEnteredFormat: { textFormat: { italic: true, fontSize: 10, foregroundColor: { red: 0.3, green: 0.3, blue: 0.3 } } } }, fields: "userEnteredFormat.textFormat" } },
      ...leadRowAt.flatMap(({ row, interest }) => [
        { repeatCell: { range: cells(row, 2, 3), cell: { userEnteredFormat: { backgroundColor: INTEREST_COLOR[interest] ?? INTEREST_COLOR.general_roster, textFormat: { bold: interest === "if_routing", fontSize: 10 } } }, fields: "userEnteredFormat(backgroundColor,textFormat)" } },
        { setDataValidation: { range: cells(row, PICK_COL, PICK_COL + 1), rule: picks } },
      ]),
      ...regionBars.flatMap((b) => [
        { mergeCells: { range: cells(b.row, 0, PICK_COL + 1), mergeType: "MERGE_ALL" } },
        {
          updateCells: {
            range: cells(b.row, 0, 1),
            rows: [
              {
                values: [
                  {
                    userEnteredValue: { stringValue: b.text },
                    textFormatRuns: [
                      { startIndex: 0, format: { bold: true, fontSize: 12, foregroundColor: { red: 0.12, green: 0.2, blue: 0.35 } } },
                      { startIndex: b.split, format: { bold: false, fontSize: 10, foregroundColor: { red: 0.3, green: 0.3, blue: 0.3 } } },
                    ],
                  },
                ],
              },
            ],
            fields: "userEnteredValue,textFormatRuns",
          },
        },
        {
          repeatCell: {
            range: cells(b.row, 0, PICK_COL + 1),
            cell: { userEnteredFormat: { backgroundColor: deeper(REGION_TINT[b.region] ?? REGION_TINT.Other), verticalAlignment: "MIDDLE", padding: { top: 6, bottom: 6, left: 6, right: 6 } } },
            fields: "userEnteredFormat(backgroundColor,verticalAlignment,padding)",
          },
        },
      ]),
    ]);
  }
  // ---- 4. Routing puzzles (clusters of interest) + calendar stops ------------
  // Read by the Monday morning briefing and the reply drafter.
  const puzzleLeads: PuzzleLead[] = view
    .filter((v) => v.coord)
    .map((v) => ({ id: v.c.id, venue: v.lead.venue, city: v.lead.city, state: v.lead.state, coord: v.coord!, interest: v.lead.interest, artists: v.lead.artists, window: v.lead.window, fee: v.lead.fee, pitchedRecently: v.c.last_direction === "outbound" && now.getTime() - Date.parse(v.c.last_message_at ?? "") <= 21 * 864e5 }));
  // Runs Jayme has closed (e.g. Rakish passing through Mars Hill between
  // Arizona and the Northeast) aren't offered as anchors anywhere.
  const closed = ((await supabase.from("app_settings").select("value").eq("key", ROUTING_CLOSED_KEY).maybeSingle()).data?.value ?? []) as Closed[];
  const openStops = allStops.filter((s) => s.end >= today && !isClosed(s, closed));
  const snapshot = { updated: now.toISOString(), puzzles: findPuzzles(puzzleLeads, openStops, today), stops: openStops };
  const { error: snapErr } = await supabase.from("app_settings").upsert({ key: ROUTING_SNAPSHOT_KEY, value: snapshot }, { onConflict: "key" });
  if (snapErr) result.errors.push(`routing snapshot: ${snapErr.message}`);
  result.puzzles = snapshot.puzzles.length;

  return result;
}

/** One "Day by day · <Artist>" tab per artist: Jayme's copy in Master,
 * right after the artist's (hidden) workbook, with the Action column; a
 * read-only copy in the artist's own Tour Dates file. Rewritten only when
 * what it shows has changed (or Jayme just picked an action), and only while
 * the tick has time left: cron-job.org kills it at 30s, and each copy costs
 * a few seconds. Whatever is left waits for the next pass. */
const DAY_KEYS = "workbook_daybyday_keys";
const OVERRIDES_KEY = "workbook_daybyday_overrides";
const ARTIST_DAY_TAB = "Day by day";
async function writeDayByDay(
  supabase: SupabaseClient,
  o: { titles: { title: string; sheetId: number; index?: number }[]; books: Map<string, Workbook>; dayRows: Map<string, OptionRow[]>; available: Map<string, Map<string, string>>; overrides: Override[]; picked: Set<string>; today: string; now: Date; deadline: number },
): Promise<number> {
  const { titles, books, today, now } = o;
  const prev = ((await supabase.from("app_settings").select("value").eq("key", DAY_KEYS).maybeSingle()).data?.value ?? {}) as Record<string, string>;
  const next = { ...prev };
  const lastYear = Math.max(...titles.map((t) => Number((t.title.match(/ (\d{4}) Workbook$/) ?? [])[1] ?? 0)));
  const end = `${lastYear}-12-31`;
  const updated = now.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Denver" });
  let written = 0;
  for (const [artist, wb] of books) {
    const rows = o.dayRows.get(artist) ?? [];
    const gone = o.overrides.filter((x) => x.artist === artist && x.iso === "none" && x.action === "Remove");
    const undated = undatedRows(wb).filter((u) => !gone.some((g) => g.venue === u.venue || sameVenue(g.venue, u.venue)));
    const available = o.available.get(artist) ?? new Map<string, string>();
    const key = createHash("sha1").update(dayByDayKey(rows, undated, today, end, available)).digest("hex");
    // Jayme's copy in Master.
    const title = dayByDayTab(artist);
    let sheetId = titles.find((t) => t.title === title)?.sheetId;
    if (sheetId === undefined || prev[artist] !== key || o.picked.has(artist)) {
      if (Date.now() > o.deadline) break;
      if (sheetId === undefined) {
        const after = titles.find((t) => t.title === wb.tab)?.index;
        const res = await batchUpdateReplies(SHEET, [{ addSheet: { properties: { title, ...(after !== undefined ? { index: after + 1 } : {}), tabColor: { red: 0.89, green: 0.45, blue: 0 } } } }]);
        sheetId = res[0].addSheet.properties.sheetId as number;
        // Later tabs shift right by one; keep the local indexes true.
        if (after !== undefined) for (const t of titles) if (t.index !== undefined && t.index > after) t.index++;
        titles.push({ title, sheetId, index: after !== undefined ? after + 1 : undefined });
      }
      const reqs = dayByDayRequests({ artist, sheetId, rows, undated, available, today, end, updated, editable: true });
      for (let i = 0; i < reqs.length; i += 500) await batchUpdate(SHEET, reqs.slice(i, i + 500));
      next[artist] = key;
      written++;
    }
    // The artist's read-only copy in their own file.
    const file = ARTIST_FILES[artist];
    if (file && prev[`${artist}@file`] !== key) {
      if (Date.now() > o.deadline) break;
      const ft = await getSheetTitles(file);
      let fid = ft.find((t) => t.title === ARTIST_DAY_TAB)?.sheetId;
      if (fid === undefined) {
        const res = await batchUpdateReplies(file, [{ addSheet: { properties: { title: ARTIST_DAY_TAB, index: 1, tabColor: { red: 0.89, green: 0.45, blue: 0 } } } }]);
        fid = res[0].addSheet.properties.sheetId as number;
        await batchUpdate(file, [{ addProtectedRange: { protectedRange: { range: { sheetId: fid }, description: "Drawn from Jayme's booking sheet -- add your dates on My dates", editors: { users: ["jayme@jaymestone.com", "admin@jaymestone.com"] } } } }]);
      }
      const reqs = dayByDayRequests({ artist, sheetId: fid, rows, undated, available, today, end, updated, editable: false });
      for (let i = 0; i < reqs.length; i += 500) await batchUpdate(file, reqs.slice(i, i + 500));
      next[`${artist}@file`] = key;
      written++;
    }
  }
  if (written) await supabase.from("app_settings").upsert({ key: DAY_KEYS, value: next }, { onConflict: "key" });
  return written;
}

/** The Date Options tab: rewritten in full, then formatted -- artist bars in
 * each artist's colour, date lines bold on grey, passes greyed out. Skipped
 * if the tab doesn't exist (scripts/tmp/create_date_options_tab creates it). */
async function writeDateOptions(sheetId: number | undefined, values: Cell[][], kinds: ("artist" | "date" | "live" | "off")[], artists: string[]) {
  if (sheetId === undefined) return;
  await batchClear(SHEET, ["'Date Options'!A1:I5000"]);
  await batchUpdateValues(SHEET, [{ range: "'Date Options'!A1", values: [OPTIONS_HEADER, ...values] }], "USER_ENTERED");
  const reqs: unknown[] = [
    { unmergeCells: { range: { sheetId, startRowIndex: 0, endRowIndex: 5000 } } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: 5000, startColumnIndex: 0, endColumnIndex: 9 }, cell: { userEnteredFormat: { backgroundColor: { red: 1, green: 1, blue: 1 }, textFormat: { bold: false, foregroundColor: { red: 0, green: 0, blue: 0 }, fontSize: 10 }, wrapStrategy: "CLIP" } }, fields: "userEnteredFormat(backgroundColor,textFormat,wrapStrategy)" } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 9 }, cell: { userEnteredFormat: { backgroundColor: { red: 0.13, green: 0.2, blue: 0.33 }, textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } } } }, fields: "userEnteredFormat(backgroundColor,textFormat)" } },
    { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1 } }, fields: "gridProperties.frozenRowCount" } },
  ];
  let a = 0;
  kinds.forEach((k, i) => {
    const row = i + 1;
    if (k === "artist") {
      const color = ARTIST_COLOR[artists[a++]] ?? { red: 0.9, green: 0.9, blue: 0.9 };
      reqs.push({ mergeCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: 9 }, mergeType: "MERGE_ALL" } });
      reqs.push({ repeatCell: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: 9 }, cell: { userEnteredFormat: { backgroundColor: deeper(color), textFormat: { bold: true, fontSize: 12 } } }, fields: "userEnteredFormat(backgroundColor,textFormat)" } });
    } else if (k === "date") {
      reqs.push({ mergeCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: 9 }, mergeType: "MERGE_ALL" } });
      reqs.push({ repeatCell: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: 9 }, cell: { userEnteredFormat: { backgroundColor: { red: 0.93, green: 0.93, blue: 0.93 }, textFormat: { bold: true } } }, fields: "userEnteredFormat(backgroundColor,textFormat)" } });
    } else if (k === "off") {
      reqs.push({ repeatCell: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: 9 }, cell: { userEnteredFormat: { textFormat: { foregroundColor: { red: 0.6, green: 0.6, blue: 0.6 }, strikethrough: false } } }, fields: "userEnteredFormat.textFormat.foregroundColor" } });
    }
  });
  await batchUpdate(SHEET, reqs);
}

/** The hidden Venue Choices tab: one row per competing option per day, which
 * the spreadsheet's onEdit script (docs/venue-choices.gs) copies into the
 * row when Jayme picks that venue in Venue Name. Rewritten in full. */
const CHOICES_TAB = "Venue Choices";
const SHOWING_TAB = "Venue Choices (showing)";

/** The Venue Choices script remembers which venue each row is showing, so a
 * switch saves the right venue's details. When this pass rewrites a row's
 * Venue Name itself, that memory is updated to match -- otherwise the next
 * switch would file this pass's details under the venue it replaced. */
async function syncShowing(sheetId: number | undefined, writes: { range: string; values: Cell[][] }[]) {
  const changed = new Map<string, string>();
  for (const w of writes) {
    const m = w.range.match(/^'(.+ \d{4} Workbook)'!B(\d+):G\2$/);
    if (m) changed.set(`${m[1]}|${m[2]}`, String(w.values[0]?.[1] ?? "").trim());
  }
  if (!changed.size) return;
  if (sheetId == null) await batchUpdate(SHEET, [{ addSheet: { properties: { title: SHOWING_TAB, hidden: true } } }]);
  const [cur] = await batchGet(SHEET, [`'${SHOWING_TAB}'!A2:C20000`]);
  const rows = new Map<string, Cell[]>();
  for (const r of cur ?? []) if (r[0]) rows.set(`${r[0]}|${Number(r[1])}`, [r[0], Number(r[1]), r[2] ?? ""]);
  for (const [k, venue] of changed) {
    const [tab, row] = k.split("|");
    if (venue) rows.set(k, [tab, Number(row), venue]);
    else rows.delete(k);
  }
  await batchClear(SHEET, [`'${SHOWING_TAB}'!A1:C20000`]);
  await batchUpdateValues(SHEET, [{ range: `'${SHOWING_TAB}'!A1`, values: [["Tab", "Row", "Venue"], ...rows.values()] }], "RAW");
}
async function writeVenueChoices(sheetId: number | undefined, rows: Cell[][]) {
  if (sheetId == null) {
    await batchUpdate(SHEET, [{ addSheet: { properties: { title: CHOICES_TAB, hidden: true } } }]);
  }
  await batchClear(SHEET, [`'${CHOICES_TAB}'!A1:H20000`]);
  await batchUpdateValues(SHEET, [{ range: `'${CHOICES_TAB}'!A1`, values: [["Tab", "Row", "Venue", "Status", "City", "State", "Fee", "Notes"], ...rows] }], "RAW");
}

/** Rows (1-based) per tab whose Venue Name note is an options pop-up. */
async function readOptionNotes(tabs: string[]): Promise<Map<string, Set<number>>> {
  const out = new Map<string, Set<number>>();
  if (!tabs.length) return out;
  type Grid = { sheets: { properties: { title: string }; data?: { startRow?: number; rowData?: { values?: { note?: string }[] }[] }[] }[] };
  const r = await getSpreadsheet<Grid>(SHEET, "sheets(properties.title,data(startRow,rowData.values.note))", tabs.map((t) => `'${t}'!C1:C400`));
  for (const sh of r.sheets ?? []) {
    const set = new Set<number>();
    for (const d of sh.data ?? []) (d.rowData ?? []).forEach((rd, i) => { if ((rd.values?.[0]?.note ?? "").startsWith(OPTIONS_NOTE_HEAD)) set.add((d.startRow ?? 0) + i + 1); });
    out.set(sh.properties.title, set);
  }
  return out;
}
