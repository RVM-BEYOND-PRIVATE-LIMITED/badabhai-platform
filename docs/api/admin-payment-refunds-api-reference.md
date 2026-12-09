# Admin refunds (`/admin/payment-orders/:id/refund`, `/admin/payment-refunds/*`)

Issue #2750 items 10 and 12 · code: `apps/api/src/payment-refunds/*`, `apps/api/src/admin/payment-refunds/*` · table `payment_refunds` (migration `0186`) · settings `refundUnusedWithinDays` (0), `refundLowMatchWithinDays` (0), `refundLowMatchMinWorkers` (3) in `credit_rules_config` · ADR-0066 §2.11 · the admin settle (`POST /admin/payment-orders/:id/settle`, Play launch PL-K21) is at the end

Capability `refund_payments` (super_admin only; owner ruling 2026-11-18). The admin is the session's. Companies have no refund route.

## Every refund has its GST credit note

No refund goes out without its GST credit note (owner ruling 2026-11-18). #2749 part 4 issues them, so the routes are on wherever real payments are live; every route answers 503 `REAL_PAYMENTS_OFF` while real payments are off. (`CREDIT_NOTES_UNAVAILABLE` remains in the code for a build with no credit-note issuer bound; production binds one.)

The credit note is written in the refund's own transaction (below), numbered in its own gap-free series (`CN/2026-27/0001`, restarting every 1 April IST), and copies the order's invoice: taxable value, CGST/SGST or IGST, total. Its number is the refund's `credit_note_number`; the company downloads it from `GET /payer/credit-notes/:id/download` (`docs/api/payer-agency-api-reference.md`).

## The rules

A refund is always **full**: the order's whole total, GST included. The pack must be **unused**: nothing spent from its lot, and the lot not expired.

**Both windows default to 0 days, so neither rule opens** (Play launch PL-K21, P-20). Owner ruling 2026-12-08 (the marketing site's refund policy) made every payment non-refundable, except a duplicate payment or money taken with nothing delivered. Those two are payments that added no credits and have no invoice: settle them below, or refund them in the Razorpay dashboard. An admin can still open a rule by writing a credit-rules revision with a window above 0. The brief's starting values were 7 and 30 days.

| Rule | When | Counts from |
|---|---|---|
| `unused` | within `refundUnusedWithinDays` (default 0: closed) days | the purchase (the settle that granted the credits) |
| `low_match` | within `refundLowMatchWithinDays` (default 0: closed) days, and the job drew **fewer than** `refundLowMatchMinWorkers` (3) applicants | the purchase. The job is the one the order was bought from, or one the admin names (it must be the company's) |

"Applicants" are the people who applied to that job (owner ruling 2026-11-18). Any real paid order can be refunded, pilot company or not.

## `GET /admin/payment-orders/:id/refund-eligibility?job_posting_id=`

```json
{
  "payment_order_id": "…",
  "payer_id": "…",
  "amount_paise": 117900,
  "credits": 20,
  "purchased_at": "2026-11-16T09:00:00.000Z",
  "pack_unused": true,
  "refund": null,
  "rules": {
    "unused": { "eligible": true, "until": "2026-11-23T09:00:00.000Z", "refusal": null },
    "low_match": {
      "eligible": false, "until": "2026-12-16T09:00:00.000Z", "refusal": "too_many_applicants",
      "job_posting_id": "…", "applicants": 4, "needs_fewer_than": 3
    }
  }
}
```

`refusal` is one of `pack_used`, `window_passed`, `no_job` or `too_many_applicants`. `refund` is the existing refund, when there is one. 404 for an order that is not a real paid credit-pack order.

## `POST /admin/payment-orders/:id/refund`

```json
{ "rule": "unused", "reason_text": "Company bought the wrong pack by mistake", "job_posting_id": null }
```

- `reason_text`: the shared admin reason rule (15–500 characters, no phone numbers or other hard identifiers). It is stored on the `audit_logs` row only.
- `job_posting_id`: optional, for `low_match` only.

**What happens, in order:**
1. One transaction:
   - locks the order and checks the rule;
   - takes the pack's credits back, plus any credits that came back with it (#2750 item 9), with one `pack_refund` ledger line per lot (key `pack_refund:<lot id>`);
   - finds the order's GST invoice first, before writing anything: no invoice, or an invoice total that is not the refund amount, refuses the refund (below);
   - writes the `payment_refunds` row (`requested`), then the GST credit note (numbered, `credit_notes` row, `credit_note.issued`, its number stamped on the refund row), the audit row (with `credit_note_number`) and `payment.refund_requested`.
2. Razorpay is asked to refund the total. A refund it already made for this row (found by our row id in its notes) is adopted, never made twice.
3. The row moves to `pending` (`processed` when Razorpay says so at once), or `failed` (`provider_error`) when the call fails. The credits stay removed, and the credit note stays issued, either way.

200 with the refund (below).

| Status | `code` | When |
|---|---|---|
| 404 | — | no such order; not a real paid credit-pack order; a `job_posting_id` that is not the company's |
| 409 | `ALREADY_REFUNDED` | the order has a refund (one per order, ever) |
| 409 | `REFUND_RULE_NOT_MET` | the rule does not hold; the body has `rule` and `refusal` |
| 409 | `NO_INVOICE_FOR_ORDER` | the order has no GST invoice (its settle issued none: `payment.invoice_not_issued`) |
| 409 | `CREDIT_NOTE_AMOUNT_MISMATCH` | the refund amount is not the invoice total |
| 503 | `INVOICES_UNAVAILABLE` | no active seller row: no credit note can be numbered |
| 503 | `REAL_PAYMENTS_OFF` (`CREDIT_NOTES_UNAVAILABLE` with no issuer bound) | see above |

## `GET /admin/payment-refunds/:id`

```json
{
  "id": "…", "payment_order_id": "…", "payer_id": "…", "rule": "unused",
  "job_posting_id": null, "applicants_counted": null, "requested_by": "…",
  "amount_paise": 117900, "credits_removed": 23,
  "status": "pending", "failure_code": null, "provider_refund_id": "rfnd_…",
  "credit_note_number": "CN/2026-27/0001",
  "requested_at": "…", "processed_at": null
}
```

`status`: `requested` → `pending` → `processed`, or `failed` (`failure_code`: `provider_error` when the call failed, `provider_failed` when Razorpay failed the refund).

## `POST /admin/payment-refunds/:id/retry`

`{ "reason_text": "…" }`. This sends a `failed` refund to Razorpay again. It also re-sends a `requested` one older than ten minutes, whose provider call was lost. Anything else gets 409 `REFUND_NOT_RETRYABLE`. The retry is audited (`payment_refund_retried`).

## Webhooks

`POST /payments/razorpay/webhook` with `refund.created`, `refund.processed` or `refund.failed` moves the refund. The refund is found by its `rfnd_*` id, or by our row id in its notes. `processed` is final. A refund this code did not make, such as one from the dashboard, is acknowledged and ignored. Each move records `payment.refund_status_changed`. With no credit-note issuer bound (never in production) no refund of ours can exist, so every refund delivery is acknowledged without reading the table.

## Events

- `payment.refund_requested` `{refund_id, payment_order_id, payer_id, rule, amount_paise, credits_removed}` (actor: the admin).
- `payment.refund_status_changed` `{refund_id, payment_order_id, payer_id, status, failure_code}`.
- `credit_note.issued` `{credit_note_id, invoice_id, payment_refund_id, payer_id, financial_year, total_paise}` (in the refund's transaction).

## `POST /admin/payment-orders/:id/settle` (Play launch PL-K21, P-44)

`{ "payment_id": "pay_…", "reason_text": "…" }` (`reason_text`: the shared admin reason rule, 15–500 characters, no hard identifiers). Capability `refund_payments` (super_admin only), the actor the session admin.

Settles one of our **real** orders on a Razorpay payment our books missed: the reconciliation's `captured_not_paid` (a lost webhook and no verify), or an order **held** for a capture of the wrong amount that Razorpay's own record shows was paid in full. **Razorpay's record decides**: the payment is read back by id (`GET /payments/:id`) and must be on this order, `captured`, and the order's whole total in INR. Then the order goes through the one settle path the webhook and the verify use: the same exactly-once claim, credits (or the Managed Hiring order), GST invoice, `payment.captured`, suspended-company alert and receipt email. A held order is first moved `held` → `created` (one compare-and-set); nothing else ever takes an order off hold. The `audit_logs` row (`payment_order_settled`, entity `payment_order`: the payment id, the amount, the status it left, whether a hold was released, the reason) commits on the settle's transaction.

200:

```json
{
  "payment_order_id": "…", "payer_id": "…",
  "outcome": "settled",
  "order_status": "paid",
  "payment_id": "pay_…", "paid_by_payment_id": "pay_…",
  "credits_granted": 50,
  "released_hold": false
}
```

`outcome`: `settled` (this call granted), `already_paid` (paid on this payment already: nothing changed), `duplicate_payment` (paid on **another** payment: this one is the duplicate the refund policy refunds, in the Razorpay dashboard; nothing changed).

| Status | `code` | When |
|---|---|---|
| 404 | | unknown order, or not a Razorpay order |
| 409 | `PAYMENT_NOT_FOR_ORDER` | the payment is on another Razorpay order |
| 409 | `PAYMENT_NOT_CAPTURED` (+ `payment_status`) | Razorpay does not show it captured |
| 409 | `AMOUNT_DIFFERS` (+ `expected_paise`, `captured_paise`) | another amount or currency: refund it in the Razorpay dashboard (no credits or invoice were issued for it) |
| 409 | `ORDER_HELD` | the order was held again mid-settle (a race): try again |
| 503 | `REAL_PAYMENTS_OFF` | real payments are off |
| 503 | `PROVIDER_UNAVAILABLE` | Razorpay could not be read: nothing settled |

## The payment alert email (PL-K21, P-44)

With `PAYMENT_ALERT_EMAIL_TO` set (comma-separated; empty = no email), a person is emailed (purpose `payment_alert`) when a capture of the wrong amount holds an order (once per order) and when the nightly reconciliation raises its daily alert (once per day, up to 20 ids per kind, each with its company id). Ids, amounts, closed reasons and what to do; no buyer name, phone or address, and no link.
