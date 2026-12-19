/**
 * Job domain — ops-created job postings (ADR-0012), the faceless `jobs` feed rows,
 * and the apply/skip `applications` record.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  smallint,
  timestamp,
  date,
  jsonb,
  index,
  uniqueIndex,
  check,
  customType,
} from "drizzle-orm/pg-core";
import type {
  VacancyBand,
  JobPostingStatus,
  JobPostingVerificationStatus,
  TradeFormKindName,
} from "@badabhai/types";
import type { TradeKey, SkipReason, SourceSurface } from "@badabhai/taxonomy";
import { jsonArray } from "./internal/sql-defaults";
import { workers } from "./worker";
import { jobDomains } from "./occupation";

// Re-export TradeKey for downstream consumers (seed files, etc.)
export type { TradeKey, SkipReason, SourceSurface } from "@badabhai/taxonomy";

/**
 * Postgres `tsvector` — the full-text search vector on `job_postings` (migration 0089).
 * Drizzle has no built-in tsvector; this custom type maps it 1:1 and is only ever READ
 * (`search_vec @@ to_tsquery(...)` in JobsRepository.searchOpenPostings) — no API path
 * writes it, because it is a GENERATED ALWAYS STORED column derived from `role_title`
 * (weight A) and `skill_phrases` (weight B).
 */
export const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return "tsvector";
  },
});

// ---------------------------------------------------------------------------
// job_postings (ADR-0012) — ops-created, vacancy-banded, stored-only postings.
//
// Phase 1 scope: this is a STORED-ONLY record an ops actor creates. It does NOT
// feed ranking/matching (Reach Engine is deferred) and has NO worker linkage.
//
// PRIVACY: org_label / role_title / location_label / description are NON-PII
// free text by contract — ops must not type a worker's phone/name/etc. into
// them. That boundary is enforced in the API/event layer; the table just stores
// the strings. `created_by` is an OPAQUE ops-actor id (no FK to anything).
// `id` is the subject_id for all job_posting.* events.
//
// `vacancy_band` is BANDED text (not an integer count) on purpose — distinct
// from any vacancy_count column. CHECK constraints pin both unions at the DB
// (mirrors VACANCY_BANDS / JOB_POSTING_STATUSES in @badabhai/types).
// ---------------------------------------------------------------------------
export const jobPostings = pgTable(
  "job_postings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Opaque ops-actor id — deliberately NO foreign key to any table.
    createdBy: uuid("created_by").notNull(),
    // Opaque OWNER payer ref (ADR-0019/ADR-0022 module 9 — payer self-serve posting).
    // NULLABLE + NO foreign key (the "faceless-rails" pattern, mirroring jobs.payer_id):
    // ops-created postings leave it NULL (the existing surface is unchanged); a payer-
    // created posting stamps the SESSION payer here, and the payer routes scope every
    // read/write by it (tenancy). Never enters an event payload — the event ACTOR
    // (actor_type:"payer", actor_id) carries the payer id, opaque, instead.
    payerId: uuid("payer_id"),
    orgLabel: text("org_label").notNull(),
    roleTitle: text("role_title").notNull(),
    // ADR-0030 / TAX-6 — the JOB side of the shared skill id space (ADDITIVE, SG-5).
    // `skill_phrases` = what the poster typed (free text, non-matchable, like
    // `description`); `skill_ids` = ONLY vector-layer-assigned closed-set ids from the
    // SAME canonicalize_skill pipeline the worker side uses (SG-3 — never free text,
    // never invented). Both default '[]' so every existing row/reader is untouched.
    // NOT a RANK input (invariant #4): the reach path never reads these — the
    // reach-engine guard test locks that. Rollback = flag off (ids stop being stored).
    skillPhrases: jsonb("skill_phrases").$type<string[]>().notNull().default(jsonArray),
    skillIds: jsonb("skill_ids").$type<string[]>().notNull().default(jsonArray),
    locationLabel: text("location_label"),
    description: text("description"),
    vacancyBand: text("vacancy_band").$type<VacancyBand>().notNull(),
    status: text("status").$type<JobPostingStatus>().notNull().default("draft"),
    // Ops trust review — an ADMIN/ops record, NOT a worker-facing claim. ADDITIVE, safe:
    // every existing row defaults to 'unverified' (no behaviour change). Only an ops
    // verify/reject action moves it; the payer read exposes only the boolean `verified`
    // (status === 'verified'). It was once meant to light a worker-visible "Verified job"
    // badge; owner ruling 2026-09-22 (#1651) is that the alpha makes NO trust claim to a
    // worker, so no worker read projects it (see the note in match-feed.repository.ts).
    // NOT a RANK input (invariant #4). Rollback = drop column (readers fail closed to unverified).
    verificationStatus: text("verification_status")
      .$type<JobPostingVerificationStatus>()
      .notNull()
      .default("unverified"),
    // #2566 - BadaBhai-only hide state, SEPARATE from status. A hidden posting keeps its
    // status (the payer still sees it in their list, marked "Hidden by BadaBhai") but leaves
    // every worker feed/search. Only an admin may set or clear it. `hidden_by` is an opaque
    // admin_users id, never resolved in a worker-facing read.
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    hiddenBy: uuid("hidden_by"),
    hiddenReasonCode: text("hidden_reason_code"),
    hiddenReasonText: text("hidden_reason_text"),
    // ── Matching V1 (migration 0054): job_postings becomes THE SERVED job entity ──
    // Owner ruling (CEO ratification 2026-07-30): the worker feed serves `job_postings`;
    // the legacy `jobs` table retires from the worker path. These columns are the fields
    // `jobs` carried that `job_postings` did not. ALL NULLABLE / DEFAULTED and purely
    // additive — every shipped ops/payer read is untouched, and a posting created before
    // this migration simply has no match ids (it reaches nobody, it does not crash).
    // `jobs` itself is NOT dropped, NOT renamed and NOT modified (invariant #8): the
    // D4 converter COPIES open rows across and closes the originals, and existing
    // `applications.job_id` rows keep pointing at them forever.
    //
    // PRIVACY: same contract as the columns above — `city` is a COARSE city bucket
    // (never an address), pay is an integer ₹ band, `shift`/`needed_by` are coarse
    // enums. No employer identity, ever.
    // Industry scope (`ind_*`). Matching never crosses industries. Nullable: a legacy
    // posting has none until an ops/payer edit or D3 sets it.
    industryId: text("industry_id"),
    // THE POSTING'S CANONICAL JOB DOMAIN (migration 0076) — the employer's answer to
    // "what trade is this?", and the key the recommended-skills read starts from:
    // `job_domain_id -> job_domain_skill -> skill`, one index probe, no AI.
    //
    // This is the first domain classifier `job_postings` has ever had. Before 0076 the
    // table carried no domain, no occupation and no trade column at all — only the
    // nullable `industry_id` above, which the API never writes and the serve path never
    // reads. Skill canonicalization consequently anchored EVERY posting to a hardcoded
    // "cnc-machining", which is exactly the fiction this column retires.
    //
    // NULLABLE WITH NO BACKFILL (§10 additive). Every existing posting reads NULL, and
    // NULL means "no domain selected" — the employer picker simply shows no
    // recommendations, which is the pre-0076 behaviour. It is never a hidden default;
    // nothing infers a domain for a legacy row.
    //
    // Mirrors `worker_profiles.job_domain_id`, deliberately: the same `jd_*` id space on
    // both sides of the match is the whole point of the canonical taxonomy. ON DELETE
    // NO ACTION (drizzle default) because a domain is deprecated, never deleted (SG-5).
    jobDomainId: text("job_domain_id").references(() => jobDomains.jobDomainId),
    // The 1..N (config `max_skills_per_posting`, 3 at launch) `mskill_*` ids the poster
    // actually asked for. TIER 1 = a worker holding one of these.
    matchSkillIds: jsonb("match_skill_ids").$type<string[]>().notNull().default(jsonArray),
    // match_skill_ids ∪ their `skill_related` neighbours — the full set a worker can be
    // reached through. TIER 2 = matched via a related skill only. DENORMALIZED on write
    // so the per-worker reconciliation is a single-table `reach_skill_ids ?| $workerSkills`
    // filter instead of a recursive join, served by `job_postings_reach_ops_gin` (jsonb_ops;
    // TD141 — the path_ops `job_postings_reach_gin` cannot serve `?|`). Recomputed whenever
    // match_skill_ids changes.
    // DELIBERATELY NOT the same thing as the ADR-0030 `skill_ids` column above: that one
    // is the vector-canonicalizer's descriptive tagging and is explicitly NOT a rank
    // input; these two are the V1 MATCH inputs and are deterministic (invariant #4).
    reachSkillIds: jsonb("reach_skill_ids").$type<string[]>().notNull().default(jsonArray),
    // The curated related skills the poster explicitly chose to DROP (migration 0121,
    // issue #1645). Until now an untick existed ONLY as a PATCH body read at
    // reach-resolution time, so unticks supplied when the draft was CREATED were lost by
    // the time it published — and the reach then silently widened past what the payer
    // chose. Storing them makes the draft carry the poster's full editorial decision.
    //
    // A REQUEST, NOT A RESULT. This is the raw ask; `resolveReachSet` still decides which
    // unticks are HONOURED (only a suggested related skill can be dropped, never a POSTED
    // one — Policy 10), and `reach_skill_ids` above remains the server-resolved net that
    // no client input can set directly. Defaults '[]' so every existing row is untouched.
    untickedRelatedIds: jsonb("unticked_related_ids")
      .$type<string[]>()
      .notNull()
      .default(jsonArray),
    // COARSE city bucket (e.g. "Pune") — mirrors `jobs.city`. NEVER an address.
    // `location_label` above stays as-is (free text); `city` is the matchable field.
    city: text("city"),
    // COARSE state bucket (e.g. "Maharashtra") — the second location filter `GET /jobs/search`
    // offers (#822). NEVER an address, and deliberately NOT parsed out of `location_label`:
    // that column is poster free text and could hold anything, so deriving a matchable field
    // from it would put unvalidated data where a filter trusts it.
    //
    // NULLABLE WITH NO BACKFILL, and that is the whole backward-compatibility argument
    // (§10 additive). Every existing row reads NULL, which the search filter treats as "does
    // not match a state query" rather than as a hidden default — so no posting silently
    // changes which searches it answers. A row gains a state only when a poster supplies one.
    state: text("state"),
    // Monthly pay band offered (INR, whole rupees — never paise). Mirrors `jobs`.
    payMin: integer("pay_min"),
    payMax: integer("pay_max"),
    // WHAT THE BAND MEANS (migration 0121, issue #1648) — mirrors `jobs.pay_type`.
    // "kitna haath me aayega" is the single most-asked question by a worker, and a band
    // with no stated meaning is a weak card. Closed set, COARSE: take-home, gross, or CTC.
    //
    // NULLABLE WITH NO BACKFILL and NO DEFAULT, deliberately. NULL means "the poster did
    // not state it" — never a hidden `gross`. Every posting that exists today reads NULL
    // and the worker card then shows the band with no pay-type pill, which is the app's
    // existing behaviour. Inventing a default would make the platform assert a net-vs-gross
    // claim nobody made, which is exactly the dishonesty this column exists to end.
    payType: text("pay_type").$type<JobPayType>(),
    // Coarse shift enum (mirrors jobs.shift). Non-PII.
    shift: text("shift").$type<JobShift>(),
    // When the job needs someone (mirrors jobs.needed_by). Non-PII.
    neededBy: text("needed_by").$type<JobNeededBy>(),
    // ── Worker-visible card content (migration 0116, issue #1561) ──
    // The CEO read of the Jobs deck: the card showed title/place/pay only because the
    // V1 feed/search projections had nothing else to carry — these columns exist on
    // the legacy `jobs` table only. Mirrored here so `job_postings` (the served entity
    // since the 0054 cutover) carries the same worker-visible content and
    // `db:convert:seed-jobs` can carry it across. ALL NULLABLE with NO backfill:
    // every existing posting reads NULL and every reader treats NULL as honest
    // absence (the client hides the row), so no posting changes shape silently.
    //
    // PRIVACY: same contract as the columns above — `area` is a COARSE locality
    // bucket (never an address); experience is year counts; benefits/requirements
    // are short PII-free strings. No employer identity, ever (ADR-0009 §2).
    // COARSE locality bucket (e.g. "Chakan"), mirrors `jobs.area`. NEVER an address,
    // and NEVER derived from `location_label` (poster free text, exempt from the PII
    // heuristic) — see the repository fallbacks that keep that wall.
    area: text("area"),
    // Experience window the job targets (years), mirrors `jobs`.
    minExperienceYears: integer("min_experience_years"),
    maxExperienceYears: integer("max_experience_years"),
    // Short PII-free benefit strings (e.g. "PF + ESI"), mirrors `jobs.benefits`.
    benefits: jsonb("benefits").$type<string[]>(),
    // Short requirement tags (e.g. "Fanuc control"), mirrors `jobs.requirements`.
    requirements: jsonb("requirements").$type<string[]>(),
    // ── The posting's ROLE (migration 0131, ADR-0036 addendum 2026-09-29) ──
    // Which declared worker-side role (`TRADE_FORM_KINDS_ALL`) the payer picked
    // for this posting — the classification the payer portal's picker and card preview read.
    //
    // DISPLAY / CLASSIFICATION ONLY. Never a match or rank input: `match_skill_ids` above
    // stays the only thing a posting is matched on (ADR-0036 §3), and nothing derives a
    // `job_domain_id` or a skill from this. Worker reads: `GET /feed` and the worker job detail
    // project it as the card's role ILLUSTRATION key (owner ruling 2026-10-05, ADR-0024
    // addendum), gated to the closed set or null; search does not. Never a predicate.
    //
    // NULLABLE WITH NO BACKFILL and NO DEFAULT: every existing posting, and every chat-
    // published one, reads NULL = "no role picked", never a guessed role. Closed by the
    // NULL-tolerant CHECK below, spelled out as a literal list because a migration is a
    // frozen record. PII-free: a closed enum of occupation slugs.
    roleKind: text("role_kind").$type<TradeFormKindName>(),
    // ── The trade-specific posting form (migration 0141, 16 live trades) ──
    // `trade_level` is ONE rung from the role's CEO launch-pack ladder ("Level needed"). It is
    // NEVER a match/reach input: a "Setter" posting must still reach every worker the match
    // skills reach. Since engine v1.1 (ADR-0061, CEO ruling 30 Oct 2026) it ORDERS the
    // applicant list of a 4-CNC-trade posting (meets → not confirmed → below, inside each trade
    // group) while `LEVEL_NEEDED_SORT_ENABLED` is on — sort only, never hide.
    //
    // `trade_answers` is the poster's selected chips, keyed by the role pack's question_key
    // and valued by option_key: `{ "controller_brand": ["fanuc"], … }`. The API validates
    // every key and option against the checked-in pack and derives `match_skill_ids` from
    // the match-affecting chips; this column keeps the full answer set so the employer's
    // candidate list can use facet chips without a second write path.
    //
    // NULLABLE WITH NO DEFAULT. NULL means "the poster stated none" — every pre-0141 row
    // and every client that has not adopted the trade form. An empty object would claim
    // they saw and skipped the questions.
    tradeLevel: text("trade_level"),
    tradeAnswers: jsonb("trade_answers").$type<Record<string, string[]>>(),
    // When the posting became worker-visible. The feed orders by this, NOT by
    // created_at, so a draft that sat for a week does not surface as a week-old job.
    // NULL = never published. D3 backfills it to created_at for non-draft rows.
    publishedAt: timestamp("published_at", { withTimezone: true }),
    // Boost window end (ADR-0013 economics, re-expressed on the served entity). NULL =
    // not boosted. A time, not a flag, so a boost expires without a sweep.
    boostedUntil: timestamp("boosted_until", { withTimezone: true }),
    // CUTOVER PROVENANCE (D4 idempotency). Set ONLY by `db:convert:seed-jobs` to the
    // `jobs.id` this posting was converted from; NULL for every natively-created posting.
    // The UNIQUE index below is what makes the converter a true no-op on re-run — a
    // second attempt to convert the same legacy job conflicts instead of duplicating it.
    // ON DELETE SET NULL: deleting a legacy job must never delete the live posting.
    sourceJobId: uuid("source_job_id").references(() => jobs.id, { onDelete: "set null" }),
    // ADR-0050 §4.1 (migration 0133) — marks a row as a DERIVED agency-job TWIN, written only
    // by the agency-twin sync. NULL on every native posting and on every D4 seed conversion:
    // a conversion also carries `source_job_id`, but its source is closed and the posting is
    // the entity, while a twin's source stays open and is the truth — `source_job_id` alone
    // cannot tell the two apart. Closed set (`'agency_job'`), pinned by
    // `job_postings_sync_source_chk`; `job_postings_twin_owner_chk` pins C2 (a twin is never
    // payer-owned and never unlinked). PII-free: a closed enum.
    syncSource: text("sync_source").$type<JobPostingSyncSource>(),
    // ── #2746 (migration 0162): who sees this job ──
    // `badabhai_workers` (every row before 0162, and every agency twin by
    // `job_postings_twin_audience_chk`), `rvm_students` (never on a BadaBhai worker path) or
    // `both`. The RVM part of a posting is gated by its row in `job_posting_institute_reviews`;
    // the BadaBhai part never waits for that review.
    audience: text("audience").$type<JobPostingAudience>().notNull().default("badabhai_workers"),
    // RVM targeting, empty = every branch / every course. Branch ids are RVM location ids
    // (Campus's `allowed_location_ids`), course ids are Scheduler course ids; labels live in
    // `rvm_targeting_options`. Only an RVM audience may carry targeting
    // (`job_postings_rvm_targeting_chk`). A review's narrowed lists replace these for students.
    rvmBranchIds: jsonb("rvm_branch_ids").$type<number[]>().notNull().default(jsonArray),
    rvmCourseIds: jsonb("rvm_course_ids").$type<string[]>().notNull().default(jsonArray),
    // ── ADR-0071 (migration 0201): the one job design (#3113) ──
    // The kind of job. The company OR an admin sets it; NULL = not given. Closed set
    // (`job_postings_employment_type_chk`), mirrors JOB_EMPLOYMENT_TYPES.
    employmentType: text("employment_type").$type<JobEmploymentType>(),
    // How candidates are interviewed. ADMIN-ONLY: no company route accepts it. `campus_drive`
    // IS the campus drive (there is no separate drive column). NULL = not set.
    interviewMode: text("interview_mode").$type<JobInterviewMode>(),
    // Where a walk-in or drive happens (free text, screened like the description). Only with a
    // `walk_in` / `campus_drive` mode (`job_postings_interview_address_chk`). ADMIN-ONLY.
    interviewAddress: text("interview_address"),
    // The interview or drive date and time, when known. ADMIN-ONLY.
    interviewAt: timestamp("interview_at", { withTimezone: true }),
    // Who created the job: the company, or BadaBhai staff on its behalf. Every row before 0201
    // reads `company`. Written at create time only (the staff route, the Campus move).
    postedBy: text("posted_by").$type<JobPostedBy>().notNull().default("company"),
    // The BadaBhai admin who created it, when `posted_by = staff`. No FK: `ops.ts` imports this
    // file (the `hidden_by` precedent). NULL on a job moved from Campus, whose staff member was a
    // Campus admin (kept in the move's ledger row).
    postedByStaffId: uuid("posted_by_staff_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // ADR-0037 — the live status this posting held before the owning payer was suspended,
    // so reinstatement restores it EXACTLY (`open` stays open, `paused` stays paused)
    // instead of guessing. Written only by the suspension cascade and cleared by the
    // reinstatement cascade; NULL at every other moment, so a non-NULL value on a row that
    // is not `suspended` is a bug, not a state.
    //
    // Reinstating to a hardcoded `open` would silently RESUME a posting the payer had
    // deliberately paused — publishing a job they took down, which is the one outcome a
    // suspension must not cause.
    previousStatus: text("previous_status").$type<JobPostingStatus>(),
    // ── Full-text search vector (migration 0089) — `GET /jobs/search` (#822) ──
    // GENERATED ALWAYS STORED from exactly the two NON-PII free-text columns the search
    // already matched (`role_title` at weight A, `skill_phrases` at weight B), via the
    // IMMUTABLE helper `job_postings_skill_phrases_text(jsonb)` the migration creates
    // first (jsonb set-returning functions cannot appear in a generated column directly).
    //
    // Config is 'simple' — case-fold + split, NO stemming and no stopword list. The
    // content is Hinglish Roman script ("Fanuc CNC machine operate karna"), which an
    // 'english' stemmer would corrupt on the Hindi half; 'simple' + prefix queries
    // (`to_tsquery('simple', $term || ':*')`) mirrors how the taxonomy ladder already
    // treats Roman-script Hindi inflection.
    //
    // NEVER `location_label`, `org_label` or `description`: employer identity stays off
    // every worker-visible structure (ADR-0024), and description was never searched.
    // The GIN index below turns the old seq-scanning ILIKE membership predicate into an
    // index probe while the deterministic relevance ladder (prefix < substring <
    // skill-phrase-only) stays byte-for-byte the same SQL CASE it always was — §3:
    // relevance is computed SQL, never a model score.
    //
    // Rollback (§10): DROP INDEX, then ALTER TABLE … DROP COLUMN "search_vec", then
    // DROP FUNCTION job_postings_skill_phrases_text(jsonb). No reader changes behaviour
    // until the repository predicate flips; dropping the column alone reverts search to
    // its pre-0089 shape.
    searchVec: tsvector("search_vec").generatedAlwaysAs(
      (): SQL =>
        sql`setweight(to_tsvector('simple', coalesce(${jobPostings.roleTitle}, '')), 'A') || setweight(to_tsvector('simple', job_postings_skill_phrases_text(${jobPostings.skillPhrases})), 'B')`,
    ),
  },
  (t) => [
    // Backs the ops list endpoint: filter by `status`, order by `created_at desc`.
    index("job_postings_status_created_at_idx").on(t.status, t.createdAt),
    // ADR-0037 — backs the suspend/reinstate cascade, which is `WHERE payer_id = $1 AND
    // status IN (...)`. `job_postings_payer_id_idx` below leads on payer_id but its second
    // column is created_at, so the status predicate is a filter, not a seek. A payer with
    // many postings is exactly the case where the cascade matters most.
    index("job_postings_payer_id_status_idx").on(t.payerId, t.status),
    // Backs the payer self-serve list (own postings, newest first): WHERE payer_id, status.
    index("job_postings_payer_id_idx").on(t.payerId, t.createdAt),
    // ── Matching V1 feed + reconciliation indexes ─────────────────────────────
    // THE FEED: WHERE status='open' ORDER BY published_at DESC. DESC in the index so the
    // scan is forward (no backward walk, no sort node).
    index("job_postings_feed_idx").on(t.status, t.publishedAt.desc()),
    // CONTAINMENT: `reach_skill_ids @> to_jsonb($skill)` (reach reconciliation's per-skill
    // join). jsonb_path_ops indexes ONLY `@>`, `@?` and `@@` — it is ~3x smaller than the
    // default opclass for exactly those, but it CANNOT serve the key-existence operators
    // `?`, `?|`, `?&`. The comment here once claimed it served the `?|` overlap below; it
    // never did (TD141).
    index("job_postings_reach_gin").using("gin", t.reachSkillIds.op("jsonb_path_ops")),
    // THE OVERLAP (TD141, migration 0127): `reach_skill_ids ?| $workerSkillIds` — "which
    // open postings can reach this worker?" — in reach reconciliation
    // (WorkerSkillsRepository), the #1240 search fallback and the ADR-0044 companion
    // (JobsRepository.searchOpenPostings). `?|` needs the DEFAULT jsonb_ops opclass, so
    // this second GIN exists alongside the path_ops one above rather than replacing it.
    index("job_postings_reach_ops_gin").using("gin", t.reachSkillIds),
    // FK-referencing column (migration 0076); Postgres does not auto-index it. Also
    // serves the ops/analytics read "all postings in this trade".
    index("job_postings_job_domain_id_idx").on(t.jobDomainId),
    // D4 idempotency: one posting per converted legacy job. NULLs are DISTINCT in
    // Postgres, so the thousands of natively-created postings never collide.
    uniqueIndex("job_postings_source_job_id_uq").on(t.sourceJobId),
    // THE SEARCH PROBE (migration 0089): `search_vec @@ to_tsquery('simple', $q)` in
    // JobsRepository.searchOpenPostings. GIN because the vector is large and the query
    // is membership-only — we never need ts_rank (the ladder is a plain CASE), so a
    // GiST would buy nothing.
    index("job_postings_search_gin").using("gin", t.searchVec),
    // Pin the banded vacancy to the 5 allowed values (mirrors VACANCY_BANDS).
    check(
      "job_postings_vacancy_band_chk",
      sql`${t.vacancyBand} IN ('1', '2-5', '6-10', '11-25', '25+')`,
    ),
    // Pin the lifecycle to the 5 allowed values (mirrors JOB_POSTING_STATUSES). `paused`
    // (B1) is a reversible open<->paused state, additive to the original draft/open/closed;
    // `suspended` (ADR-0037) is the system state the payer-suspension cascade writes.
    check(
      "job_postings_status_chk",
      sql`${t.status} IN ('draft', 'open', 'paused', 'suspended', 'closed')`,
    ),
    // ADR-0037 — `previous_status` describes a SUSPENSION and nothing else. Non-suspended
    // rows must carry NULL, so a stale value can never be restored onto a posting that was
    // legitimately closed or republished while the column was still set. Enforced in the DB
    // because both the suspend and reinstate writes are one-statement cascades: there is no
    // application-layer read to check it against.
    check(
      "job_postings_previous_status_chk",
      sql`(${t.status} = 'suspended') OR (${t.previousStatus} IS NULL)`,
    ),
    // Pin the trust review to the 3 allowed values (mirrors JOB_POSTING_VERIFICATION_STATUSES).
    check(
      "job_postings_verification_status_chk",
      sql`${t.verificationStatus} IN ('unverified', 'verified', 'rejected')`,
    ),
    // #2566 — hidden is ONE state, not four independent columns: either the posting is
    // visible (all four NULL) or an admin hid it and every part of the record is present.
    // Enforced in the DB so a partial write can never produce an unexplainable hidden row.
    check(
      "job_postings_hidden_state_chk",
      sql`(${t.hiddenAt} IS NULL AND ${t.hiddenBy} IS NULL AND ${t.hiddenReasonCode} IS NULL AND ${t.hiddenReasonText} IS NULL)
        OR (${t.hiddenAt} IS NOT NULL AND ${t.hiddenBy} IS NOT NULL AND ${t.hiddenReasonCode} IS NOT NULL AND ${t.hiddenReasonText} IS NOT NULL)`,
    ),
    // ── Matching V1 (0054): the pay/shift/timing sanity checks `jobs` already has ──
    // Mirrored verbatim so the served entity cannot hold data the retiring entity
    // would have rejected. All are NULL-tolerant (every column is nullable).
    check(
      "job_postings_pay_nonneg_chk",
      sql`(${t.payMin} IS NULL OR ${t.payMin} >= 0) AND (${t.payMax} IS NULL OR ${t.payMax} >= 0)`,
    ),
    check(
      "job_postings_pay_order_chk",
      sql`${t.payMin} IS NULL OR ${t.payMax} IS NULL OR ${t.payMax} >= ${t.payMin}`,
    ),
    check(
      "job_postings_shift_chk",
      sql`${t.shift} IS NULL OR ${t.shift} IN ('day', 'night', 'rotational')`,
    ),
    // Migration 0121 (#1648) — pin the pay-type claim to the 3 allowed values. NULL-
    // tolerant, because "not stated" is a first-class answer here, not a missing one.
    check(
      "job_postings_pay_type_chk",
      sql`${t.payType} IS NULL OR ${t.payType} IN ('in_hand', 'gross', 'ctc')`,
    ),
    check(
      "job_postings_needed_by_chk",
      sql`${t.neededBy} IS NULL OR ${t.neededBy} IN ('immediate', 'soon', 'flexible')`,
    ),
    // ── Migration 0116 (#1561): the experience sanity checks `jobs` already has ──
    // Mirrored verbatim so the served entity cannot hold a window the retiring entity
    // would have rejected. Both NULL-tolerant (every column is nullable).
    check(
      "job_postings_experience_nonneg_chk",
      sql`(${t.minExperienceYears} IS NULL OR ${t.minExperienceYears} >= 0) AND (${t.maxExperienceYears} IS NULL OR ${t.maxExperienceYears} >= 0)`,
    ),
    check(
      "job_postings_experience_order_chk",
      sql`${t.minExperienceYears} IS NULL OR ${t.maxExperienceYears} IS NULL OR ${t.maxExperienceYears} >= ${t.minExperienceYears}`,
    ),
    // Migration 0131 — the closed DECLARED vocabulary (`TRADE_FORM_KINDS_ALL`), spelled
    // out like `wri_identity_role_kind_chk` rather than referenced: a migration is a frozen
    // record. NULL-tolerant, because "no role picked" is every legacy and chat-published row.
    // A 22nd declared kind widens this list (and `jobs_role_kind_chk`) in the same change —
    // `migration-0131-job-role-kind.test.ts` reads this model and turns red until it does.
    // Migration 0139 (Track A #4): the 22nd kind is `cad_designer_3d`.
    // Migration 0142 (Phase 2 #6): the 23rd kind is `plc_automation_technician`.
    // Migration 0145 (Phase 2 #7): the 24th kind is `edm_wirecut_operator`.
    // Migration 0147 (Phase 2 #8): the 25th kind is `heat_treatment_technician`.
    // Migration 0149 (Phase 2 #10): the 26th kind is `production_supervisor`.
    // Migration 0151 (Phase 2 #11): the 27th kind is `foundry_forging_operator`.
    // Migration 0196 (CEO pack v2, #2999): kinds 28-63 are the 36 new trades.
    check(
      "job_postings_role_kind_chk",
      sql`${t.roleKind} IS NULL OR ${t.roleKind} IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer')`,
    ),
    // Migration 0133 (ADR-0050 §4.1) — the closed provenance set. NULL-tolerant: every native
    // posting and every D4 conversion is NULL.
    check(
      "job_postings_sync_source_chk",
      sql`${t.syncSource} IS NULL OR ${t.syncSource} = 'agency_job'`,
    ),
    // Migration 0133 (ADR-0050 §4.1, C2) — a twin is system-owned (payer_id NULL) and always
    // linked to its source job. Enforced in the DB so no writer, present or future, can mint
    // an agent-owned or orphaned twin.
    check(
      "job_postings_twin_owner_chk",
      sql`${t.syncSource} IS NULL OR (${t.sourceJobId} IS NOT NULL AND ${t.payerId} IS NULL)`,
    ),
    // Migration 0141 — the answer map is a MAP, never an array or a scalar. Values are
    // validated app-level against the role's checked-in pack (the trade-levels precedent:
    // promoting a rung or editing a pack must not need a migration).
    check(
      "job_postings_trade_answers_object_chk",
      sql`${t.tradeAnswers} IS NULL OR jsonb_typeof(${t.tradeAnswers}) = 'object'`,
    ),
    // Migration 0162 (#2746) — the closed audience set (mirrors JOB_POSTING_AUDIENCES).
    check(
      "job_postings_audience_chk",
      sql`${t.audience} IN ('badabhai_workers', 'rvm_students', 'both')`,
    ),
    // Migration 0162 — an agency twin is a BadaBhai-worker job, whatever its source says.
    check(
      "job_postings_twin_audience_chk",
      sql`${t.syncSource} IS NULL OR ${t.audience} = 'badabhai_workers'`,
    ),
    // Migration 0162 — targeting lists are arrays of the contract's shapes (branch: a positive
    // integer RVM location id, at most 50; course: a 1–64 character Scheduler id, at most 100),
    // and only an RVM audience carries any, so a BadaBhai-only row never holds stale targeting
    // that a later audience change would revive. A `["1"]` would silently never match `@> '[1]'`.
    check(
      "job_postings_rvm_targeting_chk",
      sql`jsonb_typeof(${t.rvmBranchIds}) = 'array' AND jsonb_array_length(${t.rvmBranchIds}) <= 50
        AND NOT jsonb_path_exists(${t.rvmBranchIds}, '$[*] ? (@.type() != "number" || @ < 1 || @.floor() != @)')
        AND jsonb_typeof(${t.rvmCourseIds}) = 'array' AND jsonb_array_length(${t.rvmCourseIds}) <= 100
        AND NOT jsonb_path_exists(${t.rvmCourseIds}, '$[*] ? (@.type() != "string" || !(@ like_regex "^.{1,64}$"))')
        AND (${t.audience} <> 'badabhai_workers' OR (${t.rvmBranchIds} = '[]'::jsonb AND ${t.rvmCourseIds} = '[]'::jsonb))`,
    ),
    // Migration 0201 (ADR-0071) — the closed sets of the one job design.
    check(
      "job_postings_employment_type_chk",
      sql`${t.employmentType} IS NULL OR ${t.employmentType} IN ('full_time', 'part_time', 'contract', 'internship')`,
    ),
    check(
      "job_postings_interview_mode_chk",
      sql`${t.interviewMode} IS NULL OR ${t.interviewMode} IN ('walk_in', 'campus_drive', 'remote')`,
    ),
    // An address only where people come in person, and never longer than the form allows.
    check(
      "job_postings_interview_address_chk",
      sql`${t.interviewAddress} IS NULL OR (${t.interviewMode} IN ('walk_in', 'campus_drive') AND char_length(${t.interviewAddress}) BETWEEN 1 AND 300)`,
    ),
    check("job_postings_posted_by_chk", sql`${t.postedBy} IN ('company', 'staff')`),
    // A company-posted job names no staff member. A staff-posted one may lack the id (a Campus
    // admin moved in by the switch-over), so the converse is not pinned.
    check(
      "job_postings_posted_by_staff_chk",
      sql`${t.postedBy} = 'staff' OR ${t.postedByStaffId} IS NULL`,
    ),
  ],
).enableRLS(); // RLS tracked in the model; carried by the migration (BL-26 parity fix)

/**
 * Who sees a posting (#2746). `badabhai_workers` is every posting before migration 0162 and
 * every agency twin; `rvm_students` never reaches a BadaBhai worker path; `both` reaches
 * BadaBhai workers at once and RVM students once the placement team approves it.
 */
export const JOB_POSTING_AUDIENCES = ["badabhai_workers", "rvm_students", "both"] as const;
export type JobPostingAudience = (typeof JOB_POSTING_AUDIENCES)[number];

/** ADR-0071 — the kind of job (Campus's `job_type`, same four values). */
export const JOB_EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "internship"] as const;
export type JobEmploymentType = (typeof JOB_EMPLOYMENT_TYPES)[number];

/**
 * ADR-0071 — how candidates are interviewed. `campus_drive` is the campus drive (Campus's
 * `interview_type = 'campus_rvm'`); there is no separate drive flag. Admin-set only.
 */
export const JOB_INTERVIEW_MODES = ["walk_in", "campus_drive", "remote"] as const;
export type JobInterviewMode = (typeof JOB_INTERVIEW_MODES)[number];

/** ADR-0071 — who created the posting. Every row before migration 0201 is `company`. */
export const JOB_POSTED_BY = ["company", "staff"] as const;
export type JobPostedBy = (typeof JOB_POSTED_BY)[number];

/**
 * Provenance of a DERIVED `job_postings` row (ADR-0050 §4.1). `agency_job` = the system-owned
 * twin of an agency `jobs` row. NULL (not a member) = a native or D4-converted posting.
 */
export const JOB_POSTING_SYNC_SOURCES = ["agency_job"] as const;
export type JobPostingSyncSource = (typeof JOB_POSTING_SYNC_SOURCES)[number];

// Alpha swipe-to-apply (ADR-0009) — seeded jobs + apply/skip records.
//
// A scoped early activation that sits beside Phase 1: a worker sees a small set
// of seeded jobs and applies or skips, producing the PII-free `feed.shown` /
// `application.submitted` / `application.skipped` events defined in ADR-0006.
// Strictly additive, backward-compatible (CLAUDE.md §2 invariant 8).
//
// PRIVACY (ADR-0009 §2): both tables are PII-free. `jobs` carries ZERO PII — no
// employer name/id, no contact/phone, no exact address/geo, no pay/salary (those
// are deferred Phase-2 economics, ADR-0009 §6). The ONLY join back to identity is
// `applications.worker_id` → `workers` (where PII already lives, RLS-locked). This
// creates no new PII surface.
// ---------------------------------------------------------------------------

/**
 * The 15+9 canonical trade keys (15 manufacturing alpha + 9 hospitality DRAFT).
 *
 * Now imported from @badabhai/taxonomy (TD31) — single source of truth.
 * The comment below documents the historical mirroring for audit purposes.
 *
 * MANUFACTURING (15, alpha; ADR-0009 §2 / OQ-2):
 *   cnc_operator, vmc_operator, cnc_vmc_setter, cnc_programmer, vmc_programmer,
 *   cad_designer, solidworks_designer, autocad_draftsman, quality_inspector,
 *   production_engineer, maintenance_technician, tool_room_technician,
 *   machine_operator, assembly_technician, fitter
 *
 * HOSPITALITY (9, second vertical; DRAFTED, pending RVM — NOT live):
 *   hosp_steward_waiter, hosp_commis_cook, hosp_room_attendant, hosp_front_office,
 *   hosp_fnb_captain, hosp_bartender, hosp_kitchen_steward, hosp_banquet_server,
 *   hosp_barista
 *
 * TD31 (shared taxonomy package) now provides the authoritative TradeKey type.
 * Keep this comment for historical context; the actual type is imported.
 */

/**
 * Job lifecycle — a seed job can be retired without deleting the row.
 *
 * `suspended` (ADR-0037) is the SYSTEM state written when the owning payer is suspended,
 * and cleared when they are reinstated. It exists so the cascade does not have to overload
 * `closed`, which is what an agency's own "pause" already maps to (pause == close on this
 * table) and which a reinstatement must NOT reopen — closing is the payer's decision and
 * survives a suspension.
 *
 * Unlike `job_postings` this table carries NO `previous_status`, and #1202 added a second
 * live state (`paused`) WITHOUT needing one. The note that used to stand here predicted the
 * opposite, so it is worth saying why it does not apply: it assumed the suspension cascade
 * freezes every live state, which is what `job_postings` does
 * (`inArray(status, ["open","paused"])`, hence its column). The cascade over THIS table
 * suspends `status = 'open'` only, and reinstatement moves `suspended -> open` only — so a
 * `paused` row is never touched by either leg and comes out of a suspension cycle still
 * paused. There is nothing to remember because nothing is forgotten.
 *
 * That is also the correct behaviour rather than a happy accident: ADR-0037 Decision 1
 * freezes a payer's LIVE inventory so it stops being served, and a paused job is already
 * not served — every worker-facing read requires `status = 'open'` positively.
 *
 * `paused` is USER-owned and reversible; `suspended` is SYSTEM-owned (ADR-0037). They must
 * never be conflated: overloading `suspended` for a user pause would make reinstatement
 * silently reopen a job its owner deliberately took down.
 */
export type JobStatus = "open" | "closed" | "suspended" | "paused";

/**
 * When the job needs someone — the demand-side availability signal the Reach RANK
 * core's `neededBy` consumes (ADR-0011; mirrors JobSpec.neededBy). Non-PII.
 */
export type JobNeededBy = "immediate" | "soon" | "flexible";

/**
 * Work-shift enum for the worker-visible job card (ADR-0024 addendum 2026-07-16).
 * Coarse, non-PII — never an employer identity signal.
 */
export type JobShift = "day" | "night" | "rotational";

/**
 * What a pay band MEANS (issue #1648). `in_hand` is the monthly take-home the worker
 * actually receives, `gross` is before deductions, `ctc` is the annualized cost-to-company
 * figure employers quote. COARSE and closed — three buckets, never a breakdown, never a
 * deduction schedule, and never anything that identifies an employer.
 *
 * There is NO default anywhere in the system. A band whose type is NULL renders with no
 * pay-type pill: the platform states only what a poster actually told it.
 */
export type JobPayType = "in_hand" | "gross" | "ctc";

/** Apply/skip decision. Mirrors the `applications` event family. */
export type ApplicationAction = "applied" | "skipped";

/**
 * Coarse, non-PII skip reason (no free text). Mirrors the `application.skipped`
 * event payload enum in @badabhai/event-schema (payloads.ts). NULL for applies.
 *
 * Now imported from @badabhai/taxonomy (TD31) — single source of truth.
 */

/**
 * Where the apply/skip originated. Mirrors the `application.submitted` event
 * payload `source_surface` enum in @badabhai/event-schema (payloads.ts).
 *
 * Now imported from @badabhai/taxonomy (TD31) — single source of truth.
 */

// jobs — seeded, coarse, NO employer PII. `id` is the opaque job_id in events.
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // One of the 15 alpha trade keys (taxonomy linkage, ADR-0009 OQ-2). Not a PII
    // employer reference — a generic trade classification.
    tradeKey: text("trade_key").$type<TradeKey>().notNull(),
    // Generic role title authored in the seed (e.g. "CNC Operator — Night Shift").
    // NEVER an employer name (ADR-0009 §2 privacy line).
    title: text("title").notNull(),
    // COARSE location — city only, non-PII (e.g. "Pune"). Never an address.
    city: text("city").notNull(),
    // COARSE locality bucket (e.g. "Pimpri-Chinchwad"), NOT an address. Nullable.
    area: text("area"),
    status: text("status").$type<JobStatus>().notNull().default("open"),
    // #2566 - the agency job's ops trust review, mirroring job_postings.verification_status.
    verificationStatus: text("verification_status")
      .$type<JobPostingVerificationStatus>()
      .notNull()
      .default("unverified"),
    // #2566 - BadaBhai-only hide state, separate from status (see job_postings).
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    hiddenBy: uuid("hidden_by"),
    hiddenReasonCode: text("hidden_reason_code"),
    hiddenReasonText: text("hidden_reason_text"),
    // ADR-0010 §Decision 0 (evolve-not-replace): the opaque "faceless-rails" SELLER
    // id — the payer (employer OR agent) who posted this job. ADDITIVE, NULLABLE, NO
    // FK, NO `payers` identity table, and NEVER an employer name or any employer PII.
    // It only ties a job to a billable payer for the unlock spine (ADR-0010 §D6);
    // PR #42 introduces the same column on its richer jobs entity — whichever lands
    // first owns it, the other consumes it. NEVER resolved to identity in any event
    // or log.
    payerId: uuid("payer_id"),
    // Denormalized on-row counter of applies received for this job (ADR-0009
    // swipe-to-apply). Each apply still emits its own `application.submitted` event;
    // this is just an integer rollup for the feed/UI. PII-FREE (a count, never a name).
    // Mirrors posting_plans.applicantsViewedCount style.
    applicantsReceived: integer("applicants_received").notNull().default(0),
    // ── Demand-side ranking signals (ADR-0011 Reach-on-real-jobs) ──────────────
    // Feed the RANK core's Pay/Experience/Availability factors when Reach serves
    // this job. ALL NULLABLE + additive (the engine neutral-defaults a null — a
    // blank never drops or penalizes anyone). PII-FREE: pay bands / year counts /
    // a coarse timing enum — never an employer or a worker identity. Role (trade_key)
    // and Distance (city) are already present above, so no column is needed for them.
    // Monthly pay band offered (INR, whole rupees — never paise).
    payMin: integer("pay_min"),
    payMax: integer("pay_max"),
    // WHAT THE BAND MEANS (migration 0121, issue #1648). Closed set, coarse, non-PII.
    // NULLABLE with NO backfill and NO default: NULL is "not stated", never a hidden
    // `gross`. See the twin column on `job_postings` for the full rationale.
    payType: text("pay_type").$type<JobPayType>(),
    // Experience window the job targets (years).
    minExperienceYears: integer("min_experience_years"),
    maxExperienceYears: integer("max_experience_years"),
    // When the job needs someone (coarse enum).
    neededBy: text("needed_by").$type<JobNeededBy>(),
    // ── Worker-visible job content (ADR-0024 addendum 2026-07-16) ──────────────
    // Shown VERBATIM to workers on the job card/detail. ALL NULLABLE + additive.
    // These strings MUST NEVER contain employer identity or contact info — no
    // employer/company names, phone numbers, emails, addresses, or URLs (the
    // seeder fail-closed guards this; ADR-0009 §2 privacy line still applies).
    // Short role/work description (a few sentences). Never an employer name.
    description: text("description"),
    // Coarse shift enum for the job card (day/night/rotational). Non-PII.
    shift: text("shift").$type<JobShift>(),
    // Short PII-free benefit strings (e.g. "PF + ESI", "Canteen").
    benefits: jsonb("benefits").$type<string[]>(),
    // Short requirement tags (e.g. "Fanuc control", "ITI / Diploma"). PII-free.
    requirements: jsonb("requirements").$type<string[]>(),
    // The job's ROLE (migration 0131) — the twin of `job_postings.role_kind`; see that column
    // for the full rationale. DISPLAY / CLASSIFICATION ONLY: `trade_key` above stays the agency
    // job's matching classifier (15 trade keys) and is untouched by this; `role_kind` is the
    // declared-kind display role. Nullable, no default, no backfill; NULL = "no role picked".
    roleKind: text("role_kind").$type<TradeFormKindName>(),
    // ADR-0050 §4.1 C4 (migration 0133) — the agency job's EXPLICIT match input: the closed
    // `mskill_*` ids an agent picked on the agency job form or ops set. `[]` = "not chosen
    // yet" (every pre-0133 row). Validated in the service against the active vocabulary and
    // capped by `match_config.max_skills_per_posting`, exactly like the posting form. NOT a
    // rank input and never inferred from `trade_key` / `TRADE_TO_MATCH_SKILL`: it feeds only
    // the agency twin's `job_postings.match_skill_ids`. PII-free: closed-set ids.
    matchSkillIds: jsonb("match_skill_ids").$type<string[]>().notNull().default(jsonArray),
    // ── The trade-specific agency posting form (migration 0141) ──
    // The same two facts a company posting states: a display-only rung and the poster's
    // pack-answer map. `trade_key` stays the agency job's classifier; these describe the
    // vacancy's trade requirements and are copied to its V1 twin. Both nullable — NULL is
    // "not stated", never a guessed rung or an empty set of answers.
    tradeLevel: text("trade_level"),
    tradeAnswers: jsonb("trade_answers").$type<Record<string, string[]>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Backs the worker feed + reach open-jobs queries: filter `status='open'`,
    // order by `created_at` (id tiebreak via the PK). Also serves the status filter.
    index("jobs_status_created_at_idx").on(t.status, t.createdAt),
    // Covers the feed filtering (TD66) to avoid unindexed scans on trade_key/city
    index("jobs_status_trade_city_created_at_idx").on(t.status, t.tradeKey, t.city, t.createdAt),
    // ADR-0037 — backs the payer-suspension cascade (`WHERE payer_id = $1 AND status = ...`).
    // `payer_id` had NO index at all: every agency-owned read and the cascade were seq scans.
    index("jobs_payer_id_status_idx").on(t.payerId, t.status),
    check("jobs_applicants_received_nonneg_chk", sql`${t.applicantsReceived} >= 0`),
    // Pay/experience are non-negative when present, and the max is not below the min.
    check(
      "jobs_pay_nonneg_chk",
      sql`(${t.payMin} IS NULL OR ${t.payMin} >= 0) AND (${t.payMax} IS NULL OR ${t.payMax} >= 0)`,
    ),
    check(
      "jobs_pay_order_chk",
      sql`${t.payMin} IS NULL OR ${t.payMax} IS NULL OR ${t.payMax} >= ${t.payMin}`,
    ),
    check(
      "jobs_experience_nonneg_chk",
      sql`(${t.minExperienceYears} IS NULL OR ${t.minExperienceYears} >= 0) AND (${t.maxExperienceYears} IS NULL OR ${t.maxExperienceYears} >= 0)`,
    ),
    check(
      "jobs_experience_order_chk",
      sql`${t.minExperienceYears} IS NULL OR ${t.maxExperienceYears} IS NULL OR ${t.maxExperienceYears} >= ${t.minExperienceYears}`,
    ),
    check(
      "jobs_needed_by_chk",
      sql`${t.neededBy} IS NULL OR ${t.neededBy} IN ('immediate', 'soon', 'flexible')`,
    ),
    check(
      "jobs_shift_chk",
      sql`${t.shift} IS NULL OR ${t.shift} IN ('day', 'night', 'rotational')`,
    ),
    // Migration 0121 (#1648) — mirrors `job_postings_pay_type_chk`. NULL-tolerant.
    check(
      "jobs_pay_type_chk",
      sql`${t.payType} IS NULL OR ${t.payType} IN ('in_hand', 'gross', 'ctc')`,
    ),
    // Migration 0131 — mirrors `job_postings_role_kind_chk` (the same 21 literals, same order).
    // Migration 0139 (Track A #4): the 22nd kind is `cad_designer_3d`.
    // Migration 0142 (Phase 2 #6): the 23rd kind is `plc_automation_technician`.
    // Migration 0145 (Phase 2 #7): the 24th kind is `edm_wirecut_operator`.
    // Migration 0147 (Phase 2 #8): the 25th kind is `heat_treatment_technician`.
    // Migration 0149 (Phase 2 #10): the 26th kind is `production_supervisor`.
    // Migration 0151 (Phase 2 #11): the 27th kind is `foundry_forging_operator`.
    // Migration 0196 (CEO pack v2, #2999): kinds 28-63 are the 36 new trades.
    check(
      "jobs_role_kind_chk",
      sql`${t.roleKind} IS NULL OR ${t.roleKind} IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer')`,
    ),
    // Migration 0133 (ADR-0050 §4.1) — the column is always a JSON array (`[]` or ids), never
    // a scalar or object a careless write could store.
    check("jobs_match_skill_ids_array_chk", sql`jsonb_typeof(${t.matchSkillIds}) = 'array'`),
    // #2566 — the agency job's own ops trust review, mirroring the posting's closed set.
    check(
      "jobs_verification_status_chk",
      sql`${t.verificationStatus} IN ('unverified', 'verified', 'rejected')`,
    ),
    // #2566 — hidden is ONE state: all four columns present together, or all NULL.
    check(
      "jobs_hidden_state_chk",
      sql`(${t.hiddenAt} IS NULL AND ${t.hiddenBy} IS NULL AND ${t.hiddenReasonCode} IS NULL AND ${t.hiddenReasonText} IS NULL)
        OR (${t.hiddenAt} IS NOT NULL AND ${t.hiddenBy} IS NOT NULL AND ${t.hiddenReasonCode} IS NOT NULL AND ${t.hiddenReasonText} IS NOT NULL)`,
    ),
    // Migration 0141 — the answer map is a MAP, never an array or a scalar.
    check(
      "jobs_trade_answers_object_chk",
      sql`${t.tradeAnswers} IS NULL OR jsonb_typeof(${t.tradeAnswers}) = 'object'`,
    ),
  ],
).enableRLS(); // RLS tracked in the model; carried by the migration (BL-26 parity fix)

// applications — the apply/skip record, PII-free. One decision per (worker, job).
//
// ── Matching V1 (migration 0056) — COEXIST, NEVER REPOINT ────────────────────
// The served entity moved from `jobs` to `job_postings`, so this table now carries TWO
// nullable job references and a CHECK that exactly one side is always present:
//   * `job_id`         — the LEGACY reference. Every alpha application keeps it. It is
//                        NEVER rewritten, NEVER backfilled, NEVER repointed.
//   * `job_posting_id` — the V1 reference. EVERY NEW decision writes this one.
// Repointing history would silently rewrite what a worker actually applied to; the ADR
// forbids it and so does invariant #8. The cost is one nullable column and one CHECK.
//
// `job_id` DROPPING NOT NULL is the one shipped-column change in the whole train. It is
// a RELAXATION (expand direction) — every existing row still satisfies it and every
// existing reader still sees a non-null value on every existing row. But see the
// migration header: once a single posting-only row exists, re-adding NOT NULL is no
// longer possible without deleting real applications. That is the one-way door.
//
// The SNAPSHOT columns (match_tier, skill_months, industry_months, last_worked_at,
// engine_version) are stamped AT DECISION TIME and never recomputed. They are the whole
// point of shipping this migration early: they are the doc's "only irreversible
// decision — history not captured on day one is gone permanently". A worker's skill
// months change; what they were when the payer ranked this applicant cannot be
// reconstructed later. `engine_version` makes an old row honestly readable under a
// future rank rule instead of silently re-interpreted under it.
//
// PRIVACY: still PII-FREE. The snapshot is integers, a date, a smallint and a version
// string — no name, phone, or employer.
export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // LEGACY reference — nullable since 0056 (see the header note). Not deprecated:
    // it is the permanent, correct pointer for every pre-V1 application.
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    // V1 reference — the served entity. Every new decision writes this.
    jobPostingId: uuid("job_posting_id").references(() => jobPostings.id, {
      onDelete: "cascade",
    }),
    // The ONLY join back to identity; PII stays in `workers` (RLS-locked).
    workerId: uuid("worker_id")
      .notNull()
      .references(() => workers.id, { onDelete: "cascade" }),
    action: text("action").$type<ApplicationAction>().notNull(),
    // Populated ONLY when action='skipped' (enforced by the CHECK below); NULL for
    // applies. Coarse enum — no free text (PII-free).
    reason: text("reason").$type<SkipReason>(),
    sourceSurface: text("source_surface").$type<SourceSurface>().notNull().default("feed"),
    // The seed display position the action was taken from; nullable.
    rank: integer("rank"),
    // ── V1 RANK SNAPSHOT — stamped once, at decision time, never recomputed ──────
    // 1 = matched a skill the poster asked for · 2 = matched via a related skill.
    matchTier: smallint("match_tier"),
    // The worker's bucketed months on the skill that earned the tier, AS OF this apply.
    skillMonths: integer("skill_months"),
    // The worker's calendar months in the posting's industry, AS OF this apply.
    industryMonths: integer("industry_months"),
    // Recency input for the rank rule: when the worker last worked the matched skill.
    lastWorkedAt: date("last_worked_at"),
    // Which rank rule produced the numbers above (match_config.engine_version, "v1.0").
    // Without it, a v2 reader silently re-interprets v1 rows under v2 semantics.
    engineVersion: text("engine_version"),
    // ── ENGINE v1.1 "LEVEL NEEDED" (migration 0153, CEO ruling 30 Oct 2026, ADR-0061) ─────
    // The worker's Middle-Way rung on the skill he was reached through, and its confirm bit,
    // AS OF this apply — frozen with the rest of the snapshot, so a worker who edits his level
    // later never moves on a list the company already saw (E16). NULL = no rung stated, or an
    // application from before 0153 — both sort as "level not confirmed" on a level post.
    // PII-free: a closed rung key and a boolean.
    tradeLevel: text("trade_level"),
    levelConfirmed: boolean("level_confirmed"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Idempotency / natural key: at most one decision per (worker, job). Makes
    // apply/skip a safe upsert — last-write-wins via ON CONFLICT (worker_id,
    // job_id) DO UPDATE (ADR-0009 §2). Also serves worker_id-leading ops lookups
    // ("decisions per worker"), so no separate worker_id index is needed.
    // Postgres NULLS DISTINCT means the new posting-only rows (job_id IS NULL) never
    // collide here, so this shipped constraint keeps working untouched.
    uniqueIndex("applications_worker_job_uq").on(t.workerId, t.jobId),
    // Ops read: applicants per job.
    index("applications_job_id_idx").on(t.jobId),
    // Partial index for feed exclusion (TD73): quickly find applied jobs per worker
    index("applications_applied_idx")
      .on(t.workerId, t.jobId)
      .where(sql`${t.action} = 'applied'`),
    // `reason` is only valid on a skip (NULL otherwise).
    check("applications_reason_chk", sql`${t.reason} IS NULL OR ${t.action} = 'skipped'`),
    // ── Matching V1 (0056) ────────────────────────────────────────────────────
    // E15: one application per (worker, posting). PARTIAL so it applies only to V1 rows
    // and leaves the millions of legacy job_posting_id-NULL rows entirely out of the
    // index (small) — and so it can never collide with the legacy unique above.
    uniqueIndex("applications_worker_posting_uq")
      .on(t.workerId, t.jobPostingId)
      .where(sql`${t.jobPostingId} IS NOT NULL`),
    // The V1 feed's applied-exclusion ("don't show me what I already applied to"), the
    // job_posting_id twin of applications_applied_idx above.
    index("applications_applied_posting_idx")
      .on(t.workerId, t.jobPostingId)
      .where(sql`${t.action} = 'applied' AND ${t.jobPostingId} IS NOT NULL`),
    // THE PAYER'S APPLICANT LIST, in rank order, straight out of the index — the exact
    // ORDER BY the rank rule specifies (tier, then skill months, then industry months,
    // then recency, then arrival, then id as the total-order tiebreak). Partial on
    // action='applied' because a skip is never ranked. `id` last makes the order TOTAL,
    // so keyset pagination cannot skip or repeat a row.
    index("applications_rank_idx")
      .on(
        t.jobPostingId,
        t.matchTier,
        t.skillMonths.desc(),
        t.industryMonths.desc(),
        t.lastWorkedAt.desc(),
        t.createdAt.desc(),
        t.id,
      )
      .where(sql`${t.action} = 'applied'`),
    // BP-1 — the admin applications keyset (see workers_admin_keyset_idx). The unfiltered
    // and worker/action-filtered admin lists all order by this; the posting-scoped read is
    // already served by applications_rank_idx / applications_job_id_idx.
    index("applications_admin_keyset_idx").on(t.createdAt.desc(), t.id.desc()),
    // Exactly one job reference must be present. This is what makes "coexist" a DB
    // guarantee instead of a convention: a row with neither pointer cannot be written.
    check(
      "applications_job_ref_chk",
      sql`(${t.jobId} IS NOT NULL) OR (${t.jobPostingId} IS NOT NULL)`,
    ),
    // The snapshot tier shares the closed domain of job_reach.match_tier. NULL-tolerant:
    // every legacy row, and any V1 row written before a tier was resolvable, is NULL.
    check("applications_match_tier_chk", sql`${t.matchTier} IS NULL OR ${t.matchTier} IN (1, 2)`),
    // Month counts are durations; a negative one is always a bug, never data.
    check(
      "applications_snapshot_months_nonneg_chk",
      sql`(${t.skillMonths} IS NULL OR ${t.skillMonths} >= 0) AND (${t.industryMonths} IS NULL OR ${t.industryMonths} >= 0)`,
    ),
  ],
).enableRLS(); // RLS tracked in the model; carried by the migration (BL-26 parity fix)
