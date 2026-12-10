import { describe, it, expect } from "vitest";
import { artistsIn } from "./artists";
import { gateDecision, type Verdict } from "./fitCheck";

describe("artistsIn", () => {
  it("finds artists by name or agency link, in any case", () => {
    expect(artistsIn("[SUMMER CAMARGO](https://www.jaymestone.com/agency/summer-camargo) and Rakish")).toEqual(["Summer Camargo", "Rakish"]);
    expect(artistsIn("Just circling back on Summer Camargo and Sam Reider & The Human Hands for Hornby Festival.")).toEqual(["Summer Camargo", "Sam Reider & The Human Hands"]);
  });
  it("tells the duo from the Human Hands", () => {
    expect(artistsIn("JORGE GLEM & SAM REIDER play cuatro")).toEqual(["Jorge Glem & Sam Reider"]);
    expect(artistsIn("Jorge Glem and Sam Reider, plus Sam Reider and the Human Hands")).toEqual(["Jorge Glem & Sam Reider", "Sam Reider & The Human Hands"]);
  });
  it("handles Charlie & The Tropicales spelled every way, and Samir's misspelling", () => {
    expect(artistsIn("CHARLIE &amp; THE TROPICALES")).toEqual(["Charlie & The Tropicales"]);
    expect(artistsIn("charlie-and-the-tropicales")).toEqual(["Charlie & The Tropicales"]);
    expect(artistsIn("Samir Langis")).toEqual(["Samir Langus"]);
  });
  it("finds nothing in a roster-only email", () => {
    expect(artistsIn("here's my [full roster](https://www.jaymestone.com/agency)")).toEqual([]);
  });
});

describe("gateDecision", () => {
  const v = (o: Record<string, Verdict>) => new Map(Object.entries(o));
  it("sends only when every named artist is fit or approved", () => {
    expect(gateDecision(["Rakish"], v({ Rakish: "fit" }))).toEqual({ send: true });
    expect(gateDecision(["Rakish", "Bonnie Paine"], v({ Rakish: "fit", "Bonnie Paine": "approved" }))).toEqual({ send: true });
  });
  it("holds when a verdict is missing, pending, no or unsure", () => {
    expect(gateDecision(["Rakish"], v({}))).toEqual({ send: false, missing: ["Rakish"], held: [] });
    expect(gateDecision(["Rakish", "Summer Camargo"], v({ Rakish: "pending", "Summer Camargo": "no" }))).toEqual({ send: false, missing: [], held: ["Rakish", "Summer Camargo"] });
    expect(gateDecision(["Lily Henley"], v({ "Lily Henley": "unsure" }))).toEqual({ send: false, missing: [], held: ["Lily Henley"] });
  });
});
