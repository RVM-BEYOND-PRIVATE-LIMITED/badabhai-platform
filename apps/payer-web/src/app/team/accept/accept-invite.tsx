"use client";

import { useState, useTransition } from "react";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { Button } from "../../../components/ds";
import { PortalLink } from "../../../components/portal-link";
import { NETWORK_ERROR_MESSAGE } from "../../../lib/api-error-messages";
import { rethrowNavigation } from "../../../lib/navigation-signal";
import { acceptInviteAction } from "../../(portal)/team/actions";

/**
 * Client ACCEPT affordance (ADR-0027 / B5.5). Runs in the BROWSER and sees NO secret; it calls the
 * {@link acceptInviteAction} Server Action, which re-validates the token + binds the accept to the
 * server-held session identity. The single-use token is passed straight through from the URL — it
 * is never rendered, logged, or echoed in a result message. A bad/expired/mismatched token yields a
 * NEUTRAL failure (no-oracle).
 *
 * UI-1: the three outcomes now speak the shared language — a missing code is an error `state` with
 * a way out, and the accepted / rejected results are `alert` bands. The failure copy is still the
 * server's neutral message, rendered verbatim.
 *
 * #3178 — moved with its page out of the `(portal)` group (see ./page.tsx), unchanged otherwise.
 */
export function AcceptInvite({ token }: { token: string }) {
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const hasToken = token.trim().length > 0;

  function onAccept() {
    setResult(null);
    startTransition(async () => {
      try {
        setResult(await acceptInviteAction({ token }));
      } catch (err) {
        rethrowNavigation(err);
        // No answer (offline / deploy mid-session): a failed accept in the same band, not a throw
        // to the error boundary.
        setResult({ ok: false, message: NETWORK_ERROR_MESSAGE });
      }
    });
  }

  if (!hasToken) {
    return <MissingInviteCode />;
  }

  if (result?.ok) {
    return (
      <div className="alert alert--success">
        <Icon name="check-circle" className="alert__icon" />
        <div className="alert__text">
          <p className="alert__title">Invite accepted</p>
          <p className="alert__body">{result.message}</p>
        </div>
        <div className="alert__actions">
          <PortalLink className="bb-btn bb-btn--primary" href="/dashboard" pendingLabel="Dashboard">
            <span>Go to your dashboard</span>
            <Icon name={ACTION_ICON.next} />
          </PortalLink>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="form-actions">
        <Button variant="primary" loading={pending} aria-busy={pending} onClick={onAccept}>
          {pending ? "Joining…" : "Accept invite"}
        </Button>
      </div>
      <div aria-live="polite" className="form-status">
        {result && !result.ok ? (
          <div className="alert alert--danger">
            <Icon name="warning-circle" className="alert__icon" />
            <div className="alert__text">
              {/* The server's NEUTRAL message, verbatim — it never says which check failed. */}
              <p className="alert__body">{result.message}</p>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}

/** An accept link with no code: nothing to accept, and a way out. */
export function MissingInviteCode() {
  return (
    <div className="state state--error">
      <span className="state__icon">
        <Icon name="link-break" />
      </span>
      <h2 className="state__title">This invite link is missing its code</h2>
      <p className="state__body">Ask your team owner to resend the invite.</p>
      <div className="state__actions">
        <PortalLink
          className="bb-btn bb-btn--secondary bb-btn--sm"
          href="/dashboard"
          pendingLabel="Dashboard"
        >
          Go to your dashboard
        </PortalLink>
      </div>
    </div>
  );
}
