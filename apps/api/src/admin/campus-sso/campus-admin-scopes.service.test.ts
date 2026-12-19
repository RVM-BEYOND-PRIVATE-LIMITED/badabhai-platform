import { describe, expect, it, vi } from "vitest";
import { ServiceUnavailableException } from "@nestjs/common";
import type { RequestContext } from "../../common/request-context";
import {
  CampusAdminScopeSnapshotSchema,
  CampusAdminScopesService,
} from "./campus-admin-scopes.service";

const CTX: RequestContext = { correlationId: "c1", requestId: "r1" };

function make(
  opts: {
    link?: { adminId: string; roleSource: string; campusRole: string } | undefined;
    applied?: "applied" | "stale";
    fail?: boolean;
  } = {},
) {
  const audits: unknown[] = [];
  const events: unknown[] = [];
  const replaceSnapshotInTx = vi.fn(async () => ({
    result: opts.applied ?? "applied",
    appliedCompanies: ["c1"],
    appliedJobs: [],
    ignoredCompanies: 0,
    ignoredJobs: 1,
  }));
  const admins = {
    withTransaction: async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        insert: () => ({
          values: async (v: unknown) => {
            audits.push(v);
          },
        }),
      }),
  };
  const links = { findByCampusAdminId: vi.fn(async () => opts.link) };
  const scopes = {
    replaceSnapshotInTx: opts.fail
      ? vi.fn(async () => {
          throw new Error("db down");
        })
      : replaceSnapshotInTx,
  };
  const ev = { emit: vi.fn(async (e: unknown) => events.push(e)) };
  const svc = new CampusAdminScopesService(
    admins as never,
    links as never,
    scopes as never,
    ev as never,
  );
  return { svc, replaceSnapshotInTx, audits, events, ev };
}

const snapshot = (over: Record<string, unknown> = {}) => ({
  event_id: "11111111-1111-4111-8111-111111111111",
  sub: "22222222-2222-4222-8222-222222222222",
  company_ids: ["33333333-3333-4333-8333-333333333333"],
  job_posting_ids: ["44444444-4444-4444-8444-444444444444"],
  occurred_at: "2026-12-15T10:00:00.000Z",
  ...over,
});

describe("CampusAdminScopesService (#3242)", () => {
  it("replaces the snapshot, audits counts and emits one admin.action_performed", async () => {
    const h = make({ link: { adminId: "a1", roleSource: "campus", campusRole: "admin" } });
    expect(await h.svc.apply(snapshot() as never, CTX)).toBe("applied");
    expect(h.replaceSnapshotInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: "a1",
        mode: "assigned",
        source: "campus",
        companyIds: ["33333333-3333-4333-8333-333333333333"],
        jobIds: ["44444444-4444-4444-8444-444444444444"],
      }),
      expect.anything(),
    );
    expect(h.audits.length).toBe(1);
    expect(h.events.length).toBe(1);
  });

  it("deduplicates ids and stores snapshots for any Campus-owned link regardless of current role", async () => {
    const h = make({ link: { adminId: "a1", roleSource: "campus", campusRole: "super_admin" } });
    const body = snapshot({
      company_ids: ["33333333-3333-4333-8333-333333333333", "33333333-3333-4333-8333-333333333333"],
    });
    expect(await h.svc.apply(body as never, CTX)).toBe("applied");
    expect(h.replaceSnapshotInTx).toHaveBeenCalledWith(
      expect.objectContaining({ companyIds: ["33333333-3333-4333-8333-333333333333"] }),
      expect.anything(),
    );
  });

  it("a BadaBhai-owned linked admin is unknown_admin and nothing is written (S4)", async () => {
    const h = make({ link: { adminId: "a1", roleSource: "badabhai", campusRole: "admin" } });
    expect(await h.svc.apply(snapshot() as never, CTX)).toBe("unknown_admin");
    expect(h.replaceSnapshotInTx).not.toHaveBeenCalled();
    expect(h.audits.length).toBe(0);
  });

  it("an unknown sub is unknown_admin", async () => {
    const h = make({ link: undefined });
    expect(await h.svc.apply(snapshot() as never, CTX)).toBe("unknown_admin");
  });

  it("a stale snapshot changes nothing and emits nothing", async () => {
    const h = make({
      link: { adminId: "a1", roleSource: "campus", campusRole: "admin" },
      applied: "stale",
    });
    expect(await h.svc.apply(snapshot() as never, CTX)).toBe("stale");
    expect(h.audits.length).toBe(0);
    expect(h.events.length).toBe(0);
  });

  it("database failure is a 503 so Campus retries", async () => {
    const h = make({
      link: { adminId: "a1", roleSource: "campus", campusRole: "admin" },
      fail: true,
    });
    await expect(h.svc.apply(snapshot() as never, CTX)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("the body is strict, bounded and refuses a future occurred_at", () => {
    expect(CampusAdminScopeSnapshotSchema.safeParse(snapshot()).success).toBe(true);
    expect(CampusAdminScopeSnapshotSchema.safeParse(snapshot({ extra: true })).success).toBe(false);
    expect(
      CampusAdminScopeSnapshotSchema.safeParse(
        snapshot({ occurred_at: "2999-01-01T00:00:00.000Z" }),
      ).success,
    ).toBe(false);
  });
});
