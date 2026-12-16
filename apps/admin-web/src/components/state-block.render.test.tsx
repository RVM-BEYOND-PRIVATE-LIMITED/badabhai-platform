import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StateBlock } from "./state-block";
import { Skeleton, SkeletonRows } from "./skeleton";
import { decl, globalsCss, rules } from "../../test/css-rules";

/**
 * UI revamp P1b — the console's one state block and its loading placeholders. They write the
 * markup 179 screens write by hand (`.state`, `__icon`, `__title`, `__body`, `__actions`) and the
 * `.skeleton` bars the drawer and the bank compose, so every class they emit must have a rule.
 */
const CSS = globalsCss();
const SELECTORS = new Set(
  rules(CSS, true).flatMap((r) => [...r.selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1])),
);
const classesIn = (html: string) =>
  [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)).filter(Boolean);

describe("StateBlock", () => {
  it("draws an empty state: badge, heading, body and actions, in the hand-written order", () => {
    const html = renderToStaticMarkup(
      <StateBlock icon="users" title="No members yet" actions={<a href="/x">Invite</a>}>
        Invites appear here until they accept.
      </StateBlock>,
    );
    expect(html).toBe(
      '<div class="state">' +
        '<span class="state__icon" aria-hidden="true"><i class="ph-fill ph-users" aria-hidden="true"></i></span>' +
        '<h3 class="state__title">No members yet</h3>' +
        '<p class="state__body">Invites appear here until they accept.</p>' +
        '<div class="state__actions"><a href="/x">Invite</a></div>' +
        "</div>",
    );
  });

  it("an error is `.state--error`; a one-line row is `.state--row`; the role is the caller's", () => {
    const html = renderToStaticMarkup(
      <StateBlock tone="error" layout="row" role="alert" icon="warning-circle">
        <strong>AI calls are unavailable</strong> — a fault on our side.
      </StateBlock>,
    );
    expect(html).toContain('<div class="state state--error state--row" role="alert">');
    expect(html).not.toContain("state__title");
  });

  it("takes the page's heading level and an id for a labelled region", () => {
    const html = renderToStaticMarkup(
      <StateBlock title="Could not load" titleAs="h2" titleId="ac-failed" />,
    );
    expect(html).toBe(
      '<div class="state"><h2 class="state__title" id="ac-failed">Could not load</h2></div>',
    );
  });

  it("every class it can emit has a rule in globals.css", () => {
    const html = renderToStaticMarkup(
      <StateBlock tone="error" layout="row" icon="warning-circle" title="t" actions={<span />}>
        b
      </StateBlock>,
    );
    for (const c of classesIn(html).filter((c) => !c.startsWith("ph"))) {
      expect(SELECTORS.has(c), c).toBe(true);
    }
  });

  it("a glyph in a stacked block draws at the md icon size", () => {
    const rule = rules(CSS).find(
      (r) => r.selector === ".state:not(.state--row) .state__icon:has(> .ph-fill)",
    );
    expect(decl(rule!.body, "font-size")).toBe("var(--icon-size-md)");
  });
});

describe("Skeleton and SkeletonRows", () => {
  it("one bar is `.skeleton`, with the variant's width class, hidden from assistive tech", () => {
    expect(renderToStaticMarkup(<Skeleton />)).toBe(
      '<span class="skeleton" aria-hidden="true"></span>',
    );
    expect(renderToStaticMarkup(<Skeleton variant="title" />)).toBe(
      '<span class="skeleton skeleton--title" aria-hidden="true"></span>',
    );
  });

  it("a loading list is ONE status region that names what loads; its bars are hidden", () => {
    const html = renderToStaticMarkup(
      <SkeletonRows rows={2} columns={3} label="Loading companies" />,
    );
    expect(html.startsWith('<div class="skeleton-rows" role="status" aria-busy="true">')).toBe(
      true,
    );
    expect(html).toContain('<span class="sr-only">Loading companies</span>');
    expect(html.match(/class="skeleton-rows__row" aria-hidden="true"/g)).toHaveLength(2);
    expect(html.match(/class="skeleton"/g)).toHaveLength(6);
  });

  it("rows sit at the grid's row height and hairline; every class has a rule", () => {
    const row = rules(CSS).find((r) => r.selector === ".skeleton-rows__row");
    expect(decl(row!.body, "min-block-size")).toBe("var(--row-h)");
    expect(decl(row!.body, "border-block-end")).toBe("var(--border-hairline) solid var(--divider)");
    for (const c of classesIn(renderToStaticMarkup(<SkeletonRows />))) {
      expect(SELECTORS.has(c), c).toBe(true);
    }
  });

  it("the sheen still stops under reduced motion", () => {
    const still = rules(CSS, true).find(
      (r) =>
        r.selector === ".skeleton::after" &&
        r.atRules.join() === "@media (prefers-reduced-motion: reduce)",
    );
    expect(decl(still!.body, "animation")).toBe("none");
  });
});
