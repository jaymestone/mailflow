import { describe, expect, it } from "vitest";
import { windowFilter, type SendWindow } from "./tick";

const DENVER: SendWindow = { days: ["mon", "tue", "wed", "thu", "fri"], start_hour: 7, end_hour: 16, timezone: "America/Denver" };
const LONDON: SendWindow = { days: ["mon", "tue", "wed", "thu", "fri"], start_hour: 8, end_hour: 17, timezone: "Europe/London" };
const EU = [{ id: "amanda", send_window: LONDON }];

describe("windowFilter", () => {
  it("sends only the Europe campaign on a London morning, Denver night", () => {
    expect(windowFilter(DENVER, EU, new Date("2026-12-07T09:00:00Z"))).toEqual({ only_campaigns: ["amanda"] });
  });
  it("keeps US campaigns going and holds the Europe one once London has closed", () => {
    expect(windowFilter(DENVER, EU, new Date("2026-12-07T20:00:00Z"))).toEqual({ skip_campaigns: ["amanda"] });
  });
  it("sends everything when both windows are open", () => {
    expect(windowFilter(DENVER, EU, new Date("2026-12-07T15:00:00Z"))).toEqual({});
  });
  it("sends nothing on a weekend", () => {
    expect(windowFilter(DENVER, EU, new Date("2026-12-05T10:00:00Z"))).toBeNull();
  });
  it("a global holiday pause stops campaigns with their own window too", () => {
    expect(windowFilter({ ...DENVER, paused_until: "2026-12-08" }, EU, new Date("2026-12-07T09:00:00Z"))).toBeNull();
  });
  it("with no campaign windows behaves exactly as before", () => {
    expect(windowFilter(DENVER, [], new Date("2026-12-07T15:00:00Z"))).toEqual({});
    expect(windowFilter(DENVER, [], new Date("2026-12-07T03:00:00Z"))).toBeNull();
  });
});
