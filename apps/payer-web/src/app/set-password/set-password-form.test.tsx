import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, findByType, findElements, propsOf } from "../../../test/hook-harness";

/**
 * P-24 (#3178) — the set-password form and the CURRENT password, followed through real state
 * changes (test/hook-harness.ts). Node env: each frame is an element tree; a test types through the
 * fields' `onChange`, submits through the form's `onSubmit`, lets the (mocked) Server Action answer,
 * and reads the next frame.
 *
 * Locks: "change" asks for the current password up front and sends it; "reset" (forgot password)
 * does not, and shows the field only when the API asks; the API's answer lands on that field; a
 * first password is unchanged; no password is kept after it has done its job.
 */

const h = createHookHarness();
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => h.useState(initial),
    useTransition: () => h.useTransition(),
    useEffect: (effect: () => unknown, deps?: readonly unknown[]) => h.useEffect(effect, deps),
  };
});
const navigate = vi.fn();
vi.mock("../../components/portal-navigation", () => ({
  usePortalNavigation: () => ({ pending: false, navigate }),
}));
const setPasswordAction = vi.fn();
vi.mock("./actions", () => ({
  setPasswordAction: (input: unknown) => setPasswordAction(input),
}));

const { SetPasswordForm, CURRENT_FIELD_ID } = await import("./set-password-form");
const { PasswordField } = await import("../login/password-field");
const {
  CURRENT_PASSWORD_EMPTY,
  CURRENT_PASSWORD_LABEL,
  CURRENT_PASSWORD_NOT_ACCEPTED,
  CURRENT_PASSWORD_REQUIRED,
  FORGOT_CURRENT_PASSWORD_HINT,
  NEW_PASSWORD_LABEL,
} = await import("./messages");

type Mode = "create" | "set" | "change" | "reset";

const OLD = "OldHorse8";
const CHOSEN = "NewHorse9";

let focused: string[] = [];
beforeEach(() => {
  h.reset();
  focused = [];
  vi.stubGlobal("document", {
    getElementById: (id: string) => ({ focus: () => focused.push(id) }),
  });
  // focusControlOnNextFrame: run the frame at once.
  vi.stubGlobal("window", { requestAnimationFrame: (cb: () => void) => cb() });
  navigate.mockReset();
  setPasswordAction.mockReset();
});

const render = (mode: Mode) =>
  h.render(SetPasswordForm as (p: { mode: Mode }) => ReactElement, { mode });

function field(tree: ReactNode, label: string): ReactElement | undefined {
  return findElements(tree, (e) => e.type === PasswordField && propsOf(e).label === label)[0];
}
function typeInto(tree: ReactNode, label: string, value: string) {
  const el = field(tree, label);
  expect(el, `field "${label}"`).toBeDefined();
  (propsOf(el!).onChange as (v: string) => void)(value);
}
function submit(tree: ReactNode) {
  const form = findByType(tree, "form")[0]!;
  (propsOf(form).onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: () => {} });
}
/** Type the new password + confirmation under `newLabel`, then submit. */
async function chooseAndSubmit(mode: Mode, newLabel: string, current?: string) {
  if (current !== undefined) typeInto(render(mode), CURRENT_PASSWORD_LABEL, current);
  typeInto(render(mode), newLabel, CHOSEN);
  typeInto(render(mode), "Confirm password", CHOSEN);
  submit(render(mode));
  await h.settle();
  return render(mode);
}

describe("change: the current password is asked up front", () => {
  it("shows Current password first, with the way out if it is forgotten, then New password", () => {
    const tree = render("change");
    const fields = findByType(tree, PasswordField).map((f) => propsOf(f).label);
    expect(fields).toEqual([CURRENT_PASSWORD_LABEL, NEW_PASSWORD_LABEL, "Confirm password"]);
    expect(propsOf(field(tree, CURRENT_PASSWORD_LABEL)!)).toMatchObject({
      id: CURRENT_FIELD_ID,
      autoComplete: "current-password",
      hint: FORGOT_CURRENT_PASSWORD_HINT,
    });
  });

  it("an empty current password stops the submit inline, with focus on it — no call", () => {
    typeInto(render("change"), NEW_PASSWORD_LABEL, CHOSEN);
    typeInto(render("change"), "Confirm password", CHOSEN);
    submit(render("change"));
    const tree = render("change");
    expect(propsOf(field(tree, CURRENT_PASSWORD_LABEL)!).error).toBe(CURRENT_PASSWORD_EMPTY);
    expect(focused).toEqual([CURRENT_FIELD_ID]);
    expect(setPasswordAction).not.toHaveBeenCalled();
  });

  it("sends the current password with the new one; success drops both and opens the dashboard", async () => {
    setPasswordAction.mockResolvedValue({ ok: true });
    await chooseAndSubmit("change", NEW_PASSWORD_LABEL, OLD);
    expect(setPasswordAction).toHaveBeenCalledWith({ password: CHOSEN, currentPassword: OLD });
    expect(navigate).toHaveBeenCalledWith("/dashboard", {
      pendingLabel: "Dashboard",
      replace: true,
      refresh: true,
    });
    const kept = JSON.stringify(h.state());
    expect(kept).not.toContain(OLD);
    expect(kept).not.toContain(CHOSEN);
  });

  it("not accepted: the line on the current field, which is emptied; the new password stays typed", async () => {
    setPasswordAction.mockResolvedValue({
      ok: false,
      error: CURRENT_PASSWORD_NOT_ACCEPTED,
      currentPassword: "not_accepted",
    });
    const tree = await chooseAndSubmit("change", NEW_PASSWORD_LABEL, "Wrong1234");
    const current = propsOf(field(tree, CURRENT_PASSWORD_LABEL)!);
    expect(current.error).toBe(CURRENT_PASSWORD_NOT_ACCEPTED);
    expect(current.value).toBe("");
    expect(propsOf(field(tree, NEW_PASSWORD_LABEL)!).value).toBe(CHOSEN);
    expect(focused.at(-1)).toBe(CURRENT_FIELD_ID);
    expect(navigate).not.toHaveBeenCalled();
    // The form shakes once for the refusal.
    expect(String(propsOf(findByType(tree, "form")[0]!).className)).toMatch(/shake/);
  });
});

describe("reset: forgot password, just after a code sign-in", () => {
  it("asks for a new password only — no current-password field", () => {
    const tree = render("reset");
    expect(field(tree, CURRENT_PASSWORD_LABEL)).toBeUndefined();
    expect(field(tree, NEW_PASSWORD_LABEL)).toBeDefined();
  });

  it("sends the new password alone", async () => {
    setPasswordAction.mockResolvedValue({ ok: true });
    await chooseAndSubmit("reset", NEW_PASSWORD_LABEL);
    expect(setPasswordAction).toHaveBeenCalledWith({ password: CHOSEN });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("the API asks for the current password (the minutes have passed): the field appears with its line", async () => {
    setPasswordAction.mockResolvedValue({
      ok: false,
      error: CURRENT_PASSWORD_REQUIRED,
      currentPassword: "required",
    });
    const tree = await chooseAndSubmit("reset", NEW_PASSWORD_LABEL);
    const current = propsOf(field(tree, CURRENT_PASSWORD_LABEL)!);
    expect(current.error).toBe(CURRENT_PASSWORD_REQUIRED);
    expect(current.hint).toBe(FORGOT_CURRENT_PASSWORD_HINT);
    expect(focused.at(-1)).toBe(CURRENT_FIELD_ID);
    expect(navigate).not.toHaveBeenCalled();

    // The next try sends what the payer typed there.
    setPasswordAction.mockResolvedValue({ ok: true });
    typeInto(tree, CURRENT_PASSWORD_LABEL, OLD);
    submit(render("reset"));
    await h.settle();
    expect(setPasswordAction).toHaveBeenLastCalledWith({ password: CHOSEN, currentPassword: OLD });
  });
});

describe("a first password (#3110) is unchanged", () => {
  it.each(["create", "set"] as const)("%s: one Password field, sent alone", async (mode) => {
    const tree = render(mode);
    expect(field(tree, CURRENT_PASSWORD_LABEL)).toBeUndefined();
    expect(field(tree, "Password")).toBeDefined();
    setPasswordAction.mockResolvedValue({ ok: true });
    await chooseAndSubmit(mode, "Password");
    expect(setPasswordAction).toHaveBeenCalledWith({ password: CHOSEN });
  });
});
