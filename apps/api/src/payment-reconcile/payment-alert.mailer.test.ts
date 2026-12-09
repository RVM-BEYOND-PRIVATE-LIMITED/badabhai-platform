import { describe, expect, it, vi } from "vitest";
import type { ServerConfig } from "@badabhai/config";
import type { EmailNotificationService } from "../notifications/email-notification.service";
import {
  PAYMENT_ALERT_IDS_PER_KIND,
  PaymentAlertMailer,
  composePaymentAlert,
  paymentAlertRecipients,
  type HeldOrderAlert,
  type ReconcileAlert,
  type ReconcileAlertFinding,
} from "./payment-alert.mailer";

/**
 * Play launch PL-K21 (P-44) — the payment alert to a person: what it says (ids, amounts, what to
 * do; no link), who gets it (config only), and that it can never throw.
 */

const ORDER = "0a000000-0000-4000-8000-000000000001";
const COMPANY = "0c000000-0000-4000-8000-00000000000c";

const HELD: HeldOrderAlert = {
  kind: "held",
  orderId: ORDER,
  payerId: COMPANY,
  providerOrderId: "order_A1",
  paymentId: "pay_B2",
  expectedPaise: 117_900,
  capturedPaise: 100,
  reason: "amount_mismatch",
};

const finding = (
  kind: ReconcileAlertFinding["kind"],
  n: number,
  over: Partial<ReconcileAlertFinding> = {},
): ReconcileAlertFinding => ({
  kind,
  orderId: `order-row-${n}`,
  payerId: COMPANY,
  providerOrderId: `order_${n}`,
  paymentId: `pay_${n}`,
  reason: "order_created",
  ...over,
});

const RECONCILE: ReconcileAlert = {
  kind: "reconcile",
  day: "2026-12-09",
  paymentsChecked: 12,
  ordersChecked: 9,
  findings: [
    finding("captured_not_paid", 1),
    finding("captured_unknown_order", 2, { orderId: null, payerId: null, reason: "no_order" }),
  ],
};

function mailer(to: string, send = vi.fn(async () => undefined)) {
  const m = new PaymentAlertMailer(
    { send } as unknown as EmailNotificationService,
    { PAYMENT_ALERT_EMAIL_TO: to } as ServerConfig,
  );
  const logger = (m as unknown as { logger: Record<string, (msg: string) => void> }).logger;
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
  return { m, send, warn, error };
}

describe("composePaymentAlert — a held order", () => {
  it("names the ids and both amounts, and says what to do", () => {
    const { subject, lines } = composePaymentAlert(HELD);
    expect(subject).toBe(`BadaBhai payment held for a check: order ${ORDER}`);
    const text = lines.join("\n");
    expect(text).toContain(`Order: ${ORDER}`);
    expect(text).toContain(`Company: ${COMPANY}`);
    expect(text).toContain("Razorpay order: order_A1");
    expect(text).toContain("Razorpay payment: pay_B2");
    expect(text).toContain("Expected ₹1,179.00; reported ₹1.00 (amount_mismatch).");
    expect(text).toContain("press Settle");
    expect(text).toContain("refund the payment in the Razorpay dashboard");
  });

  it("a capture with no amount reads 'no amount'; no payment id reads 'not named'", () => {
    const text = composePaymentAlert({
      ...HELD,
      capturedPaise: null,
      paymentId: null,
      reason: "amount_missing",
    }).lines.join("\n");
    expect(text).toContain("reported no amount (amount_missing)");
    expect(text).toContain("Razorpay payment: not named");
  });

  it("carries no link of any kind", () => {
    const { subject, lines } = composePaymentAlert(HELD);
    expect(`${subject}\n${lines.join("\n")}`).not.toMatch(/https?:|www\./);
  });
});

describe("composePaymentAlert — the daily reconciliation", () => {
  it("counts, lists each finding with its company, and says what to do per kind", () => {
    const { subject, lines } = composePaymentAlert(RECONCILE);
    expect(subject).toBe("BadaBhai payment check: 2 problems (2026-12-09)");
    const text = lines.join("\n");
    expect(text).toContain("payments checked: 12, paid orders checked: 9");
    expect(text).toContain("Nothing was changed.");
    expect(text).toContain("Paid on Razorpay, but no credits here: 1");
    expect(text).toContain(
      `- order order-row-1 · company ${COMPANY} · Razorpay order order_1 · payment pay_1 · order_created`,
    );
    expect(text).toContain("this payment is a duplicate: refund it in the Razorpay dashboard");
    expect(text).toContain("Captured payment on a Razorpay order we hold no record of: 1");
    expect(text).toContain(
      "- order - · company - · Razorpay order order_2 · payment pay_2 · no_order",
    );
    // A kind with no finding is not mentioned.
    expect(text).not.toContain("Razorpay shows no captured payment");
    expect(`${subject}\n${text}`).not.toMatch(/https?:|www\./);
  });

  it(`lists at most ${PAYMENT_ALERT_IDS_PER_KIND} ids per kind and says how many more`, () => {
    const many = Array.from({ length: PAYMENT_ALERT_IDS_PER_KIND + 3 }, (_, i) =>
      finding("paid_not_captured", i + 1),
    );
    const text = composePaymentAlert({ ...RECONCILE, findings: many }).lines.join("\n");
    expect(text).toContain(`Credits given, but Razorpay shows no captured payment: ${many.length}`);
    expect(text.match(/^- order /gm)).toHaveLength(PAYMENT_ALERT_IDS_PER_KIND);
    expect(text).toContain("- and 3 more (see the API log)");
  });

  it("one finding reads 'problem'", () => {
    const one = composePaymentAlert({ ...RECONCILE, findings: [finding("amount_mismatch", 1)] });
    expect(one.subject).toBe("BadaBhai payment check: 1 problem (2026-12-09)");
  });
});

describe("paymentAlertRecipients", () => {
  it("splits on commas, trims, and skips entries without @", () => {
    expect(paymentAlertRecipients(" a@x.in, ,b@y.in ,nobody,")).toEqual(["a@x.in", "b@y.in"]);
    expect(paymentAlertRecipients("")).toEqual([]);
  });
});

describe("PaymentAlertMailer.send", () => {
  it("an empty list sends nothing (the default)", async () => {
    const { m, send } = mailer("");
    expect(await m.send(HELD)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends to each address, as the admin principal with purpose payment_alert", async () => {
    const { m, send } = mailer("a@x.in, b@y.in");
    expect(await m.send(HELD)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "a@x.in",
        subject: `BadaBhai payment held for a check: order ${ORDER}`,
        principal: "admin",
        purpose: "payment_alert",
      }),
    );
    const sent = (send.mock.calls[0] as unknown as [{ html: string; text: string }])[0];
    expect(sent.html).toContain("<p>");
    expect(sent.text).toContain(`Order: ${ORDER}`);
  });

  it("NEVER throws: a failed send is logged by error class and the next address is still tried", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("smtp said a@x.in is bad"), { name: "SmtpError" }),
      )
      .mockResolvedValueOnce(undefined);
    const { m, warn } = mailer("a@x.in,b@y.in", send);
    expect(await m.send(RECONCILE)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("reason=SmtpError"));
    // The address and the provider's message never reach the log.
    expect(JSON.stringify(warn.mock.calls)).not.toContain("a@x.in");
  });

  it("every send failing answers false, still without throwing", async () => {
    const send = vi.fn().mockRejectedValue(new Error("down"));
    const { m } = mailer("a@x.in", send);
    await expect(m.send(HELD)).resolves.toBe(false);
  });
});
