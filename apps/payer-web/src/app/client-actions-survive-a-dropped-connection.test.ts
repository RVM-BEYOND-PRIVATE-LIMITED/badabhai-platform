import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import ts from "typescript";

/**
 * EVERY SERVER ACTION A BROWSER CALLS SURVIVES A DROPPED CONNECTION.
 *
 * A Server Action called from a client component is a `fetch` under the hood. When the request
 * never gets an answer (offline, a dropped mobile connection, a deploy mid-session), the browser's
 * promise REJECTS with `TypeError: Failed to fetch` — the action's own `{ ok: false }` results
 * never come back. Found by the UI revamp's final check (P6), which blocked every write: an
 * unguarded call left its button spinning for good (the row stayed busy), threw an uncaught error,
 * or — inside a transition — replaced the page with the error boundary and lost what was typed.
 *
 * So every call of an imported Server Action in a "use client" module is guarded where it is made:
 *  - inside the `try` of a `try … catch` in the same function (the catch starts with
 *    `rethrowNavigation(err)`, catch-lets-navigation-through.test.ts), or
 *  - with a rejection handler on its own promise chain (`.catch(…)` / `.then(ok, onRejected)`), or
 *  - handed to a caller that guards it, listed in HANDED_TO_A_GUARDED_CALLER with where and why.
 * An action passed straight to a JSX prop or to `useActionState` is a finding too: React would
 * throw its rejection to the error boundary.
 *
 * Read from the syntax tree. Server Action modules are the files that open with "use server";
 * imports are followed through relative paths and the `@/` alias. Test files are excluded.
 */
const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = (f: string) => relative(srcRoot, f).replace(/\\/g, "/");

/**
 * Calls that return the action's promise to a caller which catches it. Keyed by file and the
 * start of the call; each with WHY, naming the guarding caller. Keep it short.
 */
const SIGN_IN =
  "handed to reachPortal(), which catches a call that never answered and returns null (the form shows NO_CONNECTION)";
const CHAT =
  "handed to begin(), whose transition catches a call that never answered and shows the server_unreachable line";
const AGENCY_LIFECYCLE =
  "handed to runLifecycle() as `run`; it awaits run() in try…catch, frees the row and shows the network line";
const HANDED_TO_A_GUARDED_CALLER: ReadonlyArray<{ file: string; startsWith: string; why: string }> =
  [
    { file: "app/login/login-form.tsx", startsWith: "requestCodeAction(contact)", why: SIGN_IN },
    { file: "app/login/login-form.tsx", startsWith: "signupAction({", why: SIGN_IN },
    { file: "app/login/login-form.tsx", startsWith: "verifyCodeAction({", why: SIGN_IN },
    {
      file: "app/(portal)/postings/postings-manager.tsx",
      startsWith: "topUpQuotaAction({",
      why: "inside buyTopUp(), which only runs through run(); run() catches and shows server_unreachable on the row (the purchase key is kept for the retry)",
    },
    {
      file: "app/(portal)/postings/ai/new/job-posting-chat.tsx",
      startsWith: "startJobPostingChatAction(",
      why: CHAT,
    },
    {
      file: "app/(portal)/postings/ai/new/job-posting-chat.tsx",
      startsWith: "resumeJobPostingChatAction(",
      why: CHAT,
    },
    {
      file: "app/(portal)/postings/ai/new/job-posting-chat.tsx",
      startsWith: "sendJobPostingChatMessageAction(",
      why: CHAT,
    },
    {
      file: "app/(portal)/postings/ai/new/job-posting-chat.tsx",
      startsWith: "publishJobPostingChatAction(",
      why: CHAT,
    },
    {
      file: "app/(portal)/agency/dashboard/agency-jobs-manager.tsx",
      startsWith: "pauseAgencyJobAction(",
      why: AGENCY_LIFECYCLE,
    },
    {
      file: "app/(portal)/agency/dashboard/agency-jobs-manager.tsx",
      startsWith: "resumeAgencyJobAction(",
      why: AGENCY_LIFECYCLE,
    },
    {
      file: "app/(portal)/agency/dashboard/agency-jobs-manager.tsx",
      startsWith: "closeAgencyJobAction(",
      why: AGENCY_LIFECYCLE,
    },
  ];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p) : [p];
  });
}

function sourceOf(file: string, code = readFileSync(file, "utf8")): ts.SourceFile {
  return ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/** The module's directive ("use client" / "use server"), or null. */
function directiveOf(sf: ts.SourceFile): string | null {
  const first = sf.statements[0];
  return first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression)
    ? first.expression.text
    : null;
}

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(srcRoot, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  for (const c of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ])
    if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

type Finding = { file: string; line: number; text: string };

/** Whether `call` is guarded where it is made (a try in its own function, or a rejection handler). */
function guardedInPlace(call: ts.CallExpression): boolean {
  // A rejection handler on the call's own promise chain.
  let link: ts.Expression = call;
  while (
    ts.isPropertyAccessExpression(link.parent) &&
    ts.isCallExpression(link.parent.parent) &&
    link.parent.parent.expression === link.parent
  ) {
    const method = link.parent.name.text;
    const next = link.parent.parent;
    if (method === "catch" || (method === "then" && next.arguments.length >= 2)) return true;
    link = next;
  }
  // The try block of a try…catch, without leaving the function the call is made in.
  for (let n: ts.Node = call; n.parent && !ts.isFunctionLike(n); n = n.parent) {
    if (ts.isTryStatement(n.parent) && n.parent.tryBlock === n && n.parent.catchClause) return true;
  }
  return false;
}

/** The unguarded Server Action calls (and bare action props) in one client module. */
function findUnguarded(
  sf: ts.SourceFile,
  file: string,
  actionNames: ReadonlySet<string>,
): Finding[] {
  const found: Finding[] = [];
  const at = (n: ts.Node): Finding => ({
    file,
    line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
    text: n.getText(sf).split("\n")[0]!.trim(),
  });
  const handedOn = (call: ts.CallExpression): boolean =>
    HANDED_TO_A_GUARDED_CALLER.some(
      (h) => h.file === file && call.getText(sf).startsWith(h.startsWith),
    );

  const walk = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && actionNames.has(n.text)) {
      const parent = n.parent;
      if (ts.isCallExpression(parent) && parent.expression === n) {
        if (!guardedInPlace(parent) && !handedOn(parent)) found.push(at(parent));
      } else if (ts.isJsxExpression(parent)) {
        found.push(at(parent));
      } else if (
        ts.isCallExpression(parent) &&
        ts.isIdentifier(parent.expression) &&
        /^use(Action|Form)State$/.test(parent.expression.text)
      ) {
        found.push(at(parent));
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return found;
}

/** The local names a module imports from Server Action modules. */
function actionImports(sf: ts.SourceFile, file: string, isServerModule: (f: string) => boolean) {
  const names = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || st.importClause.isTypeOnly) continue;
    if (!ts.isStringLiteral(st.moduleSpecifier)) continue;
    const target = resolveImport(file, st.moduleSpecifier.text);
    if (target === null || !isServerModule(target)) continue;
    const bindings = st.importClause.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const el of bindings.elements) if (!el.isTypeOnly) names.add(el.name.text);
    if (st.importClause.name) names.add(st.importClause.name.text);
  }
  return names;
}

function scan(): Finding[] {
  const sources = files(srcRoot).filter(
    (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts"),
  );
  const parsed = new Map(sources.map((f) => [f, sourceOf(f)]));
  const serverModules = new Set(
    sources.filter((f) => directiveOf(parsed.get(f)!) === "use server"),
  );
  return sources
    .filter((f) => directiveOf(parsed.get(f)!) === "use client")
    .flatMap((f) => {
      const sf = parsed.get(f)!;
      const names = actionImports(sf, f, (t) => serverModules.has(t));
      return names.size === 0 ? [] : findUnguarded(sf, rel(f), names);
    });
}

function check(code: string, file = "fixture.tsx"): Finding[] {
  return findUnguarded(sourceOf(file, code), file, new Set(["saveAction"]));
}

describe("every Server Action a browser calls survives a dropped connection", () => {
  it("no client component calls a Server Action without a guard", () => {
    const findings = scan().map((f) => `${f.file}:${f.line}  ${f.text}`);
    expect(
      findings,
      `Guard these calls (try…catch starting with rethrowNavigation, or .catch):\n${findings.join("\n")}`,
    ).toEqual([]);
  });

  it("the scan finds the client modules that call actions (it is not vacuous)", () => {
    const sources = files(srcRoot).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const servers = sources.filter((f) => directiveOf(sourceOf(f)) === "use server");
    expect(servers.length).toBeGreaterThan(10);
    const callers = sources.filter((f) => {
      const sf = sourceOf(f);
      return (
        directiveOf(sf) === "use client" &&
        actionImports(sf, f, (t) => servers.includes(t)).size > 0
      );
    });
    expect(callers.length).toBeGreaterThan(20);
  });

  it("every listed hand-off still exists (an entry for a call that is gone must be removed)", () => {
    for (const h of HANDED_TO_A_GUARDED_CALLER) {
      expect(readFileSync(join(srcRoot, h.file), "utf8"), `${h.file} — ${h.why}`).toContain(
        h.startsWith,
      );
      expect(h.why.length).toBeGreaterThan(40);
    }
  });

  describe("the checker itself", () => {
    it("flags an awaited call with no try, and a fire-and-forget call", () => {
      expect(check(`async function f() { const r = await saveAction(x); }`)).toHaveLength(1);
      expect(check(`function f() { void saveAction(x).then(show); }`)).toHaveLength(1);
    });

    it("accepts a call in a try, or with a rejection handler on its chain", () => {
      expect(
        check(
          `async function f() { try { await saveAction(x); } catch (e) { rethrowNavigation(e); } }`,
        ),
      ).toEqual([]);
      expect(
        check(
          `function f() { void saveAction(x).then(show).catch((e) => { rethrowNavigation(e); }); }`,
        ),
      ).toEqual([]);
      expect(check(`function f() { void saveAction(x).then(show, (e) => { throw e; }); }`)).toEqual(
        [],
      );
    });

    it("does not count a try in an OUTER function", () => {
      expect(
        check(
          `async function f() { try { run(async () => { await saveAction(x); }); } catch (e) { rethrowNavigation(e); } }`,
        ),
      ).toHaveLength(1);
    });

    it("flags an action handed to a JSX prop or to useActionState", () => {
      expect(check(`const a = <form action={saveAction} />;`)).toHaveLength(1);
      expect(check(`const [s, run] = useActionState(saveAction, null);`)).toHaveLength(1);
    });
  });
});
