import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_CATALOG } from "@badabhai/pricing";
import type { Capacity } from "../../../lib/contracts";
import type { PayerSession } from "../../../lib/auth/types";

/**
 * /plans — Plans & capacity, the ONE home of Hiring capacity (2026-10-01).
 *
 * /capacity used to be a second page carrying the same tiles, the same capacity panel and the
 * same per-posting table; it is now a redirect to `/plans#hiring-capacity` (its own test). The
 * render cases its page test pinned are pinned HERE, on the page that renders them:
 *  - AT CAPACITY derives from the REAL enforcement-engine count (`activeVacancies >= allowance`),
 *    at / above / below the boundary, with the "live from the enforcement engine" note;
 *  - a capacity read FAILURE is the neutral, retryable error state — never the error detail;
 *  - the cached-pricing note shows only when the live catalog is unavailable, and the Hiring
 *    capacity panel still renders;
 *  - the per-posting table's empty state, the DS spine, and the faceless / no-oracle guardrails;
 *  - the Hiring capacity SECTION carries the anchor /capacity redirects to;
 *  - COMPANY-ONLY: an agent is sent to the dashboard before anything is read; the session gate
 *    runs first.
 * Rendered through React's server renderer; the two client children are inert markers.
 */

const EMPLOYER: PayerSession = {
  payerId: "11111111-1111-4111-8111-111111111111",
  displayLabel: "Acme Manufacturing",
  role: "employer",
  status: "active",
};

const requirePayer = vi.fn<() => Promise<PayerSession>>();
const getOrgRole = vi.fn<(s: unknown) => "owner" | "recruiter">();
const getCapacity = vi.fn<() => Promise<Capacity>>();
const getLiveCatalog = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});

vi.mock("../../../lib/auth", () => ({ requirePayer: () => requirePayer() }));
vi.mock("../../../lib/auth/org-roles", () => ({ getOrgRole: (s: unknown) => getOrgRole(s) }));
vi.mock("../../../lib/payer-api", () => ({ getCapacity: () => getCapacity() }));
vi.mock("../../../lib/live-catalog", () => ({ getLiveCatalog: () => getLiveCatalog() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));
vi.mock("next/link", async () => {
  const React = await vi.importActual<typeof ReactModule>("react");
  return {
    default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) =>
      React.createElement("a", { href, className }, children),
    // Every in-app link is a PortalLink, whose pending cue reads the link's status (idle here).
    useLinkStatus: () => ({ pending: false }),
  };
});
vi.mock("../../../components/retry-button", async () => {
  const React = await vi.importActual<typeof ReactModule>("react");
  return { RetryButton: () => React.createElement("button", { type: "button" }, "Retry") };
});
vi.mock("../capacity/capacity-panel", async () => {
  const React = await vi.importActual<typeof ReactModule>("react");
  return {
    CapacityPanel: (p: { currentAllowance?: number | null; tiers?: unknown }) =>
      React.createElement("div", {
        "data-stub": "capacity-panel",
        "data-allowance": String(p.currentAllowance),
        "data-tiers": JSON.stringify(p.tiers),
      }),
  };
});

const { default: PlansPage, dynamic } = await import("./page");

function capacity(over: Partial<Capacity> = {}): Capacity {
  return {
    payerId: EMPLOYER.payerId,
    activeVacancies: 0,
    activeVacancyAllowance: 10,
    applicantQuotaTotal: 0,
    applicantQuotaUsed: 0,
    postings: [],
    ...over,
  };
}

async function html(): Promise<string> {
  return renderToStaticMarkup((await PlansPage()) as ReactElement);
}
/** Visible text, tags stripped and whitespace collapsed (entities as rendered). */
const textOf = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&rsquo;/g, "’")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
/** The markup of the element that opens with `openTag`, up to (not incl.) the next `until`. */
function between(markup: string, openTag: string, until: string): string {
  const start = markup.indexOf(openTag);
  expect(start, openTag).toBeGreaterThanOrEqual(0);
  const end = markup.indexOf(until, start + openTag.length);
  return markup.slice(start, end < 0 ? undefined : end);
}
/** Every `<a href>` in the markup, with its visible text. */
const links = (markup: string) =>
  Array.from(markup.matchAll(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g), (m) => ({
    href: m[1]!,
    text: textOf(m[2]!).trim(),
  }));

beforeEach(() => {
  requirePayer.mockReset().mockResolvedValue(EMPLOYER);
  getOrgRole.mockReset().mockReturnValue("owner");
  getCapacity.mockReset().mockResolvedValue(capacity());
  getLiveCatalog.mockReset().mockResolvedValue({ products: DEFAULT_CATALOG.products, live: true });
  redirect.mockClear();
});

describe("/plans — the gates run before any read", () => {
  it("is force-dynamic", () => {
    expect(dynamic).toBe("force-dynamic");
  });

  it("no session: the gate's own redirect, and nothing is read", async () => {
    requirePayer.mockRejectedValue(new Error("NEXT_REDIRECT /login"));
    await expect(PlansPage()).rejects.toThrow("NEXT_REDIRECT /login");
    expect(getLiveCatalog).not.toHaveBeenCalled();
    expect(getCapacity).not.toHaveBeenCalled();
  });

  it("COMPANY-ONLY: an agent is sent to the dashboard before anything is read", async () => {
    requirePayer.mockResolvedValue({ ...EMPLOYER, role: "agent" });
    await expect(PlansPage()).rejects.toThrow("NEXT_REDIRECT /dashboard");
    expect(redirect).toHaveBeenCalledWith("/dashboard");
    expect(getLiveCatalog).not.toHaveBeenCalled();
    expect(getCapacity).not.toHaveBeenCalled();
  });

  it("a company is not redirected", async () => {
    await html();
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("/plans — AT CAPACITY derives from the REAL count", () => {
  it("shows the At-capacity alert when activeVacancies === allowance (the boundary)", async () => {
    getCapacity.mockResolvedValue(capacity({ activeVacancies: 10, activeVacancyAllowance: 10 }));
    const out = await html();
    expect(textOf(out)).toContain("At capacity");
    expect(textOf(out)).toContain("will be paused until you add capacity");
    // The DS warning alert, not an ad-hoc card + badge.
    expect(out).toContain('class="alert alert--warning"');
  });

  it("shows it when activeVacancies EXCEEDS the allowance", async () => {
    getCapacity.mockResolvedValue(capacity({ activeVacancies: 12, activeVacancyAllowance: 10 }));
    expect(textOf(await html())).toContain("At capacity");
  });

  it("does NOT show it below the allowance", async () => {
    getCapacity.mockResolvedValue(capacity({ activeVacancies: 9, activeVacancyAllowance: 10 }));
    const out = await html();
    expect(textOf(out)).not.toContain("At capacity");
    expect(out).not.toContain("alert--warning");
  });

  it("the count shown is the live active_plan_count (4 / 10), with the enforcement-engine note", async () => {
    getCapacity.mockResolvedValue(capacity({ activeVacancies: 4, activeVacancyAllowance: 10 }));
    const text = textOf(await html());
    expect(text).toContain("4 / 10");
    expect(text.toLowerCase()).toContain("concurrent count from config");
  });
});

describe("/plans — degraded reads", () => {
  it("a failed capacity read is the neutral, retryable DS error state — never the detail", async () => {
    getCapacity.mockRejectedValue(new Error("payer_id forbidden: secret backend reason"));
    const out = await html();
    expect(out).toContain('class="state state--error"');
    expect(textOf(out)).toContain("Service unavailable");
    // UI revamp P6 (axe heading-order): the page's next heading under its <h1>, not a skipped h3.
    expect(out).toMatch(/<h2 class="state__title"[^>]*>Service unavailable<\/h2>/);
    expect(out).toContain(">Retry</button>");
    expect(out).not.toContain("secret backend reason");
    expect(out).not.toMatch(/\bforbidden\b/i);
  });

  it("an unavailable live catalog shows the cached-pricing note — and the capacity panel still renders", async () => {
    getLiveCatalog.mockResolvedValue({ products: DEFAULT_CATALOG.products, live: false });
    const out = await html();
    expect(textOf(out)).toMatch(/cached pricing/i);
    expect(out).toContain('data-stub="capacity-panel"');
  });

  it("a live catalog shows no cached-pricing note", async () => {
    expect(textOf(await html())).not.toMatch(/cached pricing/i);
  });
});

describe("/plans — Hiring capacity is ONE section, the target of /capacity", () => {
  it("the section carries the anchor id and holds the capacity panel", async () => {
    const out = await html();
    // (`anchor-target`: the fragment lands below the sticky header — a11y-foundations · 7.)
    const section = between(
      out,
      '<section class="plans-card anchor-target" id="hiring-capacity">',
      "</section>",
    );
    expect(textOf(section)).toMatch(/Hiring Capacity/i);
    expect(section).toContain('data-stub="capacity-panel"');
    // …exactly one capacity panel on the page.
    expect(out.match(/data-stub="capacity-panel"/g)).toHaveLength(1);
  });
});

describe("/plans — the page spine and the per-posting table", () => {
  it("renders the DS spine (a top-level head with no back link) and none of the retired names", async () => {
    const out = await html();
    for (const cls of [
      'class="page-head"',
      'class="page-head__title"',
      'class="page-head__sub"',
      'class="plans-stats"',
      'class="plans-card"',
      'class="plans-note"',
    ]) {
      expect(out, cls).toContain(cls);
    }
    expect(out).not.toContain("page-back");
    for (const retired of ["capacity-page", "capacity-section", "capacity-state", "capacity-empty"]) {
      expect(out, retired).not.toContain(retired);
    }
  });

  it("NO posting rows is a real empty state — and no page-level New posting CTA", async () => {
    const out = await html();
    expect(textOf(out)).toContain("No active postings yet");
    expect(textOf(out)).toContain("You haven’t published a posting yet");
    // The ONE "New posting" door is the empty state's own link (one label per destination,
    // #2581) — never a page-level CTA.
    expect(links(out).filter((l) => l.text === "New posting")).toEqual([
      { href: "/postings/new", text: "New posting" },
    ]);
    expect(out.match(/<a [^>]*>/g)!.filter((a) => a.includes('href="/postings/new"'))).toEqual([
      expect.stringContaining("plans-empty__link"),
    ]);
  });

  it("each row's role opens that POSTING (a title always opens the details — F12); faceless", async () => {
    getCapacity.mockResolvedValue(
      capacity({
        activeVacancies: 1,
        postings: [
          {
            postingId: "bbbb2222-0000-4000-8000-000000000001",
            roleTitle: "CNC Machinist",
            status: "open",
            vacancyBand: "6-20",
            applicantsUsed: 2,
            applicantQuota: 10,
          },
        ],
      }),
    );
    const out = await html();
    expect(links(out)).toContainEqual({
      href: "/postings/bbbb2222-0000-4000-8000-000000000001",
      text: "CNC Machinist",
    });
    // Applicants are reached through the posting's own "Applicants" action, never its title.
    expect(links(out).filter((l) => l.href.endsWith("/applicants"))).toEqual([]);
    expect(textOf(out)).not.toMatch(/phone|\bemail\b|\+?\d{7,}/i);
  });
});

/**
 * Review N2: a capacity tier at or below the current allowance grants nothing (`greatest()`), so the
 * panel must know the allowance to show such a tier as included. The page already reads it (GET
 * /payer/capacity) — it hands that same figure down; no second read. A failed read hands down null.
 */
describe("/plans — the capacity panel gets the allowance the page read", () => {
  it("passes the live allowance from the capacity read", async () => {
    getCapacity.mockResolvedValue(capacity({ activeVacancies: 2, activeVacancyAllowance: 15 }));
    const out = await html();
    expect(out).toContain('data-allowance="15"');
    expect(getCapacity).toHaveBeenCalledTimes(1);
  });

  it("passes null when the capacity read failed (the panel then cannot rule a tier out)", async () => {
    getCapacity.mockRejectedValue(new Error("capacity down"));
    expect(await html()).toContain('data-allowance="null"');
  });
});

/**
 * #2085 — every price on Plans & capacity is the price the tier is CHARGED (`prices[]`), so a tile
 * and the purchase it leads to cannot disagree. An active offer strikes the list price on the tile;
 * the capacity panel is handed the charged price (it shows and sends that one number). With no
 * `prices[]` (an older API) the catalog prices show, nothing struck. (The API applies no offer to a
 * credit pack today — charge-price.ts — so the pack offer below pins the rendering, not a rule.)
 */
describe("/plans — #2085: the tiles and the capacity panel carry the charged price", () => {
  type Row = {
    productCode: string;
    tierCode: string;
    basePriceInr: number;
    priceInr: number;
    discountInr: number;
    offer: { code: string; endsAt: string } | null;
  };
  /** Every DEFAULT_CATALOG tier at list, with `offers` (tier code → charged price) applied. */
  const prices = (offers: Record<string, number>): Row[] =>
    DEFAULT_CATALOG.products.flatMap((p) =>
      p.tiers.map((t) => {
        const price = offers[t.code] ?? t.priceInr;
        return {
          productCode: p.code,
          tierCode: t.code,
          basePriceInr: t.priceInr,
          priceInr: price,
          discountInr: t.priceInr - price,
          offer: price < t.priceInr ? { code: "DIWALI", endsAt: "2026-11-01T00:00:00.000Z" } : null,
        };
      }),
    );
  const panelTiers = (markup: string) => {
    const m = markup.match(/data-tiers="([^"]*)"/);
    expect(m).not.toBeNull();
    return JSON.parse(m![1]!.replace(/&quot;/g, '"')) as Array<Record<string, unknown>>;
  };

  it("under offers: the credit tile strikes the list price; the panel gets the offer price + the list price", async () => {
    getLiveCatalog.mockResolvedValue({
      products: DEFAULT_CATALOG.products,
      prices: prices({ pack_standard: 1200, cap_15: 9000 }),
      live: true,
    });
    const out = await html();
    expect(out).toContain('<s class="price-was">₹1,599</s>');
    expect(textOf(out)).toContain("₹1,200");
    expect(out.match(/class="price-was"/g)).toHaveLength(1); // only the offered pack
    // #2102 — beside the struck figure, WHEN it comes back. One deadline, on the offered pack
    // only, as a day (no time of day reaches the DOM).
    expect(out.match(/class="price-offer"/g)).toHaveLength(1);
    expect(textOf(out)).toContain("offer ends 2026-11-01");
    expect(panelTiers(out)).toEqual([
      { code: "cap_5", priceInr: 5000, maxActiveVacancies: expect.any(Number) },
      {
        code: "cap_15",
        priceInr: 9000,
        listPriceInr: 12000,
        offerEndsAt: "2026-11-01T00:00:00.000Z",
        maxActiveVacancies: expect.any(Number),
      },
    ]);
  });

  it("no prices[] (an older API): the catalog prices, nothing struck", async () => {
    getLiveCatalog.mockResolvedValue({ products: DEFAULT_CATALOG.products, prices: null, live: true });
    const out = await html();
    expect(out).not.toContain("price-was");
    expect(out).not.toContain("price-offer"); // #2102 — nothing struck ⇒ no deadline either
    expect(textOf(out)).toContain("₹1,599");
    expect(panelTiers(out)).toEqual([
      { code: "cap_5", priceInr: 5000, maxActiveVacancies: expect.any(Number) },
      { code: "cap_15", priceInr: 12000, maxActiveVacancies: expect.any(Number) },
    ]);
  });
});

describe("/plans — landmarks (#2588, W8: axe passes on the page)", () => {
  it("the side column is a NAMED complementary landmark: the shell's rail is an aside too, and two unnamed ones cannot be told apart", async () => {
    const asides = Array.from((await html()).matchAll(/<aside\b[^>]*>/g), (m) => m[0]);
    expect(asides).toEqual([
      '<aside class="plans-col plans-col--side" aria-label="Posting plans and quota">',
    ]);
  });
});
