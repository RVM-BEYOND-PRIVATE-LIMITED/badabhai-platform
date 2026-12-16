"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { setWaiverAction } from "./actions";
import { Dialog } from "../../../components/dialog";
import { istDayOf } from "../../../lib/ist-day";
import { waiverEndDateFieldError } from "../../../lib/waiver-end-date";

/**
 * #2750 part C — the company/job "RVM applicants free" switch. Every change asks for a
 * written reason (15–500 characters); clearing asks again. The API stores the staff name
 * and the audit row; this control only sends the state and the reason.
 */
export function WaiverSwitch({
  scope,
  companyId,
  postingId,
  active,
  setBy,
}: {
  scope: "company" | "job";
  companyId: string;
  postingId?: string;
  active: boolean;
  setBy?: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [endsOn, setEndsOn] = useState("");
  // A half-typed date reads as "" and would set an open-ended waiver; the browser flags it.
  const [endsOnIncomplete, setEndsOnIncomplete] = useState(false);
  const endsOnInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A refusal shown inside the dialog: the panel message sits behind its scrim.
  const [dialogError, setDialogError] = useState<string | null>(null);

  /** Empties the form: after a save, and after a 409 flips the switch to "clear". */
  function resetForm() {
    setReason("");
    setEndsOn("");
    setEndsOnIncomplete(false);
  }

  function openDialog() {
    setOpen(true);
    setMessage(null);
    setDialogError(null);
    // The date input remounts empty, so a half-typed flag from last time is stale.
    setEndsOnIncomplete(false);
  }

  function readEndsOn(input: HTMLInputElement) {
    setEndsOn(input.value);
    setEndsOnIncomplete(input.validity.badInput);
  }

  async function submit(next: boolean) {
    if (next && endsOnInput.current?.validity.badInput) {
      setEndsOnIncomplete(true);
      return;
    }
    setBusy(true);
    setMessage(null);
    setDialogError(null);
    const result = await setWaiverAction({
      scope,
      companyId,
      ...(postingId ? { postingId } : {}),
      active: next,
      reasonText: reason.trim(),
      ...(next && endsOn.trim() ? { endsOn: endsOn.trim() } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      if (result.refresh) {
        // The waiver in force is not what this page shows: close, reload, and say why beside
        // the switch, which now offers to clear it. The reason was written to SET it, so it
        // must not carry into the clear.
        setOpen(false);
        resetForm();
        setMessage(result.error);
        router.refresh();
        return;
      }
      setDialogError(result.error);
      return;
    }
    setOpen(false);
    resetForm();
    setMessage(result.message);
    router.refresh();
  }

  const label = scope === "company" ? "RVM applicants free for this company" : "RVM applicants free for this job";
  const endDateProblem = active ? null : waiverEndDateFieldError(endsOn, endsOnIncomplete);

  return (
    <section
      className="panel waiver-switch"
      aria-labelledby={`waiver-${scope}-${postingId ?? companyId}`}
    >
      <div className="panel__head">
        <div className="panel__text">
          <h2 className="panel__title" id={`waiver-${scope}-${postingId ?? companyId}`}>
            {label}
          </h2>
          <p className="panel__sub">
            A placement-team waiver makes an RVM student who applied cost 0 credits to open.
          </p>
        </div>
      </div>
      <div className="panel__body">
        <p className="kv__v">
          <strong>{active ? "On" : "Off"}</strong>
          {active && setBy ? <> · set by {setBy}</> : null}
        </p>
        <div className="state__actions">
          <button
            type="button"
            className="btn btn--ghost"
            onClick={openDialog}
          >
            {active ? "Clear the waiver" : "Set a waiver"}
          </button>
        </div>
        {message ? <p className="field__help" role="status">{message}</p> : null}
      </div>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={active ? "Clear this waiver" : "Set this waiver"}
        description="The reason is stored with your name in the audit trail."
        footer={
          <>
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || reason.trim().length < 15 || endDateProblem !== null}
              onClick={() => void submit(!active)}
            >
              {busy ? "Saving…" : active ? "Clear waiver" : "Set waiver"}
            </button>
          </>
        }
      >
        <label className="field" htmlFor="waiver-reason">
          <span className="field__label">Reason (15–500 characters)</span>
          <textarea
            id="waiver-reason"
            className="field__input"
            rows={4}
            minLength={15}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        {!active ? (
          <label className="field" htmlFor="waiver-ends-on">
            <span className="field__label">Ends on (optional)</span>
            <input
              ref={endsOnInput}
              id="waiver-ends-on"
              className="field__input"
              type="date"
              min={istDayOf()}
              value={endsOn}
              aria-invalid={endDateProblem !== null}
              aria-describedby={
                endDateProblem ? "waiver-ends-on-help waiver-ends-on-error" : "waiver-ends-on-help"
              }
              onChange={(event) => readEndsOn(event.target)}
              onBlur={(event) => readEndsOn(event.target)}
            />
            <span className="field__help" id="waiver-ends-on-help">
              Leave it empty to run until cleared. End dates need the API&rsquo;s end-date switch.
            </span>
            {endDateProblem ? (
              <p className="field__error" id="waiver-ends-on-error" role="status">
                {endDateProblem}
              </p>
            ) : null}
          </label>
        ) : null}
        {dialogError ? (
          <p className="field__error" role="status">
            {dialogError}
          </p>
        ) : null}
      </Dialog>
    </section>
  );
}
