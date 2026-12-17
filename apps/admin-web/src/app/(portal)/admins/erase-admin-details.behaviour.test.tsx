import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, type HookHarness } from "../../../../test/hook-harness";

/**
 * #3282 — "Erase details", driven through its two dialogs. It is permanent, so what matters most:
 * nothing is sent before the second dialog, the operator sees who it is about, and a refusal
 * offers only what can work.
 */
const h = vi.hoisted(() => ({
  harness: null as unknown,
  inFlight: [] as Promise<unknown>[],
  pending: false,
  erase: vi.fn(),
  effects: [] as { run: () => void | (() => void); deps: unknown[] }[],
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => (h.harness as HookHarness).useState(initial),
  useId: () => "erase",
  // One ref object per hook for the life of the component, as React keeps it.
  useRef: () => (h.harness as HookHarness).useState({ current: null })[0],
  useEffect: (run: () => void | (() => void), deps: unknown[]) => void h.effects.push({ run, deps }),
  useTransition: () => [
    h.pending,
    (fn: () => Promise<unknown> | void) => {
      const out = fn();
      if (out) h.inFlight.push(out);
    },
  ],
}));
vi.mock("./actions", () => ({ eraseAdminDetailsAction: h.erase }));

const { EraseAdminDetails } = await import("./erase-admin-details");
const { ERASE_ARM_DELAY_MS, ERASE_REASON_RULE, ERASE_UNANSWERED } = await import("./erase-admin-details-model");
const { Dialog } = await import("../../../components/dialog");
const { DetailList } = await import("../../../components/detail-list");
const { InlineNotice } = await import("../../../components/inline-notice");
const { FieldError } = await import("../../../components/form-feedback");

type El = ReactElement<Record<string, unknown>>;
function all(node: ReactNode, match: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const child of node) all(child as ReactNode, match, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as El;
  if (match(el)) out.push(el);
  all(el.props.footer as ReactNode, match, out);
  return all(el.props.children as ReactNode, match, out);
}
const text = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map((n) => text(n as ReactNode)).join("")
      : isValidElement(node)
        ? text((node as El).props.children as ReactNode)
        : "";

const ID = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const REASON = "The person asked us by letter to erase their details.";
const onErased = vi.fn();
const onStale = vi.fn();
let name: string | null = "Asha Verma";
const render = () => {
  h.effects.length = 0;
  return (h.harness as HookHarness).render(() =>
    EraseAdminDetails({ adminId: ID, subject: "admin 5a1b…3c4d", name, onErased, onStale }),
  ) as ReactNode;
};
/** Run the first effect (the arming timer) as React does after a commit; returns its cleanup. */
const commitArming = () => {
  render();
  return h.effects[0]!.run();
};

const dialogs = () => all(render(), (el) => el.type === Dialog);
/** Which dialog is open: the reason, the confirmation, or neither. Never both. */
const open = () => {
  const [reason, confirm] = dialogs().map((d) => d.props.open);
  expect(reason && confirm).toBe(false);
  return reason ? "reason" : confirm ? "confirm" : "none";
};
const current = () => dialogs().find((d) => d.props.open)!;
const button = (label: string) =>
  all(current(), (el) => el.type === "button" && text(el) === label)[0];
const click = (label: string) => (button(label)!.props.onClick as () => void)();
const start = () =>
  (all(render(), (el) => el.type === "button")[0]!.props.onClick as () => void)();
const typeReason = (value: string) =>
  (all(current(), (el) => el.type === "textarea")[0]!.props.onChange as (e: unknown) => void)({
    target: { value },
  });
const typed = () => all(dialogs()[0]!, (el) => el.type === "textarea")[0]!.props.value;
const submitReason = () =>
  (all(current(), (el) => el.type === "form")[0]!.props.onSubmit as (e: unknown) => void)({
    preventDefault: () => undefined,
  });
const reasonError = () =>
  text(all(dialogs()[0]!, (el) => el.type === FieldError)[0]!.props.children as ReactNode);
const notice = () => text(all(current(), (el) => el.type === InlineNotice)[0] as ReactNode);
const settle = async () => {
  while (h.inFlight.length > 0) await h.inFlight.shift();
};
const toConfirmUnarmed = () => {
  start();
  typeReason(REASON);
  submitReason();
};
/** The confirmation, read: its button is live. */
const toConfirm = () => {
  toConfirmUnarmed();
  commitArming();
  vi.advanceTimersByTime(ERASE_ARM_DELAY_MS);
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  name = "Asha Verma";
  h.inFlight.length = 0;
  h.pending = false;
  h.harness = createHookHarness();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a double-click on Continue", () => {
  it("can't press Erase details, which opens right where Continue was", async () => {
    toConfirmUnarmed();
    commitArming();
    expect(open()).toBe("confirm");
    expect(button("Erase details")!.props.disabled).toBe(true);
    click("Erase details");
    vi.advanceTimersByTime(500); // the slowest double-click systems allow
    click("Erase details");
    await settle();
    expect(h.erase).not.toHaveBeenCalled();
  });

  it("is guarded again each time the confirmation opens", async () => {
    toConfirm();
    expect(button("Erase details")!.props.disabled).toBe(false);
    const cleanup = commitArming();
    click("Back");
    (cleanup as () => void)(); // React cleans up as the step changes
    submitReason();
    expect(open()).toBe("confirm");
    expect(button("Erase details")!.props.disabled).toBe(true);
    click("Erase details");
    await settle();
    expect(h.erase).not.toHaveBeenCalled();
  });
});

describe("the reason", () => {
  it("is asked first, with the hint not to name the person", () => {
    expect(open()).toBe("none");
    start();
    expect(open()).toBe("reason");
    const words = text(current()).replace(/\s+/g, " ");
    expect(words).toContain("Don’t type the person’s name, email or phone.");
    // The API refuses these as well, and its 400 does not say so.
    expect(words).toContain("ID, ticket and other long numbers are refused too");
  });

  it("names the admin already here, so a wrong row is caught before anything is typed", () => {
    start();
    expect(text(current().props.description as ReactNode)).toContain("Asha Verma (5a1b…3c4d)");
  });

  it("must be 15–500 characters before the confirmation opens", () => {
    start();
    typeReason("   DPDP request   ");
    submitReason();
    expect(open()).toBe("reason");
    expect(reasonError()).toBe(ERASE_REASON_RULE);
  });

  it("clears its error as soon as it is edited", () => {
    start();
    submitReason();
    typeReason("x");
    expect(reasonError()).toBe("");
  });
});

describe("the confirmation", () => {
  it("sends nothing until it is confirmed", async () => {
    toConfirm();
    expect(open()).toBe("confirm");
    expect(h.erase).not.toHaveBeenCalled();
    h.erase.mockResolvedValueOnce({ ok: true, changed: true, message: "Details erased." });
    click("Erase details");
    await settle();
    expect(h.erase).toHaveBeenCalledExactlyOnceWith(ID, REASON);
  });

  it("says it is permanent, and shows who it is about and why", () => {
    toConfirm();
    const description = text(current().props.description as ReactNode).replace(/\s+/g, " ");
    expect(description).toContain(
      "This permanently erases this admin’s name and email and suspends them. It cannot be undone. Continue?",
    );
    // The dialog's description is what a screen reader reads on opening: it must say who.
    expect(description).toContain("Admin: Asha Verma (5a1b…3c4d).");
    const items = all(current(), (el) => el.type === DetailList)[0]!.props.items as {
      label: string;
      value: ReactNode;
    }[];
    expect(items.map((i) => [i.label, text(i.value)])).toEqual([
      ["Name", "Asha Verma"],
      ["Admin id", ID],
      ["Reason", REASON],
    ]);
  });

  it("starts focus on Back, so a stray Enter never erases anyone", () => {
    toConfirm();
    expect(current().props.initialFocusRef).toBeDefined();
    const back = button("Back") as El & { ref?: unknown };
    expect(back.props.ref ?? back.ref).toBe(current().props.initialFocusRef);
  });

  it("Back returns to the reason with what was typed", () => {
    toConfirm();
    click("Back");
    expect(open()).toBe("reason");
    expect(typed()).toBe(REASON);
  });

  it("cannot be closed or sent twice while it is running", async () => {
    toConfirm();
    h.pending = true;
    (current().props.onClose as () => void)();
    expect(open()).toBe("confirm");
    (button("Erasing…")!.props.onClick as () => void)();
    await settle();
    expect(h.erase).not.toHaveBeenCalled();
    expect(button("Erasing…")!.props.disabled).toBe(true);
    expect(button("Back")!.props.disabled).toBe(true);
  });

  it("says so when the directory shows no name, and still shows the id", () => {
    name = null;
    toConfirm();
    expect(text(current().props.description as ReactNode)).toContain("No name shown (5a1b…3c4d)");
  });

  it("closing forgets the reason: it is about a person who asked to be erased", () => {
    toConfirm();
    (current().props.onClose as () => void)();
    expect(open()).toBe("none");
    expect(onStale).not.toHaveBeenCalled();
    start();
    expect(typed()).toBe("");
  });
});

describe("the answer", () => {
  const answer = async (outcome: unknown) => {
    toConfirm();
    h.erase.mockResolvedValueOnce(outcome);
    click("Erase details");
    await settle();
  };

  it.each([
    ["erased", { ok: true, changed: true, message: "Details erased." }],
    ["already erased", { ok: true, changed: false, message: "These details were already erased." }],
  ])("%s: closes and hands the result to the row", async (_what, outcome) => {
    await answer(outcome);
    expect(open()).toBe("none");
    expect(onErased).toHaveBeenCalledExactlyOnceWith(outcome);
    expect(onStale).not.toHaveBeenCalled();
    expect(typed()).toBe("");
  });

  it("a refused reason goes back to the reason, kept, with the rule", async () => {
    await answer({ ok: false, kind: "reason", error: ERASE_REASON_RULE });
    expect(open()).toBe("reason");
    expect(typed()).toBe(REASON);
    expect(reasonError()).toBe(ERASE_REASON_RULE);
    expect(onErased).not.toHaveBeenCalled();
  });

  it("a refusal that can never succeed takes the Erase button away", async () => {
    await answer({ ok: false, kind: "final", error: "Only an admin created by a Campus sign-in." });
    expect(open()).toBe("confirm");
    expect(notice()).toContain("Only an admin created by a Campus sign-in.");
    expect(button("Erase details")).toBeUndefined();
    // Focus was on the button that just went: it moves to Close, which reads the refusal out.
    const failed = all(current(), (el) => el.type === InlineNotice)[0]!;
    expect(button("Close")!.props["aria-describedby"]).toBe(failed.props.id);
    click("Close");
    expect(open()).toBe("none");
    // The row may have changed under the dialog, so the directory reloads.
    expect(onStale).toHaveBeenCalledOnce();
  });

  it("a failure that may pass keeps the button, and the next try can succeed", async () => {
    await answer({ ok: false, kind: "retry", error: "Try again later." });
    expect(notice()).toContain("Try again later.");
    h.erase.mockResolvedValueOnce({ ok: true, changed: true, message: "Details erased." });
    click("Erase details");
    await settle();
    expect(onErased).toHaveBeenCalledOnce();
  });

  it("a call that gets no answer says it may have happened, instead of crashing the page", async () => {
    toConfirm();
    h.erase.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    click("Erase details");
    await settle();
    expect(notice()).toContain(ERASE_UNANSWERED);
    expect(button("Erase details")).toBeDefined();
  });
});
