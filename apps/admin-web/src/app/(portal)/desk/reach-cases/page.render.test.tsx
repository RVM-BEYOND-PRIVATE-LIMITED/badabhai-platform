import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type * as ReachDesk from "../../../../lib/reach-desk";

vi.mock("../../../../lib/auth", () => ({
  requireCapability: async () => ({ adminId: "a-1", role: "ops_admin", capabilities: [] }),
}));
vi.mock("../../../../lib/admin-http", () => ({ isAdminRequestError: () => false }));
vi.mock("../../../../lib/reach-desk", async () => {
  const actual = await vi.importActual<typeof ReachDesk>("../../../../lib/reach-desk");
  return {
    ...actual,
    listReachCases: async () => ({
      cases: [
        {
          case_id: "cccccccc-0000-4000-8000-000000000001",
          payer_id: "8a110000-0001-4a00-8000-000000000001",
          status: "open",
          reported_at: "2026-12-14T06:00:00.000Z",
          deadline_at: "2026-12-20T06:00:00.000Z",
          attempts: 2,
          credits_returned: 0,
        },
      ],
      next_cursor: "next-1",
    }),
  };
});

const { default: WorkerDeskPage } = await import("./page");
const render = async (sp: Record<string, string> = {}) =>
  renderToStaticMarkup(await WorkerDeskPage({ searchParams: Promise.resolve(sp) }));

/** UI revamp P2c — the worker desk queue is the console's data grid. */
describe("the worker desk queue on the data grid", () => {
  it("is a list page whose grid opens each case from its whole row", async () => {
    const html = await render();
    expect(html).toContain('<div class="page page--list">');
    expect(html).toContain('<table class="table grid__table"');
    expect(html).toContain(
      '<a class="grid__link" aria-label="Case cccc…0001" href="/desk/reach-cases/cccccccc-0000-4000-8000-000000000001">',
    );
    // The company keeps its own link beside the row's.
    expect(html).toContain('href="/companies/8a110000-0001-4a00-8000-000000000001"');
  });

  it("sets its counts and dates at the column's end, and pages with the keyset pager", async () => {
    const html = await render({ status: "resolved" });
    expect(html).toContain(
      '<th scope="col" class="grid__cell--num"><span class="grid__head">Attempts</span></th>',
    );
    expect(html).toContain('<td class="grid__cell--num">2</td>');
    expect(html).toContain('<time dateTime="2026-12-14T06:00:00.000Z"');
    expect(html).toContain('href="/desk/reach-cases?status=resolved&amp;cursor=next-1"');
  });
});
