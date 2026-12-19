import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AdminRole } from "@badabhai/db";
import type { AuthenticatedAdmin } from "./admin-auth.guard";
import { AdminRolesGuard, ADMIN_CAPABILITY_KEY } from "./admin-roles.guard";
import { ADMIN_SCOPE_KEY, AdminScoped } from "./admin-scope.decorator";
import type { AdminDataScope } from "./admin-data-scope";
import type { AdminCapability } from "./admin-capabilities";

const guard = new AdminRolesGuard(new Reflector());

function ctx(opts: {
  role: AdminRole;
  scope?: AdminDataScope;
  capability?: AdminCapability;
  scopeKind?: "company" | "job" | "applications" | "finance" | "directory" | "global";
}): ExecutionContext {
  const handler = () => undefined;
  if (opts.capability) Reflect.defineMetadata(ADMIN_CAPABILITY_KEY, opts.capability, handler);
  if (opts.scopeKind) Reflect.defineMetadata(ADMIN_SCOPE_KEY, { kind: opts.scopeKind }, handler);
  const admin: AuthenticatedAdmin = {
    id: "a1",
    role: opts.role,
    sid: "s1",
    ...(opts.scope ? { scope: opts.scope } : {}),
  };
  const req = { admin };
  return {
    getHandler: () => handler,
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

const assigned = (companyIds: string[] = ["c1"], jobIds: string[] = []): AdminDataScope => ({
  mode: "assigned",
  companyIds,
  jobIds,
});

describe("AdminRolesGuard row scope (#3242 / ADR-0075)", () => {
  it("an assigned admin is DENIED on a route without scope metadata, even with the capability", () => {
    expect(() =>
      guard.canActivate(ctx({ role: "analyst", scope: assigned(), capability: "read_entities" })),
    ).toThrow(ForbiddenException);
  });

  it("an assigned admin is DENIED on an explicitly global route", () => {
    expect(() =>
      guard.canActivate(
        ctx({
          role: "analyst",
          scope: assigned(),
          capability: "read_events",
          scopeKind: "global",
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it("an assigned admin PASSES a route that declares a scoped data class (and holds the capability)", () => {
    expect(
      guard.canActivate(
        ctx({
          role: "analyst",
          scope: assigned(),
          capability: "read_entities",
          scopeKind: "company",
        }),
      ),
    ).toBe(true);
  });

  it("scope never grants a capability: an assigned analyst is still denied manage_admins", () => {
    expect(() =>
      guard.canActivate(
        ctx({
          role: "analyst",
          scope: assigned(),
          capability: "manage_admins",
          scopeKind: "company",
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it("an unscoped (all) admin is unchanged: legacy unscoped routes still pass with the capability", () => {
    expect(
      guard.canActivate(
        ctx({
          role: "analyst",
          scope: { mode: "all" },
          capability: "read_events",
        }),
      ),
    ).toBe(true);
  });

  it("@AdminScoped writes the scope metadata key", () => {
    class C {
      handler() {
        /* no-op */
      }
    }
    AdminScoped("job")(
      C.prototype,
      "handler",
      Object.getOwnPropertyDescriptor(C.prototype, "handler")!,
    );
    expect(new Reflector().get(ADMIN_SCOPE_KEY, C.prototype.handler)).toEqual({ kind: "job" });
  });
});
