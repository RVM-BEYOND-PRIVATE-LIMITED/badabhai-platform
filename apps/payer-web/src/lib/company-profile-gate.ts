import type { PayerSession } from "./auth/types";

/**
 * #3103 — the compulsory company-registration gate (frontend half).
 *
 * The backend (COMPANY_PROFILE_GATE_ROLLOUT) answers `GET /payer/me` with
 * `registration_complete`, computed on the COMPANY/TENANT — a team member inherits it. When it
 * is explicitly `false`, the payer is held at the onboarding route: the portal chrome is not
 * rendered, the existing {@link CompanyProfileForm} is the whole screen, and there is no skip.
 *
 * ABSENT IS NOT INCOMPLETE: the frontend ships BEFORE the rollout is armed, so an older API that
 * does not send the field must not trap every payer at onboarding. Only an explicit `false` gates.
 */

/** The onboarding route (outside the `(portal)` group — no rail/header, by construction). */
export const COMPANY_PROFILE_ONBOARDING_PATH = "/onboarding";

/** Must this session be held at the company-registration step? */
export function needsCompanyProfile(
  session: Pick<PayerSession, "registrationComplete">,
): boolean {
  return session.registrationComplete === false;
}
