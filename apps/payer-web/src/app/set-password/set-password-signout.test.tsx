import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type * as ReactModule from "react";

/**
 * #3110 — the set-password step's sign-out when the request gets NO answer (offline, a dropped
 * connection, a deploy mid-session): `logoutAction`'s promise rejects. The transition must settle
 * — React then drops `pending`, so the button reads "Sign out" again — instead of throwing to the
 * error boundary; the action's own `redirect("/login")` must still go through. Node env: the
 * transition is captured from a mocked `useTransition`; the form's submit is called directly.
 */

const startSignOut = vi.fn((cb: () => unknown) => cb());
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return { ...actual, useTransition: () => [false, startSignOut] };
});
vi.mock("../../components/nav-pending", () => ({ useNavigationCue: () => {} }));
const logoutAction = vi.fn();
vi.mock("../(portal)/logout-action", () => ({ logoutAction: () => logoutAction() }));

const { SetPasswordSignOut } = await import("./set-password-signout");

function submit(): Promise<unknown> {
  const form = SetPasswordSignOut() as ReactElement<{
    onSubmit: (e: { preventDefault: () => void }) => void;
  }>;
  form.props.onSubmit({ preventDefault: () => {} });
  return startSignOut.mock.results[0]!.value as Promise<unknown>;
}

beforeEach(() => {
  startSignOut.mockClear();
  logoutAction.mockReset();
});

describe("SetPasswordSignOut — a dropped connection", () => {
  it("a rejected sign-out settles the transition (the button is usable again), no throw", async () => {
    logoutAction.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(submit()).resolves.toBeUndefined();
    expect(logoutAction).toHaveBeenCalledTimes(1);
  });

  it("the action's own redirect('/login') still goes through", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/login;307;",
    });
    logoutAction.mockRejectedValue(redirect);
    await expect(submit()).rejects.toBe(redirect);
  });
});
