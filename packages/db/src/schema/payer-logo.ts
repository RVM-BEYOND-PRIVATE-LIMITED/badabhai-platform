import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { payers } from "./payer";

/** The image types a company logo may be (#3115). */
export const PAYER_LOGO_CONTENT_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type PayerLogoContentType = (typeof PAYER_LOGO_CONTENT_TYPES)[number];

/** The largest logo stored, in bytes (1 MiB). Checked on the uploaded object, never trusted. */
export const PAYER_LOGO_MAX_BYTES = 1_048_576;

/**
 * The object-key prefix every company logo lives under: `company-logos/{payerId}/{uuid}.{ext}`.
 * The upload mint builds keys from it and company deletion sweeps `company-logos/{payerId}/` from
 * it, so the two can never disagree (the portfolio precedent, #1548).
 */
export const PAYER_LOGO_PREFIX = "company-logos";

// ---------------------------------------------------------------------------
// payer_logos — a company's logo (#3115, phase 2b of the switch-over, ADR-0071 tracking #3130).
//
// Data both apps need lives on BadaBhai (owner, 3 Dec 2026): the logo is stored ONCE, here, in the
// PRIVATE `COMPANY_LOGOS_BUCKET`, and every reader gets a short-lived signed link (the company's own
// page, the admin company page, the Campus job feed). Campus never reads the bucket.
//
// ONE ROW PER COMPANY ACCOUNT, keyed like the company profile (`employer_profiles` /
// `agency_profiles`, by payer id). A new logo replaces the row; the old object is deleted after
// the row commits. No row = no logo. Deleting the payer cascades the row; the account deletion
// sweeps the objects under `company-logos/{payerId}/`.
//
// PII: none. A storage key (server-minted), a closed content type and a size.
// ---------------------------------------------------------------------------
export const payerLogos = pgTable(
  "payer_logos",
  {
    payerId: uuid("payer_id")
      .primaryKey()
      .references(() => payers.id, { onDelete: "cascade" }),
    storageKey: text("storage_key").notNull(),
    contentType: text("content_type").$type<PayerLogoContentType>().notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "payer_logos_content_type_chk",
      sql`${t.contentType} IN ('image/png', 'image/jpeg', 'image/webp')`,
    ),
    check("payer_logos_size_chk", sql`${t.sizeBytes} BETWEEN 1 AND 1048576`),
    // The key is the server's own shape: under the payer's folder, never another company's.
    check(
      "payer_logos_key_chk",
      sql`${t.storageKey} LIKE 'company-logos/' || ${t.payerId}::text || '/%'`,
    ),
  ],
).enableRLS(); // FORCE + REVOKE are hand-written in migration 0202 (the 0199 precedent).

export type PayerLogo = typeof payerLogos.$inferSelect;
export type NewPayerLogo = typeof payerLogos.$inferInsert;
