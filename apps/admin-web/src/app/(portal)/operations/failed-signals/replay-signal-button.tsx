"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { Dialog } from "../../../../components/dialog";
import { useToast } from "../../../../components/toast";
import { replaySignalAction } from "./actions";

const MIN_REASON = 15;
const MAX_REASON = 500;

/**
 * #3155 — send one dead signal to RVM again.
 *
 * Shown only for a row whose `replayable` is true AND a session that holds
 * `replay_outbound_signals`; the server re-checks both on the write. The dialog asks for a
 * reason (15–500 characters, no hard identifier) and then reports every documented answer as a
 * toast, so the message survives the row leaving the Dead list on the refresh that follows.
 *
 * On success, a repeat (`already_replayed`), a newer signal (`signal_superseded`), a row that is
 * no longer dead, and a 404 all refresh the list: each means the row on screen is out of date.
 * A refused reason keeps the dialog and the typed text so the admin can fix it.
 */
export function ReplaySignalButton({ signalId }: { signalId: string }) {
  const router = useRouter();
  const { show } = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const trimmed = reason.trim();
  const valid = trimmed.length >= MIN_REASON && trimmed.length <= MAX_REASON;

  function close() {
    if (busy) return;
    setOpen(false);
    setFailure(null);
  }

  async function submit() {
    if (!valid || busy) return;
    setBusy(true);
    setFailure(null);
    const result = await replaySignalAction(signalId, trimmed);
    setBusy(false);

    if (result.ok) {
      show({
        tone: "success",
        message:
          result.outcome === "replayed"
            ? "Queued to send again."
            : "This was already sent again.",
      });
      setOpen(false);
      setReason("");
      router.refresh();
      return;
    }

    // A refused reason (or an unknown refusal) stays on screen: the admin still has something
    // to fix, and the text they typed must not be thrown away.
    if (result.code === "reason" || result.code === "error") {
      setFailure(result.message);
      return;
    }

    show({ tone: "danger", message: result.message });
    setOpen(false);
    setReason("");
    router.refresh();
  }

  return (
    <>
      <button className="btn btn--ghost btn--sm" type="button" onClick={() => setOpen(true)}>
        <Icon name={ACTION_ICON.retry} />
        Send again
      </button>
      <Dialog
        open={open}
        onClose={close}
        title="Send this signal to RVM again"
        description="It goes back on the sender's work list and is sent on its next check. A newer signal for the same mark must not exist."
        footer={
          <>
            <button className="btn btn--ghost" type="button" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn btn--primary"
              type="button"
              onClick={() => void submit()}
              disabled={busy || !valid}
            >
              <Icon name={ACTION_ICON.retry} />
              Send again
            </button>
          </>
        }
      >
        <label className="field" htmlFor={`replay-reason-${signalId}`}>
          <span className="field__label">
            Reason<span className="req">*</span>
          </span>
          <textarea
            id={`replay-reason-${signalId}`}
            className="field__input"
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Why this should be sent again (15–500 characters)"
            minLength={MIN_REASON}
            maxLength={MAX_REASON}
          />
        </label>
        <p className="field__help">
          {trimmed.length}/{MAX_REASON} characters. No phone, email or other ID number — the reason
          is kept in the audit log.
        </p>
        {failure ? (
          <p className="field__hint" role="status">
            {failure}
          </p>
        ) : null}
      </Dialog>
    </>
  );
}
