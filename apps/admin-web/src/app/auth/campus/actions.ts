"use server";

import { z } from "zod";
import {
  adminFetch,
  isAdminRequestError,
  isAdminUnauthorized,
} from "../../../lib/admin-http";
import {
  isDeviceTokenShape,
  readAdminDeviceToken,
  writeAdminDeviceToken,
  writeAdminToken,
} from "../../../lib/auth/session-cookie";
import {
  campusMfaSessionSchema,
  campusSignInSchema,
  campusStartedSchema,
  takeCampusCallback,
  takeCampusFlow,
  takeCampusTicket,
  writeCampusFlow,
  writeCampusTicket,
} from "../../../lib/campus-sso";

/**
 * #3241 / ADR-0074 — the Campus sign-in Server Actions. Every token goes from the API response
 * straight into an httpOnly cookie; none is returned to the page. Same-origin POSTs, so the
 * SameSite=Strict session and device cookies ride along.
 */

export type CampusFinishResult =
  | { next: "signed_in"; returnTo: string }
  | { next: "mfa"; enrollment?: { secret: string; otpauthUri: string } }
  | { next: "awaiting_approval" }
  | { next: "linked" }
  | { next: "refused" }
  | { next: "expired" }
  | { next: "unavailable" };

const safeReturnTo = (v: string) => (v.startsWith("/") && !v.startsWith("//") ? v : "/");

/** Finish what Campus started: read and clear both cookies, then ask the API. */
export async function finishCampusAction(): Promise<CampusFinishResult> {
  const [callback, flow] = [await takeCampusCallback(), await takeCampusFlow()];
  if (!callback || !flow) return { next: "expired" };
  const body = { flow_token: flow.flowToken, state: callback.state, code: callback.code };

  try {
    if (flow.purpose === "link") {
      const out = await adminFetch("/admin/me/campus-link/complete", {
        method: "POST",
        body,
        schema: z.object({ status: z.enum(["linked", "refused"]) }),
      });
      return out.status === "linked" ? { next: "linked" } : { next: "refused" };
    }

    const device = await readAdminDeviceToken();
    const out = await adminFetch("/admin/sso/campus/complete", {
      method: "POST",
      public: true,
      body: device ? { ...body, device_token: device } : body,
      schema: campusSignInSchema,
    });
    switch (out.status) {
      case "signed_in":
        await writeAdminToken(out.access_token, out.expires_in_seconds);
        return { next: "signed_in", returnTo: safeReturnTo(out.return_to) };
      case "mfa_required":
        await writeCampusTicket(out.mfa_ticket);
        return {
          next: "mfa",
          enrollment: out.enrollment
            ? { secret: out.enrollment.secret, otpauthUri: out.enrollment.otpauth_uri }
            : undefined,
        };
      case "awaiting_approval":
        return { next: "awaiting_approval" };
      default:
        return { next: "refused" };
    }
  } catch (err) {
    if (isAdminUnauthorized(err)) return { next: "expired" };
    if (isAdminRequestError(err) && (err.status === 503 || err.status === 429)) {
      return { next: "unavailable" };
    }
    return { next: "refused" };
  }
}

export type CampusMfaResult =
  | { ok: true; returnTo: string }
  | { ok: false; error: string; restart: boolean };

const TOTP = z.string().regex(/^\d{6}$/);

/**
 * The two-step step after a Campus sign-in. The ticket is single use: one wrong code burns it and
 * the admin goes back through Campus (silent while the Campus session is alive).
 */
export async function verifyCampusMfaAction(input: {
  code: string;
  trustDevice?: boolean;
}): Promise<CampusMfaResult> {
  const code = TOTP.safeParse(input.code);
  if (!code.success) {
    return { ok: false, error: "Enter the 6-digit code from your authenticator app.", restart: false };
  }
  const ticket = await takeCampusTicket();
  if (!ticket) {
    return { ok: false, error: "This sign-in has expired. Sign in with Campus again.", restart: true };
  }
  const trustDevice = input.trustDevice === true;
  try {
    const out = await adminFetch("/admin/sso/campus/mfa/verify", {
      method: "POST",
      public: true,
      body: { mfa_ticket: ticket, code: code.data, ...(trustDevice ? { trust_device: true } : {}) },
      schema: campusMfaSessionSchema,
    });
    await writeAdminToken(out.access_token, out.expires_in_seconds);
    if (
      trustDevice &&
      out.device_token !== undefined &&
      out.device_expires_in_seconds !== undefined &&
      isDeviceTokenShape(out.device_token)
    ) {
      await writeAdminDeviceToken(out.device_token, out.device_expires_in_seconds);
    }
    return { ok: true, returnTo: safeReturnTo(out.return_to) };
  } catch {
    return {
      ok: false,
      error: "That code didn't work. Sign in with Campus again to get a new try.",
      restart: true,
    };
  }
}

// ── the Account page link (R4) ──────────────────────────────────────────────────────────

export type CampusLinkStartResult = { ok: true; url: string } | { ok: false; error: string };

/** Start linking: a fresh authenticator code, then Campus. Returns Campus's URL to go to. */
export async function startCampusLinkAction(input: { code: string }): Promise<CampusLinkStartResult> {
  const code = TOTP.safeParse(input.code);
  if (!code.success) return { ok: false, error: "Enter the 6-digit code from your authenticator app." };
  try {
    const started = await adminFetch("/admin/me/campus-link/begin", {
      method: "POST",
      body: { code: code.data, return_to: "/account" },
      schema: campusStartedSchema,
    });
    await writeCampusFlow("link", started.flow_token);
    return { ok: true, url: started.authorize_url };
  } catch (err) {
    // A 409 is one of two plain facts (already linked, or two-step is off); the page says both.
    if (isAdminRequestError(err) && err.status === 409) {
      return {
        ok: false,
        error: "This account is already linked to Campus, or two-step verification is off.",
      };
    }
    if (isAdminUnauthorized(err)) return { ok: false, error: "That code didn't work. Try again." };
    return { ok: false, error: "Campus sign-in is unavailable right now. Try again shortly." };
  }
}

export async function unlinkCampusAction(): Promise<{ ok: boolean; error?: string }> {
  try {
    await adminFetch("/admin/me/campus-link", {
      method: "DELETE",
      schema: z.object({ unlinked: z.literal(true) }),
    });
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not remove the Campus link. Try again." };
  }
}
