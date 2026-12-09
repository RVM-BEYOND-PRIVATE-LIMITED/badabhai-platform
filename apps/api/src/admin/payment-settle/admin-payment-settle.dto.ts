import { z } from "zod";
import { AdminPayerReasonTextSchema } from "../admin-payer-logins.dto";

/**
 * Play launch PL-K21 (P-44) — `POST /admin/payment-orders/:id/settle`. The admin names the Razorpay
 * payment (`pay_…`, from the alert email, the reconciliation log or the Razorpay dashboard) and
 * writes why (the shared admin reason rule: 15–500 characters, no hard identifiers). Razorpay's own
 * record of that payment decides whether the order settles; the admin's word never does.
 */
export const SettlePaymentOrderSchema = z
  .object({
    payment_id: z
      .string()
      .trim()
      .regex(
        /^pay_[A-Za-z0-9]{6,40}$/,
        "A Razorpay payment id looks like pay_ followed by letters and digits",
      ),
    reason_text: AdminPayerReasonTextSchema,
  })
  .strict();
export type SettlePaymentOrderDto = z.infer<typeof SettlePaymentOrderSchema>;
