/**
 * #3170 (P-17) — the credit purchase receipt: what it says (credits, amount, where the invoice is),
 * that it carries no link, that it goes to the wallet's owner under its own purpose, and that it
 * never throws (a login with no email is skipped; a send failure is logged and swallowed).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import type { PaymentOrder } from "@badabhai/db";

import {
  CreditPurchaseReceiptMailer,
  composeCreditPurchaseReceipt,
  formatInr,
} from "./credit-purchase-receipt.mailer";

const ORDER: PaymentOrder = {
  id: "11111111-2222-4333-8444-555555555555",
  payerId: "aaaaaaaa-0000-4000-8000-000000000001",
  productKind: "credit_pack",
  packCode: "pack_50",
  amountInr: 2360,
  creditsGranted: 50,
  provider: "razorpay",
  providerOrderId: "order_TESTORDER1",
  status: "paid",
  providerPaymentRef: "pay_TESTPAYMENT1",
  taxablePaise: 200000,
  gstPaise: 36000,
  roundOffPaise: 0,
  totalPaise: 236000,
  gstRateBps: 1800,
  creditValidityDays: null,
  origin: null,
  originJobPostingId: null,
  createdAt: new Date("2026-12-09T05:00:00.000Z"),
  updatedAt: new Date("2026-12-09T05:01:00.000Z"),
};

describe("composeCreditPurchaseReceipt", () => {
  const receipt = composeCreditPurchaseReceipt({
    credits: 50,
    creditsReturned: 0,
    totalPaise: 236000,
    orderRef: "order_TESTORDER1",
    gstCharged: true,
  });
  const text = [receipt.subject, ...receipt.lines].join("\n");

  it("says the credits were added, what was paid and where the invoice is", () => {
    expect(receipt.subject).toBe("Your BadaBhai credits have been added");
    expect(text).toContain("Credits added: 50 credits.");
    expect(text).toContain("Amount paid: ₹2,360.00 (GST included).");
    expect(text).toContain("Credits page");
    expect(text).toContain("Order reference: order_TESTORDER1.");
  });

  it("carries no link of any kind (no payment link, no sign-in link)", () => {
    expect(text).not.toMatch(/https?:|www\.|\.com|\.in\b|razorpay\.me|rzp\.io|pay now|<a\s/i);
  });

  it("names returned credits only when there are some", () => {
    expect(text).not.toContain("returned");
    const withReturn = composeCreditPurchaseReceipt({
      credits: 1,
      creditsReturned: 7,
      totalPaise: 118000,
      orderRef: "order_X",
      gstCharged: true,
    });
    expect(withReturn.lines.join(" ")).toContain("Credits added: 1 credit.");
    expect(withReturn.lines.join(" ")).toContain("Expired credits returned with this pack: 7.");
  });

  it("#3223: a 0%-GST purchase says no GST and points at the payment receipt, not a GST invoice", () => {
    const noGst = composeCreditPurchaseReceipt({
      credits: 20,
      creditsReturned: 0,
      totalPaise: 99900,
      orderRef: "order_RC1",
      gstCharged: false,
    });
    const body = noGst.lines.join(" ");
    expect(body).toContain("Amount paid: ₹999.00.");
    expect(body).toContain("Your payment receipt is on the Credits page");
    expect(body).not.toMatch(/GST/);
  });

  it("formats paise as rupees with Indian grouping", () => {
    expect(formatInr(236000)).toBe("₹2,360.00");
    expect(formatInr(11800050)).toBe("₹1,18,000.50");
  });
});

describe("CreditPurchaseReceiptMailer", () => {
  let log: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const build = (row: unknown, send = vi.fn(async () => undefined)) => {
    const findById = vi.fn(async () => row);
    const mailer = new CreditPurchaseReceiptMailer(
      { findById } as never,
      { decrypt: () => "owner@example.com" } as never,
      { send } as never,
    );
    return { mailer, findById, send };
  };

  it("sends to the wallet owner's email under its own purpose, html escaped", async () => {
    const { mailer, findById, send } = build({ emailEnc: "enc" });
    await mailer.sendForSettledOrder(ORDER, 0);
    expect(findById).toHaveBeenCalledWith(ORDER.payerId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner@example.com",
        subject: "Your BadaBhai credits have been added",
        principal: "payer",
        purpose: "credit_purchase_receipt",
        text: expect.stringContaining("Amount paid: ₹2,360.00 (GST included)."),
        html: expect.stringContaining("<p>Credits added: 50 credits.</p>"),
      }),
    );
  });

  it("an order with no paise total (pre-0176) bills its whole-rupee amount", async () => {
    const { mailer, send } = build({ emailEnc: "enc" });
    await mailer.sendForSettledOrder({ ...ORDER, totalPaise: null, amountInr: 2000 }, 0);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("₹2,000.00") }),
    );
  });

  it("a login with no email, or no row, is skipped (logged with the order id only)", async () => {
    const noEmail = build({ emailEnc: null });
    await noEmail.mailer.sendForSettledOrder(ORDER, 0);
    const noRow = build(undefined);
    await noRow.mailer.sendForSettledOrder(ORDER, 0);
    expect(noEmail.send).not.toHaveBeenCalled();
    expect(noRow.send).not.toHaveBeenCalled();
    const lines = log.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines).toContain(`credit receipt skipped order=${ORDER.id} reason=no_email`);
    expect(lines).toContain(`credit receipt skipped order=${ORDER.id} reason=no_row`);
  });

  it("a Managed Hiring order gets no receipt (it has its own email)", async () => {
    const { mailer, findById, send } = build({ emailEnc: "enc" });
    await mailer.sendForSettledOrder({ ...ORDER, productKind: "managed_hiring" }, 0);
    expect(findById).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("a send failure never throws, and the log carries no address or body", async () => {
    const send = vi.fn(async () => {
      throw new Error("email delivery failed owner@example.com");
    });
    const { mailer } = build({ emailEnc: "enc" }, send);
    await expect(mailer.sendForSettledOrder(ORDER, 0)).resolves.toBeUndefined();
    const lines = error.mock.calls.map((c: unknown[]) => String(c[0])).join(" ");
    expect(lines).toContain(`credit receipt failed order=${ORDER.id} reason=Error`);
    expect(lines).not.toContain("owner@example.com");
    expect(lines).not.toContain("2,360");
  });
});
