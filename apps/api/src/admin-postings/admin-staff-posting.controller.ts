import { Body, Controller, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { Ctx, type RequestContext } from "../common/request-context";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { AdminAuthGuard, CurrentAdmin, type AuthenticatedAdmin } from "../admin/admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "../admin/admin-roles.guard";
import {
  StaffPostingCreateSchema,
  StaffPostingPublishSchema,
  type StaffPostingCreateDto,
  type StaffPostingPublishDto,
} from "./admin-staff-posting.dto";
import { AdminPostingTargetParamsSchema, type AdminPostingTargetParamsDto } from "./admin-postings.dto";
import { AdminStaffPostingService } from "./admin-staff-posting.service";

/**
 * #3117 (switch-over phase 3) — staff create a job as a DRAFT in a company's account; the company
 * publishes it (owner choice (a), 3 Dec 2026). Under `manage_postings` (super_admin, ops_admin), the
 * people who already edit, hide and decide postings. The actor is always the session admin.
 */
@Controller("admin/postings")
@UseGuards(AdminAuthGuard, AdminRolesGuard)
export class AdminStaffPostingController {
  constructor(private readonly service: AdminStaffPostingService) {}

  @Post("for-company")
  @HttpCode(201)
  @RequireAdminRole("manage_postings")
  create(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Body(new ZodValidationPipe(StaffPostingCreateSchema)) dto: StaffPostingCreateDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.create(admin.id, dto, ctx);
  }

  /**
   * #3266 (owner ruling 16 Dec 2026) — publish a draft staff created for the company, instead of
   * leaving it for the company. Same capability as the create. 404: no such posting, or a barred
   * company; 409: not a staff draft.
   */
  @Post(":id/publish-for-company")
  @HttpCode(200)
  @RequireAdminRole("manage_postings")
  publish(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminPostingTargetParamsSchema))
    params: AdminPostingTargetParamsDto,
    @Body(new ZodValidationPipe(StaffPostingPublishSchema)) dto: StaffPostingPublishDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.publish(admin.id, params.id, dto, ctx);
  }
}
