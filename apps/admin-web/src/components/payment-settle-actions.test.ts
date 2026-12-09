import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Play launch PL-K21 (P-44) — the Settle server action. `adminFetch` is mocked at the module
 * boundary (as in `payer-actions.test.ts`): these assert what the action sends, what it refuses
 * before any network call, and how each refusal becomes a line.
 */

const adminFetch = vi.fn();

class FakeRequestError extends Error {
  status: number;
  body?: Record<string, unknown>;
  constructor(status: number, message: string, body?: Record<string, unknown>) {
    super(message);
    this.name = "AdminRequestError";
    this.status = status;
    this.body = body;
  }
}

vi.mock("../lib/admin-http", () => ({
  adminFetch: (...a: unknown[]) => adminFetch(...a),
  AdminRequestError: FakeRequestError,
  isAdminRequestError: (e: unknown) => e instanceof FakeRequestError,
  isAdminUnauthorized: () => false,
  isAdminForbidden: () => false,
}));

const { settleOrderAction } = await import("./payment-settle-actions");

const ORDER = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";
const REASON = "Customer paid; the webhook never arrived";
const VIEW = {
  payment_order_id: ORDER,
  payer_id: "11111111-1111-4111-8111-111111111111",
  outcome: "settled",
  order_status: "paid",
  payment_id: "pay_ABC123xyz",
  paid_by_payment_id: "pay_ABC123xyz",
  credits_granted: 50,
  released_hold: false,
};

beforeEach(() => {
  adminFetch.mockReset();
});

describe("settleOrderAction", () => {
  it("POSTs the trimmed payment id and reason to the order's settle route", async () => {
    adminFetch.mockResolvedValueOnce(VIEW);
    const res = await settleOrderAction(ORDER, {
      paymentId: "  pay_ABC123xyz ",
      reasonText: `  ${REASON}  `,
    });
    expect(adminFetch).toHaveBeenCalledWith(
      `/admin/payment-orders/${ORDER}/settle`,
      expect.objectContaining({
        method: "POST",
        body: { payment_id: "pay_ABC123xyz", reason_text: REASON },
      }),
    );
    expect(res).toEqual({ ok: true, settle: VIEW });
  });

  it("refuses a malformed payment id or a short reason without calling the API", async () => {
    expect(
      await settleOrderAction(ORDER, { paymentId: "order_ABC123", reasonText: REASON }),
    ).toEqual({
      ok: false,
      error: "Enter the Razorpay payment id: pay_ followed by letters and digits.",
    });
    expect(
      await settleOrderAction(ORDER, { paymentId: "pay_ABC123xyz", reasonText: "too short" }),
    ).toEqual({ ok: false, error: "Reason must be 15–500 characters." });
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("turns a 409 refusal into its own line, with the amounts", async () => {
    adminFetch.mockRejectedValueOnce(
      new FakeRequestError(409, "x", {
        code: "AMOUNT_DIFFERS",
        message: "raw",
        expected_paise: 117900,
        captured_paise: 100000,
      }),
    );
    const res = await settleOrderAction(ORDER, { paymentId: "pay_ABC123xyz", reasonText: REASON });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("Razorpay captured ₹1,000, but this order is ₹1,179.");
    expect(res.error).not.toContain("raw");
  });

  it("turns a 503 into its own line", async () => {
    adminFetch.mockRejectedValueOnce(
      new FakeRequestError(503, "x", { code: "PROVIDER_UNAVAILABLE" }),
    );
    const res = await settleOrderAction(ORDER, { paymentId: "pay_ABC123xyz", reasonText: REASON });
    expect(res).toEqual({
      ok: false,
      error: "Razorpay could not be read just now, so nothing was settled. Try again in a minute.",
    });
  });

  it("falls back to the shared admin copy for anything else, never the raw text", async () => {
    adminFetch.mockRejectedValueOnce(
      new FakeRequestError(404, "Order 123 not found", { code: "NOT_FOUND" }),
    );
    const res = await settleOrderAction(ORDER, { paymentId: "pay_ABC123xyz", reasonText: REASON });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).not.toContain("Order 123");
  });
});
