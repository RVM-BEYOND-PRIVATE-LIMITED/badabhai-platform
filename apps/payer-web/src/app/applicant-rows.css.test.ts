import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decl, parseRules, stripComments } from "../../test/css-rules";
import type { Rule } from "../../test/css-rules";

/**
 * UI revamp P4b (decision D6) — on a desktop (1024px and up) an applicant card (a posting's
 * applicants, the Applied inbox, and the all-candidates search, which share `.applicant`) is a
 * compact row: everything in one column on the left, the spend / reveal band as a column on the
 * right instead of a band under everything. Phones and tablets keep the stacked card. The browser
 * half is tests/browser/payer.spec.ts (a card under 260px at 1440, the band right of the head).
 */
const here = dirname(fileURLToPath(import.meta.url));
const RULES = parseRules(stripComments(readFileSync(join(here, "globals.css"), "utf8")));
const DESKTOP = "@media (min-width: 1024px)";

function rule(selector: string, at = DESKTOP): Rule {
  const found = RULES.filter((r) => r.selector === selector && r.at === at);
  expect(found, `${at} ${selector}`).toHaveLength(1);
  return found[0]!;
}

describe("applicant rows on a desktop", () => {
  it("the card is two columns: the content, then a capped column for the unlock band", () => {
    const card = rule(".applicant");
    expect(decl(card, "grid-template-columns")).toBe("minmax(0, 1fr) minmax(15rem, 20rem)");
    expect(decl(card, "row-gap")).toBe("0");
    expect(decl(rule(".applicant > *"), "grid-column")).toBe("1");
  });

  it("the unlock band is the right column, bled to the card's edges with a divider on its left", () => {
    const band = rule(".applicant > .applicant__contact");
    expect(decl(band, "grid-column")).toBe("2");
    expect(decl(band, "grid-row")).toBe("1 / span 8");
    expect(decl(band, "border-top")).toBe("0");
    expect(decl(band, "border-inline-start")).toBe(
      "var(--border-hairline) solid var(--border-default)",
    );
  });

  it("the facts read as one wrapping line of label/value pairs", () => {
    expect(decl(rule(".applicant__facts"), "display")).toBe("flex");
    expect(decl(rule(".applicant__facts"), "flex-wrap")).toBe("wrap");
    expect(decl(rule(".applicant__fact"), "display")).toBe("flex");
  });

  it("phones and tablets keep the stacked card (the base rules are untouched)", () => {
    const card = rule(".applicant", "");
    expect(decl(card, "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(decl(rule(".applicant__contact", ""), "border-top")).toBe(
      "var(--border-hairline) solid var(--border-default)",
    );
  });
});
