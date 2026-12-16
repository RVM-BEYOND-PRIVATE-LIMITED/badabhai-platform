"use client";

import { useState, useTransition } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, Input, Toast } from "../../../components/ds";
import { useToast } from "../../../components/ds/toast-provider";
import { updateAccountAction } from "./actions";
import { ACCOUNT_SAVE_ERROR, ORG_NAME_ERROR, PHONE_ERROR, SAVED_CONFIRMATION } from "./messages";
import { PhoneProofPrompt } from "./phone-proof-prompt";
import { normalizePhoneInput } from "../../login/identifier";
import { rethrowNavigation } from "../../../lib/navigation-signal";

/**
 * Account edit form (PROF-4) — a payer changes their OWN org name + contact phone.
 *
 * Calls {@link updateAccountAction} (→ payer-authed `PATCH /payer/me`); it never sees a
 * secret or a session token (the seam carries the JWT server-side from the httpOnly cookie).
 *
 * PHONE "CHANGE" FLOW: `GET /payer/me` returns ONLY the masked last-4 — the full number is
 * never sent to the client (invariant #2). So this form CANNOT pre-fill the phone. Instead it
 * SHOWS the current masked value read-only ("Current: •••• 1234" / "Not set") and offers a
 * SEPARATE, blank input for a NEW number. Blank = no phone change; a non-empty value is cleaned
 * with the sign-in door's number cleaner (`normalizePhoneInput`, #3178 P-70: `98765 43210` and
 * `+91 98765 43210` alike) and sent as the new E.164 `phone`.
 *
 * EMAIL is the login identity — READ-ONLY, so it is NOT here: there is no email input, and the
 * page's "Signed in as" panel shows it (mono) with the support-address helper, beside the
 * read-only role/status. The form holds ONLY what can be edited, so Save follows the fields
 * directly (F22 — a read-only block between the fields and Save put it at y=1,046 on an 800px
 * screen).
 *
 * NO-ORACLE / PRIVACY: the body is built from CHANGED fields only (Save is disabled while
 * pristine, so an empty body is never sent); any failure shows ONE neutral Toast — no
 * field-level oracle. Values are never placed in the URL / storage / analytics, never logged.
 *
 * UI-1: the form is the shared `form` spine (form__section / form__legend / form-actions /
 * form-status) and no longer carries its own card surface — the PAGE wraps it in a `panel`,
 * so /account and /profile stay one visual system. The current phone is a read-only `kv` row
 * beside the field that changes it.
 */

export interface AccountFormProps {
  /** The payer's current org name (pre-fills the editable org field). */
  orgName: string;
  /** Last 4 of the current phone, or null if none on file. */
  phoneLast4: string | null;
  /**
   * `GET /payer/me/phone-proof` (#2754): absent/null on a 404 (the switch is off) — the form then
   * looks exactly as it does today. `{ proven }` renders the confirm/confirmed affordance.
   */
  phoneProof?: { proven: boolean } | null;
}

interface FieldErrors {
  orgName?: string;
  phone?: string;
}

/** Grapheme/code-point length parity with the backend org-name rule (2..120). */
function orgNameValid(value: string): boolean {
  const len = [...value.trim()].length;
  return len >= 2 && len <= 120;
}

export function AccountForm({ orgName, phoneLast4, phoneProof }: AccountFormProps) {
  const router = useRouter();
  // useState order (mirrored by account-form.test.tsx): orgValue, phoneValue, fieldErrors,
  // error. A save is confirmed by the portal's one success toast (#2583), not by form state.
  const [orgValue, setOrgValue] = useState(orgName);
  const [phoneValue, setPhoneValue] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  // What the user actually changed. Org is dirty when its trimmed value differs from the
  // current; phone is dirty when a NON-EMPTY new value was typed (blank = no change).
  const orgChanged = orgValue.trim() !== orgName.trim();
  const phoneChanged = phoneValue.trim() !== "";
  const isDirty = orgChanged || phoneChanged;

  function validate(): FieldErrors {
    const errs: FieldErrors = {};
    // Org is only validated when it changed (an unchanged, valid current value passes through).
    if (orgChanged && !orgNameValid(orgValue)) errs.orgName = ORG_NAME_ERROR;
    // Phone is only validated when a new value was entered (blank = no change, no error).
    if (phoneChanged && !normalizePhoneInput(phoneValue)) errs.phone = PHONE_ERROR;
    return errs;
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    // Pristine guard (the button is also disabled): never send an empty body.
    if (!isDirty) return;

    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) {
      // A11y: move focus to the first invalid field.
      const firstInvalid = errs.orgName ? "account-org" : "account-phone";
      document.getElementById(firstInvalid)?.focus();
      return;
    }

    // Build the PATCH body from CHANGED fields only — never payer_id/email/role/status.
    const payload: { orgName?: string; phone?: string } = {};
    if (orgChanged) payload.orgName = orgValue.trim();
    if (phoneChanged) payload.phone = normalizePhoneInput(phoneValue) ?? phoneValue.trim();

    startTransition(async () => {
      let res: Awaited<ReturnType<typeof updateAccountAction>>;
      try {
        res = await updateAccountAction(payload);
      } catch (err) {
        rethrowNavigation(err);
        // A rejected Server Action promise (offline / deploy mid-session) is a failed save like any
        // other — not a throw to the error boundary that loses what was typed.
        res = { ok: false, error: ACCOUNT_SAVE_ERROR };
      }
      if (res.ok) {
        toast.show({ tone: "success", message: SAVED_CONFIRMATION });
        // Clear the one-shot new-phone input so it reflects "no pending change" post-save.
        setPhoneValue("");
        // Re-render the shell account-menu + /account with the new values (server-held).
        router.refresh();
      } else {
        setError(res.error);
      }
    });
  }

  const currentPhone = phoneLast4 ? `•••• ${phoneLast4}` : "Not set";
  const saveDisabled = pending || !isDirty;

  return (
    <form className="form account-form" onSubmit={onSubmit}>
      <div className="form__section">
        <p className="form__legend">Organisation</p>
        <Input
          id="account-org"
          label="Organisation name"
          value={orgValue}
          error={fieldErrors.orgName}
          aria-invalid={fieldErrors.orgName ? true : undefined}
          autoComplete="organization"
          onChange={(e) => {
            setOrgValue(e.target.value);
            if (fieldErrors.orgName) setFieldErrors((p) => ({ ...p, orgName: undefined }));
          }}
        />
      </div>

      <div className="form__section">
        <p className="form__legend">Contact phone</p>
        {/* The full number is never sent to the client — only the last 4. So the current
            value is a READ-ONLY kv row and the input below is a separate, blank NEW value. */}
        <dl className="kv">
          <dt className="kv__k">Current phone</dt>
          <dd className="kv__v bb-mono">{currentPhone}</dd>
        </dl>
        <Input
          id="account-phone"
          label="New phone"
          optional
          type="tel"
          inputMode="tel"
          placeholder="98765 43210"
          value={phoneValue}
          error={fieldErrors.phone}
          aria-invalid={fieldErrors.phone ? true : undefined}
          autoComplete="tel"
          hint="Leave blank to keep your current number. Enter a full number to change it."
          onChange={(e) => {
            setPhoneValue(e.target.value);
            if (fieldErrors.phone) setFieldErrors((p) => ({ ...p, phone: undefined }));
          }}
        />
        {phoneProof ? (
          <PhoneProofPrompt
            key={`${phoneLast4 ?? "none"}-${phoneProof.proven}`}
            proven={phoneProof.proven}
            phoneLast4={phoneLast4}
          />
        ) : null}
      </div>

      <div className="form-actions">
        <Button type="submit" iconLeft="floppy-disk" disabled={saveDisabled} loading={pending}>
          {pending ? "Saving…" : "Save changes"}
        </Button>
      </div>

      <div aria-live="polite" className="form-status">
        {error ? (
          <Toast tone="danger" title="Couldn’t save">
            {ACCOUNT_SAVE_ERROR}
          </Toast>
        ) : null}
      </div>
    </form>
  );
}
