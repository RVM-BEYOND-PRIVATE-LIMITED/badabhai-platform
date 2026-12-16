"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Icon } from "@badabhai/icons";
import { AuthenticatorEnrollment } from "../../../../components/authenticator-enrollment";
import {
  finishCampusAction,
  verifyCampusMfaAction,
  type CampusFinishResult,
} from "../actions";
import { CAMPUS_FINISH_COPY } from "./messages";

type View = CampusFinishResult["next"] | "working";

/**
 * Finishes a Campus sign-in (#3241). On mount it asks the Server Action to finish, ONCE (a ref,
 * so React's development double-mount cannot spend the single-use callback twice). Then one of:
 *   - signed in → straight to where the admin was going;
 *   - two-step → the authenticator step (the ticket lives in an httpOnly cookie, never here);
 *   - linked (an Account-page link) → back to Account;
 *   - awaiting approval, refused, expired or unavailable → one plain sentence and a way back.
 */
export function CampusFinish() {
  const router = useRouter();
  const [view, setView] = useState<View>("working");
  const [enrollment, setEnrollment] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [totp, setTotp] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restart, setRestart] = useState(false);
  const [pending, startTransition] = useTransition();
  const started = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const ids = useId();

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // A rejected action (most often: a deploy landed between loading this page and finishing it,
    // so the server no longer knows this page's action) must never crash the page: it reads as an
    // expired sign-in, and the admin starts again.
    void finishCampusAction()
      .catch((): CampusFinishResult => ({ next: "expired" }))
      .then((res) => {
      if (res.next === "signed_in") {
        router.replace(res.returnTo);
        router.refresh();
        return;
      }
      if (res.next === "linked") {
        router.replace("/account?campus=linked");
        return;
      }
      if (res.next === "mfa") setEnrollment(res.enrollment ?? null);
      setView(res.next);
    });
  }, [router]);

  useEffect(() => {
    if (view !== "working") headingRef.current?.focus();
  }, [view]);

  function submitMfa(e: React.FormEvent) {
    e.preventDefault();
    if (totp.length !== 6) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setError(null);
    startTransition(async () => {
      // Same guard as above: a thrown action (a deploy in between) is "start again", never a crash.
      const res = await verifyCampusMfaAction({ code: totp, trustDevice }).catch(() => ({
        ok: false as const,
        error: "BadaBhai admin was just updated, so this sign-in can't finish. Sign in with Campus again.",
        restart: true,
      }));
      if (res.ok) {
        router.replace(res.returnTo);
        router.refresh();
        return;
      }
      setError(res.error);
      setRestart(res.restart);
    });
  }

  const copy = CAMPUS_FINISH_COPY[view === "mfa" && enrollment ? "enrol" : view];

  return (
    <div className="auth-card">
      <div className="auth-card__head">
        <h1 className="auth-card__title" tabIndex={-1} ref={headingRef}>
          {copy.title}
        </h1>
        <p className="auth-card__sub">{copy.body}</p>
      </div>

      <div className="auth-card__status" role="status" aria-live="polite">
        {error ? <span className="auth-error">{error}</span> : null}
      </div>

      {view === "mfa" && !restart && (
        <form className="auth-form" onSubmit={submitMfa} noValidate>
          {enrollment && (
            <AuthenticatorEnrollment secret={enrollment.secret} otpauthUri={enrollment.otpauthUri} />
          )}
          <label className="field">
            <span className="field__label">Authenticator code</span>
            <input
              id={`${ids}-totp`}
              className="field__input field__input--code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              autoFocus
              value={totp}
              onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))}
              aria-invalid={error ? true : undefined}
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              name="trust_device"
              checked={trustDevice}
              onChange={(e) => setTrustDevice(e.target.checked)}
              aria-describedby={`${ids}-trust-help`}
            />
            <span>Trust this device for 30 days</span>
          </label>
          <p className="field__help" id={`${ids}-trust-help`}>
            Skips this code on this browser. Don&apos;t tick it on a shared computer.
          </p>
          <button className="btn btn--primary" type="submit" disabled={pending}>
            <Icon name="sign-in" />
            {pending ? "Signing in…" : "Sign in"}
          </button>
        </form>
      )}

      {(restart || ["refused", "expired", "unavailable"].includes(view)) && (
        <div className="auth-form">
          <a className="btn btn--primary" href="/auth/campus/start">
            <Icon name="buildings" />
            Sign in with Campus again
          </a>
          <div className="auth-form__row">
            <Link className="btn btn--ghost" href="/login">
              Use your BadaBhai sign-in
            </Link>
          </div>
        </div>
      )}

      {view === "awaiting_approval" && (
        <div className="auth-form">
          <Link className="btn btn--ghost" href="/login">
            Back to sign in
          </Link>
        </div>
      )}
    </div>
  );
}
