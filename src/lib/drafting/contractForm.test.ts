import { describe, it, expect } from "vitest";
import { linkForm, parseTerms } from "./contractForm";
const R = ["The Little Mercies", "Amanda Pascali"];
describe("linkForm", () => {
  it("links 'this form [FORM LINK]' once", () => {
    expect(linkForm("Please fill out this form [FORM LINK], and Anya", "https://c/v/x")).toBe("Please fill out [this form](https://c/v/x), and Anya");
  });
  it("links a bare placeholder", () => expect(linkForm("Fill out [FORM LINK].", "u")).toBe("Fill out [this form](u)."));
});
describe("parseTerms", () => {
  it("reads terms and normalizes artist and fee", () => {
    expect(parseTerms('```json\n{"artist":"amanda pascali","venue":"Christwood","showDate":"2027-01-23","guarantee":"$1,000","contactName":"Steven Buchholz"}\n```', R))
      .toEqual({ artist: "Amanda Pascali", venue: "Christwood", showDate: "2027-01-23", guarantee: 1000, contactName: "Steven Buchholz", lodging: null });
  });
  it("reads agreed lodging", () => {
    expect(parseTerms('{"artist":"Amanda Pascali","venue":"X","showDate":"2027-01-01","lodging":{"rooms":2,"nights":1}}', R)?.lodging).toEqual({ rooms: 2, nights: 1 });
    expect(parseTerms('{"artist":"Amanda Pascali","venue":"X","showDate":"2027-01-01","lodging":"none"}', R)?.lodging).toBe("none");
    expect(parseTerms('{"artist":"Amanda Pascali","venue":"X","showDate":"2027-01-01","lodging":{"rooms":"lots"}}', R)?.lodging).toBeNull();
  });
  it("refuses a missing date or unknown artist", () => {
    expect(parseTerms('{"artist":"Amanda Pascali","venue":"X","showDate":null}', R)).toBeNull();
    expect(parseTerms('{"artist":"Someone","venue":"X","showDate":"2027-01-01"}', R)).toBeNull();
  });
});
