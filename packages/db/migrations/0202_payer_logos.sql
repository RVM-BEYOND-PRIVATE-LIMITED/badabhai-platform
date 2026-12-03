-- ==============================================================================
-- 0202 - payer_logos: a company's logo (#3115, switch-over phase 2b)
-- ==============================================================================
--
-- New table, nothing else touched. One row per company account (payer id, like the company
-- profile): the server-minted key of its logo in the PRIVATE `COMPANY_LOGOS_BUCKET`, a closed
-- content type (png/jpeg/webp) and the size (1 byte to 1 MiB). Readers get short-lived signed
-- links; Campus never reads the bucket. ON DELETE CASCADE from payers.
--
-- PREFLIGHT: none (new, empty table).
--
-- APPLY-BEFORE-DEPLOY. The new build's logo routes read `payer_logos`; on an unmigrated database
-- they 500 (42P01) once `COMPANY_LOGOS_BUCKET` is set (they answer 503 while it is empty). The
-- company deletion reaches the table only through the cascade, and sweeps the bucket folder. The OLD build on a migrated database
-- never names the table. Registered as `0202-payer-logos` in `schema-contract.ts`.
--
-- RLS: ENABLE is generated; FORCE and the four REVOKEs at the end are HAND-WRITTEN (the 0117 /
-- 0199 precedent): deny by default, no policy, the API's own role bypasses as table owner.
--
-- LOCKS. CREATE TABLE plus a FOREIGN KEY to `payers` (SHARE ROW EXCLUSIVE on payers for the
-- validation of an empty table: instant). `SET lock_timeout = '3s'`; retry on 55P03.
--
-- ROLLBACK, only after rolling the API back to a build that does not name `payer_logos`:
--   BEGIN; SET LOCAL lock_timeout = '3s';
--   DROP TABLE IF EXISTS "payer_logos";
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796295471009;
--   COMMIT;
-- The logo objects stay in the bucket; delete `company-logos/` there if wanted.
-- ==============================================================================
SET lock_timeout='3s';--> statement-breakpoint
CREATE TABLE "payer_logos" (
	"payer_id" uuid PRIMARY KEY NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payer_logos_content_type_chk" CHECK ("payer_logos"."content_type" IN ('image/png', 'image/jpeg', 'image/webp')),
	CONSTRAINT "payer_logos_size_chk" CHECK ("payer_logos"."size_bytes" BETWEEN 1 AND 1048576),
	CONSTRAINT "payer_logos_key_chk" CHECK ("payer_logos"."storage_key" LIKE 'company-logos/' || "payer_logos"."payer_id"::text || '/%')
);
--> statement-breakpoint
ALTER TABLE "payer_logos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payer_logos" ADD CONSTRAINT "payer_logos_payer_id_payers_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."payers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- DENY BY DEFAULT - RLS forced, every role revoked, and NO POLICY.
-- `drizzle-kit generate` emits only the ENABLE above; FORCE and the REVOKEs are
-- hand-written (the 0199 precedent).
ALTER TABLE "payer_logos" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "payer_logos" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "payer_logos" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "payer_logos" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "payer_logos" FROM service_role;
