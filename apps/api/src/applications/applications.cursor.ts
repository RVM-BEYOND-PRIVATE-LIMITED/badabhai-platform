import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  BASE64URL_PATTERN,
  LOWERCASE_UUID_SCHEMA,
  PG_TIMESTAMP_UTC_SCHEMA,
} from "./feed-cursor";

/**
 * Page cursor for `GET /workers/me/applications` (#3180, W-18).
 *
 * Newest-first keyset on `(applications.created_at DESC, applications.id DESC)`. The cursor is
 * opaque base64url JSON carrying the last served row's microsecond UTC created_at text and its
 * opaque application id; it never carries a worker id (that always comes from the session) and
 * no PII. Malformed/unknown cursors are rejected at the DTO boundary (400), never bound.
 */
export const APPLICATIONS_PAGE_DEFAULT_LIMIT = 50;
export const APPLICATIONS_PAGE_MAX_LIMIT = 100;
const CURSOR_MAX_LENGTH = 512;

const ApplicationsCursorSchema = z
  .object({
    v: z.literal(1),
    t: PG_TIMESTAMP_UTC_SCHEMA,
    i: LOWERCASE_UUID_SCHEMA,
  })
  .strict();
export type ApplicationsCursor = z.infer<typeof ApplicationsCursorSchema>;

export function encodeApplicationsCursor(cursor: ApplicationsCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

/** Parse a wire cursor, or null for anything the server would not have minted. Never throws. */
export function decodeApplicationsCursor(raw: string): ApplicationsCursor | null {
  if (raw.length === 0 || raw.length > CURSOR_MAX_LENGTH || !BASE64URL_PATTERN.test(raw)) return null;
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = ApplicationsCursorSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/** `created_at` as microsecond UTC text - the exact value the keyset cursor carries. */
export function applicationSortKey(createdColumn: AnyPgColumn): SQL<string> {
  return sql<string>`to_char(${createdColumn} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/**
 * "Strictly older than `after` in created_at DESC, id DESC":
 * `created_at < t OR (created_at = t AND id < :id)`. The leading conjunct is a plain range on
 * the sort column so the index can bound it; `::timestamptz` keeps microseconds exact.
 */
export function applicationsKeysetBefore(
  createdColumn: AnyPgColumn,
  idColumn: AnyPgColumn,
  after: ApplicationsCursor | undefined,
): SQL | undefined {
  if (after === undefined) return undefined;
  const t = sql`${after.t}::timestamptz`;
  return sql`(${createdColumn} < ${t} OR (${createdColumn} = ${t} AND ${idColumn} < ${after.i}::uuid))`;
}

/** Query DTO for the worker/ops applications list. */
export const ApplicationsQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APPLICATIONS_PAGE_MAX_LIMIT)
    .default(APPLICATIONS_PAGE_DEFAULT_LIMIT),
  cursor: z.preprocess(
    (v) => (v === "" || v === undefined ? undefined : v),
    z
      .string()
      .max(CURSOR_MAX_LENGTH)
      .transform((raw, ctx) => {
        const cursor = decodeApplicationsCursor(raw);
        if (cursor === null) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: "cursor is malformed" });
          return z.NEVER;
        }
        return cursor;
      })
      .optional(),
  ),
});
export type ApplicationsQueryDto = z.infer<typeof ApplicationsQuerySchema>;
