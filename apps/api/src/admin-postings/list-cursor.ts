import { BadRequestException } from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import { isCanonicalUuid } from "../common/uuid";

/**
 * The keyset cursor of the admin posting lists (#2956 "where jobs show", #2891 worker
 * visibility, #3033 Campus narrow queue): the last row's `(timestamp, posting id)`.
 *
 * ── WHY THE TIMESTAMP IS A STRING RENDERED BY POSTGRES ──────────────────────────────────
 * The columns are `timestamptz`, which Postgres keeps to the MICROSECOND; a JS `Date` keeps the
 * millisecond. The old cursor carried `Date.toISOString()`, so its bound sat strictly BELOW the
 * row it was minted from. Rows written in one transaction share one `now()` to the microsecond
 * (seed and demo postings, a Campus pull), and `(created_at, id) > (bound, id)` then let EVERY
 * one of them back in: "Next page" served the same page again, and the jobs after it could never
 * be reached (found in the #2956 admin walk, 10 Dec 2026). Rows in one millisecond but not one
 * microsecond were repeated instead of skipped; neither is a keyset.
 *
 * So the bound is the same instant rendered by Postgres at full precision, selected in the list
 * query ({@link keysetSortKey}) and compared back through `::text::timestamptz`
 * ({@link afterCursor}). Same fix and reasoning as `admin-ai-traces.repository.ts`.
 */
export interface ListCursor {
  /** Full-microsecond ISO-8601 UTC, e.g. `2026-12-10T05:25:28.123456Z`. */
  readonly sortKey: string;
  readonly id: string;
}

/** ISO-8601 UTC with up to six fractional digits; a cursor minted before this fix has three. */
const SORT_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

/** The column's value rendered by Postgres at full precision. Select it `AS sort_key`. */
export function keysetSortKey(column: SQL): SQL<string> {
  return sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/** `AND (at, id) > (cursor)` for an ascending `ORDER BY at, id`; empty without a cursor. */
export function afterCursor(at: SQL, id: SQL, cursor: ListCursor | undefined): SQL {
  if (cursor === undefined) return sql``;
  return sql`AND (${at}, ${id}) > (${cursor.sortKey}::text::timestamptz, ${cursor.id}::uuid)`;
}

/** An opaque list cursor. */
export function encodeCursor(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify([cursor.sortKey, cursor.id])).toString("base64url");
}

export function decodeCursor(cursor: string): ListCursor {
  try {
    const [sortKey, id] = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as unknown[];
    if (
      typeof sortKey !== "string" ||
      !SORT_KEY_PATTERN.test(sortKey) ||
      Number.isNaN(Date.parse(sortKey)) ||
      typeof id !== "string" ||
      !isCanonicalUuid(id)
    ) {
      throw new Error("shape");
    }
    return { sortKey, id };
  } catch {
    throw new BadRequestException({ code: "VALIDATION_FAILED", message: "cursor is not valid" });
  }
}
