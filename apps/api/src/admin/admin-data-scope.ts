import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * #3242 / ADR-0075 — the horizontal admin data scope.
 *
 * Capability (ADR-0025 Decision 3) answers WHICH verbs/data classes an admin's role may use.
 * Scope answers WHICH company/job rows that admin may reach. Both gates are mandatory:
 *
 *   may(admin, capability, resource) = can(admin.role, capability) AND inScope(admin, resource)
 *
 * A scope is either `all` (unscoped; every existing admin, plus Campus super_admin/finance_admin)
 * or `assigned` (Campus Job Admin: only the explicit company/job grants, and an empty grant list
 * means NO rows — never all). Every SQL predicate here is fail-closed: an unknown/empty assigned
 * scope yields `false`, never `true`.
 */
export type AdminDataScope =
  | { readonly mode: "all" }
  | {
      readonly mode: "assigned";
      /** Company ROOT payer ids (the tenant anchors `GET /admin/companies/:id` uses). */
      readonly companyIds: readonly string[];
      /** Canonical `job_postings.id` grants. */
      readonly jobIds: readonly string[];
    };

export const ADMIN_DATA_SCOPE_ALL: AdminDataScope = Object.freeze({ mode: "all" });

/** Normalise a scope from the request; absent scope on an unscoped test stub is `all`. */
export function adminDataScopeOf(admin: { scope?: AdminDataScope } | undefined): AdminDataScope {
  return admin?.scope ?? ADMIN_DATA_SCOPE_ALL;
}

export function isAssignedScope(
  scope: AdminDataScope,
): scope is Extract<AdminDataScope, { mode: "assigned" }> {
  return scope.mode === "assigned";
}

/** In-memory company check for an exact root payer id (detail/action responses). */
export function scopeAllowsCompany(scope: AdminDataScope, companyRootId: string): boolean {
  return scope.mode === "all" || scope.companyIds.includes(companyRootId);
}

/** In-memory job check for a canonical job posting id (detail/action responses). */
export function scopeAllowsJob(scope: AdminDataScope, jobPostingId: string): boolean {
  return scope.mode === "all" || scope.jobIds.includes(jobPostingId);
}

function uuidList(ids: readonly string[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
}

/**
 * SQL predicate: `payerColumn` is a company's root payer or one of its active team-member logins.
 * `scope.companyIds` holds ROOT payer ids, so a grant covers the whole organisation (the anchor
 * and every active member login) — never only the founder's own row.
 *
 * Fail-closed: an assigned scope with no company grants returns `false`.
 */
export function companyScopeSql(scope: AdminDataScope, payerColumn: SQLWrapper): SQL {
  if (scope.mode === "all") return sql`true`;
  if (scope.companyIds.length === 0) return sql`false`;
  const ids = uuidList(scope.companyIds);
  return sql`(
    ${payerColumn} IN (${ids})
    OR EXISTS (
      SELECT 1
      FROM payer_members pm
      JOIN payer_orgs po ON po.id = pm.org_id
      WHERE pm.member_payer_id = ${payerColumn}
        AND pm.status = 'active'
        AND po.root_payer_id IN (${ids})
    )
  )`;
}

/**
 * SQL predicate for job postings: in scope when the posting id is granted OR its company is
 * granted (a company grant covers all its jobs, owner ruling S3).
 */
export function jobScopeSql(
  scope: AdminDataScope,
  jobIdColumn: SQLWrapper,
  jobPayerColumn: SQLWrapper,
): SQL {
  if (scope.mode === "all") return sql`true`;
  const clauses: SQL[] = [];
  if (scope.jobIds.length > 0) {
    clauses.push(sql`${jobIdColumn} IN (${uuidList(scope.jobIds)})`);
  }
  if (scope.companyIds.length > 0) {
    clauses.push(companyScopeSql(scope, jobPayerColumn));
  }
  if (clauses.length === 0) return sql`false`;
  return clauses.length === 1 ? clauses[0]! : sql`(${clauses[0]!} OR ${clauses[1]!})`;
}

/**
 * SQL predicate for applications: an application is in scope when its job posting is granted
 * (by job id or by its company). Legacy rows with no job_posting_id are excluded for an assigned
 * admin (fail-closed); unscoped admins see everything unchanged.
 */
export function applicationScopeSql(scope: AdminDataScope, jobPostingIdColumn: SQLWrapper): SQL {
  if (scope.mode === "all") return sql`true`;
  if (scope.jobIds.length === 0 && scope.companyIds.length === 0) return sql`false`;
  const jobTerms: SQL[] = [];
  if (scope.jobIds.length > 0) {
    jobTerms.push(sql`${jobPostingIdColumn} IN (${uuidList(scope.jobIds)})`);
  }
  if (scope.companyIds.length > 0) {
    jobTerms.push(sql`EXISTS (
      SELECT 1
      FROM job_postings jp_scope
      WHERE jp_scope.id = ${jobPostingIdColumn}
        AND ${companyScopeSql(scope, sql`jp_scope.payer_id`)}
    )`);
  }
  return sql`(${jobPostingIdColumn} IS NOT NULL AND (${sql.join(jobTerms, sql` OR `)}))`;
}

/** True when an assigned scope has no grants at all. */
export function isScopeEmpty(scope: AdminDataScope): boolean {
  return scope.mode === "assigned" && scope.companyIds.length === 0 && scope.jobIds.length === 0;
}
