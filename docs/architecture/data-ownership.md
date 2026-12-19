# Who owns which data: BadaBhai and BadaBhai Campus

- **Date:** 3 Dec 2026
- **Amended:** 14 Dec 2026 (#3227, ADR-0073): the Campus student's email for online interviews
- **Issue:** #3115 item 1 (switch-over phase 2b); tracking #3130
- **Source of truth:** Akshit's answer files 01–04 of 2 Dec 2026, and the owner's rulings of 3 Dec 2026
- **Keep this current.** Any PR that adds a table or a storage bucket on either side updates this page.

## 1. The rules

1. **No shared database.** BadaBhai and Campus each keep their own Supabase project. There is no
   third "core" project, no shared login system and no shared storage bucket.
2. **Each app touches only its own database.** Each app holds only its own database credentials.
   No service-role key is ever in a frontend (browser or mobile app).
3. **Data both apps need lives on BadaBhai.** Student-only data stays on Campus, with one
   exception recorded in ADR-0073: the student's email, kept for online interviews (see §2, §3).
4. **The apps reach each other only through the Campus link API** (`/internal/campus/v1/*`, a
   service token plus an IP allow-list, `CAMPUS_LINK_ENABLED` as the kill switch;
   `docs/api/campus-link-v1-api-reference.md`).
5. **Private files are shared by short-lived link only.** Every bucket on both sides is private. The
   other app gets a signed link that expires, fetches it when it needs it, and never stores it.
6. **No data leaves RVM and BadaBhai** (answer file 02, Rule 1). See §5.

## 2. BadaBhai owns (the shared core)

| Data | Where |
|---|---|
| Companies, their logins and teams | `payers`, `payer_orgs`, `payer_members`, `employer_profiles`, `agency_profiles`, `payer_capabilities` |
| Company logos | `payer_logos` + bucket `company-logos` (#3115) |
| Company verification | admin verification tables (#2889) |
| Credits, payments, invoices | `credit_lots`, `credit_ledger`, `payment_orders`, `invoices`, `credit_notes`, `seller_tax_config`, bucket `payer-invoices` |
| Direct-apply jobs and the admin's decisions on them | `job_postings` (ADR-0071 design), `job_posting_institute_reviews`, `job_posting_audience_decisions`, `job_posting_worker_visibility`, `campus_trades` |
| The master record of every application | `applications`, `institute_applications`, `payer_applicant_stages`, `unlocks` |
| Workers and moved students | `workers`, profiles, attributes, `worker_institute_links`, `worker_institute_emails`, `student_import_*`, `worker_field_sources`, `student_visibility` |
| Online interviews for Campus students | `online_interviews` (#3227, ADR-0073) |
| AI profiles and AI résumés | profile tables, buckets `worker-resumes`, `interview-kits` |
| Worker files | buckets `worker-conversations`, `worker-voice-notes`, `worker-profile-photos`, `worker-portfolio`, `worker-feedback-attachments`, `worker-resume-uploads` |
| The trade list and matching | trades v2 catalogue, `match_*`, `rvm_targeting_options` (branches and courses, sent by Campus) |
| The Campus import ledgers | `company_import_*`, `student_import_*` |

## 3. Campus owns (student-only data)

| Data | Where (Campus database) |
|---|---|
| Students and alumni, and their profiles | `candidates`, `candidate_certifications`, `candidate_experience_stack`, `candidate_skill_experience`, `candidate_saved_jobs`, `candidate_consents`, `candidate_rvm_verifications` |
| Academics from the Scheduler | read through the Student API (RVMBeyond_jobportal#216 retires the nightly copy, `rvm_student_cache`) |
| Students' own files | buckets `candidate-resumes`, `candidate-avatars`, `candidate-certificates`, `rvm-student-certificates` |
| Placement team, drives calendar and attendance | `campus_drive_requests` and the drive pages. The admin decides drives (phase 3). |
| JD-reveal (`marketing`) and external-link jobs | Campus `job_postings` with `application_type` `marketing` / `external_link`. They never move (ADR-0071). |
| The read-only copy of BadaBhai jobs | Campus `job_postings` rows marked as mirrors (`badabhai_posting_id`) |
| The student's view of their applications | Campus `applications`, `application_status_history`. For a BadaBhai job, BadaBhai's application is the master. |
| The callers' company leads | `company_data_bank*`, `data_bank_number_reveals` (internal sales, never exported: RVMBeyond_jobportal#231) |
| Link plumbing | `integration_outbox`, `service_call_log`, `idempotency_keys`, `campus_handoff_*` |

**Exception - the student's email (ADR-0073, 14 Dec 2026):** one student field now lives on
BadaBhai, in `worker_institute_emails` (encrypted at rest + a hash, keyed by worker id). It is the
email needed to invite a Campus student to an online interview and add him to the Meet space. It
comes from the student move file (`email`) and from Campus's application push (`student_email` on
`POST applications`), only while `ONLINE_INTERVIEWS_ROLLOUT` is not `off`. It is used for nothing
else, never appears in a log, event or response, and is erased with the worker or when his Campus
link is unlinked. Everything else student-only stays on Campus.

## 4. Campus data that moves to BadaBhai and is then archived

On switch-over day (phase 6), the company transfer copies these into BadaBhai. The Campus copies
then become a **read-only archive** (phase 10). Nothing is deleted.

| Campus table or bucket | Goes to on BadaBhai |
|---|---|
| `companies`, `company_gstins`, `company_login_identifiers`, `company_onboarding_state` | `payers` and the company profile tables (#2754 transfer) |
| `company_logo` bucket | `company-logos` (phase 5) |
| Plans and credits: `plans`, `credit_plans`, `credit_ledger`, `tier1_credits`, `tier2_credits`, `credit_waiver_log`, `posting_offers` | Credits valid 90 days from deployment day, plus 5 welcome credits (answer file 01) |
| Payments: `payment_orders`, `onboarding_plan_payments`, `razorpay_webhook_events`, `rvm_managed_orders` | Kept on Campus as the record; the unregistered-payments list is built on BadaBhai (phase 5) |
| Direct-apply `job_postings` (active, unexpired) | `job_postings` in the ADR-0071 design, RVM students only, approved |
| Their `applications` and `candidate_profile_views` | `applications` with stages; already-opened profiles arrive unlocked with no credit charged |

## 5. Data leaving RVM and BadaBhai: audit of 3 Dec 2026 (#3115 item 7)

Answer file 02, Rule 1 says:
- no export, API or bulk download of worker, student or company data for anyone outside the two companies;
- admin exports only for our own staff, by role, and logged;
- no outside analytics or ad tool receives personal data;
- outside services used to run the app process data only for running it.

| What | Finding | Fits Rule 1? |
|---|---|---|
| Admin event export (`GET /admin/events/export`) | Event-spine rows only, which carry ids, codes and times and no personal data. Only `super_admin` and `ops_admin` may use it, and each use writes `admin.action_performed`. | Yes |
| AI trace pages (`/admin/ai-traces`) | No bulk or CSV route by design | Yes |
| Campus company-import reports (`companies.csv`, `jobs.csv`, `differences.csv`) | Written by an operator's command-line tool to the operator's own disk for checking the transfer. Not reachable over HTTP. | Yes (staff only). Delete the files after the check. |
| Feedback attachments | Opened by staff through a short-lived link | Yes |
| Companies downloading résumés they unlocked | The product itself; within the ecosystem by the data-sharing agreement | Yes |
| Firebase Analytics (worker app) | Funnel and screen events only. No user id, screen names without ids, the advertising ID switched off (`AndroidManifest.xml`). | Yes |
| Firebase Crashlytics (worker app) | Crash reports with the worker's internal id (a UUID), never a name or phone number | Yes (used to run the app) |
| Google Workspace (Meet, Calendar, Drive) for online interviews (#3227, ADR-0073) | The Campus job portal's own service account (domain-wide delegation), reused by BadaBhai under the owner's ruling of 14 Dec 2026. It receives the student's and company's email addresses (Meet members, invite calendars) and the job title and company name; auto-recorded meetings and transcripts stay in the organizer's Drive, and BadaBhai keeps only their links. Used solely to run the interview. | Yes (same Google account as Campus; owner decision 14 Dec 2026) |
| Langfuse (AI-service traces) | **Langfuse's own cloud** (`LANGFUSE_BASE_URL`). Worker text is masked before it is sent, but masked chat still leaves BadaBhai's servers when the keys are set. | **Kept, owner decision 3 Dec 2026:** recorded as an outside service used to run the app (AI quality and cost monitoring). **Still to do (owner):** write down Langfuse's no-training and retention terms, and note that the deletion sweeps do not reach its trace store. |
| Web apps (payer-web, admin-web, marketing-web) | No outside analytics or tracking scripts found | Yes |

## 6. How to keep this page true

- A new table or bucket on either side: add it to §2, §3 or §4 in the same PR.
- A new route on the Campus link: add it to the API reference, and here if it moves a kind of data
  not listed above.
- A new outside service that receives worker, student or company data: add it to §5 with the owner's
  decision first.
