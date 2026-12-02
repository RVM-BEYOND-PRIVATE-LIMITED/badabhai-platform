import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { Button } from "../../../components/ds";
import type { CompanyProfile } from "../../../lib/contracts";

/**
 * #3109 — the Account company-profile panel. Default is a READ-ONLY SUMMARY of what the company
 * submitted (phone masked); "Edit details" swaps in the prefil-led form, and a successful save
 * swaps back to the summary with the re-read profile.
 */

const { CompanyProfileFormMock } = vi.hoisted(() => ({
  CompanyProfileFormMock: vi.fn((_props: Record<string, unknown>) => null),
}));
vi.mock("./company-profile-form", () => ({ CompanyProfileForm: CompanyProfileFormMock }));

const setters: Array<(v: unknown) => void> = [];
let stateQueue: unknown[] = [];
let stateCursor = 0;
const useState = vi.fn((initial: unknown) => {
  const i = stateCursor++;
  const setter = vi.fn();
  setters[i] = setter;
  const seeded = i < stateQueue.length ? stateQueue[i] : initial;
  return [seeded, setter] as [unknown, (v: unknown) => void];
});

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return { ...actual, useState: (i: unknown) => useState(i) };
});

const { CompanyProfilePanel } = await import("./company-profile-panel");

const PROFILE: CompanyProfile = {
  has_profile: true,
  kind: "employer",
  verification_status: "verified",
  website: "https://acme.example",
  hq_city: "Pune",
  hq_state: "Maharashtra",
  industry: "Manufacturing",
  company_size: "51-200",
  hiring_locations: ["Pune", "Mumbai"],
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

function render(profile: CompanyProfile = PROFILE, editing = false): ReactElement {
  stateQueue = [profile, editing];
  stateCursor = 0;
  setters.length = 0;
  return CompanyProfilePanel({ profile }) as ReactElement;
}

beforeEach(() => {
  useState.mockClear();
  CompanyProfileFormMock.mockClear();
});

describe("CompanyProfilePanel — read-only summary", () => {
  it("shows everything the company submitted, with the company phone masked", () => {
    const tree = render();
    const text = textOf(tree);
    for (const expected of [
      "Verified",
      "22AAAAA0000A1Z5",
      "•••• 3210",
      "Asha Rao",
      "hello@acme.example",
      "12 MG Road",
      "Pune",
      "Maharashtra",
      "https://acme.example",
      "Manufacturing",
      "51-200 employees",
      "Pune, Mumbai",
      "Edit details",
    ]) {
      expect(text).toContain(expected);
    }
  });

  it("shows the agency fields for an agent, never the employer-only ones", () => {
    const text = textOf(render(AGENT_PROFILE));
    expect(text).toContain("placement agency");
    expect(text).toContain("12");
    expect(text).not.toContain("Industry");
    expect(text).not.toContain("Company size");
  });

  it("renders 'Not added' instead of blank values", () => {
    const empty: CompanyProfile = {
      ...PROFILE,
      website: null,
      hq_city: null,
      hq_state: null,
      industry: null,
      company_size: null,
      hiring_locations: [],
      contact: null,
    };
    const text = textOf(render(empty));
    expect(text).toContain("Not added");
  });

  it("'Edit details' opens the form in edit mode", () => {
    const tree = render();
    const edit = findAll(tree, Button).find((b) => textOf(b).trim() === "Edit details")!;
    expect(edit).toBeDefined();
    (p(edit).onClick as () => void)();
    expect(setters[1]).toHaveBeenCalledWith(true);
  });

  it("edit mode renders the SAME form, prefilling from the summary, and a save returns to it", () => {
    const tree = render(PROFILE, true);
    const form = findAll(tree, CompanyProfileFormMock)[0]!;
    expect(p(form)).toMatchObject({ kind: "employer", profile: PROFILE, mode: "edit" });
    const saved = { ...PROFILE, hq_city: "Mumbai" };
    (p(form).onSaved as (p: CompanyProfile) => void)(saved);
    expect(setters[0]).toHaveBeenCalledWith(saved);
    expect(setters[1]).toHaveBeenCalledWith(false);
  });

  it("Cancel discards the edit and returns to the summary", () => {
    const tree = render(PROFILE, true);
    const form = findAll(tree, CompanyProfileFormMock)[0]!;
    (p(form).onCancel as () => void)();
    expect(setters[1]).toHaveBeenCalledWith(false);
  });
});
