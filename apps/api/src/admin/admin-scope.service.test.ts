import { describe, expect, it, vi } from "vitest";
import { AdminScopeService } from "./admin-scope.service";

function make(
  link: Record<string, unknown> | undefined,
  header: Record<string, unknown> | undefined,
  grants: Array<{ companyId?: string | null; jobPostingId?: string | null }> = [],
) {
  const links = { findByAdminId: vi.fn(async () => link) };
  const scopes = {
    findScope: vi.fn(async () => header),
    listGrants: vi.fn(async () => grants),
  };
  return { svc: new AdminScopeService(links as never, scopes as never), scopes };
}

describe("AdminScopeService (#3242 / ADR-0075)", () => {
  it("a Campus-created Job Admin is assigned and reads live grants; missing grants = empty (deny)", async () => {
    const a = make({ roleSource: "campus", campusRole: "admin" }, undefined, []);
    expect(await a.svc.resolve("a1")).toEqual({ mode: "assigned", companyIds: [], jobIds: [] });
    const b = make({ roleSource: "campus", campusRole: "admin" }, undefined, [
      { companyId: "c1" },
      { companyId: "c1" },
      { jobPostingId: "j1" },
    ]);
    expect(await b.svc.resolve("a1")).toEqual({
      mode: "assigned",
      companyIds: ["c1"],
      jobIds: ["j1"],
    });
  });

  it("Campus super_admin / finance_admin and unlinked admins stay all", async () => {
    expect(
      await make({ roleSource: "campus", campusRole: "super_admin" }, undefined).svc.resolve("a"),
    ).toEqual({ mode: "all" });
    expect(
      await make({ roleSource: "campus", campusRole: "finance_admin" }, undefined).svc.resolve("a"),
    ).toEqual({ mode: "all" });
    expect(await make(undefined, undefined).svc.resolve("a")).toEqual({ mode: "all" });
  });

  it("a BadaBhai-owned linked admin stays all even when Campus calls it a Job Admin (S4/C3)", async () => {
    const a = make({ roleSource: "badabhai", campusRole: "admin" }, undefined, [
      { companyId: "c1" },
    ]);
    expect(await a.svc.resolve("a")).toEqual({ mode: "all" });
    expect(a.scopes.listGrants).not.toHaveBeenCalled();
  });

  it("an explicit BadaBhai-owned assigned header is honoured (reserved path)", async () => {
    const a = make(undefined, { mode: "assigned", source: "badabhai" }, [{ jobPostingId: "j1" }]);
    expect(await a.svc.resolve("a")).toEqual({
      mode: "assigned",
      companyIds: [],
      jobIds: ["j1"],
    });
  });

  it("a Campus-sourced header alone never scopes an admin after the link no longer says Job Admin", async () => {
    const a = make(
      { roleSource: "campus", campusRole: "super_admin" },
      { mode: "assigned", source: "campus" },
      [{ companyId: "c1" }],
    );
    expect(await a.svc.resolve("a")).toEqual({ mode: "all" });
  });
});
