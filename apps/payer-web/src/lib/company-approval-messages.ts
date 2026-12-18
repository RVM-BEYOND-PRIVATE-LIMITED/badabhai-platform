/**
 * #3285/#3290 — the company approval gate's refusals on payer-web.
 *
 * The API answers `403` with `reason: "company_not_approved"` and `company_status` when a
 * company that is not `verified` tries to publish, resume a posting / agency job, open an agency
 * job, or buy Managed Hiring. Pending is "waiting for admin approval"; rejected and suspended
 * are their own states, and their open jobs are hidden from workers and students until an admin
 * approves the company again.
 */
import { isPayerForbiddenError } from "./payer-errors";

export const COMPANY_NOT_APPROVED_REASON = "company_not_approved";
export type CompanyApprovalStatus = "pending" | "rejected" | "suspended";

/** The status a company-not-approved 403 names, or null for any other failure. */
export function companyNotApprovedStatus(e: unknown): CompanyApprovalStatus | null {
  if (!isPayerForbiddenError(e) || e.reason !== COMPANY_NOT_APPROVED_REASON) return null;
  if (e.companyStatus === "rejected" || e.companyStatus === "suspended") return e.companyStatus;
  return "pending";
}

/** The clear line for a company whose approval blocks publishing/ordering. */
export function companyApprovalBlockedMessage(status: string | null | undefined): string {
  switch (status) {
    case "rejected":
      return "Your company's approval was rejected, so you cannot publish. You can still sign in and save drafts; your open jobs are hidden until an admin approves the company again.";
    case "suspended":
      return "Your company's approval is suspended, so you cannot publish. You can still sign in and save drafts; your open jobs are hidden until an admin approves the company again.";
    case "pending":
    default:
      return "Your company is waiting for admin approval. You can save drafts, but you cannot publish yet.";
  }
}

/** `?approval=<status>` on the edit page: a new posting's publish was refused by the gate. */
export const COMPANY_APPROVAL_PARAM = "approval";
export function withCompanyApprovalBlocked(path: string, status: CompanyApprovalStatus): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}${COMPANY_APPROVAL_PARAM}=${status}`;
}
export function isCompanyApprovalParam(raw: string | string[] | undefined): CompanyApprovalStatus | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === "pending" || value === "rejected" || value === "suspended" ? value : null;
}
