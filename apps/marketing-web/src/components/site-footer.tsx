import { BadaBhaiLogo } from "./logo";
import { COMPLIANCE_LINKS, COPYRIGHT_LINE, PORTALS, SITE } from "../site-config";

/**
 * Global footer — rendered on EVERY public page (home + every policy page).
 * Every policy page is one click away, and the legal line names the seller
 * (RVM Beyond Private Limited) with its GSTIN, word for word as the Razorpay
 * brief asks.
 */
export function SiteFooter() {
  return (
    <footer className="mkt-footer">
      <div className="mkt-container mkt-footer__inner">
        <BadaBhaiLogo size={24} />
        <p className="mkt-footer__tagline">
          {SITE.productLine} Companies pay to reach skilled workers. Workers never pay. Worker
          data is collected with consent and shown to companies only as the worker allows.
        </p>
        <nav className="mkt-footer__links" aria-label="Policies">
          {COMPLIANCE_LINKS.map((l) => (
            <a key={l.href} href={l.href}>
              {l.label}
            </a>
          ))}
        </nav>
        <nav className="mkt-footer__links" aria-label="Portals">
          <a href={PORTALS.payerUrl}>Company login</a>
          <a href={PORTALS.adminLoginUrl}>Admin login</a>
        </nav>
        <address className="mkt-footer__contact">
          {SITE.legalName} · {SITE.registeredAddress.join(" ")} ·{" "}
          <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> ·{" "}
          <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a> ({SITE.supportHours})
        </address>
        <p className="mkt-footer__meta">
          <span>{COPYRIGHT_LINE}</span>
          <span>{SITE.domain}</span>
        </p>
      </div>
    </footer>
  );
}
