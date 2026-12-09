"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { Dialog } from "./dialog";
import { settleOrderAction } from "./payment-settle-actions";
import type { SettleView } from "../lib/payment-settle";
import { RAZORPAY_PAYMENT_ID, settleOutcomeCopy } from "../lib/payment-settle-view";

/**
 * Play launch PL-K21 (P-44) — the super admin's Settle action on a real order that is not paid
 * (#3171): a payment Razorpay captured that never reached us, or an order on hold.
 *
 * The admin names the Razorpay payment (from the alert email, the reconciliation or the Razorpay
 * dashboard) and writes why. The API reads Razorpay's own record of that payment and settles only
 * when it is on this order, captured, and for the order's whole total; every other answer is a
 * plain line and nothing changes.
 */
export function SettleOrderButton({
  paymentOrderId,
  held = false,
}: {
  paymentOrderId: string;
  /** The order is on hold: a capture of a different amount arrived. */
  held?: boolean;
}) {
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [paymentId, setPaymentId] = useState("");
  const [reasonText, setReasonText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SettleView | null>(null);

  function openPanel(): void {
    setOpen(true);
    setPaymentId("");
    setReasonText("");
    setError(null);
    setResult(null);
  }

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await settleOrderAction(paymentOrderId, {
      paymentId: paymentId.trim(),
      reasonText: reasonText.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setResult(res.settle);
    router.refresh();
  }

  const idTrimmed = paymentId.trim();
  const idValid = RAZORPAY_PAYMENT_ID.test(idTrimmed);
  const reasonLength = reasonText.trim().length;
  const reasonValid = reasonLength >= 15 && reasonLength <= 500;
  const canSettle = idValid && reasonValid && !busy && result === null;

  return (
    <>
      <button className="btn btn--ghost btn--sm" type="button" onClick={openPanel}>
        <Icon name={ACTION_ICON.approve} />
        Settle
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Settle this order"
        description="For a payment Razorpay captured that never reached this order. Razorpay's own record is checked first: credits are added only when the order's full amount was captured on that payment."
        footer={
          <>
            <button className="btn btn--ghost" type="button" onClick={() => setOpen(false)}>
              {result ? "Close" : "Cancel"}
            </button>
            {result ? null : (
              <button
                className="btn btn--primary"
                type="button"
                disabled={!canSettle}
                onClick={() => void submit()}
              >
                {busy ? "Checking Razorpay…" : "Check and settle"}
              </button>
            )}
          </>
        }
      >
        {error ? (
          <div className="alert alert--warning">
            <Icon name="warning" className="alert__icon" />
            <div className="alert__text">
              <p className="alert__body">{error}</p>
            </div>
          </div>
        ) : null}

        {result ? (
          <div className="panel-section">
            <p className="panel__sub">{settleOutcomeCopy(result)}</p>
          </div>
        ) : (
          <>
            {held ? (
              <p className="panel__sub">
                This order is on hold because a payment of a different amount arrived. Settle it
                only on a payment Razorpay shows for the full amount; refund the other one in the
                Razorpay dashboard.
              </p>
            ) : null}
            <label className="field" htmlFor={`${ids}-payment`}>
              <span className="field__label">
                Razorpay payment id<span className="req">*</span>
              </span>
              <input
                id={`${ids}-payment`}
                className="field__input mono"
                value={paymentId}
                onChange={(e) => setPaymentId(e.target.value)}
                placeholder="pay_…"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            {idTrimmed !== "" && !idValid ? (
              <p className="field__error">
                A Razorpay payment id is pay_ followed by letters and digits.
              </p>
            ) : null}
            <label className="field" htmlFor={`${ids}-reason`}>
              <span className="field__label">
                Reason<span className="req">*</span>
              </span>
              <textarea
                id={`${ids}-reason`}
                className="field__input"
                rows={3}
                minLength={15}
                maxLength={500}
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
                placeholder="Why this order is being settled (15–500 characters, no phone or email)"
              />
            </label>
          </>
        )}
      </Dialog>
    </>
  );
}
