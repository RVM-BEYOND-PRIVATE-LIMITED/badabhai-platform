import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decl, parseRules, stripComments } from "../../test/css-rules";
import type { Rule } from "../../test/css-rules";

/**
 * UI revamp P4 (decision D6) — on a desktop (1024px and up) /postings is ONE list of compact rows:
 * the role, its status and its two page links on the first line, the facts under them, the
 * lifecycle buttons on the right. Phones and tablets keep the cards (W3-B). The browser half is
 * tests/browser/payer.spec.ts (a row under 100px at 1440, its buttons inside it).
 */
const here = dirname(fileURLToPath(import.meta.url));
const RULES = parseRules(stripComments(readFileSync(join(here, "globals.css"), "utf8")));
const DESKTOP = "@media (min-width: 1024px)";

function rule(selector: string, at = DESKTOP): Rule {
  const found = RULES.filter((r) => r.selector === selector && r.at === at);
  expect(found, `${at} ${selector}`).toHaveLength(1);
  return found[0]!;
}

describe("/postings rows on a desktop", () => {
  it("the list is one bordered surface; rows are flat bands with a hairline between them", () => {
    const list = rule(".postings-page .postings-list");
    expect(decl(list, "gap")).toBe("0");
    expect(decl(list, "overflow")).toBe("hidden");
    const row = rule(".postings-page .postings-list > .posting-card");
    expect(decl(row, "grid-template-columns")).toBe("minmax(0, 1fr) auto");
    expect(decl(row, "box-shadow")).toBe("none");
    expect(
      decl(rule(".postings-page .postings-list > .posting-card + .posting-card"), "border-top"),
    ).toBe("var(--border-hairline) solid var(--border-subtle)");
  });

  it("the role and its links share the first line; the facts and any result band follow", () => {
    const main = rule(".postings-page .posting-card__main");
    expect(decl(main, "grid-template-areas")?.replace(/\s+/g, " ")).toBe(
      '"head links" "meta meta" "live live"',
    );
    expect(decl(rule(".postings-page .posting-card__links"), "grid-area")).toBe("links");
    expect(decl(rule(".postings-page .posting-card__main > [aria-live]"), "grid-area")).toBe(
      "live",
    );
  });

  it("the buttons sit on the right with no divider above them", () => {
    const actions = rule(".postings-page .posting-card__actions");
    expect(decl(actions, "border-top")).toBe("0");
    expect(decl(actions, "justify-items")).toBe("end");
  });

  it("phones keep the card layout (the W3-B base rules are untouched)", () => {
    expect(decl(rule(".postings-page .posting-card", ""), "grid-template-columns")).toBe(
      "minmax(0, 1fr)",
    );
  });
});
