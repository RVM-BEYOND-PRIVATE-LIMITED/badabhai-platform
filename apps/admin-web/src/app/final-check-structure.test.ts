import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * UI revamp P6 (final check) — two page-structure faults the axe sweep found, pinned at the source
 * so a new page cannot bring them back.
 *
 *  - The root layout's first tab stop is "Skip to content" → `#main`. The portal shell's `<main>`
 *    carries that id; the sign-in pages (login, forgot password, invite, campus finish) render
 *    their own `<main>` without it, so the skip link went nowhere on exactly the pages a
 *    keyboard user meets first. Every `<main>` in the app is the skip target.
 *  - A page-level error state sat as an `<h3>` straight under the page's `<h1>` (axe
 *    heading-order). `.state__title` styles both levels alike, so the level is free to be right.
 */
const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = (f: string) => relative(srcRoot, f).replace(/\\/g, "/");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [full] : [];
  });
}

describe("the skip link always has a target", () => {
  it("every <main> in the app is #main", () => {
    const mains = sources(srcRoot).flatMap((file) =>
      // A JSX element opens its own line; a `<main>` in a comment does not.
      [...readFileSync(file, "utf8").matchAll(/^\s*<main\b[^>]*>/gm)].map((m) => ({
        file: rel(file),
        tag: m[0].trim(),
      })),
    );
    // The shell and the four sign-in pages, at least: a rename must not make this vacuous.
    expect(mains.length).toBeGreaterThanOrEqual(5);
    for (const { file, tag } of mains) expect(tag, file).toContain('id="main"');
  });

  it("the root layout's skip link points at it", () => {
    expect(readFileSync(join(srcRoot, "app", "layout.tsx"), "utf8")).toContain('href="#main"');
  });
});

describe("a page-level error state is the next heading under the page title", () => {
  it.each([
    ["app/(portal)/alerts/page.tsx", "alerts-error-heading"],
    ["app/(portal)/empty-feed/page.tsx", "empty-feed-error-heading"],
    ["app/(portal)/funnel/page.tsx", "funnel-error-heading"],
  ])("%s", (file, id) => {
    const source = readFileSync(join(srcRoot, file), "utf8");
    expect(source).toContain(`<h2 className="state__title" id="${id}">`);
    expect(source).not.toContain(`<h3 className="state__title" id="${id}">`);
  });
});
