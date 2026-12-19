/**
 * #3242 / ADR-0075 — the admin row-scope mode, as `GET /admin/me` reports it.
 *
 * Horizontal scope is orthogonal to the capability matrix: `all` is an ordinary unscoped admin,
 * `assigned` is a Campus Job Admin restricted to the companies/jobs assigned to them. This module
 * is pure and client-safe so both the server session helper and page code can share it, and the
 * helper accepts a missing field as `all` for older servers and test stubs (the API remains the
 * enforcement point).
 */
export type AdminScopeMode = "all" | "assigned";

export interface AdminScope {
  mode: AdminScopeMode;
}

export const ADMIN_SCOPE_ALL: AdminScope = Object.freeze({ mode: "all" });

export function isAssignedScopeMode(mode: unknown): mode is "assigned" {
  return mode === "assigned";
}

export function isAssignedScope(
  session: { scope?: { mode?: unknown } | null } | null | undefined,
): boolean {
  return isAssignedScopeMode(session?.scope?.mode);
}

export function scopeModeOf(
  session: { scope?: { mode?: unknown } | null } | null | undefined,
): AdminScopeMode {
  return isAssignedScope(session) ? "assigned" : "all";
}
