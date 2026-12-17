import { ForbiddenException } from "@nestjs/common";

/**
 * #3285 — the machine-readable `reason` on the 403 a company gets when it tries to put a job live
 * before an admin approved it (`COMPANY_APPROVAL_GATE_ENABLED` on). Clients branch on `reason`,
 * never on the message; `company_status` says which state the company is in.
 */
export const COMPANY_NOT_APPROVED_REASON = "company_not_approved" as const;

/** The message, pinned by the API tests. */
export const COMPANY_NOT_APPROVED_MESSAGE =
  "Your company is waiting for admin approval. You can save drafts, but you cannot publish yet.";

/** The states a refused company can be in (never `verified`). */
export type UnapprovedCompanyStatus = "pending" | "rejected" | "suspended";

/**
 * The 403 body (the `error` member on the wire — `AllExceptionsFilter` nests it): the keys a
 * string-form `ForbiddenException` produces, plus `reason` and `company_status` — additive.
 */
export interface CompanyNotApprovedErrorBody {
  readonly statusCode: 403;
  readonly error: "Forbidden";
  readonly message: typeof COMPANY_NOT_APPROVED_MESSAGE;
  readonly reason: typeof COMPANY_NOT_APPROVED_REASON;
  readonly company_status: UnapprovedCompanyStatus;
}

/** Refuse a publish by a company that is not approved. Thrown before any write. */
export function companyNotApproved(status: UnapprovedCompanyStatus): ForbiddenException {
  const body: CompanyNotApprovedErrorBody = {
    statusCode: 403,
    error: "Forbidden",
    message: COMPANY_NOT_APPROVED_MESSAGE,
    reason: COMPANY_NOT_APPROVED_REASON,
    company_status: status,
  };
  return new ForbiddenException(body);
}
