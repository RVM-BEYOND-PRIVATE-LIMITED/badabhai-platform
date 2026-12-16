import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, findByProp, findByType, propsOf, textOf } from "../../../test/hook-harness";

/**
 * P-24 (#3178) — "Forgot password?" on the login card, followed through real state changes
 * (test/hook-harness.ts), the same way login-form.password.test.tsx follows the password flows.
 *
 * Locks: the control opens the SAME code door as the one-time-code control (the email carried, the
 * reason shown); a verified code then opens the set-password step at `?from=reset` instead of the
 * dashboard; choosing another way in drops the reset, so an ordinary code sign-in still lands on
 * the dashboard; signup is never a reset.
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
const actions = {
  requestCodeAction: vi.fn(),
  signupAction: vi.fn(),
  verifyCodeAction: vi.fn(),
  passwordSignInAction: vi.fn(),
  setNewPasswordAction: vi.fn(),
};
vi.mock("./actions", () => ({
  requestCodeAction: (i: unknown) => actions.requestCodeAction(i),
  signupAction: (i: unknown) => actions.signupAction(i),
  verifyCodeAction: (i: unknown) => actions.verifyCodeAction(i),
  passwordSignInAction: (i: unknown) => actions.passwordSignInAction(i),
  setNewPasswordAction: (i: unknown) => actions.setNewPasswordAction(i),
}));

const { LoginForm } = await import("./login-form");
const { PasswordSignInForm } = await import("./password-sign-in");
const { Button, Input } = await import("../../components/ds");
const { OtpCodeInput } = await import("../../components/otp-input");
const { FORGOT_PASSWORD_HINT } = await import("./password-rules");
const { PASSWORD_RESET_PATH } = await import("../../lib/password-gate");

const EMAIL = "owner@example.com";
const RESET = [PASSWORD_RESET_PATH, { pendingLabel: "Password", replace: true, refresh: true }];
const DASHBOARD = ["/dashboard", { pendingLabel: "Dashboard", replace: true, refresh: true }];

beforeEach(() => {
  h.reset();
  vi.stubGlobal("document", { getElementById: () => ({ focus: () => {} }) });
  navigate.mockReset();
  for (const fn of Object.values(actions)) fn.mockReset();
});

const render = () => h.render(LoginForm as (props: undefined) => ReactElement, undefined);
const passwordForm = (tree: ReactNode) => findByType(tree, PasswordSignInForm)[0];
const emailField = (tree: ReactNode) =>
  findByType(tree, Input).find((i) => propsOf(i).id === "login-email");
const play = (el: ReactElement | undefined, prop: string, ...args: unknown[]) => {
  expect(el, `element for ${prop}`).toBeDefined();
  (propsOf(el!)[prop] as (...a: unknown[]) => unknown)(...args);
};
const button = (tree: ReactNode, text: string) =>
  findByType(tree, Button).find((b) => textOf(propsOf(b).children as ReactNode).includes(text));
const submitForm = (tree: ReactNode) => {
  const form = findByType(tree, "form")[0]!;
  (propsOf(form).onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: () => {} });
};
const pickMode = (tree: ReactNode, mode: "signin" | "signup") => {
  const radios = findByProp(tree, "name", "auth-mode");
  (propsOf(radios[mode === "signin" ? 0 : 1]!).onChange as () => void)();
};

/** From the code form on screen: send the code, then type a verified one. Returns the last frame. */
async function sendAndVerify(): Promise<ReactNode> {
  actions.requestCodeAction.mockResolvedValue({ ok: true, resendInSeconds: 30 });
  submitForm(render());
  await h.settle();
  const codeStep = render();
  expect(findByType(codeStep, OtpCodeInput)).toHaveLength(1);
  actions.verifyCodeAction.mockResolvedValue({ ok: true, isNewPayer: false });
  const boxes = propsOf(findByType(codeStep, OtpCodeInput)[0]!);
  (boxes.onChange as (v: string) => void)("123456");
  (boxes.onComplete as (v: string) => void)("123456");
  await h.settle();
  return render();
}

describe("'Forgot password?' on the password sign-in", () => {
  it("the login card hands the password form its handler", () => {
    expect(typeof propsOf(passwordForm(render())!).onForgotPassword).toBe("function");
  });

  it("opens the code door with the email carried over and the reason shown", () => {
    play(passwordForm(render()), "onForgotPassword", EMAIL);
    const tree = render();
    expect(passwordForm(tree)).toBeUndefined();
    expect(propsOf(emailField(tree)!).value).toBe(EMAIL);
    expect(textOf(tree)).toContain(FORGOT_PASSWORD_HINT);
    // It is the ordinary code door: its submit requests a code for that email.
    actions.requestCodeAction.mockResolvedValue({ ok: true, resendInSeconds: 30 });
    submitForm(tree);
    expect(actions.requestCodeAction).toHaveBeenCalledWith({ email: EMAIL });
  });

  it("a verified code then opens the set-password step at ?from=reset — not the dashboard", async () => {
    play(passwordForm(render()), "onForgotPassword", EMAIL);
    await sendAndVerify();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(...RESET);
  });
});

describe("any other way in drops the reset", () => {
  it("the one-time-code control is an ordinary sign-in: the dashboard, and no reset hint", async () => {
    play(passwordForm(render()), "onUseEmailCode", EMAIL);
    expect(textOf(render())).not.toContain(FORGOT_PASSWORD_HINT);
    await sendAndVerify();
    expect(navigate).toHaveBeenCalledWith(...DASHBOARD);
  });

  it("back to the password form, then the email code: the dashboard", async () => {
    play(passwordForm(render()), "onForgotPassword", EMAIL);
    (propsOf(button(render(), "Sign in with a password instead")!).onClick as () => void)();
    play(passwordForm(render()), "onUseEmailCode", EMAIL);
    expect(textOf(render())).not.toContain(FORGOT_PASSWORD_HINT);
    await sendAndVerify();
    expect(navigate).toHaveBeenCalledWith(...DASHBOARD);
  });

  it("Create account is never a reset: a new company lands on the dashboard", async () => {
    play(passwordForm(render()), "onForgotPassword", EMAIL);
    pickMode(render(), "signup");
    const tree = render();
    expect(textOf(tree)).not.toContain(FORGOT_PASSWORD_HINT);
    (propsOf(findByType(tree, Input)[0]!).onChange as (e: unknown) => void)({
      target: { value: "Acme Works" },
    });
    actions.signupAction.mockResolvedValue({ ok: true, resendInSeconds: 30 });
    submitForm(render());
    await h.settle();
    const codeStep = render();
    actions.verifyCodeAction.mockResolvedValue({ ok: true, isNewPayer: true });
    const boxes = propsOf(findByType(codeStep, OtpCodeInput)[0]!);
    (boxes.onChange as (v: string) => void)("123456");
    (boxes.onComplete as (v: string) => void)("123456");
    await h.settle();
    expect(navigate).toHaveBeenCalledWith(...DASHBOARD);
  });
});
