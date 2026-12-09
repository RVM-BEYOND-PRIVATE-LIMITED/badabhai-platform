import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { Ctx, type RequestContext } from "../../common/request-context";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { AdminSettleView } from "../../unlocks/admin-settle";
import { UnlockService } from "../../unlocks/unlocks.service";
import { AdminAuthGuard, CurrentAdmin, type AuthenticatedAdmin } from "../admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "../admin-roles.guard";
import { SettlePaymentOrderSchema, type SettlePaymentOrderDto } from "./admin-payment-settle.dto";

/**
 * Play launch PL-K21 (P-44) — the admin "settle this order" action.
 *
 *   POST /admin/payment-orders/:id/settle   settle a real order on a Razorpay payment our books
 *                                           missed, or a held order Razorpay shows paid in full.
 *
 * {@link AdminAuthGuard} + {@link AdminRolesGuard}, capability `refund_payments`: the same
 * super_admin-only row as refunds (owner ruling 2026-11-18). Both are corrections of a real order
 * against Razorpay's record, so no new matrix row is needed. The actor is always
 * `@CurrentAdmin().id`. Razorpay's record decides (`UnlockService.settleOrderForAdmin`).
 */
@Controller("admin")
@UseGuards(AdminAuthGuard, AdminRolesGuard)
export class AdminPaymentSettleController {
  constructor(private readonly unlocks: UnlockService) {}

  @Post("payment-orders/:id/settle")
  @HttpCode(200)
  @RequireAdminRole("refund_payments")
  settleOrder(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(SettlePaymentOrderSchema)) dto: SettlePaymentOrderDto,
    @Ctx() ctx: RequestContext,
  ): Promise<AdminSettleView> {
    return this.unlocks.settleOrderForAdmin(
      admin.id,
      id,
      { paymentId: dto.payment_id, reasonText: dto.reason_text },
      ctx,
    );
  }
}
