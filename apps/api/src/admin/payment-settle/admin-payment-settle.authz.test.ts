import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AdminRole } from "@badabhai/db";
import { AdminAuthGuard, type AuthenticatedAdmin } from "../admin-auth.guard";
import { ADMIN_CAPABILITY_KEY, AdminRolesGuard } from "../admin-roles.guard";
import { SettlePaymentOrderSchema } from "./admin-payment-settle.dto";
import { AdminPaymentSettleController } from "./admin-payment-settle.controller";

/**
 * Play launch PL-K21 (P-44) — the admin settle route: guarded, the refunds' capability
 * (`refund_payments`: super_admin only), the actor always the session admin, and a body that is a
 * Razorpay payment id and a written reason, nothing else.
 */

const proto = AdminPaymentSettleController.prototype as unknown as Record<string, object>;
const admin = (role: AdminRole): AuthenticatedAdmin => ({ id: "a", role, sid: "s" });
const guard = new AdminRolesGuard(new Reflector());
const ORDER = "0a000000-0000-4000-8000-000000000001";
const REASON = "Webhook lost; Razorpay shows the payment captured";

function ctxFor(who: AuthenticatedAdmin | undefined): ExecutionContext {
  const handler = () => undefined;
  Reflect.defineMetadata(
    ADMIN_CAPABILITY_KEY,
    Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto.settleOrder!),
    handler,
  );
  const req = { admin: who };
  return {
    getHandler: () => handler,
    getClass: () => AdminPaymentSettleController,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe("PL-K21 admin settle — authz", () => {
  it("exposes exactly the one settle route, at POST /admin/payment-orders/:id/settle", () => {
    const methods = Object.getOwnPropertyNames(AdminPaymentSettleController.prototype).filter(
      (m) => m !== "constructor",
    );
    expect(methods).toEqual(["settleOrder"]);
    expect(Reflect.getMetadata("path", AdminPaymentSettleController)).toBe("admin");
    expect(Reflect.getMetadata("path", proto.settleOrder!)).toBe("payment-orders/:id/settle");
    // RequestMethod.POST === 1
    expect(Reflect.getMetadata("method", proto.settleOrder!)).toBe(1);
  });

  it("is behind AdminAuthGuard + AdminRolesGuard at the class level", () => {
    const guards = (Reflect.getMetadata("__guards__", AdminPaymentSettleController) ?? []) as {
      name: string;
    }[];
    expect(guards.map((g) => g.name)).toEqual([AdminAuthGuard.name, AdminRolesGuard.name]);
  });

  it("declares refund_payments on the route; none on the class", () => {
    expect(Reflect.getMetadata(ADMIN_CAPABILITY_KEY, AdminPaymentSettleController)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_CAPABILITY_KEY, proto.settleOrder!)).toBe("refund_payments");
  });

  it("super_admin only; ops_admin, support and analyst 403; no session 401", () => {
    expect(guard.canActivate(ctxFor(admin("super_admin")))).toBe(true);
    for (const role of ["ops_admin", "support", "analyst"] as AdminRole[]) {
      expect(() => guard.canActivate(ctxFor(admin(role))), role).toThrow(ForbiddenException);
    }
    expect(() => guard.canActivate(ctxFor(undefined))).toThrow(UnauthorizedException);
  });
});

describe("PL-K21 admin settle — the controller and the body", () => {
  it("names the session admin, never a body field", async () => {
    const unlocks = { settleOrderForAdmin: vi.fn(async () => ({})) };
    const c = new AdminPaymentSettleController(unlocks as never);
    const me = { id: "session-admin", role: "super_admin", sid: "s" } as AuthenticatedAdmin;
    await c.settleOrder(
      me,
      ORDER,
      { payment_id: "pay_ABC123def", reason_text: REASON },
      {} as never,
    );
    expect(unlocks.settleOrderForAdmin).toHaveBeenCalledWith(
      "session-admin",
      ORDER,
      { paymentId: "pay_ABC123def", reasonText: REASON },
      {},
    );
  });

  it("a Razorpay payment id and a written reason; nothing else can ride along", () => {
    const ok = { payment_id: "pay_ABC123def", reason_text: REASON };
    expect(SettlePaymentOrderSchema.safeParse(ok).success).toBe(true);
    expect(
      SettlePaymentOrderSchema.parse({ ...ok, payment_id: "  pay_ABC123def " }).payment_id,
    ).toBe("pay_ABC123def");
    for (const bad of ["order_ABC123def", "pay_", "pay_ab", "pay_ABC 123def", "pay_ABC123def;--"]) {
      expect(SettlePaymentOrderSchema.safeParse({ ...ok, payment_id: bad }).success, bad).toBe(
        false,
      );
    }
    expect(SettlePaymentOrderSchema.safeParse({ payment_id: "pay_ABC123def" }).success).toBe(false);
    expect(SettlePaymentOrderSchema.safeParse({ ...ok, reason_text: "too short" }).success).toBe(
      false,
    );
    expect(SettlePaymentOrderSchema.safeParse({ ...ok, amount_paise: 1 }).success).toBe(false);
    expect(SettlePaymentOrderSchema.safeParse({ ...ok, admin_id: "x" }).success).toBe(false);
  });
});
