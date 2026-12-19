/**
 * "Is this database ready for the code on `main`?" — one read-only question, one command.
 *
 * ===========================================================================
 * WHY THIS EXISTS
 * ===========================================================================
 * On 2026-08-19 production was running code from `9bb12992` against a database without
 * migration `0078`. Every write to `unresolved_phrase` had been failing since the first deploy
 * after that merge: the interview path swallows the error by design (`identify.service.ts`
 * logs "the interview is unaffected"), so nothing was on fire and nothing was in an alert —
 * the platform simply stopped recording the growth signal that table exists to collect, and
 * `POST /skills/unresolved` and `POST /occupation/unresolved` returned 500 to anyone who
 * called them.
 *
 * Every individual control worked. The migration was correctly marked APPLY BEFORE DEPLOY, the
 * header explained why, `MIGRATIONS.md` listed it. What was missing was any way to ASK a
 * database whether it had it. `drizzle.__drizzle_migrations` does not answer that question
 * usefully — its row count does not line up with the repo's file count (76 vs 79 here, because
 * earlier migrations were baselined), so "76 applied" reads as alarming and means nothing. The
 * only reliable question is whether the OBJECTS the deployed code dereferences exist.
 *
 * ===========================================================================
 * WHAT GOES IN THE MANIFEST
 * ===========================================================================
 * Not every object — that would be a schema differ, and drizzle already owns that job. Only
 * objects where **code on `main` names the object unconditionally**, so a database without it
 * produces a runtime failure rather than a dormant feature. That is exactly the set for which
 * "apply before deploy" is the correct instruction, which is why each entry records the
 * migration, the code path, and what the failure looks like from outside.
 *
 * An entry earns its place by answering: if this is missing and we deploy, what breaks and how
 * would we find out? If the answer is "nothing" the migration is not apply-before-deploy and
 * does not belong here.
 */

/** One object the deployed code requires, and the consequence of its absence. */
export interface SchemaRequirement {
  /** Stable id, used in output and in tests. */
  readonly id: string;
  /** The migration that introduces it. */
  readonly migration: string;
  /** `table` | `column` | `constraint` | `index` | `rls`. */
  readonly kind: "table" | "column" | "constraint" | "index" | "rls";
  readonly table: string;
  /** Column name for `column`, constraint/index name otherwise. Unused for `table`. */
  readonly object?: string;
  /**
   * `kind: "index"` only — the shape the audit checks the indexdef against (see
   * `indexShapeMatches`). A partial-unique index has no `pg_constraint` row, so
   * existence alone is asked of `pg_indexes.indexdef`, never of `pg_constraint`.
   */
  readonly indexShape?: IndexShape;
  /** The code that names it unconditionally. */
  readonly requiredBy: string;
  /** What an operator would see if it is missing. */
  readonly failureMode: string;
}

/**
 * R39 — the three tables migration 0082 re-locks, and why they are here at all.
 *
 * THESE ARE NOT "CODE WILL 500 WITHOUT THEM" ENTRIES, and that is the same exception the 0080
 * RLS entry already makes. The manifest's usual bar is "code on `main` names this object
 * unconditionally"; an RLS entry fails that bar by construction, because a missing lock breaks
 * nothing an operator can see. It earns its place the other way round: the failure is SILENT and
 * permanent, so an audit is the ONLY thing that would ever report it.
 *
 * WHY 0048 IS NOT ENOUGH. 0048 declares FORCE and all four REVOKEs for exactly these three
 * tables, and 0048 is RECORDED in the journal — yet on production the grants are still there.
 * The table bodies were applied out-of-band, Supabase's default privileges granted the Data-API
 * roles at CREATE time, and the REVOKE tail never ran. `adopt-migrations.ts` then recorded 0048
 * as applied after a full-depth check of tables, columns, indexes, constraints and RLS
 * enable/force — a check that does not look at GRANTS. So the one tool positioned to catch this
 * passed it. 0082 re-states the lock and these entries make the state askable.
 *
 * WHY ONLY THREE OF THE SEVEN HERE. `agency_profiles`, `employer_profiles`,
 * `payer_capabilities` and `payer_member_invites` were GAP-DB-21 — production-only, in NO
 * migration and NO schema file — so a manifest entry would have reported MISSING on every
 * correctly-migrated fresh database, inverting the question this file exists to answer. The
 * owner ruled on 2026-08-20 to model them, and `0084` now creates and locks them everywhere, so
 * they get their own entries below under that migration rather than this one.
 */
const R39_LOCKED_BY_0082: readonly { readonly table: string; readonly holds: string }[] = [
  {
    table: "agency_kyc",
    holds:
      "PAN and bank-account ciphertext plus a keyed HMAC — the highest-sensitivity financial PII " +
      "on the platform (ADR-0022 Amdt 2, ADR-0004 discipline)",
  },
  {
    table: "agency_payout_accruals",
    holds:
      "the commission accrual ledger — ₹ amounts and opaque ids, of which source_unlock_id is one hop from a worker",
  },
  {
    table: "agency_payout_requests",
    holds: "payout requests — ₹ amounts, opaque ids and a status enum",
  },
];

/**
 * WHICH MIGRATION CREATES A TABLE — which is what decides whether its absence is a failure.
 *
 * `declared-by-0048` tables exist wherever `0048` has run. `declared-by-0084` were GAP-DB-21:
 * they existed on production and in NO migration and no schema file, so `0082` could only reach
 * them inside a guarded `DO $$` block and their absence elsewhere was the CORRECT state. The
 * owner ruled on 2026-08-20 to keep and MODEL them, and `0084` now creates them everywhere.
 *
 * The tolerance for absence is deliberately KEPT for that half, because it is still right for a
 * database that has not applied `0084` yet — production had these tables before it and every
 * other environment gets them from it. What changed is that absence is now temporary and
 * fixable rather than permanent and expected.
 */
export type R39Class = "declared-by-0048" | "declared-by-0084";

export interface R39Table {
  readonly table: string;
  readonly cls: R39Class;
}

/**
 * THE SEVEN, in the order `0082` locks them — the single source for every consumer.
 *
 * This list lives here rather than beside the rehearsal runner because it now has three
 * readers that must not drift apart: `verify-rls-lock.ts` (rehearses the statements),
 * `migration-adoption.ts` (verifies `0082`'s EFFECTS, because its Section B is dynamic SQL that
 * cannot be read off the file), and this file's own manifest, which can only name the three
 * that a fresh database is guaranteed to have.
 */
export const R39_TABLES: readonly R39Table[] = [
  { table: "agency_kyc", cls: "declared-by-0048" },
  { table: "agency_payout_accruals", cls: "declared-by-0048" },
  { table: "agency_payout_requests", cls: "declared-by-0048" },
  { table: "agency_profiles", cls: "declared-by-0084" },
  { table: "employer_profiles", cls: "declared-by-0084" },
  { table: "payer_capabilities", cls: "declared-by-0084" },
  { table: "payer_member_invites", cls: "declared-by-0084" },
];

const R39_RLS_REQUIREMENTS: readonly SchemaRequirement[] = R39_LOCKED_BY_0082.map(
  ({ table, holds }) => ({
    id: `0082-${table.replace(/_/g, "-")}-rls`,
    migration: "0082_rls_lock_seven_tables",
    kind: "rls" as const,
    table,
    requiredBy:
      "no code path — this is the platform-wide table-DEFAULT lock (TD20). 0048 declares it for " +
      "this table and its REVOKE tail never reached production, so the grant, not RLS, is what " +
      "governs `service_role` here: that role has rolbypassrls = true, which means RLS does not " +
      "apply to it at all and an open grant is an open table",
    failureMode:
      `SILENT and permanent. ${table} holds ${holds}. It is empty today, so nothing is exposed ` +
      "yet — the exposure begins with the first row written, and no surface degrades to announce " +
      "it. Only db:audit:rls or this audit will ever say so",
  }),
);

/**
 * The four GAP-DB-21 tables, now that `0084` creates them everywhere.
 *
 * They could not be listed while they existed on production alone — the entry would have read
 * MISSING on every correctly-migrated fresh database. `0084` removes that asymmetry, so the
 * manifest can finally say the thing that was true all along: these tables must be locked.
 *
 * The requirement is attributed to `0084` rather than `0082` deliberately. `0082` locked them
 * behind a `to_regclass` guard that no-ops where they are absent, so it CANNOT be the migration
 * an operator is told to apply to make a fresh database compliant — `0084` is, because it
 * creates them and then locks them in the same file.
 */
const GAP_DB_21_RLS_REQUIREMENTS: readonly SchemaRequirement[] = [
  {
    table: "agency_profiles",
    holds: "the agency-side 1:1 extension of a payer — no PII columns today, but payer-scoped",
  },
  {
    table: "employer_profiles",
    holds:
      "`gst_number_enc`, business PII ciphertext (and, since it became visible to the schema, a " +
      "re-encrypt backfill target)",
  },
  {
    table: "payer_capabilities",
    holds:
      "the superseded per-payer boolean permission matrix — an AUTHORIZATION table, so a " +
      "readable default publishes who may do what",
  },
  {
    table: "payer_member_invites",
    holds:
      "`invited_email_enc` ciphertext plus `invite_token_hash`, a BEARER credential: a client " +
      "that could read it could accept another person's invite into a payer org",
  },
].map(({ table, holds }) => ({
  id: `0084-${table.replace(/_/g, "-")}-rls`,
  migration: "0084_model_gap_db_21_payer_onboarding",
  kind: "rls" as const,
  table,
  requiredBy:
    "no code path — nothing in this repository reads these four. This is the platform-wide " +
    "table-DEFAULT lock (TD20), and it is listed because 0083 CREATES the table on every fresh " +
    "database, where Supabase's default privileges would grant the Data-API roles at CREATE time",
  failureMode:
    `SILENT. ${table} holds ${holds}. All four are empty today, so nothing is exposed yet — the ` +
    "exposure begins with the first row written, and no surface degrades to announce it",
}));

/**
 * 0176 (#2749): the nine columns it adds to `payment_orders`, in the migration's order. Every one
 * is named by the repository's bare `.select()` / `.returning()`, so each is its own requirement.
 */
const PAYMENT_ORDER_0176_COLUMNS = [
  "product_kind",
  "taxable_paise",
  "gst_paise",
  "round_off_paise",
  "total_paise",
  "gst_rate_bps",
  "credit_validity_days",
  "origin",
  "origin_job_posting_id",
] as const;

/**
 * The apply-before-deploy set.
 *
 * `unresolved_phrase_scope_uq` is listed as its own requirement rather than being folded into
 * the column check, because the two fail differently and only one of them is loud. Without the
 * COLUMN, the INSERT throws. With the column but the OLD four-column index, every INSERT
 * SUCCEEDS — and two canonical misses of the same phrase in different job domains silently
 * merge into one row with a summed count. That is the failure the widening exists to prevent,
 * and it leaves no error anywhere.
 */
export const SCHEMA_REQUIREMENTS: readonly SchemaRequirement[] = [
  {
    id: "0078-column",
    migration: "0078_unresolved_phrase_job_domain_id",
    kind: "column",
    table: "unresolved_phrase",
    object: "job_domain_id",
    requiredBy:
      "SkillsRepository.recordUnresolved — named in the INSERT column list and the ON CONFLICT target, unconditionally",
    failureMode:
      "every unresolved write throws. POST /skills/unresolved and POST /occupation/unresolved return 500; the interview path catches and logs, so canonical growth signal is lost SILENTLY",
  },
  {
    id: "0078-unique-index",
    migration: "0078_unresolved_phrase_job_domain_id",
    kind: "index",
    table: "unresolved_phrase",
    object: "unresolved_phrase_scope_uq",
    indexShape: {
      unique: true,
      columns: ["scope", "phrase", "domain_id", "job_domain_id", "lang"],
      nullsNotDistinct: true,
    },
    requiredBy:
      "SkillsRepository.recordUnresolved — ON CONFLICT (scope, phrase, domain_id, job_domain_id, lang)",
    failureMode:
      "with the old 4-column index the ON CONFLICT target does not match any index and the INSERT throws; if it were widened WITHOUT NULLS NOT DISTINCT, occupation-scope rows would stop deduping instead",
  },
  {
    id: "0078-check",
    migration: "0078_unresolved_phrase_job_domain_id",
    kind: "constraint",
    table: "unresolved_phrase",
    object: "unresolved_phrase_one_domain_chk",
    requiredBy:
      "the at-most-one-vocabulary invariant; the repository also refuses pre-DB, so this is defence in depth",
    failureMode:
      "a row carrying BOTH domain_id and job_domain_id becomes storable. Nothing throws; the row is simply meaningless to both retrieval paths",
  },
  {
    id: "0080-worker-feedback-table",
    migration: "0080_worker_feedback",
    kind: "table",
    table: "worker_feedback",
    requiredBy:
      "FeedbackRepository.insert on POST /workers/me/feedback, and AdminFeedbackRepository.list " +
      "on GET /admin/feedback — both name the table unconditionally, neither is behind a flag",
    failureMode:
      "every worker feedback submission 500s and the typed message is lost with the response; the admin Feedback screen 500s on first page load. LOUD on both surfaces, unlike 0078",
  },
  {
    id: "0080-worker-feedback-rls",
    migration: "0080_worker_feedback",
    kind: "rls",
    table: "worker_feedback",
    requiredBy:
      "the RLS tail is HAND-APPENDED in the migration — drizzle-kit models ENABLE and neither " +
      "FORCE nor the four REVOKEs — so it is exactly the part a hand-run apply or a regenerate " +
      "drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is skipIf-gated",
    failureMode:
      "SILENT, and the worst kind on this table: `worker_feedback.message` is the one column on " +
      "the spine deliberately allowed to hold a worker's own free-text PII. Without FORCE the " +
      "owner — the only connection the backend uses — bypasses every policy, and without the " +
      "REVOKEs every PostgREST role can read it. Both surfaces keep working, so nothing reports it",
  },
  {
    id: "0081-screen-context-column",
    migration: "0081_worker_feedback_screen_context",
    kind: "column",
    table: "worker_feedback",
    object: "screen_context",
    requiredBy:
      "FeedbackRepository.insert (the drizzle model's full column list, on POST /workers/me/feedback) " +
      "and AdminFeedbackRepository.list (an explicit SELECT column on GET /admin/feedback) — " +
      "neither is behind a flag",
    failureMode:
      "identical to the 0080 table entry and for the same reason — both surfaces 500. Listed SEPARATELY because the table can be present while the column is not, which is exactly the state a deploy that skips this migration produces",
  },
  {
    id: "0092-attachment-paths-column",
    migration: "0092_flawless_glorian",
    kind: "column",
    table: "worker_feedback",
    object: "attachment_paths",
    requiredBy:
      "FeedbackRepository.insert (the drizzle model's full column list, on POST /workers/me/feedback) " +
      "and AdminFeedbackRepository.list (an explicit SELECT column on GET /admin/feedback) — the " +
      "same two unconditional readers as 0081, and neither is behind the attachments bucket flag",
    failureMode:
      "identical to 0081 and worse in one respect: EVERY feedback submission 500s, including the ones carrying no image at all, because the insert names the model's whole column list rather than only the fields the request filled in. The dormant-bucket 503 does NOT protect this — that flag only gates the MINT route",
  },
  {
    id: "0099-worker-current-city-column",
    migration: "0099_flaky_squirrel_girl",
    kind: "column",
    table: "workers",
    object: "current_city",
    requiredBy:
      "the `workers` drizzle model's full column list — WorkersRepository.findById, .findByPhoneHash " +
      "and every other bare `select()` over the table name it unconditionally, and those sit under " +
      "worker authentication itself. Also written by WorkersService.setLocation on PATCH /workers/me/name",
    failureMode:
      "the WIDEST blast radius in this manifest, and worth stating plainly: this is not one feature 500ing. `select()` with no column list compiles to every column the MODEL declares, so a database missing this column fails EVERY read of the workers table — WorkerAuthGuard resolving a session, the profile summary, the resume render, account deletion. No worker can sign in. It presents as total worker-side outage with a `column workers.current_city does not exist` in the API log",
  },
  {
    id: "0099-worker-current-state-column",
    migration: "0099_flaky_squirrel_girl",
    kind: "column",
    table: "workers",
    object: "current_state",
    requiredBy:
      "the same `workers` model column list as its city sibling — one migration adds both",
    failureMode:
      "identical to the city column and listed separately for the same reason 0081 is: the two are added by one migration but a database can be missing either, and the audit must name the object that is actually absent",
  },
  {
    id: "0109-worker-whatsapp-enc-column",
    migration: "0109_worker_whatsapp_enc",
    kind: "column",
    table: "workers",
    object: "whatsapp_enc",
    requiredBy:
      "the `workers` drizzle model's full column list — WorkersRepository.findById and every other " +
      "bare `select()` over the table unconditionally, and those sit under worker authentication " +
      "itself. Also named by the WhatsApp self-read/write service (Layer A (a)) and the résumé " +
      "render worker's own-copy decrypt",
    failureMode:
      "the same total-worker-outage shape as 0099's city columns: a bare `select()` compiles to " +
      "every column the MODEL declares, so a database missing this one fails EVERY read of " +
      "`workers` — WorkerAuthGuard, profile summary, résumé render, deletion — with " +
      "`column workers.whatsapp_enc does not exist`. The WhatsApp endpoints themselves 500, but " +
      "that is the smaller half of the blast radius",
  },
  {
    id: "0110-worker-language-table",
    migration: "0110_worker_language",
    kind: "table",
    table: "worker_language",
    requiredBy:
      "WorkerLanguagesRepository.loadForResume / .replaceForWorker on GET+PUT /workers/me/languages " +
      "and the résumé render processor's language load — all name the table unconditionally, none " +
      "is behind a flag. The render path degrades on failure (the row falls back to the `languages` " +
      "attribute), so the PUT is the loud surface",
    failureMode:
      "PUT /workers/me/languages 500s (relation does not exist) and the languages row silently " +
      "falls back to the older attribute list on every render. The fallback is CORRECT, which is " +
      "why this is listed rather than left to be noticed: nothing looks broken, the richer fact " +
      "is simply never stored",
  },
  {
    id: "0110-worker-language-rls",
    migration: "0110_worker_language",
    kind: "rls",
    table: "worker_language",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated",
    failureMode:
      "SILENT. These rows are a worker's own declared abilities for THIS platform's matching and " +
      "résumé surfaces. Without FORCE the table owner — the only connection the backend uses — " +
      "bypasses every policy, and without the REVOKEs every PostgREST role can read the worker " +
      "base's language profile. Both surfaces keep working, so nothing reports it",
  },
  {
    id: "0111-worker-attributes-value-json-column",
    migration: "0111_worker_attributes_json",
    kind: "column",
    table: "worker_attributes",
    object: "value_json",
    requiredBy:
      "WorkerAttributesRepository.upsertMany names every value column in its INSERT list and its " +
      "ON CONFLICT SET (`excluded.value_json` included), and loadKeys/loadTradeSheet select it — " +
      "all unconditional, none behind a flag",
    failureMode:
      'every attribute write fails with `column "value_json" does not exist` (42703 or 42P10 on ' +
      "the conflict target) — the interview soak's flush and the trade form's submission included. " +
      "The write path wraps most callers in try/catch, so the loud half is the trade form 500ing " +
      "while the interview SILENTLY keeps 0 rows for the 77% of the corpus that is attribute-kind",
  },
  {
    id: "0112-worker-training-table",
    migration: "0112_worker_training_licence",
    kind: "table",
    table: "worker_training",
    requiredBy:
      "WorkerQualificationsRepository.replaceForWorker / .loadForResume on PUT+GET " +
      "/workers/me/qualifications — both name the table unconditionally, neither is behind a flag",
    failureMode:
      "every qualifications save 500s (relation does not exist) and the trainings prefill comes " +
      "back empty. The read degrades in the service, so the failure is one-sided: the worker " +
      "cannot see or edit their trainings while the rest of the page still works",
  },
  {
    id: "0112-worker-training-rls",
    migration: "0112_worker_training_licence",
    kind: "rls",
    table: "worker_training",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated",
    failureMode:
      "SILENT. A worker's training history is a personal record; without FORCE the owner bypasses " +
      "every policy and without the REVOKEs every PostgREST role can read it. Both surfaces keep " +
      "working, so nothing reports it",
  },
  {
    id: "0112-worker-certificate-licence-columns",
    migration: "0112_worker_training_licence",
    kind: "column",
    table: "worker_certificate",
    object: "licence_number_enc",
    requiredBy:
      "WorkerQualificationsRepository.replaceForWorker (INSERT/SET) and .loadForResume (SELECT) " +
      "name the licence columns on PUT+GET /workers/me/qualifications, unconditionally",
    failureMode:
      "the qualifications save 500s and the worker-self GET omits the licence fields, so a worker " +
      "who already entered a licence number appears never to have one. `licence_expiry` is added " +
      "by the same migration and fails together",
  },
  {
    id: "0113-worker-portfolio-table",
    migration: "0113_worker_portfolio",
    kind: "table",
    table: "worker_portfolio",
    requiredBy:
      "WorkerPortfolioRepository on PUT+GET /workers/me/portfolio and the media mint route — the " +
      "table is named unconditionally, not behind a flag (the bucket flag gates MINTING, not the " +
      "row store)",
    failureMode:
      "every portfolio save 500s (relation does not exist) and the GET comes back empty. A worker " +
      "sees their samples vanish; nothing else on the profile is affected",
  },
  {
    id: "0113-worker-portfolio-rls",
    migration: "0113_worker_portfolio",
    kind: "rls",
    table: "worker_portfolio",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated",
    failureMode:
      "SILENT. Storage keys and captions are a worker's personal record; without FORCE the owner " +
      "bypasses every policy and without the REVOKEs every PostgREST role can read the whole " +
      "portfolio base. Both surfaces keep working, so nothing reports it",
  },
  {
    id: "0114-worker-occupation-table",
    migration: "0114_worker_occupation",
    kind: "table",
    table: "worker_occupation",
    requiredBy:
      "WorkerOccupationsRepository on PUT+GET /workers/me/occupations AND " +
      "WorkerSkillsRepository.findSecondaryRoleIds on every match rebuild — both name the table " +
      "unconditionally, neither is behind a flag",
    failureMode:
      "the occupations save/list 500s (relation does not exist) and every skill rebuild throws " +
      "for that worker. The rebuild is called from trade-form completion and the extraction " +
      "processor through rebuildQuietly, so extraction survives — but the worker's derived " +
      "supply silently stops tracking his declared secondary roles",
  },
  {
    id: "0114-worker-occupation-rls",
    migration: "0114_worker_occupation",
    kind: "rls",
    table: "worker_occupation",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated",
    failureMode:
      "SILENT. A worker's declared occupations are a personal record of what he says he can do; " +
      "without FORCE the owner bypasses every policy and without the REVOKEs every PostgREST " +
      "role can read the whole table. Both surfaces keep working, so nothing reports it",
  },
  {
    id: "0115-worker-verification-columns",
    migration: "0115_worker_verification",
    kind: "column",
    table: "workers",
    object: "verification_state",
    requiredBy:
      "WorkersRepository.findById is `select()` = every model column, on the render path " +
      "(resume-render.processor) AND the worker-auth path — both name the columns " +
      "unconditionally. `verified_at` is added by the same migration and fails together",
    failureMode:
      "every worker read 500s (column does not exist): login, guard, profile summary, résumé " +
      "render — the whole worker surface. Old builds on a migrated database are fine (a " +
      "superset); new builds on an unmigrated one are not, which is why this is " +
      "APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0116-job-postings-card-columns",
    migration: "0116_job_postings_card_content",
    kind: "column",
    table: "job_postings",
    object: "area",
    requiredBy:
      "MatchFeedRepository.listFeed, JobsRepository.searchOpenPostings and " +
      "JobsRepository.findWorkerVisibleJobById name area/min/max_experience_years/" +
      "benefits/requirements unconditionally on GET /feed, GET /jobs/search and the " +
      "worker job-detail read (#1561). `max_experience_years`, `benefits` and " +
      "`requirements` are added by the same migration and fail together",
    failureMode:
      "every job read 500s (column does not exist): feed, search and detail — the whole " +
      "worker jobs surface. Old builds on a migrated database are fine (a superset); new " +
      "builds on an unmigrated one are not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0117-profile-correction-table",
    migration: "0117_profile_correction",
    kind: "table",
    table: "profile_correction",
    requiredBy:
      "ProfileCorrectionsRepository on POST /profile/corrections (count + insert, " +
      "unconditional) — names the table on every extracted-profile correction",
    failureMode:
      "the corrections route 500s (relation does not exist). Old builds on a migrated " +
      "database are fine (a superset); new builds on an unmigrated one are not, which " +
      "is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0119-pack-answer-resume-source",
    migration: "0119_pack_answer_resume_source",
    kind: "constraint",
    table: "worker_pack_answer",
    object: "wpa_source_chk",
    requiredBy:
      "ResumeAutofillService writes applied answers with source 'resume' on the identity " +
      "Haan (owner override B, 2026-09-20). Without the widened CHECK the first autofill " +
      "write 500s on the constraint",
    failureMode:
      "autofill writes 500 (constraint violation) while the Haan turn reports success — " +
      "the worker is told his résumé filled the form and nothing was stored. Old builds on " +
      "a migrated database are fine (a superset); new builds on an unmigrated one are not, " +
      "which is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0120-relay-messages-table",
    migration: "0120_fair_marauders",
    kind: "table",
    table: "relay_messages",
    requiredBy:
      "RelayRepository on the E0 relay routes (POST /payer/relay/:handle/messages, " +
      "GET/POST /workers/me/relay-threads*) — every send, read and mark-read names the table",
    failureMode:
      "every relay route 500s (relation does not exist). Old builds on a migrated database " +
      "are fine (a superset); new builds on an unmigrated one are not, which is why this is " +
      "APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0120-relay-handle-index",
    migration: "0120_fair_marauders",
    kind: "index",
    table: "unlock_routing",
    object: "unlock_routing_relay_handle_uq",
    indexShape: { unique: true, columns: ["relay_handle"] },
    requiredBy:
      "UnlocksRepository.findRoutingByHandle on every relay send — the handle is the payer's " +
      "only identifier. Without the index that read seq-scans `unlock_routing`",
    failureMode:
      "the relay still works but degrades as the table grows; the unique half is what keeps " +
      "one candidate row per handle, which the resolution assumes",
  },
  {
    id: "0120-relay-messages-rls",
    migration: "0120_fair_marauders",
    kind: "rls",
    table: "relay_messages",
    requiredBy:
      "no code path — the platform-wide table-DEFAULT lock (TD20): FORCE RLS + REVOKE from " +
      "PUBLIC/anon/authenticated/service_role, no policy. Only the API's BYPASSRLS connection " +
      "may reach the rows",
    failureMode:
      "SILENT. relay_messages holds two-party message text; an open grant is an open table to " +
      "the Data-API roles. Only db:audit:rls or this audit will ever say so",
  },
  {
    id: "0118-resume-identity-columns",
    migration: "0118_resume_identity_columns",
    kind: "column",
    table: "worker_resume_import",
    object: "identity_role_kind",
    requiredBy:
      "ResumeImportRepository.saveIdentitySummary names identity_role_kind/" +
      "identity_experience_text/identity_summary_text unconditionally when staging the " +
      "RI-identity Hinglish line. `identity_experience_text` and `identity_summary_text` " +
      "are added by the same migration and fail together",
    failureMode:
      "the résumé import job 500s on the summary stage (column does not exist). Old builds " +
      "on a migrated database are fine (a superset); new builds on an unmigrated one are " +
      "not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0122-resume-fields-extracted",
    migration: "0122_resume_import_fields_extracted",
    kind: "column",
    table: "worker_resume_import",
    object: "fields_extracted",
    requiredBy:
      "settleParsedStatement names fields_extracted unconditionally in the ONE guarded UPDATE " +
      "that settles every parsed résumé import (apps/api/src/profiling/resume-import/" +
      "resume-import.repository.ts). Not optional, not feature-flagged: every parse writes it",
    failureMode:
      "EVERY résumé import stops settling (column does not exist). The row stays `parsing` " +
      "forever, so the worker-app's poll never reaches a terminal status and he waits on a " +
      "spinner; the import job retries and fails again. Missed when 0122 shipped",
  },
  {
    id: "0123-resume-degraded-posture",
    migration: "0123_resume_degraded_posture",
    kind: "column",
    table: "worker_resume_import",
    object: "degraded_posture",
    requiredBy:
      "settleParsedStatement names degraded_posture unconditionally in the same single guarded " +
      "UPDATE as fields_extracted above (#1656) — the two are written by one statement and " +
      "therefore fail together, so a database missing either one fails every settle",
    failureMode:
      "identical to 0122's and for the same statement: every résumé import stays `parsing`, " +
      "the worker's poll never terminates, and the job retries against a column that is not " +
      "there. APPLY BEFORE DEPLOY",
  },
  // 0126: THE API names neither `worker_profiling_tier` nor `question_pack_item.min_tier` while
  // PROFILING_TIERS_ENABLED is off, so a deploy ahead of the migration breaks no request. The PACK
  // SEEDER does name the column, unconditionally — hence the column entry — and the table is
  // listed for its lock. APPLY BEFORE THE NEXT PACK SEED, and before the flag (migration header).
  {
    id: "0126-question-pack-item-min-tier",
    migration: "0126_profiling_tiers",
    kind: "column",
    table: "question_pack_item",
    object: "min_tier",
    requiredBy:
      "`db:seed:packs --apply` (seed-question-packs.ts `planItemRows`) writes min_tier on every " +
      "item it inserts, unconditionally — the pack JSON carries the tags. The API reads it only " +
      "with PROFILING_TIERS_ENABLED on (ProfilingTierRepository.findItemTiers / findActiveItemTiers)",
    failureMode:
      "every pack seed fails (column does not exist) and its one transaction rolls back, so the " +
      "live packs are untouched but no pack — including a new trade's — can be seeded until 0126 " +
      "is applied. With the flag on it would also fail every tier read, which is why the flag " +
      "comes after the migration",
  },
  {
    id: "0126-worker-profiling-tier-rls",
    migration: "0126_profiling_tiers",
    kind: "rls",
    table: "worker_profiling_tier",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which workers profiled and when, keyed by worker id; an open " +
      "grant exposes that across the worker base to every PostgREST role while every surface " +
      "keeps working",
  },
  // 0128: THE API names `worker_resume_skin` only while RESUME_SKINS_ENABLED is on (#1801), so a
  // deploy ahead of the migration breaks no request and the table is NOT a `table` entry. It is
  // listed for its lock, exactly as 0126's table is. APPLY BEFORE THE FLAG (migration header).
  {
    id: "0128-worker-resume-skin-rls",
    migration: "0128_worker_resume_skin",
    kind: "rls",
    table: "worker_resume_skin",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which workers chose a résumé skin and when, keyed by worker id; " +
      "an open grant exposes that across the worker base to every PostgREST role while every " +
      "surface keeps working",
  },
  // 0129: THE API names the widened kind CHECK and this index only while RESUME_QR_SCAN_ENABLED is
  // on (#1800), so a deploy ahead of the migration breaks no request. Listed — like the RLS entries
  // — because its absence is SILENT: the render's mint fails and falls back to the homepage QR,
  // which is exactly what a sheet looked like before #1800. The CHECK and the index are applied in
  // one transaction, so the index answers for both. APPLY BEFORE THE FLAG (migration header).
  {
    id: "0129-referral-links-resume-qr-owner-index",
    migration: "0129_referral_links_resume_qr",
    kind: "index",
    table: "referral_links",
    object: "referral_links_resume_qr_owner_uq",
    indexShape: { unique: true, columns: ["owner_worker_id"], partial: true },
    requiredBy:
      "ReferralLinkRepository.insertResumeQrLink — the render worker's get-or-create of a " +
      "worker's résumé-QR link, whose ON CONFLICT infers this partial unique index — and only " +
      "while RESUME_QR_SCAN_ENABLED is on. The same migration widens referral_links_kind_chk to " +
      "admit 'resume_qr', which the insert needs as well",
    failureMode:
      "SILENT. With the flag on, every mint fails (CHECK violation or no matching ON CONFLICT " +
      "index) and every résumé keeps the homepage QR — the PDF still renders, and profile." +
      "qr_scanned simply never fires, so the scan metric reads zero rather than erroring",
  },
  // 0130: THE API writes trigger 'chat_edit' only while CHAT_COMPANION_V2_EDIT_ENABLED is on
  // (ADR-0046 Phase 1), so a deploy ahead of the migration breaks no request. Registered because
  // the CHECK's absence is SILENT to the worker and to the funnel: with the flag on, the card's
  // edits COMMIT first (their own transaction), the regeneration is queued after, and only the
  // queued job's insert fails the CHECK — so the worker is told the résumé is updating while no
  // history entry or resume.regenerated event is ever recorded for an edit. The migration
  // header's "the confirm transaction rolls back … nothing is written" is wrong and is left
  // unedited only because editing it would change the ledger hash. APPLY BEFORE THE FLAG.
  {
    id: "0130-generated-resumes-generation-trigger-chat-edit",
    migration: "0130_resume_generation_trigger_chat_edit",
    kind: "constraint",
    table: "generated_resumes",
    object: "generated_resumes_generation_trigger_chk",
    requiredBy:
      "The companion edit card's regeneration (ADR-0046 O6): CompanionEditService.confirm, after " +
      "its edits commit, calls ResumeService.queueChatEditRegeneration, and the " +
      "ResumeGenerateProcessor job it queues inserts a NEW generated_resumes row labelled " +
      "'chat_edit' — only while CHAT_COMPANION_V2_EDIT_ENABLED is on. The constraint is also " +
      "named by every INSERT into generated_resumes, whatever the trigger",
    failureMode:
      "SILENT to the worker and in the funnel. The edits ARE written (they commit before the " +
      "regeneration is queued), the daily-cap slot is charged and the worker is told the résumé " +
      "is updating; the queued job then pays one model call and its insert fails the CHECK " +
      "(23514), which the processor logs and does not retry — no history entry, no " +
      "resume.regenerated event, the PDF unchanged. Visible only as that processor error line",
  },
  // 0131: the payer's role pick (ADR-0036 addendum 2026-09-29). Unconditional — no flag — because
  // both tables are read through bare `select()` / `.returning()`, which name every model column.
  // The two CHECKs are applied in the same transaction as the columns, so the columns answer for
  // them. APPLY-BEFORE-DEPLOY (migration header).
  {
    id: "0131-job-postings-role-kind",
    migration: "0131_job_role_kind",
    kind: "column",
    table: "job_postings",
    object: "role_kind",
    requiredBy:
      "JobPostingsRepository's bare `select()` / `.returning()` (create, findById, list, update, " +
      "close, findByIdAndPayer, listByPayer, updateOwned, closeOwned, transitionOwned) — every ops " +
      "and payer posting read and write, including the chat publish's create",
    failureMode:
      "every payer/ops job-posting route 500s (column does not exist): create, list, detail, " +
      "edit, publish, pause/resume, close. Old builds on a migrated database are fine (a " +
      "superset); new builds on an unmigrated one are not, which is why this is " +
      "APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0131-jobs-role-kind",
    migration: "0131_job_role_kind",
    kind: "column",
    table: "jobs",
    object: "role_kind",
    requiredBy:
      "AgencyJobsRepository's bare `select()` / `.returning()` (every agency job route) and " +
      "ApplicationsRepository.findJobById — the existence check on the worker's legacy " +
      "apply/skip path (`jobs`, MATCH_V1_ENABLED off)",
    failureMode:
      "every agency job route 500s, and so does a worker's apply/skip on the legacy path " +
      "(column does not exist). Old builds on a migrated database are fine (a superset); new " +
      "builds on an unmigrated one are not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  // 0132: the company-posting context of an unlock (#2033). Unconditional — no flag — because
  // `unlocks` is read through bare `select()` / `.returning()`, which name every model column.
  // The FK is applied in the same transaction as the column, so the column answers for it.
  {
    id: "0132-unlocks-job-posting-id",
    migration: "0132_unlocks_job_posting_id",
    kind: "column",
    table: "unlocks",
    object: "job_posting_id",
    requiredBy:
      "UnlocksRepository's bare `select()` / `.returning()` (findByPayerWorker, findByIdForUpdate, " +
      "upsertGrant, recordDeny, listByPayer, listByPayerWithStatus, getProjection) — every unlock " +
      "request, reveal and unlock list, ops and payer",
    failureMode:
      "every contact-unlock route 500s (column does not exist): POST /payer/unlocks, the reveal, " +
      "GET /payer/unlocks and the ops /unlocks routes. Old builds on a migrated database are fine " +
      "(a superset); new builds on an unmigrated one are not, which is why this is " +
      "APPLY-BEFORE-DEPLOY",
  },
  // 0133 (renumbered from 0132 behind #2059): ADR-0050 §4.1 — the agency job's explicit match input and the twin marker.
  // Unconditional — no flag — for the same reason as 0131: bare `select()` / `.returning()` name
  // every model column. The three CHECKs ride in the same transaction as the columns, so the
  // columns answer for them. APPLY-BEFORE-DEPLOY (migration header).
  {
    id: "0133-jobs-match-skill-ids",
    migration: "0133_agency_twin_match_skills",
    kind: "column",
    table: "jobs",
    object: "match_skill_ids",
    requiredBy:
      "AgencyJobsRepository's bare `select()` / `.returning()` (every agency job route) and " +
      "ApplicationsRepository.findJobById — the existence check on the worker's legacy " +
      "apply/skip path (`jobs`, MATCH_V1_ENABLED off)",
    failureMode:
      "every agency job route 500s, and so does a worker's apply/skip on the legacy path " +
      "(column does not exist). Old builds on a migrated database are fine (a superset); new " +
      "builds on an unmigrated one are not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0133-job-postings-sync-source",
    migration: "0133_agency_twin_match_skills",
    kind: "column",
    table: "job_postings",
    object: "sync_source",
    requiredBy:
      "JobPostingsRepository's bare `select()` / `.returning()` (create, findById, list, update, " +
      "close, findByIdAndPayer, listByPayer, updateOwned, closeOwned, transitionOwned) — every ops " +
      "and payer posting read and write, including the chat publish's create",
    failureMode:
      "every payer/ops job-posting route 500s (column does not exist): create, list, detail, " +
      "edit, publish, pause/resume, close. Old builds on a migrated database are fine (a " +
      "superset); new builds on an unmigrated one are not, which is why this is " +
      "APPLY-BEFORE-DEPLOY",
  },
  // 0138 (#2497, #2506): payer password-login columns. Unconditional — no flag — because
  // `payers` is read through bare `select()` / `.returning()`, which name every model column.
  // The four columns + two indexes ride in one transaction, so one column answers for all.
  // APPLY-BEFORE-DEPLOY (migration header: "Manual apply ... BEFORE the build ... deploys").
  // The migration file itself is FROZEN (ledger hash): it predates the registration, so the
  // header names no schema-contract id — the registration lives here + in the 0138 pin test.
  {
    id: "0138-payers-password-hash",
    migration: "0138_payer_password_auth",
    kind: "column",
    table: "payers",
    object: "password_hash",
    requiredBy:
      "PayersRepository's bare `select()` / `.returning()` (findById, findByEmail, findByPhone, " +
      "findByOrgName, update, setPassword, createOrGet paths) — every payer login (password AND " +
      "OTP), signup, and guarded read. `password_set_at`, `password_pepper_version` and " +
      "`org_name_lookup_hash` ride the same migration and fail together",
    failureMode:
      "every payer auth route 500s (column does not exist): POST /payer/login/password, POST " +
      "/payer/login/request + /payer/login/verify, and signup — the #2506 outage. Old " +
      "builds on a migrated database are fine (a superset); new builds on an unmigrated one " +
      "are not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  // 0144 (owner rulings 2026-11-03): admin password sign-in + the per-admin two-step switch.
  // Unconditional — no flag — because `admin_users` is read through bare `select()` /
  // `.returning()`, which name every model column, and the session guard reads the row on EVERY
  // admin request. The five columns ride one migration, so one column answers for all. Registered
  // up front — the #2506 lesson: 0138 shipped without an entry and took payer login down.
  {
    id: "0144-admin-users-password-hash",
    migration: "0144_admin_password_auth",
    kind: "column",
    table: "admin_users",
    object: "password_hash",
    requiredBy:
      "AdminRepository's bare `select()` / `.returning()` (findByEmailHash, findById, " +
      "acceptInvite, markActive, setMfaEnrolled, updateRole, suspend, setPassword) — every admin " +
      "sign-in (password AND emailed code), the MFA step, invite accept, and " +
      "AdminSessionService.validateAndTouch on every signed-in admin request. " +
      "`password_set_at`, `password_pepper_version`, `must_change_password` and `mfa_enabled` " +
      "ride the same migration and fail together",
    failureMode:
      "the whole Admin Portal 500s (column does not exist): every POST /admin/login/*, " +
      "/admin/mfa/verify and /admin/invites/accept, and every guarded /admin/* route returns 401 " +
      "or 500 because the session guard cannot read the admin row. Old builds on a migrated " +
      "database are fine (a superset); new builds on an unmigrated one are not, which is why " +
      "this is APPLY-BEFORE-DEPLOY",
  },
  // 0153 (engine v1.1 "Level needed", ADR-0061): the worker's frozen rung on each application.
  // Unconditional — no flag — because the apply upserts write it on EVERY V1 and agency-twin
  // apply (history not captured is gone), and bare `select()`s of `applications` name it. The two
  // columns ride one migration, so one column answers for both. Registered up front (#2506).
  {
    id: "0153-applications-trade-level",
    migration: "0153_application_trade_level",
    kind: "column",
    table: "applications",
    object: "trade_level",
    requiredBy:
      "MatchApplyService.upsertDecision (every V1 apply/skip) and " +
      "ApplicationsRepository.upsertDecision (every agency-twin apply) write it; " +
      "MatchFeedRepository.listCandidates / listRankedCandidatesByApplication select it for the " +
      "payer applicant list and inbox; every bare `select()` of `applications` names it. " +
      "`level_confirmed` rides the same migration and fails together",
    failureMode:
      "every worker apply 500s (column does not exist) — the V1 feed apply, the union apply and " +
      "the agency-twin apply — and the payer applicant list and inbox 500. Old builds on a " +
      "migrated database are fine (a superset); new builds on an unmigrated one are not, which is " +
      "why this is APPLY-BEFORE-DEPLOY",
  },
  // 0154 (#2563, payer login management): the temporary-password flag and the session
  // watermark. Unconditional — no flag — because `payers` is read through bare `select()` /
  // `.returning()`, which name every model column, and `PayerAuthGuard` resolves auth facts
  // on EVERY payer request. The four columns ride one migration, so one column answers for
  // all. Registered up front (#2506).
  {
    id: "0154-payers-sessions-valid-after",
    migration: "0154_payer_login_management",
    kind: "column",
    table: "payers",
    object: "sessions_valid_after",
    requiredBy:
      "PayersRepository's bare `select()` / `.returning()` (findById, findByEmail, findByPhone, " +
      "findByOrgName, update, setPassword, createOrGet paths) and findAuthFacts, which " +
      "PayerAuthGuard calls on every authenticated payer request. `must_change_password`, " +
      "`password_revoked_at` and `last_login_at` ride the same migration and fail together",
    failureMode:
      "every payer auth route 500s or 401s (column does not exist): POST /payer/login/password, " +
      "POST /payer/login/request + /payer/login/verify, signup, and every guarded /payer/* " +
      "request because the guard cannot read the row. Old builds on a migrated database are " +
      "fine (a superset); new builds on an unmigrated one are not, which is why this is " +
      "APPLY-BEFORE-DEPLOY",
  },
  // 0155 (#2565 B11, company payment history): the stamped ₹ on plan/boost/capacity
  // rows + the per-top-up receipt table. Unconditional — no flag — because the
  // writers (`PostingPlansRepository.insertPlan/insertBoost/upsertCapacity` + the
  // top-up insert) name these columns explicitly, and bare `select()` readers name
  // every model column. The three columns + the table ride one migration, so one
  // column answers for all. Registered up front.
  {
    id: "0155-payment-history-prices",
    migration: "0155_company_payment_history",
    kind: "column",
    table: "posting_plans",
    object: "price_inr",
    requiredBy:
      "PostingPlansRepository.insertPlan/insertBoost (priceInr stamped from quote.finalInr), " +
      "upsertCapacity (priceInr on the allowance), the plan_quota_topups receipt insert, and " +
      "the admin payment-history read — all of which name `price_inr` / the new table. " +
      "`posting_boosts.price_inr`, `payer_capacity.price_inr` and `plan_quota_topups` ride " +
      "the same migration and fail together",
    failureMode:
      "plan/boost/capacity/top-up purchases 500 (column/table does not exist) and the " +
      "GET /admin/payers/:id/payment-history read 500s. Old builds on a migrated database " +
      "are fine (a superset); new builds on an unmigrated one are not, which is why this " +
      "is APPLY-BEFORE-DEPLOY",
  },
  // 0157 (#2566 B12, admin posting control): the hidden state on both served-inventory
  // tables + the agency job's trust review. Unconditional - no flag - because every worker
  // feed/search/detail read filters `hidden_at IS NULL` and bare `select()` readers name
  // every model column. One entry per table; the other columns ride the same migration.
  {
    id: "0157-job-postings-hidden-at",
    migration: "0157_admin_posting_control",
    kind: "column",
    table: "job_postings",
    object: "hidden_at",
    requiredBy:
      "ApplicationsRepository.findOpenPostingsForFeed + findOpenPostingRef, " +
      "JobsRepository.searchOpenPostings + findWorkerVisibleJobById, MatchFeedRepository's V1 " +
      "deck, WorkerSkillsRepository.listPostingIdsReaching, every bare `select()` on " +
      "job_postings, and the admin posting list/detail. `hidden_by`, `hidden_reason_code` and " +
      "`hidden_reason_text` ride the same migration and fail together",
    failureMode:
      "the worker feed, job search, job detail and every posting read 500 (column does not " +
      "exist). Old builds on a migrated database are fine (a superset); new builds on an " +
      "unmigrated one are not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0157-jobs-hidden-at",
    migration: "0157_admin_posting_control",
    kind: "column",
    table: "jobs",
    object: "hidden_at",
    requiredBy:
      "ApplicationsRepository.findOpenJobs + findJobById, ReachRepository.listOpenJobSignalRows, " +
      "the agency-twin sync's source read, and every bare `select()` on jobs (the agency job " +
      "routes). `verification_status`, `hidden_by`, `hidden_reason_code` and " +
      "`hidden_reason_text` ride the same migration and fail together",
    failureMode:
      "the legacy jobs feed, the agency job routes and the twin sync 500 (column does not " +
      "exist). APPLY-BEFORE-DEPLOY, same reason as the posting entry above",
  },
  // 0158 (#2564 B10, company records): the company-name search tokens on `payers`, the first
  // `payers.status` CHECK (with 'archived'), and the company contact columns on both profile
  // tables. Unconditional - no flag - because `payers` is read through bare `select()` /
  // `.returning()` on every payer auth request. One entry per object a request names.
  {
    id: "0159-payers-org-name-tokens",
    migration: "0159_company_records",
    kind: "column",
    table: "payers",
    object: "org_name_token_hashes",
    requiredBy:
      "PayersRepository's bare `select()` / `.returning()` (findById, findByEmail, findByPhone, " +
      "update, createOrGet) and findAuthFacts on every authenticated payer request; the admin " +
      "Companies list's name search. `org_name_token_key_id` rides the same migration",
    failureMode:
      "every payer auth route and every guarded /payer/* request 500s (column does not exist), " +
      "and the admin Companies list 500s. Old builds on a migrated database are fine (a " +
      "superset); new builds on an unmigrated one are not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0159-payers-status-chk",
    migration: "0159_company_records",
    kind: "constraint",
    table: "payers",
    object: "payers_status_chk",
    requiredBy:
      "no read - the lifecycle's integrity. Archive (#2564) adds the first value outside the " +
      "pending/active/suspended set every gate was written against; the CHECK is what stops a " +
      'typo\'d status from reaching a gate that compares with `=== "suspended"`',
    failureMode:
      "SILENT: an out-of-set status is stored and every status gate treats it as whatever its " +
      "comparison happens to say - a misspelt 'archived' would sign in. Nothing reports it",
  },
  {
    id: "0159-employer-profiles-contact",
    migration: "0159_company_records",
    kind: "column",
    table: "employer_profiles",
    object: "company_email_enc",
    requiredBy:
      "AdminCompaniesRepository's profile read/upsert on GET/PATCH /admin/companies/:id and " +
      "POST /admin/companies. The other three contact columns, `gst_number_hash`, and the same " +
      "set on `agency_profiles` (plus its `gst_number_enc` / `website`) ride the same migration",
    failureMode:
      "the admin Companies detail, edit and create routes 500 (column does not exist); payer " +
      "sign-in is unaffected (nothing on the payer path reads the profile tables)",
  },
  // 0160 (#2561 B7 / ADR-0062 §3.1): the admin correction layer. APPLY-BEFORE-DEPLOY because the
  // correction resolver reads this table on the candidate read path and `ResumeService.generate`
  // can write the widened `admin_edit` trigger.
  {
    id: "0160-worker-admin-override",
    migration: "0160_admin_corrections",
    kind: "table",
    table: "worker_admin_override",
    requiredBy:
      "AdminCorrectionService create/revert/history, EffectiveFactsService.resolve/resolveMany " +
      "on the candidate read table, the worker summary, the payer candidate projection, the " +
      "admin candidate detail and the worker self-edit supersede",
    failureMode:
      "every admin correction route and every read that overlays a live correction 500s (table " +
      "does not exist). The OLD build on a migrated database is fine (a superset), which is why " +
      "this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0160-worker-admin-override-rls",
    migration: "0160_admin_corrections",
    kind: "rls",
    table: "worker_admin_override",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. This table holds the corrected AND previous values of a worker's facts; without " +
      "FORCE + REVOKE every PostgREST role could read and write them. The table is DPDP-erased " +
      "by the worker FK cascade, so the linkage does not outlive the worker - but the values do " +
      "until then",
  },
  // 0161 (#2752): the institute student link and the worker's origin. `worker_origins` is named
  // only while CAMPUS_LINK_ENABLED is on, so it is listed for its lock alone (the 0134 rule).
  // `worker_institute_links` became a `table` entry with #2752 part C: the tag rules read it with
  // the flag OFF too (a link outlives the flag), so it is APPLY-BEFORE-DEPLOY from that build on.
  {
    id: "0161-worker-institute-links-table",
    migration: "0161_institute_link",
    kind: "table",
    table: "worker_institute_links",
    requiredBy:
      "CandidateSearchRepository's pool (consentingWorkers: the active-link exclusion) on every " +
      "company search and city facet, and InstituteOpenGate.decide on every unlock, reveal and " +
      "resume disclosure - all name the table unconditionally, flag on or off",
    failureMode:
      "every company candidate search 500s (relation does not exist), and every unlock, reveal " +
      "and resume disclosure is refused with the neutral body (the gate fails closed), so no " +
      "company can open any worker. Old builds on a migrated database are fine (a superset)",
  },
  {
    id: "0161-worker-institute-links-rls",
    migration: "0161_institute_link",
    kind: "rls",
    table: "worker_institute_links",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. This table says which workers are institute students, with their course, branch, " +
      "status, test score and consent; without FORCE + REVOKE every PostgREST role could read it " +
      "and could write a link that changes who a company may open",
  },
  {
    id: "0161-worker-origins-rls",
    migration: "0161_institute_link",
    kind: "rls",
    table: "worker_origins",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration, as above",
    failureMode:
      "SILENT. Every PostgREST role could read where each worker came from (institute, partner " +
      "or referrer codes) and rewrite it, which feeds the partner and referrer counts of #2753",
  },
  // 0162 (#2746): who sees a job, and the company test marker. Both columns are named by bare
  // `select()` / `.returning()` on hot paths with no flag, so APPLY-BEFORE-MERGE (production
  // deploys on every push to main). Since #2746 PR 4 `job_posting_institute_reviews` is on a hot
  // path with no flag too (every company posting edit, both admin posting reads); the other three
  // new tables are named only behind the #2746 switches, so they are listed for their locks, as
  // 0134's table is.
  {
    id: "0162-job-postings-audience",
    migration: "0162_job_audience_campus_drives",
    kind: "column",
    table: "job_postings",
    object: "audience",
    requiredBy:
      "JobPostingsRepository's, AgencyJobsRepository's and ApplicationsRepository.findJobById's " +
      "bare `select()` / `.returning()` on job_postings. `rvm_branch_ids` / `rvm_course_ids` and " +
      "the three CHECKs ride the same migration and fail together",
    failureMode:
      "every payer and ops posting route, the agency twin sync and the legacy apply path 500 " +
      "(column does not exist). The OLD build on a migrated database is fine (a superset)",
  },
  {
    id: "0162-job-postings-twin-audience-chk",
    migration: "0162_job_audience_campus_drives",
    kind: "constraint",
    table: "job_postings",
    object: "job_postings_twin_audience_chk",
    requiredBy:
      "no read - the guarantee that an agency twin is a BadaBhai-worker job. The twin sync " +
      "never writes `audience`, so only this CHECK stops a hand edit or a future writer from " +
      "moving a twin off the worker paths",
    failureMode:
      "SILENT: a twin with an RVM audience leaves every BadaBhai worker path while its agency " +
      "job stays open, and nothing reports it",
  },
  {
    id: "0162-payers-is-test-account",
    migration: "0162_job_audience_campus_drives",
    kind: "column",
    table: "payers",
    object: "is_test_account",
    requiredBy:
      "PayersRepository's bare `select()` / `.returning()` (findById, findByEmail, findByPhone, " +
      "update, createOrGet) on every authenticated payer request",
    failureMode:
      "every payer auth route and every guarded /payer/* request 500s (column does not exist). " +
      "Old builds on a migrated database are fine (a superset)",
  },
  {
    id: "0162-job-posting-institute-reviews-table",
    migration: "0162_job_audience_campus_drives",
    kind: "table",
    table: "job_posting_institute_reviews",
    requiredBy:
      "#2746 PR 4, no flag: every company PATCH /payer/job-postings/:id resets a stale RVM " +
      "decision in its transaction (PostingAudienceRepository.resetStaleDecision), and " +
      "AdminEntitiesRepository.listJobPostings / findJobPosting LEFT JOIN the review row",
    failureMode:
      "every company posting edit and publish 500s (relation does not exist) and rolls back; the " +
      "admin Companies posting list and detail 500. LOUD. The OLD build on a migrated database " +
      "is fine",
  },
  {
    id: "0162-job-posting-institute-reviews-rls",
    migration: "0162_job_audience_campus_drives",
    kind: "rls",
    table: "job_posting_institute_reviews",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. A writable grant lets any PostgREST role approve a posting for RVM students, " +
      "which is the gate that keeps an unreviewed job away from them",
  },
  {
    id: "0162-rvm-targeting-options-rls",
    migration: "0162_job_audience_campus_drives",
    kind: "rls",
    table: "rvm_targeting_options",
    requiredBy: "no code path - FORCE + four REVOKEs HAND-APPENDED, as the entry above",
    failureMode:
      "SILENT. Reference data, but a writable grant lets any PostgREST role relabel or add the " +
      "branches and courses companies target",
  },
  {
    id: "0162-campus-drive-requests-rls",
    migration: "0162_job_audience_campus_drives",
    kind: "rls",
    table: "campus_drive_requests",
    requiredBy: "no code path - FORCE + four REVOKEs HAND-APPENDED, as the entries above",
    failureMode:
      "SILENT. The table holds each company's drive contact (ciphertext) and its hiring plans; " +
      "an open grant exposes every company's requests to every PostgREST role",
  },
  {
    id: "0162-feature-pilot-payers-rls",
    migration: "0162_job_audience_campus_drives",
    kind: "rls",
    table: "feature_pilot_payers",
    requiredBy: "no code path - FORCE + four REVOKEs HAND-APPENDED, as the entries above",
    failureMode:
      "SILENT. A writable grant lets any PostgREST role put a company on a pilot, switching on " +
      "features (real payments, from #2749) that are meant for the pilot list only",
  },
  // 0163 (#2752 parts C3 and E): named-company search grants and Campus applications. Company
  // search and the open gate read the grants table with the flag OFF too (a grant outlives the
  // flag), and the company's applicant list labels Campus applications, so both are
  // APPLY-BEFORE-DEPLOY `table` entries as well as locks.
  {
    id: "0163-institute-search-grants-table",
    migration: "0163_institute_grants_applications",
    kind: "table",
    table: "institute_search_grants",
    requiredBy:
      "CandidateSearchRepository's pool (a granted student joins that company's pool) on every " +
      "company search and city facet, and InstituteOpenGate.decide on every unlock, reveal and " +
      "resume disclosure",
    failureMode:
      "every company candidate search 500s (relation does not exist), and every open of a linked " +
      "student is refused (the gate fails closed)",
  },
  {
    id: "0163-institute-search-grants-rls",
    migration: "0163_institute_grants_applications",
    kind: "rls",
    table: "institute_search_grants",
    requiredBy: "no code path - FORCE + four REVOKEs HAND-APPENDED, as the entries above",
    failureMode:
      "SILENT. A writable grant lets any PostgREST role put a student in a company's search and " +
      "let that company open him without his consent",
  },
  {
    id: "0163-institute-applications-table",
    migration: "0163_institute_grants_applications",
    kind: "table",
    table: "institute_applications",
    requiredBy: "the company applicant list's RVM-student label and the Campus applications routes",
    failureMode:
      "the company applicant list 500s (relation does not exist) for every company, and Campus " +
      "applications cannot be taken",
  },
  {
    id: "0163-institute-companies-rls",
    migration: "0163_institute_grants_applications",
    kind: "rls",
    table: "institute_companies",
    requiredBy:
      "no code path - FORCE + four REVOKEs HAND-APPENDED; the table is named only by the Campus " +
      "routes behind CAMPUS_LINK_ENABLED",
    failureMode:
      "SILENT. A writable grant lets any PostgREST role mark an existing company as Campus-created, " +
      "which lets the Campus credential publish postings in that company's name",
  },
  {
    id: "0163-institute-applications-rls",
    migration: "0163_institute_grants_applications",
    kind: "rls",
    table: "institute_applications",
    requiredBy: "no code path - FORCE + four REVOKEs HAND-APPENDED, as the entries above",
    failureMode:
      "SILENT. Every PostgREST role could read which workers applied through Campus to which " +
      "posting, and write an application that a company would see",
  },
  // 0164 (#2820): the pilot READ names `feature_pilot_subjects` only while a rollout switch reads
  // `pilot`, and a read error there answers "not listed". Since #2837 (risk R87, after 0164 was
  // applied in production) every worker ERASURE names it unconditionally too: the delete of his
  // pilot rows runs on the erasure's transaction, so the table is a `table` entry as well as a lock.
  {
    id: "0164-feature-pilot-subjects-table",
    migration: "0164_feature_pilot_subjects",
    kind: "table",
    table: "feature_pilot_subjects",
    requiredBy:
      "eraseLoginKeyedRows on the transaction of every worker deletion: WorkersRepository.hardDelete " +
      "(the DPDP erasure sweep and the QA seam) and InstituteLinkRepository." +
      "deleteLinkCreatedPendingWorker (Campus's unlink)",
    failureMode:
      "every worker erasure rolls back (relation does not exist): the sweep retries and fails each " +
      "tick, the QA seam 500s, and a Campus unlink that would delete the row 500s",
  },
  {
    id: "0164-feature-pilot-subjects-rls",
    migration: "0164_feature_pilot_subjects",
    kind: "rls",
    table: "feature_pilot_subjects",
    requiredBy: "no code path - FORCE + four REVOKEs HAND-APPENDED, as the entries above",
    failureMode:
      "SILENT. A writable grant lets any PostgREST role put a worker or an admin on a pilot, " +
      "opening a feature meant for the named pilot logins only",
  },
  // 0165 (#2819): the theme routes name `display_prefs` only for a login the THEME_ROLLOUT switch is
  // open for, and a missing table there answers light / theme_open false (GET) or a 404 (PATCH).
  // Since #2837 (risk R88, after 0165 was applied in production) every worker and payer-login
  // DELETION names it unconditionally: a `table` entry as well as a lock.
  {
    id: "0165-display-prefs-table",
    migration: "0165_display_prefs",
    kind: "table",
    table: "display_prefs",
    requiredBy:
      "eraseLoginKeyedRows on the transaction of every login deletion: WorkersRepository.hardDelete " +
      "(the DPDP erasure sweep and the QA seam), InstituteLinkRepository." +
      "deleteLinkCreatedPendingWorker (Campus's unlink) and PayerAccountDeletionService.execute",
    failureMode:
      "every worker erasure rolls back (relation does not exist): the sweep retries and fails each " +
      "tick, the worker and payer QA deletion seams 500, and a Campus unlink that would delete " +
      "the row 500s",
  },
  {
    id: "0165-display-prefs-rls",
    migration: "0165_display_prefs",
    kind: "rls",
    table: "display_prefs",
    requiredBy: "no code path - FORCE + four REVOKEs HAND-APPENDED, as the entries above",
    failureMode:
      "SILENT. A readable grant lets any PostgREST role list which worker, company login and " +
      "admin ids exist; a writable one lets it change anyone's theme",
  },
  // 0167 (#2747 item 8): THE API names `outbound_signals` only while OUTBOUND_SIGNALS_ROLLOUT is
  // on (the stage transaction's queue, the sender's sweep), so a deploy ahead of the migration
  // breaks no request and the table is NOT a `table` entry. Listed for its lock (the 0134 rule).
  // APPLY BEFORE THE SWITCH (migration header).
  {
    id: "0167-outbound-signals-rls",
    migration: "0167_outbound_signals",
    kind: "rls",
    table: "outbound_signals",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which RVM students each company selected or hired, keyed by " +
      "worker id; an open grant lets any PostgREST role read those marks, or write a row the " +
      "sender would post to RVM as a company's selection",
  },
  // 0168 (#2753 items 4 and 7): THE API names `worker_activity` only while WORKER_ACTIVITY_ENABLED
  // is on (the interceptor's and Campus's writes, the last-active read), so a deploy ahead of the
  // migration breaks no request and the table is NOT a `table` entry. Listed for its lock (the 0134
  // rule). APPLY BEFORE THE SWITCH (migration header).
  {
    id: "0168-worker-activity-rls",
    migration: "0168_worker_activity",
    kind: "rls",
    table: "worker_activity",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records every day each worker used the app, keyed by worker id; an " +
      "open grant lets any PostgREST role read that daily pattern, or write a day that clears " +
      "a worker's not-recently-active mark",
  },
  // 0169 (#2753 item 6): THE API names `worker_search_exits` only while SEARCH_EXIT_ENABLED is on
  // (the worker routes, the search pool's predicate, the unlock refusal), so a deploy ahead of the
  // migration breaks no request and the table is NOT a `table` entry. Listed for its lock (the 0134
  // rule). APPLY BEFORE THE SWITCH (migration header).
  {
    id: "0169-worker-search-exits-rls",
    migration: "0169_worker_search_exits",
    kind: "rls",
    table: "worker_search_exits",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. A readable grant lets any PostgREST role list which workers left company search; " +
      "a writable one lets it take any worker out of every company's search, or put one back " +
      "who asked to leave",
  },
  // 0170 (#2753 item 9): THE API names `hires` only while HIRE_RECORDS_ENABLED is on (the stage
  // transaction's hire source, GET /admin/hires), so a deploy ahead of the migration breaks no
  // request and the table is NOT a `table` entry. Listed for its lock (the 0134 rule). APPLY
  // BEFORE THE SWITCH (migration header).
  {
    id: "0170-hires-rls",
    migration: "0170_hires",
    kind: "rls",
    table: "hires",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which workers each company hired, keyed by worker and company " +
      "id; an open grant lets any PostgREST role read those hires, or write a confirmed hire that " +
      "counts toward the target",
  },
  // 0171 (#2753 item 11): THE API names `pay_on_joining_hires` only while
  // PAY_ON_JOINING_RECORDS_ENABLED is on (every admin route is a 404 before a query while it is
  // off), so a deploy ahead of the migration breaks no request and the table is NOT a `table`
  // entry. Listed for its lock (the 0134 rule). APPLY BEFORE THE SWITCH (migration header).
  {
    id: "0171-pay-on-joining-hires-rls",
    migration: "0171_pay_on_joining_hires",
    kind: "rls",
    table: "pay_on_joining_hires",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which worker each pilot factory hired, the fee in paise and the " +
      "partner's share, with an admin's free-text note; an open grant lets any PostgREST role " +
      "read the pilot's commercial terms, or write a hire record ops would act on",
  },
  // 0172 (#2753 item 10): THE API names `unlock_outcomes` only while UNLOCK_FOLLOWUP_ENABLED is on
  // (the due list, the company's answer, the desk's not_reached), so a deploy ahead of the
  // migration breaks no request and the table is NOT a `table` entry. Listed for its lock (the 0134
  // rule). APPLY BEFORE THE SWITCH (migration header).
  {
    id: "0172-unlock-outcomes-rls",
    migration: "0172_unlock_outcomes",
    kind: "rls",
    table: "unlock_outcomes",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records what each company said became of every contact it opened, " +
      "keyed by unlock, worker and company id; an open grant lets any PostgREST role read those " +
      "answers, or write a `hired` that the launch test counts",
  },
  // 0173 (#2753 item 5): THE API names `still_looking_checks` only while
  // STILL_LOOKING_CHECK_ENABLED is on (both worker routes are a 404 and the sweep reads nothing
  // while it is off), so a deploy ahead of the migration breaks no request and the table is NOT a
  // `table` entry. Listed for its lock (the 0134 rule). APPLY BEFORE THE SWITCH (migration header).
  {
    id: "0173-still-looking-checks-rls",
    migration: "0173_still_looking_checks",
    kind: "rls",
    table: "still_looking_checks",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records, per worker id, when he was asked whether he is still looking " +
      "and what he answered (yes, not now, hired); an open grant lets any PostgREST role read who " +
      "is job hunting, or write an answer that takes a worker out of company search",
  },
  // 0174 (#2749 items 2-4): expiring credit lots. Unconditional - no flag - because every wallet
  // writer goes through packages/db/src/credit-wallet.ts, which names `credit_lots` on every
  // grant, spend and expiry, and Drizzle 0.45 names every model column (so `credit_ledger.lot_id`)
  // in each ledger insert. APPLY BEFORE DEPLOY, from the PR branch before the merge (header).
  // (`credit_lots_payment_order_uq` is not an `index` entry: that probe checks 0078's shape.)
  {
    id: "0174-credit-lots-table",
    migration: "0174_credit_lots",
    kind: "table",
    table: "credit_lots",
    requiredBy:
      "credit-wallet.ts (lockWallet → align → lots → ledger) on every wallet move: " +
      "UnlocksRepository.tryDebit (every contact open), creditPack (POST /payer/credits and the " +
      "ops POST /payers/:payerId/credits), claimAndCreditPaymentOrderWithinTx (Razorpay verify + " +
      "webhook), AdminActionsRepository.grantCredits, FreeTierService.grantForPayer (signup), " +
      "db:grant:free-tier, the credit-lot-expiry sweep, and the GET /payer/credits lots read",
    failureMode:
      "every contact open, pack purchase, Razorpay settle (5xx, so Razorpay redelivers), admin " +
      "grant and signup free-tier grant fails (relation does not exist), and GET /payer/credits " +
      "500s. Old builds on a migrated database are fine (they name neither object); new builds " +
      "on an unmigrated one are not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0174-credit-ledger-lot-id",
    migration: "0174_credit_lots",
    kind: "column",
    table: "credit_ledger",
    object: "lot_id",
    requiredBy:
      "every credit_ledger insert (Drizzle 0.45 lists every model column): the unlock debit " +
      "(UnlocksRepository.appendLedger), the grant and expiry lines in credit-wallet.ts; and " +
      "every bare `select()` of credit_ledger",
    failureMode:
      "every ledger write fails (column does not exist), so every contact open, purchase, settle " +
      "and grant rolls back. APPLY-BEFORE-DEPLOY, same reason as the table entry above",
  },
  {
    id: "0174-credit-ledger-lot-fk",
    migration: "0174_credit_lots",
    kind: "constraint",
    table: "credit_ledger",
    object: "credit_ledger_lot_id_credit_lots_id_fk",
    requiredBy:
      "no code path names it - it is the link that keeps a ledger line's lot real, the half of " +
      "balance = Σ ledger = Σ lots a hand-written statement could otherwise break",
    failureMode:
      "SILENT. A ledger line could name a lot that does not exist, and the per-lot audit trail " +
      "(which lot a credit came from, which lot expired) would stop being checkable",
  },
  {
    id: "0174-credit-lots-rls",
    migration: "0174_credit_lots",
    kind: "rls",
    table: "credit_lots",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table is every company's credit holdings and their expiry dates; an open " +
      "grant lets any PostgREST role read them, or write a lot that the next spend would honour",
  },
  // #2754 item 3: proven company sign-in phones. Every read of `payer_phone_proofs` fails CLOSED on
  // 42P01 (no phone counts as proven, so SMS sign-in sends nothing; the proof routes answer 503;
  // a phone change's proof drop runs in a savepoint that tolerates the missing table), so a deploy
  // ahead of the migration breaks no request and the table is NOT a `table` entry. Listed for its
  // lock (the 0134 rule). APPLY BEFORE THE SWITCH (PAYER_SMS_OTP_ENABLED; migration header).
  // The id and tag carry the slot number: regenerated with the migration when the slot moves.
  {
    id: "0175-payer-phone-proofs-rls",
    migration: "0175_payer_phone_proofs",
    kind: "rls",
    table: "payer_phone_proofs",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table decides which company an SMS code signs in: an open grant lets any " +
      "PostgREST role write a proof for its own account against a victim's phone hash and so " +
      "take over that company's SMS sign-in, or read which accounts hold a proven phone",
  },
  // 0176 (#2749 item 9 + the storage half of item 7): payment_orders' money in paise, product
  // kind, credit validity, purchase origin, and the `held` status. Unconditional - no flag -
  // because UnlocksRepository reads and writes payment_orders with bare `.select()` /
  // `.returning()` and Drizzle 0.45 names every model column there. APPLY BEFORE DEPLOY, from the
  // PR branch before the merge (header). The file applies in ONE transaction, so its column
  // entries also answer for the two CHECKs it widens in place under the same names
  // (`payment_orders_status_chk` gains `held`, `payment_orders_credits_pos_chk` binds credit packs
  // only), which a by-name probe cannot tell from the old ones.
  ...PAYMENT_ORDER_0176_COLUMNS.map(
    (column): SchemaRequirement => ({
      id: `0176-payment-orders-${column.replace(/_/g, "-")}`,
      migration: "0176_payment_order_money",
      kind: "column",
      table: "payment_orders",
      object: column,
      requiredBy:
        "UnlocksRepository.findPaymentOrder / createPaymentOrder / the settle claim / " +
        "holdPaymentOrder / markPaymentOrderFailed (bare `.select()` and `.returning()`, Drizzle " +
        "0.45 names every model column) — POST /payer/credits/order, POST /payer/credits/verify, " +
        "POST /payments/razorpay/webhook",
      failureMode:
        "every order creation, browser verify and Razorpay webhook fails (column does not exist); " +
        "the webhook 5xxs so Razorpay redelivers until the column exists. Dark in production " +
        "while PAYMENTS_ENABLE_REAL is off; the mock POST /payer/credits does not read the table",
    }),
  ),
  {
    id: "0176-payment-orders-money-sum-chk",
    migration: "0176_payment_order_money",
    kind: "constraint",
    table: "payment_orders",
    object: "payment_orders_money_sum_chk",
    requiredBy:
      "no code path names it - PaymentGateway.createRealOrder stamps the gstPriceLine it computed; " +
      "this is the database's half of 'taxable + GST + round-off = total = amount_inr x 100, a " +
      "whole rupee', which the settle's amount check relies on",
    failureMode:
      "SILENT. An order could carry a total that is not the sum of its parts or not the rupee " +
      "column, so the settle would compare a capture with a wrong expectation and hold (or " +
      "grant) on bad data",
  },
  {
    id: "0176-payment-orders-pack-code-chk",
    migration: "0176_payment_order_money",
    kind: "constraint",
    table: "payment_orders",
    object: "payment_orders_pack_code_chk",
    requiredBy:
      "no code path names it - `pack_code` NOT NULL became nullable for #2751's products, and " +
      "this CHECK is what still requires a credit-pack order to name its pack",
    failureMode:
      "SILENT. A credit-pack order without a pack code could be stored; its grant would then " +
      "carry no pack on the ledger and the lot",
  },
  {
    id: "0176-payment-orders-origin-posting-fk",
    migration: "0176_payment_order_money",
    kind: "constraint",
    table: "payment_orders",
    object: "payment_orders_origin_job_posting_id_job_postings_id_fk",
    requiredBy:
      "no code path names it - UnlockService stores only a posting the buyer tenant owns; the " +
      "FK keeps the id a real posting and nulls it when the posting is deleted",
    failureMode:
      "SILENT. An order could name a posting that does not exist, and the purchase-origin " +
      "numbers (#2781) would count it",
  },
  // #2755 part B: the numbers screen's weekly snapshot and its recompute log. Nothing names either
  // table while ADMIN_NUMBERS_ENABLED is off; with it on and the tables missing, the weekly route
  // answers 503 (42P01) and the sweep logs and writes nothing, so a deploy ahead of the migration
  // breaks no request and neither is a `table` entry. Listed for their locks (the 0134 rule).
  // APPLY BEFORE THE SWITCH (migration header). The ids and tag carry the slot number:
  // regenerated with the migration when the slot moves.
  {
    id: "0177-numbers-weekly-rls",
    migration: "0177_numbers_weekly",
    kind: "rls",
    table: "numbers_weekly",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table is the company's weekly commercial figures (paying companies, revenue " +
      "by pack, hires): an open grant lets any PostgREST role read them, or rewrite a frozen week " +
      "the CEO screen and the investor numbers are read from",
  },
  {
    id: "0177-numbers-recompute-log-rls",
    migration: "0177_numbers_weekly",
    kind: "rls",
    table: "numbers_recompute_log",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table is the only record of who rewrote a frozen week and why (the operator's " +
      "own words): an open grant lets any PostgREST role read the reasons, or delete the record " +
      "of a recompute",
  },
  // #2750 item 1: the credit rules' settings. Nothing names `credit_rules_config` while
  // CREDIT_RULES_ROLLOUT is off (the admin routes answer 404, no rule is read), and with it on a
  // 42P01 reads as "no row" (the brief's defaults), so a deploy ahead of the migration breaks no
  // request and the table is NOT a `table` entry. Listed for its lock (the 0134 rule). APPLY
  // BEFORE THE SWITCH (migration header). The id and tag carry the slot number: regenerated with
  // the migration when the slot moves.
  {
    id: "0178-credit-rules-config-rls",
    migration: "0178_credit_rules_config",
    kind: "rls",
    table: "credit_rules_config",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table sets what every contact costs and every credit limit; an open grant " +
      "lets any PostgREST role write an active revision (contacts at the lowest cost, no weekly " +
      "limit, an uncapped goodwill grant) that the next read would honour",
  },
  // #2755 item 9: launch test A's records. THE API names `launch_test_cohort` and
  // `launch_test_shares` only while ADMIN_NUMBERS_ENABLED is on (every `/admin/launch-tests/*`
  // route is a 404 before a query while it is off; with it on and the tables missing the cohort
  // routes answer 503), so a deploy ahead of the migration breaks no request and neither is a
  // `table` entry. Listed for their locks (the 0134 rule). APPLY BEFORE THE SWITCH (migration
  // header). The ids and tag carry the slot number: regenerated with the migration when it moves.
  {
    id: "0179-launch-test-cohort-rls",
    migration: "0179_launch_tests",
    kind: "rls",
    table: "launch_test_cohort",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table holds each launch-test factory's encrypted name and phone, the phone's " +
      "keyed hash, its payment link and whether it paid; an open grant lets any PostgREST role " +
      "read the pre-launch sales list and its results, or write a `paid` the test counts",
  },
  {
    id: "0179-launch-test-shares-rls",
    migration: "0179_launch_tests",
    kind: "rls",
    table: "launch_test_shares",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which workers' profiles were sent to which factory, keyed by " +
      "worker id; an open grant lets any PostgREST role read whose profile went where, or add " +
      "a share past the five-per-factory limit the service enforces",
  },
  // #2755 part C: the out-of-credits call log. Nothing names the table while
  // ADMIN_NUMBERS_ENABLED is off; with it on and the table missing, the call list still answers
  // (`last_call: null`) and the POST answers 503 (42P01), so a deploy ahead of the migration breaks
  // no request and it is not a `table` entry. Listed for its lock (the 0134 rule). APPLY BEFORE
  // THE SWITCH (migration header). The id and tag carry the slot number: regenerated with the
  // migration when the slot moves.
  {
    id: "0180-credit-call-log-rls",
    migration: "0180_credit_call_log",
    kind: "rls",
    table: "credit_call_log",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which companies ran out of credits, who on the team called each " +
      "one and what the call came to: an open grant lets any PostgREST role read the sales " +
      "pipeline, or write a call result the telecaller then trusts",
  },
  // #2750 item 5: the placement team's waivers and the opens they paid for. Nothing names either
  // table while CREDIT_RULES_ROLLOUT is off (the waiver routes answer 404 and no open reads a
  // waiver), and with it on a 42P01 reads as "no waiver" on the open (the routes answer 503), so a
  // deploy ahead of the migration breaks no request and neither is a `table` entry. Listed for
  // their locks (the 0134 rule). APPLY BEFORE THE SWITCH (migration header). The ids and tag
  // carry the slot number: regenerated with the migration when the slot moves.
  {
    id: "0181-rvm-applicant-waivers-rls",
    migration: "0181_rvm_applicant_waivers",
    kind: "rls",
    table: "rvm_applicant_waivers",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table decides which companies open RVM applicants for no credit, and holds " +
      "the encrypted names of the staff who set each waiver; an open grant lets any PostgREST " +
      "role write an active waiver (free opens for any company) or read who waived what",
  },
  {
    id: "0181-rvm-waiver-uses-rls",
    migration: "0181_rvm_applicant_waivers",
    kind: "rls",
    table: "rvm_waiver_uses",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which open each waiver paid for, keyed by unlock id; an open " +
      "grant lets any PostgREST role read which company opened which RVM applicant for free, " +
      "or rewrite the count the placement team reads",
  },
  {
    id: "0192-rvm-waiver-end-dates-rls",
    migration: "0192_rvm_waiver_end_dates",
    kind: "rls",
    table: "rvm_waiver_end_dates",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table decides when a placement-team waiver stops freeing a company's RVM " +
      "applicants; an open grant lets any PostgREST role push a waiver's end date out (free " +
      "opens after the placement team meant them to stop) or read which companies are waived",
  },
  {
    id: "0195-campus-drive-request-erasures-rls",
    migration: "0195_campus_drive_request_erasures",
    kind: "rls",
    table: "campus_drive_request_erasures",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table is how RVM's Campus learns to delete its copy of a deleted drive " +
      "request's contact (#2811); an open grant lets any PostgREST role delete a tombstone (Campus " +
      "then keeps a contact BadaBhai erased) or forge one (Campus deletes a live request's copy)",
  },
  // #2887: the bulk student move. Every statement naming these tables asks first whether
  // `student_visibility` exists (the reach statements key on that alone; search, the open gate and
  // the admin routes also wait for STUDENT_MOVE_ENABLED), so a deploy ahead of the migration
  // breaks no request and none is a `table` entry. Listed for their locks (the 0134 rule). APPLY
  // BEFORE THE SWITCH (migration header). The ids and tag carry the slot number: regenerated
  // with the migration when the slot moves.
  {
    id: "0182-student-import-batches-rls",
    migration: "0182_student_move",
    kind: "rls",
    table: "student_import_batches",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table is the record of every student import run (when, which kind, its " +
      "counts); an open grant lets any PostgREST role rewrite a run's status, which the " +
      "rollback reads to decide what it may undo",
  },
  {
    id: "0182-student-import-rows-rls",
    migration: "0182_student_move",
    kind: "rls",
    table: "student_import_rows",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which Campus candidate became which worker in each run and " +
      "whether the run created him; an open grant lets any PostgREST role read the mapping or " +
      "flip `worker_created`, which is what `--rollback` deletes by",
  },
  {
    id: "0182-student-import-subjects-rls",
    migration: "0182_student_move",
    kind: "rls",
    table: "student_import_subjects",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table maps each Campus candidate id to his BadaBhai worker; an open grant " +
      "lets any PostgREST role read the mapping or repoint it, so a later sync writes one " +
      "student's profile onto another worker",
  },
  {
    id: "0182-worker-field-sources-rls",
    migration: "0182_student_move",
    kind: "rls",
    table: "worker_field_sources",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table is what stops a sync overwriting a field the worker edited himself; an " +
      "open grant lets any PostgREST role flip a marker back to `campus_import`, and the next " +
      "sync silently replaces the worker's own words",
  },
  {
    id: "0182-student-visibility-rls",
    migration: "0182_student_move",
    kind: "rls",
    table: "student_visibility",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table decides whether a moved student is matched and shown to companies; an " +
      "open grant lets any PostgREST role make every hidden student visible (or hide every " +
      "visible one) with no admin, reason or audit row",
  },
  // #2754 item 4: the Campus company import ledger. Only the import CLI names it (no route, sweep or
  // read path), so a deploy ahead of the migration breaks nothing and it is not a `table` entry.
  // Listed for its locks (the 0134 rule). The ids and tag carry the slot number: regenerated with
  // the migration when the slot moves.
  {
    id: "0183-company-import-batches-rls",
    migration: "0183_company_import",
    kind: "rls",
    table: "company_import_batches",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table names every import batch, whether it was a test, who ran it and the manifest counts of each Campus export; an open grant lets any PostgREST role read the move's history or mark a batch rolled back, which the CLI then trusts",
  },
  // #2754 item 4: the Campus company import ledger. Only the import CLI names it (no route, sweep or
  // read path), so a deploy ahead of the migration breaks nothing and it is not a `table` entry.
  // Listed for its locks (the 0134 rule). The ids and tag carry the slot number: regenerated with
  // the migration when the slot moves.
  {
    id: "0183-company-import-rows-rls",
    migration: "0183_company_import",
    kind: "rls",
    table: "company_import_rows",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table maps every moved Campus company, job, application and balance to its BadaBhai row; an open grant lets any PostgREST role read which companies moved and rewrite the map that --rollback uses to archive accounts, close postings and reverse converted credits",
  },
  // #2891: a Campus-origin posting held from BadaBhai workers until an admin opens it. The worker
  // fragment reads the table unconditionally (no switch, by the #2746 rule), so it is a `table`
  // entry: APPLY BEFORE DEPLOY (migration header). Plus its lock. The ids and tag carry the slot
  // number: regenerated with the migration when the slot moves.
  {
    id: "0184-job-posting-worker-visibility",
    migration: "0184_job_posting_worker_visibility",
    kind: "table",
    table: "job_posting_worker_visibility",
    requiredBy:
      "reachesBadaBhaiWorkers() (job-visibility.ts), applied UNCONDITIONALLY by every BadaBhai " +
      "worker read (feed, search, job detail, apply) and inside the reach core " +
      "(materializeJobReachWithin, D5, the worker reconcile, the agency-twin sync, " +
      "db:verify:match-v1); the Campus post-for-company route (holdPostingFromWorkers) and the " +
      "admin worker-visibility routes",
    failureMode:
      "every worker feed, search, job detail and apply 500s (relation does not exist), every " +
      "reach write fails, and Campus post-for-company 500s after creating a draft. Old builds on " +
      "a migrated database are fine (a superset); new builds on an unmigrated one are not, which " +
      "is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0184-job-posting-worker-visibility-rls",
    migration: "0184_job_posting_worker_visibility",
    kind: "rls",
    table: "job_posting_worker_visibility",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table decides which Campus-origin postings reach BadaBhai workers; an open " +
      "grant lets any PostgREST role turn a posting's worker visibility on (bypassing the " +
      "admin decision and its audit row) or read which Campus jobs are held",
  },
  // #2750 item 7: the couldn't-reach cases and the desk's call attempts. Nothing names either
  // table while CREDIT_RULES_ROLLOUT is off (the payer and desk routes answer 404, the deadline
  // sweep does nothing), and with it on a 42P01 is a 503 on the routes and a logged wait in the
  // sweep, so a deploy ahead of the migration breaks no request and neither is a `table` entry.
  // Listed for their locks (the 0134 rule). APPLY BEFORE THE SWITCH (migration header). The ids
  // and tag carry the slot number: regenerated with the migration when the slot moves.
  {
    id: "0185-contact-reach-cases-rls",
    migration: "0185_contact_reach_cases",
    kind: "rls",
    table: "contact_reach_cases",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table decides whose credits come back: an open grant lets any PostgREST role " +
      "insert or close a case as not reached (credits returned for a contact that was reached) " +
      "or read which company could not reach which worker",
  },
  {
    id: "0185-contact-reach-attempts-rls",
    migration: "0185_contact_reach_cases",
    kind: "rls",
    table: "contact_reach_attempts",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which admin called which case when and what happened; an open " +
      "grant lets any PostgREST role read the desk's work or forge attempts on a case",
  },
  // #2750 item 10: admin refunds of real paid packs. Nothing names the table until GST credit
  // notes exist (every refund route answers 503 first), and with them a 42P01 is a 503 on the
  // routes and a logged acknowledgement on the refund webhook, so a deploy ahead of the migration
  // breaks no request and it is not a `table` entry. Listed for its lock (the 0134 rule). APPLY
  // BEFORE REFUNDS ARE TURNED ON (migration header). The id and tag carry the slot number:
  // regenerated with the migration when the slot moves.
  {
    id: "0186-payment-refunds-rls",
    migration: "0186_payment_refunds",
    kind: "rls",
    table: "payment_refunds",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which payments were refunded and drives the webhook's status " +
      "updates; an open grant lets any PostgREST role read the company refunds or forge a row " +
      "that marks a refund processed",
  },
  // #2751 items 1 to 3: which posting button a company tapped. Nothing names the table while the
  // `posting_choice` switch is off for a company (the default), and armed with the table missing
  // the publish still succeeds (the record runs after it committed and its error is swallowed), so a
  // deploy ahead of the migration breaks no request and it is not a `table` entry. Listed for its
  // lock (the 0134 rule). APPLY BEFORE THE SWITCH (migration header). The id and tag carry the slot
  // number: regenerated with the migration when the slot moves.
  {
    id: "0187-job-posting-choices-rls",
    migration: "0187_job_posting_choices",
    kind: "rls",
    table: "job_posting_choices",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which posting button each company tapped, the share the numbers " +
      "screen reports; an open grant lets any PostgREST role read every company's choices or forge " +
      "rows that skew the count",
  },
  // #2749 part 4: GST invoices and credit notes. APPLY BEFORE DEPLOY (migration header): the payer
  // routes name `payer_billing_details`, `invoices` and `credit_notes` unconditionally, and the real
  // checkout reads `seller_tax_config` and `payer_billing_details` before every new order. The
  // settle writes the invoice in a SAVEPOINT, so a missing table there never refuses money (the
  // credits are granted and `payment.invoice_not_issued` is recorded) - it is the routes that 500.
  // The ids and tag carry the slot number: regenerated with the migration when the slot moves.
  {
    id: "0188-payer-billing-details-table",
    migration: "0188_invoices",
    kind: "table",
    table: "payer_billing_details",
    requiredBy:
      "InvoicesRepository: GET/PUT /payer/billing-details, the real-checkout gate on " +
      "POST /payer/credits/order (BILLING_DETAILS_REQUIRED) and the buyer snapshot at settle",
    failureMode:
      "GET/PUT /payer/billing-details 500; the real checkout answers 503 INVOICES_UNAVAILABLE for " +
      "every company (fails closed, no order); a settle grants the credits with no invoice",
  },
  {
    id: "0188-seller-tax-config-table",
    migration: "0188_invoices",
    kind: "table",
    table: "seller_tax_config",
    requiredBy:
      "InvoicesRepository: the real-checkout gate (INVOICES_UNAVAILABLE), the invoice at settle " +
      "and the credit note in the refund transaction",
    failureMode:
      "the real checkout answers 503 INVOICES_UNAVAILABLE; a settle grants the credits with no " +
      "invoice (payment.invoice_not_issued); a refund answers 503 before any write",
  },
  {
    id: "0188-invoice-number-series-table",
    migration: "0188_invoices",
    kind: "table",
    table: "invoice_number_series",
    requiredBy: "InvoicesRepository.nextNumber: every invoice and credit note number, gap-free",
    failureMode:
      "no invoice or credit note can be numbered: a settle grants the credits with no invoice " +
      "(payment.invoice_not_issued, logged at ERROR) and a refund rolls back",
  },
  {
    id: "0188-invoices-table",
    migration: "0188_invoices",
    kind: "table",
    table: "invoices",
    requiredBy:
      "GET /payer/invoices, GET /payer/invoices/:id/download, the invoice written at settle and " +
      "the refund's invoice read (NO_INVOICE_FOR_ORDER)",
    failureMode:
      "GET /payer/invoices and the download 500; every settle grants the credits with no invoice " +
      "(payment.invoice_not_issued); every refund rolls back",
  },
  {
    id: "0188-credit-notes-table",
    migration: "0188_invoices",
    kind: "table",
    table: "credit_notes",
    requiredBy:
      "GET /payer/invoices (each invoice's credit note), GET /payer/credit-notes/:id/download and " +
      "the credit note written in the refund transaction",
    failureMode: "GET /payer/invoices and the credit-note download 500; every refund rolls back",
  },
  ...(
    [
      [
        "seller_tax_config",
        "the seller's GSTIN, PAN and address, and the prefixes every number uses; a write grant lets any PostgREST role re-point every future invoice",
      ],
      [
        "payer_billing_details",
        "every company's billing state and encrypted GSTIN, name and address; a write grant lets any role change where a company's tax is due",
      ],
      [
        "invoice_number_series",
        "the gap-free counters; a write grant lets any role skip or reuse invoice numbers",
      ],
      [
        "invoices",
        "every tax invoice and its encrypted buyer snapshot; a write grant lets any role forge or alter a tax record",
      ],
      [
        "credit_notes",
        "every credit note; a write grant lets any role forge one against any invoice",
      ],
    ] as const
  ).map(
    ([table, holds]): SchemaRequirement => ({
      id: `0188-${table.replace(/_/g, "-")}-rls`,
      migration: "0188_invoices",
      kind: "rls",
      table,
      requiredBy:
        "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
        "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
        "regenerate drops, and nothing in ordinary CI notices",
      failureMode: `SILENT. The table holds ${holds}`,
    }),
  ),
  // #2751 items 4 to 13: Managed Hiring. Nothing names the three tables (and nothing writes a
  // `managed_hiring` payment order) while the `managed_hiring` switch is off for every company (the
  // default): the routes answer 404, the contact-cost read skips the tracker and the sweep skips. A
  // deploy ahead of the migration therefore breaks no request, and none is a `table` entry. Listed
  // for their locks (the 0134 rule). APPLY BEFORE THE SWITCH (migration header). The ids and tags
  // carry the slot number: regenerated with the migration when the slot moves.
  {
    id: "0189-managed-hiring-orders-rls",
    migration: "0189_managed_hiring",
    kind: "rls",
    table: "managed_hiring_orders",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table holds every company's paid Managed Hiring orders and their deadlines; an " +
      "open grant lets any PostgREST role read them or forge a row that marks an order met",
  },
  {
    id: "0189-managed-hiring-interest-rls",
    migration: "0189_managed_hiring",
    kind: "rls",
    table: "managed_hiring_interest",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The tracker names workers and carries staff notes, and a row makes a contact free " +
      "for the company; an open grant lets any PostgREST role read the notes or forge a row that " +
      "opens a worker without credits",
  },
  {
    id: "0189-managed-hiring-callback-requests-rls",
    migration: "0189_managed_hiring",
    kind: "rls",
    table: "managed_hiring_callback_requests",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The admin callback queue; an open grant lets any PostgREST role read which " +
      "companies asked for a call or forge requests",
  },
  // #2956 / #2957: the admin's decision on where each job shows, and the trades RVM trains. Only the
  // admin audience routes name either table, and they answer 404 while ADMIN_JOB_AUDIENCE_ENABLED is
  // off (the default), so a deploy ahead of the migration breaks no request and neither is a
  // `table` entry. Listed for their locks (the 0134 rule). APPLY BEFORE THE SWITCH (migration
  // header). The ids and tag carry the slot number: regenerated with the migration when it moves.
  {
    id: "0190-job-posting-audience-decisions-rls",
    migration: "0190_admin_job_audience",
    kind: "rls",
    table: "job_posting_audience_decisions",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which admin decided where each job shows; an open grant lets any " +
      "PostgREST role forge or erase a decision, hiding a job from the admin's to-decide list",
  },
  {
    id: "0190-campus-trades-rls",
    migration: "0190_admin_job_audience",
    kind: "rls",
    table: "campus_trades",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The list decides which trades an admin may send to Campus; an open grant lets any " +
      "PostgREST role add a trade RVM does not teach, so jobs in it can reach RVM students",
  },
  // #3002: the per-trade release switch. Only the admin trade-release routes and
  // TradeReleaseService name the table, and both fail closed on a missing table (the reads
  // answer off, the write answers 503), so a deploy ahead of the migration breaks no request
  // and it is not a `table` entry. Listed for its lock (the 0134 rule). APPLY BEFORE THE
  // READERS (#3005, #3006, #3014, which are the first unconditional readers).
  {
    id: "0198-trade-release-rls",
    migration: "0198_trade_release",
    kind: "rls",
    table: "trade_release",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table decides which trades a company may post and which trade forms are " +
      "live; an open grant lets any PostgREST role switch a trade on (companies post into an " +
      "unreviewed trade) or off (a live trade stops being postable)",
  },
  // #3048: the minimum supported app build. Only AppVersionService names the table, and every
  // reader of it fails safe on a missing table (the 426 guard fails OPEN, GET /app-config and the
  // admin routes answer 503), so a deploy ahead of the migration breaks no request and it is not a
  // `table` entry. Listed for its lock (the 0134 rule).
  {
    id: "0199-app-release-policy-rls",
    migration: "0199_app_release_policy",
    kind: "rls",
    table: "app_release_policy",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table decides which installed app builds may write; an open grant lets any " +
      "PostgREST role raise a minimum (every worker on an older build is stopped from writing) " +
      "or point the update button at another link",
  },
  // #2787: the send log of the first sign-in message to a moved company. Only the import CLI names
  // it (no route, sweep or read path), so a deploy ahead of the migration breaks nothing and it is
  // not a `table` entry. Listed for its locks (the 0134 rule). The id and tag carry the slot number:
  // regenerated with the migration when the slot moves.
  {
    id: "0193-company-import-notices-rls",
    migration: "0193_company_import_notices",
    kind: "rls",
    table: "company_import_notices",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which moved companies were sent their first sign-in message; an " +
      "open grant lets any PostgREST role mark a notice sent so a company is never told how to sign in, " +
      "or erase the log so every company is messaged again",
  },
  // 0134: THE API names `payer_applicant_stages` only while PAYER_APPLICANT_STAGES_ENABLED is on
  // (owner ruling 2026-10-07, the payer pipeline board), so a deploy ahead of the migration breaks
  // no request and the table is NOT a `table` entry. It is listed for its lock, exactly as 0128's
  // table is. APPLY BEFORE THE FLAG (migration header).
  {
    id: "0134-payer-applicant-stages-rls",
    migration: "0134_payer_applicant_stages",
    kind: "rls",
    table: "payer_applicant_stages",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table records which applicants each payer shortlisted or passed on which " +
      "posting, keyed by worker id; an open grant exposes every payer's hiring triage to every " +
      "PostgREST role while every surface keeps working",
  },
  // 0135: THE API tolerates both tables MISSING (#2297, ADR-0056 — every read and write treats
  // 42P01 as "no history"), so a deploy ahead of the migration breaks no request and neither table
  // is a `table` entry. Both are listed for their locks. APPLY AT ANY TIME AFTER THE DEPLOY.
  {
    id: "0135-companion-messages-rls",
    migration: "0135_companion_history",
    kind: "rls",
    table: "companion_messages",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table holds every worker's Bada Bhai chat for 7 days in his own words, keyed " +
      "by worker id; an open grant exposes that prose to every PostgREST role while every " +
      "surface keeps working",
  },
  {
    id: "0135-companion-conversation-summaries-rls",
    migration: "0135_companion_history",
    kind: "rls",
    table: "companion_conversation_summaries",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table holds the model-written notes about each worker's conversation, keyed " +
      "by worker id; an open grant exposes them to every PostgREST role while every surface " +
      "keeps working",
  },
  {
    id: "0125-resume-history-generation-source",
    migration: "0125_resume_history",
    kind: "column",
    table: "generated_resumes",
    object: "generation_source",
    requiredBy:
      "every `select().from(generatedResumes)` — Drizzle names every schema column — so " +
      "WorkersRepository.latestResume, ResumeRepository.findById/listHistory, the render worker " +
      "and the employer-disclosure resume read all name it unconditionally. " +
      "`generation_trigger` is added by the same migration and fails together",
    failureMode:
      "EVERY résumé read 500s (column does not exist): the Resume tab, GET /workers/me/profile, " +
      "GET /resume/document, the render worker and the payer disclosure path. APPLY BEFORE DEPLOY",
  },
  {
    id: "0125-resume-history-seeded-from-import",
    migration: "0125_resume_history",
    kind: "column",
    table: "worker_profiles",
    object: "seeded_from_import_id",
    requiredBy:
      "every `select().from(workerProfiles)` names it — ProfilesRepository.findById on confirm and " +
      "on generate, WorkersRepository.latestProfile on every chat finalize, the extraction " +
      "processor's create. `resume_update_accepted_at` is added by the same migration and fails " +
      "together",
    failureMode:
      "EVERY profile read and write 500s (column does not exist): extraction stops creating " +
      "profiles, confirm fails, the Resume tab and the profile screens fail. APPLY BEFORE DEPLOY",
  },
  {
    id: "0117-profile-correction-rls",
    migration: "0117_profile_correction",
    kind: "rls",
    table: "profile_correction",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated",
    failureMode:
      "SILENT. A correction row links a worker's profile to the interview it was corrected " +
      "against, with when and which field — correction linkage across the worker base, to " +
      "every PostgREST role. Both surfaces keep working, so nothing reports it",
  },
  {
    id: "0084-ai-call-traces-table",
    migration: "0083_ai_call_traces",
    kind: "table",
    table: "ai_call_traces",
    requiredBy:
      "AdminAiTracesRepository.list + .byId on GET /admin/ai-traces — named unconditionally in " +
      "the SELECT. AiTraceRecorder names it too, on every AI call, but that write is deliberately " +
      "OUTSIDE the caller's transaction inside its own catch, so it is NOT what puts this entry here",
    failureMode:
      "SPLIT, and that is why it is worth listing rather than assuming. The WRITE fails soft: " +
      "every AI call still succeeds and every trace is silently dropped (counted, and logged once " +
      "per process) — the 0078 shape exactly, a signal that stops being collected with nothing on " +
      "fire. The READ is the loud half: GET /admin/ai-traces 500s on first page load. Neither " +
      "half degrades in a way that names the missing table, which is the whole reason to be able " +
      "to ASK",
  },
  {
    id: "0084-ai-call-traces-rls",
    migration: "0083_ai_call_traces",
    kind: "rls",
    table: "ai_call_traces",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated. Same exception the 0080 RLS entry already makes to this manifest's usual bar",
    failureMode:
      "SILENT, and the worst instance of it on this spine. This table holds the prompt and the " +
      "completion of EVERY AI call for EVERY worker — `worker_feedback` is one worker's paragraph " +
      "by comparison. The ciphertext CHECK still holds without RLS, so a reader gets tokens rather " +
      "than prose; what a lost lock hands over is the LINKAGE (which worker, which session, which " +
      "task, when, how long) across the entire worker base, to every PostgREST role. Without FORCE " +
      "the owner — the only connection the backend uses — bypasses every policy. Both surfaces " +
      "keep working, so nothing reports it",
  },
  ...R39_RLS_REQUIREMENTS,
  ...GAP_DB_21_RLS_REQUIREMENTS,
  // 0156 (#2557 B4, candidate read table): the projector upserts unconditionally
  // on every poll tick and the nightly rebuild scans it — no flag — so app code
  // deployed against an unmigrated DB breaks the tick on every run. Registered
  // up front. APPLY BEFORE DEPLOY.
  {
    id: "0156-candidate-read-table",
    migration: "0156_candidate_read_table",
    kind: "table",
    table: "admin_candidate_index",
    requiredBy:
      "CandidateIndexRepository.upsertRow on every poll-tick projection, " +
      "listWorkerIds on the nightly rebuild, and the backfill CLI — all name the " +
      "table unconditionally. `admin_candidate_index_cursor` rides the same migration " +
      "and fails together",
    failureMode:
      "the candidate-index poll tick 500s (relation does not exist) on every run and " +
      "the read table stays empty, so the Candidates data bank never populates. Old " +
      "builds on a migrated database are fine (a superset); new builds on an " +
      "unmigrated one are not, which is why this is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0156-candidate-read-table-rls",
    migration: "0156_candidate_read_table",
    kind: "rls",
    table: "admin_candidate_index",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated",
    failureMode:
      "SILENT. The table keys every worker to folded search labels plus phone/name lookup " +
      "hashes; without FORCE the owner bypasses every policy and without the REVOKEs every " +
      "PostgREST role can read the whole linkage. Both surfaces keep working, so nothing " +
      "reports it",
  },
  {
    id: "0156-candidate-read-cursor-rls",
    migration: "0156_candidate_read_table",
    kind: "rls",
    table: "admin_candidate_index_cursor",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated",
    failureMode:
      "SILENT. The cursor is a timestamp only, but the posture here is table-DEFAULT: every " +
      "table in this manifest carries the lock, so a missing one is a drift report, not a debate",
  },
  // 0158 (#2555 B2, cost ledger that survives account deletion): the per-finished-
  // profile ledger — opaque ids (FK-free, so erasure cannot cascade here),
  // completed_at, the spend-time test flag and the source enum. Unconditional — no
  // flag — because the writer (ProfileExtractionProcessor names these columns
  // explicitly) and the admin dashboard denominator read this table on every summary.
  // Registered up front.
  {
    id: "0158-cost-ledger",
    migration: "0158_cost-ledger",
    kind: "table",
    table: "profile_completion_ledger",
    requiredBy:
      "ProfileExtractionProcessor's same-transaction ledger insert beside the " +
      "profile.extraction_completed emit, the db:backfill:cost-ledger historical insert, " +
      "and the admin dashboard profiling-denominator read — all of which name the table",
    failureMode:
      "profile completions 500 (relation does not exist) and the GET " +
      "admin/dashboard/summary denominator read 500s. Old builds on a migrated database " +
      "are fine (a superset); new builds on an unmigrated one are not, which is why this " +
      "is APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0158-cost-ledger-rls",
    migration: "0158_cost-ledger",
    kind: "rls",
    table: "profile_completion_ledger",
    requiredBy:
      "no code path — the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices: tests/e2e/rls-spine.e2e.test.ts is " +
      "skipIf-gated",
    failureMode:
      "SILENT. The ledger keys finished profiles to spend-time test flags; without FORCE " +
      "the owner bypasses every policy and without the REVOKEs every PostgREST role can " +
      "read the spend split. Both surfaces keep working, so nothing reports it",
  },
  // 0200 (self-serve company profile, job-portal parity): HQ city/state on both profile
  // tables, and the GSTIN hash btree becomes partial-unique. Unconditional — the new
  // POST /payer/company-profile upsert names hq_city/hq_state on every write and relies
  // on the 409 for duplicates. APPLY-BEFORE-DEPLOY.
  {
    id: "0200-company-profile-hq",
    migration: "0200_company_profile_hq_gst",
    kind: "column",
    table: "employer_profiles",
    object: "hq_city",
    requiredBy:
      "PayerCompanyProfileRepository.upsertProfile + findProfile on POST/GET " +
      "/payer/company-profile, and AdminCompaniesRepository.findProfile on the admin " +
      "company detail. `hq_state` and the agency_profiles pair ride the same migration",
    failureMode:
      "POST /payer/company-profile 500s (column does not exist) on every write; the " +
      "admin company detail 500s. Old builds on a migrated database are fine (a " +
      "superset); new builds on an unmigrated one are not, which is why this is " +
      "APPLY-BEFORE-DEPLOY",
  },
  {
    id: "0200-gst-unique",
    migration: "0200_company_profile_hq_gst",
    kind: "index",
    table: "employer_profiles",
    object: "employer_profiles_gst_number_hash_uq",
    // A partial-unique index has no `pg_constraint` row, so this is an `index` entry
    // (shape-checked against the indexdef), never a `constraint` one. The agency twin
    // rides the same migration and is covered by the same shape.
    indexShape: { unique: true, columns: ["gst_number_hash"], partial: true },
    requiredBy:
      "PayerCompanyProfileService.completeOwnProfile: the read check gives the 409 its " +
      "message and this partial-unique index closes the two-companies-one-GSTIN race. " +
      "The agency_profiles twin rides the same migration",
    failureMode:
      "SILENT RACE: two concurrent registrations with one GSTIN both pass the read " +
      "check and both store it — one legal entity registered twice, and the 409 " +
      "contract silently stops holding under concurrency",
  },
  // Migration 0201 (ADR-0071, #3113) — the one job design. Every posting projection selects the
  // six new columns, and every create writes `employment_type` / `posted_by`. APPLY-BEFORE-DEPLOY.
  {
    id: "0201-one-job-design",
    migration: "0201_one_job_design",
    kind: "column",
    table: "job_postings",
    object: "interview_mode",
    requiredBy:
      "JobPostingsRepository (every posting read and create, payer and ops), the admin " +
      "posting edit and AdminEntitiesRepository's job read. `employment_type`, " +
      "`interview_address`, `interview_at`, `posted_by` and `posted_by_staff_id` ride the " +
      "same migration",
    failureMode:
      "Every posting read and create 500s (column does not exist): the company's job list, " +
      "posting a job, the admin job pages. Old builds on a migrated database are fine (a " +
      "superset with a defaulted NOT NULL); new builds on an unmigrated one are not, which " +
      "is why this is APPLY-BEFORE-DEPLOY",
  },
  // Migration 0202 (#3115) — a company's logo. The logo routes and the company deletion's logo
  // sweep name the table. APPLY-BEFORE-DEPLOY.
  {
    id: "0202-payer-logos",
    migration: "0202_payer_logos",
    kind: "table",
    table: "payer_logos",
    requiredBy:
      "PayerLogoService (POST /payer/company-profile/logo/upload-url, PUT / GET / DELETE " +
      "/payer/company-profile/logo). The company deletion reaches it only by ON DELETE CASCADE",
    failureMode:
      "The logo routes 500 (relation does not exist) once COMPANY_LOGOS_BUCKET is set. Old " +
      "builds on a migrated database never name it",
  },
  {
    id: "0202-payer-logos-rls",
    migration: "0202_payer_logos",
    kind: "rls",
    table: "payer_logos",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. An open grant lets any PostgREST role read or rewrite which object is a " +
      "company's logo, pointing a company's page at another company's image",
  },
  // Migration 0203 (#3125) — the student's own consent to the move. The /student-move/consent
  // routes (behind STUDENT_MOVE_CONSENT_ENABLED) and the import CLI name the table; both ask for
  // it first. APPLY BEFORE THE SWITCH.
  {
    id: "0203-student-move-consents",
    migration: "0203_student_move_consents",
    kind: "table",
    table: "student_move_consents",
    requiredBy:
      "StudentMoveConsentService (GET / POST /student-move/consent, POST " +
      "/student-move/consent/withdraw) and import-campus-students.cli --apply",
    failureMode:
      "The routes answer 503 with STUDENT_MOVE_CONSENT_ENABLED on; the import dry run holds every " +
      "student and --apply is refused. Nobody can agree, so nobody moves. Old builds never name it",
  },
  {
    id: "0203-student-move-consents-rls",
    migration: "0203_student_move_consents",
    kind: "rls",
    table: "student_move_consents",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. An open grant lets any PostgREST role read which workers agreed to the move, or " +
      "insert a consent row, which would move a student who never agreed",
  },
  // #3125 item 4 — a moved student's own Campus résumé, registered as his résumé import. Only the
  // import CLI's résumé step and the API's student-résumé sweep name the table, both behind
  // STUDENT_RESUME_IMPORT_ENABLED, and both ask for it first. APPLY BEFORE THE SWITCH.
  {
    id: "0204-student-resume-imports",
    migration: "0204_student_resume_imports",
    kind: "table",
    table: "student_resume_imports",
    requiredBy:
      "import-campus-students.cli --apply (the résumé step) and StudentResumeParseSweep, both " +
      "behind STUDENT_RESUME_IMPORT_ENABLED",
    failureMode:
      "With the switch on and the table missing, the import counts every résumé as " +
      "resume_failed and the sweep logs and does nothing. No résumé moves. Old builds never name it",
  },
  {
    id: "0204-student-resume-imports-rls",
    migration: "0204_student_resume_imports",
    kind: "rls",
    table: "student_resume_imports",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. An open grant lets any PostgREST role read which workers moved a Campus résumé, " +
      "or insert a row that queues a parse of another worker's résumé import",
  },
  // #3223 — payment receipts while the seller is not GST-registered. Nothing names the three
  // tables while SELLER_GST_MODE is `registered` (the default): no 0% order exists, the checkout
  // gate reads the GST seller row, and the receipt list is empty without a read. A deploy ahead
  // of the migration therefore breaks no request, so none is a `table` entry (the 0189 Managed
  // Hiring precedent). Listed for their locks. APPLY BEFORE THE MODE IS SET TO `unregistered`.
  ...(
    [
      [
        "seller_receipt_config",
        "the seller's legal name and address printed on every receipt, and the receipt prefix; a write grant lets any PostgREST role re-point every future receipt",
      ],
      [
        "receipt_number_series",
        "the gap-free receipt counters; a write grant lets any role skip or reuse receipt numbers",
      ],
      [
        "payment_receipts",
        "every payment receipt and its encrypted buyer snapshot; a write grant lets any role forge or alter a payment record",
      ],
    ] as const
  ).map(
    ([table, holds]): SchemaRequirement => ({
      id: `0206-${table.replace(/_/g, "-")}-rls`,
      migration: "0206_payment_receipts",
      kind: "rls",
      table,
      requiredBy:
        "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
        "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
        "regenerate drops, and nothing in ordinary CI notices",
      failureMode: `SILENT. The table holds ${holds}`,
    }),
  ),
  // #3227 — online interviews for Campus students. Nothing names the two tables while
  // ONLINE_INTERVIEWS_ROLLOUT is off (the default): the routes answer 404, the sweep skips and the
  // email writers check the switch first. A deploy ahead of the migration breaks no request, so
  // neither is a `table` entry (the 0189 / 0206 precedent). APPLY BEFORE THE SWITCH LEAVES off.
  ...(
    [
      [
        "worker_institute_emails",
        "every Campus student's encrypted email and its hash; a read grant lets any PostgREST role enumerate which workers are Campus students",
      ],
      [
        "online_interviews",
        "every online interview with its Meet link and recording link; a read grant lets any role join or replay another company's interview",
      ],
    ] as const
  ).map(
    ([table, holds]): SchemaRequirement => ({
      id: `0207-${table.replace(/_/g, "-")}-rls`,
      migration: "0207_online_interviews",
      kind: "rls",
      table,
      requiredBy:
        "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
        "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
        "regenerate drops, and nothing in ordinary CI notices",
      failureMode: `SILENT. The table holds ${holds}`,
    }),
  ),
  // #3240 / ADR-0074 — Campus admin SSO links. Every reader treats a missing table as "no links",
  // so a deploy ahead of the migration breaks no request: not a `table` entry. APPLY BEFORE
  // CAMPUS_ADMIN_SSO_ENABLED IS SET.
  {
    id: "0208-admin-campus-links-rls",
    migration: "0208_admin_campus_sso",
    kind: "rls",
    table: "admin_campus_links",
    requiredBy:
      "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
      "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
      "regenerate drops, and nothing in ordinary CI notices",
    failureMode:
      "SILENT. The table maps every BadaBhai admin to a Campus admin and says who owns each role; " +
      "a write grant lets any PostgREST role link itself to an admin account or revive a session",
  },
  // #3242 / ADR-0075 - per-admin row scopes for Campus Job Admins. Every reader treats a missing
  // table as no scope rows (fail closed for Job Admins: assigned with zero grants). APPLY BEFORE
  // the placement team's Job Admins work on BadaBhai; code deployed first cannot open data.
  ...(
    [
      [
        "admin_access_scopes",
        "every scoped admin's mode and sync clock; a write grant lets any PostgREST role widen a scope to all",
      ],
      [
        "admin_scope_grants",
        "every admin's assigned company and job ids; a write grant lets any PostgREST role grant itself any company or job",
      ],
    ] as const
  ).map(
    ([table, holds]): SchemaRequirement => ({
      id: `0210-${table.replace(/_/g, "-")}-rls`,
      migration: "0210_admin_scope",
      kind: "rls",
      table,
      requiredBy:
        "no code path - the FORCE + four REVOKEs are HAND-APPENDED to the migration (drizzle-kit " +
        "models ENABLE and nothing else), so they are exactly the part a hand-run apply or a " +
        "regenerate drops, and nothing in ordinary CI notices",
      failureMode: `SILENT. The table holds ${holds}`,
    }),
  ),
  // #3180 (P-09) - payer self-serve account deletion grace marker. Every bare
  // `select().from(payers)` / findById names every schema column, so the payer self-view and the
  // schedule/cancel/erasure paths fail on an unmigrated database. APPLY-BEFORE-DEPLOY.
  {
    id: "0209-payers-deletion-scheduled",
    migration: "0209_payer_account_deletion",
    kind: "column",
    table: "payers",
    object: "deletion_scheduled_at",
    requiredBy:
      "PayersRepository.findById and every bare `select().from(payers)` (Drizzle names every " +
      "model column) - GET/PATCH /payer/me, PayerAccountDeletionService.schedule/cancel/execute " +
      "and the hourly account-deletion sweep's due-claim",
    failureMode:
      "LOUD: those payer reads/writes throw 42703 (column does not exist) and answer 500 after " +
      "deploy until the migration is applied",
  },
] as const;

/** What the live database actually has, keyed by requirement id. */
export type PresenceMap = Readonly<Record<string, boolean>>;

/** The Data-API roles a spine table must never grant to. The owner is handled by FORCE. */
export const DATA_API_ROLES = ["anon", "authenticated", "service_role", "PUBLIC"] as const;

/**
 * Is this table actually locked?
 *
 * THREE CONDITIONS, ALL REQUIRED, and the reason the middle one is not redundant: `ENABLE ROW
 * LEVEL SECURITY` alone is decorative here, because the table OWNER bypasses every policy and
 * the owner is the only connection the backend uses. `FORCE` is what makes the lock apply to
 * the one role that matters. The REVOKEs then handle the roles that never see a policy at all.
 *
 * Case-insensitive on the role name because `PUBLIC` is spelled that way in DDL and lowercased
 * in the catalog — matching only one spelling would let the broadest grant of all through.
 */
export function rlsLocked(state: {
  enabled: boolean;
  forced: boolean;
  grantedRoles: readonly string[];
}): boolean {
  if (!state.enabled || !state.forced) return false;
  const granted = new Set(state.grantedRoles.map((r) => r.toLowerCase()));
  return !DATA_API_ROLES.some((r) => granted.has(r.toLowerCase()));
}

export interface ContractResult {
  readonly requirement: SchemaRequirement;
  readonly present: boolean;
}

/** Join the manifest against observed presence. Pure, so the reporting logic is testable. */
export function evaluateContract(
  requirements: readonly SchemaRequirement[],
  presence: PresenceMap,
): ContractResult[] {
  return requirements.map((requirement) => ({
    requirement,
    present: presence[requirement.id] === true,
  }));
}

/**
 * The single sentence a deploy gate would read. `null` = the database is ready.
 *
 * Deliberately names the MIGRATIONS rather than the objects: an operator's next action is
 * `pnpm --filter @badabhai/db db:migrate`, not `ALTER TABLE`.
 */
export function contractBlockReason(results: readonly ContractResult[]): string | null {
  const missing = results.filter((r) => !r.present);
  if (missing.length === 0) return null;
  const migrations = [...new Set(missing.map((m) => m.requirement.migration))].sort();
  return (
    `${missing.length} required object(s) missing, from migration(s) ${migrations.join(", ")}. ` +
    `The deployed code names them unconditionally — apply before the code reaches the box.`
  );
}

/**
 * ===========================================================================
 * THE SECOND QUESTION: can the remedy actually run?
 * ===========================================================================
 * `contractBlockReason` above tells an operator to run `db:migrate`. On 2026-08-19 that
 * instruction was WRONG on production, and wrong in the direction that wastes a maintenance
 * window: `worker_feedback` was missing, the operator ran the migrate, and 0080 never applied
 * — because `drizzle-kit migrate` replays every journal entry the database has not recorded,
 * IN ORDER, and the four before it (0076-0079) were unrecorded-but-already-live. It reached
 * `CREATE TABLE "job_domain"`, died on "already exists", and rolled back before 0080.
 *
 * ===========================================================================
 * WHAT THE MIGRATOR ACTUALLY BRANCHES ON — corrected 2026-08-20
 * ===========================================================================
 * The paragraph above says "replays every journal entry the database has not recorded". That is
 * what the OUTCOME looked like, and it is not the rule. Read from the installed
 * `drizzle-orm@0.45.2` (`pg-core/dialect.js`; `drizzle-kit migrate` delegates to it):
 *
 *     select id, hash, created_at from drizzle.__drizzle_migrations
 *       order by created_at desc limit 1          <-- ONE row. A WATERMARK.
 *     for (const m of migrations)
 *       if (!last || Number(last.created_at) < m.folderMillis) { ...apply...; ...insert... }
 *
 * A HIGH-WATER MARK, not set membership. Every journal entry whose `when` exceeds the newest
 * recorded `created_at` is applied; everything at or below it is skipped, recorded or not. On
 * 2026-08-19 the two models agreed by coincidence — the watermark sat at 0075, so "unrecorded"
 * and "above the watermark" named the same five files — and that coincidence is exactly why the
 * wrong rule looked confirmed by the incident.
 *
 * They stopped agreeing on 2026-08-20, when `0081_worker_feedback_screen_context` was applied
 * out of band and moved the watermark past 0076-0080. Under the old model this file reports
 * `db:migrate` UNSAFE and demands an adoption first; under the real rule those five are simply
 * skipped and the next migration applies cleanly. Same database, opposite instruction.
 *
 * The correction matters more in the other direction, and there it is dangerous rather than
 * merely wasteful: a genuinely-pending migration whose `when` is BELOW the watermark is skipped
 * SILENTLY. `db:migrate` exits 0, writes nothing, and the objects never arrive — the shape of
 * the 0078 incident with the one alarm that eventually caught it removed. Minting a migration
 * stamps `when` from the current clock, so this needs an out-of-order apply or a hand-pinned
 * `when`. Both have happened here.
 *
 * So: HASH MEMBERSHIP answers "is the journal honest?" and the WATERMARK answers "what will the
 * next `db:migrate` actually do?". Different questions; this reports both.
 *
 * This function deliberately does NOT decide whether an unrecorded migration is live or
 * genuinely pending. It cannot: the manifest covers only apply-before-deploy objects, so
 * silence about a migration is not evidence about it. `reconcile-migrations.ts` answers that
 * question at depth and `adopt-migrations.ts` acts on it.
 */
export interface JournalEntry {
  /** The migration filename stem, e.g. `0080_worker_feedback`. */
  readonly tag: string;
  /** sha256 of the file's contents — one of the two columns `drizzle.__drizzle_migrations` holds. */
  readonly hash: string;
  /** The journal's `when`, stored as `created_at`. THE VALUE THE MIGRATOR COMPARES. */
  readonly when: number;
}

/** What the database has recorded, in the two forms the two questions need. */
export interface RecordedState {
  /** Every `hash` in `drizzle.__drizzle_migrations`. Answers "is the journal honest?". */
  readonly hashes: ReadonlySet<string>;
  /** `max(created_at)`, or null when the table is absent or empty. Answers "what runs next?". */
  readonly watermark: number | null;
}

export interface MigrationDrift {
  /** Journal entries with no row in the database, in journal order. Journal honesty. */
  readonly unrecorded: readonly string[];
  /** The contract observed these migrations' objects missing — genuinely pending. */
  readonly pending: readonly string[];
  /** `when` > watermark: exactly what the next `db:migrate` will execute, in order. */
  readonly willReplay: readonly string[];
  /** Unrecorded and at or below the watermark: skipped, silently, and never recorded. */
  readonly willSkip: readonly string[];
  /** Will be replayed and is NOT known-missing — the "already exists" abort risk. */
  readonly replayCollides: readonly string[];
  /** Will be SKIPPED and IS known-missing. The dangerous one: db:migrate cannot fix it. */
  readonly silentlySkipped: readonly string[];
  /** True when `db:migrate` alone both reaches the pending set and does not abort. */
  readonly migrateAloneIsSafe: boolean;
}

export function migrationDrift(
  journal: readonly JournalEntry[],
  recorded: RecordedState,
  missingMigrations: readonly string[],
): MigrationDrift {
  const missing = new Set(missingMigrations);
  const { hashes, watermark } = recorded;

  const unrecorded = journal.filter((e) => !hashes.has(e.hash)).map((e) => e.tag);
  const pending = journal.filter((e) => missing.has(e.tag)).map((e) => e.tag);

  // Drizzle's rule, verbatim: `!last || Number(last.created_at) < m.folderMillis`.
  const above = (e: JournalEntry): boolean => watermark === null || e.when > watermark;
  const willReplay = journal.filter(above).map((e) => e.tag);
  const willSkip = journal.filter((e) => !above(e) && !hashes.has(e.hash)).map((e) => e.tag);

  // A replay only MATTERS when something pending sits behind it. `db:migrate` aborts the whole
  // transaction on "already exists", so a not-known-missing file stops everything after it —
  // but if nothing after it is pending, the abort costs nothing and calling that unsafe is
  // crying wolf on every ordinary new migration.
  const replayCollides = willReplay.filter(
    (t, i) => !missing.has(t) && willReplay.slice(i + 1).some((later) => missing.has(later)),
  );
  const silentlySkipped = willSkip.filter((t) => missing.has(t));

  return {
    unrecorded,
    pending,
    willReplay,
    willSkip,
    replayCollides,
    silentlySkipped,
    migrateAloneIsSafe: replayCollides.length === 0 && silentlySkipped.length === 0,
  };
}

/**
 * The operator's next commands, in order. Returned as lines rather than printed so the
 * decision is testable and the runner stays a reporter.
 *
 * A NOTE ON THE `--expect-host` LINE: `adopt-migrations.ts` requires it alongside `--apply`
 * precisely because adoption records DDL as done WITHOUT running it, so pointing it at the
 * wrong environment writes a lie into that environment's journal and every later migration
 * inherits it. Left as a placeholder here on purpose — this file must not guess a host.
 */
export function driftRemedy(drift: MigrationDrift): string[] {
  if (drift.unrecorded.length === 0) return [];

  // WORST FIRST. A silently-skipped pending migration is the only state `db:migrate` cannot
  // reach at all, and it is the only one that reports success while doing nothing — so it must
  // never sit underneath a command an operator could run instead of reading it.
  if (drift.silentlySkipped.length > 0) {
    return [
      "db:migrate CANNOT APPLY THESE AND WILL NOT SAY SO. drizzle skips every journal entry at",
      "or below the newest recorded created_at, so these sit under the watermark and are passed",
      "over in silence — the command exits 0 and the objects never arrive:",
      ...drift.silentlySkipped.map((t) => `    ${t}`),
      "",
      "This is out-of-order history: something with a LATER `when` was applied first. Neither",
      "migrate nor adopt fixes it — adoption would record them as done while they are missing.",
      "Apply their SQL by hand against this database, then adopt to record it:",
      "",
      `  psql "$DATABASE_URL" -1 -f packages/db/migrations/${drift.silentlySkipped[0]}.sql`,
      `  npx tsx adopt-migrations.ts --only ${drift.silentlySkipped.join(",")}`,
      "  npx tsx adopt-migrations.ts --only <the same list> --apply --expect-host <host substring>",
      "  pnpm --filter @badabhai/db db:audit:schema-contract   # expect READY",
    ];
  }

  if (drift.replayCollides.length > 0) {
    return [
      "db:migrate ALONE WILL NOT REACH THE PENDING MIGRATION(S). Everything above the watermark",
      `is replayed in order, so it re-runs ${drift.replayCollides[0]} first and aborts on`,
      '"already exists" if that migration is in fact live. Classify, adopt, then migrate:',
      "",
      "  npx tsx reconcile-migrations.ts        # per file: RECORDED / LIVE / ABSENT / PARTIAL",
      `  npx tsx adopt-migrations.ts --only ${drift.replayCollides.join(",")}`,
      "  npx tsx adopt-migrations.ts --only <the LIVE ones> --apply --expect-host <host substring>",
      "  pnpm --filter @badabhai/db db:migrate",
      "  pnpm --filter @badabhai/db db:audit:schema-contract   # expect READY",
    ];
  }

  const lines = ["pnpm --filter @badabhai/db db:migrate   (against THIS database)"];
  if (drift.willSkip.length > 0) {
    // Not a blocker and not nothing. These are already live, so skipping them is harmless
    // TODAY — but the journal stays a false record of what this database has, and the next
    // person to read it is owed the truth rather than a silence that happens to be survivable.
    lines.push(
      "",
      `then, hygiene: ${drift.willSkip.length} live file(s) sit below the watermark and will be`,
      "skipped forever, leaving the journal a false record of this database:",
      ...drift.willSkip.map((t) => `    ${t}`),
      `  npx tsx adopt-migrations.ts --only ${drift.willSkip.join(",")}`,
      "  npx tsx adopt-migrations.ts --only <the same list> --apply --expect-host <host substring>",
    );
  }
  return lines;
}

/**
 * The unique index must be present AND have the widened column list; an index of the right
 * name and the wrong shape is the more dangerous state, because `ON CONFLICT` fails loudly on
 * a mismatch but a silently-narrow key merges rows.
 *
 * Implemented over `indexShapeMatches` with the 0078 shape baked in (kept so its tests keep
 * pinning that index); the audit evaluates every `kind: "index"` entry against the shape the
 * entry declares.
 */
export function uniqueIndexMatches(indexdef: string | null): boolean {
  return indexShapeMatches(indexdef, {
    unique: true,
    columns: ["scope", "phrase", "domain_id", "job_domain_id", "lang"],
    nullsNotDistinct: true,
  });
}

/**
 * Per-entry index shape check. A partial-unique index has no `pg_constraint` row, so
 * existence alone is asked of `pg_indexes.indexdef`, never of `pg_constraint` — and
 * shape (unique? which columns? partial?) is what the entry declares.
 */
export interface IndexShape {
  /** indexdef must open with CREATE UNIQUE INDEX. */
  readonly unique?: boolean;
  /** Every name must appear in the index's column list (order-insensitive). */
  readonly columns?: readonly string[];
  /** indexdef must carry a WHERE predicate (partial index). */
  readonly partial?: boolean;
  /** indexdef must carry NULLS NOT DISTINCT. */
  readonly nullsNotDistinct?: boolean;
}

export function indexShapeMatches(indexdef: string | null, shape: IndexShape = {}): boolean {
  if (indexdef === null) return false;
  if (shape.unique === true && !/^CREATE UNIQUE INDEX\b/i.test(indexdef.trim())) return false;
  if (shape.columns !== undefined) {
    const cols = /\(([^)]*)\)/.exec(indexdef)?.[1] ?? "";
    const got = cols.split(",").map((c) => c.trim());
    if (!shape.columns.every((w) => got.includes(w))) return false;
  }
  if (shape.partial === true && !/\bWHERE\b/i.test(indexdef)) return false;
  if (shape.nullsNotDistinct === true && !/NULLS NOT DISTINCT/i.test(indexdef)) return false;
  return true;
}
