import { ACTION_ICON, Icon } from "@badabhai/icons";
import { payerAuth } from "../../../lib/auth";
import { BadaBhaiLogo } from "../../../components/ds";
import { NavPendingStatus } from "../../../components/nav-pending";
import { PortalLink } from "../../../components/portal-link";
import { SetPasswordSignOut } from "../../set-password/set-password-signout";
import { AcceptInvite, MissingInviteCode } from "./accept-invite";
import { ACCEPT_INVITE_COPY as COPY } from "./messages";

export const dynamic = "force-dynamic";

/** Where sign-in returns to: this landing, with its code (a same-site path, never a full URL). */
function signInHref(token: string): string {
  const back = `/team/accept?token=${encodeURIComponent(token)}`;
  return `/login?next=${encodeURIComponent(back)}`;
}

/**
 * Invite ACCEPT landing (ADR-0027 / B5.5) — the page the accept-link email points at
 * (MEMBER_INVITE_ACCEPT_URL = `…/team/accept`). NOT owner-gated: any signed-in payer may accept
 * an invite addressed to them; the API binds the accept to that verified identity (XB-A) and to
 * the invited email. The single-use token rides the URL only — it is handed straight to the
 * action (and, signed out, back to this same page through sign-in), never logged or rendered.
 *
 * #3178 — Deliberately OUTSIDE the `(portal)` group, like /onboarding and /set-password. Inside
 * it, the portal layout's compulsory steps sent a newly signed-up invitee to company onboarding
 * before they could accept, as if they had to register a company of their own. Here:
 *  - SIGNED OUT, the page says how to reach the existing team — sign in, or create an account,
 *    with the invited email — and links to sign-in with a way back here. It used to redirect to
 *    /login and lose the link.
 *  - SIGNED IN, the accept button shows whatever compulsory step the account still has, so an
 *    invitee joins first; the inviting company's registration then counts for them (API #3178).
 * Static copy only: nothing names an organisation, an email that is not the viewer's own, or
 * whether an account exists (ADR-0047).
 */
export default async function AcceptInvitePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const session = await payerAuth().currentSession();
  const { token: rawToken } = await searchParams;
  const token = typeof rawToken === "string" ? rawToken.trim() : "";

  return (
    <div className="login-wrap login-wrap--auth">
      {/* This route has no portal shell: the navigation cue's bar and status line live here. */}
      <NavPendingStatus />
      <div className="login-shell onboarding-shell">
        <header className="login-topbar">
          <BadaBhaiLogo
            size={30}
            sub={
              session ? (session.role === "agent" ? "for Agencies" : "for Companies") : undefined
            }
          />
        </header>

        <main className="login-card onboarding-card">
          {/* `.team-accept-page` only NAMESPACES this screen's layout rules (the "W3-B" block in
              globals.css) — it carries no styling of its own. */}
          <div className="team-accept-page">
            <div className="login-intro">
              <span className="login-eyebrow">
                <Icon name={ACTION_ICON.users} />
                {COPY.eyebrow}
              </span>
              <h1 className="login-card__title">{COPY.title}</h1>
              <p className="login-card__sub">{COPY.lead}</p>
            </div>

            {token === "" ? (
              <MissingInviteCode />
            ) : session === null ? (
              <section aria-labelledby="team-accept-signin">
                <h2 id="team-accept-signin" className="panel__title">
                  {COPY.signedOut.heading}
                </h2>
                <ol>
                  {COPY.signedOut.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <div className="form-actions">
                  <PortalLink
                    className="bb-btn bb-btn--primary"
                    href={signInHref(token)}
                    pendingLabel={COPY.signedOut.ctaPending}
                  >
                    <span>{COPY.signedOut.cta}</span>
                    <Icon name={ACTION_ICON.next} />
                  </PortalLink>
                </div>
                <p className="form__hint">{COPY.signedOut.afterSignIn}</p>
              </section>
            ) : (
              <>
                {session.email ? (
                  <p className="form__hint">
                    {COPY.signedIn.as} <strong>{session.email}</strong>
                  </p>
                ) : null}
                <p className="form__hint">{COPY.signedIn.hint}</p>
                <AcceptInvite token={token} />
                <SetPasswordSignOut />
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
