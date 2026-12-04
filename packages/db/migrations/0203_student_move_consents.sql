-- ==============================================================================
-- 0203 - student_move_consents: the student's own consent to the move (#3125, phase 7)
-- ==============================================================================
--
-- New table, nothing else touched. ADR-0067 amendment (3 Dec 2026): nothing moves and no AI runs
-- without the student's consent, stored on BadaBhai (who, when, text version). One append-only
-- row per Agree in the worker app: the worker (his OTP proved the phone the import matches), when,
-- and which text version (a closed code). A withdrawal stamps `withdrawn_at` on every live row.
-- Not `worker_consents`: its latest row is the worker's BadaBhai consent, read by every gate.
-- ON DELETE CASCADE from workers.
--
-- PREFLIGHT: none (new, empty table).
--
-- APPLY BEFORE THE SWITCH. The new build names `student_move_consents` only (a) in the
-- /student-move/consent routes, which are a 404 while STUDENT_MOVE_CONSENT_ENABLED is off and a
-- 503 with it on and the table missing, and (b) in the import CLI, which asks `to_regclass` first
-- (dry run: everyone held; --apply: refused). So the deploy is safe before the migration. The OLD
-- build on a migrated database never names the table. Registered as `0203-student-move-consents`
-- in `schema-contract.ts`.
--
-- RLS: ENABLE is generated; FORCE and the four REVOKEs at the end are HAND-WRITTEN (the 0117 /
-- 0199 / 0202 precedent): deny by default, no policy, the API's own role bypasses as table owner.
--
-- LOCKS. CREATE TABLE plus a FOREIGN KEY to `workers` (SHARE ROW EXCLUSIVE on workers for the
-- validation of an empty table: instant). `SET lock_timeout = '3s'`; retry on 55P03.
--
-- ROLLBACK, only after STUDENT_MOVE_CONSENT_ENABLED is off (or the API is on a build that does not
-- name the table). Dropping it discards every student's recorded consent:
--   BEGIN; SET LOCAL lock_timeout = '3s';
--   DROP TABLE IF EXISTS "student_move_consents";
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796362736068;
--   COMMIT;
-- ==============================================================================
SET lock_timeout='3s';--> statement-breakpoint
CREATE TABLE "student_move_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"worker_id" uuid NOT NULL,
	"text_version" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"ip_hash" text,
	"user_agent" text,
	CONSTRAINT "student_move_consents_version_chk" CHECK ("student_move_consents"."text_version" ~ '^[a-z0-9_]{1,64}$'),
	CONSTRAINT "student_move_consents_withdrawn_chk" CHECK ("student_move_consents"."withdrawn_at" IS NULL OR "student_move_consents"."withdrawn_at" >= "student_move_consents"."accepted_at"),
	CONSTRAINT "student_move_consents_user_agent_chk" CHECK ("student_move_consents"."user_agent" IS NULL OR char_length("student_move_consents"."user_agent") <= 512)
);
--> statement-breakpoint
ALTER TABLE "student_move_consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "student_move_consents" ADD CONSTRAINT "student_move_consents_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "student_move_consents_worker_idx" ON "student_move_consents" USING btree ("worker_id");--> statement-breakpoint
-- DENY BY DEFAULT - RLS forced, every role revoked, and NO POLICY.
-- `drizzle-kit generate` emits only the ENABLE above; FORCE and the REVOKEs are
-- hand-written (the 0199 / 0202 precedent).
ALTER TABLE "student_move_consents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "student_move_consents" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "student_move_consents" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "student_move_consents" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "student_move_consents" FROM service_role;
