import { ConflictException } from "@nestjs/common";
import type { PaymentOrder } from "@badabhai/db";
import { captureMismatch, expectedOrderPaise, type CapturedAmount } from "./capture-amount";
import {
  RAZORPAY_CAPTURED_STATUS,
  capturedStatusLabel,
  type FetchedPayment,
} from "./razorpay.client";

/**
 * Play launch PL-K21 (P-44) — THE ADMIN "SETTLE THIS ORDER" ACTION's pure half.
 *
 * `POST /admin/payment-orders/:id/settle` names one of our real orders and one Razorpay payment.
 * Razorpay's OWN record of that payment (read back by id) decides; the admin's word never does.
 * It settles only when the payment is on that order, captured, and for the order's whole total in
 * rupees ({@link checkPaymentForSettle}); then the order goes through the ONE settle path the
 * webhook and the verify use (`UnlockService.settleAndEmit`), so the credits, the invoice, the
 * events and the receipt are exactly a normal settle's.
 */

/** Why a settle was refused. Closed codes: the admin console maps each to its line. */
export type AdminSettleRefusal =
  | "payment_not_for_order"
  | "payment_not_captured"
  | "amount_differs"
  | "order_held";

/** What a settle call did. */
export type AdminSettleOutcome =
  /** This call settled the order: the credits (or the Managed Hiring order) were granted now. */
  | "settled"
  /** The order was already paid on this payment: nothing changed. */
  | "already_paid"
  /** The order is paid on ANOTHER payment: this one is a duplicate (refund it in Razorpay). */
  | "duplicate_payment";

/** `POST /admin/payment-orders/:id/settle`'s 200. Ids, codes and integers only. */
export interface AdminSettleView {
  readonly payment_order_id: string;
  readonly payer_id: string;
  readonly outcome: AdminSettleOutcome;
  /** The order's status after the call. */
  readonly order_status: PaymentOrder["status"];
  /** The payment the admin named. */
  readonly payment_id: string;
  /** The payment the order is paid on (null if it is not paid). */
  readonly paid_by_payment_id: string | null;
  /** Credits this call added (0 for no change, and for a non-pack order). */
  readonly credits_granted: number;
  /** True when this call took the order off hold before settling it. */
  readonly released_hold: boolean;
}

export type SettleCheck =
  | { readonly ok: true; readonly captured: CapturedAmount }
  | {
      readonly ok: false;
      readonly refusal: Exclude<AdminSettleRefusal, "order_held">;
      /** Razorpay's status label (payment_not_captured). */
      readonly status?: string;
      readonly expectedPaise?: number;
      readonly capturedPaise?: number | null;
    };

/**
 * May `payment` settle `order`? PURE. On the order, captured, and the order's whole total in INR
 * (the same {@link captureMismatch} rule the webhook and the verify apply).
 */
export function checkPaymentForSettle(
  order: Pick<PaymentOrder, "providerOrderId" | "totalPaise" | "amountInr">,
  payment: Pick<FetchedPayment, "orderId" | "status" | "amountPaise" | "currency">,
): SettleCheck {
  if (payment.orderId !== order.providerOrderId) {
    return { ok: false, refusal: "payment_not_for_order" };
  }
  if (payment.status !== RAZORPAY_CAPTURED_STATUS) {
    return {
      ok: false,
      refusal: "payment_not_captured",
      status: capturedStatusLabel(payment.status),
    };
  }
  const captured: CapturedAmount = { amountPaise: payment.amountPaise, currency: payment.currency };
  const mismatch = captureMismatch(order, captured);
  if (mismatch) {
    return {
      ok: false,
      refusal: "amount_differs",
      expectedPaise: expectedOrderPaise(order),
      capturedPaise: mismatch.capturedPaise,
    };
  }
  return { ok: true, captured };
}

const REFUSAL_MESSAGE: Record<AdminSettleRefusal, string> = {
  payment_not_for_order:
    "That Razorpay payment is for another order. Check the payment id. Nothing was settled.",
  payment_not_captured: "Razorpay does not show that payment as captured. Nothing was settled.",
  amount_differs:
    "Razorpay captured a different amount from the order's total. Nothing was settled: refund the payment in the Razorpay dashboard.",
  order_held:
    "The order was held again while it was being settled. Nothing was settled; try again.",
};

/** A refusal's `code`, in the admin console's error vocabulary (the refunds' UPPER_SNAKE). */
export function adminSettleRefusalCode(refusal: AdminSettleRefusal): string {
  return refusal.toUpperCase();
}

/**
 * The 409 for a refusal: `{ code, message }` plus the closed facts, the shape the refund routes
 * use (`ALREADY_REFUNDED`, …), so the admin console reads both alike.
 */
export function adminSettleRefused(
  refusal: AdminSettleRefusal,
  facts: { status?: string; expectedPaise?: number; capturedPaise?: number | null } = {},
): ConflictException {
  return new ConflictException({
    code: adminSettleRefusalCode(refusal),
    message: REFUSAL_MESSAGE[refusal],
    ...(facts.status !== undefined ? { payment_status: facts.status } : {}),
    ...(facts.expectedPaise !== undefined ? { expected_paise: facts.expectedPaise } : {}),
    ...(facts.capturedPaise !== undefined ? { captured_paise: facts.capturedPaise } : {}),
  });
}

/** The view for an order that was already paid when the admin asked (nothing changed). */
export function alreadyPaidView(
  order: Pick<PaymentOrder, "id" | "payerId" | "status" | "providerPaymentRef">,
  paymentId: string,
  releasedHold: boolean,
): AdminSettleView {
  return {
    payment_order_id: order.id,
    payer_id: order.payerId,
    outcome: order.providerPaymentRef === paymentId ? "already_paid" : "duplicate_payment",
    order_status: order.status,
    payment_id: paymentId,
    paid_by_payment_id: order.providerPaymentRef,
    credits_granted: 0,
    released_hold: releasedHold,
  };
}
