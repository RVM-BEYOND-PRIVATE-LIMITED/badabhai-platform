import { z } from "zod";
import { expectedPriceInrSchema } from "../pricing/charge-price";

/**
 * POST /payer/unlocks body — request a routed-contact unlock for a candidate.
 *
 * XB-A (ADR-0019 external-disclosure addendum): the payer is the AUTHENTICATED session
 * payer (`req.payer.id`), so this body deliberately has NO `payer_id`. A payer can never
 * act under another payer's id because there is nowhere to supply one — the identity
 * comes only from the verified session, never the request body.
 */
export const PayerRequestUnlockSchema = z.object({
  worker_id: z.string().uuid(),
  // Optional per-profile job context (nullable), mirroring the ops unlock DTO.
  job_id: z.string().uuid().nullable().default(null),
});
export type PayerRequestUnlockDto = z.infer<typeof PayerRequestUnlockSchema>;

/** #2750 item 3 — the most workers one quote prices: a page of search results or applicants. */
export const CONTACT_QUOTE_MAX_WORKERS = 50;

/**
 * POST /payer/unlocks/quotes body — the workers on the page. No payer id (the session's tenant is
 * priced); duplicates are refused so a quote is one row per worker.
 */
export const PayerContactQuotesSchema = z
  .object({
    worker_ids: z
      .array(z.string().uuid())
      .min(1)
      .max(CONTACT_QUOTE_MAX_WORKERS)
      .refine((ids) => new Set(ids).size === ids.length, "worker_ids must not repeat"),
  })
  .strict();
export type PayerContactQuotesDto = z.infer<typeof PayerContactQuotesSchema>;

/**
 * POST /payer/credits body — buy a credit pack. Same XB-A discipline as above: the
 * payer is the AUTHENTICATED session payer (`req.payer.id`), so this body carries NO
 * `payer_id`. Only the opaque pack CODE is supplied; the pack (price + credits) is
 * resolved from config by the service — amounts are never client-supplied.
 */
export const PayerBuyPackSchema = z.object({
  pack_code: z.string().min(1).max(64),
  /** #2085 — the ₹ the payer confirmed; refused with 409 `price_mismatch` if it is not the charge. */
  expected_price_inr: expectedPriceInrSchema.optional(),
});
export type PayerBuyPackDto = z.infer<typeof PayerBuyPackSchema>;

/**
 * GET /payer/credits/ledger query — bounded page size for the (session) payer's own ledger.
 * Mirrors the feed pagination convention (1..50, default 20). No `payer_id` here or anywhere —
 * the payer is the AUTHENTICATED session payer (XB-A), never a query/body value.
 */
export const PayerLedgerQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type PayerLedgerQueryDto = z.infer<typeof PayerLedgerQuerySchema>;

/**
 * #3170 — the `:orderId` of `GET /payer/credits/orders/:orderId`: the Razorpay order id the
 * website got from `POST /payer/credits/order`. Bounded exactly like `razorpay_order_id` on
 * `/credits/verify`; it is an opaque provider id, matched only against the caller's own orders.
 */
export const PayerCreditOrderIdSchema = z.string().min(1).max(128);
