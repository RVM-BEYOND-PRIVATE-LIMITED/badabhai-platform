/**
 * What a company is told about a Razorpay payment, from the tap to the credits (Play launch PL-K20).
 * One catalogue for every place that opens checkout on the website — Credits, the paid posting's
 * Starter pack and Managed Hiring — so they never say different things about the same money.
 *
 * THE RULE (P-05, P-06, P-18): closing the window, a failed try or an unconfirmed callback is never
 * final. A UPI approval can reach Razorpay after the window has closed, so the page first says it
 * is checking, asks the API where the order stands, and only then says what happened. Nothing here
 * says "you haven't been charged", and nothing promises credits that are held for a person.
 */

/** The checkout script did not load (offline, blocked): no order was paid, nothing to check. */
export const CHECKOUT_NO_WINDOW =
  "The payment window didn't open. Check your connection and try again.";

/** While the order is being checked (after a close, a failed try or an unconfirmed payment). */
export const CHECKOUT_CHECKING =
  "Checking your payment with Razorpay… This updates by itself; you can stay on this page.";

/** The window closed after a failed try: still checked, as a retry in the window may have paid. */
export const CHECKOUT_FAILED_CHECKING =
  "That payment didn't go through. Checking with Razorpay in case a retry went through…";

/** The order was paid and the credits are in (the toast carries the figures). */
export const CHECKOUT_PAID_LEAD = "Payment successful. ";

/** Paid, but held for a person before the credits are added (an amount that did not match). */
export const CHECKOUT_HELD =
  "We received your payment and our team is checking it before the credits are added. You don't need to pay again.";

/** No payment reached the order in the checking time, after the window was closed. */
export const CHECKOUT_NOT_FINISHED =
  "The payment wasn't finished, and nothing has reached us for it yet. If you approved it in your UPI app, the credits are added as soon as it reaches us — don't pay again. Otherwise, you can buy again.";

/** A success callback the server has not confirmed within the checking time. */
export const CHECKOUT_NOT_CONFIRMED =
  "Razorpay hasn't confirmed this payment yet. The credits are added as soon as it does — don't pay again.";

/** The Starter pack (credits bought while posting a job; the form then leaves): where it shows. */
export const CHECKOUT_SEE_CREDITS =
  "We're checking the payment with Razorpay. The credits show on your Credits page as soon as it reaches us — don't pay again.";

/** Managed Hiring: the order's status on the job page is where the outcome shows. */
export const CHECKOUT_JOB_CHECKING =
  "We're checking the payment with Razorpay. The status above updates as soon as it reaches us — don't pay again.";

/** Where a settled-but-unclear payment sends the company (rendered beside a mailto link). */
export const CHECKOUT_SUPPORT_LEAD = "Questions about a payment? Write to";
