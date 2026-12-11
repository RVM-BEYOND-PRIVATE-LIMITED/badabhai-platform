"use client";

import { useState, useTransition } from "react";
import type { FormEvent } from "react";
import { Icon } from "@badabhai/icons";
import { Button, Toast } from "../../components/ds";
import { usePortalNavigation } from "../../components/portal-navigation";
import { focusControl } from "../../lib/form-focus";
import { PasswordField } from "../login/password-field";
import {
  CONFIRM_MISMATCH,
  NEW_PASSWORD_ERRORS,
  newPasswordChecksSummary,
  passwordPolicyChecks,
  passwordPolicyRefusal,
} from "../login/password-rules";
import { shakeClass } from "../login/shake";
import { setPasswordAction } from "./actions";
import {
  SET_PASSWORD_CONFIRM_EMPTY,
  SET_PASSWORD_COPY,
  SET_PASSWORD_EMPTY,
  SET_PASSWORD_ERROR,
  type SetPasswordMode,
} from "./messages";
import { rethrowNavigation } from "../../lib/navigation-signal";

const PASSWORD_FIELD_ID = "set-password";
const CONFIRM_FIELD_ID = "set-password-confirm";
const RULES_ID = "set-password-rules";

export interface SetPasswordFormProps {
  mode: SetPasswordMode;
  /** The payer's own login ID, for a password manager's save prompt. Never shown. */
  identifier?: string | null;
}

/**
 * #3110 — create / set / change the payer's login password.
 *
 * Password + confirmation with the SAME policy mirror as signup and the app (8–128 characters,
 * at least one letter and one digit). The rules tick as the payer types for instant feedback; the
 * API re-checks every value and remains the authority. The password lives only in this component's
 * state — never in storage, a URL, a log or analytics — and is dropped on success.
 *
 * On success the payer CONTINUES to the dashboard; they are not signed out (the API keeps the
 * caller's session and revokes every other one server-side). The dashboard's server render
 * re-reads `has_password`, which is now true, so the gate lets them in.
 */
export function SetPasswordForm({ mode, identifier }: SetPasswordFormProps) {
  const { navigate } = usePortalNavigation();
  const copy = SET_PASSWORD_COPY[mode];
  // useState call order: password, confirm, passwordError, confirmError, error, shake, succeeded.
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [succeeded, setSucceeded] = useState(false);
  const [pending, startTransition] = useTransition();

  const checks = passwordPolicyChecks(password, confirm);
  const summary = newPasswordChecksSummary(checks, password.length > 0 || confirm.length > 0);

  function refuse(message: string) {
    setError(message);
    setShake((n) => n + 1);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!password) {
      setPasswordError(SET_PASSWORD_EMPTY);
      focusControl(PASSWORD_FIELD_ID);
      return;
    }
    const refusal = passwordPolicyRefusal(password);
    if (refusal) {
      setPasswordError(NEW_PASSWORD_ERRORS[refusal]);
      focusControl(PASSWORD_FIELD_ID);
      return;
    }
    setPasswordError(null);
    if (!confirm) {
      setConfirmError(SET_PASSWORD_CONFIRM_EMPTY);
      focusControl(CONFIRM_FIELD_ID);
      return;
    }
    if (confirm !== password) {
      setConfirmError(CONFIRM_MISMATCH);
      focusControl(CONFIRM_FIELD_ID);
      return;
    }
    setConfirmError(null);

    const chosen = password;
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof setPasswordAction>>;
      try {
        res = await setPasswordAction({ password: chosen });
      } catch (err) {
        rethrowNavigation(err);
        refuse(SET_PASSWORD_ERROR);
        return;
      }
      if (res.ok) {
        // Drop the value; the server now holds it.
        setPassword("");
        setConfirm("");
        setSucceeded(true);
        navigate("/dashboard", {
          pendingLabel: "Dashboard",
          replace: true,
          refresh: true,
        });
        return;
      }
      refuse(res.error);
    });
  }

  return (
    <form
      className={`login-form${shakeClass(shake)}`}
      onSubmit={onSubmit}
      aria-labelledby="set-password-heading"
    >
      {/* The account this password belongs to, for a password manager saving it. */}
      {identifier ? (
        <input
          type="text"
          name="username"
          autoComplete="username"
          value={identifier}
          readOnly
          hidden
        />
      ) : null}

      {succeeded ? null : (
        <>
          <PasswordField
            id={PASSWORD_FIELD_ID}
            label="Password"
            autoComplete="new-password"
            value={password}
            error={passwordError ?? undefined}
            describedBy={RULES_ID}
            onChange={(value) => {
              setPassword(value);
              if (passwordError) setPasswordError(null);
            }}
          />
          <ul id={RULES_ID} className="login-rules" aria-label="Password rules">
            {checks.map((check) => (
              <li key={check.id} className={`login-rule${check.met ? " login-rule--met" : ""}`}>
                <Icon name={check.met ? "check-circle" : "x-circle"} />
                <span className="sr-only">{check.met ? "Done:" : "Not yet:"}</span>
                <span>{check.label}</span>
              </li>
            ))}
          </ul>
          <p className="sr-only" aria-live="polite">
            {summary}
          </p>
          <PasswordField
            id={CONFIRM_FIELD_ID}
            label="Confirm password"
            autoComplete="new-password"
            value={confirm}
            error={confirmError ?? undefined}
            onChange={(value) => {
              setConfirm(value);
              if (confirmError) setConfirmError(null);
            }}
          />
        </>
      )}

      <Button
        type="submit"
        variant={succeeded ? "success" : "primary"}
        block
        loading={pending}
        disabled={succeeded}
        iconLeft={succeeded ? "check-circle" : "lock-key"}
      >
        {succeeded ? "Password saved" : pending ? copy.busy : copy.submit}
      </Button>

      <div aria-live="polite" className="login-status">
        {succeeded ? (
          <Toast tone="success" title="Password saved">
            Taking you to your dashboard…
          </Toast>
        ) : null}
        {error ? (
          <Toast tone="danger" title="Couldn’t save your password">
            {error}
          </Toast>
        ) : null}
      </div>
    </form>
  );
}
