-- ===========================================================================
-- 0208 - Campus admin single sign-on links (#3240, ADR-0074)
--
-- Owner decision 2026-12-15: Campus (jobs.rvmcad.org) admins sign in to the BadaBhai admin portal
-- through Campus, which owns their identity. One row per linked admin.
--
-- ONE NEW TABLE, ADDITIVE ONLY. Nothing existing is altered:
--   admin_campus_links  admin_id -> Campus admins.id, who owns the role (badabhai | campus), the
--                       last Campus role, approval, Campus deactivation, a sticky BadaBhai
--                       suspension, the session epoch
-- Deliberately NOT columns on admin_users: that table is read with every schema column on every
-- admin request, so a column that reached the code before this migration would fail every admin
-- sign-in. Every reader of this table treats "relation does not exist" (42P01) as "no links".
--
-- DEPLOY ORDER - APPLY BEFORE CAMPUS_ADMIN_SSO_ENABLED IS SET, NOT BEFORE THE DEPLOY. With no table,
-- nobody can be linked and every reader answers "not linked"; a build that reaches production first
-- changes nothing.
--
-- LOCKS. Three FKs reference admin_users (SHARE ROW EXCLUSIVE until COMMIT; admin_users is tiny and
-- the new table empty, so it is instant). Apply in ONE explicit transaction with a lock timeout:
--   BEGIN;
--   SET LOCAL lock_timeout = '3s';
--   <every statement below>
--   COMMIT;
--
-- VERIFY AFTER APPLYING:
--   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
--   WHERE relname = 'admin_campus_links';
-- must show one row, true / true. Then record it with the owner-db-ledger workflow.
--
-- RLS: ENABLE is generated; FORCE and the four REVOKEs at the end are HAND-WRITTEN (the 0206 / 0207
-- precedent: drizzle-kit models ENABLE and nothing else, so a regenerate would drop them silently).
-- Registered as an `rls` entry in schema-contract.ts and listed in LOCKED_TABLES in the e2e RLS spine.
--
-- ROLLBACK. A CODE rollback needs no schema change: an older build never names this table. A SCHEMA
-- rollback is valid only while CAMPUS_ADMIN_SSO_ENABLED is off and the table is empty - then drop
-- the table and delete this migration's row from drizzle.__drizzle_migrations (the one whose
-- created_at is this entry's journal `when`).
--
-- SAFE TO RE-RUN: no (CREATE TABLE fails on the second run). Apply once.
-- ===========================================================================
CREATE TABLE "admin_campus_links" (
	"admin_id" uuid PRIMARY KEY NOT NULL,
	"campus_admin_id" uuid NOT NULL,
	"role_source" text NOT NULL,
	"campus_role" text NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"campus_deactivated" boolean DEFAULT false NOT NULL,
	"badabhai_suspended_at" timestamp with time zone,
	"badabhai_suspended_by" uuid,
	"campus_synced_at" timestamp with time zone NOT NULL,
	"session_epoch" integer DEFAULT 0 NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_campus_links_role_source_chk" CHECK ("admin_campus_links"."role_source" IN ('badabhai', 'campus')),
	CONSTRAINT "admin_campus_links_campus_role_chk" CHECK ("admin_campus_links"."campus_role" IN ('super_admin', 'admin', 'finance_admin')),
	CONSTRAINT "admin_campus_links_epoch_chk" CHECK ("admin_campus_links"."session_epoch" >= 0)
);
--> statement-breakpoint
ALTER TABLE "admin_campus_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "admin_campus_links" ADD CONSTRAINT "admin_campus_links_admin_id_admin_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_campus_links" ADD CONSTRAINT "admin_campus_links_approved_by_admin_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_campus_links" ADD CONSTRAINT "admin_campus_links_badabhai_suspended_by_admin_users_id_fk" FOREIGN KEY ("badabhai_suspended_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_campus_links_campus_admin_uq" ON "admin_campus_links" USING btree ("campus_admin_id");--> statement-breakpoint
-- DENY BY DEFAULT - RLS forced, every role revoked, and NO POLICY.
-- `drizzle-kit generate` emits only the ENABLE above; FORCE and the REVOKEs are HAND-WRITTEN.
-- The backend role bypasses RLS (BYPASSRLS), exactly as for every other locked table including
-- admin_users itself: FORCE does not exempt the owner, and without the bypass every admin read
-- (admin_users first) would return no rows, i.e. no admin could sign in at all.
ALTER TABLE "admin_campus_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_campus_links" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_campus_links" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_campus_links" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "admin_campus_links" FROM service_role;
