import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import {
  type Database,
  type JobPosting,
  type PayerStatus,
  type WorkerFlag,
  type WorkerFlagReasonCode,
  auditLogs,
  creditLedger,
  grantCreditsWithinTx,
  jobPostings,
  jobs,
  lotAlignmentWarning,
  payers,
  workerFlags,
  workers,
} from "@badabhai/db";
import { restampCompanyDriveRequests } from "../campus-drives/campus-drive-feed-stamp";
import { DATABASE } from "../database/database.module";
import type { WorkerStatus } from "@badabhai/types";

/** The outcome of a credit grant — the new balance + the ledger row id, plus whether THIS call
 * actually moved the balance (false on an idempotent replay of the same key). */
export interface GrantCreditsResult {
  ledgerId: string;
  balance: number;
  /** True when a new ledger row was inserted + the balance moved; false on a deduped replay. */
  applied: boolean;
}

/**
 * Data access for the ADMIN-3a governed entity actions (ADR-0025 Decision 3/5/6) — the
 * SYSTEM-OF-RECORD writes behind each admin mutation. EACH method writes the VALUE (the new
 * status, the credit delta, the flag reason CODE) to its SoR table; the emitted
 * `admin.action_performed` event (in {@link import("./admin-actions.service").AdminActionsService})
 * carries only the action CODE + opaque target id — never the value (CLAUDE.md invariant #2).
 *
 * SPINE READ-ONLY (must-fix #3): this repository NEVER touches the `events` table. Admin events
 * are emitted exclusively through EventsService.emit. PII-FREE: payers' contact PII stays
 * encrypted in `payers` and is never read here; worker identity stays in `workers` (the only
 * join is the opaque `worker_id`); the flag reason is a closed CODE, not free text.
 *
 * IDEMPOTENCY: every terminal transition is guarded on the current state IN THE WHERE — so a
 * redelivered/concurrent call matches no row and returns `undefined`, which the service treats
 * as an idempotent no-op (no duplicate event). No TOCTOU window between a read and the write.
 */
@Injectable()
export class AdminActionsRepository {
  /**
   * #2749 — the one log line this repository writes, at ERROR: a wallet whose lots the
   * credit-wallet helper re-aligned with its balance during a grant (ids and numbers only; the
   * state of its own write). It should never fire after the 0174 apply-to-deploy window.
   */
  private readonly walletLog = new Logger("CreditWallet");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * Run `cb` inside one Drizzle transaction (must-fix H3) — the service uses this to commit a
   * SoR write + its `admin.action_performed` event atomically. The `tx` handed to `cb` is a
   * `Database`-shaped executor the write methods below + EventsService.emit accept.
   */
  withTransaction<T>(cb: (tx: Database) => Promise<T>): Promise<T> {
    return this.db.transaction(cb as (tx: unknown) => Promise<T>);
  }

  // ----- payers.status (suspend / reinstate) --------------------------------

  /** Fetch a payer's id + status only (no contact PII decrypted). undefined if gone. */
  async findPayerStatus(id: string): Promise<{ id: string; status: PayerStatus } | undefined> {
    const [row] = await this.db
      .select({ id: payers.id, status: payers.status })
      .from(payers)
      .where(eq(payers.id, id))
      .limit(1);
    return row;
  }

  /**
   * ADR-0037 — SUSPEND, from `pending` OR `active`.
   *
   * The from-state is `inArray(['pending','active'])`, NOT `ne('suspended')`. There is no
   * DB CHECK on `payers.status` (unlike `payer_orgs.status`), so `ne` would silently accept
   * any future or malformed value; the explicit list fails closed. It also preserves the
   * `undefined`-means-no-op contract the service and its atomicity fake depend on.
   *
   * Captures the status it moved OUT of into `previous_status`, which is what lets
   * {@link reinstatePayer} restore the payer's actual prior state instead of hardcoding
   * `active`. Written via `sql` from the row's own column so the capture is atomic with the
   * transition — reading the status first and passing it back in would be a TOCTOU.
   *
   * Returns the new status only when the row actually changed. `tx` runs the write on a
   * caller-provided transaction (H3) so it commits with the event atomically; it is REQUIRED
   * (#2746 PR 6, security re-check L4): the status and the drive-request re-stamp below must commit
   * together, never as two autocommits.
   *
   * #2746 PR 6 — a suspended company is withdrawn from Campus's drive feed (owner ruling R2), so
   * the moved row re-stamps the company's drive requests on the same `tx`
   * (`restampCompanyDriveRequests`), as {@link reinstatePayer} does. The service re-stamps once more
   * as its transaction's last statement ({@link restampDriveRequests}).
   */
  async suspendPayer(
    id: string,
    tx: Database,
  ): Promise<{ status: PayerStatus; previousStatus: PayerStatus | null } | undefined> {
    const [row] = await tx
      .update(payers)
      .set({
        status: "suspended",
        previousStatus: sql`${payers.status}`,
        updatedAt: new Date(),
      })
      .where(and(eq(payers.id, id), inArray(payers.status, ["pending", "active"])))
      .returning({ status: payers.status, previousStatus: payers.previousStatus });
    if (row) await restampCompanyDriveRequests(tx, id);
    return row;
  }

  /**
   * ADR-0037 — REINSTATE: `suspended` → whatever the payer was BEFORE the suspension.
   *
   * NOT a hardcoded `→ active`. Once suspend accepts `pending`, restoring everything to
   * `active` would be a BACKDOOR ACTIVATION: suspend a never-verified payer, reinstate,
   * and they hold an active account without ever passing OTP — which would defeat the
   * lifecycle this implements. `previous_status` is restored instead, so a suspended-while-
   * pending payer returns to `pending` and must still verify.
   *
   * `COALESCE(previous_status, 'pending')` covers rows suspended before the column existed:
   * the unknown case resolves to the LESS privileged state, not the more privileged one.
   * `previous_status` is cleared so it only ever describes the current suspension. `tx` is
   * REQUIRED, as for {@link suspendPayer}.
   */
  async reinstatePayer(
    id: string,
    tx: Database,
  ): Promise<{ status: PayerStatus } | undefined> {
    const [row] = await tx
      .update(payers)
      .set({
        status: sql`coalesce(${payers.previousStatus}, 'pending')`,
        previousStatus: null,
        updatedAt: new Date(),
      })
      .where(and(eq(payers.id, id), eq(payers.status, "suspended")))
      .returning({ status: payers.status });
    if (row) await restampCompanyDriveRequests(tx, id);
    return row;
  }

  /**
   * #2746 PR 6 (security re-check L1) — re-stamp the drive requests keyed on `payerId`, as the LAST
   * statement of a suspend or reinstate transaction, so the `changed_at` Campus sees is taken just
   * before the commit, after the inventory freeze, the events and the audit row.
   */
  async restampDriveRequests(tx: Database, payerId: string): Promise<void> {
    await restampCompanyDriveRequests(tx, payerId);
  }

  // ----- payer inventory cascade (ADR-0037 Decision 1) ----------------------

  /**
   * ADR-0037 Decision 1 — freeze a suspended payer's LIVE inventory so it stops being
   * discoverable, on BOTH job tables. Returns the row counts actually moved.
   *
   * WHY A STATUS VALUE AND NOT A JOIN. The alternative was to filter the feed on the
   * owner's status (`... JOIN payers ON ... WHERE payers.status <> 'suspended'`). That
   * would put a join on the hottest read in the system and, worse, it only protects the
   * paths someone remembers to change: `payers` is joined NOWHERE in the feed / reach /
   * jobs / applications path today. Moving the row out of `open` instead means every
   * existing discovery query — all of which already filter `status = 'open'` — excludes it
   * with no edit at all, and any future one written to the same convention inherits the
   * behaviour. Verified callers that this closes: the worker feed and job-detail reads
   * (applications + jobs repositories), the reach candidate set, and the Matching-V1 feed
   * join (`jp.status = 'open'`).
   *
   * WHICH ROWS MOVE. `open` and `paused` only.
   *   * `draft` is not discoverable and not recruiting — nothing to freeze.
   *   * `closed` is TERMINAL and, critically, is the payer's OWN decision. Sweeping it in
   *     would make reinstatement reopen jobs the payer had deliberately taken down.
   * `jobs` has exactly one live state, so only `open` applies there.
   *
   * PRESERVED, NOT DESTROYED: `applications` rows are untouched, so a worker who already
   * applied keeps their history and the employer keeps the applicant; only DISCOVERY stops.
   *
   * ONE STATEMENT PER TABLE, with the prior status captured in-statement via `sql` from the
   * row's own column. Reading the statuses first and writing them back would be a TOCTOU
   * across a set of rows, which is strictly worse than the single-row case.
   */
  async suspendPayerInventory(
    payerId: string,
    tx: Database = this.db,
  ): Promise<{ postings: number; jobs: number }> {
    const movedPostings = await tx
      .update(jobPostings)
      .set({
        status: "suspended",
        previousStatus: sql`${jobPostings.status}`,
        updatedAt: new Date(),
      })
      .where(
        and(eq(jobPostings.payerId, payerId), inArray(jobPostings.status, ["open", "paused"])),
      )
      .returning({ id: jobPostings.id });

    const movedJobs = await tx
      .update(jobs)
      .set({ status: "suspended", updatedAt: new Date() })
      .where(and(eq(jobs.payerId, payerId), eq(jobs.status, "open")))
      .returning({ id: jobs.id });

    return { postings: movedPostings.length, jobs: movedJobs.length };
  }

  /**
   * ADR-0037 Decision 1 — restore a reinstated payer's inventory to EXACTLY the state it
   * held before the suspension. Returns the row counts actually moved.
   *
   * `job_postings` restores from `previous_status`, not from a hardcoded `open`: a posting
   * the payer had PAUSED must come back paused. Republishing a job someone deliberately
   * took down is the one outcome a reinstatement must not cause, and it would be silent.
   * `COALESCE(previous_status, 'paused')` covers the impossible-but-cheap case of a
   * suspended row with no recorded prior state, resolving to the LESS visible option — the
   * same fail-quiet direction as `reinstatePayer`'s coalesce to `pending`.
   *
   * `jobs` restores `suspended -> open` directly: that table has one live state, so there
   * is nothing to remember (see the `JobStatus` note in packages/db/src/schema/job.ts).
   *
   * ONLY `suspended` rows move. A posting CLOSED by an admin (force-close) or expired while
   * the payer was suspended is no longer `suspended`, so it stays closed — reinstatement
   * cannot resurrect it. That is the "unless they were manually closed" carve-out, enforced
   * by the WHERE rather than by a caller remembering it.
   */
  async reinstatePayerInventory(
    payerId: string,
    tx: Database = this.db,
  ): Promise<{ postings: number; jobs: number }> {
    const movedPostings = await tx
      .update(jobPostings)
      .set({
        status: sql`coalesce(${jobPostings.previousStatus}, 'paused')`,
        previousStatus: null,
        updatedAt: new Date(),
      })
      .where(and(eq(jobPostings.payerId, payerId), eq(jobPostings.status, "suspended")))
      .returning({ id: jobPostings.id });

    const movedJobs = await tx
      .update(jobs)
      .set({ status: "open", updatedAt: new Date() })
      .where(and(eq(jobs.payerId, payerId), eq(jobs.status, "suspended")))
      .returning({ id: jobs.id });

    return { postings: movedPostings.length, jobs: movedJobs.length };
  }

  // ----- credit ledger (positive admin grant) -------------------------------

  /**
   * Append a POSITIVE admin-grant credit movement and materialize the balance, in ONE
   * transaction (mirrors the unlocks `creditPack` seam, reason='grant'). The AMOUNT lives on
   * the ledger row + balance (the SoR) — NEVER in the event. Returns the new balance + the
   * opaque ledger row id (the audit target). The CHECK (balance >= 0) holds (a grant is +ve).
   *
   * #2749 — through `grantCreditsWithinTx` (packages/db credit-wallet.ts): the grant is a
   * `goodwill` lot that never expires, ONE `grant` ledger line naming it, and the balance, all
   * under the wallet row lock (wallet row → lots → ledger, the one lock order). The wallet is the
   * payer id the admin route names (a named §4 exception, ADR-0053: ops address an account).
   *
   * EXACTLY-ONCE (H2): the key is checked UNDER THE WALLET LOCK — a retry with the SAME
   * `idempotencyKey` finds its ledger line and writes nothing (no lot, no balance move):
   * `applied:false`, the existing balance + ledger id are returned. A genuinely new grant (new
   * key) = one lot + one line + one balance move = `applied:true`. `credit_ledger_idempotency_key_uq`
   * stays the backstop: the same key on ANOTHER payer violates it and the transaction rolls back.
   *
   * `tx` lets a CALLER run this inside its own transaction (H3) so the SoR write + the event
   * emit commit atomically; default opens its own tx.
   */
  async grantCredits(
    payerId: string,
    amount: number,
    idempotencyKey: string,
    tx?: Database,
    // #2750 item 11 — under the credit rules: the ledger reason and the lot's validity. Absent,
    // the grant is today's (`grant`, a lot that never expires).
    opts: { reason?: "grant" | "goodwill" | "correction"; validityDays?: number | null } = {},
  ): Promise<GrantCreditsResult> {
    const run = <T>(cb: (e: Database) => Promise<T>): Promise<T> =>
      tx ? cb(tx) : this.db.transaction(cb as (e: unknown) => Promise<T>);
    const grant = await run((e) =>
      grantCreditsWithinTx(e, {
        payerId,
        credits: amount,
        lot:
          opts.validityDays != null
            ? { source: "goodwill", validityDays: opts.validityDays }
            : { source: "goodwill", expiresAt: null },
        ledger: { reason: opts.reason ?? "grant", idempotencyKey },
      }),
    );
    // ERROR, not warn: after the 0174 apply-to-deploy window a realignment means some writer
    // moved a balance without the wallet helpers (the self-heal stays; see credit-wallet.ts).
    const realigned = lotAlignmentWarning(payerId, grant.alignment);
    if (realigned !== null) this.walletLog.error(realigned);
    return { ledgerId: grant.ledgerId, balance: grant.balanceAfter, applied: grant.applied };
  }

  /**
   * #2750 item 11 — serialise one company's goodwill grants for the rest of the transaction, so two
   * grants at once cannot both pass the quarter's cap. Taken before the wallet lock the grant takes.
   */
  async lockGoodwill(tx: Database, payerId: string): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`goodwill:${payerId}`}, 0))`,
    );
  }

  /** #2750 item 11 — goodwill credits granted to this wallet since `since` (the quarter's start). */
  async goodwillGrantedSince(tx: Database, payerId: string, since: Date): Promise<number> {
    const [row] = await tx
      .select({ n: sql<number>`coalesce(sum(${creditLedger.delta}), 0)::int` })
      .from(creditLedger)
      .where(
        and(
          eq(creditLedger.payerId, payerId),
          eq(creditLedger.reason, "goodwill"),
          gte(creditLedger.createdAt, since),
        ),
      );
    return Number(row?.n ?? 0);
  }

  /** #2750 item 11 — is this idempotency key already on the ledger (a replayed grant)? */
  async ledgerKeyExists(tx: Database, idempotencyKey: string): Promise<boolean> {
    const rows = await tx
      .select({ id: creditLedger.id })
      .from(creditLedger)
      .where(eq(creditLedger.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows.length > 0;
  }

  /** #2750 item 11 — is `ledgerId` one of this wallet's ledger rows (what a correction names)? */
  async ledgerRowOfPayer(payerId: string, ledgerId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: creditLedger.id })
      .from(creditLedger)
      .where(and(eq(creditLedger.id, ledgerId), eq(creditLedger.payerId, payerId)))
      .limit(1);
    return rows.length > 0;
  }

  /**
   * #2750 item 11 — the grant's audit row, in the grant's own transaction: who granted it, the
   * reason code and the staff member's words, the ledger row, and what it corrects.
   */
  async insertGrantAudit(
    tx: Database,
    input: {
      adminId: string;
      payerId: string;
      metadata: Record<string, unknown>;
    },
  ): Promise<void> {
    await tx.insert(auditLogs).values({
      actorType: "admin",
      actorId: input.adminId,
      action: "credits_granted",
      entityType: "payer",
      entityId: input.payerId,
      metadata: input.metadata,
    });
  }

  // ----- job_postings.status (force close) ----------------------------------

  /** Fetch a posting's id + status only. undefined if gone. */
  async findPostingStatus(
    id: string,
  ): Promise<
    { id: string; status: JobPosting["status"]; syncSource: JobPosting["syncSource"] } | undefined
  > {
    const [row] = await this.db
      .select({ id: jobPostings.id, status: jobPostings.status, syncSource: jobPostings.syncSource })
      .from(jobPostings)
      .where(eq(jobPostings.id, id))
      .limit(1);
    return row;
  }

  /**
   * Force a posting to `closed`, guarded on status != 'closed' so an already-closed posting
   * matches NO row → undefined (idempotent no-op). Returns the row id when it actually closed.
   * `tx` runs the write on a caller transaction (H3) so it commits with the event atomically.
   *
   * ADR-0037 — `previous_status` is CLEARED here. A `suspended` posting is within this
   * guard's reach (`ne('closed')` matches it) and closing it is the intended admin override:
   * an admin taking a frozen posting down permanently is exactly the "manually closed"
   * carve-out that {@link reinstatePayerInventory} must not undo, and it works precisely
   * because the row is no longer `suspended` when the reinstate cascade runs. Clearing the
   * column is also REQUIRED, not cosmetic: `job_postings_previous_status_chk` rejects a
   * non-suspended row that still carries one, so leaving it set would fail the write.
   */
  async forceClosePosting(
    id: string,
    closedAt: Date,
    tx: Database = this.db,
  ): Promise<{ id: string } | undefined> {
    const [row] = await tx
      .update(jobPostings)
      .set({ status: "closed", previousStatus: null, closedAt, updatedAt: closedAt })
      .where(and(eq(jobPostings.id, id), ne(jobPostings.status, "closed")))
      .returning({ id: jobPostings.id });
    return row;
  }

  // ----- workers: account actions (#2562) ------------------------------------

  /** A worker's id + current status only (no PII column). undefined when gone. */
  async findWorkerStatus(id: string): Promise<{ id: string; status: WorkerStatus } | undefined> {
    const [row] = await this.db
      .select({ id: workers.id, status: workers.status })
      .from(workers)
      .where(eq(workers.id, id))
      .limit(1);
    return row;
  }

  /** Suspend: guarded on not-already-suspended, so a retry is a no-op. */
  async suspendWorker(id: string, tx: Database): Promise<{ id: string } | undefined> {
    const [row] = await tx
      .update(workers)
      .set({ status: "suspended", updatedAt: new Date() })
      .where(and(eq(workers.id, id), ne(workers.status, "suspended")))
      .returning({ id: workers.id });
    return row;
  }

  /** Unsuspend: restore the only usable status a worker has (`active`). */
  async reinstateWorker(id: string, tx: Database): Promise<{ id: string } | undefined> {
    const [row] = await tx
      .update(workers)
      .set({ status: "active", updatedAt: new Date() })
      .where(and(eq(workers.id, id), eq(workers.status, "suspended")))
      .returning({ id: workers.id });
    return row;
  }

  /**
   * #2562 — the written reason for a worker-account action. `audit_logs` is the platform's
   * write-only audit table; the reason is never evented. It IS a known store that worker
   * deletion does not reach, which is why the DTO rejects hard identifiers.
   */
  async writeAuditReason(
    tx: Database,
    input: {
      adminId: string;
      workerId: string;
      action: string;
      reasonCode: string;
      reasonText: string;
    },
  ): Promise<void> {
    await tx.insert(auditLogs).values({
      actorType: "admin",
      actorId: input.adminId,
      action: input.action,
      entityType: "worker",
      entityId: input.workerId,
      metadata: { reason_code: input.reasonCode, reason_text: input.reasonText },
    });
  }

  /**
   * #2579 — the written reason for a payer suspend/reinstate. Same store and PII rule as the
   * worker reason above, with the payer as the entity.
   */
  async writePayerAuditReason(
    tx: Database,
    input: {
      adminId: string;
      payerId: string;
      action: string;
      reasonCode: string;
      reasonText: string;
    },
  ): Promise<void> {
    await tx.insert(auditLogs).values({
      actorType: "admin",
      actorId: input.adminId,
      action: input.action,
      entityType: "payer",
      entityId: input.payerId,
      metadata: { reason_code: input.reasonCode, reason_text: input.reasonText },
    });
  }

  /**
   * #3243 — the written reason for an admin-account action (the erasure of a Campus-created
   * admin's details). Same store and rule as the worker/payer reasons above, with the admin as
   * the entity. Never the erased name or email: the DTO refuses hard identifiers and the service
   * refuses a reason that names the person.
   */
  async writeAdminAuditReason(
    tx: Database,
    input: {
      adminId: string;
      targetAdminId: string;
      action: string;
      reasonCode: string;
      reasonText: string;
    },
  ): Promise<void> {
    await tx.insert(auditLogs).values({
      actorType: "admin",
      actorId: input.adminId,
      action: input.action,
      entityType: "admin_user",
      entityId: input.targetAdminId,
      metadata: { reason_code: input.reasonCode, reason_text: input.reasonText },
    });
  }

  // ----- worker_flags (flag / unflag) ---------------------------------------

  /** The worker's current OPEN flag (resolved_at IS NULL), or undefined. */
  async findOpenFlag(workerId: string): Promise<WorkerFlag | undefined> {
    const [row] = await this.db
      .select()
      .from(workerFlags)
      .where(and(eq(workerFlags.workerId, workerId), isNull(workerFlags.resolvedAt)))
      .limit(1);
    return row;
  }

  /**
   * Open a flag on a worker. IDEMPOTENT: the partial unique index `worker_flags_open_uq` allows
   * at most ONE open flag per worker, so a concurrent/repeat flag `ON CONFLICT DO NOTHING`s and
   * returns undefined (the existing open flag is left intact — the service treats it as a no-op).
   * The reason CODE lives on the ROW (the SoR), never in the event. Returns the new flag id.
   */
  async openFlag(
    workerId: string,
    reasonCode: WorkerFlagReasonCode,
    adminId: string,
    tx: Database = this.db,
  ): Promise<{ id: string } | undefined> {
    const [row] = await tx
      .insert(workerFlags)
      .values({ workerId, flagReasonCode: reasonCode, flaggedByAdminId: adminId })
      .onConflictDoNothing({ target: workerFlags.workerId, where: isNull(workerFlags.resolvedAt) })
      .returning({ id: workerFlags.id });
    return row;
  }

  /**
   * Resolve (unflag) the worker's open flag — stamp resolved_at + the resolving admin. Guarded
   * on resolved_at IS NULL so a worker with no open flag matches NO row → undefined (idempotent
   * no-op). Keeping the row (vs delete) is what makes flag → unflag → re-flag auditable.
   * Returns the resolved flag id when one was actually closed.
   */
  async resolveFlag(
    workerId: string,
    adminId: string,
    tx: Database = this.db,
  ): Promise<{ id: string } | undefined> {
    const now = new Date();
    const [row] = await tx
      .update(workerFlags)
      .set({ resolvedAt: now, resolvedByAdminId: adminId, updatedAt: now })
      .where(and(eq(workerFlags.workerId, workerId), isNull(workerFlags.resolvedAt)))
      .returning({ id: workerFlags.id });
    return row;
  }
}
