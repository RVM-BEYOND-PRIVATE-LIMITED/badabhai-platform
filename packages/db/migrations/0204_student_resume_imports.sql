-- ==============================================================================
-- 0204 - student_resume_imports: a moved student's own Campus résumé (#3125 item 4)
-- ==============================================================================
--
-- New table, nothing else touched. Owner ruling 7 Dec 2026: Campus sends the student's own résumé
-- with the move (bundle v2) and BadaBhai builds the AI résumé from it. The import CLI registers the
-- file as HIS résumé import (`worker_resume_import`, ADR-0041's pipeline unchanged) and writes one
-- row here: the import, the worker (one row per worker, ever), the Campus id, the sha256 of the
-- plain file, the batch, and when the API's sweep queued the parse. Ids and a hash only.
-- ON DELETE CASCADE from worker_resume_import (so erasure removes it) and from workers.
--
-- PREFLIGHT: none (new, empty table).
--
-- APPLY BEFORE THE SWITCH. The new build names `student_resume_imports` only (a) in the import
-- CLI's résumé step and (b) in the API's student-résumé sweep, both of which run only while
-- STUDENT_RESUME_IMPORT_ENABLED is on and ask `to_regclass` first. So the deploy is safe before
-- the migration. The OLD build on a migrated database never names the table. Registered as
-- `0204-student-resume-imports` in `schema-contract.ts`.
--
-- RLS: ENABLE is generated; FORCE and the four REVOKEs at the end are HAND-WRITTEN (the 0199 /
-- 0202 / 0203 precedent): deny by default, no policy, the API's own role bypasses as table owner.
--
-- LOCKS. CREATE TABLE plus FOREIGN KEYs to `worker_resume_import` and `workers` (SHARE ROW
-- EXCLUSIVE on each for the validation of an empty table: instant). `SET lock_timeout = '3s'`;
-- retry on 55P03.
--
-- ROLLBACK, only after STUDENT_RESUME_IMPORT_ENABLED is off (or the API is on a build that does not
-- name the table). The résumé imports themselves stay (they are the workers' own imports now):
--   BEGIN; SET LOCAL lock_timeout = '3s';
--   DROP TABLE IF EXISTS "student_resume_imports";
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796731623821;
--   COMMIT;
-- ==============================================================================
SET lock_timeout='3s';--> statement-breakpoint
CREATE TABLE "student_resume_imports" (
	"import_id" uuid PRIMARY KEY NOT NULL,
	"worker_id" uuid NOT NULL,
	"source_id" text NOT NULL,
	"sha256" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"parse_requested_at" timestamp with time zone,
	CONSTRAINT "student_resume_imports_source_id_chk" CHECK ("student_resume_imports"."source_id" ~ '^[A-Za-z0-9._:-]{1,128}$'),
	CONSTRAINT "student_resume_imports_sha256_chk" CHECK ("student_resume_imports"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "student_resume_imports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "student_resume_imports" ADD CONSTRAINT "student_resume_imports_import_id_worker_resume_import_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."worker_resume_import"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_resume_imports" ADD CONSTRAINT "student_resume_imports_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "student_resume_imports_worker_uq" ON "student_resume_imports" USING btree ("worker_id");--> statement-breakpoint
CREATE INDEX "student_resume_imports_pending_idx" ON "student_resume_imports" USING btree ("created_at") WHERE "student_resume_imports"."parse_requested_at" IS NULL;--> statement-breakpoint
-- DENY BY DEFAULT - RLS forced, every role revoked, and NO POLICY.
-- `drizzle-kit generate` emits only the ENABLE above; FORCE and the REVOKEs are
-- hand-written (the 0199 / 0202 / 0203 precedent).
ALTER TABLE "student_resume_imports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "student_resume_imports" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "student_resume_imports" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "student_resume_imports" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "student_resume_imports" FROM service_role;
