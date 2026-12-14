"use server";

import { revalidatePath } from "next/cache";
import {
  GSTIN_FORMAT_MESSAGE,
  agencyCompanyProfileInputSchema,
  companyProfilePatchInputSchema,
  employerCompanyProfileInputSchema,
  type CompanyProfile,
} from "../../../lib/contracts";
import { submitCompanyProfile, updateCompanyProfile } from "../../../lib/payer-api";
import { isPayerStatus, isPayerValidationError } from "../../../lib/payer-errors";
import { requirePayer } from "../../../lib/auth";
import {
  COMPANY_PROFILE_DUPLICATE_GSTIN,
  COMPANY_PROFILE_SAVE_ERROR,
} from "./company-profile-messages";
import { rethrowNavigation } from "../../../lib/navigation-signal";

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
 *
 * #3178 — a refused GSTIN (here or by the API's 400) names its field (`field: "gst_number"`) so
 * the form shows the message under the GSTIN, not only as a banner. GSTIN itself is optional.
 */

export type SaveCompanyProfileResult =
  | { ok: true; profile: CompanyProfile }
  | {
      ok: false;
      duplicateGstin: boolean;
      error: string;
      /** The one field the message belongs to, when the refusal named it (additive). */
      field?: "gst_number";
    };

/** A refusal that names the GSTIN gets the one GSTIN format message, under that field. */
const GSTIN_REFUSED: SaveCompanyProfileResult = {
  ok: false,
  duplicateGstin: false,
  error: GSTIN_FORMAT_MESSAGE,
  field: "gst_number",
};

/** Does a refusal's path (a Zod issue path, or the API's dotted `path`) name the GSTIN? */
function namesGstin(path: readonly PropertyKey[] | string | undefined): boolean {
  const first = typeof path === "string" ? path.split(".")[0] : path?.[0];
  return first === "gst_number";
}

export async function saveCompanyProfileAction(input: unknown): Promise<SaveCompanyProfileResult> {
  const session = await requirePayer(); // identity FIRST — never a client payer id.

  const schema =
    session.role === "employer"
      ? employerCompanyProfileInputSchema
      : agencyCompanyProfileInputSchema;
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    if (namesGstin(first?.path)) return GSTIN_REFUSED;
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
    rethrowNavigation(e);
    return profileFailure(e);
  }
}

/**
 * #3109 — partial EDIT of the caller's OWN company record (`PATCH /payer/company-profile`).
 *
 * Only the changed fields the edit form sends are validated and forwarded; the stored role is
 * not re-imposed here because the PATCH schema is role-agnostic and the API refuses the other
 * kind's keys with a 400. The caller is still `requirePayer()` FIRST — the session is the only
 * identity, never a body id. A successful edit returns the re-read profile so the summary
 * renders the saved values; a 409 stays the friendly duplicate-GSTIN message.
 */
export async function updateCompanyProfileAction(
  input: unknown,
): Promise<SaveCompanyProfileResult> {
  await requirePayer(); // identity FIRST — never a client payer id.

  const parsed = companyProfilePatchInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    if (namesGstin(first?.path)) return GSTIN_REFUSED;
    return {
      ok: false,
      duplicateGstin: false,
      error: first?.message ?? COMPANY_PROFILE_SAVE_ERROR,
    };
  }

  try {
    const profile = await updateCompanyProfile(parsed.data);
    revalidatePath("/account");
    return { ok: true, profile };
  } catch (e) {
    rethrowNavigation(e);
    return profileFailure(e);
  }
}

/** Map a seam failure to the form result: 409 duplicate GSTIN, 400 issues, else neutral. */
function profileFailure(e: unknown): SaveCompanyProfileResult {
  if (isPayerStatus(e, 409)) {
    return { ok: false, duplicateGstin: true, error: COMPANY_PROFILE_DUPLICATE_GSTIN };
  }
  if (isPayerValidationError(e)) {
    if (e.issues.some((issue) => namesGstin(issue.path))) return GSTIN_REFUSED;
    return {
      ok: false,
      duplicateGstin: false,
      error: e.issues[0]?.message ?? COMPANY_PROFILE_SAVE_ERROR,
    };
  }
  return { ok: false, duplicateGstin: false, error: COMPANY_PROFILE_SAVE_ERROR };
}
