import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../../config/config.module";
import { Ctx, type RequestContext } from "../../common/request-context";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { IpRateLimit } from "../../common/rate-limit/ip-rate-limit.service";
import { AdminAuthGuard, CurrentAdmin, type AuthenticatedAdminSession } from "../admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "../admin-roles.guard";
import { AdminTargetParamsSchema, type AdminTargetParamsDto } from "../admin-actions.dto";
import {
  CampusLinkBeginSchema,
  CampusLinkCompleteSchema,
  CampusSsoBeginSchema,
  CampusSsoCompleteSchema,
  CampusSsoMfaVerifySchema,
  type CampusLinkBeginDto,
  type CampusLinkCompleteDto,
  type CampusSsoBeginDto,
  type CampusSsoCompleteDto,
  type CampusSsoMfaVerifyDto,
} from "./admin-sso.dto";
import { AdminSsoService } from "./admin-sso.service";

/**
 * #3240 / ADR-0074 — Campus admin single sign-on routes. admin-web is the only intended caller
 * (server-to-server); the browser never talks to these directly.
 *
 * PUBLIC (no session yet): `status`, `begin` (stateless: writes nothing), `complete` and
 * `mfa/verify` (their own per-address bucket, ADMIN_SSO_MAX_PER_IP_PER_HOUR). Everything else needs
 * an admin session. Every route but `status` answers 404 while SSO is off.
 */
@Controller("admin")
export class AdminSsoController {
  constructor(
    private readonly sso: AdminSsoService,
    private readonly ipRateLimit: IpRateLimit,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
  ) {}

  @Get("sso/campus/status")
  @Header("Cache-Control", "no-store")
  status() {
    return this.sso.status();
  }

  @Post("sso/campus/begin")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  begin(@Body(new ZodValidationPipe(CampusSsoBeginSchema)) dto: CampusSsoBeginDto) {
    return this.sso.beginSignIn(dto.return_to);
  }

  @Post("sso/campus/complete")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async complete(
    @Body(new ZodValidationPipe(CampusSsoCompleteSchema)) dto: CampusSsoCompleteDto,
    @Req() req: Request,
    @Ctx() ctx: RequestContext,
  ) {
    await this.assertWithinSsoCap(req);
    return this.sso.completeSignIn(dto, ctx);
  }

  @Post("sso/campus/mfa/verify")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async verifyMfa(
    @Body(new ZodValidationPipe(CampusSsoMfaVerifySchema)) dto: CampusSsoMfaVerifyDto,
    @Req() req: Request,
    @Ctx() ctx: RequestContext,
  ) {
    await this.assertWithinSsoCap(req);
    return this.sso.verifyMfa(dto, ctx);
  }

  // ── the signed-in admin's own link (R4) ───────────────────────────────────────────────

  @Get("me/campus-link")
  @UseGuards(AdminAuthGuard)
  @Header("Cache-Control", "no-store")
  linkState(@CurrentAdmin() admin: AuthenticatedAdminSession) {
    return this.sso.linkState(admin);
  }

  @Post("me/campus-link/begin")
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  @Header("Cache-Control", "no-store")
  linkBegin(
    @CurrentAdmin() admin: AuthenticatedAdminSession,
    @Body(new ZodValidationPipe(CampusLinkBeginSchema)) dto: CampusLinkBeginDto,
  ) {
    return this.sso.beginLink(admin, dto.code, dto.return_to);
  }

  @Post("me/campus-link/complete")
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  @Header("Cache-Control", "no-store")
  linkComplete(
    @CurrentAdmin() admin: AuthenticatedAdminSession,
    @Body(new ZodValidationPipe(CampusLinkCompleteSchema)) dto: CampusLinkCompleteDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.sso.completeLink(admin, dto, ctx);
  }

  @Delete("me/campus-link")
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  unlink(@CurrentAdmin() admin: AuthenticatedAdminSession, @Ctx() ctx: RequestContext) {
    return this.sso.unlink(admin, ctx);
  }

  // ── approval (R2), super_admin ────────────────────────────────────────────────────────

  @Get("campus-sso/awaiting-approval")
  @UseGuards(AdminAuthGuard, AdminRolesGuard)
  @RequireAdminRole("manage_admins")
  @Header("Cache-Control", "no-store")
  awaitingApproval() {
    return this.sso.awaitingApproval();
  }

  @Post("campus-sso/admins/:id/approve")
  @HttpCode(200)
  @UseGuards(AdminAuthGuard, AdminRolesGuard)
  @RequireAdminRole("manage_admins")
  approve(
    @CurrentAdmin() admin: AuthenticatedAdminSession,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.sso.approve(admin, params.id, ctx);
  }

  /** The SSO routes' own bucket (see ADMIN_SSO_MAX_PER_IP_PER_HOUR). Fails closed on Redis down. */
  private assertWithinSsoCap(req: Request): Promise<void> {
    return this.ipRateLimit.assertWithinHourlyIpCap(
      "admin_sso",
      req.ip ?? "unknown",
      this.config.ADMIN_SSO_MAX_PER_IP_PER_HOUR,
    );
  }
}
