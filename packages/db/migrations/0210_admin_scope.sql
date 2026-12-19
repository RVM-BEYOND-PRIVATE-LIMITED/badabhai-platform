-- ===========================================================================
-- 0210 - per-admin row scoping for Campus Job Admins (#3242, ADR-0075)
--
-- Owner rulings 19 Dec 2026: capability stays role -> capability; row scope is a separate
-- orthogonal gate. Campus Job Admins (`role_source = campus`, `campus_role = admin`) are
-- `assigned`: they see only their assigned companies/jobs (and the rows those cover). Everyone
-- else is `all` (unscoped, unchanged).
--
-- TWO NEW TABLES, ADDITIVE ONLY. Nothing existing is altered:
--   admin_access_scopes  one header row per admin whose scope is recorded (`mode` all|assigned,
--                        `source`, `scope_synced_at`). No PII.
--   admin_scope_grants   allow-list rows for an assigned admin: exactly one of company_id
--                        (company root payer id) or job_posting_id (job_postings.id). Cascades on
--                        admin/company/job deletion (a deleted target only narrows access).
--
-- Deliberately NOT columns on admin_users: every admin request reads that table with every
-- schema column, so a column deployed ahead of the migration would break every admin sign-in.
-- Every scope reader treats a missing table (42P01) as "no scope rows": for an ordinary admin
-- that is `all` (unchanged); for a Campus-created Job Admin it is `assigned` with zero grants
-- (no data) - FAIL CLOSED, never `all`.
--
-- DEPLOY ORDER - APPLY-BEFORE-DEPLOY IS RECOMMENDED, but code is safe if it deploys first: the
-- missing tables fail closed for Job Admins and leave every other admin unscoped. Apply in ONE
-- explicit transaction with a lock timeout; retry on 55P03:
--   BEGIN;
--   SET LOCAL lock_timeout = '3s';
--   <every statement below>
--   COMMIT;
--
-- VERIFY AFTER APPLYING:
--   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
--   WHERE relname IN ('admin_access_scopes', 'admin_scope_grants');
-- must show two rows, true / true. Then record it with the owner-db-ledger workflow.
--
-- RLS: ENABLE is generated; FORCE and the four REVOKEs at the end are HAND-WRITTEN (the 0206 /
-- 0207 / 0208 precedent: drizzle-kit models ENABLE and nothing else, so a regenerate would drop
-- them silently). Registered as two `rls` entries in schema-contract.ts and listed in
-- LOCKED_TABLES in the e2e RLS spine.
--
-- ROLLBACK. A CODE rollback re-opens every company/job/payment to Campus Job Admins (the ADR-0074
-- N2 risk): disable Campus SSO and/or suspend the Campus-created Job Admins first. Then drop the
-- two tables and delete this migration's row from drizzle.__drizzle_migrations (created_at =
-- 1797659047468, the journal `when`):
--   DROP TABLE "admin_scope_grants";
--   DROP TABLE "admin_access_scopes";
--
-- SAFE TO RE-RUN: no (CREATE TABLE fails on the second run). Apply once.
-- ===========================================================================
CREATE TABLE "admin_access_scopes" (
	"admin_id" uuid PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"source" text NOT NULL,
	"scope_synced_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_access_scopes_mode_chk" CHECK ("admin_access_scopes"."mode" IN ('all', 'assigned')),
	CONSTRAINT "admin_access_scopes_source_chk" CHECK ("admin_access_scopes"."source" IN ('campus', 'badabhai'))
);
--> statement-breakpoint
ALTER TABLE "admin_access_scopes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "admin_scope_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_id" uuid NOT NULL,
	"company_id" uuid,
	"job_posting_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_scope_grants_target_chk" CHECK (("admin_scope_grants"."company_id" IS NOT NULL) <> ("admin_scope_grants"."job_posting_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "admin_scope_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "admin_access_scopes" ADD CONSTRAINT "admin_access_scopes_admin_id_admin_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_scope_grants" ADD CONSTRAINT "admin_scope_grants_admin_id_admin_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_scope_grants" ADD CONSTRAINT "admin_scope_grants_company_id_payers_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."payers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_scope_grants" ADD CONSTRAINT "admin_scope_grants_job_posting_id_job_postings_id_fk" FOREIGN KEY ("job_posting_id") REFERENCES "public"."job_postings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_scope_grants_admin_idx" ON "admin_scope_grants" USING btree ("admin_id");--> statement-breakpoint
CREATE INDEX "admin_scope_grants_company_idx" ON "admin_scope_grants" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "admin_scope_grants_job_posting_idx" ON "admin_scope_grants" USING btree ("job_posting_id");--> statement-breakpoint
CREATE UNIQUE INDEX "admin_scope_grants_admin_company_uq" ON "admin_scope_grants" USING btree ("admin_id","company_id") WHERE "admin_scope_grants"."company_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_scope_grants_admin_job_uq" ON "admin_scope_grants" USING btree ("admin_id","job_posting_id") WHERE "admin_scope_grants"."job_posting_id" IS NOT NULL;--> statement-breakpoint
-- DENY BY DEFAULT - RLS forced, every role revoked, and NO POLICY.
-- `drizzle-kit generate` emits only the ENABLE above; FORCE and the REVOKEs are HAND-WRITTEN.
-- The backend role bypasses RLS (BYPASSRLS), exactly as for every other locked table including
-- admin_users: FORCE does not exempt the owner, and without the bypass the scope resolver would
-- read no rows and lock every admin out.
ALTER TABLE "admin_access_scopes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_access_scopes" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_access_scopes" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_access_scopes" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_access_scopes" FROM service_role;--> statement-breakpoint
ALTER TABLE "admin_scope_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_scope_grants" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_scope_grants" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_scope_grants" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_scope_grants" FROM service_role;