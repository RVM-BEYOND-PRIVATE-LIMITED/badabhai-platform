/**
 * "We could not check the session right now" (#3178, P-27) — NOT "signed out".
 *
 * `currentSession()` reads `GET /payer/me` on every portal request. Only the API saying the session
 * is over signs a company out (to `/login`); a 5xx, a network failure or an answer that does not
 * parse is a connection problem, and the company stays signed in. `currentSession()` throws this
 * error then, and the error boundary (`app/error.tsx`, `app/(portal)/error.tsx`) shows the
 * "trouble connecting" screen with Try again instead of the sign-in page.
 *
 * The boundary recognises it by its `digest`: Next passes a thrown error's own `digest` to the
 * browser unchanged (and only the digest — never the message), so this module has no server
 * imports and the boundary can import the check.
 */

export const SESSION_UNAVAILABLE_DIGEST = "PAYER_SESSION_UNAVAILABLE";

export class PayerSessionUnavailableError extends Error {
  readonly digest = SESSION_UNAVAILABLE_DIGEST;

  constructor() {
    super("payer session could not be checked");
    this.name = "PayerSessionUnavailableError";
  }
}

/** Is this the "could not check the session" error (on the server, or as the boundary sees it)? */
export function isSessionUnavailableError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const digest = (err as { digest?: unknown }).digest;
  // Next may append "@<code>" to a digest it forwards; the part before it is the error's own.
  return typeof digest === "string" && digest.split("@")[0] === SESSION_UNAVAILABLE_DIGEST;
}
