import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import {
  applications,
  jobPostings,
  onlineInterviews,
  workerInstituteEmails,
  workerInstituteLinks,
  type Database,
  type OnlineInterviewRow,
  type WorkerInstituteEmailRow,
} from "@badabhai/db";
import type { OnlineInterviewRecordingStatus, StudentEmailSource } from "@badabhai/types";
import { DATABASE } from "../database/database.module";
import type { TenantKey } from "../payers/payer-tenant-scope";
import { findOwnedJobRef } from "../payers/owned-job-ref";

/** The posting facts an interview needs: its owner and its title. */
export interface InterviewPosting {
  readonly id: string;
  readonly payerId: string | null;
  readonly title: string;
}

/** What the recording sweep reads for one interview. */
export type PollableInterview = Pick<
  OnlineInterviewRow,
  "id" | "applicationId" | "payerId" | "interviewAt" | "recordingStatus" | "meetSpaceName"
>;

/** The statuses the sweep still watches (the Campus `POLLABLE_STATUSES`). */
export const POLLABLE_RECORDING_STATUSES: readonly OnlineInterviewRecordingStatus[] = [
  "not_started",
  "live",
  "ended",
  "processing",
];

/** The values an interview write sets (schedule and reschedule alike). */
export interface InterviewWrite {
  readonly applicationId: string;
  readonly jobPostingId: string;
  readonly payerId: string;
  readonly workerId: string;
  readonly interviewAt: Date;
  readonly durationMinutes: number;
  readonly meetingUrl: string | null;
  readonly meetSpaceName: string | null;
  readonly scheduledBy: "company" | "admin";
  readonly scheduledById: string;
}

/**
 * #3227 — data access for online interviews and the Campus student email (migration 0207). The
 * ONLY reader and writer of `online_interviews` and the intake/read side of `worker_institute_emails`
 * (the unlink erase lives with the institute link, `InstituteLinkRepository.withdrawAndErase`).
 * Writes that belong with an event take the caller's transaction.
 *
 * NOTHING HERE MAY RUN WHILE `ONLINE_INTERVIEWS_ROLLOUT` IS OFF: 0207 is apply-before-switch, and
 * every caller checks the switch first.
 */
@Injectable()
export class OnlineInterviewsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  withTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => work(tx as unknown as Database));
  }

  /**
   * The company POSTING `postingId`, only when the tenant owns it (the ownership chokepoint
   * `findOwnedJobRef`); null for another company's, an unknown id and an agency job alike.
   */
  async findOwnedPosting(postingId: string, tenant: TenantKey): Promise<InterviewPosting | null> {
    const ref = await findOwnedJobRef(this.db, postingId, tenant);
    if (ref === null || ref.kind !== "posting") return null;
    return this.findPosting(postingId);
  }

  /** Any company posting by id (the admin path, which is not tenant-scoped). */
  async findPosting(postingId: string): Promise<InterviewPosting | null> {
    const [row] = await this.db
      .select({ id: jobPostings.id, payerId: jobPostings.payerId, title: jobPostings.roleTitle })
      .from(jobPostings)
      .where(eq(jobPostings.id, postingId))
      .limit(1);
    return row ?? null;
  }

  /** The worker's application to the posting (an apply, not a skip), or null. */
  async findApplicationId(postingId: string, workerId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.jobPostingId, postingId),
          eq(applications.workerId, workerId),
          eq(applications.action, "applied"),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /** The worker's own applied application's posting owner, or null for anyone else's/unknown. */
  async findOwnedApplicationPayerId(
    applicationId: string,
    workerId: string,
  ): Promise<string | null> {
    const [row] = await this.db
      .select({ payerId: jobPostings.payerId })
      .from(applications)
      .innerJoin(jobPostings, eq(applications.jobPostingId, jobPostings.id))
      .where(
        and(
          eq(applications.id, applicationId),
          eq(applications.workerId, workerId),
          eq(applications.action, "applied"),
        ),
      )
      .limit(1);
    return row?.payerId ?? null;
  }

  /** True when the worker is an ACTIVE Campus (RVM) student on BadaBhai. */
  async isActiveCampusStudent(workerId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ workerId: workerInstituteLinks.workerId })
      .from(workerInstituteLinks)
      .where(
        and(eq(workerInstituteLinks.workerId, workerId), eq(workerInstituteLinks.status, "active")),
      )
      .limit(1);
    return row !== undefined;
  }

  async studentEmail(workerId: string): Promise<WorkerInstituteEmailRow | undefined> {
    const [row] = await this.db
      .select()
      .from(workerInstituteEmails)
      .where(eq(workerInstituteEmails.workerId, workerId))
      .limit(1);
    return row;
  }

  /**
   * Store (or replace) a Campus student's email on the caller's transaction. Returns whether it
   * CHANGED (a new address, or a first one), so an unchanged repeat records no event.
   */
  async upsertStudentEmail(
    tx: Database,
    values: { workerId: string; emailEnc: string; emailHash: string; source: StudentEmailSource },
  ): Promise<boolean> {
    const [before] = await tx
      .select({ emailHash: workerInstituteEmails.emailHash })
      .from(workerInstituteEmails)
      .where(eq(workerInstituteEmails.workerId, values.workerId))
      .limit(1);
    if (before?.emailHash === values.emailHash) return false;
    await tx
      .insert(workerInstituteEmails)
      .values(values)
      .onConflictDoUpdate({
        target: workerInstituteEmails.workerId,
        set: {
          emailEnc: values.emailEnc,
          emailHash: values.emailHash,
          source: values.source,
          updatedAt: sql`now()`,
        },
      });
    return true;
  }

  async findByApplication(
    applicationId: string,
    db: Database = this.db,
  ): Promise<OnlineInterviewRow | undefined> {
    const [row] = await db
      .select()
      .from(onlineInterviews)
      .where(eq(onlineInterviews.applicationId, applicationId))
      .limit(1);
    return row;
  }

  /**
   * Set (or move) the application's interview on the caller's transaction. A reschedule keeps the
   * Meet space (the link the student has keeps working) unless a new one is given, revives a
   * cancelled row, and restarts the recording watch.
   */
  async upsertInterview(tx: Database, v: InterviewWrite): Promise<OnlineInterviewRow> {
    const [row] = await tx
      .insert(onlineInterviews)
      .values({
        ...v,
        status: "scheduled",
        recordingStatus: v.meetSpaceName ? "not_started" : null,
      })
      .onConflictDoUpdate({
        target: onlineInterviews.applicationId,
        set: {
          interviewAt: v.interviewAt,
          durationMinutes: v.durationMinutes,
          meetingUrl: sql`COALESCE(${v.meetingUrl}, ${onlineInterviews.meetingUrl})`,
          meetSpaceName: sql`COALESCE(${v.meetSpaceName}, ${onlineInterviews.meetSpaceName})`,
          scheduledBy: v.scheduledBy,
          scheduledById: v.scheduledById,
          status: "scheduled",
          cancelledAt: null,
          recordingStatus: sql`CASE WHEN COALESCE(${v.meetSpaceName}, ${onlineInterviews.meetSpaceName}) IS NULL THEN NULL ELSE 'not_started' END`,
          updatedAt: sql`now()`,
        },
      })
      .returning();
    if (!row) throw new Error("online interviews: the interview row was not written");
    return row;
  }

  /** Mark the interview cancelled (only a scheduled one). Returns the row, or null when none moved. */
  async cancel(tx: Database, applicationId: string): Promise<OnlineInterviewRow | null> {
    const [row] = await tx
      .update(onlineInterviews)
      .set({
        status: "cancelled",
        cancelledAt: sql`now()`,
        recordingStatus: null,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(onlineInterviews.applicationId, applicationId),
          eq(onlineInterviews.status, "scheduled"),
        ),
      )
      .returning();
    return row ?? null;
  }

  /**
   * The interviews the recording sweep should look at: still in flight, with a Meet space, and due
   * to have started at least `graceMinutes` ago (Meet needs a moment to open the conference record).
   */
  async pollable(now: Date, graceMinutes: number, limit: number): Promise<PollableInterview[]> {
    const cutoff = new Date(now.getTime() - graceMinutes * 60_000);
    return this.db
      .select({
        id: onlineInterviews.id,
        applicationId: onlineInterviews.applicationId,
        payerId: onlineInterviews.payerId,
        interviewAt: onlineInterviews.interviewAt,
        recordingStatus: onlineInterviews.recordingStatus,
        meetSpaceName: onlineInterviews.meetSpaceName,
      })
      .from(onlineInterviews)
      .where(
        and(
          eq(onlineInterviews.status, "scheduled"),
          inArray(onlineInterviews.recordingStatus, [...POLLABLE_RECORDING_STATUSES]),
          isNotNull(onlineInterviews.meetSpaceName),
          lte(onlineInterviews.interviewAt, cutoff),
        ),
      )
      .orderBy(asc(onlineInterviews.interviewAt))
      .limit(limit);
  }

  /**
   * One recording-state move. Compare-and-set on the status the sweep read, so two sweeps never
   * both move it (and the `recording_ready` event fires once). Returns whether it moved.
   */
  async moveRecording(
    tx: Database,
    id: string,
    from: OnlineInterviewRecordingStatus | null,
    set: Partial<
      Pick<
        OnlineInterviewRow,
        | "recordingStatus"
        | "conferenceRecordName"
        | "recordingDriveFile"
        | "recordingUrl"
        | "recordingReadyAt"
        | "attendedAt"
        | "leftAt"
      >
    >,
  ): Promise<boolean> {
    const rows = await tx
      .update(onlineInterviews)
      .set({ ...set, updatedAt: sql`now()` })
      .where(
        and(
          eq(onlineInterviews.id, id),
          from === null
            ? sql`${onlineInterviews.recordingStatus} IS NULL`
            : eq(onlineInterviews.recordingStatus, from),
        ),
      )
      .returning({ id: onlineInterviews.id });
    return rows.length > 0;
  }
}
