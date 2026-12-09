import { beforeEach, describe, expect, it, vi } from "vitest";

const loadCheckoutScript = vi.fn();
const openCheckout = vi.fn();
const verifyPaymentAction = vi.fn();
vi.mock("./razorpay-checkout", () => ({
  loadCheckoutScript: () => loadCheckoutScript(),
  openCheckout: (o: unknown) => openCheckout(o),
}));
vi.mock("./actions", () => ({ verifyPaymentAction: (i: unknown) => verifyPaymentAction(i) }));

const { checkoutOutcomeLine, payInCheckout } = await import("./pay-in-checkout");

/**
 * Play launch PL-K20 (P-03) — the Starter pack and Managed Hiring checkouts. Both opened Razorpay
 * without loading checkout.js, so the window did not open unless the Credits page had loaded it
 * earlier in the visit, and neither said what happened. These pin: the script loads FIRST, only a
 * server-verified payment is "paid", and nothing after the window opened is declared unpaid.
 */

const ORDER = { orderId: "order_p1", keyId: "rzp_k", amount: 117900, currency: "INR" };
const PAID = { outcome: "success", orderId: "order_p1", paymentId: "pay_1", signature: "sig_1" };

beforeEach(() => {
  loadCheckoutScript.mockReset().mockResolvedValue(true);
  openCheckout.mockReset();
  verifyPaymentAction.mockReset();
});

describe("payInCheckout", () => {
  it("loads checkout.js BEFORE it opens the window, with the server's order", async () => {
    openCheckout.mockResolvedValue(PAID);
    verifyPaymentAction.mockResolvedValue({ ok: true, balance: 60, creditsAdded: 50 });
    await payInCheckout(ORDER, "Starter pack");
    expect(loadCheckoutScript.mock.invocationCallOrder[0]!).toBeLessThan(
      openCheckout.mock.invocationCallOrder[0]!,
    );
    expect(openCheckout).toHaveBeenCalledWith({
      ...ORDER,
      name: "BadaBhai",
      description: "Starter pack",
    });
  });

  it("a script that will not load opens no window: no_window", async () => {
    loadCheckoutScript.mockResolvedValue(false);
    expect(await payInCheckout(ORDER, "Starter pack")).toBe("no_window");
    expect(openCheckout).not.toHaveBeenCalled();
  });

  it("paid only when the server verified it", async () => {
    openCheckout.mockResolvedValue(PAID);
    verifyPaymentAction.mockResolvedValue({ ok: true, balance: 60, creditsAdded: 50 });
    expect(await payInCheckout(ORDER, "Managed Hiring")).toBe("paid");
    expect(verifyPaymentAction).toHaveBeenCalledWith({
      orderId: "order_p1",
      paymentId: "pay_1",
      signature: "sig_1",
    });
  });

  it("closed, failed, unverified or a throw after the window opened is checking — never unpaid", async () => {
    openCheckout.mockResolvedValueOnce({ outcome: "dismissed" });
    expect(await payInCheckout(ORDER, "x")).toBe("checking");
    openCheckout.mockResolvedValueOnce({ outcome: "failed" });
    expect(await payInCheckout(ORDER, "x")).toBe("checking");
    openCheckout.mockResolvedValueOnce(PAID);
    verifyPaymentAction.mockResolvedValueOnce({ ok: false, error: "x" });
    expect(await payInCheckout(ORDER, "x")).toBe("checking");
    openCheckout.mockResolvedValueOnce(PAID);
    verifyPaymentAction.mockRejectedValueOnce(new Error("network down"));
    expect(await payInCheckout(ORDER, "x")).toBe("checking");
  });
});

describe("checkoutOutcomeLine", () => {
  const LINES = { paid: "Bought.", checking: "Checking where it shows." };

  it("each outcome has its tone and words; checking never says the company was not charged", () => {
    expect(checkoutOutcomeLine("paid", LINES)).toEqual({
      tone: "success",
      title: "Payment successful.",
      message: "Bought.",
    });
    expect(checkoutOutcomeLine("checking", LINES)).toMatchObject({
      tone: "neutral",
      message: "Checking where it shows.",
    });
    const none = checkoutOutcomeLine("no_window", LINES);
    expect(none.tone).toBe("danger");
    expect(none.message).toMatch(/didn't open/);
    for (const o of ["paid", "checking", "no_window"] as const) {
      expect(JSON.stringify(checkoutOutcomeLine(o, LINES))).not.toMatch(/not (been )?charged/i);
    }
  });
});
