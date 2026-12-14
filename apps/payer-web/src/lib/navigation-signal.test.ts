import { describe, expect, it } from "vitest";
import { notFound, redirect, unstable_rethrow } from "next/navigation";
import { isNavigationSignal, rethrowNavigation } from "./navigation-signal";
import { PayerForbiddenError, PayerHttpError } from "./payer-errors";

/**
 * #3178 (P-69) — `rethrowNavigation` is a dependency-free mirror of Next's `unstable_rethrow`. It
 * is held here to the REAL framework: the real `redirect()` / `notFound()` throws, and the real
 * `unstable_rethrow`'s verdict on every sample. A Next upgrade that changes its signals fails here,
 * before a `catch` somewhere starts eating a redirect again.
 */

function thrownBy(fn: () => never): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected a throw");
}

function rethrows(check: (err: unknown) => void, err: unknown): boolean {
  try {
    check(err);
    return false;
  } catch (again) {
    expect(again).toBe(err instanceof Error && !isNavigationSignal(err) ? err.cause : err);
    return true;
  }
}

const REDIRECT = thrownBy(() => redirect("/onboarding"));
const NOT_FOUND = thrownBy(() => notFound());

const SIGNALS: Array<[string, unknown]> = [
  ["redirect('/onboarding')", REDIRECT],
  ["notFound()", NOT_FOUND],
];

const FAILURES: Array<[string, unknown]> = [
  ["a plain Error", new Error("boom")],
  ["a payer API 503", new PayerHttpError("/payer/me", 503)],
  ["a payer API 403", new PayerForbiddenError("/payer/x", null, [], null)],
  ["a network TypeError", new TypeError("fetch failed")],
  ["a string", "boom"],
  ["null", null],
  ["an error with an app digest", Object.assign(new Error("x"), { digest: "123456789" })],
];

describe("rethrowNavigation — lets Next's own throws through a catch (P-69)", () => {
  it.each(SIGNALS)("rethrows %s, exactly as unstable_rethrow does", (_name, err) => {
    expect(isNavigationSignal(err)).toBe(true);
    expect(rethrows(rethrowNavigation, err)).toBe(true);
    expect(rethrows(unstable_rethrow, err)).toBe(true);
  });

  it.each(FAILURES)("returns for %s, exactly as unstable_rethrow does", (_name, err) => {
    expect(isNavigationSignal(err)).toBe(false);
    expect(rethrows(rethrowNavigation, err)).toBe(false);
    expect(rethrows(unstable_rethrow, err)).toBe(false);
  });

  it("rethrows a signal carried as an error's cause, as unstable_rethrow does", () => {
    const wrapped = new Error("wrapped", { cause: REDIRECT });
    expect(rethrows(rethrowNavigation, wrapped)).toBe(true);
    expect(rethrows(unstable_rethrow, wrapped)).toBe(true);
  });

  it("names the redirect target in the signal it lets through", () => {
    expect(String((REDIRECT as { digest?: unknown }).digest)).toContain("/onboarding");
  });
});
