import { PORTALS } from "../site-config";

export interface NavLink {
  href: string;
  label: string;
}

/**
 * Primary header links. Labels and destinations are unchanged from the original
 * header; the desktop nav and the mobile menu sheet share this one list so they
 * can never drift apart. The staff/admin portal is never linked publicly
 * (BBF-SEC-012).
 */
export const PRIMARY_NAV_LINKS: readonly NavLink[] = [
  { href: "/#workers", label: "For workers" },
  { href: "/#employers", label: "For employers" },
  { href: "/pricing", label: "Pricing" },
  { href: "/contact", label: "Contact" },
  { href: PORTALS.payerUrl, label: "Company login" },
];
