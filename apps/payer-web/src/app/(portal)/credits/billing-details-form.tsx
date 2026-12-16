"use client";

import { useState } from "react";
import { GST_STATES } from "@badabhai/pricing";
import { saveBillingDetailsAction } from "./invoice-actions";
import { Button, Input, Select, Textarea } from "../../../components/ds";
import { InlineNotice } from "../../../components/ds/feedback";
import type { BillingDetails } from "../../../lib/invoices";
import { rethrowNavigation } from "../../../lib/navigation-signal";
import { BILLING_DETAILS_ANCHOR, BILLING_DETAILS_COPY as COPY } from "./billing-details-messages";
import {
  billingDetailsErrors,
  type BillingField,
  type BillingFieldErrors,
  type BillingPrefill,
} from "./billing-details-rules";

const STATE_CODES = Object.keys(GST_STATES).sort();

/**
 * #2749 part 4 — the company's saved GST billing details. Saved once per company and reused on
 * every invoice. A GSTIN requires the legal name and address.
 *
 * #3178 (P-19):
 *  - every field is checked in the browser before anything is sent, and each refusal (the
 *    browser's or the API's) shows under its own field;
 *  - with nothing saved yet, the form starts from the company profile (`prefill`: the GSTIN, its
 *    state, the address) instead of asking again for what the company gave at registration.
 */
export function BillingDetailsForm({
  initial,
  open: initiallyOpen = false,
  prefill = null,
  gstCharged = true,
}: {
  initial: BillingDetails;
  open?: boolean;
  /** Used only while nothing is saved: the company profile's details (nothing saved until Save). */
  prefill?: BillingPrefill | null;
  /**
   * #3223 — false while BadaBhai is not GST-registered: the copy stops promising a GST invoice.
   * The form and its fields are unchanged (billing details are still required before checkout).
   */
  gstCharged?: boolean;
}) {
  const start = !initial.saved && prefill ? prefill : null;
  const [open, setOpen] = useState(initiallyOpen || !initial.saved);
  const [stateCode, setStateCode] = useState(initial.state_code ?? start?.stateCode ?? "");
  const [gstin, setGstin] = useState(initial.gstin ?? start?.gstin ?? "");
  const [legalName, setLegalName] = useState(initial.legal_name ?? "");
  const [address, setAddress] = useState(initial.address ?? start?.address ?? "");
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<BillingFieldErrors>({});

  const hasGstin = gstin.trim().length > 0;

  /** Editing a field clears its own message (and the banner that pointed at it). */
  function edited(field: BillingField): void {
    if (fieldErrors[field]) setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
    if (error) setError(null);
  }

  async function save(): Promise<void> {
    const input = {
      stateCode,
      gstin: hasGstin ? gstin.trim() : null,
      legalName: hasGstin ? legalName.trim() : legalName.trim() || null,
      address: hasGstin ? address.trim() : address.trim() || null,
    };
    // The browser checks first: a refusal shows under its field with no round trip.
    const refused = billingDetailsErrors(input);
    if (Object.keys(refused).length > 0) {
      setFieldErrors(refused);
      setError(COPY.checkFields);
      setMessage(null);
      return;
    }
    setBusy(true);
    let res: Awaited<ReturnType<typeof saveBillingDetailsAction>>;
    try {
      res = await saveBillingDetailsAction(input);
    } catch (err) {
      rethrowNavigation(err);
      // A rejected Server Action promise (offline / deploy mid-session) is a failed save like any
      // other: Save is enabled again, the banner says so, and the typed details stay.
      res = { ok: false, error: COPY.saveFailed };
    }
    setBusy(false);
    if (!res.ok) {
      setFieldErrors(res.fieldErrors ?? {});
      setError(res.error);
      setMessage(null);
      return;
    }
    setSaved(res.details);
    setFieldErrors({});
    setError(null);
    setMessage(COPY.saved);
    setOpen(false);
  }

  return (
    <section className="cred-panel anchor-target" id={BILLING_DETAILS_ANCHOR}>
      <div className="cred-panel__head">
        <div>
          <h2 className="cred-panel__title">Billing details</h2>
          <p className="cred-panel__sub">
            {gstCharged
              ? "Saved once per company and used on every invoice. GST is charged by the place of supply."
              : "Saved once per company and used on every payment receipt."}
          </p>
        </div>
        <button className="bb-btn bb-btn--ghost bb-btn--sm" type="button" onClick={() => setOpen((v) => !v)}>
          {open ? "Close" : saved.saved ? "Edit" : "Add details"}
        </button>
      </div>
      <div className="cred-panel__body">
        {!open ? (
          <>
            <p className="cred-panel__sub">
              {saved.saved
                ? `${saved.state_code ? GST_STATES[saved.state_code] ?? saved.state_code : ""}${
                    saved.gstin ? ` · GSTIN ${saved.gstin}` : " · no GSTIN"
                  }${saved.legal_name ? ` · ${saved.legal_name}` : ""}`
                : "No billing details saved yet."}
            </p>
            {message ? <p className="panel__sub" role="status">{message}</p> : null}
          </>
        ) : (
          <form
            className="form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {start && !saved.saved ? <p className="panel__sub">{COPY.prefilled}</p> : null}
            <Select
              id="billing-state"
              label="State / UT"
              value={stateCode}
              error={fieldErrors.stateCode}
              onChange={(e) => {
                setStateCode(e.target.value);
                edited("stateCode");
              }}
            >
              <option value="">Choose…</option>
              {STATE_CODES.map((code) => (
                <option key={code} value={code}>
                  {code} — {GST_STATES[code]}
                </option>
              ))}
            </Select>
            <Input
              id="billing-gstin"
              label="GSTIN"
              optional
              value={gstin}
              maxLength={15}
              autoComplete="off"
              error={fieldErrors.gstin}
              onChange={(e) => {
                setGstin(e.target.value.toUpperCase());
                edited("gstin");
              }}
              hint="15 characters; its first two digits are the state code. Leave it blank if your company has no GST registration."
            />
            {hasGstin ? (
              <>
                <Input
                  id="billing-legal-name"
                  label="Legal name"
                  value={legalName}
                  maxLength={200}
                  error={fieldErrors.legalName}
                  onChange={(e) => {
                    setLegalName(e.target.value);
                    edited("legalName");
                  }}
                />
                <Textarea
                  id="billing-address"
                  label="Billing address"
                  rows={3}
                  maxLength={500}
                  value={address}
                  error={fieldErrors.address}
                  onChange={(e) => {
                    setAddress(e.target.value);
                    edited("address");
                  }}
                />
              </>
            ) : null}
            <Button type="submit" disabled={busy} loading={busy}>
              {busy ? "Saving…" : "Save billing details"}
            </Button>
            <div aria-live="polite" className="form-status">
              {error ? <InlineNotice tone="danger">{error}</InlineNotice> : null}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
