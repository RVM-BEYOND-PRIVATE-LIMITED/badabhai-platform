import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { financialYearOf } from "@badabhai/pricing";
import {
  paymentReceipts,
  sellerReceiptConfig,
  type Database,
  type PaymentReceiptRow,
  type SellerReceiptConfigRow,
} from "@badabhai/db";
import { DATABASE } from "../database/database.module";
import {
  FINANCIAL_YEAR_OF_IST,
  FinancialYearMovedError,
  type IssuedNumber,
} from "./invoices.repository";

/** The most receipts `GET /payer/invoices` returns (newest first). */
export const RECEIPT_LIST_LIMIT = 200;

/**
 * Data access for the payment-receipt tables (#3223, migration 0206): the receipt seller row, the
 * gap-free receipt series and the receipts. The ONLY reader and writer of the three tables. Every
 * write that belongs to a money transaction takes the caller's executor (the settle's savepoint).
 */
@Injectable()
export class ReceiptsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The one active receipt seller row, or undefined (the owner has not entered it yet). */
  async activeSeller(db: Database = this.db): Promise<SellerReceiptConfigRow | undefined> {
    const [row] = await db
      .select()
      .from(sellerReceiptConfig)
      .where(eq(sellerReceiptConfig.isActive, true))
      .limit(1);
    return row;
  }

  /**
   * The next receipt number, GAP-FREE, with its issue instant and financial year: the same
   * single-statement rule as `InvoicesRepository.nextNumber` (the database clock read once, the
   * year derived in IST, the row locked, the instant read after the lock, so a later number never
   * carries an earlier date). A rollback of the caller releases the number. A lock wait that
   * straddles 1 April 00:00 IST is retried, up to three times.
   *
   * `fixedAt` (tests only) replaces the clock with one instant.
   */
  async nextNumber(tx: Database, fixedAt?: Date): Promise<IssuedNumber> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await tx.transaction((sp) => this.takeNumber(sp as unknown as Database, fixedAt));
      } catch (err) {
        if (!(err instanceof FinancialYearMovedError) || attempt >= 3) throw err;
      }
    }
  }

  private async takeNumber(tx: Database, fixedAt?: Date): Promise<IssuedNumber> {
    const clock = fixedAt ? sql`${fixedAt.toISOString()}::timestamptz` : sql`clock_timestamp()`;
    const rows = await tx.execute<{
      last_number: number;
      financial_year: string;
      issued_at: Date | string;
    }>(sql`
      WITH t AS (SELECT (${clock}) AT TIME ZONE 'Asia/Kolkata' AS ist)
      INSERT INTO receipt_number_series AS s (financial_year, last_number)
      SELECT ${FINANCIAL_YEAR_OF_IST}, 1 FROM t
      ON CONFLICT (financial_year) DO UPDATE SET last_number = s.last_number + 1
      RETURNING s.last_number, s.financial_year, ${clock} AS issued_at`);
    const row = rows[0];
    if (!row) throw new Error("receipts: the number series did not answer");
    const issuedAt = row.issued_at instanceof Date ? row.issued_at : new Date(row.issued_at);
    if (financialYearOf(issuedAt) !== row.financial_year) throw new FinancialYearMovedError();
    return { serial: Number(row.last_number), financialYear: row.financial_year, issuedAt };
  }

  async findReceiptByOrder(
    db: Database,
    paymentOrderId: string,
  ): Promise<PaymentReceiptRow | undefined> {
    const [row] = await db
      .select()
      .from(paymentReceipts)
      .where(eq(paymentReceipts.paymentOrderId, paymentOrderId))
      .limit(1);
    return row;
  }

  async insertReceipt(
    tx: Database,
    values: typeof paymentReceipts.$inferInsert,
  ): Promise<PaymentReceiptRow> {
    const [row] = await tx.insert(paymentReceipts).values(values).returning();
    if (!row) throw new Error("receipts: the receipt row was not written");
    return row;
  }

  /** The company's receipts, newest first. */
  async listForPayer(payerId: string, limit = RECEIPT_LIST_LIMIT): Promise<PaymentReceiptRow[]> {
    return this.db
      .select()
      .from(paymentReceipts)
      .where(eq(paymentReceipts.payerId, payerId))
      .orderBy(desc(paymentReceipts.issuedAt), desc(paymentReceipts.id))
      .limit(limit);
  }

  /** One receipt, only when it belongs to the wallet (else undefined: the caller's neutral 404). */
  async findReceiptForPayer(
    receiptId: string,
    payerId: string,
  ): Promise<PaymentReceiptRow | undefined> {
    const [row] = await this.db
      .select()
      .from(paymentReceipts)
      .where(and(eq(paymentReceipts.id, receiptId), eq(paymentReceipts.payerId, payerId)))
      .limit(1);
    return row;
  }

  /** The receipt of a payment order (the background PDF render after a settle). */
  async findReceiptForOrder(paymentOrderId: string): Promise<PaymentReceiptRow | undefined> {
    return this.findReceiptByOrder(this.db, paymentOrderId);
  }

  /**
   * Record where a receipt's PDF is stored. Compare-and-set on a null key, so two concurrent first
   * downloads keep the first key (both uploaded the same deterministic object path).
   */
  async markReceiptPdf(receiptId: string, key: string): Promise<void> {
    await this.db
      .update(paymentReceipts)
      .set({ pdfStorageKey: key, pdfRenderedAt: sql`now()` })
      .where(and(eq(paymentReceipts.id, receiptId), isNull(paymentReceipts.pdfStorageKey)));
  }
}
