/**
 * The PURE half of the outbound-signals vocabulary (#3155): the closed sets and the words the
 * console shows for them.
 *
 * This module is deliberately free of `server-only` and of any fetch: the list's client filter
 * bar needs the kind and failure vocabularies, and importing them from `outbound-signals.ts`
 * (the server-only data layer) would pull the admin transport toward the browser bundle. The
 * server module imports this one, so there is still only one copy.
 */

/** `state`: given up (`dead`) or still pending after a failed attempt (`retrying`). */
export const OUTBOUND_SIGNAL_STATES = ["dead", "retrying"] as const;
export type OutboundSignalState = (typeof OUTBOUND_SIGNAL_STATES)[number];

/** `OUTBOUND_SIGNAL_KINDS` from @badabhai/db. */
export const OUTBOUND_SIGNAL_KINDS = [
  "applicant_selected",
  "applicant_hired",
  "applicant_mark_withdrawn",
] as const;
export type OutboundSignalKind = (typeof OUTBOUND_SIGNAL_KINDS)[number];

/** `OUTBOUND_SIGNAL_FAILURES` from @badabhai/db — the closed set the sender records. */
export const OUTBOUND_SIGNAL_FAILURES = [
  "not_configured",
  "timeout",
  "network",
  "http_status",
  "contract",
  "not_available",
  "rejected",
  "link_inactive",
  "context_missing",
  "mark_undone",
  "worker_inactive",
  "abandoned",
  "mark_never_sent",
  "mark_restored",
  "mark_already_sent",
] as const;
export type OutboundSignalFailure = (typeof OUTBOUND_SIGNAL_FAILURES)[number];

const KIND_LABELS: Readonly<Record<OutboundSignalKind, string>> = {
  applicant_selected: "Selected",
  applicant_hired: "Hired",
  applicant_mark_withdrawn: "Withdrawn",
};

export function outboundSignalKindLabel(kind: string): string {
  return KIND_LABELS[kind as OutboundSignalKind] ?? kind.replace(/_/g, " ");
}

/**
 * The failure in plain words (the issue's table), never the raw code on its own. An unfamiliar
 * code still reads as words, and the code stays in the cell's title for a log search.
 */
const FAILURE_LABELS: Readonly<Record<OutboundSignalFailure, string>> = {
  not_configured: "RVM's settings are not set",
  timeout: "RVM could not be reached",
  network: "RVM could not be reached",
  http_status: "RVM could not be reached",
  contract: "The data did not match RVM's format",
  not_available: "RVM says the student is not available",
  rejected: "RVM refused it",
  link_inactive: "The student's RVM link is not active",
  context_missing: "The job or company is gone",
  mark_undone: "The mark was undone before it was sent",
  worker_inactive: "The student is not active",
  abandoned: "The sender kept failing on it",
  mark_never_sent: "The mark was never sent",
  mark_restored: "The mark was restored",
  mark_already_sent: "The mark had already been sent",
};

export function outboundSignalFailureLabel(code: string | null): string {
  if (code === null) return "No failure recorded";
  return FAILURE_LABELS[code as OutboundSignalFailure] ?? code.replace(/_/g, " ");
}

/** The destination is a closed enum today; this keeps a future value readable. */
export function outboundSignalDestinationLabel(destination: string): string {
  return destination === "rvm_selection_events" ? "RVM selection events" : destination;
}
