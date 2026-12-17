import { Body, Controller, HttpCode, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { Ctx, type RequestContext } from "../common/request-context";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { AdminAuthGuard, CurrentAdmin, type AuthenticatedAdmin } from "./admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "./admin-roles.guard";
import { AdminActionsService } from "./admin-actions.service";
import { AdminProvisioningService } from "./admin-provisioning.service";
import {
  AdminChangeRoleSchema,
  AdminCreateDirectSchema,
  type AdminCreateDirectDto,
  AdminEraseDetailsSchema,
  type AdminEraseDetailsDto,
  AdminFlagWorkerSchema,
  AdminGrantCreditsSchema,
  AdminInviteSchema,
  AdminTargetParamsSchema,
  AdminWorkerPinResetSchema,
  AdminWorkerSignOutAllSchema,
  AdminWorkerSuspendSchema,
  AdminWorkerUnsuspendSchema,
  AdminWorkerUnflagSchema,
  AdminPayerActionReasonOrEmptySchema,
  type AdminPayerActionReasonDto,
  type AdminChangeRoleDto,
  type AdminFlagWorkerDto,
  type AdminGrantCreditsDto,
  type AdminInviteDto,
  type AdminTargetParamsDto,
  type AdminWorkerPinResetDto,
  type AdminWorkerSignOutAllDto,
  type AdminWorkerSuspendDto,
  type AdminWorkerUnsuspendDto,
  type AdminWorkerUnflagDto,
} from "./admin-actions.dto";

/**
 * Governed admin entity actions (ADR-0025 ADMIN-3a, Decision 3/5/6) — the WRITE half of the
 * Admin Ops Portal. Every route mutates ONE system-of-record (a Postgres row, or the worker's
 * Redis session lineage for #2562's sign-out-all) and emits EXACTLY ONE value-free
 * `admin.action_performed` (the spine stays read-only — emit only, never UPDATE/DELETE on
 * `events`).
 *
 * RBAC (deny-by-default, ONE principal + ONE role per route):
 *   - EVERY route is behind {@link AdminAuthGuard} (authn) + {@link AdminRolesGuard} (authz).
 *   - Each declares EXACTLY ONE {@link RequireAdminRole} capability — the entity-action caps are
 *     super_admin + ops_admin (suspend_payer/grant_credits/force_close_posting/flag_worker);
 *     the `manage_admins` routes are super_admin ONLY (ops_admin → 403). support/analyst are
 *     denied every 3a write.
 *
 * NON-SPOOFABLE actor/target: the actor is ALWAYS `@CurrentAdmin().id` (the session admin —
 * never a body field); the target id is the VALIDATED path param (uuid). No body here carries
 * an actor or target id.
 */
@Controller("admin")
@UseGuards(AdminAuthGuard, AdminRolesGuard)
export class AdminActionsController {
  constructor(
    private readonly service: AdminActionsService,
    // 0144 — direct admin creation (the one admin action that handles a credential).
    private readonly provisioning: AdminProvisioningService,
  ) {}

  // ----- payers -------------------------------------------------------------

  @Post("payers/:id/suspend")
  @HttpCode(200)
  @RequireAdminRole("suspend_payer")
  suspendPayer(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminPayerActionReasonOrEmptySchema)) body: Record<string, unknown>,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.suspendPayer(
      admin.id,
      params.id,
      ctx,
      "reason_text" in body ? (body as AdminPayerActionReasonDto) : undefined,
    );
  }

  @Post("payers/:id/reinstate")
  @HttpCode(200)
  @RequireAdminRole("suspend_payer")
  reinstatePayer(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminPayerActionReasonOrEmptySchema)) body: Record<string, unknown>,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.reinstatePayer(
      admin.id,
      params.id,
      ctx,
      "reason_text" in body ? (body as AdminPayerActionReasonDto) : undefined,
    );
  }

  @Post("payers/:id/credits")
  @HttpCode(200)
  @RequireAdminRole("grant_credits")
  grantCredits(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminGrantCreditsSchema)) dto: AdminGrantCreditsDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.grantCredits(admin.id, params.id, dto, ctx, admin.role);
  }

  // ----- job postings -------------------------------------------------------

  @Post("job-postings/:id/close")
  @HttpCode(200)
  @RequireAdminRole("force_close_posting")
  forceClosePosting(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.forceClosePosting(admin.id, params.id, ctx);
  }

  // ----- workers (flag / unflag) --------------------------------------------

  @Post("workers/:id/flag")
  @HttpCode(200)
  @RequireAdminRole("flag_worker")
  flagWorker(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminFlagWorkerSchema)) dto: AdminFlagWorkerDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.flagWorker(admin.id, params.id, dto, ctx);
  }

  @Post("workers/:id/unflag")
  @HttpCode(200)
  @RequireAdminRole("flag_worker")
  unflagWorker(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminWorkerUnflagSchema)) dto: AdminWorkerUnflagDto,
    @Ctx() ctx: RequestContext,
  ) {
    // #2914/#2948 — the written reason is required and goes to audit_logs; a body-less call is a 400.
    return this.service.unflagWorker(admin.id, params.id, ctx, dto);
  }

  // ----- worker account actions (#2562, manage_worker_account) ----------------

  @Post("workers/:id/sign-out-all")
  @HttpCode(200)
  @RequireAdminRole("manage_worker_account")
  signOutAllWorker(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminWorkerSignOutAllSchema)) dto: AdminWorkerSignOutAllDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.signOutAllWorker(admin.id, params.id, dto, ctx);
  }

  @Post("workers/:id/pin-reset")
  @HttpCode(200)
  @RequireAdminRole("manage_worker_account")
  resetWorkerPin(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminWorkerPinResetSchema)) dto: AdminWorkerPinResetDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.resetWorkerPin(admin.id, params.id, dto, ctx);
  }

  @Post("workers/:id/suspend")
  @HttpCode(200)
  @RequireAdminRole("manage_worker_account")
  suspendWorker(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminWorkerSuspendSchema)) dto: AdminWorkerSuspendDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.suspendWorker(admin.id, params.id, dto, ctx);
  }

  @Post("workers/:id/unsuspend")
  @HttpCode(200)
  @RequireAdminRole("manage_worker_account")
  unsuspendWorker(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminWorkerUnsuspendSchema)) dto: AdminWorkerUnsuspendDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.unsuspendWorker(admin.id, params.id, dto, ctx);
  }

  // ----- admin management (manage_admins — super_admin only) -----------------

  @Post("admins")
  @HttpCode(201)
  @RequireAdminRole("manage_admins")
  inviteAdmin(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Body(new ZodValidationPipe(AdminInviteSchema)) dto: AdminInviteDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.inviteAdmin(admin.id, dto, ctx);
  }

  /**
   * Create an ACTIVE admin directly with a temporary password (migration 0144) — the onboarding
   * path that does not depend on the invite link reaching anyone. 409 when the email is taken.
   */
  @Post("admins/direct")
  @HttpCode(201)
  @RequireAdminRole("manage_admins")
  createAdminDirect(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Body(new ZodValidationPipe(AdminCreateDirectSchema)) dto: AdminCreateDirectDto,
    @Ctx() ctx: RequestContext,
  ): Promise<{ admin_id: string }> {
    return this.provisioning.createDirect(admin.id, dto, ctx);
  }

  @Patch("admins/:id/role")
  @HttpCode(200)
  @RequireAdminRole("manage_admins")
  changeAdminRole(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminChangeRoleSchema)) dto: AdminChangeRoleDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.changeAdminRole(admin.id, params.id, dto, ctx);
  }

  /**
   * Reset another admin's second factor (super_admin only). The recovery path for a lost
   * TOTP device — without it, a lost phone is a permanent lockout.
   */
  @Post("admins/:id/mfa/reset")
  @HttpCode(200)
  @RequireAdminRole("manage_admins")
  resetAdminMfa(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.resetAdminMfa(admin.id, params.id, ctx);
  }

  @Post("admins/:id/suspend")
  @HttpCode(200)
  @RequireAdminRole("manage_admins")
  suspendAdmin(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.suspendAdmin(admin.id, params.id, ctx);
  }

  /**
   * #3243 (ADR-0074 §10) — erase a Campus-created admin's name and email on a DPDP request, and
   * suspend them. 200 `{target_id, changed}`; `changed: false` when already erased. 409 for an
   * admin Campus did not create, 400 for a reason that names the person.
   */
  @Post("admins/:id/erase-details")
  @HttpCode(200)
  @RequireAdminRole("manage_admins")
  eraseAdminDetails(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param(new ZodValidationPipe(AdminTargetParamsSchema)) params: AdminTargetParamsDto,
    @Body(new ZodValidationPipe(AdminEraseDetailsSchema)) dto: AdminEraseDetailsDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.service.eraseAdminDetails(admin.id, params.id, dto, ctx);
  }
}
