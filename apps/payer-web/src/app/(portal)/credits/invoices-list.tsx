"use client";

import { useState } from "react";
import { getInvoiceDownloadAction, type DocumentKind } from "./invoice-actions";
import { paiseToInr } from "../../../lib/invoice-format";
import type { Invoice, Receipt } from "../../../lib/invoices";
import { istDay } from "../../../lib/ist-date";
import { rethrowNavigation } from "../../../lib/navigation-signal";

/**
 * #2749 part 4 — the company's invoices, newest first, with the tax lines and a fresh short-lived
 * download link per click. A refunded order shows its credit note with its own download.
 *
 * #3223 — payment receipts (orders charged at 0% while BadaBhai is not GST-registered) ride BESIDE
 * the invoices, with no tax lines. The heading never says "GST invoices" when the panel holds only
 * receipts; with invoices present, the invoice copy is exactly what it was.
 */
export function InvoicesList({
  invoices,
  receipts = [],
}: {
  invoices: Invoice[];
  receipts?: Receipt[];
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasInvoices = invoices.length > 0;
  const hasReceipts = receipts.length > 0;
  const title = hasInvoices
    ? hasReceipts
      ? "Invoices & payment receipts"
      : "Invoices"
    : hasReceipts
      ? "Payment receipts"
      : "Invoices";
  const subtitle = hasInvoices
    ? hasReceipts
      ? "Your credit purchase documents, newest first. Dates are India time."
      : "GST invoices for your credit purchases, newest first. Dates are India time."
    : hasReceipts
      ? "Payment receipts for your credit purchases, newest first. Dates are India time."
      : "GST invoices for your credit purchases, newest first. Dates are India time.";

  /**
   * Play launch PL-K20 (P-46): the new tab opens ON THE CLICK, before the link is fetched. A tab
   * opened after the wait is not "user-initiated" any more, and popup blockers (iPhone Safari)
   * stopped it with no word. The blank tab is pointed at the document once the link arrives,
   * closed if it does not; if the browser gave no tab at all, this tab goes to the document.
   */
  async function download(kind: DocumentKind, id: string): Promise<void> {
    const key = `${kind}:${id}`;
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null; // the document's page gets no handle on this one
    setBusy(key);
    let res: Awaited<ReturnType<typeof getInvoiceDownloadAction>>;
    try {
      res = await getInvoiceDownloadAction(kind, id);
    } catch (err) {
      rethrowNavigation(err);
      res = {
        ok: false,
        preparing: false,
        error: "We couldn't prepare that document. Please try again.",
      };
    }
    setBusy(null);
    if (!res.ok) {
      tab?.close();
      setError(res.error);
      return;
    }
    setError(null);
    if (tab) tab.location.href = res.url;
    else window.location.assign(res.url);
  }

  return (
    <section className="cred-panel">
      <div className="cred-panel__head">
        <div>
          <h2 className="cred-panel__title">{title}</h2>
          <p className="cred-panel__sub">{subtitle}</p>
        </div>
      </div>
      <div className="cred-panel__body">
        {!hasInvoices && !hasReceipts ? (
          <div className="cred-empty">
            <h3 className="cred-empty__title">No invoices yet</h3>
            <p className="cred-empty__body">
              Your first invoice appears here after you buy a credit pack.
            </p>
          </div>
        ) : (
          <>
            {hasInvoices ? (
              <div className="tablewrap" tabIndex={0} role="region" aria-label="Invoices">
                <table className="table table--nowrap">
                  <thead>
                    <tr>
                      <th>Number</th>
                      <th>Date</th>
                      <th>Description</th>
                      <th className="num">Taxable</th>
                      <th className="num">Tax</th>
                      <th className="num">Total</th>
                      <th>Document</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.map((inv) => (
                      <tr key={inv.id}>
                        <td className="mono">{inv.invoice_number}</td>
                        <td className="mono">{istDay(inv.issued_at)}</td>
                        <td>{inv.description}</td>
                        <td className="num">{paiseToInr(inv.taxable_paise)}</td>
                        <td className="num">
                          {inv.supply_type === "intra"
                            ? `CGST ${paiseToInr(inv.cgst_paise)} + SGST ${paiseToInr(inv.sgst_paise)}`
                            : `IGST ${paiseToInr(inv.igst_paise)}`}
                        </td>
                        <td className="num">{paiseToInr(inv.total_paise)}</td>
                        <td>
                          <button
                            className="bb-btn bb-btn--ghost bb-btn--sm"
                            type="button"
                            disabled={busy === `invoice:${inv.id}`}
                            onClick={() => void download("invoice", inv.id)}
                          >
                            {busy === `invoice:${inv.id}` ? "Preparing…" : "Download"}
                          </button>
                          {inv.credit_note ? (
                            <button
                              className="bb-btn bb-btn--ghost bb-btn--sm"
                              type="button"
                              disabled={busy === `credit_note:${inv.credit_note.id}`}
                              onClick={() => void download("credit_note", inv.credit_note!.id)}
                            >
                              {busy === `credit_note:${inv.credit_note.id}`
                                ? "Preparing…"
                                : `Credit note ${inv.credit_note.credit_note_number}`}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {hasReceipts ? (
              <div
                className="tablewrap"
                tabIndex={0}
                role="region"
                aria-label="Payment receipts"
                style={hasInvoices ? { marginTop: "1.5rem" } : undefined}
              >
                <table className="table table--nowrap">
                  <thead>
                    <tr>
                      <th>Receipt</th>
                      <th>Date</th>
                      <th>Description</th>
                      <th className="num">Total</th>
                      <th>Document</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipts.map((receipt) => (
                      <tr key={receipt.id}>
                        <td className="mono">{receipt.receipt_number}</td>
                        <td className="mono">{istDay(receipt.issued_at)}</td>
                        <td>{receipt.description}</td>
                        <td className="num">{paiseToInr(receipt.total_paise)}</td>
                        <td>
                          <button
                            className="bb-btn bb-btn--ghost bb-btn--sm"
                            type="button"
                            disabled={busy === `receipt:${receipt.id}`}
                            onClick={() => void download("receipt", receipt.id)}
                          >
                            {busy === `receipt:${receipt.id}` ? "Preparing…" : "Download"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        )}
        {error ? <p className="applicant__error">{error}</p> : null}
      </div>
    </section>
  );
}
