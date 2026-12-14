import { rupeesInWords } from "@badabhai/pricing";
import { PdfRenderer } from "../common/pdf/pdf-renderer.service";
import { formatPaise, istDate } from "./invoice-html";

/**
 * #3223 — the PAYMENT RECEIPT template (owner rulings 2026-12-14). PURE: it takes the decrypted
 * values and returns markup; `InvoiceDocumentsService` renders it through WeasyPrint.
 *
 * A receipt is what a company gets while BadaBhai is not GST-registered: titled "Payment Receipt",
 * the seller by legal name and address only, the buyer's saved name and address, what was sold and
 * the amount paid. It carries NO GST line, NO GSTIN, NO tax rate and NO "tax invoice" wording, and
 * says plainly that no GST was charged. Its exact wording is for the CA to confirm.
 *
 * EVERY value is output-encoded ({@link PdfRenderer.escapeHtml}): the buyer's name and address are
 * typed by a company, and the seller row by hand. The HTML is never logged.
 */
export interface ReceiptView {
  readonly number: string;
  readonly issuedAt: Date;
  readonly seller: { readonly legalName: string; readonly address: string };
  readonly buyer: { readonly legalName: string | null; readonly address: string | null };
  readonly description: string;
  readonly totalPaise: number;
}

/** The line every receipt prints in place of tax lines. */
export const RECEIPT_NO_GST_LINE = "No GST charged: the supplier is not registered under GST.";

export function buildReceiptHtml(v: ReceiptView): string {
  const e = PdfRenderer.escapeHtml;
  const lines = (text: string): string =>
    text
      .split(/\r?\n/)
      .map((l) => e(l))
      .join("<br />");
  const buyerName =
    v.buyer.legalName !== null ? `<div class="strong">${e(v.buyer.legalName)}</div>` : "";
  const buyerAddress = v.buyer.address !== null ? `<div>${lines(v.buyer.address)}</div>` : "";
  const buyerBlock =
    buyerName === "" && buyerAddress === ""
      ? `<div>As per the company account</div>`
      : `${buyerName}${buyerAddress}`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Payment Receipt ${e(v.number)}</title>
    <style>
      * { box-sizing: border-box; }
      body { font-family: "Segoe UI", Arial, sans-serif; color: #1a1a1a; margin: 0; font-size: 12px; line-height: 1.45; }
      .page { padding: 28px 36px; }
      h1 { font-size: 20px; margin: 0 0 4px; }
      .meta div { margin: 1px 0; }
      .parties { display: table; width: 100%; margin: 16px 0; border-collapse: collapse; }
      .party { display: table-cell; width: 50%; vertical-align: top; border: 1px solid #ccc; padding: 10px; }
      .label { font-size: 10px; text-transform: uppercase; letter-spacing: 1px; color: #555; margin-bottom: 4px; }
      .strong { font-weight: 700; }
      table.lines { width: 100%; border-collapse: collapse; margin-top: 8px; }
      table.lines th, table.lines td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; }
      table.lines td.num, table.lines th.num { text-align: right; }
      tr.total td { font-weight: 700; }
      .words { margin-top: 10px; }
      .note { margin-top: 10px; color: #333; }
      .sign { margin-top: 32px; text-align: right; }
      .sign__space { height: 40px; }
      @page { size: A4; margin: 12mm; }
    </style>
  </head>
  <body>
    <main class="page">
      <h1>Payment Receipt</h1>
      <div class="meta">
        <div>Receipt no.: <span class="strong">${e(v.number)}</span></div>
        <div>Date: ${e(istDate(v.issuedAt))}</div>
      </div>
      <div class="parties">
        <div class="party">
          <div class="label">Received by</div>
          <div class="strong">${e(v.seller.legalName)}</div>
          <div>${lines(v.seller.address)}</div>
        </div>
        <div class="party">
          <div class="label">Received from</div>
          ${buyerBlock}
        </div>
      </div>
      <table class="lines">
        <thead>
          <tr><th>Description</th><th class="num">Amount</th></tr>
        </thead>
        <tbody>
          <tr><td>${e(v.description)}</td><td class="num">${e(formatPaise(v.totalPaise))}</td></tr>
          <tr class="total"><td>Total received</td><td class="num">${e(formatPaise(v.totalPaise))}</td></tr>
        </tbody>
      </table>
      <div class="words">Amount in words: ${e(rupeesInWords(v.totalPaise))}</div>
      <div class="note">${e(RECEIPT_NO_GST_LINE)}</div>
      <div class="sign">
        <div>For ${e(v.seller.legalName)}</div>
        <div class="sign__space"></div>
        <div>Authorised signatory</div>
      </div>
    </main>
  </body>
</html>`;
}
