import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { PayerAuthProvider, PayerSession } from "./types";
import { httpPayerAuthProvider } from "./http-provider";
import { rethrowNavigation } from "../navigation-signal";
import { REQUEST_PATH_HEADER, signInPath } from "../return-path";

/**
 * PayerAuth seam entry point (ADR-0019 Decision B).
 *
 * The rest of the app imports {@link payerAuth} / {@link requirePayer} and never
 * touches a concrete provider. Login is REAL-OTP only: the seam always drives the
 * backend payer-auth routes (`/payer/login/request` → `/payer/login/verify` →
 * `/payer/me`, R16/LC-1). There is NO mock/dev fallback — the portal requires the
 * backend on its API URL. A third-party IdP / MFA is a separate human gate (B-R1).
 */
export function payerAuth(): PayerAuthProvider {
  return httpPayerAuthProvider;
}

/**
 * Resolve the current payer or redirect to /login. The returned `payerId` is the
 * ONLY tenant token any data call may use — it comes from the SERVER-HELD session,
 * never from a client param (XB-A: every payer action is bound to the caller's own
 * payer_id; a client cannot supply another payer's id).
 *
 * #3178: the redirect carries the page asked for (`/login?next=…`, P-71), so the company returns
 * to it after signing in. A session that could not be CHECKED (a 5xx or network failure) is not a
 * sign-out: `currentSession()` throws, and the error boundary shows "trouble connecting" (P-27).
 */
export async function requirePayer(): Promise<PayerSession> {
  const session = await payerAuth().currentSession();
  if (!session) redirect(signInPath(await requestedPath()));
  return session;
}

/**
 * The path and query of the page being opened, as the middleware recorded it (src/middleware.ts),
 * or null outside a request. A Server Action posts to the page it was called from, so the same
 * header names that page.
 */
async function requestedPath(): Promise<string | null> {
  try {
    return (await headers()).get(REQUEST_PATH_HEADER);
  } catch (err) {
    rethrowNavigation(err);
    // No request scope (a unit test, a build step): there is no page to return to.
    return null;
  }
}

export type { PayerSession, PayerAuthProvider, PayerRole } from "./types";
