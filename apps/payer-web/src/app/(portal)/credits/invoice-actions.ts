"use server";

import { requirePayer } from "../../../lib/auth";
import { isPayerStatus, isPayerValidationError } from "../../../lib/payer-errors";
import {
  downloadCreditNote,
  downloadInvoice,
  downloadReceipt,
  putBillingDetails,
  type BillingDetails,
} from "../../../lib/invoices";
import { rethrowNavigation } from "../../../lib/navigation-signal";
import { BILLING_DETAILS_COPY } from "./billing-details-messages";
import {
  billingDetailsErrors,
  billingErrorsFromIssues,
  normalizedBillingDetails,
  type BillingDetailsInput,
  type BillingFieldErrors,
} from "./billing-details-rules";

/**
 * `fieldErrors` names each refused field with its own message (#3178, P-19); `error` is the line
 * beside them, or the whole answer when nothing names a field (network, server).
 */
export type BillingDetailsResult =
  | { ok: true; details: BillingDetails }
  | { ok: false; error: string; fieldErrors?: BillingFieldErrors };

/**
 * Save the company's GST billing details (`PUT /payer/billing-details`).
 *
 * The rules are checked here first (the form checks the same ones in the browser), so a refusal
 * never needs a round trip. A 400 the API still answers is read from its per-field `issues`; any
 * other failure is the one retry line. No message ever echoes the value typed.
 */
export async function saveBillingDetailsAction(
  input: BillingDetailsInput,
): Promise<BillingDetailsResult> {
  await requirePayer();
  const fieldErrors = billingDetailsErrors(input);
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, error: BILLING_DETAILS_COPY.checkFields, fieldErrors };
  }
  try {
    return { ok: true, details: await putBillingDetails(normalizedBillingDetails(input)) };
  } catch (e) {
    rethrowNavigation(e);
    if (isPayerValidationError(e)) {
      const refused = billingErrorsFromIssues(e.issues);
      if (Object.keys(refused).length > 0) {
        return { ok: false, error: BILLING_DETAILS_COPY.checkFields, fieldErrors: refused };
      }
    }
    return { ok: false, error: BILLING_DETAILS_COPY.saveFailed };
  }
}

export type DownloadResult =
  | { ok: true; url: string }
  | { ok: false; preparing: boolean; error: string };

export type DocumentKind = "invoice" | "credit_note" | "receipt";

export async function getInvoiceDownloadAction(
  kind: DocumentKind,
  id: string,
): Promise<DownloadResult> {
  await requirePayer();
  try {
    const link =
      kind === "invoice"
        ? await downloadInvoice(id)
        : kind === "credit_note"
          ? await downloadCreditNote(id)
          : await downloadReceipt(id);
    return { ok: true, url: link.url };
  } catch (e) {
    rethrowNavigation(e);
    if (isPayerStatus(e, 503)) {
      return { ok: false, preparing: true, error: "This document is being prepared, try again shortly" };
    }
    return { ok: false, preparing: false, error: "This document is unavailable right now." };
  }
}
