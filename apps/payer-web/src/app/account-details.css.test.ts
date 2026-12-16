import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decl, parseRules, stripComments } from "../../test/css-rules";
import type { Rule } from "../../test/css-rules";

/**
 * UI revamp P4c (plan P4: "/account becomes a two-column details panel with Edit in its header").
 * On a desktop "Your details" puts its two sections side by side and each read-only fact list
 * takes two label / value pairs per line; the company logo is its preview beside its controls;
 * on a phone a head's action takes its own row under the prose. "Edit details" moving into the
 * head is markup (company-profile-panel.test.tsx). The browser half is
 * tests/browser/payer.spec.ts.
 */
const here = dirname(fileURLToPath(import.meta.url));
const RULES = parseRules(stripComments(readFileSync(join(here, "globals.css"), "utf8")));
const DESKTOP = "@media (min-width: 1024px)";
const PHONE = "@media (max-width: 600px)";

function rule(selector: string, at = DESKTOP): Rule {
  const found = RULES.filter((r) => r.selector === selector && r.at === at);
  expect(found, `${at} ${selector}`).toHaveLength(1);
  return found[0]!;
}

describe("/account on a desktop", () => {
  it("'Your details' is two columns, with Save and the result band under both", () => {
    const form = rule(".account-page .account-form");
    expect(decl(form, "display")).toBe("grid");
    expect(decl(form, "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
    expect(decl(form, "max-width")).toBe("none");
    expect(decl(rule(".account-page .account-form > :not(.form__section)"), "grid-column")).toBe(
      "1 / -1",
    );
  });

  it("a read-only fact list takes two label / value pairs per line", () => {
    const kv = rule(".account-page .panel__body > .kv");
    expect(decl(kv, "grid-template-columns")).toBe("repeat(2, max-content minmax(0, 1fr))");
  });

  it("phones and tablets keep one pair per line (the shared kv rule is untouched)", () => {
    expect(decl(rule(".kv", ""), "grid-template-columns")).toBe("minmax(8rem, max-content) 1fr");
  });
});

describe("/account at every width", () => {
  it("the logo preview sits beside its controls, which wrap under it where the row is narrow", () => {
    const row = rule(".account-page .company-logo", "");
    expect(decl(row, "display")).toBe("flex");
    expect(decl(row, "flex-wrap")).toBe("wrap");
    expect(decl(rule(".account-page .company-logo__controls", ""), "flex")).toBe(
      "1 1 var(--space-14)",
    );
  });

  it("on a phone a head's action takes its own row under the prose", () => {
    const actions = rule(
      ".account-page .panel__head:has(> .panel__text + .panel__actions) > .panel__actions",
      PHONE,
    );
    expect(decl(actions, "flex-basis")).toBe("100%");
  });
});
