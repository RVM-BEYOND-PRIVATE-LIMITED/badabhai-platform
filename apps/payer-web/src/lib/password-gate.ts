import type { PayerSession } from "./auth/types";
import { COMPANY_PROFILE_ONBOARDING_PATH } from "./company-profile-gate";

/**
 * #3110 — the compulsory password gate (frontend half).
 *
 * `GET /payer/me` answers `has_password` for the caller's login: true only when a password is set
 * and not revoked (a temporary password reads false). When it is explicitly `false`, the payer is
 * held at `/set-password` before the portal renders — the same UI gate as the company-profile
 * redirect, and never enforced by the API, because OTP sign-in stays a first-class door.
 *
 * ORDER MATTERS: the company profile is checked first (portal layout). Only a payer whose
 * registration is complete is sent here, so the two redirects never compete.
 *
 * ABSENT IS NOT MISSING: the frontend ships before every API sends the field, so an older API's
 * `undefined` must never trap a payer. Only an explicit `false` gates.
 */

/** The set-password route (outside the `(portal)` group — no rail/header, by construction). */
export const SET_PASSWORD_PATH = "/set-password";

/**
 * P-24 (#3178) — "Forgot password?": after a sign-in code is accepted, the login card opens the
 * set-password step with `?from=reset`, which asks for a new password but not the current one. The
 * API decides whether that is allowed (a session a code opened minutes ago); the page only words it.
 */
export const PASSWORD_RESET_FROM = "reset";
export const PASSWORD_RESET_PATH = `${SET_PASSWORD_PATH}?from=${PASSWORD_RESET_FROM}`;

/** Must this session be held at the set-password step? */
export function needsPassword(session: Pick<PayerSession, "hasPassword">): boolean {
  return session.hasPassword === false;
}

/**
 * The next compulsory step for a session, in order: company registration, then password, then the
 * portal. `null` means the payer may enter. Shared by the portal layout, login and onboarding so
 * the three can never disagree about which gate wins.
 */
export function compulsoryStepFor(
  session: Pick<PayerSession, "registrationComplete" | "hasPassword">,
): string | null {
  if (session.registrationComplete === false) return COMPANY_PROFILE_ONBOARDING_PATH;
  if (needsPassword(session)) return SET_PASSWORD_PATH;
  return null;
}
