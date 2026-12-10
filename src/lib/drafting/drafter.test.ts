import { describe, it, expect } from "vitest";
import { noFeeComma } from "./drafter";

describe("noFeeComma", () => {
  it("drops the comma from four-figure fees only", () => {
    expect(noFeeComma("Could you come up to $2,400 for one set? $500 is low; $12,000 is high, $1,500.")).toBe("Could you come up to $2400 for one set? $500 is low; $12,000 is high, $1500.");
  });
});
