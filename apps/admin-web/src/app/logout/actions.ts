"use server";

import { redirect } from "next/navigation";
import { adminFetch } from "../../lib/admin-http";
import { clearAdminToken } from "../../lib/auth/session-cookie";
import { readCampusSsoStatus } from "../../lib/campus-sso";

/**
 * Sign out.
 *
 * TWO things have to happen, and the ORDER matters: revoke server-side first, then drop
 * the cookie. If the cookie went first and the revoke then failed, the operator would see
 * a logged-out portal while a live session token existed on the server — the worst of
 * both, because nobody would know to revoke it.
 *
 * The local clear is unconditional even when the revoke throws: a token we cannot revoke
 * is still a token we should stop presenting. The revoke failure surfaces as an error the
 * operator can act on rather than a silent half-logout.
 */
export async function logoutAction(): Promise<void> {
  try {
    await adminFetch("/admin/logout", { method: "POST" });
  } finally {
    await clearAdminToken();
  }
  redirect("/login");
}

/**
 * #3241 / ADR-0074 — "Sign out of both": end the BadaBhai session, then send the admin to Campus's
 * own logout confirm page (a POST there; it returns to our sign-in page). The Campus URL is read
 * here from the API, never taken from the client, so this can never redirect anywhere else.
 */
export async function logoutBothAction(): Promise<void> {
  const campus = await readCampusSsoStatus();
  try {
    await adminFetch("/admin/logout", { method: "POST" });
  } finally {
    await clearAdminToken();
  }
  redirect(campus.enabled ? campus.campus_logout_url : "/login");
}
