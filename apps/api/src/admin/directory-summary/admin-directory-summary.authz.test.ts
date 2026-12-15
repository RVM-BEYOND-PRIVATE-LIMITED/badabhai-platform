import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AdminRole } from "@badabhai/db";
import { AdminAuthGuard, type AuthenticatedAdmin } from "../admin-auth.guard";
import { ADMIN_CAPABILITY_KEY, AdminRolesGuard } from "../admin-roles.guard";
import { can, type AdminCapability } from "../admin-capabilities";
import { AdminDirectorySummaryController } from "./admin-directory-summary.controller";

const EXPECTED: Record<string, AdminCapability> = {
  companies: "read_entities",
  candidates: "read_candidates",
  students: "manage_student_visibility",
};
const ROLES: AdminRole[] = ["super_admin", "ops_admin", "support", "analyst"];
const proto = AdminDirectorySummaryController.prototype as unknown as Record<string, object>;
const admin = (role: AdminRole): AuthenticatedAdmin => ({ id: "a", role, sid: "s" });
const roles = new AdminRolesGuard(new Reflector());

function ctxFor(method: string, who: AuthenticatedAdmin | undefined): ExecutionContext {
  const handler = () => undefined;
  Reflect.defineMetadata(
    ADMIN_CAPABILITY_KEY,
    Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto[method]!),
    handler,
  );
  return {
    getHandler: () => handler,
    getClass: () => AdminDirectorySummaryController,
    switchToHttp: () => ({ getRequest: () => ({ admin: who }) }),
  } as unknown as ExecutionContext;
}

describe("directory summary routes — guards and capabilities", () => {
  it("exposes exactly the three counts-only summary reads", () => {
    const methods = Object.getOwnPropertyNames(AdminDirectorySummaryController.prototype).filter(
      (m) => m !== "constructor",
    );
    expect(methods.sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it("is behind AdminAuthGuard then AdminRolesGuard, with no class-level capability", () => {
    const guards = (Reflect.getMetadata("__guards__", AdminDirectorySummaryController) ?? []) as {
      name: string;
    }[];
    expect(guards.map((g) => g.name)).toEqual([AdminAuthGuard.name, AdminRolesGuard.name]);
    expect(
      Reflect.getMetadata(ADMIN_CAPABILITY_KEY, AdminDirectorySummaryController),
    ).toBeUndefined();
  });

  it.each(Object.entries(EXPECTED))("%s declares %s at the method level", (method, capability) => {
    expect(Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto[method]!)).toBe(capability);
  });

  it("requires a session and enforces the method capability through the server matrix", () => {
    for (const method of Object.keys(EXPECTED)) {
      expect(() => roles.canActivate(ctxFor(method, undefined)), method).toThrow(
        UnauthorizedException,
      );
      const capability = EXPECTED[method]!;
      for (const role of ROLES) {
        const allowed = can(role, capability);
        if (allowed) {
          expect(roles.canActivate(ctxFor(method, admin(role))), `${role}:${method}`).toBe(true);
        } else {
          expect(() => roles.canActivate(ctxFor(method, admin(role))), `${role}:${method}`).toThrow(
            ForbiddenException,
          );
        }
      }
    }
  });
});
