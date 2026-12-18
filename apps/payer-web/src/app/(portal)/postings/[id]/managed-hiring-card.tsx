"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, InlineNotice } from "../../../../components/ds";
import { checkoutOutcomeLine, payInCheckout } from "../../credits/pay-in-checkout";
import { CHECKOUT_JOB_CHECKING } from "../../../../lib/checkout-messages";
import {
  buyManagedHiringAction,
  requestCallbackAction,
} from "./managed-hiring-actions";
import type { ManagedHiringOrder, ManagedHiringQuote } from "../../../../lib/managed-hiring";
import { NETWORK_ERROR_MESSAGE } from "../../../../lib/api-error-messages";
import { rethrowNavigation } from "../../../../lib/navigation-signal";
import { workerHandle } from "../../../../lib/masking";

function inr(paise: number): string {
  return `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
}

/**
 * #2751 — the Managed Hiring card on a job page. The quote decides what is offered: a tier price
 * (paid tap opens checkout.js here on the web) or, above the largest tier, "Request a call".
 * No label promises a hire; the server's terms line shows wherever the product is offered.
 */
export function ManagedHiringCard({
  jobPostingId,
  quote,
  order,
}: {
  jobPostingId: string;
  quote: ManagedHiringQuote;
  order: ManagedHiringOrder | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // PL-K20 (P-03): what happened to the last payment, said on the card.
  const [outcome, setOutcome] = useState<ReturnType<typeof checkoutOutcomeLine> | null>(null);
  const [asked, setAsked] = useState(
    quote.offer === "callback" && quote.callback_request_id !== null,
  );
  // ONE KEY PER CONFIRMED PRICE. A buy whose outcome is unknown (no answer, or a failed answer)
  // keeps its key, so the next tap replays the FIRST attempt on the server (#2751 item 6) instead
  // of preparing again. The key is bound to the price it was sent with: the server refuses the
  // same key with another body, and a new price (after re-reading the quote) is a new request.
  // A prepared checkout is the key's job done; the next buy mints a fresh one.
  const held = useRef<{ key: string; priceInr: number } | null>(null);

  async function buy(): Promise<void> {
    if (quote.offer !== "order") return;
    const priceInr = quote.price.price_inr;
    if (held.current === null || held.current.priceInr !== priceInr) {
      held.current = { key: crypto.randomUUID(), priceInr };
    }
    const idempotencyKey = held.current.key;
    setBusy(true);
    setError(null);
    setOutcome(null);
    let res: Awaited<ReturnType<typeof buyManagedHiringAction>>;
    try {
      res = await buyManagedHiringAction({
        jobPostingId,
        expectedPriceInr: priceInr,
        idempotencyKey,
      });
    } catch (err) {
      rethrowNavigation(err);
      // A rejected Server Action promise (offline / deploy mid-session): whether the order was
      // prepared is unknown, and the payment window never opened. Same path as a refused prepare;
      // the key is kept, so a retry replays this attempt.
      res = { ok: false, error: NETWORK_ERROR_MESSAGE };
    }
    if (!res.ok) {
      setBusy(false);
      setError(res.error);
      return;
    }
    held.current = null;
    const result = await payInCheckout(
      {
        orderId: res.checkout.provider_order_id,
        keyId: res.checkout.key_id,
        amount: res.checkout.amount,
        currency: res.checkout.currency,
      },
      "Managed Hiring",
    );
    setOutcome(
      checkoutOutcomeLine(result, {
        paid: "Managed Hiring is paid for this job.",
        checking: CHECKOUT_JOB_CHECKING,
      }),
    );
    setBusy(false);
    router.refresh();
  }

  async function call(): Promise<void> {
    setBusy(true);
    let res: Awaited<ReturnType<typeof requestCallbackAction>>;
    try {
      res = await requestCallbackAction(jobPostingId);
    } catch (err) {
      rethrowNavigation(err);
      // A rejected Server Action promise must not leave "Request a call" spinning for good.
      res = { ok: false, error: NETWORK_ERROR_MESSAGE };
    }
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setAsked(true);
    router.refresh();
  }

  return (
    <section className="panel">
      <div className="panel__head">
        <h2 className="panel__title">Managed Hiring</h2>
      </div>
      <div className="panel__body">
        {quote.offer === "order" ? (
          <>
            <p className="panel__sub">
              <span className="bb-mono">{inr(quote.price.total_paise)}</span>
              {quote.price.gst_rate_bps === 0
                ? null
                : ` (${inr(quote.price.taxable_paise)} plus GST ${inr(quote.price.gst_paise)})`}{" "}
              · at least {quote.target_count} phone-confirmed interested workers in{" "}
              {quote.working_days} working days, free extension to day {quote.extension_days}.
            </p>
            {order ? (
              <div className="kv">
                <p className="panel__sub">
                  Status: <strong>{order.status.replace(/_/g, " ")}</strong> ·{" "}
                  {order.confirmed_count} of {order.target_count} confirmed
                  {order.due_at ? ` · ${deadline(order.due_at)}` : ""}
                </p>
                {order.checkout ? (
                  <Button variant="primary" onClick={() => void buy()} disabled={busy}>
                    Finish payment
                  </Button>
                ) : null}
                {order.workers.length > 0 ? (
                  <ul className="panel__sub">
                    {order.workers.map((w) => (
                      <li key={w.worker_id}>
                        <span className="bb-mono">{workerHandle(w.worker_id)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : (
              <Button variant="primary" onClick={() => void buy()} disabled={busy} loading={busy}>
                Buy Managed Hiring
              </Button>
            )}
          </>
        ) : (
          <>
            {asked ? (
              <p className="panel__sub">We will call you.</p>
            ) : (
              <Button variant="primary" onClick={() => void call()} disabled={busy} loading={busy}>
                Request a call
              </Button>
            )}
          </>
        )}
        <p className="panel__sub">{quote.terms}</p>
        <div aria-live="polite">
          {outcome ? (
            <InlineNotice
              tone={outcome.tone === "neutral" ? "info" : outcome.tone}
              title={outcome.title}
            >
              {outcome.message}
            </InlineNotice>
          ) : null}
        </div>
        {error ? <p className="applicant__error">{error}</p> : null}
      </div>
    </section>
  );
}

function deadline(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const end = new Date(d.getTime() - 86_400_000);
  return `by ${end.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`;
}
