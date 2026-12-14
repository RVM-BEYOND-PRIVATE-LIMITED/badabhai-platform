import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import ts from "typescript";

/**
 * EVERY CATCH LETS A NAVIGATION THROUGH (#3178).
 *
 * `redirect()` and `notFound()` work by throwing. The shared API caller (lib/payer-http.ts) sends a
 * company whose registration is unfinished to /onboarding by calling `redirect()` from inside the
 * request — so a page, action or component that wraps an API call in a catch-all `try { … } catch
 * { fallback }` used to eat that redirect and render its fallback ("couldn't load") instead. The
 * same is true of the sign-in redirect and Next's own dynamic-rendering signals.
 *
 * So every catch around awaited work hands those signals back before doing anything else, through
 * lib/navigation-signal.ts. This suite makes forgetting it impossible:
 *  - every `try { … await … } catch (e) { … }` either STARTS with `rethrowNavigation(e)` or ENDS
 *    with `throw e` (it already re-throws everything it doesn't handle);
 *  - every promise handler `.catch((e) => …)` / `.then(ok, (e) => …)` does the same, so a handler
 *    with no parameter or an expression body (`.catch(() => null)`) is a finding.
 * A `.catch(value)` whose argument is not a function (Zod's `.catch(null)` fallback) is not a promise
 * handler and is not counted. Read from the syntax tree, so a comment or a string never counts.
 * Whole `src/`, test files excluded.
 */
const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = (f: string) => relative(srcRoot, f).replace(/\\/g, "/");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p) : [p];
  });
}

const HELPER = "lib/navigation-signal.ts";
const RETHROW = "rethrowNavigation";

/**
 * Handlers that may keep a catch-all — each keyed by file and the start of the call it guards, and
 * each with WHY. Keep it short: a new entry needs a reason a reviewer would accept.
 */
const MAY_SWALLOW: ReadonlyArray<{ file: string; startsWith: string; why: string }> = [
  {
    file: "app/onboarding/page.tsx",
    startsWith: "getCompanyProfile().catch(",
    why:
      "the onboarding page is where the registration redirect lands, and GET /payer/company-profile " +
      "is exempt from that gate, so this read never redirects; a failed read shows the empty form",
  },
];

function sourceOf(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/** Whether `node` awaits something itself — an await inside a nested function does not count. */
function awaitsDirectly(node: ts.Node): boolean {
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (ts.isAwaitExpression(n) || (ts.isForOfStatement(n) && n.awaitModifier)) {
      found = true;
      return;
    }
    if (ts.isFunctionLike(n)) return;
    ts.forEachChild(n, walk);
  };
  walk(node);
  return found;
}

function startsWithRethrow(block: ts.Block, name: string): boolean {
  const first = block.statements[0];
  return (
    first !== undefined &&
    ts.isExpressionStatement(first) &&
    ts.isCallExpression(first.expression) &&
    ts.isIdentifier(first.expression.expression) &&
    first.expression.expression.text === RETHROW &&
    first.expression.arguments.length === 1 &&
    ts.isIdentifier(first.expression.arguments[0]!) &&
    (first.expression.arguments[0] as ts.Identifier).text === name
  );
}

function endsWithThrow(block: ts.Block, name: string): boolean {
  const last = block.statements[block.statements.length - 1];
  return (
    last !== undefined &&
    ts.isThrowStatement(last) &&
    last.expression !== undefined &&
    ts.isIdentifier(last.expression) &&
    last.expression.text === name
  );
}

function passesThrough(block: ts.Block, name: string | null): boolean {
  return name !== null && (startsWithRethrow(block, name) || endsWithThrow(block, name));
}

type Finding = { file: string; line: number; text: string };

/** The catch-alls in one source file that could swallow a navigation signal. */
function findSwallowers(sf: ts.SourceFile, file: string): Finding[] {
  const found: Finding[] = [];
  const at = (n: ts.Node): Finding => ({
    file,
    line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
    text: n.getText(sf).split("\n")[0]!.trim(),
  });
  const allowed = (call: ts.CallExpression): boolean =>
    MAY_SWALLOW.some((a) => a.file === file && call.getText(sf).startsWith(a.startsWith));

  const checkHandler = (call: ts.CallExpression, handler: ts.Expression | undefined): void => {
    if (!handler || !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) return;
    const param = handler.parameters[0];
    const name = param && ts.isIdentifier(param.name) ? param.name.text : null;
    const ok = ts.isBlock(handler.body) && passesThrough(handler.body, name);
    if (!ok && !allowed(call)) found.push(at(call));
  };

  const walk = (n: ts.Node): void => {
    if (ts.isTryStatement(n) && n.catchClause && awaitsDirectly(n.tryBlock)) {
      const binding = n.catchClause.variableDeclaration;
      const name = binding && ts.isIdentifier(binding.name) ? binding.name.text : null;
      if (!passesThrough(n.catchClause.block, name)) found.push(at(n.catchClause));
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression.name.text;
      if (method === "catch") checkHandler(n, n.arguments[0]);
      if (method === "then" && n.arguments.length >= 2) checkHandler(n, n.arguments[1]);
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return found;
}

function scan(): Finding[] {
  return files(srcRoot)
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts"))
    .filter((f) => rel(f) !== HELPER)
    .flatMap((f) => findSwallowers(sourceOf(f), rel(f)));
}

function check(code: string, file = "fixture.ts"): Finding[] {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return findSwallowers(sf, file);
}

describe("every catch lets a navigation through (#3178)", () => {
  it("no catch in src/ swallows a redirect, a not-found or a rendering signal", () => {
    const findings = scan().map((f) => `${f.file}:${f.line}  ${f.text}`);
    expect(
      findings,
      `Start these catches with \`${RETHROW}(err)\` (lib/navigation-signal.ts):\n${findings.join("\n")}`,
    ).toEqual([]);
  });

  it("every allowlisted handler still exists (an entry for a call that is gone must be removed)", () => {
    for (const a of MAY_SWALLOW) {
      const code = readFileSync(join(srcRoot, a.file), "utf8");
      expect(code, `${a.file} — ${a.why}`).toContain(a.startsWith);
      expect(a.why.length).toBeGreaterThan(40);
    }
  });

  describe("the checker itself", () => {
    it("flags a catch-all around awaited work", () => {
      expect(
        check(`async function f() { try { await g(); } catch { return null; } }`),
      ).toHaveLength(1);
      expect(
        check(`async function f() { try { await g(); } catch (e) { log(e); return null; } }`),
      ).toHaveLength(1);
    });

    it("accepts a catch that starts by handing navigation back", () => {
      expect(
        check(
          `async function f() { try { await g(); } catch (e) { rethrowNavigation(e); return null; } }`,
        ),
      ).toEqual([]);
    });

    it("accepts a catch that re-throws what it does not handle", () => {
      expect(
        check(
          `async function f() { try { await g(); } catch (e) { if (is404(e)) return null; throw e; } }`,
        ),
      ).toEqual([]);
    });

    it("rejects a rethrow of the wrong value", () => {
      expect(
        check(
          `async function f() { try { await g(); } catch (e) { rethrowNavigation(x); return null; } }`,
        ),
      ).toHaveLength(1);
      expect(
        check(`async function f() { try { await g(); } catch (e) { throw new Error("x"); } }`),
      ).toHaveLength(1);
    });

    it("ignores a try with no await of its own (an await in a nested function does not count)", () => {
      expect(check(`function f() { try { JSON.parse(s); } catch { return null; } }`)).toEqual([]);
      expect(
        check(`function f() { try { run(async () => { await g(); }); } catch { return null; } }`),
      ).toEqual([]);
    });

    it("counts for-await as awaited work", () => {
      expect(
        check(`async function f() { try { for await (const x of it) use(x); } catch { return; } }`),
      ).toHaveLength(1);
    });

    it("flags a promise handler that swallows, and accepts one that hands navigation back", () => {
      expect(check(`const a = g().catch(() => null);`)).toHaveLength(1);
      expect(check(`const a = g().catch((e) => null);`)).toHaveLength(1);
      expect(check(`const a = g().then(ok, () => null);`)).toHaveLength(1);
      expect(check(`const a = g().catch((e) => { rethrowNavigation(e); return null; });`)).toEqual(
        [],
      );
      expect(
        check(`const a = g().catch(function (e) { if (is404(e)) return null; throw e; });`),
      ).toEqual([]);
    });

    it("does not count a non-function .catch argument (a schema fallback)", () => {
      expect(check(`const s = z.string().nullable().catch(null);`)).toEqual([]);
    });

    it("lets an allowlisted call keep its catch-all, only in its own file", () => {
      const code = `const p = await getCompanyProfile().catch(() => null);`;
      expect(check(code, "app/onboarding/page.tsx")).toEqual([]);
      expect(check(code, "app/elsewhere/page.tsx")).toHaveLength(1);
    });
  });
});
