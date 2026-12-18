import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import {
  ApplicationsQuerySchema,
  decodeApplicationsCursor,
  encodeApplicationsCursor,
} from "./applications.cursor";
import { ApplicationsService } from "./applications.service";
import type { ApplicationsRepository } from "./applications.repository";

/**
 * #3180 (W-18) - the worker's Applied list is APPLIED ONLY, NEWEST FIRST and PAGED.
 * The repository statement test pins the SQL filter/sort; these cases pin the query DTO,
 * cursor validation and the service's page envelope (`next_cursor`).
 */

const WORKER = "11111111-1111-4111-8111-111111111111";

function baseRow(i: number) {
  return {
    applicationId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    sortKey: `2026-12-17T10:20:${String(i).padStart(2, "0")}.123456Z`,
    jobId: `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
    tradeKey: "cnc_operator",
    title: `Job ${i}`,
    city: "Pune",
    area: null,
    action: "applied" as const,
    reason: null,
    sourceSurface: "feed" as const,
    rank: i,
    createdAt: new Date("2026-12-17T10:20:00Z"),
    updatedAt: new Date("2026-12-17T10:20:00Z"),
    matchedSkillId: null,
    viaCampus: false,
  };
}

describe("#3180 (W-18) applied applications paging", () => {
  it("query schema defaults to 50, caps at 100 and rejects a malformed cursor", () => {
    expect(ApplicationsQuerySchema.parse({})).toEqual({ limit: 50, cursor: undefined });
    expect(ApplicationsQuerySchema.parse({ limit: "10" }).limit).toBe(10);
    expect(ApplicationsQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(ApplicationsQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(ApplicationsQuerySchema.safeParse({ cursor: "not-a-cursor" }).success).toBe(false);
    const good = encodeApplicationsCursor({
      v: 1,
      t: "2026-12-17T10:20:30.123456Z",
      i: WORKER,
    });
    expect(ApplicationsQuerySchema.parse({ cursor: good }).cursor).toEqual({
      v: 1,
      t: "2026-12-17T10:20:30.123456Z",
      i: WORKER,
    });
    expect(decodeApplicationsCursor(good)).not.toBeNull();
    expect(decodeApplicationsCursor("")).toBeNull();
  });

  it("returns one page plus next_cursor and null at the end", async () => {
    const rows = [baseRow(3), baseRow(2), baseRow(1)];
    const repo = { findApplicationsByWorker: vi.fn(async () => rows) };
    const svc = new ApplicationsService(repo as unknown as ApplicationsRepository, {} as never, {} as never, {} as never, {} as never, {} as never);
    const page = await svc.applicationsForWorker(WORKER, { limit: 2, cursor: undefined });
    expect(page.applications).toHaveLength(2);
    expect(page.applications[0]!.application_id).toBe(rows[0]!.applicationId);
    expect(page.next_cursor).not.toBeNull();
    expect(decodeApplicationsCursor(page.next_cursor!)).toEqual({
      v: 1,
      t: rows[1]!.sortKey,
      i: rows[1]!.applicationId,
    });
    expect(repo.findApplicationsByWorker).toHaveBeenCalledWith(WORKER, { limit: 2, cursor: undefined });

    const last = await svc.applicationsForWorker(WORKER, { limit: 5, cursor: undefined });
    expect(last.applications).toHaveLength(3);
    expect(last.next_cursor).toBeNull();
  });
});
