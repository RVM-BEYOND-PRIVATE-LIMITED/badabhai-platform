import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { Button, Checkbox, Input, Select } from "../../../components/ds";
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
const updateCompanyProfileAction = vi.fn();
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
  updateCompanyProfileAction: (i: unknown) => updateCompanyProfileAction(i),
}));

const { CompanyProfileForm } = await import("./company-profile-form");
const {
  COMPANY_PROFILE_DUPLICATE_GSTIN,
  COMPANY_PROFILE_SAVE_ERROR,
  COMPANY_PROFILE_SAVED,
  COMPANY_PROFILE_UPDATED,
} = await import("./company-profile-messages");
const { GSTIN_FORMAT_MESSAGE } = await import("../../../lib/contracts");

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
  contact: {
    gst_number: "22AAAAA0000A1Z5",
    company_phone_last4: "3210",
    company_email: "hello@acme.example",
    contact_person: "Asha Rao",
    address: "12 MG Road",
  },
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

type CompanyProfileFormPropsForTest = {
  kind: "employer" | "agent";
  profile: CompanyProfile;
  successHref?: string;
  mode?: "create" | "edit";
  onCancel?: () => void;
  onSaved?: (profile: CompanyProfile) => void;
};

function render(
  values: Partial<Values>,
  props: CompanyProfileFormPropsForTest = {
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

/** A label's text as it reads on screen: the pieces joined as written (no added spaces). */
function inlineText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(inlineText).join("");
  const el = node as ReactElement<{ children?: ReactNode }>;
  return el.props ? inlineText(el.props.children) : "";
}

function submit(tree: ReactElement) {
  const handler = p(tree).onSubmit as (e: { preventDefault: () => void }) => void;
  handler({ preventDefault: () => {} });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  useState.mockClear();
  useTransition.mockClear();
  saveCompanyProfileAction.mockReset().mockResolvedValue({ ok: true, profile: PROFILE });
  updateCompanyProfileAction.mockReset().mockResolvedValue({ ok: true, profile: PROFILE });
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
    expect(inlineText(p(terms).label as ReactNode)).toContain("terms and privacy policy");
  });

  it("#3178 · the terms box links the terms and the privacy policy, each in a new tab", () => {
    const tree = render({});
    const label = p(findAll(tree, Checkbox)[0]!).label as ReactNode;
    const links = findAll(label, "a");
    expect(links.map((a) => [inlineText(p(a).children as ReactNode), p(a).href])).toEqual([
      ["terms", "/site/terms"],
      ["privacy policy", "/site/privacy"],
    ]);
    for (const a of links) {
      expect(p(a).target).toBe("_blank");
      expect(String(p(a).rel)).toContain("noopener");
    }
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

  it("#3178 — GSTIN is OPTIONAL: blank registers without one (no field error, no key sent)", async () => {
    submit(render({ gstNumber: "   " }));
    await flush();
    expect(saveCompanyProfileAction).toHaveBeenCalledTimes(1);
    const body = saveCompanyProfileAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(body).not.toHaveProperty("gst_number");
    expect(body).toMatchObject({ phone: "+919876543210", terms_accepted: true });
  });

  it("#3178 — a typed GSTIN is checked in the browser, with its message under the field", async () => {
    submit(render({ gstNumber: "22AAAAA0000A1Z" }));
    await flush();
    expect(saveCompanyProfileAction).not.toHaveBeenCalled();
    // Slot 1 is the field errors (values, fieldErrors, error).
    const setFieldErrors = useState.mock.results[1]!.value[1] as ReturnType<typeof vi.fn>;
    expect(setFieldErrors).toHaveBeenCalledWith(
      expect.objectContaining({ gstNumber: GSTIN_FORMAT_MESSAGE }),
    );
  });

  it("#3178 — spaces and lower case are read the API's way", async () => {
    submit(render({ gstNumber: " 22aa aaa0000a1z5 " }));
    await flush();
    expect(saveCompanyProfileAction).toHaveBeenCalledWith(
      expect.objectContaining({ gst_number: "22AAAAA0000A1Z5" }),
    );
  });

  it("#3178 — the GSTIN field says it is optional", () => {
    const gstin = findAll(render({}), Input).find((el) => p(el).id === "company-profile-gstin")!;
    expect(p(gstin).optional).toBe(true);
    expect(String(p(gstin).hint)).toMatch(/no GST registration/);
  });

  it("#3178 — a server refusal that names the GSTIN lands under the GSTIN field", async () => {
    saveCompanyProfileAction.mockResolvedValueOnce({
      ok: false,
      duplicateGstin: false,
      error: GSTIN_FORMAT_MESSAGE,
      field: "gst_number",
    });
    submit(render({}));
    await flush();
    const setFieldErrors = useState.mock.results[1]!.value[1] as ReturnType<typeof vi.fn>;
    const update = setFieldErrors.mock.calls.at(-1)![0] as (prev: object) => object;
    expect(update({})).toEqual({ gstNumber: GSTIN_FORMAT_MESSAGE });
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

const EDIT_VALUES: Values = {
  gstNumber: "22AAAAA0000A1Z5",
  phone: "",
  contactPerson: "Asha Rao",
  address: "12 MG Road",
  website: "https://acme.example",
  email: "hello@acme.example",
  hqCity: "Pune",
  hqState: "Maharashtra",
  industry: "Manufacturing",
  companySize: "51-200",
  hiringLocations: "Pune",
  agencyType: "",
  operatingCities: "",
  recruiterCount: "",
  termsAccepted: true,
};

describe("CompanyProfileForm — edit mode (#3109)", () => {
  it("prefills the GSTIN / contact / email / address and shows the masked current phone", () => {
    stateCursor = 0;
    stateQueue = [];
    const tree = CompanyProfileForm({
      kind: "employer",
      profile: PROFILE,
      mode: "edit",
    }) as ReactElement;
    const byId = (id: string) => findAll(tree, Input).find((el) => p(el).id === id);
    expect(p(byId("company-profile-gstin")!).value).toBe("22AAAAA0000A1Z5");
    expect(p(byId("company-profile-contact")!).value).toBe("Asha Rao");
    expect(p(byId("company-profile-email")!).value).toBe("hello@acme.example");
    expect(p(byId("company-profile-address")!).value).toBe("12 MG Road");
    expect(p(byId("company-profile-phone")!).value).toBe("");
    expect(String(p(byId("company-profile-phone")!).hint)).toContain("•••• 3210");
    // No terms gate on an edit.
    expect(findAll(tree, Checkbox)).toHaveLength(0);
  });

  it("submits a partial PATCH with ONLY the changed field", async () => {
    submit(
      render(
        { ...EDIT_VALUES, hqCity: "Mumbai" },
        { kind: "employer", profile: PROFILE, mode: "edit" },
      ),
    );
    await flush();
    expect(updateCompanyProfileAction).toHaveBeenCalledTimes(1);
    expect(updateCompanyProfileAction).toHaveBeenCalledWith({ hq_city: "Mumbai" });
    expect(saveCompanyProfileAction).not.toHaveBeenCalled();
  });

  it("#3178 · a phone written the usual way is accepted and sent as E.164 (create and edit)", async () => {
    for (const typed of ["98765 43210", "09876543210", "+91 98765 43210"]) {
      saveCompanyProfileAction.mockClear();
      submit(render({ phone: typed }));
      await flush();
      expect(saveCompanyProfileAction).toHaveBeenCalledWith(
        expect.objectContaining({ phone: "+919876543210" }),
      );

      updateCompanyProfileAction.mockClear();
      submit(render({ ...EDIT_VALUES, phone: typed }, { kind: "employer", profile: PROFILE, mode: "edit" }));
      await flush();
      expect(updateCompanyProfileAction).toHaveBeenCalledWith({ phone: "+919876543210" });
    }
  });

  it("#3178 · a phone that is not a mobile number is still refused before the action runs", async () => {
    submit(render({ phone: "12345" }));
    await flush();
    expect(saveCompanyProfileAction).not.toHaveBeenCalled();
  });

  it("a blank phone is not sent (the current number stays)", async () => {
    submit(
      render(
        { ...EDIT_VALUES, hqState: "Gujarat" },
        { kind: "employer", profile: PROFILE, mode: "edit" },
      ),
    );
    await flush();
    const body = updateCompanyProfileAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(body.phone).toBeUndefined();
    expect(body).toEqual({ hq_state: "Gujarat" });
  });

  it("#3178 — clearing the GSTIN removes it (PATCH gst_number: null)", async () => {
    submit(
      render({ ...EDIT_VALUES, gstNumber: "" }, { kind: "employer", profile: PROFILE, mode: "edit" }),
    );
    await flush();
    expect(updateCompanyProfileAction).toHaveBeenCalledWith({ gst_number: null });
  });

  it("#3178 — the same GSTIN re-typed with spaces is not a change", async () => {
    submit(
      render(
        { ...EDIT_VALUES, gstNumber: "22aaaaa0000a1z5 ", hqCity: "Mumbai" },
        { kind: "employer", profile: PROFILE, mode: "edit" },
      ),
    );
    await flush();
    expect(updateCompanyProfileAction).toHaveBeenCalledWith({ hq_city: "Mumbai" });
  });

  it("on success shows the updated toast, re-reads the profile and refreshes", async () => {
    const saved = { ...PROFILE, hq_city: "Mumbai" };
    updateCompanyProfileAction.mockResolvedValueOnce({ ok: true, profile: saved });
    const onSaved = vi.fn();
    submit(
      render(
        { ...EDIT_VALUES, hqCity: "Mumbai" },
        { kind: "employer", profile: PROFILE, mode: "edit", onSaved },
      ),
    );
    await flush();
    expect(toastShow).toHaveBeenCalledWith({ tone: "success", message: COMPANY_PROFILE_UPDATED });
    expect(onSaved).toHaveBeenCalledWith(saved);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("Cancel discards the edit and returns to the summary", () => {
    const onCancel = vi.fn();
    const tree = render(
      { ...EDIT_VALUES },
      { kind: "employer", profile: PROFILE, mode: "edit", onCancel },
    );
    const buttons = findAll(tree, Button);
    const cancel = buttons.find((b) => textOf(b).trim() === "Cancel")!;
    expect(cancel).toBeDefined();
    expect(textOf(buttons.find((b) => textOf(b).trim() === "Save changes")!)).toContain(
      "Save changes",
    );
    (p(cancel).onClick as () => void)();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("CompanyProfileForm — a dropped connection (the action's promise rejects)", () => {
  /** The next render's transition, captured: React drops `pending` once its promise settles. */
  function captureTransition(): () => unknown {
    let run: unknown;
    useTransition.mockImplementationOnce(() => [false, (cb) => void (run = cb())]);
    return () => run;
  }
  const setter = (slot: number) => useState.mock.results[slot]!.value[1] as ReturnType<typeof vi.fn>;

  it("registration: the neutral save error, and nothing typed is cleared", async () => {
    saveCompanyProfileAction.mockRejectedValue(new TypeError("Failed to fetch"));
    const run = captureTransition();
    submit(render({}));
    await expect(run()).resolves.toBeUndefined();
    // Slots: values, fieldErrors, error. The values are never written (a success clears PII).
    expect(setter(2)).toHaveBeenLastCalledWith(COMPANY_PROFILE_SAVE_ERROR);
    expect(setter(0)).not.toHaveBeenCalled();
    expect(toastShow).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();

    const tree = render({}, { kind: "employer", profile: PROFILE }, COMPANY_PROFILE_SAVE_ERROR);
    expect(textOf(tree)).toContain(COMPANY_PROFILE_SAVE_ERROR);
    const byId = (id: string) => findAll(tree, Input).find((el) => p(el).id === id);
    expect(p(byId("company-profile-gstin")!).value).toBe(VALID.gstNumber);
    expect(p(byId("company-profile-contact")!).value).toBe(VALID.contactPerson);
    const save = findAll(tree, Button).find((b) => p(b).type === "submit")!;
    expect(p(save).disabled).toBe(false);
  });

  it("edit: the neutral save error, the edits kept, nothing re-read", async () => {
    updateCompanyProfileAction.mockRejectedValue(new TypeError("Failed to fetch"));
    const onSaved = vi.fn();
    const run = captureTransition();
    submit(
      render(
        { ...EDIT_VALUES, hqCity: "Mumbai" },
        { kind: "employer", profile: PROFILE, mode: "edit", onSaved },
      ),
    );
    await expect(run()).resolves.toBeUndefined();
    expect(setter(2)).toHaveBeenLastCalledWith(COMPANY_PROFILE_SAVE_ERROR);
    expect(setter(0)).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(toastShow).not.toHaveBeenCalled();
  });
});
