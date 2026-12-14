import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { CREDIT_RULES, DOCUMENT_NOTE, GST_REGISTERED, SITE } from "../../site-config";

export const metadata: Metadata = {
  title: "Terms and Conditions — BadaBhai",
  description: `Terms of use for BadaBhai, a service provided by ${SITE.legalName}.`,
};

export default function TermsPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <div className="mkt-container mkt-legal">
          <div className="mkt-legal__inner">
            <p className="mkt-eyebrow">Terms and Conditions</p>
            <h1>Terms of using BadaBhai</h1>
            <p className="mkt-legal__updated">Last updated: {SITE.lastUpdated}</p>

            <h2>1. Who provides the service</h2>
            <p>
              BadaBhai ({SITE.domain}) is a service provided by <strong>{SITE.legalName}</strong>,{" "}
              {SITE.registeredAddress.join(" ")}. Contact:{" "}
              <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>,{" "}
              <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a>. By creating an account
              or buying credits, you accept these terms for yourself or for the company you act for.
            </p>

            <h2>2. What BadaBhai does</h2>
            <p>
              BadaBhai helps companies and factories find skilled workers. Workers build a profile
              for free. Companies post jobs, search for workers and see who applied for free, and
              pay only to open a worker&rsquo;s phone number with credits or for Managed Hiring.
              Workers never pay.
            </p>

            <h2>3. What companies can do</h2>
            <ul>
              <li>Post real jobs that are open now, with the true company name, role, pay and location.</li>
              <li>Search for workers, see who applied, and open the phone numbers of workers they want to hire.</li>
              <li>Call or message an opened worker about the job they were opened for.</li>
            </ul>

            <h2>4. What companies cannot do</h2>
            <ul>
              <li>Post fake jobs, jobs that do not exist, or jobs that ask workers to pay money.</li>
              <li>Misuse a worker&rsquo;s phone number: no selling, sharing, copying into other lists, marketing messages, or calls not about a job.</li>
              <li>Harass, threaten or discriminate against any worker.</li>
              <li>Copy or scrape worker profiles, or try to get round the limits, masking or security of the service.</li>
              <li>Share a company account with another company.</li>
            </ul>
            <p>
              We may warn, limit, suspend or close an account that breaks these rules. In a case of
              fraud, safety or legal risk we may act at once, without notice.
            </p>

            <h2>5. Credits</h2>
            <ul>
              <li>
                Credits buy one thing: opening a worker&rsquo;s phone number. One contact costs{" "}
                {CREDIT_RULES.standardCost} credit, or {CREDIT_RULES.higherCost} credits for a
                skilled worker with {CREDIT_RULES.higherCostMinYears} or more years&rsquo;
                experience. Prices are on the <a href="/pricing">Pricing</a> page.
              </li>
              <li>
                Credits expire on the date shown at purchase: 30, 60 or 90 days after purchase,
                depending on the pack. Welcome credits expire {CREDIT_RULES.welcomeValidityDays} days
                after they are given.
              </li>
              <li>
                Up to {CREDIT_RULES.returnedCreditsMax} unused credits return with your next pack if
                you buy it within {CREDIT_RULES.returnedCreditsWindowMonths} months.
              </li>
              <li>Credits belong to the company that bought them. They cannot be moved to another company, sold, or exchanged for cash.</li>
            </ul>

            <h2>6. Opened contacts</h2>
            <p>
              Once your company opens a worker&rsquo;s contact, it stays open for your company
              forever. Seeing it again costs nothing. This does not allow you to use the phone
              number in any way section 4 forbids.
            </p>

            <h2>7. Payment</h2>
            <ul>
              <li>{GST_REGISTERED ? "Prices are in Indian rupees plus 18% GST. The payment screen charges the total shown on the " : "Prices are in Indian rupees. The payment screen charges the total shown on the "}<a href="/pricing">Pricing</a> page.</li>
              <li>Payments are taken by Razorpay on behalf of {SITE.legalName}. {DOCUMENT_NOTE}</li>
              <li>Packs are one-time purchases and never renew automatically.</li>
              <li>Payments are non-refundable, except a duplicate payment or a payment for which nothing was delivered, as our <a href="/refund-policy">Refund and Cancellation Policy</a> explains.</li>
            </ul>

            <h2>8. Workers</h2>
            <p>
              Workers use BadaBhai for free. A worker&rsquo;s phone number is shown only to a
              company that opens it with credits. Workers must give true information about their
              skills and experience. BadaBhai helps companies and workers meet; it does not employ
              workers and does not promise that any worker will be hired or any job filled.
            </p>

            <h2>9. Our responsibility</h2>
            <p>
              We work to keep BadaBhai accurate and available, but we cannot promise it will never
              be interrupted. The hiring decision, and the terms of any job, are between the company
              and the worker.
            </p>

            <h2>10. Law and courts</h2>
            <p>
              These terms are governed by the laws of India. The courts of {SITE.jurisdiction} have
              jurisdiction over any dispute about them.
            </p>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
