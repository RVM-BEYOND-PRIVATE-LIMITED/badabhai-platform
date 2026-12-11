import "reflect-metadata";
import { ForbiddenException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import {
  COMPANY_PROFILE_GATE_EXEMPT,
  PayerCompanyProfileGuard,
} from "./payer-company-profile.guard";

function setup(
  opts: {
    state?: "on" | "off" | "unavailable";
    tenantKey?: string | null;
    resolveThrows?: boolean;
    hasProfile?: boolean;
    moved?: boolean;
    /** #3178 — the team the payer joined (its anchor's key), or null for none; "throws" = read error. */
    team?: string | null | "throws";
    teamHasProfile?: boolean;
    teamMoved?: boolean;
  } = {},
) {
  const resolve = vi.fn(async () => {
    if (opts.resolveThrows) throw new ForbiddenException("denied");
    return { tenantKey: opts.tenantKey === undefined ? "tenant-1" : opts.tenantKey };
  });
  const team = opts.team ?? null;
  const resolveTeamReadOnly = vi.fn(async () => {
    if (team === "throws") throw new Error("pg blip");
    return team;
  });
  const isTeam = (key: string) => team !== null && key === team;
  const hasProfileFor = vi.fn(async (key: string) =>
    isTeam(key) ? (opts.teamHasProfile ?? false) : (opts.hasProfile ?? true),
  );
  const isMovedFromCampus = vi.fn(async (key: string) =>
    isTeam(key) ? (opts.teamMoved ?? false) : (opts.moved ?? false),
  );
  const stateForPayer = vi.fn(async () => opts.state ?? "off");
  const guard = new PayerCompanyProfileGuard(
    { resolve, resolveTeamReadOnly } as never,
    { hasProfileFor, isMovedFromCampus } as never,
    { stateForPayer } as never,
  );
  const ctxFor = (method: string, path: string, payerId: string | null) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          method,
          path,
          payer: payerId ? { id: payerId, sid: "s" } : undefined,
        }),
      }),
    }) as never;
  return {
    guard,
    resolve,
    resolveTeamReadOnly,
    hasProfileFor,
    isMovedFromCampus,
    stateForPayer,
    ctxFor,
  };
}

describe("PayerCompanyProfileGuard — compulsory registration gate", () => {
  it("passes a request with no authenticated payer (public routes, other principals)", async () => {
    const { guard, stateForPayer, ctxFor } = setup({ state: "on" });
    await expect(guard.canActivate(ctxFor("POST", "/payer/unlocks", null))).resolves.toBe(true);
    expect(stateForPayer).not.toHaveBeenCalled();
  });

  it("passes every exempt path without resolving or reading", async () => {
    const { guard, resolve, hasProfileFor, stateForPayer, ctxFor } = setup({ state: "on" });
    for (const entry of [...COMPANY_PROFILE_GATE_EXEMPT]) {
      const [method, path] = entry.split(" ");
      await expect(guard.canActivate(ctxFor(method!, path!, "p1"))).resolves.toBe(true);
    }
    expect(stateForPayer).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(hasProfileFor).not.toHaveBeenCalled();
  });

  it("switch off answers open without resolving the tenant", async () => {
    const { guard, resolve, ctxFor } = setup({ state: "off" });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "p1"))).resolves.toBe(true);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("switch on + tenant holds a profile answers open (team members inherit it)", async () => {
    const { guard, hasProfileFor, ctxFor } = setup({ state: "on", hasProfile: true });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "recruiter-1"))).resolves.toBe(
      true,
    );
    expect(hasProfileFor).toHaveBeenCalledExactlyOnceWith("tenant-1");
  });

  it("switch on + tenant holds NO profile answers 403 with the onboarding code", async () => {
    const { guard, ctxFor } = setup({ state: "on", hasProfile: false });
    const err = await guard
      .canActivate(ctxFor("GET", "/payer/credits", "p1"))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getStatus()).toBe(403);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: "COMPANY_PROFILE_INCOMPLETE",
    });
  });

  it("#3121: a company MOVED FROM CAMPUS with no record passes (reminded, never held)", async () => {
    const { guard, isMovedFromCampus, ctxFor } = setup({
      state: "on",
      hasProfile: false,
      moved: true,
    });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "p1"))).resolves.toBe(true);
    expect(isMovedFromCampus).toHaveBeenCalledExactlyOnceWith("tenant-1");
  });

  it("#3121: a company with a record never needs the moved check", async () => {
    const { guard, isMovedFromCampus, ctxFor } = setup({ state: "on", hasProfile: true });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "p1"))).resolves.toBe(true);
    expect(isMovedFromCampus).not.toHaveBeenCalled();
  });

  it("#3121: a brand-new company (no record, not moved) is still held", async () => {
    const { guard, ctxFor } = setup({ state: "on", hasProfile: false, moved: false });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "p1"))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("a tenancy resolve failure holds the request closed (fail closed, same code)", async () => {
    const { guard, ctxFor } = setup({ state: "on", resolveThrows: true });
    const err = await guard
      .canActivate(ctxFor("GET", "/payer/credits", "p1"))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: "COMPANY_PROFILE_INCOMPLETE",
    });
  });

  it("a null tenant key holds the request closed (no company standing)", async () => {
    const { guard, resolveTeamReadOnly, ctxFor } = setup({
      state: "on",
      tenantKey: null,
      team: "anchor-1",
      teamHasProfile: true,
    });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "p1"))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    // A refused tenancy is never rescued by the team read.
    expect(resolveTeamReadOnly).not.toHaveBeenCalled();
  });
});

describe("PayerCompanyProfileGuard — an invited member joins the EXISTING company (#3178)", () => {
  it("a member of a REGISTERED company's team passes, though their own login has no record", async () => {
    const { guard, resolveTeamReadOnly, hasProfileFor, ctxFor } = setup({
      state: "on",
      hasProfile: false,
      team: "anchor-1",
      teamHasProfile: true,
    });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "member-1"))).resolves.toBe(
      true,
    );
    expect(resolveTeamReadOnly).toHaveBeenCalledExactlyOnceWith("member-1");
    expect(hasProfileFor).toHaveBeenLastCalledWith("anchor-1");
  });

  it("a member of a team whose company was MOVED FROM CAMPUS passes too", async () => {
    const { guard, ctxFor } = setup({
      state: "on",
      hasProfile: false,
      team: "anchor-1",
      teamHasProfile: false,
      teamMoved: true,
    });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "member-1"))).resolves.toBe(
      true,
    );
  });

  it("a member of an UNREGISTERED company's team is still held (the company must register)", async () => {
    const { guard, ctxFor } = setup({
      state: "on",
      hasProfile: false,
      team: "anchor-1",
      teamHasProfile: false,
    });
    await expect(
      guard.canActivate(ctxFor("GET", "/payer/credits", "member-1")),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("a payer in no team, with no record, is still held", async () => {
    const { guard, ctxFor } = setup({ state: "on", hasProfile: false, team: null });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "p1"))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("a team read error holds the request closed (fail closed, same code)", async () => {
    const { guard, ctxFor } = setup({ state: "on", hasProfile: false, team: "throws" });
    const err = await guard
      .canActivate(ctxFor("GET", "/payer/credits", "p1"))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: "COMPANY_PROFILE_INCOMPLETE",
    });
  });

  it("a registered company never needs the team read", async () => {
    const { guard, resolveTeamReadOnly, ctxFor } = setup({ state: "on", hasProfile: true });
    await expect(guard.canActivate(ctxFor("GET", "/payer/credits", "p1"))).resolves.toBe(true);
    expect(resolveTeamReadOnly).not.toHaveBeenCalled();
  });
});
