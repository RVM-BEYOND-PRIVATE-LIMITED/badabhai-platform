import { CHECKOUT_NO_WINDOW, CHECKOUT_PAID_LEAD } from "../../../lib/checkout-messages";
import { verifyPaymentAction } from "./actions";
import { loadCheckoutScript, openCheckout } from "./razorpay-checkout";
import { rethrowNavigation } from "../../../lib/navigation-signal";

/**
 * Razorpay for a purchase made away from the Credits page — the Starter pack while posting a job,
 * and Managed Hiring on a job (Play launch PL-K20, P-03). Both opened checkout without loading
 * checkout.js first, so the window did not open unless the Credits page had loaded it earlier in
 * the visit, and neither said what happened.
 *
 * `paid` only after the server confirmed the payment. Anything else that happened after the window
 * opened is `checking`: a UPI approval can land after the window closed, so nothing here says the
 * company was not charged.
 */
export type CheckoutOutcome = "paid" | "no_window" | "checking";

export interface ServerOrder {
  readonly orderId: string;
  /** The public `rzp_*` key id, from the order response. */
  readonly keyId: string;
  /** Paise, from the server's order. */
  readonly amount: number;
  readonly currency: string;
}

export async function payInCheckout(
  order: ServerOrder,
  description: string,
): Promise<CheckoutOutcome> {
  if (!(await loadCheckoutScript())) return "no_window";
  try {
    const paid = await openCheckout({
      orderId: order.orderId,
      keyId: order.keyId,
      amount: order.amount,
      currency: order.currency,
      name: "BadaBhai",
      description,
    });
    if (paid.outcome !== "success") return "checking";
    const verified = await verifyPaymentAction({
      orderId: paid.orderId,
      paymentId: paid.paymentId,
      signature: paid.signature,
    });
    return verified.ok ? "paid" : "checking";
  } catch (err) {
    rethrowNavigation(err);
    return "checking";
  }
}

/** What to tell the company after {@link payInCheckout}: `lines` say what was bought and where it shows. */
export function checkoutOutcomeLine(
  outcome: CheckoutOutcome,
  lines: { readonly paid: string; readonly checking: string },
): { tone: "success" | "neutral" | "danger"; title: string; message: string } {
  switch (outcome) {
    case "paid":
      return { tone: "success", title: CHECKOUT_PAID_LEAD.trim(), message: lines.paid };
    case "no_window":
      return { tone: "danger", title: "Payment not started", message: CHECKOUT_NO_WINDOW };
    case "checking":
      return { tone: "neutral", title: "Checking your payment", message: lines.checking };
  }
}
