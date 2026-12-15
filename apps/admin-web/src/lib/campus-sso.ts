import "server-only";
import { cookies } from "next/headers";
import { z } from "zod";
import { shouldUseSecureCookie } from "@badabhai/config/shared";
import { adminFetch } from "./admin-http";

/**
 * #3241 / ADR-0074 — the admin-web half of Campus admin single sign-on.
 *
 * THREE SHORT-LIVED COOKIES, all httpOnly, none ever readable by page script:
 *   - FLOW (10 min, SameSite=Lax): the API's signed flow token (state, PKCE verifier, nonce,
 *     return_to, purpose). Lax, because it must ride Campus's cross-site redirect back to us.
 *   - CALLBACK (2 min, Lax): Campus's `code` + `state`, moved out of the callback URL at once so
 *     they never sit in history, a log line or a Referer.
 *   - TICKET (5 min, Strict): the single-use two-step ticket. Never in client state.
 *
 * `__Host-` in production: Secure, Path=/, no Domain, so no sibling `*.badabhai.ai` host can
 * plant a state of its own (security review S1). Plain names only where the cookie cannot be
 * Secure (http on localhost), because browsers drop a `__Host-` cookie that is not Secure.
 */
const SECURE = () => shouldUseSecureCookie();
const named = (base: string) => (SECURE() ? `__Host-${base}` : base);

export const CAMPUS_FLOW_COOKIE = () => named("bb_admin_sso_flow");
export const CAMPUS_CALLBACK_COOKIE = () => named("bb_admin_sso_cb");
export const CAMPUS_TICKET_COOKIE = () => named("bb_admin_sso_mfa");

const FLOW_SECONDS = 600;
const CALLBACK_SECONDS = 120;
const TICKET_SECONDS = 300;

type Purpose = "sign_in" | "link";

function options(maxAge: number, sameSite: "lax" | "strict") {
  return { httpOnly: true as const, secure: SECURE(), sameSite, path: "/", maxAge };
}

// ── the flow cookie ─────────────────────────────────────────────────────────────────────

/** A cookie to set on a Route Handler's own response (name, value, options). */
export type CookieSpec = [string, string, ReturnType<typeof options>];

/** `s.<token>` for a sign-in, `l.<token>` for an Account-page link. */
export function campusFlowCookie(purpose: Purpose, flowToken: string): CookieSpec {
  const prefix = purpose === "link" ? "l" : "s";
  return [CAMPUS_FLOW_COOKIE(), `${prefix}.${flowToken}`, options(FLOW_SECONDS, "lax")];
}

/** The same, from a Server Action. */
export async function writeCampusFlow(purpose: Purpose, flowToken: string): Promise<void> {
  (await cookies()).set(...campusFlowCookie(purpose, flowToken));
}

export async function takeCampusFlow(): Promise<{ purpose: Purpose; flowToken: string } | null> {
  const store = await cookies();
  const raw = store.get(CAMPUS_FLOW_COOKIE())?.value;
  store.set(CAMPUS_FLOW_COOKIE(), "", options(0, "lax"));
  if (!raw || raw.length > 2100) return null;
  const purpose = raw.startsWith("l.") ? "link" : raw.startsWith("s.") ? "sign_in" : null;
  if (!purpose) return null;
  return { purpose, flowToken: raw.slice(2) };
}

// ── the callback cookie ─────────────────────────────────────────────────────────────────

const CallbackSchema = z.object({ code: z.string().min(1).max(512), state: z.string().min(20).max(256) });

/** Campus's code and state, when both are well-formed; null otherwise. */
export function campusCallbackCookie(code: string | null, state: string | null): CookieSpec | null {
  const parsed = CallbackSchema.safeParse({ code, state });
  if (!parsed.success) return null;
  return [CAMPUS_CALLBACK_COOKIE(), JSON.stringify(parsed.data), options(CALLBACK_SECONDS, "lax")];
}

export async function takeCampusCallback(): Promise<z.infer<typeof CallbackSchema> | null> {
  const store = await cookies();
  const raw = store.get(CAMPUS_CALLBACK_COOKIE())?.value;
  store.set(CAMPUS_CALLBACK_COOKIE(), "", options(0, "lax"));
  if (!raw) return null;
  try {
    const parsed = CallbackSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// ── the two-step ticket cookie ──────────────────────────────────────────────────────────

const TICKET_SHAPE = /^[A-Za-z0-9_-]{20,128}$/;

export async function writeCampusTicket(ticket: string): Promise<void> {
  if (!TICKET_SHAPE.test(ticket)) return;
  (await cookies()).set(CAMPUS_TICKET_COOKIE(), ticket, options(TICKET_SECONDS, "strict"));
}

export async function takeCampusTicket(): Promise<string | null> {
  const store = await cookies();
  const raw = store.get(CAMPUS_TICKET_COOKIE())?.value;
  store.set(CAMPUS_TICKET_COOKIE(), "", options(0, "strict"));
  return raw && TICKET_SHAPE.test(raw) ? raw : null;
}

// ── API shapes ──────────────────────────────────────────────────────────────────────────

export const campusStatusSchema = z.object({
  enabled: z.boolean(),
  campus_admin_url: z.string().url(),
  campus_logout_url: z.string().url(),
});
export type CampusSsoStatus = z.infer<typeof campusStatusSchema>;

export const campusStartedSchema = z.object({
  authorize_url: z.string().url(),
  flow_token: z.string().min(20).max(2048),
  expires_in_seconds: z.number(),
});

const sessionFields = {
  access_token: z.string().min(1),
  expires_in_seconds: z.number().int().positive(),
  return_to: z.string().startsWith("/"),
};

export const campusSignInSchema = z.union([
  z.object({ status: z.literal("signed_in"), ...sessionFields }).passthrough(),
  z
    .object({
      status: z.literal("mfa_required"),
      needs_enrollment: z.boolean(),
      enrollment: z.object({ secret: z.string(), otpauth_uri: z.string() }).optional(),
      mfa_ticket: z.string(),
      return_to: z.string(),
    })
    .passthrough(),
  z.object({ status: z.literal("awaiting_approval") }),
  z.object({ status: z.literal("refused") }),
]);
export type CampusSignInAnswer = z.infer<typeof campusSignInSchema>;

export const campusMfaSessionSchema = z
  .object({
    status: z.literal("signed_in"),
    ...sessionFields,
    device_token: z.string().optional(),
    device_expires_in_seconds: z.number().int().positive().optional(),
  })
  .passthrough();

export const campusLinkStateSchema = z.object({
  linked: z.boolean(),
  role_source: z.enum(["badabhai", "campus"]).optional(),
  campus_role: z.string().optional(),
  linked_at: z.string().optional(),
});
export type CampusLinkState = z.infer<typeof campusLinkStateSchema>;

const DISABLED: CampusSsoStatus = {
  enabled: false,
  campus_admin_url: "https://jobs.rvmcad.org/admin/dashboard",
  campus_logout_url: "https://jobs.rvmcad.org/admin/logout",
};

/**
 * Is Campus sign-in on? A failed read is "off": a Campus control that cannot work is not drawn,
 * and nothing on BadaBhai's own sign-in depends on it.
 */
export async function readCampusSsoStatus(): Promise<CampusSsoStatus> {
  try {
    return await adminFetch("/admin/sso/campus/status", {
      public: true,
      schema: campusStatusSchema,
    });
  } catch {
    return DISABLED;
  }
}

/** The signed-in admin's own Campus link (Account page). A failed read is "unknown" (null). */
export async function readCampusLink(): Promise<CampusLinkState | null> {
  try {
    return await adminFetch("/admin/me/campus-link", { schema: campusLinkStateSchema });
  } catch {
    return null;
  }
}

export const campusAwaitingSchema = z.array(
  z.object({
    admin_id: z.string(),
    campus_role: z.string(),
    role: z.enum(["super_admin", "ops_admin", "support", "analyst"]),
    linked_at: z.string(),
  }),
);
export type CampusAwaitingRow = z.infer<typeof campusAwaitingSchema>[number];

/** Campus-created admins waiting for a super admin's approval (R2). A failed read is null. */
export async function readCampusAwaitingApproval(): Promise<CampusAwaitingRow[] | null> {
  try {
    return await adminFetch("/admin/campus-sso/awaiting-approval", { schema: campusAwaitingSchema });
  } catch {
    return null;
  }
}
