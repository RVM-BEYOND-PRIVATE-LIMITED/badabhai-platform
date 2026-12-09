"use server";

import { z } from "zod";
import { isAdminRequestError } from "../../../lib/admin-http";
import { describeAdminActionError } from "../../../lib/describe-admin-error";
import { setWaiver } from "../../../lib/waivers";
import {
  WAIVER_END_DATE_ON_CLEAR,
  WAIVER_END_DATE_PAST,
  waiverEndDateError,
} from "../../../lib/waiver-end-date";

/**
 * #2992 — a set may carry an optional last day (`YYYY-MM-DD`, India time). The API refuses one
 * while its end-date switch is off (400) and one before today (400); a waiver already in force
 * with another end date is a 409 that says to clear it first.
 */
const WAIVER_END_DATE_DIFFERS =
  "This waiver is in force with a different end date. Clear it, then set it again.";
const WAIVER_END_DATES_OFF = "End dates on waivers are not switched on yet.";

const inputSchema = z
  .object({
    scope: z.enum(["company", "job"]),
    companyId: z.string().uuid(),
    postingId: z.string().uuid().optional(),
    active: z.boolean(),
    reasonText: z.string().trim().min(15).max(500),
    endsOn: z.string().trim().optional(),
  })
  .superRefine((input, ctx) => {
    if (!input.endsOn) return;
    if (!input.active) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endsOn"],
        message: WAIVER_END_DATE_ON_CLEAR,
      });
      return;
    }
    const problem = waiverEndDateError(input.endsOn);
    if (problem) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["endsOn"], message: problem });
    }
  });

/**
 * `refresh` — the waiver in force is not the one this page shows (the 409): reload the page so the
 * switch offers what the waiver really is, then show the message beside it.
 */
export type SetWaiverResult =
  | { ok: true; changed: boolean; message: string }
  | { ok: false; error: string; refresh?: true };

export async function setWaiverAction(input: unknown): Promise<SetWaiverResult> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the waiver." };
  }
  try {
    const res = await setWaiver(parsed.data);
    return {
      ok: true,
      changed: res.changed,
      message: res.changed
        ? res.active
          ? "Waiver set."
          : "Waiver cleared."
        : "Nothing changed — the waiver was already in that state.",
    };
  } catch (err) {
    if (isAdminRequestError(err)) {
      if (err.status === 409) return { ok: false, error: WAIVER_END_DATE_DIFFERS, refresh: true };
      if (err.status === 400 && /end dates on waivers/i.test(err.message)) {
        return { ok: false, error: WAIVER_END_DATES_OFF };
      }
      // The browser's day can lag India's at midnight; the API's refusal says it plainly.
      if (err.status === 400 && /before today/i.test(err.message)) {
        return { ok: false, error: WAIVER_END_DATE_PAST };
      }
    }
    return { ok: false, error: describeAdminActionError(err) };
  }
}
