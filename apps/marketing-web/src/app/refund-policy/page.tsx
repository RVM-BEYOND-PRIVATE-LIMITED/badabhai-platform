import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { SITE } from "../../site-config";

export const metadata: Metadata = {
  title: "Refund and Cancellation Policy — BadaBhai",
  description: `When ${SITE.legalName} refunds a BadaBhai credit pack or Managed Hiring order, how to ask, and how long the money takes to come back.`,
};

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

            <h2>1. Credit packs</h2>
            <ul>
              <li>
                A pack with no credits used can be refunded within 7 days of purchase, or within 30
                days if your job received fewer than 3 matching workers.
              </li>
              <li>
                Credits expire on the date shown at purchase. Up to 20 unused credits return with your
                next pack if you buy it within 6 months.
              </li>
              <li>A pack from which credits have been used is not refunded. Free welcome credits are not refundable.</li>
            </ul>

            <h2>2. Managed Hiring</h2>
            <p>
              With Managed Hiring our team looks for 5 workers who confirm by phone that they are
              interested in your job, within 7 working days, and keeps looking at no extra cost up to
              day 30 after payment.
            </p>
            <ul>
              <li>
                <strong>Cancel early, full refund:</strong> if you cancel within 24 hours of payment and
                before we have shared any worker with you, we refund the full amount.
              </li>
              <li>
                <strong>No worker found, full refund:</strong> if by day 30 we have not found any
                interested worker, we refund the full amount.
              </li>
              <li>
                <strong>Fewer than 5 found, part refund:</strong> if by day 30 we have found 1 to 4
                interested workers, we refund one-fifth of the amount you paid for each worker short
                of 5. For example, if you paid ₹4,720 and we found 3 workers, we refund 2 × ₹944 =
                ₹1,888.
              </li>
              <li>
                We do not refund because a worker we found was not hired, did not join, or left
                later. The hiring decision is yours, and we do not promise a hire.
              </li>
            </ul>
            <p>
              When an order closes we email you the number of workers found. If a refund is due, we
              start it ourselves; you can also write to us.
            </p>

            <h2>3. Cancellation</h2>
            <p>
              Packs do not renew automatically, so there is nothing to cancel. You pay only when you
              choose to buy. To close your company account, email{" "}
              <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>.
            </p>

            <h2>4. How to ask for a refund</h2>
            <p>
              Email <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> with the payment
              details: your company name, the payment date, the amount, and the Razorpay payment ID
              or invoice number. We reply within 2 working days.
            </p>

            <h2>5. When the money comes back</h2>
            <p>
              <strong>
                An approved refund reaches you in 5 to 7 working days, to the original payment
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
