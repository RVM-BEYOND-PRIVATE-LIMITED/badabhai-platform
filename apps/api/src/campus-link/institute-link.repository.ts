import { Inject, Injectable } from "@nestjs/common";
import { and, eq, exists, isNull, notExists, or, sql } from "drizzle-orm";
import {
  applications,
  auditLogs,
  instituteSearchGrants,
  jobPostings,
  jobs,
  unlocks,
  workerConsents,
  workerCredentials,
  workerDevices,
  workerInstituteEmails,
  workerInstituteLinks,
  workerOrigins,
  workers,
  type Database,
  type InstituteCode,
  type InstituteStudentStatus,
  type WorkerOriginKind,
  notUnlinkedInstituteStudent,
  studentVisibilityPresent,
} from "@badabhai/db";
import { eraseLoginKeyedRows } from "../common/login-keyed-rows";
import { DATABASE } from "../database/database.module";
import { warnStudentVisibilityMissingOnce } from "../student-move/student-visibility-missing";
import type { TenantKey } from "../payers/payer-tenant-scope";

export type InstituteLinkRow = typeof workerInstituteLinks.$inferSelect;

/** The agreed facts a successful Student API read refreshes on the link row. */
export interface InstituteLinkFacts {
  studentStatus: InstituteStudentStatus;
  course: string;
  branch: string;
  /** numeric(5,2) travels as text. */
  testScore: string | null;
}

/** The `audit_logs.action` values the link writes for the manual list. */
export const INSTITUTE_LINK_AUDIT_ACTIONS = {
  phoneMismatch: "institute_link.phone_mismatch",
  refused: "institute_link.refused",
} as const;

/**
 * Data access for the institute student link (#2752 part B). Every method takes the caller's
 * transaction, so a link, the worker row behind it and its event commit together.
 */
@Injectable()
export class InstituteLinkRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  withTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
    return this.db.transaction(work as (tx: unknown) => Promise<T>);
  }

  /**
   * Serialises every link of one institute student for the rest of this transaction, so two
   * concurrent calls for the same reference cannot both create a worker row (the second waits and
   * then finds the first one's link).
   */
  async lockStudentRef(
    tx: Database,
    instituteCode: InstituteCode,
    studentRef: string,
  ): Promise<void> {
    const key = `institute_link:${instituteCode}:${studentRef}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }

  /** The link for one institute student, locked for this transaction. */
  async findByRefForUpdate(
    tx: Database,
    instituteCode: InstituteCode,
    studentRef: string,
  ): Promise<InstituteLinkRow | undefined> {
    const rows = await tx
      .select()
      .from(workerInstituteLinks)
      .where(
        and(
          eq(workerInstituteLinks.instituteCode, instituteCode),
          eq(workerInstituteLinks.studentRef, studentRef),
        ),
      )
      .for("update")
      .limit(1);
    return rows[0];
  }

  /** Inserts an active link; undefined when the worker or the reference is already linked. */
  async insertActive(
    tx: Database,
    row: {
      workerId: string;
      instituteCode: InstituteCode;
      studentRef: string;
      facts: InstituteLinkFacts;
      now: Date;
    },
  ): Promise<InstituteLinkRow | undefined> {
    const inserted = await tx
      .insert(workerInstituteLinks)
      .values({
        workerId: row.workerId,
        instituteCode: row.instituteCode,
        studentRef: row.studentRef,
        status: "active",
        ...row.facts,
        linkedAt: row.now,
        syncedAt: row.now,
      })
      .onConflictDoNothing()
      .returning();
    return inserted[0];
  }

  /** A successful read: refresh the facts and (re)activate the link. */
  async refreshActive(
    tx: Database,
    workerId: string,
    facts: InstituteLinkFacts,
    now: Date,
  ): Promise<void> {
    await tx
      .update(workerInstituteLinks)
      .set({ ...facts, status: "active", withdrawnAt: null, syncedAt: now })
      .where(eq(workerInstituteLinks.workerId, workerId));
  }

  /**
   * His live link, or undefined. On the global pool: the open gate reads it before the unlock's
   * advisory lock, beside the consent read it stands in for (the pool-vs-lock deadlock rule).
   */
  /**
   * #2887 — a moved student's visibility: `visible`, `hidden`, or null for a worker who was never
   * moved. Asked only while STUDENT_MOVE_ENABLED is on. A missing `student_visibility` (the switch
   * set before the migration) reads as null, logged once: today's rules, never a guess.
   */
  async studentVisibilityOf(workerId: string): Promise<"visible" | "hidden" | null> {
    if (!(await studentVisibilityPresent(this.db))) {
      warnStudentVisibilityMissingOnce();
      return null;
    }
    const rows = (await this.db.execute(sql`
      SELECT visible FROM student_visibility WHERE worker_id = ${workerId}::uuid
    `)) as unknown as { visible: boolean }[];
    const row = rows[0];
    if (row === undefined) return null;
    return row.visible ? "visible" : "hidden";
  }

  /**
   * #3204 R91 — is he a student the import created without a `student_ref` (origin
   * `institute`/`rvm`, no link row at all)? Read whatever STUDENT_MOVE_ENABLED says.
   */
  async isUnlinkedInstituteStudent(workerId: string): Promise<boolean> {
    const rows = (await this.db.execute(sql`
      SELECT NOT ${notUnlinkedInstituteStudent(sql`${workerId}::uuid`)} AS unlinked
    `)) as unknown as { unlinked?: unknown }[];
    return rows[0]?.unlinked === true;
  }

  /**
   * Does his LATEST consent row exist, unrevoked, with `employer_sharing`? (On a tie a revoked row
   * sorts first, so a tie is no.) For the gate's no-link branch: an application outlives a
   * withdrawal, so having applied alone never opens him (security review of R91, finding 1).
   */
  async hasLiveEmployerSharingConsent(workerId: string): Promise<boolean> {
    const rows = (await this.db.execute(sql`
      SELECT (revoked_at IS NULL AND purposes @> '["employer_sharing"]'::jsonb) AS live
      FROM worker_consents
      WHERE worker_id = ${workerId}::uuid
      ORDER BY accepted_at DESC, (revoked_at IS NULL) ASC
      LIMIT 1
    `)) as unknown as { live?: unknown }[];
    return rows[0]?.live === true;
  }

  async findActiveByWorker(workerId: string): Promise<InstituteLinkRow | undefined> {
    const rows = await this.db
      .select()
      .from(workerInstituteLinks)
      .where(
        and(eq(workerInstituteLinks.workerId, workerId), eq(workerInstituteLinks.status, "active")),
      )
      .limit(1);
    return rows[0];
  }

  /**
   * Whether he has ever been linked to an institute, active or withdrawn: the AI rule's subject
   * (a withdrawn link means RVM's consent is gone too, never that BadaBhai's was given).
   */
  async hasAnyLink(workerId: string): Promise<boolean> {
    const rows = await this.db
      .select({ workerId: workerInstituteLinks.workerId })
      .from(workerInstituteLinks)
      .where(eq(workerInstituteLinks.workerId, workerId))
      .limit(1);
    return rows.length > 0;
  }

  /**
   * Whether he applied to a posting or a legacy job this tenant owns: the institute rule's "a
   * company he applied to". Ownership is `payer_id` = the tenant key, as `findOwnedJobRef` reads
   * it. Any apply counts, through Campus or the worker app, whatever its stage since.
   */
  async hasAppliedToTenant(workerId: string, tenant: TenantKey): Promise<boolean> {
    const rows = await this.db
      .select({ id: applications.id })
      .from(applications)
      .leftJoin(jobPostings, eq(jobPostings.id, applications.jobPostingId))
      .leftJoin(jobs, eq(jobs.id, applications.jobId))
      .where(
        and(
          eq(applications.workerId, workerId),
          eq(applications.action, "applied"),
          or(eq(jobPostings.payerId, tenant), eq(jobs.payerId, tenant)),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * The same question for the company that HOLDS an unlock: the reveal's subject, on the payer
   * route and the ops route alike. The holder is `unlocks.payer_id` (the tenant key the grant was
   * made under), joined here in SQL, so no raw payer id is passed around (ADR-0053 T5).
   */
  async hasAppliedToUnlockHolder(workerId: string, unlockId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: applications.id })
      .from(unlocks)
      .innerJoin(applications, eq(applications.workerId, unlocks.workerId))
      .leftJoin(jobPostings, eq(jobPostings.id, applications.jobPostingId))
      .leftJoin(jobs, eq(jobs.id, applications.jobId))
      .where(
        and(
          eq(unlocks.id, unlockId),
          eq(unlocks.workerId, workerId),
          eq(applications.action, "applied"),
          or(eq(jobPostings.payerId, unlocks.payerId), eq(jobs.payerId, unlocks.payerId)),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * Whether this tenant holds a LIVE named-company search grant for him (#2752 item 10): the
   * institute rule's second way in, beside an application.
   */
  async hasLiveGrantForTenant(workerId: string, tenant: TenantKey): Promise<boolean> {
    const rows = await this.db
      .select({ id: instituteSearchGrants.id })
      .from(instituteSearchGrants)
      .where(
        and(
          eq(instituteSearchGrants.workerId, workerId),
          eq(instituteSearchGrants.payerId, tenant),
          isNull(instituteSearchGrants.revokedAt),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /** The same for the company that HOLDS an unlock, joined in SQL (ADR-0053 T5). */
  async hasLiveGrantForUnlockHolder(workerId: string, unlockId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: instituteSearchGrants.id })
      .from(unlocks)
      .innerJoin(
        instituteSearchGrants,
        and(
          eq(instituteSearchGrants.workerId, unlocks.workerId),
          eq(instituteSearchGrants.payerId, unlocks.payerId),
        ),
      )
      .where(
        and(
          eq(unlocks.id, unlockId),
          eq(unlocks.workerId, workerId),
          isNull(instituteSearchGrants.revokedAt),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /** Revokes every live search grant he gave: the unlink's "no new opens", grants included. */
  async revokeGrantsOfWorker(tx: Database, workerId: string, now: Date): Promise<number> {
    const rows = await tx
      .update(instituteSearchGrants)
      .set({ revokedAt: now })
      .where(
        and(eq(instituteSearchGrants.workerId, workerId), isNull(instituteSearchGrants.revokedAt)),
      )
      .returning({ id: instituteSearchGrants.id });
    return rows.length;
  }

  /**
   * RVM confirmed his consent again: refresh the facts and the confirmation time. Only an active
   * link moves; one withdrawn since the read stays withdrawn, and the answer is then false, so a
   * caller never opens on a confirmation that did not land.
   */
  async confirmActive(workerId: string, facts: InstituteLinkFacts, now: Date): Promise<boolean> {
    const rows = await this.db
      .update(workerInstituteLinks)
      .set({ ...facts, syncedAt: now })
      .where(
        and(eq(workerInstituteLinks.workerId, workerId), eq(workerInstituteLinks.status, "active")),
      )
      .returning({ workerId: workerInstituteLinks.workerId });
    return rows.length > 0;
  }

  /**
   * Deletes the worker row THIS INSTITUTE'S LINK CREATED, when he has never used it as a BadaBhai
   * account. `pending` alone does not prove that (a PIN reset mints a session without activating
   * the row), so every trace of an account must be absent too:
   *   - still `pending`, and its origin this institute (the link made it);
   *   - no `worker_consents` row: he never accepted BadaBhai's notice, so he never used the app;
   *   - no `worker_credentials` row (no PIN) and no `worker_devices` row (no trusted device).
   * One conditional statement, so a sign-in that leaves any of those first keeps the row. Postgres
   * cascades his link, origin and applications and sets his billing rows' worker to null, as the
   * DPDP erasure's own delete does; with no account there are no sessions, files or transcripts
   * for `AccountDeletionService` to sweep. False when nothing was deleted.
   *
   * #2837 — when the row went, the rows keyed on his id that no cascade reaches go with it on `tx`
   * ({@link eraseLoginKeyedRows}: a theme a pre-consent screen saved, an owner-added pilot place),
   * after the row delete as on every erasure path. A row that stays keeps them: it is his account.
   */
  async deleteLinkCreatedPendingWorker(
    tx: Database,
    workerId: string,
    instituteCode: InstituteCode,
  ): Promise<boolean> {
    const rows = await tx
      .delete(workers)
      .where(
        and(
          eq(workers.id, workerId),
          eq(workers.status, "pending"),
          exists(
            tx
              .select({ one: sql`1` })
              .from(workerOrigins)
              .where(
                and(
                  eq(workerOrigins.workerId, workerId),
                  eq(workerOrigins.kind, "institute"),
                  eq(workerOrigins.ref, instituteCode),
                ),
              ),
          ),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(workerConsents)
              .where(eq(workerConsents.workerId, workerId)),
          ),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(workerCredentials)
              .where(eq(workerCredentials.workerId, workerId)),
          ),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(workerDevices)
              .where(eq(workerDevices.workerId, workerId)),
          ),
        ),
      )
      .returning({ id: workers.id });
    if (rows.length === 0) return false;
    await eraseLoginKeyedRows(tx, { kind: "worker", id: workerId });
    return true;
  }

  /**
   * Withdraws the link and erases everything copied from the institute. The reference stays, so a
   * repeated unlink finds the link already withdrawn and a re-link (he consents again) reuses it.
   *
   * #3227 (ADR-0073): the Campus email kept for online interviews is institute data too, so it goes
   * with the link. Migration 0207 is apply-before-switch, and an unlink runs whatever the switch
   * says: the table may not exist yet, so ask the catalogue before naming it.
   */
  async withdrawAndErase(tx: Database, workerId: string, now: Date): Promise<void> {
    await tx
      .update(workerInstituteLinks)
      .set({
        status: "withdrawn",
        withdrawnAt: now,
        studentStatus: null,
        course: null,
        branch: null,
        testScore: null,
        consentVersion: null,
        consentAt: null,
      })
      .where(eq(workerInstituteLinks.workerId, workerId));
    if (await workerInstituteEmailsPresent(tx)) {
      await tx.delete(workerInstituteEmails).where(eq(workerInstituteEmails.workerId, workerId));
    }
  }

  /**
   * #3204 B2, owner ruling Q3 — a Campus withdrawal cancels the consent the student import wrote
   * from Campus: every unrevoked `campus_import:` row of his is stamped, append-only, as a worker's
   * own withdrawal stamps his row. A newer consent he gave on BadaBhai himself is untouched, so a
   * student who has since accepted BadaBhai's own notice keeps it. Returns the stamped row ids.
   */
  async revokeImportedConsents(tx: Database, workerId: string, now: Date): Promise<string[]> {
    const rows = await tx
      .update(workerConsents)
      .set({ revokedAt: now })
      .where(
        and(
          eq(workerConsents.workerId, workerId),
          isNull(workerConsents.revokedAt),
          sql`starts_with(${workerConsents.consentVersion}, 'campus_import:')`,
        ),
      )
      .returning({ id: workerConsents.id });
    return rows.map((r) => r.id);
  }

  /** The two worker facts that decide whether a link may stand: suspended, or being deleted. */
  async workerStanding(
    tx: Database,
    workerId: string,
  ): Promise<{ status: string; deletionScheduledAt: Date | null } | undefined> {
    const rows = await tx
      .select({ status: workers.status, deletionScheduledAt: workers.deletionScheduledAt })
      .from(workers)
      .where(eq(workers.id, workerId))
      .limit(1);
    return rows[0];
  }

  /** First touch wins: an origin already recorded is never overwritten. */
  async recordOrigin(
    tx: Database,
    workerId: string,
    kind: WorkerOriginKind,
    ref: string,
  ): Promise<void> {
    await tx.insert(workerOrigins).values({ workerId, kind, ref }).onConflictDoNothing();
  }

  /**
   * Moves a row THIS INSTITUTE'S LINK CREATED to a new phone. Both conditions are required: the
   * row is still `pending` (its first sign-in activates it) AND its origin is this institute (the
   * link made it). A legacy `pending` row, or any row a person signs in to himself, never moves:
   * its phone is a login. Returns false when nothing moved.
   */
  async moveLinkCreatedWorkerPhone(
    tx: Database,
    workerId: string,
    instituteCode: InstituteCode,
    phone: { phoneE164Enc: string; phoneHash: string },
  ): Promise<boolean> {
    const rows = await tx
      .update(workers)
      .set({ phoneE164: phone.phoneE164Enc, phoneHash: phone.phoneHash, updatedAt: new Date() })
      .where(
        and(
          eq(workers.id, workerId),
          eq(workers.status, "pending"),
          exists(
            tx
              .select({ one: sql`1` })
              .from(workerOrigins)
              .where(
                and(
                  eq(workerOrigins.workerId, workerId),
                  eq(workerOrigins.kind, "institute"),
                  eq(workerOrigins.ref, instituteCode),
                ),
              ),
          ),
        ),
      )
      .returning({ id: workers.id });
    return rows.length > 0;
  }

  /** A case for the manual list. Ids and a reason code only: no phone, no name. */
  async recordManualCase(
    tx: Database,
    action: (typeof INSTITUTE_LINK_AUDIT_ACTIONS)[keyof typeof INSTITUTE_LINK_AUDIT_ACTIONS],
    workerId: string,
    metadata: Record<string, string>,
  ): Promise<void> {
    await tx.insert(auditLogs).values({
      actorType: "system",
      actorId: null,
      action,
      entityType: "worker",
      entityId: workerId,
      metadata,
    });
  }
}

/**
 * #3227 — is `worker_institute_emails` there? Migration 0207 is apply-before-switch and the unlink
 * runs with the switch off; naming a missing table would fail the unlink's transaction (42P01).
 */
async function workerInstituteEmailsPresent(executor: Pick<Database, "execute">): Promise<boolean> {
  const rows = (await executor.execute(
    sql`SELECT to_regclass('public.worker_institute_emails') IS NOT NULL AS present`,
  )) as unknown as { present?: unknown }[];
  return rows[0]?.present === true;
}
