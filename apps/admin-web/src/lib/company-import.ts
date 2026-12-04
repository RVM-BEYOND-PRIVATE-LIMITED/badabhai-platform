import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";

/** `GET /admin/company-import/unregistered-payments` (#3121). */
export const unregisteredPaymentSchema = z.object({
  payment_source_id: z.string().nullable(),
  plan_code: z.string().nullable(),
  paise: z.number().nullable(),
  captured_at: z.string().nullable(),
  batch_id: z.string(),
  batch_is_test: z.boolean(),
  listed_at: z.string(),
});
export type UnregisteredPayment = z.infer<typeof unregisteredPaymentSchema>;

const listSchema = z.object({
  payments: z.array(unregisteredPaymentSchema),
  total_paise: z.number(),
});
export type UnregisteredPayments = z.infer<typeof listSchema>;

export async function getUnregisteredPayments(): Promise<UnregisteredPayments> {
  return adminFetch("/admin/company-import/unregistered-payments", { schema: listSchema });
}
