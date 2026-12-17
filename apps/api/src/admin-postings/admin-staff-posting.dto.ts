import { z } from "zod";
import {
  ADMIN_INTERVIEW_FIELDS,
  INTERVIEW_ADDRESS_NEEDS_VENUE,
  PayerCreateJobPostingSchema,
  interviewAddressFitsMode,
} from "../job-postings/job-postings.dto";
import { ADMIN_POSTING_REASON_CODES, AdminPostingReasonText } from "./admin-postings.dto";

const { clear_interview: _clear, ...interviewToSet } = ADMIN_INTERVIEW_FIELDS;

/**
 * #3117 — `POST admin/postings/for-company`: staff create a job as a DRAFT in a company's account
 * (owner choice (a), 3 Dec 2026). The company form's own create body (every rule it has), plus the
 * company, the optional interview (a new job has nothing to clear) and the admin's reason.
 */
export const StaffPostingCreateSchema = PayerCreateJobPostingSchema.safeExtend({
  company_id: z.string().uuid(),
  ...interviewToSet,
  reason_code: z.enum(ADMIN_POSTING_REASON_CODES),
  reason_text: AdminPostingReasonText,
}).refine(interviewAddressFitsMode, {
  message: INTERVIEW_ADDRESS_NEEDS_VENUE,
  path: ["interview_address"],
});
export type StaffPostingCreateDto = z.infer<typeof StaffPostingCreateSchema>;

/**
 * #3266 — `POST admin/postings/:id/publish-for-company`: an admin publishes a draft staff created
 * for the company (owner ruling 16 Dec 2026). The admin's reason only: the job is the draft's.
 */
export const StaffPostingPublishSchema = z
  .object({
    reason_code: z.enum(ADMIN_POSTING_REASON_CODES),
    reason_text: AdminPostingReasonText,
  })
  .strict();
export type StaffPostingPublishDto = z.infer<typeof StaffPostingPublishSchema>;

export interface StaffPostingPublished {
  posting_id: string;
  company_id: string;
  status: "open";
}

export interface StaffPostingCreated {
  posting_id: string;
  company_id: string;
  /** Always `draft`: the company publishes it. */
  status: "draft";
}
