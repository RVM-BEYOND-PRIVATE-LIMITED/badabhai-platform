import { beforeEach, describe, expect, it, vi } from "vitest";
import { PayerForbiddenError } from "../../../../lib/payer-errors";
import { companyApprovalBlockedMessage } from "../../../../lib/company-approval-messages";

const requirePayer = vi.fn();
const createManagedHiringOrder = vi.fn();
const requestManagedHiringCallback = vi.fn();

vi.mock("../../../../lib/auth", () => ({ requirePayer: () => requirePayer() }));
vi.mock("../../../../lib/managed-hiring", () => ({
  createManagedHiringOrder: (input: unknown) => createManagedHiringOrder(input),
  requestManagedHiringCallback: (id: unknown) => requestManagedHiringCallback(id),
}));

const { buyManagedHiringAction } = await import("./managed-hiring-actions");

const JOB = "bbbb2222-0000-4000-8000-000000000001";
const INPUT = { jobPostingId: JOB, expectedPriceInr: 5999, idempotencyKey: "key-1" };

beforeEach(() => {
  requirePayer.mockReset().mockResolvedValue({ payerId: "p" });
  createManagedHiringOrder.mockReset();
  requestManagedHiringCallback.mockReset();
});

describe("buyManagedHiringAction — #3285/#3290 company approval gate", () => {
  it.each(["pending", "rejected", "suspended"] as const)(
    "a %s approval refusal says why Managed Hiring cannot be bought",
    async (status) => {
      createManagedHiringOrder.mockRejectedValueOnce(
        new PayerForbiddenError("/payer/managed-hiring/orders", "company_not_approved", [], null, status),
      );
      const res = await buyManagedHiringAction(INPUT);
      expect(res).toEqual({ ok: false, error: companyApprovalBlockedMessage(status) });
    },
  );

  it("a non-approval failure keeps the existing retry copy", async () => {
    createManagedHiringOrder.mockRejectedValueOnce(new Error("down"));
    const res = await buyManagedHiringAction(INPUT);
    expect(res).toEqual({
      ok: false,
      error: "Managed Hiring checkout could not be prepared. Re-read the quote and retry.",
    });
  });
});
