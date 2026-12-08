import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { SITE } from "../../site-config";

export const metadata: Metadata = {
  title: "Contact Us — BadaBhai",
  description: `Contact ${SITE.legalName}, the company behind BadaBhai: registered address, email, phone and working hours.`,
};

export default function ContactPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <div className="mkt-container mkt-legal">
          <div className="mkt-legal__inner">
            <p className="mkt-eyebrow">Contact Us</p>
            <h1>Contact BadaBhai</h1>
            <p>
              {SITE.productLine} For questions about your account, payments or invoices,
              write to us or call us.
            </p>
            <div className="mkt-contact-card">
              <p>
                <strong>Company name:</strong> {SITE.legalName}
              </p>
              <address>
                <strong>Registered address:</strong>
                <br />
                {SITE.registeredAddress.map((line) => (
                  <span key={line}>
                    {line}
                    <br />
                  </span>
                ))}
              </address>
              <p>
                <strong>Email:</strong> <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>
              </p>
              <p>
                <strong>Phone:</strong> <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a>
              </p>
              <p>
                <strong>Working hours:</strong> {SITE.supportHours}
              </p>
              <p>
                <strong>GSTIN:</strong> {SITE.gstin}
              </p>
            </div>
            <h2>What to include in your message</h2>
            <ul>
              <li>Your company name and the phone number or email you use on BadaBhai.</li>
              <li>For a payment or invoice: the payment date and the invoice number.</li>
              <li>
                For a duplicate payment, or a payment for which nothing was delivered: the payment
                details (see our <a href="/refund-policy">Refund and Cancellation Policy</a>).
              </li>
            </ul>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
