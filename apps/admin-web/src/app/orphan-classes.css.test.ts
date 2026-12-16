import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { globalsCss, rules, stripComments } from "../../test/css-rules";

/**
 * Class names a component renders with no rule behind them. Nothing in the toolchain links a
 * className to the stylesheet (see UI-1 in globals.css), so an orphan passes every gate and draws
 * the browser default. Two did, until 16 Dec 2026:
 *   - `className="input"` on 36 fields in 6 screens (the staff posting form, job admin fields, the
 *     audience choice, online interview, waivers): browser-default fields. The console's field is
 *     `.field__input`.
 *   - `btn--secondary` on the reach-case and refund-order buttons: no variant colours at all.
 * This pins the two families those came from: every `btn--*` a component names has a rule, and
 * no field is classed plain `input`.
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Every class name a selector in globals.css mentions. */
const STYLED = new Set(
  rules(stripComments(globalsCss()), true).flatMap((r) =>
    [...r.selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1]),
  ),
);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/** Every class token in a file's string `className`s (plain strings and template text). */
function classTokens(source: string): string[] {
  const values = [...source.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)].map(
    (m) => m[1] ?? m[2] ?? "",
  );
  return values.flatMap((v) => v.replace(/\$\{[^}]*\}/g, " ").split(/\s+/)).filter(Boolean);
}

const FILES = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path),
  tokens: classTokens(readFileSync(path, "utf8")),
}));

describe("no orphaned class names", () => {
  it("reads the console's components", () => {
    expect(FILES.length).toBeGreaterThan(100);
  });

  it("every button variant a component names has a rule in globals.css", () => {
    const missing = FILES.flatMap(({ path, tokens }) =>
      tokens
        .filter((t) => /^btn--[a-z-]+$/.test(t))
        .filter((t) => !STYLED.has(t))
        .map((t) => `${path}: ${t}`),
    );
    expect(missing).toEqual([]);
  });

  it("no field is classed plain `input` — the console's field is `.field__input`", () => {
    const plain = FILES.filter(({ tokens }) => tokens.includes("input")).map(({ path }) => path);
    expect(plain).toEqual([]);
  });
});
