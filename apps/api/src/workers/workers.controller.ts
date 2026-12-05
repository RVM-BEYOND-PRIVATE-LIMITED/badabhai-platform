import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Ip,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import { clampLimit } from "../common/pagination";
import { Ctx, type RequestContext } from "../common/request-context";
import { IpRateLimit } from "../common/rate-limit/ip-rate-limit.service";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import {
  WorkerAuthGuard,
  CurrentWorker,
  type AuthenticatedWorker,
} from "../auth/worker-auth.guard";
import { ConsentGuard } from "../auth/consent.guard";
import { InternalServiceGuard } from "../common/guards/internal-service.guard";
import { WorkersRepository } from "./workers.repository";
import { WorkersService } from "./workers.service";
import { projectProfileForOps, projectResumeForOps } from "./ops-profile-projection";
import { withoutPlaceholderRows } from "../resume/resume-text-placeholders";
import {
  SetWorkerNameSchema,
  type SetWorkerNameDto,
  SetMyNameSchema,
  type SetMyNameDto,
  UpdateResumePrefsSchema,
  type UpdateResumePrefsDto,
  ConfirmPhotoSchema,
  type ConfirmPhotoDto,
  SetMyWhatsappSchema,
  type SetMyWhatsappDto,
  ResumeErasureBackfillSchema,
  type ResumeErasureBackfillDto,
  type ResumeErasureBackfillResponse,
  type MyWhatsappResponse,
  type WorkerProfileSummary,
  type WorkerResumeFields,
  type WorkerProfileBundle,
  type OpsWorkerProfileDetail,
} from "./workers.dto";

@Controller("workers")
export class WorkersController {
  constructor(
    private readonly workers: WorkersRepository,
    private readonly workersService: WorkersService,
    private readonly ipRateLimit: IpRateLimit,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
  ) {}

  /**
   * List workers (newest first) with latest-profile summary. No PII.
   *
   * R28 — guarded because an unauthenticated list is a WORKER ENUMERATION oracle
   * regardless of how faceless each row is: the count, the ids and the join dates
   * are themselves the supply intelligence a competitor would pay for.
   */
  @UseGuards(InternalServiceGuard)
  @Get()
  async list(@Query("limit") limit?: string) {
    return { workers: await this.workers.list(clampLimit(limit)) };
  }

  /**
   * Worker SELF-view profile summary (TD54 — the app's home "my profile" card).
   * The worker is taken from the bearer token via @CurrentWorker — NEVER from a
   * path/body id (no IDOR). Consent-gated like every worker-self read of profile
   * data (CLAUDE.md §2 invariant #6) — hence WorkerAuthGuard THEN ConsentGuard
   * (ConsentGuard reads `req.worker`, which WorkerAuthGuard attaches).
   *
   * NO PII in the response (no name — an OPEN escalation, see
   * docs/worker-profile-summary-spec.md — and never phone/hash) and NO event:
   * a read-only self-view is not a material state change (§1).
   *
   * ROUTE ORDER: declared BEFORE the `:id/profile` param route below so a literal
   * "me" path segment is never captured as an `:id` (Nest matches in declaration
   * order within a controller).
   */
  @Get("me/profile-summary")
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async getMyProfileSummary(
    @CurrentWorker() worker: AuthenticatedWorker,
  ): Promise<WorkerProfileSummary> {
    return this.workersService.getProfileSummary(worker.id);
  }

  /**
   * Worker SELF-view of the editable resume "safe fields" (the "Aap control karte
   * hain" edit screen loads this): the worker's OWN name spelling + the two display
   * prefs. Worker from @CurrentWorker (never a path/body id); consent-gated like
   * every worker-self profile read (WorkerAuthGuard THEN ConsentGuard).
   *
   * Returns the worker's OWN name — a self-read, not a cross-actor leak; it never
   * enters an event/log/ai_jobs/LLM. NO event (a read is not a state change, §1).
   *
   * ROUTE ORDER: declared BEFORE the `:id/profile` param route so the literal "me"
   * segment is never captured as an `:id` (Nest matches in declaration order).
   */
  @Get("me/resume-fields")
  @Header("Cache-Control", "no-store") // response carries the worker's own name (PII) — never cache
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async getMyResumeFields(
    @CurrentWorker() worker: AuthenticatedWorker,
  ): Promise<WorkerResumeFields> {
    return this.workersService.getResumeFields(worker.id);
  }

  /**
   * ADR-0032 — short-lived signed READ url for the worker's OWN profile photo.
   * Own-session only (@CurrentWorker, never body/path — no IDOR); consent-gated.
   * The signed URL is a bearer credential: no-store, never logged, never emitted.
   * 404 when no photo; 503 while WORKER_PHOTOS_BUCKET is unset (dormant).
   * NO event (a read is not a state change, §1).
   *
   * ROUTE ORDER: declared BEFORE the `:id/profile` param route so the literal "me"
   * segment is never captured as an `:id` (Nest matches in declaration order).
   */
  @Get("me/photo-url")
  @Header("Cache-Control", "no-store") // response carries a signed bearer URL — never cache
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async getMyPhotoUrl(
    @CurrentWorker() worker: AuthenticatedWorker,
  ): Promise<{ url: string; expires_in: number }> {
    return this.workersService.getPhotoUrl(worker.id);
  }

  /**
   * ADR-0042 D9 / Layer A (a) — the worker's optional WhatsApp number, OWN SESSION ONLY.
   *
   * GET returns the caller's own number (decrypted); PUT sets, replaces or clears it
   * (`null` clears). The number is PII: encrypted at rest, never in an event or log, and it
   * appears on the worker's own résumé copy only — `ResumeAudience` gates the employer copy.
   * `no-store` on the GET because the response is the number itself.
   *
   * ROUTE ORDER: declared BEFORE the `:id/profile` param route so the literal "me" segment
   * is never captured as an `:id` (Nest matches in declaration order).
   */
  @Get("me/whatsapp")
  @Header("Cache-Control", "no-store")
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async getMyWhatsapp(@CurrentWorker() worker: AuthenticatedWorker): Promise<MyWhatsappResponse> {
    return this.workersService.getWhatsapp(worker.id);
  }

  @Put("me/whatsapp")
  @HttpCode(200)
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async setMyWhatsapp(
    @CurrentWorker() worker: AuthenticatedWorker,
    @Body(new ZodValidationPipe(SetMyWhatsappSchema)) dto: SetMyWhatsappDto,
    @Ctx() ctx: RequestContext,
  ): Promise<{ worker_id: string; has_whatsapp: boolean }> {
    return this.workersService.setWhatsapp(worker.id, dto, ctx);
  }

  /**
   * Worker SELF-view of their latest profile + latest generated resume — the
   * bundle the worker app uses to restore `profileId` and reuse an existing
   * resume (resume tab + the onboarding "building" step call this before
   * POST /resume/generate). Worker from @CurrentWorker (never a path/body id —
   * no IDOR); consent-gated like every worker-self profile read.
   *
   * Serves the same `{ profile, resume }` ENVELOPE the ops `:id/profile` route
   * below returns (the app parses `profile.id` + `resume.id`/`resume_text`), but
   * WORKER-authed instead of InternalServiceGuard. Without this route the app's
   * `GET /workers/me/profile` fell through to `:id/profile` (id="me") and 401'd on
   * the internal-token guard, which broke resume generation entirely.
   *
   * EXPLICIT PROJECTION, not the raw rows the ops route returns — see
   * {@link WorkerProfileBundle} for why that distinction is load-bearing on a
   * worker-authed path (embedding vector, raw AI drafts, private-bucket key).
   *
   * ROUTE ORDER: declared BEFORE the `:id/profile` param route so the literal
   * "me" segment is never captured as an `:id` (Nest matches in declaration order).
   */
  @Get("me/profile")
  @Header("Cache-Control", "no-store")
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async getMyProfile(@CurrentWorker() worker: AuthenticatedWorker): Promise<WorkerProfileBundle> {
    const [profile, resume] = await Promise.all([
      this.workers.latestProfile(worker.id),
      this.workers.latestResume(worker.id),
    ]);
    return {
      profile: profile ? { id: profile.id, profile_status: profile.profileStatus } : null,
      resume: resume
        ? {
            id: resume.id,
            // #2378 — a résumé stored before the fix still carries "(to be confirmed)" rows.
            resume_text: withoutPlaceholderRows(resume.resumeText),
            version: resume.version,
            render_status: resume.renderStatus,
          }
        : null,
    };
  }

  /**
   * Worker + latest profile + latest generated resume. Ops/internal only.
   *
   * R28 — an EXPLICIT ALLOWLIST, not the raw rows. The worker's decrypted name sits
   * inside the résumé row (TD21: `resume_text` line 1 and `resume_json.name`), so
   * returning the row would put it back on the wire even behind the guard. The
   * projection removes the name and omits the embedding/AI drafts/storage key too.
   */
  @UseGuards(InternalServiceGuard)
  @Get(":id/profile")
  async getProfile(@Param("id", new ParseUUIDPipe()) id: string): Promise<OpsWorkerProfileDetail> {
    const worker = await this.workers.findById(id);
    if (!worker) throw new NotFoundException(`Worker ${id} not found`);

    const [profile, resume] = await Promise.all([
      this.workers.latestProfile(id),
      this.workers.latestResume(id),
    ]);

    return {
      worker: {
        id: worker.id,
        status: worker.status,
        preferred_language: worker.preferredLanguage,
        // NOTE: full_name/phone are intentionally NOT returned by this endpoint.
        created_at: worker.createdAt,
      },
      profile: profile ? projectProfileForOps(profile) : null,
      resume: resume ? projectResumeForOps(resume) : null,
    };
  }

  /**
   * Record the worker's real name (TD21). The name is PII: it is encrypted at
   * rest and is NEVER returned by this (or any) endpoint — the response carries
   * only `{ worker_id }`. The name later appears only on the worker's own resume.
   *
   * R11: this legacy PUT is now gated behind InternalServiceGuard (ops-only).
   * The worker-self route is PATCH /workers/me/name (WorkerAuthGuard + ConsentGuard).
   */
  /**
   * ADR-0043 LAUNCH GATE (ops) — re-render, fail-closed, every résumé PDF drawn before its worker's
   * latest erasure. Run it with `dry_run: true` first to size it; see
   * `docs/ops/resume-erasure-backfill-runbook.md`. Ops-only: the ops console's shared secret, never
   * a worker or payer token.
   */
  @Post("resume-erasure-backfill")
  @HttpCode(200)
  @UseGuards(InternalServiceGuard)
  resumeErasureBackfill(
    @Body(new ZodValidationPipe(ResumeErasureBackfillSchema)) dto: ResumeErasureBackfillDto,
    @Ctx() ctx: RequestContext,
  ): Promise<ResumeErasureBackfillResponse> {
    return this.workersService.backfillErasureRerenders(
      { dryRun: dto.dry_run, limit: dto.limit, after: dto.after },
      ctx,
    );
  }

  @Put(":id/name")
  @HttpCode(200)
  @UseGuards(InternalServiceGuard)
  async setName(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(SetWorkerNameSchema)) dto: SetWorkerNameDto,
    @Ctx() ctx: RequestContext,
  ) {
    // Ops write, not the worker editing their résumé: no resume.edited_v2 (#1318).
    return this.workersService.setFullName(id, dto.full_name, ctx, { origin: "internal_ops" });
  }

  /**
   * Worker SELF-service name capture. The worker is taken from the bearer token
   * via @CurrentWorker — NEVER from a path/body id (no IDOR). Consent-gated: name
   * capture is processing of personal data, so it must follow `consent.accepted`
   * (CLAUDE.md §2 invariant #6) — hence WorkerAuthGuard THEN ConsentGuard
   * (ConsentGuard reads `req.worker`, which WorkerAuthGuard attaches).
   *
   * The plaintext name is encrypted at rest by the service, emitted as a name-free
   * `worker.name_recorded` event, and never logged — the response is only
   * `{ ok: true }` (never the raw name).
   *
   * IT ALSO ACCEPTS AN OPTIONAL COARSE `city` / `state` (#1428), captured on the same onboarding
   * screen. Those are NOT PII by owner ruling (2026-07-31: "cities as PII -> a 20-point matching
   * input; never redact"), so unlike the name they are stored in plaintext — and, also unlike the
   * name, only the FACT of each is emitted (`worker.location_recorded` carries booleans, never
   * the values). Before this the schema silently STRIPPED both keys, because it is a non-strict
   * `z.object`: a client could send them and watch them vanish with no error.
   */
  @Patch("me/name")
  @HttpCode(200)
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async setMyName(
    @CurrentWorker() worker: AuthenticatedWorker,
    @Body(new ZodValidationPipe(SetMyNameSchema)) dto: SetMyNameDto,
    @Ctx() ctx: RequestContext,
  ): Promise<{ ok: true }> {
    await this.workersService.setFullName(worker.id, dto.full_name, ctx, { origin: "worker_self" });
    // #1428 — the same screen also captures a coarse home location, so it rides the same PATCH:
    // one round trip on a 3G handset instead of two, on the first screen of onboarding. Both
    // halves are optional and a name-only body is byte-identical to the pre-#1428 request, so
    // shipped clients are unaffected. Ordered AFTER the name because the name is what this route
    // is for and a location failure must not cost the worker their name.
    await this.workersService.setLocation(worker.id, { city: dto.city, state: dto.state }, ctx);
    return { ok: true };
  }

  /**
   * Update the worker's resume display prefs (show-photo / night-shift-ready) from
   * the edit screen. Worker from @CurrentWorker (never body/path); consent-gated.
   * Emits a PII-free `worker.resume_prefs_updated`. Response is only `{ ok: true }`.
   */
  @Patch("me/resume-prefs")
  @HttpCode(200)
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async updateMyResumePrefs(
    @CurrentWorker() worker: AuthenticatedWorker,
    @Body(new ZodValidationPipe(UpdateResumePrefsSchema)) dto: UpdateResumePrefsDto,
    @Ctx() ctx: RequestContext,
  ): Promise<{ ok: true }> {
    await this.workersService.updateResumePrefs(worker.id, dto, ctx);
    return { ok: true };
  }

  /**
   * ADR-0032 — mint a signed UPLOAD url for the worker's profile photo. Worker
   * from the token (never body/path); consent-gated (a face photo is personal-data
   * processing, invariant #6). The body is deliberately EMPTY (`{}`): the SERVER
   * chooses the object key — the client controls nothing about the destination.
   * 503 while WORKER_PHOTOS_BUCKET is unset. NO event (minting is an authorization
   * grant, not a state change — the confirm step emits). The response's signed URL
   * is a bearer credential: no-store, never logged.
   */
  @Post("me/photo/upload-url")
  @HttpCode(201)
  @Header("Cache-Control", "no-store") // response carries a signed bearer URL — never cache
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async createMyPhotoUploadUrl(
    @CurrentWorker() worker: AuthenticatedWorker,
    @Ip() ip: string,
  ): Promise<{ storage_path: string; upload_url: string; expires_in: number }> {
    // bb-security-review M-1: unthrottled minting = unlimited ≤2MiB orphan objects
    // (upload-but-never-confirm). Same fail-closed per-IP idiom as the download caps.
    await this.ipRateLimit.assertWithinHourlyIpCap(
      "photo_upload_url",
      ip,
      this.config.PHOTO_RATE_LIMIT_PER_IP_PER_HOUR,
    );
    return this.workersService.createPhotoUploadUrl(worker.id);
  }

  /**
   * ADR-0032 — confirm the photo upload: anti-forgery minted-key check, object
   * mime/size validation (JPEG/PNG ≤ 2MB), pointer persist, superseded-object
   * cleanup, and a PII-free `worker.photo_uploaded` (worker_id only — never the
   * key or a URL). Worker from the token; consent-gated.
   */
  @Post("me/photo")
  @HttpCode(200)
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async confirmMyPhoto(
    @CurrentWorker() worker: AuthenticatedWorker,
    @Body(new ZodValidationPipe(ConfirmPhotoSchema)) dto: ConfirmPhotoDto,
    @Ctx() ctx: RequestContext,
  ): Promise<{ worker_id: string; has_photo: true }> {
    return this.workersService.confirmPhoto(worker.id, dto, ctx);
  }

  /**
   * ADR-0032 — remove the worker's profile photo. IDEMPOTENT (no photo → 200,
   * no event). Clearing the pointer always works — data minimization is never
   * blocked by dormancy; only the object delete is skipped while the bucket is
   * unset. Emits a PII-free `worker.photo_removed` when a photo existed.
   */
  @Delete("me/photo")
  @HttpCode(200)
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  async deleteMyPhoto(
    @CurrentWorker() worker: AuthenticatedWorker,
    @Ctx() ctx: RequestContext,
  ): Promise<{ worker_id: string; has_photo: false }> {
    return this.workersService.deletePhoto(worker.id, ctx);
  }
}
