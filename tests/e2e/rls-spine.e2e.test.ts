import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, schema, type DbClient } from "@badabhai/db";

/**
 * Spine-wide RLS + REVOKE regression (TD20).
 *
 * Proves the platform-wide PII/linkage lock: every application table denies the
 * PostgREST Data-API roles (anon / authenticated / service_role), so `worker_id`,
 * correlation ids, and the encrypted-PII linkage are unreachable with a Supabase
 * client key. `workers` was locked in 0003/0004; the next 13 in 0009; `jobs` +
 * `applications` in 0012 (created and locked in the same migration, ADR-0009).
 *
 * Two things make this a real guarantee (not a SELECT-only smoke test):
 *  1. NO-DRIFT: the static list below is reconciled against the LIVE public schema
 *     (`pg_tables`) AND the `schema` model count — so a new pgTable that ships without
 *     a lock FAILS this suite instead of being silently skipped by a stale list.
 *  2. REVOKE *ALL*: we assert `has_table_privilege` is false for SELECT *and*
 *     INSERT/UPDATE/DELETE — a table that revoked only SELECT but kept a write grant
 *     would pass a SELECT-only test; it fails here.
 * Plus a runtime cross-check (SET ROLE -> SELECT -> 42501) that a revoked grant yields
 * a real denial, and a backend-can-still-read sanity so the lock never breaks the app.
 *
 * DB-only (no API needed). Opt-in like the other e2e:
 *   1. docker compose up -d postgres
 *   2. create the Supabase-compatible roles (anon/authenticated/service_role)
 *   3. pnpm db:migrate
 *   4. RUN_E2E=1 pnpm --filter @badabhai/e2e test
 * CI does all of this in the `e2e` job (it pre-creates the roles + migrates).
 */

const RUN = process.env.RUN_E2E === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

// Drives the per-(role,table) cases (must be known synchronously at collect time).
// The "no drift vs the live schema" test below makes this list self-policing.
const LOCKED_TABLES = [
  "workers",
  "payers", // ADR-0019: payer/employer B2B PII (new class); RLS+FORCE+REVOKE in migration 0020
  "worker_consents",
  "worker_profiles",
  "chat_sessions",
  "voice_notes",
  "chat_messages",
  "generated_resumes",
  "events",
  "ai_jobs",
  "audit_logs",
  "profiles",
  "questions",
  "profile_questions",
  "worker_answers",
  "jobs",
  "applications",
  "unlocks",
  "payer_credits",
  "credit_ledger",
  "unlock_routing",
  // E0 relay (migration 0120): two-party message text + closed template ids. RLS+FORCE+REVOKE,
  // no policy — only the API's BYPASSRLS connection may read it.
  "relay_messages",
  "job_postings",
  "pricing_catalog",
  "posting_plans",
  "posting_boosts",
  "resume_disclosures",
  "payer_capacity",
  "invites", // ADR-0020: WhatsApp invite funnel (PII-free); RLS+FORCE+REVOKE in migration 0021
  "pace_states", // ADR-0021: pace supply-widening state (PII-free); RLS+FORCE+REVOKE in migration 0023
  "agency_invites", // ADR-0022: agency supply-attribution INTENT (faceless); invited_worker_id is a payer→worker handle → RLS+FORCE+REVOKE in migration 0025
  "admin_users", // ADR-0025: admin ops portal identity (admin-class PII = the admin's OWN encrypted email + authz state); RLS+FORCE+REVOKE in migration 0026
  "worker_flags", // ADR-0025 (ADMIN-3a): admin worker flag/unflag metadata (faceless — opaque worker/admin ids + reason CODE, joins back to identity); RLS+FORCE+REVOKE in migration 0027
  "worker_devices", // ADR-0026 Phase 2: trusted-device binding registry (device_hash = keyed HMAC, push_token = opaque non-PII token — never surfaced); RLS+FORCE+REVOKE in migration 0029
  "worker_credentials", // ADR-0026 Phase 2 (schema only; PIN backend = Phase 3): device-unlock pin_hash + throttle state (secret-derived credential); RLS+FORCE+REVOKE in migration 0029
  "payer_orgs", // ADR-0027 (B5.1): shared-org tenant root; org name = name_enc ciphertext; RLS+FORCE+REVOKE in migration 0035
  "payer_members", // ADR-0027 (B5.1): org membership; email_enc/email_hash (TD21) + invite_token_hash; RLS+FORCE+REVOKE in migration 0035
  "skill", // ADR-0030/TAX-1: canonical skill vocabulary (reference data); RLS+FORCE+REVOKE in migration 0037
  "skill_alias", // ADR-0030/TAX-1: embedded aliases + vector(768) (reference data); RLS+FORCE+REVOKE in migration 0037
  "job_domain", // 0066: generalized-profiling occupation catalog (ISCO-08/NCO-2015 reference data, PII-free); RLS+FORCE+REVOKE in migration 0066
  "job_domain_alias", // 0066: job-domain aliases + vector(768) for the RAG match (reference data, PII-free); RLS+FORCE+REVOKE in migration 0066
  "unresolved_phrase", // ADR-0030/TAX-1: below-floor growth queue — PSEUDONYMIZED phrase + count, NO worker_id; RLS+FORCE+REVOKE in migration 0037
  "push_deliveries", // ADR-0034: one row per (source event, device) push attempt — faceless (opaque event/device ids + status, NO worker_id and no copy); RLS+FORCE+REVOKE in migration 0045
  "agency_kyc", // ADR-0022 Amdt 2: agency financial KYC (PAN/bank ciphertext + keyed HMAC — high-sensitivity financial PII, ADR-0004 discipline); RLS+FORCE+REVOKE in migration 0048
  "agency_payout_accruals", // ADR-0022 Amdt 2: commission accrual ledger (PII-free ₹ + opaque ids; source_unlock_id is one hop from a worker); RLS+FORCE+REVOKE in migration 0048
  "agency_payout_requests", // ADR-0022 Amdt 2: mock payout requests (PII-free ₹ + ids + enum); RLS+FORCE+REVOKE in migration 0048
  "payer_job_posting_chat_sessions", // ADR-0035: payer-side job-posting chat container (opaque payer_id + jsonb state/draft, no PII); RLS+FORCE+REVOKE in migration 0050
  "payer_job_posting_chat_messages", // ADR-0035: payer-side chat transcript (body_text = payer-typed free text about a JOB — never to events/ai_jobs/logs); RLS+FORCE+REVOKE in migration 0050
  "payer_form_drafts", // ADR-0035: generic cross-device payer form-draft primitive (no consumer in that slice by design); RLS+FORCE+REVOKE in migration 0050
  // ── Matching V1 (migrations 0052–0058) ──────────────────────────────────────
  "skill_related", // 0052: TIER-2 skill adjacency (reference data — two closed-vocabulary ids); RLS+FORCE+REVOKE in migration 0052
  "worker_skill", // 0053: per-worker matchable inventory (opaque worker_id + closed vocabulary ids — the reach driver, joins back to identity); RLS+FORCE+REVOKE in migration 0053
  "worker_industry_tenure", // 0053: per-(worker, industry) calendar tenure (opaque worker_id + integer months); RLS+FORCE+REVOKE in migration 0053
  "job_reach", // 0055: materialized (posting, worker) reach set — PII-free but the densest worker-linkage table in the system; RLS+FORCE+REVOKE in migration 0055
  "match_config", // 0057: single-active-row rank-rule config (pricing_catalog clone — ops-editable, PII-free); RLS+FORCE+REVOKE in migration 0057
  "payment_orders", // 0058: payment intents — opaque payer/provider ids + ₹ integers, NO card/UPI/bank data; RLS+FORCE+REVOKE in migration 0058
  "referral_bonus_accruals", // 0058: one accrual per referred worker (two opaque worker ids + ₹); RLS+FORCE+REVOKE in migration 0058
  // ── B4 attribution (migration 0060) ─────────────────────────────────────────
  "referral_links", // 0060: the resolver primitive — `code` is a referral BEARER TOKEN (a client that could read it could claim any agent's commission); RLS+FORCE+REVOKE in migration 0060
  "referral_clicks", // 0060: click log + first-touch claim row — bearer `code` + click_hash (keyed HMAC over ip+UA, raw never stored) + a worker-attribution handle; RLS+FORCE+REVOKE in migration 0060
  // ── Question packs (migration 0069) ─────────────────────────────────────────
  // No worker data in any of these five — they hold reviewed interview copy and
  // occupation references. They are locked anyway because the posture in this database is
  // table-DEFAULT rather than opt-in: a reference table left readable by `anon` is how a
  // catalogue quietly becomes a public API. This is also the drift guard working as
  // designed — adding these tables without listing them here failed CI, which is exactly
  // what it is for.
  "profiling_family", // 0069: the pack owner (~200 rows); RLS+FORCE+REVOKE in migration 0069
  "profiling_family_binding", // 0069: family -> occupation-tree claim, six partial unique indexes; RLS+FORCE+REVOKE in migration 0069
  "question_pack", // 0069: versioned container, one active per (family, locale); RLS+FORCE+REVOKE in migration 0069
  "question_pack_item", // 0069: the question — prompt copy + ask_if/skip_if AST; RLS+FORCE+REVOKE in migration 0069
  "question_pack_option", // 0069: the chips — label_text IS the worker's answer of record; RLS+FORCE+REVOKE in migration 0069
  // ── OIE Phase 8 cutover (migration 0073) ────────────────────────────────────
  "worker_resume_import", // 0103: ADR-0041 — the résumé a worker uploaded and the STAGED suggestions read out of it. `suggestions_enc` is AES-256-GCM over a payload carrying employer names, role titles and prose lifted from his own document, so a readable default here would leak a whole work history per row; retention is PERMANENT by ruling D6, which makes the worker_id cascade (plus the storage prefix sweep) the only erasure path there is; RLS+FORCE+REVOKE in migration 0103
  "worker_pack_answer", // 0073: the durable typed record of what a worker said, one row per (worker, pack, question_key) — WORKER-AUTHORED answer values, not reference data; RLS+FORCE+REVOKE in migration 0073
  // ── Voice profiling form (migration 0071) ───────────────────────────────────
  "worker_attributes", // 0071: the settled value of an `attribute`-kind answer (77% of the pack corpus had no destination before this) — trade facts keyed by an opaque worker_id, same class as worker_profiles; RLS+FORCE+REVOKE in migration 0071
  // 0094: the work history the résumé prints — employers a worker names and the roles held
  // inside them. `employer_name_enc` is an AES-256-GCM token, so this is the first table
  // outside `workers` holding a worker's employment record; deny-by-default, no policy.
  "worker_employment",
  "worker_employment_role",
  // 0098: the credentials the résumé's Zone 5 prints — the certificates a worker holds and the
  // schooling behind them. `issuer` and `institute` are stored IN CLEAR by explicit decision (see
  // the migration header), which makes the deny-by-default lock the only thing standing between a
  // client role and a worker's credential history. Deny-by-default, FORCE, no policy.
  "worker_certificate",
  "worker_education",
  // 0112: the courses a worker attended (ADR-0042 D9 / Layer A (d)) — name, provider, year,
  // worker order. Deny-by-default, FORCE, no policy.
  "worker_training",
  // 0113: the worker's work samples (ADR-0042 D9 / Layer A (e)) — a storage key for photo/video
  // or a URL for a link. Deny-by-default, FORCE, no policy.
  "worker_portfolio",
  // 0114: the worker's declared SECONDARY occupations (ADR-0042 D9 / Layer A (f)) — closed
  // `role_*` ids in the worker's order; the supply path derives extra match skills from them.
  // Deny-by-default, FORCE, no policy.
  "worker_occupation",
  // 0117: per-field extracted-correction audit facts (#1311 backend half) — opaque
  // profile/session ids + closed field enum + timestamp, no corrected values (those live
  // in the authored stores). Deny-by-default, FORCE, no policy.
  "profile_correction",
  // 0126: the profiling tier each worker chose (tiered profiling) — an opaque worker id, closed
  // tiers, an opaque session anchor, timestamps. Deny-by-default, FORCE, no policy.
  "worker_profiling_tier",
  // 0128: the résumé skin each worker chose (#1801) — an opaque worker id, a closed skin,
  // a timestamp. Deny-by-default, FORCE, no policy.
  "worker_resume_skin",
  // 0134: the payer applicant pipeline board (owner ruling 2026-10-07) — a closed posting kind, an
  // opaque posting id, an opaque worker id, a closed stage, an opaque payer id, timestamps.
  // Deny-by-default, FORCE, no policy.
  "payer_applicant_stages",
  // 0135: the Bada Bhai chat's 7-day conversation (#2297) — the worker's own words and Bada Bhai's
  // replies, keyed by worker id; and the model-written rolling summary of it. Deny-by-default,
  // FORCE, no policy; erasure is the worker_id cascade on both.
  "companion_messages",
  "companion_conversation_summaries",
  // 0110: the languages a worker speaks/reads/writes (ADR-0042 D9 / Layer A (b)) — one row per
  // language with three worker ticks, printed on the sheet's Languages row. Deny-by-default,
  // FORCE, no policy.
  "worker_language",
  "profiling_voice_answer", // 0071: one row per recorded answer clip — opaque ids + question_key + status, NEVER a transcript (that stays on voice_notes); RLS+FORCE+REVOKE in migration 0071
  // ── Canonical Domain→Skill taxonomy (migration 0076) ────────────────────────
  // Listed late, and that is the finding rather than the fix: 0076 created these three
  // tables and landed on `main` without this list being updated. The drift guard below did
  // its job — it just had nothing to fail, because that commit bypassed `ci-required`. The
  // first change in the workstream to actually run CI is what surfaced it.
  "job_domain_skill", // 0076: the canonical trade -> skill materialization the employer's picker reads — reference data, PII-free (jd_*/skill_* ids, relevance, confidence); RLS+FORCE+REVOKE in migration 0076
  "worker_profile_skill", // 0076: per-worker extracted skills keyed by an opaque worker_id — same class as worker_skill; evidence_ref is an OPAQUE INTERNAL ID, never a quote or transcript fragment; RLS+FORCE+REVOKE in migration 0076
  "job_posting_skill", // 0076: the requirement an employer actually chose per posting — opaque posting id + closed-vocabulary skill id, PII-free; RLS+FORCE+REVOKE in migration 0076
  // ── AI cost attribution (migration 0077) ────────────────────────────────────
  "worker_ai_cost_totals", // 0077: per-worker running AI spend — opaque worker_id + ₹ + integer counts, no PII; the worker_id cascade IS the DSAR coverage; RLS+FORCE+REVOKE in migration 0077
  "session_ai_cost_totals", // 0077: per-profiling-session running AI spend — opaque session/worker ids + ₹ + counts, never a transcript; RLS+FORCE+REVOKE in migration 0077
  "platform_ai_cost_totals", // 0077: platform spend by (provider, task_type) — no worker linkage at all, locked anyway because the posture here is table-DEFAULT; RLS+FORCE+REVOKE in migration 0077
  // ── Worker app feedback (migration 0080) ────────────────────────────────────
  "worker_feedback", // 0080: worker-authored app feedback — the ONE table on this spine that may hold a worker's own free-text PII BY DESIGN, so a readable default here would leak personal prose across the whole worker base; DSAR erasure is the worker_id cascade; RLS+FORCE+REVOKE in migration 0080 (0081 adds screen_context, which inherits the table-level posture and re-applies nothing)
  // ── AI call traces (migration 0083) ─────────────────────────
  "ai_call_traces", // 0083: the prompt + completion of EVERY AI call, AES-256-GCM ciphertext with a CHECK that refuses prose — the largest concentration of worker text on the spine (worker_feedback is one worker's paragraph; this is every worker's every turn), so the ciphertext CHECK is the first lock and this is the second; DSAR erasure is the NOT NULL worker_id cascade; RLS+FORCE+REVOKE in migration 0083
  // ── GAP-DB-21, modelled (migration 0084) ───────────────────────
  // These four were the exception this list used to carry in prose: 0082 locked them on
  // production behind a `to_regclass` guard and they were DELIBERATELY absent here, because
  // this suite asserts set-equality against a freshly migrated database where they did not
  // exist. 0084 creates them everywhere, so the exception is gone and they are ordinary
  // members of the spine. All four hold 0 rows and nothing in the repository reads them.
  "agency_profiles", // 0084: the agency-side 1:1 extension of a payer — PII-free today (type, cities, counts) but a payer-scoped table; RLS+FORCE+REVOKE in migration 0082, re-stated by 0084 for fresh databases
  "employer_profiles", // 0084: the employer-side 1:1 extension of a payer — holds `gst_number_enc`, business PII ciphertext (and now a re-encrypt backfill target); RLS+FORCE+REVOKE in migration 0082, re-stated by 0084
  "payer_capabilities", // 0084: the superseded per-payer boolean permission matrix (`payer_members.org_role` is the live model) — an authorization table, so a readable default would publish who may do what; RLS+FORCE+REVOKE in migration 0082, re-stated by 0084
  "_delete_forensics", // 0086: the deletion trail #1110 found, DECLARED once the owner ruled it stays. It records that a worker row was destroyed and is keyed to the erased `worker_id`, so a readable default would publish exactly who has exercised their right to erasure — the one fact an erasure is supposed to end. `query` and `client_addr` were DROPPED by 0086; RLS+FORCE+REVOKE stated explicitly by 0086 (0082 had already swept it on production)
  "payer_member_invites", // 0084: email invites into a payer org — `invited_email_enc` ciphertext plus `invite_token_hash`, a BEARER credential: a client that could read it could accept someone else's invite; RLS+FORCE+REVOKE in migration 0082, re-stated by 0084
  // ── Policy 27 widen expiry (migration 0090) ─────────────────────────────────
  "job_reach_widen", // 0090: one row per OPS reach-widen grant (closed-vocabulary mskill ids + opaque actor + expires_at) — the reach-set system of record's shadow; PII-free but it IS who ops paid to reach, so the default-deny posture applies like job_reach; RLS+FORCE+REVOKE in migration 0090
  // ── LEARN label store (migration 0091) ──────────────────────────────────────
  "learn_labels", // 0091: per-impression training labels keyed by an opaque worker_id (rank/tier/outcome at show time) — same linkage class as job_reach; worker_id cascade is the DSAR coverage; RLS+FORCE+REVOKE in migration 0091
  "learn_labels_cursor", // 0091: single-row sweep watermark over events.created_at — no PII at all, locked because the posture here is table-DEFAULT; RLS+FORCE+REVOKE in migration 0091
  // ── Skill discovery candidate layer (migration 0093) ────────────────────────
  // The staging layer for skill discovery. Reference-adjacent rather than reference data:
  // these hold SPECULATION about the taxonomy — machine-proposed candidates, similarity
  // evidence, and the admin decisions taken on them. Two of the four also hold text that
  // originated with a worker, which is why the posture matters more here than the "PII-free
  // reference table" reading would suggest.
  "skill_discovery_run", // 0093: one row per reproducible discovery run — input fingerprint, config, model/prompt attribution, counts. No PII; locked because the posture in this database is table-DEFAULT and because a readable run row publishes which model and prompt version author our taxonomy; RLS+FORCE+REVOKE in migration 0093
  "skill_candidate", // 0093: one row per candidate CLUSTER — the proposal, the suggested action, the confidence band, and the admin decision (reviewer_admin_id, reviewed_at, review_reason). An authorization-adjacent audit trail: a readable default would publish who approved which taxonomy change and why, and a WRITABLE one would let a client forge an approval; RLS+FORCE+REVOKE in migration 0093
  "skill_candidate_source", // 0093: every phrase that fed a candidate, kept whole. `original_text` is the one column on this layer that can carry WORKER FREE TEXT (source_type='worker_phrase'), pseudonymized upstream and stripped of digits/'@'/URLs by the classifier — but pseudonymized is not anonymous, so the table-default lock applies as it does to unresolved_phrase; RLS+FORCE+REVOKE in migration 0093
  "skill_candidate_match", // 0093: the competing existing-canonical matches with their scores and strengths — the evidence a reviewer decides on. PII-free (two closed-vocabulary ids + a float), locked because a writable default would let a client inject the evidence that a human's decision is made against; RLS+FORCE+REVOKE in migration 0093
  // 0155 (#2565 B11): one receipt row per quota top-up purchase — opaque payer/plan/posting
  // ids + closed tier + counts + whole-₹ price (PII-free, like every monetization table).
  // Deny-by-default, FORCE, no policy.
  "plan_quota_topups",
  // 0156 (#2557 B4): one derived row per worker — folded labels, opaque ids, lookup
  // hashes (phone/name tokens). The linkage class is learn_labels/job_reach: keyed by
  // worker_id with cascade as the DSAR coverage; RLS+FORCE+REVOKE in migration 0156.
  "admin_candidate_index",
  // 0156 (#2557 B4): single-row projector watermark over events.created_at — no PII at
  // all, locked because the posture here is table-DEFAULT; RLS+FORCE+REVOKE in 0156.
  "admin_candidate_index_cursor",
  // 0158 (#2555 B2): one row per finished profile — opaque profile/session/job/worker
  // ids (FK-free, so erasure cannot cascade here) + completed_at + the spend-time test
  // flag + the closed source enum (PII-free, like every monetization table).
  // Deny-by-default, FORCE, no policy.
  "profile_completion_ledger",
  // 0160 (#2561 B7 / ADR-0062 §3.1): the admin correction layer - the encrypted
  // {corrected, previous} envelope plus the written reason, keyed by worker with cascade as the
  // DSAR coverage. RLS+FORCE+REVOKE in 0160.
  "worker_admin_override",
  // 0161 (#2752 part B): which workers are institute students (course, branch, status, score,
  // consent) and where each worker came from. Both cascade on worker deletion. RLS+FORCE+REVOKE
  // in 0161.
  "worker_institute_links",
  "worker_origins",
  // 0162 (#2746): the placement team's review of a posting's RVM part (opaque posting id +
  // closed state + a Campus staff ref) - the gate that keeps unreviewed jobs from RVM students.
  "job_posting_institute_reviews",
  // 0162 (#2746): branch and course labels companies may target (reference data, PII-free).
  "rvm_targeting_options",
  // 0162 (#2746): campus-drive requests - the contact person as AES ciphertext plus each
  // company's hiring plan; payer FK cascade as the erasure coverage.
  "campus_drive_requests",
  // 0162 (#2746): the pilot list behind each off/pilot/on switch (opaque payer ids).
  "feature_pilot_payers",
  // 0163 (#2752): named-company search grants (opaque company and worker ids, a consent ref and
  // a match skill id) and Campus applications (opaque ids, a Campus ref, dates).
  "institute_search_grants",
  "institute_applications",
  // 0163 (#2752): the companies Campus created (opaque payer ids) — the only ones it may post for.
  "institute_companies",
  // 0164 (#2820): the pilot list for workers and admins (opaque worker / admin ids, no FK).
  "feature_pilot_subjects",
  // 0165 (#2819): one login's theme (opaque worker / payer login / admin ids, no FK).
  "display_prefs",
  // 0167 (#2747 item 8): marks owed to RVM (ids, closed codes and dates; the body is built at send
  // time). Worker FK cascade as the erasure coverage. RLS+FORCE+REVOKE in 0167.
  "outbound_signals",
  // 0168 (#2753 items 4 and 7): the days a worker was active (an opaque worker id and an IST
  // date, nothing else). Worker FK cascade as the erasure coverage. RLS+FORCE+REVOKE in 0168.
  "worker_activity",
  // 0169 (#2753 item 6): which workers left company search (an opaque worker id, a time and a
  // closed code). Worker FK cascade as the erasure coverage. RLS+FORCE+REVOKE in 0169.
  "worker_search_exits",
  // 0170 (#2753 item 9): one hire record per company, worker and posting (ids, dates and closed
  // codes). Worker FK cascade as the erasure coverage. RLS+FORCE+REVOKE in 0170.
  "hires",
  // 0171 (#2753 item 11): the pay-on-joining pilot's hire record (opaque factory / partner / worker
  // / posting ids, dates, paise and an admin note). Worker FK cascade as the erasure coverage.
  // RLS+FORCE+REVOKE in 0171.
  "pay_on_joining_hires",
  // 0172 (#2753 item 10): one follow-up answer per opened contact (ids, closed codes and dates).
  // Worker FK cascade as the erasure coverage. RLS+FORCE+REVOKE in 0172.
  "unlock_outcomes",
  // 0173 (#2753 item 5): the monthly "still looking?" check (an opaque worker id, two times and a
  // closed answer). Worker FK cascade as the erasure coverage. RLS+FORCE+REVOKE in 0173.
  "still_looking_checks",
  // 0174 (#2749): a company's credits as expiring lots (opaque wallet key, a closed source, a pack
  // code, integers and dates). Billing records, no FK to payers, never erased. RLS+FORCE+REVOKE in
  // 0174.
  "credit_lots",
  // #2754 item 3: a company proved the phone on its account (an opaque payer id, a keyed phone
  // hash, a closed method and a time). Payer FK cascade as the erasure coverage. RLS+FORCE+REVOKE
  // in the hand-written tail of `*_payer_phone_proofs`.
  "payer_phone_proofs",
  // #2755 part B: the numbers screen's weekly snapshot (aggregates only: counts, paise, ratio terms)
  // and its recompute log (weeks, a version, a count and the operator's reason). No FK, never erased
  // per person (no person in them). RLS+FORCE+REVOKE in the hand-written tail of `*_numbers_weekly`.
  "numbers_weekly",
  "numbers_recompute_log",
  // #2755 part C: the out-of-credits call log (a company id, an admin id, a time and one closed
  // result code; no free text). Payer FK cascade as the erasure coverage. RLS+FORCE+REVOKE in the
  // hand-written tail of `*_credit_call_log`.
  "credit_call_log",
  // #2750 item 1: the credit rules' settings, one row per revision (integers in jsonb, an admin
  // id, times). No worker or company data. RLS+FORCE+REVOKE in the hand-written tail of
  // `*_credit_rules_config`.
  "credit_rules_config",
  // #2755 item 9: launch test A's records - one row per factory (its encrypted name and phone, the
  // phone's keyed hash, opaque payer / order / admin ids, closed codes and dates) and one per
  // worker sent to it (opaque ids and a time). Worker FK cascade as the erasure coverage.
  // RLS+FORCE+REVOKE in the hand-written tail of `*_launch_tests`.
  "launch_test_cohort",
  "launch_test_shares",
  // #2750 item 5: the placement team's waivers (scope, the company's tenant key, a posting id,
  // encrypted staff names, a capped reason, times) and the opens each paid for (opaque ids and a
  // time). RLS+FORCE+REVOKE in the hand-written tail of `*_rvm_applicant_waivers`.
  "rvm_applicant_waivers",
  "rvm_waiver_uses",
  // #2778: the last day each waiver applies (opaque waiver / tenant ids, a date and a time).
  // RLS+FORCE+REVOKE in the hand-written tail of `*_rvm_waiver_end_dates`.
  "rvm_waiver_end_dates",
  // #2811: one faceless erasure per deleted campus-drive request (an opaque request id and a
  // time). RLS+FORCE+REVOKE in the hand-written tail of `*_campus_drive_request_erasures`.
  "campus_drive_request_erasures",
  // #2750 item 7: the couldn't-reach cases (opaque unlock / tenant / worker / login / admin ids,
  // a closed status, an integer and times) and the desk's call attempts (ids, a closed result
  // code, a time). RLS+FORCE+REVOKE in the hand-written tail of `*_contact_reach_cases`.
  "contact_reach_cases",
  "contact_reach_attempts",
  // #2750 item 10: admin refunds of real paid packs (opaque order / tenant / posting / admin ids,
  // closed rule, status and failure codes, integers, an opaque provider refund id and times).
  // RLS+FORCE+REVOKE in the hand-written tail of `*_payment_refunds`.
  "payment_refunds",
  // #2751 items 1 to 3: which posting button a company tapped (an opaque posting id, the tenant
  // key, two closed codes and a time). RLS+FORCE+REVOKE in the hand-written tail of
  // `*_job_posting_choices`.
  "job_posting_choices",
  // #2749 part 4: GST invoices and credit notes - the seller row (plain: printed on every
  // invoice), a company's billing details (state + ciphertext), the gap-free number counters, the
  // invoices and the credit notes. RLS+FORCE+REVOKE in the hand-written tail of `*_invoices`.
  "seller_tax_config",
  "payer_billing_details",
  "invoice_number_series",
  "invoices",
  "credit_notes",
  // #2751 items 4 to 13: Managed Hiring - orders (ids, closed codes, integers, times), the
  // tracker (ids, a time and a staff note) and callback requests (ids, closed codes, a time).
  // RLS+FORCE+REVOKE in the hand-written tail of `*_managed_hiring`.
  "managed_hiring_orders",
  "managed_hiring_interest",
  "managed_hiring_callback_requests",
  // #2887: the bulk student move - the import ledger (runs, per-candidate rows, the candidate ->
  // worker map), the per-field source markers and the visibility switch. Ids, closed codes,
  // counts, hashes and times. RLS+FORCE+REVOKE in the hand-written tail of `*_student_move`.
  "student_import_batches",
  "student_import_rows",
  "student_import_subjects",
  "worker_field_sources",
  "student_visibility",
  // #2754 item 4: the Campus company import ledger (batch names, counts, Campus ids mapped to
  // BadaBhai ids, reason codes). RLS+FORCE+REVOKE in the hand-written tail of `*_company_import`.
  "company_import_batches",
  "company_import_rows",
  // #2787: the send log of the first sign-in message to a moved company (payer ids, channel, outcome
  // codes). RLS+FORCE+REVOKE in the hand-written tail of `*_company_import_notices`.
  "company_import_notices",
  // #2891: a Campus-origin posting's BadaBhai worker visibility (a posting id, off/on, the deciding
  // admin id, times). RLS+FORCE+REVOKE in the hand-written tail of `*_job_posting_worker_visibility`.
  "job_posting_worker_visibility",
  // #2956 / #2957: the admin's decision on where each job shows (a posting id, the audience, a
  // content hash, the deciding admin id, times) and the trades RVM trains (trade keys, admin ids,
  // times). RLS+FORCE+REVOKE in the hand-written tail of `*_admin_job_audience`.
  "job_posting_audience_decisions",
  "campus_trades",
  // #3002: the per-trade release switch (a role kind, two booleans, the admin id, times).
  // RLS+FORCE+REVOKE in the hand-written tail of `*_trade_release`.
  "trade_release",
  // #3048: the minimum supported app build (app, platform, two integers, a store link, the admin
  // id, times). RLS+FORCE+REVOKE in the hand-written tail of `*_app_release_policy`.
  "app_release_policy",
  // #3115: a company's logo (a payer id, a server-minted storage key, a content type, a size,
  // times). RLS+FORCE+REVOKE in the hand-written tail of `*_payer_logos`.
  "payer_logos",
  // #3125: the student's own consent to the move (a worker id, a text version code, times, an IP
  // hash, a user agent). RLS+FORCE+REVOKE in the hand-written tail of `*_student_move_consents`.
  "student_move_consents",
  // #3125 item 4: a moved student's own Campus résumé (an import id, a worker id, a Campus id, a
  // sha256, a batch id, times). RLS+FORCE+REVOKE in the hand-written tail of
  // `*_student_resume_imports`.
  "student_resume_imports",
  // #3223: payment receipts while the seller is not GST-registered (the seller's name and
  // address, the gap-free counter, each receipt with its encrypted buyer snapshot).
  // RLS+FORCE+REVOKE in the hand-written tail of `*_payment_receipts`.
  "seller_receipt_config",
  "receipt_number_series",
  "payment_receipts",
  // #3227: online interviews for Campus students (a student's encrypted email; each interview's
  // Meet link and recording link). RLS+FORCE+REVOKE in the hand-written tail of
  // `*_online_interviews`.
  "worker_institute_emails",
  "online_interviews",
  // #3240: Campus admin SSO links (which BadaBhai admin is which Campus admin, who owns the role,
  // the session epoch). RLS+FORCE+REVOKE in the hand-written tail of `*_admin_campus_sso`.
  "admin_campus_links",
  // #3242: per-admin row scopes (the scope mode/sync clock and the assigned company/job ids).
  // RLS+FORCE+REVOKE in the hand-written tail of `*_admin_scope`.
  "admin_access_scopes",
  "admin_scope_grants",
] as const;

// The three network-reachable PostgREST roles Supabase ships.
const CLIENT_ROLES = ["anon", "authenticated", "service_role"] as const;
// REVOKE ALL must strip every DML privilege, not just SELECT.
const DML = ["SELECT", "INSERT", "UPDATE", "DELETE"] as const;

describe.skipIf(!RUN)("Spine RLS + REVOKE — every table denies the Data-API roles (TD20)", () => {
  let client!: DbClient;

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL);

    // Guard the signal: a missing/misconfigured client role must fail LOUDLY here, not
    // surface as a confusing per-table error. (We intentionally do NOT assert
    // !rolbypassrls — Supabase's service_role legitimately has BYPASSRLS; REVOKE still
    // denies it, since BYPASSRLS skips RLS policies, not table grants.)
    for (const role of CLIENT_ROLES) {
      const rows = await client.sql.unsafe(
        `SELECT rolsuper FROM pg_roles WHERE rolname = '${role}'`,
      );
      expect(rows.length, `client role "${role}" must exist`).toBe(1);
      expect(rows[0]!.rolsuper, `client role "${role}" must not be superuser`).toBe(false);
    }
  });

  afterAll(async () => {
    await client?.sql.end({ timeout: 5 });
  });

  // No-drift: the locked-table list must equal the LIVE set of public tables AND the
  // `schema` model. A future table added without being locked + listed fails here.
  it("LOCKED_TABLES matches the live public schema and the model (no drift)", async () => {
    const rows = await client.sql.unsafe(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    );
    const live = new Set(rows.map((r) => r.tablename as string));
    expect(new Set(LOCKED_TABLES)).toEqual(live); // every public table is covered, none extra
    expect(live.size).toBe(Object.keys(schema).length); // and the DB matches the Drizzle model
  });

  // Sanity: the backend connection (postgres/BYPASSRLS — superuser in CI) can still read
  // every table. Proves the lock denies CLIENTS without breaking the app's own reads.
  it("the backend connection can still read every locked table", async () => {
    for (const table of LOCKED_TABLES) {
      await expect(client.sql.unsafe(`SELECT 1 FROM "${table}" LIMIT 1`)).resolves.toBeDefined();
    }
  });

  // The guarantee: each client role holds NO DML privilege on each table (proves REVOKE ALL).
  // One `it` per (role, table) so a single missing/partial lock is pinpointed.
  for (const role of CLIENT_ROLES) {
    for (const table of LOCKED_TABLES) {
      it(`${role} has no SELECT/INSERT/UPDATE/DELETE on ${table} (REVOKE ALL)`, async () => {
        for (const priv of DML) {
          const rows = await client.sql.unsafe(
            `SELECT has_table_privilege('${role}', 'public.${table}', '${priv}') AS has`,
          );
          expect(rows[0]!.has, `${role} must NOT have ${priv} on ${table}`).toBe(false);
        }
      });
    }
  }

  // Runtime cross-check: the revoked grant produces a real 42501 at query time, not just
  // a false has_table_privilege bit. Representative table; SET LOCAL ROLE + SELECT share
  // one connection inside a txn.
  it("a revoked role gets a real 42501 at query time (events, anon)", async () => {
    let code: string | undefined;
    try {
      await client.sql.begin(async (sql) => {
        await sql.unsafe(`SET LOCAL ROLE "anon"`);
        await sql.unsafe(`SELECT 1 FROM "events" LIMIT 1`);
      });
    } catch (err) {
      code = (err as { code?: string }).code;
    }
    expect(code).toBe("42501"); // insufficient_privilege
  });
});
