import { describe, expect, it } from "vitest";
import { dayByDayDays, dayByDayRequests, plainFee, shortVenue } from "./daybyday";
import type { OptionRow } from "./options";

const row = (over: Partial<OptionRow>): OptionRow => ({ iso: "2027-03-05", status: "Asked", venue: "Cedar", where: "", fee: "", note: "", next: "", last: "", link: "", rank: 4, off: false, ...over });

describe("day by day", () => {
  it("shows a confirmed day alone and drops passes", () => {
    const d = dayByDayDays([row({ status: "Confirmed", venue: "Grand" }), row({ venue: "Cedar" }), row({ iso: "2027-03-06", status: "Passed", off: true })]);
    expect(d.get("2027-03-05")!.map((r) => r.venue)).toEqual(["Grand"]);
    expect(d.has("2027-03-06")).toBe(false);
  });
  it("keeps every live option on a contested day", () => {
    const d = dayByDayDays([row({ venue: "B" }), row({ status: "Hold", venue: "A" }), row({ status: "Offer / open for them", venue: "C" })]);
    expect(d.get("2027-03-05")!.map((r) => r.venue)).toEqual(["A", "C", "B"]);
  });
  it("shortens venue names to one line", () => {
    expect(shortVenue("The Freight & Salvage (Berkeley)")).toBe("Freight & Salvage");
    expect(shortVenue("Folkmoot USA — International Festival")).toBe("Folkmoot USA");
    expect(shortVenue("Charles H. Wright Museum of African American History").length).toBeLessThanOrEqual(36);
  });
  it("builds a request set for a date range", () => {
    const reqs = dayByDayRequests({ artist: "The Little Mercies", sheetId: 1, rows: [row({}), row({ venue: "B" })], today: "2027-03-01", end: "2027-03-10", updated: "now" });
    expect(reqs.length).toBeGreaterThan(10);
  });
});

describe("plainFee", () => {
  it("drops the comma up to four digits only, and adds a missing $", () => {
    expect(plainFee("$3,000")).toBe("$3000");
    expect(plainFee("$12,500")).toBe("$12,500");
    expect(plainFee("2500")).toBe("$2500");
    expect(plainFee("$1,500 + lodging")).toBe("$1500 + lodging");
  });
});
