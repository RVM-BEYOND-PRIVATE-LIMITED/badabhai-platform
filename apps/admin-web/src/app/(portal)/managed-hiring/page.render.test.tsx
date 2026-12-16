import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type * as ManagedHiring from "../../../lib/managed-hiring";

vi.mock("../../../lib/auth", () => ({
  requireCapability: async () => ({ adminId: "a-1", role: "ops_admin", capabilities: [] }),
}));
vi.mock("../../../lib/admin-http", () => ({ isAdminRequestError: () => false }));
vi.mock("../../../lib/managed-hiring", async () => {
  const actual = await vi.importActual<typeof ManagedHiring>("../../../lib/managed-hiring");
  return {
    ...actual,
    listAdminManagedOrders: async () => ({
      orders: [
        {
          order_id: "0dddd000-0000-4000-8000-000000000001",
          payer_id: "8a110000-0001-4a00-8000-000000000001",
          job_posting_id: "10b00000-0000-4000-8000-000000000001",
          status: "open",
          confirmed_count: 3,
          target_count: 10,
          due_at: null,
          created_at: "2026-12-01T06:00:00.000Z",
        },
      ],
      next_cursor: null,
    }),
    listAdminCallbackRequests: async () => ({
      requests: [
        {
          request_id: "rq-1",
          payer_id: "8a110000-0001-4a00-8000-000000000001",
          job_posting_id: "10b00000-0000-4000-8000-000000000001",
          vacancy_band: "50+",
          reason: "Needs a full shift team by January",
          is_test: false,
          created_at: "2026-12-02T06:00:00.000Z",
        },
      ],
      next_cursor: "next-2",
    }),
  };
});

const { default: ManagedHiringPage } = await import("./page");
const { default: ManagedCallbacksPage } = await import("./callbacks/page");
const sp = (v: Record<string, string> = {}) => ({ searchParams: Promise.resolve(v) });

/** UI revamp P2c — Managed Hiring's orders and callback requests are the console's data grid. */
describe("Managed Hiring orders on the data grid", () => {
  it("opens each order from its whole row; the company and job keep their own links", async () => {
    const html = renderToStaticMarkup(await ManagedHiringPage(sp()));
    expect(html).toContain('<div class="page page--list">');
    expect(html).toContain('<table class="table grid__table"');
    expect(html).toContain('href="/managed-hiring/0dddd000-0000-4000-8000-000000000001"');
    expect(html).toContain('class="grid__link"');
    expect(html).toContain('href="/jobs/10b00000-0000-4000-8000-000000000001"');
  });

  it("confirmed-of-target is a figure; a missing due date is a muted dash", async () => {
    const html = renderToStaticMarkup(await ManagedHiringPage(sp()));
    expect(html).toContain('<td class="grid__cell--num">3 / 10</td>');
    expect(html).toContain('<td class="grid__cell--num"><span class="table__meta">—</span></td>');
  });
});

describe("Callback requests on the data grid", () => {
  it("is a grid with no row link (a request has no page), the keyset pager, the reason in full", async () => {
    const html = renderToStaticMarkup(await ManagedCallbacksPage(sp()));
    expect(html).toContain('<div class="page page--list">');
    expect(html).toContain('<table class="table grid__table"');
    expect(html).not.toContain('class="grid__link"');
    expect(html).toContain('title="Needs a full shift team by January"');
    expect(html).toContain('href="/managed-hiring/callbacks?cursor=next-2"');
  });
});
