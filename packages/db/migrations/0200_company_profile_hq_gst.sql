-- ==============================================================================
-- 0200 - self-serve company profile: HQ city/state + unique GSTIN (company registration)
-- ==============================================================================
--
-- Additive. No column is altered, no data rewritten:
--   * `employer_profiles` + `agency_profiles`: `hq_city` / `hq_state` text NULL (head-office
--     city/state, plaintext coarse location like `hiring_locations`; the new
--     POST /payer/company-profile writes them, HQ city also seeds `hiring_locations[0]`).
--   * `employer_profiles_gst_number_hash_idx` / `agency_profiles_gst_number_hash_idx` (0159,
--     plain btree) become partial UNIQUE `..._gst_number_hash_uq ... WHERE hash IS NOT NULL`:
--     one legal entity registers once. Exact-match lookup keeps using the same index.
--
-- PREFLIGHT (production, before applying). The UNIQUE build fails on any duplicate hash:
--   SELECT gst_number_hash, count(*) FROM employer_profiles
--     WHERE gst_number_hash IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
--   (same on agency_profiles; plus the cross-table join). Verified 2026-12-01: 0 non-null
--   hashes on both tables, so the build is empty and instant.
--
-- APPLY-BEFORE-DEPLOY. The new build's company-profile upsert names `hq_city`/`hq_state`
-- on every write and relies on the 409 for duplicates; on an unmigrated database it 500s
-- (42703 / 23505 instead of 409). The OLD build on a migrated database is fine (it never
-- names the new columns; the surviving plain index's lookups keep working under the
-- unique one). Registered as `0200-company-profile-hq` and `0200-gst-unique` in
-- `schema-contract.ts`.
--
-- LOCKS. The ADD COLUMNs are catalog-only (no default) with a brief ACCESS EXCLUSIVE on
-- the two profile tables; DROP INDEX / CREATE UNIQUE INDEX are non-CONCURRENT (drizzle
-- runs in a transaction) with a SHARE lock while the (today empty) tables are scanned.
-- `SET LOCAL lock_timeout = '3s'`; retry on 55P03.
--
-- ROLLBACK, only after rolling the API back to a build that does not name `hq_city` /
-- `hq_state` (a rolled-back build cannot write them, reads ignore them):
--   BEGIN; SET LOCAL lock_timeout = '3s';
--   DROP INDEX IF EXISTS "employer_profiles_gst_number_hash_uq";
--   DROP INDEX IF EXISTS "agency_profiles_gst_number_hash_uq";
--   CREATE INDEX "employer_profiles_gst_number_hash_idx" ON "employer_profiles" USING btree ("gst_number_hash");
--   CREATE INDEX "agency_profiles_gst_number_hash_idx" ON "agency_profiles" USING btree ("gst_number_hash");
--   ALTER TABLE "employer_profiles" DROP COLUMN IF EXISTS "hq_state", DROP COLUMN IF EXISTS "hq_city";
--   ALTER TABLE "agency_profiles" DROP COLUMN IF EXISTS "hq_state", DROP COLUMN IF EXISTS "hq_city";
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796126257925;
--   COMMIT;
-- A rebuilt plain index no longer rejects a duplicate GSTIN: re-check duplicates before
-- re-applying (the preflight above).
-- ==============================================================================
SET lock_timeout='3s';--> statement-breakpoint
DROP INDEX "agency_profiles_gst_number_hash_idx";--> statement-breakpoint
DROP INDEX "employer_profiles_gst_number_hash_idx";--> statement-breakpoint
ALTER TABLE "agency_profiles" ADD COLUMN "hq_city" text;--> statement-breakpoint
ALTER TABLE "agency_profiles" ADD COLUMN "hq_state" text;--> statement-breakpoint
ALTER TABLE "employer_profiles" ADD COLUMN "hq_city" text;--> statement-breakpoint
ALTER TABLE "employer_profiles" ADD COLUMN "hq_state" text;--> statement-breakpoint
CREATE UNIQUE INDEX "agency_profiles_gst_number_hash_uq" ON "agency_profiles" USING btree ("gst_number_hash") WHERE "agency_profiles"."gst_number_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "employer_profiles_gst_number_hash_uq" ON "employer_profiles" USING btree ("gst_number_hash") WHERE "employer_profiles"."gst_number_hash" IS NOT NULL;