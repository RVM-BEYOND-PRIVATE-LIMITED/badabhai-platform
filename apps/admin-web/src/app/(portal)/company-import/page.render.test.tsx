import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../../lib/auth", () => ({
  requireCapability: async () => ({ adminId: "a-1", role: "ops_admin", capabilities: [] }),
}));
vi.mock("../../../lib/admin-http", () => ({ isAdminRequestError: () => false }));
vi.mock("../../../lib/company-import", () => ({
  getUnregisteredPayments: async () => ({
    payments: [
      {
        payment_source_id: "pay_ABC123",
        plan_code: "campus_basic",
        paise: 150000,
        captured_at: "2026-11-20T06:00:00.000Z",
        batch_id: "batch-1",
        batch_is_test: false,
      },
      {
        payment_source_id: null,
        plan_code: null,
        paise: null,
        captured_at: null,
        batch_id: "batch-2",
        batch_is_test: true,
      },
    ],
    total_paise: 150000,
  }),
}));

const { default: UnregisteredPaymentsPage } = await import("./page");

/** UI revamp P2c — the unregistered Campus payments are the console's data grid. */
describe("unregistered payments on the data grid", () => {
  it("draws the payments in the grid: the sum and the day at their column's end", async () => {
    const html = renderToStaticMarkup(await UnregisteredPaymentsPage());
    expect(html).toContain('<table class="table grid__table"');
    expect(html).toContain('<td class="grid__cell--num">₹1,500</td>');
    expect(html).toContain('<time dateTime="2026-11-20T06:00:00.000Z"');
    // No row link: a payment is looked up on Campus by its id.
    expect(html).not.toContain('class="grid__link"');
  });

  it("dashes what a payment lacks and still says a test run is not counted", async () => {
    const html = renderToStaticMarkup(await UnregisteredPaymentsPage());
    expect(html).toContain("Test run — not counted in the total");
    expect(
      html.match(/<td class="grid__cell--num"><span class="table__meta">—<\/span><\/td>/g),
    ).toHaveLength(1);
  });
});
