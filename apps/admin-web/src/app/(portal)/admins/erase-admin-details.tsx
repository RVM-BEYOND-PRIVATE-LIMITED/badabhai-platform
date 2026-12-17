"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { DetailList } from "../../../components/detail-list";
import { Dialog } from "../../../components/dialog";
import { FieldError } from "../../../components/form-feedback";
import { InlineNotice } from "../../../components/inline-notice";
import type { AdminActionSuccess } from "../../../lib/admin-action-result";
import { shortId } from "../../../lib/format";
import { eraseAdminDetailsAction } from "./actions";
import {
  ERASE_ARM_DELAY_MS,
  ERASE_REASON_MAX,
  ERASE_REASON_RULE,
  ERASE_UNANSWERED,
  eraseReasonFits,
  type EraseAdminDetailsOutcome,
} from "./erase-admin-details-model";

type Step = "closed" | "reason" | "confirm";

/**
 * #3282 — "Erase details" on an admin's row: a DPDP erasure of a Campus-created admin's name and
 * email (#3243). It cannot be undone, so it takes two dialogs: the written reason, then a
 * confirmation that says who it is about. Nothing is sent before the second one, and its button
 * stays off for a moment so a double-click on the first dialog can't press it.
 *
 * The directory does not say which admins came from Campus or are already erased, so every other
 * row offers it and the API's answers decide: a 409 refuses, and `changed: false` says it was
 * already done. The caller hides it on the operator's own row, and the whole page is
 * `manage_admins` (super_admin).
 */
export function EraseAdminDetails({
  adminId,
  subject,
  name,
  onErased,
  onStale,
}: {
  adminId: string;
  /** How the row names itself to assistive tech, e.g. "admin aaaa…0001". */
  subject: string;
  /** The name the directory shows on the row, or null when it shows none. */
  name: string | null;
  onErased: (outcome: AdminActionSuccess) => void;
  /** Closed after a failure: the row may no longer be what the directory holds. */
  onStale: () => void;
}) {
  const [step, setStep] = useState<Step>("closed");
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ message: string; final: boolean } | null>(null);
  const [armed, setArmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const target = `${name ?? "No name shown"} (${shortId(adminId)})`;

  useEffect(() => {
    if (step !== "confirm") return;
    const timer = setTimeout(() => setArmed(true), ERASE_ARM_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setArmed(false);
    };
  }, [step]);

  // A final refusal takes the Erase button away, and focus with it. Back (or Close) is always
  // there, is safe to press, and reads the refusal out.
  useEffect(() => {
    if (failure && !pending) backRef.current?.focus();
  }, [failure, pending]);

  function close() {
    if (pending) return;
    if (failure) onStale();
    setStep("closed");
    setReason("");
    setReasonError(null);
    setFailure(null);
  }

  function review(event: React.FormEvent) {
    event.preventDefault();
    if (!eraseReasonFits(reason)) {
      setReasonError(ERASE_REASON_RULE);
      reasonRef.current?.focus();
      return;
    }
    setReasonError(null);
    setFailure(null);
    setStep("confirm");
  }

  function erase() {
    if (pending || !armed || step !== "confirm") return;
    setFailure(null);
    startTransition(async () => {
      const outcome = await eraseAdminDetailsAction(adminId, reason).catch(
        (): EraseAdminDetailsOutcome => ({ ok: false, kind: "retry", error: ERASE_UNANSWERED }),
      );
      if (outcome.ok) {
        setStep("closed");
        setReason("");
        onErased(outcome);
      } else if (outcome.kind === "reason") {
        // Back to the reason, with what was typed, so it can be corrected.
        setReasonError(outcome.error);
        setStep("reason");
      } else {
        setFailure({ message: outcome.error, final: outcome.kind === "final" });
      }
    });
  }

  return (
    <>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => setStep("reason")}>
        <Icon name={ACTION_ICON.delete} />
        <span>Erase details</span>
        <span className="sr-only"> {subject}</span>
      </button>

      <Dialog
        open={step === "reason"}
        onClose={close}
        title="Erase this admin's details"
        description={
          <>
            <strong>{target}</strong>. For a DPDP erasure request from an admin created by a Campus
            sign-in. The reason is kept in the audit log.
          </>
        }
        initialFocusRef={reasonRef}
        footer={
          <>
            <button type="button" className="btn btn--ghost" onClick={close}>
              <span>Cancel</span>
            </button>
            <button type="submit" form={`${id}-form`} className="btn btn--primary">
              <span>Continue</span>
            </button>
          </>
        }
      >
        <form className="form" id={`${id}-form`} onSubmit={review} noValidate>
          <label className="field" htmlFor={`${id}-reason`}>
            <span className="field__label">
              Reason<span className="req">*</span>
            </span>
            <textarea
              id={`${id}-reason`}
              ref={reasonRef}
              className="field__input"
              rows={4}
              required
              maxLength={ERASE_REASON_MAX}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonError(null);
              }}
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={
                reasonError ? `${id}-reason-hint ${id}-reason-error` : `${id}-reason-hint`
              }
            />
            <FieldError id={`${id}-reason-error`}>{reasonError}</FieldError>
            <span className="field__help" id={`${id}-reason-hint`}>
              Don&rsquo;t type the person&rsquo;s name, email or phone. ID, ticket and other long
              numbers are refused too, and so is a date with a time. {reason.trim().length} of
              15–500 characters.
            </span>
          </label>
        </form>
      </Dialog>

      <Dialog
        open={step === "confirm"}
        onClose={close}
        title="Erase these details for good?"
        description={
          <>
            This permanently erases this admin&rsquo;s name and email and suspends them. It cannot
            be undone. Continue?
            {/* The list below shows who; a screen reader hears only this on opening. */}
            <span className="sr-only"> Admin: {target}.</span>
          </>
        }
        initialFocusRef={backRef}
        footer={
          <>
            <button
              ref={backRef}
              type="button"
              className="btn btn--ghost"
              disabled={pending}
              aria-describedby={failure ? `${id}-failure` : undefined}
              onClick={failure?.final ? close : () => setStep("reason")}
            >
              <span>{failure?.final ? "Close" : "Back"}</span>
            </button>
            {/* A final refusal can't succeed on a retry, so the button goes with it. */}
            {failure?.final ? null : (
              <button
                type="button"
                className="btn btn--danger"
                disabled={pending || !armed}
                onClick={erase}
              >
                <Icon name={ACTION_ICON.delete} />
                <span>{pending ? "Erasing…" : "Erase details"}</span>
              </button>
            )}
          </>
        }
      >
        <DetailList
          items={[
            { label: "Name", value: name ?? "No name shown" },
            { label: "Admin id", value: <span className="mono">{adminId}</span> },
            { label: "Reason", value: reason.trim() },
          ]}
        />
        {failure ? <InlineNotice id={`${id}-failure`}>{failure.message}</InlineNotice> : null}
      </Dialog>
    </>
  );
}
