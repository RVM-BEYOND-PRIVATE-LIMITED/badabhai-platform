# Moving RVM students in: the import CLI (#2887, #3125)

`apps/api/src/workers/import-campus-students.cli.ts` reads Campus's student export, bundle format v1 (RVMBeyond_jobportal `docs/api/student-export-bundle.md`, agreed on #2887). The rules are in ADR-0067 §2.6 and its amendment of 3 Dec 2026.

**Consent first, linked not skipped (#3125).** The import creates no worker. A student moves only after he has signed in to BadaBhai on his own phone and agreed to the move in the worker app (`POST /student-move/consent`, stored in `student_move_consents`). His Campus record is then **linked** to that worker, whether he signed up for the move or was a BadaBhai worker long before. The worker's own data is never overwritten or hidden:

- a field he edited on BadaBhai, or already holds data in, is his: it is marked `worker` in `worker_field_sources` and never written;
- an empty field is filled from Campus and marked `campus_import`; a later sync may rewrite it;
- no origin, institute link, visibility row or `worker_consents` row is written.

## Before the first run

1. Migrations `0182_student_move` and `0203_student_move_consents` are applied.
2. `STUDENT_MOVE_ENABLED=true` is set for the API and for the shell that writes. `STUDENT_MOVE_CONSENT_ENABLED=true` is set for the API, so students can agree in the app. A dry run needs neither.
3. The bundle folder holds `manifest.json`, `students.jsonl.enc` and `problems.jsonl.enc`, copied as Campus delivered them.
4. The passphrase arrives by its own channel. It goes ONLY in the environment variable `CAMPUS_EXPORT_PASSPHRASE`: never on the command line, in a file next to the bundle, or in a chat. The tool never prints it.

The shell also needs the API's database and PII settings: `DATABASE_URL`, `PII_ENCRYPTION_KEY` (or `PII_ENCRYPTION_KEYS` + `PII_ENCRYPTION_ACTIVE_KID`), `PII_HASH_PEPPER` and `PIN_PEPPER`. They must be the production values, or no phone matches its worker.

## 1. Dry run (always first)

```bash
pnpm --filter @badabhai/api build   # once, from a tree equal to origin/main
CAMPUS_EXPORT_PASSPHRASE='…' node apps/api/dist/workers/import-campus-students.cli.js \
  --bundle /secure/campus-students-2026-11-18 --report /secure/dry-run.json
```

This reads the bundle and the database and writes nothing. It prints:

- `consentRecords`: `present`, or `missing` (the 0203 table is not there: nobody can have agreed, so everyone who qualifies is held);
- the totals: would link, update, leave unchanged, hold, plus bad lines;
- held students by reason (below);
- `externals`: the outside candidates on their own (#3127): how many lines Campus marked external, their totals and their held reasons. They are counted in the main totals too;
- the problem list's kinds;
- every **unmapped** job role, domain, skill, CAD package, Campus-form trade (`form_trade`) and Campus-form skill (`form_skill`), with how many students carry it. Students who qualify but have not signed up or agreed yet are counted here too. The RVM course is no longer read, so it is never listed (see "Skills and months" below).

The JSON file adds the per-student list, by Campus id only.

The owner rules on the unmapped list before the move. A ruled value is one line in `campus-profile-mapping.ts`.

## 2. The move

```bash
STUDENT_MOVE_ENABLED=true CAMPUS_EXPORT_PASSPHRASE='…' node apps/api/dist/workers/import-campus-students.cli.js \
  --bundle /secure/campus-students-2026-11-18 --apply --batch "move 1" --report /secure/move-1.json
```

- Against production, the ops guard also needs `--i-am-authorised-to-write-to-production` and `OPS_ALLOW_PRODUCTION=import-campus-students`.
- `--apply` is refused while `student_move_consents` is missing.
- The printed `batchId` is the run's id in `student_import_batches`.
- `--limit <n>` imports only the first n students. Use it for a first small run.
- In the ledger, a link is action `updated` with reason `linked`.

Students who agree later are linked by the next run: re-run the same or a newer bundle.

### Skills and months (#3204 B3, ADR-0067 amendment of 11 Dec 2026)

- **No trade from the course.** The import never reads `rvm.course` or `rvm.trade` for skills (D4, D5). The student picks his trade on the Campus profile form.
- **Training is not experience.** An RVM certification's `training_months` never counts (D3). A certification's role or skills give their match skill at 0 months; a job (`experience`, `skill_experience`) still gives its months.
- **The import's own origin (#3204 B4, ADR-0072).** Every match skill the import writes is a `worker_skill` row with `source = 'campus_form'`, on every line. A later run replaces only those rows: a skill that left the Campus profile is removed, a new one is added, and his reach is rebuilt in the same transaction. The rows he owns (`interview`: his own answer, or his "do you want this work?" toggle) and an admin's `ops` correction are never written or removed, even on a skill Campus names, and his own rows no longer stop Campus skills from arriving. `--apply` is refused until migration 0205 is applied. Rows the 3 Dec route wrote as `ops` stay `ops` until Phase 2 (owner ruling Q10).
- **A line with the Campus profile form** (the `form` object, below) takes its match skills from the form only (owner ruling Q7). The free-text fields still fill the profile's display text: skill names, work history and certificates.
  - The picked trade (`role_kind`) gives its own match skill. Picked as a skill too, it takes that answer's months; otherwise the longest "used on a job" band among the picked skills, or 0.
  - Each picked skill (`skill_id`, an `mskill_*` id) gives that match skill. "Learned in course" is 0 months; "used on a job" is its band: `under_1y` 0, `1_3y` 24, `3_5y` 48, `5_10y` 84, `over_10y` 144 months (the same numbers as a BadaBhai trade form's band, ADR-0069).
  - A trade that is not a posting trade, or a skill that is not a match skill, is reported (`form_trade` / `form_skill`). One whose posting switch is off is reported `trade_switched_off` and gets no skill. The catalogue version is not checked: an answer stays valid on its own version.
- **The `form` object** (additive to bundle v1 and v2; a line without it is read as before). The reader is strict on the fields marked *: a bad value makes the line a line error.

  | Field | Type | |
  | --- | --- | --- |
  | `role_kind` * | text, 1–64 | the trade, from `GET trades/catalogue` |
  | `skills` * | list, at most 100 | each `{ skill_id* (mskill_*), learned* ("course" or "job"), band ("under_1y" … "over_10y", or null) }` |
  | `trade_level` | text or null | the student's level (a ladder `rung`); kept on Campus, not a match input |
  | `catalogue_version`, `form_version` | text or null | from the two `trades` routes |
  | `completed_at` | ISO 8601 or null | when the student completed the form |
  | `profile_version` | whole number or null | Campus's profile version (D11) |

### Consent on Campus: new students (#3204 B2, ADR-0067 amendment of 11 Dec 2026)

A line that carries the new Campus consent moves on it. A line without it follows the rules above (his own consent in the worker app) until Phase 2.

- **Which record counts** (BadaBhai's proposal for Campus's export, owner ruling Q8). An entry of `consent.campus_records[]` with:
  - `purpose`: `badabhai_profile_share`;
  - `text_version`: `badabhai_v2` (the Campus text naming BadaBhai, sharing with employers, AI résumé writing and job notifications; a later text is a new version, added on BadaBhai after its wording is checked);
  - `given_at`: ISO 8601 with a date, a time and an offset (`Z` or `±hh:mm`), no later than the export's `generated_at` (a time without an offset never counts: the machine running the import would decide it);
  - `withdrawn_at` (R90): absent or null while the consent stands; once he withdraws, ISO 8601 with a date, a time and an offset (`Z` or `±hh:mm`), no earlier than `given_at`.

  Older Campus consents never count. Nothing is guessed: no such record, no Campus consent.
- **A new student** (no BadaBhai account on his phone) is **created**. Ledger action `created`, `worker_created` true, report `totals.created`. He gets:
  - a `pending` worker; no `worker.created` event, welcome or grant (his first sign-in activates it and shows BadaBhai's own consent screen once);
  - origin `institute`/`rvm`, and his institute link by `student_ref` when the line carries one (`course` and `branch` are the link's display facts; no trade comes from the course);
  - his Campus profile and Campus-form skills, as a link gets them;
  - his Campus consent as his consent row: `campus_import:badabhai_v2`, `accepted_at` = `given_at`, the five imported purposes (owner ruling Q5: Campus's text must name all of them);
  - a move consent `campus_form_consent_badabhai_v2` in `student_move_consents` (owner ruling Q4);
  - visibility OFF (owner ruling Q2): hidden from BadaBhai companies until an admin turns him on.
- **No `student_ref` yet** (owner ruling 12 Dec 2026, Campus Q1 option b; **behind `CAMPUS_CREATE_WITHOUT_REF_ENABLED`** in the CLI's shell, default off: off, he is held `student_ref_missing` as before). Turn it on only once Campus's `withdrawn_at` marker is live in production. Until his ref links him, company search and the open gate keep him from companies whatever `STUDENT_MOVE_ENABLED` says (R91: a student with the institute origin and no link row). With that switch off this holds even after he signs in and accepts BadaBhai's own notice, and no admin action releases him: he joins company search once his ref links him. A company he applied to opens him only while his latest consent still shares with employers. A student Campus holds no ref for (he registered on Campus directly) is created on his Campus id (`source_id`, the ledger's subject, which never changes) **without an institute link**. Until he has one, the Group 1 list cannot carry him and `DELETE students/:student_ref` cannot reach him; a withdrawal reaches him through the export marker below.
  - **Linked later:** when a later export line for that `source_id` carries a valid `student_ref`, the run writes his institute link (report `refsLinked`, the outcome's `refLinked`, the batch's `counts.refs_linked`; the report's `createWithoutRef` and `counts.create_without_ref` record whether the switch was on). Only onto a student the import created (origin `institute`/`rvm`) who has no link row at all: never onto a worker who came to BadaBhai himself (a link would hide him from company search), and never re-opening a withdrawn link. A ref already linked to someone else fails the line `student_ref_linked_elsewhere`, writing nothing; a malformed ref fails that line `student_ref_invalid` (only for a student it would link). The link writes `worker.institute_linked` (`worker_created: false`), as every link does.
  - **A different ref later:** a linked student whose export carries a different (or malformed) ref keeps his link unchanged; the line is counted in `refsMismatched` (outcome `refMismatch`, `counts.refs_mismatched`) for the placement team.
  - A `student_ref` that is sent but is not a valid ref is held `student_ref_invalid` (never dropped).
- **An existing worker** on his phone is **linked** on his Campus consent, by the same rules as above. Only the move consent is recorded; his own consent row stays his latest, and no origin, institute link or visibility row is written.
- **Withdrawal on Campus** (`DELETE students/:student_ref`, owner ruling Q3): his imported `campus_import:` consent is revoked (one `consent.revoked`, system actor) and his Campus move consent is withdrawn. His worker, profile and skills stay. A later export that still carries a consent given before the withdrawal is held `awaiting_consent`; a newer consent moves him again.
- **He consents on Campus again.** For a student the import created, a consent he gave after his withdrawal also writes his imported consent row again (`campus_import:`, with its own `consent.accepted`, system actor), so his consent is live again (company search under his visibility; the Group 1 list once he also has an active link: after a DELETE the link stays withdrawn until he applies on Campus again). Only for a student who has **never used his account** (still `pending`, no PIN, no trusted device: the same never-used test Campus's DELETE applies, among others, before deleting an account; a PIN reset gives a pending account a session but always writes a PIN): a revoked imported row does not record who revoked it, and BadaBhai's own withdrawal and under-18 answer revoke the same row, so a student who signed in agrees on BadaBhai's consent screen instead. And only when his latest consent row is that revoked imported row (a tie blocks) and the new consent is newer than its revocation. Never for a worker who came to BadaBhai himself. Report `consentsRestored`, outcome `consentRestored`, `counts.consents_restored`. A created student's first imported row now writes `consent.accepted` too.
- **A withdrawal always wins over an older consent.** A Campus consent is acted on only if it was given after his latest withdrawal on BadaBhai, whether he withdrew in the worker app or Campus withdrew him; the write re-reads that under lock. A second Campus withdrawal reaches a consent he gave again after the first.
- **No write onto a worker who is suspended or scheduled for deletion**: the line fails `worker_unavailable`.
- **A manifest without a real `generated_at`**: no Campus consent on it is believed (those lines follow the 3 Dec route). A `generated_at` later than the run is read as the run's own time: no consent stamped in the future is believed.
- **Withdrawal marked in the export** (R90, owner ruling 12 Dec 2026). An existing worker linked on his Campus consent has no institute link, so `DELETE students/:student_ref` cannot reach him. Campus therefore keeps exporting a student who withdrew, with `withdrawn_at` (ISO 8601) on the withdrawn `badabhai_profile_share` record:
  - a marked record never counts, and no consent given at or before his newest marked withdrawal counts (one he gave again after it does);
  - a marker that is not text in that strict form (a date alone, a time without an offset, a number), or is earlier than its own record's `given_at`, or sits on a record whose `given_at` cannot be read, withdraws every Campus consent on the line, and the run stamps all his live Campus rows at now (fail closed); an empty or null marker is no withdrawal;
  - the run stamps the Campus move consent of the worker that Campus id moved into (the ledger's subject) withdrawn, at the marked time, capped at now; rows he gave after it stay. This happens whatever the line decides, before it is applied. His own BadaBhai consent is untouched;
  - the same transaction revokes the consent carried over from Campus (`campus_import:` rows accepted at or before the marked time, stamped at that time and capped at now; all of them, at now, for an unreadable marker), with one `consent.revoked` (system actor, keyed like the DELETE call's, so the two paths record it once). This is the only way to reach a student created without a ref (Campus Q1, 12 Dec 2026). His account, profile and skills stay;
  - report `campusWithdrawals`: `marked` (lines with a marker whose student already moved), `closed` (Campus move consent rows stamped) and `revoked` (imported consent rows revoked); 0 in a dry run but `marked`. The batch's `counts.campus_withdrawals` records the same;
  - Campus's `DELETE` call is still what ends the institute link of a student who has one.
  - `--apply` needs the events service (the CLI provides it).

  Until Campus ships the marker, Campus stops exporting a student who withdrew, and the next run moves nothing.
- **`--rollback <batch>`** removes the workers that run created who have never signed in, as before.

### Outside candidates (#3127)

A line Campus marks `candidate_student_type: "external"` (with no `rvm` record) is a Campus candidate who is not an RVM student. He moves by the same rules: he signs in on BadaBhai on his own phone, agrees, and is linked; his own data is never overwritten. Two differences:

- his consent must be to the outside-candidate text (`campus_candidate_v1`); an RVM student's consent does not move him, and his does not move an RVM student;
- he moves only with `CAMPUS_CANDIDATE_MOVE_ENABLED=true` in the shell that runs `--apply`. Without it he is held `candidate_move_off`. A dry run without it still lists his unmapped values.

A line without `candidate_student_type`, or with `"rvm"`, is an RVM line as before.

### The student's own résumé (#3125 item 4)

A **version 2** bundle (Campus's export run with `--with-resumes`) carries each student's own résumé as `resumes/<source_id>.enc`. The reader checks every file before anything is written (path, manifest hashes, decryption, size); one bad file refuses the whole bundle. A version 1 bundle still imports as before, with no résumés.

With `STUDENT_RESUME_IMPORT_ENABLED=true` in the shell that runs `--apply`, and migration `0204` applied, after the profile step the import:

- registers each moved student's file as **his own résumé import**: it uploads the file to `RESUME_UPLOADS_BUCKET` at `resume-uploads/<worker>/<uuid>.<ext>`, the same place his own upload goes, and creates the `worker_resume_import` row (`uploaded`) plus a `student_resume_imports` row, with the `profile.resume_imported` event, after re-reading his consent;
- does this **once per student**, and only when he has no résumé import of his own (his own is kept);
- loads the full server config for the upload (storage keys, bucket, `RESUME_UPLOAD_MAX_BYTES`), so run it where the company import runs. With the switch on and no bucket, `--apply` is refused before anything is read.

The API's résumé-import sweep then queues the parse on its next tick, and BadaBhai's existing résumé pipeline runs on the file: parse, identity summary, option map, and suggestions in his profiling chat. A student who withdrew is never parsed.

The report and the batch's `counts.resumes` list each outcome:

| Outcome | Meaning |
| --- | --- |
| `resume_imported` | registered now (a dry run: would be) |
| `resume_already_imported` | his Campus résumé was imported by an earlier run |
| `resume_own_kept` | he already has a résumé import of his own on BadaBhai; it is kept |
| `resume_skipped` | not a PDF, DOCX, JPEG or PNG, or over BadaBhai's size limit |
| `resume_missing` | his line carries no résumé file |
| `resume_failed` | the upload or the write failed, his consent was withdrawn, or 0204 is missing; the next run tries again |
| `resume_switch_off` | `STUDENT_RESUME_IMPORT_ENABLED` is not on in this shell |

## 3. Nightly sync and weekly full run

- **Nightly:** Campus runs its export with `--since <previous manifest's next_since>`, and BadaBhai imports it with `--since`:

  ```bash
  … --bundle /secure/campus-since-2026-11-19 --since --apply --batch "nightly 2026-11-19"
  ```

  The tool refuses a `since` bundle without `--since`, and `--since` without a `since` bundle.

- **Weekly:** a full run, without `--since`, catches what a since export cannot: deleted rows, and students who left the RVM set.
- Re-running a bundle is safe. An unchanged record is `unchanged`.
- A changed record rewrites only the fields the import itself filled and the student has not edited since.
- A student who withdrew his consent is held (`awaiting_consent`): nothing more moves. What already moved is his BadaBhai data, which he edits like any other.

## 4. Rollback

```bash
STUDENT_MOVE_ENABLED=true node apps/api/dist/workers/import-campus-students.cli.js --rollback <batch id>
```

- A run since #3125 created no worker, so it removes nobody; linked and updated students' changes are listed, not reverted.
- A run from before #3125: removes every worker that run created who has **never signed in** (his profile, consent, markers and visibility go with him); a worker who signed in since is kept and listed.
- Running it again does nothing.

## What is held, and why

| Reason                                 | Meaning                                                                           | What to do                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `phone_missing`, `phone_not_mobile`    | no usable mobile                                                                  | the placement team adds one on Campus                               |
| `phone_shared`, `phone_company_number` | the phone is someone else's too                                                   | the placement team resolves it; one phone is one person             |
| `under_18`                             | Campus's date of birth says under 18                                              | not moved                                                           |
| `no_jobs_access`                       | a current student whose Student API jobs access is closed (full fee not paid)     | not moved                                                           |
| `fee_status_unknown`                   | a current student whose row carries no jobs access (a legacy-sourced row)         | moves once Campus sends his jobs access for every current student   |
| `course_completion_unknown` (retired)  | until 4 Dec 2026, every alumnus; an old report may still count it                 | no longer used: an alumnus counts as completed the course and moves |
| `rvm_status_unknown`                   | Campus sent no current/alumnus status                                             | not moved                                                           |
| `student_type_conflict`                | marked external (#3127), yet the line carries an RVM record                       | Campus resolves which he is                                         |
| `candidate_move_off`                   | an outside candidate (#3127), and `CAMPUS_CANDIDATE_MOVE_ENABLED` is not on       | moves once the switch is on and he has agreed                       |
| `awaiting_sign_up`                     | he qualifies, but no BadaBhai account is on his phone yet                         | he signs in on BadaBhai and agrees; the next run links him          |
| `student_ref_missing`                  | he consented on Campus (#3204 B2), the line has no `student_ref`, and `CAMPUS_CREATE_WITHOUT_REF_ENABLED` is off | Campus sends his ref, or the switch is turned on (once the marker is live); the next run creates him |
| `student_ref_invalid`                  | he consented on Campus (#3204 B2), but the `student_ref` sent is not a valid ref  | Campus sends a valid ref (or none, with the switch on); the next run creates him |
| `awaiting_consent`                     | his BadaBhai account has not agreed to the move (to his path's text), or withdrew | he agrees in the app; the next run links him                        |
| `phone_changed`                        | his phone changed on Campus since he was moved                                    | a login never moves without the person; resolve by hand             |

A `failed` row with `consent_withdrawn` means he withdrew between the run's read and his write: nothing was written. Other failure codes from the Campus consent path: `student_ref_linked_elsewhere` (the ref is another worker's), `student_ref_invalid` (a malformed ref on a student who would be linked), `worker_unavailable` (suspended or being deleted), and `campus_withdrawal_failed` (a marked withdrawal could not be recorded: nothing of that line was applied; the run goes on).

A line Campus's schema refuses (including a `jobs_access` that is not true, false or null) is reported with its line number and Campus id, and is never imported.
