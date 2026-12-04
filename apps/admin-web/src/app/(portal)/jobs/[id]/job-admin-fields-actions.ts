"use server";

import { z } from "zod";
import { adminUpdatePosting } from "../../../../lib/entities";
import { describeAdminActionError } from "../../../../lib/describe-admin-error";
import { POSTING_REASON_CODES } from "../../../../lib/company-vocabulary";
import type { AdminActionOutcome } from "../../../../lib/admin-action-result";

const input = z.object({
  postingId: z.string().uuid(),
  changes: z.record(z.string(), z.unknown()),
  reasonCategory: z.enum(POSTING_REASON_CODES),
  reasonText: z
    .string()
    .trim()
    .min(15, "The reason needs at least 15 characters.")
    .max(500, "The reason needs at most 500 characters."),
});

/**
 * #3114 — the admin-only half of a posting: employment type, the interview (the campus drive is
 * `interview_mode = campus_drive`), and the work-location fields. It goes through the one admin
 * edit route, so every change carries a written reason and lands in the audit trail.
 */
export async function updateJobAdminFieldsAction(
  raw: unknown,
): Promise<AdminActionOutcome> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  }
  if (Object.keys(parsed.data.changes).length === 0) {
    return { ok: false, error: "Nothing changed." };
  }
  try {
    const res = await adminUpdatePosting(parsed.data.postingId, {
      changes: parsed.data.changes,
      reasonCode: parsed.data.reasonCategory,
      reasonText: parsed.data.reasonText,
    });
    return {
      ok: true,
      changed: res.changed,
      message: res.changed ? "Saved." : "Already set this way. Nothing changed.",
    };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}
