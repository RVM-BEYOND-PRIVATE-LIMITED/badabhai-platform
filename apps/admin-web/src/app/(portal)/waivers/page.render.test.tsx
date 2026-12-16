import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * /waivers (#2750, #2992): the gate, and each waiver's end date — the day, "Runs until cleared"
 * for an open-ended one, and an "Ended" badge once its last day has passed.
 */
const stub = vi.hoisted(() => ({
  gate: vi.fn(),
  waivers: [] as Record<string, unknown>[],
}));

vi.mock("../../../lib/auth", () => ({
  requireCapability: async (capability: string) => {
    stub.gate(capability);
    return { adminId: "a-1", role: "super_admin", capabilities: [capability] };
  },
}));
vi.mock("../../../lib/admin-http", () => ({
  isAdminRequestError: () => false,
}));
vi.mock("../../../lib/waivers", () => ({
  getWaivers: async () => ({ waivers: stub.waivers, next_cursor: null }),
}));

const { default: WaiversPage, metadata } = await import("./page");

const COMPANY = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";
const REASON = "Placement team waived the contact cost for this drive.";

const waiver = (over: Record<string, unknown> = {}) => ({
  waiver_id: "w-1",
  scope: "company",
  company_id: COMPANY,
  posting_id: null,
  active: true,
  source: "admin",
  set_by_ref: "a-1",
  set_by_label: "Asha",
  reason: REASON,
  set_at: "2026-11-20T08:00:00.000Z",
  cleared_at: null,
  cleared_by_ref: null,
  cleared_by_label: null,
  clear_reason: null,
  waived_opens: 2,
  ends_on: null,
  ended: false,
  ...over,
});

const render = async () =>
  renderToStaticMarkup(await WaiversPage({ searchParams: Promise.resolve({}) }));

beforeEach(() => {
  stub.gate.mockReset();
  stub.waivers = [waiver()];
});

describe("the gate and the title", () => {
  it("requires manage_waivers and names the tab", async () => {
    await render();
    expect(stub.gate).toHaveBeenCalledWith("manage_waivers");
    expect(metadata.title).toBe("Waivers");
  });
});

describe("the list is the console's data grid (UI revamp P2c)", () => {
  it("draws the grid on a list page, the waived opens at the column's end, no row link", async () => {
    const html = await render();
    expect(html).toContain('<div class="page page--list">');
    expect(html).toContain('<table class="table grid__table"');
    expect(html).toContain('<th scope="col" class="grid__cell--num"><span class="grid__head">Opens</span></th>');
    // A waiver has no page of its own; the company and the job keep their links.
    expect(html).not.toContain('class="grid__link"');
  });
});

describe("the ends column", () => {
  it("renders the column", async () => {
    const html = await render();
    expect(html).toContain(">Ends<");
  });

  it("says an open-ended waiver runs until cleared", async () => {
    const html = await render();
    expect(html).toContain("Runs until cleared");
  });

  it("shows the end date when there is one", async () => {
    stub.waivers = [waiver({ ends_on: "2026-12-31" })];
    const html = await render();
    expect(html).toContain("2026-12-31");
    expect(html).not.toContain("Runs until cleared");
  });

  it("shows an Ended badge once the last day has passed", async () => {
    stub.waivers = [waiver({ ends_on: "2026-11-19", ended: true })];
    const html = await render();
    expect(html).toContain("Ended");
    expect(html).not.toContain(">In force<");
  });

  it("keeps Cleared for a waiver cleared before its end date passed", async () => {
    stub.waivers = [
      waiver({
        active: false,
        cleared_at: "2026-11-18T08:00:00.000Z",
        clear_reason: "Drive cancelled by the placement team",
        ends_on: "2026-11-19",
        ended: true,
      }),
    ];
    const html = await render();
    expect(html).toContain("Cleared");
    expect(html).toContain("Drive cancelled by the placement team");
    expect(html).not.toContain("Ended");
  });

  it("keeps In force for an active waiver with no end date", async () => {
    const html = await render();
    expect(html).toContain("In force");
    expect(html).not.toContain("Ended");
  });
});
