import type { ServerConfig } from "@badabhai/config";
import { sellerGstRateBps } from "@badabhai/pricing";

/**
 * #3223 — whether BadaBhai, the seller, charges GST (`SELLER_GST_MODE`, owner ruling 2026-12-14).
 * THE ONLY reader of the setting: every price line, the checkout's document gate and the
 * purchase email ask here.
 *
 *  - `registered` (the default): 18% GST on every price; each payment gets a GST tax invoice.
 *  - `unregistered`: the list price with nothing added (Starter ₹999); each payment gets a payment
 *    receipt (`RC/<FY>/0001`) instead.
 *
 * The config is PARTIAL so a caller holding a narrower config still type-checks; an absent value
 * reads as `registered`, which is also what the parsed server config defaults to. So nothing ever
 * stops charging GST by accident.
 *
 * The rate is decided when an ORDER is created and stamped on it (`payment_orders.gst_rate_bps`).
 * Which document a paid order gets is read from that stamp ({@link isReceiptOrder}), never from the
 * setting at settle time, so an order paid just before the setting changes still gets the right
 * document.
 */
export type SellerGstConfig = Partial<Pick<ServerConfig, "SELLER_GST_MODE">>;

/** True while BadaBhai is not GST-registered: prices carry no GST and payments get receipts. */
export function isSellerUnregistered(config: SellerGstConfig): boolean {
  return config.SELLER_GST_MODE === "unregistered";
}

/** The GST rate (basis points) a new price line is charged at: 1800, or 0 while unregistered. */
export function chargeGstRateBps(config: SellerGstConfig): number {
  return sellerGstRateBps(isSellerUnregistered(config) ? "unregistered" : "registered");
}

/**
 * A paid order charged at 0% GST gets a payment receipt, not a GST invoice. An order with no
 * stamped rate (from before the paise columns) is not a receipt order: it stays on the invoice
 * path, which reports `price_line_missing`.
 */
export function isReceiptOrder(order: { readonly gstRateBps: number | null }): boolean {
  return order.gstRateBps === 0;
}
