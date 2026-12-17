import type { AdminActionSuccess } from "../../../lib/admin-action-result";

/**
 * #3282 — the words and rules "Erase details" shares between its dialogs and its Server Action.
 * A plain module: a `"use server"` file may export only async functions.
 */
export const ERASE_REASON_MIN = 15;
export const ERASE_REASON_MAX = 500;

/** The API never says which word matched, so neither does this. */
export const ERASE_REASON_RULE =
  "The reason must be 15–500 characters and must not include the person's name, email or phone.";

/** Counted after trimming, as the API counts it. */
export function eraseReasonFits(reason: string): boolean {
  const length = reason.trim().length;
  return length >= ERASE_REASON_MIN && length <= ERASE_REASON_MAX;
}

/**
 * How long "Erase details" stays off after the confirmation opens. The button lands where
 * "Continue" was, so without this the second half of a double-click on "Continue" would erase
 * someone for good before anyone read who. Longer than a slow double-click (500ms).
 */
export const ERASE_ARM_DELAY_MS = 800;

/** No clear answer: the erasure may have happened. Repeating it is safe (`changed: false`). */
export const ERASE_UNANSWERED =
  "BadaBhai gave no clear answer, so the details may already be erased. It is safe to try again.";

/**
 * Why an erasure did not happen, so the dialog knows what to offer:
 *  - `reason`: the reason was refused; correct it.
 *  - `final`: it can never succeed for this admin; close.
 *  - `retry`: try the same thing again.
 */
export type EraseAdminDetailsOutcome =
  | AdminActionSuccess
  | { ok: false; kind: "reason" | "final" | "retry"; error: string };
