/**
 * Company-profile copy (#3098). Kept OUT of the `"use server"` action module so a non-async
 * export is legal, and shared by the action, the form and the tests.
 */

/** The ONE neutral save-failure message (network / 5xx / parse — no oracle). */
export const COMPANY_PROFILE_SAVE_ERROR =
  "Couldn’t save your company profile. Please try again.";

/**
 * The resend-friendly 409 a duplicate GSTIN earns. It names the one thing the payer can do
 * next (sign in to the owning account, or contact support) and never echoes the GSTIN back.
 */
export const COMPANY_PROFILE_DUPLICATE_GSTIN =
  "This GSTIN is already registered on BadaBhai. If it’s your company’s GSTIN, sign in with the account that registered it, or contact support to resolve it.";

/** Confirmation after a successful create-or-update. */
export const COMPANY_PROFILE_SAVED = "Company profile saved.";

/** Shown beside the write-only GSTIN field when one is already on file. */
export const COMPANY_PROFILE_GSTIN_ON_FILE =
  "A GSTIN is already on file. Re-enter it when saving other changes.";

/** Shown beside the write-only contact fields when a contact is already on file. */
export const COMPANY_PROFILE_CONTACT_ON_FILE =
  "A company phone and contact are on file. Re-enter them when saving other changes.";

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
