import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  OnlineInterviewRecordingStatus,
  OnlineInterviewScheduler,
  OnlineInterviewStatus,
  StudentEmailSource,
} from "@badabhai/types";
import { applications, jobPostings } from "./job";
import { workers } from "./worker";

/**
 * #3227 — online interviews (Google Meet) for Campus students, ported from the Campus job portal
 * (migration 0207). Two new tables, nothing else touched. Owner rulings 2026-12-14: the company (or
 * an admin) schedules one interview per applicant; only a Campus student (an RVM-linked worker whose
 * email BadaBhai holds) may have one; it is recorded; the Meet space comes from the same Google
 * service account as Campus.
 *
 * RLS forced and every role revoked on both (the migration's hand-written tail).
 */

// ---------------------------------------------------------------------------
// worker_institute_emails — a Campus student's email, the one student field BadaBhai now keeps for
// interviews (ADR-0073, amending the 3 Dec 2026 "student-only data stays on Campus" ruling for this
// field alone). A SIDE TABLE, not a `workers` column: every bare `select()` on `workers` names
// every model column, so a new column there would be apply-before-deploy.
//
// The address is AES ciphertext under the `workers` PII key (`PiiCryptoService`), with an HMAC for
// equality; it is decrypted only to send the interview invite and to add the student to the Meet
// space. Never logged, never on an event. Cascades with the worker (DPDP erasure).
// ---------------------------------------------------------------------------
export const workerInstituteEmails = pgTable(
  "worker_institute_emails",
  {
    workerId: uuid("worker_id")
      .primaryKey()
      .references(() => workers.id, { onDelete: "cascade" }),
    emailEnc: text("email_enc").notNull(),
    emailHash: text("email_hash").notNull(),
    source: text("source").$type<StudentEmailSource>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "worker_institute_emails_source_chk",
      sql`${t.source} IN ('campus_application', 'student_import')`,
    ),
  ],
).enableRLS(); // RLS tracked in the model; FORCE + four REVOKEs carried by the migration's tail
export type WorkerInstituteEmailRow = typeof workerInstituteEmails.$inferSelect;

// ---------------------------------------------------------------------------
// online_interviews — ONE per application (`online_interviews_application_uq`): a reschedule moves
// the same row, a cancel marks it. The Meet space is created once and kept across reschedules (the
// Campus rule), so the link the student already has keeps working.
//
// `payer_id` is the posting's owner (the tenant key), stamped at schedule time. The recording
// columns are the Campus job portal's, filled by the recording sweep from the Meet REST API; the
// recording itself stays in the organizer's Drive and only its link is kept here.
// ---------------------------------------------------------------------------
export const onlineInterviews = pgTable(
  "online_interviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    jobPostingId: uuid("job_posting_id")
      .notNull()
      .references(() => jobPostings.id, { onDelete: "cascade" }),
    payerId: uuid("payer_id").notNull(),
    workerId: uuid("worker_id")
      .notNull()
      .references(() => workers.id, { onDelete: "cascade" }),
    status: text("status").$type<OnlineInterviewStatus>().notNull().default("scheduled"),
    interviewAt: timestamp("interview_at", { withTimezone: true }).notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(45),
    meetingUrl: text("meeting_url"),
    meetSpaceName: text("meet_space_name"),
    scheduledBy: text("scheduled_by").$type<OnlineInterviewScheduler>().notNull(),
    // The login (company) or the admin who set it last. No FK: either table.
    scheduledById: uuid("scheduled_by_id").notNull(),
    recordingStatus: text("recording_status").$type<OnlineInterviewRecordingStatus>(),
    conferenceRecordName: text("conference_record_name"),
    recordingDriveFile: text("recording_drive_file"),
    recordingUrl: text("recording_url"),
    recordingReadyAt: timestamp("recording_ready_at", { withTimezone: true }),
    attendedAt: timestamp("attended_at", { withTimezone: true }),
    leftAt: timestamp("left_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("online_interviews_application_uq").on(t.applicationId),
    index("online_interviews_payer_idx").on(t.payerId, t.interviewAt),
    index("online_interviews_worker_idx").on(t.workerId),
    // The recording sweep: interviews whose recording is still in flight.
    index("online_interviews_recording_sweep_idx")
      .on(t.interviewAt)
      .where(sql`${t.recordingStatus} IN ('not_started', 'live', 'ended', 'processing')`),
    check("online_interviews_status_chk", sql`${t.status} IN ('scheduled', 'cancelled')`),
    check("online_interviews_scheduled_by_chk", sql`${t.scheduledBy} IN ('company', 'admin')`),
    check(
      "online_interviews_recording_status_chk",
      sql`${t.recordingStatus} IS NULL OR ${t.recordingStatus} IN ('not_started', 'live', 'ended', 'processing', 'available', 'not_recorded', 'failed')`,
    ),
    check("online_interviews_duration_chk", sql`${t.durationMinutes} BETWEEN 10 AND 240`),
    check(
      "online_interviews_cancelled_chk",
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL)`,
    ),
  ],
).enableRLS();
export type OnlineInterviewRow = typeof onlineInterviews.$inferSelect;
