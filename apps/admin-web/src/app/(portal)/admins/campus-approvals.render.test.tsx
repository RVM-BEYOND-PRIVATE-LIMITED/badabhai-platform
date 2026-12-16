import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("./actions", () => ({ approveCampusAdminAction: vi.fn() }));

const { CampusApprovals } = await import("./campus-approvals");

/** UI revamp P2d — the Campus approvals panel draws the console's data grid. */
describe("Campus admins waiting for approval", () => {
  const html = renderToStaticMarkup(
    <CampusApprovals
      rows={[
        {
          adminId: "ad-1",
          name: "Asha Ops",
          campusRoleLabel: "Placement officer",
          roleLabel: "Ops admin",
          linkedAt: "2026-12-14T06:00:00.000Z",
        },
        {
          adminId: "ad-2",
          name: null,
          campusRoleLabel: "Coordinator",
          roleLabel: "Support",
          linkedAt: "2026-12-15T06:00:00.000Z",
        },
      ]}
    />,
  );

  it("is a small fixed grid: the person labels the row, no column chooser", () => {
    expect(html).toContain('<table class="table grid__table"');
    expect(html).toContain('<caption class="sr-only">Campus admins waiting for approval</caption>');
    expect(html).toContain('<th class="table__rowhead grid__cell--truncate" scope="row">');
    expect(html).not.toContain(">Columns<");
  });

  it("dates are an IST day with the exact time on hover; a withheld name says so", () => {
    expect(html).toContain('<time dateTime="2026-12-14T06:00:00.000Z"');
    expect(html).toContain("Name withheld");
  });

  it("each row keeps its own Approve button", () => {
    expect(html.match(/>Approve</g)).toHaveLength(2);
  });
});
