import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";
import { listCompanies } from "./companies";
import type { PostingReasonCode } from "./company-vocabulary";

/** `POST /admin/postings/for-company` (#3117) — a draft in the company's account. */
export const staffPostingCreatedSchema = z.object({
  posting_id: z.string(),
  company_id: z.string(),
  status: z.literal("draft"),
});
export type StaffPostingCreated = z.infer<typeof staffPostingCreatedSchema>;

/** `POST /admin/postings/:id/publish-for-company` (#3266) — the staff draft, now live. */
export const staffPostingPublishedSchema = z.object({
  posting_id: z.string(),
  company_id: z.string(),
  status: z.literal("open"),
});
export type StaffPostingPublished = z.infer<typeof staffPostingPublishedSchema>;

export interface StaffPostingInput {
  companyId: string;
  orgLabel: string;
  roleTitle: string;
  /** The trade (`role_kind`). Optional on a draft, required by the API to publish it (#3274). */
  roleKind?: string;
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
 * #3118/#3117 — staff create a job for a company. The job is created as a DRAFT, so this route
 * takes no payment. The company publishes it from its own list, or an ops admin publishes it
 * ({@link publishStaffPosting}).
 */
export function createStaffPosting(input: StaffPostingInput): Promise<StaffPostingCreated> {
  const body: Record<string, unknown> = {
    company_id: input.companyId,
    org_label: input.orgLabel,
    role_title: input.roleTitle,
    reason_code: input.reasonCode,
    reason_text: input.reasonText,
  };
  if (input.roleKind !== undefined) body.role_kind = input.roleKind;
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

/**
 * #3274/#3266 — publish a draft staff created for the company (owner ruling 16 Dec 2026). The
 * API runs the company's own publish and emails the company; nothing is paid or sent from here.
 *
 * Refusals: 400 `reason: posting_trade_required`, 404 (no such posting, or its company is
 * suspended or archived), 409 (not a staff draft, or already live).
 */
export function publishStaffPosting(
  postingId: string,
  reason: { reasonCode: PostingReasonCode; reasonText: string },
): Promise<StaffPostingPublished> {
  return adminFetch(`/admin/postings/${encodeURIComponent(postingId)}/publish-for-company`, {
    method: "POST",
    body: { reason_code: reason.reasonCode, reason_text: reason.reasonText },
    schema: staffPostingPublishedSchema,
  });
}

/** One company staff may post for. */
export interface PostableCompany {
  id: string;
  /** The company's name, or null when it has none or it was not disclosed to this admin. */
  name: string | null;
  /** Not active yet: e.g. moved from Campus and never signed in (#2754). */
  pending: boolean;
}

export interface PostableCompanies {
  companies: PostableCompany[];
  /** More companies match than are listed, so the operator should search by name. */
  more: boolean;
  /** False when this environment has no name-search keys: the API refuses every name search. */
  searchAvailable: boolean;
}

/**
 * #3274 — the companies staff may post for: `active`, and `pending` (the API accepts both; the
 * companies moved from Campus stay `pending` until their first sign-in). Suspended and archived
 * companies are left out because the API answers 404 for them.
 *
 * Two reads, because the list filters by one status. 25 of each keeps the cost at the 50 names
 * the screen already spent of the admin's hourly name budget; `name` finds the rest.
 */
export async function listPostableCompanies(name?: string): Promise<PostableCompanies> {
  const filters = { kind: "employer", ...(name ? { name } : {}) } as const;
  const [active, pending] = await Promise.all([
    listCompanies({ ...filters, status: "active" }),
    listCompanies({ ...filters, status: "pending" }),
  ]);
  return {
    companies: [...active.items, ...pending.items].map((company) => ({
      id: company.id,
      name: company.org_name ?? null,
      pending: company.status === "pending",
    })),
    more: active.total > active.items.length || pending.total > pending.items.length,
    searchAvailable: active.name_search_available,
  };
}
