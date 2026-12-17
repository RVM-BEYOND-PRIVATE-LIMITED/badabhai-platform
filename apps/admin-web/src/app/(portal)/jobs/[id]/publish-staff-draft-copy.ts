import type { AdminActionOutcome } from "../../../../lib/admin-action-result";

/**
 * #3274 — the publish got no clear answer, so it may or may not have happened. Shared by the button
 * (no answer from this portal) and its Server Action (no clear answer from the API), so the
 * operator is never told "try again" about a job that may already be live.
 *
 * "Open the job page", not "refresh": the button also sits on the create form, which shows no job
 * status and would lose the draft it just made.
 */
export const PUBLISH_UNANSWERED =
  "BadaBhai gave no clear answer, so the job may already be live. Open the job page to check before trying again.";

/** `maybeLive`: a failure after which the job may be live, so "not live yet" is no longer true. */
export type PublishStaffDraftOutcome = AdminActionOutcome & { maybeLive?: boolean };
