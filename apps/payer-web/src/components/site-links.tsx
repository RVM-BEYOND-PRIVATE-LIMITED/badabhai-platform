import { FOOTER_SITE_LINKS, sitePageHref } from "../lib/site-links";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "../lib/support";

/**
 * Terms, privacy, refunds, contact and the support address (#3178, P-36) — in the footer every page
 * of the portal shares (app/layout.tsx), so the sign-in page and every portal screen carry them.
 *
 * The public-site pages open in a new tab through the portal's `/site/<page>` redirect
 * (lib/site-links.ts); the support address is a plain `mailto:`.
 */
export function SiteLinks() {
  return (
    <nav className="chrome-footer__links" aria-label="Terms, privacy and support">
      {FOOTER_SITE_LINKS.map(({ page, label }) => (
        <a key={page} href={sitePageHref(page)} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      ))}
      <a href={SUPPORT_MAILTO}>{SUPPORT_EMAIL}</a>
    </nav>
  );
}
