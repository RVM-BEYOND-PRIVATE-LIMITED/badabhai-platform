import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { decl, parseRules, stripComments } from "../../../test/css-rules";
import type { Rule } from "../../../test/css-rules";
import { Button, Skeleton, SkeletonList, StateBlock } from "./index";

/**
 * UI revamp P1b — the portal's buttons settle on FOUR kinds (primary, secondary, ghost, danger),
 * the older `tonal` and `success` kept as aliases; and the DS gains the empty / error state block
 * and the loading skeletons, so a screen stops writing them by hand.
 */
const here = dirname(fileURLToPath(import.meta.url));
const DS = parseRules(
  stripComments(readFileSync(join(here, "..", "..", "styles", "ds-components.css"), "utf8")),
);
const GLOBALS = parseRules(
  stripComments(readFileSync(join(here, "..", "..", "app", "globals.css"), "utf8")),
);

function rule(rules: Rule[], selector: string, at = ""): Rule {
  const found = rules.filter((r) => r.selector === selector && r.at === at);
  expect(found, `${at} ${selector}`).toHaveLength(1);
  return found[0]!;
}
const STYLED = new Set(
  [...DS, ...GLOBALS].flatMap((r) => [...r.selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1])),
);
const classesIn = (html: string) =>
  [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)).filter(Boolean);

describe("four button kinds; tonal and success are aliases", () => {
  it("success draws as primary and tonal as secondary, rule for rule", () => {
    for (const [kind, alias] of [
      ["primary", "success"],
      ["secondary", "tonal"],
    ] as const) {
      for (const state of ["", ":hover", ":active"]) {
        rule(DS, `.bb-btn--${kind}${state}, .bb-btn--${alias}${state}`);
      }
      // …and no rule paints the alias on its own any more.
      expect(DS.filter((r) => r.selector === `.bb-btn--${alias}`)).toEqual([]);
    }
  });

  it("danger is muted at rest (tint, danger text, no shadow) and solid on hover or focus", () => {
    const rest = rule(DS, ".bb-btn--danger");
    expect(decl(rest, "background")).toBe("var(--danger-tint)");
    expect(decl(rest, "color")).toBe("var(--danger)");
    expect(decl(rest, "box-shadow")).toBe("none");
    const solid = rule(DS, ".bb-btn--danger:is(:hover, :focus-visible)");
    expect(decl(solid, "background")).toBe("var(--danger)");
    expect(decl(solid, "color")).toBe("var(--text-inverse)");
    expect(decl(rule(DS, ".bb-btn--danger:active"), "background")).toBe("var(--danger-press)");
  });

  it("ink rests on the light red, and the solid states still win (they come after it)", () => {
    const ink = rule(DS, '[data-theme="ink"] .bb-btn--danger');
    expect(decl(ink, "color")).toBe("var(--red-300)");
    const at = (sel: string) => DS.findIndex((r) => r.selector === sel && r.at === "");
    expect(at('[data-theme="ink"] .bb-btn--danger')).toBeLessThan(
      at(".bb-btn--danger:is(:hover, :focus-visible)"),
    );
    expect(at('[data-theme="ink"] .bb-btn--danger')).toBeLessThan(at(".bb-btn--danger:active"));
  });

  it("no white-text override reaches a button any more (success is navy on yellow)", () => {
    const whiteText = DS.filter(
      (r) => decl(r, "color") === "var(--text-inverse)" && r.selector.includes(".bb-btn--"),
    ).map((r) => r.selector);
    expect(whiteText).toEqual([
      ".bb-btn--danger:is(:hover, :focus-visible)",
      ".bb-btn--danger:active",
    ]);
  });

  it("the Button still emits the alias class it was given, so nothing that targets it breaks", () => {
    expect(renderToStaticMarkup(<Button variant="success">Pay</Button>)).toContain(
      "bb-btn--success",
    );
    expect(renderToStaticMarkup(<Button variant="tonal">More</Button>)).toContain("bb-btn--tonal");
  });
});

describe("StateBlock", () => {
  it("draws the portal's `.state` markup: badge, heading, body, actions", () => {
    expect(
      renderToStaticMarkup(
        <StateBlock icon="users" title="No members yet" actions={<a href="/team">Invite</a>}>
          Invites appear here until they accept.
        </StateBlock>,
      ),
    ).toBe(
      '<div class="state">' +
        '<span class="state__icon" aria-hidden="true"><i class="ph-fill ph-users" aria-hidden="true"></i></span>' +
        '<h3 class="state__title">No members yet</h3>' +
        '<p class="state__body">Invites appear here until they accept.</p>' +
        '<div class="state__actions"><a href="/team">Invite</a></div>' +
        "</div>",
    );
  });

  it("an error is `.state--error`, takes the caller's role and heading level", () => {
    const out = renderToStaticMarkup(
      <StateBlock tone="error" role="alert" titleAs="h2" title="We couldn't load your team" />,
    );
    expect(out).toBe(
      '<div class="state state--error" role="alert"><h2 class="state__title">We couldn&#x27;t load your team</h2></div>',
    );
  });

  it("every class it emits has a rule", () => {
    const out = renderToStaticMarkup(
      <StateBlock tone="error" icon="warning-circle" title="t" actions={<span />}>
        b
      </StateBlock>,
    );
    for (const c of classesIn(out).filter((c) => !c.startsWith("ph"))) {
      expect(STYLED.has(c), c).toBe(true);
    }
  });
});

describe("Skeleton and SkeletonList", () => {
  it("one bar per shape, hidden from assistive tech", () => {
    expect(renderToStaticMarkup(<Skeleton />)).toBe(
      '<span class="bb-skeleton bb-skeleton--line" aria-hidden="true"></span>',
    );
    expect(renderToStaticMarkup(<Skeleton shape="block" />)).toContain("bb-skeleton--block");
  });

  it("a loading list is ONE status region that names what loads; its rows are hidden", () => {
    const out = renderToStaticMarkup(<SkeletonList rows={3} label="Loading your postings" />);
    expect(out.startsWith('<div class="bb-skeleton-list" role="status" aria-busy="true">')).toBe(
      true,
    );
    expect(out).toContain('<span class="sr-only">Loading your postings</span>');
    expect(out.match(/class="bb-skeleton-list__row" aria-hidden="true"/g)).toHaveLength(3);
    for (const c of classesIn(out)) expect(STYLED.has(c), c).toBe(true);
  });

  it("the sheen sweeps once per --duration-shimmer and stops under reduced motion", () => {
    expect(decl(rule(DS, ".bb-skeleton::after"), "animation")).toBe(
      "bb-skeleton-sheen var(--duration-shimmer) var(--ease-in-out) infinite",
    );
    expect(decl(rule(DS, ".bb-skeleton"), "background")).toBe("var(--skeleton-base)");
    expect(
      decl(rule(DS, ".bb-skeleton::after", "@media (prefers-reduced-motion: reduce)"), "animation"),
    ).toBe("none");
  });
});
