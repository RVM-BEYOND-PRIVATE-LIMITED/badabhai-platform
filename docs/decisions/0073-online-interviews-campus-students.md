# ADR-0073 — Online interviews (Google Meet) for Campus students, and the student email they need

- **Status:** accepted (owner rulings, 14 Dec 2026)
- **Date:** 14 Dec 2026
- **Amends:** the 3 Dec 2026 data-ownership ruling ("student-only data stays in the Campus DB"), for one field: the student's email
- **Issue:** #3227
- **Source:** the Campus job portal's interview code (RVMBeyond_jobportal `lib/interviews/*`, `lib/applications/interview-scheduling.service.ts`), ported

## 1. Context

- After switch-over, companies hire Campus students on BadaBhai only (one company door). Campus can run an online interview; BadaBhai can't.
- BadaBhai's `job_postings.interview_mode = 'remote'` is only a label an admin sets. Nothing makes a Meet link, nothing calls Google, and no screen shows it.
- Campus runs online interviews on a Google service account with domain-wide delegation:
  - a Meet space per interview, with auto-record and auto-transcript, the candidate and the company added as members;
  - an optional Google Calendar event;
  - invite emails;
  - a 15-minute poller that stores the recording's Drive link.
- **BadaBhai holds no student email.** `workers` has no email column. The student export carries `email`, but the importer ignores it. RVM's Student API returns six fields (name, phone, course, branch, status, test score) and no email.

## 2. Decision

- **Port the Campus feature to BadaBhai, as is in behaviour, on BadaBhai's rails** (NestJS module `apps/api/src/online-interviews`, Drizzle tables, the event spine, encrypted PII, a switch that starts off).
- **The rulings (14 Dec):**
  - **Who schedules:** the company on its own applicant, and an admin (`manage_postings`) for any company. One interview per application; a second schedule moves it.
  - **Who may be interviewed online:** Campus students only, meaning an ACTIVE RVM link (`worker_institute_links`) and an email BadaBhai holds.
  - **Recording:** yes, as on Campus. The invites and the calendar event say so.
  - **Google account:** the same service account and organizer as Campus. Its keys move to BadaBhai's production secrets.
- **The student's email moves to BadaBhai (this amends the 3 Dec ruling for that one field):**
  - It lives in a side table, `worker_institute_emails` (AES + HMAC, cascades with the worker, and is erased when his Campus link is unlinked).
  - It comes from two places:
    1. the Campus application push (`POST applications`, new optional `student_email`);
    2. the student move file (`email`).
  - It is written only while `ONLINE_INTERVIEWS_ROLLOUT` is not `off`, and it is used only for the interview invite and the Meet member list. It never reaches a log, an event or a response.

## 3. Differences from Campus, and why

| Campus                                                     | BadaBhai                                   | Why                                                                                        |
| ---------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------ |
| No Meet link → save the interview and ask for a manual URL | No Meet link → refuse (503), nothing saved | BadaBhai has no manual-URL path. An interview nobody can join is never sent (fail closed). |
| Per-job shared space as well as per-application            | Per application only                       | The ruling is per applicant.                                                               |
| The company email names the candidate                      | The company email never names the student  | The employer-side disclosure rule: the company sees the applicant as its access allows.    |
| `jose` for the JWT                                         | `node:crypto` RS256                        | The same JWT, with no new dependency.                                                      |
| Calendar id prefix `rvm…`                                  | `bb…`                                      | BadaBhai's events never collide with Campus's in the shared organizer calendar.            |
| Transcripts not read (the scope is not granted)            | The same                                   | Unchanged: transcripts land in the organizer's Drive.                                      |

## 4. Consequences

- **New:**
  - tables `worker_institute_emails` and `online_interviews` (migration 0207);
  - events `online_interview.scheduled`, `online_interview.cancelled`, `online_interview.recording_ready` and `worker.institute_email_recorded` (all v1);
  - email purpose `online_interview`;
  - queue `online-interview-recordings`.
- **Settings:**
  - `ONLINE_INTERVIEWS_ROLLOUT` (a Variable: off / pilot / on);
  - `GOOGLE_CLIENT_EMAIL`, `GOOGLE_PRIVATE_KEY` and `GOOGLE_WORKSPACE_ORGANIZER_EMAIL` (Secrets);
  - `GOOGLE_MEET_ACCESS_TYPE` (TRUSTED);
  - `ONLINE_INTERVIEW_CALENDAR_SYNC` (off).

  The deploy preflight refuses the switch on without the three account values.

- **Campus side:** Campus must send `student_email` on `POST applications`. Until it does, only moved students (via the export) can be interviewed online.
- **Frontend:** a separate issue for the company website, the admin portal and the worker app.
- **Privacy:**
  - The student's email is encrypted at rest and rotated with the PII keys (`reencrypt-pii-backfill`).
  - Recordings stay in the organizer's Drive; BadaBhai keeps only the link.
  - DPDP erasure of the worker cascades both tables.
