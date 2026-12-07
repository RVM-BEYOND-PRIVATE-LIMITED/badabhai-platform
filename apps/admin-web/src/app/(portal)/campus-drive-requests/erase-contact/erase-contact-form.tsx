"use client";

import { useState } from "react";
import { uuidSchema } from "@badabhai/validators";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { eraseContactAction } from "./actions";

/**
 * #3156 — the id-entry form for erasing one campus-drive request's contact person.
 *
 * There is no admin route that lists or searches drive requests, so v1 takes the id the admin
 * already has (from Campus's drive record or from the company). The screen never shows the
 * contact's details: the route returns ids only.
 *
 * Two steps, because the erasure cannot be undone: fill in the id and the reason, review, then
 * erase. A 400 refusal keeps every typed value so the admin can correct the reason rather than
 * start over.
 */
export function EraseContactForm() {
  const [requestId, setRequestId] = useState("");
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<{ changed: boolean; requestId: string } | null>(null);

  const trimmedId = requestId.trim();
  const trimmedReason = reason.trim();
  const idValid = uuidSchema.safeParse(trimmedId).success;
  const reasonValid = trimmedReason.length >= 15 && trimmedReason.length <= 500;

  function review(event: React.FormEvent) {
    event.preventDefault();
    setFailure(null);
    if (!idValid) {
      setFailure("That is not a drive-request id. Paste the full uuid.");
      return;
    }
    if (!reasonValid) {
      setFailure("The reason must be 15–500 characters.");
      return;
    }
    setStep("confirm");
  }

  async function erase() {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const result = await eraseContactAction(trimmedId, trimmedReason);
    setBusy(false);

    if (result.ok) {
      setDone({ changed: result.changed, requestId: result.requestId });
      setStep("form");
      setRequestId("");
      setReason("");
      return;
    }

    // Keep what the admin typed, whichever step the refusal came from.
    setFailure(result.message);
    setStep("form");
  }

  if (done) {
    return (
      <div className="state" role="status">
        <h2 className="state__title">
          {done.changed ? "Contact erased" : "Already erased; nothing changed"}
        </h2>
        <p className="state__body">
          {done.changed
            ? "The contact's name and phone were removed from the request. Campus reads the contact as empty on its next pull and drops its copy. The request itself still stands."
            : "This request's contact had already been erased. Nothing was written, and repeating this is safe."}
          <br />
          <span className="mono">{done.requestId}</span>
        </p>
        <div className="state__actions">
          <button className="btn btn--ghost" type="button" onClick={() => setDone(null)}>
            <Icon name={ACTION_ICON.add} />
            Erase another
          </button>
        </div>
      </div>
    );
  }

  if (step === "confirm") {
    return (
      <div className="panel-section">
        <div className="alert alert--warning">
          <Icon name="warning" className="alert__icon" />
          <div className="alert__text">
            <p className="alert__body">
              This cannot be undone. The contact&apos;s name and phone are removed from the
              request; the request itself stays.
            </p>
          </div>
        </div>

        <dl className="detail-list">
          <div>
            <dt>Drive request id</dt>
            <dd className="mono">{trimmedId}</dd>
          </div>
          <div>
            <dt>Reason</dt>
            <dd>{trimmedReason}</dd>
          </div>
        </dl>

        {failure ? (
          <p className="field__hint" role="status">
            {failure}
          </p>
        ) : null}

        <div className="state__actions">
          <button
            className="btn btn--ghost"
            type="button"
            onClick={() => {
              setFailure(null);
              setStep("form");
            }}
            disabled={busy}
          >
            <Icon name={ACTION_ICON.back} />
            Back
          </button>
          <button
            className="btn btn--primary"
            type="button"
            onClick={() => void erase()}
            disabled={busy}
          >
            <Icon name={ACTION_ICON.delete} />
            Erase contact
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="panel-section" onSubmit={review}>
      {failure ? (
        <div className="alert alert--warning" role="status">
          <Icon name="warning" className="alert__icon" />
          <div className="alert__text">
            <p className="alert__body">{failure}</p>
          </div>
        </div>
      ) : null}

      <label className="field" htmlFor="drive-request-id">
        <span className="field__label">
          Drive request id<span className="req">*</span>
        </span>
        <input
          id="drive-request-id"
          className="field__input mono"
          value={requestId}
          onChange={(event) => setRequestId(event.target.value)}
          placeholder="e.g. 5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
          spellCheck={false}
          autoComplete="off"
        />
        <span className="field__help">
          The id of the campus-drive request the contact is on. Campus&apos;s drive record or the
          company can give it to you.
        </span>
      </label>

      <label className="field" htmlFor="erase-reason">
        <span className="field__label">
          Reason<span className="req">*</span>
        </span>
        <textarea
          id="erase-reason"
          className="field__input"
          rows={4}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Why the contact's details must be erased (15–500 characters)"
          minLength={15}
          maxLength={500}
        />
        <span className="field__help">
          {trimmedReason.length}/500 characters. 15 is the minimum. No phone, email or other ID
          number, and not the contact&apos;s name — the reason is kept in the audit log, which
          erasure does not reach.
        </span>
      </label>

      <div className="state__actions">
        <button
          className="btn btn--primary"
          type="submit"
          disabled={!trimmedId || !trimmedReason}
        >
          Review
          <Icon name={ACTION_ICON.next} />
        </button>
      </div>
    </form>
  );
}
