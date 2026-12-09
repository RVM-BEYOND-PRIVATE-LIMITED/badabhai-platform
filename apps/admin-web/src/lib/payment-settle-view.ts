/**
 * Play launch PL-K21 (P-44) — the Settle action's client-safe half (#3171).
 *
 * `POST /admin/payment-orders/:id/settle` settles an order whose Razorpay payment was captured but
 * never reached us (the webhook and the verify both missed it), or one that went on hold. This
 * module holds what the browser and the tab need without the server-only fetch: which history row
 * offers which money action, the payment id rule (the API's own `SettlePaymentOrderSchema`), and
 * the operator copy for each outcome and each refusal. No raw server code or text is ever shown.
 */

/** The order statuses a settle can act on (the API's capturable set, plus a held order). */
export const SETTLEABLE_ORDER_STATUSES = ["created", "failed", "held"] as const;

/** A Razorpay payment id, exactly as the API accepts it: `pay_` and 6–40 letters or digits. */
export const RAZORPAY_PAYMENT_ID = /^pay_[A-Za-z0-9]{6,40}$/;

const PAYMENT_ORDER_ROW = "payment_order:";

/**
 * The order's own id from a payment-history row id. The history API ids every row
 * `<type>:<row id>` (unique across its union); the order routes take the bare row id.
 */
export function paymentOrderIdOf(historyRowId: string): string | null {
  if (!historyRowId.startsWith(PAYMENT_ORDER_ROW)) return null;
  const id = historyRowId.slice(PAYMENT_ORDER_ROW.length);
  return id === "" ? null : id;
}

export type PaymentOrderAction = "settle" | "refund";

/**
 * Which money action a payment-history row offers: Settle on a real order that is not paid,
 * Refund on a real paid one, nothing on anything else (a simulated row moves no money).
 */
export function paymentOrderActionFor(item: {
  type: string;
  status: string;
  simulated: boolean;
}): PaymentOrderAction | null {
  if (item.type !== "payment_order" || item.simulated) return null;
  if (item.status === "paid") return "refund";
  return (SETTLEABLE_ORDER_STATUSES as readonly string[]).includes(item.status) ? "settle" : null;
}

/** "₹1,179" or "₹1,178.50": exact, because a settle refusal is about a few paise. */
export function formatPaiseExact(paise: number): string {
  const whole = paise % 100 === 0;
  return `₹${(paise / 100).toLocaleString("en-IN", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** What a settle call did, as the API answers it (the fields the copy reads). */
export interface SettleOutcomeView {
  outcome: "settled" | "already_paid" | "duplicate_payment";
  credits_granted: number;
  released_hold: boolean;
  paid_by_payment_id: string | null;
}

/** The operator line for a settle that answered 200. */
export function settleOutcomeCopy(view: SettleOutcomeView): string {
  switch (view.outcome) {
    case "settled": {
      const hold = view.released_hold ? "It was taken off hold first. " : "";
      const credits =
        view.credits_granted > 0
          ? `${view.credits_granted} credits were added to the company.`
          : "The order is now paid.";
      return `Settled. ${hold}${credits}`;
    }
    case "already_paid":
      return "This order was already paid on this payment. Nothing changed.";
    case "duplicate_payment":
      return `This order is already paid on ${view.paid_by_payment_id ?? "another payment"}, so this payment is a duplicate. Nothing changed. Refund the duplicate in the Razorpay dashboard.`;
  }
}

/**
 * The operator line for a settle refusal, from the API's `error` body. `null` for a code this
 * screen does not know, so the caller falls back to the shared admin copy.
 */
export function settleRefusalCopy(body: Record<string, unknown> | undefined): string | null {
  switch (body?.code) {
    case "PAYMENT_NOT_FOR_ORDER":
      return "That payment is on a different Razorpay order. Nothing was added. Check the payment id.";
    case "PAYMENT_NOT_CAPTURED":
      return "Razorpay does not show that payment as captured. Nothing was added. Check it in the Razorpay dashboard.";
    case "AMOUNT_DIFFERS": {
      const expected = typeof body.expected_paise === "number" ? body.expected_paise : null;
      const captured = typeof body.captured_paise === "number" ? body.captured_paise : null;
      const amounts =
        expected !== null && captured !== null
          ? `Razorpay captured ${formatPaiseExact(captured)}, but this order is ${formatPaiseExact(expected)}.`
          : "Razorpay's amount or currency does not match this order.";
      return `${amounts} Nothing was added. Refund the payment in the Razorpay dashboard: no credits or invoice were issued for it.`;
    }
    case "ORDER_HELD":
      return "The order went on hold again while it was being settled. Nothing was added. Try again.";
    case "REAL_PAYMENTS_OFF":
      return "Real payments are off on this deployment, so there is nothing to settle.";
    case "PROVIDER_UNAVAILABLE":
      return "Razorpay could not be read just now, so nothing was settled. Try again in a minute.";
    default:
      return null;
  }
}
