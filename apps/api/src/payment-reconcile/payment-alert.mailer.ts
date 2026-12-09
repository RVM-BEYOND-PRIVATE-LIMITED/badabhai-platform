import { Inject, Injectable, Logger } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import { EmailNotificationService } from "../notifications/email-notification.service";

/** At most this many ids per kind go into the daily reconciliation email (the counts are whole). */
export const PAYMENT_ALERT_IDS_PER_KIND = 20;

/** An order a capture of the wrong amount just HELD (nothing granted). Ids and integers only. */
export interface HeldOrderAlert {
  readonly kind: "held";
  /** Our `payment_orders.id`. */
  readonly orderId: string;
  /** The company (wallet) the order was stamped with. */
  readonly payerId: string;
  /** Razorpay's `order_*` id. */
  readonly providerOrderId: string;
  /** Razorpay's `pay_*` id the hold stamped, or null. */
  readonly paymentId: string | null;
  readonly expectedPaise: number;
  /** What the capture reported; null when it carried no amount. */
  readonly capturedPaise: number | null;
  /** The closed hold reason (`amount_mismatch`, `amount_missing`, `currency_mismatch`). */
  readonly reason: string;
}

/** One reconciliation finding, as the daily email lists it. */
export interface ReconcileAlertFinding {
  readonly kind:
    | "captured_not_paid"
    | "paid_not_captured"
    | "amount_mismatch"
    | "captured_unknown_order";
  readonly orderId: string | null;
  /** The company the order belongs to, when we hold the order. */
  readonly payerId: string | null;
  readonly providerOrderId: string | null;
  readonly paymentId: string | null;
  readonly reason: string;
}

/** The nightly reconciliation's daily alert. */
export interface ReconcileAlert {
  readonly kind: "reconcile";
  /** The UTC day the alert was raised for (YYYY-MM-DD), as its idempotency key names it. */
  readonly day: string;
  readonly paymentsChecked: number;
  readonly ordersChecked: number;
  readonly findings: readonly ReconcileAlertFinding[];
}

export type PaymentAlert = HeldOrderAlert | ReconcileAlert;

/** ₹ with paise, Indian digit grouping: 117900 → "₹1,179.00". */
function inr(paise: number): string {
  return `₹${new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(paise / 100)}`;
}

const SETTLE_HOW =
  "In the admin console, open the company (by its id) and its Payments tab, and press Settle on the order with the Razorpay payment id. Settle checks Razorpay's own record first and adds the credits only when the full amount was captured on that order.";

/** What each reconciliation kind means and what a person does about it. */
const RECONCILE_KINDS: ReadonlyArray<{
  kind: ReconcileAlertFinding["kind"];
  title: string;
  todo: string;
}> = [
  {
    kind: "captured_not_paid",
    title: "Paid on Razorpay, but no credits here",
    todo: `${SETTLE_HOW} If the order is already paid by another payment, this payment is a duplicate: refund it in the Razorpay dashboard (no credits or invoice were issued for it).`,
  },
  {
    kind: "paid_not_captured",
    title: "Credits given, but Razorpay shows no captured payment",
    todo: "Check the payment in the Razorpay dashboard before changing anything.",
  },
  {
    kind: "amount_mismatch",
    title: "Paid order whose captured amount differs from the order",
    todo: "Check the payment in the Razorpay dashboard.",
  },
  {
    kind: "captured_unknown_order",
    title: "Captured payment on a Razorpay order we hold no record of",
    todo: "Check it in the Razorpay dashboard. If it is ours and nothing was delivered, refund it there.",
  },
];

function findingLine(f: ReconcileAlertFinding): string {
  return `- order ${f.orderId ?? "-"} · company ${f.payerId ?? "-"} · Razorpay order ${
    f.providerOrderId ?? "-"
  } · payment ${f.paymentId ?? "-"} · ${f.reason}`;
}

/**
 * The alert's subject and lines. PURE: no I/O. Ids, amounts and closed reasons only: no buyer
 * name, phone, email or address, and no link of any kind.
 */
export function composePaymentAlert(alert: PaymentAlert): { subject: string; lines: string[] } {
  if (alert.kind === "held") {
    const reported = alert.capturedPaise === null ? "no amount" : inr(alert.capturedPaise);
    return {
      subject: `BadaBhai payment held for a check: order ${alert.orderId}`,
      lines: [
        "A company paid, but the payment Razorpay reported did not match the order, so no credits were added. The order is held until a person checks it.",
        `Order: ${alert.orderId}`,
        `Company: ${alert.payerId}`,
        `Razorpay order: ${alert.providerOrderId}`,
        `Razorpay payment: ${alert.paymentId ?? "not named"}`,
        `Expected ${inr(alert.expectedPaise)}; reported ${reported} (${alert.reason}).`,
        `What to do: ${SETTLE_HOW} If Razorpay's record shows a different amount, refund the payment in the Razorpay dashboard: no credits or invoice were issued for it.`,
      ],
    };
  }
  const total = alert.findings.length;
  const lines: string[] = [
    `The nightly payment check (${alert.day}) found ${total} ${
      total === 1 ? "problem" : "problems"
    } between Razorpay and our orders (payments checked: ${alert.paymentsChecked}, paid orders checked: ${alert.ordersChecked}). Nothing was changed.`,
  ];
  for (const k of RECONCILE_KINDS) {
    const all = alert.findings.filter((f) => f.kind === k.kind);
    if (all.length === 0) continue;
    const shown = all.slice(0, PAYMENT_ALERT_IDS_PER_KIND);
    lines.push(`${k.title}: ${all.length}`);
    lines.push(...shown.map(findingLine));
    if (all.length > shown.length)
      lines.push(`- and ${all.length - shown.length} more (see the API log)`);
    lines.push(`What to do: ${k.todo}`);
  }
  return {
    subject: `BadaBhai payment check: ${total} ${total === 1 ? "problem" : "problems"} (${alert.day})`,
    lines,
  };
}

/** The recipients: comma-separated, trimmed, an entry without `@` skipped. */
export function paymentAlertRecipients(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.includes("@"));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Play launch PL-K21 (P-44) — THE PAYMENT ALERT TO A PERSON, by email to `PAYMENT_ALERT_EMAIL_TO`.
 *
 * Two senders: `UnlockService.settleAndEmit` after a capture of the wrong amount HELD an order
 * (the hold's compare-and-set hands the row to exactly one caller, so once per order), and the
 * nightly `RazorpayReconcileService` when it WROTE the day's `payment.reconciliation_failed` (once
 * per day). Both call it after their own change committed and never await a failure: it NEVER
 * THROWS, so a mail problem can never fail, slow down or undo a settle, a hold or the run. An empty
 * list sends nothing (the default): the events and the admin dashboard's breach counter carry the
 * signal as before. Recipients come from config only, never from `admin_users`.
 */
@Injectable()
export class PaymentAlertMailer {
  private readonly logger = new Logger(PaymentAlertMailer.name);

  constructor(
    private readonly email: EmailNotificationService,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
  ) {}

  /** Never throws. True when at least one address was sent the alert. */
  async send(alert: PaymentAlert): Promise<boolean> {
    try {
      const to = paymentAlertRecipients(this.config.PAYMENT_ALERT_EMAIL_TO);
      if (to.length === 0) return false;
      const { subject, lines } = composePaymentAlert(alert);
      const text = lines.join("\n\n");
      const html = lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("");
      let sent = 0;
      for (const recipient of to) {
        try {
          await this.email.send({
            to: recipient,
            subject,
            text,
            html,
            principal: "admin",
            purpose: "payment_alert",
          });
          sent++;
        } catch (err) {
          this.logger.warn(
            `payment alert email failed (kind=${alert.kind}; the alert stands in the log and the events) reason=${
              err instanceof Error ? err.name : "unknown"
            }`,
          );
        }
      }
      return sent > 0;
    } catch (err) {
      this.logger.error(
        `payment alert could not be composed (kind=${alert.kind}) reason=${
          err instanceof Error ? err.name : "unknown"
        }`,
      );
      return false;
    }
  }
}
