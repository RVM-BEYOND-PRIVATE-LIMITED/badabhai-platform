/**
 * Migration 0211 — widen the five role_kind CHECKs to the 65 declared kinds and
 * switch the two #3278 design trades on at deploy (owner decision 19 Dec 2026).
 * Renumbered from 0210 after #3242 took that slot; the SQL is byte-identical to
 * what was applied to production, so the ledger hash stays stable.
 *
 * Pinned beyond the live model tripwires: purely additive widening (DROP + ADD of
 * the five CHECKs, no column/table/row rewrite other than the two release rows),
 * both new kinds in every CHECK, NULL-tolerance preserved where it existed before,
 * the trade_release rows seeded posting on and form off, and the journal/snapshot
 * slot. Nothing here connects to a database.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const MIGRATIONS = join(__dirname, "..", "migrations");
const FILE = readdirSync(MIGRATIONS).filter((f) =>
  /^0211_role_kind_civil_architecture\.sql$/.test(f),
);
const RAW = readFileSync(join(MIGRATIONS, FILE[0]!), "utf8");
const DDL = RAW.replace(/--[^\n]*/g, " ");
const FLAT = DDL.replace(/\s+/g, " ");

const JOURNAL = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
  entries: { idx: number; when: number; tag: string }[];
};

const CHECKS = [
  ["worker_resume_import", "wri_association_kind_chk"],
  ["worker_resume_import", "wri_identity_role_kind_chk"],
  ["job_postings", "job_postings_role_kind_chk"],
  ["jobs", "jobs_role_kind_chk"],
  ["trade_release", "trade_release_role_kind_chk"],
] as const;

describe("migration 0211 — design trade role kinds and release rows", () => {
  it("finds the single migration file", () => {
    expect(FILE).toHaveLength(1);
  });

  it("widens each of the five role_kind CHECKs with both new kinds", () => {
    for (const [table, name] of CHECKS) {
      expect(FLAT).toContain(`ALTER TABLE "${table}" DROP CONSTRAINT "${name}"`);
      expect(FLAT).toContain(`ALTER TABLE "${table}" ADD CONSTRAINT "${name}" CHECK`);
      const start = FLAT.indexOf(`"${name}" CHECK`);
      expect(start, name).toBeGreaterThanOrEqual(0);
      const body = FLAT.slice(start, FLAT.indexOf(";", start));
      expect(body, name).toContain("'civil_structural_designer'");
      expect(body, name).toContain("'architectural_designer'");
      expect(body, name).toContain("'piping_designer'");
    }
  });

  it("keeps NULL tolerance on the four nullable columns and adds no columns or tables", () => {
    expect(FLAT.match(/ADD COLUMN/g)).toBeNull();
    expect(FLAT.match(/CREATE TABLE/g)).toBeNull();
    for (const name of [
      "wri_association_kind_chk",
      "wri_identity_role_kind_chk",
      "job_postings_role_kind_chk",
      "jobs_role_kind_chk",
    ]) {
      const start = FLAT.indexOf(`"${name}" CHECK`);
      const body = FLAT.slice(start, FLAT.indexOf(";", start));
      expect(body, name).toContain("IS NULL");
    }
  });

  it("switches both trades on for posting at deploy, leaving form hand-over off", () => {
    expect(FLAT).toContain('INSERT INTO "trade_release"');
    for (const kind of ["civil_structural_designer", "architectural_designer"]) {
      expect(FLAT).toContain(`('${kind}', true, false)`);
    }
  });

  it("is stamped at slot 0211 above its predecessor with a snapshot", () => {
    const at = JOURNAL.entries.findIndex((e) => e.tag === "0211_role_kind_civil_architecture");
    expect(at).toBeGreaterThanOrEqual(0);
    const entry = JOURNAL.entries[at]!;
    const previous = JOURNAL.entries[at - 1]!;
    expect(entry.idx).toBe(211);
    expect(previous.idx).toBe(210);
    expect(previous.tag).toBe("0210_admin_scope");
    expect(entry.when).toBeGreaterThan(previous.when);
    const snapshot = JSON.parse(
      readFileSync(join(MIGRATIONS, "meta", "0211_snapshot.json"), "utf8"),
    ) as { prevId: string };
    const previousSnapshot = JSON.parse(
      readFileSync(join(MIGRATIONS, "meta", "0210_snapshot.json"), "utf8"),
    ) as { id: string };
    expect(snapshot.prevId).toBe(previousSnapshot.id);
  });
});
