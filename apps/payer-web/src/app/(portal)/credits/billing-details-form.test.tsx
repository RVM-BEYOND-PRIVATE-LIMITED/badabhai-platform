import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { InlineNotice } from "../../../components/ds/feedback";
import type { BillingDetails } from "../../../lib/invoices";

/**
 * #3178 (P-19) — the billing-details form, node-env element walk (the company-profile-form
 * sibling). State is injected through a `useState` call-order seed (slots below, in the order the
 * component declares them) and every setter is recorded per slot.
 *
 * Asserts: with nothing saved the form starts from the company profile; a saved record ignores the
 * prefill; a bad GSTIN (or no state) is refused IN THE BROWSER under its field with no action call;
 * a valid form calls the action; the API's per-field refusals land under their fields; and the
 * banner is the shared InlineNotice, never a bare paragraph.
 */

const SLOTS = [
  "open",
  "stateCode",
  "gstin",
  "legalName",
  "address",
  "saved",
  "busy",
  "error",
  "message",
  "fieldErrors",
] as const;
type Slot = (typeof SLOTS)[number];

let seeds: Partial<Record<Slot, unknown>> = {};
let cursor = 0;
let setters: Partial<Record<Slot, ReturnType<typeof vi.fn>>> = {};
const useState = vi.fn((initial: unknown) => {
  const slot = SLOTS[cursor++]!;
  const value = slot in seeds ? seeds[slot] : initial;
  const set = vi.fn();
  setters[slot] = set;
  return [value, set] as [unknown, (v: unknown) => void];
});
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return { ...actual, useState: (i: unknown) => useState(i) };
});

const saveBillingDetailsAction = vi.fn();
vi.mock("./invoice-actions", () => ({
  saveBillingDetailsAction: (i: unknown) => saveBillingDetailsAction(i),
}));

const { BillingDetailsForm } = await import("./billing-details-form");
const { BILLING_DETAILS_COPY: COPY } = await import("./billing-details-messages");

const GSTIN_MH = "27AAPFU0939F1ZV";
const NOTHING_SAVED: BillingDetails = {
  saved: false,
  state_code: null,
  gstin: null,
  legal_name: null,
  address: null,
};
const SAVED: BillingDetails = {
  saved: true,
  state_code: "29",
  gstin: null,
  legal_name: null,
  address: null,
};
const PREFILL = { stateCode: "27", gstin: GSTIN_MH, address: "12 MG Road, Pune" };

type Props = Parameters<typeof BillingDetailsForm>[0];
function render(props: Props, seeded: Partial<Record<Slot, unknown>> = {}): ReactElement {
  seeds = seeded;
  cursor = 0;
  setters = {};
  return BillingDetailsForm(props) as ReactElement;
}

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
const byId = (tree: ReactElement, id: string) => all(tree).find((e) => e.props.id === id);
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  const el = node as ReactElement<{ children?: ReactNode }>;
  return el.props && "children" in el.props ? textOf(el.props.children) : "";
}
async function submit(tree: ReactElement) {
  const form = all(tree).find((e) => e.type === "form")!;
  (form.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  useState.mockClear();
  saveBillingDetailsAction.mockReset().mockResolvedValue({ ok: true, details: SAVED });
});

describe("BillingDetailsForm — prefill from the company profile", () => {
  it("nothing saved: starts from the profile's GSTIN, state and address, and says so", () => {
    const tree = render({ initial: NOTHING_SAVED, prefill: PREFILL });
    expect(byId(tree, "billing-state")!.props.value).toBe("27");
    expect(byId(tree, "billing-gstin")!.props.value).toBe(GSTIN_MH);
    expect(byId(tree, "billing-address")!.props.value).toBe("12 MG Road, Pune");
    expect(byId(tree, "billing-legal-name")!.props.value).toBe("");
    expect(textOf(tree)).toContain(COPY.prefilled);
  });

  it("saved details are never overwritten by the prefill (and no prefill note)", () => {
    const tree = render({ initial: SAVED, prefill: PREFILL, open: true });
    expect(byId(tree, "billing-state")!.props.value).toBe("29");
    expect(byId(tree, "billing-gstin")!.props.value).toBe("");
    expect(textOf(tree)).not.toContain(COPY.prefilled);
  });

  it("the section is the page's billing anchor; GSTIN is marked optional", () => {
    const tree = render({ initial: NOTHING_SAVED });
    expect(tree.props).toMatchObject({ id: "billing-details" });
    expect(String((tree.props as { className: string }).className)).toContain("anchor-target");
    expect(byId(tree, "billing-gstin")!.props.optional).toBe(true);
  });
});

describe("BillingDetailsForm — checked in the browser, refused per field", () => {
  it("a bad GSTIN is refused under the GSTIN field, with no action call", async () => {
    const tree = render({ initial: NOTHING_SAVED }, {
      stateCode: "27",
      gstin: "27AAPFU0939F1Z",
      legalName: "Acme",
      address: "Pune",
    });
    await submit(tree);
    expect(saveBillingDetailsAction).not.toHaveBeenCalled();
    expect(setters.fieldErrors).toHaveBeenCalledWith({ gstin: COPY.gstinFormat });
    expect(setters.error).toHaveBeenCalledWith(COPY.checkFields);
  });

  it("no state is refused under the state field (the Save button is not silently disabled)", async () => {
    const tree = render({ initial: NOTHING_SAVED });
    const button = all(tree).find((e) => e.props.type === "submit")!;
    expect(button.props.disabled).toBe(false);
    await submit(tree);
    expect(saveBillingDetailsAction).not.toHaveBeenCalled();
    expect(setters.fieldErrors).toHaveBeenCalledWith({ stateCode: COPY.state });
  });

  it("a valid form (no GSTIN: optional) calls the action and closes on success", async () => {
    const tree = render({ initial: NOTHING_SAVED }, { stateCode: "07" });
    await submit(tree);
    expect(saveBillingDetailsAction).toHaveBeenCalledWith({
      stateCode: "07",
      gstin: null,
      legalName: null,
      address: null,
    });
    expect(setters.saved).toHaveBeenCalledWith(SAVED);
    expect(setters.message).toHaveBeenCalledWith(COPY.saved);
    expect(setters.open).toHaveBeenCalledWith(false);
  });

  it("the API's per-field refusal lands under its field", async () => {
    saveBillingDetailsAction.mockResolvedValueOnce({
      ok: false,
      error: COPY.checkFields,
      fieldErrors: { gstin: COPY.gstinState },
    });
    const tree = render({ initial: NOTHING_SAVED }, {
      stateCode: "27",
      gstin: GSTIN_MH,
      legalName: "Acme",
      address: "Pune",
    });
    await submit(tree);
    expect(setters.fieldErrors).toHaveBeenCalledWith({ gstin: COPY.gstinState });
    expect(setters.error).toHaveBeenCalledWith(COPY.checkFields);
  });

  it("renders each field's message on that field, and the banner as the shared InlineNotice", () => {
    const tree = render({ initial: NOTHING_SAVED }, {
      gstin: "X",
      error: COPY.checkFields,
      fieldErrors: { stateCode: COPY.state, gstin: COPY.gstinFormat, legalName: COPY.legalName },
    });
    expect(byId(tree, "billing-state")!.props.error).toBe(COPY.state);
    expect(byId(tree, "billing-gstin")!.props.error).toBe(COPY.gstinFormat);
    expect(byId(tree, "billing-legal-name")!.props.error).toBe(COPY.legalName);
    const notices = all(tree).filter((e) => e.type === InlineNotice);
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0]!)).toContain(COPY.checkFields);
  });
});

describe("BillingDetailsForm — a dropped connection (the action's promise rejects)", () => {
  it("says the save failed, is no longer busy, and keeps every typed value", async () => {
    saveBillingDetailsAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const typed = { stateCode: "27", gstin: GSTIN_MH, legalName: "Acme", address: "Pune" };
    // `submit` waits a tick: an unguarded rejection here would surface as an unhandled error.
    await submit(render({ initial: NOTHING_SAVED }, typed));
    expect(saveBillingDetailsAction).toHaveBeenCalledTimes(1);
    expect(setters.busy!.mock.calls.map((c) => c[0])).toEqual([true, false]);
    expect(setters.error).toHaveBeenLastCalledWith(COPY.saveFailed);
    expect(setters.message).toHaveBeenLastCalledWith(null);
    // Nothing typed is touched, nothing is marked saved, and the form stays open.
    for (const slot of ["stateCode", "gstin", "legalName", "address", "saved", "open"] as const) {
      expect(setters[slot], slot).not.toHaveBeenCalled();
    }

    const tree = render({ initial: NOTHING_SAVED }, { ...typed, error: COPY.saveFailed });
    const notices = all(tree).filter((e) => e.type === InlineNotice);
    expect(textOf(notices[0]!)).toContain(COPY.saveFailed);
    expect(byId(tree, "billing-gstin")!.props.value).toBe(GSTIN_MH);
    expect(byId(tree, "billing-legal-name")!.props.value).toBe("Acme");
    const save = all(tree).find((e) => e.props.type === "submit")!;
    expect(save.props.disabled).toBe(false);
  });
});
