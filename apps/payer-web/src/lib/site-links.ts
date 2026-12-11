/**
 * The public site's pages the portal links to (#3178, P-36): terms, privacy, refunds and contact.
 *
 * They live on the marketing site (apps/marketing-web `/terms`, `/privacy`, `/refund-policy`,
 * `/contact`), whose address is SERVER config (`MARKETING_SITE_URL`, server-config.ts). So every
 * link here is a portal path, `/site/<page>`, which the route handler (app/site/[page]/route.ts)
 * answers with a redirect to that page — a client component can link it without knowing the
 * address, and the address changes in one setting.
 *
 * These links open in a new tab: a company reading the terms mid-form keeps what it typed.
 */

export const SITE_PAGES = ["terms", "privacy", "refund-policy", "contact"] as const;
export type SitePage = (typeof SITE_PAGES)[number];

export function isSitePage(value: string): value is SitePage {
  return (SITE_PAGES as readonly string[]).includes(value);
}

/** The portal path that opens a public-site page. */
export function sitePageHref(page: SitePage): string {
  return `/site/${page}`;
}

/** The footer's links, in order. */
export const FOOTER_SITE_LINKS: ReadonlyArray<{ page: SitePage; label: string }> = [
  { page: "terms", label: "Terms" },
  { page: "privacy", label: "Privacy" },
  { page: "refund-policy", label: "Refunds" },
  { page: "contact", label: "Contact" },
];
