import { beforeEach, describe, expect, it, vi } from "vitest";

/** #3274 — what the "Post for a company" form's Server Actions send, and what they refuse. */
const adminFetch = vi.fn();

class FakeRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

vi.mock("../../../../../lib/admin-http", () => ({
  adminFetch: (...a: unknown[]) => adminFetch(...a),
  isAdminRequestError: (e: unknown) => e instanceof FakeRequestError,
  isAdminUnauthorized: () => false,
  isAdminForbidden: () => false,
}));

const { createStaffPostingAction, searchPostableCompaniesAction } = await import("./actions");

const COMPANY = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";
const form = {
  companyId: COMPANY,
  orgLabel: "Acme Tools",
  roleTitle: "CNC Turner",
  reasonCategory: "other",
  reasonText: "The company asked us to post it.",
};

beforeEach(() => {
  adminFetch.mockReset();
});

describe("createStaffPostingAction", () => {
  const sent = () => (adminFetch.mock.calls[0]![1] as { body: Record<string, unknown> }).body;

  it("sends the chosen trade to the API: a draft without one can never be published", async () => {
    adminFetch.mockResolvedValueOnce({ posting_id: "p-1", company_id: COMPANY, status: "draft" });
    const res = await createStaffPostingAction({ ...form, roleKind: "cnc_turner" });
    expect(sent()).toMatchObject({ company_id: COMPANY, role_kind: "cnc_turner" });
    expect(res).toMatchObject({ ok: true, postingId: "p-1" });
  });

  it("sends no trade when none was chosen", async () => {
    adminFetch.mockResolvedValueOnce({ posting_id: "p-1", company_id: COMPANY, status: "draft" });
    await createStaffPostingAction(form);
    expect(sent()).not.toHaveProperty("role_kind");
  });

  it("refuses a trade companies can't post, and sends nothing", async () => {
    expect((await createStaffPostingAction({ ...form, roleKind: "cnc_operator" })).ok).toBe(false);
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("says to choose a company when none is chosen", async () => {
    expect(await createStaffPostingAction({ ...form, companyId: "" })).toEqual({
      ok: false,
      error: "Choose a company.",
    });
  });
});

describe("searchPostableCompaniesAction", () => {
  const page = { items: [], page: 1, page_size: 25, total: 0, total_pages: 1, name_search_available: true };
  const path = () => String(adminFetch.mock.calls[0]![0]);

  it("searches by the trimmed name", async () => {
    adminFetch.mockResolvedValue(page);
    expect(await searchPostableCompaniesAction("  forge ")).toMatchObject({ ok: true });
    expect(path()).toContain("name=forge");
  });

  it("brings the newest companies back for an empty search", async () => {
    adminFetch.mockResolvedValue(page);
    await searchPostableCompaniesAction("   ");
    expect(path()).not.toContain("name=");
  });

  it("sends nothing for a name longer than the API takes", async () => {
    expect((await searchPostableCompaniesAction("x".repeat(101))).ok).toBe(false);
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("returns a refusal as a message, never a throw", async () => {
    adminFetch.mockRejectedValue(new FakeRequestError(503, "name keys unset"));
    const res = await searchPostableCompaniesAction("forge");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).not.toContain("keys");
  });
});
