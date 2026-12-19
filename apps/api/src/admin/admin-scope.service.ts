import { Injectable } from "@nestjs/common";
import type { AdminScopeGrant } from "@badabhai/db";
import { ADMIN_DATA_SCOPE_ALL, type AdminDataScope } from "./admin-data-scope";
import { AdminCampusLinkRepository } from "./campus-sso/admin-campus-link.repository";
import { AdminScopeRepository } from "./admin-scope.repository";

/**
 * #3242 / ADR-0075 — resolve the live data scope for an authenticated admin.
 *
 * Sources (owner rulings S2/S4/S5):
 *   - a Campus-OWNED Job Admin (`role_source = campus`, `campus_role = admin`) is ALWAYS
 *     `assigned`, with only their synced grants; a missing header/table/grants row means an
 *     empty assigned scope (no data), never `all`;
 *   - a BadaBhai-owned admin with an explicit BadaBhai-scoped header (reserved for a later
 *     ruling) is `assigned` too;
 *   - every other admin is `all` (unchanged).
 *
 * Read live on every admin request (admin traffic is low-volume internal ops; the session and
 * link row are already re-read per request), so a scope change/revocation applies on the admin's
 * next request and does not wait for the 12 h Campus session. Any read error propagates —
 * AdminAuthGuard turns it into a failure, never `all`.
 */
@Injectable()
export class AdminScopeService {
  constructor(
    private readonly links: AdminCampusLinkRepository,
    private readonly scopes: AdminScopeRepository,
  ) {}

  async resolve(adminId: string): Promise<AdminDataScope> {
    const link = await this.links.findByAdminId(adminId);
    const campusJobAdmin = link?.roleSource === "campus" && link.campusRole === "admin";
    if (campusJobAdmin) return this.assignedFor(adminId);

    const header = await this.scopes.findScope(adminId);
    if (header?.mode === "assigned" && header.source === "badabhai") {
      return this.assignedFor(adminId);
    }
    return ADMIN_DATA_SCOPE_ALL;
  }

  /** An assigned scope from the grant rows; empty grants mean NO rows (fail closed). */
  async assignedFor(adminId: string): Promise<AdminDataScope> {
    const grants = await this.scopes.listGrants(adminId);
    return AdminScopeService.fromGrants(grants);
  }

  private static fromGrants(grants: readonly AdminScopeGrant[]): AdminDataScope {
    const companyIds = new Set<string>();
    const jobIds = new Set<string>();
    for (const grant of grants) {
      if (grant.companyId) companyIds.add(grant.companyId);
      if (grant.jobPostingId) jobIds.add(grant.jobPostingId);
    }
    return { mode: "assigned", companyIds: [...companyIds], jobIds: [...jobIds] };
  }
}
