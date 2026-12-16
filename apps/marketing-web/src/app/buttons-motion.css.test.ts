import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decl, parseRules, stripComments, tokenValue } from "../../test/css-rules";
import type { Rule } from "../../test/css-rules";

/**
 * UI revamp P5 (plan: "Buttons in 4 kinds and 3 heights. Motion on the new curve; the hero
 * entrance capped at 200ms and 8px. No hover lift on cards that cannot be clicked. Section
 * spacing on the 8px grid."). The browser half is tests/browser/marketing.spec.ts.
 */
const here = dirname(fileURLToPath(import.meta.url));
const CSS = stripComments(readFileSync(join(here, "globals.css"), "utf8"));
const RULES = parseRules(CSS);
const TOKENS = readFileSync(
  join(here, "..", "..", "..", "..", "packages", "design-tokens", "tokens.css"),
  "utf8",
);
const MOTION = "@media (prefers-reduced-motion: no-preference)";

function rule(selector: string, at = ""): Rule {
  const found = RULES.filter((r) => r.selector === selector && r.at === at);
  expect(found, `${at} ${selector}`).toHaveLength(1);
  return found[0]!;
}
const px = (name: string) => Number.parseFloat(tokenValue(TOKENS, name) ?? "NaN");

describe("buttons: four kinds, three heights", () => {
  it("the heights are the control tokens: sm, md (the default) and lg", () => {
    expect(decl(rule(".mkt-btn"), "min-height")).toBe("var(--control-md)");
    expect(decl(rule(".mkt-btn--sm"), "min-height")).toBe("var(--control-sm)");
    expect(decl(rule(".mkt-btn--lg"), "min-height")).toBe("var(--control-lg)");
  });

  it("the kinds are primary, secondary, tertiary and ink-outline (secondary on Shift Blue)", () => {
    for (const kind of ["primary", "secondary", "tertiary", "ink-outline"]) {
      expect(decl(rule(`.mkt-btn--${kind}`), "background"), kind).not.toBeNull();
      expect(decl(rule(`.mkt-btn--${kind}:hover`), "background"), `${kind}:hover`).not.toBeNull();
    }
    // Tertiary is text only: no fill and no border until hovered.
    expect(decl(rule(".mkt-btn--tertiary"), "background")).toBe("transparent");
    expect(decl(rule(".mkt-btn--tertiary"), "border-color")).toBe("transparent");
  });
});

describe("motion", () => {
  it("the hero cards enter in 200ms over at most 8px", () => {
    const float = decl(rule(".mkt-theatre__float", MOTION), "animation");
    expect(float).toBe("mkt-rise var(--duration-base) var(--ease-enter) both");
    expect(px("--duration-base")).toBe(200);
    expect(CSS).toMatch(
      /@keyframes mkt-rise\s*\{\s*from\s*\{[^}]*translateY\(var\(--motion-rise\)\)/,
    );
    expect(px("--motion-rise")).toBeLessThanOrEqual(8);
  });

  it("no animation on the page runs longer than --duration-base", () => {
    const animations = RULES.map((r) => decl(r, "animation")).filter((a): a is string => !!a);
    expect(animations.length).toBeGreaterThan(5);
    for (const a of animations) {
      expect(a, a).not.toMatch(/--duration-(slow|slower|sheet|count|celebrate)\b/);
    }
  });
});

describe("no hover lift on cards that cannot be clicked", () => {
  it("the trust, price and art cards have no hover rule at all", () => {
    const hovers = RULES.filter((r) => r.selector.includes(":hover")).map((r) => r.selector);
    for (const card of [".mkt-trust-card", ".mkt-price-card", ".mkt-art-card"]) {
      expect(
        hovers.filter((s) => s.includes(card)),
        card,
      ).toEqual([]);
    }
  });
});

describe("section spacing on the 8px grid", () => {
  it("no padding, margin or gap scales with the viewport width (a vw value lands between steps)", () => {
    const spacing = /^(padding|margin|gap|row-gap|column-gap)(-|$)/;
    for (const r of RULES) {
      for (const part of r.body.split(";")) {
        const colon = part.indexOf(":");
        if (colon < 0 || !spacing.test(part.slice(0, colon).trim())) continue;
        expect(part.slice(colon + 1), `${r.at} ${r.selector}`).not.toMatch(/\d(\.\d+)?vw/);
      }
    }
  });

  it("a section's padding steps from 64px to 96px on a desktop", () => {
    expect(decl(rule(":root"), "--mkt-section-pad")).toBe("var(--space-10)");
    expect(decl(rule(":root", "@media (min-width: 960px)"), "--mkt-section-pad")).toBe(
      "var(--space-12)",
    );
    expect(px("--space-10")).toBe(64);
    expect(px("--space-12")).toBe(96);
  });

  it("the hero's padding is on the grid at every width", () => {
    expect(decl(rule(".mkt-hero"), "padding-block")).toBe("var(--space-9) var(--space-11)");
    expect(decl(rule(".mkt-hero", "@media (min-width: 960px)"), "padding-block")).toBe(
      "var(--space-10) var(--space-12)",
    );
  });
});
