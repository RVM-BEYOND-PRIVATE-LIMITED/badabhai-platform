import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The campus-drive contact erasure screen (#3156).
 *
 * It is a small screen whose correctness lives mostly in what it does NOT show: the contact's
 * name and phone never reach it (the route returns ids only), so the form may ask for the id
 * and a reason and nothing else. The gate is `manage_companies`, the route's own guard.
 */

const stub = vi.hoisted(() => ({ gates: [] as string[] }));

vi.mock("../../../../lib/auth", () => ({
  requireCapability: async (capability: string) => {
    stub.gates.push(capability);
    return { adminId: "a-1", role: "ops_admin", capabilities: [capability] };
  },
}));

const { default: EraseDriveContactPage } = await import("./page");

beforeEach(() => {
  stub.gates.length = 0;
});

const render = async () =>
  renderToStaticMarkup(await EraseDriveContactPage());

describe("the campus-drive contact erasure screen", () => {
  it("gates on manage_companies, the route's own capability", async () => {
    await render();
    expect(stub.gates).toEqual(["manage_companies"]);
  });

  it("asks for the request id and a reason, with the reason's limits", async () => {
    const out = await render();
    expect(out).toContain("Erase a drive-request contact");
    expect(out).toContain("Drive request id");
    expect(out).toContain("Reason");
    expect(out).toContain("15 is the minimum");
    expect(out).toContain("No phone, email or other ID number");
  });

  it("offers exactly two fields — the request id and the reason — and no contact details", async () => {
    const out = await render();
    expect(out.match(/class="field__label"/g)?.length).toBe(2);
    expect(out).not.toMatch(/name="(contact|name|phone|email)"/i);
  });
});
