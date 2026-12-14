import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { paymentOrders } from "./payer";

/**
 * #3223 — selling before GST registration (migration 0206). Three new tables, nothing else
 * touched. Owner rulings 2026-12-14: while BadaBhai is not GST-registered (`SELLER_GST_MODE =
 * unregistered`) a pack costs its list price with nothing added, and each payment gets a PAYMENT
 * RECEIPT (no GST lines, no GSTIN) numbered in its own gap-free series `RC/<FY>/0001`, separate
 * from the GST invoice series. The receipt names the seller by legal name and address only.
 *
 * NO VALUE IN CODE. The seller's name and address are typed into `seller_receipt_config` by the
 * owner (this repository is public).
 *
 * RLS forced and every role revoked on all three (the migration's hand-written tail): only the
 * service role's backend reads them.
 */

// ---------------------------------------------------------------------------
// seller_receipt_config — the seller named on a payment receipt, entered by hand.
//
// ONE ACTIVE ROW (`seller_receipt_config_one_active_uq`). Plain text: printed on every receipt,
// never logged or emitted. A change is a NEW row (the old one set inactive): every receipt
// snapshots the row it was issued under. The prefix is at most three characters, like the invoice
// prefixes, so `RC/2026-27/0001` fits in 16 characters.
// ---------------------------------------------------------------------------
export const sellerReceiptConfig = pgTable(
  "seller_receipt_config",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    legalName: text("legal_name").notNull(),
    address: text("address").notNull(),
    receiptPrefix: text("receipt_prefix").notNull().default("RC"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("seller_receipt_config_one_active_uq")
      .on(t.isActive)
      .where(sql`${t.isActive}`),
    check("seller_receipt_config_prefix_chk", sql`${t.receiptPrefix} ~ '^[A-Z][A-Z0-9]{0,2}$'`),
    check(
      "seller_receipt_config_text_chk",
      sql`length(btrim(${t.legalName})) > 0 AND length(btrim(${t.address})) > 0`,
    ),
  ],
).enableRLS(); // RLS tracked in the model; FORCE + four REVOKEs carried by the migration's tail
export type SellerReceiptConfigRow = typeof sellerReceiptConfig.$inferSelect;

// ---------------------------------------------------------------------------
// receipt_number_series — one gap-free counter per financial year (IST, from 1 April).
//
// The same pattern as `invoice_number_series`: `INSERT … ON CONFLICT DO UPDATE SET last_number =
// last_number + 1 RETURNING` inside the transaction that writes the receipt, so a rollback
// releases the number and the series never has a gap. Its own table, so the GST invoice series is
// untouched and starts at 0001 on registration day.
// ---------------------------------------------------------------------------
export const receiptNumberSeries = pgTable(
  "receipt_number_series",
  {
    financialYear: text("financial_year").notNull(),
    lastNumber: integer("last_number").notNull().default(0),
  },
  (t) => [
    primaryKey({ name: "receipt_number_series_pk", columns: [t.financialYear] }),
    check("receipt_number_series_fy_chk", sql`${t.financialYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
    check("receipt_number_series_last_chk", sql`${t.lastNumber} >= 0`),
  ],
).enableRLS();

// ---------------------------------------------------------------------------
// payment_receipts — ONE per captured real payment order charged at 0% GST
// (`payment_receipts_order_uq`), written in the settle's transaction (in a savepoint: a failure
// here never refuses the money).
//
// The seller is a SNAPSHOT of the active `seller_receipt_config` row and the buyer a snapshot of
// the company's saved billing details (the ciphertext copied as is). The amount is the order's
// stamped total. `description` names the product, never a person. `is_test` copies
// `payers.is_test_account` of the wallet at settle time.
// ---------------------------------------------------------------------------
export const paymentReceipts = pgTable(
  "payment_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    paymentOrderId: uuid("payment_order_id")
      .notNull()
      .references(() => paymentOrders.id),
    // The wallet (tenant key) the order was stamped with. No FK, like the wallet.
    payerId: uuid("payer_id").notNull(),
    receiptNumber: text("receipt_number").notNull(),
    financialYear: text("financial_year").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    sellerLegalName: text("seller_legal_name").notNull(),
    sellerAddress: text("seller_address").notNull(),
    buyerLegalNameEnc: text("buyer_legal_name_enc"),
    buyerAddressEnc: text("buyer_address_enc"),
    description: text("description").notNull(),
    totalPaise: integer("total_paise").notNull(),
    isTest: boolean("is_test").notNull().default(false),
    // `receipts/<financial year>/<id>.pdf` in INVOICES_BUCKET once rendered; null until then.
    pdfStorageKey: text("pdf_storage_key"),
    pdfRenderedAt: timestamp("pdf_rendered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("payment_receipts_order_uq").on(t.paymentOrderId),
    uniqueIndex("payment_receipts_number_uq").on(t.receiptNumber),
    // The company's list, newest first.
    index("payment_receipts_payer_idx").on(t.payerId, t.issuedAt.desc()),
    check("payment_receipts_total_chk", sql`${t.totalPaise} > 0`),
    check(
      "payment_receipts_number_chk",
      sql`char_length(${t.receiptNumber}) <= 16 AND ${t.financialYear} ~ '^[0-9]{4}-[0-9]{2}$'`,
    ),
    check(
      "payment_receipts_pdf_chk",
      sql`(${t.pdfStorageKey} IS NULL) = (${t.pdfRenderedAt} IS NULL)`,
    ),
  ],
).enableRLS();
export type PaymentReceiptRow = typeof paymentReceipts.$inferSelect;
