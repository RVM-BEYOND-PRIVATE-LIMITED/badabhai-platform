import type { AdminActionFailure, AdminActionSuccess } from "./admin-action-result";
import {
  COMPANY_KIND_LABELS,
  COMPANY_REASON_LABELS,
  type CompanyKind,
  type CompanyReasonCode,
  type CompanyStatus,
  type CompanyVerificationStatus,
} from "./company-vocabulary";

/**
 * The three decisions an admin can make on a company that waits for approval (#3286), as the
 * `verification_status` each one stores. Client-safe, like `company-vocabulary.ts`.
 */
export const COMPANY_APPROVAL_DECISIONS = [
  "verified",
  "rejected",
  "suspended",
] as const satisfies readonly CompanyVerificationStatus[];
export type CompanyApprovalDecision = (typeof COMPANY_APPROVAL_DECISIONS)[number];

/**
 * Where a row stands once a decision was asked for: the status stored now (by this decision or an
 * earlier one), or why none can be stored.
 *
 * `unregistered` is a refusal, not a nicety. A company with no record reads as `pending`, and the
 * write would CREATE that record, which is all the compulsory registration checks for: even Reject
 * would let the company into its portal with no details and no accepted terms.
 */
export type CompanyApprovalStanding = CompanyApprovalDecision | "unregistered" | "archived";

/** `changed: false` is a decision that was not stored, because of where the company stands. */
export type CompanyApprovalOutcome =
  | (AdminActionSuccess & { standing: CompanyApprovalStanding })
  | AdminActionFailure;

export function isCompanyApprovalDecision(value: string): value is CompanyApprovalDecision {
  return (COMPANY_APPROVAL_DECISIONS as readonly string[]).includes(value);
}

const DECIDED: Readonly<Record<CompanyApprovalDecision, string>> = {
  verified: "approved",
  rejected: "rejected",
  suspended: "suspended",
};

/** The toast: what was stored, or why nothing was. */
export function companyApprovalMessage(
  subject: string,
  standing: CompanyApprovalStanding,
  changed: boolean,
): string {
  if (standing === "unregistered") {
    return `${subject} has no company details yet, so nothing was saved. Decide once it has registered them.`;
  }
  if (standing === "archived") return `${subject} is archived, so nothing was saved.`;
  const approval = standing === "suspended" ? `The approval of ${subject}` : subject;
  return changed
    ? `${approval} is ${DECIDED[standing]}.`
    : `${approval} was already ${DECIDED[standing]}, so nothing was saved.`;
}

export interface CompanyApprovalCopy {
  /** The row's button. */
  action: string;
  title: string;
  description: string;
  confirmLabel: string;
}

/**
 * What a decision does now that `COMPANY_APPROVAL_GATE_ENABLED` is on (#3285, #3290): approval
 * decides whether a company can publish and whether its open jobs are visible to workers and
 * students. Rejected or suspended companies can still sign in, but publishing, resuming and
 * Managed Hiring orders are refused and their open jobs are hidden (not closed) until they are
 * approved again. Campus drives (employers, with a GST number on file: `campus-drive-eligibility.ts`)
 * and the one-time welcome credits still follow the verification status too.
 */
export function companyApprovalCopy(
  decision: CompanyApprovalDecision,
  company: { subject: string; kind: CompanyKind; status: CompanyStatus },
): CompanyApprovalCopy {
  const { subject, kind } = company;
  const noun = COMPANY_KIND_LABELS[kind].toLowerCase();
  const suspended = company.status === "suspended";
  const stopped =
    "It can still sign in, but it cannot publish, and its open jobs are hidden from workers and students until you approve it again.";
  switch (decision) {
    case "verified":
      return {
        action: "Approve",
        title: `Approve ${subject}?`,
        description: suspended
          ? "Its record will say Verified. The account stays suspended until it is reinstated."
          : `${
              kind === "employer"
                ? "Its record will say Verified. It can publish, its open jobs are visible to workers and students again, and it can ask for campus drives once its GST number is on file. It may receive its one-time welcome credits."
                : "Its record will say Verified. It can publish, its open jobs are visible to workers and students again, and it may receive its one-time welcome credits."
            }`,
        confirmLabel: `Approve ${noun}`,
      };
    case "rejected":
      return {
        action: "Reject",
        title: `Reject ${subject}?`,
        description: suspended
          ? "Its record will say Rejected. The account stays suspended."
          : `Its record will say Rejected. ${stopped}`,
        confirmLabel: `Reject ${noun}`,
      };
    case "suspended":
      return {
        action: "Suspend",
        title: `Suspend the approval of ${subject}?`,
        description: suspended
          ? "This suspends the approval, not the account. The account stays suspended."
          : `This suspends the approval, not the account. ${stopped}`,
        confirmLabel: "Suspend approval",
      };
  }
}

/** The closed reason codes that can explain each decision; "Archived in error" explains none. */
const DECISION_REASONS: Readonly<Record<CompanyApprovalDecision, readonly CompanyReasonCode[]>> = {
  verified: ["verification_review", "client_request", "other"],
  rejected: ["verification_review", "duplicate", "inactive", "policy_violation", "other"],
  suspended: ["verification_review", "duplicate", "inactive", "policy_violation", "other"],
};

export function companyApprovalReasons(
  decision: CompanyApprovalDecision,
): { value: CompanyReasonCode; label: string }[] {
  return DECISION_REASONS[decision].map((value) => ({ value, label: COMPANY_REASON_LABELS[value] }));
}

/** No answer came back. Safe to repeat: a decision already stored is found, and not stored twice. */
export const COMPANY_APPROVAL_UNANSWERED =
  "BadaBhai gave no clear answer, so the decision may already be saved. It is safe to try again.";
