import { redirect } from "next/navigation";
import { Icon } from "@badabhai/icons";
import { requirePayer } from "../../lib/auth";
import {
  COMPANY_PROFILE_ONBOARDING_PATH,
  needsCompanyProfile,
} from "../../lib/company-profile-gate";
import { BadaBhaiLogo } from "../../components/ds";
import { SetPasswordForm } from "./set-password-form";
import { SetPasswordSignOut } from "./set-password-signout";
import { SET_PASSWORD_COPY, setPasswordModeFor } from "./messages";

export const dynamic = "force-dynamic";

/**
 * #3110 — the COMPULSORY password step, after company registration and before the portal.
 *
 * Deliberately OUTSIDE the `(portal)` group: no rail, header, breadcrumb or account menu. A payer
 * whose `GET /payer/me` says `has_password: false` is held here by the portal layout (after the
 * company-profile gate, so the two redirects never compete). The only legitimate exit is signing
 * out — there is no skip; OTP sign-in remains available to come back to this same step.
 *
 * It is also the SAME screen for a payer who chooses "Change password" / "Set a password" on
 * /account (`?from=account`): one form, one endpoint. `POST /payer/password/set` keeps the caller
 * signed in, so after a successful save the form continues to the dashboard.
 *
 * P-24 (#3178) — changing an EXISTING password asks for the current one. "Forgot password?" on the
 * sign-in card lands here as `?from=reset` after a code sign-in: the reset step asks for a new
 * password only (the API allows that for a few minutes after a code, and asks for the current
 * password after that; the form then shows the field).
 */
export default async function SetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>;
}) {
  const session = await requirePayer();
  // Company registration comes first (the same order as the portal layout). An incomplete company
  // is never asked for a password yet.
  if (needsCompanyProfile(session)) redirect(COMPANY_PROFILE_ONBOARDING_PATH);

  const { from } = await searchParams;
  const mode = setPasswordModeFor(session.hasPassword, from);
  const copy = SET_PASSWORD_COPY[mode];

  return (
    <div className="login-wrap login-wrap--auth">
      <div className="login-shell onboarding-shell">
        <header className="login-topbar">
          <BadaBhaiLogo
            size={30}
            sub={session.role === "agent" ? "for Agencies" : "for Companies"}
          />
        </header>

        <main className="login-card onboarding-card">
          <div className="login-intro">
            <span className="login-eyebrow">
              <Icon name="lock-key" />
              {copy.eyebrow}
            </span>
            <h1 id="set-password-heading" className="login-card__title">
              {copy.title}
            </h1>
            <p className="login-card__sub">{copy.lead}</p>
          </div>

          <SetPasswordForm mode={mode} identifier={session.email ?? null} />

          {/* The only legitimate exit: signing out. OTP remains available to sign back in and
              reach this same step (there is deliberately no "skip"). */}
          <SetPasswordSignOut />
        </main>
      </div>
    </div>
  );
}
