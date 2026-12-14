-- ===========================================================================
-- 0206 - payment receipts while the seller is not GST-registered (#3223)
--
-- Owner rulings 2026-12-14: while BadaBhai Labs is not GST-registered (SELLER_GST_MODE =
-- unregistered) a pack costs its list price with nothing added, and each payment gets a PAYMENT
-- RECEIPT (no GST lines, no GSTIN) numbered in its own gap-free series RC/<FY>/0001. The receipt
-- names the seller by legal name and address only.
--
-- THREE NEW TABLES, ADDITIVE ONLY. Nothing existing is altered:
--   seller_receipt_config   the seller row, typed in by the owner; one active row
--   receipt_number_series   one gap-free counter per financial year (IST)
--   payment_receipts        one per captured real order charged at 0% GST
-- payment_orders is not changed: its CHECKs already allow gst_rate_bps = 0 and gst_paise = 0
-- (0176), which is how a 0% order is stamped.
--
-- DEPLOY ORDER - APPLY BEFORE SELLER_GST_MODE IS SET TO unregistered, NOT BEFORE THE DEPLOY. With
-- the mode registered (the default) no code path names these tables, so a build that reaches the
-- database first changes nothing. With the mode unregistered and the tables missing, the real
-- checkout answers 503 INVOICES_UNAVAILABLE (fails closed: no order, no money).
--
-- LOCKS. New tables only, plus one FK from payment_receipts to payment_orders: ADD CONSTRAINT
-- ... FOREIGN KEY takes SHARE ROW EXCLUSIVE on payment_orders until COMMIT (the new table is
-- empty, so validation is instant). Apply in ONE explicit transaction with a lock timeout, and
-- retry on 55P03:
--   BEGIN;
--   SET LOCAL lock_timeout = '3s';
--   <every statement below>
--   COMMIT;
--
-- VERIFY AFTER APPLYING:
--   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
--   WHERE relname IN ('seller_receipt_config', 'receipt_number_series', 'payment_receipts');
-- must show three rows, each true / true. Then record it with the owner-db-ledger workflow.
--
-- AFTER IT, THE OWNER ENTERS THE SELLER ROW (BadaBhai SQL editor; values typed there only, never
-- in an issue, chat, commit or log):
--   INSERT INTO seller_receipt_config (legal_name, address) VALUES ('<legal name>', '<address>');
--
-- RLS: ENABLE is generated; FORCE and the four REVOKEs at the end are HAND-WRITTEN (the 0117 /
-- 0188 precedent: drizzle-kit models ENABLE and nothing else, so a regenerate would drop them
-- silently). Every table is registered as an `rls` entry in schema-contract.ts and listed in
-- LOCKED_TABLES in the e2e RLS spine.
--
-- ROLLBACK. A CODE rollback needs no schema change: an older build never names these tables. A
-- SCHEMA rollback is valid only while no receipt exists (SELECT count(*) FROM payment_receipts
-- is 0) - then, in one transaction:
--   DROP TABLE "payment_receipts"; DROP TABLE "receipt_number_series";
--   DROP TABLE "seller_receipt_config";
-- and delete this migration's row from drizzle.__drizzle_migrations (the one whose created_at
-- is this entry's journal `when`). Never drop the tables once a receipt is issued: receipts are
-- financial records.
--
-- SAFE TO RE-RUN: no (CREATE TABLE fails on the second run). Apply once.
-- ===========================================================================
CREATE TABLE "payment_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_order_id" uuid NOT NULL,
	"payer_id" uuid NOT NULL,
	"receipt_number" text NOT NULL,
	"financial_year" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"seller_legal_name" text NOT NULL,
	"seller_address" text NOT NULL,
	"buyer_legal_name_enc" text,
	"buyer_address_enc" text,
	"description" text NOT NULL,
	"total_paise" integer NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"pdf_storage_key" text,
	"pdf_rendered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_receipts_total_chk" CHECK ("payment_receipts"."total_paise" > 0),
	CONSTRAINT "payment_receipts_number_chk" CHECK (char_length("payment_receipts"."receipt_number") <= 16 AND "payment_receipts"."financial_year" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "payment_receipts_pdf_chk" CHECK (("payment_receipts"."pdf_storage_key" IS NULL) = ("payment_receipts"."pdf_rendered_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "payment_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "receipt_number_series" (
	"financial_year" text NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "receipt_number_series_pk" PRIMARY KEY("financial_year"),
	CONSTRAINT "receipt_number_series_fy_chk" CHECK ("receipt_number_series"."financial_year" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "receipt_number_series_last_chk" CHECK ("receipt_number_series"."last_number" >= 0)
);
--> statement-breakpoint
ALTER TABLE "receipt_number_series" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "seller_receipt_config" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legal_name" text NOT NULL,
	"address" text NOT NULL,
	"receipt_prefix" text DEFAULT 'RC' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seller_receipt_config_prefix_chk" CHECK ("seller_receipt_config"."receipt_prefix" ~ '^[A-Z][A-Z0-9]{0,2}$'),
	CONSTRAINT "seller_receipt_config_text_chk" CHECK (length(btrim("seller_receipt_config"."legal_name")) > 0 AND length(btrim("seller_receipt_config"."address")) > 0)
);
--> statement-breakpoint
ALTER TABLE "seller_receipt_config" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_payment_order_id_payment_orders_id_fk" FOREIGN KEY ("payment_order_id") REFERENCES "public"."payment_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_receipts_order_uq" ON "payment_receipts" USING btree ("payment_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_receipts_number_uq" ON "payment_receipts" USING btree ("receipt_number");--> statement-breakpoint
CREATE INDEX "payment_receipts_payer_idx" ON "payment_receipts" USING btree ("payer_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "seller_receipt_config_one_active_uq" ON "seller_receipt_config" USING btree ("is_active") WHERE "seller_receipt_config"."is_active";--> statement-breakpoint
-- DENY BY DEFAULT - RLS forced, every role revoked, and NO POLICY, on all three tables.
-- `drizzle-kit generate` emits only the ENABLEs above; FORCE and the REVOKEs are HAND-WRITTEN.
-- The backend connects as the table owner and is not affected.
ALTER TABLE "seller_receipt_config" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "seller_receipt_config" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "seller_receipt_config" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "seller_receipt_config" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "seller_receipt_config" FROM service_role;--> statement-breakpoint
ALTER TABLE "receipt_number_series" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "receipt_number_series" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "receipt_number_series" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "receipt_number_series" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "receipt_number_series" FROM service_role;--> statement-breakpoint
ALTER TABLE "payment_receipts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "payment_receipts" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "payment_receipts" FROM anon;--> statement-breakpoint
REVOKE ALL ON TABLE "payment_receipts" FROM authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "payment_receipts" FROM service_role;
