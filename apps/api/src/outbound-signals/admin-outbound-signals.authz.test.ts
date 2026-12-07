import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AdminRole } from "@badabhai/db";
import { AdminAuthGuard, type AuthenticatedAdmin } from "../admin/admin-auth.guard";
import { ADMIN_CAPABILITY_KEY, AdminRolesGuard } from "../admin/admin-roles.guard";
import { ADMIN_CAPABILITY_MATRIX } from "../admin/admin-capabilities";
import { AdminOutboundSignalsController } from "./admin-outbound-signals.controller";
import {
  AdminOutboundSignalsQuerySchema,
  AdminReplayOutboundSignalSchema,
} from "./admin-outbound-signals.dto";
import { AdminOutboundSignalsEnabledGuard } from "./outbound-signals-admin.flag";

/**
 * #2770 — `/admin/outbound-signals`: behind the admin session, a 404 for every role while
 * `ADMIN_OUTBOUND_SIGNALS_ENABLED` is off, then exactly ONE method-level capability per route: the
 * list on `read_entities` (all four roles), the replay on `replay_outbound_signals` (super_admin,
 * ops_admin; owner ruling 2026-12-07). The actor is always the session admin.
 */

const ROUTES = ["list", "replay"] as const;
type Route = (typeof ROUTES)[number];
const proto = AdminOutboundSignalsController.prototype as unknown as Record<string, object>;
const admin = (role: AdminRole): AuthenticatedAdmin => ({ id: "a", role, sid: "s" });
const roles = new AdminRolesGuard(new Reflector());
const ROLES: AdminRole[] = ["super_admin", "ops_admin", "support", "analyst"];

function ctxFor(route: Route, who: AuthenticatedAdmin | undefined): ExecutionContext {
  const handler = () => undefined;
  Reflect.defineMetadata(
    ADMIN_CAPABILITY_KEY,
    Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto[route]!),
    handler,
  );
  const req = { admin: who };
  return {
    getHandler: () => handler,
    getClass: () => AdminOutboundSignalsController,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

/** The switch guard, then the roles guard: what one authenticated request meets. */
function request(route: Route, on: boolean, who: AuthenticatedAdmin | undefined): "ok" | number {
  try {
    new AdminOutboundSignalsEnabledGuard({ ADMIN_OUTBOUND_SIGNALS_ENABLED: on }).canActivate();
    roles.canActivate(ctxFor(route, who));
    return "ok";
  } catch (err) {
    if (err instanceof NotFoundException) return 404;
    if (err instanceof ForbiddenException) return 403;
    if (err instanceof UnauthorizedException) return 401;
    throw err;
  }
}

describe("#2770 /admin/outbound-signals — the routes", () => {
  it("exposes exactly the list and the replay", () => {
    const methods = Object.getOwnPropertyNames(AdminOutboundSignalsController.prototype).filter(
      (m) => m !== "constructor",
    );
    expect(methods.sort()).toEqual([...ROUTES].sort());
    expect(Reflect.getMetadata("path", AdminOutboundSignalsController)).toBe(
      "admin/outbound-signals",
    );
    expect(Reflect.getMetadata("path", proto.list!)).toBe("/");
    expect(Reflect.getMetadata("method", proto.list!)).toBe(0); // GET
    expect(Reflect.getMetadata("path", proto.replay!)).toBe(":id/replay");
    expect(Reflect.getMetadata("method", proto.replay!)).toBe(1); // POST
  });

  it("guards, in order: the admin session, then the switch, then the roles", () => {
    const guards = (Reflect.getMetadata("__guards__", AdminOutboundSignalsController) ?? []) as {
      name: string;
    }[];
    expect(guards.map((g) => g.name)).toEqual([
      AdminAuthGuard.name,
      AdminOutboundSignalsEnabledGuard.name,
      AdminRolesGuard.name,
    ]);
  });

  it("one capability per route, none on the class", () => {
    expect(
      Reflect.getMetadata(ADMIN_CAPABILITY_KEY, AdminOutboundSignalsController),
    ).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto.list!)).toBe("read_entities");
    expect(Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto.replay!)).toBe(
      "replay_outbound_signals",
    );
  });

  it("the replay capability is super_admin + ops_admin exactly", () => {
    expect([...ADMIN_CAPABILITY_MATRIX.replay_outbound_signals].sort()).toEqual(
      ["ops_admin", "super_admin"].sort(),
    );
  });
});

describe("#2770 /admin/outbound-signals — who gets in", () => {
  it.each(ROUTES)("%s: switch off is the same 404 for every role", (route) => {
    for (const role of ROLES) expect(request(route, false, admin(role)), role).toBe(404);
  });

  it("list, switch on: every role reads it", () => {
    for (const role of ROLES) expect(request("list", true, admin(role)), role).toBe("ok");
  });

  it("replay, switch on: super_admin and ops_admin in; support and analyst refused (403)", () => {
    expect(request("replay", true, admin("super_admin"))).toBe("ok");
    expect(request("replay", true, admin("ops_admin"))).toBe("ok");
    expect(request("replay", true, admin("support"))).toBe(403);
    expect(request("replay", true, admin("analyst"))).toBe(403);
  });

  it.each(ROUTES)("%s, switch on: no session is a 401", (route) => {
    expect(request(route, true, undefined)).toBe(401);
  });
});

describe("#2770 /admin/outbound-signals — the controller", () => {
  it("the replay's actor is the session admin, and the reason is passed through", async () => {
    const service = {
      list: vi.fn(),
      replay: vi.fn(async () => ({ outcome: "replayed", signal: {} })),
    };
    const c = new AdminOutboundSignalsController(service as never);
    const ctx = { requestId: "r", correlationId: "c" };
    await c.replay(
      { id: "session-admin", role: "ops_admin", sid: "s" },
      "4b8f0f7e-2a8c-4c55-9d3e-0c8a1f2b3c4d",
      { reason_text: "RVM was down all night, sending it again" },
      ctx,
    );
    expect(service.replay).toHaveBeenCalledWith(
      "session-admin",
      "4b8f0f7e-2a8c-4c55-9d3e-0c8a1f2b3c4d",
      "RVM was down all night, sending it again",
      ctx,
    );
  });
});

describe("#2770 /admin/outbound-signals — the inputs", () => {
  it("the list defaults to dead signals, 50 a page", () => {
    expect(AdminOutboundSignalsQuerySchema.parse({})).toEqual({ state: "dead", limit: 50 });
  });

  it("the list takes its filters and refuses unknown values and keys", () => {
    expect(
      AdminOutboundSignalsQuerySchema.safeParse({
        state: "retrying",
        kind: "applicant_mark_withdrawn",
        failure: "rejected",
        worker_id: "4b8f0f7e-2a8c-4c55-9d3e-0c8a1f2b3c4d",
        limit: "100",
      }).success,
    ).toBe(true);
    for (const bad of [
      { state: "cancelled" },
      { kind: "applicant_joined" },
      { failure: "teapot" },
      { worker_id: "not-a-uuid" },
      { limit: "101" },
      { limit: "0" },
      { payload: "1" },
    ]) {
      expect(AdminOutboundSignalsQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });

  it("the replay needs a reason of 15–500 characters with no hard identifier, and nothing else", () => {
    const ok = "RVM was down all night, sending it again";
    expect(AdminReplayOutboundSignalSchema.safeParse({ reason_text: ok }).success).toBe(true);
    for (const bad of [
      {},
      { reason_text: "too short" },
      { reason_text: "x".repeat(501) },
      { reason_text: "call the student on 9876543210 first" },
      { reason_text: ok, admin_id: "someone-else" },
    ]) {
      expect(AdminReplayOutboundSignalSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});
