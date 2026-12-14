import type { CodeRequestFailure, CodeVerifyFailure } from "../../lib/auth/types";
import { SUPPORT_EMAIL } from "../../lib/support";

/**
 * Login copy constants (OTP-4 / XB-H). Kept OUT of the `"use server"` action module so a
 * non-async export is legal, and shared as the SINGLE source of truth for the no-oracle
 * messages — the action, the form, and the tests all read these.
 */

/**
 * The neutral "send" outcome message for step 1: an invalid contact, a failed send (502) or a
 * refused sign-up — identical for a known and an unknown account, so the UI never reveals whether
 * the email exists. Too many requests and an outage have their own lines below (#3178, P-30); the
 * API answers those the same way for every contact too. The code itself is NEVER returned to the
 * client: the payer reads it from their real email.
 */
export const NEUTRAL_SEND_ERROR =
  "Couldn’t send a code right now — please try again shortly.";

/**
 * The SINGLE neutral verify error — identical whether the email is unknown, the code is
 * wrong, or the code has expired (no enumeration oracle).
 */
export const NEUTRAL_VERIFY_ERROR = "Invalid or expired code.";

/* ---- #3178 (P-30): one line per kind of code sign-in failure. None names an account. ---- */

/** 429 on a code request: the resend cooldown, the hourly cap or the per-IP cap — never which. */
export const CODE_REQUESTS_RATE_LIMITED =
  "Too many code requests. Please wait a few minutes and try again.";

/** 429 on verify: the code's attempt cap (the code is now void) or the per-IP cap. */
export const CODE_TOO_MANY_TRIES = "Too many tries. Wait a few minutes, then request a new code.";

/** A 5xx or an unreadable answer from the API: the service, not the company, is the problem. */
export const SIGN_IN_SERVICE_DOWN =
  "Sign-in isn’t working on our side right now. Please try again in a few minutes.";

/** The browser could not reach the portal at all (the Server Action call itself failed). */
export const NO_CONNECTION = "Couldn’t connect. Check your internet connection and try again.";

/**
 * Inline entry error for the code door (#2754): it now takes an email OR a phone. Field-level
 * only — it never reveals whether a contact exists.
 */
export const LOGIN_CONTACT_ERROR = "Enter a valid email address or phone number.";

/**
 * Under the code input when the code went to a phone (#2754): an SMS code reaches only a number
 * this account has confirmed, and email remains available. Neutral — it never says whether the
 * number exists or is proven.
 */
export const PHONE_CODE_HELPER =
  "A code by SMS works only for a phone number confirmed in your account. If you don’t get it, use an email code instead.";

/** Account-state-independent confirmation after step 1. NEVER contains the code. */
export const SEND_CONFIRMATION =
  "If that email is registered, a login code is on its way. Enter it below.";

/**
 * Brief success affordance shown the instant a code verifies, just before the redirect to the
 * dashboard. Account-state-independent and contains NO code, token, or PII — purely a "you're in"
 * cue so the transition doesn't feel abrupt.
 */
export const VERIFIED_CONFIRMATION = "Code verified — taking you to your dashboard…";

/**
 * Inline field error for an invalid organisation name (signup entry). Mirrors the backend
 * (`org_name` 1..200 on the trimmed value) and the server action's Zod — never reveals account
 * state. A field-level error only; the no-enumeration send/create outcome stays {@link
 * NEUTRAL_SEND_ERROR}.
 */
export const INVALID_ORG_NAME = "Enter your organisation name.";

/**
 * Inline field error for an invalid phone (signup entry, optional field). A 10-digit mobile in any
 * usual format is accepted and sent as E.164 (#3178, P-70). Field-level only — not an enumeration
 * signal.
 */
export const INVALID_PHONE = "Enter a 10-digit mobile number, e.g. 98765 43210.";

/* ---- Password sign-in (#2587). The same words as the payer app where it has them. ---- */

/** Inline: the login ID field is empty. */
export const IDENTIFIER_REQUIRED = "Enter your email, phone or company name.";

/** Inline: the password field is empty. */
export const PASSWORD_REQUIRED = "Enter your password.";

/**
 * The ONE neutral refusal for a password sign-in (401) — identical for an unknown login, a wrong
 * or revoked password, an account with no password and a lockout, exactly as the API makes them
 * indistinguishable (XB-H). It names the parts of a sign-in, never which one was wrong.
 */
export const PASSWORD_SIGNIN_ERROR = "Wrong email, phone or company name, or password.";

/** 429 — the shared auth cap. Says what to do; never which limit was hit. */
export const PASSWORD_RATE_LIMITED = "Too many attempts. Please wait a minute and try again.";

/**
 * 403 — a PROVEN credential (a password, or a sign-in code) on a suspended account. The API answers
 * this only after the credential matched, so it reveals nothing the payer did not just prove. It
 * names the support channel (lib/support.ts, #3178 P-36): a suspended company has no other way in.
 */
export const ACCOUNT_SUSPENDED = `This account is suspended, so it can’t sign in. For help, write to ${SUPPORT_EMAIL}.`;

/** 5xx, a network failure, or an answer that is not a session: worth retrying. */
export const PASSWORD_SIGNIN_UNAVAILABLE = "Couldn’t sign in right now. Please try again in a moment.";

/** The forced change failed for a reason other than the new password itself. */
export const NEW_PASSWORD_UNAVAILABLE =
  "Couldn’t set your password right now. Please try again in a moment.";

/**
 * The email code was right, but the account holds a TEMPORARY password (the API's 409, #2628): no
 * session until the payer signs in with it and sets their own. The mailbox is already proven, so
 * this is not an enumeration signal.
 */
export const TEMPORARY_PASSWORD_REQUIRED =
  "This account has a temporary password. Sign in with the temporary password you were given, then set a new one.";

/** The copy for each code-request failure (#3178, P-30). */
export const CODE_REQUEST_ERRORS: Readonly<Record<CodeRequestFailure, string>> = {
  rate_limited: CODE_REQUESTS_RATE_LIMITED,
  send_failed: NEUTRAL_SEND_ERROR,
  unavailable: SIGN_IN_SERVICE_DOWN,
};

/** The copy for each code-verify failure (#3178, P-30). A wrong code and an unknown contact share one. */
export const CODE_VERIFY_ERRORS: Readonly<Record<CodeVerifyFailure, string>> = {
  invalid_code: NEUTRAL_VERIFY_ERROR,
  too_many_attempts: CODE_TOO_MANY_TRIES,
  suspended: ACCOUNT_SUSPENDED,
  unavailable: SIGN_IN_SERVICE_DOWN,
};
