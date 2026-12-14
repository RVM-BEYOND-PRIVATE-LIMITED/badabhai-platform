import { SUPPORT_EMAIL } from "../../../lib/support";

/**
 * Company-profile copy (#3098). Kept OUT of the `"use server"` action module so a non-async
 * export is legal, and shared by the action, the form and the tests.
 */

/** The ONE neutral save-failure message (network / 5xx / parse — no oracle). */
export const COMPANY_PROFILE_SAVE_ERROR =
  "Couldn’t save your company profile. Please try again.";

/**
 * The resend-friendly 409 a duplicate GSTIN earns. It names the one thing the payer can do
 * next (sign in to the owning account, or write to support — the address, #3178 P-36) and never
 * echoes the GSTIN back.
 */
export const COMPANY_PROFILE_DUPLICATE_GSTIN = `This GSTIN is already registered on BadaBhai. If it’s your company’s GSTIN, sign in with the account that registered it, or write to ${SUPPORT_EMAIL} to resolve it.`;

/** Confirmation after a successful registration. */
export const COMPANY_PROFILE_SAVED = "Company profile saved.";

/** Confirmation after a successful partial edit (#3109). */
export const COMPANY_PROFILE_UPDATED = "Company profile updated.";

/** The edit form refuses an empty submit (nothing changed). */
export const COMPANY_PROFILE_NO_CHANGES = "Change at least one detail before saving.";

/** Read-only verification labels (admin-owned). */
export const COMPANY_PROFILE_VERIFICATION_LABEL = {
  pending: "Pending review",
  verified: "Verified",
  rejected: "Rejected",
  suspended: "Suspended",
} as const;

/** The honest subtitle under the panel title. */
export const COMPANY_PROFILE_DESCRIPTION =
  "Your company’s registration details. Admin reviews and verifies the profile.";
