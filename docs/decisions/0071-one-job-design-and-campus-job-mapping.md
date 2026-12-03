# ADR-0071 — One job design on BadaBhai, and how Campus jobs move into it

- **Status:** accepted. The owner signed off on 3 Dec 2026 and answered all four questions in §4 "yes".
- **Date:** 3 Dec 2026
- **Issues:** #3113 (this design, backend), #3114 (admin form, Rishi); tracking #3130
- **Amends:** ADR-0063 (job audience), ADR-0068 (the admin decides where each job shows)
- **Source of truth:** Akshit's documents 01–04 of 2 Dec 2026, and the owner's answers of 3 Dec 2026

## 1. Context

Today there are **two job designs**: BadaBhai's `job_postings` and Campus's `job_postings`. Two
companies' doors exist, so two job flows exist.

In final production there is **one door for companies: BadaBhai**. Companies register, sign in and
post jobs only there. Company registration already matches on both sides (#3097 to #3112). The job
design does not. On switch-over day (phase 6) every live Campus direct-apply job moves into
BadaBhai. This ADR fixes the **final** BadaBhai job design first, so the move writes each job once,
in its final shape.

Owner rulings this follows (3 Dec 2026):

1. Existing Campus jobs stay on Campus until the switch-over. Campus no longer sends new jobs to
   BadaBhai (RVMBeyond_jobportal#198 changed). New jobs come through BadaBhai only.
2. At the switch-over, Campus jobs move **already approved**, with the audience **RVM students
   only** (`rvm_students`). An admin can widen a job to "both" later.
3. Applications move with their job. Profiles the company had already opened on Campus arrive
   **unlocked**, with no credit charged.
4. An admin, not the company, sets the interview mode, the campus drive and who sees the job.
   "Posted by staff" is recorded.
5. Targeting is **branch and course only**. There is no batch targeting.
6. **No job-type column** on BadaBhai for now. Every BadaBhai job is direct-apply. JD-reveal
   (`marketing`) and external-link jobs stay on Campus and never move.

## 2. Decision

### 2.1 What stays as it is

Most of the final design already exists. These stay unchanged:

- **Who sees a job:** `audience` (`badabhai_workers` / `rvm_students` / `both`) with
  `rvm_branch_ids` and `rvm_course_ids`, read through `reachesBadaBhaiWorkers()` and
  `reachesRvmStudents()` (ADR-0063, ADR-0068).
- **Work location:** `location_label`, `city`, `state`, `area`. No new column is needed.
- **Pay, experience and openings:** `pay_min`, `pay_max`, `pay_type`, `min_experience_years`,
  `max_experience_years`, `vacancy_band`.
- **Trade:** `role_kind`, `trade_level`, `skill_ids`, `skill_phrases` (the 60-trade catalogue,
  ADR-0070).
- **Admin decision and approval:** the RVM review row with its live content hash
  (`job_posting_institute_reviews`).

### 2.2 New fields on `job_postings`

Every field except `employment_type` is **set by an admin only**. The company's create and edit
routes never accept them, and the company's form never shows them. `employment_type` is a fact about
the job, not a decision about who sees it, so the company sets it on its own form too (§4 question
1).

| Column | Type | Values | Meaning |
|---|---|---|---|
| `employment_type` | text, null | `full_time`, `part_time`, `contract`, `internship` | The kind of job. Set by the company or an admin. Null means not given. |
| `interview_mode` | text, null | `walk_in`, `campus_drive`, `remote` | How candidates are interviewed. `campus_drive` **is** the campus drive: there is no separate drive yes/no column. Null means not set. |
| `interview_address` | text, null | free text, up to 300 characters | Where a walk-in or drive happens. Only when the mode is `walk_in` or `campus_drive`. |
| `interview_at` | timestamptz, null | | The interview or drive date and time, when known. |
| `posted_by` | text, not null, default `company` | `company`, `staff` | Who created the job. |
| `posted_by_staff_id` | uuid, null | a BadaBhai admin user | The staff member who created it. Set only when `posted_by = staff`. |

Checks:
- `interview_address` is null unless the mode is `walk_in` or `campus_drive`.
- `posted_by_staff_id` is set exactly when `posted_by = staff`, except for jobs moved from Campus:
  - their staff member was a Campus admin, so `posted_by = staff` and `posted_by_staff_id` stays null;
  - the Campus admin's id is kept in the move's ledger row.

Written by:
- the admin job edit and the phase 3 one-step decision;
- the staff "post for a company" route (phase 3);
- the switch-over move (phase 5).

Read by:
- the admin job read;
- the Campus job feed (phase 2b);
- the worker and student job pages (phase 4).

### 2.3 Moving a Campus job: field by field

Only Campus jobs that are **direct-apply, active and not expired** move. The existing rule in
`payers/campus-import/mapping.ts` (`decideJob`) already skips paused, pending and expired jobs. A
job is moved once: the move's ledger checks the Campus job id, and two cases never create a second
posting:
- a Campus job that is itself a mirror of a BadaBhai job (`badabhai_posting_id` set);
- a Campus job already sent by #198 (`badabhai_copy_posting_id` set).

| Campus column | Goes to on BadaBhai | Rule |
|---|---|---|
| `id` | the move's ledger row (`company_import_rows`) | the source reference; a job moves only once |
| `company_id` | `payer_id` | the moved company |
| `title` | `role_title` | |
| `description` | `description` | dropped if the company-form schema refuses it (already built) |
| `location` | `location_label`, `city` | already built |
| `job_type` (full / part time, contract, internship) | `employment_type` | the same four values (§4 question 1) |
| `interview_type` | `interview_mode` | `campus_rvm` → `campus_drive`; `walk_in` → `walk_in`; `remote` → `remote` |
| `interview_address` | `interview_address` | |
| `interview_date`, `remote_interview_at` | `interview_at` | whichever is set; past dates are dropped |
| `interview_map_url`, `remote_interview_meeting_*`, `remote_interview_access_type`, `remote_interview_auto_*` | stays on Campus | Campus's own meeting tools; not moved |
| `experience_min_months`, `experience_max_months` | `min_experience_years`, `max_experience_years` | months to years, as built |
| `salary_min_lpa`, `salary_max_lpa` | `pay_min`, `pay_max`, `pay_type = ctc` | yearly lakhs to monthly rupees, as built |
| `openings` | `vacancy_band` | as built |
| `required_skills`, `preferred_skills`, `cad_software_required`, `target_skills`, `required_domain`, `required_role`, `industry` | `role_kind`, `skill_ids`, `skill_phrases` | mapped through the Campus → BadaBhai trade map (#3014). A job the map can't place (for example "general CNC") goes to the admin queue (#3033, #3050). |
| `visibility_type`, `requires_full_fee` | `audience = rvm_students` | owner ruling; see **question 2** |
| `allowed_location_ids`, `campus_location_ids` | `rvm_branch_ids` | active branches only; unknown ones dropped and counted (as built) |
| `allowed_courses` (names) | `rvm_course_ids` | names to ids through the branch and course list (RVMBeyond_jobportal#206); unknown ones dropped and counted |
| `target_locations`, `premium_location_filter_enabled` | dropped | candidate-location filters; the trade map and branch targeting replace them |
| `status` | `status = open` | only active jobs move |
| `created_at` | `published_at` | so the job's age stays honest |
| `expires_at`, `application_deadline`, `visibility_expires_at` | dropped | BadaBhai jobs have no expiry date; an expired job never moves |
| `posted_by_admin_id` | `posted_by = staff` | the Campus admin id goes to the ledger row |
| `reviewed_by_admin_id`, `reviewed_at`, `rejection_reason`, `assigned_admin_id` | RVM review row `approved` | approved by the move batch (`approveAsCreated`), as built |
| `application_count` | none | recounted from moved applications |
| `application_type` | none | only `direct` moves; `marketing` and `external_link` stay on Campus |
| `external_apply_url` | stays on Campus | |
| `tier`, `listing_type`, `is_boosted`, `boosted_at`, `boost_expires_at`, `is_paid_posting`, `plan_code`, `plan_snapshot`, `offer_id`, `renewal_count`, `resume_views_used`, `low_resource_notified_at` | dropped | Campus plans and boost. The company's unused balance becomes credits in the company move (90 days, doc 01); boost is parked (#3129). |
| `paused_at`, `paused_by_admin_id`, `paused_reason` | none | paused jobs don't move |
| `job_code`, `source` | the ledger row | reference only |
| `badabhai_*` columns | none | used only to avoid moving a job twice (see above) |
| `updated_at` | none | |

### 2.4 Applications and opened profiles

Already built in `payers/campus-import/import-applications.ts` (#2754 items 8 and 9), and it matches
the owner's ruling:
- each open application moves onto its moved job, with its stage mapped
  (`shortlisted` → shortlist, `offered` → selected, `hired` → hired, `rejected` → passed);
- a profile the company had already opened on Campus becomes an `unlocks` row open for good, with
  **no credit ledger line**;
- an outside candidate with no BadaBhai account is held, not created. The application moves once
  they join BadaBhai (phase 8).

### 2.5 Changes this needs in the move

The move code (`payers/campus-import/`) is changed in phase 5 (#3121), not here:

1. **Audience.** `IMPORTED_JOB_AUDIENCE` changes from `both` to `rvm_students`. The #2891 worker
   hold isn't needed for an `rvm_students` job, which never reaches a worker path.
2. **Trade.** `role_kind` is set through the #3014 map, instead of being left empty.
3. **New fields.** Set `employment_type`, `interview_mode`, `interview_address`, `interview_at` and
   `posted_by`.
4. **Courses.** Course targeting is added, from `allowed_courses`.
5. **No duplicates.** Skip a Campus job whose `badabhai_copy_posting_id` is set.

## 3. Consequences

- **One job design.** After the switch-over, no Campus job field is needed to run a BadaBhai job.
  Campus keeps its own columns as a read-only archive (phase 10).
- **Company form gets one field.** The company's form adds only the employment type. Only admins
  see and set the other new fields.
- **Migration.** One additive migration: new nullable columns, plus `posted_by` with a default. It
  is put in its own last commit and applied on live before the code deploys. Nothing is backfilled:
  - existing BadaBhai jobs read `posted_by = company`;
  - existing BadaBhai jobs have no interview mode.
- **Admin screen.** The admin form (#3114) gets interview mode, address, date and the "posted by
  staff" label.

## 4. Owner's answers (3 Dec 2026)

1. **Employment type: yes.** `employment_type` is added, with the values full-time, part-time,
   contract and internship. The company and an admin can both set it.
2. **Campus jobs that outside candidates could see: yes.** Moved jobs become RVM students only.
   Outside candidates reach jobs through BadaBhai (phase 8 nudge).
3. **Paused and pending-approval Campus jobs: yes.** They don't move. They stay in the Campus
   archive, and the company can post them again on BadaBhai.
4. **Interview details: yes.** Address and date move. The map link and Campus's own video-meeting
   details don't.
