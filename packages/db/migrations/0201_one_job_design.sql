-- ==============================================================================
-- 0201 - the one job design (ADR-0071, #3113)
-- ==============================================================================
--
-- Additive. No column is altered, no data rewritten. On `job_postings`:
--   * `employment_type` text NULL: full_time / part_time / contract / internship. The company
--     or an admin sets it.
--   * `interview_mode` text NULL: walk_in / campus_drive / remote. ADMIN-ONLY; `campus_drive`
--     IS the campus drive.
--   * `interview_address` text NULL (1-300 chars, only with walk_in / campus_drive) and
--     `interview_at` timestamptz NULL. ADMIN-ONLY.
--   * `posted_by` text NOT NULL DEFAULT 'company' (company / staff) and `posted_by_staff_id`
--     uuid NULL (the BadaBhai admin; no FK, the `hidden_by` precedent).
-- Every existing row reads posted_by = 'company' and NULL for the rest. Nothing is backfilled.
--
-- PREFLIGHT: none needed. Every new column is NULL or defaulted, so all five CHECKs hold on
-- every existing row by construction.
--
-- APPLY-BEFORE-DEPLOY. The new build selects and writes the new columns on every posting read
-- and create; on an unmigrated database it 500s (42703). The OLD build on a migrated database
-- is fine: it never names the new columns, and the NOT NULL column has a default. Registered as
-- `0201-one-job-design` in `schema-contract.ts`.
--
-- LOCKS. ADD COLUMN with a constant default is catalog-only on PG 11+. Each ADD CONSTRAINT
-- CHECK scans `job_postings` (about 210 rows on 3 Dec 2026) under ACCESS EXCLUSIVE, in
-- milliseconds. `SET lock_timeout = '3s'`; retry on 55P03.
--
-- ROLLBACK, only after rolling the API back to a build that does not name these columns:
--   BEGIN; SET LOCAL lock_timeout = '3s';
--   ALTER TABLE "job_postings"
--     DROP CONSTRAINT IF EXISTS "job_postings_posted_by_staff_chk",
--     DROP CONSTRAINT IF EXISTS "job_postings_posted_by_chk",
--     DROP CONSTRAINT IF EXISTS "job_postings_interview_address_chk",
--     DROP CONSTRAINT IF EXISTS "job_postings_interview_mode_chk",
--     DROP CONSTRAINT IF EXISTS "job_postings_employment_type_chk",
--     DROP COLUMN IF EXISTS "posted_by_staff_id", DROP COLUMN IF EXISTS "posted_by",
--     DROP COLUMN IF EXISTS "interview_at", DROP COLUMN IF EXISTS "interview_address",
--     DROP COLUMN IF EXISTS "interview_mode", DROP COLUMN IF EXISTS "employment_type";
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796294274054;
--   COMMIT;
-- Dropping the columns loses any employment type or interview detail written since.
-- ==============================================================================
SET lock_timeout='3s';--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "employment_type" text;--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "interview_mode" text;--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "interview_address" text;--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "interview_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "posted_by" text DEFAULT 'company' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "posted_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_employment_type_chk" CHECK ("job_postings"."employment_type" IS NULL OR "job_postings"."employment_type" IN ('full_time', 'part_time', 'contract', 'internship'));--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_interview_mode_chk" CHECK ("job_postings"."interview_mode" IS NULL OR "job_postings"."interview_mode" IN ('walk_in', 'campus_drive', 'remote'));--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_interview_address_chk" CHECK ("job_postings"."interview_address" IS NULL OR ("job_postings"."interview_mode" IN ('walk_in', 'campus_drive') AND char_length("job_postings"."interview_address") BETWEEN 1 AND 300));--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_posted_by_chk" CHECK ("job_postings"."posted_by" IN ('company', 'staff'));--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_posted_by_staff_chk" CHECK ("job_postings"."posted_by" = 'staff' OR "job_postings"."posted_by_staff_id" IS NULL);