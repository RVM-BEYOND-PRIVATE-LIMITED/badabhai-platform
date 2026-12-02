import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { Checkbox, Input, Select } from "../../../components/ds";
import type { CompanyProfile } from "../../../lib/contracts";

/**
 * Company-profile form (#3098) — node-env element-walk tests (the account-form sibling).
 * State is injected through a `useState` call-order seed; `useTransition` runs immediately.
 *
 * Asserts: employer vs agency fields; NON-PII prefill (GSTIN/phone/contact stay blank);
 * client validation blocks a save; the submit body is normalised (uppercase GSTIN, comma lists
 * split); a duplicate-GSTIN 409 keeps its message; and success shows the portal toast + refreshes.
 */

const saveCompanyProfileAction = vi.fn();
const refresh = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
const toastShow = vi.hoisted(() => vi.fn());

let stateQueue: unknown[] = [];
let stateCursor = 0;
const useState = vi.fn((initial: unknown) => {
  const i = stateCursor++;
  const seeded = i < stateQueue.length ? stateQueue[i] : initial;
  return [seeded, vi.fn()] as [unknown, (v: unknown) => void];
});
const useTransition = vi.fn((): [boolean, (cb: () => void) => void] => [false, (cb) => cb()]);

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (i: unknown) => useState(i),
    useTransition: () => useTransition(),
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../../../components/portal-navigation", () => ({
  usePortalNavigation: () => ({ pending: false, navigate: (href: string, o: unknown) => navigate(href, o) }),
}));
vi.mock("../../../components/ds/toast-provider", () => ({
  useToast: () => ({ show: (t: unknown) => toastShow(t), dismiss: () => {} }),
}));
vi.mock("./company-profile-actions", () => ({
  saveCompanyProfileAction: (i: unknown) => saveCompanyProfileAction(i),
}));

const { CompanyProfileForm } = await import("./company-profile-form");
const { COMPANY_PROFILE_DUPLICATE_GSTIN, COMPANY_PROFILE_SAVED } = await import(
  "./company-profile-messages"
);

const PROFILE: CompanyProfile = {
  has_profile: true,
  kind: "employer",
  verification_status: "pending",
  website: "https://acme.example",
  hq_city: "Pune",
  hq_state: "Maharashtra",
  industry: "Manufacturing",
  company_size: "51-200",
  hiring_locations: ["Pune"],
  agency_type: null,
  operating_cities: [],
  recruiter_count: null,
  has_gstin: true,
  has_company_contact: true,
  profile_updated_at: "2026-12-01T00:00:00.000Z",
};

const AGENT_PROFILE: CompanyProfile = {
  ...PROFILE,
  kind: "agent",
  industry: null,
  company_size: null,
  hiring_locations: [],
  agency_type: "placement_agency",
  operating_cities: ["Pune"],
  recruiter_count: 12,
};

interface Values {
  gstNumber: string;
  phone: string;
  contactPerson: string;
  address: string;
  website: string;
  email: string;
  hqCity: string;
  hqState: string;
  industry: string;
  companySize: string;
  hiringLocations: string;
  agencyType: string;
  operatingCities: string;
  recruiterCount: string;
  termsAccepted: boolean;
}

const VALID: Values = {
  gstNumber: "22aaaaa0000a1z5",
  phone: "+919876543210",
  contactPerson: "Asha Rao",
  address: "",
  website: "https://acme.example",
  email: "",
  hqCity: "Pune",
  hqState: "Maharashtra",
  industry: "Manufacturing",
  companySize: "51-200",
  hiringLocations: "Pune, Mumbai",
  agencyType: "",
  operatingCities: "",
  recruiterCount: "",
  termsAccepted: true,
};

function render(
  values: Partial<Values>,
  props: { kind: "employer" | "agent"; profile: CompanyProfile; successHref?: string } = {
    kind: "employer",
    profile: PROFILE,
  },
  error: string | null = null,
): ReactElement {
  stateQueue = [{ ...VALID, ...values }, {}, error];
  stateCursor = 0;
  return CompanyProfileForm(props) as ReactElement;
}

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  const el = node as ReactElement<{ children?: ReactNode }>;
  return el.props && "children" in el.props ? textOf(el.props.children) : "";
}

function findAll(node: ReactNode, type: unknown, acc: ReactElement[] = []): ReactElement[] {
  if (node === null || node === undefined || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    node.forEach((c) => findAll(c, type, acc));
    return acc;
  }
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (el.type === type) acc.push(el);
  if (el.props && "children" in el.props) findAll(el.props.children, type, acc);
  return acc;
}

const p = (el: ReactElement): Record<string, unknown> => el.props as Record<string, unknown>;

function submit(tree: ReactElement) {
  const handler = p(tree).onSubmit as (e: { preventDefault: () => void }) => void;
  handler({ preventDefault: () => {} });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  useState.mockClear();
  useTransition.mockClear();
  saveCompanyProfileAction.mockReset().mockResolvedValue({ ok: true, profile: PROFILE });
  refresh.mockReset();
  navigate.mockReset();
  toastShow.mockReset();
  (globalThis as { document?: unknown }).document = { getElementById: () => null };
});

describe("CompanyProfileForm — fields + prefill", () => {
  it("renders the employer fields and prefills only NON-PII values", () => {
    const tree = render({});
    const byId = (id: string) => findAll(tree, Input).find((el) => p(el).id === id);
    expect(p(byId("company-profile-gstin")!).value).toBe("22aaaaa0000a1z5");
    expect(p(byId("company-profile-hq-city")!).value).toBe("Pune");
    expect(p(byId("company-profile-industry")!).value).toBe("Manufacturing");
    const size = findAll(tree, Select).find((el) => p(el).id === "company-profile-size");
    expect(p(size!).value).toBe("51-200");
    const terms = findAll(tree, Checkbox)[0]!;
    expect(String(p(terms).label)).toContain("terms and privacy policy");
  });

  it("starts the write-only GSTIN/phone/contact/email fields blank in the PROFILE default", () => {
    // The default state is seeded from the profile (not VALID): PII must not be prefilled.
    stateCursor = 0;
    stateQueue = [];
    const tree = CompanyProfileForm({ kind: "employer", profile: PROFILE }) as ReactElement;
    const byId = (id: string) => findAll(tree, Input).find((el) => p(el).id === id);
    expect(p(byId("company-profile-gstin")!).value).toBe("");
    expect(p(byId("company-profile-phone")!).value).toBe("");
    expect(p(byId("company-profile-contact")!).value).toBe("");
    expect(p(byId("company-profile-email")!).value).toBe("");
    // Non-PII values are prefilled.
    expect(p(byId("company-profile-website")!).value).toBe("https://acme.example");
  });

  it("renders the agency fields for an agent profile (and no employer-only fields)", () => {
    const tree = render(
      {
        agencyType: "placement_agency",
        operatingCities: "Pune",
        recruiterCount: "12",
      },
      { kind: "agent", profile: AGENT_PROFILE },
    );
    const type = findAll(tree, Select).find((el) => p(el).id === "company-profile-agency-type");
    expect(p(type!).value).toBe("placement_agency");
    expect(
      findAll(tree, Input).some((el) => p(el).id === "company-profile-industry"),
    ).toBe(false);
    expect(
      findAll(tree, Input).find((el) => p(el).id === "company-profile-recruiter-count")?.props,
    ).toBeDefined();
  });
});

describe("CompanyProfileForm — validation + submit body", () => {
  it("blocks a save when required fields are missing (no action call)", async () => {
    const tree = render({ gstNumber: "NOPE", termsAccepted: false });
    submit(tree);
    await flush();
    expect(saveCompanyProfileAction).not.toHaveBeenCalled();
    expect(textOf(tree)).toBeDefined();
    const checkbox = findAll(tree, Checkbox)[0]!;
    expect(p(checkbox).checked).toBe(false);
  });

  it("normalises the body: uppercase GSTIN, split city lists, omitted blank optional PII", async () => {
    submit(render({}));
    await flush();
    expect(saveCompanyProfileAction).toHaveBeenCalledTimes(1);
    expect(saveCompanyProfileAction).toHaveBeenCalledWith(
      expect.objectContaining({
        gst_number: "22AAAAA0000A1Z5",
        phone: "+919876543210",
        contact_person: "Asha Rao",
        hq_city: "Pune",
        hq_state: "Maharashtra",
        company_size: "51-200",
        hiring_locations: ["Pune", "Mumbai"],
        terms_accepted: true,
      }),
    );
    const body = saveCompanyProfileAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(body.address).toBeUndefined();
    expect(body.email).toBeUndefined();
  });

  it("shows the resend-friendly duplicate-GSTIN message on a 409 and keeps the form usable", async () => {
    saveCompanyProfileAction.mockResolvedValueOnce({
      ok: false,
      duplicateGstin: true,
      error: COMPANY_PROFILE_DUPLICATE_GSTIN,
    });
    submit(render({}));
    await flush();
    expect(saveCompanyProfileAction).toHaveBeenCalledTimes(1);
    const withError = render({}, { kind: "employer", profile: PROFILE }, COMPANY_PROFILE_DUPLICATE_GSTIN);
    expect(textOf(withError)).toContain("already registered");
  });

  it("on success uses the portal toast and refreshes the server page", async () => {
    submit(render({}));
    await flush();
    expect(toastShow).toHaveBeenCalledWith({ tone: "success", message: COMPANY_PROFILE_SAVED });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("#3103 — successes with a successHref continue through the cued navigation, not a bare refresh", async () => {
    submit(
      render({}, { kind: "employer", profile: PROFILE, successHref: "/dashboard" }),
    );
    await flush();
    expect(navigate).toHaveBeenCalledWith("/dashboard", {
      pendingLabel: "Dashboard",
      replace: true,
      refresh: true,
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});
