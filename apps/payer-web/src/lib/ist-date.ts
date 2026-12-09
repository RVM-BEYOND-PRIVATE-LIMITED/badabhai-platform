/**
 * Dates on the company website are India dates (Play launch PL-K20, P-48). The pages render on a
 * server whose clock is UTC, so `toISOString().slice(0, 10)` put a purchase made between 00:00 and
 * 05:29 IST on the day before, while the invoice PDF (IST) showed the right day.
 */

const IST = "Asia/Kolkata";

// en-CA formats a date as yyyy-mm-dd.
const DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: IST,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const LONG_DAY = new Intl.DateTimeFormat("en-IN", {
  timeZone: IST,
  day: "2-digit",
  month: "short",
  year: "numeric",
});

/** ISO → the IST calendar day as yyyy-mm-dd; echoes the input when it is not a date. */
export function istDay(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : DAY.format(d);
}

/** ISO → the IST calendar day as "09 Dec 2026"; echoes the input when it is not a date. */
export function istLongDay(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : LONG_DAY.format(d);
}
