# Campus profile form, Phase 1: BadaBhai build plan (B1–B6)

- **Date:** 11 Dec 2026
- **Owner:** Divyanshu (Backend Platform: match module, student move) · **Issue:** #3204
- **Source of truth:** "Campus Profile Form and Transition: Final Draft" (11 Dec 2026), kept in
  RVMBeyond_jobportal at `docs/campus-profile-form-plan.md`. It is not copied here: this repository
  is public. Decision ids (D1–D14, S1) and item ids (B1–B6, C1–C13, R1–R2) refer to it.
- **Decision records:** the ADR-0067 amendment of 11 Dec 2026 and ADR-0072 (skill origin per row).
- **Scope:** Phase 1 (new students) on BadaBhai only. Not Phase 2 (existing students), not the
  Campus items (C), not the RVM student app items (R).
- **Status:** ruled. The owner answered Q1–Q12 on 11 Dec 2026 (table below); the build follows §3.

| #   | Ruling (11 Dec 2026) |
| --- | -------------------- |
| Q1  | (a) Group 1 is computed on each call with the engine's own rule; no `job_reach` rows for `rvm_students` jobs. |
| Q2  | (c) a created student is hidden on BadaBhai, and still listed by B5 for Campus-only jobs. |
| Q3  | (b) **a Campus withdrawal cancels the imported consent only**; the worker, his profile and his skills stay. |
| Q4  | (a) the Campus consent goes to `student_move_consents` on every move; `worker_consents` only for a created worker. |
| Q5  | (b) **the imported consent keeps all five purposes.** Campus's consent text (C8) must name all five. |
| Q6  | (a) his own skills edit leaves Campus-form rows alone. |
| Q7  | (a) a form line's match skills come from the form only. |
| Q8  | (a) BadaBhai proposes the bundle fields (§4.2); Campus adopts them. |
| Q9  | (a) the #2752 search grant keeps its course skill. |
| Q10 | (a) the owner runs a read-only count; relabel in Phase 2. |
| Q11 | (a) level and skills start unconfirmed; the profile row is `confirmed`. |
| Q12 | (a) versions on the Campus routes only, no `priceTier`; the payer routes are unchanged. |
| R90 | (12 Dec, after B2's security review) (a) no BadaBhai mapping table: Campus marks a withdrawn consent record `withdrawn_at` in its export, and the import closes the Campus consent of the worker that Campus id moved into. BadaBhai side built ahead of Campus. |
| Campus Q1 | (12 Dec, agreed with Campus) (b) a consented RVM student with no `student_ref` yet is created on his Campus `source_id` without an institute link, and linked when a later export carries the ref; the export marker then fully cancels his Campus consent (imported row revoked, one `consent.revoked`), as DELETE does. |
| Item 6 | (12 Dec, owner and Campus agree) an RVM re-read refusal (`consent_not_confirmed`) ends the link but never the Campus profile-form consent; only Campus's DELETE or the export marker does. Campus sends DELETE for explicit RVM withdrawals only. |
| B5 consent | (12 Dec) a live consent for the Group 1 list is a live **BadaBhai** consent: his latest `worker_consents` row exists and is not revoked (`hasActiveConsent`). A student linked only through a Campus application or grant, with no BadaBhai consent, is not listed. |
- **Code read at:** `origin/main` `aeb918195` (two commits after the plan's `22429cdd`; neither
  touches a cited file).

## 1. Questions for the owner

Each question names the item it blocks, the options and the recommendation.

| #   | Blocks | Question | Options | Recommended |
| --- | ------ | -------- | ------- | ----------- |
| Q1  | B5 | `job_reach` holds **no rows** for an `rvm_students` job: reach is materialised only where the audience reaches BadaBhai workers (`reachesBadaBhaiWorkers`, `packages/db/src/job-visibility.ts`; ADR-0071 §2.5 "an `rvm_students` job never reaches a worker path"). Campus-only jobs are exactly those. Also, `match_tier = 1` is "holds a posted skill"; D7's Group 1 also includes a related skill with 36+ months, which is the rank key's `effectiveTier` (`packages/match-engine/src/rank.ts`), not `match_tier`. | (a) compute Group 1 on each call from `worker_skill`, the job's stored `skill_ids` / `reach_skill_ids` and the engine's own `effectiveTier` / `skillMonthsFor`; write no `job_reach` row. (b) materialise `job_reach` for `rvm_students` jobs, for RVM students only: changes ADR-0071 §2.5 and every reach reader. (c) serve `both` jobs only. | (a) |
| Q2  | B2, B5 | Visibility of a worker the import creates. The 17 Nov design wrote `student_visibility.visible = false`: hidden means out of `job_reach` and out of company search (ADR-0067 §2.2). The amendment does not say. | (a) hidden, as 17 Nov; an admin turns him on. (b) visible at import, since the Campus consent names employer sharing. (c) hidden on BadaBhai as 17 Nov, but still listed by B5 for Campus-only jobs, which are Campus's own channel and expose him to no company. | (c) |
| Q3  | B2 | Withdrawal on Campus (`DELETE students/:student_ref`) for a worker the import created. Today `deleteLinkCreatedPendingWorker` refuses any worker with a `worker_consents` row (`institute-link.repository.ts:331–336`), and the imported `campus_import:` row is one, so the worker is not deleted. `withdrawAndErase` only closes the link: the imported consent stays active (`hasActiveConsent` counts it), and the profile and skills stay. | (a) never signed in: delete the worker (the rollback's predicate, which tolerates `campus_import:` rows); signed in since: revoke the `campus_import:` row, delete the Campus-form skill rows and the import-written fields, keep his account (he has his own BadaBhai consent). (b) revoke the imported consent only. (c) erase the worker in every case. | (a) |
| Q4  | B2 | Where the Campus consent is recorded when the import **links an existing** BadaBhai worker. A `campus_import:` row in `worker_consents` would become his latest row: sign-in then reports `consent_accepted: false` (`consent-flag.ts:62`) and every rule keyed to a BadaBhai notice reads an older notice, so an existing worker is downgraded. That is why #3125 used `student_move_consents`. | (a) every move records the Campus consent in `student_move_consents` (a new text version family `campus_<version>`, no migration: the column check is `^[a-z0-9_]{1,64}$`); only a worker the import **creates** also gets the `campus_import:` row in `worker_consents` (17 Nov). (b) `campus_import:` row for every move. (c) no BadaBhai record of the Campus consent on a link. | (a) |
| Q5  | B2 | Purposes of the imported `campus_import:` row. Today `IMPORTED_CONSENT_PURPOSES` = `profiling`, `resume_generation`, `communication`, `employer_sharing`, `employer_messaging` (`apps/api/src/student-move/imported-consent.ts`). The amendment says the Campus text names BadaBhai, sharing with employers, AI résumé writing and job notifications; job notifications come from the RVM app (D8), not BadaBhai. | (a) only what the Campus text names: `employer_sharing`, `resume_generation`, and `profiling` only if C8's text names profiling. (b) keep the five. | (a), with C8's final text checked before B2 merges |
| Q6  | B4 | A worker's own skills edit on BadaBhai. Today it drops **every** `ops` row (`extracted-corrections.service.ts:156` → `clearOpsSkills`), import-written ones included. | (a) his edit leaves Campus-form rows alone. To drop one he turns it off ("do you want this work?"), which re-labels the row `interview`, his own, and the import never touches it again (`setWantsAndReconcile`). (b) his edit clears Campus-form rows too; the next Campus change writes them back. | (a) |
| Q7  | B3 | A line that carries the form: are match skills taken **from the form only**, or also from the old free-text fields (profile role, skills, experience, RVM certifications)? | (a) form only; the free text still fills the display fields (skill names, work history, certificates). (b) form plus the old mapping. | (a) |
| Q8  | B3 | The bundle fields that carry the form are Campus's contract (RVMBeyond_jobportal `docs/api/student-export-bundle.md`, C9). B3 cannot be built against fields that are not agreed. | (a) BadaBhai proposes the additive fields in §4.3 below; Campus adopts them in its doc; B3 reads them leniently. (b) wait for C9. | (a) |
| Q9  | none (scope) | `rvmCourseTrades` also gives a #2752 linked student's company-search grant its skill (`institute-search-grants.service.ts:122`). D5 says courses are not linked to matching; the amendment limits the change to the import. | (a) leave the grant as it is. (b) drop course skills from grants too (a separate item). | (a) |
| Q10 | none (data) | Production may already hold `ops` rows the 3 Dec import wrote. They stay `ops` and look like admin corrections. No database is read from here. | (a) owner runs a read-only count; if non-zero, reclassify in Phase 2. (b) a one-off reclassification in B4. | (a) |
| Q11 | B2 | "Everything starts not confirmed." The 17 Nov creation wrote a profile row with `profile_status = 'confirmed'`, which the résumé and company search read. | (a) it means the level and skills (ADR-0061 "not confirmed"); the profile row stays `confirmed`. (b) the profile row starts unconfirmed. | (a) |
| Q12 | B1 | The payer routes carry no catalogue version, and their ladder carries `priceTier`. | (a) the Campus routes add `catalogue_version` / `form_version` (sha256 of the canonical JSON, so equal on every server), map the ladder to snake case and drop `priceTier`; the payer routes are unchanged. (b) add the versions to the payer routes as well. | (a) |

## 2. What the review found

- Every code citation in the plan and both decision records holds at `22429cdd` and at today's
  `origin/main`; a few ranges are a line or two off.
- ADR-0072's shared-value problem runs in **three** directions:
  - the import prunes admin corrections;
  - an admin correction (`replaceOpsSkills`) prunes the import's rows;
  - the worker's own skills edit (`clearOpsSkills`) drops both.
- **Nothing in matching reads `worker_skill.source`:**
  - `packages/match-engine/src` never names it;
  - the reach SQL (`materialize-job-reach.ts`, `reconcileReachWithin`) never names it.

  Its readers are:
  - the three writers' upsert and prune guards: the derived backfill, the admin correction and the import;
  - the backfill's derived/human split (`backfill-worker-skills.ts:426–429`);
  - the admin candidate drawer (`workerSkillSourceOf`);
  - the admin engine page, which reads the value as an open string.

  So a new value leaves rank output unchanged by construction, and ADR-0072 test 4 can prove it.
- The import does not rebuild reach today; the nightly `db:materialize:reach` repairs it. B4 adds
  the per-worker reconcile.
- `CampusLinkModule` is imported by modules that `ProfilingModule` reaches, and
  `PostingTradesModule` imports `ProfilingModule`. So B1's routes need a module of their own, as
  `CampusJobsModule` does.
- The 17 Nov creation code is in `e9a1c60e9^`. It fell back to a made-up consent version
  (`bulk_move_ruling`) when Campus sent none; B2 does not bring that back: no Campus consent v2,
  no move (fail closed).

## 3. Order of work

One PR per item, each on a fresh branch from `origin/main`.

| Order | PR | Depends on | Migration |
| ----- | -- | ---------- | --------- |
| 1 | ADR-0067 amendment + ADR-0072 | none | none |
| 2 | B1: Campus catalogue routes (contract first, already in `campus-link-v1-api-reference.md`) | Q12 | none |
| 3 | B3: the import reads the form; course skills 0 months; no training months; no course trade | Q7, Q8 | none |
| 4 | B4 + B6: skill origin `campus_form`, per-origin lock, reach rebuild; rank byte-identity proof | B3, Q6 | `0205` (own last commit) |
| 5 | B2: the import creates the worker again; Campus consent | B3, B4, Q2–Q5, Q11 | none |
| 6 | B5: Group 1 students per job | Q1, Q2 | none |

B1 and B5 depend on nothing else in this list.

## 4. The items

### 4.1 B1: the catalogue on the Campus link

- **Routes:** `GET /internal/campus/v1/trades/catalogue`, `GET /internal/campus/v1/trades/:role_kind`.
  Contract: `docs/api/campus-link-v1-api-reference.md`, "GET trades/catalogue" and
  "GET trades/:role_kind".
- **Auth:** `CampusServiceGuard` (its own token, address allow-list, per-minute cap, an audit row per
  call). `CAMPUS_LINK_ENABLED` off: a neutral 404.
- **Errors:** 401 / 403 / 429 from the guard. A malformed or unknown `role_kind`, or a trade switched
  off: 404 with no code, as the payer route does.
- **Events:** none (read-only, as `GET ping`); the guard's audit row records the call.
- **Files:**
  - `apps/api/src/campus-link/campus-trades.controller.ts` (new): two routes, maps the service's
    rows to the contract's shape.
  - `apps/api/src/campus-link/campus-trades.module.ts` (new): imports `CampusLinkModule` (guard) and
    `PostingTradesModule`; registered in `app.module.ts`.
  - `apps/api/src/posting-trades/posting-trades.service.ts`: one new method that also returns the
    loaded pack version. `catalogue()` and `detail()` are unchanged, so the payer routes are
    byte-identical.
  - `apps/api/src/campus-link/campus-trades.versions.ts` (new): `catalogue_version` /
    `form_version` as sha256 of canonical JSON (sorted keys).
  - `campus-link.contract.ts`: zod response schemas. `campus-link.examples.ts`: the two examples.
  - `mock/campus-link-mock.ts`: the two routes answered from the examples.
  - `docs/api/campus-link-v1-api-reference.md`: drop "planned" from the two rows.
- **Tests:**
  - the contract test parses the examples;
  - an HTTP test: guard off → 404, bad token → 401, a known kind → 200, an unknown kind → 404, a
    switched-off kind → 404;
  - versions: equal for equal input across two service instances, and different after a label or
    switch change;
  - the payer routes' existing tests stay green, unchanged (proves no change there);
  - the module boot test (no cycle).

### 4.2 B3: the import reads the form

- **Files:** `campus-student-bundle.ts` (the `form` object, lenient), `campus-profile-mapping.ts`,
  `import-campus-students.ts`, `docs/api/student-import-cli.md`.
- **Mapping changes:**
  1. **RVM certifications.** `training_months` is never credited (D3). A certification's role or
     skills credit 0 months, and only on a line without the form (Q7).
  2. **No course trade.** `rvmCourseTrades` is no longer called by the import (D4, D5).
     - The `course` value leaves the unmapped and label-only reports.
     - `UnmappedField` keeps `"course"` for old reports.
  3. **A line with `form` (Q7 (a)):**
     - Match skills come from the form only:
       - the trade's own `match_skill_id`;
       - each chosen option's `mskill_*` ids.
     - Months per skill:
       - "course" = 0;
       - "job" = the band through ADR-0069's table (0 / 24 / 48 / 84 / 144), bucketed as today.
     - An id that is not a match skill, or whose trade is switched off, goes to the unmapped report
       and is never guessed.
- **The bundle fields this reads (proposal for Campus, Q8).** All are additive to v1 and v2. A line
  without them is read exactly as today. The authoritative description, with the months rule for the
  trade's own skill, is in `docs/api/student-import-cli.md`, "Skills
  and months".

  ```text
  form: null | {
    catalogue_version: string, form_version: string,
    role_kind: string, trade_level: string | null,
    skills: [{ skill_id: "mskill_*", learned: "course" | "job",
               band: null | "under_1y" | "1_3y" | "3_5y" | "5_10y" | "over_10y" }],
    completed_at: ISO 8601, profile_version: integer
  }
  consent.campus_records[]: the v2 record, e.g. purpose "badabhai_profile_share", text_version "v2..."
  ```

- **Tests:**
  - mapping unit tests:
    - a "course" skill is 0 months;
    - a "job" skill takes its band;
    - `training_months` never counts;
    - no trade comes from a course (acceptance test 10);
    - a form line ignores the free-text skills;
    - an unknown id goes to the unmapped report;
  - the existing old-line tests stay green, apart from the course and training-month expectations
    D3–D5 change.

### 4.3 B4 + B6: skill origin per row (ADR-0072)

- **Decision (ADR-0072 §3):** a new `worker_skill.source` value, `campus_form`, rather than a new
  column.
  - Every reader already branches on `source`.
  - The backfill already treats every non-`derived_coarse` value as human-authored, so it keeps
    `campus_form` rows with no change.
  - A column would need every writer touched.
- **Migration `0205_worker_skill_campus_form`** (next free slot; journal head `0204`):
  - **The change.**
    - `ALTER TABLE worker_skill DROP CONSTRAINT worker_skill_source_chk`;
    - `ADD CONSTRAINT ... CHECK (source IN ('derived_coarse','interview','ops','campus_form')) NOT VALID`;
    - `VALIDATE CONSTRAINT` in a second statement.
  - **Locks.** Additive and widening only. The table is locked briefly for the add and is never
    scanned under the exclusive lock.
  - **Rollback.** Delete any `campus_form` row first, then restore the old check.
  - **Order.** Its own last commit. Apply it before anyone runs the import with `--apply`.
    - The API deploy is safe before it: nothing in the API writes the value.
    - The CLI refuses `--apply` while the check does not admit `campus_form` (fail closed).
- **Files:**
  - `packages/db/src/schema/match.ts` (type + check), the migration, `schema-contract.ts` if the
    check is listed;
  - `import-campus-students.ts`:
    - skills are written as `campus_form`;
    - the prune deletes only `campus_form` rows not in the new list;
    - the upsert's `setWhere` takes over `campus_form` and `derived_coarse` rows only, never
      `interview` or `ops`;
    - the `skills` lock in `fieldsWithOwnData` / `planFields` no longer covers match skills: those
      follow the origin. The profile row's display skill names keep the field lock;
    - after the student's transaction, `WorkerSkillsRepository.reconcileReachForWorker` rebuilds his
      reach;
  - `profile-field-sources.ts`: `campus_form` maps to its own label rather than `unknown`;
  - `worker-skills.repository.ts`: no change under Q6 (a).
- **Tests:**
  1. **Role change (ADR-0072 test 1, acceptance test 5).**
     - Setup: a student re-imported with a new trade.
     - Old Campus-form rows are gone; new ones are present.
     - An `interview` row and an admin `ops` row are byte-identical.
     - `job_reach` matches the new set.
  2. **His own skills don't block Campus (ADR-0072 test 2).** A worker who holds his own skill rows
     still receives his Campus-form rows.
  3. **Admin corrections survive (ADR-0072 test 3).** An admin correction survives every import run:
     first, update, unchanged and role change.
  4. **Rank output is byte-identical (ADR-0072 test 4).**
     - The first commit of the PR, made on the base code, adds a db test. It seeds workers with only
       `derived_coarse`, `interview` and `ops` rows, materialises reach and ranks one posting, and
       commits the result as a JSON fixture.
     - The later commits must reproduce that fixture byte for byte.
     - A static test pins that `packages/match-engine/src` and the reach SQL never name `source`.
  5. **The migration.** A migration test: an old value passes, `campus_form` passes, an unknown
     value fails.
  6. **The backfill.** `db:backfill:worker-skills` leaves a `campus_form` row untouched.
- **Rollback of the code:** revert. Existing `campus_form` rows read as hand-set rows to every
  reader.

### 4.4 B2: the import creates the worker again (ADR-0067 amendment)

- **Decision function.** A qualifying line with a Campus consent v2 record and no worker on his
  phone gives `create`, no longer `awaiting_sign_up`.
  - A line without the v2 record follows the 3 Dec path unchanged: existing students move on their
    BadaBhai move consent until Phase 2.
  - A line with neither consent is held `consent_missing`.
- **Create**, restored from `e9a1c60e9^`:
  - a `pending` worker, with no `worker.created` event, welcome or grant;
  - origin `institute`/`rvm`;
  - the institute link when Campus sent `student_ref`, course, branch and status (course is link
    metadata only);
  - the profile (Q11);
  - his `campus_form` skills (B4);
  - the `campus_import:<version>` consent row with the Q5 purposes;
  - the `student_move_consents` record (Q4);
  - visibility per Q2;
  - a ledger row: action `created`, `worker_created` true.
- **Link** (unchanged rules, his own data wins): the Campus consent is recorded per Q4, never as a
  `worker_consents` row.
- **Withdrawal (Q3 (b)):** `DELETE students/:student_ref` keeps today's unlink and also revokes the
  worker's `campus_import:` consent row(s) and stamps his `campus_` move consent withdrawn, on the
  same transaction. Nothing else is deleted. This changes `institute-link.service.ts` and
  `institute-link.repository.ts`.
- **Purposes (Q5 (b)):** the `campus_import:` row keeps `IMPORTED_CONSENT_PURPOSES` unchanged.
- **Files:**
  - `import-campus-students.ts`, `student-import.repository.ts`, `imported-consent.ts`;
  - `student-move-consent.ts` (the `campus_` version family);
  - the institute-link service and repository;
  - `docs/api/student-import-cli.md`;
  - ADR-0067's status line, if the owner signs.
- **Tests:**
  - create writes exactly the rows above and emits nothing;
  - a line without consent v2 is held, never created;
  - the age-gate hold still holds;
  - linking an existing worker leaves his `worker_consents` latest row and `consent_accepted`
    unchanged;
  - rollback removes a created worker who never signed in;
  - unlink follows Q3;
  - a created worker's first sign-in still shows BadaBhai's consent screen (`consentAcceptedFrom`).

### 4.5 B5: Group 1 students per job

- **Route:** `GET /internal/campus/v1/job-postings/:id/group-1-students`. Contract in
  `campus-link-v1-api-reference.md`.
- **Auth:** `CampusServiceGuard`.
- **Errors:**
  - 404: not an RVM-audience job, or unknown;
  - 409 `POSTING_NOT_OPEN`;
  - 409 `POSTING_NOT_APPROVED`;
  - 400 `VALIDATION_FAILED` for a bad id, cursor or limit.
- **Events:** none (read-only).
- **Computation (Q1 (a)):**
  1. One SQL statement collects the wanted `worker_skill` rows on the job's stored
     `reach_skill_ids`. It covers only workers that pass all of these:
     - an active RVM institute link;
     - not suspended;
     - not scheduled for deletion;
     - a live BadaBhai consent: the latest `worker_consents` row exists and is not revoked (ruling of
       12 Dec, table above).
  2. In TypeScript, the engine's own functions decide Group 1:
     - `matchTier` (exact = holds a posted skill);
     - `skillMonthsFor`;
     - `effectiveTier` with `tierFloorMonths` from `MatchConfigService`, the same source the applicant
       list ranks by (it serves the code config while the `match_config` row is inert, TD128).
  3. The list is ordered by `student_ref` and paged.
- **Visibility (Q2 (c)):** hidden students are included for an `rvm_students` job. For a `both` job
  a hidden student is left out, as he is from every BadaBhai match (the ruling names Campus-only
  jobs only).
- **Files:**
  - `campus-link/campus-group-1.controller.ts`, `campus-group-1.service.ts`,
    `campus-group-1.repository.ts` (new);
  - the contract and examples;
  - the mock.
- **Tests (B6 "Group 1 only", acceptance test 12, BadaBhai part):**
  - an exact-skill student is listed;
  - a related student at 36 months is listed, and one at 30 is not;
  - a student with the skill turned off is not listed;
  - a student with a withdrawn link or no consent is not listed;
  - a BadaBhai-only job → 404;
  - the response carries `student_ref`s only (a schema test with `.strict()`);
  - one statement per batch of at least `limit + 1` students (500 at the fewest), never per student (no N+1); a further batch
    only while students below the floor thin the page out.

## 5. Gates for every PR

- `pnpm turbo` build, lint, typecheck and test for the touched packages.
- For a db PR: the migration and the db tests run on a throwaway local database.
- Never a live database.
- No student personal data in fixtures: only synthetic ids and the checked-in vocabulary.
- After each merge: `git fetch origin`, then confirm the artefact on `origin/main`.
