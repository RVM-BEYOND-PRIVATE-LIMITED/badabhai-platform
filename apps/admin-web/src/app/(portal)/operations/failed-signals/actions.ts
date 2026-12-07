"use server";

import { z } from "zod";
import { isAdminForbidden, isAdminRequestError } from "../../../../lib/admin-http";
import { describeAdminActionError } from "../../../../lib/describe-admin-error";
import { replayOutboundSignal } from "../../../../lib/outbound-signals";

const reasonSchema = z.string().trim().min(15).max(500);

/**
 * The reason rule the server holds: 15–500 characters, no phone, email or other hard identifier
 * (it is stored on `audit_logs`, which erasure does not reach). Checked here only to spare a
 * round trip; the server is still the authority.
 */
const REPLAY_REASON_REFUSED =
  "The reason was refused. Keep it 15–500 characters, with no phone, email or other ID.";

export type ReplaySignalResult =
  | { ok: true; outcome: "replayed" | "already_replayed" }
  | {
      ok: false;
      code: "reason" | "not_dead" | "superseded" | "gone" | "forbidden" | "error";
      message: string;
    };

/**
 * #3155 — put one dead outbound signal back on the sender's work list.
 *
 * Every answer the reference documents gets its own code so the row can say the right thing:
 * `replayed`, `already_replayed` (a harmless repeat), `signal_not_dead`, `signal_superseded`,
 * `404` (gone, or the switch is off), and `403` (the role lost the capability).
 */
export async function replaySignalAction(
  signalId: string,
  reasonText: string,
): Promise<ReplaySignalResult> {
  const reason = reasonText.trim();
  if (!reasonSchema.safeParse(reason).success) {
    return { ok: false, code: "reason", message: "Give a reason of 15–500 characters." };
  }

  try {
    const res = await replayOutboundSignal(signalId, reason);
    return { ok: true, outcome: res.outcome };
  } catch (err) {
    if (isAdminForbidden(err)) {
      return {
        ok: false,
        code: "forbidden",
        message: "Your role cannot send a failed RVM signal again.",
      };
    }
    if (isAdminRequestError(err) && err.status === 404) {
      return {
        ok: false,
        code: "gone",
        message: "This signal no longer exists, or the feature is off.",
      };
    }
    if (isAdminRequestError(err) && err.status === 409) {
      const reason = typeof err.body?.reason === "string" ? err.body.reason : undefined;
      if (reason === "signal_not_dead") {
        return { ok: false, code: "not_dead", message: "This signal is no longer failed." };
      }
      if (reason === "signal_superseded") {
        return {
          ok: false,
          code: "superseded",
          message: "A newer signal for this mark exists, so this one can't be sent again.",
        };
      }
      return { ok: false, code: "error", message: describeAdminActionError(err) };
    }
    if (isAdminRequestError(err) && (err.status === 400 || err.status === 422)) {
      return { ok: false, code: "reason", message: REPLAY_REASON_REFUSED };
    }
    return { ok: false, code: "error", message: describeAdminActionError(err) };
  }
}
