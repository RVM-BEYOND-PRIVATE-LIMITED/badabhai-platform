import { isCalendarDay, istDayOf } from "./ist-day";

/**
 * #2992 — the optional last day of a waiver, as the admin form and its server action both read it.
 *
 * The API takes `YYYY-MM-DD` only, as an India-time day, and refuses one before today. The same
 * checks run in the browser (so the operator sees the problem before sending) and in the Server
 * Action (which cannot trust the browser). Pure, so the two share one answer.
 */
export const WAIVER_END_DATE_INVALID = "Enter a real end date as YYYY-MM-DD.";
export const WAIVER_END_DATE_PAST = "Choose today or a later date (India time).";
export const WAIVER_END_DATE_ON_CLEAR = "An end date is only sent when setting a waiver.";
export const WAIVER_END_DATE_INCOMPLETE =
  "Enter a full, real date, or empty it to run until cleared.";

/** Why `value` is not a usable end date on `now`'s IST day; `null` when it is fine or empty. */
export function waiverEndDateError(
  value: string | undefined,
  now: Date = new Date(),
): string | null {
  const day = value?.trim();
  if (!day) return null;
  if (!isCalendarDay(day)) return WAIVER_END_DATE_INVALID;
  if (day < istDayOf(now)) return WAIVER_END_DATE_PAST;
  return null;
}

/**
 * The form field's answer. A date typed only in part, or an impossible one, reads as `""` (the
 * browser reports it through `validity.badInput`), which would otherwise set a waiver that runs
 * until cleared without a word.
 */
export function waiverEndDateFieldError(
  value: string | undefined,
  incomplete: boolean,
  now: Date = new Date(),
): string | null {
  if (incomplete) return WAIVER_END_DATE_INCOMPLETE;
  return waiverEndDateError(value, now);
}
