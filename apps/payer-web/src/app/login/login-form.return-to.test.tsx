import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, findByType, propsOf, textOf } from "../../../test/hook-harness";

/**
 * #3178 — the login form, followed through real state changes (test/hook-harness.ts):
 *  - P-71: a session opened by a code (sign-in or sign-up) goes to the page the company asked for
 *    (`returnTo`), checked again here — anything but a same-site path goes to the dashboard;
 *  - P-30: a Server Action call that never reached the portal shows the no-connection line, and a
 *    code that was never checked stays in the boxes;
 *  - P-70: the sign-up phone takes a 10-digit mobile in any usual format and sends E.164.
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
const { OtpCodeInput } = await import("../../components/otp-input");
const { Input, Toast } = await import("../../components/ds");
const { INVALID_PHONE, NO_CONNECTION } = await import("./messages");

const EMAIL = "owner@example.com";
// LoginForm's useState order (login-form.tsx): mode 1, step 2, email 3, orgName 4, phone 5, code 6,
// method 15.
const SLOT = { mode: 1, step: 2, email: 3, orgName: 4, phone: 5, code: 6, method: 15 } as const;

beforeEach(() => {
  vi.stubGlobal("document", { getElementById: () => ({ focus: () => undefined }) });
  navigate.mockReset();
  for (const fn of Object.values(actions)) fn.mockReset();
});

type Props = { returnTo?: string } | undefined;
const render = (props?: Props) => h.render(LoginForm as (props: Props) => ReactElement, props);

function open(seeds: Partial<Record<keyof typeof SLOT, unknown>>, props?: Props): ReactElement {
  const seed: unknown[] = [];
  for (const [k, v] of Object.entries(seeds)) seed[SLOT[k as keyof typeof SLOT]] = v;
  h.reset(seed);
  return render(props);
}
const codeStep = (props?: Props, mode: "signin" | "signup" = "signin") =>
  open({ mode, step: "code", email: EMAIL, code: "123456", method: "code" }, props);

const submit = (tree: ReactNode) =>
  (propsOf(findByType(tree, "form")[0]!).onSubmit as (e: { preventDefault: () => void }) => void)({
    preventDefault: () => {},
  });
const toastText = (tree: ReactNode, tone: string) => {
  const toast = findByType(tree, Toast).find((t) => propsOf(t).tone === tone);
  return toast ? textOf(propsOf(toast).children as ReactNode) : undefined;
};

describe("P-71 · a code sign-in opens the page asked for", () => {
  it.each(["signin", "signup"] as const)(
    "from %s: the team-invite link, cued and replacing /login",
    async (mode) => {
      actions.verifyCodeAction.mockResolvedValue({ ok: true, isNewPayer: mode === "signup" });
      submit(codeStep({ returnTo: "/team/accept?token=abc" }, mode));
      await h.settle();
      expect(navigate).toHaveBeenCalledWith("/team/accept?token=abc", {
        pendingLabel: "your page",
        replace: true,
        refresh: true,
      });
    },
  );

  it.each([undefined, "//elsewhere.example/x", "https://elsewhere.example/", "/login"])(
    "returnTo %j → the dashboard",
    async (returnTo) => {
      actions.verifyCodeAction.mockResolvedValue({ ok: true, isNewPayer: false });
      submit(codeStep(returnTo === undefined ? undefined : { returnTo }));
      await h.settle();
      expect(navigate).toHaveBeenCalledWith("/dashboard", {
        pendingLabel: "Dashboard",
        replace: true,
        refresh: true,
      });
    },
  );
});

describe("P-30 · no connection", () => {
  it("verify never reached the portal: the no-connection line, the code kept for another try", async () => {
    actions.verifyCodeAction.mockRejectedValue(new TypeError("Failed to fetch"));
    submit(codeStep());
    await h.settle();
    const tree = render();
    expect(toastText(tree, "danger")).toBe(NO_CONNECTION);
    expect(propsOf(findByType(tree, OtpCodeInput)[0]!).value).toBe("123456");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("a code request that never reached the portal: the no-connection line, still on the entry step", async () => {
    actions.requestCodeAction.mockRejectedValue(new TypeError("Failed to fetch"));
    submit(open({ mode: "signin", step: "entry", email: EMAIL, method: "code" }));
    expect(actions.requestCodeAction).toHaveBeenCalledTimes(1);
    await h.settle();
    const tree = render();
    expect(toastText(tree, "danger")).toBe(NO_CONNECTION);
    expect(findByType(tree, OtpCodeInput)).toHaveLength(0);
  });

  it("a sign-up that never reached the portal: the same line", async () => {
    actions.signupAction.mockRejectedValue(new TypeError("Failed to fetch"));
    submit(open({ mode: "signup", step: "entry", email: EMAIL, orgName: "Acme Tools" }));
    expect(actions.signupAction).toHaveBeenCalledTimes(1);
    await h.settle();
    expect(toastText(render(), "danger")).toBe(NO_CONNECTION);
  });
});

describe("P-70 · the sign-up phone", () => {
  it.each(["98765 43210", "09876543210", "+91 98765 43210"])(
    "%j is sent as +919876543210",
    (typed) => {
      actions.signupAction.mockResolvedValue({ ok: true, resendInSeconds: 30 });
      submit(
        open({ mode: "signup", step: "entry", email: EMAIL, orgName: "Acme Tools", phone: typed }),
      );
      expect(actions.signupAction).toHaveBeenCalledWith(
        expect.objectContaining({ phone: "+919876543210", email: EMAIL, orgName: "Acme Tools" }),
      );
    },
  );

  it("a number that is not a mobile is refused inline, nothing sent", async () => {
    submit(
      open({ mode: "signup", step: "entry", email: EMAIL, orgName: "Acme Tools", phone: "12345" }),
    );
    expect(actions.signupAction).not.toHaveBeenCalled();
    await h.settle();
    const phoneInput = findByType(render(), Input).find((i) => propsOf(i).autoComplete === "tel");
    expect(propsOf(phoneInput!).error).toBe(INVALID_PHONE);
  });
});
