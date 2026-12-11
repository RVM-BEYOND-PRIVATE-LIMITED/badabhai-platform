import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { displayThemeToPreference } from "@badabhai/theme-web";
import { requirePayer } from "../../lib/auth";
import { getOrgRole } from "../../lib/auth/org-roles";
import { compulsoryStepFor } from "../../lib/password-gate";
import { agencyFlags } from "../../lib/config";
import { getCredits } from "../../lib/payer-api";
import { getDisplayPrefsCached } from "../../lib/display-prefs";
import { savePayerTheme } from "./display-prefs-actions";
import { BadaBhaiLogo, Badge, ThemeToggle } from "../../components/ds";
import { PortalLink } from "../../components/portal-link";
import { AccountMenu } from "./account-menu";
import { BalanceChip } from "./balance-chip";
import { AppShell } from "./app-shell";
import { ProfileReminder } from "./profile-reminder";
import { navSections } from "./nav-model";
import { PortalBreadcrumb } from "./portal-breadcrumb";
import { PageTitleHeading } from "./page-title-heading";
import { RailPress } from "./rail-press";
import { rethrowNavigation } from "../../lib/navigation-signal";

export const dynamic = "force-dynamic";

/** The portal home, where the rail's brand lockup goes. */
const HOME = "/dashboard";

/**
 * Authenticated portal shell (IA-1 — rebuilt from a wrapping top nav onto a levelled left
 * rail + sticky header).
 *
 * ONLY THE VISUAL AND NAVIGATIONAL LAYER CHANGED. The authorization model is byte-for-byte
 * the one that was here before, and is still ROLE-AWARE on two dimensions:
 *  - ACCOUNT role (`session.role` employer|agent) → product LABELING (Company vs Agency)
 *    and which route group is offered;
 *  - ORG role (`getOrgRole` owner|recruiter, from `GET /payer/me` — #2079) → whether the
 *    Owner-only nav AFFORDANCE (Team) shows. Credits is offered to every member (owner ruling
 *    2026-10-07).
 *
 * `requirePayer()` resolves the SERVER-HELD signed session (or redirects to /login), so
 * every page here is guaranteed a payer principal — and every data call binds to THAT
 * payer's id (XB-A).
 *
 * AUTHORIZATION IS THE SERVER GATE, NEVER THE NAV. The rail only hides links a member
 * cannot use, as an affordance — a Recruiter who navigates straight to /team still hits
 * `requireOwner()` and gets a NEUTRAL 404. Agency-only authz is `requireAgent()`
 * inside that route group, not the missing link. The opaque payer is rendered only as
 * coarse role badges.
 *
 * The agency items follow the agency-portal flag their pages check (nav-model.ts), so a
 * switched-off agency surface leaves the rail rather than linking to 404s.
 *
 * The balance chip is a courtesy read; it FAILS SOFT (hidden on a read error) so a
 * transient credits outage never blanks the whole shell. It is the ONE place the shell shows
 * the balance, in "credits" (the unit every billing surface uses) with the wallet icon.
 */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const session = await requirePayer();
  // #3103 / #3110 — COMPULSORY steps before the portal, in order: company registration first,
  // then a usable password. While `registration_complete` is explicitly false the payer is held
  // at onboarding; only once that is complete and `has_password` is explicitly false are they
  // held at the bare set-password route. `undefined` (an older API) never gates either step.
  const compulsory = compulsoryStepFor(session);
  if (compulsory) redirect(compulsory);
  // #2822: the server-saved choice, read after sign-in. When it is open the server value wins
  // over the cookie and the toggle PATCHes; when it is closed the toggle is unchanged THEME-1.
  const displayPrefs = await getDisplayPrefsCached();
  const themeOpen = displayPrefs?.theme_open === true;
  const themePreference = themeOpen
    ? displayThemeToPreference(displayPrefs.theme)
    : undefined;
  const isAgency = session.role === "agent";
  // Org-role is for AFFORDANCES only (the Team link). The gate is the decision (requireOwner).
  const isOwner = getOrgRole(session) === "owner";

  const sections = navSections({
    isAgency,
    isOwner,
    agencyPortalEnabled: agencyFlags().agencyPortalEnabled,
  });

  let balance: number | null = null;
  // When it was read (#2585): the chip shows a balance an unlock published only if the server read
  // that one later (components/live-balance.ts).
  const balanceAsOf = Date.now();
  try {
    balance = (await getCredits()).balance;
  } catch (err) {
    rethrowNavigation(err);
    balance = null; // fail soft — the shell still renders without the chip
  }

  return (
    <AppShell
      sections={sections}
      brand={
        /* Brand lockup → Dashboard (the portal home). Authorization is unchanged: the
           target route is itself behind requirePayer(). The rail is a Shift Blue band, so
           the lockup takes its on-ink form; the persona is its caption. */
        <PortalLink
          className="pshell__brandlink"
          href={HOME}
          pendingLabel="Dashboard"
          aria-label="BadaBhai — go to dashboard"
        >
          <BadaBhaiLogo
            theme="ink"
            size={30}
            sub={`for ${isAgency ? "Agencies" : "Companies"}`}
          />
          {/* A press on the lockup is a press on the rail's Dashboard row: the marker moves there
              at once, not once the dashboard has rendered (W6 #2586, rail-press.tsx). */}
          <RailPress href={HOME} />
        </PortalLink>
      }
      header={
        <>
          <PageTitleHeading sections={sections} isAgency={isAgency} />
          <PortalBreadcrumb sections={sections} />
          <div className="pshell__headeractions">
            {balance != null ? (
              /* The balance is the number a payer checks most often and the one that blocks
                 the core loop when it hits zero, so it is a LINK to Credits rather than a
                 decorative chip — for every member, since any member can buy (owner ruling
                 2026-10-07). Below ~540px its unit word is hidden visually; the chip keeps an
                 accessible name and a tooltip (balance-chip.tsx). */
              <BalanceChip balance={balance} balanceAsOf={balanceAsOf} linkToCredits />
            ) : null}
            {/* Light/dark theme — a per-user display preference, role-agnostic. */}
            <ThemeToggle
              initialPreference={themePreference}
              onPersist={themeOpen ? savePayerTheme : undefined}
            />
            {/* Sign-out lives INSIDE this menu. The shell used to carry a second,
                standalone sign-out icon beside it; two controls for one destructive action
                is a duplicate affordance, and the menu is where a user looks for it. */}
            <AccountMenu
              orgName={session.displayLabel}
              email={session.email}
              phoneLast4={session.phoneLast4}
              role={session.role}
              status={session.status}
            />
          </div>
        </>
      }
      reminder={
        session.registrationComplete === true &&
        (session.profileMissingFields?.length ?? 0) > 0 ? (
          <ProfileReminder
            missingFields={session.profileMissingFields ?? []}
            movedFromCampus={session.movedFromCampus === true}
          />
        ) : null
      }
      footer={
        <div className="pshell__whoami">
          <Badge tone={isAgency ? "info" : "neutral"} upper>
            {isAgency ? "Agency" : "Company"}
          </Badge>
        </div>
      }
    >
      {children}
    </AppShell>
  );
}
