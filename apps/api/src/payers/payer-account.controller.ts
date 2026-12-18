import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Patch,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import { Ctx, type RequestContext } from "../common/request-context";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { PayerAuthGuard, CurrentPayer, type AuthenticatedPayer } from "./payer-auth.guard";
import { PayerCompanyProfileGuard } from "./payer-company-profile.guard";
import { PayerAccountService } from "./payer-account.service";
import { PayerAccountDeletionService } from "./payer-account-deletion.service";
import {
  PayerUpdateSchema,
  type PayerDeleteCancelResponse,
  type PayerDeleteImmediateResponse,
  type PayerDeleteScheduledResponse,
  type PayerMeDto,
  type PayerUpdateDto,
} from "./payer-account.dto";
import {
  PayerAcceptTermsSchema,
  type PayerAcceptTermsDto,
  PayerCompanyProfileBodySchema,
  PayerCompanyProfilePatchSchema,
  type PayerCompanyProfileDto,
  type PayerCompanyProfilePatchDto,
  type PayerCompanyProfileResponse,
} from "./payer-company-profile.dto";
import { PayerCompanyProfileService } from "./payer-company-profile.service";
import {
  PayerLogoUploadUrlSchema,
  SetPayerLogoSchema,
  type PayerLogoResponse,
  type PayerLogoUploadUrlDto,
  type PayerLogoUploadUrlResponse,
  type SetPayerLogoDto,
} from "./payer-logo.dto";
import { PayerLogoService } from "./payer-logo.service";

/**
 * The FIRST payer-authenticated route group (ADR-0019 LC-1 / TD33, slice 1).
 *
 * Every route here is reachable by EXACTLY ONE principal class — the payer session
 * via {@link PayerAuthGuard} (distinct from the worker session and the ops
 * `InternalServiceGuard`). The authenticated `payerId` is taken ONLY from the guard
 * principal (`@CurrentPayer`); it is NEVER read from the body/param/query, so no
 * payer can reach another payer's account (horizontal-authz, Decision C — proven by
 * `payer-account.controller.test.ts`).
 */
@Controller("payer")
@UseGuards(PayerAuthGuard, PayerCompanyProfileGuard)
export class PayerAccountController {
  private readonly logger = new Logger(PayerAccountController.name);

  constructor(
    private readonly account: PayerAccountService,
    private readonly deletion: PayerAccountDeletionService = {} as PayerAccountDeletionService,
    @Inject(SERVER_CONFIG)
    private readonly config: ServerConfig = {
      TEST_IMMEDIATE_DELETE_ENABLED: false,
    } as ServerConfig,
    private readonly companyProfile: PayerCompanyProfileService = {} as PayerCompanyProfileService,
    private readonly logo: PayerLogoService = {} as PayerLogoService,
  ) {}

  /**
   * The authenticated payer's OWN account (incl. their own email + masked phone). No other
   * payer is reachable. `no-store` so the response — which carries the payer's own contact —
   * is never written to a shared/proxy cache.
   */
  @Get("me")
  @Header("Cache-Control", "no-store")
  me(@CurrentPayer() payer: AuthenticatedPayer): Promise<PayerMeDto> {
    return this.account.getOwnAccount(payer.id);
  }

  /**
   * Self-edit the authenticated payer's OWN org display name and/or contact phone (PROF-3).
   * Email/role/status are IMMUTABLE — they are not fields on {@link PayerUpdateSchema}, and
   * its `.strict()` rejects them (and a body `payer_id`, and any unknown key) with a 400; an
   * empty body is also a 400 ("nothing to update"). The id is the GUARD principal ONLY (never
   * the body), so no payer can edit another's account. `no-store` for the same reason as `me`
   * — the response carries the payer's own contact. Returns the updated {@link PayerMeDto}.
   */
  @Patch("me")
  @Header("Cache-Control", "no-store")
  updateMe(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Body(new ZodValidationPipe(PayerUpdateSchema)) patch: PayerUpdateDto,
    @Ctx() ctx: RequestContext,
  ): Promise<PayerMeDto> {
    return this.account.updateOwnAccount(payer.id, patch, ctx);
  }

  /**
   * #3180 (P-09) - REAL self-serve payer account deletion: schedules the CALLING payer's
   * erasure after the 7-day grace window (same marker + sweep shape as worker deletion).
   * Identity is the guard's `payer.id` only; idempotent (a repeat returns the existing due
   * time). The payer can cancel anytime during grace via POST /payer/me/delete/cancel.
   */
  @Delete("me")
  @Header("Cache-Control", "no-store")
  requestDelete(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ): Promise<PayerDeleteScheduledResponse> {
    return this.deletion.schedule(payer.id, ctx);
  }

  /** #3180 (P-09) - alias for the real deletion request (`POST /payer/me/delete`). */
  @Post("me/delete")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  requestDeletePost(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ): Promise<PayerDeleteScheduledResponse> {
    return this.deletion.schedule(payer.id, ctx);
  }

  /** #3180 (P-09) - cancel a pending self-serve deletion during the grace window. */
  @Post("me/delete/cancel")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  cancelDelete(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ): Promise<PayerDeleteCancelResponse> {
    return this.deletion.cancel(payer.id, ctx);
  }

  /**
   * QA-ONLY immediate hard-delete seam (the payer mirror of
   * `POST /auth/account/delete/immediate`). Erases the CALLING payer's account
   * RIGHT NOW — no grace — so QA can reproduce a real payer deletion WITHOUT a
   * DBA. Identity is ALWAYS the guard's `payer.id`, never a body (no IDOR).
   *
   * GATED, DEFAULT OFF: while `TEST_IMMEDIATE_DELETE_ENABLED` is off this route
   * answers a NEUTRAL 404 (behaves as if it does not exist). The check runs
   * INSIDE the handler (after `PayerAuthGuard`), so an unauthenticated token is
   * still the guard's normal 401 — only an AUTHED caller on a DISABLED build
   * sees the 404. Same `assertAuthConfig` boot-refusal posture as the worker
   * seam: arming the flag outside development/test/staging refuses to boot.
   *
   * A payer whose solo org has NO other members gets the org removed with them;
   * a payer owning a SHARED org gets a 409 (a test tap must never destroy a
   * team's org — remove or transfer it first). Billing rails are PII-free
   * opaque refs with no FK and intentionally SURVIVE (B2). Idempotent: an
   * already-gone payer is still `{ ok: true }`.
   */
  @Post("me/delete/immediate")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async deleteImmediate(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ): Promise<PayerDeleteImmediateResponse> {
    if (!this.config.TEST_IMMEDIATE_DELETE_ENABLED) throw new NotFoundException("Not found");
    await this.deletion.execute(payer.id, ctx);
    this.logger.warn(
      `QA immediate delete payer=${payer.id.slice(0, 8)} via POST /payer/me/delete/immediate`,
    );
    return { ok: true };
  }

  /**
   * Self-serve company registration (job-portal parity) — the caller's OWN company
   * profile. Create-or-update (full replace per supplied field; nullable clears), then
   * read back. `verification_status` is read-only here (admin-owned); GSTIN is
   * compulsory and globally unique (409 on a duplicate).
   *
   * The id is ALWAYS the guard principal, never the body: the union body schema
   * accepts exactly one role's shape, and the service re-checks it against the
   * account's stored role, so no payer can write another company's record or the
   * other kind's fields. `no-store`: the response names the caller's own company.
   */
  @Post("company-profile")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  completeCompanyProfile(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Body(new ZodValidationPipe(PayerCompanyProfileBodySchema)) dto: PayerCompanyProfileDto,
    @Ctx() ctx: RequestContext,
  ): Promise<PayerCompanyProfileResponse & { is_new_profile: boolean }> {
    return this.companyProfile.completeOwnProfile(payer.id, dto, ctx);
  }

  /** Read the caller's OWN company profile (its own details included, phone masked). */
  @Get("company-profile")
  @Header("Cache-Control", "no-store")
  companyProfileMe(
    @CurrentPayer() payer: AuthenticatedPayer,
  ): Promise<PayerCompanyProfileResponse> {
    return this.companyProfile.getOwnProfile(payer.id);
  }

  /**
   * EDIT the caller's own company record — partial, so fixing one field does not mean
   * re-entering the GSTIN, the phone and the contact person. Every field is optional;
   * `terms_accepted` is not part of an edit (it is the registration gate).
   */
  @Patch("company-profile")
  @Header("Cache-Control", "no-store")
  updateCompanyProfile(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Body(new ZodValidationPipe(PayerCompanyProfilePatchSchema))
    dto: PayerCompanyProfilePatchDto,
    @Ctx() ctx: RequestContext,
  ): Promise<PayerCompanyProfileResponse> {
    return this.companyProfile.updateOwnProfile(payer.id, dto, ctx);
  }

  /**
   * #3121 — accept the Terms of Service and Privacy Policy from the company-details reminder (a
   * company moved from Campus, or one registered before acceptance was recorded). The body must
   * say `{ "terms_accepted": true }`; anything else is a 400. Never a block: until this is
   * called, `GET /payer/me` keeps `terms_accepted` in `profile_missing_fields`.
   */
  @Post("company-profile/terms")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  acceptTerms(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Body(new ZodValidationPipe(PayerAcceptTermsSchema)) _dto: PayerAcceptTermsDto,
    @Ctx() ctx: RequestContext,
  ): Promise<{ terms_accepted: true }> {
    return this.companyProfile.acceptTerms(payer.id, ctx);
  }

  // ── #3115 — the company's logo (private bucket, short-lived links; 503 while it is not set up) ──

  /** Mint a signed upload link for one logo image (PNG, JPEG or WebP). */
  @Post("company-profile/logo/upload-url")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  logoUploadUrl(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Body(new ZodValidationPipe(PayerLogoUploadUrlSchema)) dto: PayerLogoUploadUrlDto,
  ): Promise<PayerLogoUploadUrlResponse> {
    return this.logo.createUploadUrl(payer.id, dto);
  }

  /** Record the uploaded image as the company's logo, replacing any earlier one. */
  @Put("company-profile/logo")
  @Header("Cache-Control", "no-store")
  setLogo(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Body(new ZodValidationPipe(SetPayerLogoSchema)) dto: SetPayerLogoDto,
  ): Promise<PayerLogoResponse> {
    return this.logo.setLogo(payer.id, dto);
  }

  /** The company's own logo as a short-lived link (`logo_url` null when it has none). */
  @Get("company-profile/logo")
  @Header("Cache-Control", "no-store")
  getLogo(@CurrentPayer() payer: AuthenticatedPayer): Promise<PayerLogoResponse> {
    return this.logo.getLogo(payer.id);
  }

  /** Remove the company's logo. */
  @Delete("company-profile/logo")
  @Header("Cache-Control", "no-store")
  removeLogo(@CurrentPayer() payer: AuthenticatedPayer): Promise<{ removed: boolean }> {
    return this.logo.removeLogo(payer.id);
  }
}
