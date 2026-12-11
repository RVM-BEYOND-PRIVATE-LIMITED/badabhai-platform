"use client";

import { useEffect, useState } from "react";
import { InlineNotice } from "../../../components/ds";
import {
  CHECKOUT_CHECKING,
  CHECKOUT_FAILED_CHECKING,
  CHECKOUT_HELD,
  CHECKOUT_NOT_CONFIRMED,
  CHECKOUT_NOT_FINISHED,
} from "../../../lib/checkout-messages";
import { checkCreditOrderAction, type CreditOrderCheck } from "./actions";
import { rethrowNavigation } from "../../../lib/navigation-signal";

/**
 * After the payment window: where a credit order stands (Play launch PL-K20, P-05/P-06/P-17/P-18).
 *
 * Closing Razorpay's window, a failed try or a success the server has not confirmed is never the
 * end of a payment: a UPI approval can reach Razorpay minutes later. So the Credits page watches
 * the order instead of declaring it — every 3 s for the first minute, then every 10 s, for five
 * minutes — and says what happened only when the API knows: paid (a toast with the new balance),
 * held for a person, or nothing yet. A failed try is not an ending: the same order stays payable. The order is kept in this browser's storage while it
 * is watched, so a reload (or coming back from the UPI app) picks the watch up again.
 *
 * The storage holds the opaque order id, the pack's credits and the balance before: no name, no
 * amount, no Razorpay value.
 */

/** Why the watch began — it picks the first line the company sees. */
export type WatchReason = "closed" | "failed" | "unconfirmed";

export interface WatchedOrder {
  readonly orderId: string;
  /** The pack's credits — what "paid" adds, for the balance fallback. */
  readonly credits: number;
  /** The balance the page showed before the purchase, when it had one. */
  readonly balanceBefore?: number;
  readonly reason: WatchReason;
  /** When the watch began (ms since the epoch). A new tap is a new watch. */
  readonly startedAt: number;
}

/** How a watch ends. */
export type WatchEnd =
  | { readonly state: "paid"; readonly credits: number; readonly balance: number }
  | { readonly state: "held" }
  | { readonly state: "timeout"; readonly reason: WatchReason };

const STORE_KEY = "bb.payer.creditOrderWatch";
/** A stored watch older than this is not resumed: its outcome is on the page by then. */
export const RESUME_WINDOW_MS = 30 * 60_000;
const FAST_MS = 3_000;
const FAST_FOR_MS = 60_000;
const SLOW_MS = 10_000;
export const GIVE_UP_MS = 5 * 60_000;

/** The wait before the next check, or null once the watch has run its five minutes. */
export function nextCheckDelay(elapsedMs: number): number | null {
  if (elapsedMs >= GIVE_UP_MS) return null;
  return elapsedMs < FAST_FOR_MS ? FAST_MS : SLOW_MS;
}

/** The line shown while the watch runs. */
export function checkingLine(reason: WatchReason): string {
  return reason === "failed" ? CHECKOUT_FAILED_CHECKING : CHECKOUT_CHECKING;
}

/** The line a watch ends on (paid ends on the panel's toast instead). */
export function endLine(end: Exclude<WatchEnd, { state: "paid" }>): {
  tone: "info" | "warning";
  text: string;
} {
  switch (end.state) {
    case "held":
      return { tone: "info", text: CHECKOUT_HELD };
    case "timeout":
      return {
        tone: "info",
        text: end.reason === "unconfirmed" ? CHECKOUT_NOT_CONFIRMED : CHECKOUT_NOT_FINISHED,
      };
  }
}

type KeyStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(): KeyStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // storage refused (a private window): the watch still runs, it just won't resume
  }
}

/** Remember the watched order (or forget it, with null). Storage errors are ignored. */
export function storeWatch(order: WatchedOrder | null, store: KeyStore | null = storage()): void {
  try {
    if (order === null) store?.removeItem(STORE_KEY);
    else store?.setItem(STORE_KEY, JSON.stringify(order));
  } catch {
    /* a full or refused store loses only the resume */
  }
}

/** The order a reload should go on watching, if one was being watched in the last 30 minutes. */
export function readStoredWatch(
  now: number,
  store: KeyStore | null = storage(),
): WatchedOrder | null {
  let raw: string | null = null;
  try {
    raw = store?.getItem(STORE_KEY) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<WatchedOrder>;
    const ok =
      typeof v.orderId === "string" &&
      v.orderId.length > 0 &&
      typeof v.credits === "number" &&
      Number.isInteger(v.credits) &&
      v.credits > 0 &&
      (v.balanceBefore === undefined || typeof v.balanceBefore === "number") &&
      (v.reason === "closed" || v.reason === "failed" || v.reason === "unconfirmed") &&
      typeof v.startedAt === "number" &&
      now - v.startedAt >= 0 &&
      now - v.startedAt < RESUME_WINDOW_MS;
    if (!ok) {
      storeWatch(null, store);
      return null;
    }
    return v as WatchedOrder;
  } catch {
    storeWatch(null, store);
    return null;
  }
}

/**
 * Check `order` until the API knows how it ended or five minutes pass; `onEnd` hears the end once.
 * A resumed watch past its five minutes gets one last check. Returns a stop function (the watch
 * then ends silently). Pure of React, so it is tested on its own.
 */
export function runOrderWatch(
  order: WatchedOrder,
  onEnd: (end: WatchEnd) => void,
  check: (input: {
    orderId: string;
    credits: number;
    balanceBefore?: number;
  }) => Promise<CreditOrderCheck> = checkCreditOrderAction,
  now: () => number = Date.now,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = async (): Promise<void> => {
    timer = null;
    let res: CreditOrderCheck;
    try {
      res = await check({
        orderId: order.orderId,
        credits: order.credits,
        ...(order.balanceBefore !== undefined ? { balanceBefore: order.balanceBefore } : {}),
      });
    } catch (err) {
      rethrowNavigation(err);
      res = { state: "pending" }; // an unread answer is never "not paid"
    }
    if (stopped) return;
    if (res.state === "paid") {
      onEnd({ state: "paid", credits: res.credits, balance: res.balance });
      return;
    }
    if (res.state === "held") {
      onEnd({ state: "held" });
      return;
    }
    const delay = nextCheckDelay(now() - order.startedAt);
    if (delay === null) {
      onEnd({ state: "timeout", reason: order.reason });
      return;
    }
    timer = setTimeout(() => void tick(), delay);
  };

  // The first check runs at once: a UPI payment may already be in by the time the window closed.
  void tick();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
}

/**
 * The watch on the Credits page: the "checking" line while it runs, the end line after. `order`
 * is the watch the panel started (null: resume one a reload left behind, if any). `onPaid` gets
 * the server's figures; the panel announces them.
 */
export function PaymentWatch({
  order,
  onPaid,
}: {
  order: WatchedOrder | null;
  onPaid: (credits: number, balance: number) => void;
}) {
  const [active, setActive] = useState<WatchedOrder | null>(null);
  const [ended, setEnded] = useState<{ tone: "info" | "warning"; text: string } | null>(null);

  // The panel's watch wins; with none, pick up the one a reload left behind.
  useEffect(() => {
    setActive(order ?? readStoredWatch(Date.now()));
    if (order !== null) setEnded(null);
  }, [order]);

  useEffect(() => {
    if (active === null) return;
    storeWatch(active);
    return runOrderWatch(active, (end) => {
      storeWatch(null);
      setActive(null);
      if (end.state === "paid") {
        setEnded(null);
        onPaid(end.credits, end.balance);
      } else {
        setEnded(endLine(end));
      }
    });
    // Keyed on the order only: a new `onPaid` from a re-render must not restart a running watch.
  }, [active]);

  if (active !== null) {
    // Rendered inside the panel's polite live region, so the change of line is announced.
    return <InlineNotice tone="info">{checkingLine(active.reason)}</InlineNotice>;
  }
  return ended ? <InlineNotice tone={ended.tone}>{ended.text}</InlineNotice> : null;
}
