import { describe, expect, it } from "vitest";
import {
  RAZORPAY_PAYMENT_ID,
  formatPaiseExact,
  paymentOrderActionFor,
  paymentOrderIdOf,
  settleOutcomeCopy,
  settleRefusalCopy,
} from "./payment-settle-view";

const ORDER = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";

describe("PL-K21 settle — which row offers which action", () => {
  it("takes the order id out of a history row id, and nothing else", () => {
    expect(paymentOrderIdOf(`payment_order:${ORDER}`)).toBe(ORDER);
    expect(paymentOrderIdOf("payment_order:")).toBeNull();
    expect(paymentOrderIdOf(`credit_purchase:${ORDER}`)).toBeNull();
    expect(paymentOrderIdOf(ORDER)).toBeNull();
  });

  it("offers Settle on a real created, failed or held order and Refund on a real paid one", () => {
    const row = (status: string, simulated = false, type = "payment_order") => ({
      type,
      status,
      simulated,
    });
    expect(paymentOrderActionFor(row("created"))).toBe("settle");
    expect(paymentOrderActionFor(row("failed"))).toBe("settle");
    expect(paymentOrderActionFor(row("held"))).toBe("settle");
    expect(paymentOrderActionFor(row("paid"))).toBe("refund");
    expect(paymentOrderActionFor(row("something_new"))).toBeNull();
    expect(paymentOrderActionFor(row("created", true))).toBeNull();
    expect(paymentOrderActionFor(row("paid", true))).toBeNull();
    expect(paymentOrderActionFor(row("paid", false, "credit_purchase"))).toBeNull();
  });

  it("accepts a payment id exactly as the API does", () => {
    expect(RAZORPAY_PAYMENT_ID.test("pay_ABC123xyz")).toBe(true);
    expect(RAZORPAY_PAYMENT_ID.test("pay_12345")).toBe(false);
    expect(RAZORPAY_PAYMENT_ID.test("order_ABC123xyz")).toBe(false);
    expect(RAZORPAY_PAYMENT_ID.test("pay_ABC 123")).toBe(false);
    expect(RAZORPAY_PAYMENT_ID.test(`pay_${"a".repeat(41)}`)).toBe(false);
  });
});

describe("PL-K21 settle — operator copy", () => {
  it("says what each outcome did", () => {
    const base = { credits_granted: 0, released_hold: false, paid_by_payment_id: "pay_FIRST1" };
    expect(settleOutcomeCopy({ ...base, outcome: "settled", credits_granted: 50 })).toBe(
      "Settled. 50 credits were added to the company.",
    );
    expect(
      settleOutcomeCopy({ ...base, outcome: "settled", credits_granted: 50, released_hold: true }),
    ).toBe("Settled. It was taken off hold first. 50 credits were added to the company.");
    expect(settleOutcomeCopy({ ...base, outcome: "settled" })).toBe(
      "Settled. The order is now paid.",
    );
    expect(settleOutcomeCopy({ ...base, outcome: "already_paid" })).toContain("Nothing changed");
    const dup = settleOutcomeCopy({ ...base, outcome: "duplicate_payment" });
    expect(dup).toContain("pay_FIRST1");
    expect(dup).toContain("Refund the duplicate in the Razorpay dashboard");
  });

  it("maps every refusal code to a line, with exact amounts when the API sends them", () => {
    for (const code of [
      "PAYMENT_NOT_FOR_ORDER",
      "PAYMENT_NOT_CAPTURED",
      "AMOUNT_DIFFERS",
      "ORDER_HELD",
      "REAL_PAYMENTS_OFF",
      "PROVIDER_UNAVAILABLE",
    ]) {
      expect(settleRefusalCopy({ code })).toEqual(expect.any(String));
    }
    expect(
      settleRefusalCopy({ code: "AMOUNT_DIFFERS", expected_paise: 117900, captured_paise: 117850 }),
    ).toContain("Razorpay captured ₹1,178.50, but this order is ₹1,179.");
    expect(settleRefusalCopy({ code: "AMOUNT_DIFFERS", captured_paise: null })).toContain(
      "amount or currency does not match",
    );
  });

  it("never shows a code it does not know, or the server's own text", () => {
    expect(settleRefusalCopy({ code: "SOMETHING_ELSE", message: "raw server text" })).toBeNull();
    expect(settleRefusalCopy(undefined)).toBeNull();
    expect(
      settleRefusalCopy({ code: "PAYMENT_NOT_CAPTURED", payment_status: "authorized" }),
    ).not.toContain("authorized");
  });

  it("formats paise exactly", () => {
    expect(formatPaiseExact(117900)).toBe("₹1,179");
    expect(formatPaiseExact(117850)).toBe("₹1,178.50");
    expect(formatPaiseExact(5)).toBe("₹0.05");
  });
});
