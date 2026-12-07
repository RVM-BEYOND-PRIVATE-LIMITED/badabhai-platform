import { Body, Controller, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { Ctx, type RequestContext } from "../../common/request-context";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { AdminAuthGuard, CurrentAdmin, type AuthenticatedAdmin } from "../admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "../admin-roles.guard";
import {
  AdminCampusDriveRequestParamsSchema,
  AdminEraseDriveContactSchema,
  type AdminCampusDriveRequestParamsDto,
  type AdminEraseDriveContactDto,
  type AdminEraseDriveContactResult,
} from "./admin-campus-drive-contact.dto";
import { AdminCampusDriveContactService } from "./admin-campus-drive-contact.service";

/**
 * #2991 — erase the contact person on one campus-drive request (DPDP, at the contact's own request).
 *
 *   POST /admin/campus-drive-requests/:id/erase-contact   manage_companies
 *
 * `manage_companies` (super_admin + ops_admin) because it is the grant that takes a company off the
 * platform (archive), and the issue gives this route the same roles as a company delete. HTTP only:
 * the rules are in {@link AdminCampusDriveContactService}. The body returns ids only, so no
 * `Cache-Control: no-store` (its presence keeps meaning "this body may hold PII").
 */
@Controller("admin/campus-drive-requests")
@UseGuards(AdminAuthGuard, AdminRolesGuard)
export class AdminCampusDriveContactController {
  constructor(private readonly service: AdminCampusDriveContactService) {}

  @Post(":id/erase-contact")
  @HttpCode(200)
  @RequireAdminRole("manage_companies")
  eraseContact(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminCampusDriveRequestParamsSchema))
    params: AdminCampusDriveRequestParamsDto,
    @Body(new ZodValidationPipe(AdminEraseDriveContactSchema)) dto: AdminEraseDriveContactDto,
    @Ctx() ctx: RequestContext,
  ): Promise<AdminEraseDriveContactResult> {
    return this.service.eraseContact(admin, params.id, dto, ctx);
  }
}
