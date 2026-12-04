import type { PayerRole } from "@badabhai/db";
import type { CompanyRecordFields } from "./payer-company-profile.repository";

/**
 * #3121 — what the company-details reminder can ask for: the fields registration
 * (`POST /payer/company-profile`) makes compulsory, named exactly as that body names them, plus
 * `terms_accepted`. Each is saved through `PATCH /payer/company-profile` (the terms through
 * `POST /payer/company-profile/terms`).
 */
export const PROFILE_MISSING_FIELDS = [
  "gst_number",
  "phone",
  "contact_person",
  "hq_city",
  "hq_state",
  "industry",
  "company_size",
  "agency_type",
  "terms_accepted",
] as const;
export type ProfileMissingField = (typeof PROFILE_MISSING_FIELDS)[number];

const COMMON: readonly (keyof CompanyRecordFields)[] = [
  "gst_number",
  "phone",
  "contact_person",
  "hq_city",
  "hq_state",
];
const BY_KIND: Record<PayerRole, readonly (keyof CompanyRecordFields)[]> = {
  employer: ["industry", "company_size"],
  agent: ["agency_type"],
};

/**
 * The compulsory registration fields this company still lacks, in form order. `has: null` (no
 * record yet, a company moved from Campus onto an existing account) lacks every one. The kind
 * decides which kind-specific fields count: an employer is never asked for an agency type.
 */
export function missingProfileFields(
  kind: PayerRole,
  has: CompanyRecordFields | null,
  termsAccepted: boolean,
): ProfileMissingField[] {
  const missing: ProfileMissingField[] = [...COMMON, ...BY_KIND[kind]].filter(
    (field) => has === null || !has[field],
  );
  if (!termsAccepted) missing.push("terms_accepted");
  return missing;
}
