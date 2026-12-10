import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { afterCursor, decodeCursor, encodeCursor, keysetSortKey } from "./list-cursor";

const POSTING = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const dialect = new PgDialect();
const render = (q: ReturnType<typeof sql>) => dialect.sqlToQuery(q);

/**
 * The admin posting lists' keyset cursor (#2956 walk, 10 Dec 2026: "Next page" served the same
 * page again). The bound must keep the microseconds Postgres stores; the DB half of the proof is
 * in `admin-posting-audience.db.test.ts`.
 */
describe("list cursor", () => {
  it("keeps all six fractional digits through a round trip", () => {
    const sortKey = "2026-12-10T05:25:28.123456Z";
    expect(decodeCursor(encodeCursor({ sortKey, id: POSTING }))).toEqual({ sortKey, id: POSTING });
  });

  it("still reads a cursor minted before the fix (milliseconds only)", () => {
    const old = Buffer.from(JSON.stringify(["2026-12-10T05:25:28.123Z", POSTING])).toString(
      "base64url",
    );
    expect(decodeCursor(old)).toEqual({ sortKey: "2026-12-10T05:25:28.123Z", id: POSTING });
  });

  it.each([
    ["not base64 JSON", "not-a-cursor"],
    [
      "a non-UTC time",
      Buffer.from(JSON.stringify(["2026-12-10T05:25:28+05:30", POSTING])).toString("base64url"),
    ],
    [
      "SQL in the time",
      Buffer.from(JSON.stringify(["2026-12-10'; drop table x;--", POSTING])).toString("base64url"),
    ],
    [
      "a bad id",
      Buffer.from(JSON.stringify(["2026-12-10T05:25:28Z", "nope"])).toString("base64url"),
    ],
    [
      "an impossible date",
      Buffer.from(JSON.stringify(["2026-13-45T05:25:28Z", POSTING])).toString("base64url"),
    ],
  ])("refuses %s with a 400", (_label, cursor) => {
    expect(() => decodeCursor(cursor)).toThrow("cursor is not valid");
  });

  it("binds the bound as a string cast through text, never a Date", () => {
    const q = render(
      afterCursor(sql.raw("jp.created_at"), sql.raw("jp.id"), {
        sortKey: "2026-12-10T05:25:28.123456Z",
        id: POSTING,
      }),
    );
    expect(q.sql).toBe("AND (jp.created_at, jp.id) > ($1::text::timestamptz, $2::uuid)");
    expect(q.params).toEqual(["2026-12-10T05:25:28.123456Z", POSTING]);
  });

  it("adds nothing on the first page", () => {
    expect(render(afterCursor(sql.raw("jp.created_at"), sql.raw("jp.id"), undefined)).sql).toBe("");
  });

  it("renders the sort key in Postgres at microsecond precision", () => {
    expect(render(keysetSortKey(sql.raw("v.created_at"))).sql).toBe(
      `to_char(v.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    );
  });
});
