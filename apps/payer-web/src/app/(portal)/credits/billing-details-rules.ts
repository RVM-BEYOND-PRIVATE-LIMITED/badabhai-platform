import {
  GST_STATES,
  GSTIN_PATTERN,
  gstinStateCode,
  isGstStateCode,
  isValidGstin,
  normalizeGstinInput,
} from "@badabhai/pricing";
import type { CompanyProfile } from "../../../lib/contracts";
import type { ApiFieldIssue } from "../../../lib/payer-errors";
import { BILLING_DETAILS_COPY as COPY } from "./billing-details-messages";

/**
 * #3178 (P-19) — the billing-details rules, PURE so the browser form, the Server Action and the
 * tests share one copy: the same checks `PUT /payer/billing-details` makes (apps/api
 * `invoices.dto.ts`), each answered under its own field.
 *
 *  - the state is a GST state / UT code (it is the place of supply on every invoice);
 *  - the GSTIN is optional; a typed one is 15 characters of the GSTIN pattern, its check
 *    character is right, and its first two digits are the state chosen;
 *  - with a GSTIN, the legal name and the address are required.
 */

export interface BillingDetailsInput {
  stateCode: string;
  gstin?: string | null;
  legalName?: string | null;
  address?: string | null;
}

export type BillingField = "stateCode" | "gstin" | "legalName" | "address";
export type BillingFieldErrors = Partial<Record<BillingField, string>>;

/** The input as the API takes it: the GSTIN normalised, blanks as null. */
export function normalizedBillingDetails(input: BillingDetailsInput): {
  stateCode: string;
  gstin: string | null;
  legalName: string | null;
  address: string | null;
} {
  const gstin = normalizeGstinInput(input.gstin ?? "");
  return {
    stateCode: input.stateCode.trim(),
    gstin: gstin === "" ? null : gstin,
    legalName: input.legalName?.trim() || null,
    address: input.address?.trim() || null,
  };
}

/** Every field the API would refuse, with the message to show under it. Empty when valid. */
export function billingDetailsErrors(input: BillingDetailsInput): BillingFieldErrors {
  const v = normalizedBillingDetails(input);
  const errors: BillingFieldErrors = {};
  const stateOk = isGstStateCode(v.stateCode);
  if (!stateOk) errors.stateCode = COPY.state;
  if (v.gstin !== null) {
    if (!GSTIN_PATTERN.test(v.gstin)) errors.gstin = COPY.gstinFormat;
    else if (!isValidGstin(v.gstin)) errors.gstin = COPY.gstinCheck;
    else if (stateOk && gstinStateCode(v.gstin) !== v.stateCode) errors.gstin = COPY.gstinState;
    if (v.legalName === null) errors.legalName = COPY.legalName;
    if (v.address === null) errors.address = COPY.address;
  }
  return errors;
}

/**
 * The API's 400 `issues` (`PayerValidationError`) as field messages. The API names the field in
 * `path`; the message shown is ours (plain and fixed), never the API's own words.
 */
export function billingErrorsFromIssues(issues: readonly ApiFieldIssue[]): BillingFieldErrors {
  const errors: BillingFieldErrors = {};
  for (const issue of issues) {
    const field = issue.path.split(".")[0];
    if (field === "state_code") errors.stateCode ??= COPY.state;
    else if (field === "gstin") {
      errors.gstin ??= /state/i.test(issue.message) ? COPY.gstinState : COPY.gstinCheck;
    } else if (field === "legal_name") errors.legalName ??= COPY.legalName;
    else if (field === "address") errors.address ??= COPY.address;
  }
  return errors;
}

/** What the billing form can start from when nothing is saved yet. */
export interface BillingPrefill {
  stateCode: string | null;
  gstin: string | null;
  address: string | null;
}

/** A state's name folded for matching: lower case, "&" read as "and", letters only. */
function foldStateName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z]/g, "");
}

const STATE_CODE_BY_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries(GST_STATES).map(([code, name]) => [foldStateName(name), code]),
);

/** The GST state code for a head-office state typed as a name ("Maharashtra" → "27"), or null. */
export function gstStateCodeForName(name: string | null | undefined): string | null {
  if (!name) return null;
  return STATE_CODE_BY_NAME.get(foldStateName(name)) ?? null;
}

/**
 * P-19 — never ask again for what the company already gave at registration. From the company
 * profile: the GSTIN, the state (the GSTIN's own state code, else the head-office state's) and the
 * address. Null when the profile holds none of them. Nothing is saved until the company saves.
 */
export function billingPrefillFrom(profile: CompanyProfile | null): BillingPrefill | null {
  if (!profile?.has_profile) return null;
  const rawGstin = profile.contact?.gst_number?.trim();
  const gstin = rawGstin ? normalizeGstinInput(rawGstin) : null;
  const gstinState = gstin && isGstStateCode(gstinStateCode(gstin)) ? gstinStateCode(gstin) : null;
  const stateCode = gstinState ?? gstStateCodeForName(profile.hq_state);
  const address = profile.contact?.address?.trim() || null;
  if (gstin === null && stateCode === null && address === null) return null;
  return { stateCode, gstin, address };
}
