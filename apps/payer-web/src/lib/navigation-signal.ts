/**
 * Let Next.js's own control-flow throws through a `catch` (#3178, P-69).
 *
 * Next moves a request with a THROW: `redirect()` (the company-profile gate's bounce to
 * onboarding in `payer-http.ts`, `requirePayer()`'s bounce to sign-in), `notFound()`, and the
 * dynamic-rendering bailouts. A Server Action that redirects also REJECTS the browser's `await` of
 * it with the same throw, which the RedirectBoundary turns into the navigation. A `catch` that
 * turns every failure into an inline "unavailable" message eats that throw, and the company sees an
 * error instead of the page it was sent to.
 *
 * So every `catch` around awaited work calls {@link rethrowNavigation} first (or ends by
 * rethrowing what it caught); `src/app/catch-lets-navigation-through.test.ts` fails the build on a
 * new one that does neither.
 *
 * WHY NOT `unstable_rethrow` FROM `next/navigation` DIRECTLY. It is the same rule, but ~40 test
 * files mock `next/navigation` with a factory that names only `redirect` / `notFound` /
 * `useRouter`, and a module that reads a name the factory left out throws in the test. This
 * mirror has no imports, so it works in every module and every test. `navigation-signal.test.ts`
 * holds it to the real `unstable_rethrow` (and the real `redirect()` / `notFound()`), so a Next
 * upgrade that changes the signals fails there first.
 */

/** Digests Next gives its control-flow errors that do not start with `NEXT_`. */
const OTHER_NEXT_DIGESTS: ReadonlySet<string> = new Set([
  "DYNAMIC_SERVER_USAGE",
  "BAILOUT_TO_CLIENT_SIDE_RENDERING",
  "HANGING_PROMISE_REJECTION",
]);

/** React's postpone signal (partial prerendering) — not enabled here, recognised all the same. */
const POSTPONE = Symbol.for("react.postpone");

/** Is `err` one of Next's navigation / rendering signals (never a real failure)? */
export function isNavigationSignal(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  if ((err as { $$typeof?: unknown }).$$typeof === POSTPONE) return true;
  const digest = (err as { digest?: unknown }).digest;
  if (typeof digest !== "string") return false;
  return digest.startsWith("NEXT_") || OTHER_NEXT_DIGESTS.has(digest);
}

/**
 * Throw `err` again when it is a Next signal (or carries one as its `cause`), so the redirect or
 * not-found it stands for still happens; otherwise return and let the `catch` handle a real
 * failure. Call it as the FIRST statement of a `catch`.
 */
export function rethrowNavigation(err: unknown): void {
  if (isNavigationSignal(err)) throw err;
  if (err instanceof Error && "cause" in err) rethrowNavigation(err.cause);
}
