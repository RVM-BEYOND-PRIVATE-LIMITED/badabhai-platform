import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import type { PaymentOrder, SellerReceiptConfigRow } from "@badabhai/db";
import { InvoiceIssuer } from "./invoice-issuer.service";
import { ReceiptIssuer } from "./receipt-issuer.service";

/**
 * #3223 — the payment receipt issued in the settle's transaction for an order sold at 0% GST
 * (BadaBhai not GST-registered). The savepoint is modelled by a fake `tx.transaction` that runs
 * the callback and rethrows its error. All seller values are FAKE fixtures.
 */
const ORDER = "aaaaaaaa-0000-4000-8000-000000000001";
const WALLET = "bbbbbbbb-0000-4000-8000-000000000002";
const CTX = { correlationId: "cccccccc-0000-4000-8000-000000000003", requestId: "req-1" };
const SETTLED = new Date("2026-12-14T06:30:00.000Z");
const TAKEN_AT = new Date("2026-12-14T07:00:00.000Z");

/** A Starter pack sold at 0% GST: ₹999, nothing added. */
const order = (over: Partial<PaymentOrder> = {}): PaymentOrder =>
  ({
    id: ORDER,
    payerId: WALLET,
    productKind: "credit_pack",
    packCode: "pack_starter",
    amountInr: 999,
    creditsGranted: 20,
    provider: "razorpay",
    providerOrderId: "order_1",
    status: "paid",
    providerPaymentRef: "pay_1",
    taxablePaise: 99_900,
    gstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 99_900,
    gstRateBps: 0,
    creditValidityDays: 30,
    origin: null,
    originJobPostingId: null,
    createdAt: SETTLED,
    updatedAt: SETTLED,
    ...over,
  }) as PaymentOrder;

const seller = (): SellerReceiptConfigRow =>
  ({
    id: "dddddddd-0000-4000-8000-000000000004",
    legalName: "Fake Seller Private Limited",
    address: "1 Test Road, Testpur",
    receiptPrefix: "RC",
    isActive: true,
    createdAt: SETTLED,
  }) as SellerReceiptConfigRow;

function make(
  opts: { seller?: SellerReceiptConfigRow | null; key?: string; existing?: boolean } = {},
) {
  const sp = { savepoint: true };
  const tx = { transaction: vi.fn(async (cb: (s: unknown) => Promise<unknown>) => cb(sp)) };
  const receipts = {
    findReceiptByOrder: vi.fn(async () => (opts.existing ? { id: "rc-old" } : undefined)),
    activeSeller: vi.fn(async () =>
      opts.seller === undefined ? seller() : (opts.seller ?? undefined),
    ),
    nextNumber: vi.fn(async () => ({ serial: 1, financialYear: "2026-27", issuedAt: TAKEN_AT })),
    insertReceipt: vi.fn(async (_tx: unknown, v: Record<string, unknown>) => ({
      id: "rc-1",
      ...v,
    })),
  };
  const invoices = {
    billingDetails: vi.fn(async () => ({
      payerId: WALLET,
      stateCode: "07",
      gstinEnc: null,
      legalNameEnc: "v1.cipher-name",
      addressEnc: "v1.cipher-address",
    })),
    isTestPayer: vi.fn(async () => false),
  };
  const events = { emit: vi.fn(async (_p: unknown) => undefined) };
  const issuer = new ReceiptIssuer(receipts as never, invoices as never, events as never, {
    PAYMENTS_PROVIDER_KEY: opts.key ?? "rzp_live_fake",
  });
  return { issuer, receipts, invoices, events, tx, sp };
}

const emitted = (events: { emit: { mock: { calls: unknown[][] } } }) =>
  events.emit.mock.calls.map(
    (c) => c[0] as { event_name: string; payload: Record<string, unknown> },
  );

describe("ReceiptIssuer — one payment receipt per 0%-GST order, in a savepoint", () => {
  it("issues RC/<FY>/0001 with the seller name + address, the buyer snapshot, the total, and receipt.issued", async () => {
    const t = make();
    const id = await t.issuer.issueForSettledOrderWithinTx(t.tx as never, order(), CTX);
    expect(id).toBe("rc-1");
    expect(t.receipts.nextNumber).toHaveBeenCalledWith(t.sp);
    expect(t.receipts.insertReceipt.mock.calls[0]![1]).toEqual({
      paymentOrderId: ORDER,
      payerId: WALLET,
      receiptNumber: "RC/2026-27/0001",
      financialYear: "2026-27",
      issuedAt: TAKEN_AT,
      sellerLegalName: "Fake Seller Private Limited",
      sellerAddress: "1 Test Road, Testpur",
      buyerLegalNameEnc: "v1.cipher-name",
      buyerAddressEnc: "v1.cipher-address",
      description: "Credit pack — Starter, 20 contact credits, valid 30 days",
      totalPaise: 99_900,
      isTest: false,
    });
    const [event] = emitted(t.events);
    expect(event).toMatchObject({
      event_name: "receipt.issued",
      payload: {
        receipt_id: "rc-1",
        payment_order_id: ORDER,
        payer_id: WALLET,
        financial_year: "2026-27",
        total_paise: 99_900,
        is_test: false,
      },
      idempotencyKey: `receipt.issued:order:${ORDER}`,
    });
    // Faceless: never the number, a name or an address on the event.
    expect(JSON.stringify(event)).not.toMatch(/RC\/|Fake Seller|Test Road|cipher/);
  });

  it("a replay issues nothing and records nothing", async () => {
    const t = make({ existing: true });
    expect(await t.issuer.issueForSettledOrderWithinTx(t.tx as never, order(), CTX)).toBeNull();
    expect(t.receipts.insertReceipt).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it("no seller row: the credits stand, payment.receipt_not_issued seller_not_configured", async () => {
    const t = make({ seller: null });
    expect(await t.issuer.issueForSettledOrderWithinTx(t.tx as never, order(), CTX)).toBeNull();
    expect(t.receipts.nextNumber).not.toHaveBeenCalled();
    expect(emitted(t.events)).toEqual([
      expect.objectContaining({
        event_name: "payment.receipt_not_issued",
        payload: { payment_order_id: ORDER, payer_id: WALLET, reason: "seller_not_configured" },
      }),
    ]);
  });

  it("a write failure is issue_failed and never throws", async () => {
    const t = make();
    t.receipts.insertReceipt.mockRejectedValueOnce(new Error("boom"));
    expect(await t.issuer.issueForSettledOrderWithinTx(t.tx as never, order(), CTX)).toBeNull();
    expect(emitted(t.events).map((e) => e.payload.reason)).toEqual(["issue_failed"]);
  });

  it("test mode: no receipt and no number, payment.receipt_not_issued test_mode", async () => {
    const t = make({ key: "rzp_test_fake" });
    expect(await t.issuer.issueForSettledOrderWithinTx(t.tx as never, order(), CTX)).toBeNull();
    expect(t.receipts.nextNumber).not.toHaveBeenCalled();
    expect(emitted(t.events).map((e) => [e.event_name, e.payload.reason])).toEqual([
      ["payment.receipt_not_issued", "test_mode"],
    ]);
  });

  it("a mock (non-Razorpay) order gets nothing", async () => {
    const t = make();
    expect(
      await t.issuer.issueForSettledOrderWithinTx(t.tx as never, order({ provider: "mock" }), CTX),
    ).toBeNull();
    expect(t.events.emit).not.toHaveBeenCalled();
  });
});

describe("InvoiceIssuer hands a 0%-GST order to the receipt issuer (#3223)", () => {
  const invoiceRepo = () => ({
    findInvoiceByOrder: vi.fn(),
    activeSeller: vi.fn(),
    billingDetails: vi.fn(),
    nextNumber: vi.fn(),
    isTestPayer: vi.fn(),
    insertInvoice: vi.fn(),
  });

  it("a 0% order: the receipt issuer is called, no invoice is written and no invoice event", async () => {
    const repo = invoiceRepo();
    const events = { emit: vi.fn() };
    const receipts = { issueForSettledOrderWithinTx: vi.fn(async () => "rc-1") };
    const issuer = new InvoiceIssuer(
      repo as never,
      events as never,
      { PAYMENTS_PROVIDER_KEY: "rzp_live_fake" },
      receipts as never,
    );
    const tx = { transaction: vi.fn() };
    expect(await issuer.issueForSettledOrderWithinTx(tx as never, order(), CTX)).toBeNull();
    expect(receipts.issueForSettledOrderWithinTx).toHaveBeenCalledWith(tx, order(), CTX);
    expect(repo.activeSeller).not.toHaveBeenCalled();
    expect(repo.insertInvoice).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("a 0% order in test mode still goes to the receipt issuer (its own test-mode event), never invoice_not_issued", async () => {
    const events = { emit: vi.fn() };
    const receipts = { issueForSettledOrderWithinTx: vi.fn(async () => null) };
    const issuer = new InvoiceIssuer(
      invoiceRepo() as never,
      events as never,
      { PAYMENTS_PROVIDER_KEY: "rzp_test_fake" },
      receipts as never,
    );
    await issuer.issueForSettledOrderWithinTx({ transaction: vi.fn() } as never, order(), CTX);
    expect(receipts.issueForSettledOrderWithinTx).toHaveBeenCalledTimes(1);
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("an 18% order never reaches the receipt issuer", async () => {
    const receipts = { issueForSettledOrderWithinTx: vi.fn() };
    const issuer = new InvoiceIssuer(
      invoiceRepo() as never,
      { emit: vi.fn() } as never,
      { PAYMENTS_PROVIDER_KEY: "rzp_test_fake" },
      receipts as never,
    );
    await issuer.issueForSettledOrderWithinTx(
      { transaction: vi.fn() } as never,
      order({ gstRateBps: 1800, gstPaise: 18_000, totalPaise: 117_900, amountInr: 1179 }),
      CTX,
    );
    expect(receipts.issueForSettledOrderWithinTx).not.toHaveBeenCalled();
  });
});
