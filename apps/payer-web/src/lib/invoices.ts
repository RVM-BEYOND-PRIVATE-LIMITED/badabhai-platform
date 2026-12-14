import "server-only";
import { z } from "zod";
import { payerFetch } from "./payer-http";
import { paiseToInr } from "./invoice-format";

export { paiseToInr };

/**
 * #2749 part 4 — GST invoices, credit notes and a company's billing details.
 *
 * Mirrors `apps/api/src/invoices/*`. Every call is payer-authed (any org role). Amounts are
 * integer paise. The download routes answer a SHORT-LIVED signed URL (about 5 minutes), so a
 * fresh one is fetched on every click and never stored.
 */

export const billingDetailsSchema = z.object({
  saved: z.boolean(),
  state_code: z.string().nullable(),
  gstin: z.string().nullable(),
  legal_name: z.string().nullable(),
  address: z.string().nullable(),
});
export type BillingDetails = z.infer<typeof billingDetailsSchema>;

const creditNoteSchema = z.object({
  id: z.string(),
  credit_note_number: z.string(),
  issued_at: z.string(),
  total_paise: z.number(),
});

/**
 * #3223 — a payment receipt issued for an order charged at 0% GST (BadaBhai is not
 * GST-registered). It carries no tax lines because no GST was charged. `receipts` rides beside
 * `invoices` (additive), newest first.
 */
export const receiptSchema = z.object({
  id: z.string(),
  receipt_number: z.string(),
  issued_at: z.string(),
  description: z.string(),
  total_paise: z.number(),
});
export type Receipt = z.infer<typeof receiptSchema>;

export const invoiceSchema = z.object({
  id: z.string(),
  invoice_number: z.string(),
  issued_at: z.string(),
  description: z.string(),
  supply_type: z.enum(["intra", "inter"]),
  taxable_paise: z.number(),
  cgst_paise: z.number(),
  sgst_paise: z.number(),
  igst_paise: z.number(),
  total_paise: z.number(),
  credit_note: creditNoteSchema.nullable(),
});
export type Invoice = z.infer<typeof invoiceSchema>;

/**
 * `GET /payer/invoices` answers `{ invoices: [...] }` (apps/api `InvoicesService.listInvoices`).
 * Play launch PL-K20 (P-02): this read expected a bare array, so every answer failed to parse and
 * the page showed "No invoices yet" to companies that had paid. The bare array is still accepted,
 * so neither shape can blank the list again.
 */
export const invoiceListSchema = z
  .union([z.object({ invoices: z.array(invoiceSchema) }), z.array(invoiceSchema)])
  .transform((wire) => (Array.isArray(wire) ? wire : wire.invoices));
export type InvoiceList = z.infer<typeof invoiceListSchema>;

/**
 * `GET /payer/invoices` carries BOTH lists (#3223): `invoices` (GST invoices, unchanged) and
 * `receipts` (payment receipts, additive). A bare array or an envelope without `receipts`
 * (an older API) reads as no receipts. `invoiceListSchema` above stays as it was so every
 * existing caller and contract test is unchanged.
 */
export const payerDocumentsSchema = z
  .union([
    z.object({
      invoices: z.array(invoiceSchema),
      receipts: z.array(receiptSchema).optional().default([]),
    }),
    z.array(invoiceSchema).transform((invoices) => ({ invoices, receipts: [] })),
  ])
  .transform((wire) => (Array.isArray(wire) ? wire : wire));
export type PayerDocuments = { invoices: Invoice[]; receipts: Receipt[] };

export function getBillingDetails(): Promise<BillingDetails> {
  return payerFetch("/payer/billing-details", { schema: billingDetailsSchema });
}

export function putBillingDetails(input: {
  stateCode: string;
  gstin?: string | null;
  legalName?: string | null;
  address?: string | null;
}): Promise<BillingDetails> {
  return payerFetch("/payer/billing-details", {
    method: "PUT",
    body: {
      state_code: input.stateCode,
      gstin: input.gstin ?? null,
      legal_name: input.legalName ?? null,
      address: input.address ?? null,
    },
    schema: billingDetailsSchema,
  });
}

export function listInvoices(): Promise<InvoiceList> {
  return payerFetch("/payer/invoices", { schema: invoiceListSchema });
}

/** The company's invoices and payment receipts (#3223), newest first. */
export function listDocuments(): Promise<PayerDocuments> {
  return payerFetch("/payer/invoices", { schema: payerDocumentsSchema });
}

const downloadSchema = z.object({ url: z.string(), expires_in_seconds: z.number() });
export type DownloadLink = z.infer<typeof downloadSchema>;

export function downloadInvoice(invoiceId: string): Promise<DownloadLink> {
  return payerFetch(`/payer/invoices/${encodeURIComponent(invoiceId)}/download`, {
    schema: downloadSchema,
  });
}

export function downloadCreditNote(creditNoteId: string): Promise<DownloadLink> {
  return payerFetch(`/payer/credit-notes/${encodeURIComponent(creditNoteId)}/download`, {
    schema: downloadSchema,
  });
}

/** A fresh short-lived link to a payment receipt's PDF (#3223). */
export function downloadReceipt(receiptId: string): Promise<DownloadLink> {
  return payerFetch(`/payer/receipts/${encodeURIComponent(receiptId)}/download`, {
    schema: downloadSchema,
  });
}

