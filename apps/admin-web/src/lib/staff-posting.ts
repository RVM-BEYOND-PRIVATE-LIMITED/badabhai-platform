import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";

/** `POST /admin/postings/for-company` (#3117) — a draft in the company's account. */
export const staffPostingCreatedSchema = z.object({
  posting_id: z.string(),
  company_id: z.string(),
  status: z.literal("draft"),
});
export type StaffPostingCreated = z.infer<typeof staffPostingCreatedSchema>;

export interface StaffPostingInput {
  companyId: string;
  orgLabel: string;
  roleTitle: string;
  vacancyBand?: string;
  city?: string;
  locationLabel?: string;
  area?: string;
  payMin?: number;
  payMax?: number;
  payType?: string;
  minExperienceYears?: number;
  maxExperienceYears?: number;
  employmentType?: string;
  description?: string;
  interviewMode?: "walk_in" | "campus_drive" | "remote";
  interviewAddress?: string;
  interviewAt?: string;
  reasonCode: string;
  reasonText: string;
}

/**
 * #3118/#3117 — staff create a job for a company. The job is created as a DRAFT; the company
 * publishes it from its own list through its normal publish, so this route takes no payment.
 */
export function createStaffPosting(input: StaffPostingInput): Promise<StaffPostingCreated> {
  const body: Record<string, unknown> = {
    company_id: input.companyId,
    org_label: input.orgLabel,
    role_title: input.roleTitle,
    reason_code: input.reasonCode,
    reason_text: input.reasonText,
  };
  if (input.vacancyBand !== undefined) body.vacancy_band = input.vacancyBand;
  if (input.city !== undefined) body.city = input.city;
  if (input.locationLabel !== undefined) body.location_label = input.locationLabel;
  if (input.area !== undefined) body.area = input.area;
  if (input.payMin !== undefined) body.pay_min = input.payMin;
  if (input.payMax !== undefined) body.pay_max = input.payMax;
  if (input.payType !== undefined) body.pay_type = input.payType;
  if (input.minExperienceYears !== undefined) {
    body.min_experience_years = input.minExperienceYears;
  }
  if (input.maxExperienceYears !== undefined) {
    body.max_experience_years = input.maxExperienceYears;
  }
  if (input.employmentType !== undefined) body.employment_type = input.employmentType;
  if (input.description !== undefined) body.description = input.description;
  if (input.interviewMode !== undefined) body.interview_mode = input.interviewMode;
  if (input.interviewAddress !== undefined) body.interview_address = input.interviewAddress;
  if (input.interviewAt !== undefined) body.interview_at = input.interviewAt;
  return adminFetch("/admin/postings/for-company", {
    method: "POST",
    body,
    schema: staffPostingCreatedSchema,
  });
}
