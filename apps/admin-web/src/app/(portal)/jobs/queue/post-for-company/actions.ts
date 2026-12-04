"use server";

import { z } from "zod";
import { createStaffPosting } from "../../../../../lib/staff-posting";
import { describeAdminActionError } from "../../../../../lib/describe-admin-error";
import { POSTING_REASON_CODES } from "../../../../../lib/company-vocabulary";
import type { AdminActionOutcome } from "../../../../../lib/admin-action-result";

export type StaffPostingOutcome = AdminActionOutcome & { postingId?: string };

const input = z
  .object({
    companyId: z.string().uuid(),
    orgLabel: z.string().trim().min(1).max(200),
    roleTitle: z.string().trim().min(1).max(200),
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
 * #3118 — staff create a job for a company as a DRAFT. The company publishes it from its own
 * list, so this route sends no payment and opens nothing. It requires a written reason like every
 * other posting write.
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
      message: "Draft created in the company's account. The company publishes it.",
      postingId: created.posting_id,
    };
  } catch (err) {
    return { ok: false, error: describeAdminActionError(err) };
  }
}
