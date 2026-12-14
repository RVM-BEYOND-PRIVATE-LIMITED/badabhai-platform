-- ===========================================================================
-- 0207 - online interviews (Google Meet) for Campus students (#3227, ADR-0073)
--
-- Owner rulings 2026-12-14: the company (or an admin) schedules one online interview per
-- applicant; only a Campus student (an RVM-linked worker whose email BadaBhai holds) may have one;
-- it is recorded; the Meet space comes from the same Google service account as the Campus job
-- portal, whose interview code this ports.
--
-- TWO NEW TABLES, ADDITIVE ONLY. Nothing existing is altered:
--   worker_institute_emails  a Campus student's email (encrypted + HMAC), one row per worker
--   online_interviews        one per application: time, Meet link and space, recording state
--
-- DEPLOY ORDER - APPLY BEFORE ONLINE_INTERVIEWS_ROLLOUT LEAVES off, NOT BEFORE THE DEPLOY. With the
-- switch off no route, sweep or write names these tables (the email writers also check it), so a
-- build that reaches the database first changes nothing.
--
-- LOCKS. Four FKs: online_interviews -> applications, job_postings, workers and
-- worker_institute_emails -> workers. Each ADD CONSTRAINT ... FOREIGN KEY takes SHARE ROW EXCLUSIVE
-- on the referenced table until COMMIT (the new tables are empty, so validation is instant), and
-- workers / applications / job_postings are hot. Apply in ONE explicit transaction with a lock
-- timeout, and retry on 55P03:
--   BEGIN;
--   SET LOCAL lock_timeout = '3s';
--   <every statement below>
--   COMMIT;
--
-- VERIFY AFTER APPLYING:
--   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
--   WHERE relname IN ('worker_institute_emails', 'online_interviews');
-- must show two rows, each true / true. Then record it with the owner-db-ledger workflow.
--
-- RLS: ENABLE is generated; FORCE and the four REVOKEs at the end are HAND-WRITTEN (the 0117 /
-- 0188 / 0206 precedent: drizzle-kit models ENABLE and nothing else, so a regenerate would drop
-- them silently). Both tables are registered as `rls` entries in schema-contract.ts and listed in
-- LOCKED_TABLES in the e2e RLS spine.
--
-- ROLLBACK. A CODE rollback needs no schema change: an older build never names these tables. A
-- SCHEMA rollback is valid only while the switch is off and both tables are empty - then, in one
-- transaction, drop online_interviews, then worker_institute_emails, and delete this migration's
-- row from drizzle.__drizzle_migrations (the one whose created_at is this entry's journal `when`).
--
-- SAFE TO RE-RUN: no (CREATE TABLE fails on the second run). Apply once.
-- ===========================================================================
CREATE TABLE "online_interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"job_posting_id" uuid NOT NULL,
	"payer_id" uuid NOT NULL,
	"worker_id" uuid NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"interview_at" timestamp with time zone NOT NULL,
	"duration_minutes" integer DEFAULT 45 NOT NULL,
	"meeting_url" text,
	"meet_space_name" text,
	"scheduled_by" text NOT NULL,
	"scheduled_by_id" uuid NOT NULL,
	"recording_status" text,
	"conference_record_name" text,
	"recording_drive_file" text,
	"recording_url" text,
	"recording_ready_at" timestamp with time zone,
	"attended_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "online_interviews_status_chk" CHECK ("online_interviews"."status" IN ('scheduled', 'cancelled')),
	CONSTRAINT "online_interviews_scheduled_by_chk" CHECK ("online_interviews"."scheduled_by" IN ('company', 'admin')),
	CONSTRAINT "online_interviews_recording_status_chk" CHECK ("online_interviews"."recording_status" IS NULL OR "online_interviews"."recording_status" IN ('not_started', 'live', 'ended', 'processing', 'available', 'not_recorded', 'failed')),
	CONSTRAINT "online_interviews_duration_chk" CHECK ("online_interviews"."duration_minutes" BETWEEN 10 AND 240),
	CONSTRAINT "online_interviews_cancelled_chk" CHECK (("online_interviews"."status" = 'cancelled') = ("online_interviews"."cancelled_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "online_interviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_institute_emails" (
	"worker_id" uuid PRIMARY KEY NOT NULL,
	"email_enc" text NOT NULL,
	"email_hash" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "worker_institute_emails_source_chk" CHECK ("worker_institute_emails"."source" IN ('campus_application', 'student_import'))
);
--> statement-breakpoint
ALTER TABLE "worker_institute_emails" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "online_interviews" ADD CONSTRAINT "online_interviews_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_interviews" ADD CONSTRAINT "online_interviews_job_posting_id_job_postings_id_fk" FOREIGN KEY ("job_posting_id") REFERENCES "public"."job_postings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_interviews" ADD CONSTRAINT "online_interviews_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_institute_emails" ADD CONSTRAINT "worker_institute_emails_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "online_interviews_application_uq" ON "online_interviews" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "online_interviews_payer_idx" ON "online_interviews" USING btree ("payer_id","interview_at");--> statement-breakpoint
CREATE INDEX "online_interviews_worker_idx" ON "online_interviews" USING btree ("worker_id");--> statement-breakpoint
CREATE INDEX "online_interviews_recording_sweep_idx" ON "online_interviews" USING btree ("interview_at") WHERE "online_interviews"."recording_status" IN ('not_started', 'live', 'ended', 'processing');--> statement-breakpoint
-- DENY BY DEFAULT - RLS forced, every role revoked, and NO POLICY, on both tables.
-- `drizzle-kit generate` emits only the ENABLEs above; FORCE and the REVOKEs are HAND-WRITTEN.
-- The backend connects as the table owner and is not affected.
ALTER TABLE "worker_institute_emails" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "worker_institute_emails" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "worker_institute_emails" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "worker_institute_emails" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "worker_institute_emails" FROM service_role;--> statement-breakpoint
ALTER TABLE "online_interviews" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "online_interviews" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "online_interviews" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "online_interviews" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "online_interviews" FROM service_role;
