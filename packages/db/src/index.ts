/**
 * @badabhai/db — Drizzle schema + client for BadaBhai's Supabase Postgres.
 *
 * - Schema/tables + row types: re-exported here and from "@badabhai/db/schema".
 * - Client: `createDbClient` (DI) / `getDb` (scripts).
 */
export * from "./schema";
export * from "./client";
export * from "./credit-packs";
// #2749 — the wallet as expiring lots: the ONE implementation of every balance move (unlock
// debit, packs, settle, admin and free-tier grants, the expiry sweep). Exported because the api
// and the `db:grant:free-tier` script here must both use it; a second copy would let the
// balance, the lots and the ledger drift apart.
export * from "./credit-wallet";
// #2750 item 9 — credits returned with the next real pack.
export * from "./credit-pack-return";
export * from "./crypto";
// The one ordering that decides which `worker_profiles` row IS a worker's profile. Exported
// because the readers are spread across apps/api repositories AND the D2 backfill in this
// package — seven call sites that previously each had their own answer, one of them with no
// ORDER BY at all.
export * from "./current-profile";
// #2746 — the one SQL spelling of "a BadaBhai worker may see this posting" (`job_postings.audience`).
// Exported because the worker reads live in apps/api and the reach materialization lives here;
// both must test the same membership, and a second spelling is how an RVM-only job leaks.
export * from "./job-visibility";
// #3285 — a company's admin approval: who may publish, and the one SQL spelling of "this company's
// jobs are hidden" (rejected / suspended) the worker and student reads put beside the audience.
export * from "./company-approval";
// #2891 — the one writer of a Campus-origin posting's worker-visibility hold.
export * from "./job-worker-visibility";
// #2746 — the one content hash and the one "approved for RVM students" predicate. The payer and
// admin reads use them now; the Campus approval and the student-facing read will, so one copy.
export * from "./job-review";
// #2753 item 2 — a trade form's experience band as a `worker_skill` input, and the typed-tenure
// reader it shares with the form's own gates. Exported because the live rebuild (apps/api) and
// `db:backfill:worker-skills` (here) must read the same answer with the same SQL and the same rule.
export * from "./form-tenure";
export * from "./stated-tenure";
export * from "./typed-tenure";
// The family fallback chain. Its own header says it exists so "Phase 7's production
// QuestionPackService" can make this decision without a database — which requires that the
// service can actually IMPORT it. Unexported, the guarantee it offers (one decision, SQL-parity
// tested) is unreachable, and every consumer reimplements the chain instead.
export * from "./question-pack-resolver";
// The RFS vocabulary a `target_kind: "rfs"` question may write into. Exported because the
// orchestrator keys its capture-time normalizers on these same ids.
export * from "./rfs-vocabulary";
// The L0/L1 eval harness. Exported so `apps/api` can assert PARITY between the number this
// harness publishes and what `OccupationIndexService` actually does - see
// `occupation-retrieval-parity.test.ts`. Nothing on a request path imports it.
export * from "./occupation-retrieval-eval";
// The corpus that harness is built from, with the alias overlay merged in. Exported for the same
// reason and with the same caveat: `apps/api`'s `family-chip-labels.test.ts` builds the REAL
// snapshot from it to hold every served chip to the display-script rule (#1679). Named rather
// than `export *`: the module's other exports are seeder internals nobody outside this package needs.
export { resolveJobDomainCorpus, type ResolvedJobDomain } from "./job-domain-corpus";
// The chat-road fill ruler: the field universe + the pure per-road aggregation. Exported so
// `apps/api` can hold the fact half of the field list to `WORKER_FACT_IDS` (the named mirror in
// `chat-fill-coverage.ts` cannot import it) and so the Phase 3 settled-vs-missing view can reuse
// the SAME field list rather than typing a second one. Nothing on a request path imports it.
export * from "./chat-fill-coverage";
// The authored question-pack corpus reader + its validator. Exported for the SAME reason as the
// eval harness above and with the same caveat: nothing on a request path imports it. `apps/api`
// needs it to generate the reply-closure manifest — the enumeration of every string the engine can
// speak — from the real packs rather than from a fixture, and a manifest built from a fixture
// would pre-render audio for questions no worker is ever asked.
export * from "./question-pack-corpus";

// ── The skill-discovery review layer (migration 0093) ──────────────────────────────────────
//
// Exported because `apps/api`'s admin review surface is the ENFORCEMENT POINT for three rules
// that live only in TypeScript and nowhere in the database:
//
//   * `canTransition` — TERMINAL MEANS TERMINAL. No CHECK in 0093 stops an `approved_map` row
//     being UPDATEd back to `needs_review`; this table is the only thing that does. A service
//     that cannot import it has to restate the ladder, and a second copy of a transition table
//     is how "re-deciding" quietly starts re-scoping a decision to a corpus the human never saw.
//   * `statusForDecision` — the ONE place decision → status lives. Unexported, every caller
//     switches on its own strings and the API and the pipeline drift on what "merge" means.
//   * `assertProvenanceIntact` / `PROVENANCE_FIELDS` — the frozen-field list, in digest order.
//     A decision path that cannot call it can only *promise* it did not move provenance.
//   * `reviewTierFrom` — the tier rule over the TWO FACTS it reads, rather than over a whole
//     candidate. The admin queue cannot hold a candidate: a page has no match rows on it (the
//     strong-match fact is an `exists` subquery precisely so a join cannot multiply the page), and
//     the metrics tile holds only per-`phrase_class` counts. Without this signature the queue had
//     to force a fabricated object through `as unknown as SkillCandidateRecord` — right answer,
//     wrong shape, and the compiler stopped being able to check the one call that mattered.
//   * `candidateAliasTexts` — the alias set a `create` approval would mint, needed by the review
//     screen BEFORE the decision exists. `approvedCandidateToCorpusSkill` refuses any status but
//     `approved_create`, correctly, so the preview used to forge that status to get past its own
//     gate. Both now call this; the preview and the mint cannot disagree.
//
// A NAMED BLOCK, NOT `export *`, for two measured reasons: `skill-discovery-candidate.ts:64`
// re-exports five unions that `./schema` above already owns (a star would be TS2308), and
// `skill-discovery-plan.ts:805` re-exports `PhraseClass`/`ClassifierRule` from the classify
// module (a second star would collide with itself). Symbols are added here as consumers need
// them; nothing below is on a request path except the decision guards.
export {
  CANDIDATE_ACTIONS,
  CANDIDATE_SOURCE_TYPES,
  CANDIDATE_STATUSES,
  HUMAN_DECIDED_STATUSES,
  MACHINE_WRITABLE_STATUSES,
  PROVENANCE_FIELDS,
  TERMINAL_STATUSES,
  approvedCandidateToCorpusSkill,
  assertDryRunSafe,
  assertProvenanceIntact,
  canTransition,
  candidateAliasTexts,
  candidateId,
  provenanceDigest,
  sealCandidate,
  statusForDecision,
  validateCandidate,
} from "./skill-discovery-candidate";
export type {
  CandidateMatch,
  CandidateProblem,
  CandidateProblemCode,
  CandidateSource,
  ProvenanceField,
  SkillCandidateRecord,
} from "./skill-discovery-candidate";
export {
  prioritize,
  reviewPriority,
  reviewTier,
  reviewTierFrom,
  tierCounts,
} from "./skill-discovery-plan";
export type { ReviewTier } from "./skill-discovery-plan";
export { STRONG_MATCH_RELATIONS, isStrongRelation } from "./skill-discovery-match";
export type { MatchRelation } from "./skill-discovery-match";
export { CLASSIFIER_RULES } from "./skill-discovery-classify";

// ── The review-queue BATCHING rule ─────────────────────────────────────────────────────────
//
// `groupFacts` exists beside `groupCandidates` for the same reason `reviewTierFrom` exists beside
// `reviewTier`: the admin queue cannot build whole records. A `SkillCandidateRecord` carries its
// `sources` and `matches`, and materialising 6,673 of them to compute a handful of counts would
// mean reading every source row and every match row in the table.
//
// Until this was exposed, the console had two options and picked the honest one — it DEGRADED to
// grouping by `trade_family` alone, within a single server page, and said so in its own header:
// "reimplementing that algorithm client-side is 'server authority' CLAUDE.md invariant #9
// forbids". It was right, and these are what let a server endpoint replace that.
export {
  anchorFor,
  groupCandidates,
  groupFacts,
  groupingReduction,
} from "./skill-discovery-groups";
export type { GroupingFacts, ReviewGroup } from "./skill-discovery-groups";

// ── The taxonomy WRITE-SURFACE audit (repo-wide) ────────────────────────────────────────────
//
// Exported because the property it measures is not a `packages/db` property. "No request path can
// author the matching vocabulary" is a claim about `apps/api`, and `apps/api` is where it has to
// be assertable — `taxonomy-write-surface.test.ts` consumes exactly these three symbols.
//
// IT IS HERE RATHER THAN BEHIND A `./lifecycle-writer-scan` SUBPATH because `apps/api` compiles
// with a `moduleResolution` that does not read the `exports` map (TS2307 on the subpath, with the
// compiler itself pointing at the `.d.ts` it could see but not resolve). A subpath that only some
// consumers can import is worse than a barrel entry every consumer can.
//
// AND THE ALTERNATIVE WAS A SECOND SCANNER, which is what was there first and what makes this
// worth the barrel space. Two detectors disagreed within a day and in the direction that matters:
// the shared one matched only the `dsql` tag that `packages/db` uses, so pointed at `apps/api` —
// which imports drizzle's `sql` under its own name — it read 437 files and reported ZERO writers.
// A clean bill of health from a scanner that could not read the syntax in front of it.
//
// These are filesystem readers, safe to import from a test and never called on a request path.
export {
  SPINE_TABLES,
  SPINE_WRITER_ROOTS,
  crossVocabularyWriters,
  scanWriters,
  scanWritersAcross,
  sourceFiles,
  spineSourceFiles,
  stripComments,
  workspacesDependingOnDb,
} from "./lifecycle-writer-scan";
export type { SpineTable, SpineWriterRoot, WriterScan } from "./lifecycle-writer-scan";
export type { ClassifierRule, PhraseClass } from "./skill-discovery-classify";

// The Matching V1 demo's "who is a demo worker" definition (owner ruling 2026-10-06): the reserved
// demo phone block plus an owner allow-list file. Exported so every demo surface (the demo seed's
// `--reset-live-worker`, the engine view) gates on the SAME rule. Pure, dependency-free.
export {
  DEMO_PHONE_PATTERN,
  DEMO_PHONE_PREFIX,
  E164_PATTERN,
  RESERVED_TEST_PHONE_PATTERN,
  isDemoWorkerPhone,
  parseAllowPhones,
} from "./demo-phones";

// ADR-0050 — the agency-job V1 twin's shared core (#1957). Exported because the api's sync queue
// and its `db:sync:agency-twins` CLI (apps/api) must run the SAME plan, diff and write, and the
// api's posting publish runs the same `job_reach` materialization statement.
export * from "./agency-twin";
// #2887 — the bulk student move: the hidden-student SQL the reach and search statements splice in.
export * from "./student-visibility";
// The ops TARGET guard (DATABASE_URL decides, not NODE_ENV). Exported so a runner that lives in
// `apps/api` — ADR-0050's `sync-agency-twins` CLI — is held to the SAME production-write rule as
// every `db:*` runner here, rather than restating it. Pure; no IO.
export {
  enforceOpsGuard,
  PRODUCTION_WRITE_ENV,
  PRODUCTION_WRITE_FLAG,
  type EnforcedOpsGuard,
} from "./ops-guard";
// ADR-0053 (PAY-DB-01) — the payer org tenancy census (`db:audit:org-tenancy`), the queries and
// the flip gate only. Exported so the api's CI DB gate (`org-tenancy-census.db.test.ts`) can run
// it against seeded breaches (ORG_TENANCY_PLAN §5 item 6). Read-only, never called on a request
// path, and side-effect free at import (the CLI wrapper is `audit-org-tenancy.ts`, not exported).
export {
  CENSUS_QUERIES,
  censusCount,
  flipGate,
  runCensus,
  type CensusQuery,
  type CensusResult,
  type CensusRule,
} from "./org-tenancy-census";

// R74 (owner ruling 2026-11-04) — the synthetic-workforce seed's id namespace. Exported so the api
// can badge a seeded worker as a SAMPLE candidate and refuse to unlock one, from the same
// definition the seed writes with. Pure; no IO.
export {
  isSampleWorkerId,
  sampleWorkerIdLikePatterns,
  samplePayerIdLikePatterns,
  samplePostingIdLikePatterns,
  WORKFORCE_ID_PREFIX,
  workforceUuid,
} from "./sample-workers";

// B2 (#2555) — the cost-ledger backfill planner. Exported so the api's CI DB gate can run
// it against seeded completions (idempotency + re-tag counts). Side-effect free at import
// (the CLI wrapper guards on argv).
export {
  applyCostLedgerBackfill,
  planCostLedgerBackfill,
  type CostLedgerBackfillPlan,
} from "./backfill-0158-cost-ledger";

// #3014 - the Campus held list and coverage reads (names and counts only), and the release read
// for code outside the API app.
export {
  CAMPUS_POSTING_CREATED_AUDIT_ACTION,
  readCampusJobRoleCounts,
  readOpenJobsBySkill,
  readPostingEnabledKinds,
  readRvmStudentGroups,
} from "./campus-coverage-reads";
