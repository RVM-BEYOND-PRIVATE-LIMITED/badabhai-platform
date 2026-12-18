/**
 * #3285 — how a worker or student read treats a company that is not approved. Built by the read
 * SERVICE from `CompanyApprovalService.jobsVisibility()` and handed to its repository,
 * which puts `postingCompanyShown` / `jobCompanyShown` (packages/db) beside `status = 'open'`.
 *
 * Optional on every repository method so the many direct repository tests are unchanged; absent is
 * `false`, today's read. Every PRODUCTION call passes it (`company-jobs-visibility.static.test.ts`).
 */
export interface CompanyJobsVisibility {
  /** Hide the open jobs of a `rejected` or `suspended` company (switch on). */
  readonly hideUnapprovedCompanies: boolean;
}

/** The option's value, absent read as today's (`false`). */
export function hidesUnapproved(visibility: CompanyJobsVisibility | undefined): boolean {
  return visibility?.hideUnapprovedCompanies === true;
}
