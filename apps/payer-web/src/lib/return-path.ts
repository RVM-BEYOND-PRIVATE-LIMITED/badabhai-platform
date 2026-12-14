/**
 * The page a company asked for, carried through sign-in (#3178, P-71).
 *
 * `requirePayer()` sends a signed-out company to `/login?next=<path and query>`; after a code,
 * password or sign-up sign-in the login form opens `next` instead of the dashboard. That is how an
 * applicant link or a team-invite link (`/team/accept?token=…`) survives the sign-in.
 *
 * `next` arrives in a URL anyone can write, so only a SAME-SITE RELATIVE path is ever used: it
 * starts with exactly one "/", has no scheme, no "//", no backslash, no control character or
 * space, and is not the sign-in page itself. Anything else falls back to the dashboard.
 *
 * Plain functions with no imports: the middleware (edge), server pages and the login form (browser)
 * all read the same rules.
 */

/** The request header the middleware fills with the path and query of the page being opened. */
export const REQUEST_PATH_HEADER = "x-bb-request-path";

/** The sign-in page. */
export const SIGN_IN_PATH = "/login";

/** Where a company lands after sign-in when it asked for nothing (or for something unusable). */
export const DEFAULT_SIGNED_IN_PATH = "/dashboard";

/** The query parameter that carries the page asked for. */
export const RETURN_PARAM = "next";

/** A path longer than this is not a page a company typed or clicked; it is dropped. */
const MAX_RETURN_PATH = 2048;

/** Next's internal query parameter on a client-side navigation's data request. */
const INTERNAL_QUERY_PARAMS: readonly string[] = ["_rsc"];

/** A fixed origin to resolve against: whatever the input, the result must stay on it. */
const PROBE_ORIGIN = "https://return-path.invalid";

/**
 * The path to return to after sign-in, or null when `raw` is not a safe same-site path.
 * Returns the normalised `pathname + search + hash`.
 */
export function safeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length === 0 || raw.length > MAX_RETURN_PATH) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (hasUnsafeCharacter(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PROBE_ORIGIN) return null;
  if (url.pathname === SIGN_IN_PATH || url.pathname.startsWith(`${SIGN_IN_PATH}/`)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** A backslash, a space or a control character: none belongs in a portal path. */
function hasUnsafeCharacter(raw: string): boolean {
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || ch === "\\") return true;
  }
  return false;
}

/** The sign-in URL that returns to `next` (when it is safe), else the plain sign-in page. */
export function signInPath(next: unknown): string {
  const safe = safeReturnPath(next);
  if (!safe || safe === "/") return SIGN_IN_PATH;
  return `${SIGN_IN_PATH}?${RETURN_PARAM}=${encodeURIComponent(safe)}`;
}

/** Where to go once signed in: the safe `next`, else the dashboard. */
export function signedInDestination(next: unknown): string {
  return safeReturnPath(next) ?? DEFAULT_SIGNED_IN_PATH;
}

/**
 * The path and query of a request, as the middleware records it — Next's internal data-request
 * parameter removed, so a client-side navigation and a full page load record the same path.
 */
export function requestPathOf(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  for (const name of INTERNAL_QUERY_PARAMS) params.delete(name);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}
