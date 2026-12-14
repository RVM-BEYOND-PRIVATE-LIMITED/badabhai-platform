# ADR-0067 — Moving RVM students into BadaBhai as workers

- **Status:** proposed (the owner signs)
- **Date:** 17 Nov 2026
- **Issue:** #2887 (matching side: #2888)
- **Amends:** the #2752 rules for linked students, for MOVED students only

## 1. Context

The CEO's priority list of 17 Nov 2026 asks to move all RVM students into BadaBhai with complete profiles and sign-in. #2752 does the opposite on purpose:
- it links one student at a time, when he applies through Campus;
- it keeps a linked student out of company search, out of AI work and out of matching totals.

Akshit and Prakash ruled on 17 Nov 2026 (comment on #2887; #2888 agrees):

1. Students move **in bulk**; they have given consent.
2. Skills and experience come from each candidate's Campus job profile and his RVM CAD certifications.
3. Once moved, a student is a **BadaBhai worker**, matched by BadaBhai's own engine and shown to companies **only when an admin turns his visibility on**.
4. If a student updates his profile on BadaBhai, **the BadaBhai profile wins** over the imported data.

## 2. Decision

### 2.1 The record of the move (migration `student_move`)

- **The import ledger.**
  - `student_import_batches` records one run.
  - `student_import_rows` records what that run did to each Campus candidate: created, updated, unchanged, held with a reason code, failed, or rolled back.
  - `student_import_subjects` maps a Campus candidate id to the ONE worker he became. One phone is one person, so one candidate maps to one worker. This map makes a re-run idempotent.
- **The field source marker.** `worker_field_sources` records who last wrote each profile field.
  - A worker's own edit marks the field `worker`. The marker is written inside `EffectiveFactsService.supersedeByWorkerEdit`, which every self-edit path already calls.
  - A field the worker owns is never overwritten by a later sync (ruling 4).
- **The visibility switch.** `student_visibility` holds one row per moved student, with `visible` false at import.

### 2.2 Hidden means out of matching (owner choice, 17 Nov 2026)

While a moved student's visibility is off he is **out of matching**:
- no posting reaches him (`job_reach`);
- he counts in no reach total.

When an admin turns it on, his reach is rebuilt and matching postings reach him. The filter lives in the shared reach statement (`materializeJobReachWithin`), in the worker-side reconcile and in the reach counter. Before #2887, `job_reach` had no student rule at all.

The reach filter keys on the TABLE, not on the switch. The reach code depends on no switch of any kind (#2746 M2, pinned by `job-visibility.static.test.ts`):
- before the migration there is no table, and the statements are exactly today's;
- once it exists, only an imported student can have a row, so a hidden one is out whatever the switch says.

### 2.3 #2752's company rules: kept while hidden, lifted when visible

**While a moved student is hidden, #2752's rules hold:**
- He is out of company search.
- Only a company he applied to can open him.
- A hidden student with no link row is gated the same way, without an RVM re-check, since there is no link to re-check.

**Once visible, he is an ordinary worker:**
- He is in company search.
- The open gate treats him as unlinked.
- The pre-pay facts use the ordinary consent rule.

A worker who was never moved is untouched.

### 2.4 Consent: an active row, and BadaBhai's own screen once (owner choice, 17 Nov 2026)

- **The imported row.** The import writes the student's Campus consent as his consent row:
  - `consent_version` is `campus_import:<Campus text version>`;
  - `accepted_at` is his Campus consent date;
  - the purposes include `employer_sharing`.

  So a student made visible can be searched before he ever signs in. The version names no BadaBhai notice, so every rule keyed to one (the brief's contact rules, the employer-sharing notice list) treats it as an older notice. That is the conservative answer.
- **First sign-in.** Sign-in reports `consent_accepted: false` while his latest consent is the imported one. The worker app then shows BadaBhai's own consent screen once, with the 18+ tick (#2541).
  - Accepting writes an ordinary, newer row.
  - An under-18 answer withdraws everything, the imported row included.

### 2.5 The switch

`STUDENT_MOVE_ENABLED` is off by default.
- **Off:** the search, open-gate and pre-pay statements are byte-identical to before, a worker's own edit writes no marker, and the admin routes answer 404. Reach is not switched (§2.2).
- **On before the migration:** the hot reads fall back to their off form, and the routes answer 503.
- **Order:** apply the migration before turning the switch on.

### 2.6 The import (step 3, `apps/api/src/workers/import-campus-students.cli.ts`)

The CLI reads Campus's export (bundle format v1, RVMBeyond_jobportal#197): it decrypts it with the passphrase from `CAMPUS_EXPORT_PASSPHRASE`, checks every file's hash against the manifest, and refuses a bad line with its line number. It runs as a dry run by default. Writing needs `STUDENT_MOVE_ENABLED=true`, the 0182 tables and, against production, the ops guard's flag and environment pair. Each student is decided, then written in his own transaction with his ledger row.

- **Held, nothing written:**
  - A phone that is not his own usable mobile (`phone_missing`, `phone_not_mobile`, `phone_shared`, `phone_company_number`). One phone is one person, and the placement team resolves those cases.
  - Under 18 by Campus's `adult` (`under_18`).
  - **A phone that already belongs to a BadaBhai worker the import did not create** (`already_badabhai_worker`). An existing worker is never hidden, overwritten or taken over.
  - A phone another moved student holds (`phone_shared`).
  - A phone that changed on Campus since the move (`phone_changed`). A login never moves without the person.
- **New student:**
  - A `pending` worker. No `worker.created` is emitted, and no welcome or grant is sent; his first sign-in activates the row.
  - Origin `institute`/`rvm`.
  - His institute link, but only when Campus sent a student reference.
  - A confirmed profile: his own skill and software names, total years, and his role and domain as labels.
  - His match skills as `worker_skill` rows with source `ops`, which a rebuild keeps and his own skill edit clears. Only certain mappings are used; the rest go to the report.
  - His certificates (approved RVM CAD certifications first) and his own work history.
  - The imported consent (§2.4).
  - Visibility OFF.
- **Same record again:** `unchanged`, by the record's content hash.
- **Changed record:** only the fields not marked as his own edit are rewritten, and only on rows the import wrote. Consent and visibility are never touched again.
- **Rollback (`--rollback <batch>`):** removes the workers that run created who never signed in. Removing the worker removes his profile, consent, markers and visibility with him. A worker who signed in since is kept and reported. An updated student's changes are reported, not reverted.
- **Report:** counts by action and reason, the manifest's counts, the problem list's kinds, and every unmapped value with how many students carry it, for the owner to rule on. It carries ids only, never a name or a phone.

## 3. Consequences

- `job_reach` can now depend on an admin decision. A student hidden after a posting was published loses his rows at his next reconcile or the posting's next materialization.
- A moved student with an imported consent is "consented" for every server gate before he signs in. The app still routes him through BadaBhai's consent screen on first sign-in.
- The import itself (mapping, reader and CLI) comes in later PRs. It must not activate the worker row or emit `worker.created`; the first OTP sign-in does that, exactly as for a #2752 link.

## 4. Security review

- **Who may switch:** `manage_student_visibility`, held by super_admin and ops_admin. Each change is audited with the admin's reason and evented. Events carry ids and codes only.
- **No new personal data:** the five tables hold ids, closed codes, counts, hashes and times.
- **Fail safe:**
  - Every hot path asks whether `student_visibility` exists before naming it, so a missing table never aborts a worker's edit, a publish or an open.
  - The open gate still fails closed.

## Amendment, 3 Dec 2026 (owner rulings; switch-over phase 7, #3125)

- **Who moves:**
  - current students who have paid the full fee (the Student API's jobs access,
    RVMBeyond_jobportal#216);
  - alumni, meaning students who **completed the course**.
- **An existing worker is linked, not skipped.**
  - The import's `already_badabhai_worker` hold changes: a student whose phone is already a
    BadaBhai worker is linked to that worker.
  - The worker's own data is never overwritten or hidden; `worker_field_sources` records each
    field's source.
- **Consent first, then the profile.**
  - Nothing moves and no AI runs before the student's consent, which is stored on BadaBhai (who,
    when, text version).
  - The BadaBhai profile and AI résumé are built from the Campus profile and the student's own
    résumé.
  - AI gap-filling tuned for matching waits for the matching-engine decision (#3129).
- **Résumés.** The student's own résumé stays on Campus. A company sees it only for a Campus-only
  job, through a short-lived link (phase 4); for every other job it sees the BadaBhai AI résumé.
- **Outside Campus candidates** (`candidate_student_type = external`) are nudged to BadaBhai, and
  move only with their own consent (phase 8, #3127).

### How #3125 implements it (supersedes §2.4 and the "new student" part of §2.6 for every new run)

- **Consent store:** `student_move_consents` (migration `0203`), not `worker_consents`, whose latest
  row is the worker's BadaBhai consent. Append-only: who (the worker), when, text version; a
  withdrawal stamps every live row. Worker routes `/student-move/consent` behind
  `STUDENT_MOVE_CONSENT_ENABLED` (`docs/api/student-move-consent-api-reference.md`).
- **No worker is created by the import.** The student agrees in the worker app, signed in on his own
  phone, so every move is a link to the worker he already is. No `pending` row, imported consent,
  origin, institute link or visibility row is written; a linked worker is an ordinary worker.
- **Never overwrite:** a field he edited, or already holds data in, is marked `worker` and skipped;
  an empty field is filled and marked `campus_import`. An empty Campus value claims nothing.
- **Who moves, from bundle v1:** a current student with `rvm.jobs_access = true`. Held with a reason
  code, never guessed: a legacy-sourced row (`jobs_access` null, `fee_status_unknown`).
- **Alumni (owner ruling, 4 Dec 2026):** an alumnus is a student who completed the course, and
  Campus's `alumnus` status (the Student API's `is_alumni` minus dropouts, or the legacy sync's
  `rvm_og`) counts as that. An alumnus qualifies whatever `jobs_access` says, which is a current
  student's rule; he still moves only after his own sign-up and consent. The
  `course_completion_unknown` hold that held every alumnus until then is retired.
- **Full fee (owner ruling, 4 Dec 2026):** Campus sends `rvm.jobs_access` for every current
  student, legacy rows included (Campus branch `feat/3125-jobs-access-full-fee`). Until it does, a
  legacy row stays `fee_status_unknown`.

## Amendment, 11 Dec 2026 (owner rulings; Campus profile form)

**Source of truth:** "Campus Profile Form and Transition: Final Draft" (11 Dec 2026), in RVMBeyond_jobportal at `docs/campus-profile-form-plan.md`. Akshit confirmed the consent reversal on 11 Dec 2026.

- **Consent is taken on Campus.**
  - This replaces the 3 Dec rule "consent … stored on BadaBhai".
  - The 17 Nov design (§2.4) returns: the import writes the Campus consent as the worker's consent row (`campus_import:<Campus text version>`, purposes include `employer_sharing`), and BadaBhai shows its own consent screen once, at first sign-in.
  - The Campus consent text names BadaBhai, sharing with employers, AI résumé writing and job notifications.
- **The import creates the worker again** for a consented student. This replaces the 3 Dec rule "no worker is created by the import". Linking an existing worker and "his own data wins" are unchanged.
- **New students fill a Campus profile form shaped like the company posting form:** trade → level → skills, from the posting catalogue. The Campus link serves the catalogue (new read routes reusing `PostingTradesService`). Answers carry the catalogue version.
- **Training is not experience.** An RVM certification's `training_months` no longer counts as skill months. A skill "learned in course" imports with 0 months. This amends the 17 Nov importer rule.
- **Courses are not linked to matching.** No trade is derived from the admission course; the course table (pack 7.3) is no longer used by the import. The student selects his trade on the form.
- **Alumnus** = full fee paid **and** course completed **and** certificate achieved. This replaces "students who completed the course". The Student API computes it.
- **Sync** stays the nightly export bundle (`--since`); no live profile event. A lag of up to about 24h is accepted.
- **Job notifications** for students are sent by the RVM student app, Group 1 only (exact skill, or a related skill with 36+ months), at most one a week. BadaBhai's own push stays security-only (ADR-0034, unchanged).
- **A Campus role change replaces only Campus-form skills.** See ADR-0072.
- **Existing students** move later in a bulk migration (a separate plan, waves two weeks apart). Until then, this amendment applies to new students only.

### How Phase 1 builds it (owner rulings on the build, 11 Dec 2026)

The questions and every option are in `docs/sprint-plans/campus-profile-form-phase1.md` §1.

- **A created student is hidden** on BadaBhai (`student_visibility.visible = false`, §2.2). The
  Campus link still lists him in Group 1 for a job only RVM students see (Q2).
- **Where the Campus consent is recorded (Q4):**
  - on every move, in `student_move_consents`, as a `campus_form_consent_<Campus text version>`
    text (not `campus_`: the outside candidate's text is `campus_candidate_v1`);
  - as the `campus_import:` row in `worker_consents` only for a worker the import creates. A
    linked worker's own latest consent row is never replaced, so his sign-in and his notice
    version are unchanged.
- **A line without the new Campus consent** follows the 3 Dec route until Phase 2.
- **The imported row keeps its five purposes** (Q5). The Campus consent text must name all of them.
- **A withdrawal on Campus** (`DELETE students/:student_ref`) cancels the imported consent and
  unlinks him; the worker, his profile and his skills stay (Q3).
- **No line without a Campus consent creates or links a worker.** The 17 Nov fallback version is
  not restored.
