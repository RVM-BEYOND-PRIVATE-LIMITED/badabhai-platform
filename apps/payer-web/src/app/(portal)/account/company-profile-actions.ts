"use server";

import { revalidatePath } from "next/cache";
import {
  agencyCompanyProfileInputSchema,
  employerCompanyProfileInputSchema,
  type CompanyProfile,
} from "../../../lib/contracts";
import { submitCompanyProfile } from "../../../lib/payer-api";
import { isPayerStatus, isPayerValidationError } from "../../../lib/payer-errors";
import { requirePayer } from "../../../lib/auth";
import {
  COMPANY_PROFILE_DUPLICATE_GSTIN,
  COMPANY_PROFILE_SAVE_ERROR,
} from "./company-profile-messages";

/**
 * Company-profile Server Action (#3098) — runs SERVER-SIDE only.
 *
 * Create-or-update the caller's OWN company record via the payer-authed
 * `POST /payer/company-profile`. TENANCY is the session (the JWT inside `submitCompanyProfile`);
 * the body NEVER carries a payer id. The employer/agency SHAPE is chosen from the STORED role
 * (never a client `kind`), so a company can never write the other kind's fields.
 *
 * The API's required fields are re-validated here (the client form validates first for inline
 * UX). A duplicate GSTIN (409) gets its own resend-friendly message — every other failure is
 * the same neutral retry message (no oracle, no PII echoed).
 */

export type SaveCompanyProfileResult =
  | { ok: true; profile: CompanyProfile }
  | { ok: false; duplicateGstin: boolean; error: string };

export async function saveCompanyProfileAction(input: unknown): Promise<SaveCompanyProfileResult> {
  const session = await requirePayer(); // identity FIRST — never a client payer id.

  const schema =
    session.role === "employer"
      ? employerCompanyProfileInputSchema
      : agencyCompanyProfileInputSchema;
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      duplicateGstin: false,
      error: first?.message ?? COMPANY_PROFILE_SAVE_ERROR,
    };
  }

  try {
    const profile = await submitCompanyProfile(parsed.data);
    revalidatePath("/account");
    return { ok: true, profile };
  } catch (e) {
    if (isPayerStatus(e, 409)) {
      return { ok: false, duplicateGstin: true, error: COMPANY_PROFILE_DUPLICATE_GSTIN };
    }
    if (isPayerValidationError(e)) {
      return {
        ok: false,
        duplicateGstin: false,
        error: e.issues[0]?.message ?? COMPANY_PROFILE_SAVE_ERROR,
      };
    }
    return { ok: false, duplicateGstin: false, error: COMPANY_PROFILE_SAVE_ERROR };
  }
}
