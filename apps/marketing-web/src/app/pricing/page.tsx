import type { Metadata } from "next";
import { Icon } from "@badabhai/icons";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { CREDIT_RULES, DOCUMENT_NOTE, PRICE_NOTE, PRICING, SITE, priceLine } from "../../site-config";

export const metadata: Metadata = {
  title: "Pricing — BadaBhai",
  description: `BadaBhai prices for companies: free job posting and search, credit packs to open workers' phone numbers, and Managed Hiring. Every price shown as ${PRICE_NOTE}. Workers never pay.`,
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
    price: priceLine(p.priceInr),
    detail: `${p.credits} credits, valid ${p.validityDays} days.`,
  })),
  ...PRICING.managedHiring.map((t) => ({
    item: t.name,
    price: priceLine(t.priceInr),
    detail: `${t.scope}.`,
  })),
];

/**
 * UI revamp P5b — the home page's section shell with the same words as before. The price table
 * runs the full width of the page (rows on a desktop, a stacked card per row on a phone), and the
 * three notes below it are cards in a row on a desktop.
 */
export default function PricingPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <section className="mkt-section mkt-page" aria-labelledby="pricing-title">
          <div className="mkt-container">
            <div className="mkt-section__head mkt-page__head">
              <p className="mkt-eyebrow">Pricing</p>
              <h1 className="mkt-section__title" id="pricing-title">
                BadaBhai prices for companies
              </h1>
              <p className="mkt-section__sub">
                Companies pay; workers never pay. Posting a job, searching for workers and seeing
                who applied are free. A company buys credits to open a worker&rsquo;s phone number,
                or pays for Managed Hiring, where our team finds workers for the job. Every price is
                in Indian rupees and shown as <strong>{PRICE_NOTE}</strong>. The total is what the
                payment screen charges.
              </p>
            </div>

            <div className="mkt-table-scroll">
              {/* Explicit roles: on a phone the CSS re-lays each row as a card, and a `display`
                  change can drop a table's semantics in some browsers. */}
              <table className="mkt-price-table" role="table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th scope="col" role="columnheader">
                      What you get
                    </th>
                    <th scope="col" role="columnheader">
                      Price
                    </th>
                    <th scope="col" role="columnheader">
                      Details
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {ROWS.map((r) => (
                    <tr key={r.item} role="row">
                      <td role="cell">{r.item}</td>
                      <td role="cell">{r.price}</td>
                      <td role="cell">{r.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mkt-page__cards">
              <section className="mkt-page-card" aria-labelledby="contact-cost-title">
                <span className="mkt-page-card__icon" aria-hidden="true">
                  <Icon name="coins" size="md" />
                </span>
                <h2 className="mkt-page-card__title" id="contact-cost-title">
                  What one contact costs
                </h2>
                <ul className="mkt-page-card__list">
                  <li>
                    Opening one worker&rsquo;s phone number costs{" "}
                    <strong>{CREDIT_RULES.standardCost} credit</strong>.
                  </li>
                  <li>
                    It costs <strong>{CREDIT_RULES.higherCost} credits</strong> for a skilled worker
                    with {CREDIT_RULES.higherCostMinYears} or more years&rsquo; experience.
                  </li>
                  <li>
                    Once your company has opened a worker&rsquo;s phone number, it stays open for
                    your company. Seeing it again costs nothing.
                  </li>
                </ul>
              </section>

              <section className="mkt-page-card" aria-labelledby="managed-hiring-title">
                <span className="mkt-page-card__icon" aria-hidden="true">
                  <Icon name="handshake" size="md" />
                </span>
                <h2 className="mkt-page-card__title" id="managed-hiring-title">
                  Managed Hiring
                </h2>
                <p className="mkt-page-card__text">
                  You pay once per job. Our team looks for workers who confirm by phone that they
                  are interested in your job: we aim for 5 such workers within 7 working days, and
                  keep looking at no extra cost up to day 30. We do not promise that a worker will
                  be hired. Payments for credit packs and Managed Hiring are non-refundable; see the{" "}
                  <a href="/refund-policy">Refund and Cancellation Policy</a>.
                </p>
              </section>

              <section className="mkt-page-card" aria-labelledby="paying-title">
                <span className="mkt-page-card__icon" aria-hidden="true">
                  <Icon name="receipt" size="md" />
                </span>
                <h2 className="mkt-page-card__title" id="paying-title">
                  Paying
                </h2>
                <ul className="mkt-page-card__list">
                  <li>
                    Payments are taken securely by Razorpay (UPI, cards, net banking) on behalf of{" "}
                    {SITE.legalName}.
                  </li>
                  <li>{DOCUMENT_NOTE}</li>
                  <li>Packs are one-time purchases. Nothing renews automatically.</li>
                  <li>
                    Questions? Write to{" "}
                    <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> or call{" "}
                    <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a>.
                  </li>
                </ul>
              </section>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
