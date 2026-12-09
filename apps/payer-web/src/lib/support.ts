/**
 * Where a company reaches a person about a payment, an invoice or its credits (Play launch PL-K20,
 * P-18: "contact support" was not a link). The same address the public site names as its contact
 * (apps/marketing-web `site-config.ts` `supportEmail`); change both together.
 */
export const SUPPORT_EMAIL = "it@rvmcad.org";
export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}`;
