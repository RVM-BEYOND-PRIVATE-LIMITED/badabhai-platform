"use server";

import { z } from "zod";
import { payerFetch } from "../../lib/payer-http";
import { NEW_PASSWORD_ERRORS, passwordPolicyRefusal } from "../login/password-rules";
import { SET_PASSWORD_ERROR } from "./messages";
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
 */
export type SetPasswordActionResult = { ok: true } | { ok: false; error: string };

export async function setPasswordAction(input: {
  password: string;
}): Promise<SetPasswordActionResult> {
  const password = typeof input?.password === "string" ? input.password : "";
  const refusal = passwordPolicyRefusal(password);
  if (refusal) return { ok: false, error: NEW_PASSWORD_ERRORS[refusal] };

  try {
    await payerFetch("/payer/password/set", {
      method: "POST",
      body: { password },
      // 204 No Content on success — the transport parses an empty body as `{}`.
      schema: z.unknown(),
    });
    return { ok: true };
  } catch (err) {
    rethrowNavigation(err);
    // No-oracle / privacy: never log the value or the failure's body.
    return { ok: false, error: SET_PASSWORD_ERROR };
  }
}
