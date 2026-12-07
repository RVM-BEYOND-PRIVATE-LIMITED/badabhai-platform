import { Inject, Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import {
  auditLogs,
  outboundSignals,
  RVM_INSTITUTE_CODE,
  type Database,
  type OutboundSignalFailure,
  type OutboundSignalKind,
  type OutboundSignalStatus,
} from "@badabhai/db";
import type { ApplicantOutcomeStage, ApplicantPostingKind } from "@badabhai/types";
import { DATABASE } from "../database/database.module";

/** The ids a selection signal stores (ADR-0064 §3.6): never a name, a title or a reference. */
export interface SelectionSignalPayload {
  readonly posting_kind: ApplicantPostingKind;
  readonly posting_id: string;
  readonly worker_id: string;
  readonly stage: "selected" | "hired";
  /** The day of the mark, India time (`YYYY-MM-DD`). */
  readonly marked_on: string;
  /** #2771 — a re-mark after a withdrawal: the row this one follows in the mark's chain. */
  readonly after_signal_id?: string;
}

/**
 * #2771 — the ids a withdrawal stores: the mark undone (`stage`), the IST day of the undo, and the
 * row it follows in the chain (the selection it withdraws, or a later one).
 */
export interface WithdrawalSignalPayload {
  readonly posting_kind: ApplicantPostingKind;
  readonly posting_id: string;
  readonly worker_id: string;
  readonly stage: ApplicantOutcomeStage;
  readonly undone_on: string;
  readonly after_signal_id: string;
}

/** One row of a mark's chain (#2771), as the recorder and the sender walk it. */
export interface ChainRow {
  readonly id: string;
  readonly kind: OutboundSignalKind;
  readonly status: OutboundSignalStatus;
  /** The row this one follows; null for the mark's first selection. */
  readonly afterId: string | null;
}

/** Which mark a chain belongs to. */
export interface ChainKey {
  readonly postingKind: ApplicantPostingKind;
  readonly postingId: string;
  readonly workerId: string;
  readonly stage: ApplicantOutcomeStage;
}

/** One claimed row, as the sender needs it. `attempts` already counts this claim. */
export interface ClaimedSignal {
  readonly id: string;
  readonly kind: OutboundSignalKind;
  readonly workerId: string;
  readonly payload: unknown;
  readonly attempts: number;
}

/** What the body is built from at send time. Every field is read fresh, never stored twice. */
export interface SelectionSendContext {
  /** The student's RVM reference, only while his link is ACTIVE; null otherwise. */
  readonly studentRef: string | null;
  /** The posting's title; null when the posting is gone. */
  readonly jobTitle: string | null;
  /**
   * The company as students see it: a company posting's own `org_label` (the reviewed name Campus
   * shows, never the account's), in clear. Null for an agency job, which has no label.
   */
  readonly companyLabel: string | null;
  /** An agency job's owner account name, still encrypted; null for a company posting. */
  readonly companyNameEnc: string | null;
  /** The stage the board holds NOW for this applicant on this posting; null for no row (`new`). */
  readonly currentStage: string | null;
  /** The worker is `active` and not scheduled for deletion. False when the row is gone too. */
  readonly workerActive: boolean;
}

/** #2770 — which failed signals the admin list shows. */
export type FailedSignalState = "dead" | "retrying";

/** #2770 — the admin list's filters. Every one optional except the state. */
export interface FailedSignalFilter {
  readonly state: FailedSignalState;
  readonly kind?: OutboundSignalKind;
  readonly failure?: OutboundSignalFailure;
  readonly workerId?: string;
}

/** #2770 — the admin list's keyset: `created_at` to the microsecond, then `id`. */
export interface FailedSignalCursor {
  readonly createdAt: string;
  readonly id: string;
}

/**
 * #2770 — one signal as the admin console sees it: ids, closed codes, counts and times. The
 * posting and the stage are read out of the payload one key at a time; the payload itself never
 * leaves the repository.
 */
export interface AdminSignalRow {
  readonly id: string;
  readonly destination: string;
  readonly kind: OutboundSignalKind;
  readonly workerId: string;
  readonly postingKind: string | null;
  readonly postingId: string | null;
  readonly stage: string | null;
  readonly status: OutboundSignalStatus;
  readonly attempts: number;
  readonly lastFailure: OutboundSignalFailure | null;
  readonly nextAttemptAt: Date;
  readonly createdAt: Date;
  /** `created_at` to the microsecond (UTC ISO), the keyset value. */
  readonly createdAtKey: string;
  readonly updatedAt: Date;
  /** A later row follows this one in its mark's chain (#2771): the chain has moved on. */
  readonly superseded: boolean;
}

/** #2770 — what the replay's audit row records about the row it put back. */
export interface ReplayAudit {
  readonly adminId: string;
  readonly signalId: string;
  readonly action: string;
  readonly reasonText: string;
  readonly kind: OutboundSignalKind;
  readonly failureBefore: OutboundSignalFailure | null;
  readonly attemptsBefore: number;
  readonly at: Date;
}

/** The columns every admin read selects, over `outbound_signals s`. */
const ADMIN_COLUMNS = sql`
  s.id, s.destination, s.kind, s.worker_id,
  s.payload->>'posting_kind' AS posting_kind, s.payload->>'posting_id' AS posting_id,
  s.payload->>'stage' AS stage, s.status, s.attempts, s.last_failure, s.next_attempt_at,
  s.created_at, s.updated_at,
  to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_key,
  EXISTS (
    SELECT 1 FROM outbound_signals n
    WHERE n.worker_id = s.worker_id AND n.payload->>'after_signal_id' = s.id::text
  ) AS superseded`;

type AdminSignalDbRow = {
  id: string;
  destination: string;
  kind: OutboundSignalKind;
  worker_id: string;
  posting_kind: string | null;
  posting_id: string | null;
  stage: string | null;
  status: OutboundSignalStatus;
  attempts: number | string;
  last_failure: OutboundSignalFailure | null;
  next_attempt_at: Date | string;
  created_at: Date | string;
  created_at_key: string;
  updated_at: Date | string;
  superseded: boolean;
};

function toAdminRow(r: AdminSignalDbRow): AdminSignalRow {
  return {
    id: r.id,
    destination: r.destination,
    kind: r.kind,
    workerId: r.worker_id,
    postingKind: r.posting_kind ?? null,
    postingId: r.posting_id ?? null,
    stage: r.stage ?? null,
    status: r.status,
    attempts: Number(r.attempts),
    lastFailure: r.last_failure ?? null,
    nextAttemptAt: new Date(r.next_attempt_at),
    createdAt: new Date(r.created_at),
    createdAtKey: r.created_at_key,
    updatedAt: new Date(r.updated_at),
    superseded: r.superseded === true,
  };
}

/**
 * `outbound_signals` (migration 0167) and the reads the sender builds a body from. Rows only:
 * every rule is {@link OutboundSignalsService}'s or the sender's.
 */
@Injectable()
export class OutboundSignalsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  withTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => work(tx as unknown as Database));
  }

  /**
   * #2770 — one page of failed signals, newest first (`created_at`, `id` DESC). `dead`: given up;
   * `retrying`: still pending after a failed attempt. `limit` rows exactly (the caller over-fetches).
   */
  async listFailed(
    filter: FailedSignalFilter,
    after: FailedSignalCursor | null,
    limit: number,
  ): Promise<AdminSignalRow[]> {
    const where = [
      filter.state === "dead"
        ? sql`s.status = 'dead'`
        : sql`s.status = 'pending' AND s.last_failure IS NOT NULL`,
    ];
    if (filter.kind !== undefined) where.push(sql`s.kind = ${filter.kind}`);
    if (filter.failure !== undefined) where.push(sql`s.last_failure = ${filter.failure}`);
    if (filter.workerId !== undefined) where.push(sql`s.worker_id = ${filter.workerId}::uuid`);
    if (after !== null) {
      where.push(sql`(s.created_at, s.id) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`);
    }
    const rows = await this.db.execute<AdminSignalDbRow>(sql`
      SELECT ${ADMIN_COLUMNS}
      FROM outbound_signals s
      WHERE ${sql.join(where, sql` AND `)}
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT ${limit}`);
    return rows.map(toAdminRow);
  }

  /** #2770 — one signal, locked for the rest of `tx` (`FOR UPDATE`); undefined when there is none. */
  async lockOne(id: string, tx: Database): Promise<AdminSignalRow | undefined> {
    const [row] = await tx.execute<AdminSignalDbRow>(sql`
      SELECT ${ADMIN_COLUMNS}
      FROM outbound_signals s
      WHERE s.id = ${id}::uuid
      FOR UPDATE OF s`);
    return row === undefined ? undefined : toAdminRow(row);
  }

  /** #2770 — one signal, unlocked (the answer after a write). */
  async findOne(id: string, db: Database = this.db): Promise<AdminSignalRow | undefined> {
    const [row] = await db.execute<AdminSignalDbRow>(sql`
      SELECT ${ADMIN_COLUMNS}
      FROM outbound_signals s
      WHERE s.id = ${id}::uuid`);
    return row === undefined ? undefined : toAdminRow(row);
  }

  /** #2770 — has an admin ever replayed this signal? (Its `audit_logs` history.) */
  async wasReplayed(id: string, action: string, tx: Database): Promise<boolean> {
    const rows = await tx.execute<{ one: number }>(sql`
      SELECT 1 AS one FROM audit_logs
      WHERE entity_type = 'outbound_signal' AND entity_id = ${id}::uuid AND action = ${action}
      LIMIT 1`);
    return rows.length > 0;
  }

  /**
   * #2770 — put a DEAD row back on the work list: `pending`, due now, with a fresh attempt budget
   * (the sweep gives up a row at the maximum, so the old count would kill it on the next tick).
   * `last_failure` stays until the next attempt replaces or clears it. `false` when the row was not
   * dead (the caller holds its lock, so that means it was never dead).
   */
  async resetForReplay(id: string, at: Date, tx: Database): Promise<boolean> {
    const rows = await tx.execute<{ id: string }>(sql`
      UPDATE outbound_signals
      SET status = 'pending', attempts = 0, next_attempt_at = ${at.toISOString()}::timestamptz,
          updated_at = ${at.toISOString()}::timestamptz
      WHERE id = ${id}::uuid AND status = 'dead'
      RETURNING id`);
    return rows.length > 0;
  }

  /** #2770 — the replay's audit row, in the replay's transaction. */
  async insertReplayAudit(audit: ReplayAudit, tx: Database): Promise<void> {
    await tx.insert(auditLogs).values({
      actorType: "admin",
      actorId: audit.adminId,
      action: audit.action,
      entityType: "outbound_signal",
      entityId: audit.signalId,
      metadata: {
        reason_text: audit.reasonText,
        kind: audit.kind,
        status_before: "dead",
        failure_before: audit.failureBefore,
        attempts_before: audit.attemptsBefore,
      },
      createdAt: audit.at,
    });
  }

  /**
   * Is this worker an RVM student with an ACTIVE link? Read inside the stage transaction, so the
   * signal is queued only for a student who is linked when the mark is saved.
   */
  async isActiveRvmStudent(workerId: string, tx: Database): Promise<boolean> {
    const rows = await tx.execute<{ one: number }>(sql`
      SELECT 1 AS one FROM worker_institute_links
      WHERE worker_id = ${workerId}::uuid
        AND institute_code = ${RVM_INSTITUTE_CODE}
        AND status = 'active'
      LIMIT 1`);
    return rows.length > 0;
  }

  /**
   * Every row of one mark's chain (#2771): its selections and withdrawals, in no order (the caller
   * walks `afterId`). `db` is the stage transaction when the recorder reads it, so the chain is read
   * under the stage row's lock and cannot move underneath it.
   */
  async chainFor(key: ChainKey, db: Database = this.db): Promise<ChainRow[]> {
    const rows = await db.execute<{
      id: string;
      kind: OutboundSignalKind;
      status: OutboundSignalStatus;
      after_id: string | null;
    }>(sql`
      SELECT id, kind, status, payload->>'after_signal_id' AS after_id
      FROM outbound_signals
      WHERE worker_id = ${key.workerId}::uuid
        AND destination = 'rvm_selection_events'
        AND payload->>'posting_kind' = ${key.postingKind}
        AND payload->>'posting_id' = ${key.postingId}
        AND payload->>'stage' = ${key.stage}`);
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      afterId: r.after_id ?? null,
    }));
  }

  /** The stage the board holds now for this applicant on this posting; null for no row (`new`). */
  async currentStage(
    postingKind: ApplicantPostingKind,
    postingId: string,
    workerId: string,
  ): Promise<string | null> {
    const [row] = await this.db.execute<{ stage: string }>(sql`
      SELECT stage FROM payer_applicant_stages
      WHERE posting_kind = ${postingKind} AND posting_id = ${postingId}::uuid
        AND worker_id = ${workerId}::uuid`);
    return row?.stage ?? null;
  }

  /**
   * Queue one signal (a selection, or #2771's withdrawal) in the caller's transaction, due at
   * `sendAfter`. `false` when its `dedupe_key` is taken: this mark was signalled before, or this
   * chain row already has its successor.
   */
  async insertSignal(
    input: {
      readonly dedupeKey: string;
      readonly kind: OutboundSignalKind;
      readonly payload: SelectionSignalPayload | WithdrawalSignalPayload;
      readonly at: Date;
      readonly sendAfter: Date;
    },
    tx: Database,
  ): Promise<boolean> {
    const inserted = await tx
      .insert(outboundSignals)
      .values({
        destination: "rvm_selection_events",
        kind: input.kind,
        dedupeKey: input.dedupeKey,
        workerId: input.payload.worker_id,
        payload: { ...input.payload },
        nextAttemptAt: input.sendAfter,
        createdAt: input.at,
        updatedAt: input.at,
      })
      .onConflictDoNothing({ target: outboundSignals.dedupeKey })
      .returning({ id: outboundSignals.id });
    return inserted.length > 0;
  }

  /**
   * Claim up to `limit` due pending rows, oldest first. Each claim COUNTS AS AN ATTEMPT and pushes
   * the row's `next_attempt_at` to `leaseUntil`. `SKIP LOCKED`, so two senders never take the same
   * row; a sender that dies mid-send leaves the row to come due again when the lease runs out (the
   * destination de-duplicates the retry on the row id).
   *
   * First, a due row that has already been claimed `maxAttempts` times without an outcome (a sender
   * crashing on it every time) is given up as `dead` / `abandoned`, so it cannot loop forever.
   *
   * IN CHAIN ORDER (#2771): a row whose predecessor (`payload.after_signal_id`) is still `pending`
   * is not due, and is not claimed (so the wait costs it no attempt). A withdrawal therefore never
   * overtakes the selection it withdraws, and the sender decides it on what RVM really received.
   */
  async claimDue(
    now: Date,
    leaseUntil: Date,
    limit: number,
    maxAttempts: number,
  ): Promise<ClaimedSignal[]> {
    const at = now.toISOString();
    await this.db.execute(sql`
      UPDATE outbound_signals
      SET status = 'dead', last_failure = 'abandoned', updated_at = ${at}::timestamptz
      WHERE status = 'pending' AND attempts >= ${maxAttempts}
        AND next_attempt_at <= ${at}::timestamptz`);
    const rows = await this.db.execute<{
      id: string;
      kind: OutboundSignalKind;
      worker_id: string;
      payload: unknown;
      attempts: number;
    }>(sql`
      UPDATE outbound_signals s
      SET next_attempt_at = ${leaseUntil.toISOString()}::timestamptz,
          attempts = s.attempts + 1,
          updated_at = ${at}::timestamptz
      WHERE s.id IN (
        SELECT id FROM outbound_signals
        WHERE status = 'pending' AND attempts < ${maxAttempts}
          AND next_attempt_at <= ${at}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM outbound_signals p
            WHERE p.status = 'pending'
              AND p.id::text = outbound_signals.payload->>'after_signal_id'
          )
        ORDER BY next_attempt_at, id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING s.id, s.kind, s.worker_id, s.payload, s.attempts`);
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      workerId: r.worker_id,
      payload: r.payload,
      attempts: Number(r.attempts),
    }));
  }

  /** Everything a selection body is built from, and every reason not to send it, read now. */
  async selectionContext(
    workerId: string,
    postingKind: ApplicantPostingKind,
    postingId: string,
  ): Promise<SelectionSendContext> {
    const posting =
      postingKind === "agency_job"
        ? sql`SELECT j.title AS title, NULL::text AS label, p.org_name_enc AS org_name_enc
              FROM jobs j LEFT JOIN payers p ON p.id = j.payer_id
              WHERE j.id = ${postingId}::uuid`
        : sql`SELECT jp.role_title AS title, jp.org_label AS label, NULL::text AS org_name_enc
              FROM job_postings jp
              WHERE jp.id = ${postingId}::uuid`;
    const [link] = await this.db.execute<{ student_ref: string }>(sql`
      SELECT student_ref FROM worker_institute_links
      WHERE worker_id = ${workerId}::uuid
        AND institute_code = ${RVM_INSTITUTE_CODE}
        AND status = 'active'`);
    const [row] = await this.db.execute<{
      title: string | null;
      label: string | null;
      org_name_enc: string | null;
    }>(posting);
    const [stage] = await this.db.execute<{ stage: string }>(sql`
      SELECT stage FROM payer_applicant_stages
      WHERE posting_kind = ${postingKind} AND posting_id = ${postingId}::uuid
        AND worker_id = ${workerId}::uuid`);
    const [worker] = await this.db.execute<{ active: boolean }>(sql`
      SELECT (status = 'active' AND deletion_scheduled_at IS NULL) AS active
      FROM workers WHERE id = ${workerId}::uuid`);
    return {
      studentRef: link?.student_ref ?? null,
      jobTitle: row?.title ?? null,
      companyLabel: row?.label ?? null,
      companyNameEnc: row?.org_name_enc ?? null,
      currentStage: stage?.stage ?? null,
      workerActive: worker?.active === true,
    };
  }

  async markDelivered(id: string, at: Date): Promise<void> {
    await this.db.execute(sql`
      UPDATE outbound_signals
      SET status = 'delivered', delivered_at = ${at.toISOString()}::timestamptz,
          last_failure = NULL, updated_at = ${at.toISOString()}::timestamptz
      WHERE id = ${id}::uuid AND status = 'pending'`);
  }

  /** A failed attempt that will be tried again at `nextAt`. */
  async markRetry(
    id: string,
    failure: OutboundSignalFailure,
    nextAt: Date,
    at: Date,
  ): Promise<void> {
    await this.db.execute(sql`
      UPDATE outbound_signals
      SET last_failure = ${failure}, next_attempt_at = ${nextAt.toISOString()}::timestamptz,
          updated_at = ${at.toISOString()}::timestamptz
      WHERE id = ${id}::uuid AND status = 'pending'`);
  }

  /** The end of the line: `dead` (gave up) or `cancelled` (never to be sent). */
  async markFinal(
    id: string,
    status: "dead" | "cancelled",
    failure: OutboundSignalFailure,
    at: Date,
  ): Promise<void> {
    await this.db.execute(sql`
      UPDATE outbound_signals
      SET status = ${status}, last_failure = ${failure},
          updated_at = ${at.toISOString()}::timestamptz
      WHERE id = ${id}::uuid AND status = 'pending'`);
  }
}
