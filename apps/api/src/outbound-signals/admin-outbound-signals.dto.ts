import { z } from "zod";
import {
  OUTBOUND_SIGNAL_FAILURES,
  OUTBOUND_SIGNAL_KINDS,
  type OutboundSignalFailure,
  type OutboundSignalKind,
  type OutboundSignalStatus,
} from "@badabhai/db";
import {
  ADMIN_ENTITIES_PAGE_DEFAULT,
  ADMIN_ENTITIES_PAGE_MAX,
  type AdminPage,
} from "../admin/admin-entities.dto";
import { AdminPayerReasonTextSchema } from "../admin/admin-payer-logins.dto";

/**
 * #2770 — the admin contract for the outbound signals' dead-letter view and replay
 * (`docs/api/admin-outbound-signals-api-reference.md`).
 *
 * FACELESS: ids, closed codes, counts and times. Never the stored payload, the student's RVM
 * reference, a company name or a job title (the sender builds those at send time and stores none).
 */

/** Which failed signals to list: given up (`dead`), or still pending after a failed attempt. */
export const ADMIN_SIGNAL_STATES = ["dead", "retrying"] as const;

/**
 * `GET /admin/outbound-signals` — the admin entity lists' page controls (an opaque keyset
 * `cursor`, `limit` 1–100, default 50) and four filters. Strict: an unknown key is a 400.
 */
export const AdminOutboundSignalsQuerySchema = z
  .object({
    state: z.enum(ADMIN_SIGNAL_STATES).default("dead"),
    kind: z.enum(OUTBOUND_SIGNAL_KINDS).optional(),
    failure: z.enum(OUTBOUND_SIGNAL_FAILURES).optional(),
    worker_id: z.string().uuid().optional(),
    cursor: z.string().min(1).max(256).optional(),
    limit: z.coerce
      .number()
      .int()
      .positive()
      .max(ADMIN_ENTITIES_PAGE_MAX)
      .optional()
      .default(ADMIN_ENTITIES_PAGE_DEFAULT),
  })
  .strict();
export type AdminOutboundSignalsQuery = z.infer<typeof AdminOutboundSignalsQuerySchema>;

/**
 * `POST /admin/outbound-signals/:id/replay` — why. 15–500 characters, no hard identifier (it is
 * stored on `audit_logs`, which erasure does not reach). The admin is the session's, never a field.
 */
export const AdminReplayOutboundSignalSchema = z
  .object({
    reason_text: AdminPayerReasonTextSchema,
  })
  .strict();
export type AdminReplayOutboundSignalDto = z.infer<typeof AdminReplayOutboundSignalSchema>;

/** One signal as the console lists it. */
export interface AdminOutboundSignalItem {
  id: string;
  destination: string;
  kind: OutboundSignalKind;
  worker_id: string;
  /** The posting the mark is on (`company_posting` | `agency_job`), from the stored ids. */
  posting_kind: string | null;
  posting_id: string | null;
  /** The mark (`selected` | `hired`); for a withdrawal, the mark withdrawn. */
  stage: string | null;
  status: OutboundSignalStatus;
  /** Claims so far (each claim is an attempt). Reset to 0 by a replay. */
  attempts: number;
  /** The closed code of the last failure; null when none. */
  last_failure: OutboundSignalFailure | null;
  /** When the sender next takes it; null unless it is pending. */
  next_attempt_at: string | null;
  created_at: string;
  /** The last change: for a dead row, when it was given up. */
  updated_at: string;
  /** A dead row that is the newest of its mark's chain: the replay button applies. */
  replayable: boolean;
}

export type AdminOutboundSignalsPage = AdminPage<AdminOutboundSignalItem>;

export const ADMIN_REPLAY_OUTCOMES = ["replayed", "already_replayed"] as const;
export type AdminReplayOutcome = (typeof ADMIN_REPLAY_OUTCOMES)[number];

export interface AdminReplayOutboundSignalResponse {
  /** `already_replayed`: a repeat of a replay that went through; nothing was written. */
  outcome: AdminReplayOutcome;
  signal: AdminOutboundSignalItem;
}

/** The 409 `reason` codes of the replay. */
export const SIGNAL_NOT_DEAD = "signal_not_dead";
export const SIGNAL_SUPERSEDED = "signal_superseded";
