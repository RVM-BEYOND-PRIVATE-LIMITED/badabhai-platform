/**
 * Migration 0209 - `payers.deletion_scheduled_at` + partial due-index (#3180 P-09, PL-K23):
 * the payer self-serve account-deletion 7-day grace marker, mirroring
 * `workers.deletion_scheduled_at` (ADR-0031).
 *
 * What this file pins (the drizzle model and CI's drift check cover the table-vs-model half):
 *
 *   1. ADDITIVE - one nullable column + one partial index on `payers`; no row rewritten, no
 *      existing object altered or dropped.
 *   2. THE MODEL - the live model's nullable timestamp column and partial index match the SQL.
 *   3. THE CONTRACT - a schema-contract `column` entry declares the migration apply-before-deploy.
 *   4. THE HEADER - deploy order, lock guidance, verification query and rollback are written down.
 *
 * Nothing here connects to a database - it reads the committed SQL, journal and snapshot.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { SCHEMA_REQUIREMENTS } from "./schema-contract";
import { payers } from "./schema/payer";

const TAG = "0209_payer_account_deletion";
const T = "payers";
const COL = "deletion_scheduled_at";
const IDX = "payers_deletion_due_idx";
const RAW = readFileSync(join(__dirname, "..", "migrations", `${TAG}.sql`), "utf8");
/** Statements with comments stripped, so the header's prose cannot satisfy a DDL assertion. */
const DDL = RAW.replace(/--[^\n]*/g, " ");
const FLAT = DDL.replace(/\s+/g, " ");

const JOURNAL = JSON.parse(
  readFileSync(join(__dirname, "..", "migrations", "meta", "_journal.json"), "utf8"),
) as { entries: { idx: number; when: number; tag: string }[] };

interface SnapshotTable {
  columns: Record<string, { name: string; type: string; notNull: boolean }>;
  indexes: Record<string, { name: string; isUnique: boolean; where?: string; method: string }>;
}
const snapshot = (
  n: string,
): {
  id: string;
  prevId: string;
  tables: Record<string, SnapshotTable>;
} =>
  JSON.parse(
    readFileSync(join(__dirname, "..", "migrations", "meta", `${n}_snapshot.json`), "utf8"),
  );

describe("the fixture is real (no assertion below is vacuous)", () => {
  it("reads a migration that adds the column and the partial index", () => {
    expect(FLAT).toContain(`ALTER TABLE "${T}" ADD COLUMN "${COL}" timestamp with time zone`);
    expect(FLAT).toContain(`CREATE INDEX "${IDX}" ON "${T}"`);
  });

  it("strips the header, so prose cannot satisfy a DDL assertion", () => {
    expect(RAW).toContain("APPLY-BEFORE-DEPLOY");
    expect(DDL).not.toContain("APPLY-BEFORE-DEPLOY");
  });
});

describe("0209 is additive", () => {
  it(`alters only ${T}, adds only the nullable column and the partial parenthesised index`, () => {
    const altered = [...FLAT.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1] as string);
    expect([...new Set(altered)]).toEqual([T]);
    expect(FLAT).toContain(
      `CREATE INDEX "${IDX}" ON "${T}" USING btree ("${COL}") WHERE "${COL}" IS NOT NULL`,
    );
  });

  it("drops nothing, writes no rows, and never touches the migration ledger", () => {
    for (const verb of [
      "DROP TABLE",
      "DROP COLUMN",
      "DROP INDEX",
      "DROP CONSTRAINT",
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

describe("the LIVE model and the snapshot agree with the migration", () => {
  it("the model carries the nullable timestamp column and the partial index", () => {
    const config = getTableConfig(payers);
    const column = config.columns.find((c) => c.name === COL);
    expect(column).toBeDefined();
    expect(column!.notNull).toBe(false);
    expect(column!.getSQLType()).toBe("timestamp with time zone");
    const idx = config.indexes.find((i) => i.config.name === IDX);
    expect(idx?.config.unique).toBe(false);
    // The partial predicate is declared in the model so a regenerate keeps it.
    const where = idx ? JSON.stringify(idx.config.where) : "";
    expect(where).toContain("IS NOT NULL");
  });

  it("0209's snapshot builds on 0208's and records the column and index", () => {
    const at = JOURNAL.entries.findIndex((e) => e.tag === TAG);
    const prev = snapshot(JOURNAL.entries[at - 1]!.tag.slice(0, 4));
    const next = snapshot("0209");
    expect(next.prevId).toBe(prev.id);
    expect(next.tables[`public.${T}`]!.columns[COL]).toMatchObject({
      name: COL,
      type: "timestamp with time zone",
      notNull: false,
    });
    expect(next.tables[`public.${T}`]!.indexes[IDX]).toMatchObject({
      name: IDX,
      isUnique: false,
      where: `"${COL}" IS NOT NULL`,
      method: "btree",
    });
  });
});

describe("the schema contract", () => {
  it("registers the column as apply-before-deploy", () => {
    const entry = SCHEMA_REQUIREMENTS.find((r) => r.id === "0209-payers-deletion-scheduled");
    expect(entry).toMatchObject({
      migration: TAG,
      kind: "column",
      table: T,
      object: COL,
    });
    expect(entry?.requiredBy).toContain("PayersRepository.findById");
    expect(entry?.failureMode).toContain("42703");
  });
});

describe("the header", () => {
  it("states the deploy order, lock_timeout, verification steps and rollback", () => {
    expect(RAW).toContain("APPLY-BEFORE-DEPLOY");
    expect(RAW).toContain("SET LOCAL lock_timeout = '3s'");
    expect(RAW).toContain("information_schema.columns");
    expect(RAW).toContain("pg_indexes");
    expect(RAW).toContain("ROLLBACK");
    expect(RAW).toContain(`DROP COLUMN IF EXISTS "${COL}"`);
  });
});

describe("the journal", () => {
  // Located by TAG, not `.at(-1)`, so a later migration cannot fail this file (the 0126 lesson).
  it("records 0209 at idx 209, with a `when` above its predecessor's", () => {
    const at = JOURNAL.entries.findIndex((e) => e.tag === TAG);
    expect(at).toBeGreaterThan(0);
    expect(JOURNAL.entries[at]!.idx).toBe(209);
    expect(JOURNAL.entries[at]!.when).toBeGreaterThan(JOURNAL.entries[at - 1]!.when);
  });
});
