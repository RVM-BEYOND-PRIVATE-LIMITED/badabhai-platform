import { describe, expect, it } from "vitest";
import { decl, globalsCss, rules } from "../../test/css-rules";

/**
 * UI revamp P2b — a LIST page's header is compact: its summary cards are one metric strip (one
 * row on a desktop: Companies' six tiles at 1440px), and the dashboard keeps its full cards.
 */
const ALL = rules(globalsCss());
const top = (selector: string) => {
  const r = ALL.find((x) => x.selector === selector);
  expect(r, selector).toBeDefined();
  return r!.body;
};

describe("the metric strip on a list page", () => {
  it("packs narrower tiles closer, so six fit one row at a desktop width", () => {
    const strip = top(".page--list .summary-strip");
    expect(decl(strip, "grid-template-columns")).toBe(
      "repeat(auto-fit, minmax(min(9.5rem, 100%), 1fr))",
    );
    expect(decl(strip, "gap")).toBe("var(--space-2)");
  });

  it("tiles are tighter and the figure a step down from the dashboard's KPI size", () => {
    expect(decl(top(".page--list .summary-card"), "padding")).toBe("var(--space-3) var(--space-4)");
    expect(decl(top(".page--list .summary-card__value"), "font-size")).toBe("var(--text-xl)");
    // The dashboard's cards are untouched: the base rules still carry their own sizes.
    expect(decl(top(".summary-card__value"), "font-size")).toBe("var(--ui-kpi-size)");
    expect(decl(top(".summary-strip"), "grid-template-columns")).toBe(
      "repeat(auto-fit, minmax(min(var(--summary-card-min), 100%), 1fr))",
    );
  });
});
