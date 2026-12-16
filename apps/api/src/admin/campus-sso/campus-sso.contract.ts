import { z } from "zod";
import { CAMPUS_ADMIN_ROLES, type AdminRole, type CampusAdminRole } from "@badabhai/db";

/**
 * #3240 / ADR-0074 — the Campus admin SSO contract (agreed with Campus, 15 Dec 2026).
 * Paths are relative to CAMPUS_SSO_ISSUER (https://jobs.rvmcad.org in production).
 */
export const CAMPUS_SSO_PATHS = {
  authorize: "/admin/sso/badabhai",
  token: "/api/v1/sso/badabhai/token",
  jwks: "/.well-known/admin-sso-jwks.json",
  adminHome: "/admin/dashboard",
  logout: "/admin/logout",
} as const;

/**
 * R1 (owner, 15 Dec 2026). Campus can never produce `super_admin`: the ceiling is `ops_admin`.
 * Job Admins (`admin`) are row-scoped on Campus; BadaBhai has no row scoping yet (#3242), so they
 * get the read-only role.
 */
export const CAMPUS_ROLE_TO_ADMIN_ROLE: Readonly<Record<CampusAdminRole, AdminRole>> = {
  super_admin: "ops_admin",
  finance_admin: "analyst",
  admin: "analyst",
};

/** The roles Campus may ever map to. A test pins that super_admin is not among them. */
export const CAMPUS_MAPPABLE_ROLES: readonly AdminRole[] = Object.values(CAMPUS_ROLE_TO_ADMIN_ROLE);

export const CampusAdminRoleSchema = z.enum(CAMPUS_ADMIN_ROLES);

/** Lifetimes (seconds). */
export const SSO_FLOW_TTL_SECONDS = 600;
export const SSO_MFA_TICKET_TTL_SECONDS = 300;
/** Allowed clock difference with Campus. */
export const SSO_CLOCK_SKEW_SECONDS = 60;
/** Campus promises exp = iat + 300; anything longer is refused. */
export const SSO_MAX_TOKEN_LIFETIME_SECONDS = 300;

/**
 * The verified id_token claims BadaBhai uses. Unknown claims are dropped. `email_verified` must be
 * literally true (Campus issues a code only for a verified email; we check again).
 */
export const CampusIdTokenClaimsSchema = z.object({
  iss: z.string().min(1).max(256),
  aud: z.union([z.string().min(1).max(128), z.array(z.string().min(1).max(128)).length(1)]),
  azp: z.string().min(1).max(128).optional(),
  sub: z.string().uuid(),
  email: z.string().trim().toLowerCase().email().max(254),
  email_verified: z.literal(true),
  name: z.string().trim().min(1).max(200),
  campus_role: CampusAdminRoleSchema,
  center: z.string().max(200).nullable().optional(),
  nonce: z.string().min(16).max(128),
  amr: z.array(z.string().max(32)).max(10).optional(),
  auth_time: z.number().int().nonnegative().optional(),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().nonnegative(),
  jti: z.string().min(8).max(128),
});
export type CampusIdTokenClaims = z.infer<typeof CampusIdTokenClaimsSchema>;

/**
 * Why a Campus sign-in was refused. Logged and audited ONLY: the caller always gets the same
 * neutral refusal (ADR-0025 XB-H, no oracle about which emails are BadaBhai admins).
 */
export type CampusSsoRefusalReason =
  | "flow_missing"
  | "flow_purpose"
  | "exchange_failed"
  | "invalid_grant"
  | "token_invalid"
  | "jti_replayed"
  | "nonce_mismatch"
  | "link_required"
  | "already_linked"
  | "not_active"
  | "campus_deactivated"
  | "must_change_password"
  | "mfa_required_local"
  | "conflict";

export class CampusSsoRefusal extends Error {
  constructor(
    readonly reason: CampusSsoRefusalReason,
    readonly detail?: string,
  ) {
    super(`campus sso refused: ${reason}${detail ? ` (${detail})` : ""}`);
    this.name = "CampusSsoRefusal";
  }
}

/** Campus did not answer usably (network, 5xx, timeout, a malformed body). Retryable. */
export class CampusSsoUnavailable extends Error {
  constructor(readonly detail: string) {
    super(`campus sso unavailable: ${detail}`);
    this.name = "CampusSsoUnavailable";
  }
}

/** Purpose of a sign-in round trip. `link` is an Account-page link by a signed-in admin (R4). */
export type CampusSsoPurpose = "sign_in" | "link";

/** What `complete` answers (the admin-web holding page renders one of these). */
export type CampusSsoNonSessionOutcome =
  | { status: "awaiting_approval" }
  | { status: "refused" };

/**
 * Where a Campus sign-in lands when no `return_to` is given: the portal home. admin-web's dashboard
 * is `app/(portal)/page.tsx`, i.e. "/"; `/dashboard` holds only a data route and is a 404 (#3240).
 */
export const DEFAULT_RETURN_TO = "/";

/** A placeholder origin to resolve a candidate path against; never shown or fetched. */
const PLACEHOLDER_ORIGIN = "https://admin.invalid";

/**
 * The same-site path to land on after sign-in, or the default (security review S2). Anything
 * doubtful falls back rather than erroring: a bad `return_to` is not worth a failed sign-in.
 *   - control characters, a backslash, or an encoded slash/backslash anywhere: refused (browsers
 *     strip tabs and newlines, so "/\t/evil.example" is "//evil.example" to them);
 *   - it must resolve against our own origin to our own origin, path not starting with "//";
 *   - only the path and query survive (no fragment), and never a sign-in route (no loop).
 */
export function normalizeReturnTo(raw: string | undefined | null): string {
  if (!raw || raw.length > 512) return DEFAULT_RETURN_TO;
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\u0000-\u001f\u007f\\]/.test(raw) || /%(2f|5c|09|0a|0d)/i.test(raw)) return DEFAULT_RETURN_TO;
  if (!raw.startsWith("/") || raw.startsWith("//")) return DEFAULT_RETURN_TO;
  let url: URL;
  try {
    url = new URL(raw, PLACEHOLDER_ORIGIN);
  } catch {
    return DEFAULT_RETURN_TO;
  }
  if (url.origin !== PLACEHOLDER_ORIGIN || url.pathname.startsWith("//")) return DEFAULT_RETURN_TO;
  if (url.pathname.startsWith("/auth/") || url.pathname === "/login" || url.pathname === "/logout") {
    return DEFAULT_RETURN_TO;
  }
  return `${url.pathname}${url.search}`;
}
