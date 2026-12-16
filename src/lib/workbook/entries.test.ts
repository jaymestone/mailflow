import { describe, expect, it } from "vitest";
import { overlayEntries, parseAddRows, parseMyRows } from "./entries";
import { toWorkbook } from "./plan";

const wb = () => toWorkbook("X 2027 Workbook", [["Date"], [46389], [46390], [46391]]); // Jan 2-4 2027

describe("entries", () => {
  it("reads My dates as ranges and lays own shows onto the grid", () => {
    const e = parseMyRows("Rakish", [[46389, 46390, "Own show", "Town Hall", "Asheville, NC", ""], [46391, "", "Unavailable", "", "", "family"]]);
    expect(e.map((x) => [x.start, x.end, x.kind])).toEqual([["2027-01-02", "2027-01-03", "booked"], ["2027-01-04", "2027-01-04", "unavailable"]]);
    const w = wb();
    expect(overlayEntries(w, e)).toEqual([]);
    expect(w.grid[1].slice(7, 10)).toEqual(["Booked (own show)", "Asheville, NC", "Town Hall"]);
    expect(w.grid[3][7]).toBe("Unavailable");
  });
  it("puts Jayme's dates on a free day, and outside the year as items", () => {
    const e = parseAddRows([["Rakish", 46389, "", "Hold", "Grange", "Ely, MN", "$800", ""], ["Rakish", 46800, "", "Offer", "Far", "", "", ""]]);
    const w = wb();
    const items = overlayEntries(w, e);
    expect(w.grid[1][2]).toBe("Grange");
    expect(items.map((i) => [i.venue, i.kind, i.exact])).toEqual([["Far", "offered", true]]);
  });
});
