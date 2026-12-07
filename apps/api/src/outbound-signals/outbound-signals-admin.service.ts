import { ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { Database } from "@badabhai/db";
import type { PayloadInputOf } from "@badabhai/event-schema";
import { ADMIN_ACTION_CODES } from "../admin/admin-action-codes";
import { decodeEntityCursor, encodeEntityCursor } from "../admin/admin-entities.cursor";
import type { RequestContext } from "../common/request-context";
import { SERVER_CONFIG } from "../config/config.module";
import { EventsService } from "../events/events.service";
import {
  SIGNAL_NOT_DEAD,
  SIGNAL_SUPERSEDED,
  type AdminOutboundSignalItem,
  type AdminOutboundSignalsPage,
  type AdminOutboundSignalsQuery,
  type AdminReplayOutboundSignalResponse,
} from "./admin-outbound-signals.dto";
import {
  adminOutboundSignalsEnabled,
  type AdminOutboundSignalsConfig,
} from "./outbound-signals-admin.flag";
import { OutboundSignalsRepository, type AdminSignalRow } from "./outbound-signals.repository";

const REPLAYED = ADMIN_ACTION_CODES.outbound_signal_replayed;

/**
 * #2770 — the outbound signals' dead-letter view and replay in the admin console (ADR-0064 §3.6).
 *
 * LIST: failed signals newest first — `dead` (given up) or `retrying` (pending after a failed
 * attempt) — with the last failure code and the attempt count. Faceless (see the DTO).
 *
 * REPLAY: ONE transaction. Lock the row; refuse unless it is `dead` (409 `signal_not_dead`) and the
 * newest row of its mark's chain (409 `signal_superseded`: a later row for the same mark exists, so
 * sending this one again could tell RVM a mark twice); put it back to `pending`, due now, with a
 * fresh attempt budget; write the `audit_logs` row (the admin, the reason, the failure and attempt
 * count it died with); emit `admin.action_performed` (`outbound_signal_replayed`). The sender then
 * takes it on its next tick and re-checks everything it always checks (the board still shows the
 * mark, the worker, his link) before anything leaves.
 *
 * A REPEAT IS HARMLESS: a row that is no longer dead and that an admin has replayed before answers
 * `already_replayed` with its state now, and writes nothing. A row that died again after a replay is
 * dead, so it can be replayed again.
 */
@Injectable()
export class OutboundSignalsAdminService {
  private readonly clock: () => Date;

  constructor(
    private readonly repo: OutboundSignalsRepository,
    private readonly events: EventsService,
    @Inject(SERVER_CONFIG) private readonly config: AdminOutboundSignalsConfig,
    @Optional() @Inject("OUTBOUND_SIGNALS_ADMIN_CLOCK") clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async list(query: AdminOutboundSignalsQuery): Promise<AdminOutboundSignalsPage> {
    // Defence in depth: the route's guard already refused, and no query may run while off.
    this.assertEnabled();
    const after = decodeEntityCursor(query.cursor);
    const rows = await this.repo.listFailed(
      {
        state: query.state,
        ...(query.kind !== undefined ? { kind: query.kind } : {}),
        ...(query.failure !== undefined ? { failure: query.failure } : {}),
        ...(query.worker_id !== undefined ? { workerId: query.worker_id } : {}),
      },
      after === null ? null : { createdAt: after.createdAt, id: after.id },
      query.limit + 1,
    );
    // Over-fetch by one, so the cursor is honest at an exact multiple of the page size.
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(toItem),
      nextCursor:
        hasMore && last !== undefined
          ? encodeEntityCursor({ createdAt: last.createdAtKey, id: last.id })
          : null,
    };
  }

  async replay(
    adminId: string,
    signalId: string,
    reasonText: string,
    ctx: RequestContext,
  ): Promise<AdminReplayOutboundSignalResponse> {
    this.assertEnabled();
    return this.repo.withTransaction(async (tx) => {
      const row = await this.repo.lockOne(signalId, tx);
      if (row === undefined) throw new NotFoundException();
      if (row.status !== "dead") {
        if (await this.repo.wasReplayed(signalId, REPLAYED, tx)) {
          return { outcome: "already_replayed", signal: toItem(row) };
        }
        throw conflict(SIGNAL_NOT_DEAD, "Only a dead signal can be replayed");
      }
      if (row.superseded) {
        throw conflict(
          SIGNAL_SUPERSEDED,
          "A later signal for the same mark exists, so this one can no longer be replayed",
        );
      }
      const at = this.clock();
      // Under the row lock the row is still dead, so this always writes; checked all the same.
      if (!(await this.repo.resetForReplay(signalId, at, tx))) {
        throw conflict(SIGNAL_NOT_DEAD, "Only a dead signal can be replayed");
      }
      await this.repo.insertReplayAudit(
        {
          adminId,
          signalId,
          action: REPLAYED,
          reasonText,
          kind: row.kind,
          failureBefore: row.lastFailure,
          attemptsBefore: row.attempts,
          at,
        },
        tx,
      );
      await this.emitReplayed(adminId, signalId, ctx, tx);
      const now = await this.repo.findOne(signalId, tx);
      return { outcome: "replayed", signal: toItem(now ?? row) };
    });
  }

  private async emitReplayed(
    adminId: string,
    signalId: string,
    ctx: RequestContext,
    tx: Database,
  ): Promise<void> {
    const payload: PayloadInputOf<"admin.action_performed"> = {
      admin_id: adminId,
      action_code: REPLAYED,
      target_type: "outbound_signal",
      target_id: signalId,
    };
    await this.events.emit({
      event_name: "admin.action_performed",
      actor: { actor_type: "admin", actor_id: adminId },
      subject: { subject_type: "admin_session", subject_id: adminId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
      idempotencyKey: `admin_action:${REPLAYED}:${signalId}:${ctx.requestId}`,
      tx,
    });
  }

  private assertEnabled(): void {
    if (!adminOutboundSignalsEnabled(this.config)) throw new NotFoundException();
  }
}

function conflict(reason: string, message: string): ConflictException {
  return new ConflictException({ statusCode: 409, error: "Conflict", message, reason });
}

/** The row as the console shows it. */
export function toItem(row: AdminSignalRow): AdminOutboundSignalItem {
  return {
    id: row.id,
    destination: row.destination,
    kind: row.kind,
    worker_id: row.workerId,
    posting_kind: row.postingKind,
    posting_id: row.postingId,
    stage: row.stage,
    status: row.status,
    attempts: row.attempts,
    last_failure: row.lastFailure,
    next_attempt_at: row.status === "pending" ? row.nextAttemptAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    replayable: row.status === "dead" && !row.superseded,
  };
}
