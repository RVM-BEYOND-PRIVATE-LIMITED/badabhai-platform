import { describe, expect, it } from "vitest";
import {
  WAIVER_END_DATE_INVALID,
  WAIVER_END_DATE_PAST,
  waiverEndDateError,
} from "./waiver-end-date";

/**
 * #2992 — the same end-date rule the form guards with and the server action validates with.
 * Today is read in India time (UTC+05:30), not the host's zone.
 */
const NOW = new Date("2026-11-20T05:00:00.000Z");

describe("waiverEndDateError", () => {
  it("treats an empty value as open-ended", () => {
    expect(waiverEndDateError(undefined, NOW)).toBeNull();
    expect(waiverEndDateError("", NOW)).toBeNull();
    expect(waiverEndDateError("   ", NOW)).toBeNull();
  });

  it("accepts today and later India days", () => {
    expect(waiverEndDateError("2026-11-20", NOW)).toBeNull();
    expect(waiverEndDateError("2026-12-31", NOW)).toBeNull();
  });

  it("refuses a day before today in India time", () => {
    expect(waiverEndDateError("2026-11-19", NOW)).toBe(WAIVER_END_DATE_PAST);
  });

  it("refuses a malformed or impossible day", () => {
    for (const value of ["2026-02-30", "31-12-2026", "2026-12-31T00:00", "tomorrow", "2026-13-01"]) {
      expect(waiverEndDateError(value, NOW), value).toBe(WAIVER_END_DATE_INVALID);
    }
  });

  it("uses the IST calendar day, not UTC: 19 Nov 20:00 UTC is already 20 Nov in India", () => {
    const lateUtc = new Date("2026-11-19T20:00:00.000Z");
    expect(waiverEndDateError("2026-11-20", lateUtc)).toBeNull();
    expect(waiverEndDateError("2026-11-19", lateUtc)).toBe(WAIVER_END_DATE_PAST);
  });
});
