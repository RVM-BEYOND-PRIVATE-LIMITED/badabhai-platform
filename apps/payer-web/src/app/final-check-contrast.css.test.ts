import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decl, parseRules, stripComments } from "../../test/css-rules";
import type { Rule } from "../../test/css-rules";

/**
 * UI revamp P6 (the final check) — the contrast failures an axe pass found on every page, light
 * and ink, at 1440px and 390px:
 *
 * - /postings/new under the ink theme: the "Build posting with AI" banner and the green "100%
 *   Free" card painted raw paper steps (--navy-50, --green-50) that do not flip, so their white
 *   titles read at 1.12:1. They now use the status tints, which equal those steps on paper.
 * - /postings/new on paper: muted text on those tints (4.43:1) and a live hint drawn in the
 *   disabled colour.
 * - /plans under the ink theme: the #8a5b0a links and the --green-600 "enabled" line (2.98:1).
 */
const here = dirname(fileURLToPath(import.meta.url));
const RULES = parseRules(stripComments(readFileSync(join(here, "globals.css"), "utf8")));

function rule(selector: string): Rule {
  const found = RULES.filter((r) => r.selector === selector && r.at === "");
  expect(found, selector).toHaveLength(1);
  return found[0]!;
}

describe("the posting wizard's tinted cards flip with the theme", () => {
  it("the AI banner and the green card paint the status tints, not raw paper steps", () => {
    expect(decl(rule(".mw-ai"), "background")).toBe("var(--info-tint)");
    expect(decl(rule(".mw-mini--green"), "background")).toBe("var(--success-tint)");
  });

  it("their small text is secondary, not muted, and the preview hint is not the disabled colour", () => {
    expect(decl(rule(".mw-ai__sub"), "color")).toBe("var(--text-secondary)");
    expect(decl(rule(".mw-mini__sub"), "color")).toBe("var(--text-secondary)");
    expect(decl(rule(".mw-preview__hint"), "color")).toBe("var(--text-muted)");
  });

  it("under the ink theme the green card's border and figure follow the ink palette", () => {
    expect(decl(rule('[data-theme="ink"] .mw-mini--green'), "border-color")).toBe(
      "var(--border-subtle)",
    );
    expect(decl(rule('[data-theme="ink"] .mw-mini--green .mw-mini__meta'), "color")).toBe(
      "var(--green-300)",
    );
  });
});

describe("plans under the ink theme", () => {
  it("the plans links take the accent and the enabled line the light green", () => {
    expect(
      decl(
        rule(
          '[data-theme="ink"] .plans-stat__link, [data-theme="ink"] .plans-card__link, [data-theme="ink"] .plans-empty__link',
        ),
        "color",
      ),
    ).toBe("var(--text-accent)");
    expect(decl(rule('[data-theme="ink"] .plans-plan__enabled'), "color")).toBe("var(--green-300)");
  });
});
