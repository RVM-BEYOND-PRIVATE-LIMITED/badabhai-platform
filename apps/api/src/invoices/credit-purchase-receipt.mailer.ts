import { Injectable, Logger } from "@nestjs/common";
import type { PaymentOrder } from "@badabhai/db";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { EmailNotificationService } from "../notifications/email-notification.service";
import { PayersRepository } from "../payers/payers.repository";
import { isReceiptOrder } from "../pricing/seller-gst";

/** What one receipt says. Every field comes from the settled order row (and the settle's grant). */
export interface CreditPurchaseReceipt {
  /** The credits the pack added (the order's stamped grant). */
  readonly credits: number;
  /** Expired credits that came back with this pack (#2750 item 9); 0 when none. */
  readonly creditsReturned: number;
  /** What the buyer paid, in paise (the order's `total_paise`), GST included when any was charged. */
  readonly totalPaise: number;
  /**
   * #3223 — false for an order sold at 0% GST while BadaBhai was not GST-registered: no GST was
   * charged, and its document is a payment receipt, not a GST invoice.
   */
  readonly gstCharged: boolean;
  /** The provider's order id: the reference the company quotes to support. Opaque. */
  readonly orderRef: string;
}

/**
 * The receipt email. Pure: no I/O. It says the credits were added, what was paid and where the
 * GST invoice is. It carries NO link of any kind (no payment link, no sign-in link): the website
 * is named in words, so a copy of this mail can never be turned into a page that takes money.
 */
export function composeCreditPurchaseReceipt(r: CreditPurchaseReceipt): {
  subject: string;
  lines: string[];
} {
  const credits = `${r.credits} ${r.credits === 1 ? "credit" : "credits"}`;
  return {
    subject: "Your BadaBhai credits have been added",
    lines: [
      "Thank you. We received your payment and added the credits to your company account.",
      `Credits added: ${credits}.`,
      r.creditsReturned > 0 ? `Expired credits returned with this pack: ${r.creditsReturned}.` : "",
      r.gstCharged
        ? `Amount paid: ${formatInr(r.totalPaise)} (GST included).`
        : `Amount paid: ${formatInr(r.totalPaise)}.`,
      `Order reference: ${r.orderRef}.`,
      r.gstCharged
        ? "Your GST invoice is on the Credits page when you sign in to your BadaBhai company account on the website."
        : "Your payment receipt is on the Credits page when you sign in to your BadaBhai company account on the website.",
    ],
  };
}

/** ₹ with paise, Indian digit grouping: 118000 → "₹1,180.00". */
export function formatInr(paise: number): string {
  const rupees = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(paise / 100);
  return `₹${rupees}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * #3170 (P-17) — the receipt a company gets when a credit-pack payment is settled.
 *
 * WHEN: only from `UnlockService.settleAndEmit`, and only for the call that GRANTED the order. The
 * settle's claim lets exactly one channel (the webhook or the browser verify) grant an order, so
 * the receipt goes once per order. A Managed Hiring order never reaches here: it has its own
 * "started" email.
 *
 * TO WHOM: the company account owner — the payer the order's wallet belongs to (the org's anchor
 * login under org tenancy, else the buyer). A login with no email on file gets no receipt (its
 * credits and invoice still show on the website). The address is decrypted here, at the boundary,
 * and never logged. It lives with the invoices (billing mail to the buyer about their own payment),
 * not on the unlock path: it reads no worker data at all.
 *
 * BEST-EFFORT BY CONTRACT: the money has settled and committed when this runs, and the caller does
 * not await it. A failure (no row, the mail service down, a rejected address) is logged with the
 * opaque order id and the error class only, and swallowed, so it can never fail or undo a grant.
 * Delivery follows the platform's email settings (`EMAIL_PROVIDER` and its credentials), like every
 * other email.
 */
@Injectable()
export class CreditPurchaseReceiptMailer {
  private readonly logger = new Logger(CreditPurchaseReceiptMailer.name);

  constructor(
    private readonly payers: PayersRepository,
    private readonly pii: PiiCryptoService,
    private readonly email: EmailNotificationService,
  ) {}

  /** Never throws. `order` is the settled row; `creditsReturned` the settle's returned credits. */
  async sendForSettledOrder(order: PaymentOrder, creditsReturned: number): Promise<void> {
    try {
      if (order.productKind !== "credit_pack") return;
      const row = await this.payers.findById(order.payerId);
      if (!row || row.emailEnc === null) {
        this.logger.log(
          `credit receipt skipped order=${order.id} reason=${row ? "no_email" : "no_row"}`,
        );
        return;
      }
      const to = this.pii.decrypt(row.emailEnc);
      const { subject, lines } = composeCreditPurchaseReceipt({
        credits: order.creditsGranted,
        creditsReturned,
        // `total_paise` is stamped on every order since #2749 PR 3; an older row has only the
        // whole-rupee amount.
        totalPaise: order.totalPaise ?? order.amountInr * 100,
        gstCharged: !isReceiptOrder(order),
        orderRef: order.providerOrderId,
      });
      const body = lines.filter((l) => l.length > 0);
      await this.email.send({
        to,
        subject,
        text: body.join("\n\n"),
        html: body.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
        principal: "payer",
        purpose: "credit_purchase_receipt",
      });
    } catch (err) {
      this.logger.error(
        `credit receipt failed order=${order.id} reason=${err instanceof Error ? err.name : "unknown"}`,
      );
    }
  }
}
