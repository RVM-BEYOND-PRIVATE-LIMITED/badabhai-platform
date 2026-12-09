"use server";

import { z } from "zod";
import { isAdminRequestError } from "../lib/admin-http";
import { describeAdminActionError } from "../lib/describe-admin-error";
import { settlePaymentOrder, type SettleView } from "../lib/payment-settle";
import { RAZORPAY_PAYMENT_ID, settleRefusalCopy } from "../lib/payment-settle-view";

export type SettleActionResult = { ok: true; settle: SettleView } | { ok: false; error: string };

const reasonSchema = z.string().trim().min(15).max(500);

/** Play launch PL-K21 (P-44): settle one real order on a named Razorpay payment. */
export async function settleOrderAction(
  paymentOrderId: string,
  input: { paymentId: string; reasonText: string },
): Promise<SettleActionResult> {
  const paymentId = input.paymentId.trim();
  if (!RAZORPAY_PAYMENT_ID.test(paymentId)) {
    return {
      ok: false,
      error: "Enter the Razorpay payment id: pay_ followed by letters and digits.",
    };
  }
  if (!reasonSchema.safeParse(input.reasonText).success) {
    return { ok: false, error: "Reason must be 15–500 characters." };
  }
  try {
    return {
      ok: true,
      settle: await settlePaymentOrder(paymentOrderId, {
        paymentId,
        reasonText: input.reasonText.trim(),
      }),
    };
  } catch (err) {
    const known = isAdminRequestError(err) ? settleRefusalCopy(err.body) : null;
    return { ok: false, error: known ?? describeAdminActionError(err) };
  }
}
