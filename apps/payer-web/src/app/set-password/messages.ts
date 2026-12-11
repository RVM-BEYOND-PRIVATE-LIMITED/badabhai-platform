import { PASSWORD_RESET_FROM } from "../../lib/password-gate";

/**
 * Copy for the #3110 set-password step. Kept out of the `"use server"` action module so the page
 * and the client form can share it (a server-action module may only export async functions).
 */

/**
 * `reset` (P-24, #3178) is "Forgot password?": a payer who already has a password signed in with a
 * one-time code and chooses a new one without the current one (`?from=reset`).
 */
export type SetPasswordMode = "create" | "set" | "change" | "reset";

/**
 * Which step the page shows. A payer with a usable password is here to change it, or to reset it
 * after "Forgot password?" (`?from=reset`); one without arrives from /account to "set" one (or from
 * a reset, with nothing to replace); everyone else is at the compulsory registration step.
 */
export function setPasswordModeFor(
  hasPassword: boolean | undefined,
  from: string | undefined,
): SetPasswordMode {
  if (hasPassword === true) return from === PASSWORD_RESET_FROM ? "reset" : "change";
  return from === "account" || from === PASSWORD_RESET_FROM ? "set" : "create";
}

export interface SetPasswordCopy {
  eyebrow: string;
  title: string;
  lead: string;
  submit: string;
  busy: string;
}

export const SET_PASSWORD_COPY: Readonly<Record<SetPasswordMode, SetPasswordCopy>> = {
  create: {
    eyebrow: "Account security",
    title: "Create your password",
    lead: "Choose a password so you can sign in with it next time. You’ll stay signed in here.",
    submit: "Create password",
    busy: "Creating password…",
  },
  set: {
    eyebrow: "Account security",
    title: "Set a password",
    lead: "Set a password so you can sign in with it next time. You’ll stay signed in here.",
    submit: "Set password",
    busy: "Setting password…",
  },
  change: {
    eyebrow: "Account security",
    title: "Change your password",
    lead: "Enter your current password, then choose a new one. You’ll stay signed in here; other devices will be signed out.",
    submit: "Change password",
    busy: "Changing password…",
  },
  reset: {
    eyebrow: "Account security",
    title: "Choose a new password",
    lead: "You signed in with a one-time code. Choose a new password. You’ll stay signed in here; other devices will be signed out.",
    submit: "Save new password",
    busy: "Saving password…",
  },
};

/**
 * The Password panel on /account, which links here (P-24 — a change now asks for the current
 * password, so the panel no longer says it does not).
 */
export const ACCOUNT_PASSWORD_PANEL_SUB = {
  change: "Change the password you use to sign in. You’ll need your current password.",
  set: "Set a password so you can sign in without waiting for a code.",
} as const;

/** The ONE neutral failure for a refused password change — never names a cause or the account. */
export const SET_PASSWORD_ERROR =
  "Couldn’t save your password right now. Please try again in a moment.";

/** Inline: nothing typed in the password field. */
export const SET_PASSWORD_EMPTY = "Enter your password.";

/** Inline: nothing typed in the confirmation field. */
export const SET_PASSWORD_CONFIRM_EMPTY = "Confirm your password.";

/* ---- P-24 (#3178) the current password, asked before an existing password is replaced ---- */

/** The new-password field's label once a current password is on screen too. */
export const NEW_PASSWORD_LABEL = "New password";

/** The current-password field's label. */
export const CURRENT_PASSWORD_LABEL = "Current password";

/** Inline: the current-password field is empty. */
export const CURRENT_PASSWORD_EMPTY = "Enter your current password.";

/**
 * Inline: the API asked for the current password — the few minutes after a code sign-in in which
 * it is not needed have passed. The field appears with this line.
 */
export const CURRENT_PASSWORD_REQUIRED = "Enter your current password to change it.";

/**
 * Inline: the current password was not accepted. ONE line for a wrong password and for too many
 * tries, exactly as the API answers both.
 */
export const CURRENT_PASSWORD_NOT_ACCEPTED =
  "Current password not accepted. Check it and try again. After too many tries, wait a few minutes.";

/**
 * Under the current-password field: the way to a new password without the current one. This page's
 * only exit is signing out, so the line says so.
 */
export const FORGOT_CURRENT_PASSWORD_HINT =
  "Forgot it? Sign out, then choose “Forgot password?” to sign in with a one-time code.";
