"use server";

import { z } from "zod";
import { POSTING_TRADE_KINDS } from "@badabhai/taxonomy";
import {
  createStaffPosting,
  listPostableCompanies,
  type PostableCompanies,
} from "../../../../../lib/staff-posting";
import { describeAdminActionError } from "../../../../../lib/describe-admin-error";
import { POSTING_REASON_CODES } from "../../../../../lib/company-vocabulary";
import type { AdminActionOutcome } from "../../../../../lib/admin-action-result";

export type StaffPostingOutcome = AdminActionOutcome & { postingId?: string };

const input = z
  .object({
    companyId: z.string().uuid("Choose a company."),
    orgLabel: z.string().trim().min(1).max(200),
    roleTitle: z.string().trim().min(1).max(200),
    roleKind: z.enum(POSTING_TRADE_KINDS).optional(),
    vacancyBand: z.string().trim().min(1).max(20).optional(),
    city: z.string().trim().min(1).max(80).optional(),
    locationLabel: z.string().trim().min(1).max(200).optional(),
    area: z.string().trim().min(1).max(80).optional(),
    payMin: z.number().int().nonnegative().optional(),
    payMax: z.number().int().nonnegative().optional(),
    payType: z.enum(["in_hand", "ctc", "stipend"]).optional(),
    minExperienceYears: z.number().int().nonnegative().max(60).optional(),
    maxExperienceYears: z.number().int().nonnegative().max(60).optional(),
    employmentType: z.enum(["full_time", "part_time", "contract", "internship"]).optional(),
    description: z.string().trim().min(1).max(2000).optional(),
    interviewMode: z.enum(["walk_in", "campus_drive", "remote"]).optional(),
    interviewAddress: z.string().trim().min(1).max(300).optional(),
    interviewAt: z.string().datetime({ offset: true }).optional(),
    reasonCategory: z.enum(POSTING_REASON_CODES),
    reasonText: z.string().trim().min(15, "The reason needs at least 15 characters.").max(500),
  })
  .strict()
  .refine(
    (value) => value.payMin === undefined || value.payMax === undefined || value.payMax >= value.payMin,
    { message: "The maximum pay must be at least the minimum.", path: ["payMax"] },
  )
  .refine(
    (value) =>
      value.minExperienceYears === undefined ||
      value.maxExperienceYears === undefined ||
      value.maxExperienceYears >= value.minExperienceYears,
    { message: "The maximum experience must be at least the minimum.", path: ["maxExperienceYears"] },
  );

/**
 * #3118 — staff create a job for a company as a DRAFT, so this route sends no payment and opens
 * nothing. The company publishes it, or the operator does next (#3274, "Publish now"). It requires
 * a written reason like every other posting write.
 */
export async function createStaffPostingAction(raw: unknown): Promise<StaffPostingOutcome> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  }
  const data = parsed.data;
  try {
    const created = await createStaffPosting({
      companyId: data.companyId,
      orgLabel: data.orgLabel,
      roleTitle: data.roleTitle,
      ...(data.roleKind !== undefined ? { roleKind: data.roleKind } : {}),
      ...(data.vacancyBand !== undefined ? { vacancyBand: data.vacancyBand } : {}),
      ...(data.city !== undefined ? { city: data.city } : {}),
      ...(data.locationLabel !== undefined ? { locationLabel: data.locationLabel } : {}),
      ...(data.area !== undefined ? { area: data.area } : {}),
      ...(data.payMin !== undefined ? { payMin: data.payMin } : {}),
      ...(data.payMax !== undefined ? { payMax: data.payMax } : {}),
      ...(data.payType !== undefined ? { payType: data.payType } : {}),
      ...(data.minExperienceYears !== undefined
        ? { minExperienceYears: data.minExperienceYears }
        : {}),
      ...(data.maxExperienceYears !== undefined
        ? { maxExperienceYears: data.maxExperienceYears }
        : {}),
      ...(data.employmentType !== undefined ? { employmentType: data.employmentType } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.interviewMode !== undefined ? { interviewMode: data.interviewMode } : {}),
      ...(data.interviewAddress !== undefined ? { interviewAddress: data.interviewAddress } : {}),
      ...(data.interviewAt !== undefined ? { interviewAt: data.interviewAt } : {}),
      reasonCode: data.reasonCategory,
      reasonText: data.reasonText,
    });
    return {
      ok: true,
      changed: true,
      message: "Draft created in the company's account. It is not live yet.",
      postingId: created.posting_id,
    };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}

export type CompanySearchOutcome =
  | ({ ok: true } & PostableCompanies)
  | { ok: false; error: string };

const companyName = z.string().trim().min(1).max(100);

/**
 * #3274 — find a company to post for by a whole word of its name. The picker lists only the
 * newest few: hundreds of companies moved from Campus are `pending`, so the rest need a search.
 * An empty term brings the newest list back.
 */
export async function searchPostableCompaniesAction(raw: unknown): Promise<CompanySearchOutcome> {
  const term = typeof raw === "string" ? raw.trim() : "";
  const parsed = term === "" ? null : companyName.safeParse(term);
  if (parsed !== null && !parsed.success) {
    return { ok: false, error: "That name is too long to search for." };
  }
  try {
    return { ok: true, ...(await listPostableCompanies(parsed?.data)) };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}
