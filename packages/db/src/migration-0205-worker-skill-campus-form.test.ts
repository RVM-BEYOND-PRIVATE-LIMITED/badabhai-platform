/**
 * Migration 0205 — `worker_skill.source` admits `campus_form` (ADR-0072, #3204 B4): the Campus
 * student import's own origin, so a Campus role change replaces only the rows it wrote.
 *
 * What this file pins (the drizzle model and CI's drift check cover the table-vs-model half):
 *
 *   1. ADDITIVE — one CHECK re-added wider; no column, no index, no row, no other table.
 *   2. THE VOCABULARY — the re-added CHECK keeps the three values 0053 allowed and is FROZEN to the
 *      four it was written with.
 *   3. THE TRIPWIRE — the LIVE model's CHECK is exactly `WORKER_SKILL_SOURCES`, so a source added
 *      to it turns this red until a migration follows.
 *   4. THE HEADER — deploy order (before the next import run), locks, the verification query and
 *      the rollback are written down.
 *
 * Nothing here connects to a database — it reads the committed SQL, journal and snapshot.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { WORKER_SKILL_SOURCES, workerSkills } from "./schema/match";

const TAG = "0205_worker_skill_campus_form";
const T = "worker_skill";
const CHK = "worker_skill_source_chk";
const RAW = readFileSync(join(__dirname, "..", "migrations", `${TAG}.sql`), "utf8");
/** Statements with comments stripped, so the header's prose cannot satisfy a DDL assertion. */
const DDL = RAW.replace(/--[^\n]*/g, " ");
const FLAT = DDL.replace(/\s+/g, " ");

const JOURNAL = JSON.parse(
  readFileSync(join(__dirname, "..", "migrations", "meta", "_journal.json"), "utf8"),
) as { entries: { idx: number; when: number; tag: string }[] };

interface SnapshotTable {
  checkConstraints: Record<string, { value: string }>;
}
const snapshot = (
  n: string,
): { id: string; prevId: string; tables: Record<string, SnapshotTable> } =>
  JSON.parse(
    readFileSync(join(__dirname, "..", "migrations", "meta", `${n}_snapshot.json`), "utf8"),
  );

/** The quoted values of the re-added CHECK, in order. */
function listed(): string[] {
  const head = `ADD CONSTRAINT "${CHK}" CHECK`;
  const start = FLAT.indexOf(head);
  if (start < 0) return [];
  const end = FLAT.indexOf(";", start);
  return [...FLAT.slice(start, end < 0 ? undefined : end).matchAll(/'([a-z_]+)'/g)].map(
    (m) => m[1] as string,
  );
}

/** What 0053 allowed: a frozen copy. */
const SOURCES_0053 = ["derived_coarse", "interview", "ops"];

describe("the fixture is real (no assertion below is vacuous)", () => {
  it("reads a migration that re-adds the source CHECK", () => {
    expect(FLAT).toContain(`DROP CONSTRAINT "${CHK}"`);
    expect(FLAT).toContain(`ADD CONSTRAINT "${CHK}"`);
    expect(listed().length).toBeGreaterThan(0);
  });

  it("strips the header, so prose cannot satisfy a DDL assertion", () => {
    expect(RAW).toContain("APPLY BEFORE THE NEXT `import-campus-students --apply`");
    expect(DDL).not.toContain("APPLY BEFORE");
  });
});

describe("0205 is additive", () => {
  it(`alters only ${T}, and drops only the CHECK it re-adds`, () => {
    const altered = [...FLAT.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1] as string);
    expect([...new Set(altered)]).toEqual([T]);
    const dropped = [...FLAT.matchAll(/DROP CONSTRAINT "([a-z_]+)"/g)].map((m) => m[1]);
    expect(dropped).toEqual([CHK]);
    expect([...FLAT.matchAll(/ADD CONSTRAINT/g)]).toHaveLength(1);
  });

  it("drops no column or table, writes no rows, and never touches the ledger", () => {
    for (const verb of [
      "DROP TABLE",
      "DROP COLUMN",
      "DROP INDEX",
      "CREATE INDEX",
      "CREATE TABLE",
      "ADD COLUMN",
      "TRUNCATE",
      "DELETE FROM",
      "INSERT INTO",
      'UPDATE "',
      "NOT VALID",
    ]) {
      expect(FLAT.toUpperCase()).not.toContain(verb);
    }
    expect(FLAT).not.toContain("__drizzle_migrations");
  });
});

describe("the widened CHECK", () => {
  it("is FROZEN to 0053's three sources plus campus_form", () => {
    expect(listed()).toEqual([...SOURCES_0053, "campus_form"]);
  });
});

describe("the LIVE model and the snapshot agree with the migration", () => {
  it("the model's CHECK closes exactly WORKER_SKILL_SOURCES", () => {
    const check = getTableConfig(workerSkills).checks.find((c) => c.name === CHK);
    if (!check) throw new Error(`${CHK} is not on the model`);
    const values = [...new PgDialect().sqlToQuery(check.value).sql.matchAll(/'([a-z_]+)'/g)].map(
      (m) => m[1] as string,
    );
    expect(values).toEqual([...WORKER_SKILL_SOURCES]);
  });

  it("0205's snapshot builds on its predecessor's and records the widened CHECK", () => {
    const at = JOURNAL.entries.findIndex((e) => e.tag === TAG);
    const prev = snapshot(JOURNAL.entries[at - 1]!.tag.slice(0, 4));
    const next = snapshot("0205");
    expect(next.prevId).toBe(prev.id);
    expect(next.tables[`public.${T}`]!.checkConstraints[CHK]!.value).toContain("'campus_form'");
  });
});

describe("the header", () => {
  it("states the deploy order, the lock_timeout, the verification query and the rollback", () => {
    expect(RAW).toContain("SET LOCAL lock_timeout");
    expect(RAW).toContain("pg_get_constraintdef");
    expect(RAW).toContain(`CHECK ("${T}"."source" IN ('derived_coarse', 'interview', 'ops'));`);
  });
});

describe("the journal", () => {
  // Located by TAG, not `.at(-1)`, so a later migration cannot fail this file (the 0126 lesson).
  it("records 0205 at idx 205, with a `when` above its predecessor's", () => {
    const at = JOURNAL.entries.findIndex((e) => e.tag === TAG);
    expect(at).toBeGreaterThan(0);
    expect(JOURNAL.entries[at]!.idx).toBe(205);
    expect(JOURNAL.entries[at]!.when).toBeGreaterThan(JOURNAL.entries[at - 1]!.when);
  });
});
