import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";

/**
 * #3178 (P-34) — the compulsory company-registration step must never be a dead end: a company
 * with no GST registration, or a team invitee who signed in before accepting the invite, needs a
 * way out. The one exit is signing out (the same control as the set-password step), shown under
 * the form AND under the read-failure state. Node-env element walk of the async server page.
 */

const requirePayer = vi.fn();
const getCompanyProfile = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT:${to}`);
});
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));
vi.mock("../../lib/auth", () => ({ requirePayer: () => requirePayer(), payerAuth: vi.fn() }));
vi.mock("../../lib/payer-api", () => ({
  getCompanyProfile: () => getCompanyProfile(),
  submitCompanyProfile: vi.fn(),
  updateCompanyProfile: vi.fn(),
}));

const { default: OnboardingPage } = await import("./page");
const { SetPasswordSignOut } = await import("../set-password/set-password-signout");
const { CompanyProfileForm } = await import("../(portal)/account/company-profile-form");
const { RetryButton } = await import("../../components/retry-button");

const SESSION = {
  payerId: "11111111-1111-4111-8111-111111111111",
  displayLabel: "Acme",
  role: "employer",
  status: "active",
  registrationComplete: false,
};
const EMPTY_PROFILE = {
  has_profile: false,
  kind: "employer",
  verification_status: "pending",
  hiring_locations: [],
  operating_cities: [],
  has_gstin: false,
  has_company_contact: false,
  contact: null,
};

function all(node: ReactNode, acc: ReactElement<Record<string, unknown>>[] = []) {
  if (node === null || node === undefined || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    node.forEach((n) => all(n, acc));
    return acc;
  }
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  acc.push(el);
  if (el.props && "children" in el.props) all(el.props.children as ReactNode, acc);
  return acc;
}

beforeEach(() => {
  redirect.mockClear();
  requirePayer.mockReset().mockResolvedValue(SESSION);
  getCompanyProfile.mockReset().mockResolvedValue(EMPTY_PROFILE);
});

describe("onboarding — never a dead end (#3178, P-34)", () => {
  it("the registration form has a sign-out beside it", async () => {
    const tree = all((await OnboardingPage()) as ReactElement);
    expect(tree.filter((e) => e.type === CompanyProfileForm)).toHaveLength(1);
    expect(tree.filter((e) => e.type === SetPasswordSignOut)).toHaveLength(1);
  });

  it("a failed profile read still offers retry AND sign-out", async () => {
    getCompanyProfile.mockRejectedValue(new Error("down"));
    const tree = all((await OnboardingPage()) as ReactElement);
    expect(tree.some((e) => e.type === CompanyProfileForm)).toBe(false);
    expect(tree.some((e) => e.type === RetryButton)).toBe(true);
    expect(tree.filter((e) => e.type === SetPasswordSignOut)).toHaveLength(1);
  });

  it("a registered company is sent on (no form, no hold)", async () => {
    requirePayer.mockResolvedValue({ ...SESSION, registrationComplete: true, hasPassword: true });
    await expect(OnboardingPage()).rejects.toThrow("NEXT_REDIRECT:/dashboard");
    expect(getCompanyProfile).not.toHaveBeenCalled();
  });
});
