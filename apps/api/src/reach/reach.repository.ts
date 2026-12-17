import { Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import {
  CURRENT_PROFILE_ORDER,
  type Database,
  workerProfiles,
  workers,
  jobs,
  applications,
  jobCompanyShown,
  type JobNeededBy,
} from "@badabhai/db";
import { DATABASE } from "../database/database.module";
import {
  hidesUnapproved,
  type CompanyJobsVisibility,
} from "../company-approval/company-jobs-visibility";
import type { TenantKey } from "../payers/payer-tenant-scope";
import type { WorkerProfileSignalRow } from "./reach.mappers";

/**
 * The DEMAND-side signal columns the JobSource mapper reads from `jobs` — the
 * faceless projection (ADR-0011 D8, the swap-time PII boundary). It carries ONLY
 * the opaque `jobId` + ranking signals; it DELIBERATELY omits `title`, `area`,
 * `payer_id`, and `status` (free text / billing-linkage / lifecycle are never a
 * ranking input and never leave this boundary into a JobSpec / feed.shown event).
 */
export interface JobSignalRow {
  jobId: string;
  tradeKey: string;
  city: string;
  payMin: number | null;
  payMax: number | null;
  minExperienceYears: number | null;
  maxExperienceYears: number | null;
  neededBy: JobNeededBy | null;
}

/**
 * Read-only Drizzle access to `worker_profiles` for the reach serving layer
 * (ADR-0011 §1, D8).
 *
 * PROJECTION DISCIPLINE (D8): this repository selects ONLY the signal columns the
 * mapper needs — the opaque `worker_id`, canonical role/trade, the
 * experience/salary/location/availability JSONB, `skills` (canonical closed-set
 * skill ids — a legitimate RANK input since ADR-0033; faceless taxonomy tokens, not
 * PII), and `updated_at`. It NEVER selects `embedding` or `raw_profile` (or any
 * PII/raw-profile column). The Phase-2 read-model must keep the identical projection.
 *
 * SORT-NEVER-BLOCK (D8): there is NO *relevance* `WHERE`. `listSignalRows()` reads the
 * full ELIGIBLE pool — its only predicate is the ADR-0031 membership exclusion (a
 * pending-deletion worker is not a pool member at all, same class as a hard-deleted
 * worker's absent row), never a signal/score condition — so `count in == count out`
 * over the eligible pool stays structural, not policed.
 */
/**
 * The statement behind {@link ReachRepository.listApplicantSignalRowsForJob}, exported so its
 * compiled SQL can be pinned without a database (the `worker-transcript.repository` pattern).
 */
export function applicantSignalRowsStatement(db: Database, jobId: string) {
  const appliers = db
    .select({ workerId: applications.workerId })
    .from(applications)
    .where(and(eq(applications.jobId, jobId), eq(applications.action, "applied")));
  return db
    .selectDistinctOn([workerProfiles.workerId], ReachRepository.SIGNAL_COLUMNS)
    .from(workerProfiles)
    .innerJoin(workers, eq(workerProfiles.workerId, workers.id))
    .where(
      and(
        isNull(workers.deletionScheduledAt),
        // #2562 - a suspended worker is frozen on every payer surface, exactly like a
        // pending-deletion worker; unsuspend puts them back.
        ne(workers.status, "suspended"),
        inArray(workerProfiles.workerId, appliers),
      ),
    )
    .orderBy(workerProfiles.workerId, ...CURRENT_PROFILE_ORDER);
}

/** One applier's signal row on one legacy `jobs` row (the batched read below). */
export interface JobApplicantSignalRow {
  jobId: string;
  row: WorkerProfileSignalRow;
}

/**
 * The batched twin of {@link applicantSignalRowsStatement}: the appliers of SEVERAL jobs in one
 * statement, for the payer's cross-posting inbox. Same membership per job (an `applied`
 * decision on that job, not pending deletion, a `worker_profiles` row), same projection, same
 * current-profile pick — `DISTINCT ON (job_id, worker_id)` ordered by `CURRENT_PROFILE_ORDER`
 * keeps, for each (job, worker), the row the per-job statement keeps for that worker. A worker
 * who applied to two of the jobs is one row per job. `applications_worker_job_uq` caps it at one
 * decision per (worker, job).
 */
export function applicantSignalRowsForJobsStatement(db: Database, jobIds: readonly string[]) {
  return db
    .selectDistinctOn([applications.jobId, workerProfiles.workerId], {
      appliedJobId: applications.jobId,
      ...ReachRepository.SIGNAL_COLUMNS,
    })
    .from(applications)
    .innerJoin(workerProfiles, eq(workerProfiles.workerId, applications.workerId))
    .innerJoin(workers, eq(workers.id, applications.workerId))
    .where(
      and(
        inArray(applications.jobId, [...jobIds]),
        eq(applications.action, "applied"),
        isNull(workers.deletionScheduledAt),
        // #2562 - suspended workers do not surface to payers.
        ne(workers.status, "suspended"),
      ),
    )
    .orderBy(applications.jobId, workerProfiles.workerId, ...CURRENT_PROFILE_ORDER);
}

@Injectable()
export class ReachRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Exactly the signal columns the mapper reads — never embedding/rawProfile.
   * `skills` joined the projection with ADR-0033 (same single query — no join, no
   * N+1): canonical closed-set skill ids for the deterministic overlap factor. */
  static readonly SIGNAL_COLUMNS = {
    workerId: workerProfiles.workerId,
    canonicalRoleId: workerProfiles.canonicalRoleId,
    canonicalTradeId: workerProfiles.canonicalTradeId,
    skills: workerProfiles.skills,
    experience: workerProfiles.experience,
    salaryExpectation: workerProfiles.salaryExpectation,
    locationPreference: workerProfiles.locationPreference,
    availability: workerProfiles.availability,
    updatedAt: workerProfiles.updatedAt,
  } as const;

  /**
   * The FULL eligible worker pool, signal columns only, NO relevance filter (View A).
   * Ordering is a stable display order only; it never changes membership.
   *
   * ELIGIBILITY, NOT RELEVANCE (ADR-0031 payer-surface freeze, ruling (b)): the JOIN +
   * `deletion_scheduled_at IS NULL` below is a MEMBERSHIP exclusion — a worker inside
   * the deletion grace window has asked to leave and must stop surfacing to payers,
   * exactly as a hard-deleted worker's (absent) row already does. It is NOT a
   * relevance/signal condition, so D8 "sort-never-block" (which bars relevance WHEREs)
   * still holds: within the eligible pool, count in == count out. INTENDED side
   * effect: PACE supply counts (pace.service reads this pool) stop counting
   * pending-deletion workers.
   */
  async listSignalRows(): Promise<WorkerProfileSignalRow[]> {
    const rows = await this.db
      // ONE ROW PER WORKER, and it was not one before. `worker_profiles` carries a row per
      // extraction job and nothing constrains a worker to one, so this read — which had
      // neither dedup nor ordering — put a re-interviewed worker into the payer applicant pool
      // TWICE and counted him twice in PACE supply. That silently contradicted this
      // repository's own "count in == count out over the eligible pool stays structural"
      // claim: the pool was larger than the population it described.
      //
      // DISTINCT ON is the right tool rather than a GROUP BY or a TS-side dedup: it keeps the
      // whole thing one query over the same projection, and it lets `CURRENT_PROFILE_ORDER`
      // decide WHICH of the worker's rows survives — so the row a payer ranks is the same row
      // `GET /workers/me/profile` shows him. Postgres requires the DISTINCT ON expression to
      // lead the ORDER BY; the ranking tail follows it.
      .selectDistinctOn([workerProfiles.workerId], ReachRepository.SIGNAL_COLUMNS)
      .from(workerProfiles)
      .innerJoin(workers, eq(workerProfiles.workerId, workers.id))
      .where(
        and(
          isNull(workers.deletionScheduledAt),
          // #2562 - suspended workers are not in the payer-visible pool.
          ne(workers.status, "suspended"),
        ),
      )
      .orderBy(workerProfiles.workerId, ...CURRENT_PROFILE_ORDER);
    return rows;
  }

  /**
   * #1898 — the signal rows of the workers who APPLIED to one legacy `jobs` row: an
   * `applications` row with `job_id = jobId` AND `action = 'applied'`. A skip is not an
   * application, and a worker with no such row is never returned, however well he would score.
   *
   * This is deliberately NOT {@link listSignalRows} with a filter bolted on: that read is the
   * ELIGIBLE POOL (sort-never-block, D8) and still serves the ops view and PACE. This one is a
   * MEMBERSHIP read — the set is "who applied", decided by the worker, not by a score — so the
   * ranking downstream still orders without filtering (count in == count out over appliers).
   *
   * Same projection, same one-row-per-worker DISTINCT ON + `CURRENT_PROFILE_ORDER`, and the same
   * ADR-0031 (b) exclusion as the pool: a worker pending deletion is never listed. The inner
   * read is served by `applications_job_id_idx`; `applications_worker_job_uq` caps it at one
   * decision per (worker, job). A posting decision (`job_id` NULL) can never match.
   */
  async listApplicantSignalRowsForJob(jobId: string): Promise<WorkerProfileSignalRow[]> {
    return applicantSignalRowsStatement(this.db, jobId);
  }

  /**
   * {@link listApplicantSignalRowsForJob} for several jobs in ONE statement (the payer inbox;
   * see {@link applicantSignalRowsForJobsStatement}). An empty id list reads nothing.
   */
  async listApplicantSignalRowsForJobs(
    jobIds: readonly string[],
  ): Promise<JobApplicantSignalRow[]> {
    if (jobIds.length === 0) return [];
    const rows = await applicantSignalRowsForJobsStatement(this.db, jobIds);
    const out: JobApplicantSignalRow[] = [];
    for (const { appliedJobId, ...row } of rows) {
      // The WHERE binds `job_id IN (…)`, so a NULL job reference cannot come back; the guard
      // only narrows the column's nullable type.
      if (appliedJobId !== null) out.push({ jobId: appliedJobId, row });
    }
    return out;
  }

  /**
   * One worker's signal row (View B), or `undefined` if it has no profile.
   *
   * The `LIMIT 1` here previously had NO `ORDER BY`, so which of a worker's profiles a payer
   * saw was whatever the planner emitted first — not merely wrong, but capable of changing
   * between two identical requests as the table grew or was vacuumed.
   */
  async findSignalRowByWorkerId(workerId: string): Promise<WorkerProfileSignalRow | undefined> {
    const rows = await this.db
      .select(ReachRepository.SIGNAL_COLUMNS)
      .from(workerProfiles)
      .where(eq(workerProfiles.workerId, workerId))
      .orderBy(...CURRENT_PROFILE_ORDER)
      .limit(1);
    return rows[0];
  }

  /**
   * Demand-side projection of `jobs` — ONLY the ranking signals (the faceless
   * boundary). NEVER selects title / area / payer_id (free text / billing linkage).
   *
   * ADR-0033 NOTE (demand-side skills gap, stated honestly): the serving `jobs`
   * entity has NO skill-id column — the canonicalized `skill_ids` live on the
   * *separate* `job_postings` entity (TAX-6, migration 0038) and there is no join
   * path between the two (a known two-entity debt, TD37). So every jobs-table job
   * maps to a JobSpec WITHOUT `skillIds`, and the engine redistributes the skills
   * weight. That redistribution neutralizes the SKILLS FACTOR only — it does NOT
   * make scores match the pre-ADR-0033 ones: the same CEO ledger cut availability
   * .10→.05 and activity .10→0, so EVERY served job re-ranks at deploy (measured:
   * 5000/5000 scores changed, max |Δ| 0.109538, 8.3% pushEligible flips). That is the
   * owner-ruled intent, not a side effect. Bringing demand-side ids to this projection
   * is a separate ADDITIVE migration (or the postings→jobs bridge), deliberately NOT
   * smuggled into this diff.
   */
  private static readonly JOB_SIGNAL_COLUMNS = {
    jobId: jobs.id,
    tradeKey: jobs.tradeKey,
    city: jobs.city,
    payMin: jobs.payMin,
    payMax: jobs.payMax,
    minExperienceYears: jobs.minExperienceYears,
    maxExperienceYears: jobs.maxExperienceYears,
    neededBy: jobs.neededBy,
  } as const;

  /**
   * All OPEN jobs as faceless signal rows (View B candidate set). #3285: with the company-approval
   * gate on, a rejected or suspended agency's jobs are not candidates either.
   */
  async listOpenJobSignalRows(visibility?: CompanyJobsVisibility): Promise<JobSignalRow[]> {
    return (
      this.db
        .select(ReachRepository.JOB_SIGNAL_COLUMNS)
        .from(jobs)
        // #2566 — a hidden job is not a discovery candidate even while its status is open.
        .where(
          and(
            eq(jobs.status, "open"),
            isNull(jobs.hiddenAt),
            jobCompanyShown(undefined, hidesUnapproved(visibility)),
          ),
        )
    );
  }

  /**
   * One job's faceless signal row by id (View A), or `undefined` if absent.
   * Not status-filtered: a payer may view the ranked list for a job they posted
   * even after it is retired (the row stays the same shape).
   */
  async findJobSignalRowById(jobId: string): Promise<JobSignalRow | undefined> {
    const rows = await this.db
      .select(ReachRepository.JOB_SIGNAL_COLUMNS)
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1);
    return rows[0];
  }

  /**
   * TENANT-SCOPED ownership read (ADR-0019 R22 / PR2; ADR-0053). Returns the FACELESS signal row
   * ONLY when the job exists AND `jobs.payer_id == tenant` — otherwise `undefined`. `tenant` is
   * the key the service's resolver produced (the session payer while org tenancy is off).
   *
   * NO-ORACLE (F-3): a not-found job and an other-payer's job both resolve to
   * `undefined`, so the caller maps both to the SAME neutral response (a payer cannot
   * tell whether a job UUID exists or merely belongs to someone else).
   *
   * PII BOUNDARY (CLAUDE.md inv #2): `payer_id` is consumed ONLY in the WHERE predicate
   * (the ownership filter); the SELECT is the same faceless `JOB_SIGNAL_COLUMNS`
   * projection — `payer_id` (and title/area) NEVER enter the returned row, a `JobSpec`,
   * a `feed.shown` payload, or a log.
   */
  async findOwnedJobSignalRowById(
    jobId: string,
    tenant: TenantKey,
  ): Promise<JobSignalRow | undefined> {
    const rows = await this.db
      .select(ReachRepository.JOB_SIGNAL_COLUMNS)
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.payerId, tenant)))
      .limit(1);
    return rows[0];
  }

  /**
   * {@link findOwnedJobSignalRowById} for several ids at once (the payer inbox): the faceless
   * signal rows of exactly those `jobIds` the tenant owns. An unknown id and another
   * tenant's id are both simply absent — the same no-oracle answer, and the same discipline:
   * `payer_id` is consumed only in the WHERE, never projected. An empty id list reads nothing.
   */
  async findOwnedJobSignalRowsByIds(
    jobIds: readonly string[],
    tenant: TenantKey,
  ): Promise<JobSignalRow[]> {
    if (jobIds.length === 0) return [];
    return this.db
      .select(ReachRepository.JOB_SIGNAL_COLUMNS)
      .from(jobs)
      .where(and(inArray(jobs.id, [...jobIds]), eq(jobs.payerId, tenant)));
  }
}
