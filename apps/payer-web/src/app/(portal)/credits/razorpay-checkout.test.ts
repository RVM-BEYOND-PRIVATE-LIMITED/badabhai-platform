import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openCheckout, toCheckoutResult } from "./razorpay-checkout";

/**
 * CHECKOUT OUTCOME MAPPING — the one place a browser result becomes "the payer succeeded".
 *
 * The failure this pins: mapping an incomplete handler response to a success would show a
 * payer "payment successful" and then send blank ids to /verify, which correctly rejects
 * them — leaving the UI having already lied. Fail closed: only three non-empty strings
 * count as success.
 */
describe("toCheckoutResult — only a COMPLETE response is a success", () => {
  it("maps a full, well-formed response to success", () => {
    expect(
      toCheckoutResult({
        razorpay_order_id: "order_1",
        razorpay_payment_id: "pay_1",
        razorpay_signature: "sig_1",
      }),
    ).toEqual({ outcome: "success", orderId: "order_1", paymentId: "pay_1", signature: "sig_1" });
  });

  it("treats a MISSING field as a failure, not a success with blanks", () => {
    expect(
      toCheckoutResult({ razorpay_order_id: "order_1", razorpay_payment_id: "pay_1" }),
    ).toEqual({ outcome: "failed" });
    expect(toCheckoutResult({ razorpay_order_id: "order_1", razorpay_signature: "s" })).toEqual({
      outcome: "failed",
    });
    expect(toCheckoutResult({})).toEqual({ outcome: "failed" });
  });

  it("treats an EMPTY-STRING field as a failure", () => {
    expect(
      toCheckoutResult({
        razorpay_order_id: "",
        razorpay_payment_id: "pay_1",
        razorpay_signature: "sig_1",
      }),
    ).toEqual({ outcome: "failed" });
    expect(
      toCheckoutResult({
        razorpay_order_id: "order_1",
        razorpay_payment_id: "pay_1",
        razorpay_signature: "",
      }),
    ).toEqual({ outcome: "failed" });
  });

  it("treats a NON-STRING field as a failure (a hostile/odd provider response)", () => {
    expect(
      toCheckoutResult({
        razorpay_order_id: 123,
        razorpay_payment_id: "pay_1",
        razorpay_signature: "sig_1",
      }),
    ).toEqual({ outcome: "failed" });
    expect(
      toCheckoutResult({
        razorpay_order_id: "order_1",
        razorpay_payment_id: { nested: true },
        razorpay_signature: "sig_1",
      }),
    ).toEqual({ outcome: "failed" });
  });
});

/**
 * Play launch PL-K20 (P-06) — a failed try inside Razorpay's window is NOT the outcome: the window
 * stays open for another try. A later success resolves success; closing after a failure resolves
 * failed; closing with no try resolves dismissed. Exactly once each way.
 */
describe("openCheckout — a failed try in the window is remembered, never settled on", () => {
  type Handlers = {
    handler: (r: Record<string, unknown>) => void;
    modal: { ondismiss: () => void };
  };
  let opened: { options: Handlers; failed: (() => void) | null } | null = null;

  class FakeRazorpay {
    constructor(options: Handlers) {
      opened = { options, failed: null };
    }
    on(event: string, cb: () => void): void {
      if (event === "payment.failed" && opened) opened.failed = cb;
    }
    open(): void {}
  }

  const OPTIONS = {
    orderId: "order_1",
    keyId: "rzp_test_key",
    amount: 117900,
    currency: "INR",
    name: "BadaBhai",
    description: "50 unlock credits",
  };
  const PAID = {
    razorpay_order_id: "order_1",
    razorpay_payment_id: "pay_2",
    razorpay_signature: "sig_2",
  };

  beforeEach(() => {
    opened = null;
    vi.stubGlobal("window", { Razorpay: FakeRazorpay });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a failure, then a successful retry in the same window, resolves SUCCESS", async () => {
    const result = openCheckout(OPTIONS);
    opened!.failed!();
    opened!.options.handler(PAID);
    await expect(result).resolves.toEqual({
      outcome: "success",
      orderId: "order_1",
      paymentId: "pay_2",
      signature: "sig_2",
    });
  });

  it("a failure, then the window closed, resolves FAILED (the caller still checks the order)", async () => {
    const result = openCheckout(OPTIONS);
    opened!.failed!();
    opened!.options.modal.ondismiss();
    await expect(result).resolves.toEqual({ outcome: "failed" });
  });

  it("the window closed with no try resolves DISMISSED, and only the first outcome counts", async () => {
    const result = openCheckout(OPTIONS);
    opened!.options.modal.ondismiss();
    opened!.options.handler(PAID); // too late: already settled
    await expect(result).resolves.toEqual({ outcome: "dismissed" });
  });
});
