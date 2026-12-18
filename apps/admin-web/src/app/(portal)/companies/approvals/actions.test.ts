import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3286 — the check in front of every approval decision. The queue on screen can be hours old, and
 * the PATCH behind it overwrites whatever it finds, or creates a record where there is none.
 */
const getCompany = vi.fn();
const updateCompanyAction = vi.fn();
vi.mock("../../../../lib/companies", () => ({ getCompany: (id: string) => getCompany(id) }));
vi.mock("../../../../lib/describe-admin-error", () => ({
  describeAdminActionError: (err: unknown) => `described: ${(err as Error).message}`,
}));
vi.mock("../actions", () => ({
  updateCompanyAction: (...args: unknown[]) => updateCompanyAction(...args),
}));

const { decideCompanyApprovalAction } = await import("./actions");

const ID = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";
const REASON = {
  reasonCode: "verification_review",
  reasonText: "The GST certificate matches the company.",
} as const;
const company = (over: Record<string, unknown> = {}) => ({
  id: ID,
  status: "active",
  verification_status: "pending",
  has_profile: true,
  contact: { gst_number: "27AAPFU0939F1ZV", phone: "+919876543210" },
  ...over,
});

beforeEach(() => {
  getCompany.mockReset();
  updateCompanyAction.mockReset();
  getCompany.mockResolvedValue(company());
  updateCompanyAction.mockResolvedValue({ ok: true, changed: true, message: "Company record saved." });
});

describe("a company that still waits", () => {
  it.each(["verified", "rejected", "suspended"] as const)("stores %s with the reason, and nothing else", async (decision) => {
    const outcome = await decideCompanyApprovalAction(ID, decision, REASON);
    expect(getCompany).toHaveBeenCalledWith(ID);
    expect(updateCompanyAction.mock.calls).toEqual([[ID, { verification_status: decision }, REASON]]);
    expect(outcome).toMatchObject({ ok: true, changed: true, standing: decision });
  });

  it("is decided whatever its account status, short of archived", async () => {
    for (const status of ["pending", "suspended"]) {
      getCompany.mockResolvedValue(company({ status }));
      expect(await decideCompanyApprovalAction(ID, "rejected", REASON)).toMatchObject({ changed: true });
    }
  });

  it("sends none of the record it read to the browser", async () => {
    const outcome = await decideCompanyApprovalAction(ID, "verified", REASON);
    expect(JSON.stringify(outcome)).not.toMatch(/27AAPFU0939F1ZV|9876543210/);
  });
});

describe("nothing is written", () => {
  it.each(["verified", "rejected", "suspended"] as const)(
    "for a company with no details: %s would create the record its registration waits for",
    async (decision) => {
      getCompany.mockResolvedValue(company({ has_profile: false }));
      const outcome = await decideCompanyApprovalAction(ID, decision, REASON);
      expect(outcome).toMatchObject({ ok: true, changed: false, standing: "unregistered" });
      expect(updateCompanyAction).not.toHaveBeenCalled();
    },
  );

  it.each(["verified", "rejected", "suspended"])("over a decision already made (%s)", async (stored) => {
    getCompany.mockResolvedValue(company({ verification_status: stored }));
    const outcome = await decideCompanyApprovalAction(ID, "rejected", REASON);
    expect(outcome).toMatchObject({ ok: true, changed: false, standing: stored });
    expect(updateCompanyAction).not.toHaveBeenCalled();
  });

  it("for a company archived since the queue was read", async () => {
    getCompany.mockResolvedValue(company({ status: "archived" }));
    expect(await decideCompanyApprovalAction(ID, "verified", REASON)).toMatchObject({
      changed: false,
      standing: "archived",
    });
    expect(updateCompanyAction).not.toHaveBeenCalled();
  });

  it("when the check itself fails", async () => {
    getCompany.mockRejectedValue(new Error("503"));
    expect(await decideCompanyApprovalAction(ID, "verified", REASON)).toEqual({
      ok: false,
      error: "described: 503",
    });
    expect(updateCompanyAction).not.toHaveBeenCalled();
  });

  it("for a status that is not one of the three decisions", async () => {
    const outcome = await decideCompanyApprovalAction(ID, "pending" as never, REASON);
    expect(outcome.ok).toBe(false);
    expect(getCompany).not.toHaveBeenCalled();
    expect(updateCompanyAction).not.toHaveBeenCalled();
  });
});

it("passes the API's refusal of the write through", async () => {
  updateCompanyAction.mockResolvedValue({ ok: false, error: "Not allowed." });
  expect(await decideCompanyApprovalAction(ID, "verified", REASON)).toEqual({
    ok: false,
    error: "Not allowed.",
  });
});
