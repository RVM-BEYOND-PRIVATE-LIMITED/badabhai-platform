import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { RECEIPT_NO_GST_LINE, buildReceiptHtml, type ReceiptView } from "./receipt-html";

/** #3223 — the payment receipt template: no GST anywhere but the one "no GST charged" line. */
const VIEW: ReceiptView = {
  number: "RC/2026-27/0001",
  issuedAt: new Date("2026-12-14T07:00:00.000Z"),
  seller: { legalName: "Fake Seller Private Limited", address: "1 Test Road\nTestpur" },
  buyer: { legalName: "Fake Buyer", address: "2 Buyer Lane" },
  description: "Credit pack — Starter, 20 contact credits, valid 30 days",
  totalPaise: 99_900,
};

describe("buildReceiptHtml", () => {
  const html = buildReceiptHtml(VIEW);

  it("is a payment receipt with its number, IST date, both parties, the item and the total", () => {
    expect(html).toContain("<h1>Payment Receipt</h1>");
    expect(html).toContain("RC/2026-27/0001");
    expect(html).toContain("14 Dec 2026");
    expect(html).toContain("Fake Seller Private Limited");
    expect(html).toContain("1 Test Road<br />Testpur");
    expect(html).toContain("Fake Buyer");
    expect(html).toContain("₹999.00");
    expect(html).toContain("Authorised signatory");
  });

  it("carries no tax-invoice wording, no GSTIN, PAN, SAC or tax rate; only the no-GST line", () => {
    // The words a reader sees: the markup and the stylesheet removed.
    const visible = html
      .replace(/<style[\s\S]*?<\/style>/, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(RECEIPT_NO_GST_LINE, " ");
    expect(visible).not.toMatch(/GST|Tax Invoice|\bPAN\b|\bSAC\b|CGST|SGST|IGST|%/i);
    expect(html).toContain(RECEIPT_NO_GST_LINE);
  });

  it("escapes every typed value", () => {
    const evil = buildReceiptHtml({
      ...VIEW,
      buyer: { legalName: "<script>alert(1)</script>", address: "a & b" },
    });
    expect(evil).not.toContain("<script>");
    expect(evil).toContain("&lt;script&gt;");
    expect(evil).toContain("a &amp; b");
  });

  it("a company with no saved name or address still gets a receipt", () => {
    expect(buildReceiptHtml({ ...VIEW, buyer: { legalName: null, address: null } })).toContain(
      "As per the company account",
    );
  });
});
