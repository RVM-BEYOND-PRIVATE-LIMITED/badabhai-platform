import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Database, OnlineInterviewRow } from "@badabhai/db";
import type {
  OnlineInterviewRecordingStatus,
  OnlineInterviewScheduler,
  StudentEmailSource,
} from "@badabhai/types";
import { PiiCryptoService } from "../common/pii-crypto.service";
import type { RequestContext } from "../common/request-context";
import { EventsService } from "../events/events.service";
import { FeatureRolloutService } from "../feature-rollout/feature-rollout.service";
import { PayerTenantScopeService } from "../payers/payer-tenant-scope.service";
import { PayersRepository } from "../payers/payers.repository";
import { GoogleCalendarClient } from "./google-calendar.client";
import { normalizeEmail } from "./student-email";
import { GoogleMeetClient } from "./google-meet.client";
import {
  OnlineInterviewsMailer,
  type InterviewNotice,
  type InterviewNoticeKind,
} from "./online-interviews.mailer";
import {
  OnlineInterviewsRepository,
  type InterviewPosting,
  type PollableInterview,
} from "./online-interviews.repository";

const FEATURE = "online_interviews" as const;
const HOUR_MS = 60 * 60 * 1000;
/** After this long with no conference record (or no file), stop watching (the Campus rule). */
export const RECORDING_GIVE_UP_HOURS = 24;
/** Do not ask Meet about an interview until it was due this many minutes ago. */
export const RECORDING_GRACE_MINUTES = 5;
export const DEFAULT_INTERVIEW_MINUTES = 45;

/** What the company and the admin read about one applicant's interview. Null fields while unset. */
export interface OnlineInterviewView {
  readonly id: string;
  readonly status: "scheduled" | "cancelled";
  readonly interview_at: string;
  readonly duration_minutes: number;
  readonly meeting_url: string | null;
  readonly scheduled_by: OnlineInterviewScheduler;
  readonly recording_status: OnlineInterviewRecordingStatus | null;
  readonly recording_url: string | null;
}

/** What the signed-in worker reads about their own application's interview (#3231): no scheduled_by. */
export interface WorkerOnlineInterviewView {
  readonly id: string;
  readonly status: "scheduled" | "cancelled";
  readonly interview_at: string;
  readonly duration_minutes: number;
  readonly meeting_url: string | null;
  readonly recording_status: OnlineInterviewRecordingStatus | null;
  readonly recording_url: string | null;
}

/** Who is acting: the company (its session login and tenant) or an admin (its id). */
export type InterviewActor =
  | { readonly kind: "company"; readonly actorPayerId: string }
  | { readonly kind: "admin"; readonly adminId: string };

export interface ScheduleInput {
  readonly postingId: string;
  readonly workerId: string;
  readonly interviewAt: Date;
  readonly durationMinutes?: number;
}

export interface RecordingSweepResult {
  readonly skipped: boolean;
  readonly considered: number;
  readonly moved: number;
  readonly errors: number;
}

/** The refusals a screen can tell apart (stable codes; the message names no person). */
function notCampusStudent(): ConflictException {
  return new ConflictException({
    code: "ONLINE_INTERVIEW_NOT_CAMPUS_STUDENT",
    message: "Online interviews are only for Campus students who applied through Campus",
  });
}
function studentEmailMissing(): ConflictException {
  return new ConflictException({
    code: "ONLINE_INTERVIEW_NO_STUDENT_EMAIL",
    message: "We do not have this student's email yet, so the interview invite cannot reach him",
  });
}
function meetUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: "ONLINE_INTERVIEW_MEET_UNAVAILABLE",
    message: "The Google Meet link could not be created right now; please try again later",
  });
}

/**
 * #3227 — online interviews (Google Meet) for Campus students, ported from the Campus job portal
 * (`lib/applications/interview-scheduling.service.ts`, `lib/interviews/*`), on BadaBhai's rails.
 *
 * THE RULES (owner rulings 2026-12-14):
 *  - The company schedules on its OWN applicant (`findOwnedJobRef`, the ownership chokepoint); an
 *    admin may schedule for any company. One interview per application: a second schedule moves it.
 *  - Only a Campus student: an ACTIVE RVM link and an email BadaBhai holds (ADR-0073). Anyone else
 *    is refused before Google is called.
 *  - FAIL CLOSED ON GOOGLE: no interview is saved without a Meet link (Campus saved one and asked
 *    for a manual URL; BadaBhai has no manual path, so an interview nobody can join is never sent).
 *  - The Meet space records and transcribes automatically (as on Campus). The space is kept across
 *    reschedules, so the link already sent keeps working.
 *  - Behind `ONLINE_INTERVIEWS_ROLLOUT` (off / pilot / on, per company). Off: every route is 404.
 *
 * ORDER: Google first (outside any transaction), then the row and its event in ONE transaction,
 * then, after commit and best-effort, the calendar event and the two emails.
 *
 * PRIVACY: the student's email is decrypted only to add him to the space and to send the invite;
 * it never reaches a log, an event or a response. The company's copy never names the student.
 */
@Injectable()
export class OnlineInterviewsService {
  private readonly logger = new Logger(OnlineInterviewsService.name);

  constructor(
    private readonly repo: OnlineInterviewsRepository,
    private readonly rollout: FeatureRolloutService,
    private readonly tenancy: PayerTenantScopeService,
    private readonly payers: PayersRepository,
    private readonly pii: PiiCryptoService,
    private readonly events: EventsService,
    private readonly meet: GoogleMeetClient,
    private readonly calendar: GoogleCalendarClient,
    private readonly mailer: OnlineInterviewsMailer,
  ) {}

  // ─── company + admin ───────────────────────────────────────────────────────

  /** The applicant's interview, or null when none was set. */
  async get(
    actor: InterviewActor,
    postingId: string,
    workerId: string,
  ): Promise<OnlineInterviewView | null> {
    const { applicationId } = await this.resolve(actor, postingId, workerId);
    const row = await this.repo.findByApplication(applicationId);
    return row ? toView(row) : null;
  }

  /**
   * #3231 — the signed-in worker's own application's interview, or null when it has none.
   * Neutral 404 while the switch is off everywhere, for an application that is not the
   * worker's (or unknown), and while the application's company is off the switch. The worker
   * id is the session identity; the repository filters on it, so another worker's application
   * is indistinguishable from an unknown one.
   */
  async getForWorker(
    workerId: string,
    applicationId: string,
  ): Promise<WorkerOnlineInterviewView | null> {
    if (!this.rollout.isLiveForServiceCaller(FEATURE)) throw new NotFoundException();
    const payerId = await this.repo.findOwnedApplicationPayerId(applicationId, workerId);
    if (!payerId) throw new NotFoundException();
    const scope = await this.tenancy.resolveReadOnly(payerId);
    if (!scope || !(await this.rollout.isEnabledFor(FEATURE, scope.tenantKey))) {
      throw new NotFoundException();
    }
    const row = await this.repo.findByApplication(applicationId);
    return row ? toWorkerView(row) : null;
  }

  /** Set (or move) the applicant's online interview. */
  async schedule(
    actor: InterviewActor,
    input: ScheduleInput,
    ctx: RequestContext,
  ): Promise<OnlineInterviewView> {
    const { posting, applicationId, payerId } = await this.resolve(
      actor,
      input.postingId,
      input.workerId,
    );

    if (!(await this.repo.isActiveCampusStudent(input.workerId))) throw notCampusStudent();
    const emailRow = await this.repo.studentEmail(input.workerId);
    if (!emailRow) throw studentEmailMissing();
    if (!this.meet.configured) {
      this.logger.error("online interview refused: the Google account settings are not set");
      throw meetUnavailable();
    }

    const existing = await this.repo.findByApplication(applicationId);
    const studentEmail = this.pii.decrypt(emailRow.emailEnc);
    const company = await this.companyContact(payerId);

    // Google first, outside the transaction: a space for a new interview, or the one it has.
    let spaceName = existing?.meetSpaceName ?? null;
    let meetingUrl = existing?.meetingUrl ?? null;
    if (!spaceName || !meetingUrl) {
      const space = await this.meet.createSpace();
      if (!space) throw meetUnavailable();
      spaceName = space.name;
      meetingUrl = space.meetingUri;
    }
    // Allow the organizer, the student and the company in (needed for a RESTRICTED space).
    for (const email of [this.meet.organizerEmail, studentEmail, company.email]) {
      if (email) await this.meet.addMember(spaceName, email);
    }

    const durationMinutes =
      input.durationMinutes ?? existing?.durationMinutes ?? DEFAULT_INTERVIEW_MINUTES;
    const isReschedule = existing !== undefined && existing.status === "scheduled";
    const scheduledBy: OnlineInterviewScheduler = actor.kind;
    const scheduledById = actor.kind === "company" ? actor.actorPayerId : actor.adminId;

    const row = await this.repo.withTransaction(async (tx) => {
      const saved = await this.repo.upsertInterview(tx, {
        applicationId,
        jobPostingId: posting.id,
        payerId,
        workerId: input.workerId,
        interviewAt: input.interviewAt,
        durationMinutes,
        meetingUrl,
        meetSpaceName: spaceName,
        scheduledBy,
        scheduledById,
      });
      await this.events.emit({
        event_name: "online_interview.scheduled",
        actor: actorOf(actor),
        subject: { subject_type: "online_interview", subject_id: saved.id },
        payload: {
          online_interview_id: saved.id,
          application_id: applicationId,
          job_posting_id: posting.id,
          payer_id: payerId,
          worker_id: input.workerId,
          scheduled_by: scheduledBy,
          interview_at: saved.interviewAt.toISOString(),
          is_reschedule: isReschedule,
          has_meet_link: saved.meetingUrl !== null,
        },
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
        tx,
      });
      return saved;
    });

    await this.afterChange(
      row,
      posting,
      company,
      studentEmail,
      isReschedule ? "rescheduled" : "scheduled",
    );
    return toView(row);
  }

  /** Call the applicant's interview off. 404 when there is none to cancel. */
  async cancel(
    actor: InterviewActor,
    postingId: string,
    workerId: string,
    ctx: RequestContext,
  ): Promise<OnlineInterviewView> {
    const { posting, applicationId, payerId } = await this.resolve(actor, postingId, workerId);
    const row = await this.repo.withTransaction(async (tx) => {
      const cancelled = await this.repo.cancel(tx, applicationId);
      if (!cancelled) return null;
      await this.events.emit({
        event_name: "online_interview.cancelled",
        actor: actorOf(actor),
        subject: { subject_type: "online_interview", subject_id: cancelled.id },
        payload: {
          online_interview_id: cancelled.id,
          application_id: applicationId,
          payer_id: payerId,
          worker_id: workerId,
          cancelled_by: actor.kind,
        },
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
        tx,
      });
      return cancelled;
    });
    if (!row) throw new NotFoundException();

    const emailRow = await this.repo.studentEmail(workerId);
    const studentEmail = emailRow ? this.pii.decrypt(emailRow.emailEnc) : null;
    await this.afterChange(
      row,
      posting,
      await this.companyContact(payerId),
      studentEmail,
      "cancelled",
    );
    return toView(row);
  }

  // ─── the Campus student's email (ADR-0073) ──────────────────────────────────

  /**
   * Store a Campus student's email for online interviews. Called by the Campus application intake
   * and the student import. Skipped while the switch is `off` everywhere (nothing would use it, and
   * 0207 may not be applied). NEVER THROWS: a failure logs one line and the caller's own work goes
   * on. The address is trimmed and lower-cased; anything that is not an email is ignored.
   */
  async recordStudentEmail(
    workerId: string,
    rawEmail: string | null | undefined,
    source: StudentEmailSource,
    ctx: RequestContext,
  ): Promise<void> {
    if (!this.rollout.isLiveForServiceCaller(FEATURE)) return;
    const email = normalizeEmail(rawEmail);
    if (!email) return;
    try {
      await this.repo.withTransaction(async (tx) => {
        const changed = await this.repo.upsertStudentEmail(tx, {
          workerId,
          emailEnc: this.pii.encrypt(email),
          emailHash: this.pii.hmac(email),
          source,
        });
        if (!changed) return;
        await this.events.emit({
          event_name: "worker.institute_email_recorded",
          actor: { actor_type: "system", actor_id: null },
          subject: { subject_type: "worker", subject_id: workerId },
          payload: { worker_id: workerId, source },
          correlationId: ctx.correlationId,
          requestId: ctx.requestId,
          tx,
        });
      });
    } catch (err) {
      this.logger.warn(
        `student email not stored worker=${workerId} source=${source} (${err instanceof Error ? err.name : "unknown"})`,
      );
    }
  }

  // ─── the recording sweep (the Campus `meet-recording-poller`) ───────────────

  /**
   * One pass over the interviews whose recording is still in flight. The Campus state machine:
   *   not_started → live (a conference with no end) → processing (ended, no file yet) →
   *   available (the file is in Drive); not_started → not_recorded after a day with no conference;
   *   processing → not_recorded after a day with no file.
   * Sequential, to stay inside Meet's quota. Skipped while the switch is `off`.
   */
  async sweepRecordings(limit: number, now: Date = new Date()): Promise<RecordingSweepResult> {
    if (!this.rollout.isLiveForServiceCaller(FEATURE) || !this.meet.configured) {
      return { skipped: true, considered: 0, moved: 0, errors: 0 };
    }
    const due = await this.repo.pollable(now, RECORDING_GRACE_MINUTES, limit);
    let moved = 0;
    let errors = 0;
    for (const interview of due) {
      try {
        const outcome = await this.sweepOne(interview, now);
        if (outcome === "error") errors += 1;
        else if (outcome === "moved") moved += 1;
      } catch (err) {
        errors += 1;
        this.logger.warn(
          `recording sweep failed interview=${interview.id} (${err instanceof Error ? err.name : "unknown"})`,
        );
      }
    }
    return { skipped: false, considered: due.length, moved, errors };
  }

  private async sweepOne(
    i: PollableInterview,
    now: Date,
  ): Promise<"moved" | "unchanged" | "error"> {
    if (!i.meetSpaceName) return "unchanged";
    const records = await this.meet.listConferenceRecords(i.meetSpaceName);
    if (records === null) return "error";
    const since = (at: Date | string) => now.getTime() - new Date(at).getTime();

    if (records.length === 0) {
      if (
        i.recordingStatus === "not_started" &&
        since(i.interviewAt) > RECORDING_GIVE_UP_HOURS * HOUR_MS
      ) {
        return this.move(i, { recordingStatus: "not_recorded" });
      }
      return "unchanged";
    }

    // The most recent conference: a reschedule's.
    const latest = [...records].sort((a, b) => time(b) - time(a))[0]!;
    if (!latest.endTime) {
      if (i.recordingStatus === "live") return "unchanged";
      return this.move(i, {
        recordingStatus: "live",
        conferenceRecordName: latest.name,
        attendedAt: latest.startTime ? new Date(latest.startTime) : now,
      });
    }

    const recordings = await this.meet.listRecordings(latest.name);
    if (recordings === null) return "error";
    const ready = recordings.find((r) => r.driveDestination?.exportUri);
    if (!ready) {
      if (i.recordingStatus !== "processing" && i.recordingStatus !== "ended") {
        return this.move(i, {
          recordingStatus: "processing",
          conferenceRecordName: latest.name,
          leftAt: new Date(latest.endTime),
        });
      }
      if (since(latest.endTime) > RECORDING_GIVE_UP_HOURS * HOUR_MS) {
        return this.move(i, { recordingStatus: "not_recorded" });
      }
      return "unchanged";
    }
    return this.move(
      i,
      {
        recordingStatus: "available",
        conferenceRecordName: latest.name,
        recordingDriveFile: ready.driveDestination?.file ?? null,
        recordingUrl: ready.driveDestination?.exportUri ?? null,
        recordingReadyAt: now,
        leftAt: new Date(latest.endTime),
      },
      true,
    );
  }

  /** One compare-and-set move; the `recording_ready` event rides the same transaction, once. */
  private async move(
    i: PollableInterview,
    set: Parameters<OnlineInterviewsRepository["moveRecording"]>[3],
    ready = false,
  ): Promise<"moved" | "unchanged"> {
    const moved = await this.repo.withTransaction(async (tx: Database) => {
      const ok = await this.repo.moveRecording(tx, i.id, i.recordingStatus, set);
      if (ok && ready) {
        await this.events.emit({
          event_name: "online_interview.recording_ready",
          actor: { actor_type: "system", actor_id: null },
          subject: { subject_type: "online_interview", subject_id: i.id },
          payload: {
            online_interview_id: i.id,
            application_id: i.applicationId,
            payer_id: i.payerId,
          },
          idempotencyKey: `online_interview.recording_ready:${i.id}`,
          tx,
        });
      }
      return ok;
    });
    return moved ? "moved" : "unchanged";
  }

  // ─── shared ────────────────────────────────────────────────────────────────

  /**
   * The switch, the posting and the application, for either actor. Every refusal before a write is
   * the same neutral 404 (another company's posting, an unknown one, no application, switch off).
   */
  private async resolve(
    actor: InterviewActor,
    postingId: string,
    workerId: string,
  ): Promise<{ posting: InterviewPosting; applicationId: string; payerId: string }> {
    let posting: InterviewPosting | null;
    if (actor.kind === "company") {
      const scope = await this.tenancy.resolve(actor.actorPayerId);
      if (!(await this.rollout.isEnabledFor(FEATURE, scope.tenantKey)))
        throw new NotFoundException();
      posting = await this.repo.findOwnedPosting(postingId, scope.tenantKey);
    } else {
      if (!this.rollout.isLiveForServiceCaller(FEATURE)) throw new NotFoundException();
      posting = await this.repo.findPosting(postingId);
      // The admin path follows the OWNER company's place on the switch, by its tenant key (minted
      // only by the resolver, ADR-0053).
      if (posting?.payerId) {
        const owner = await this.tenancy.resolve(posting.payerId);
        if (!(await this.rollout.isEnabledFor(FEATURE, owner.tenantKey)))
          throw new NotFoundException();
      }
    }
    if (!posting || !posting.payerId) throw new NotFoundException();
    const applicationId = await this.repo.findApplicationId(posting.id, workerId);
    if (!applicationId) throw new NotFoundException();
    return { posting, applicationId, payerId: posting.payerId };
  }

  /** The owner company's name and email (decrypted here, only to write the invite). */
  private async companyContact(payerId: string): Promise<{ name: string; email: string | null }> {
    const row = await this.payers.findById(payerId);
    if (!row) return { name: "the company", email: null };
    return {
      name: this.pii.decrypt(row.orgNameEnc),
      email: row.emailEnc ? this.pii.decrypt(row.emailEnc) : null,
    };
  }

  /** After commit, best-effort: the calendar event and the two emails. Never throws. */
  private async afterChange(
    row: OnlineInterviewRow,
    posting: InterviewPosting,
    company: { name: string; email: string | null },
    studentEmail: string | null,
    kind: InterviewNoticeKind,
  ): Promise<void> {
    try {
      if (kind === "cancelled") {
        await this.calendar.cancel(row.id);
      } else {
        await this.calendar.upsert({
          interviewId: row.id,
          jobTitle: posting.title,
          companyName: company.name,
          startAt: row.interviewAt,
          durationMinutes: row.durationMinutes,
          meetingUrl: row.meetingUrl,
          attendees: [studentEmail, company.email].filter((e): e is string => !!e),
        });
      }
    } catch (err) {
      this.logger.warn(
        `calendar sync threw interview=${row.id} (${err instanceof Error ? err.name : "unknown"})`,
      );
    }
    const notice: InterviewNotice = {
      kind,
      jobTitle: posting.title,
      companyName: company.name,
      interviewAt: row.interviewAt,
      durationMinutes: row.durationMinutes,
      meetingUrl: row.meetingUrl,
    };
    if (studentEmail) await this.mailer.sendToStudent(studentEmail, notice, row.id);
    if (company.email) await this.mailer.sendToCompany(company.email, notice, row.id);
  }
}

function actorOf(actor: InterviewActor) {
  return actor.kind === "company"
    ? { actor_type: "payer" as const, actor_id: actor.actorPayerId }
    : { actor_type: "admin" as const, actor_id: actor.adminId };
}

function time(r: { endTime?: string; startTime?: string }): number {
  return new Date(r.endTime ?? r.startTime ?? 0).getTime();
}

export function toView(row: OnlineInterviewRow): OnlineInterviewView {
  return {
    id: row.id,
    status: row.status,
    interview_at: row.interviewAt.toISOString(),
    duration_minutes: row.durationMinutes,
    meeting_url: row.status === "scheduled" ? row.meetingUrl : null,
    scheduled_by: row.scheduledBy,
    recording_status: row.recordingStatus,
    recording_url: row.recordingStatus === "available" ? row.recordingUrl : null,
  };
}

/** #3231 — the worker's view: the same interview fields without `scheduled_by`. */
export function toWorkerView(row: OnlineInterviewRow): WorkerOnlineInterviewView {
  const view = toView(row);
  return {
    id: view.id,
    status: view.status,
    interview_at: view.interview_at,
    duration_minutes: view.duration_minutes,
    meeting_url: view.meeting_url,
    recording_status: view.recording_status,
    recording_url: view.recording_url,
  };
}
