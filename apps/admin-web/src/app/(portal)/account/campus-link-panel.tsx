"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@badabhai/icons";
import { startCampusLinkAction, unlinkCampusAction } from "../../auth/campus/actions";
import type { CampusLinkState } from "../../../lib/campus-sso";

/**
 * #3241 / ADR-0074 — "Sign in with Campus" for an admin who already has a BadaBhai account (owner
 * ruling R4). Linking adds a way in, so it asks for a FRESH authenticator code first (security
 * review S9); an admin without two-step switches it on above. Then Campus asks the admin to sign
 * in there, and they come back here linked.
 *
 * A Campus-created admin is linked from birth and cannot unlink (it would have no way in).
 */
export function CampusLinkPanel({
  link,
  mfaEnabled,
  justLinked,
}: {
  link: CampusLinkState | null;
  mfaEnabled: boolean;
  justLinked: boolean;
}) {
  const router = useRouter();
  const ids = useId();
  const [linking, setLinking] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function start(e: React.FormEvent) {
    e.preventDefault();
    if (code.length !== 6) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await startCampusLinkAction({ code }).catch(() => ({
        ok: false as const,
        error: "This page is out of date. Reload it and try again.",
      }));
      if (res.ok) {
        window.location.assign(res.url);
        return;
      }
      setError(res.error);
    });
  }

  function unlink() {
    startTransition(async () => {
      const res = await unlinkCampusAction().catch(() => ({
        ok: false,
        error: "This page is out of date. Reload it and try again.",
      }));
      if (!res.ok) setError(res.error ?? "Could not remove the Campus link.");
      router.refresh();
    });
  }

  return (
    <section className="panel" aria-labelledby={`${ids}-title`}>
      <div className="panel__head">
        <h2 className="panel__title" id={`${ids}-title`}>
          Campus sign-in
        </h2>
        <p className="panel__sub">
          Link your Campus (jobs.rvmcad.org) admin account to sign in here with Campus, and switch
          between the two admin sites without signing in again.
        </p>
      </div>

      <div className="auth-card__status" role="status" aria-live="polite">
        {error ? <span className="auth-error">{error}</span> : null}
        {!error && justLinked && link?.linked ? (
          <span className="auth-note">Campus is linked. Next time, use “Sign in with Campus”.</span>
        ) : null}
      </div>

      {link === null ? (
        <p className="field__help">Your Campus link could not be read. Reload the page to try again.</p>
      ) : link.linked ? (
        <>
          <p className="field__help">
            <Icon name="link" /> Linked
            {link.linked_at ? ` since ${new Date(link.linked_at).toLocaleDateString("en-IN")}` : ""}.
            {link.role_source === "campus"
              ? " Your access comes from Campus, so you sign in with Campus only."
              : " Your BadaBhai role stays as it is; Campus only signs you in."}
          </p>
          {link.role_source === "badabhai" ? (
            <button className="btn btn--ghost" type="button" onClick={unlink} disabled={pending}>
              <Icon name="link-break" />
              {pending ? "Removing…" : "Remove the Campus link"}
            </button>
          ) : null}
        </>
      ) : !mfaEnabled ? (
        <p className="field__help">Turn on two-step verification above before linking Campus.</p>
      ) : !linking ? (
        <button className="btn btn--ghost" type="button" onClick={() => setLinking(true)}>
          <Icon name="link" />
          Link Campus account
        </button>
      ) : (
        <form className="form" onSubmit={start} noValidate aria-busy={pending}>
          <p className="field__help">
            Enter your authenticator code to confirm it&apos;s you. Campus then asks you to sign in
            there.
          </p>
          <label className="field">
            <span className="field__label">Authenticator code</span>
            <input
              className="field__input field__input--code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              aria-invalid={error ? true : undefined}
            />
          </label>
          <div className="auth-form__row">
            <button className="btn btn--primary" type="submit" disabled={pending}>
              <Icon name="buildings" />
              {pending ? "Opening Campus…" : "Continue to Campus"}
            </button>
            <button
              className="btn btn--ghost"
              type="button"
              onClick={() => {
                setLinking(false);
                setCode("");
                setError(null);
              }}
              disabled={pending}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
