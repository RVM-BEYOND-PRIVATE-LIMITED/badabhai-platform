"use client";

import { useState, useTransition } from "react";
import type { FormEvent } from "react";
import { Icon } from "@badabhai/icons";
import { Button, Toast } from "../../components/ds";
import { usePortalNavigation } from "../../components/portal-navigation";
import { focusControl, focusControlOnNextFrame } from "../../lib/form-focus";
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
  CURRENT_PASSWORD_EMPTY,
  CURRENT_PASSWORD_LABEL,
  FORGOT_CURRENT_PASSWORD_HINT,
  NEW_PASSWORD_LABEL,
  SET_PASSWORD_CONFIRM_EMPTY,
  SET_PASSWORD_COPY,
  SET_PASSWORD_EMPTY,
  SET_PASSWORD_ERROR,
  type SetPasswordMode,
} from "./messages";
import { rethrowNavigation } from "../../lib/navigation-signal";

export const CURRENT_FIELD_ID = "set-password-current";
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
 *
 * P-24 (#3178) — the CURRENT password. "Change" asks for it up front. "Reset" (forgot password,
 * just after a code sign-in) does not, and shows the field only if the API asks for it (the few
 * minutes after the code have passed). It is sent whenever it was typed, and lives in this
 * component's state like the new one. The API's answer about it lands on that field.
 */
export function SetPasswordForm({ mode, identifier }: SetPasswordFormProps) {
  const { navigate } = usePortalNavigation();
  const copy = SET_PASSWORD_COPY[mode];
  // useState call order: password, confirm, passwordError, confirmError, error, shake, succeeded,
  // then (P-24) current, currentError, askCurrent.
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [succeeded, setSucceeded] = useState(false);
  const [current, setCurrent] = useState("");
  const [currentError, setCurrentError] = useState<string | null>(null);
  // Shown up front only to CHANGE an existing password; any mode shows it once the API asks.
  const [askCurrent, setAskCurrent] = useState(mode === "change");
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
    if (askCurrent && !current) {
      setCurrentError(CURRENT_PASSWORD_EMPTY);
      focusControl(CURRENT_FIELD_ID);
      return;
    }
    setCurrentError(null);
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
    // Sent whenever it was typed (the field is on screen only when it is asked for).
    const presented = askCurrent ? current : "";
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof setPasswordAction>>;
      try {
        res = await setPasswordAction(
          presented ? { password: chosen, currentPassword: presented } : { password: chosen },
        );
      } catch (err) {
        rethrowNavigation(err);
        refuse(SET_PASSWORD_ERROR);
        return;
      }
      if (res.ok) {
        // Drop the values; the server now holds the new one.
        setPassword("");
        setConfirm("");
        setCurrent("");
        setSucceeded(true);
        navigate("/dashboard", {
          pendingLabel: "Dashboard",
          replace: true,
          refresh: true,
        });
        return;
      }
      if (res.currentPassword) {
        // About the CURRENT password: on that field (shown now if it was not), emptied for a
        // fresh try. The new password the payer chose stays typed.
        setAskCurrent(true);
        setCurrent("");
        setCurrentError(res.error);
        setShake((n) => n + 1);
        focusControlOnNextFrame(CURRENT_FIELD_ID);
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
          {askCurrent ? (
            <PasswordField
              id={CURRENT_FIELD_ID}
              label={CURRENT_PASSWORD_LABEL}
              autoComplete="current-password"
              value={current}
              error={currentError ?? undefined}
              hint={FORGOT_CURRENT_PASSWORD_HINT}
              onChange={(value) => {
                setCurrent(value);
                if (currentError) setCurrentError(null);
              }}
            />
          ) : null}
          <PasswordField
            id={PASSWORD_FIELD_ID}
            label={askCurrent || mode === "reset" ? NEW_PASSWORD_LABEL : "Password"}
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
