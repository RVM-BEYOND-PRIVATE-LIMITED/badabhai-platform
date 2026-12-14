/**
 * @badabhai/pricing — the config-driven Pricing Engine (ADR-0013 Decision A).
 *
 * The SINGLE source of truth for every price/tier/quota/window/discount/coupon.
 * Ops edit the catalog VALUES (DB rows, validated here); this package owns the
 * typed SHAPE + the deterministic, fail-closed resolve math. Pure, PII-free, no
 * LLM — the @badabhai/reach-engine discipline applied to money.
 *
 * Resume download is FREE and is NOT priced here (ADR-0013 §SIGN-OFF C).
 */
export * from "./types";
export { safeParseCatalog, parseCatalog, type CatalogLoadResult } from "./catalog";
export { DEFAULT_CATALOG } from "./defaults";
export { formatInr } from "./format";
export { isCreditPackOnSale, istDayStartMs } from "./on-sale";
export {
  CREDIT_RULE_KEYS,
  CreditRulesSchema,
  CreditRulesInputSchema,
  DEFAULT_CREDIT_RULES,
  parseCreditRules,
  changedCreditRuleKeys,
  type CreditRules,
  type CreditRuleKey,
} from "./credit-rules";
export {
  contactCost,
  type ContactCost,
  type ContactCostBasis,
  type ContactCostFacts,
} from "./contact-cost";
export {
  GST_RATE_BPS,
  sellerGstRateBps,
  type SellerGstModeName,
  gstPriceLine,
  formatPackPriceLine,
  formatGstPriceLine,
  type GstPriceLine,
} from "./gst";
export {
  splitGstForSupply,
  supplyTypeFor,
  financialYearOf,
  formatDocumentNumber,
  rupeesInWords,
  MAX_DOCUMENT_NUMBER_LENGTH,
  type GstSplit,
  type GstSupplyType,
} from "./gst-invoice";
export { GST_STATES, GST_STATE_CODES, isGstStateCode, gstStateName } from "./gst-states";
export {
  GSTIN_PATTERN,
  gstinCheckCharacter,
  gstinStateCode,
  isValidGstin,
  normalizeGstinInput,
} from "./gstin";
export {
  managedHiringClock,
  isManagedHiringWorkingDay,
  istDateOf,
  type ManagedHiringClock,
  type ManagedHiringClockInput,
} from "./managed-hiring-clock";
export {
  resolvePrice,
  type Quote,
  type Grants,
  type CouponUsage,
  type ResolveRequest,
  type ResolveResult,
} from "./resolve";
