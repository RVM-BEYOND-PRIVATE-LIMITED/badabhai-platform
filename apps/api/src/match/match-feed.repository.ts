import { Inject, Injectable } from "@nestjs/common";
import { sql as dsql } from "drizzle-orm";
import { andPostingCompanyShown, reachesBadaBhaiWorkers, type Database } from "@badabhai/db";
import type { LevelNeededSpec } from "@badabhai/taxonomy";
import { DATABASE } from "../database/database.module";
import {
  hidesUnapproved,
  type CompanyJobsVisibility,
} from "../company-approval/company-jobs-visibility";
import type { TenantKey } from "../payers/payer-tenant-scope";

/** One candidate feed card, straight off the `job_reach ⋈ job_postings` join. */
export interface MatchFeedRow {
  jobPostingId: string;
  /** Opaque company key: `payer_id`, falling back to `created_by` for ops postings. */
  payerKey: string;
  matchTier: 1 | 2;
  matchedSkillId: string;
  boosted: boolean;
  publishedAt: Date | null;
  /**
   * #1961 — `published_at` as microsecond UTC text (`2099-01-05T00:00:00.000000Z`), or null.
   * The keyset value a `next_cursor` carries; `publishedAt` (a millisecond `Date`) cannot be
   * one. Never on the card.
   */
  publishedKey: string | null;
  roleTitle: string;
  city: string | null;
  // Worker-visible card content (#1561, migration 0116). All nullable — a posting created
  // before the migration simply has none, and the service passes the absence through.
  area: string | null;
  minExperienceYears: number | null;
  maxExperienceYears: number | null;
  description: string | null;
  benefits: string[] | null;
  requirements: string[] | null;
  payMin: number | null;
  payMax: number | null;
  /** #1648 — what the band MEANS (`in_hand`|`gross`|`ctc`). NULL = the poster said nothing. */
  payType: string | null;
  shift: string | null;
  neededBy: string | null;
  /**
   * The posting's display role (migration 0131), RAW off the column — the service gates it to
   * the closed set or null on the way out (`toWorkerRoleKind`). Display only: it is selected,
   * never filtered or ordered on (ADR-0036 addendum 2026-09-29).
   */
  roleKind: string | null;
}

/**
 * NOT PROJECTED, DELIBERATELY: `org_label` and `verification_status`.
 *
 * ADR-0036 leaves exactly one open product/privacy question — "V1's
 * max-2-consecutive-cards-per-company rule implies company identity is visible on the
 * worker card. Whether `org_label` renders there needs a security review sign-off before
 * the feed ships." The max-2 rule needs a company KEY, not a company NAME, so this query
 * selects `payer_id`/`created_by` (opaque) and does not read `org_label` at all. Adding
 * it to the projection is the change that needs the sign-off; leaving it out means the
 * question cannot be answered accidentally by a future mapper edit.
 *
 * `verification_status` IS NOW SETTLED, NOT MERELY UNANSWERED (#1651, owner ruling
 * 2026-09-22): THE ALPHA MAKES NO TRUST CLAIM TO A WORKER. The column exists and admin
 * writes it, but no posting has been through a review anyone designed for worker-facing
 * use, so projecting a `verified` boolean here would light a "VERIFIED FACTORY" pill off a
 * field nobody audited for that purpose. The worker app is deleting the pill and its model
 * slot instead. DO NOT ADD IT BACK without a new ruling — the absence is the decision.
 *
 * Same ruling covers the `hot` / "Urgent Hiring" pill, which had no source at all.
 * `boosted_until` is NOT that source and must never become it: a boost is a PAID
 * promotion, and rendering it to a worker as urgency would sell him a claim about the job
 * that the employer bought rather than earned.
 */

/** The worker's own filters. EVERY ONE IS OPTIONAL and every default is off. */
export interface MatchFeedFilters {
  city?: string;
  shift?: string;
  /** Minimum monthly pay the worker will consider. OFF unless he sets it. */
  payMin?: number;
}

/**
 * #1961 — one row's position in {@link MatchFeedRepository.listFeed}'s ORDER BY:
 * `(boosted_until > now()) DESC, match_tier ASC, published_at DESC NULLS LAST, id ASC`.
 * `boosted` is the bucket the row was SERVED in; the read after it compares against the boost
 * state at ITS `now()` (see `keysetAfter`).
 */
export interface MatchFeedKey {
  boosted: boolean;
  matchTier: 1 | 2;
  /** Microsecond UTC text, or null for an unpublished row (sorts last in its tier). */
  publishedKey: string | null;
  id: string;
}

/** One applicant row for the payer's candidate list, in rank order. */
export interface CandidateRow {
  applicationId: string;
  workerId: string;
  matchTier: number | null;
  skillMonths: number | null;
  industryMonths: number | null;
  lastWorkedAt: string | null;
  createdAt: Date;
  /** The rule version that produced the snapshot (Policy 24). */
  engineVersion: string | null;
  /**
   * The skill he was reached through — a LIVE lookup from `job_reach`, for the E18
   * badge only. DELIBERATELY NOT part of the frozen snapshot and NEVER a rank input:
   * it can drift if the worker's skills are re-derived, whereas the ORDER cannot,
   * because the order reads only the snapshot columns. A badge that says "related
   * skill" one day and names a different related skill the next is cosmetic; a list
   * that reorders is E16/Policy 7 breakage.
   */
  matchedSkillId: string | null;
  /**
   * #2752 — the institute he is actively linked to (`rvm`: an RVM student, through BadaBhai
   * Campus), or null. Display only, the applicant list's label (plan 4.4); never a rank input.
   */
  instituteCode: string | null;
  /**
   * The rungs the worker stated, per trade skill — a LIVE lookup from
   * `worker_profile_skill` (latest profile wins per skill), for the level badge
   * only. Same contract as `matchedSkillId` above: display-only, never a rank
   * input, and a worker with no rung still appears (empty array, not absence).
   */
  tradeLevels: readonly TradeLevelRow[];
  /**
   * Engine v1.1 "Level needed" (ADR-0061): the rung and confirm bit FROZEN on the application
   * at apply time (migration 0153) — the rank input, unlike the live `tradeLevels` badge above.
   * Null on an application from before 0153, or when the worker stated no rung.
   */
  frozenTradeLevel: string | null;
  frozenLevelConfirmed: boolean | null;
}

/**
 * Per-posting "Level needed" sorts, keyed by the posting id AS POSTGRES PRINTS IT (lower-case
 * text) — the SQL looks a row's spec up by `a.job_posting_id::text`. A posting absent from the
 * map has no level step: every one of its rows ties on it.
 */
export type LevelSorts = ReadonlyMap<string, LevelNeededSpec>;

/** A posting's level-sort inputs (engine v1.1): its trade and its "Level needed" rung. */
export interface PostingLevelRow {
  /** The posting id as Postgres prints it — the {@link LevelSorts} key. */
  id: string;
  roleKind: string | null;
  tradeLevel: string | null;
}

/** One stated rung, as the candidate query carries it. */
export interface TradeLevelRow {
  readonly skillId: string;
  readonly tradeLevel: string;
  readonly levelConfirmed: boolean;
}

/**
 * MOMENTS ④ AND ⑥ — the two READ paths of Matching V1.
 *
 * "Everything is computed on WRITE. Every read is an indexed sort." Both queries here
 * are exactly that: the feed is a covering-index join over `job_reach_worker_idx`
 * (`(worker_id) INCLUDE (job_posting_id, match_tier, matched_skill_id)`) plus
 * `job_postings_feed_idx`; the candidate list is a single indexed sort over
 * `applications_rank_idx`. Neither scores anything.
 *
 * THE RANK TUPLE APPEARS IN EXACTLY TWO PLACES IN THE CODEBASE: `rankKeyCompare` in
 * `@badabhai/match-engine`, and the ORDER BY in {@link listCandidates} below. That is a
 * duplication we cannot avoid (a database cannot call a TypeScript comparator and
 * paginating in application code would defeat the index), so the two are PINNED TO EACH
 * OTHER by an integration test that runs both over the same rows and asserts identical
 * order. If you change one, that test will tell you about the other.
 */
@Injectable()
export class MatchFeedRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * MOMENT ④ — the worker's feed.
   *
   *   job_reach ⋈ job_postings WHERE worker_id = :me AND status = 'open'
   *     AND NOT EXISTS (applied/skipped on job_posting_id)
   *     AND <his filters>
   *   ORDER BY (boosted_until > now()) DESC, jr.match_tier ASC,
   *            jp.published_at DESC NULLS LAST, jp.id ASC
   *
   * NO SCORE, NO WEIGHTS — the order is boost, then match tier, then recency, then a
   * stable id tiebreak: a lexicographic tuple of one boolean (boost live?) and plain
   * columns, with no formula over them.
   *
   * DIRECT BEFORE RELATED (owner ruling, Prakash, 2026-10-05). Within each boost band, a
   * job the worker reaches through the POSTED skill (`match_tier` 1) ranks above one he
   * reaches only through a RELATED skill (tier 2). `match_tier` is a two-value tier
   * fixed at publish (best tier wins, moment ③), not a score, so this is a lexicographic
   * key like recency — not ranking-by-model. Boost stays FIRST: a paid placement lifts a
   * card above every unboosted card whatever its tier (ADR-0036 §7 — boost still never
   * adds a card that failed the skill gate). Before this ruling the order was boost,
   * recency, id ("NO SCORE, NO RANKING").
   *
   * The `id ASC` tail makes it a TOTAL order: a feed that reorders between page loads is
   * a bug (E11/Policy 7), and without it two postings published in the same transaction
   * would swap on every fetch.
   *
   * SKIPPED JOBS ARE EXCLUDED. The legacy `/feed` deliberately re-serves skipped jobs
   * forever (documented in `applications.repository.ts`), but the V1 spec's moment ④
   * says `NOT EXISTS (applied / passed)`, and "passed" is a skip. Where the spec and the
   * existing behaviour disagree, the spec wins — and it only applies behind the flag, so
   * the legacy surface is untouched.
   *
   * FILTERS ARE WIDE OR OFF (Part 3). Each one is applied only when the CALLER supplied
   * it; a `null` field on the posting NEVER excludes it (a job with no pay band matches
   * every pay filter). "Every default is wide or off. Defaults that narrow are a volume
   * leak."
   */
  async listFeed(
    workerId: string,
    limit: number,
    filters: MatchFeedFilters,
    after?: MatchFeedKey,
    // #3285 — the read service's company-approval option (absent: today's read).
    visibility?: CompanyJobsVisibility,
  ): Promise<MatchFeedRow[]> {
    // #3285 — a rejected or suspended company's jobs are hidden (read-time; `job_reach` is kept, so
    // approving the company again brings them back). Empty while the switch is off.
    const companyShown = andPostingCompanyShown("jp", hidesUnapproved(visibility));
    const rows = await this.db.execute<{
      job_posting_id: string;
      payer_key: string;
      match_tier: number;
      matched_skill_id: string;
      boosted: boolean;
      published_at: Date | null;
      published_key: string | null;
      role_title: string;
      city: string | null;
      area: string | null;
      min_experience_years: number | null;
      max_experience_years: number | null;
      description: string | null;
      benefits: string[] | null;
      requirements: string[] | null;
      pay_min: number | null;
      pay_max: number | null;
      pay_type: string | null;
      shift: string | null;
      needed_by: string | null;
      role_kind: string | null;
    }>(dsql`
      SELECT jp.id                                        AS job_posting_id,
             -- ADR-0050 Q1: an agency twin's "company" is its SOURCE job's agency (opaque, never
             -- projected). Twins share the system created_by, so without this every agency
             -- would sit in ONE interleave bucket and be throttled as a single company.
             COALESCE(jp.payer_id, src.payer_id, jp.created_by)::text AS payer_key,
             jr.match_tier                                AS match_tier,
             jr.matched_skill_id                          AS matched_skill_id,
             (jp.boosted_until IS NOT NULL AND jp.boosted_until > now()) AS boosted,
             jp.published_at                              AS published_at,
             to_char(jp.published_at AT TIME ZONE 'UTC',
                     'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')     AS published_key,
             jp.role_title                                AS role_title,
             jp.city                                      AS city,
             jp.area                                      AS area,
             jp.min_experience_years                     AS min_experience_years,
             jp.max_experience_years                     AS max_experience_years,
             jp.description                               AS description,
             jp.benefits                                  AS benefits,
             jp.requirements                              AS requirements,
             jp.pay_min                                   AS pay_min,
             jp.pay_max                                   AS pay_max,
             jp.pay_type                                  AS pay_type,
             jp.shift                                     AS shift,
             jp.needed_by                                 AS needed_by,
             jp.role_kind                                 AS role_kind
      FROM job_reach jr
      JOIN job_postings jp ON jp.id = jr.job_posting_id
      -- ADR-0050 §4.4 — an agency TWIN's source job, one PK probe. Joined only for a twin
      -- (sync_source set), so a native posting — and a D4 conversion, whose closed source is not
      -- the truth — is untouched by it.
      LEFT JOIN jobs src
        ON jp.sync_source IS NOT NULL
       AND src.id = jp.source_job_id
      WHERE jr.worker_id = ${workerId}::uuid
        AND jp.status = 'open'
        -- #2566 — hidden is a state SEPARATE from status: it leaves every feed/search.
        AND jp.hidden_at IS NULL
        -- #2746 — the read half of the audience lock. Reach never materializes an RVM-only
        -- posting; this keeps a leftover row (an audience change racing a publish) off the deck.
        AND ${reachesBadaBhaiWorkers("jp")}${companyShown}
        -- ADR-0050 §4.4 — a twin is served only while its SOURCE is open: defence in depth
        -- against a twin that went stale while the sync was down. Source status always wins.
        AND (jp.sync_source IS NULL OR (src.status = 'open' AND src.hidden_at IS NULL))
        AND NOT EXISTS (
          SELECT 1 FROM applications a
          WHERE a.worker_id = ${workerId}::uuid
            AND a.job_posting_id = jp.id
        )
        -- ADR-0050 §4.4 / C5 — a twin's decisions live on its SOURCE id (applications.job_id).
        -- A worker who applied to (or skipped) the agency job — on the legacy feed before the
        -- flip, or on this twin after it — is not re-served the twin. Union predicate 3b's
        -- shape, extended to skips because a V1 skip of a twin is recorded on the source too.
        AND NOT (
          jp.sync_source IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM applications a2
            WHERE a2.worker_id = ${workerId}::uuid
              AND a2.job_id = jp.source_job_id
          )
        )
        -- Worker filters. Each is INERT unless he supplied it, and a NULL column on the
        -- posting never excludes it: a job with no city/shift/pay band matches every
        -- filter rather than vanishing from a feed it belongs in (Part 3).
        AND (${filters.city ?? null}::text IS NULL OR jp.city IS NULL
             OR lower(jp.city) = lower(${filters.city ?? null}::text))
        AND (${filters.shift ?? null}::text IS NULL OR jp.shift IS NULL
             OR jp.shift = ${filters.shift ?? null}::text)
        -- Pay: compare against the TOP of the band. A worker asking for >= 20000 should
        -- still see an 18000-25000 job — it can pay him what he asked.
        AND (${filters.payMin ?? null}::int IS NULL OR jp.pay_max IS NULL
             OR jp.pay_max >= ${filters.payMin ?? null}::int)
        ${after === undefined ? dsql`` : dsql`AND ${keysetAfter(after)}`}
      ORDER BY (jp.boosted_until IS NOT NULL AND jp.boosted_until > now()) DESC,
               jr.match_tier ASC,
               jp.published_at DESC NULLS LAST,
               jp.id ASC
      LIMIT ${limit}
    `);

    const list = rows as unknown as {
      job_posting_id: string;
      payer_key: string;
      match_tier: number;
      matched_skill_id: string;
      boosted: boolean;
      published_at: Date | string | null;
      published_key: string | null;
      role_title: string;
      city: string | null;
      area: string | null;
      min_experience_years: number | null;
      max_experience_years: number | null;
      description: string | null;
      benefits: string[] | null;
      requirements: string[] | null;
      pay_min: number | null;
      pay_max: number | null;
      pay_type: string | null;
      shift: string | null;
      needed_by: string | null;
      role_kind: string | null;
    }[];

    return list.map((r) => ({
      jobPostingId: r.job_posting_id,
      payerKey: r.payer_key,
      matchTier: r.match_tier === 1 ? 1 : 2,
      matchedSkillId: r.matched_skill_id,
      boosted: Boolean(r.boosted),
      publishedAt: r.published_at === null ? null : new Date(r.published_at),
      publishedKey: r.published_key,
      roleTitle: r.role_title,
      city: r.city,
      area: r.area,
      minExperienceYears: r.min_experience_years,
      maxExperienceYears: r.max_experience_years,
      description: r.description,
      benefits: r.benefits,
      requirements: r.requirements,
      payMin: r.pay_min,
      payMax: r.pay_max,
      payType: r.pay_type,
      shift: r.shift,
      neededBy: r.needed_by,
      roleKind: r.role_kind,
    }));
  }

  /**
   * MOMENT ⑥ — the company's candidate list. A pure indexed sort over the SNAPSHOT
   * columns, in the exact rank order ADR-0036 §2 specifies.
   *
   * ```sql
   * ORDER BY CASE WHEN match_tier > 1 AND skill_months >= :floor THEN 1 ELSE match_tier END ASC,
   *          skill_months DESC, industry_months DESC,
   *          last_worked_at DESC NULLS LAST, created_at DESC, id ASC
   * ```
   *
   * ENGINE v1.1 (ADR-0061): with a non-empty `levelSorts`, one more key sits between the tier
   * `CASE` and `skill_months` — the "Level needed" group from the FROZEN rung (see
   * {@link levelSortKey}). Without one the ORDER BY above is exact, text and binds.
   *
   * The `CASE` is the owner's tier-with-floor ruling (2026-07-31, Part 9 #1 option b):
   * a related-skill worker enters tier-1 ordering once his months on that skill clear
   * `match_config.tier_floor_months`. It is a THRESHOLD, not a weight — there is nothing
   * here a config change could re-weight, which is the property the spec chose the
   * lexicographic key for.
   *
   * The RAW `match_tier` is returned alongside, so the UI can badge a related-skill
   * candidate (E18) even when the floor promoted him into tier-1 ordering. The company
   * opted into that breadth and should see plainly what it is looking at before
   * spending ₹40.
   *
   * `NULLS LAST` on `last_worked_at` mirrors `rankKeyCompare`: "we do not know when he
   * last worked" never beats a date. `COALESCE(x, -1)` on the two month columns mirrors
   * the comparator's `finiteMonths` treatment of a missing value as 0 — except that a
   * NULL is genuinely unknown rather than zero, so it sorts BELOW a real 0 rather than
   * tying with it. The parity test covers rows with NULL snapshots explicitly.
   *
   * ONLY `action='applied'` ROWS. A skip is never ranked, and the partial index
   * `applications_rank_idx` is defined on exactly that predicate.
   *
   * NO PENDING-DELETION APPLICANT (ADR-0031 ruling (b), "freeze all payer surfaces"). The
   * `workers` JOIN + `deletion_scheduled_at IS NULL` is a MEMBERSHIP exclusion: a worker
   * inside the deletion grace window has asked to leave, so he stops surfacing to the
   * company exactly as a hard-deleted worker's (cascaded) application already does. It is
   * the same predicate the legacy pool applies (`ReachRepository.listSignalRows`), it reads
   * nothing the ORDER BY uses, and a cancelled deletion puts him back in his frozen place.
   * Since #1823 this list is served with V1 off too, for a company's owned posting.
   */
  async listCandidates(
    jobPostingId: string,
    tierFloorMonths: number,
    limit: number,
    levelSorts?: LevelSorts,
  ): Promise<CandidateRow[]> {
    const rows = await this.db.execute<CandidateSqlRow>(dsql`
      SELECT a.id, a.worker_id, a.match_tier, a.skill_months, a.industry_months,
             a.last_worked_at, a.created_at, a.engine_version,
             a.trade_level AS frozen_trade_level, a.level_confirmed AS frozen_level_confirmed,
             jr.matched_skill_id,
             il.institute_code,
             ${tradeLevelsColumn("a.worker_id")} AS trade_levels
      FROM applications a
      -- ELIGIBILITY, NOT RANK (ADR-0031 (b)): the applicant must not be pending deletion.
      INNER JOIN workers w ON w.id = a.worker_id
      -- DISPLAY ONLY (#2752 plan 4.4): the "RVM student" label for an actively linked institute
      -- student. A primary-key probe; never a rank input and never a filter.
      LEFT JOIN worker_institute_links il
        ON il.worker_id = a.worker_id AND il.status = 'active'
      -- DISPLAY ONLY (the E18 badge). LEFT so a candidate whose reach row was pruned
      -- (skills re-derived, posting edited) still appears on the list he applied to —
      -- "Ranking never removes anyone" (Policy 6). It contributes NOTHING to the
      -- ORDER BY below, which reads only the frozen snapshot columns.
      LEFT JOIN job_reach jr
        ON jr.job_posting_id = a.job_posting_id AND jr.worker_id = a.worker_id
      WHERE a.job_posting_id = ${jobPostingId}::uuid
        AND a.action = 'applied'
        AND w.deletion_scheduled_at IS NULL
        -- #2562 - suspended workers are frozen on payer candidate lists.
        AND w.status <> 'suspended'
      ORDER BY ${candidateRankKeys(tierFloorMonths, levelSorts)}
      LIMIT ${limit}
    `);

    return (rows as unknown as CandidateSqlRow[]).map(toCandidateRow);
  }

  /**
   * The payer's cross-posting applicant inbox (`GET /payer/reach/applicants`) — the SAME
   * candidate row {@link listCandidates} serves, for a given set of applications, each carrying
   * the 1-based rank it holds on ITS OWN posting's list.
   *
   * THE RANK IS NOT A THIRD COPY OF THE RULE. It is `row_number()` over
   * {@link candidateRankKeys} — the one SQL spelling of the rank tuple, shared with
   * {@link listCandidates} — partitioned by posting, over EXACTLY that list's membership
   * (`job_posting_id`, `action = 'applied'`, not pending deletion, the badge a LEFT JOIN). So an
   * applicant's rank here is the position `listCandidates` puts him at, whatever page of the
   * inbox he is on. The window covers every applicant of each named posting (not just the
   * page's), because a rank is a position in the whole list; the cost is the same sort the
   * per-posting list does, once per posting on the page.
   *
   * The per-posting list stops at `OPS_LIST_CAP` (a buffer bound on an unpaginated read, not a
   * withholding rule); this read is page-bounded by the caller instead, so a 501st applicant
   * gets rank 501 rather than vanishing.
   *
   * OWNERSHIP, AGAIN, HERE: `job_postings.payer_id = tenant` (the resolved tenant key, ADR-0053)
   * is re-asserted in the SQL even
   * though the caller only names postings its own ownership-scoped page read returned —
   * defence in depth, at the cost of one PK join. It filters whole postings, so within an owned
   * posting the window's membership is exactly the per-posting list's.
   */
  async listRankedCandidatesByApplication(
    tenant: TenantKey,
    jobPostingIds: readonly string[],
    applicationIds: readonly string[],
    tierFloorMonths: number,
    levelSorts?: LevelSorts,
  ): Promise<RankedCandidateRow[]> {
    if (jobPostingIds.length === 0 || applicationIds.length === 0) return [];
    const rows = await this.db.execute<CandidateSqlRow & RankedSqlColumns>(dsql`
      SELECT r.id, r.worker_id, r.job_posting_id, r.match_tier, r.skill_months,
             r.industry_months, r.last_worked_at, r.created_at, r.engine_version,
             r.frozen_trade_level, r.frozen_level_confirmed,
             r.matched_skill_id, ${tradeLevelsColumn("r.worker_id")} AS trade_levels,
             r.candidate_rank
      FROM (
        SELECT a.id, a.worker_id, a.job_posting_id, a.match_tier, a.skill_months,
               a.industry_months, a.last_worked_at, a.created_at, a.engine_version,
               a.trade_level AS frozen_trade_level, a.level_confirmed AS frozen_level_confirmed,
               jr.matched_skill_id,
               (row_number() OVER (PARTITION BY a.job_posting_id
                                   ORDER BY ${candidateRankKeys(tierFloorMonths, levelSorts)}))::int
                 AS candidate_rank
        FROM applications a
        INNER JOIN job_postings jp ON jp.id = a.job_posting_id
        INNER JOIN workers w ON w.id = a.worker_id
        LEFT JOIN job_reach jr
          ON jr.job_posting_id = a.job_posting_id AND jr.worker_id = a.worker_id
        WHERE a.job_posting_id = ANY(${dsql.param([...jobPostingIds])}::uuid[])
          AND jp.payer_id = ${tenant}::uuid
          AND a.action = 'applied'
          AND w.deletion_scheduled_at IS NULL
        -- #2562 - suspended workers are frozen on payer candidate lists.
        AND w.status <> 'suspended'
      ) r
      WHERE r.id = ANY(${dsql.param([...applicationIds])}::uuid[])
    `);

    return (rows as unknown as (CandidateSqlRow & RankedSqlColumns)[]).map((r) => ({
      ...toCandidateRow(r),
      jobPostingId: r.job_posting_id,
      rank: Number(r.candidate_rank),
    }));
  }

  /**
   * The level-sort inputs of some postings (engine v1.1, ADR-0061): `role_kind` and the "Level
   * needed" rung (`trade_level`, migration 0141). Read ONLY while `LEVEL_NEEDED_SORT_ENABLED` is
   * on — the caller gates it — so with the flag off the applicant list issues exactly the queries
   * it did before. No ownership predicate: the caller passes only postings its own owner-scoped
   * read already returned, and this returns no worker or employer data.
   */
  async listPostingLevels(postingIds: readonly string[]): Promise<PostingLevelRow[]> {
    if (postingIds.length === 0) return [];
    const rows = (await this.db.execute<{
      id: string;
      role_kind: string | null;
      trade_level: string | null;
    }>(dsql`
      SELECT jp.id::text AS id, jp.role_kind, jp.trade_level
      FROM job_postings jp
      WHERE jp.id = ANY(${dsql.param([...postingIds])}::uuid[])
    `)) as unknown as { id: string; role_kind: string | null; trade_level: string | null }[];
    return rows.map((r) => ({ id: r.id, roleKind: r.role_kind, tradeLevel: r.trade_level }));
  }
}

/** One candidate row as `pg` hands it back (dates may arrive as strings over the wire). */
type CandidateSqlRow = {
  id: string;
  worker_id: string;
  match_tier: number | null;
  skill_months: number | null;
  industry_months: number | null;
  last_worked_at: string | Date | null;
  created_at: Date | string;
  engine_version: string | null;
  frozen_trade_level: string | null;
  frozen_level_confirmed: boolean | null;
  matched_skill_id: string | null;
  /** Selected by `listCandidates` only (the applicant list's label). */
  institute_code?: string | null;
  trade_levels: unknown;
};

/**
 * The level badge's live lookup (Middle Way P5) — the worker's stated rungs, latest
 * profile wins per skill, as one JSON array per candidate row.
 *
 * A CORRELATED SUBQUERY, NOT A JOIN, for the same reason `matched_skill_id` is a
 * LEFT JOIN: a worker with no rung still appears (empty array, `'[]'`), and the
 * lookup contributes NOTHING to rank. Latest profile wins per skill because a
 * re-interview rewrites the rung, and the newest statement is the current truth.
 */
function tradeLevelsColumn(workerIdSql: string) {
  return dsql`COALESCE((
    SELECT json_agg(
      json_build_object(
        'skill_id', l.skill_id,
        'trade_level', l.trade_level,
        'level_confirmed', l.level_confirmed
      )
      ORDER BY l.skill_id
    )
    FROM (
      SELECT DISTINCT ON (wps.skill_id)
        wps.skill_id, wps.trade_level, wps.level_confirmed
      FROM worker_profiles wp
      JOIN worker_profile_skill wps ON wps.worker_profile_id = wp.id
      WHERE wp.worker_id = ${dsql.raw(workerIdSql)}::uuid
        AND wps.trade_level IS NOT NULL
      ORDER BY wps.skill_id, wp.created_at DESC
    ) l
  ), '[]')`;
}

/** The two extra columns {@link MatchFeedRepository.listRankedCandidatesByApplication} reads. */
type RankedSqlColumns = {
  job_posting_id: string;
  candidate_rank: number | string;
};

/** A {@link CandidateRow} with its posting and its 1-based rank on that posting's list. */
export interface RankedCandidateRow extends CandidateRow {
  jobPostingId: string;
  rank: number;
}

/**
 * THE RANK TUPLE'S ONE SQL SPELLING (ADR-0036 §2) — the key list, without `ORDER BY`, so the
 * candidate list's `ORDER BY` and the inbox's `row_number() OVER (… ORDER BY …)` read the same
 * text. `rankKeyCompare` in `@badabhai/match-engine` is the other half, pinned to this one by
 * `rank-parity.test.ts`. See {@link MatchFeedRepository.listCandidates} for why each key is
 * where it is; change it there, in the ruling, never here alone.
 */
export function candidateRankKeys(tierFloorMonths: number, levelSorts?: LevelSorts) {
  return dsql`CASE
                 WHEN a.match_tier > 1 AND COALESCE(a.skill_months, 0) >= ${tierFloorMonths}::int
                   THEN 1
                 ELSE COALESCE(a.match_tier, 2)
               END ASC,
               ${levelSortKey(levelSorts)}COALESCE(a.skill_months, -1) DESC,
               COALESCE(a.industry_months, -1) DESC,
               a.last_worked_at DESC NULLS LAST,
               a.created_at DESC,
               a.id ASC`;
}

/**
 * ENGINE v1.1 — "LEVEL NEEDED" (CEO ruling 30 Oct 2026, ADR-0061): the one key v1.1 adds, INSIDE
 * the tier group and before months. `levelFitFor` in `@badabhai/taxonomy` is the other half,
 * pinned to this one by `rank-parity.test.ts`; the three tests run in the same order there:
 *
 *   below               → 2   (his frozen rung is under the posting's)
 *   meets               → 0   (at or above, no separating question on that rung)
 *   meets if confirmed  → 0   (at or above, separating question answered "khud")
 *   anything else       → 1   (no rung, an unknown rung, or a "koi aur" upper rung)
 *
 * It reads the FROZEN rung (`a.trade_level`, migration 0153), never the live profile, so a worker
 * who edits his level after applying cannot move. A NULL rung makes every `@>` NULL, so he falls
 * to 1 — "level not confirmed". A posting absent from the map makes every row 1: a constant, so it
 * orders nothing.
 *
 * NO LEVEL SORTS, NO KEY: the empty fragment leaves the v1.0 ORDER BY as it was, binds and all —
 * "Any level" and the flag being off are exactly today's list (ruling Q2, DoD §8.5).
 */
function levelSortKey(levelSorts: LevelSorts | undefined) {
  if (levelSorts === undefined || levelSorts.size === 0) return dsql``;
  const map = JSON.stringify(
    Object.fromEntries(
      [...levelSorts].map(([postingId, spec]) => [
        postingId,
        { below: spec.below, meets: spec.meets, meets_if_confirmed: spec.meetsIfConfirmed },
      ]),
    ),
  );
  const keys = (group: "below" | "meets" | "meets_if_confirmed") =>
    dsql`(${map}::jsonb -> a.job_posting_id::text -> ${dsql.raw(`'${group}'`)})`;
  return dsql`CASE
                 WHEN ${keys("below")} @> to_jsonb(a.trade_level) THEN 2
                 WHEN ${keys("meets")} @> to_jsonb(a.trade_level) THEN 0
                 WHEN a.level_confirmed IS TRUE
                  AND ${keys("meets_if_confirmed")} @> to_jsonb(a.trade_level) THEN 0
                 ELSE 1
               END ASC,
               `;
}

/** The candidate row mapping, shared by both reads so a row means one thing on both. */
function toCandidateRow(r: CandidateSqlRow): CandidateRow {
  return {
    applicationId: r.id,
    workerId: r.worker_id,
    matchTier: r.match_tier,
    skillMonths: r.skill_months,
    industryMonths: r.industry_months,
    lastWorkedAt:
      r.last_worked_at === null
        ? null
        : r.last_worked_at instanceof Date
          ? r.last_worked_at.toISOString().slice(0, 10)
          : String(r.last_worked_at).slice(0, 10),
    createdAt: r.created_at instanceof Date ? r.created_at : new Date(r.created_at),
    engineVersion: r.engine_version,
    matchedSkillId: r.matched_skill_id,
    instituteCode: typeof r.institute_code === "string" ? r.institute_code : null,
    tradeLevels: parseTradeLevels(r.trade_levels),
    frozenTradeLevel: typeof r.frozen_trade_level === "string" ? r.frozen_trade_level : null,
    frozenLevelConfirmed:
      typeof r.frozen_level_confirmed === "boolean" ? r.frozen_level_confirmed : null,
  };
}

/**
 * The `trade_levels` JSON array, defensively read. The driver hands back parsed
 * JSON, but a row the seed wrote by hand (or a version-skewed deploy) may carry a
 * string — and a row that names no rung, or names it wrongly, is an empty badge,
 * never a failed list. Closed-set validation happens at the LABEL step, not here.
 */
function parseTradeLevels(raw: unknown): TradeLevelRow[] {
  const value = typeof raw === "string" ? safeJsonParse(raw) : raw;
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const row = item as Record<string, unknown>;
    if (typeof row.skill_id !== "string" || typeof row.trade_level !== "string") return [];
    return [
      {
        skillId: row.skill_id,
        tradeLevel: row.trade_level,
        levelConfirmed: row.level_confirmed === true,
      },
    ];
  });
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/**
 * #1961 — "strictly after `after`" in the feed's ORDER BY, one clause per key, most significant
 * first. The boost bucket is the LIVE expression, so a row whose boost changed between two page
 * reads is placed by its state now: one that LOST its boost after being served lands after the
 * cursor and is RE-SERVED; one that GAINED a boost while the cursor sits in the unboosted bucket
 * lands before it and is not reached on this scroll (it heads the next first page). ADR-0052.
 *
 *   boosted bucket      unboosted rows come after a boosted cursor
 *   match_tier ASC      a higher tier comes after
 *   published_at DESC   NULLS LAST: an older or unpublished row comes after
 *   id ASC              the total-order tail
 */
function keysetAfter(after: MatchFeedKey) {
  const boosted = dsql`(jp.boosted_until IS NOT NULL AND jp.boosted_until > now())`;
  const id = dsql`${after.id}::uuid`;
  const t = after.publishedKey === null ? null : dsql`${after.publishedKey}::timestamptz`;
  const sameTierAfter =
    t === null
      ? dsql`(jp.published_at IS NULL AND jp.id > ${id})`
      : dsql`(jp.published_at IS NULL OR jp.published_at < ${t}
              OR (jp.published_at = ${t} AND jp.id > ${id}))`;
  const sameBucketAfter = dsql`(jr.match_tier > ${after.matchTier}::int
              OR (jr.match_tier = ${after.matchTier}::int AND ${sameTierAfter}))`;
  return after.boosted
    ? dsql`(NOT ${boosted} OR ${sameBucketAfter})`
    : dsql`(NOT ${boosted} AND ${sameBucketAfter})`;
}
