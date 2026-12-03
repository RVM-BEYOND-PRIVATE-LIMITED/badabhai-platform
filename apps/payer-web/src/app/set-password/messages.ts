/**
 * Copy for the #3110 set-password step. Kept out of the `"use server"` action module so the page
 * and the client form can share it (a server-action module may only export async functions).
 */

export type SetPasswordMode = "create" | "set" | "change";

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
    lead: "Choose a new password. You’ll stay signed in here; other devices will be signed out.",
    submit: "Change password",
    busy: "Changing password…",
  },
};

/** The ONE neutral failure for a refused password change — never names a cause or the account. */
export const SET_PASSWORD_ERROR =
  "Couldn’t save your password right now. Please try again in a moment.";

/** Inline: nothing typed in the password field. */
export const SET_PASSWORD_EMPTY = "Enter your password.";

/** Inline: nothing typed in the confirmation field. */
export const SET_PASSWORD_CONFIRM_EMPTY = "Confirm your password.";
