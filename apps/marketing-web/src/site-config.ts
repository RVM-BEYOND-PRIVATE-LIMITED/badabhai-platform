/**
 * Single source of truth for the Razorpay-review copy on the public marketing
 * site (badabhai.ai).
 *
 * The seller named on every page is BadaBhai Labs Private Limited (owner
 * ruling 2026-12-09, replacing RVM Beyond Private Limited from the December
 * 2026 Razorpay brief). No GSTIN is shown until BadaBhai Labs has its own:
 * RVM Beyond's GSTIN must never appear under the BadaBhai Labs name. Change
 * the company details, the footer line and the product line only with the owner.
 */
export const SITE = {
  legalName: "BadaBhai Labs Private Limited",
  brandName: "BadaBhai",
  domain: "badabhai.ai",
  /** The home page names the seller in exactly this sentence. */
  productLine: "BadaBhai is a product of BadaBhai Labs Private Limited.",
  registeredAddress: [
    "Third, 5R/5, Neelam Chowk, Behind Saluja Petrol Pump,",
    "New Industrial Township 5,",
    "Faridabad, Haryana 121001",
  ],
  supportEmail: "it@rvmcad.org",
  supportPhoneDisplay: "+91 77220 47855",
  supportPhoneHref: "tel:+917722047855",
  supportHours: "Monday to Saturday, 10:00 AM to 6:00 PM IST",
  jurisdiction: "Faridabad, Haryana",
  /** Privacy grievance contact (Privacy Policy). */
  grievanceOfficer: {
    name: "Vishal Narwat",
    title: "Head of Operations",
  },
  lastUpdated: "9 December 2026",
} as const;

/** The footer's legal line, word for word. */
export const COPYRIGHT_LINE = `© 2026 ${SITE.legalName}. All rights reserved.`;

/**
 * GST at 18%, rounded to the whole rupee. The same rule the invoices use
 * (packages/pricing gst.ts, #2943): ₹999 → ₹180 GST → ₹1,179.
 */
export const GST_RATE_PERCENT = 18;

export function gstTotalInr(priceInr: number): number {
  return priceInr + Math.round((priceInr * GST_RATE_PERCENT) / 100);
}

export function inr(n: number): string {
  return `₹${n.toLocaleString("en-IN")}`;
}

/**
 * #3226 — whether BadaBhai Labs is GST-registered. The API reads the same switch
 * (`SELLER_GST_MODE`, #3223); while it is `unregistered` the price shown is the total and a
 * payment receipt is issued instead of a GST invoice. Any other value keeps today's wording.
 */
export const SELLER_GST_MODE: "registered" | "unregistered" =
  process.env.SELLER_GST_MODE === "unregistered" ? "unregistered" : "registered";
export const GST_REGISTERED = SELLER_GST_MODE === "registered";

/** "₹999 + GST (₹1,179)" (registered) or the total alone "₹999" (unregistered). */
export function priceLine(priceInr: number): string {
  return GST_REGISTERED ? priceWithGst(priceInr) : inr(priceInr);
}

/** "price + 18% GST (total)" (registered) or "the total you pay" (unregistered). */
export const PRICE_NOTE = GST_REGISTERED ? "price + 18% GST (total)" : "the total you pay";

/** What every purchase is issued: a GST invoice, or a payment receipt (#3226). */
export const DOCUMENT_NOTE = GST_REGISTERED
  ? "A GST invoice is issued for every purchase."
  : "A payment receipt is issued for every purchase.";

/** "₹999 + GST (₹1,179)" — how the Razorpay brief asks every price to read. */
export function priceWithGst(priceInr: number): string {
  return `${inr(priceInr)} + GST (${inr(gstTotalInr(priceInr))})`;
}

export interface CreditPack {
  code: string;
  name: string;
  priceInr: number;
  credits: number;
  validityDays: number;
}

export interface ManagedHiringTier {
  code: string;
  name: string;
  priceInr: number;
  scope: string;
}

/**
 * What a company can buy, mirroring the live catalogue checkout charges from
 * (docs/runbooks/2749-publish-brief-credit-packs.md: pack_starter, pack_standard,
 * pack_big; packages/pricing DEFAULT_CATALOG managed_hiring standard/large).
 * The server prices every order itself; this list only displays it.
 *
 * The Annual pack is NOT listed: it goes on sale on 1 April 2027.
 */
export const PRICING: {
  creditPacks: CreditPack[];
  managedHiring: ManagedHiringTier[];
} = {
  creditPacks: [
    { code: "pack_starter", name: "Starter", priceInr: 999, credits: 20, validityDays: 30 },
    { code: "pack_standard", name: "Standard", priceInr: 1599, credits: 40, validityDays: 60 },
    { code: "pack_big", name: "Big", priceInr: 2999, credits: 100, validityDays: 90 },
  ],
  managedHiring: [
    { code: "standard", name: "Managed Hiring, standard", priceInr: 4000, scope: "One job, up to 5 vacancies" },
    {
      code: "large",
      name: "Managed Hiring, large",
      priceInr: 8000,
      scope: "6 to 10 vacancies, or workers with 3+ years' experience",
    },
  ],
};

/** Credit rules shown on the site (packages/pricing credit-rules.ts defaults). */
export const CREDIT_RULES = {
  welcomeCredits: 5,
  welcomeValidityDays: 30,
  standardCost: 1,
  higherCost: 2,
  higherCostMinYears: 3,
  // 0 = closed: packs are non-refundable (ruling 2026-12-08; the refund policy page, #3171).
  refundUnusedWithinDays: 0,
  refundLowMatchWithinDays: 0,
  refundLowMatchMinWorkers: 3,
  returnedCreditsMax: 20,
  returnedCreditsWindowMonths: 6,
} as const;

/** Every policy page, linked from the footer of every page. */
export const COMPLIANCE_LINKS = [
  { href: "/pricing", label: "Pricing" },
  { href: "/contact", label: "Contact Us" },
  { href: "/terms", label: "Terms and Conditions" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/refund-policy", label: "Refund and Cancellation" },
  { href: "/delivery-policy", label: "Delivery Policy" },
] as const;

/**
 * Live portal destinations (interim Lightsail testing).
 *
 * Env-driven so the badabhai.ai DNS cutover is config-only, no code edit:
 *   NEXT_PUBLIC_PAYER_URL -> Company portal (default: payer sslip.io)
 *
 * The staff/admin portal is deliberately NOT advertised on the public site
 * (BBF-SEC-012): it is reached by staff directly and gated by network/SSO.
 *
 * NEXT_PUBLIC_* are baked at `next build` time — a URL change needs a rebuild,
 * never just a container restart (same trap as apps/payer-web/Dockerfile).
 */
export const PORTALS = {
  payerUrl: process.env.NEXT_PUBLIC_PAYER_URL || "https://payer.52-66-102-53.sslip.io/",
} as const;
