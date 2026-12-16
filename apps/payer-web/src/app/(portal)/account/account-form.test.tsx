import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Badge, Button, Input, Toast } from "../../../components/ds";

/**
 * ACCOUNT EDIT FORM (PROF-4) — node-env element-walk tests (the login-form / posting-form
 * sibling). Env is node (no DOM): React state is injected via a `useState` mock (call-order
 * seed) and the component is rendered to an element tree, then walked. `useTransition` →
 * [pending=false, run-immediately]; `next/navigation` + the server action are mocked.
 *
 * Asserts: the edit affordances (org Input pre-filled, NEW-phone Input, NO email input, and
 * NOTHING read-only — the email, role and status are the page's, F22); the SUBMIT BODY is built from
 * CHANGED fields only with NO `payer_id`; client validation parity (a phone that is not a
 * mobile number / a 1-char org are rejected BEFORE the action runs; a mobile number written the
 * usual way is sent as E.164, #3178); a pristine form keeps Save disabled; and
 * the no-oracle error path renders ONE neutral Toast.
 *
 * UI-1: the root is now the shared `<form className="form">` spine (the page owns the panel
 * surface around it) instead of a `Card as="form"` — the submit handler still hangs off the
 * root element, so the walk below is unchanged.
 */

const updateAccountAction = vi.fn();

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
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("./actions", () => ({ updateAccountAction: (...args: unknown[]) => updateAccountAction(...args) }));
// The portal's ToastProvider (#2583): a completed save is confirmed through it.
const toastShow = vi.fn();
vi.mock("../../../components/ds/toast-provider", () => ({
  useToast: () => ({ show: (t: unknown) => toastShow(t), dismiss: () => {} }),
}));

const { ACCOUNT_SAVE_ERROR, EMAIL_SUPPORT_HELPER, SAVED_CONFIRMATION } = await import("./messages");
const { AccountForm } = await import("./account-form");

interface FieldErrors {
  orgName?: string;
  phone?: string;
}

const PROPS: {
  orgName: string;
  phoneLast4: string | null;
  phoneProof?: { proven: boolean } | null;
} = {
  orgName: "Acme Tools",
  phoneLast4: "1234",
};

// useState call order in the source: orgValue, phoneValue, fieldErrors, error. (A save is a toast
// now — #2583 — not a `saved` slot.)
function render(
  seed: {
    orgValue?: string;
    phoneValue?: string;
    fieldErrors?: FieldErrors;
    error?: string | null;
  },
  propsOver: Partial<typeof PROPS> = {},
): ReactElement {
  stateQueue = [
    seed.orgValue ?? PROPS.orgName,
    seed.phoneValue ?? "",
    seed.fieldErrors ?? {},
    seed.error ?? null,
  ];
  stateCursor = 0;
  return AccountForm({ ...PROPS, ...propsOver }) as ReactElement;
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

/** The form's onSubmit handler lives on the root element — the `<form className="form">`. */
function submitHandler(tree: ReactElement): (e: { preventDefault: () => void }) => void {
  return p(tree).onSubmit as (e: { preventDefault: () => void }) => void;
}

function submit(tree: ReactElement) {
  submitHandler(tree)({ preventDefault: () => {} });
}

beforeEach(() => {
  useState.mockClear();
  useTransition.mockClear();
  updateAccountAction.mockReset();
  updateAccountAction.mockResolvedValue({ ok: true });
  toastShow.mockReset();
  // Provide a minimal `document` for the focus-first-invalid path (node env has none).
  (globalThis as { document?: unknown }).document = { getElementById: () => null };
});

describe("AccountForm — #2583: a save is the portal's one success toast", () => {
  it("a completed save shows ONE success toast with the confirmation; no inline success alert", async () => {
    const tree = render({ orgValue: "Acme Tools Pvt" });
    submit(tree);
    await new Promise((r) => setTimeout(r, 0));
    expect(toastShow).toHaveBeenCalledTimes(1);
    expect(toastShow).toHaveBeenCalledWith({ tone: "success", message: SAVED_CONFIRMATION });
    expect(textOf(render({}))).not.toContain(SAVED_CONFIRMATION);
  });

  it("a failed save shows no toast", async () => {
    updateAccountAction.mockResolvedValue({ ok: false, error: ACCOUNT_SAVE_ERROR });
    submit(render({ orgValue: "Acme Tools Pvt" }));
    await new Promise((r) => setTimeout(r, 0));
    expect(toastShow).not.toHaveBeenCalled();
  });
});

describe("AccountForm — a dropped connection (the action's promise rejects)", () => {
  it("shows the neutral save error, ends the save and keeps what was typed", async () => {
    updateAccountAction.mockRejectedValue(new TypeError("Failed to fetch"));
    let run: unknown;
    useTransition.mockImplementationOnce(() => [false, (cb) => void (run = cb())]);
    submit(render({ orgValue: "Acme CNC Works", phoneValue: "98765 43210" }));
    // The transition settles (React drops `pending`) instead of rejecting to the error boundary.
    await expect(run).resolves.toBeUndefined();
    const setter = (slot: number) => useState.mock.results[slot]!.value[1] as ReturnType<typeof vi.fn>;
    expect(setter(3)).toHaveBeenLastCalledWith(ACCOUNT_SAVE_ERROR);
    // Nothing typed is cleared (the new-phone input is reset only by a completed save).
    expect(setter(0)).not.toHaveBeenCalled();
    expect(setter(1)).not.toHaveBeenCalled();
    expect(toastShow).not.toHaveBeenCalled();

    // The next frame: the one neutral Toast, the typed values, and Save ready to retry.
    const tree = render({
      orgValue: "Acme CNC Works",
      phoneValue: "98765 43210",
      error: ACCOUNT_SAVE_ERROR,
    });
    const danger = findAll(tree, Toast).filter((t) => p(t).tone === "danger");
    expect(textOf(p(danger[0]!).children as ReactNode)).toBe(ACCOUNT_SAVE_ERROR);
    const inputs = findAll(tree, Input);
    expect(p(inputs.find((el) => p(el).id === "account-org")!).value).toBe("Acme CNC Works");
    expect(p(inputs.find((el) => p(el).id === "account-phone")!).value).toBe("98765 43210");
    const save = findAll(tree, Button).find((b) => p(b).type === "submit")!;
    expect(p(save).disabled).toBe(false);
    expect(p(save).loading).toBe(false);
  });
});

describe("AccountForm — edit affordances", () => {
  it("renders on the shared `form` spine (the page owns the panel surface around it)", () => {
    const tree = render({});
    expect(tree.type).toBe("form");
    expect(String(p(tree).className).split(/\s+/)).toContain("form");
  });

  it("pre-fills the org Input with the current org name and offers a blank NEW-phone Input", () => {
    const tree = render({});
    const inputs = findAll(tree, Input);
    const org = inputs.find((el) => p(el).id === "account-org");
    const phone = inputs.find((el) => p(el).id === "account-phone");
    expect(org).toBeDefined();
    expect(p(org!).value).toBe("Acme Tools");
    expect(phone).toBeDefined();
    // The new-phone field is blank by default (we never pre-fill — only last-4 is known).
    expect(p(phone!).value).toBe("");
  });

  it("shows the current masked phone (•••• 1234), never the full number", () => {
    const text = textOf(render({}));
    expect(text).toContain("•••• 1234");
    expect(text).not.toMatch(/\b\d{10}\b/);
  });

  it("shows 'Not set' as the current phone when there is none on file", () => {
    expect(textOf(render({}, { phoneLast4: null }))).toContain("Not set");
  });

  it("holds ONLY what can be edited: no read-only Account block (F22 — the page shows it)", () => {
    // Email, role and status sat in the form between the fields and Save, pushing the page's one
    // primary to y=1,046 on an 800px screen. They are facts, not fields: the page's "Signed in
    // as" panel shows them (account/page.test.tsx).
    const tree = render({});
    expect(findAll(tree, Badge)).toEqual([]);
    expect(textOf(tree)).not.toContain(EMAIL_SUPPORT_HELPER);
    expect(textOf(tree)).not.toContain("Account email");
    const legends = (function collect(node: ReactNode, out: string[] = []): string[] {
      if (node === null || node === undefined || typeof node !== "object") return out;
      if (Array.isArray(node)) {
        node.forEach((c) => collect(c, out));
        return out;
      }
      const el = node as ReactElement<{ className?: unknown; children?: ReactNode }>;
      if (el.props?.className === "form__legend") out.push(textOf(el.props.children));
      if (el.props && "children" in el.props) collect(el.props.children, out);
      return out;
    })(tree);
    expect(legends).toEqual(["Organisation", "Contact phone"]);
  });

  it("Save follows the editable fields directly (the form's sections, then its actions)", () => {
    const kids = (p(render({})).children as ReactNode[]).filter(
      (c): c is ReactElement => typeof c === "object" && c !== null,
    );
    expect(kids.map((k) => p(k).className)).toEqual([
      "form__section",
      "form__section",
      "form-actions",
      "form-status",
    ]);
  });
});

describe("AccountForm — email is read-only (no input; the page shows it with the support helper)", () => {
  it("renders NO email Input", () => {
    const tree = render({});
    const emailInputs = findAll(tree, Input).filter(
      (el) => p(el).type === "email" || /email/i.test(String(p(el).label ?? "")),
    );
    expect(emailInputs.length).toBe(0);
  });
});

describe("AccountForm — submit body is built from CHANGED fields only (no payer_id)", () => {
  it("sends ONLY the changed org name when phone is left blank", () => {
    const tree = render({ orgValue: "Acme CNC Works" });
    submit(tree);
    expect(updateAccountAction).toHaveBeenCalledTimes(1);
    expect(updateAccountAction).toHaveBeenCalledWith({ orgName: "Acme CNC Works" });
    const body = updateAccountAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(body).not.toHaveProperty("payer_id");
    expect(body).not.toHaveProperty("email");
    expect(body).not.toHaveProperty("phone");
  });

  it("sends ONLY the new phone when the org is unchanged", () => {
    const tree = render({ phoneValue: "+919876543210" });
    submit(tree);
    expect(updateAccountAction).toHaveBeenCalledWith({ phone: "+919876543210" });
    expect(updateAccountAction.mock.calls[0]![0]).not.toHaveProperty("orgName");
  });

  it("sends BOTH when org and phone both change", () => {
    const tree = render({ orgValue: "Acme CNC Works", phoneValue: "+919876543210" });
    submit(tree);
    expect(updateAccountAction).toHaveBeenCalledWith({
      orgName: "Acme CNC Works",
      phone: "+919876543210",
    });
  });
});

describe("AccountForm — client validation parity (rejects BEFORE the action runs)", () => {
  it("does NOT call the action for a phone that is not a mobile number", () => {
    const tree = render({ phoneValue: "12345" });
    submit(tree);
    expect(updateAccountAction).not.toHaveBeenCalled();
  });

  it("#3178 · accepts a phone written the usual way and sends it as E.164", () => {
    for (const typed of ["98765 43210", "09876543210", "+91 98765 43210"]) {
      updateAccountAction.mockClear();
      submit(render({ phoneValue: typed }));
      expect(updateAccountAction).toHaveBeenCalledWith(
        expect.objectContaining({ phone: "+919876543210" }),
      );
    }
  });

  it("does NOT call the action for a 1-character org name", () => {
    const tree = render({ orgValue: "A" });
    submit(tree);
    expect(updateAccountAction).not.toHaveBeenCalled();
  });
});

describe("AccountForm — pristine form keeps Save disabled and never submits an empty body", () => {
  it("renders the submit Button DISABLED when nothing changed", () => {
    const tree = render({});
    const submitBtn = findAll(tree, Button).find((b) => p(b).type === "submit");
    expect(submitBtn).toBeDefined();
    expect(p(submitBtn!).disabled).toBe(true);
  });

  it("enables Save once the org name changes", () => {
    const tree = render({ orgValue: "Acme CNC Works" });
    const submitBtn = findAll(tree, Button).find((b) => p(b).type === "submit");
    expect(p(submitBtn!).disabled).toBe(false);
  });

  it("a pristine submit never calls the action (empty body never sent)", () => {
    const tree = render({});
    submit(tree);
    expect(updateAccountAction).not.toHaveBeenCalled();
  });
});

describe("AccountForm — neutral error path (no field-level oracle)", () => {
  it("renders ONE neutral danger Toast and no enumeration copy", () => {
    const tree = render({ error: ACCOUNT_SAVE_ERROR });
    const toasts = findAll(tree, Toast);
    const danger = toasts.filter((t) => p(t).tone === "danger");
    expect(danger.length).toBe(1);
    expect(textOf(p(danger[0]!).children as ReactNode)).toBe(ACCOUNT_SAVE_ERROR);
    // No field-level oracle: the error never names which field/check failed.
    const ORACLE = /unknown|not found|already taken|invalid phone|invalid email|that org/i;
    expect(textOf(tree)).not.toMatch(ORACLE);
  });
});

describe("AccountForm — a11y wiring", () => {
  it("the org Input's error is its DESCRIPTION — through the DS feedback line's real id", () => {
    const tree = render({
      orgValue: "A",
      fieldErrors: { orgName: "Organisation name must be 2–120 characters." },
    });
    const org = findAll(tree, Input).find((el) => p(el).id === "account-org")!;
    expect(p(org).label).toBe("Organisation name");
    expect(p(org)["aria-invalid"]).toBe(true);
    expect(p(org).error).toBe("Organisation name must be 2–120 characters.");
    // The form no longer points the box at an id nothing carries ("account-org-error"); the DS
    // field describes it by its own feedback line.
    expect(p(org)["aria-describedby"]).toBeUndefined();
    const html = renderToStaticMarkup(org);
    expect(html).toMatch(/<input[^>]*aria-describedby="account-org-msg"/);
    expect(html).toContain('<span id="account-org-msg" class="bb-field__error">');
    expect(html).not.toContain("account-org-error");
  });

  it("leaves aria-invalid UNSET on a clean phone field", () => {
    const tree = render({});
    const phone = findAll(tree, Input).find((el) => p(el).id === "account-phone")!;
    expect(p(phone)["aria-invalid"]).toBeUndefined();
    expect(p(phone)["aria-describedby"]).toBeUndefined();
  });
});

/**
 * #2754 — the confirm-your-number affordance sits beside the contact phone, and is ABSENT when
 * `GET /payer/me/phone-proof` answered 404 (the switch is off).
 */
describe("AccountForm — phone proof (#2754)", () => {
  it("renders no prompt when the status is absent (404 / switch off)", async () => {
    const { PhoneProofPrompt } = await import("./phone-proof-prompt");
    expect(findAll(render({}), PhoneProofPrompt)).toHaveLength(0);
  });

  it("proven false asks to confirm; proven true shows the confirmed state", async () => {
    const { PhoneProofPrompt } = await import("./phone-proof-prompt");
    const unproven = render({}, { phoneProof: { proven: false } });
    const prompt = findAll(unproven, PhoneProofPrompt)[0]!;
    expect(p(prompt!).proven).toBe(false);
    expect(p(prompt!).phoneLast4).toBe("1234");

    const proven = render({}, { phoneProof: { proven: true } });
    expect(p(findAll(proven, PhoneProofPrompt)[0]!).proven).toBe(true);
  });
});
