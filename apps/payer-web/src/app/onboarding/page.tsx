import { redirect } from "next/navigation";
import { Icon } from "@badabhai/icons";
import { requirePayer } from "../../lib/auth";
import { getCompanyProfile } from "../../lib/payer-api";
import { needsCompanyProfile } from "../../lib/company-profile-gate";
import { needsPassword, SET_PASSWORD_PATH } from "../../lib/password-gate";
import { BadaBhaiLogo } from "../../components/ds";
import { RetryButton } from "../../components/retry-button";
import { CompanyProfileForm } from "../(portal)/account/company-profile-form";
// The same sign-out the set-password step uses (one exit, one behaviour).
import { SetPasswordSignOut as OnboardingSignOut } from "../set-password/set-password-signout";

export const dynamic = "force-dynamic";

/**
 * #3103 — the COMPULSORY company-registration step, after OTP sign-in and before the portal.
 *
 * Deliberately OUTSIDE the `(portal)` group: this route renders no rail, header, breadcrumb or
 * account menu. The step is compulsory, so there is no skip — the only way on is a successful
 * `POST /payer/company-profile`, after which the form continues to the dashboard and the portal
 * layout's session read (`registration_complete: true`) lets the payer in.
 *
 * #3178 (P-34) — the one exit is signing out, shown under the form AND under the read-failure
 * state, so nobody is ever stuck here (a company with no GST registration, a team invitee who
 * signed in before accepting their invite). GSTIN is optional on the form itself.
 *
 * It reuses the SAME {@link CompanyProfileForm} as the /account edit surface (#3098/#3100): only
 * the route and the continue target differ, so onboarding and editing can never drift.
 *
 * A payer who has already completed registration (or an API that does not send the field yet)
 * is sent straight on. A failed profile read is a neutral retry, never a blank screen.
 */
export default async function CompanyProfileOnboardingPage() {
  const session = await requirePayer();
  if (!needsCompanyProfile(session)) {
    // #3110 — registration is done; the next compulsory step (if any) is the password.
    redirect(needsPassword(session) ? SET_PASSWORD_PATH : "/dashboard");
  }

  // `GET /payer/company-profile` is exempt from the backend gate, so it resolves while the payer
  // is still incomplete. `null` on any read failure → a neutral retry (never a blank form).
  const companyProfile = await getCompanyProfile().catch(() => null);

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
              <Icon name="buildings" />
              Company registration
            </span>
            <h1 className="login-card__title">Complete your company details</h1>
            <p className="login-card__sub">
              Complete your company details to continue to your hiring desk.
            </p>
          </div>

          {companyProfile ? (
            <CompanyProfileForm
              kind={companyProfile.kind}
              profile={companyProfile}
              successHref="/dashboard"
            />
          ) : (
            <div className="state state--error">
              <span className="state__icon">
                <Icon name="warning-circle" />
              </span>
              <h2 className="state__title">Registration unavailable</h2>
              <p className="state__body">
                We couldn&rsquo;t load your registration form right now. Nothing has changed
                &mdash; please retry shortly.
              </p>
              <div className="state__actions">
                <RetryButton />
              </div>
            </div>
          )}

          {/* The only exit: signing out (there is deliberately no "skip"). */}
          <OnboardingSignOut />
        </main>
      </div>
    </div>
  );
}
