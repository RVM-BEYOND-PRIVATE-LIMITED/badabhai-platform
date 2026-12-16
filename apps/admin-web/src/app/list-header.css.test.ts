import { describe, expect, it } from "vitest";
import { decl, globalsCss, rules } from "../../test/css-rules";

const NESTED = rules(globalsCss(), true);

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

/** UI revamp P2d — a desktop filter bar is one row: the fields share it, Apply keeps its width. */
describe("one row of filters on a desktop", () => {
  const BAR = ".filters:has(> .filters__actions):not(:has(> .bank-filters__more))";
  const inDesktop = (selector: string) => {
    const r = NESTED.find(
      (x) => x.selector === selector && x.atRules.join() === "@media (min-width: 1024px)",
    );
    expect(r, selector).toBeDefined();
    return r!.body;
  };

  it("lays the bar out as a wrapping row, ends aligned", () => {
    expect(decl(inDesktop(BAR), "display")).toBe("flex");
    expect(decl(inDesktop(BAR), "flex-wrap")).toBe("wrap");
    expect(decl(inDesktop(BAR), "align-items")).toBe("flex-end");
  });

  it("fields share the row; Apply takes only its own width; More filters takes a whole line", () => {
    expect(decl(inDesktop(`${BAR} > .field`), "flex")).toBe("1 1 12rem");
    expect(decl(inDesktop(`${BAR} > .filters__actions`), "flex")).toBe("0 0 auto");
    expect(decl(inDesktop(`${BAR} > .filters__more`), "flex-basis")).toBe("100%");
  });
});

/** UI revamp P2d — a row menu's panel reads as a menu, and its button's tooltip keeps away. */
describe("row menu items", () => {
  it("everyday actions are start-aligned, borderless lines with the sunken fill on hover", () => {
    expect(decl(top(".row-menu__panel .row-actions"), "align-items")).toBe("stretch");
    const item = top(".row-menu__panel :is(.btn--ghost, .btn--secondary)");
    expect(decl(item, "justify-content")).toBe("flex-start");
    expect(decl(item, "background")).toBe("transparent");
    expect(decl(item, "border-color")).toBe("transparent");
    expect(
      decl(
        top(".row-menu__panel :is(.btn--ghost, .btn--secondary):hover:not(:disabled)"),
        "background",
      ),
    ).toBe("var(--surface-sunken)");
  });

  it("an unavailable item is muted text, not a filled block", () => {
    const off = top(".row-menu__panel :is(.btn--ghost, .btn--secondary):disabled");
    expect(decl(off, "background")).toBe("transparent");
    expect(decl(off, "color")).toBe("var(--text-muted)");
  });

  it("the button's tooltip is hidden while its panel is open", () => {
    expect(decl(top('.row-menu [aria-expanded="true"] > .bb-icon-tip'), "display")).toBe("none");
  });
});
