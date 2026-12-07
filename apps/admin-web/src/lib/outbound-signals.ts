import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";
import { qs } from "./entities";
import {
  OUTBOUND_SIGNAL_FAILURES,
  OUTBOUND_SIGNAL_KINDS,
} from "./outbound-signals-view";

/**
 * #3155 — the outbound signals' dead-letter view and replay
 * (`docs/api/admin-outbound-signals-api-reference.md`).
 *
 * A mark BadaBhai owes RVM (a selection, a hire or a withdrawal) that the sender gave up on.
 * The list is FACELESS — ids, closed codes, counts and times — and sits on `read_entities`
 * (all four roles). The replay is a governed write gated on `replay_outbound_signals`.
 *
 * The closed vocabularies and their labels live in `outbound-signals-view.ts` (pure, so the
 * client filter bar can read them without pulling this transport module toward the browser).
 * Every value below is copied from
 * `apps/api/src/outbound-signals/admin-outbound-signals.dto.ts` where no shared package the
 * portal depends on exports it. The page forwards filters RAW, so the server's strict schema is
 * what refuses a hand-edited value — dropping it here would show the whole list under a URL
 * claiming a filter.
 *
 * Re-exported for the page, which is a Server Component.
 */
export {
  OUTBOUND_SIGNAL_FAILURES,
  OUTBOUND_SIGNAL_KINDS,
  OUTBOUND_SIGNAL_STATES,
  outboundSignalDestinationLabel,
  outboundSignalFailureLabel,
  outboundSignalKindLabel,
  type OutboundSignalFailure,
  type OutboundSignalKind,
  type OutboundSignalState,
} from "./outbound-signals-view";

export const outboundSignalItemSchema = z.object({
  id: z.string(),
  destination: z.string(),
  kind: z.enum(OUTBOUND_SIGNAL_KINDS),
  worker_id: z.string(),
  posting_kind: z.string().nullable(),
  posting_id: z.string().nullable(),
  stage: z.string().nullable(),
  status: z.enum(["dead", "pending"]),
  attempts: z.number(),
  last_failure: z.enum(OUTBOUND_SIGNAL_FAILURES).nullable(),
  next_attempt_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  replayable: z.boolean(),
});
export type OutboundSignalItem = z.infer<typeof outboundSignalItemSchema>;

export const outboundSignalsPageSchema = z.object({
  items: z.array(outboundSignalItemSchema),
  nextCursor: z.string().nullable(),
});
export type OutboundSignalsPage = z.infer<typeof outboundSignalsPageSchema>;

export const replayOutcomeSchema = z.object({
  outcome: z.enum(["replayed", "already_replayed"]),
  signal: outboundSignalItemSchema,
});
export type ReplayOutcome = z.infer<typeof replayOutcomeSchema>;

/** The filters the list route accepts. Raw strings: the server's schema is `.strict()`. */
export interface OutboundSignalFilters {
  state?: string;
  kind?: string;
  failure?: string;
  workerId?: string;
  cursor?: string;
  limit?: number;
}

export function listOutboundSignals(filters: OutboundSignalFilters): Promise<OutboundSignalsPage> {
  const query = qs({
    state: filters.state,
    kind: filters.kind,
    failure: filters.failure,
    worker_id: filters.workerId,
    cursor: filters.cursor,
    limit: filters.limit,
  });
  return adminFetch(`/admin/outbound-signals${query}`, { schema: outboundSignalsPageSchema });
}

export function replayOutboundSignal(
  signalId: string,
  reasonText: string,
): Promise<ReplayOutcome> {
  return adminFetch(`/admin/outbound-signals/${encodeURIComponent(signalId)}/replay`, {
    method: "POST",
    body: { reason_text: reasonText },
    schema: replayOutcomeSchema,
  });
}
