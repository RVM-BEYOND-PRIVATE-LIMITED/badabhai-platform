import {
  COMPANY_KIND_LABELS,
  COMPANY_REASON_LABELS,
  type CompanyKind,
  type CompanyReasonCode,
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

export interface CompanyApprovalCopy {
  /** The row's button. */
  action: string;
  title: string;
  description: string;
  confirmLabel: string;
  /** The toast, and nothing more: what was stored. */
  done: string;
}

/**
 * What a decision does TODAY, read against the API. The company's status gates two things only:
 * campus drives (companies, with a GST number on file: `campus-drive-eligibility.ts`) and the
 * one-time welcome credits. No posting or sign-in path reads it, so the dialogs say so rather than
 * let an admin believe Reject stops a company. #3285 is to change that: update this copy with it.
 */
const ACCOUNT_UNCHANGED =
  "Its postings and sign-in carry on as they are. To stop those, suspend the account on its own page.";

export function companyApprovalCopy(
  decision: CompanyApprovalDecision,
  company: { subject: string; kind: CompanyKind },
): CompanyApprovalCopy {
  const { subject, kind } = company;
  const noun = COMPANY_KIND_LABELS[kind].toLowerCase();
  switch (decision) {
    case "verified":
      return {
        action: "Approve",
        title: `Approve ${subject}?`,
        description: `${
          kind === "employer"
            ? "It can ask for campus drives once its GST number is on file, and may receive its one-time welcome credits."
            : "It may receive its one-time welcome credits."
        } Its postings and sign-in do not change.`,
        confirmLabel: `Approve ${noun}`,
        done: `${subject} is approved.`,
      };
    case "rejected":
      return {
        action: "Reject",
        title: `Reject ${subject}?`,
        description: `Its record will say Rejected. ${ACCOUNT_UNCHANGED}`,
        confirmLabel: `Reject ${noun}`,
        done: `${subject} is rejected.`,
      };
    case "suspended":
      return {
        action: "Suspend",
        title: `Suspend the approval of ${subject}?`,
        description: `Its record will say Suspended, but the account is not suspended. ${ACCOUNT_UNCHANGED}`,
        confirmLabel: "Suspend approval",
        done: `The approval of ${subject} is suspended.`,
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

/** No answer came back. Safe to repeat: it stores the same status, and welcome credits come once. */
export const COMPANY_APPROVAL_UNANSWERED =
  "BadaBhai gave no clear answer, so the decision may already be saved. It is safe to try again.";
