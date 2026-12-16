import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decl, parseRules, stripComments } from "../../test/css-rules";
import type { Rule } from "../../test/css-rules";

/**
 * UI revamp P5b — the CSS half of product-pages.test.tsx: /employers, /workers and /pricing on
 * the home page's section shell, and a price table that reads on a phone.
 */
const here = dirname(fileURLToPath(import.meta.url));
const RAW = readFileSync(join(here, "globals.css"), "utf8");
const CSS = stripComments(RAW);
const RULES = parseRules(CSS);
const DESKTOP = "@media (min-width: 960px)";
const PHONE = "@media (max-width: 599px)";

function rule(selector: string, at = ""): Rule {
  const found = RULES.filter((r) => r.selector === selector && r.at === at);
  expect(found, `${at} ${selector}`).toHaveLength(1);
  return found[0]!;
}

describe("product pages", () => {
  it("the copy and its card sit side by side on a desktop, stacked below it", () => {
    expect(decl(rule(".mkt-page__grid"), "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(decl(rule(".mkt-page__grid", DESKTOP), "grid-template-columns")).toBe(
      "minmax(0, 1.04fr) minmax(0, 0.96fr)",
    );
    // The grid gap spaces the head from the card, so the head drops its own margin there.
    expect(decl(rule(".mkt-page__grid > .mkt-section__head"), "margin-bottom")).toBe("0");
  });

  it("the pricing notes are three cards in a row on a desktop", () => {
    expect(decl(rule(".mkt-page__cards", DESKTOP), "grid-template-columns")).toBe(
      "repeat(3, minmax(0, 1fr))",
    );
  });

  it("the product-page block spaces with tokens only: no px, rem or vw", () => {
    const start = RAW.indexOf("PRODUCT PAGES");
    const end = RAW.indexOf("FOOTER (content and links");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = stripComments(RAW.slice(RAW.lastIndexOf("/*", start), RAW.lastIndexOf("/*", end)))
      // Breakpoints are widths by nature; only the declarations must be tokens.
      .replace(/@media[^{]*/g, "");
    expect(block).not.toMatch(/\d(px|rem|vw)\b/);
  });

  it("a phone number never breaks across lines in a card", () => {
    expect(decl(rule('.mkt-page-card a[href^="tel:"]'), "white-space")).toBe("nowrap");
  });
});

describe("price table", () => {
  it("prices line up: tabular figures, one line on a desktop", () => {
    const price = rule(".mkt-price-table td:nth-child(2)");
    expect(decl(price, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(price, "white-space")).toBe("nowrap");
  });

  it("on a phone each row is a card: the item and price side by side, the details below", () => {
    expect(decl(rule(".mkt-price-table tr", PHONE), "display")).toBe("grid");
    expect(decl(rule(".mkt-price-table td:nth-child(3)", PHONE), "grid-column")).toBe("1 / -1");
    // The header row is hidden visually only (clipped, not display: none), so screen readers keep it.
    const head = rule(".mkt-price-table thead", PHONE);
    expect(decl(head, "clip-path")).toBe("inset(50%)");
    expect(decl(head, "display")).toBeNull();
  });
});

// UI revamp P6: `.mkt-legal p` out-ranked `.mkt-eyebrow`, so the policy pages' eyebrow pill was
// grey on Safety Yellow (4.48:1). Text on Safety Yellow is always Shift Blue.
describe("policy pages", () => {
  it("the eyebrow pill keeps Shift Blue text inside the policy-page shell", () => {
    expect(decl(rule(".mkt-legal .mkt-eyebrow"), "color")).toBe("var(--text-on-brand)");
    expect(decl(rule(".mkt-eyebrow"), "color")).toBe("var(--text-on-brand)");
  });
});
