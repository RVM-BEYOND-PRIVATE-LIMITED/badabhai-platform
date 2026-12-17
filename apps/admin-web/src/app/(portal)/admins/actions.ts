"use server";

import { z } from "zod";
import { emailSchema, uuidSchema } from "@badabhai/validators";
import {
  adminFetch,
  isAdminForbidden,
  isAdminRequestError,
  isAdminUnauthorized,
} from "../../../lib/admin-http";
import { describeAdminActionError } from "../../../lib/describe-admin-error";
import { ADMIN_ROLES, ROLE_LABELS, type AdminRole } from "../../../lib/auth/capabilities";
import { shortId } from "../../../lib/format";
import type { AdminActionOutcome } from "../../../lib/admin-action-result";
import { PASSWORD_POLICY_ERROR, newPasswordSchema } from "../../../lib/password-policy";
import {
  ERASE_REASON_RULE,
  ERASE_UNANSWERED,
  eraseReasonFits,
  type EraseAdminDetailsOutcome,
} from "./erase-admin-details-model";

/**
 * Admin-user lifecycle actions (`manage_admins`, super_admin only server-side —
 * `AdminActionsController`'s admin routes). All four mirror the L1 self-guards
 * `AdminActionsService` enforces (never demote/suspend/MFA-reset yourself, never the last
 * active super_admin): the UI hides those controls on the caller's own row (`is_self`)
 * BEFORE a request ever fires, and `describeAdminActionError` surfaces the server's own
 * rejection text verbatim on the rare race where one is still hit.
 */

const resultSchema = z.object({ target_id: z.string(), changed: z.boolean() });
const roleEnum = z.enum(ADMIN_ROLES);

const inviteInputSchema = z.object({ email: emailSchema, role: roleEnum });
/**
 * #1494 — the invite response now also carries the one-time accept link and its expiry.
 *
 * Both OPTIONAL here on purpose: an older API, or one with real email delivery configured,
 * may legitimately return neither, and a required field would turn a working invite into a
 * parse failure. The UI shows the link only when it is actually present.
 */
const inviteResultSchema = z.object({
  admin_id: z.string(),
  accept_url: z.string().optional(),
  expires_at: z.string().optional(),
});

export async function inviteAdminAction(input: {
  email: string;
  role: AdminRole;
}): Promise<AdminActionOutcome> {
  const parsed = inviteInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Enter a valid work email and choose a role." };

  try {
    const res = await adminFetch("/admin/admins", {
      method: "POST",
      body: { email: parsed.data.email, role: parsed.data.role },
      schema: inviteResultSchema,
    });
    return {
      ok: true,
      changed: true,
      message: `Invited ${shortId(res.admin_id)} as ${ROLE_LABELS[parsed.data.role]}.`,
      // Returned to the CALLER so the inviting super_admin can copy it — this is how
      // onboarding works when no email provider is configured, which is the default.
      //
      // It is a bearer secret: the form shows it once, and nothing logs it, persists it,
      // or puts it in an analytics event. It cannot be fetched again — re-inviting a
      // pending admin mints a fresh one and invalidates this.
      acceptUrl: res.accept_url,
      acceptExpiresAt: res.expires_at,
    };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}

/**
 * ADR-0060 A6 — create an admin directly, with a temporary password: `POST /admin/admins/direct`
 * (`manage_admins`). The account is ACTIVE at once, must replace the password at its first
 * sign-in, and starts with two-step verification off.
 *
 * This is the onboarding path that works without email delivery: the creator hands the
 * temporary password over privately. The password goes to the API and nowhere else — it is not
 * echoed in the result, so the banner (and anything that ever logs an outcome) never holds it.
 */
const createInputSchema = z.object({
  email: emailSchema,
  name: z.string().trim().min(1).max(100),
  role: roleEnum,
  temporaryPassword: newPasswordSchema,
});
const createResultSchema = z.object({ admin_id: z.string().min(1) });

export async function createAdminAction(input: {
  email: string;
  name: string;
  role: AdminRole;
  temporaryPassword: string;
}): Promise<AdminActionOutcome> {
  const parsed = createInputSchema.safeParse(input);
  if (!parsed.success) {
    const passwordOnly = parsed.error.issues.every((i) => i.path[0] === "temporaryPassword");
    return {
      ok: false,
      error: passwordOnly
        ? PASSWORD_POLICY_ERROR
        : "Enter a valid work email and a full name, choose a role, and set a temporary password.",
    };
  }

  try {
    const res = await adminFetch("/admin/admins/direct", {
      method: "POST",
      body: {
        email: parsed.data.email,
        name: parsed.data.name,
        role: parsed.data.role,
        temporary_password: parsed.data.temporaryPassword,
      },
      schema: createResultSchema,
    });
    return {
      ok: true,
      changed: true,
      message:
        `Created ${shortId(res.admin_id)} as ${ROLE_LABELS[parsed.data.role]}. Share the temporary ` +
        "password with them privately — never in the same message as the email address. At " +
        "their first sign-in they must choose their own password; they can then turn on " +
        "two-step verification from their Account page.",
    };
  } catch (err) {
    // 409 = the email already belongs to an admin; its reason is shown as the server wrote it.
    return { ok: false, error: describeAdminActionError(err) };
  }
}

export async function changeAdminRoleAction(
  targetAdminId: string,
  role: AdminRole,
): Promise<AdminActionOutcome> {
  const parsedRole = roleEnum.safeParse(role);
  if (!parsedRole.success) return { ok: false, error: "Choose a role." };

  try {
    const res = await adminFetch(`/admin/admins/${encodeURIComponent(targetAdminId)}/role`, {
      method: "PATCH",
      body: { role: parsedRole.data },
      schema: resultSchema,
    });
    return {
      ok: true,
      changed: res.changed,
      message: res.changed
        ? `Role changed to ${ROLE_LABELS[parsedRole.data]}.`
        : "Already that role — no change.",
    };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}

export async function resetAdminMfaAction(targetAdminId: string): Promise<AdminActionOutcome> {
  try {
    const res = await adminFetch(`/admin/admins/${encodeURIComponent(targetAdminId)}/mfa/reset`, {
      method: "POST",
      schema: resultSchema,
    });
    return {
      ok: true,
      changed: res.changed,
      message: res.changed
        ? "MFA reset. They will enrol a new authenticator at their next sign-in."
        : "No MFA was enrolled — nothing to reset.",
    };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}

export async function suspendAdminAction(targetAdminId: string): Promise<AdminActionOutcome> {
  try {
    const res = await adminFetch(`/admin/admins/${encodeURIComponent(targetAdminId)}/suspend`, {
      method: "POST",
      schema: resultSchema,
    });
    return {
      ok: true,
      changed: res.changed,
      message: res.changed ? "Admin suspended." : "Already suspended — no change.",
    };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}

/**
 * #3241 / ADR-0074 (owner ruling R2) — approve a Campus-created admin, once: pending → active.
 * Their role comes from Campus (never super_admin); this only lets the person in.
 */
export async function approveCampusAdminAction(targetAdminId: string): Promise<AdminActionOutcome> {
  try {
    await adminFetch(`/admin/campus-sso/admins/${encodeURIComponent(targetAdminId)}/approve`, {
      method: "POST",
      schema: z.object({ admin_id: z.string(), status: z.literal("active") }),
    });
    return { ok: true, changed: true, message: "Approved. They can sign in with Campus now." };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}

const ERASE_GONE = "This admin no longer exists.";

/**
 * #3282 / #3243 — erase a Campus-created admin's name and email on a DPDP request, and suspend
 * them: `POST /admin/admins/:id/erase-details`. Permanent. Idempotent on the server, so a repeat
 * answers `changed: false` and writes nothing.
 *
 * The body is strict: the fixed reason code and the written reason, nothing else.
 */
export async function eraseAdminDetailsAction(
  targetAdminId: string,
  reasonText: string,
): Promise<EraseAdminDetailsOutcome> {
  // Refused here so a 400 from the API can only be about the reason.
  if (!uuidSchema.safeParse(targetAdminId).success) {
    return { ok: false, kind: "final", error: ERASE_GONE };
  }
  if (typeof reasonText !== "string" || !eraseReasonFits(reasonText)) {
    return { ok: false, kind: "reason", error: ERASE_REASON_RULE };
  }
  try {
    const res = await adminFetch(
      `/admin/admins/${encodeURIComponent(targetAdminId)}/erase-details`,
      {
        method: "POST",
        body: { reason_code: "dpdp_erasure_request", reason_text: reasonText.trim() },
        schema: resultSchema,
      },
    );
    return {
      ok: true,
      changed: res.changed,
      message: res.changed ? "Details erased." : "These details were already erased.",
    };
  } catch (err) {
    if (isAdminUnauthorized(err) || isAdminForbidden(err)) {
      return { ok: false, kind: "final", error: describeAdminActionError(err) };
    }
    if (isAdminRequestError(err)) {
      switch (err.status) {
        case 400:
          return { ok: false, kind: "reason", error: ERASE_REASON_RULE };
        case 404:
          return { ok: false, kind: "final", error: ERASE_GONE };
        case 409:
          return {
            ok: false,
            kind: "final",
            error: "Only an admin created by a Campus sign-in can be erased here.",
          };
        case 503:
          return {
            ok: false,
            kind: "retry",
            error:
              "The erasure could not be checked. Try again later, and contact the backend team if it keeps happening.",
          };
      }
      // A timeout (0), another 5xx or an unreadable answer can follow an erasure that happened.
      if (err.status >= 500 || err.status < 400) {
        return { ok: false, kind: "retry", error: ERASE_UNANSWERED };
      }
    }
    return { ok: false, kind: "retry", error: describeAdminActionError(err) };
  }
}
