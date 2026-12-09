import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";

/**
 * Play launch PL-K21 (P-44) — settle a real order whose payment never reached it (#3171).
 *
 * Mirrors `apps/api/src/admin/payment-settle/*` and `apps/api/src/unlocks/admin-settle.ts`. Needs
 * `refund_payments` (super_admin), the same capability as refunds. Razorpay's own record of the
 * named payment decides; the copy for every outcome and refusal is in `payment-settle-view.ts`.
 */

export const SETTLE_OUTCOMES = ["settled", "already_paid", "duplicate_payment"] as const;

export const settleViewSchema = z.object({
  payment_order_id: z.string(),
  payer_id: z.string(),
  outcome: z.enum(SETTLE_OUTCOMES),
  order_status: z.string(),
  payment_id: z.string(),
  paid_by_payment_id: z.string().nullable(),
  credits_granted: z.number(),
  released_hold: z.boolean(),
});
export type SettleView = z.infer<typeof settleViewSchema>;

export function settlePaymentOrder(
  paymentOrderId: string,
  input: { paymentId: string; reasonText: string },
) {
  return adminFetch(`/admin/payment-orders/${encodeURIComponent(paymentOrderId)}/settle`, {
    method: "POST",
    body: { payment_id: input.paymentId, reason_text: input.reasonText },
    schema: settleViewSchema,
  });
}
