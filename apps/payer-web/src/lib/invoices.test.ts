import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { invoiceListSchema, payerDocumentsSchema } from "./invoices";

/**
 * Play launch PL-K20 (P-02): `GET /payer/invoices` answers `{ invoices: [...] }`, and this read
 * expected a bare array — every answer failed to parse, so a company that had paid saw "No
 * invoices yet". These tests pin the wire shape on both sides.
 */

const ONE_INVOICE = {
  id: "inv-1",
  invoice_number: "BB/2026-27/0001",
  issued_at: "2026-12-09T18:45:00.000Z",
  description: "Pack 10 — 10 unlock credits",
  supply_type: "intra",
  taxable_paise: 99900,
  cgst_paise: 8991,
  sgst_paise: 8991,
  igst_paise: 0,
  total_paise: 117882,
  credit_note: null,
};

describe("invoiceListSchema (P-02)", () => {
  it("reads the API's { invoices: [...] } answer", () => {
    const parsed = invoiceListSchema.parse({ invoices: [ONE_INVOICE] });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.invoice_number).toBe("BB/2026-27/0001");
  });

  it("reads an empty list", () => {
    expect(invoiceListSchema.parse({ invoices: [] })).toEqual([]);
  });

  it("still reads a bare array", () => {
    expect(invoiceListSchema.parse([ONE_INVOICE])).toHaveLength(1);
  });

  it("carries a credit note through", () => {
    const withNote = {
      ...ONE_INVOICE,
      credit_note: {
        id: "cn-1",
        credit_note_number: "BB/CN/0001",
        issued_at: ONE_INVOICE.issued_at,
        total_paise: 117882,
      },
    };
    expect(invoiceListSchema.parse({ invoices: [withNote] })[0]?.credit_note?.id).toBe("cn-1");
  });

  it("refuses a shape that is neither", () => {
    expect(invoiceListSchema.safeParse({ items: [ONE_INVOICE] }).success).toBe(false);
  });
});

describe("the API still answers { invoices } (P-02 contract)", () => {
  it("InvoicesService.listInvoices returns the invoices wrapper", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const path = resolve(
      join(here, "..", "..", "..", "api", "src", "invoices", "invoices.service.ts"),
    );
    if (!existsSync(path)) throw new Error(`invoices.service.ts not found at ${path}`);
    const source = readFileSync(path, "utf8");
    // If this changes, change invoiceListSchema in the same PR. #3223 added `receipts` beside
    // `invoices` (additive: invoiceListSchema reads `invoices` and ignores the rest).
    expect(source).toMatch(
      /async listInvoices\([^)]*\):\s*Promise<\{\s*invoices: InvoiceListItem\[\];\s*receipts: ReceiptListItem\[\]\s*\}>/,
    );
  });
});

describe("payerDocumentsSchema (#3223 — receipts beside invoices)", () => {
  const ONE_RECEIPT = {
    id: "rc-1",
    receipt_number: "RC/2026-27/0001",
    issued_at: "2026-12-14T09:52:00.000Z",
    description: "Starter pack — 20 unlock credits",
    total_paise: 99900,
  };

  it("reads invoices and receipts together", () => {
    const parsed = payerDocumentsSchema.parse({ invoices: [ONE_INVOICE], receipts: [ONE_RECEIPT] });
    expect(parsed.invoices).toHaveLength(1);
    expect(parsed.receipts).toHaveLength(1);
    expect(parsed.receipts[0]?.receipt_number).toBe("RC/2026-27/0001");
  });

  it("an older API with no receipts reads as none", () => {
    expect(payerDocumentsSchema.parse({ invoices: [ONE_INVOICE] }).receipts).toEqual([]);
  });

  it("a bare array is invoices only", () => {
    const parsed = payerDocumentsSchema.parse([ONE_INVOICE]);
    expect(parsed.invoices).toHaveLength(1);
    expect(parsed.receipts).toEqual([]);
  });
});
