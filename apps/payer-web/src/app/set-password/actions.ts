"use server";

import { z } from "zod";
import { payerFetch } from "../../lib/payer-http";
import { currentPasswordRefusalOf } from "../../lib/payer-errors";
import {
  NEW_PASSWORD_ERRORS,
  PASSWORD_MAX_CHARS,
  passwordPolicyRefusal,
} from "../login/password-rules";
import {
  CURRENT_PASSWORD_NOT_ACCEPTED,
  CURRENT_PASSWORD_REQUIRED,
  SET_PASSWORD_ERROR,
} from "./messages";
import { rethrowNavigation } from "../../lib/navigation-signal";

/**
 * #3110 — store (or replace) the caller's OWN login password via `POST /payer/password/set`.
 *
 * Runs SERVER-SIDE: {@link payerFetch} reads the payer JWT from the httpOnly cookie, so no token
 * or password ever reaches the client bundle. The password is never logged, stored client-side,
 * put in a URL or analytics, or returned in the result.
 *
 * The SERVER is the policy authority (shared `PasswordPolicySchema`); this mirror refuses a value
 * the API would reject before the trip. Any transport/API failure collapses to ONE neutral
 * message — no cause, no account-oracle. On success every OTHER session is revoked server-side;
 * the caller's own session is kept, so the form simply continues to the dashboard.
 *
 * P-24 (#3178) — `currentPassword` is sent as `current_password` whenever the payer typed one
 * (ADDITIVE: an older API ignores the key). The API needs it to replace an existing password,
 * except just after a code sign-in (forgot password). Its two refusals come back as their own
 * lines, marked `currentPassword` so the form shows them on that field; every other failure is
 * still the one neutral message.
 */
export type SetPasswordActionResult =
  | { ok: true }
  | { ok: false; error: string; currentPassword?: "required" | "not_accepted" };

export async function setPasswordAction(input: {
  password: string;
  currentPassword?: string;
}): Promise<SetPasswordActionResult> {
  const password = typeof input?.password === "string" ? input.password : "";
  const refusal = passwordPolicyRefusal(password);
  if (refusal) return { ok: false, error: NEW_PASSWORD_ERRORS[refusal] };

  const current =
    typeof input?.currentPassword === "string" && input.currentPassword.length > 0
      ? input.currentPassword
      : undefined;
  // Longer than any password an account can hold, so it cannot be the current one.
  if (current !== undefined && current.length > PASSWORD_MAX_CHARS) {
    return { ok: false, error: CURRENT_PASSWORD_NOT_ACCEPTED, currentPassword: "not_accepted" };
  }

  try {
    await payerFetch("/payer/password/set", {
      method: "POST",
      body: current === undefined ? { password } : { password, current_password: current },
      // 204 No Content on success — the transport parses an empty body as `{}`.
      schema: z.unknown(),
    });
    return { ok: true };
  } catch (e) {
    rethrowNavigation(e);
    // No-oracle / privacy: never log the values or the failure's body. Only the API's closed
    // `reason` code is read (payer-errors.ts).
    const currentRefusal = currentPasswordRefusalOf(e);
    if (currentRefusal === "required") {
      return { ok: false, error: CURRENT_PASSWORD_REQUIRED, currentPassword: "required" };
    }
    if (currentRefusal === "not_accepted") {
      return { ok: false, error: CURRENT_PASSWORD_NOT_ACCEPTED, currentPassword: "not_accepted" };
    }
    return { ok: false, error: SET_PASSWORD_ERROR };
  }
}
