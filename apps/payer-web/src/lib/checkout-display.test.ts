import { describe, expect, it } from "vitest";
import { DEFAULT_CATALOG } from "@badabhai/pricing";
import { readPackPriceLines } from "./live-catalog";
import { offeredCreditPacks } from "./pricing-config";
import { istDay, istLongDay } from "./ist-date";
import { checkoutModeFor } from "./checkout-mode";

/**
 * Play launch PL-K20 — what the Credits page shows before anyone pays:
 *  - P-04: each pack's GST line and validity, read from the catalogue's credit_pack tiers (the
 *    shared product schema drops them), onto the pack the tile draws;
 *  - P-48: dates in India time, not the server's UTC;
 *  - P-16: the buying mode is the API's checkout answer, the website's own setting only a fallback.
 */

const CATALOG_ANSWER = {
  products: [
    {
      kind: "credit_pack",
      code: "contact_unlock",
      tiers: [
        {
          code: "pack_50",
          priceInr: 999,
          credits: 50,
          windowDays: 14,
          validityDays: 365,
          price: { display: "₹999 plus GST (₹1,179)" },
        },
        {
          code: "pack_200",
          priceInr: 2999,
          credits: 200,
          windowDays: 14,
          validityDays: null,
          price: { display: "₹2,999 plus GST (₹3,539)" },
        },
        { code: "pack_odd", credits: 5 }, // neither line: nothing kept
        { credits: 5 }, // no code: skipped, never fatal
      ],
    },
    { kind: "posting", code: "posting", tiers: "not an array" }, // another kind: ignored
  ],
};

describe("readPackPriceLines — the credit_pack lines beside the shared schema (P-04)", () => {
  it("keeps each tier's display line and validity by tier code, skipping what does not fit", () => {
    const lines = readPackPriceLines(CATALOG_ANSWER)!;
    expect([...lines.keys()]).toEqual(["pack_50", "pack_200"]);
    expect(lines.get("pack_50")).toEqual({ display: "₹999 plus GST (₹1,179)", validityDays: 365 });
    expect(lines.get("pack_200")).toEqual({
      display: "₹2,999 plus GST (₹3,539)",
      validityDays: null,
    });
  });

  it("an answer with no such lines is null — the tile works the GST out itself", () => {
    expect(readPackPriceLines({ products: [] })).toBeNull();
    expect(readPackPriceLines(null)).toBeNull();
    expect(
      readPackPriceLines({ products: [{ kind: "credit_pack", tiers: [{ code: "x" }] }] }),
    ).toBeNull();
  });
});

describe("offeredCreditPacks — the lines ride onto the pack the tile draws", () => {
  const product = DEFAULT_CATALOG.products.find(
    (p) => p.kind === "credit_pack" && p.code === "contact_unlock",
  )!;
  const codes = product.kind === "credit_pack" ? product.tiers.map((t) => t.code) : [];

  it("a pack with a line carries its display and validity; one without carries neither", () => {
    const [first, second] = codes;
    const packs = offeredCreditPacks({
      products: DEFAULT_CATALOG.products,
      prices: null,
      packPrices: new Map([[first!, { display: "₹1 plus GST (₹2)", validityDays: 90 }]]),
    });
    const a = packs.find((p) => p.code === first)!;
    expect(a.priceDisplay).toBe("₹1 plus GST (₹2)");
    expect(a.validityDays).toBe(90);
    if (second) {
      const b = packs.find((p) => p.code === second)!;
      expect(b).not.toHaveProperty("priceDisplay");
      expect(b).not.toHaveProperty("validityDays");
    }
  });

  it("no lines at all leaves the packs exactly as before", () => {
    const before = offeredCreditPacks({ products: DEFAULT_CATALOG.products, prices: null });
    for (const p of before) {
      expect(p).not.toHaveProperty("priceDisplay");
      expect(p).not.toHaveProperty("validityDays");
    }
  });
});

describe("India dates (P-48)", () => {
  it("a purchase at 00:30 IST is that IST day, not the UTC day before", () => {
    // 2026-12-08T19:00Z is 00:30 on 9 Dec in India.
    expect(istDay("2026-12-08T19:00:00Z")).toBe("2026-12-09");
    expect(istLongDay("2026-12-08T19:00:00Z")).toBe("09 Dec 2026");
    // Late evening IST stays on its own day.
    expect(istDay("2026-12-09T18:00:00Z")).toBe("2026-12-09");
  });

  it("a value that is not a date is echoed, never 'Invalid Date'", () => {
    expect(istDay("soon")).toBe("soon");
    expect(istLongDay("")).toBe("");
  });
});

describe("checkoutModeFor — the API's checkout answer decides (P-16)", () => {
  it("the API's answer wins over the website's setting, either way", () => {
    expect(checkoutModeFor("real", false)).toBe("real");
    expect(checkoutModeFor("free", true)).toBe("free");
    expect(checkoutModeFor("none", true)).toBe("none");
  });

  it("an older API with no answer falls back to the website's setting", () => {
    expect(checkoutModeFor(undefined, true)).toBe("real");
    expect(checkoutModeFor(undefined, false)).toBe("free");
  });
});
