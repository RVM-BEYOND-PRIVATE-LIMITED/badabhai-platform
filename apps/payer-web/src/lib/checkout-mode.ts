import type { CheckoutMode } from "./contracts";

/**
 * How this company can buy credits (Play launch PL-K20, P-16): the API's own answer on
 * `GET /payer/credits` (`checkout`), from the same gates its purchase routes apply, so a company
 * outside a pilot is never shown Buy buttons that then fail. An older API that sends no answer
 * falls back to this website's setting, as before.
 *
 *  - `real`: Razorpay checkout;
 *  - `free`: the no-money packs (real payments are off);
 *  - `none`: buying is not open for this company — no Buy buttons.
 */
export function checkoutModeFor(
  apiMode: CheckoutMode | undefined,
  websiteReal: boolean,
): CheckoutMode {
  return apiMode ?? (websiteReal ? "real" : "free");
}
