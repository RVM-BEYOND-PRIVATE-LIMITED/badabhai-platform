import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * #3285 — EVERY PRODUCTION CALL OF A HIDE-AWARE READ PASSES THE COMPANY-APPROVAL OPTION.
 *
 * The option is optional on the repository methods (so the many direct repository tests stay as
 * they are), and absent means today's read. A production caller that forgets it would therefore
 * serve a rejected or suspended company's jobs while the switch is on, silently. This sweeps every
 * non-test source file under `apps/api/src` for a call of each method below and requires the call's
 * argument text to carry the option (`visibility` / `jobsVisibility()`).
 *
 * Driven both ways: a listed method that no production file calls is a stale entry and fails too.
 * A new worker or student read of jobs adds its method here, and its service passes
 * `CompanyApprovalService.jobsVisibility()`.
 */

const SRC = join(__dirname, "..");

/**
 * The hide-aware reads. `files` narrows a name another repository also uses (`listFeed`, `posting`)
 * to the callers of THIS read.
 */
const READS: ReadonlyArray<{ method: string; files?: readonly string[] }> = [
  { method: "findReachRow" },
  { method: "findOpenPostingsForFeed" },
  { method: "findOpenJobs" },
  { method: "findWorkerVisibleJobById" },
  { method: "searchOpenPostings" },
  { method: "findJobById", files: ["applications/applications.service.ts"] },
  { method: "findOpenPostingRef" },
  { method: "listOpenJobSignalRows" },
  { method: "postingGate", files: ["campus-link/campus-applications.service.ts"] },
  { method: "listOpen", files: ["jobs/rvm-campus-jobs.service.ts"] },
  {
    method: "listFeed",
    files: ["match/match-feed.service.ts", "campus-link/campus-postings.service.ts"],
  },
  { method: "posting", files: ["campus-link/campus-group-1.service.ts"] },
];

const CARRIES_OPTION = /\bvisibility\b|jobsVisibility\(\)/;

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return productionFiles(path);
    const name = entry.name;
    const isTest =
      /\.(test|spec)\.ts$/.test(name) || name.includes("test-support") || name.endsWith(".fake.ts");
    return name.endsWith(".ts") && !isTest ? [path] : [];
  });
}

/** The argument text of every `.method(` call in `source`, by paren matching. */
function callArguments(source: string, method: string): string[] {
  const out: string[] = [];
  const needle = `.${method}(`;
  let at = source.indexOf(needle);
  while (at !== -1) {
    let depth = 0;
    let i = at + needle.length - 1;
    for (; i < source.length; i++) {
      if (source[i] === "(") depth++;
      else if (source[i] === ")" && --depth === 0) break;
    }
    out.push(source.slice(at + needle.length, i));
    at = source.indexOf(needle, i);
  }
  return out;
}

const FILES = productionFiles(SRC).map((path) => ({
  rel: relative(SRC, path).split(sep).join("/"),
  source: readFileSync(path, "utf8"),
}));

describe("#3285 every production call of a hide-aware read passes the company-approval option", () => {
  for (const { method, files } of READS) {
    it(`.${method}(…)`, () => {
      const scope = FILES.filter((f) => files === undefined || files.includes(f.rel));
      const calls = scope.flatMap((f) =>
        callArguments(f.source, method).map((args) => ({ file: f.rel, args })),
      );
      expect(calls.length, `no production call of .${method}( — a stale entry`).toBeGreaterThan(0);
      for (const call of calls) {
        expect(
          CARRIES_OPTION.test(call.args),
          `${call.file}: .${method}(${call.args.trim()})`,
        ).toBe(true);
      }
    });
  }
});
