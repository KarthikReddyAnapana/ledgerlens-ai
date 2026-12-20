/** Verify greeting changes at the exact local-hour boundaries used by the UI. */

import { describe, expect, it } from "vitest";
import { getGreeting } from "./greeting";

describe("getGreeting", () => {
  it.each([
    [0, "Good morning"],
    [11, "Good morning"],
    [12, "Good afternoon"],
    [16, "Good afternoon"],
    [17, "Good evening"],
    [23, "Good evening"],
  ])("greets appropriately at local hour %i", (hour, expected) => {
    expect(getGreeting(new Date(2026, 0, 1, hour))).toBe(expected);
  });
});
