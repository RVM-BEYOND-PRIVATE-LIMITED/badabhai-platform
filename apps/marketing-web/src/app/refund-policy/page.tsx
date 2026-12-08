import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { SITE } from "../../site-config";

export const metadata: Metadata = {
  title: "Refund and Cancellation Policy — BadaBhai",
  description: `Payments to ${SITE.legalName} for BadaBhai credit packs and Managed Hiring are non-refundable, except a duplicate payment or a payment for which nothing was delivered.`,
};

/**
 * Owner ruling 2026-12-08: every payment is non-refundable. The one exception is a payment
 * taken twice, or taken without the credits or order being delivered. Razorpay requires this
 * page to exist; it does not require refunds to be offered.
 */
export default function RefundPolicyPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <div className="mkt-container mkt-legal">
          <div className="mkt-legal__inner">
            <p className="mkt-eyebrow">Refund and Cancellation</p>
            <h1>Refunds and cancellations</h1>
            <p className="mkt-legal__updated">Last updated: {SITE.lastUpdated}</p>

            <h2>1. All payments are non-refundable</h2>
            <p>
              <strong>Payments for credit packs and for Managed Hiring are non-refundable.</strong>{" "}
              We show this before you pay. Please check the pack or order before you buy it.
            </p>
            <ul>
              <li>Credits that are unused, or that expire, are not refunded.</li>
              <li>
                Managed Hiring is not refunded if we find fewer workers than we aim for, or if a
                worker is not hired, does not join, or leaves later. We do our best to find you the
                right workers, but we do not promise a hire.
              </li>
              <li>Free welcome credits have no cash value.</li>
            </ul>
            <p>
              Credits expire on the date shown at purchase. Up to 20 unused credits return with your
              next pack if you buy it within 6 months.
            </p>

            <h2>2. The one exception: duplicate payment or nothing delivered</h2>
            <p>We refund the full amount of a payment if:</p>
            <ul>
              <li>you were charged twice for the same purchase (we refund the extra payment), or</li>
              <li>
                money left your account but the credits were never added, or the Managed Hiring
                order was never created, and we cannot add or create them.
              </li>
            </ul>

            <h2>3. Cancellation</h2>
            <p>
              Packs do not renew automatically, so there is nothing to cancel. You pay only when you
              choose to buy. To close your company account, email{" "}
              <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>.
            </p>

            <h2>4. How to ask</h2>
            <p>
              Email <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> with the payment
              details: your company name, the payment date, the amount, and the Razorpay payment ID
              or invoice number. For any other concern about a purchase, write to the same address or
              call <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a> ({SITE.supportHours})
              and our sales team will help. We reply within 2 working days.
            </p>

            <h2>5. When the money comes back</h2>
            <p>
              <strong>
                A refund under section 2 reaches you in 5 to 7 working days, to the original payment
                method
              </strong>{" "}
              (the same UPI account, card or bank account you paid from). We also issue a GST credit
              note for the refunded amount.
            </p>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
