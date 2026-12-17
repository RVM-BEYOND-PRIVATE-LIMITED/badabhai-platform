import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq } from "drizzle-orm";
import {
  type Database,
  jobPostings,
  type JobPosting,
  type JobPostingAudience,
  type JobEmploymentType,
  type JobInterviewMode,
  type JobPostedBy,
  type JobNeededBy,
  type JobPayType,
  type JobShift,
  type NewJobPosting,
} from "@badabhai/db";
import type {
  JobPostingStatus,
  JobPostingVerificationStatus,
  TradeFormKindName,
} from "@badabhai/types";
import { DATABASE } from "../database/database.module";
import type { TenantKey } from "../payers/payer-tenant-scope";

/**
 * API response shape for a job posting — snake_case keys, matching the
 * workers API convention (workers.repository.ts WorkerListItem).
 * Free-text fields (org_label, role_title, location_label, description)
 * are included as-is; they are sanitized at write time (ADR-0024 guard).
 */
interface JobPostingApi {
  id: string;
  created_by: string;
  payer_id: string | null;
  org_label: string;
  role_title: string;
  location_label: string | null;
  description: string | null;
  vacancy_band: JobPosting["vacancyBand"];
  status: JobPostingStatus;
  // Ops trust review + the derived worker-visible flag. `verified` is a convenience
  // boolean (status === 'verified') so the payer/worker card never reads the raw enum.
  verification_status: JobPostingVerificationStatus;
  verified: boolean;
  skill_phrases: string[];
  skill_ids: string[];
  /**
   * The posting's CANONICAL job domain (`jd_*`, migration 0076), or null.
   *
   * READ-ONLY on this projection and never accepted from a client: no write path in this
   * module sets it (it is absent from `JobPostingUpdate` on purpose), so it is null for
   * every posting the API has ever created. Surfaced because the skill canonicalizer
   * needs it — a posting with a domain canonicalizes against `job_domain_skill` instead
   * of the hardcoded legacy anchor.
   */
  job_domain_id: string | null;
  // ── Matching V1 (ADR-0036) — the matchable + worker-visible fields ──────────
  // `match_skill_ids` is what the company asked for; `reach_skill_ids` is the RESOLVED
  // net (posted ∪ curated related ⊖ honoured unticks). Both are returned so the payer
  // portal can show what the posting actually reaches, and neither is ever ACCEPTED
  // from a client on a write.
  match_skill_ids: string[];
  reach_skill_ids: string[];
  /**
   * The related skills the poster asked to DROP (#1645). Returned so the payer portal can
   * prefill an edit with the choice that was actually stored — the RESOLVED effect of
   * those unticks is `reach_skill_ids` above, which the server owns.
   */
  unticked_related_ids: string[];
  city: string | null;
  /**
   * The worker-visible card content (#1646). Every one of these was write-only or
   * unwritable before this batch: the columns existed (0054/0116), the feed projected
   * them, and NO route could set them — so they were real only for seeded rows. They are
   * returned here so the payer app can prefill an edit instead of starting blank and
   * overwriting what is stored.
   */
  area: string | null;
  min_experience_years: number | null;
  max_experience_years: number | null;
  benefits: string[] | null;
  requirements: string[] | null;
  pay_min: number | null;
  pay_max: number | null;
  /** What the band MEANS (#1648). NULL = the poster did not state it. Never inferred. */
  pay_type: JobPayType | null;
  // TYPED AS THE REAL ENUMS, not `string` (#1652). The column already carries
  // `$type<JobShift>()`/`$type<JobNeededBy>()`; widening them to `string` on the way out
  // meant the clear path could hand a plain string back into a patch that wants the enum,
  // and tsc could not tell. The projection now says what the column says.
  shift: JobShift | null;
  needed_by: JobNeededBy | null;
  /**
   * The ROLE the payer picked (migration 0131) — a declared kind, or NULL for "no
   * role picked" (every chat-published and pre-0131 posting). Returned on THIS payer/ops
   * projection only, so the portal can prefill its picker and draw its card preview. DISPLAY /
   * CLASSIFICATION ONLY: never a match or rank input. Worker reads carry it only as the card's
   * illustration key (ADR-0024 addendum 2026-10-05).
   */
  role_kind: TradeFormKindName | null;
  /**
   * Migration 0141 — the trade-specific posting form.
   *
   * `trade_level` is ONE display-only ladder rung (never a match input). `trade_answers` is
   * the poster's selected chips keyed by the role pack's question_key. Returned so the payer
   * edit form can prefill the exact answer set and the employer list can read facets.
   * NULL means "not stated", never an empty object.
   */
  trade_level: string | null;
  trade_answers: Record<string, string[]> | null;
  published_at: Date | null;
  /** Boost window end. Null = not boosted. A time, so a boost expires with no sweep. */
  boosted_until: Date | null;
  created_at: Date;
  updated_at: Date;
  closed_at: Date | null;
  /**
   * ADR-0050 — `'agency_job'` on a system-owned agency TWIN, NULL on every native and
   * D4-converted posting. Read by the ops write fences (`assertNotAgencyTwin`): a twin is
   * written by its sync alone. A payer never reads a twin (its `payer_id` is NULL), so on the
   * payer routes this is always null.
   */
  sync_source: string | null;
  /**
   * #2566 — BadaBhai hid this posting from every worker surface. STATUS IS UNCHANGED, so
   * the company still sees the row in its own list and can read why it was taken down.
   * `hidden_by` (the admin) and the free-text note stay on the ADMIN projection only.
   */
  hidden: boolean;
  hidden_at: Date | null;
  hidden_reason_code: string | null;
  /**
   * #2746 — who sees the posting, and the RVM targeting (`[]` = every branch / course). READ-ONLY
   * on this projection for every surface but the company's own PATCH/POST (`PostingAudienceService`
   * decides those). The ops and admin surfaces read them and can never write them: their edit
   * schemas carry no audience field and `JobPostingUpdate` has no audience column. The company's
   * own reads project them through `PostingAudienceService.payerViews` (shown while the switch is
   * on for the company, or whenever the stored audience is not the default).
   */
  audience: JobPostingAudience;
  rvm_branch_ids: number[];
  rvm_course_ids: string[];
  /**
   * ADR-0071 (migration 0201) — the one job design. `employment_type` is the company's or an
   * admin's; the interview fields are admin-only (`AdminUpdateJobPostingSchema`); `posted_by` /
   * `posted_by_staff_id` are written at create time only. `interview_address` is the venue's
   * free text — this payer/ops/admin projection carries it, the worker feed does not (phase 4).
   */
  employment_type: JobEmploymentType | null;
  interview_mode: JobInterviewMode | null;
  interview_address: string | null;
  interview_at: Date | null;
  posted_by: JobPostedBy;
  posted_by_staff_id: string | null;
}

/** Map a Drizzle camelCase row to the snake_case API shape. */
function toJobPostingApi(row: JobPosting): JobPostingApi {
  return {
    id: row.id,
    created_by: row.createdBy,
    payer_id: row.payerId,
    org_label: row.orgLabel,
    role_title: row.roleTitle,
    location_label: row.locationLabel,
    description: row.description,
    vacancy_band: row.vacancyBand,
    status: row.status,
    verification_status: row.verificationStatus,
    verified: row.verificationStatus === "verified",
    skill_phrases: row.skillPhrases,
    skill_ids: row.skillIds,
    job_domain_id: row.jobDomainId,
    match_skill_ids: Array.isArray(row.matchSkillIds) ? row.matchSkillIds : [],
    reach_skill_ids: Array.isArray(row.reachSkillIds) ? row.reachSkillIds : [],
    unticked_related_ids: Array.isArray(row.untickedRelatedIds) ? row.untickedRelatedIds : [],
    city: row.city,
    area: row.area,
    min_experience_years: row.minExperienceYears,
    max_experience_years: row.maxExperienceYears,
    // jsonb with NO default (unlike the skill arrays) — NULL is honest absence and is
    // preserved as NULL rather than flattened to [], so "no benefits stated" and "an
    // empty benefits list" stay distinguishable to the client.
    benefits: row.benefits,
    requirements: row.requirements,
    pay_min: row.payMin,
    pay_max: row.payMax,
    pay_type: row.payType,
    shift: row.shift,
    needed_by: row.neededBy,
    role_kind: row.roleKind,
    trade_level: row.tradeLevel,
    trade_answers: row.tradeAnswers,
    published_at: row.publishedAt,
    boosted_until: row.boostedUntil,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    closed_at: row.closedAt,
    sync_source: row.syncSource,
    hidden: row.hiddenAt !== null,
    hidden_at: row.hiddenAt,
    hidden_reason_code: row.hiddenReasonCode,
    audience: row.audience,
    rvm_branch_ids: Array.isArray(row.rvmBranchIds) ? row.rvmBranchIds : [],
    rvm_course_ids: Array.isArray(row.rvmCourseIds) ? row.rvmCourseIds : [],
    employment_type: row.employmentType,
    interview_mode: row.interviewMode,
    interview_address: row.interviewAddress,
    interview_at: row.interviewAt,
    posted_by: row.postedBy,
    posted_by_staff_id: row.postedByStaffId,
  };
}

/** Fields a PATCH may set on a job_postings row (column-shaped, snake-internal). */
export type JobPostingUpdate = Partial<
  Pick<
    NewJobPosting,
    | "orgLabel"
    | "roleTitle"
    | "locationLabel"
    | "description"
    | "vacancyBand"
    | "status"
    // Ops-only trust review — set solely by the verify/reject action (never in a
    // payer PATCH; the payer UpdateJobPostingSchema has no such field).
    | "verificationStatus"
    // ADR-0030 / TAX-6: the posting's skill phrases + their canonicalized closed-set ids.
    | "skillPhrases"
    | "skillIds"
    // ── Matching V1 (ADR-0036, migration 0054) ────────────────────────────────
    // The worker-visible display fields the SERVED entity gained. `matchSkillIds` /
    // `reachSkillIds` / `publishedAt` are DELIBERATELY ABSENT from this patch type:
    // they are written only by `PublishReachService`, which resolves the reach set
    // server-side. Letting a generic PATCH set them would be the exact hole Policy 10
    // closes — a client could hand-build a reach set and widen past the curated
    // relations without ever going through `resolveReachSet`.
    | "city"
    | "payMin"
    | "payMax"
    | "shift"
    | "neededBy"
    // ── #1645 / #1646 / #1648 ─────────────────────────────────────────────────
    // `untickedRelatedIds` IS patchable here and `matchSkillIds`/`reachSkillIds` still
    // are not, which is the distinction that matters: the unticks are the poster's raw
    // REQUEST (safe to store verbatim — `resolveReachSet` decides which of them are
    // honoured), while the two skill sets are the RESOLVED result that only
    // `PublishReachService` may write. Letting a generic PATCH set those would be the
    // exact hole Policy 10 closes.
    | "untickedRelatedIds"
    | "area"
    | "minExperienceYears"
    | "maxExperienceYears"
    | "benefits"
    | "requirements"
    | "payType"
    // Migration 0131 — the display role. Patchable like any card field; it never feeds
    // `PublishReachService`, so it is not a Policy 10 concern.
    | "roleKind"
    // Migration 0141 — the trade-specific form. Also display/filter data: the derived
    // `matchSkillIds` is what reaches `PublishReachService`, never these fields directly.
    | "tradeLevel"
    | "tradeAnswers"
    // Migration 0201 (ADR-0071). `employmentType` is a card field any edit may set. The three
    // interview columns are ADMIN-ONLY: only `AdminUpdateJobPostingSchema` carries them, so only
    // the admin edit can put them in this patch. `postedBy` / `postedByStaffId` are absent on
    // purpose: who created a job never changes after create.
    | "employmentType"
    | "interviewMode"
    | "interviewAddress"
    | "interviewAt"
  >
> & {
  updatedAt: Date;
  /**
   * #3276 — NULL only: a city edit clears the state (state and city move together). No PATCH
   * body carries a state, so no edit can set one; the type makes that a compile error.
   */
  state?: null;
};

/**
 * #2746 — the audience columns. Written ONLY by the company's own create/PATCH, through
 * `PostingAudienceService` and {@link JobPostingsRepository.updateOwned}; deliberately NOT part of
 * {@link JobPostingUpdate}, which the ops and admin edits build, so neither can express one.
 */
export type PostingAudienceColumns = Pick<
  NewJobPosting,
  "audience" | "rvmBranchIds" | "rvmCourseIds"
>;

/**
 * A posting insert (ADR-0053 §5.2 rule 3, hand-converted: the Drizzle `NewJobPosting` types
 * `payer_id` as a plain string, which the T5 scan cannot see). The OWNER is the resolved tenant
 * key on a payer create, or NULL on an ops create (and a twin, which only its sync writes);
 * never a raw id. `created_by` stays the acting login (or the ops actor).
 */
export type NewTenantJobPosting = Omit<NewJobPosting, "payerId"> & { payerId: TenantKey | null };

export { toJobPostingApi, type JobPostingApi };

@Injectable()
export class JobPostingsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * Run `work` inside ONE Drizzle transaction (#1928). The service commits a posting row and
   * its `job_posting.created` event through it, so a failed emit rolls the row back. The `tx`
   * handed to `work` is the `Database`-shaped executor `create` and `EventsService.emit({ tx })`
   * accept.
   */
  withTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
    return this.db.transaction(work as (tx: unknown) => Promise<T>);
  }

  /**
   * Insert one posting. `executor` is the caller's transaction when the row must commit with
   * something else (its created event, #1928); it defaults to the injected db.
   */
  async create(input: NewTenantJobPosting, executor: Database = this.db): Promise<JobPostingApi> {
    const inserted = await executor.insert(jobPostings).values(input).returning();
    const row = inserted[0];
    if (!row) throw new Error("Failed to create job posting");
    return toJobPostingApi(row);
  }

  async findById(id: string): Promise<JobPostingApi | undefined> {
    const rows = await this.db.select().from(jobPostings).where(eq(jobPostings.id, id)).limit(1);
    return rows[0] ? toJobPostingApi(rows[0]) : undefined;
  }

  /** List postings newest first, optionally filtered by status. */
  async list(status?: JobPostingStatus, limit = 100): Promise<JobPostingApi[]> {
    const where = status ? eq(jobPostings.status, status) : undefined;
    const rows = await this.db
      .select()
      .from(jobPostings)
      .where(where)
      .orderBy(desc(jobPostings.createdAt))
      .limit(limit);
    return rows.map(toJobPostingApi);
  }

  /**
   * Apply a field/status update; returns the updated row, or undefined if gone.
   *
   * Intentionally guarded on `id` only (last-writer-wins): for a single-operator
   * internal register, concurrent edits are acceptable. Only the terminal
   * `closed` transition is status-guarded (see `close`) — that is the one
   * invariant we must not lose to a race. The service's pre-read `closed` check
   * is best-effort, not a lock.
   */
  async update(
    id: string,
    patch: JobPostingUpdate,
    executor: Database = this.db,
  ): Promise<JobPostingApi | undefined> {
    const rows = await executor
      .update(jobPostings)
      .set(patch)
      .where(eq(jobPostings.id, id))
      .returning();
    return rows[0] ? toJobPostingApi(rows[0]) : undefined;
  }

  /**
   * Transition a posting to `closed`, setting closed_at/updated_at. Guarded on the
   * current status so an already-closed row (a redelivered/concurrent close) is a
   * no-op at the DB and returns undefined — the service maps that to a 409.
   */
  async close(
    id: string,
    previousStatus: "draft" | "open",
    closedAt: Date,
  ): Promise<JobPostingApi | undefined> {
    const rows = await this.db
      .update(jobPostings)
      .set({ status: "closed", closedAt, updatedAt: closedAt })
      .where(and(eq(jobPostings.id, id), eq(jobPostings.status, previousStatus)))
      .returning();
    return rows[0] ? toJobPostingApi(rows[0]) : undefined;
  }

  // ---------------------------------------------------------------------------
  // PAYER self-serve scope (ADR-0019 / ADR-0022 module 9). Every read/write is
  // guarded on `payer_id` IN THE QUERY, so tenancy is enforced at the data layer
  // (XB-A horizontal authz), not just the service. The key is the TENANT KEY the
  // service resolved (ADR-0053 §5.2): the session payer with tenancy off, the acting
  // org's anchor with it on — never a body/route value (only the resolver mints one).
  // ---------------------------------------------------------------------------

  /**
   * Owner-scoped read (NO-ORACLE, F-3): the row ONLY if it exists AND belongs to
   * `tenant`. A not-found id and another tenant's id BOTH resolve to `undefined`, so
   * the service maps both to the SAME neutral 404 (a payer cannot probe foreign ids).
   */
  async findByIdAndPayer(id: string, tenant: TenantKey): Promise<JobPostingApi | undefined> {
    const rows = await this.db
      .select()
      .from(jobPostings)
      .where(and(eq(jobPostings.id, id), eq(jobPostings.payerId, tenant)))
      .limit(1);
    return rows[0] ? toJobPostingApi(rows[0]) : undefined;
  }

  /** A tenant's OWN postings newest first, optionally filtered by status. */
  async listByPayer(
    tenant: TenantKey,
    status?: JobPostingStatus,
    limit = 100,
  ): Promise<JobPostingApi[]> {
    const where = status
      ? and(eq(jobPostings.payerId, tenant), eq(jobPostings.status, status))
      : eq(jobPostings.payerId, tenant);
    const rows = await this.db
      .select()
      .from(jobPostings)
      .where(where)
      .orderBy(desc(jobPostings.createdAt))
      .limit(limit);
    return rows.map(toJobPostingApi);
  }

  /**
   * Owner-scoped field/status update: guarded on `id` AND `payer_id`, so a payer can
   * only mutate its OWN row (the ownership lives in the WHERE — no TOCTOU window
   * between an ownership read and the write). Returns undefined if gone or not-owned.
   */
  async updateOwned(
    id: string,
    tenant: TenantKey,
    patch: JobPostingUpdate & Partial<PostingAudienceColumns>,
    executor: Database = this.db,
  ): Promise<JobPostingApi | undefined> {
    const rows = await executor
      .update(jobPostings)
      .set(patch)
      .where(and(eq(jobPostings.id, id), eq(jobPostings.payerId, tenant)))
      .returning();
    return rows[0] ? toJobPostingApi(rows[0]) : undefined;
  }

  /**
   * #2746 — the owner-scoped read under `SELECT … FOR NO KEY UPDATE`, inside the caller's
   * transaction: an audience write decides against the row as it is while no other write can move
   * it. It conflicts with another audience write, with the Campus decision (#2746 PR 5) and with
   * the reach core's `FOR SHARE` (which then waits for this commit and runs against the committed
   * audience). It does NOT conflict with `FOR KEY SHARE`, the lock a foreign-key check takes, so
   * an application or a `job_reach` insert referencing the posting is not held up. The posting row
   * is locked here BEFORE the review row (the house lock order, `@badabhai/db` `job-review.ts`).
   * Same no-oracle miss as {@link findByIdAndPayer}.
   */
  async findOwnedForUpdate(
    id: string,
    tenant: TenantKey,
    executor: Database,
  ): Promise<JobPostingApi | undefined> {
    const rows = await executor
      .select()
      .from(jobPostings)
      .where(and(eq(jobPostings.id, id), eq(jobPostings.payerId, tenant)))
      .limit(1)
      .for("no key update");
    return rows[0] ? toJobPostingApi(rows[0]) : undefined;
  }

  /**
   * Owner-scoped close: guarded on `id` AND `payer_id` AND the current status, so an
   * already-closed, gone, or not-owned row is a DB no-op → undefined (service maps to
   * 409/404 — without leaking which).
   */
  async closeOwned(
    id: string,
    tenant: TenantKey,
    previousStatus: "draft" | "open",
    closedAt: Date,
  ): Promise<JobPostingApi | undefined> {
    const rows = await this.db
      .update(jobPostings)
      .set({ status: "closed", closedAt, updatedAt: closedAt })
      .where(
        and(
          eq(jobPostings.id, id),
          eq(jobPostings.payerId, tenant),
          eq(jobPostings.status, previousStatus),
        ),
      )
      .returning();
    return rows[0] ? toJobPostingApi(rows[0]) : undefined;
  }

  /**
   * Owner-scoped status transition (B1): guarded on `id` AND `payer_id` AND the current
   * status, so a wrong-state / gone / not-owned row is a DB no-op → undefined (the service
   * maps that to a 409, without leaking which). Mirrors {@link closeOwned} for the reversible
   * open<->paused transitions (pause: open→paused, resume: paused→open).
   */
  async transitionOwned(
    id: string,
    tenant: TenantKey,
    fromStatus: JobPostingStatus,
    toStatus: JobPostingStatus,
  ): Promise<JobPostingApi | undefined> {
    const rows = await this.db
      .update(jobPostings)
      .set({ status: toStatus, updatedAt: new Date() })
      .where(
        and(
          eq(jobPostings.id, id),
          eq(jobPostings.payerId, tenant),
          eq(jobPostings.status, fromStatus),
        ),
      )
      .returning();
    return rows[0] ? toJobPostingApi(rows[0]) : undefined;
  }
}
