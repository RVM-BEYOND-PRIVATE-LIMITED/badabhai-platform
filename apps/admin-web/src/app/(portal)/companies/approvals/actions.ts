"use server";

import { getCompany, type CompanyDetail } from "../../../../lib/companies";
import {
  isCompanyApprovalDecision,
  type CompanyApprovalDecision,
  type CompanyApprovalOutcome,
  type CompanyApprovalStanding,
} from "../../../../lib/company-approval";
import type { CompanyReasonCode } from "../../../../lib/company-vocabulary";
import { describeAdminActionError } from "../../../../lib/describe-admin-error";
import { updateCompanyAction } from "../actions";

/**
 * #3286 — one approval decision, through the governed `PATCH /admin/companies/:id`.
 *
 * The company is read again first, because the queue on screen may be hours old and the PATCH
 * overwrites whatever it finds: a decision another admin made meanwhile stands, and a company with
 * no details is refused (see {@link CompanyApprovalStanding}). The read is the company's record, so
 * it is audited and spends this admin's name budget as opening its page does; over the budget it
 * still answers, without the names. None of the record is sent to the browser.
 */
export async function decideCompanyApprovalAction(
  companyId: string,
  decision: CompanyApprovalDecision,
  reason: { reasonCode: CompanyReasonCode; reasonText: string },
): Promise<CompanyApprovalOutcome> {
  if (!isCompanyApprovalDecision(decision)) {
    return { ok: false, error: "Choose Approve, Reject or Suspend." };
  }
  let standing: CompanyApprovalStanding | null;
  try {
    standing = undecidable(await getCompany(companyId));
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
  if (standing) return { ok: true, changed: false, message: "", standing };

  const saved = await updateCompanyAction(companyId, { verification_status: decision }, reason);
  if (!saved.ok) return saved;
  return { ok: true, changed: true, message: saved.message, standing: decision };
}

/** Why the company cannot be decided now, or null when it still waits. */
function undecidable(company: CompanyDetail): CompanyApprovalStanding | null {
  if (company.status === "archived") return "archived";
  if (company.verification_status !== "pending") return company.verification_status;
  return company.has_profile ? null : "unregistered";
}
