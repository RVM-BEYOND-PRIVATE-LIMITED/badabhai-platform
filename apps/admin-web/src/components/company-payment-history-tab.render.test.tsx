import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Play launch PL-K21 (P-44, #3171) — the money action on each Payment history row. A real paid
 * order offers Refund, a real order that is not paid offers Settle, and both get the order's BARE
 * id: the history row id is `payment_order:<id>`, and the order routes refuse anything but a uuid.
 */

vi.mock("./settle-order-button", () => ({
  SettleOrderButton: ({ paymentOrderId, held }: { paymentOrderId: string; held?: boolean }) => (
    <i data-settle={paymentOrderId} data-held={String(Boolean(held))} />
  ),
}));
vi.mock("./refund-order-button", () => ({
  RefundOrderButton: ({ paymentOrderId }: { paymentOrderId: string }) => (
    <i data-refund={paymentOrderId} />
  ),
}));
vi.mock("../lib/payment-history", () => ({
  describeHistorySimulated: (simulated: boolean) => (simulated ? "Simulated" : "Real"),
  formatHistoryAmount: (amount: number | null) =>
    amount === null ? "Not recorded" : `₹${amount.toLocaleString("en-IN")}`,
}));

const { CompanyPaymentHistoryTab } = await import("./company-payment-history-tab");

const PAID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CREATED = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HELD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const FAILED = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const SIMULATED = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const row = (id: string, status: string, simulated = false, type = "payment_order") => ({
  id: `${type}:${id}`,
  date: "2026-12-08T00:00:00.000Z",
  type,
  item: "pack_50",
  credits: 50,
  amount_inr: 1179,
  status,
  provider_reference: `razorpay:order_${id.slice(0, 4)}`,
  simulated,
});

const HISTORY = {
  payer_id: "11111111-1111-4111-8111-111111111111",
  member_payer_ids: [],
  items: [
    row(PAID, "paid"),
    row(CREATED, "created"),
    row(HELD, "held"),
    row(FAILED, "failed"),
    row(SIMULATED, "created", true),
    row(PAID, "paid", false, "credit_purchase"),
  ],
  nextCursor: null,
  totals: { inr_spent: 1179, credits_bought: 50, credits_used: 0, balance: 50 },
  payments: { mode: "real" as const, blocked_reason: null },
};

const render = (mayRefund: boolean) =>
  renderToStaticMarkup(
    <CompanyPaymentHistoryTab
      history={HISTORY}
      cursor={undefined}
      basePath="/companies/x"
      mayRefund={mayRefund}
    />,
  );

describe("PL-K21 Payment history actions", () => {
  it("offers Refund on the real paid order and Settle on the real unpaid ones, by bare id", () => {
    const out = render(true);
    expect(out).toContain(`data-refund="${PAID}"`);
    expect(out).toContain(`data-settle="${CREATED}" data-held="false"`);
    expect(out).toContain(`data-settle="${HELD}" data-held="true"`);
    expect(out).toContain(`data-settle="${FAILED}" data-held="false"`);
    expect(out).not.toContain("payment_order:");
    expect(out.match(/data-refund=/g)).toHaveLength(1);
    expect(out.match(/data-settle=/g)).toHaveLength(3);
  });

  it("offers nothing on a simulated row", () => {
    const out = render(true);
    expect(out).not.toContain(`data-settle="${SIMULATED}"`);
    expect(out).not.toContain(`data-refund="${SIMULATED}"`);
  });

  it("shows no action column without refund_payments", () => {
    const out = render(false);
    expect(out).not.toContain("data-refund");
    expect(out).not.toContain("data-settle");
    expect(out).not.toContain(">Actions<");
  });
});
