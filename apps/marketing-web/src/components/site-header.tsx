import { BadaBhaiLogo } from "./logo";
import { MobileNav } from "./mobile-nav";
import { PRIMARY_NAV_LINKS } from "./nav-links";

/**
 * Public site header — brand lockup + anchor nav + pricing link, now sticky.
 * Above 960px the links sit inline; below that a client island (MobileNav)
 * opens the same links in an accessible sheet. Copy and destinations are
 * unchanged.
 */
export function SiteHeader() {
  return (
    <header className="mkt-header">
      <div className="mkt-container mkt-header__inner">
        <a className="mkt-header__brand" href="/" aria-label="BadaBhai home">
          <BadaBhaiLogo />
        </a>
        <nav className="mkt-nav" aria-label="Primary">
          {PRIMARY_NAV_LINKS.map((link) => (
            <a key={link.href} href={link.href}>
              {link.label}
            </a>
          ))}
        </nav>
        <MobileNav />
      </div>
    </header>
  );
}
