import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import type { DisclosureDenyReason } from "@badabhai/db";
import { FeatureRolloutService } from "../feature-rollout/feature-rollout.service";
import { onBriefNotice } from "../unlocks/brief-notice";
import type { PayloadInputOf } from "@badabhai/event-schema";
import type { RequestContext } from "../common/request-context";
import { InstituteOpenGate } from "../campus-link/institute-open-gate.service";
import {
  CampusResumeLinkService,
  type CompanyResumeSource,
} from "../campus-link/campus-resume-link.service";
import { SERVER_CONFIG } from "../config/config.module";
import { EventsService } from "../events/events.service";
import { ConsentRepository } from "../consent/consent.repository";
import { WorkersRepository } from "../workers/workers.repository";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { WorkerAttributesRepository } from "../profiles/worker-attributes.repository";
import { StorageService } from "../storage/storage.service";
import { ResumeRenderer } from "../resume/resume-renderer.service";
import { renderTemplateId } from "../resume/resume-document";
import { buildResumeRenderInput, type TradeSheetContext } from "../resume/resume-render-input";
import type { WorkerEmploymentRecord } from "../resume/resume-employment-rows";
import { WorkerEmploymentRepository } from "../profiles/worker-employment.repository";
import { WorkerQualificationsRepository } from "../profiles/worker-qualifications.repository";
import { WorkerOccupationsRepository } from "../profiles/worker-occupations.repository";
import { labelForTaxonomyId } from "@badabhai/taxonomy";
import { qualificationFactsFrom } from "../resume/resume-qualification-rows";
import { maskInitials } from "../resume/mask-initials";
import { verificationBadgeFor } from "../resume/verification-tier";
import {
  carriesReviewedOtherAnswers,
  containsOtherAnswerMarker,
} from "../resume/other-answer-leak-guard";
import { neutralUnavailable, type NeutralUnavailableResponse } from "../unlocks/unlock-response";
import { ResumeDisclosureRepository, type Tx } from "./resume-disclosure.repository";
import { applyTierScope, type ResumeTierScope } from "../resume/resume-tier-scope";
import { ResumeTierScopeReader } from "../resume/resume-tier-scope.reader";
import { GeneralRoadReader, type GeneralRoadMarker } from "../resume/general-road.reader";
import { PackSectionBagReader } from "../resume/pack-section-bag.reader";
import { ownBriefUsable } from "../resume/resume-brief";
import type { JobRefPolicy } from "../payers/job-ref-policy";
import { PayerTenantScopeService } from "../payers/payer-tenant-scope.service";
import type { PayerTenantScope, TenantKey } from "../payers/payer-tenant-scope";

/** The disclosure consent purpose this gate keys on (DISTINCT from profiling). */
const EMPLOYER_SHARING = "employer_sharing";

/** The ONE distinguishable success: the payer got the masked resume link. PII-free. */
export interface DisclosureGrantedResponse {
  readonly ok: true;
  readonly disclosure_id: string;
  readonly status: "disclosed";
  /** Short-TTL, server-minted signed URL to the MASKED PDF. NEVER logged/evented (B-D). */
  readonly resume_url: string;
  readonly expires_at: string;
  /**
   * #3119 item 5 — present only on a Campus-only job with CAMPUS_RESUME_LINK_ENABLED on: the link
   * is Campus's own short-lived link to the student's OWN résumé (any file type Campus holds, named
   * by `content_type`), not BadaBhai's masked PDF. Absent: today's BadaBhai résumé.
   */
  readonly source?: "campus_own";
  readonly content_type?: string;
}

/**
 * #3119 item 5 — a Campus-only job whose student's own résumé Campus did not give (he withdrew,
 * his jobs consent lapsed, he holds no résumé there, or Campus is down). Sent only after every
 * gate above passed, so it says nothing about consent. The company never gets the BadaBhai résumé
 * instead. `retryable`: Campus could not answer; asking again later may work.
 */
export interface CampusResumeNotAvailableResponse {
  readonly ok: false;
  readonly status: "resume_not_available";
  readonly source: "campus_own";
  readonly retryable: boolean;
}

/** The one distinguishable success, the Campus-only "not available", or the neutral body (B-C). */
type DisclosureOutcome =
  | DisclosureGrantedResponse
  | CampusResumeNotAvailableResponse
  | NeutralUnavailableResponse;

/** #1899 — the posting context a disclosure may store, or a refusal (not the payer's reference). */
type PostingContextResolution = { ok: true; jobPostingId: string | null } | { ok: false };

/** Internal plan returned by the locked tx: render a fresh grant, reuse, or deny. */
type DisclosurePlan =
  | { kind: "neutral" }
  | { kind: "render"; disclosureId: string }
  | { kind: "reuse"; disclosureId: string; objectKey: string; expiresAt: Date };

/**
 * ResumeDisclosureService — the SINGLE fail-closed chokepoint for handing a payer a
 * worker's EMPLOYER-facing resume (ADR-0013 Decision C; the resume-disclosure
 * threat-model addendum). Reuses the ADR-0010 unlock spine: the same
 * `employer_sharing` consent gate (B-A), the same per-worker advisory lock + a SHARED
 * cap that spans unlock reveals AND disclosures (B-B), the same single neutral-response
 * no-oracle (B-C). It is FREE — there is no payment step.
 *
 * FAIL-CLOSED ORDERING (addendum §1; every gate denies + discloses nothing on failure):
 *   [1] employer_sharing consent  → fail → neutral "unavailable" (no oracle); an actively
 *       linked institute student is judged by {@link InstituteOpenGate} instead (#2752): only a
 *       company he applied to, with his RVM consent re-confirmed
 *   [1b] ADR-0031 pending-deletion freeze (ruling (b)) → same neutral (re-checked in-tx)
 *   [2] SHARED worker cap (atomic) → fail → neutral "unavailable"
 *   [3] payment                    → REMOVED (free)
 *   [4] grant resume_disclosures   → status granted
 *   [5] CONTROLLED DISCLOSURE      → render the MASKED resume from the name-free
 *       snapshot with displayName = maskInitials(realName) (B-G), upload, mint a
 *       SHORT-TTL signed URL (B-D), mark disclosed; the real name is read ONCE here,
 *       server-side, and NEVER logged/evented/persisted (F-5).
 *   emit resume.disclosed — the FACT only (ids + opaque resume_ref); NEVER the bytes,
 *       the name, or the signed URL (B-E).
 *
 * NO bulk/list disclosure endpoint exists (B-F): one (payer, worker, posting) per call.
 *
 * ORG TENANCY (ADR-0053, PAY-DB-01). Each entry point resolves the tenant ONCE through
 * {@link PayerTenantScopeService} — the payer route and the ops route alike (§5.2 rules 1, 4) —
 * and keys every `resume_disclosures` predicate and stamp by the branded `tenantKey`.
 * `resume.disclosed` names the acting login on its envelope and the tenant in `payer_id` (§7).
 * In mode `off` the key is the caller itself, so nothing changes; in `on` a team shares its
 * disclosures, and the shared worker cap counts distinct ORGS (O-3).
 */
@Injectable()
export class ResumeDisclosureService {
  private readonly logger = new Logger(ResumeDisclosureService.name);

  constructor(
    private readonly repo: ResumeDisclosureRepository,
    private readonly consents: ConsentRepository,
    private readonly workers: WorkersRepository,
    private readonly pii: PiiCryptoService,
    private readonly renderer: ResumeRenderer,
    private readonly storage: StorageService,
    private readonly attributes: WorkerAttributesRepository,
    private readonly employments: WorkerEmploymentRepository,
    // Migration 0098 — Zone 5's credentials. THE SAME ROWS THE WORKER'S OWN COPY PRINTS: a
    // certificate is a qualification, not identity or negotiating position, so it crosses on
    // exactly the reasoning the capability block and the work history already cross on. The three
    // things this surface withholds stay three: the real name, the photo, the expected salary.
    private readonly qualifications: WorkerQualificationsRepository,
    // Migration 0114 / Layer A (i) — the declared secondary occupations, printed as the Terms
    // zone's "Also works as" row on BOTH copies. A declared trade is capability, not identity, so
    // it crosses on the qualifications paragraph's reasoning. Same degrade: its own read fails
    // to an empty row, never to a failed disclosure.
    private readonly occupations: WorkerOccupationsRepository,
    private readonly events: EventsService,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    // ADR-0053 — the ONE tenant resolver (PayersModule, imported by ResumeDisclosureModule).
    private readonly tenancy: PayerTenantScopeService,
    // #2752 — the institute rule for a linked student (CampusLinkModule, one-way edge).
    private readonly instituteGate: InstituteOpenGate,
    // TIERED PROFILING — the employer's copy prints the worker's tier exactly as his own copy
    // does (same reader, same transform). Optional so its absence is today's disclosure.
    @Optional() private readonly tierScopes?: ResumeTierScopeReader,
    // ADR-0045 Phase 5 — THE GENERAL ROAD, by the résumé's own provenance: the same reader the
    // worker's render uses, so the two copies agree about whether the sheet is on the road.
    // Optional on the tier reader's terms: absent is today's disclosure.
    @Optional() private readonly generalRoads?: GeneralRoadReader,
    // #2747 — the `contact_rules` switch (ADR-0064 §3.3–3.4). Optional so the hand-built unit
    // instances keep compiling; absent reads as off. Nest always injects it.
    @Optional() private readonly rollout?: FeatureRolloutService,
    // #3086 (option B) — THE TRADE SECTION'S OWN ANSWERS: the same reader the worker's
    // render uses, so the two copies agree about which answers the section prints. Optional
    // on the tier reader's terms: absent is today's disclosure (the shared bag). Reads only
    // settled typed columns, never an "other" text, so the last-line guard below still holds.
    @Optional() private readonly sectionBags?: PackSectionBagReader,
    // #3119 item 5 — on a Campus-only job the company gets the student's own résumé through
    // Campus's link (CampusLinkModule, already imported for the open gate). Optional on the tier
    // reader's terms: absent is today's disclosure.
    @Optional() private readonly campusResumes?: CampusResumeLinkService,
  ) {}

  /**
   * #2747 — is `contact_rules` on for this company? Off when the rollout service is absent; fail
   * closed through it (a pilot-list read error is off: initials and the old window, never more).
   */
  private async contactRulesOn(tenant: TenantKey): Promise<boolean> {
    if (this.rollout === undefined) return false;
    return this.rollout.isEnabledFor("contact_rules", tenant);
  }

  async requestDisclosure(
    input: { payerId: string; workerId: string; jobPostingId: string | null },
    ctx: RequestContext,
    jobRefPolicy: JobRefPolicy = "normalise",
  ): Promise<DisclosureOutcome> {
    const { workerId } = input;

    // ---- ADR-0053: resolve the tenant ONCE, before anything is read or written ---------------
    // `input.payerId` is the ACTING login (session payer, or the ops body's payer); every row
    // below is keyed by `tenant`. In `off` tenant === actor; in `on` a refusal is the
    // resolver's neutral 403 (it depends on the caller's memberships only — no worker oracle).
    const scope = await this.tenancy.resolve(input.payerId);
    const tenant = scope.tenantKey;

    // ---- #1898 context normalisation (the #1903 approach), BEFORE any lock or write ----------
    // `job_posting_id` is an FK to `job_postings`. A disclosure requested from an agency's
    // applicants page carries the agency's legacy `jobs` id; storing it violated the FK (500).
    // Resolved once, here: null stays null, an existing posting id is kept, any other id is
    // stored and evented as null. Every row (deny, grant, reuse lookup) and the
    // `resume.disclosed` payload carry the resolved value, never the raw input. A failed lookup
    // fails the request before any lock or write (fail closed). No migration, no event change.
    // #1899 — on the payer-session route a reference the TENANT does not own is REFUSED here with
    // the one neutral body: no consent read, no row, no event.
    const resolved = await this.resolvePostingContext(input.jobPostingId, tenant, jobRefPolicy);
    if (!resolved.ok) {
      // Ops visibility only (ids, no PII): repeated hits from one payer are tenant probing.
      this.logger.warn(`disclosure refused: posting ref not owned by payer=${scope.actorPayerId}`);
      return neutralUnavailable();
    }
    const { jobPostingId } = resolved;

    // ---- 2026-11-03 — THE UNLOCK GATE, on the payer-session route ---------------------------
    // The employer copy prints the worker's phone (#1594), and the render step below says that
    // copy is "only ever produced post-unlock" — but nothing here enforced it: only the clients
    // hid the button until an unlock. Once the all-candidates search (ADR-0040, E2) hands every
    // payer the worker ids of the whole consented pool, that gap is a free phone harvest. So the
    // PAYER route now requires a LIVE grant for (tenant, worker) — the unlock chokepoint's own
    // definition of live. `"payer_owned"` is how this method knows the caller is the payer
    // session (every payer-portal caller must pass it — payer-job-ref-policy.static.test.ts).
    // No grant → the ONE neutral body, before any consent read, row or event (no oracle: it is
    // byte-identical to every other deny). The ops route (`"normalise"`) is unchanged.
    // #2747 (ADR-0064 §3.4) — with `contact_rules` on for the company, "live" is the unlock
    // chokepoint's one definition of OPEN (`isOpenGrant`): granted or revealed, whatever its date,
    // so a contact opened long ago still gives its résumé. The payer route only.
    // The switch alone widens this FIRST gate (still before any consent read); whether the brief's
    // rules apply to HIM (§3.8) is read with his consent just below, and a worker on the old notice
    // is held to the dated window there.
    const rulesOn = jobRefPolicy === "payer_owned" && (await this.contactRulesOn(tenant));
    if (
      jobRefPolicy === "payer_owned" &&
      !(await this.repo.hasLiveUnlock(tenant, workerId, { openForGood: rulesOn }))
    ) {
      return neutralUnavailable();
    }

    // ---- [1] consent + render-source resolved BEFORE the lock (pool-vs-lock deadlock
    // fix; mirrors UnlockService). Both are tx-external reads on the global pool. ----
    const access = await this.contactAccess(workerId, tenant, ctx);
    const consented = access.openable;
    // #2747 §3.8 — full name, open for good and the re-read cap exemption only for a worker whose
    // consent describes them (or an RVM student, by the institute rule). On the 2026-11-04 notice
    // he agreed to initials and 14 days: the dated gate applies to him as before.
    const openForGood = rulesOn && access.brief;
    if (
      rulesOn &&
      !openForGood &&
      !(await this.repo.hasLiveUnlock(tenant, workerId, { openForGood: false }))
    ) {
      return neutralUnavailable();
    }
    const workerPresent = consented || (await this.workerExists(workerId));

    // ---- ADR-0031 payer-surface freeze (ruling (b)) — pending-deletion gate ------
    // A worker inside the deletion grace window is not disclosable: deny with the SAME
    // byte-identical neutral body (no oracle — indistinguishable from no-consent/
    // capped/unknown/no-resume). Tx-external read beside the consent read (deadlock
    // rule); the tx below RE-CHECKS under the lock. No denied row is written: the
    // deny-reason enum carries no pending value and a leaving worker should accrue no
    // new rows keyed on them.
    if (await this.isPayerSurfaceFrozen(workerId)) return neutralUnavailable();

    // ---- #3119 item 5 — A CAMPUS-ONLY JOB: THE STUDENT'S OWN RÉSUMÉ, NEVER OURS -----------------
    // After the unlock, consent (the institute rule for a linked student) and freeze gates, and
    // only for a consented worker: a refused one falls through to the deny below, unchanged. With
    // CAMPUS_RESUME_LINK_ENABLED off the source is always `badabhai` and nothing is read.
    if (consented && this.campusResumes) {
      const campus = await this.campusResumes.sourceFor(workerId, jobPostingId);
      if (campus.kind !== "badabhai") {
        return this.discloseCampusOwn(scope, workerId, jobPostingId, campus);
      }
    }

    // The name-free render source (latest snapshot). Reading it pre-lock is safe — it
    // is not contended and carries NO PII (the real name is NOT in the snapshot).
    const source = consented ? await this.repo.findResumeSource(workerId) : undefined;

    const plan = await this.repo.withTransaction<DisclosurePlan>(async (tx) => {
      // Serialize grants/reveals for this worker — SAME advisory key as unlock, so the
      // SHARED ceiling is atomic across both streams (B-B / F-2).
      await this.repo.lockWorker(tx, workerId);

      // ---- [1] employer_sharing consent gate (fail closed; no oracle) -------------
      if (!consented) {
        // Record a denied row ONLY when the worker exists (no_consent). For an unknown
        // worker, writing a row would violate the worker_id FK → a 500 oracle, so we
        // write NOTHING and return the IDENTICAL neutral body (no_consent ≡ unknown).
        if (workerPresent) {
          await this.recordDeny(tx, tenant, workerId, jobPostingId, "no_consent");
        }
        return { kind: "neutral" };
      }

      // ---- ADR-0031 pending-deletion RE-CHECK (under the lock) --------------------
      // The pre-lock gate denied the common case; this closes the race where the
      // deletion is scheduled between that read and the lock — placed BEFORE the
      // idempotent-reuse branch so a live disclosure is never RE-MINTED (a fresh
      // signed URL is a new disclosure) during grace. ONE cheap tx-SCOPED pk read
      // (deadlock rule); a gone row is the same neutral.
      const marker = await this.repo.getWorkerDeletionMarker(tx, workerId);
      if (!marker || marker.deletionScheduledAt !== null || marker.status === "suspended")
        return { kind: "neutral" };

      // ---- [2] SHARED worker-protection cap (atomic, under the lock) --------------
      // #2747 — the cap was written for FIRST disclosures: with the brief's rules on for him it no
      // longer stops a company RE-reading the résumé of a contact it opened — one that already
      // holds a `disclosed` row for him. A company's first résumé of him is still capped.
      const reRead = openForGood && (await this.repo.hasDisclosedTo(tx, tenant, workerId));
      if (!reRead && (await this.isOverSharedCap(tx, workerId))) {
        await this.recordDeny(tx, tenant, workerId, jobPostingId, "capped");
        return { kind: "neutral" };
      }

      // Nothing to disclose (no resume snapshot yet) → neutral, no row (no oracle: a
      // consented worker with no resume looks identical to capped/no-consent/unknown).
      if (!source) return { kind: "neutral" };

      // Idempotency: a LIVE disclosure for (tenant, worker, posting) → reuse it; re-mint
      // its link below WITHOUT a second grant or a second resume.disclosed event. Per ORG in
      // mode `on`: a teammate's request reuses the org's live disclosure.
      const existing = await this.repo.findByPayerWorkerPosting(tx, tenant, workerId, jobPostingId);
      if (
        existing &&
        existing.status === "disclosed" &&
        existing.expiresAt &&
        existing.expiresAt.getTime() > Date.now()
      ) {
        return {
          kind: "reuse",
          disclosureId: existing.id,
          objectKey: this.objectKey(workerId, existing.id),
          expiresAt: existing.expiresAt,
        };
      }

      // ---- [4] GRANT (status=granted; clears any prior deny). -----------------------
      const row = existing
        ? await this.repo.updateStatus(tx, existing.id, { status: "granted", denyReason: null })
        : await this.repo.insertRow(tx, {
            payerId: tenant,
            workerId,
            jobPostingId,
            status: "granted",
          });
      return { kind: "render", disclosureId: row.id };
    });

    // ---- post-commit (advisory lock released) -----------------------------------
    if (plan.kind === "neutral") return neutralUnavailable();

    if (plan.kind === "reuse") {
      // Re-mint a fresh short-TTL link for the already-disclosed masked artifact (no
      // re-render, no new event). On any failure → neutral (fail closed).
      try {
        const url = await this.storage.createSignedUrl(
          plan.objectKey,
          this.config.RESUME_SIGNED_URL_TTL_SECONDS,
        );
        return this.granted(plan.disclosureId, url, plan.expiresAt);
      } catch {
        this.logger.warn(`disclosure re-sign failed for disclosure=${plan.disclosureId}`);
        return neutralUnavailable();
      }
    }

    // plan.kind === "render": [5] CONTROLLED DISCLOSURE — render the MASKED resume.
    // `source` is non-undefined on this path (we returned neutral above when absent).
    return this.renderAndDisclose(plan.disclosureId, scope, workerId, jobPostingId, source!, ctx, {
      fullName: openForGood,
    });
  }

  /**
   * The disclosures of the tenant `payerId` acts in (PII-free projection) — the payer route's
   * own list and the ops list alike (ADR-0053 §5.2 rule 4). In `off`, `payerId`'s own rows.
   */
  async listByPayer(
    payerId: string,
  ): Promise<{ disclosures: Awaited<ReturnType<ResumeDisclosureRepository["listByPayer"]>> }> {
    const scope = await this.tenancy.resolve(payerId);
    return { disclosures: await this.repo.listByPayer(scope.tenantKey) };
  }

  /**
   * How many résumés the tenant has downloaded for one of its OWN postings — the truthful
   * engagement count the My-jobs card shows — in the scope its CALLER already resolved: this
   * reads, it never resolves (ADR-0053 §5.2 rule 1; the posting seam,
   * `PayerPostingPlansService.getOneWithStats`, resolves once for the whole request). Tenant +
   * posting scoped; PII-free (a count only).
   */
  async countDownloadsForPostingInScope(
    jobPostingId: string,
    scope: PayerTenantScope,
  ): Promise<number> {
    return this.repo.countDisclosedForPosting(jobPostingId, scope.tenantKey);
  }

  /**
   * {@link countDownloadsForPostingInScope} for a whole page of postings: ONE grouped query in
   * the caller's scope, so `GET /payer/job-postings` neither resolves nor counts once per row
   * (ADR-0053 §5.4; the N+1 hazard of P2a's and P2c's reviews). Every id gets an entry; a posting
   * with no completed disclosure is 0. Only the scope's tenant's rows are counted, so an id the
   * tenant does not own reads 0 (no oracle).
   */
  async countDownloadsInScope(
    jobPostingIds: readonly string[],
    scope: PayerTenantScope,
  ): Promise<ReadonlyMap<string, number>> {
    const counted = await this.repo.countDisclosedForPostings(jobPostingIds, scope.tenantKey);
    return new Map(jobPostingIds.map((id) => [id, counted.get(id) ?? 0]));
  }

  /**
   * #3119 item 5 — hand the company Campus's link to the student's OWN résumé, or say it is not
   * available. Recorded as a `disclosed` row like any other (so the company's download count and
   * the disclosure list include it), with no résumé ref: the file is Campus's, never copied here.
   * The deletion freeze is re-checked under the worker lock first. The shared worker cap does not
   * apply: he applied to this company himself, and Campus re-checks his jobs consent on every
   * link. No `resume.disclosed` event: it names a BadaBhai résumé artifact, which this is not.
   * The link is never logged, evented or stored.
   */
  private async discloseCampusOwn(
    scope: PayerTenantScope,
    workerId: string,
    jobPostingId: string | null,
    campus: Exclude<CompanyResumeSource, { kind: "badabhai" }>,
  ): Promise<DisclosureOutcome> {
    if (campus.kind === "campus_not_available") {
      return {
        ok: false,
        status: "resume_not_available",
        source: "campus_own",
        retryable: campus.retryable,
      };
    }
    const tenant = scope.tenantKey;
    const disclosureId = await this.repo.withTransaction<string | null>(async (tx) => {
      await this.repo.lockWorker(tx, workerId);
      const marker = await this.repo.getWorkerDeletionMarker(tx, workerId);
      if (!marker || marker.deletionScheduledAt !== null || marker.status === "suspended") {
        return null;
      }
      const existing = await this.repo.findByPayerWorkerPosting(tx, tenant, workerId, jobPostingId);
      const row = existing
        ? await this.repo.updateStatus(tx, existing.id, { status: "granted", denyReason: null })
        : await this.repo.insertRow(tx, {
            payerId: tenant,
            workerId,
            jobPostingId,
            status: "granted",
          });
      return row.id;
    });
    if (disclosureId === null) return neutralUnavailable();

    const now = new Date();
    const expiresAt = new Date(now.getTime() + campus.link.expiresInSeconds * 1000);
    await this.repo.markDisclosed(disclosureId, { resumeRef: null, disclosedAt: now, expiresAt });
    return {
      ...this.granted(disclosureId, campus.link.url, expiresAt),
      source: "campus_own",
      content_type: campus.link.contentType,
    };
  }

  // ---------------------------------------------------------------------------
  // [5] the controlled-disclosure step — the ONLY PII (real name) touch (F-5/B-G)
  // ---------------------------------------------------------------------------
  private async renderAndDisclose(
    disclosureId: string,
    scope: PayerTenantScope,
    workerId: string,
    jobPostingId: string | null,
    source: NonNullable<Awaited<ReturnType<ResumeDisclosureRepository["findResumeSource"]>>>,
    ctx: RequestContext,
    // #2747 (ADR-0064 §3.3, brief 4B.6) — what a credit opens includes the FULL name: with
    // `contact_rules` on for the company the copy prints it instead of the initials. Still read
    // once here, never logged, evented or persisted beyond the rendered file.
    opts: { readonly fullName: boolean } = { fullName: false },
  ): Promise<DisclosureOutcome> {
    // The real name is read ONCE here to derive the MASK, then discarded. It is NEVER
    // bound into the document, logged, evented, or persisted (F-5 / B-G). Decrypt
    // failure → render name-less (degrade), NOT a thrown error that could embed PII.
    //
    // ADR-0045 — AND THE BRIEF'S NAME RE-CHECK IS BOUND HERE, off the SAME single decrypt. The
    // general road prints the worker's own line on this copy, and the one thing this copy hides
    // is his name: a line that carries his CURRENT name (it may have changed since he wrote the
    // line) must fall back to the fixed line. The check is captured as a predicate so the real name
    // never leaves this block as a value — not into the context (the leak guard scans it), not into
    // the mapper (which holds initials only). A name that could not be decrypted fails every brief
    // (fail closed); a worker with no stored name has no name to find.
    let maskedName: string | null = null;
    let briefIsUsable: (storedBrief: unknown) => boolean = (stored) => ownBriefUsable(stored, null);
    const worker = await this.workers.findById(workerId);
    if (worker?.fullName) {
      try {
        const realName = this.pii.decrypt(worker.fullName);
        maskedName = opts.fullName ? realName.trim() || null : maskInitials(realName);
        briefIsUsable = (stored) => ownBriefUsable(stored, realName);
      } catch {
        briefIsUsable = () => false;
        this.logger.warn(
          `could not decrypt full_name for worker ${workerId}; masked-nameless render`,
        );
      }
    }

    // THE NUMBER CROSSES TO THE PAYER — owner ruling 2026-09-18 REVERSING the
    // 2026-08-28 withholding. A sheet handed over at a factory gate is useless without a
    // number, and the payer copy is only ever produced post-unlock (consent + cap +
    // deletion gates above), so the number reaches exactly the payer who unlocked this
    // worker and nobody else. Decrypted server-side on the same degrade as the name:
    // a rotated or tampered token costs the phone line, never the disclosure. Never
    // logged, evented, or persisted — the B-D/B-E rule is unchanged (the number rides
    // the RENDER INPUT to the PDF, which is the artifact the payer unlocked, not the
    // spine). Name, photo, salary, WhatsApp and licence gating are identical.
    let phone: string | null = null;
    if (worker?.phoneE164) {
      try {
        phone = this.pii.decrypt(worker.phoneE164);
      } catch {
        this.logger.warn(`could not decrypt phone for worker ${workerId}; rendering without it`);
      }
    }

    // THE TRADE CAPABILITY BLOCK CROSSES TO THE PAYER, and that is the intended reading of the
    // audience rule rather than an oversight. What a worker can do on a machine — his machines,
    // controllers, materials, setting operations, the tolerance he holds — is trade information
    // and the single most decisive thing on the sheet for a hiring supervisor. It is neither
    // identity nor negotiating position, so it sits with `shift` and `nightShiftReady` rather
    // than with the three things this surface withholds: the real name, the photo, the salary.
    // Withholding it would leave the payer a masked sheet with an empty capability section,
    // which is the disclosure they paid to unlock.
    //
    // Degrades to absence, never to a failed disclosure — same contract as the render worker.
    let tradeSheet: TradeSheetContext | null = null;
    try {
      tradeSheet = await this.attributes.loadTradeSheet(workerId);
    } catch {
      this.logger.warn(`could not load trade attributes for worker ${workerId}; rendering without`);
    }

    // ZONE 4 CROSSES TO THE PAYER ON THE SAME REASONING AS THE CAPABILITY BLOCK. An employer,
    // a city and a date range are the work history — scan studies put employer and dates in the
    // top six elements — and this is the disclosure they paid to unlock. The three things this
    // surface withholds stay exactly three: the real name, the photo, the expected salary.
    //
    // SEPARATE try/catch, and separate from the attributes load above: either source failing
    // must cost only its own section, never the whole disclosure.
    let employments: WorkerEmploymentRecord[] = [];
    // AND WHETHER WE ACTUALLY LOOKED. Since the 2026-09-08 ruling an empty history is also what
    // tells the tenure segment to print "Fresher", so this degrade's `[]` has to stay
    // distinguishable from a worker who genuinely filed nothing. See
    // `TradeSheetContext.employmentsUnavailable`.
    let employmentsUnavailable = false;
    try {
      employments = await this.employments.loadForResume(workerId);
    } catch {
      employmentsUnavailable = true;
      this.logger.warn(`could not load work history for worker ${workerId}; rendering without`);
    }
    if (employments.length > 0) {
      tradeSheet = {
        packId: null,
        attributes: {},
        ...tradeSheet,
        employments,
        asOf: new Date(),
      };
    }

    // ZONE 5's CREDENTIALS (migration 0098). SEPARATE try/catch, and separate from the two loads
    // above, on the same rule: either source failing must cost only its own section.
    //
    // A SEPARATE `if` RATHER THAN A THIRD BRANCH OF THE ONE ABOVE, because a worker can hold a
    // certificate and no work history at all — a fresher, which is exactly the case the CAD
    // draughtsman reference sheet is built from. Folding this into `employments.length > 0` would
    // print their certificate only if they had a job to go with it.
    let qualification: ReturnType<typeof qualificationFactsFrom>;
    try {
      qualification = qualificationFactsFrom(await this.qualifications.loadForResume(workerId));
    } catch {
      this.logger.warn(`could not load credentials for worker ${workerId}; rendering without`);
    }
    if (qualification !== undefined) {
      tradeSheet = { packId: null, attributes: {}, ...tradeSheet, qualification };
    }

    // Layer A (f)/(i) — the declared secondary occupations, as taxonomy labels. OWN try/catch,
    // like the two loads above: a failure costs the "Also works as" row and nothing else.
    let occupations: string[] = [];
    try {
      occupations = (await this.occupations.loadForWorker(workerId)).map(labelForTaxonomyId);
    } catch {
      this.logger.warn(
        `could not load secondary occupations for worker ${workerId}; rendering without them`,
      );
    }

    // THE MASTHEAD's LOCATION LINE (owner ruling 2026-09-08) — off the worker row already loaded
    // above for the masked name, so it costs no extra query.
    //
    // IT CROSSES TO THE PAYER, on the same reasoning as the capability block and Zone 4. A city
    // is a 20-point matching input and explicitly NOT PII (owner ruling 2026-07-31), the Verdict
    // Line has printed one on this copy since the sheet shipped, and the columns are documented
    // as never holding an address. The three things this surface withholds stay exactly three:
    // the real name, the photo, the expected salary.
    //
    // UNCONDITIONAL, UNLIKE THE TWO MERGES ABOVE, and that is the point of writing it as its own
    // statement: a worker with no employments and no credentials would otherwise still be holding
    // whatever `loadTradeSheet` returned — including `null` when it threw — and would lose a fact
    // that has nothing to do with either load. A context carrying `packId: null` and no
    // attributes is the documented no-op the render worker already passes on that path.
    tradeSheet = {
      packId: null,
      attributes: {},
      ...tradeSheet,
      currentCity: worker?.currentCity ?? null,
      currentState: worker?.currentState ?? null,
      occupations,
      // 2026-09-18 reversal: the decrypted number, or null when undecryptable/absent
      // (degrades to the same missing line as a worker with no number on file).
      phone,
      // ADR-0042 D9 / Layer A (g) — THE VERIFICATION TIER CROSSES TO THE PAYER, deliberately.
      // It is a trust signal about the worker's record — the entire point of the badge — and it is
      // not one of the three things this surface withholds (real name, photo, expected salary).
      // Off the row already loaded above for the mask, so it costs no extra query.
      trustBadge: verificationBadgeFor(worker?.verificationState),
      // Unconditional for the same reason, and load-bearing for a different one: the merge above
      // only runs when `employments.length > 0`, which is never true on the path where this flag
      // matters. Without this line a failed history read would reach the mapper as a trustworthy
      // empty array.
      employmentsUnavailable,
      // THE KILL SWITCH, ALSO UNCONDITIONAL — and moved here for exactly the reason the line
      // above gives. It used to be set only inside `employments.length > 0`, so a FRESHER got
      // `undefined`, which fails closed correctly but meant the employer's copy of his sheet
      // printed the raw Hinglish training description while the worker's own copy printed the
      // English. Same worker, same stored rewrite, two different pages. Zone 4 now has a rewrite
      // on BOTH its branches (#1350, and the 2026-09-09 owner report for the fresher block), so
      // the switch that governs it belongs on both too.
      //
      // NOTHING IS POLISHED ON THIS PATH, deliberately: this surface reads what the render
      // already stored and never calls a model, so opening a disclosure cannot make the platform
      // spend. A worker whose sheet has not been re-rendered since shows his own words, which is
      // what this surface showed before either ruling.
      polishEnabled: this.config.WORK_HISTORY_POLISH_ENABLED,
    };

    // THE TEMPLATE THIS COPY DRAWS WITH — the same upgrade as the render worker: a general-sheet
    // row renders as the trade sheet once the worker's elected pack is a predefined role, so the
    // payer never gets a mismatch. RESOLVED ONCE, read by the road gate below and by the mapper.
    const templateId = renderTemplateId(source.templateId, tradeSheet.packId);

    // ADR-0045 Phase 5 — THE GENERAL ROAD, on the render worker's degrade (a failure is today's
    // sheet, never a failed disclosure) and only for a `bb_general` copy. MERGED BEFORE THE
    // LEAK GUARD BELOW, so the guard scans exactly what the mapper will read.
    let road: GeneralRoadMarker | null = null;
    if (templateId === "bb_general") {
      try {
        road = (await this.generalRoads?.forResume({ id: source.resumeId, workerId })) ?? null;
      } catch {
        this.logger.warn(
          `could not read the general-road provenance for disclosure=${disclosureId}; rendering without`,
        );
      }
    }
    if (road !== null) {
      tradeSheet = {
        ...tradeSheet,
        // The re-check bound at the decrypt above, over the stored row the mapper will read.
        generalRoad: { ownBriefUsable: briefIsUsable(tradeSheet.attributes.profile_brief) },
        // A CLOCK ON EVERY ROAD COPY, not only when employments exist (the merge above): the
        // road's "Available from" row is dated against it, and a fresher's copy must not print a
        // different row from his own copy for want of one. The merge's own clock wins when set.
        asOf: tradeSheet.asOf ?? new Date(),
      };
    }

    // #3086 (option B) — THE TRADE SECTION'S OWN ANSWERS, on the render worker's degrade:
    // a failed scoping read renders the shared bag, never a failed disclosure. Placed AFTER
    // the road gate so the brief-usability re-check above still reads the shared bag, and
    // BEFORE the last-line guard so the guard scans exactly what the mapper will print. The
    // reader overlays only settled typed columns — never an "other" text — so the guard's
    // fail-closed contract is unchanged (its docblock names the precise read).
    if (tradeSheet?.packId) {
      try {
        const scoped =
          (await this.sectionBags?.forWorker(workerId, tradeSheet.packId, tradeSheet.attributes)) ??
          tradeSheet.attributes;
        tradeSheet = { ...tradeSheet, attributes: scoped };
      } catch {
        this.logger.warn(
          `could not scope the trade section to its own answers for worker ${workerId}; rendering without`,
        );
      }
    }

    // LAST-LINE GUARD (mandatory fix, "typed custom answer, everywhere" ruling): an unreviewed
    // "other" answer must never reach this payer-facing render. The primary defence is that
    // nothing above reads `worker_pack_answer`'s UNREVIEWED columns: the tier reader takes a
    // single settled number, and the #3086 section scoping above takes only settled typed
    // columns (`answer_text` / `answer_number` / `answer_bool` / `answer_option_keys`) —
    // never `answer_other_text` — so an unreviewed answer has no route onto this render;
    // a second, structural check sits here anyway. FAIL CLOSED, whole disclosure, never partial.
    // #2409 — and the REVIEWED typed answers, which are plain strings and worker-facing only.
    if (containsOtherAnswerMarker(tradeSheet) || carriesReviewedOtherAnswers(tradeSheet)) {
      this.logger.error(
        `an unreviewed 'other' answer reached the payer-facing render for disclosure=` +
          `${disclosureId}; refusing the disclosure`,
      );
      return neutralUnavailable();
    }

    // TIERED PROFILING — scope the employer's copy to the worker's tier, on the render worker's
    // degrade: a failed tier read renders today's sheet, never a failed disclosure. No footer on
    // this copy, so there is no tier label to add.
    let tierScope: ResumeTierScope | null = null;
    try {
      tierScope = (await this.tierScopes?.forWorker(workerId, tradeSheet.packId)) ?? null;
    } catch {
      this.logger.warn(
        `could not load the profiling tier for worker ${workerId}; rendering without`,
      );
    }

    // ADR-0032: photoDataUri is STRUCTURALLY null here — the worker's photo is for
    // their OWN resume only and must NEVER appear on the payer-facing disclosure
    // (the faceless invariant). Changing this null is a §2/product-level decision.
    const renderInput = buildResumeRenderInput(
      source.sourceProfileSnapshot,
      maskedName,
      // Same upgrade as the render worker — resolved once above, the value the road gate read.
      templateId,
      null,
      // #947 — the worker's night-shift toggle, off the row already loaded above for the mask.
      //
      // DELIBERATELY *NOT* WITHHELD FROM THE PAYER, unlike the three things around it. The real
      // name, the photo and the expected salary are identity and negotiating position; night
      // shift readiness is a WORK PREFERENCE, and `fromResumeProfile` already settled the same
      // question the same way for the model-extracted `shift` — a shift preference is
      // legitimate matching information an employer should see, and hiding it would cost the
      // worker a real signal. This is the better-sourced version of that signal: the worker's
      // own answer rather than the model's reading of one.
      //
      // It is also safe in the one direction that matters. It prints only when the worker
      // deliberately ticked it, so the only thing that can ever cross to a payer is a positive
      // claim its author actually made (see `humanizeAvailability`).
      worker?.resumeNightShiftReady ?? false,
      // The payer-facing audience. Alongside the masked name and the structurally-null photo
      // above, this is what keeps `expected_salary` off the disclosure — the worker's asking
      // price is theirs to reveal in a conversation, not ours to print before one.
      "employer",
      applyTierScope(tradeSheet, tierScope),
    );

    let pdf: Buffer | null;
    try {
      pdf = await this.renderer.renderPdf(renderInput);
    } catch {
      pdf = null; // never surface the error (could embed input); fail closed below
    }
    if (!pdf) {
      // Render disabled / WeasyPrint missing / failed → disclose nothing this run. The
      // granted row stays 'granted' for a retry; no event (nothing was disclosed).
      this.logger.warn(
        `masked resume not rendered for disclosure=${disclosureId}; returning neutral`,
      );
      return neutralUnavailable();
    }

    // Employer artifact lives at a DISCLOSURE-scoped key — NEVER the worker's own PDF
    // key (which holds the real name). PRIVATE bucket + short-TTL signed URL only.
    const objectKey = this.objectKey(workerId, disclosureId);
    let url: string;
    try {
      await this.storage.uploadPdf(objectKey, pdf);
      url = await this.storage.createSignedUrl(
        objectKey,
        this.config.RESUME_SIGNED_URL_TTL_SECONDS,
      );
    } catch {
      this.logger.warn(`upload/sign failed for disclosure=${disclosureId}; returning neutral`);
      return neutralUnavailable();
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.RESUME_SIGNED_URL_TTL_SECONDS * 1000);
    await this.repo.markDisclosed(disclosureId, {
      resumeRef: source.resumeId,
      disclosedAt: now,
      expiresAt,
    });

    // emit resume.disclosed — the FACT only (B-E). NEVER the bytes/name/url.
    // ADR-0053 §7: `payer_id` is the tenant (the row's owner); the envelope actor is the login.
    const payload: PayloadInputOf<"resume.disclosed"> = {
      disclosure_id: disclosureId,
      payer_id: scope.tenantKey,
      worker_id: workerId,
      job_posting_id: jobPostingId,
      resume_ref: source.resumeId,
    };
    try {
      await this.events.emit({
        event_name: "resume.disclosed",
        actor: { actor_type: "payer", actor_id: scope.actorPayerId },
        subject: { subject_type: "worker", subject_id: workerId },
        payload,
        idempotencyKey: `resume.disclosed:${disclosureId}`,
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
      });
    } catch (err) {
      // The disclosure committed; an emit failure must not leak or roll it back. Log
      // class only (no PII — the payload is ids, but keep the discipline).
      this.logger.error(
        `resume.disclosed emit failed: ${err instanceof Error ? err.name : "unknown"}`,
      );
    }

    return this.granted(disclosureId, url, expiresAt);
  }

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------

  /** SHARED per-worker ceiling: unlock reveals + resume disclosures, in one budget. */
  private async isOverSharedCap(tx: Tx, workerId: string): Promise<boolean> {
    const now = Date.now();
    const dayAgo = new Date(now - 24 * 60 * 60 * 1000);
    const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);

    const daily = await this.repo.countDisclosuresToPayersSince(tx, workerId, dayAgo);
    if (daily >= this.config.UNLOCK_MAX_REVEALS_PER_WORKER_PER_DAY) return true;

    const payers = await this.repo.countDistinctPayersSince(tx, workerId, weekAgo);
    if (payers >= this.config.UNLOCK_MAX_PAYERS_PER_WORKER_PER_WEEK) return true;

    return false;
  }

  private async recordDeny(
    tx: Tx,
    tenant: TenantKey,
    workerId: string,
    jobPostingId: string | null,
    reason: DisclosureDenyReason,
  ): Promise<void> {
    const existing = await this.repo.findByPayerWorkerPosting(tx, tenant, workerId, jobPostingId);
    if (existing) {
      await this.repo.updateStatus(tx, existing.id, { status: "denied", denyReason: reason });
    } else {
      await this.repo.insertRow(tx, {
        payerId: tenant,
        workerId,
        jobPostingId,
        status: "denied",
        denyReason: reason,
      });
    }
  }

  /**
   * Disclosure-scoped object key — opaque ids only; NEVER the worker's own PDF key
   * (`resumes/...`, which holds the real name). Keyed by the STABLE disclosure id (not
   * the resume version) so a fresh render (after expiry, possibly a newer snapshot) and
   * an in-window re-sign always target the SAME object — no version drift (Low-1).
   */
  private objectKey(workerId: string, disclosureId: string): string {
    return `disclosures/${workerId}/${disclosureId}/resume.pdf`;
  }

  private granted(disclosureId: string, url: string, expiresAt: Date): DisclosureGrantedResponse {
    return {
      ok: true,
      disclosure_id: disclosureId,
      status: "disclosed",
      resume_url: url,
      expires_at: expiresAt.toISOString(),
    };
  }

  /**
   * The disclosure's stored posting context: the input when it names a `job_postings` row, else
   * null (an agency `jobs` id, or any unknown id). A lookup error propagates — it is never folded
   * into null, so a DB outage cannot silently strip a real posting context.
   *
   * That is the `"normalise"` policy (the ops route). #1899 `"payer_owned"` (the payer-session
   * route): the reference must be a posting or `jobs` row the SESSION payer's TENANT owns — an
   * owned posting is kept, an owned agency `jobs` id is stored as null exactly as above, and
   * unknown and foreign are the same refusal (no id oracle). See {@link JobRefPolicy}.
   */
  private async resolvePostingContext(
    jobPostingId: string | null,
    tenant: TenantKey,
    policy: JobRefPolicy,
  ): Promise<PostingContextResolution> {
    if (jobPostingId === null) return { ok: true, jobPostingId: null };
    if (policy === "normalise") {
      const exists = await this.repo.jobPostingExists(jobPostingId);
      return { ok: true, jobPostingId: exists ? jobPostingId : null };
    }
    const owned = await this.repo.findOwnedJobRef(jobPostingId, tenant);
    if (owned === null) return { ok: false };
    return { ok: true, jobPostingId: owned.kind === "posting" ? owned.id : null };
  }

  /**
   * Whether the tenant may be handed this worker's résumé (#2752 item 9): the institute rule
   * for an actively linked student, his own `employer_sharing` consent for everyone else. The
   * same split as `UnlockService`; both fail closed.
   */

  /**
   * Whether this company may open him (#2752: an actively linked institute student by the institute
   * rule, every other worker by his latest unrevoked `employer_sharing` consent, B-A), and from the
   * same reads #2747's second question (ADR-0064 §3.8): do the
   * brief's rules (full name, open for good) apply to him? An actively linked RVM student: the
   * institute rule answers both. Any other worker: his latest `employer_sharing` consent, and for
   * `brief` that consent given on a notice that describes those rules (`onBriefNotice`). Fail closed.
   */
  private async contactAccess(
    workerId: string,
    tenant: TenantKey,
    ctx: RequestContext,
  ): Promise<{ openable: boolean; brief: boolean }> {
    const institute = await this.instituteGate.decide(workerId, { tenant }, ctx);
    if (institute !== "not_linked") {
      const open = institute === "open";
      return { openable: open, brief: open };
    }
    try {
      const latest = await this.consents.findLatestByWorker(workerId);
      const openable =
        latest !== undefined &&
        latest.revokedAt === null &&
        ((latest.purposes ?? []) as string[]).includes(EMPLOYER_SHARING);
      return { openable, brief: openable && onBriefNotice(latest) };
    } catch {
      return { openable: false, brief: false };
    }
  }

  private async workerExists(workerId: string): Promise<boolean> {
    try {
      return (await this.workers.findById(workerId)) !== undefined;
    } catch {
      return false;
    }
  }

  /**
   * ADR-0031 payer-surface freeze (ruling (b)), extended by #2562: true when the worker has a
   * PENDING scheduled deletion OR is SUSPENDED. Both stop the resume from being disclosable;
   * unsuspend reverses the second, exactly as a cancelled deletion reverses the first. Fail
   * closed: a read error counts as frozen (disclose nothing).
   */
  private async isPayerSurfaceFrozen(workerId: string): Promise<boolean> {
    try {
      const worker = await this.workers.findById(workerId);
      // A MISSING row is not "frozen" here - the normal path answers it with the same neutral
      // body (no oracle), so this helper stays about the two DURABLE states only.
      if (worker === undefined) return false;
      return worker.deletionScheduledAt !== null || worker.status === "suspended";
    } catch {
      return true; // fail closed on a read error
    }
  }
}
