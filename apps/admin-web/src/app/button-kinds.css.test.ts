import { describe, expect, it } from "vitest";
import { decl, globalsCss, rules } from "../../test/css-rules";

/**
 * UI revamp P1b — the console's buttons settle on FOUR kinds: primary, secondary, tertiary (the
 * brief's "ghost": no fill or border until hover) and danger (destructive: muted at rest, solid on
 * hover). `.btn--ghost`, the old name of the bordered button, stays and draws exactly as
 * `.btn--secondary` does, so the 109 files that use it change name only as the revamp reaches them.
 */
const ALL = rules(globalsCss(), true);
const top = (selector: string) => {
  const found = ALL.filter((r) => r.atRules.length === 0 && r.selector === selector);
  expect(found.length, selector).toBeGreaterThan(0);
  return found[found.length - 1]!.body;
};

describe("secondary — a neutral surface, a 1px border, a clean hover fill", () => {
  it("is one rule with its old name `.btn--ghost`, so both draw the same", () => {
    const rest = top(".btn--secondary, .btn--ghost");
    expect(decl(rest, "background")).toBe("var(--surface-card)");
    expect(decl(rest, "color")).toBe("var(--text-primary)");
    expect(decl(rest, "border-color")).toBe("var(--border-default)");
    const hover = top(".btn--secondary:hover:not(:disabled), .btn--ghost:hover:not(:disabled)");
    expect(decl(hover, "background")).toBe("var(--surface-sunken)");
    expect(decl(hover, "border-color")).toBe("var(--border-strong)");
  });

  it("no other top-level rule paints either name, so the two cannot drift apart", () => {
    const painted = ALL.filter(
      (r) =>
        r.atRules.length === 0 &&
        /^\.btn--(ghost|secondary)(:|$)/.test(r.selector) &&
        !r.selector.includes(","),
    );
    expect(painted.map((r) => r.selector)).toEqual([]);
  });

  it("on the navy toast it keeps no fill of its own and hovers on the navy step", () => {
    const rest = top(".toast .btn--ghost, .toast .btn--secondary");
    expect(decl(rest, "background")).toBe("transparent");
    expect(decl(rest, "border-color")).toBe("var(--text-on-ink-muted)");
    const hover = top(
      ".toast .btn--ghost:hover:not(:disabled), .toast .btn--secondary:hover:not(:disabled)",
    );
    expect(decl(hover, "background")).toBe("var(--surface-ink-hover)");
  });
});

describe("tertiary — the brief's ghost: nothing until hover", () => {
  it("has no fill and no border at rest, and the sunken fill on hover", () => {
    const rest = top(".btn--tertiary");
    expect(decl(rest, "background")).toBe("transparent");
    expect(decl(rest, "border-color")).toBe("transparent");
    expect(decl(rest, "color")).toBe("var(--text-secondary)");
    const hover = top(".btn--tertiary:hover:not(:disabled)");
    expect(decl(hover, "background")).toBe("var(--surface-sunken)");
    expect(decl(hover, "color")).toBe("var(--text-primary)");
  });
});

describe("danger (destructive) — muted at rest, solid on hover, focus and press", () => {
  it("rests on the danger tint with danger text, no edge", () => {
    const rest = top(".btn--danger");
    expect(decl(rest, "background")).toBe("var(--danger-tint)");
    expect(decl(rest, "color")).toBe("var(--danger)");
    expect(decl(rest, "border-color")).toBe("transparent");
  });

  it("turns solid on hover or keyboard focus, and presses to the deeper step", () => {
    const solid = top(".btn--danger:is(:hover, :focus-visible):not(:disabled)");
    expect(decl(solid, "background")).toBe("var(--danger)");
    expect(decl(solid, "color")).toBe("var(--text-inverse)");
    expect(decl(solid, "border-color")).toBe("var(--danger-press)");
    const press = top(".btn--danger:active:not(:disabled)");
    expect(decl(press, "background")).toBe("var(--danger-press)");
    expect(decl(press, "color")).toBe("var(--text-inverse)");
  });

  it("ink takes the light end of the red ramp for its resting text, as `.alert--danger` does", () => {
    expect(decl(top('[data-theme="ink"] .btn--danger'), "color")).toBe("var(--red-300)");
    expect(decl(top('[data-theme="ink"] .alert--danger'), "--alert-tone")).toBe("var(--red-300)");
  });
});
