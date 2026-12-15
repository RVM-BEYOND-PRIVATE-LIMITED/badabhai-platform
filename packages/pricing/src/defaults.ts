/**
 * The typed DEFAULT catalog (ADR-0013 §A.5 / §SIGN-OFF) — the known-good seed and
 * the fail-closed fallback. When the DB catalog fails to load/validate, the engine
 * serves THIS (never an unvalidated row). It also seeds the DB catalog on first run.
 *
 * Values mirror the maintainer-ratified spec (2026-06-16):
 *  - job_posting: standard ₹1000 / 14d / 10 applicants; pro ₹2500 / 30d / 30 views
 *    ⚠️ §3A says posting is "free-through-launch (verification-gated)". The catalog
 *    schema forbids a ₹0 price (priceInrSchema = min(1)), so "free posting" CANNOT be
 *    modelled as a price here — it needs a launch-phase waiver/verification mechanism
 *    (ESCALATED, ADR-0013). These paid tiers are left for post-launch; the portal
 *    treats base posting as free-through-launch at the surface.
 *  - job_boost (ADR-0036 §7): boost_7 ₹499 / 7d · boost_15 ₹999 / 15d ·
 *    boost_30 ₹1799 / 30d. The legacy `all_candidates` ₹1200 / 2d SKU is RETAINED as
 *    RESOLVABLE for `posting_boosts` history (invariant 8) but is no longer OFFERED —
 *    see OFFERED_BOOST_TIERS below.
 *  - contact_unlock (owner pricing, 2 Dec 2026; #2749): pack_starter ₹999 / 20 credits,
 *    pack_standard ₹1599 / 40, pack_big ₹2999 / 100; credits valid 30 / 60 / 90 days.
 *    Prices are ex-GST: GST is applied by SELLER_GST_MODE and the price line, not here.
 *    The older pack_50/pack_200/pack_1000 (and pack_10/pack_25) are no longer sold; their
 *    codes stay in credit-packs.ts so credit_ledger and payment history resolve (invariant 8).
 *  - hiring_capacity (ADR-0016): cap_5 ₹5000 / 5 active vacancies / 30d;
 *    cap_15 ₹12000 / 15 / 30d. Buying RAISES the payer's concurrent-active-vacancy
 *    allowance (over-cap plans are 'paused'). Ops-editable; the service logic reads
 *    the grant — it never hardcodes these numbers.
 *
 * Resume download is FREE → it has NO catalog entry (ADR-0013 §SIGN-OFF C).
 * No offers or coupons are seeded by default — ops add those via the config builder.
 */
import { catalogSchema, type Catalog } from "./types";

/** The frozen, validated default catalog. Parsed at module load so a bad edit here fails the build/tests. */
export const DEFAULT_CATALOG: Catalog = catalogSchema.parse({
  version: 1,
  floorPriceInr: 0,
  products: [
    {
      kind: "posting",
      code: "job_posting",
      tiers: [
        { code: "standard", priceInr: 1000, validityDays: 14, applicantVisibilityQuota: 10 },
        { code: "pro", priceInr: 2500, validityDays: 30, applicantVisibilityQuota: 30 },
      ],
    },
    {
      // ADR-0036 §7 — boost repriced for the Matching V1 economics. Boost now does
      // something (it lifts a card in the worker feed: `ORDER BY (boosted_until >
      // now()) DESC, published_at DESC`), where it has been ranking-INERT since it
      // shipped (TD42, retired here).
      //
      // OFFERED: boost_7 ₹499 / boost_15 ₹999 / boost_30 ₹1799.
      // RESOLVABLE-BUT-NOT-OFFERED: `all_candidates` (₹1200 / 2d) — the retired SKU.
      // It stays in the catalog because `posting_boosts.tier` rows already reference
      // it, and `resolvePrice` is what renders a historical receipt; dropping it would
      // make every past boost unpriceable (invariant #8). This is exactly the
      // OFFERED-vs-RESOLVABLE split `packages/db/src/credit-packs.ts` uses for
      // pack_10/pack_25 — see `OFFERED_BOOST_TIERS` below for the portal's list.
      kind: "boost",
      code: "job_boost",
      tiers: [
        { code: "boost_7", priceInr: 499, boostDays: 7 },
        { code: "boost_15", priceInr: 999, boostDays: 15 },
        { code: "boost_30", priceInr: 1799, boostDays: 30 },
        { code: "all_candidates", priceInr: 1200, boostDays: 2 },
      ],
    },
    {
      // Owner pricing (2 Dec 2026; #2749, docs/runbooks/2749-publish-brief-credit-packs.md).
      // `validityDays` is how long a pack's credits last; `windowDays` is the contact-access
      // window per unlock. Codes that are only in packages/db/src/credit-packs.ts (pack_50,
      // pack_200, pack_1000, pack_10, pack_25) cannot be bought: a purchase accepts only a pack
      // this catalog lists and has on sale.
      kind: "credit_pack",
      code: "contact_unlock",
      tiers: [
        { code: "pack_starter", priceInr: 999, credits: 20, windowDays: 14, validityDays: 30 },
        { code: "pack_standard", priceInr: 1599, credits: 40, windowDays: 14, validityDays: 60 },
        { code: "pack_big", priceInr: 2999, credits: 100, windowDays: 14, validityDays: 90 },
        // TEST PACK (live-payments rehearsal): ₹1 / 1 credit / 30d. OFF SALE since the
        // rehearsal payment went through (15 Dec 2026): `offered: false` hides it from the
        // payer catalog and an order for it 404s (`isCreditPackOnSale` false). The tier stays
        // listed so the rehearsal's payment, receipt and credit grant still resolve the code.
        // Removing the flag puts it back on sale. Keep windowDays: 14 (required by older readers).
        {
          code: "pack_test",
          priceInr: 1,
          credits: 1,
          windowDays: 14,
          validityDays: 30,
          offered: false,
        },
      ],
    },
    {
      kind: "capacity",
      code: "hiring_capacity",
      tiers: [
        { code: "cap_5", priceInr: 5000, maxActiveVacancies: 5, validityDays: 30 },
        { code: "cap_15", priceInr: 12000, maxActiveVacancies: 15, validityDays: 30 },
      ],
    },
    {
      // quota_topup (B2): refill applicant-visibility views on an EXISTING active plan
      // ("view more → pay more"). Priced at the same per-view anchor as the posting tiers
      // (standard ₹1000/10 = ₹100/view; pro ₹2500/30 ≈ ₹83/view) so a top-up never
      // undercuts buying the plan. Ops-editable; the service reads the grant, never a
      // hardcoded number. Added views ride the plan's existing validity window.
      kind: "quota_topup",
      code: "quota_topup",
      tiers: [
        { code: "topup_10", priceInr: 1000, additionalVisibilityQuota: 10 },
        { code: "topup_30", priceInr: 2500, additionalVisibilityQuota: 30 },
      ],
    },
    {
      // Managed Hiring (#2751 item 4; brief section 2 and 4B.9; register B2-31 to B2-33). Prepaid,
      // per job, GST extra: Standard ₹4,000 (₹4,720 with GST) for up to 5 vacancies, fresher to mid
      // level; Large ₹8,000 (₹9,440) for 6 to 10 vacancies or a job needing skilled workers. Both
      // aim for 5 phone-confirmed interested workers in 7 working days, with a free extension to day
      // 30. Above 10 vacancies there is no checkout (a callback request instead). The service never
      // promises a hire.
      //
      // NOT IN THE PAYER CATALOGUE: `PricingService.getPayerCatalog` drops this kind; the Managed
      // Hiring quote serves it, and only while `MANAGED_HIRING_ROLLOUT` is on for the company.
      // Working days are Monday to Saturday; `holidays` is empty (owner, 2026-11-18, #2931).
      kind: "managed_hiring",
      code: "managed_hiring",
      tiers: [
        { code: "standard", priceInr: 4000, targetCount: 5, workingDays: 7, extensionDays: 30 },
        { code: "large", priceInr: 8000, targetCount: 5, workingDays: 7, extensionDays: 30 },
      ],
      holidays: [],
    },
  ],
  offers: [],
  coupons: [],
});

/**
 * The boost tiers the payer portal OFFERS (ADR-0036 §7). The retired `all_candidates`
 * SKU is deliberately absent: it stays RESOLVABLE in `DEFAULT_CATALOG` above so a
 * historical `posting_boosts` receipt can still be priced (invariant #8), but it must
 * never appear on a buy screen again.
 *
 * Mirrors the `OFFERED_CREDIT_PACKS` precedent in `packages/db/src/credit-packs.ts`.
 */
export const OFFERED_BOOST_TIERS: readonly string[] = ["boost_7", "boost_15", "boost_30"];

/** The retired boost SKU — resolvable for history, never offered. */
export const RETIRED_BOOST_TIERS: readonly string[] = ["all_candidates"];
