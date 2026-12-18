import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { sqlStateOf } from "../common/db-error";
import { WelcomeCreditsService } from "../credit-rules/welcome-credits.service";
import { CompanyApprovalService } from "../company-approval/company-approval.service";
import {
  PostingChoiceService,
  type PostingChoiceOutcomeDto,
  type PostingOptionsDto,
} from "../posting-choice/posting-choice.service";
import type { PayloadInputOf } from "@badabhai/event-schema";
import type { SkillCanonicalizationInput } from "@badabhai/ai-contracts";
import { bandForCount } from "@badabhai/validators";
import {
  audienceReachesBadaBhaiWorkers,
  holdPostingFromWorkers,
  type JobWorkerVisibilityOrigin,
  type Database,
  type JobPosting,
  type JobPostingAudience,
  type NewJobPosting,
} from "@badabhai/db";
import type { JobPostingVerificationStatus } from "@badabhai/types";
import {
  GENERAL_CNC_SKILL_ID,
  isLivePostingTradeKind,
  postingTradeFor,
  postingTradeSkillIds,
  scopePostingSkills,
} from "@badabhai/taxonomy";
import type { RequestContext } from "../common/request-context";
import { EventsService, type EmitParams } from "../events/events.service";
import { AiService } from "../ai/ai.service";
import { AiCostRecorder } from "../ai/ai-cost-recorder.service";
import { AiTraceRecorder } from "../ai/ai-trace-recorder.service";
import { PublishReachService } from "../match/publish-reach.service";
import { MatchSkillsService } from "../match/match-skills.service";
import { PostingTradesService } from "../posting-trades/posting-trades.service";
import { clearedSet } from "../common/clearable-fields";
import { placeStateSchema } from "../common/job-content.schemas";
import { sameTradeAnswers } from "../common/trade-fields";
import { assertNotAgencyTwin } from "../common/agency-twin-fence";
import { PayerTenantScopeService } from "../payers/payer-tenant-scope.service";
import type { PayerTenantScope, TenantKey } from "../payers/payer-tenant-scope";
import {
  JobPostingsRepository,
  type JobPostingApi,
  type JobPostingUpdate,
  type NewTenantJobPosting,
} from "./job-postings.repository";
import type {
  AdminUpdateJobPostingDto,
  ClearablePostingField,
  CreateJobPostingDto,
  ListJobPostingsQueryDto,
  PayerCreateJobPostingDto,
  PayerCreateJobPostingWithAudienceDto,
  PayerUpdateJobPostingDto,
  UpdateJobPostingDto,
} from "./job-postings.dto";
import {
  PostingAudienceService,
  type AudienceOptionsDto,
  type PayerJobPostingApi,
  type PostingAudienceWrite,
} from "./posting-audience.service";
import type {
  DraftJobDescriptionDto,
  JobDescriptionDraftResult,
} from "./job-description.dto";
import { postingTradeRequired } from "./posting-trade-required";

/**
 * TRANSITIONAL — the hardcoded LEGACY skill-domain slug every posting's skill
 * canonicalization anchored to before migration 0076 gave `job_postings` a real domain.
 *
 * It is a fiction and it is knowingly kept. `job_postings.job_domain_id` is NULLABLE with
 * NO backfill (§10 additive), so it reads NULL for every posting that exists today and for
 * every posting this API creates — nothing in the write path sets it yet. Removing the
 * fallback would therefore not "use the canonical domain", it would silently stop
 * canonicalizing skills on 100% of postings.
 *
 * IT RETIRES WHEN A POSTING CAN ACTUALLY CARRY A DOMAIN — i.e. when the payer flow captures
 * `job_domain_id` and the existing rows are classified. Until then: canonical when set,
 * this anchor when not, and never a domainless call (the canonicalizer rejects those, and
 * an unscoped skill search would offer a welder's vocabulary to a tailor).
 */
const LEGACY_ANCHOR_SKILL_DOMAIN = "cnc-machining";

/** The acting identity on a job_posting.* event — ops (the creator) or a payer (the owner). */
type JobPostingActor = { actor_type: "ops" | "payer" | "admin"; actor_id: string };

type JobPostingEventName =
  | "job_posting.created"
  | "job_posting.updated"
  | "job_posting.closed"
  | "job_posting.paused"
  | "job_posting.resumed"
  | "job_posting.verification_updated"
  | "job_posting.match_skills_scoped";

/** The validated PATCH the service derived from an edit DTO (column patch + changed KEYS). */
interface PreparedUpdate {
  patch: JobPostingUpdate;
  changedFields: PayloadInputOf<"job_posting.updated">["changed_fields"];
  bandChanged: boolean;
}

/**
 * Ops-created, vacancy-banded, stored-only job postings (ADR-0012), plus the payer
 * self-serve surface (ADR-0019 / ADR-0022 module 9). Each write emits a
 * registry-validated `job_posting.*` event whose payload carries ONLY ids, enums,
 * booleans, and changed-field KEYS — never the free-text values (org_label /
 * role_title / location_label / description). The free text lives only on the
 * job_postings row; the events record the FACT, not the value.
 *
 * TWO SURFACES OVER ONE CHOKEPOINT (one principal per route):
 *   - OPS path (`create`/`list`/`getOne`/`update`/`close`) — no ops auth in alpha;
 *     `created_by` arrives on the DTO as an opaque ops-actor uuid, `payer_id` stays
 *     NULL, and the events carry the OPS actor. Behaviour is unchanged.
 *   - PAYER path (`*ForPayer`) — behind PayerAuthGuard. Each entry point resolves the
 *     SESSION payer's tenancy ONCE (ADR-0053 §5.2 rule 1, `PayerTenantScopeService`):
 *     the TENANT KEY is stamped on the row's `payer_id` and scopes every read/write
 *     (payer_id in the WHERE, no-oracle 404 for an unknown OR foreign id — XB-A
 *     horizontal authz); the ACTING LOGIN is the `created_by` and the event ACTOR
 *     (actor_type:"payer"). With org tenancy off the two are the same id — today's
 *     behaviour exactly; on, a team member acts on the org's postings. Neither id
 *     enters a payload (no event schema change; ADR-0053 §7). The `*InScope` variants
 *     are the same operations for a caller that already resolved the scope (one
 *     resolve per request).
 *
 * Lifecycle (ADR open-item b), enforced for both surfaces:
 *   draft -> open    (via PATCH status="open")
 *   draft -> closed  (via close endpoint)
 *   open  -> closed  (via close endpoint)
 * `closed` is terminal — no reopen, no edits. Field edits are allowed only while
 * the posting is `draft` or `open`. Everything else is rejected.
 */
@Injectable()
export class JobPostingsService {
  private readonly logger = new Logger(JobPostingsService.name);

  constructor(
    private readonly repo: JobPostingsRepository,
    private readonly events: EventsService,
    private readonly ai: AiService,
    private readonly aiCost: AiCostRecorder,
    // 0083 — wired at the same call site as `aiCost` below, where every trace is DROPPED by
    // design because payer-side spend has no worker to attribute it to. See the call site.
    private readonly aiTraces: AiTraceRecorder,
    // ADR-0036 moment ③ — resolves the reach set server-side and materializes it.
    // MatchModule is @Global, so no new import edge on JobPostingsModule.
    private readonly publishReach: PublishReachService,
    // #1645 — closed-set + cap validation for `match_skill_ids` AT CREATE, so a bad id is
    // a 400 on the form rather than at publish. Same @Global module, no new import edge.
    private readonly matchSkills: MatchSkillsService,
    // Migration 0141 — validates the trade-specific form against the role's checked-in
    // question pack and derives the match skills from the chips the poster selected.
    private readonly postingTrades: PostingTradesService,
    // ADR-0053 — the payer tenant resolver (PayersModule). The ONLY source of the tenant key
    // every payer-path predicate and stamp below uses.
    private readonly tenancy: PayerTenantScopeService,
    // #2746 — who sees a COMPANY posting (audience, RVM targeting, the RVM review row). Called on
    // the payer path only; the ops and admin edits cannot express an audience.
    private readonly audience: PostingAudienceService,
    // #2750 item 4 — the ops approval route grants welcome credits too (#2750 private notes item
    // 9: both approval routes call the one grant function). Optional for hand-built instances.
    @Optional() private readonly welcome?: WelcomeCreditsService,
    // #2751 items 1 to 3 — which posting button the company tapped, recorded after a publish
    // committed. Optional for hand-built instances (they record nothing, as with the switch off).
    @Optional() private readonly postingChoice?: PostingChoiceService,
    // #3285 — the company-approval gate on every publish and resume (@Global module). Optional only
    // so the hand-built instances compile; Nest always injects it (company-approval.wiring.test.ts).
    @Optional() private readonly companyApproval?: CompanyApprovalService,
  ) {}

  /**
   * ADR-0030 / TAX-6: canonicalize the posting's skill PHRASES into closed-set
   * skill_ids through the SAME `canonicalize_skill` pipeline the worker side uses —
   * one shared id space (the ADR-0028 promise on the skills dimension).
   *
   * BEST-EFFORT by design: an unreachable AI service / a disabled flag yields []
   * (the raw phrases are still stored) — canonicalization NEVER blocks or fails a
   * posting. SG-3: only ids the vector layer returned are stored.
   * NOT a RANK input (invariant #4) — the reach-engine guard test locks that.
   *
   * `jobDomainId` is the posting's CANONICAL `jd_*` domain (migration 0076) when it has
   * one, and null otherwise. See {@link LEGACY_ANCHOR_SKILL_DOMAIN} for what null means
   * and why the fallback still exists.
   */
  private async canonicalizeSkills(
    phrases: string[] | undefined,
    ctx: RequestContext,
    jobDomainId: string | null,
  ): Promise<string[]> {
    if (!phrases?.length) return [];
    // EXACTLY ONE domain rides the contract (the canonicalizer 400s/422s on neither and
    // on both), so this picks one arm rather than sending both and letting the far side
    // choose. Built once and shared by every phrase in the fan-out.
    // `!= null` (loose) CATCHES `undefined` TOO, and that is the whole reason it is written
    // this way. The parameter is typed `string | null`, but the value comes from
    // `toJobPostingApi`, where every `row.*` read is currently type-UNCHECKED — the
    // `JobPosting` type resolves truncated in apps/api's tsc, so all 14 reads in that
    // function including this one report TS2339. TypeScript therefore offers no guarantee
    // here. If `job_domain_id` ever arrives as `undefined` (a narrower `select()` projection,
    // or an environment where 0076 has not been applied), strict `!== null` would build
    // `{ job_domain_id: undefined }`, `JSON.stringify` would drop the key, the body would
    // reach the canonicalizer with NEITHER domain, the contract would 422, and every phrase
    // on every posting update would silently canonicalize to nothing. Fail-soft, but
    // silently and totally. Loose `!=` falls back to the legacy anchor instead.
    const scope: Pick<SkillCanonicalizationInput, "domain_id" | "job_domain_id"> =
      jobDomainId != null
        ? { job_domain_id: jobDomainId }
        : { domain_id: LEGACY_ANCHOR_SKILL_DOMAIN };
    // PARALLEL by design (#226 review M1): sequential awaits made the worst case
    // N x timeout (10 x 8s = 80s of a held-open posting write against a blackholed
    // ai-service). allSettled bounds the whole pass at ONE client timeout (~8s) and a
    // single slow phrase can't serialize the rest. Order is preserved via the results
    // array; failures resolve null (canonicalizeSkill never rejects, belt+braces here).
    const results = await Promise.allSettled(
      phrases.map((phrase) =>
        // BL-19: the WRITE's ctx, shared by every phrase, so the whole fan-out reads as one
        // trace on the far side instead of N unrelated ones.
        this.ai.canonicalizeSkill({ phrase, ...scope, lang: "en" }, ctx),
      ),
    );
    const ids: string[] = [];
    for (const r of results) {
      if (r.status !== "fulfilled") continue; // never let canonicalization break a write
      const res = r.value;

      // ONE COST RECORD PER PHRASE (#745). This is a FAN-OUT: a 10-skill posting is 10
      // separate embeds and therefore 10 separate billable calls, which is precisely why
      // per-call recording matters here and why the event is keyed on `ai_call_id` rather
      // than on the write that triggered it. Recording once per posting would collapse ten
      // calls into one row and under-report the surface by an order of magnitude.
      //
      // EMITTED FOR EVERY FULFILLED RESULT, not just `matched` ones. A below-floor miss and
      // a no-candidate miss cost exactly the same embed as a hit; ledgering only the hits
      // would under-count exactly the phrases the vocabulary is worst at — the ones that
      // motivate growing it. `record` no-ops on null metadata, which covers the flag being
      // off, a spend-ledger block, a pseudonymize block, and an unreachable ai-service.
      //
      // `aiJobId` is null: canonicalization runs inline inside a posting write, and minting
      // an `ai_jobs` row per skill phrase to satisfy a signature would be worse than a null.
      //
      // AND NO WORKER ATTRIBUTION, DELIBERATELY. This is PAYER-side spend: an employer typed
      // skill phrases onto a job posting and each one bought an embed. No worker is involved
      // in any sense — not as the subject, not as the beneficiary — so passing one would file
      // an employer's spend against a candidate and make "cost per worker" a fiction. There is
      // no payer dimension on the totals either, and that is a scope line, not an oversight:
      // this call still lands in full on `platform_ai_cost_totals`, which is exactly why that
      // table accrues unconditionally rather than being summed from worker rows.
      await this.aiCost.record(
        res?.ai_metadata ?? null,
        "skill_embedding",
        null,
        ctx.correlationId,
        ctx.requestId,
      );

      // AND THE TRACE (0083) — WHICH IS DROPPED HERE, BY DESIGN, ON EVERY PHRASE.
      //
      // WRITTEN OUT RATHER THAN OMITTED, and that is the whole point of these six lines. Passing
      // no attribution means `AiTraceRecorder` refuses the row and counts it, because
      // `ai_call_traces.worker_id` is NOT NULL and that cascade IS the DSAR erasure design — a
      // nullable column would have created prompt text that survives a worker's deletion request
      // forever. This is PAYER spend: an employer typed skill phrases onto a posting, and there
      // is no worker in any sense, so there is nobody whose erasure would ever reach the row.
      // A faceless trace is exactly the thing the schema refuses to store.
      //
      // The alternative — leaving this call site out — would make the drop INCIDENTAL: the next
      // reader would find five of six surfaces traced and have to work out whether the sixth was
      // a decision or an oversight. It is a decision, it is here, and it is counted.
      //
      await this.aiTraces.capture(
        res?.ai_metadata ?? null,
        "skill_embedding",
        null,
        ctx.correlationId,
      );

      if (res?.status === "matched" && res.skill_id && !ids.includes(res.skill_id)) {
        ids.push(res.skill_id);
      }
    }
    return ids;
  }

  // ----- OPS surface (ADR-0012, unchanged) ----------------------------------

  async create(dto: CreateJobPostingDto, ctx: RequestContext): Promise<JobPostingApi> {
    const { content, droppedSkillIds } = await this.resolveCreateContent(dto);
    return this.insertAndEmit(
      {
        createdBy: dto.created_by,
        payerId: null,
        orgLabel: dto.org_label,
        roleTitle: dto.role_title,
        locationLabel: dto.location_label ?? null,
        description: dto.description ?? null,
        vacancyBand: resolveCreateBand(dto),
        skillPhrases: dto.skills ?? [],
        // CREATE has no domain to pass: the row does not exist yet and neither create DTO
        // accepts `job_domain_id` (nothing in this module writes that column). Explicit
        // null -> the transitional legacy anchor, which is exactly today's behaviour.
        skillIds: await this.canonicalizeSkills(dto.skills, ctx, null),
        ...content,
      },
      { actor_type: "ops", actor_id: dto.created_by },
      ctx,
      droppedSkillIds,
    );
  }

  list(query: ListJobPostingsQueryDto): Promise<JobPostingApi[]> {
    return this.repo.list(query.status);
  }

  async getOne(id: string): Promise<JobPostingApi> {
    const row = await this.repo.findById(id);
    if (!row) throw new NotFoundException(`Job posting ${id} not found`);
    return row;
  }

  async update(id: string, dto: UpdateJobPostingDto, ctx: RequestContext): Promise<JobPostingApi> {
    const current = await this.getOne(id);
    // ADR-0050 §4.3 — a twin is written by its sync alone; every edit goes through the agency job.
    assertNotAgencyTwin(current.sync_source);
    // #3285 — the ops route can publish a COMPANY's draft too (it reads any posting): the same gate
    // as the company's own publish (switch on). An ops posting (no company) is never gated.
    if (isPublishing(current, dto) && current.payer_id !== null) {
      await this.companyApproval?.assertMayPublish(
        {
          payerId: current.payer_id,
          action: "ops_publish",
          target: { type: "job_posting", id },
          actor: { actor_type: "ops", actor_id: current.created_by },
        },
        ctx,
      );
    }
    // ONE prepared request for both the column patch and the reach rebuild: the rebuild used to
    // read the RAW request, so a trade-derived skill change never reached it and a client's raw
    // `match_skill_ids` did (#2635).
    const tradeDto = await this.prepareTradeUpdate(current, dto);
    await this.assertScopedSkillsValid(current, tradeDto);
    const prepared = this.prepareUpdate(current, tradeDto);
    if (prepared.changedFields.includes("skills")) {
      // The posting's OWN canonical domain when it has one (null for every row today —
      // the column is unbackfilled), else the transitional legacy anchor.
      prepared.patch.skillIds = await this.canonicalizeSkills(
        dto.skills,
        ctx,
        current.job_domain_id,
      );
    }

    const updated = await this.repo.update(id, prepared.patch);
    if (!updated) throw new NotFoundException(`Job posting ${id} not found`);

    await this.emitUpdated(
      updated,
      { actor_type: "ops", actor_id: updated.created_by },
      prepared,
      ctx,
    );
    await this.materializeIfNeeded(
      current,
      updated,
      tradeDto,
      { actor_type: "ops", actor_id: updated.created_by },
      ctx,
    );
    return updated;
  }

  async close(id: string, ctx: RequestContext): Promise<JobPostingApi> {
    const current = await this.getOne(id);
    assertNotAgencyTwin(current.sync_source); // ADR-0050 §4.3
    const previousStatus = assertCloseable(current);

    const closed = await this.repo.close(id, previousStatus, new Date());
    if (!closed) throw new ConflictException("Job posting is already closed");

    await this.emitClosed(
      closed,
      { actor_type: "ops", actor_id: closed.created_by },
      previousStatus,
      ctx,
    );
    return closed;
  }

  /** Ops: mark a posting VERIFIED — lights the worker-visible "Verified job" badge. */
  verify(id: string, ctx: RequestContext): Promise<JobPostingApi> {
    return this.setVerification(id, "verified", ctx);
  }

  // ----- ADMIN control (#2566) ---------------------------------------------
  //
  // The admin surface reuses THIS service's one patch builder, so an admin edit runs the
  // same screens, trade-form normalization, scoped-skill gate and reach resolution as a
  // payer/ops edit. The admin module owns the transaction (reason + audit + admin action +
  // domain event); these two methods only PREPARE the write and then rebuild the cache.
  //
  // `assertNotAgencyTwin` is enforced here too: the admin service resolves a twin id to its
  // source agency job before calling, so a twin is never edited in place.

  async prepareAdminEdit(
    id: string,
    dto: AdminUpdateJobPostingDto,
    ctx: RequestContext,
  ): Promise<{
    before: JobPostingApi;
    patch: JobPostingUpdate;
    changedFields: PayloadInputOf<"job_posting.updated">["changed_fields"];
    bandChanged: boolean;
    tradeDto: UpdateJobPostingDto;
  }> {
    const before = await this.getOne(id);
    assertNotAgencyTwin(before.sync_source);
    const tradeDto = await this.prepareTradeUpdate(before, dto);
    await this.assertScopedSkillsValid(before, tradeDto);
    // ADR-0071 — the admin-only interview half, decided first so an interview-only edit is not a
    // "no effective changes" 400 (the #2746 `otherChanges` precedent).
    const interview = prepareInterviewUpdate(before, dto);
    const prepared = this.prepareUpdate(before, tradeDto, interview.changed);
    if (interview.changed) {
      Object.assign(prepared.patch, interview.patch);
      prepared.changedFields.push("interview");
    }
    if (prepared.changedFields.includes("skills")) {
      prepared.patch.skillIds = await this.canonicalizeSkills(
        dto.skills,
        ctx,
        before.job_domain_id,
      );
    }
    return { before, ...prepared, tradeDto };
  }

  /**
   * Post-commit reach rebuild for an admin edit — the SAME non-fatal path a payer edit uses.
   * `job_reach` is a rebuildable cache; failing the edit after the SoR/audit/event commit
   * would report a write that DID happen. The next `db:materialize:reach` repairs it and the
   * deploy gate detects an unmaterialized live posting.
   */
  async materializeAfterAdminEdit(
    prepared: { before: JobPostingApi; tradeDto: UpdateJobPostingDto },
    after: JobPostingApi,
    adminId: string,
    ctx: RequestContext,
  ): Promise<void> {
    await this.materializeIfNeeded(
      prepared.before,
      after,
      prepared.tradeDto,
      { actor_type: "admin", actor_id: adminId },
      ctx,
    );
  }

  /**
   * #2891 — the reach rebuild after an admin turned a Campus-origin posting's BadaBhai worker
   * visibility ON. Post-commit and non-fatal, like {@link materializeAfterAdminEdit}: the decision
   * and its audit row have committed, and `job_reach` is a rebuildable cache. Run as a PUBLISH,
   * because this is the moment BadaBhai workers can first see the posting: it resolves the match
   * set the way a company publish does, stamps `published_at` if it was never stamped, and raises
   * the zero-reach alert when nobody matches. Only an OPEN posting is rebuilt; a paused one is
   * rebuilt by its resume, through the same fragment. Resolves whether the reach core ran.
   */
  async materializeAfterWorkerVisibility(
    jobPostingId: string,
    adminId: string,
    ctx: RequestContext,
  ): Promise<boolean> {
    const posting = await this.repo.findById(jobPostingId);
    if (!posting || posting.status !== "open") return false;
    return this.materializeReach(posting, "publish", { actor_type: "admin", actor_id: adminId }, ctx);
  }

  /** Ops: mark a posting REJECTED (reviewed and declined). */
  reject(id: string, ctx: RequestContext): Promise<JobPostingApi> {
    return this.setVerification(id, "rejected", ctx);
  }

  /**
   * Ops trust review — set the posting's [verificationStatus] and emit the PII-free
   * `job_posting.verification_updated` (id + enums only). The lifecycle `status` is
   * untouched. IDEMPOTENT: setting the value it already has is a no-op (no write, no
   * event) — a re-delivered verify never emits a duplicate. The ops actor id mirrors
   * the other ops writes (`created_by`, the opaque ops-actor on the row).
   */
  private async setVerification(
    id: string,
    next: JobPostingVerificationStatus,
    ctx: RequestContext,
  ): Promise<JobPostingApi> {
    const current = await this.getOne(id); // 404 if missing
    assertNotAgencyTwin(current.sync_source); // ADR-0050 §4.3 — before the idempotent no-op
    const previous = current.verification_status;
    if (previous === next) return current; // idempotent — nothing changed

    const updated = await this.repo.update(id, {
      verificationStatus: next,
      updatedAt: new Date(),
    });
    if (!updated) throw new NotFoundException(`Job posting ${id} not found`);

    const actor: JobPostingActor = { actor_type: "ops", actor_id: updated.created_by };
    const payload: PayloadInputOf<"job_posting.verification_updated"> = {
      job_posting_id: updated.id,
      verification_status: next,
      previous_status: previous,
    };
    await this.events.emit(
      this.emitParams("job_posting.verification_updated", updated.id, actor, payload, ctx),
    );
    // #2750 item 4 — AFTER the approval is stored; never fails it (the service logs and returns).
    if (next === "verified" && updated.payer_id !== null) {
      await this.welcome?.afterPostingApproved(updated.payer_id, ctx);
    }
    return updated;
  }

  // ----- PAYER self-serve surface (ADR-0019 / ADR-0022 module 9) -------------
  // Identity is the SESSION payer (XB-A); the body never carries payer_id/created_by.
  // Each `*ForPayer` entry point resolves the session payer's tenancy once (ADR-0053).

  /**
   * The company form's create. #2746: the body may also choose WHO SEES the posting; that half is
   * decided before the transaction (switch off → ignored; targeting validated) and written in it.
   */
  async createForPayer(
    actorPayerId: string,
    dto: PayerCreateJobPostingWithAudienceDto,
    ctx: RequestContext,
  ): Promise<PayerJobPostingApi> {
    const scope = await this.tenancy.resolve(actorPayerId);
    const audience = await this.audience.resolveCreate(scope, dto);
    return this.forPayer(scope, await this.createWithin(scope, dto, ctx, audience));
  }

  /**
   * #2752 item 5 — a posting the RVM placement team creates for a company from Campus, in the
   * company's resolved scope: the same create as the company form (same validation, events and
   * review row), for RVM students with the targeting Campus sent, and then opened. The Campus
   * route then records the placement team's approval (`CampusPostingsService`). The events name
   * the company as the posting's owner; who really made it (the Campus staff reference) is the
   * `campus_link.posting_created` audit row written beside the approval.
   */
  async createForCampus(
    scope: PayerTenantScope,
    dto: PayerCreateJobPostingDto,
    targeting: { rvm_branch_ids: number[]; rvm_course_ids: string[] },
    ctx: RequestContext,
    // #2891 — how the posting came from Campus: the placement team's post-for-company route
    // (`campus_posted`, the default) or #2754's import of live Campus jobs (`campus_imported`).
    // Both take this one path, so an imported job gets exactly the field rules a posted one does.
    // #3121 / ADR-0071 — the switch-over move writes `rvm_students` (the owner's ruling: moved Campus
    // jobs are for RVM students only); the live Campus route keeps the default `both`.
    // #3276 (owner, 17 Dec 2026: store it) — the job's state, which only the Campus post body
    // carries. The company form's DTO has no `state`; the caller screens it as a place and answers
    // a refusal as a 400. Omitted stores NULL.
    opts: {
      origin?: JobWorkerVisibilityOrigin;
      audience?: "both" | "rvm_students";
      state?: string;
    } = {},
  ): Promise<JobPostingApi> {
    const audience = await this.audience.resolveForInstitute(targeting, opts.audience);
    const draft = await this.createWithin(scope, dto, ctx, audience, {
      // Screened again here, so no caller can store a worker-visible state the screen refuses.
      state: opts.state === undefined ? null : placeStateSchema.parse(opts.state),
    });
    // #2891 — HELD FROM BADABHAI WORKERS until an admin opens it (ruling of 17 Nov 2026). Written
    // while the posting is still a DRAFT, which no worker path reads, and BEFORE the open below: if
    // this write fails the posting stays a draft and nothing leaks. Its audience is `both`, so the
    // admin's `on` is all it takes; the hold is outside the RVM review hash.
    const origin = opts.origin ?? "campus_posted";
    await this.repo.withTransaction((tx) => holdPostingFromWorkers(tx, draft.id, origin));
    // OPEN AT ONCE, as Campus puts a staff-posted job live today. Not through the company
    // publish gate: that gate requires a postable trade because publishing MATCHES BadaBhai
    // workers (#2635), and a held posting reaches no worker at all. Reach is built when an admin
    // turns its worker visibility on (`materializeAfterWorkerVisibility`).
    const opened = await this.repo.transitionOwned(draft.id, scope.tenantKey, "draft", "open");
    if (!opened) throw new Error("campus posting: the new draft could not be opened");
    const payload: PayloadInputOf<"job_posting.updated"> = {
      job_posting_id: opened.id,
      changed_fields: ["status"],
      status: "open",
      vacancy_band: opened.vacancy_band,
    };
    await this.events.emit(
      this.emitParams("job_posting.updated", opened.id, payerActor(scope), payload, ctx),
    );
    return opened;
  }

  /**
   * #3117 (switch-over phase 3, owner choice (a), 3 Dec 2026) — BadaBhai staff create a job ON A
   * COMPANY'S BEHALF, as a DRAFT in the company's own account. The company publishes it from its
   * job list through its normal publish (with any paid posting choice), so no new payment path
   * exists. Recorded as `posted_by = staff` with the admin's id; the admin may set the interview
   * here too. The company form's own create (same validation, content rules and events), with the
   * admin as the event actor; who owns the row is the company's tenant.
   *
   * THE COMPANY'S OWN ACCOUNT ONLY: a login that belongs to another company's team resolves to that
   * team's tenant, and is refused rather than putting the draft in an account the admin did not
   * pick (the Campus post-for-company precedent).
   */
  async createDraftForStaff(
    companyId: string,
    dto: PayerCreateJobPostingDto,
    staff: {
      adminId: string;
      interview: Pick<JobPostingUpdate, "interviewMode" | "interviewAddress" | "interviewAt">;
    },
    ctx: RequestContext,
  ): Promise<JobPostingApi> {
    const scope =
      (await this.tenancy.resolveReadOnly(companyId)) ?? (await this.tenancy.resolve(companyId));
    if (scope.tenantKey !== companyId) {
      throw new ConflictException("that login belongs to another company's team; pick the company");
    }
    const { content, droppedSkillIds } = await this.resolveCreateContent(dto);
    return this.insertAndEmit(
      {
        createdBy: scope.actorPayerId,
        payerId: scope.tenantKey,
        orgLabel: dto.org_label,
        roleTitle: dto.role_title,
        locationLabel: dto.location_label ?? null,
        description: dto.description ?? null,
        vacancyBand: resolveCreateBand(dto),
        skillPhrases: dto.skills ?? [],
        skillIds: await this.canonicalizeSkills(dto.skills, ctx, null),
        ...content,
        ...staff.interview,
        postedBy: "staff",
        postedByStaffId: staff.adminId,
      },
      { actor_type: "admin", actor_id: staff.adminId },
      ctx,
      droppedSkillIds,
    );
  }

  /**
   * {@link createForPayer} for a caller that already resolved the scope (the AI posting-chat
   * publish, which resolves before it claims its session). The TENANT owns the row; the ACTING
   * LOGIN is its `created_by` and the event actor (ADR-0053 §3.1).
   *
   * #2746 — NO AUDIENCE ON THIS PATH. Its DTO cannot carry one, and it stores the column default:
   * a chat-published posting is a BadaBhai-worker job until the company edits it.
   */
  async createInScope(
    scope: PayerTenantScope,
    dto: PayerCreateJobPostingDto,
    ctx: RequestContext,
  ): Promise<JobPostingApi> {
    return this.createWithin(scope, dto, ctx, null);
  }

  private async createWithin(
    scope: PayerTenantScope,
    dto: PayerCreateJobPostingDto,
    ctx: RequestContext,
    audience: PostingAudienceWrite | null,
    // #3276 — columns the company form's DTO does not carry (the Campus route's `state`).
    campusContent: Pick<CreateContent, "state"> = {},
  ): Promise<JobPostingApi> {
    const { content, droppedSkillIds } = await this.resolveCreateContent(dto);
    return this.insertAndEmit(
      {
        createdBy: scope.actorPayerId,
        payerId: scope.tenantKey,
        orgLabel: dto.org_label,
        roleTitle: dto.role_title,
        locationLabel: dto.location_label ?? null,
        description: dto.description ?? null,
        vacancyBand: resolveCreateBand(dto),
        skillPhrases: dto.skills ?? [],
        // Same as the ops create: no domain exists at insert time. See the note there.
        skillIds: await this.canonicalizeSkills(dto.skills, ctx, null),
        ...content,
        ...campusContent,
      },
      payerActor(scope),
      ctx,
      droppedSkillIds,
      audience === null ? null : { write: audience, tenant: scope.tenantKey },
    );
  }

  /** The company's own posting as it reads it (#2746: the audience block when shown). */
  private async forPayer(
    scope: PayerTenantScope,
    posting: JobPostingApi,
  ): Promise<PayerJobPostingApi> {
    const [view] = await this.audience.payerViews(scope, [posting]);
    return view!;
  }

  /**
   * The company's own postings as the payer reads return them, in a scope the caller resolved
   * (`PayerPostingPlansService`): the audience block per {@link PostingAudienceService.payerViews}.
   */
  toPayerPostings(
    scope: PayerTenantScope,
    postings: readonly JobPostingApi[],
  ): Promise<PayerJobPostingApi[]> {
    return this.audience.payerViews(scope, postings);
  }

  /**
   * `GET /payer/job-postings/audience-options` (#2746): the active branch and course options, or
   * the neutral 404 while the `job_audience` switch is off for the caller's company.
   */
  async audienceOptionsForPayer(actorPayerId: string): Promise<AudienceOptionsDto> {
    return this.audience.optionsFor(await this.tenancy.resolve(actorPayerId));
  }

  /**
   * `GET /payer/job-postings/posting-options` (#2751 item 1): what each posting button offers the
   * caller's company, every text decided by the server, or the neutral 404 while the
   * `posting_choice` switch is off for it.
   */
  async postingOptionsForPayer(actorPayerId: string): Promise<PostingOptionsDto> {
    if (this.postingChoice === undefined) throw new NotFoundException();
    return this.postingChoice.optionsFor(await this.tenancy.resolve(actorPayerId));
  }

  /**
   * Voice-toggle draft: one Hinglish voice note into one English job description,
   * filtered to the posting's trade and role (payer-app + payer-web share this).
   *
   * Description ONLY — benefits and requirements stay manual chips. NO DB WRITE and
   * NO posting event: nothing changed, the poster reviews the draft and the normal
   * create/edit path persists what they accept (screened again at write time, which
   * is the worker-facing boundary — so this read-back to the poster is not
   * double-screened into disagreement with it).
   *
   * A null `description` is the safe answer on every degrade — mock posture, a
   * deadline, a blocked input, an all-irrelevant transcript, a failed wall, an
   * unreachable ai-service — and the caller keeps the poster's own text in all of
   * them.
   *
   * PAYER-SIDE SPEND, ledgered like the skill-embedding fan-out: no worker is
   * involved in any sense, so there is no worker attribution (and no payer
   * dimension on the totals — that table accrues unconditionally). The trace is
   * dropped by design for the same DSAR reason that call site states.
   */
  async draftDescriptionForPayer(
    actorPayerId: string,
    dto: DraftJobDescriptionDto,
    ctx: RequestContext,
  ): Promise<JobDescriptionDraftResult> {
    const out = await this.ai.draftJobDescription(
      {
        payer_ref: actorPayerId,
        spoken_text: dto.spoken_text,
        trade_label: dto.trade_label ?? null,
        role_label: dto.role_label ?? null,
      },
      ctx,
    );
    await this.aiCost.record(
      out?.ai_metadata ?? null,
      "job_description_draft",
      null,
      ctx.correlationId,
      ctx.requestId,
    );
    await this.aiTraces.capture(
      out?.ai_metadata ?? null,
      "job_description_draft",
      null,
      ctx.correlationId,
    );
    const text = out?.description?.trim();
    if (!text) return { description: null, is_mock: true };
    return { description: text, is_mock: out?.is_mock ?? true };
  }

  /**
   * The tenant's postings, newest first, in a scope the caller already resolved. The payer
   * postings list (`PayerPostingPlansService.listWithStats`) reads each row's plan stats in the
   * same scope — one resolution per request. There is no `listForPayer`: no route lists postings
   * without their stats (PAY-DB-01 P2c review L-1).
   */
  async listInScope(
    scope: PayerTenantScope,
    query: ListJobPostingsQueryDto,
  ): Promise<JobPostingApi[]> {
    return this.repo.listByPayer(scope.tenantKey, query.status);
  }

  /**
   * One of the tenant's postings, in a scope the caller already resolved; no-oracle 404 for an
   * unknown OR foreign id. The posting-ownership chokepoint every payer write and read composes
   * (the `*ForPayer` writes below, the paid routes' seam, the applicant list).
   */
  async getOneInScope(id: string, scope: PayerTenantScope): Promise<JobPostingApi> {
    const row = await this.repo.findByIdAndPayer(id, scope.tenantKey);
    if (!row) throw new NotFoundException("Job posting not found");
    return row;
  }

  async updateForPayer(
    id: string,
    actorPayerId: string,
    dto: PayerUpdateJobPostingDto,
    ctx: RequestContext,
  ): Promise<PayerJobPostingApi & { posting_choice?: PostingChoiceOutcomeDto }> {
    const scope = await this.tenancy.resolve(actorPayerId);
    const current = await this.getOneInScope(id, scope); // no-oracle 404
    return this.applyCompanyUpdate(scope, current, dto, payerActor(scope), ctx);
  }

  /**
   * #3266 (owner ruling 16 Dec 2026) — an admin PUBLISHES a draft staff created for a company
   * (#3117), instead of leaving it for the company. Only a staff draft: a company's own unfinished
   * draft is never published by an admin (409). The publish is the company's own, unchanged
   * ({@link applyCompanyUpdate} with `status: "open"`): the trade gate, the RVM-trade hold for the
   * admin's audience decision and the reach build all run. No posting choice is recorded, so no
   * payment path exists. The admin is the event actor. Unknown id → 404; the caller checks that the
   * company is not barred.
   */
  async publishStaffDraft(
    id: string,
    adminId: string,
    ctx: RequestContext,
  ): Promise<PayerJobPostingApi> {
    const found = await this.repo.findById(id);
    const companyId = found?.payer_id ?? null;
    if (!found || companyId === null) throw new NotFoundException("Job posting not found");
    if (found.posted_by !== "staff" || found.status !== "draft") {
      throw new ConflictException("only a draft staff created for the company can be published here");
    }
    const scope =
      (await this.tenancy.resolveReadOnly(companyId)) ?? (await this.tenancy.resolve(companyId));
    const current = await this.getOneInScope(id, scope);
    return this.applyCompanyUpdate(
      scope,
      current,
      { status: "open" },
      { actor_type: "admin", actor_id: adminId },
      ctx,
    );
  }

  /**
   * The company edit, in a scope already resolved and on the row already read in it, under the
   * given actor (the company login; an admin for {@link publishStaffDraft}).
   */
  private async applyCompanyUpdate(
    scope: PayerTenantScope,
    current: JobPostingApi,
    dto: PayerUpdateJobPostingDto,
    actor: JobPostingActor,
    ctx: RequestContext,
  ): Promise<PayerJobPostingApi & { posting_choice?: PostingChoiceOutcomeDto }> {
    const id = current.id;
    // #3285 — A COMPANY NOT APPROVED BY AN ADMIN CANNOT PUBLISH (switch on): the company's own
    // publish and an admin's "Publish now" of a staff draft alike. First, before any other check or
    // write, so the company is told the real reason. A draft edit is never refused.
    if (isPublishing(current, dto)) {
      await this.companyApproval?.assertMayPublish(
        {
          payerId: scope.tenantKey,
          action: actor.actor_type === "admin" ? "staff_publish" : "company_publish",
          target: { type: "job_posting", id },
          actor: {
            actor_type: actor.actor_type === "admin" ? "admin" : "payer",
            actor_id: actor.actor_id,
          },
        },
        ctx,
      );
    }
    // #2668 — the #2635 gate must run BEFORE trade-form validation. Both payer clients now
    // always send trade fields, so a publish carrying `trade_answers` on a role outside the
    // 16 used to hit `normalizeSelection`'s "trade fields are only available for a postable
    // role" 400 (no `reason`) before reaching the gate. `nextRoleKind` needs only the raw
    // DTO, so check it first; the post-normalization check below stays as the defense.
    const rawRoleAfter = nextRoleKind(current, dto);
    const rawGoesOrStaysLive =
      isPublishing(current, dto) ||
      (current.status !== "draft" && rawRoleAfter !== current.role_kind);
    if (rawGoesOrStaysLive && !(await this.isPostableNow(rawRoleAfter))) {
      throw postingTradeRequired();
    }
    const tradeDto = await this.prepareTradeUpdate(current, dto);
    // #2635 — matching runs only for the posting trades, so a company may PUBLISH only a
    // posting that names one it may post now (`isPostableNow`), and may not move a live posting
    // off one. Checked before any
    // write; the ops surface is unchanged, and so is an edit that leaves the role alone.
    const roleAfter = nextRoleKind(current, tradeDto);
    const goesOrStaysLive =
      isPublishing(current, tradeDto) ||
      (current.status !== "draft" && roleAfter !== current.role_kind);
    if (goesOrStaysLive && !(await this.isPostableNow(roleAfter))) {
      throw postingTradeRequired();
    }
    await this.assertScopedSkillsValid(current, tradeDto);
    // #2746 — the audience half of the body: `null` when it carried none, or when the switch is
    // off for this company (the fields are then ignored, exactly as before they existed).
    const audienceRequest = await this.audience.requestedBy(scope, dto);
    // #2752 — WIDENING A LIVE POSTING TO BADABHAI WORKERS IS A PUBLISH TO THEM, so it passes the
    // same trade gate. A posting the RVM placement team created from Campus opened without that
    // gate (it reached no worker); without this check a later audience edit to `both` or
    // `badabhai_workers` would put a trade-less posting on worker surfaces.
    const requested = audienceRequest?.audience;
    const widensToWorkers =
      requested !== undefined &&
      !audienceReachesBadaBhaiWorkers(current.audience) &&
      audienceReachesBadaBhaiWorkers(requested);
    if (widensToWorkers && current.status !== "draft" && !(await this.isPostableNow(roleAfter))) {
      throw postingTradeRequired();
    }
    const prepared = this.prepareUpdate(current, tradeDto, audienceRequest !== null);
    if (prepared.changedFields.includes("skills")) {
      // Owner-scoped read, so the domain is the CALLER'S OWN posting's — never a
      // body-supplied id. Null for every row today; see the ops update above.
      prepared.patch.skillIds = await this.canonicalizeSkills(
        dto.skills,
        ctx,
        current.job_domain_id,
      );
    }

    // ONE TRANSACTION (#2746): the posting row, its RVM review row and the events commit together,
    // so a posting can never be edited while its review row still vouches for the old content.
    // An audience write LOCKS the row first and decides against it as locked.
    const edit = await this.repo.withTransaction(async (tx) => {
      let audienceWrite: PostingAudienceWrite | null = null;
      let previous: JobPostingAudience = current.audience;
      if (audienceRequest !== null) {
        const locked = await this.repo.findOwnedForUpdate(id, scope.tenantKey, tx);
        if (!locked) throw new NotFoundException("Job posting not found");
        previous = locked.audience;
        audienceWrite = await this.audience.resolveWrite(audienceRequest, locked, tx);
        if (audienceWrite === null && prepared.changedFields.length === 0) {
          throw new BadRequestException("no effective changes to apply");
        }
      }
      const row = await this.repo.updateOwned(
        id,
        scope.tenantKey,
        { ...prepared.patch, ...(audienceWrite ?? {}) },
        tx,
      );
      if (!row) throw new NotFoundException("Job posting not found");
      // #2956 follow-up (Prakash, 19 Nov 2026) — A PUBLISH IN A TRADE RVM TRAINS WAITS FOR AN
      // ADMIN: held from BadaBhai workers in this transaction, before the reach built after the
      // commit, so no worker ever sees it before the admin decides. A no-op while
      // `ADMIN_JOB_AUDIENCE_ENABLED` is off. Lock order: the posting row (written above) first.
      if (isPublishing(current, tradeDto)) {
        await this.audience.holdForAdminDecisionWithin(tx, row);
      }
      await this.audience.recordUpdateWithin(
        tx,
        {
          posting: row,
          tenant: scope.tenantKey,
          previousAudience: previous,
          audienceChanged: audienceWrite !== null,
          actor,
        },
        ctx,
      );
      // An audience-only edit is `job_posting.audience_set` alone: `updated` records content keys.
      if (prepared.changedFields.length > 0) await this.emitUpdated(row, actor, prepared, ctx, tx);
      return { updated: row, audienceBefore: previous, audienceWritten: audienceWrite !== null };
    });
    const { updated, audienceBefore, audienceWritten } = edit;

    // REACH RUNS ONLY AFTER THE COMMIT. The reach core takes the posting row `FOR SHARE` on its
    // own transaction (another pool connection); started while this edit's row lock was held it
    // would wait on us forever. Nothing above touches `job_reach`.
    const rebuilt = await this.materializeIfNeeded(
      current,
      updated,
      tradeDto,
      actor,
      ctx,
      audienceBefore,
    );
    // #2746 — an audience or targeting write that leaves the posting outside the BadaBhai
    // audience clears its reach WHATEVER ITS STATUS, unless the rebuild above already ran the
    // core for this edit. A paused or closed posting is visited by no D5 full run, so nothing
    // else would clean it. A rebuild (back into the BadaBhai audience) stays live-only, above.
    if (audienceWritten && !audienceReachesBadaBhaiWorkers(updated.audience) && !rebuilt) {
      await this.reconcileAudienceReach(updated);
    }
    const view = await this.forPayer(scope, updated);
    // #2751 items 1 to 3 — THE POSTING CHOICE, recorded only on the publish (draft -> open) and
    // only AFTER it committed: the job is live whatever happens here. The service never throws and
    // answers null while the `posting_choice` switch is off for the company, so the answer then
    // carries no `posting_choice` block, exactly as before it existed.
    if (
      this.postingChoice !== undefined &&
      isPublishing(current, tradeDto) &&
      dto.posting_choice !== undefined &&
      dto.surface !== undefined
    ) {
      try {
        const outcome = await this.postingChoice.recordAfterPublish(
          { scope, jobPostingId: updated.id, choice: dto.posting_choice, surface: dto.surface },
          ctx,
        );
        if (outcome !== null) return { ...view, posting_choice: outcome };
      } catch (err) {
        // Unreachable by contract (the service catches its own errors); the publish stands.
        this.logger.warn(
          `posting choice: unexpected failure (posting=${updated.id} sqlstate=${sqlStateOf(err) ?? "none"}); the publish stands`,
        );
      }
    }
    return view;
  }

  /**
   * The status-free reach clear (`PublishReachService.reconcileAudience`), never failing the edit
   * that committed before it. A failure leaves stale rows that no worker read serves (the audience
   * lock) and that `db:verify:match-v1` fails on (`D.reach_audience`), with its repair named here.
   */
  private async reconcileAudienceReach(posting: JobPostingApi): Promise<void> {
    try {
      await this.publishReach.reconcileAudience(posting.id);
    } catch (err) {
      const cls = err instanceof Error ? err.name : "UnknownError";
      const repair =
        posting.status === "open" || posting.status === "paused"
          ? `db:materialize:reach --apply --job-posting-id=${posting.id}`
          : `DELETE FROM job_reach WHERE job_posting_id = '${posting.id}'`;
      this.logger.error(
        `audience reach clear FAILED for posting=${posting.id} status=${posting.status} ` +
          `(${cls}); no worker read serves the rows — repair: ${repair}`,
      );
    }
  }

  async closeForPayer(
    id: string,
    actorPayerId: string,
    ctx: RequestContext,
  ): Promise<PayerJobPostingApi> {
    const scope = await this.tenancy.resolve(actorPayerId);
    const current = await this.getOneInScope(id, scope); // no-oracle 404
    const previousStatus = assertCloseable(current);

    const closed = await this.repo.closeOwned(id, scope.tenantKey, previousStatus, new Date());
    if (!closed) throw new ConflictException("Job posting is already closed");

    await this.emitClosed(closed, payerActor(scope), previousStatus, ctx);
    return this.forPayer(scope, closed);
  }

  /**
   * Pause one of the caller's OWN LIVE postings (open -> paused; B1). The DB transition is
   * guarded on id + payer_id + status='open', so a non-open / gone / not-owned row is a no-op
   * → 409 (without leaking which). A paused posting is excluded from any open-filtered feed
   * until resumed. Emits the PII-free `job_posting.paused`.
   */
  async pauseForPayer(
    id: string,
    actorPayerId: string,
    ctx: RequestContext,
  ): Promise<PayerJobPostingApi> {
    const scope = await this.tenancy.resolve(actorPayerId);
    await this.getOneInScope(id, scope); // no-oracle 404 (unknown OR foreign id)
    const paused = await this.repo.transitionOwned(id, scope.tenantKey, "open", "paused");
    if (!paused) throw new ConflictException("Only an open job posting can be paused");

    const actor = payerActor(scope);
    const payload: PayloadInputOf<"job_posting.paused"> = {
      job_posting_id: paused.id,
      previous_status: "open",
      status: "paused",
    };
    await this.events.emit(this.emitParams("job_posting.paused", paused.id, actor, payload, ctx));
    return this.forPayer(scope, paused);
  }

  /**
   * Resume one of the caller's OWN paused postings (paused -> open; B1). Guarded on id +
   * payer_id + status='paused' (non-paused / gone / not-owned → 409). Emits the PII-free
   * `job_posting.resumed`.
   */
  async resumeForPayer(
    id: string,
    actorPayerId: string,
    ctx: RequestContext,
  ): Promise<PayerJobPostingApi> {
    const scope = await this.tenancy.resolve(actorPayerId);
    const current = await this.getOneInScope(id, scope); // no-oracle 404
    // #3285 — a resume puts the job back in front of workers: refused while the company is not
    // approved (switch on). After the ownership 404 and only for a PAUSED posting (anything else is
    // the 409 below, as before), before the transition.
    if (current.status === "paused") {
      await this.companyApproval?.assertMayPublish(
      {
        payerId: scope.tenantKey,
          action: "company_resume",
          target: { type: "job_posting", id },
          actor: { actor_type: "payer", actor_id: scope.actorPayerId },
        },
        ctx,
      );
    }
    const resumed = await this.repo.transitionOwned(id, scope.tenantKey, "paused", "open");
    if (!resumed) throw new ConflictException("Only a paused job posting can be resumed");

    const actor = payerActor(scope);
    const payload: PayloadInputOf<"job_posting.resumed"> = {
      job_posting_id: resumed.id,
      previous_status: "paused",
      status: "open",
    };
    await this.events.emit(this.emitParams("job_posting.resumed", resumed.id, actor, payload, ctx));

    // ADR-0036 MOMENT ③ ON UNPAUSE. A pause does NOT clear `job_reach` (a pause is
    // reversible and re-materializing a big reach set on every pause/resume cycle would
    // churn the widest table in the system), so the rows are still there — but the
    // SUPPLY has moved while the posting slept: workers profiled during the pause have
    // no row, and workers who turned a skill off still do. Re-materializing on resume is
    // what makes "a paused job stops feeding the worker app" (Policy 18) reversible
    // WITHOUT the posting coming back stale.
    //
    // `published_at` is NOT restamped (the trigger is "unpause", and
    // `PublishReachService` only stamps on first open) — a posting must not be able to
    // pause/resume its way back to the top of a newest-first feed.
    await this.materializeReach(resumed, "unpause", actor, ctx);
    return this.forPayer(scope, resumed);
  }

  // ----- shared internals (one chokepoint for both surfaces) -----------------

  /**
   * ADR-0036 MOMENT ③ — decide whether this edit needs the reach set rebuilt, and do it.
   *
   * Two triggers, both required:
   *  - PUBLISH (draft → open). The whole reach set is written for the first time.
   *  - EDIT that changed `match_skill_ids` or the unticks on an ALREADY-OPEN posting.
   *    Skipping this would leave the posting serving the workers its OLD skills reached
   *    while displaying the new ones — the reach set would quietly lie.
   *
   * A posting with no `match_skill_ids` reaches nobody and is NOT materialized here: the
   * D3 backfill leaves those empty on purpose and prints them to an ops worklist, and
   * inventing skills for them would be exactly the guessing that runner refuses to do.
   *
   * #2746 — A THIRD TRIGGER: a company edit that moved the posting into or out of the BadaBhai
   * audience (`both` ↔ `rvm_students`, `badabhai_workers` ↔ `rvm_students`) on a LIVE posting,
   * paused included. The rebuild goes through the one materialization core, which reads the
   * audience itself: to `rvm_students` it purges every reach row, back it rebuilds them. A move
   * between two BadaBhai audiences (`badabhai_workers` ↔ `both`) changes no reach and rebuilds
   * nothing. `audienceBefore` is the audience the edit's transaction locked.
   *
   * Resolves `true` when the reach core ran for this edit (so the caller need not run it again).
   */
  private async materializeIfNeeded(
    before: JobPostingApi,
    after: JobPostingApi,
    dto: UpdateJobPostingDto,
    actor: JobPostingActor,
    ctx: RequestContext,
    audienceBefore?: JobPostingAudience,
  ): Promise<boolean> {
    const publishing = before.status === "draft" && after.status === "open";
    // #2635 — a posting-trade posting's match set follows its trade, so moving an OPEN posting
    // into or out of one is a reach change even when the edit carried no skill ids.
    const tradeMoved =
      before.role_kind !== after.role_kind &&
      (postingTradeFor(before.role_kind) !== undefined ||
        postingTradeFor(after.role_kind) !== undefined);
    const skillsChanged = dto.match_skill_ids !== undefined || tradeMoved;
    const audienceMoved =
      audienceBefore !== undefined &&
      audienceReachesBadaBhaiWorkers(audienceBefore) !==
        audienceReachesBadaBhaiWorkers(after.audience);
    const live = after.status === "open" || after.status === "paused";
    if (!publishing && !skillsChanged && !audienceMoved) return false;
    if (!publishing && !(after.status === "open" || (audienceMoved && live))) return false;

    // The skills to resolve from: the edit's, else what the posting already carries.
    const matchSkillIds = dto.match_skill_ids ?? after.match_skill_ids;
    // A posting-trade posting is never empty once scoped (its base skill is always kept).
    if (matchSkillIds.length === 0 && postingTradeFor(after.role_kind) === undefined) {
      // Reaches nobody. Not a crash and not a guess — the E13 alert is the right
      // channel for it, and `materialize` emits it once the (empty) set is written.
      // Only do that on a PUBLISH; an unrelated edit should not raise a fresh alert.
      if (!publishing) return false;
    }

    // The unticks are passed ONLY when this edit carried them. When it did not, the
    // fallback to the posting's STORED unticks lives in `materializeReach` below — one
    // place, so every trigger (publish, edit, unpause, ops widen) gets the same rule and
    // a second copy here cannot quietly disagree with it.
    return this.materializeReach(
      after,
      publishing ? "publish" : "edit",
      actor,
      ctx,
      matchSkillIds,
      dto.unticked_related_ids,
    );
  }

  /**
   * Resolve + materialize, never failing the write that triggered it.
   *
   * The posting IS published — the status transition and its `job_posting.updated` /
   * `job_posting.resumed` event have already committed. If the reach materialization
   * then fails, the honest outcome is a live posting with a stale/empty reach set plus a
   * loud log, NOT a 500 that tells the payer their publish failed when it did not.
   * `job_reach` is a rebuildable cache (`db:materialize:reach` is the repair tool and is
   * safe to re-run), and `db:verify:match-v1` fails the deploy gate on an unmaterialized
   * open posting — so the gap is detected, not silent.
   *
   * Resolves `true` only when the materialization completed.
   */
  private async materializeReach(
    posting: JobPostingApi,
    trigger: "publish" | "unpause" | "edit",
    actor: JobPostingActor,
    ctx: RequestContext,
    matchSkillIds?: readonly string[],
    untickedIds?: readonly string[],
  ): Promise<boolean> {
    const skills = matchSkillIds ?? posting.match_skill_ids;
    // THE UNTICK FALLBACK (#1645) — THE ONLY ONE IN THE SYSTEM.
    //
    // A caller passes unticks only when the request it is serving carried them. Everything
    // else — a publish PATCH that sent just `status`, an unpause, an ops widen — falls back
    // to the unticks the posting has been carrying since its CREATE.
    //
    // Before migration 0121 there was nothing to fall back to: an untick existed only as a
    // PATCH body value, so unticks chosen on the create form evaporated before publish and
    // the reach silently widened past what the payer chose. A resume had the same problem
    // in a slower form — it must not re-widen a reach the payer deliberately narrowed.
    const unticked = untickedIds ?? posting.unticked_related_ids;
    // A posting-trade posting always has its base skill once scoped, so it never short-circuits
    // here.
    const sixteenTrade = postingTradeFor(posting.role_kind) !== undefined;
    if (skills.length === 0 && trigger !== "publish" && !sixteenTrade) return false;
    try {
      await this.publishReach.materialize(
        posting.id,
        {
          matchSkillIds: skills,
          untickedIds: unticked,
          trigger,
          actor,
          // #2635 — scope the match set to the posting's trade and keep related reach inside
          // the live trades' scope. A posting on no posting trade (ops / agency) resolves as
          // before.
          roleKind: posting.role_kind,
        },
        ctx,
      );
      return true;
    } catch (err) {
      const cls = err instanceof Error ? err.name : "UnknownError";
      const msg = err instanceof Error ? err.message : "unknown";
      this.logger.error(
        `reach materialization FAILED for posting=${posting.id} trigger=${trigger} ` +
          `(${cls}: ${msg}); the posting IS live — re-run db:materialize:reach ` +
          `--job-posting-id=${posting.id}`,
      );
      return false;
    }
  }

  /**
   * POLICY 27 — the audited ops widen. Appends to `reach_skill_ids`, re-materializes,
   * and emits `job_posting.reach_widened`. Never narrows (the DTO cannot express it).
   */
  async opsWidenReach(
    id: string,
    addSkillIds: readonly string[],
    opsActorId: string,
    ctx: RequestContext,
  ) {
    // ADR-0050 §4.3 — a twin reaches exactly `match ∪ related(match)` of the agency's pick (Q2);
    // ops changes an agency vacancy's reach through its match skills, never by widening the twin.
    assertNotAgencyTwin((await this.getOne(id)).sync_source);
    return this.publishReach.opsWiden(id, addSkillIds, opsActorId, ctx);
  }

  /**
   * THE WORKER-VISIBLE COLUMNS A CREATE MAY SET (#1645 / #1646 / #1648).
   *
   * Every one of these was accepted by `PATCH` and silently stripped by the create
   * schemas, so `createForPayer` inserted 7 columns and discarded the rest. With
   * `match_skill_ids` among the discarded, `reach_skill_ids` stayed empty,
   * `materializeIfNeeded` returned early at publish, `job_reach` got no rows, and the
   * posting reached NO WORKER while the company saw a success state (#1645).
   *
   * `match_skill_ids` IS VALIDATED HERE, NOT JUST SHAPE-CHECKED. The DTO only proves the
   * `mskill_*` SHAPE; closed-set membership and the runtime `max_skills_per_posting` cap
   * live in `MatchSkillsService` because that is where the vocabulary and the config are.
   * Validating at CREATE means a typo'd id is a 400 on the form the payer is looking at,
   * rather than a 400 at publish against a draft they have already moved on from.
   *
   * `reach_skill_ids` IS NOT SET HERE AND CANNOT BE. A create makes a DRAFT, and a draft
   * reaches nobody; the reach set is resolved and materialized by `PublishReachService`
   * at publish (moment ③). Storing the posted ids now is what lets that resolution find
   * them — it is the input to the moment, never the result of it (Policy 10).
   *
   * #2635 — A 16-TRADE POSTING'S MATCH SET IS SCOPED TO ITS TRADE: its base skill always, plus
   * every requested id that trade owns. Anything else is DROPPED (never rejected) and returned
   * as `droppedSkillIds` so the create can record it. Any other posting keeps the old behaviour.
   */
  private async resolveCreateContent(
    dto: CreateJobPostingDto | PayerCreateJobPostingDto,
  ): Promise<{ content: CreateContent; droppedSkillIds: string[] }> {
    // Migration 0141 — the trade form's chips are the match input. When the poster used
    // the trade form (even with no chips selected, which still names the role's base
    // skill), the server derives the set; a client cannot widen it by sending extra ids.
    // A client that has not adopted the trade form keeps the pre-0141 behaviour.
    const tradeSelection =
      dto.trade_level !== undefined || dto.trade_answers !== undefined
        ? await this.postingTrades.normalizeSelection(
            dto.role_kind ?? null,
            dto.trade_level ?? null,
            dto.trade_answers ?? null,
          )
        : null;
    const requested =
      tradeSelection !== null ? tradeSelection.matchSkillIds : (dto.match_skill_ids ?? []);
    // #3033 — a new job is never saved with the general CNC skill alone. The posting form
    // already requires a machine trade, and an old Campus job on the general skill waits in the
    // admin narrow queue (`admin-postings/admin-campus-narrow`); a create that names only the
    // general skill is refused rather than queuing another one. A trade posting can never reach
    // this: its base skill is always kept and the general skill is never one of its own.
    if (
      tradeSelection === null &&
      requested.length === 1 &&
      requested[0] === GENERAL_CNC_SKILL_ID
    ) {
      throw new BadRequestException(
        "A posting cannot be saved with only the general CNC skill: choose the machine trade instead",
      );
    }
    const scoped = scopePostingSkills(dto.role_kind, requested);

    if (requested.length > 0 || scoped !== undefined) {
      // Closed-set + cap check. Throws a 400 naming the offending ids (public closed-set
      // values — no PII can appear, the DTO regex-constrains them). The resolved reach is
      // DISCARDED: a draft has none, and re-resolving at publish is what keeps the set
      // honest if the curated relations moved in between.
      await this.matchSkills.resolveForPublish(requested, dto.unticked_related_ids ?? [], {
        roleKind: dto.role_kind ?? null,
      });
    }
    const matchSkillIds = scoped ? [...scoped.kept] : [...requested];
    // What the client asked for that its trade does NOT own (the event's one meaning). On the
    // trade-form path the chips own the set by design (0141), so the client's own list is never
    // stored; of it, only the off-trade ids are recorded — an in-trade id the chips left out is
    // the form working, not the server overriding a company.
    const own = new Set<string>(postingTradeSkillIds(dto.role_kind) ?? []);
    const droppedSkillIds =
      scoped === undefined
        ? []
        : [
            ...new Set([
              ...scoped.dropped,
              ...(tradeSelection !== null
                ? (dto.match_skill_ids ?? []).filter((id) => !own.has(id))
                : []),
            ]),
          ];
    const content: CreateContent = {
      city: dto.city ?? null,
      area: dto.area ?? null,
      payMin: dto.pay_min ?? null,
      payMax: dto.pay_max ?? null,
      payType: dto.pay_type ?? null,
      minExperienceYears: dto.min_experience_years ?? null,
      maxExperienceYears: dto.max_experience_years ?? null,
      shift: dto.shift ?? null,
      neededBy: dto.needed_by ?? null,
      // NULL, not [], when the poster said nothing: these two jsonb columns have no
      // default precisely so "not stated" and "stated as empty" stay distinguishable.
      benefits: dto.benefits ?? null,
      requirements: dto.requirements ?? null,
      // Migration 0131 — the payer's role pick, or NULL. Since #2635 it BOUNDS the match set
      // of a posting-trade posting (see above); it still derives no domain and no rank key.
      roleKind: dto.role_kind ?? null,
      // Migration 0141 — the poster's ladder rung and chip answers. NULL means "not
      // stated"; the derived match set above is separate from this reviewable answer set.
      tradeLevel: tradeSelection?.tradeLevel ?? dto.trade_level ?? null,
      tradeAnswers: tradeSelection?.tradeAnswers ?? dto.trade_answers ?? null,
      // Migration 0201 (ADR-0071) — the kind of job, or NULL when the poster did not say.
      employmentType: dto.employment_type ?? null,
      matchSkillIds,
      untickedRelatedIds: dto.unticked_related_ids ? [...dto.unticked_related_ids] : [],
    };
    return { content, droppedSkillIds };
  }

  /**
   * Insert a posting (always status=draft) and emit the created event for the actor, as ONE
   * transaction (#1928).
   *
   * WHY ONE TRANSACTION. The row used to commit on its own, and the emit ran after it with no
   * transaction. When the emit threw (`createEvent` rejecting the payload, or a failed `events`
   * insert), the posting stayed committed with no `job_posting.created` on the spine, which
   * breaks invariant #1. The chat publish then saw the throw and released its claim. The release
   * is guarded on "no posting bound", and the bind never ran, so the session went live again and
   * a retry created a second posting. Now the event row is written on the posting's transaction
   * (`EmitParams.tx`): either both commit or neither does. A throw here means nothing was
   * created, and every caller's retry is safe. That covers the ops create, the payer form, and
   * the chat publish. The one exception is an in-doubt COMMIT, where the connection drops after
   * Postgres committed; no transaction can close that, and the row then has its event.
   *
   * WHAT STAYS OUT OF THE TRANSACTION. Skill canonicalization (an ai-service round trip per
   * phrase, plus a cost record each) and the `match_skill_ids` closed-set check run in the
   * callers, BEFORE this method. They are evaluated as its arguments, so no transaction is held
   * open across a network call. Nothing follows the emit: a create makes a DRAFT, so it has no
   * reach to materialize and nothing to enqueue. A post-commit side effect added later belongs
   * after `withTransaction` resolves, never inside it, or a rollback would leave it behind.
   */
  private async insertAndEmit(
    input: {
      createdBy: string;
      // ADR-0053: the resolved tenant key (payer path) or NULL (ops path) — never a raw id.
      payerId: NewTenantJobPosting["payerId"];
      orgLabel: string;
      roleTitle: string;
      locationLabel: string | null;
      description: string | null;
      vacancyBand: JobPosting["vacancyBand"];
      // ADR-0030 / TAX-6: poster phrases + their vector-assigned closed-set ids.
      skillPhrases: string[];
      skillIds: string[];
    } & CreateContent,
    actor: JobPostingActor,
    ctx: RequestContext,
    droppedSkillIds: readonly string[] = [],
    // #2746 — a company form create's non-default audience and the tenant that owns the row;
    // null = the column defaults.
    audienceWrite: { write: PostingAudienceWrite; tenant: TenantKey } | null = null,
  ): Promise<JobPostingApi> {
    return this.repo.withTransaction(async (tx) => {
      // status is ALWAYS draft on create — any client-supplied status is ignored.
      const row = await this.repo.create(
        { ...input, ...(audienceWrite?.write ?? {}), status: "draft" },
        tx,
      );

      const payload: PayloadInputOf<"job_posting.created"> = {
        job_posting_id: row.id,
        vacancy_band: row.vacancy_band,
        status: "draft",
        created_by: row.created_by,
        has_location: row.location_label != null,
        has_description: row.description != null,
        // Migration 0131 — a closed 21-slug enum (or null), PII-free like `vacancy_band`.
        role_kind: row.role_kind,
      };
      await this.events.emit({
        ...this.emitParams("job_posting.created", row.id, actor, payload, ctx),
        tx,
      });
      // #2635 — the server overrode part of the ask. Same transaction: a posting whose stored
      // match set differs from the request never commits without the record of why.
      if (droppedSkillIds.length > 0 && row.role_kind !== null) {
        const scoped: PayloadInputOf<"job_posting.match_skills_scoped"> = {
          job_posting_id: row.id,
          role_kind: row.role_kind,
          trigger: "create",
          // The set this insert stored — read from the input, never re-derived.
          kept_skill_ids: [...(input.matchSkillIds ?? [])],
          dropped_skill_ids: [...droppedSkillIds],
        };
        await this.events.emit({
          ...this.emitParams("job_posting.match_skills_scoped", row.id, actor, scoped, ctx),
          tx,
        });
      }
      // #2746 — the RVM review row and `job_posting.audience_set`, on the same transaction (the
      // posting row is inserted first: the house lock order). Only the company form's create
      // passes an audience.
      if (audienceWrite) {
        await this.audience.recordCreateWithin(
          tx,
          { posting: row, tenant: audienceWrite.tenant, actor },
          ctx,
        );
      }
      return row;
    });
  }

  /**
   * Migration 0141 — validate/normalize the trade-specific form before the generic
   * patch builder sees it.
   *
   * When the request carries trade fields, this validates them against the role's pack and
   * DERIVES `match_skill_ids` from the chips (a client cannot add an id through this path).
   * Every 0141 client resends the form whenever the role changes, so a stale ladder or
   * machine answer can never sit under a new role.
   *
   * A request that carries no trade fields is untouched and keeps the pre-0141 behaviour:
   * the client that sends it cannot have authored trade answers (the columns are new).
   */
  /**
   * #2635 / #3005 — may a posting go live (or widen to workers) on this role? Only a postable
   * trade, and for the 44 trades of CEO pack v2 only while its release switch is on: declaring
   * a trade is not offering it, and a client that sends only `role_kind` (no trade fields, so no
   * `normalizeSelection`) must not publish a trade no owner switched on. The 16 live trades do
   * not read the switch here, as the old picker route serves them whatever it says (#3006).
   */
  private async isPostableNow(roleKind: string | null | undefined): Promise<boolean> {
    const trade = postingTradeFor(roleKind);
    if (trade === undefined) return false;
    if (isLivePostingTradeKind(trade.roleKind)) return true;
    return this.postingTrades.isReleased(trade.roleKind);
  }

  private async prepareTradeUpdate(
    current: JobPostingApi,
    dto: UpdateJobPostingDto,
  ): Promise<UpdateJobPostingDto> {
    // 0141 clients always resend the form when the role changes, so the only case this
    // has to normalize is an explicit trade-form edit. A legacy client that sends just
    // `role_kind` keeps the pre-0141 behaviour: it could not have set trade answers.
    if (dto.trade_level === undefined && dto.trade_answers === undefined) return dto;

    const cleared = clearedSet(dto.clear);
    const nextRole = dto.role_kind !== undefined ? dto.role_kind : current.role_kind;
    const selection = await this.postingTrades.normalizeSelection(
      nextRole,
      dto.trade_level ?? (cleared.has("trade_level") ? null : current.trade_level),
      dto.trade_answers ?? (cleared.has("trade_answers") ? null : current.trade_answers),
      // #3005 — a posting keeps saving its own stored trade after that trade is switched off.
      { storedRoleKind: current.role_kind },
    );
    // `match_skill_ids` present is what makes `materializeIfNeeded` rebuild the reach set.
    // A rung-only or facet-only edit derives the SAME set the posting already carries, so
    // sending it would rebuild thousands of reach rows for a display change. Send it only
    // when the derived set actually moved (which still covers a base-skill clear/import).
    const skillsUnchanged = sameStringList(selection.matchSkillIds, current.match_skill_ids);
    // The chips OWN the match set on this path: a client's own `match_skill_ids` never rides
    // along, not even when the derived set is unchanged (#2635 — it used to reach the rebuild).
    const rest: UpdateJobPostingDto = { ...dto };
    delete rest.match_skill_ids;
    return {
      ...rest,
      ...(selection.tradeLevel !== null ? { trade_level: selection.tradeLevel } : {}),
      ...(selection.tradeAnswers !== null ? { trade_answers: selection.tradeAnswers } : {}),
      ...(skillsUnchanged ? {} : { match_skill_ids: selection.matchSkillIds }),
    };
  }

  /**
   * #2635 — surface a posting-trade posting's skill-cap 400 BEFORE the write. The rebuild after a
   * publish or skill edit never fails the request (it only logs), so a scoped set over
   * `max_skills_per_posting` — the trade's base skill is added to what the client sent — would
   * otherwise go live reaching nobody. Only posting-trade postings: their scoped set is never
   * empty, so the cap is the only thing this can refuse. Other postings keep the old behaviour.
   */
  private async assertScopedSkillsValid(
    current: JobPostingApi,
    dto: UpdateJobPostingDto,
  ): Promise<void> {
    const roleKind = nextRoleKind(current, dto);
    if (postingTradeFor(roleKind) === undefined) return;
    const rebuildsOnWrite =
      isPublishing(current, dto) ||
      dto.match_skill_ids !== undefined ||
      (current.status === "open" && roleKind !== current.role_kind);
    if (!rebuildsOnWrite) return;
    await this.matchSkills.resolveForPublish(
      dto.match_skill_ids ?? current.match_skill_ids,
      dto.unticked_related_ids ?? current.unticked_related_ids,
      { roleKind },
    );
  }

  /**
   * Validate an edit against the current row and build the column patch + the
   * changed-field KEY list in lockstep (KEYS only, never the values — no free text
   * leaves this method). Throws the lifecycle/no-op errors. Shared by both surfaces.
   *
   * `otherChanges` (#2746): the request also carries a change this builder does not see — the
   * company's audience half, decided under the row lock. The "no effective changes" 400 then waits
   * for that decision (`updateForPayer` throws it when the audience turns out unchanged too).
   */
  private prepareUpdate(
    current: JobPostingApi,
    dto: UpdateJobPostingDto,
    otherChanges = false,
  ): PreparedUpdate {
    // closed is terminal: no edits, no status changes.
    if (current.status === "closed") {
      throw new ConflictException("Job posting is closed and cannot be edited");
    }
    // The only status transition allowed via PATCH is publish (draft -> open).
    if (dto.status === "open" && current.status !== "draft") {
      throw new ConflictException(`Cannot transition job posting from ${current.status} to open`);
    }

    const patch: JobPostingUpdate = { updatedAt: new Date() };
    const changedFields: PreparedUpdate["changedFields"] = [];

    // #1652 — which fields this request asked to UNSET. A cleared field takes the `null`
    // arm below instead of the value arm; the DTO has already rejected any name that is
    // both set and cleared, so the two arms can never both fire for one field.
    const cleared = clearedSet(dto.clear);

    /**
     * Apply ONE nullable column from either arm, and report the change key.
     *
     * `next` is computed as: cleared -> null, supplied -> the value, neither -> leave it
     * alone. The comparison against `currentValue` is what keeps a no-op a no-op —
     * clearing a field that is ALREADY null is not a change, so it does not write, does
     * not event, and does not on its own rescue a request from "no effective changes".
     */
    const applyNullable = <K extends keyof JobPostingUpdate>(
      name: ClearablePostingField,
      patchKey: K,
      supplied: JobPostingUpdate[K] | undefined,
      currentValue: JobPostingUpdate[K] | null,
      changedKey: PreparedUpdate["changedFields"][number],
    ): boolean => {
      const next = cleared.has(name) ? (null as JobPostingUpdate[K]) : supplied;
      if (next === undefined || next === currentValue) return false;
      patch[patchKey] = next;
      if (!changedFields.includes(changedKey)) changedFields.push(changedKey);
      return true;
    };

    if (dto.org_label !== undefined && dto.org_label !== current.org_label) {
      patch.orgLabel = dto.org_label;
      changedFields.push("org_label");
    }
    if (dto.role_title !== undefined && dto.role_title !== current.role_title) {
      patch.roleTitle = dto.role_title;
      changedFields.push("role_title");
    }
    applyNullable(
      "location_label",
      "locationLabel",
      dto.location_label,
      current.location_label,
      "location_label",
    );
    applyNullable(
      "description",
      "description",
      dto.description,
      current.description,
      "description",
    );

    // Resolve the requested band from EITHER the raw `vacancies` count (intake only —
    // derived then discarded, never stored/evented) OR the pre-chosen band.
    const requestedBand =
      dto.vacancies !== undefined ? bandForCount(dto.vacancies) : dto.vacancy_band;

    let bandChanged = false;
    if (requestedBand !== undefined && requestedBand !== current.vacancy_band) {
      patch.vacancyBand = requestedBand;
      changedFields.push("vacancy_band");
      bandChanged = true;
    }

    // ADR-0030 / TAX-6: replace-all semantics when `skills` is provided. Only the
    // PHRASES are patched here (sync); the caller re-canonicalizes the ids (async)
    // when this field changed. Order-sensitive compare is fine — the input order is
    // the poster's order and a reorder IS a change.
    //
    // BACKFILL EXCEPTION (#226 review M3): identical phrases RESENT while the stored
    // ids are empty also count as a change — a posting created during an ai-service
    // outage stores phrases with ids [] and would otherwise 400 ("no effective
    // changes") forever; re-PATCHing the same skills is the operator's retry.
    if (
      dto.skills !== undefined &&
      (JSON.stringify(dto.skills) !== JSON.stringify(current.skill_phrases) ||
        (dto.skills.length > 0 && current.skill_ids.length === 0))
    ) {
      patch.skillPhrases = dto.skills;
      changedFields.push("skills");
    }

    // ── Matching V1 (ADR-0036) display fields ────────────────────────────────
    // `match_skill_ids` / `unticked_related_ids` are DELIBERATELY not patched here:
    // they go through `PublishReachService`, which resolves the reach set server-side.
    // Their presence is only RECORDED on the changed-field list.
    // #3276 (owner, 17 Dec 2026): the state and the city move together, state first. No edit
    // surface carries a state, so a city edit or clear drops the stored one rather than leave
    // the job in the old city's state (the Campus feed, student list and worker search read it).
    // Reported under `city`: one location act, and no event schema change. NULL on a row whose
    // state is already NULL writes the same value.
    if (applyNullable("city", "city", dto.city, current.city, "city")) patch.state = null;
    // ONE key for the band, so a reader cannot infer WHICH end moved. Both ends route
    // through the helper independently, which is what makes "clear only pay_min and keep
    // pay_max" expressible — a legal one-sided band the card already renders.
    applyNullable("pay_min", "payMin", dto.pay_min, current.pay_min, "pay_band");
    applyNullable("pay_max", "payMax", dto.pay_max, current.pay_max, "pay_band");
    applyNullable("shift", "shift", dto.shift, current.shift, "shift");
    applyNullable("needed_by", "neededBy", dto.needed_by, current.needed_by, "needed_by");
    // Migration 0201 (ADR-0071) — the kind of job. Any edit surface may set or clear it.
    applyNullable(
      "employment_type",
      "employmentType",
      dto.employment_type,
      current.employment_type,
      "employment_type",
    );

    // ── The worker-visible card content (#1646 / #1648) ───────────────────────
    // Same keys-only discipline as everything above: the changed-field list records
    // WHICH field moved, never the screened free text that moved into it.
    applyNullable("area", "area", dto.area, current.area, "area");
    applyNullable("pay_type", "payType", dto.pay_type, current.pay_type, "pay_type");
    // ONE key for the whole window, mirroring `pay_band`: the window is a single editorial
    // act and splitting it would tell a reader which END moved. Each end still routes
    // independently, so half the window can be cleared.
    applyNullable(
      "min_experience_years",
      "minExperienceYears",
      dto.min_experience_years,
      current.min_experience_years,
      "experience",
    );
    applyNullable(
      "max_experience_years",
      "maxExperienceYears",
      dto.max_experience_years,
      current.max_experience_years,
      "experience",
    );
    // Migration 0131 — the display role. Its own key, never folded into `match_skills`: a role
    // change moves no reach input, and a reader must be able to tell the two apart.
    applyNullable("role_kind", "roleKind", dto.role_kind, current.role_kind, "role_kind");

    // Migration 0141 — the trade-specific form. ONE key (`trade_fields`) for the rung and
    // the answer map: they are one editorial act, and splitting them would let a reader
    // infer which chip set moved. The DERIVED `match_skill_ids` still reports as
    // `match_skills` below, because that is the set that actually moves reach.
    applyNullable(
      "trade_level",
      "tradeLevel",
      dto.trade_level,
      current.trade_level,
      "trade_fields",
    );
    if (cleared.has("trade_answers")) {
      if (current.trade_answers !== null) {
        patch.tradeAnswers = null;
        changedFields.push("trade_fields");
      }
    } else if (
      dto.trade_answers !== undefined &&
      !sameTradeAnswers(dto.trade_answers, current.trade_answers)
    ) {
      patch.tradeAnswers = { ...dto.trade_answers };
      if (!changedFields.includes("trade_fields")) changedFields.push("trade_fields");
    }

    // The two jsonb lists are compared as LISTS, not by identity, so they cannot use the
    // scalar helper. #1652: clearing one stores NULL ("never stated"), which is a DIFFERENT
    // value from the `[]` the payer app already sends ("stated: none") — both columns have
    // no DB default precisely so that distinction survives.
    if (cleared.has("benefits")) {
      if (current.benefits !== null) {
        patch.benefits = null;
        changedFields.push("benefits");
      }
    } else if (dto.benefits !== undefined && !sameStringList(dto.benefits, current.benefits)) {
      patch.benefits = [...dto.benefits];
      changedFields.push("benefits");
    }
    if (cleared.has("requirements")) {
      if (current.requirements !== null) {
        patch.requirements = null;
        changedFields.push("requirements");
      }
    } else if (
      dto.requirements !== undefined &&
      !sameStringList(dto.requirements, current.requirements)
    ) {
      patch.requirements = [...dto.requirements];
      changedFields.push("requirements");
    }

    if (
      dto.match_skill_ids !== undefined &&
      JSON.stringify([...dto.match_skill_ids].sort()) !==
        JSON.stringify([...current.match_skill_ids].sort())
    ) {
      changedFields.push("match_skills");
    }
    // THE UNTICKS ARE PERSISTED, the two skill SETS are not (#1645). This is the poster's
    // raw request — storing it is what makes an untick survive create -> publish, where it
    // used to evaporate and silently widen the reach past what the payer chose. Which of
    // them are HONOURED is still decided by `resolveReachSet`, and `reach_skill_ids` is
    // still written only by `PublishReachService` (Policy 10).
    //
    // It rides the `match_skills` key rather than earning its own: the unticks and the
    // selection are one act on the form, and a separate key would let a reader infer that
    // an untick list is present.
    if (
      dto.unticked_related_ids !== undefined &&
      JSON.stringify([...dto.unticked_related_ids].sort()) !==
        JSON.stringify([...current.unticked_related_ids].sort())
    ) {
      patch.untickedRelatedIds = [...dto.unticked_related_ids];
      if (!changedFields.includes("match_skills")) changedFields.push("match_skills");
    }

    if (dto.status === "open" && current.status !== "open") {
      patch.status = "open";
      changedFields.push("status");
    }

    if (changedFields.length === 0 && !otherChanges) {
      // Nothing actually changed (idempotent no-op edit). Don't write or emit.
      throw new BadRequestException("no effective changes to apply");
    }

    // ORDERING AGAINST THE RESULTING ROW, not against the patch. The DTO refines can only
    // compare two values that arrived TOGETHER; a one-sided edit (`pay_max` alone) has to
    // be checked against what is stored, and this is the only place that can see it.
    // Mirrors `AgencyService.updateJob`, which has had this check since ADR-0022.
    //
    // `in patch` AND NOT `??` — this is the bug #1652 would otherwise have introduced.
    // A CLEARED field sits in the patch as an explicit `null`, and `patch.payMin ??
    // current.pay_min` treats that null as "not supplied" and falls through to the STORED
    // value. The check would then validate the row the payer is erasing rather than the
    // row they are creating, and "clear pay_min, keep pay_max" — the exact one-sided band
    // the issue asks for — would be judged against a pay_min that is about to disappear.
    const resulting = <K extends keyof JobPostingUpdate>(
      key: K,
      stored: number | null,
    ): number | null => (key in patch ? ((patch[key] ?? null) as number | null) : stored);

    const nextPayMin = resulting("payMin", current.pay_min);
    const nextPayMax = resulting("payMax", current.pay_max);
    if (nextPayMin != null && nextPayMax != null && nextPayMax < nextPayMin) {
      throw new BadRequestException("pay_max must be >= pay_min");
    }
    const nextExpMin = resulting("minExperienceYears", current.min_experience_years);
    const nextExpMax = resulting("maxExperienceYears", current.max_experience_years);
    if (nextExpMin != null && nextExpMax != null && nextExpMax < nextExpMin) {
      throw new BadRequestException("max_experience_years must be >= min_experience_years");
    }

    return { patch, changedFields, bandChanged };
  }

  private emitUpdated(
    updated: JobPostingApi,
    actor: JobPostingActor,
    prepared: PreparedUpdate,
    ctx: RequestContext,
    // The company edit's transaction (#2746); the ops edit emits after its own write, as before.
    tx?: Database,
  ): Promise<unknown> {
    const payload: PayloadInputOf<"job_posting.updated"> = {
      job_posting_id: updated.id,
      changed_fields: prepared.changedFields,
      status: updated.status,
      // Only carry the band when it actually changed; otherwise null.
      vacancy_band: prepared.bandChanged ? updated.vacancy_band : null,
    };
    return this.events.emit({
      ...this.emitParams("job_posting.updated", updated.id, actor, payload, ctx),
      ...(tx !== undefined ? { tx } : {}),
    });
  }

  private emitClosed(
    closed: JobPostingApi,
    actor: JobPostingActor,
    previousStatus: "draft" | "open",
    ctx: RequestContext,
  ): Promise<unknown> {
    const payload: PayloadInputOf<"job_posting.closed"> = {
      job_posting_id: closed.id,
      previous_status: previousStatus,
      status: "closed",
    };
    return this.events.emit(this.emitParams("job_posting.closed", closed.id, actor, payload, ctx));
  }

  /**
   * Common emit params: the acting identity (ops creator OR session payer), the
   * job_posting subject, and tracing ids. `payer_id` is NEVER a payload field — when
   * a payer acts, it rides `actor.actor_id` (opaque), keeping the event PII-free.
   */
  private emitParams<N extends JobPostingEventName>(
    event_name: N,
    jobPostingId: string,
    actor: JobPostingActor,
    payload: PayloadInputOf<N>,
    ctx: RequestContext,
  ): EmitParams<N> {
    return {
      event_name,
      actor,
      subject: { subject_type: "job_posting", subject_id: jobPostingId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    } as EmitParams<N>;
  }
}

/**
 * The card content a create may set, and nothing that says who OWNS or CREATED the row: those
 * two come only from the caller's identity (ADR-0053 §5.2 rules 2–3), so a content object can
 * never override them.
 */
type CreateContent = Partial<Omit<NewJobPosting, "payerId" | "createdBy">>;

/**
 * ADR-0071 (migration 0201) — the ADMIN-ONLY interview half of an edit, checked against the STORED
 * row (the `pay_band` precedent: a one-sided edit can only be judged against what is there).
 *
 * - `clear_interview` unsets all three together.
 * - Moving to `remote` without sending an address drops a stored one (a remote interview has no
 *   venue), instead of refusing the edit.
 * - An address with no `walk_in` / `campus_drive` mode is a 400, never a silent drop. The
 *   database check (`job_postings_interview_address_chk`) is the backstop.
 *
 * Returns only the columns that actually move, so a resend of the stored values is not a change.
 */
export function prepareInterviewUpdate(
  current: Pick<JobPostingApi, "interview_mode" | "interview_address" | "interview_at">,
  dto: Pick<
    AdminUpdateJobPostingDto,
    "interview_mode" | "interview_address" | "interview_at" | "clear_interview"
  >,
): {
  patch: Pick<JobPostingUpdate, "interviewMode" | "interviewAddress" | "interviewAt">;
  changed: boolean;
} {
  // A projection built before migration 0201 (or a partial fixture) has no interview keys: read
  // a missing value as NULL, the column's own "not set".
  const curMode = current.interview_mode ?? null;
  const curAddress = current.interview_address ?? null;
  const curAt = current.interview_at ?? null;
  if (dto.clear_interview === true) {
    const changed = curMode !== null || curAddress !== null || curAt !== null;
    return {
      patch: changed ? { interviewMode: null, interviewAddress: null, interviewAt: null } : {},
      changed,
    };
  }
  const mode = dto.interview_mode ?? curMode;
  let address = dto.interview_address ?? curAddress;
  if (dto.interview_mode === "remote" && dto.interview_address === undefined) address = null;
  if (address !== null && mode !== "walk_in" && mode !== "campus_drive") {
    throw new BadRequestException("an interview address needs a walk-in or campus drive interview");
  }
  const at = dto.interview_at !== undefined ? new Date(dto.interview_at) : curAt;
  const patch: Pick<JobPostingUpdate, "interviewMode" | "interviewAddress" | "interviewAt"> = {};
  if (mode !== curMode) patch.interviewMode = mode;
  if (address !== curAddress) patch.interviewAddress = address;
  if ((at?.getTime() ?? null) !== (curAt?.getTime() ?? null)) {
    patch.interviewAt = at;
  }
  return { patch, changed: Object.keys(patch).length > 0 };
}

/** The event actor on a payer-path write: the ACTING LOGIN, never the tenant (ADR-0053 §7). */
function payerActor(scope: PayerTenantScope): JobPostingActor {
  return { actor_type: "payer", actor_id: scope.actorPayerId };
}

/**
 * Order-sensitive list compare with a NULL arm. `null` (never stated) and `[]` (stated as
 * empty) are DIFFERENT values on these jsonb columns, so replacing one with the other is a
 * real change and must be reported as one. Order matters because the poster's order IS the
 * order the chips render in — a reorder is an edit.
 */
function sameStringList(next: readonly string[], current: string[] | null): boolean {
  if (current === null) return false;
  return next.length === current.length && next.every((v, i) => v === current[i]);
}

/** The posting's `role_kind` once this edit applies: the edit's, cleared, or the stored one. */
function nextRoleKind(current: JobPostingApi, dto: UpdateJobPostingDto): string | null {
  if (dto.role_kind !== undefined) return dto.role_kind;
  return clearedSet(dto.clear).has("role_kind") ? null : current.role_kind;
}

/** Whether this edit is the publish transition (draft → open). */
function isPublishing(current: JobPostingApi, dto: UpdateJobPostingDto): boolean {
  return current.status === "draft" && dto.status === "open";
}

/**
 * The create band: derive from the raw `vacancies` count when supplied (intake only —
 * the integer is discarded here and NEVER stored/evented), otherwise use the
 * pre-chosen band. Both DTOs' refines guarantee exactly one is present.
 */
function resolveCreateBand(
  dto: CreateJobPostingDto | PayerCreateJobPostingDto,
): JobPosting["vacancyBand"] {
  return dto.vacancies !== undefined ? bandForCount(dto.vacancies) : dto.vacancy_band!;
}

/**
 * Assert a posting is closeable and narrow its status to the two closeable states. `closed`
 * is terminal; a `paused` posting (B1) must be RESUMED before closing (so the shipped
 * `job_posting.closed` payload's `previous_status` stays draft|open — no event-schema change).
 */
function assertCloseable(current: JobPostingApi): "draft" | "open" {
  if (current.status === "closed") {
    throw new ConflictException("Job posting is already closed");
  }
  if (current.status === "paused") {
    throw new ConflictException("Resume the job posting before closing it");
  }
  // ADR-0037 — a posting frozen by the payer-suspension cascade is not closeable through
  // the ORDINARY path, for the same reason `paused` is not: closing it here would leave
  // `previous_status` set on a non-suspended row (which the DB CHECK rejects) and would
  // silently opt the posting out of the reinstatement restore. Deliberately reachable only
  // by the ops surface — the owning payer cannot authenticate at all while suspended. The
  // admin force-close (ADMIN-3a) IS allowed to take it terminal and clears the marker.
  if (current.status === "suspended") {
    throw new ConflictException("The owning payer is suspended; reinstate them before closing");
  }
  return current.status;
}
