import { Body, Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from "@nestjs/common";
import { Ctx, type RequestContext } from "../../common/request-context";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import {
  PayerAuthGuard,
  CurrentPayer,
  type AuthenticatedPayer,
} from "../../payers/payer-auth.guard";
import { PayerCompanyProfileGuard } from "../../payers/payer-company-profile.guard";
import { PayerRoleGuard, PayerRoles } from "../../payers/payer-role.guard";
import { SubjectRateLimit } from "../../common/rate-limit/subject-rate-limit.service";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../../config/config.module";
import { JobPostingChatService } from "./job-posting-chat.service";
import {
  StartJobPostingChatSchema,
  PostJobPostingChatMessageSchema,
  JobPostingChatSessionParamSchema,
  PublishJobPostingChatSchema,
  type StartJobPostingChatDto,
  type PostJobPostingChatMessageDto,
  type JobPostingChatSessionParamDto,
  type PublishJobPostingChatDto,
} from "./job-posting-chat.dto";

/**
 * AI job-posting chat (ADR-0035) — the payer's conversational route to a job posting.
 *
 * THIN BY CONTRACT: this class does HTTP and nothing else. Every route hands
 * `payer.id` — the VERIFIED SESSION payer from {@link PayerAuthGuard}, never a body or
 * URL value (XB-A) — plus the parsed DTO to {@link JobPostingChatService}. No data
 * access, no ownership decisions, no events live here.
 *
 * A new route group under `/payer/job-posting-chat`, a sibling of
 * {@link import("../payer-job-postings.controller").PayerJobPostingsController} and
 * class-guarded exactly like it. It is an INPUT SURFACE, not a second job-creation
 * path: `publish` calls the same posting create the manual form uses
 * (`JobPostingsService.createInScope`, behind the form's `createForPayer`), which already
 * emits `job_posting.created`.
 *
 * Every `:id` route returns the SAME neutral 404 for an unknown session and for
 * another payer's session, so none of them can be used to probe for valid ids.
 *
 * `publish` creates a COMPANY posting, so it is employer-only (#1885) via the same
 * {@link PayerRoleGuard} + `@PayerRoles("employer")` pair as the manual form's writes. The
 * other routes carry no role metadata, so the guard is a no-op on them.
 */
@Controller("payer/job-posting-chat")
@UseGuards(PayerAuthGuard, PayerRoleGuard, PayerCompanyProfileGuard)
export class JobPostingChatController {
  /**
   * PAY-SEC-07 — this surface SPENDS. Every `session` and `message` turn is a paid LLM call, so
   * an uncapped route lets one authenticated payer bill the platform without limit. The cap is
   * per-PAYER (the verified session id, never a body value) and shares the single
   * `SubjectRateLimit` counter rather than adding a third copy of INCR/EXPIRE.
   *
   * The read routes (`sessions`, `sessions/:id/messages`) are deliberately NOT capped: they touch
   * no provider and are already tenant-scoped, so a cap there would only degrade legitimate use.
   *
   * THE CAP COMES FROM THE INJECTED CONFIG, not from `loadServerConfig()` at field-initializer
   * time. `loadServerConfig` re-parses `process.env` on every call and is not memoized, so
   * calling it here would have re-validated the entire environment when Nest constructed this
   * controller and thrown from a constructor if anything were missing — while every other
   * consumer in this app (74 of them) reads the ONE validated object the `SERVER_CONFIG`
   * provider already built. A second source of config also means a test, or any future
   * environment-specific provider, cannot change this cap: the value would be read straight out
   * of the ambient process instead of from the container.
   */
  constructor(
    private readonly chat: JobPostingChatService,
    private readonly rateLimit: SubjectRateLimit,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
  ) {}

  /** Charge one unit of the payer's hourly AI budget, or 429. */
  private async assertChatBudget(payerId: string): Promise<void> {
    await this.rateLimit.assertWithinHourlyCap(
      "payer_job_posting_chat",
      payerId,
      this.config.PAYER_JOB_POSTING_CHAT_PER_HOUR,
    );
  }

  /** Start a conversation owned by the caller. Nothing is read from the body. */
  @Post("session")
  @HttpCode(201)
  async startSession(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Body(new ZodValidationPipe(StartJobPostingChatSchema)) _dto: StartJobPostingChatDto,
    @Ctx() ctx: RequestContext,
  ) {
    await this.assertChatBudget(payer.id);
    return this.chat.startSession(payer.id, ctx);
  }

  /** Send one payer turn; get the engine's reply + the updated draft back. */
  @Post("message")
  @HttpCode(201)
  async postMessage(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Body(new ZodValidationPipe(PostJobPostingChatMessageSchema))
    dto: PostJobPostingChatMessageDto,
    @Ctx() ctx: RequestContext,
  ) {
    await this.assertChatBudget(payer.id);
    return this.chat.postMessage(payer.id, dto, ctx);
  }

  /**
   * The caller's own conversations, most recently active first — the CROSS-DEVICE
   * "continue where I left off" entry point both payer-web and the payer app call on
   * load. Resume works because the list is keyed to the payer ACCOUNT, not to the
   * device or browser session that started the conversation.
   */
  @Get("sessions")
  listSessions(@CurrentPayer() payer: AuthenticatedPayer) {
    return this.chat.listSessions(payer.id);
  }

  /**
   * Hydrate one conversation's transcript (plus its status and current draft) so a
   * second device can redraw the whole surface, not just the bubbles.
   *
   * The id comes from the URL and is attacker-controlled; the service proves ownership
   * before reading a row, and a miss is a 404 — never a 403, which would confirm the
   * id exists and turn this into an existence oracle for another payer's conversation.
   */
  @Get("sessions/:id/messages")
  listMessages(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Param(new ZodValidationPipe(JobPostingChatSessionParamSchema))
    params: JobPostingChatSessionParamDto,
  ) {
    return this.chat.listMessages(payer.id, params.id);
  }

  /**
   * Publish the collected draft as a real job posting. 201 — a row is created (by the
   * existing posting create, `JobPostingsService.createInScope`, which owns the
   * `job_posting.created` event).
   */
  @Post("sessions/:id/publish")
  @HttpCode(201)
  @PayerRoles("employer")
  publish(
    @CurrentPayer() payer: AuthenticatedPayer,
    @Param(new ZodValidationPipe(JobPostingChatSessionParamSchema))
    params: JobPostingChatSessionParamDto,
    @Body(new ZodValidationPipe(PublishJobPostingChatSchema)) dto: PublishJobPostingChatDto,
    @Ctx() ctx: RequestContext,
  ) {
    return this.chat.publish(payer.id, params.id, ctx, dto);
  }
}
