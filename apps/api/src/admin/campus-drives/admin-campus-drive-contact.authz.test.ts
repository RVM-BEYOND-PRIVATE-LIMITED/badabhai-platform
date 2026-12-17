import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AdminRole } from "@badabhai/db";
import { AdminAuthGuard, type AuthenticatedAdmin } from "../admin-auth.guard";
import { ADMIN_CAPABILITY_MATRIX } from "../admin-capabilities";
import { ADMIN_CAPABILITY_KEY, AdminRolesGuard } from "../admin-roles.guard";
import { AdminCompaniesController } from "../companies/admin-companies.controller";
import { AdminCampusDriveContactController } from "./admin-campus-drive-contact.controller";
import {
  AdminCampusDriveRequestParamsSchema,
  AdminEraseDriveContactSchema,
} from "./admin-campus-drive-contact.dto";
import { reasonNamesPerson as reasonNamesContact } from "../reason-names-person";

/**
 * #2991 — the admin erasure of one campus-drive contact: guarded at the class, ONE method-level
 * capability, and the same roles as taking a company off the platform (`archiveCompany`). Every
 * other role, and no session, is refused.
 */

const proto = AdminCampusDriveContactController.prototype as unknown as Record<string, object>;
const admin = (role: AdminRole): AuthenticatedAdmin => ({ id: "a", role, sid: "s" });
const guard = new AdminRolesGuard(new Reflector());
const ROLES: AdminRole[] = ["super_admin", "ops_admin", "support", "analyst"];

function ctxFor(who: AuthenticatedAdmin | undefined): ExecutionContext {
  const handler = () => undefined;
  Reflect.defineMetadata(
    ADMIN_CAPABILITY_KEY,
    Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto.eraseContact!),
    handler,
  );
  const req = { admin: who };
  return {
    getHandler: () => handler,
    getClass: () => AdminCampusDriveContactController,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

const REASON = "The contact person asked us by letter to erase their details";

describe("#2991 erase a campus-drive contact — authz", () => {
  it("exposes exactly one route", () => {
    const methods = Object.getOwnPropertyNames(AdminCampusDriveContactController.prototype).filter(
      (m) => m !== "constructor",
    );
    expect(methods).toEqual(["eraseContact"]);
  });

  it("is behind AdminAuthGuard + AdminRolesGuard at the class level, no capability on the class", () => {
    const guards = (Reflect.getMetadata("__guards__", AdminCampusDriveContactController) ?? []) as {
      name: string;
    }[];
    expect(guards.map((g) => g.name)).toEqual([AdminAuthGuard.name, AdminRolesGuard.name]);
    expect(
      Reflect.getMetadata(ADMIN_CAPABILITY_KEY, AdminCampusDriveContactController),
    ).toBeUndefined();
  });

  it("declares the capability the company archive (the admin company delete) declares", () => {
    const archive = (AdminCompaniesController.prototype as unknown as Record<string, object>)
      .archiveCompany!;
    expect(Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto.eraseContact!)).toBe(
      Reflect.getMetadata(ADMIN_CAPABILITY_KEY, archive),
    );
    expect(Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto.eraseContact!)).toBe("manage_companies");
  });

  it("lets exactly the company-archive roles through; every other role 403; no session 401", () => {
    const allowed = ADMIN_CAPABILITY_MATRIX.manage_companies;
    expect([...allowed].sort()).toEqual(["ops_admin", "super_admin"]);
    for (const role of ROLES) {
      if (allowed.includes(role)) {
        expect(guard.canActivate(ctxFor(admin(role))), role).toBe(true);
      } else {
        expect(() => guard.canActivate(ctxFor(admin(role))), role).toThrow(ForbiddenException);
      }
    }
    expect(() => guard.canActivate(ctxFor(undefined))).toThrow(UnauthorizedException);
  });
});

describe("#2991 erase a campus-drive contact — contract", () => {
  it("takes a uuid id only", () => {
    expect(
      AdminCampusDriveRequestParamsSchema.safeParse({ id: "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d" })
        .success,
    ).toBe(true);
    expect(AdminCampusDriveRequestParamsSchema.safeParse({ id: "not-a-uuid" }).success).toBe(false);
  });

  it("needs a written reason, strict, with no phone or other hard identifier in it", () => {
    expect(AdminEraseDriveContactSchema.safeParse({ reason_text: REASON }).success).toBe(true);
    expect(AdminEraseDriveContactSchema.safeParse({}).success).toBe(false);
    expect(AdminEraseDriveContactSchema.safeParse({ reason_text: "too short" }).success).toBe(
      false,
    );
    expect(
      AdminEraseDriveContactSchema.safeParse({
        reason_text: "Contact on +919876543210 asked to be erased",
      }).success,
    ).toBe(false);
    expect(
      AdminEraseDriveContactSchema.safeParse({ reason_text: REASON, admin_id: "x" }).success,
    ).toBe(false);
  });
});

describe("reasonNamesContact", () => {
  it("finds any name part of three or more characters as a whole word, in any case", () => {
    expect(reasonNamesContact("Asha Patil asked us to erase her details", "Asha Patil")).toBe(true);
    expect(reasonNamesContact("patil asked us by phone to erase this", "Asha Patil")).toBe(true);
    expect(reasonNamesContact("Request from ASHA, by letter on file", "Asha Patil")).toBe(true);
  });

  it("matches Devanagari names whole, vowel signs included", () => {
    expect(reasonNamesContact("आशा ने अनुरोध किया", "आशा पाटिल")).toBe(true);
    expect(reasonNamesContact("संपर्क व्यक्ति ने अनुरोध किया", "आशा पाटिल")).toBe(false);
  });

  it("does not refuse a reason that only contains a name part inside another word, or a short part", () => {
    expect(reasonNamesContact("The contact asked us to erase this", "Ram Om")).toBe(false);
    expect(reasonNamesContact("Programme contact asked for erasure", "Ram")).toBe(false);
    expect(reasonNamesContact(REASON, "Asha Patil")).toBe(false);
  });
});
