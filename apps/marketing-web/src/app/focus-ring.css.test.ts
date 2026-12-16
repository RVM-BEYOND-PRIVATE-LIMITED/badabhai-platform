import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A button variant that draws its own box-shadow (the brand press edge) has the same specificity
 * as the global `:focus-visible` ring in the token layer and comes later, so it replaces the ring.
 * Until 16 Dec 2026 that hid keyboard focus on "Get the BadaBhai app", "Start hiring" and "See
 * full pricing". Every such variant must draw the ring itself when focused, with its edge.
 * (tests/browser/marketing.spec.ts checks the same three buttons in a real browser.)
 */
const CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "globals.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");
const RULES = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selector: m[1]!.trim().replace(/\s+/g, " "),
  body: m[2]!,
}));
const boxShadow = (body: string) =>
  /box-shadow\s*:\s*([^;]+);/.exec(body)?.[1]?.replace(/\s+/g, " ").trim() ?? null;

describe("keyboard focus on the marketing buttons", () => {
  const variants = RULES.filter(
    (r) => /^\.mkt-btn--[a-z-]+$/.test(r.selector) && boxShadow(r.body),
  );

  it("finds the variants that draw their own shadow", () => {
    expect(variants.map((r) => r.selector).sort()).toEqual([
      ".mkt-btn--primary",
      ".mkt-btn--secondary",
    ]);
  });

  it("each of them draws the focus ring with its press edge when focused", () => {
    for (const v of variants) {
      const focus = RULES.find((r) => r.selector === `${v.selector}:focus-visible`);
      expect(focus, `${v.selector}:focus-visible`).toBeDefined();
      expect(boxShadow(focus!.body)).toBe(`var(--ring-focus), ${boxShadow(v.body)}`);
    }
  });

  it("…and comes before the Shift Blue surfaces' ring, which still wins there", () => {
    const light = CSS.indexOf(".mkt-btn--primary:focus-visible");
    const ink = CSS.indexOf(".mkt-hero :focus-visible");
    expect(light).toBeGreaterThan(0);
    expect(ink).toBeGreaterThan(light);
  });
});
