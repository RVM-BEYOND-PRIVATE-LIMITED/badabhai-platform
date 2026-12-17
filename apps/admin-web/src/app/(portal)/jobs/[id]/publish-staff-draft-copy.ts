/**
 * #3274 — the publish got no clear answer, so it may or may not have happened. Shared by the button
 * (no answer from this portal) and its Server Action (no clear answer from the API), so the
 * operator is never told "try again" about a job that may already be live.
 */
export const PUBLISH_UNANSWERED =
  "Couldn't reach BadaBhai, so the job may or may not be live. Refresh the page to check before trying again.";
