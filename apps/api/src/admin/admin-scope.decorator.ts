import { SetMetadata } from "@nestjs/common";

/** Reflector metadata key for a route's row-scope classification (ADR-0075 §2.4). */
export const ADMIN_SCOPE_KEY = "admin_scope_route";

/**
 * The route's scope-aware data class. The guard only distinguishes `global` (denied to assigned
 * admins) from the scoped kinds; every scoped handler MUST pass the admin's scope into its
 * query/action check (fail-closed at the data layer too).
 */
export type AdminScopeRouteKind =
  | "company"
  | "job"
  | "applications"
  | "finance"
  | "directory"
  | "global";

export interface AdminScopeRouteMetadata {
  readonly kind: AdminScopeRouteKind;
}

/**
 * Mark a route as scope-aware for `assigned` admins. Missing (or `global`) metadata on a route
 * that mounts `AdminRolesGuard` denies every `assigned` admin (fail closed) — a forgotten
 * decorator can never open a global screen to a scoped Job Admin.
 */
export const AdminScoped = (kind: Exclude<AdminScopeRouteKind, "global">) =>
  SetMetadata(ADMIN_SCOPE_KEY, { kind } satisfies AdminScopeRouteMetadata);

/** Explicitly mark a route as global-only (denied to every `assigned` admin). */
export const AdminScopeGlobal = () =>
  SetMetadata(ADMIN_SCOPE_KEY, { kind: "global" } satisfies AdminScopeRouteMetadata);
