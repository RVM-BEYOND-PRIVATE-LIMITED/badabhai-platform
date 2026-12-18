import { describe, expect, it } from "vitest";
import {
  COMPANY_APPROVAL_DECISIONS,
  companyApprovalCopy,
  companyApprovalMessage,
  companyApprovalReasons,
} from "./company-approval";
import { COMPANY_REASON_CODES, COMPANY_VERIFICATION_STATUSES } from "./company-vocabulary";

/** #3286 — what each decision stores, offers and promises. */
const EMPLOYER = { subject: "Acme Fabrication", kind: "employer", status: "active" } as const;
const AGENCY = { subject: "Bharat Staffing", kind: "agent", status: "active" } as const;

describe("company approval decisions", () => {
  it("are every stored status except the one a company starts in", () => {
    expect([...COMPANY_APPROVAL_DECISIONS].sort()).toEqual(
      COMPANY_VERIFICATION_STATUSES.filter((s) => s !== "pending").sort(),
    );
  });

  it("read as Approve, Reject and Suspend, in that order", () => {
    expect(COMPANY_APPROVAL_DECISIONS.map((d) => companyApprovalCopy(d, EMPLOYER).action)).toEqual([
      "Approve",
      "Reject",
      "Suspend",
    ]);
  });

  it("offer only reasons the API accepts, never the one about archiving", () => {
    for (const decision of COMPANY_APPROVAL_DECISIONS) {
      const codes = companyApprovalReasons(decision).map((r) => r.value);
      expect(codes.length).toBeGreaterThan(1);
      for (const code of codes) expect(COMPANY_REASON_CODES).toContain(code);
      expect(codes).not.toContain("archived_in_error");
    }
  });
});

describe("what the dialogs promise (with the approval gate on)", () => {
  it("Approve says the company can publish and its open jobs come back; campus drives only for an employer", () => {
    for (const company of [EMPLOYER, AGENCY]) {
      const { description } = companyApprovalCopy("verified", company);
      expect(description).toContain("can publish");
      expect(description).toContain("open jobs are visible to workers and students again");
    }
    expect(companyApprovalCopy("verified", EMPLOYER).description).toContain("campus drives");
    expect(companyApprovalCopy("verified", AGENCY).description).not.toContain("campus drives");
    expect(companyApprovalCopy("verified", AGENCY).confirmLabel).toBe("Approve agency");
  });

  it("Reject and Suspend say publishing stops and open jobs are hidden until approval, while sign-in stays", () => {
    for (const decision of ["rejected", "suspended"] as const) {
      for (const company of [EMPLOYER, AGENCY]) {
        const { description } = companyApprovalCopy(decision, company);
        expect(description).toContain("can still sign in");
        expect(description).toContain("cannot publish");
        expect(description).toContain("open jobs are hidden from workers and students");
        expect(description).toContain("until you approve it again");
        expect(description).not.toContain("carry on");
        expect(description).not.toContain("Suspend or Archive");
      }
    }
  });

  it("Suspend is never mistaken for suspending the account", () => {
    const copy = companyApprovalCopy("suspended", EMPLOYER);
    expect(copy.title).toBe("Suspend the approval of Acme Fabrication?");
    expect(copy.confirmLabel).toBe("Suspend approval");
    expect(copy.description).toContain("the approval, not the account");
  });

  it("an account that is already suspended stays so, whatever is decided", () => {
    for (const decision of COMPANY_APPROVAL_DECISIONS) {
      const { description } = companyApprovalCopy(decision, { ...EMPLOYER, status: "suspended" });
      expect(description).toContain("The account stays suspended");
      expect(description).not.toMatch(/carry on|campus drives|welcome credits/);
    }
  });
});

describe("what the toast says", () => {
  it("what was stored", () => {
    expect(companyApprovalMessage("Acme", "verified", true)).toBe("Acme is approved.");
    expect(companyApprovalMessage("Acme", "rejected", true)).toBe("Acme is rejected.");
    expect(companyApprovalMessage("Acme", "suspended", true)).toBe("The approval of Acme is suspended.");
  });

  it("or that nothing was, and why", () => {
    expect(companyApprovalMessage("Acme", "rejected", false)).toBe(
      "Acme was already rejected, so nothing was saved.",
    );
    for (const standing of ["unregistered", "archived", "suspended"] as const) {
      expect(companyApprovalMessage("Acme", standing, false)).toContain("nothing was saved");
    }
  });
});
