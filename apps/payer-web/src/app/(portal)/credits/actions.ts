"use server";

import { z } from "zod";
import { requirePayer } from "../../../lib/auth";
import {
  createCreditOrder,
  getCreditOrderStatus,
  getCredits,
  PurchaseConflictError,
  PurchaseForbiddenError,
  topUp,
  verifyCreditPayment,
} from "../../../lib/payer-api";
import { PayerConflictError, PriceMismatchError, isPayerStatus } from "../../../lib/payer-errors";
import { SUPPORT_EMAIL } from "../../../lib/support";
import {
  PRICE_UNREADABLE_MESSAGE,
  readExpectedPrice,
  type PriceChangedResult,
} from "../../../lib/price-confirmation";
import { rethrowNavigation } from "../../../lib/navigation-signal";

/**
 * The ONE line for a 403 from the API on a purchase (`PurchaseForbiddenError`). Neutral on purpose:
 * no role name and no deny cause (no-oracle), and no "retry" — a retry is the same 403.
 */
const PURCHASE_NOT_AVAILABLE = "Buying credits isn't available for this account.";

/**
 * The honest confirm-failure line: money may have moved and Razorpay's confirmation settles it.
 * Play launch PL-K20 (P-18, P-45): no "credited automatically" promise — a payment held for a
 * person is not — and the Credits page goes on to check the order itself.
 */
const PAYMENT_UNCONFIRMED =
  "We couldn't confirm that payment yet. If money left your account, the credits are added as soon as Razorpay confirms it — don't pay again.";

/**
 * MOCK credit top-up Server Action (XT5 / E-R2 — MOCK ledger only).
 *
 * NO real payments: there is no Razorpay code, no card field, no client-supplied
 * amount. The pack is resolved from CONFIG by code SERVER-SIDE (server-side amount,
 * XT5); the grant is bound to the server-held payer (XB-A). If a real-payment path
 * is ever required, that is a HARD human gate (ADR-0019 Decision D / §7) — STOP.
 *
 * WHO MAY BUY (owner ruling 2026-10-07): ANY signed-in payer member, Owner or Recruiter — the
 * SAME gate the Credits page makes (`page.tsx` → `requirePayer()`) and the nav advertises (Credits
 * is in every member's rail). Each action RE-ASSERTS that gate itself (#463 / TD79), because a
 * page gate is not an action gate. The org-role gate (`requireOwner`) guards Team only now.
 */
export type TopUpActionResult =
  | { ok: true; balance: number; creditsAdded: number }
  // A 409 DUPLICATE-IN-FLIGHT (#1185, correcting #1046's inverted reading): the backend's 409
  // fires ONLY while the FIRST attempt's in-flight sentinel still stands — i.e. that attempt has
  // NOT committed and MAY STILL THROW. So a 409 is "still processing, outcome UNKNOWN", NOT a
  // completed purchase. This is a NON-terminal result: `balance` (when present) is the CURRENT
  // figure, re-read for display only — never a final/confirmed balance, never a granted delta.
  | { ok: false; pending: true; balance?: number }
  // A 409 `price_mismatch` (#2085): the confirmed price is not the price now — nothing bought.
  | PriceChangedResult
  | { ok: false; error: string };

const packCodeSchema = z.string().min(1).max(64);

/**
 * The per-purchase idempotency key (#1046) — a client-minted `crypto.randomUUID()`. Validated at
 * this boundary (invariant #7): a well-formed UUID is threaded to the seam; anything else is
 * DROPPED (the call degrades to the pre-fix no-key behaviour) rather than forwarding a junk
 * header. PII-free by construction; it carries no payer id (XB-A — the session is the identity).
 */
const idempotencyKeySchema = z.string().uuid();
function safeIdempotencyKey(key: string | undefined): string | undefined {
  return key && idempotencyKeySchema.safeParse(key).success ? key : undefined;
}

export async function topUpAction(input: {
  packCode: string;
  idempotencyKey?: string;
  /** The ₹ the payer confirmed in the dialog (#2085) — sent as `expected_price_inr`. */
  expectedPriceInr?: number;
}): Promise<TopUpActionResult> {
  // GATE FIRST (#463 — TD79). A Next.js Server Action is an INDEPENDENTLY INVOCABLE POST
  // endpoint, not a child of the page that renders the button: the page's gate protects the
  // RENDER only. Before #463 the action had NO gate at all, so anyone holding a request shape
  // could replay it outside the page's checks.
  //
  // requirePayer() resolves the SERVER-HELD session (unauthenticated ⇒ /login redirect); the
  // grant then binds to THAT payer's id server-side (XB-A). Any org role passes — buying is open
  // to every member (owner ruling 2026-10-07). It runs BEFORE the pack-code check and BEFORE the
  // seam, so a refused caller mutates NOTHING: no grant happened, therefore there is no state
  // change to eventize here (§1 is satisfied by the API — POST /payer/credits emits the
  // credit-grant event server-side for the calls that DO get through; this action never
  // eventizes on its own and must not start).
  await requirePayer();

  if (!packCodeSchema.safeParse(input.packCode).success) {
    return { ok: false, error: "Choose a pack to buy." };
  }
  const confirmed = readExpectedPrice(input.expectedPriceInr);
  if (!confirmed.ok) return { ok: false, error: PRICE_UNREADABLE_MESSAGE };
  try {
    const result = await topUp({
      packCode: input.packCode,
      idempotencyKey: safeIdempotencyKey(input.idempotencyKey),
      expectedPriceInr: confirmed.value,
    });
    if (!result) return { ok: false, error: "That pack is no longer available." };
    return { ok: true, balance: result.balance, creditsAdded: result.creditsAdded };
  } catch (e) {
    rethrowNavigation(e);
    // #2085 — the price changed since the payer confirmed it. Nothing was bought; the panel
    // says so and refreshes the price. Never retried here at the new price.
    if (e instanceof PriceMismatchError) {
      return { ok: false, priceChanged: true, currentPriceInr: e.currentPriceInr };
    }
    // 409 DUPLICATE-IN-FLIGHT (#1185): the backend 409s ONLY while the FIRST attempt's in-flight
    // sentinel still stands — that attempt has NOT committed and may still throw. This is "still
    // processing, outcome UNKNOWN", NOT "already done" (the earlier #1046 branch read this inverted
    // and reported a false terminal success over the PRE-purchase balance). So return a NON-terminal
    // `pending` result: NEVER re-POST (that would be a fresh purchase attempt), and NEVER claim the
    // purchase completed. We MAY re-read the CURRENT balance to SHOW it — presented as
    // current-not-final. `getCredits` is a payer-authed GET (XB-A, session-scoped).
    if (e instanceof PurchaseConflictError) {
      try {
        const { balance } = await getCredits();
        return { ok: false, pending: true, balance };
      } catch (err) {
        rethrowNavigation(err);
        // The re-read itself blipped — still pending, just with no current figure to show.
        return { ok: false, pending: true };
      }
    }
    // A 403 is the API refusing THIS account — terminal, so never phrased as a retry.
    if (e instanceof PurchaseForbiddenError) return { ok: false, error: PURCHASE_NOT_AVAILABLE };
    // Every other failure collapses to ONE retryable line — the caller never learns whether the
    // pack, the org, or the backend was the reason (no-oracle, same posture as the gate).
    return { ok: false, error: "We couldn't complete that purchase right now. Please try again." };
  }
}

/* ── REAL Razorpay checkout (only reachable when PAYMENTS_ENABLE_REAL is on) ──────── */

export type CreateOrderActionResult =
  | {
      ok: true;
      orderId: string;
      /** PUBLIC `rzp_*` key id, supplied by the API on this response. Never a secret. */
      keyId: string;
      /** Paise — what Razorpay Checkout expects. */
      amount: number;
      currency: string;
      packCode: string;
    }
  | PriceChangedResult
  // `freshKey`: the purchase key cannot be used again (the API answered under it for good: a 5xx,
  // or the key was bound to another body); the next tap mints a new one.
  | { ok: false; error: string; freshKey?: boolean };

export type VerifyPaymentActionResult =
  | {
      ok: true;
      balance: number;
      creditsAdded: number;
      /** #2750 item 9: expired credits returned with this pack (already in `balance`). */
      creditsReturned?: number;
    }
  | { ok: false; error: string };

/**
 * Create a REAL Razorpay order for a pack.
 *
 * SAME GATE AS THE MOCK ACTION (#463 / TD79): a Server Action is an independently
 * invocable POST endpoint, so `requirePayer()` runs FIRST — before validation and before
 * the seam. A page gate is not an action gate, and this action starts real money moving.
 *
 * The response deliberately carries no secret: the API returns only the key ID, which
 * Razorpay Checkout requires in the browser and which is public by design.
 */
export async function createOrderAction(input: {
  packCode: string;
  /** The ₹ the payer saw on the pack they chose (#2085) — sent as `expected_price_inr`. */
  expectedPriceInr?: number;
  /**
   * Play launch PL-K20 (P-43): the purchase's key, one per confirmed purchase. A retry under it
   * gets the SAME order back (no second Razorpay order). Dropped if it is not a UUID.
   */
  idempotencyKey?: string;
}): Promise<CreateOrderActionResult> {
  await requirePayer(); // GATE FIRST — authorization precedes validation and the seam.

  if (!packCodeSchema.safeParse(input.packCode).success) {
    return { ok: false, error: "Choose a pack to continue." };
  }
  const confirmed = readExpectedPrice(input.expectedPriceInr);
  if (!confirmed.ok) return { ok: false, error: PRICE_UNREADABLE_MESSAGE };
  try {
    const idempotencyKey = safeIdempotencyKey(input.idempotencyKey);
    const order = await createCreditOrder({
      packCode: input.packCode,
      expectedPriceInr: confirmed.value,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    // null = a 404: an unknown pack OR real payments switched off. The API answers both
    // identically on purpose, so this message must not guess which.
    if (!order) return { ok: false, error: "Checkout is unavailable right now." };
    return {
      ok: true,
      orderId: order.order_id,
      keyId: order.key_id,
      amount: order.amount,
      currency: order.currency,
      packCode: order.pack_code,
    };
  } catch (e) {
    rethrowNavigation(e);
    // #2085 — the price changed: no provider order exists, so no checkout opens at a price
    // the payer did not see.
    if (e instanceof PriceMismatchError) {
      return { ok: false, priceChanged: true, currentPriceInr: e.currentPriceInr };
    }
    // P-43 — the first tap under this key is still preparing its order: wait, keep the key.
    if (e instanceof PayerConflictError && e.reason === "in_flight") {
      return {
        ok: false,
        error: "This checkout is still being prepared. Wait a moment, then tap Buy again.",
      };
    }
    // #2749 part 4 — a real checkout needs saved billing details first.
    if (isPayerStatus(e, 409)) {
      return { ok: false, error: "Add your billing details first, then retry the purchase." };
    }
    // The key was bound to another purchase (`idempotency_key_reused`): a new key next time.
    if (isPayerStatus(e, 422)) {
      return { ok: false, error: "That purchase changed. Please tap Buy again.", freshKey: true };
    }
    if (isPayerStatus(e, 503)) {
      return {
        ok: false,
        error: "Checkout is temporarily unavailable. Please retry shortly.",
        freshKey: true,
      };
    }
    // A 403 created no order, so no money moved — and a retry is the same 403.
    if (e instanceof PurchaseForbiddenError) return { ok: false, error: PURCHASE_NOT_AVAILABLE };
    // Any other failure is replayed under the key for its window: the next tap uses a new one.
    return { ok: false, error: "Couldn't start checkout. Please retry.", freshKey: true };
  }
}

/**
 * Confirm a completed checkout with the server and read back the balance.
 *
 * HONEST OUTCOMES ONLY. If verification does not succeed this returns an error that says
 * the payment could not be confirmed — never a fabricated success. And a `creditsAdded: 0`
 * result is a genuine SUCCESS (the webhook granted first); the balance is authoritative,
 * so the UI keys its message on the balance, not on the delta.
 */
export async function verifyPaymentAction(input: {
  orderId: string;
  paymentId: string;
  signature: string;
}): Promise<VerifyPaymentActionResult> {
  await requirePayer(); // GATE FIRST — same reasoning as above.

  const ids = z.object({
    orderId: z.string().min(1).max(128),
    paymentId: z.string().min(1).max(128),
    signature: z.string().min(1).max(256),
  });
  if (!ids.safeParse(input).success) {
    return { ok: false, error: `We couldn't confirm that payment. Please write to ${SUPPORT_EMAIL}.` };
  }
  try {
    const verified = await verifyCreditPayment(input);
    if (!verified) {
      // The API refuses a forged signature, an unknown order, and another tenant's order
      // with the SAME 404 — so this copy stays generic and points at a human, because the
      // payer may genuinely have been charged and needs a person, not a retry loop.
      return { ok: false, error: PAYMENT_UNCONFIRMED };
    }
    const returned = verified.credits_returned ?? 0;
    return {
      ok: true,
      balance: verified.balance,
      creditsAdded: verified.credits,
      ...(returned > 0 ? { creditsReturned: returned } : {}),
    };
  } catch (e) {
    rethrowNavigation(e);
    // A 403 refused the CONFIRM call, not the checkout: the payer may have been charged, and the
    // webhook still settles. Same honest line as an unverified payment — never "it failed".
    if (e instanceof PurchaseForbiddenError) return { ok: false, error: PAYMENT_UNCONFIRMED };
    // A transport failure here does NOT mean the purchase failed — the webhook is the
    // source of truth and settles independently. The copy says exactly that.
    return {
      ok: false,
      error:
        "Payment received, but we couldn't refresh your balance. It will update shortly — refresh in a moment.",
    };
  }
}

/* ── Where a credit order stands (Play launch PL-K20, P-05/P-17/P-18) ───────── */

export type CreditOrderCheck =
  | { state: "paid"; balance: number; credits: number }
  | { state: "held" }
  | { state: "pending" };

/**
 * Ask the API where one of this company's credit orders stands, for the Credits page's check after
 * the payment window closes, a try fails, or a payment is not confirmed yet.
 *
 * `GET /payer/credits/orders/:orderId` (#3185) answers the order's own status: `paid` (credits in,
 * `balance` includes them), `held` (captured, a person checks it before any credits), and `created`
 * or `failed` — neither final: a failed try leaves the SAME order payable, so both stay `pending`.
 * Without that route (an older API, or real payments off) or on its neutral 404 the balance is the
 * evidence: up by at least the pack's credits since the page read it means paid. Anything
 * unreadable is `pending` — the caller keeps checking, and never turns a failed read into "not
 * paid".
 */
export async function checkCreditOrderAction(input: {
  orderId: string;
  credits: number;
  /** The balance the page showed before the purchase, when it had one. */
  balanceBefore?: number;
}): Promise<CreditOrderCheck> {
  await requirePayer(); // GATE FIRST — same reasoning as the purchase actions.

  const ids = z.object({
    orderId: z.string().min(1).max(128),
    credits: z.number().int().positive(),
    balanceBefore: z.number().int().nonnegative().optional(),
  });
  if (!ids.safeParse(input).success) return { state: "pending" };
  try {
    const status = await getCreditOrderStatus(input.orderId);
    if (status !== null) {
      if (status.status === "paid") {
        const balance = status.balance ?? (await getCredits()).balance;
        return { state: "paid", balance, credits: status.credits ?? input.credits };
      }
      if (status.status === "held") return { state: "held" };
      return { state: "pending" };
    }
    if (input.balanceBefore === undefined) return { state: "pending" };
    const { balance } = await getCredits();
    return balance >= input.balanceBefore + input.credits
      ? { state: "paid", balance, credits: input.credits }
      : { state: "pending" };
  } catch (err) {
    rethrowNavigation(err);
    return { state: "pending" };
  }
}
