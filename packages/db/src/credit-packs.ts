/**
 * Contact Unlock credit packs (ADR-0010 §Sign-off resolutions — authoritative).
 *
 * The payer side (employer OR agent) is charged via CONFIG-DRIVEN credit packs;
 * workers are NEVER charged. One credit = one profile-unlock = one candidate's
 * profile + resume + routed contact (per-profile granularity), valid for a 14-day
 * window. Packs are constants (NOT a DB table) so pricing can be tuned without a
 * migration — exactly as the ADR mandates.
 *
 * UNIT: `priceInr` is whole INDIAN RUPEES (₹), an integer — NOT paise. ₹1000 is
 * stored as `1000`, not `100000`. The credit-pack purchase flow is mock-only in
 * alpha (no real money); a real payment gateway is a separate human-gated
 * escalation (ADR-0010 §D5, CLAUDE.md §7).
 *
 * Caps (reveals/day, payers/week, attempts/unlock) are DELIBERATELY NOT here —
 * those are separate, build-time worker-protection config (ADR-0010 §D4) and must
 * not be hard-coded against pricing.
 */

/** A credit pack a payer can buy (mock in alpha). */
export interface CreditPack {
  /** Stable pack code, also stored on `credit_ledger.pack_code`. */
  readonly code: string;
  /** Price in WHOLE Indian Rupees (₹), integer — not paise. */
  readonly priceInr: number;
  /** Profile-unlock credits granted by buying this pack. */
  readonly credits: number;
}

// ---------------------------------------------------------------------------
// §3A pricing locks (2026-06-19): per-unlock UNIT price ₹40; offered packs are
// 50 / 200 / 1000 credits. Packs are priced at the ₹40/credit anchor EXCEPT the
// 1000-pack, which carries a volume DISCOUNT (see PACK_1000). No longer sold since
// #2749: the packs on sale are the pricing catalogue's (packages/pricing defaults.ts
// or the stored row). These codes stay here so ledger and payment history resolve.
// ---------------------------------------------------------------------------

/** The §3A per-unlock UNIT price (₹), the anchor every pack is priced from. */
export const UNLOCK_UNIT_PRICE_INR = 40;

/** ₹2,000 → 50 profile-unlocks (₹40/credit). §3A offered pack. */
export const PACK_50: CreditPack = {
  code: "pack_50",
  priceInr: 2000,
  credits: 50,
} as const;

/** ₹8,000 → 200 profile-unlocks (₹40/credit). §3A offered pack. */
export const PACK_200: CreditPack = {
  code: "pack_200",
  priceInr: 8000,
  credits: 200,
} as const;

/**
 * 1,000 profile-unlocks — the §3A "1,000-pack" tier, the one pack that carries a REAL
 * volume discount off the ₹40/credit anchor.
 *
 * DECISION (2026-06-22, CEO-FINAL): the 1,000-pack is discounted **20%** off the ₹40/credit
 * anchor → ₹32,000 (₹32/credit). The 50- and 200-packs remain at the flat ₹40/credit anchor.
 * This supersedes the 2026-06-20 "no discount (₹40,000)" interim. Price is a config value
 * (runtime-modifiable); a first-class ops "modify pricing" control is a tracked follow-up.
 */
export const PACK_1000: CreditPack = {
  code: "pack_1000",
  priceInr: 32000, // §3A 1000-pack: 20% volume discount → ₹32/credit (2026-06-22 CEO-final).
  credits: 1000,
} as const;

/** ₹1000 → 10 profile-unlocks. RETAINED for `credit_ledger` history (invariant 8); not offered in the portal. */
export const PACK_10: CreditPack = {
  code: "pack_10",
  priceInr: 1000,
  credits: 10,
} as const;

/** ₹2000 → 25 profile-unlocks. RETAINED for `credit_ledger` history (invariant 8); not offered in the portal. */
export const PACK_25: CreditPack = {
  code: "pack_25",
  priceInr: 2000,
  credits: 25,
} as const;

/**
 * The credit-pack codes sold before #2749, keyed by code: the §3A packs (50/200/1000) AND the
 * retained legacy packs (10/25), so historical `credit_ledger.pack_code` references stay
 * known (invariant 8). The packs sold since are defined only in the pricing catalogue.
 * NOT a purchase source since #2749: `PaymentGateway.resolvePack`
 * accepts only a pack the live pricing catalogue lists and has on sale, so a code that is
 * only here cannot be ordered. The OFFERED set is {@link OFFERED_CREDIT_PACKS}.
 */
export const CREDIT_PACKS: Readonly<Record<string, CreditPack>> = {
  [PACK_50.code]: PACK_50,
  [PACK_200.code]: PACK_200,
  [PACK_1000.code]: PACK_1000,
  [PACK_10.code]: PACK_10,
  [PACK_25.code]: PACK_25,
} as const;

/**
 * The §3A packs the company portal offered before #2749 (legacy 10/25 excluded). Not what is on
 * sale now: that is the pricing catalogue's `contact_unlock` product.
 */
export const OFFERED_CREDIT_PACKS: readonly CreditPack[] = [PACK_50, PACK_200, PACK_1000];

/** The access window (days) an unlock grant is valid for (§Sign-off resolutions). */
export const UNLOCK_WINDOW_DAYS = 14;
