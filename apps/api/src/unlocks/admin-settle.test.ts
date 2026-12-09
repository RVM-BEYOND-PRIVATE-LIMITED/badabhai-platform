import { describe, expect, it } from "vitest";
import { ConflictException } from "@nestjs/common";
import { adminSettleRefused, alreadyPaidView, checkPaymentForSettle } from "./admin-settle";

/** Play launch PL-K21 (P-44) — the admin settle's pure checks: Razorpay's record decides. */

const ORDER = { providerOrderId: "order_A", totalPaise: 236000, amountInr: 2360 };
const PAYMENT = { orderId: "order_A", status: "captured", amountPaise: 236000, currency: "INR" };

describe("checkPaymentForSettle", () => {
  it("passes a captured payment on the order for its whole total in INR", () => {
    expect(checkPaymentForSettle(ORDER, PAYMENT)).toEqual({
      ok: true,
      captured: { amountPaise: 236000, currency: "INR" },
    });
  });

  it("a pre-0176 order (no paise columns) expects amount_inr × 100", () => {
    const old = { providerOrderId: "order_A", totalPaise: null, amountInr: 2000 };
    expect(checkPaymentForSettle(old, { ...PAYMENT, amountPaise: 200000 }).ok).toBe(true);
    expect(checkPaymentForSettle(old, PAYMENT)).toMatchObject({
      ok: false,
      refusal: "amount_differs",
      expectedPaise: 200000,
      capturedPaise: 236000,
    });
  });

  it("refuses a payment on another order, or none", () => {
    expect(checkPaymentForSettle(ORDER, { ...PAYMENT, orderId: "order_B" })).toEqual({
      ok: false,
      refusal: "payment_not_for_order",
    });
    expect(checkPaymentForSettle(ORDER, { ...PAYMENT, orderId: null })).toMatchObject({
      refusal: "payment_not_for_order",
    });
  });

  it("refuses a payment that is not captured, naming Razorpay's status (an unknown word reads other)", () => {
    for (const status of ["authorized", "refunded", "failed", "created"]) {
      expect(checkPaymentForSettle(ORDER, { ...PAYMENT, status })).toEqual({
        ok: false,
        refusal: "payment_not_captured",
        status,
      });
    }
    expect(checkPaymentForSettle(ORDER, { ...PAYMENT, status: "<b>x</b>" })).toMatchObject({
      status: "other",
    });
  });

  it("refuses another currency, and any other amount, more or less", () => {
    expect(checkPaymentForSettle(ORDER, { ...PAYMENT, currency: "USD" })).toMatchObject({
      refusal: "amount_differs",
    });
    for (const amountPaise of [235999, 236001, 0]) {
      expect(
        checkPaymentForSettle(ORDER, { ...PAYMENT, amountPaise }),
        String(amountPaise),
      ).toMatchObject({
        refusal: "amount_differs",
        capturedPaise: amountPaise,
      });
    }
  });
});

describe("adminSettleRefused", () => {
  it("is a 409 with the closed reason, a plain line and only the facts given", () => {
    const err = adminSettleRefused("amount_differs", { expectedPaise: 236000, capturedPaise: 1 });
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toEqual({
      message:
        "Razorpay captured a different amount from the order's total. Nothing was settled: refund the payment in the Razorpay dashboard.",
      code: "AMOUNT_DIFFERS",
      expected_paise: 236000,
      captured_paise: 1,
    });
    expect(adminSettleRefused("order_held").getResponse()).toEqual({
      message:
        "The order was held again while it was being settled. Nothing was settled; try again.",
      code: "ORDER_HELD",
    });
  });
});

describe("alreadyPaidView", () => {
  const paid = {
    id: "row-1",
    payerId: "company-1",
    status: "paid" as const,
    providerPaymentRef: "pay_A",
  };

  it("the same payment is already_paid; another is a duplicate; nothing granted either way", () => {
    expect(alreadyPaidView(paid, "pay_A", false)).toEqual({
      payment_order_id: "row-1",
      payer_id: "company-1",
      outcome: "already_paid",
      order_status: "paid",
      payment_id: "pay_A",
      paid_by_payment_id: "pay_A",
      credits_granted: 0,
      released_hold: false,
    });
    expect(alreadyPaidView(paid, "pay_B", true)).toMatchObject({
      outcome: "duplicate_payment",
      payment_id: "pay_B",
      paid_by_payment_id: "pay_A",
      released_hold: true,
    });
  });
});
