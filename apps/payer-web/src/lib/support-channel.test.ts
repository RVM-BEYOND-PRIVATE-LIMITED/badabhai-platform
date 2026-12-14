import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { SUPPORT_EMAIL } from "./support";

/**
 * EVERY "ASK SUPPORT" NAMES THE CHANNEL (#3178, P-36).
 *
 * A message that tells a company to "contact support" without saying how leaves it stuck. Each such
 * line now names the support address (lib/support.ts) — the same one the public site's contact page
 * gives — and this fence keeps a channel-less "contact support" from coming back: no string or JSX
 * text in shipped source may say it. Read from the syntax tree, so comments do not count.
 */

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = (f: string) => relative(srcRoot, f).replace(/\\/g, "/");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p) : [p];
  });
}

const CHANNEL_LESS = /\b(contact|reach|ask|call|email)\s+(our\s+)?support\b/i;

function textsOf(file: string): string[] {
  const sf = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: string[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isStringLiteralLike(n) || ts.isJsxText(n)) out.push(n.text);
    else if (ts.isTemplateExpression(n)) {
      out.push(n.head.text, ...n.templateSpans.map((s) => s.literal.text));
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return out;
}

describe("every 'ask support' names the channel (#3178)", () => {
  it("no shipped text says 'contact support' without the address", () => {
    const findings = files(srcRoot)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .flatMap((f) =>
        textsOf(f)
          .filter((t) => CHANNEL_LESS.test(t))
          .map((t) => `${rel(f)}: ${t}`),
      );
    expect(findings).toEqual([]);
  });

  it("the lines that send a company to support name the address", async () => {
    const login = await import("../app/login/messages");
    const account = await import("../app/(portal)/account/messages");
    const profile = await import("../app/(portal)/account/company-profile-messages");
    const credits = await import("./credits-messages");
    for (const line of [
      login.ACCOUNT_SUSPENDED,
      account.EMAIL_SUPPORT_HELPER,
      account.PHONE_PROOF_LINKED_ELSEWHERE,
      profile.COMPANY_PROFILE_DUPLICATE_GSTIN,
      JSON.stringify(credits.CREDITS_MESSAGES),
    ]) {
      expect(line).toContain(SUPPORT_EMAIL);
    }
  });
});
