import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { SITE } from "../../site-config";

export const metadata: Metadata = {
  title: "Delivery Policy — BadaBhai",
  description: "BadaBhai is an online service: nothing is shipped, and credits are added to your account right after payment.",
};

export default function DeliveryPolicyPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <div className="mkt-container mkt-legal">
          <div className="mkt-legal__inner">
            <p className="mkt-eyebrow">Delivery Policy</p>
            <h1>Delivery of credits and services</h1>
            <p className="mkt-legal__updated">Last updated: {SITE.lastUpdated}</p>
            <p>
              BadaBhai is an online service. Nothing is shipped. Credits are added to your account
              right after payment. If credits do not appear within 1 hour, contact us at{" "}
              <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>.
            </p>
            <h2>Managed Hiring</h2>
            <p>
              A Managed Hiring order starts right after payment. Our team shares the workers it finds
              with you in your BadaBhai company account, within the times shown on the{" "}
              <a href="/pricing">Pricing</a> page.
            </p>
            <h2>Invoices</h2>
            <p>
              {SITE.legalName} issues a GST invoice for every payment. If you need a copy, email{" "}
              <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>.
            </p>
            <p>
              Need help? Email <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> or call{" "}
              <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a> ({SITE.supportHours}).
            </p>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
