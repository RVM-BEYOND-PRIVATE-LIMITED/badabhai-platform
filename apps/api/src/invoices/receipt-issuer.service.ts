import { Inject, Injectable, Logger } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import type { Database, PaymentOrder } from "@badabhai/db";
import { formatDocumentNumber } from "@badabhai/pricing";
import type { ReceiptNotIssuedReason } from "@badabhai/types";
import { sqlStateOf } from "../common/db-error";
import { SERVER_CONFIG } from "../config/config.module";
import { EventsService } from "../events/events.service";
import { invoiceDescription } from "./invoice-description";
import type { IssueContext } from "./invoice-issuer.service";
import { InvoicesRepository } from "./invoices.repository";
import { ReceiptsRepository } from "./receipts.repository";
import { isInvoiceTestMode } from "./test-mode";

/** Thrown inside the savepoint: no active receipt seller row to issue under. */
export class ReceiptSellerNotConfiguredError extends Error {
  override readonly name = "ReceiptSellerNotConfiguredError";
}

/** The Razorpay provider name on `payment_orders.provider` (a real order). */
const RAZORPAY = "razorpay";

/**
 * Issues the PAYMENT RECEIPT of a captured real payment charged at 0% GST, INSIDE the settle's
 * transaction (#3223; owner rulings 2026-12-14). While BadaBhai is not GST-registered it cannot
 * issue a GST tax invoice, so a 0% order gets this receipt instead: no GST lines and no GSTIN, its
 * own gap-free series (`RC/<FY>/0001`), the seller by legal name and address only.
 *
 * THE SAME RULES AS {@link InvoiceIssuer}, which hands a 0% order here:
 *  - MONEY TAKEN IS NEVER REFUSED. The write runs in a SAVEPOINT. If anything throws (no seller
 *    row, a missing table, a number too long), only the savepoint rolls back: the credits stay, one
 *    ERROR line is logged (ids and an error class, no PII) and `payment.receipt_not_issued` is
 *    recorded on the settle's transaction.
 *  - TEST MODE (a `rzp_test_` key id): no receipt and no number; `payment.receipt_not_issued` with
 *    reason `test_mode` (a WARN line: nothing needs repairing).
 *  - ONE PER ORDER (`payment_receipts_order_uq`): a replay issues nothing and records nothing.
 *
 * WHAT IT WRITES: the next number of the receipt series with its instant and financial year (the
 * database clock under the series row lock), the active `seller_receipt_config` row as a snapshot,
 * the company's saved billing name and address as a snapshot (the ciphertext copied as is), the
 * order's stamped total, `is_test` from the wallet, and `receipt.issued` on the same savepoint.
 */
@Injectable()
export class ReceiptIssuer {
  private readonly logger = new Logger(ReceiptIssuer.name);

  constructor(
    private readonly receipts: ReceiptsRepository,
    private readonly invoices: InvoicesRepository,
    private readonly events: EventsService,
    @Inject(SERVER_CONFIG) private readonly config: Pick<ServerConfig, "PAYMENTS_PROVIDER_KEY">,
  ) {}

  /**
   * Issue the receipt of `order` (the row the settle just CLAIMED, status `paid`, stamped at 0%)
   * on `tx`, the settle's transaction. Returns the new receipt's id, or null when none was issued.
   * Never throws.
   */
  async issueForSettledOrderWithinTx(
    tx: Database,
    order: PaymentOrder,
    ctx: IssueContext,
  ): Promise<string | null> {
    if (order.provider !== RAZORPAY || order.providerPaymentRef === null) return null;
    if (isInvoiceTestMode(this.config)) {
      this.logger.warn(`test-mode payment: no payment receipt issued order_row=${order.id}`);
      await this.recordNotIssued(tx, order, "test_mode", ctx);
      return null;
    }
    try {
      return await tx.transaction(async (sp) => {
        const savepoint = sp as unknown as Database;
        if (await this.receipts.findReceiptByOrder(savepoint, order.id)) return null; // a replay
        return this.issueWithinTx(savepoint, order, ctx);
      });
    } catch (err) {
      const reason: ReceiptNotIssuedReason =
        err instanceof ReceiptSellerNotConfiguredError ? "seller_not_configured" : "issue_failed";
      this.logger.error(
        `receipt NOT issued; credits granted order_row=${order.id} reason=${reason} ` +
          `error=${errorClass(err)} sqlstate=${sqlStateOf(err) ?? "none"}`,
      );
      await this.recordNotIssued(tx, order, reason, ctx);
      return null;
    }
  }

  /** Write the receipt of `order` on `tx` and record `receipt.issued`. THROWS on any failure. */
  private async issueWithinTx(
    tx: Database,
    order: PaymentOrder,
    ctx: IssueContext,
  ): Promise<string> {
    const seller = await this.receipts.activeSeller(tx);
    if (!seller) throw new ReceiptSellerNotConfiguredError("no active receipt seller row");

    const billing = await this.invoices.billingDetails(order.payerId, tx);
    const taken = await this.receipts.nextNumber(tx);
    const receiptNumber = formatDocumentNumber(
      seller.receiptPrefix,
      taken.financialYear,
      taken.serial,
    );
    const isTest = await this.invoices.isTestPayer(tx, order.payerId);
    // What the buyer paid: the order's stamped total (0% GST, so total = list price).
    const totalPaise = order.totalPaise ?? order.amountInr * 100;

    const row = await this.receipts.insertReceipt(tx, {
      paymentOrderId: order.id,
      payerId: order.payerId,
      receiptNumber,
      financialYear: taken.financialYear,
      issuedAt: taken.issuedAt,
      sellerLegalName: seller.legalName,
      sellerAddress: seller.address,
      buyerLegalNameEnc: billing?.legalNameEnc ?? null,
      buyerAddressEnc: billing?.addressEnc ?? null,
      description: invoiceDescription(order),
      totalPaise,
      isTest,
    });

    await this.events.emit({
      event_name: "receipt.issued",
      actor: { actor_type: "system", actor_id: null },
      subject: { subject_type: "payer", subject_id: order.payerId },
      payload: {
        receipt_id: row.id,
        payment_order_id: order.id,
        payer_id: order.payerId,
        financial_year: taken.financialYear,
        total_paise: row.totalPaise,
        is_test: isTest,
      },
      idempotencyKey: `receipt.issued:order:${order.id}`,
      correlationId: ctx.correlationId,
      ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
      tx,
    });
    return row.id;
  }

  /**
   * `payment.receipt_not_issued`, on the settle's transaction, in a savepoint of its own: if even
   * this cannot be written, it is logged and the settle still commits its credits.
   */
  private async recordNotIssued(
    tx: Database,
    order: PaymentOrder,
    reason: ReceiptNotIssuedReason,
    ctx: IssueContext,
  ): Promise<void> {
    try {
      await tx.transaction(async (sp) => {
        await this.events.emit({
          event_name: "payment.receipt_not_issued",
          actor: { actor_type: "system", actor_id: null },
          subject: { subject_type: "payer", subject_id: order.payerId },
          payload: { payment_order_id: order.id, payer_id: order.payerId, reason },
          idempotencyKey: `payment.receipt_not_issued:order:${order.id}`,
          correlationId: ctx.correlationId,
          ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
          tx: sp as unknown as Database,
        });
      });
    } catch (err) {
      this.logger.error(
        `payment.receipt_not_issued could not be recorded order_row=${order.id} error=${errorClass(err)}`,
      );
    }
  }
}

function errorClass(err: unknown): string {
  return err instanceof Error ? err.name : "UnknownError";
}
