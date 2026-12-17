import { describe, expect, it } from "vitest";
import { formalOffer, sameLead, settle, nameInside, dateOptions, optionsBlock } from "./options";
import { toWorkbook } from "./plan";

function workbook(extra: Record<number, unknown[]> = {}) {
  const jan1 = 46388; // 2027-01-01
  const grid: unknown[][] = [["Date", "Status", "Venue Name", "City", "State", "Artist Fee", "Notes", "Avail", "Where", "Artist notes"]];
  for (let i = 0; i < 10; i++) grid.push([jan1 + i]);
  for (const [row, values] of Object.entries(extra)) grid[Number(row) - 1] = values;
  return toWorkbook("Rakish 2027 Workbook", grid as never);
}
const item = (over = {}) => ({ venue: "Falcon Bowl", city: "Milwaukee", state: "WI", fee: 500, kind: "offered", start: "2027-01-02", end: null, note: "Ben offered $500", next: "Reply", last: "2026-11-13", link: "", off: false as const, ...over });

describe("dateOptions", () => {
  it("lists every venue on a date, firmest first, without duplicating the day-row venue", () => {
    const wb = workbook({ 3: [46389, "Hold", "Grand Theater", "Wausau", "WI", "", "note"] }); // Jan 2
    const rows = dateOptions({
      artist: "Rakish", wb, bookings: [], today: "2026-11-14",
      items: [item(), item({ venue: "Grand Theater", kind: "offered" }), item({ venue: "Cedar", kind: "asked_about", note: "pitched Jan 2" }), item({ venue: "Lopez", kind: "declined" })],
    });
    expect(rows.map((r) => [r.venue, r.status])).toEqual([["Grand Theater", "Hold"], ["Falcon Bowl", "Offer / open for them"], ["Cedar", "Asked"], ["Lopez", "Passed"]]);
  });
  it("includes the artist's own shows and skips past dates and long windows", () => {
    const wb = workbook({ 4: [46390, "", "", "", "", "", "", "Booked (own show)", "Chicago IL", "Residency"] }); // Jan 3
    const rows = dateOptions({ artist: "Rakish", wb, bookings: [], today: "2027-01-02", items: [item({ start: "2027-01-01" }), item({ venue: "Season", kind: "offered", start: "2027-01-01", end: "2027-01-30" })] });
    expect(rows.map((r) => [r.iso, r.venue, r.status])).toEqual([["2027-01-03", "Residency", "Booked (own show)"]]);
  });
  it("shows only dates with a live option", () => {
    const wb = workbook();
    const rows = dateOptions({ artist: "Rakish", wb, bookings: [], today: "2026-11-14", items: [item({ kind: "declined", venue: "Lopez" }), item({ start: "2027-01-05" })] });
    const { values, kinds } = optionsBlock("Rakish", rows);
    expect(values[0]).toEqual(["RAKISH"]);
    expect(String(values[1][0])).toMatch(/Jan 5, 2027 {2}· {2}1 in play/);
    expect(kinds).toEqual(["artist", "date", "live", "off"]);
  });
});

describe("formalOffer", () => {
  it("counts only a venue's named figure as an offer", () => {
    expect(formalOffer("$400 offer for Fri")).toBe(true);
    expect(formalOffer("they offered $1750 gtd")).toBe(true);
    expect(formalOffer("we quoted $3000; no offer yet")).toBe(false);
    expect(formalOffer("asked for an offer")).toBe(false);
  });
});

describe("sameLead", () => {
  it("matches two names for one venue", () => {
    expect(sameLead("West Genesee Central Schools jazz festival", "West Genesee Jazz Festival (West Genesee High School)")).toBe(true);
    expect(sameLead("City Opera House", "Town Hall")).toBe(false);
    expect(sameLead("The Freight", "Freight & Salvage")).toBe(false);
  });
});

describe("settle", () => {
  const r = (o: Record<string, unknown>) => ({ iso: "2027-07-15", status: "Confirmed", venue: "X", where: "Durango, CO", fee: "", note: "", next: "", last: "", link: "", rank: 1, off: false, ...o });
  it("drops a confirmed venue's other dates and merges one show under two names", () => {
    const out = settle([
      r({ venue: "Buckley Park", note: "Master: Confirmed" }),
      r({ venue: "Fort Lewis College Summer Concerts", fee: "$5000" }),
      r({ iso: "2027-02-14", venue: "De la Luz Soundstage", where: "Holyoke, MA" }),
      r({ iso: "2027-02-11", venue: "De la Luz Soundstage", where: "Holyoke, MA", status: "Asked", rank: 4 }),
    ]);
    expect(out.map((x) => [x.iso, x.venue, x.fee])).toEqual([["2027-07-15", "Buckley Park", "$5000"], ["2027-02-14", "De la Luz Soundstage", ""]]);
  });
});

describe("nameInside", () => {
  it("matches one name inside another, not shared generic words", () => {
    expect(nameInside("Cottonwood Concerts", "Cottonwood Cottage Concerts")).toBe(true);
    expect(nameInside("eTown", "eTown Hall")).toBe(true);
    expect(nameInside("Wheatland Festival", "Wheatland Music Festival")).toBe(true);
    expect(nameInside("Caramoor", "City Winery / Caramoor American Roots Music Festival")).toBe(true);
    expect(nameInside("Barn", "The Barn at Flanders")).toBe(false);
    expect(nameInside("Robin Theater", "Ten Pound Fiddle")).toBe(false);
    expect(nameInside("Madison County Arts Council", "Surry Arts Council")).toBe(false);
  });
});
