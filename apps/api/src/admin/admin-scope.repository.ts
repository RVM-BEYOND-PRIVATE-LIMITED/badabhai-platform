import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  type AdminAccessScope,
  type AdminScopeGrant,
  type AdminScopeMode,
  type AdminScopeSource,
  type Database,
  adminAccessScopes,
  adminScopeGrants,
  jobPostings,
  payerMembers,
  payerOrgs,
  payers,
} from "@badabhai/db";
import { DATABASE } from "../database/database.module";
import { sqlStateOf } from "../common/db-error";

/** Postgres `undefined_table`: migration 0210 not applied yet. */
const PG_UNDEFINED_TABLE = "42P01";

/**
 * Run a read of a scope table; "relation does not exist" reads as `fallback`.
 *
 * SAFE, NOT FAIL-OPEN. Before 0210 is applied no scope rows exist; the resolver derives a
 * Campus-created Job Admin's mode as `assigned` with zero grants (no data), and every other
 * admin stays `all`. Every other error is rethrown (caller fails closed).
 */
async function orIfNoTable<T>(fallback: T, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (sqlStateOf(err) === PG_UNDEFINED_TABLE) return fallback;
    throw err;
  }
}

export interface ScopeSnapshotInput {
  adminId: string;
  mode: AdminScopeMode;
  source: AdminScopeSource;
  companyIds: readonly string[];
  jobIds: readonly string[];
  occurredAt: Date;
}

export interface ScopeSnapshotResult {
  result: "applied" | "stale";
  appliedCompanies: string[];
  appliedJobs: string[];
  ignoredCompanies: number;
  ignoredJobs: number;
}

/**
 * #3242 / ADR-0075 — data access for `admin_access_scopes` and `admin_scope_grants`.
 *
 * SELECT-only for request paths; the ONLY writer is the Campus snapshot receiver (and the
 * role-change clear, in the same transaction as the link update). No PII: opaque ids and enums.
 */
@Injectable()
export class AdminScopeRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findScope(adminId: string): Promise<AdminAccessScope | undefined> {
    return orIfNoTable(undefined, async () => {
      const [row] = await this.db
        .select()
        .from(adminAccessScopes)
        .where(eq(adminAccessScopes.adminId, adminId))
        .limit(1);
      return row;
    });
  }

  async listGrants(adminId: string): Promise<AdminScopeGrant[]> {
    return orIfNoTable<AdminScopeGrant[]>([], () =>
      this.db
        .select()
        .from(adminScopeGrants)
        .where(eq(adminScopeGrants.adminId, adminId))
        .orderBy(asc(adminScopeGrants.id)),
    );
  }

  /**
   * Replace an admin's whole snapshot atomically, ordered by `occurredAt` (newest wins; a repeat
   * or older snapshot is `stale` and changes nothing). Target ids that no longer exist in
   * BadaBhai are dropped and counted, never stored (a grant cannot point at a deleted row).
   * Member payer ids are resolved to their company's ROOT payer id so the grants are canonical.
   */
  async replaceSnapshot(input: ScopeSnapshotInput): Promise<ScopeSnapshotResult> {
    return this.db.transaction((tx) => this.replaceSnapshotInTx(input, tx as unknown as Database));
  }

  /** The transactional body of {@link replaceSnapshot}, for a caller that also writes audit/event. */
  async replaceSnapshotInTx(input: ScopeSnapshotInput, tx: Database): Promise<ScopeSnapshotResult> {
    const [header] = await tx
      .insert(adminAccessScopes)
      .values({
        adminId: input.adminId,
        mode: input.mode,
        source: input.source,
        scopeSyncedAt: input.occurredAt,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: adminAccessScopes.adminId,
        set: {
          mode: input.mode,
          source: input.source,
          scopeSyncedAt: input.occurredAt,
          updatedAt: new Date(),
        },
        setWhere: lt(adminAccessScopes.scopeSyncedAt, input.occurredAt),
      })
      .returning({ adminId: adminAccessScopes.adminId });
    if (!header) {
      return {
        result: "stale",
        appliedCompanies: [],
        appliedJobs: [],
        ignoredCompanies: 0,
        ignoredJobs: 0,
      };
    }

    const companies = await this.resolveExistingCompanyRoots(tx, input.companyIds);
    const jobs = await this.resolveExistingJobs(tx, input.jobIds);

    await tx.delete(adminScopeGrants).where(eq(adminScopeGrants.adminId, input.adminId));
    const rows = [
      ...companies.ids.map((companyId) => ({ adminId: input.adminId, companyId })),
      ...jobs.ids.map((jobPostingId) => ({ adminId: input.adminId, jobPostingId })),
    ];
    if (rows.length > 0) {
      await tx.insert(adminScopeGrants).values(rows);
    }

    return {
      result: "applied",
      appliedCompanies: companies.ids,
      appliedJobs: jobs.ids,
      ignoredCompanies: input.companyIds.length - companies.matched,
      ignoredJobs: input.jobIds.length - jobs.matched,
    };
  }

  private async resolveExistingCompanyRoots(
    tx: Database,
    companyIds: readonly string[],
  ): Promise<{ ids: string[]; matched: number }> {
    const unique = [...new Set(companyIds)];
    if (unique.length === 0) return { ids: [], matched: 0 };
    const existing = await tx
      .select({ id: payers.id })
      .from(payers)
      .where(inArray(payers.id, unique));
    const existingIds = existing.map((r) => r.id);
    if (existingIds.length === 0) return { ids: [], matched: 0 };

    const ownRoots = await tx
      .select({ rootPayerId: payerOrgs.rootPayerId })
      .from(payerOrgs)
      .where(inArray(payerOrgs.rootPayerId, existingIds));
    const ownRootSet = new Set(ownRoots.map((r) => r.rootPayerId));

    const memberRoots = await tx
      .select({ rootPayerId: payerOrgs.rootPayerId, memberPayerId: payerMembers.memberPayerId })
      .from(payerMembers)
      .innerJoin(payerOrgs, eq(payerOrgs.id, payerMembers.orgId))
      .where(
        and(inArray(payerMembers.memberPayerId, existingIds), eq(payerMembers.status, "active")),
      );
    const rootByMember = new Map<string, string>();
    for (const r of memberRoots) {
      if (r.memberPayerId) rootByMember.set(r.memberPayerId, r.rootPayerId);
    }

    const roots = new Set<string>();
    for (const id of existingIds) {
      roots.add(ownRootSet.has(id) ? id : (rootByMember.get(id) ?? id));
    }
    return { ids: [...roots], matched: existingIds.length };
  }

  private async resolveExistingJobs(
    tx: Database,
    jobIds: readonly string[],
  ): Promise<{ ids: string[]; matched: number }> {
    const unique = [...new Set(jobIds)];
    if (unique.length === 0) return { ids: [], matched: 0 };
    const existing = await tx
      .select({ id: jobPostings.id })
      .from(jobPostings)
      .where(inArray(jobPostings.id, unique));
    const ids = existing.map((r) => r.id);
    return { ids, matched: ids.length };
  }

  /**
   * Clear a Campus-owned admin's scope facts in the caller's transaction (used when a
   * role_changed moves them out of Job Admin). Safe when the tables are not applied yet: checks
   * for the relation first so the event transaction cannot be aborted by a 42P01.
   */
  async clearScopeInTx(adminId: string, tx: Database): Promise<void> {
    // to_regclass returns NULL (not an error) when the table does not exist.
    const present = (await tx.execute(
      sql`SELECT to_regclass('public.admin_scope_grants') IS NOT NULL AS present`,
    )) as unknown as Array<{ present: boolean }>;
    if (present[0]?.present !== true) return;
    await tx.delete(adminScopeGrants).where(eq(adminScopeGrants.adminId, adminId));
    await tx.delete(adminAccessScopes).where(eq(adminAccessScopes.adminId, adminId));
  }
}
