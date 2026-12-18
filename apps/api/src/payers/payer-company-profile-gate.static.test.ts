import "reflect-metadata";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { COMPANY_PROFILE_GATE_EXEMPT } from "./payer-company-profile.guard";

/**
 * The compulsory-registration gate travels WITH `PayerAuthGuard`.
 *
 * `PayerCompanyProfileGuard` runs AFTER auth (it reads `req.payer`), so it cannot ride
 * a global `APP_GUARD` — it is mounted per controller, right after `PayerAuthGuard`.
 * A new payer controller (or a new authed route) that forgets it leaves the gate open
 * for that surface: companies without a record would reach it while every other route
 * holds them at registration. This test fails that build.
 *
 * WHAT IT SEES: every `*.controller.ts` under `apps/api/src` (the rvm-student-lists
 * discovery method), imported for its NestJS `@UseGuards` metadata. Any class-level or
 * handler-level `PayerAuthGuard` requires `PayerCompanyProfileGuard` in the SAME
 * decorator list. The exempt registration path itself lives in the guard
 * (`COMPANY_PROFILE_GATE_EXEMPT`, pinned below) — mounting and exempting are separate
 * decisions, and a route must never be "covered" by skipping the mount.
 */
const API_SRC = join(__dirname, "..");
const GUARDS_METADATA = "__guards__";

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, out);
    } else if (entry.endsWith(".controller.ts") && !entry.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

function guardNames(target: object | undefined): string[] {
  if (!target) return [];
  const g = Reflect.getMetadata(GUARDS_METADATA, target as object) as
    | Array<{ name?: string; constructor?: { name: string } }>
    | undefined;
  return (g ?? []).map((x) => x?.name ?? x.constructor?.name ?? "anonymous");
}

interface Violation {
  file: string;
  where: string;
}

async function mountedEverywhere(): Promise<{
  violations: Violation[];
  checked: number;
  unimportable: string[];
}> {
  const violations: Violation[] = [];
  let checked = 0;
  const unimportable: string[] = [];
  for (const file of sourceFiles(API_SRC)) {
    const rel = relative(API_SRC, file).split(sep).join("/");
    let mod: Record<string, unknown>;
    try {
      mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    } catch (e) {
      unimportable.push(`${rel}: ${(e as Error).message?.slice(0, 200)}`);
      continue;
    }
    for (const exported of Object.values(mod)) {
      if (typeof exported !== "function" || !/^.*Controller$/.test(exported.name)) continue;
      const cls = exported as new (...args: never[]) => object;
      const proto = cls.prototype as Record<string, unknown>;
      const classGuards = guardNames(cls);
      const handlers = Object.getOwnPropertyNames(proto).filter((k) => {
        if (k === "constructor") return false;
        try {
          return typeof proto[k] === "function";
        } catch {
          return false;
        }
      });
      const check = (where: string, guards: string[]) => {
        if (!guards.includes("PayerAuthGuard")) return;
        checked += 1;
        if (!guards.includes("PayerCompanyProfileGuard")) {
          violations.push({ file: rel, where });
        }
      };
      check(`${cls.name} (class)`, classGuards);
      for (const h of handlers) {
        check(`${cls.name}#${h}`, [
          ...new Set([...classGuards, ...guardNames(proto[h] as object)]),
        ]);
      }
    }
  }
  return { violations, checked, unimportable };
}

describe("PayerCompanyProfileGuard — mounted everywhere PayerAuthGuard is", () => {
  it("every payer-authed controller/handler also carries the gate guard", async () => {
    const { violations, checked, unimportable } = await mountedEverywhere();
    expect(unimportable).toEqual([]);
    expect(checked).toBeGreaterThan(0);
    expect(
      violations,
      `mount PayerCompanyProfileGuard beside PayerAuthGuard on:\n${violations.map((v) => `  ${v.file} — ${v.where}`).join("\n")}`,
    ).toEqual([]);
  }, 60_000);

  it("the exempt list is exactly the registration path (widening it is a reviewed change)", () => {
    expect([...COMPANY_PROFILE_GATE_EXEMPT].sort()).toEqual(
      [
        "DELETE /payer/me",
        "GET /payer/company-profile",
        "GET /payer/me",
        "GET /payer/me/display-prefs",
        "GET /payer/me/phone-proof",
        "PATCH /payer/company-profile",
        "PATCH /payer/me",
        "PATCH /payer/me/display-prefs",
        "POST /payer/company-profile",
        "POST /payer/logout",
        "POST /payer/me/delete",
        "POST /payer/me/delete/cancel",
        "POST /payer/me/delete/immediate",
        "POST /payer/me/phone-proof",
        "POST /payer/me/phone-proof/verify",
        "POST /payer/org/invites/accept",
        "POST /payer/password/set",
        "POST /payer/refresh",
      ].sort(),
    );
  });
});
