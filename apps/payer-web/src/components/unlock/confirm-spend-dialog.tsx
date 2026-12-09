"use client";

/**
 * Shared CONFIRM-ON-SPEND dialog (DS1.5) — the spend gate for unlocking a contact, extracted from
 * the applicant feed so every payer surface uses ONE confirm UX (C11).
 *
 * Client primitive (wraps the DS Dialog). It owns NO state: the caller supplies `open` +
 * `onCancel` + `onConfirm`, so the once-per-row guard stays in the screen, not here. The copy
 * is MOCK-neutral and FACELESS — it names NO candidate detail and carries no amount language
 * beyond "1 credit" (XT5: the unlock action body is ids-only; this dialog sends nothing). Plain
 * words (#2585): no "routed" or "relay".
 *
 * ONE ACTION, ONE COLOUR (#2585): the confirm is `primary` — Safety Yellow, the same button as the
 * card's "Unlock contact" that opened it, with the same lock-open glyph.
 */
import type { ReactNode } from "react";
import { ACTION_ICON } from "@badabhai/icons";
import { creditsLabel } from "../../lib/unlock-quotes";
import { Button, Dialog } from "../ds";

export interface ConfirmSpendDialogProps {
  /** Controls visibility (e.g. `confirmWorker !== null`). */
  open: boolean;
  /** Cancel / dismiss (Esc, scrim, Cancel button, ✕). */
  onCancel: () => void;
  /** Confirm the spend — the caller runs the (ids-only) unlock exactly once per row. */
  onConfirm: () => void;
  /**
   * #2750 — the quoted cost of THIS open. `null` when the quote could not be read: the dialog then
   * names no price (Play launch PL-K20, P-39 — prices are per worker, never assume 1).
   */
  credits?: number | null;
  /** Heading. @default 'Unlock this contact?' */
  title?: ReactNode;
  /** Body copy. Defaults to the neutral MOCK explainer. */
  children?: ReactNode;
}

export function ConfirmSpendDialog({
  open,
  onCancel,
  onConfirm,
  credits = 1,
  title = "Unlock this contact?",
  children,
}: ConfirmSpendDialogProps) {
  const body =
    children ??
    (credits === null
      ? "This spends credits from your balance at this contact's price. You reach them through BadaBhai — never a phone number. You can open the contact again until your access ends."
      : credits === 0
        ? "This open is free — you already hold this contact. You reach them through BadaBhai — never a phone number."
        : `This spends ${creditsLabel(credits)}. You reach them through BadaBhai — never a phone number. You can open the contact again until your access ends.`);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          {/* The row's Unlock button again — same colour, same lock-open glyph: one action. */}
          <Button variant="primary" iconLeft={ACTION_ICON.unlock} onClick={onConfirm}>
            {credits === null
              ? "Unlock"
              : credits === 0
                ? "Open (free)"
                : `Unlock · ${creditsLabel(credits)}`}
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
