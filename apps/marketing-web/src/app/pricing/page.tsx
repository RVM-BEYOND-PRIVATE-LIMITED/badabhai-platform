import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { CREDIT_RULES, PRICING, SITE, priceWithGst } from "../../site-config";

export const metadata: Metadata = {
  title: "Pricing — BadaBhai",
  description:
    "BadaBhai prices for companies: free job posting and search, credit packs to open workers' phone numbers, and Managed Hiring. Every price shown as price + GST (total). Workers never pay.",
};

interface PriceRow {
  item: string;
  price: string;
  detail: string;
}

const ROWS: PriceRow[] = [
  {
    item: "Posting a job, searching for workers, seeing who applied",
    price: "Free",
    detail: "No charge, for every company.",
  },
  {
    item: "Welcome credits",
    price: "Free",
    detail: `${CREDIT_RULES.welcomeCredits} credits, once per verified company, after the first real job post. Valid ${CREDIT_RULES.welcomeValidityDays} days.`,
  },
  ...PRICING.creditPacks.map((p) => ({
    item: `${p.name} credit pack`,
    price: priceWithGst(p.priceInr),
    detail: `${p.credits} credits, valid ${p.validityDays} days.`,
  })),
  ...PRICING.managedHiring.map((t) => ({
    item: t.name,
    price: priceWithGst(t.priceInr),
    detail: `${t.scope}.`,
  })),
];

export default function PricingPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <div className="mkt-container mkt-legal">
          <div className="mkt-legal__inner">
            <p className="mkt-eyebrow">Pricing</p>
            <h1>BadaBhai prices for companies</h1>
            <p>
              Companies pay; workers never pay. Posting a job, searching for workers and seeing who
              applied are free. A company buys credits to open a worker&rsquo;s phone number, or
              pays for Managed Hiring, where our team finds workers for the job. Every price is in
              Indian rupees and shown as <strong>price + 18% GST (total)</strong>. The total is
              what the payment screen charges.
            </p>

            <div className="mkt-table-scroll">
              <table className="mkt-price-table">
                <thead>
                  <tr>
                    <th scope="col">What you get</th>
                    <th scope="col">Price</th>
                    <th scope="col">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map((r) => (
                    <tr key={r.item}>
                      <td>{r.item}</td>
                      <td>{r.price}</td>
                      <td>{r.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h2>What one contact costs</h2>
            <ul>
              <li>
                Opening one worker&rsquo;s phone number costs <strong>{CREDIT_RULES.standardCost} credit</strong>.
              </li>
              <li>
                It costs <strong>{CREDIT_RULES.higherCost} credits</strong> for a skilled worker with{" "}
                {CREDIT_RULES.higherCostMinYears} or more years&rsquo; experience.
              </li>
              <li>Once your company has opened a worker&rsquo;s phone number, it stays open for your company. Seeing it again costs nothing.</li>
            </ul>

            <h2>Managed Hiring</h2>
            <p>
              You pay once per job. Our team looks for workers who confirm by phone that they are
              interested in your job: we aim for 5 such workers within 7 working days, and keep
              looking at no extra cost up to day 30. We do not promise that a worker will be hired.
              Payments for credit packs and Managed Hiring are non-refundable; see the{" "}
              <a href="/refund-policy">Refund and Cancellation Policy</a>.
            </p>

            <h2>Paying</h2>
            <ul>
              <li>Payments are taken securely by Razorpay (UPI, cards, net banking) on behalf of {SITE.legalName}.</li>
              <li>A GST invoice is issued for every purchase (GSTIN {SITE.gstin}).</li>
              <li>Packs are one-time purchases. Nothing renews automatically.</li>
              <li>
                Questions? Write to <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> or
                call <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a>.
              </li>
            </ul>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
