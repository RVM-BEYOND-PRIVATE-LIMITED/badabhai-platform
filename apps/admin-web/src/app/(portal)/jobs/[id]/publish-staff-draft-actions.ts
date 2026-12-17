"use server";

import { z } from "zod";
import { isAdminRequestError } from "../../../../lib/admin-http";
import { POSTING_REASON_CODES } from "../../../../lib/company-vocabulary";
import { describeAdminActionError } from "../../../../lib/describe-admin-error";
import { publishStaffPosting } from "../../../../lib/staff-posting";
import { PUBLISH_UNANSWERED, type PublishStaffDraftOutcome } from "./publish-staff-draft-copy";

/** The API's machine-readable reason on a publish that names no postable trade (#2635). */
const TRADE_REQUIRED_REASON = "posting_trade_required";

const TRADE_REQUIRED =
  "A live job must name a trade companies can post, and this draft doesn't. Leave it for the company: it picks a trade, then publishes.";
const NOT_FOUND =
  "That job wasn't found, or its company is suspended or archived, so it can't go live.";
const NOT_A_STAFF_DRAFT =
  "This job isn't a staff draft any more, so it may already be live. Open the job page to check.";

const input = z.object({
  postingId: z.string().uuid(),
  reasonCode: z.enum(POSTING_REASON_CODES),
  reasonText: z.string().trim().min(15, "The reason needs at least 15 characters.").max(500),
});

/**
 * #3274 — put a job staff drafted for a company live in the company's name (#3266, owner ruling
 * 16 Dec 2026). The API checks the capability, runs the company's own publish, records the reason
 * and emails the company.
 */
export async function publishStaffDraftAction(raw: unknown): Promise<PublishStaffDraftOutcome> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the reason." };
  }
  const { postingId, reasonCode, reasonText } = parsed.data;
  try {
    await publishStaffPosting(postingId, { reasonCode, reasonText });
    return {
      ok: true,
      changed: true,
      // Not "gets an email": a company that signs in by phone may have none on file.
      message: "The job is live in the company's name. The company is emailed if it has an address.",
    };
  } catch (err) {
    if (isAdminRequestError(err)) {
      if (err.status === 400 && err.body?.reason === TRADE_REQUIRED_REASON) {
        return { ok: false, error: TRADE_REQUIRED };
      }
      if (err.status === 404) return { ok: false, error: NOT_FOUND };
      if (err.status === 409) return { ok: false, error: NOT_A_STAFF_DRAFT, maybeLive: true };
      // The API publishes first and emails the company after, so a timeout (0), a 5xx or an
      // answer that could not be read can all come back for a job that is already live.
      if (err.status >= 500 || err.status < 400) {
        return { ok: false, error: PUBLISH_UNANSWERED, maybeLive: true };
      }
    }
    return { ok: false, error: describeAdminActionError(err) };
  }
}
