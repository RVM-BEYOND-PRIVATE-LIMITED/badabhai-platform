# Campus link v1 — API reference (BadaBhai side)

BadaBhai Campus (RVM-BEYOND-PRIVATE-LIMITED/RVMBeyond_jobportal) calls these routes to list jobs
marked for RVM students, record the placement team's review, post for a company, pass a student's
application to BadaBhai and keep its status in step. Issue #2752; the Campus side is
RVMBeyond_jobportal#155 and #154.

- **Source of truth:** `apps/api/src/campus-link/campus-link.contract.ts` (zod). Every example in
  `campus-link.examples.ts` is parsed against its schema in CI.
- **Mock:** `pnpm --filter @badabhai/api build && pnpm --filter @badabhai/api campus:mock -- --port=4100 --token=<test token>`.
  Same paths, headers, schemas and errors; examples plus in-memory state; no database.
- **Status:** every route below is live behind the flag except `PUT job-postings/:id/review`, which
  #2746 builds. Companies can make new drive requests only where
  `CAMPUS_DRIVE_REQUESTS_ROLLOUT` is `pilot` (for them) or `on`; the two drive-request routes
  answer for every existing request whatever the switch says.

## Rules for every call

| Rule                            | Detail                                                                                                                                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base path                       | `/internal/campus/v1`                                                                                                                                                                                    |
| Token                           | `X-Service-Token: <token>`. BadaBhai stores only its sha256 and accepts two tokens while one is rotated. Never `Authorization: Bearer`.                                                                  |
| Address                         | The caller's address must be on BadaBhai's allow-list. Campus calls BadaBhai over the internet (separate hosts), so this is the Campus server's **public** egress address.                               |
| Writes                          | Every `POST`, `PUT` and `DELETE` carries `Idempotency-Key`: 8–200 characters of `A-Z a-z 0-9 . _ : -`. Missing or malformed → 400 `IDEMPOTENCY_KEY_REQUIRED`.                                            |
| Lasting idempotency             | Redis remembers a key for minutes, except on the two PUTs in the next row. The guards that last are `external_ref` on applications and `grant_ref` on grants: the same ref again answers its row.        |
| Review and targeting writes     | `PUT job-postings/:id/review` and `PUT targeting-options` check the key but do not store it. Retrying the SAME body (same `decided_at` / `as_of`) is safe: it answers what is held and changes nothing.  |
| Decision time                   | `decided_at` / `as_of` are Campus's clock; the newest wins (older or same-time-different: 409 `DECISION_SUPERSEDED`). A review gone pending refuses one 10+ min older: 409 `POSTING_CHANGED`.            |
| Clock skew                      | From 2026-01-01, offset within ±14:00, at most 60 s ahead of BadaBhai's clock, else 400 `VALIDATION_FAILED`. Keep the Campus server NTP-synced: the review's floor tolerates 10 min behind.              |
| Body size                       | 100 kB of JSON at most (Express's default). The largest valid `PUT targeting-options` body is about 90 kB; anything larger is refused before validation.                                                 |
| Call id                         | Every authenticated answer carries `X-Campus-Call-Id`, the id of BadaBhai's audit row for that call. Log it to correlate.                                                                                |
| Flag                            | With `CAMPUS_LINK_ENABLED` off every route answers a neutral 404.                                                                                                                                        |
| Direction                       | Campus calls BadaBhai for everything here, status included (the `GET applications` feed). BadaBhai pushes nothing on these routes.                                                                       |
| Requests strict, responses open | An unknown key in a request is a 400. A response may gain fields without a version bump; ignore keys you do not know. Removing or retyping a field is a v2.                                              |
| Phones                          | 10 digits starting 6–9. BadaBhai normalises to +91 E.164 before hashing, so one person stays one row.                                                                                                    |
| Student reference               | The hand-off token's `sub`: the Student API account uuid, text up to 128 characters.                                                                                                                     |
| Branches and courses            | `branch_ids` are RVM location ids (Campus's `allowed_location_ids`). Courses travel as `{id, name}`: Scheduler course ids, names for display and for matching until the Student API returns a course id. |

## Errors

Every error uses the api's envelope: `{ statusCode, error: { code, message? }, requestId, path, timestamp }`.

| Status | `error.code`                 | When                                                                                  | Retry?             |
| ------ | ---------------------------- | ------------------------------------------------------------------------------------- | ------------------ |
| 400    | `VALIDATION_FAILED`          | Body or query fails the schema (including an unknown key)                             | No                 |
| 400    | `IDEMPOTENCY_KEY_REQUIRED`   | A write without a valid key                                                           | No                 |
| 401    | `UNAUTHENTICATED`            | Missing or wrong token, or none configured                                            | No                 |
| 403    | `ADDRESS_NOT_ALLOWED`        | Caller address is not on the allow-list                                               | No                 |
| 404    | none                         | Flag off, unknown route, or an id that does not exist                                 | No                 |
| 409    | `EXTERNAL_REF_CONFLICT`      | The same `external_ref` (or `grant_ref`) with a different posting, company or student | No                 |
| 409    | `POSTING_NOT_OPEN`           | Posting closed, paused or hidden, including one that closed at the same moment        | No                 |
| 409    | `POSTING_NOT_APPROVED`       | Posting's RVM review is pending or rejected                                           | No                 |
| 409    | `AUDIENCE_EXCLUDES_RVM`      | Posting is for BadaBhai workers only                                                  | No                 |
| 409    | `STUDENT_NOT_AVAILABLE`      | RVM refuses the student (no consent, not linked, any reason); no row is created       | No                 |
| 409    | `POSTING_CHANGED`            | Changed (or its review reset) since the reviewer saw it; re-fetch, re-review          | No, not same body  |
| 409    | `DECISION_SUPERSEDED`        | A newer decision or list is held, or a differing one at the same time                 | No                 |
| 409    | `COMPANY_NOT_CAMPUS_CREATED` | `POST job-postings` for a phone that is a BadaBhai company Campus did not create      | No                 |
| 409    | `REQUEST_IN_PROGRESS`        | The same `POST job-postings` key while the first request still runs                   | Yes, after a pause |
| 409    | `DECISION_NOT_ALLOWED`       | The drive request's `status` (in the body) allows no such decision                    | No                 |
| 409    | `COMPANY_WITHDRAWN`          | The request's company is no longer verified, or is suspended or archived              | Once reinstated    |
| 409    | `WAIVER_END_DATE_DIFFERS`    | `PUT waivers`: the waiver in force has another end date (or none); clear, then set   | No, not same body  |
| 429    | `RATE_LIMITED`               | Over the per-minute cap                                                               | Yes, after a pause |
| 503    | `RVM_UNAVAILABLE`            | RVM's Student API did not answer; nothing was created                                 | Yes, same key      |

## Routes

| Method and path                     | Purpose                                                 | Lands with |
| ----------------------------------- | ------------------------------------------------------- | ---------- |
| `GET ping`                          | Proves flag, address and token                          | **live**   |
| `GET job-postings`                  | Postings whose audience includes RVM students           | **live**   |
| `PUT job-postings/:id/review`       | Placement team approves or rejects                      | **live**   |
| `PUT targeting-options`             | Branches and courses a company may target               | **live**   |
| `POST job-postings`                 | Placement team posts for a company                      | **live**   |
| `GET companies?phone=`              | Find a company by exact phone                           | **live**   |
| `GET companies/:company_id/logo`    | A short-lived link to a company's logo (#3115)          | **new**    |
| `POST applications`                 | A student applies                                       | **live**   |
| `GET applications`                  | Status feed Campus polls                                | **live**   |
| `DELETE applications/:external_ref` | Student withdraws                                       | **live**   |
| `PUT search-grants/:grant_ref`      | Named-company search grant, after the student's own yes | **live**   |
| `DELETE search-grants/:grant_ref`   | Revoke a grant                                          | **live**   |
| `DELETE students/:student_ref`      | Unlink a student (consent withdrawn or deleted)         | **live**   |
| `GET drive-requests`                | Companies' campus-drive requests, with contacts         | **live**   |
| `POST drive-requests/:id/decision`  | Schedule, decline or complete a drive request           | **live**   |
| `PUT applications-check`            | Campus reports its nightly applications check           | #2890      |
| `PUT waivers`                       | Set or clear the waiver of one company or one job       | #2750      |
| `GET waivers`                       | The waivers in force, with the opens each paid for      | #2750      |
| `GET trades/catalogue`              | The trade picker for the Campus profile form (#3204)    | **new**    |
| `GET trades/:role_kind`             | One trade's levels and skills for the Campus form       | **new**    |
| `GET match-skills`                  | Related-skill pairs, posting scope and labels (#3301)   | **new**    |
| `GET job-postings/:id/group-1-students` | Group 1 students for one job, `student_ref`s only | **new**    |

The two waiver routes (#2750 item 5) answer a neutral 404 until BadaBhai's credit rules are
switched on (`CREDIT_RULES_ROLLOUT` pilot or on); see `PUT waivers` below. `PUT applications-check`
(#2890) answers a neutral 404 until BadaBhai's daily flow check is switched on (`FLOW_CHECK_ENABLED`).

### GET ping

`200 { "ok": true, "call_id": "<uuid>" }`. Use it to prove a new token or address before anything else.

### GET job-postings

Query: `review_state` (`pending`|`approved`|`rejected`), `branch_id`, `course_id`, `changed_since`
(ISO 8601 with offset), `cursor`, `limit` (1–200, default 100). With `changed_since`, postings that
closed since are included with `status: "closed"`, so Campus learns about a close.

**Building `changed_since`.** Take it from the `changed_at` of the last feed page you read, minus a
margin (a minute is plenty). Never from a review PUT's `reviewed_at` (that is your own `decided_at`,
Campus's clock) and never from Campus's own clock.

**Apply every posting you read, upserting by `id`**, including one whose `id` and `changed_at` you
have seen before: the same pair can carry a newer state. `changed_at` is the later of the posting's
and its review's change times, and they come from two clocks: the posting's is stamped by the api
host's clock, the review's by the database's (`clock_timestamp()`). So a change made just after a
review can leave `changed_at` where it was, and a change can commit after a later stamp is already
visible. Both clocks are NTP-synced, far inside the two-minute overlap BadaBhai adds to your margin,
so re-reading that window and upserting by `id` always reaches the newest state. A card you have
not refreshed yet can never take an application it should refuse: `POST applications` checks the
posting's status and approval live.

**Added 3 Dec 2026 (#3113 / #3115, additive: ignore them until you show them).**
- `interview`: `{ mode, address, at }`, set by a BadaBhai admin (ADR-0071). `mode` is `walk_in`,
  `campus_drive` (the campus drive) or `remote`; `address` only with `walk_in` / `campus_drive`;
  `at` is ISO 8601. Every part may be null. Not in `content_hash`: no company edit can move it.
- `company.logo_updated_at`: when the company's logo last changed, or null with no logo. The logo is
  not in the feed: call `GET companies/:company_id/logo` when you show it, and use this time as the
  cache key. A logo change also moves the posting's `changed_at`.

```json
{
  "postings": [
    {
      "id": "b2c4e6f8-1a3b-4c5d-8e7f-90a1b2c3d4e5",
      "company": { "id": "7d3f2a10-5b8e-4c1d-9a6f-0e2b4c6d8f10", "name": "Sharma Precision Works" },
      "title": "CNC Operator",
      "description": "Run a 3-axis CNC lathe on day shift. Fanuc control preferred.",
      "location": {
        "label": "Sector 24 industrial area",
        "city": "Faridabad",
        "state": "Haryana",
        "area": null
      },
      "pay": { "min": 16000, "max": 22000, "type": "in_hand" },
      "vacancy_band": "2-5",
      "shift": "day",
      "experience_years": { "min": 0, "max": 2 },
      "requirements": ["ITI or diploma"],
      "benefits": ["PF", "ESI"],
      "status": "open",
      "audience": "both",
      "branch_ids": [1],
      "courses": [{ "id": "cnc-programming", "name": "CNC Programming" }],
      "review_state": "approved",
      "changed_at": "2026-11-13T09:30:00.000+05:30",
      "content_hash": "dae961f775f42c5205c320f1bc9eed1046f92b7856b4f97b1e3a1eed94300fc9"
    }
  ],
  "next_cursor": null
}
```

**A company's jobs can be hidden (#3285, owner ruling of 17 Dec 2026).** When BadaBhai's company
approval gate is on (`COMPANY_APPROVAL_GATE_ENABLED`, off until the owner turns it on) and an admin
**rejects or suspends** a company, its open jobs are hidden from students: a full read (no
`changed_since`) leaves them out, and a `changed_since` read lists them with `status: "closed"`,
so close your copy exactly as for any close. The posting itself is not changed. When the admin
approves the company again, the jobs come back as `status: "open"` on your next `changed_since`
read. A company's approval change moves its postings' `changed_at` (the company record's change
time joins the posting's and its review's), so your usual `changed_since` window picks it up. Only
a rejected or suspended company is hidden: a company still waiting for approval is not.

Empty `branch_ids` or `courses` means every branch or course. `status: "open"` takes applications
only once `review_state` is `approved`. `content_hash` identifies the content shown above (every
field a student sees): keep it with what the reviewer is shown and send it back on the review. It
is opaque; BadaBhai computes it, and it changes whenever that content changes.

### PUT job-postings/:id/review

```json
{
  "state": "approved",
  "reviewer_ref": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "branch_ids": [1],
  "content_hash": "dae961f775f42c5205c320f1bc9eed1046f92b7856b4f97b1e3a1eed94300fc9",
  "decided_at": "2026-11-13T10:00:00.000+05:30"
}
```

Two fields are **required** besides `state` and `reviewer_ref`:

- `content_hash`: the posting's `content_hash` from the `GET job-postings` read the reviewer
  decided on. BadaBhai compares it with the posting's hash under a row lock; if the posting changed
  since, the answer is `409 POSTING_CHANGED` and nothing is stored (no decision, no event). Fetch
  the posting again, show the reviewer the new content, and send the decision with the new hash.
- `decided_at`: when the reviewer decided, by Campus's clock (ISO 8601 with an offset within
  ±14:00, from 2026-01-01T00:00:00Z on). BadaBhai stores it as the review time and answers it back as
  `reviewed_at`. The posting keeps the NEWEST decision: a decision older than the one held, or one
  at the same instant that differs from it (state, reviewer, reason, narrowing or hash), is
  `409 DECISION_SUPERSEDED` and stores nothing. So a late retry can never undo a newer decision.
  Earlier than 2026-01-01, or more than 60 seconds ahead of BadaBhai's clock, is
  `400 VALIDATION_FAILED`.

Optional `course_ids` and `reason` (≤ 500 characters). The company sees `reason` as written, so
write it for them. BadaBhai drops control characters (newlines are kept), invisible format
characters (bidi overrides, zero-width spaces; ZWNJ and ZWJ are kept, Indic spellings need them),
line and paragraph separators, private-use, unassigned and lone-surrogate code points from it
before storing; a reason of nothing else counts as no reason. A narrowed `branch_ids` or
`course_ids` replaces the posting's own for RVM students; when sent it must be non-empty (an empty
list would mean every branch) and within the posting's own targeting: each id must be in the
posting's own list, or, when that list is empty (every branch or course), an active targeting
option (`PUT targeting-options`). Otherwise 400 `VALIDATION_FAILED`, naming the ids. A rejection
may carry a narrowing too; it is checked and stored the same way, and has no effect while the
posting is rejected.

Answers `200 { "posting_id", "review_state", "reviewed_at" }`, `reviewed_at` being the decision's
`decided_at`. A newer decision replaces the earlier one. The same body again (same `decided_at`, same
decision) changes nothing and answers the decision held, so retrying the SAME body is safe; the
`Idempotency-Key` is validated, not stored. A new decision needs a new `decided_at`. A replay
answers the held decision only while it still holds: when the posting's content has changed since
(even by a BadaBhai edit that did not reset the review), the replay is `409 POSTING_CHANGED`, as
any stale body is.

The checks, in order:

| Answer                      | When                                                                                                                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400 `VALIDATION_FAILED`     | The body fails the schema, or `decided_at` is before 2026-01-01, has an offset past ±14:00, or is more than 60 s ahead of BadaBhai's clock                                             |
| 404 (no code)               | The id is not a posting, or the posting is a draft, is hidden by BadaBhai, has no owning company, or the company is not in the RVM-audience rollout; `CAMPUS_LINK_ENABLED` off as well |
| 409 `AUDIENCE_EXCLUDES_RVM` | The posting is for BadaBhai workers only                                                                                                                                               |
| 409 `POSTING_NOT_OPEN`      | The posting is closed. Closing is final, so a decision could never reach a student. A paused or suspended posting can be reviewed: it opens again with the same content                |
| 200 (replay)                | The posting holds this exact decision at this `decided_at`, and its content is unchanged                                                                                               |
| 409 `DECISION_SUPERSEDED`   | A later decision is held, or a different one at the same `decided_at`: the newer decision stands, do not re-review                                                                     |
| 409 `POSTING_CHANGED`       | `content_hash` is not the posting's hash now (a replay included), or the review went back to pending more than 10 minutes after `decided_at`                                           |
| 400 `VALIDATION_FAILED`     | A narrowed id is outside the posting's own targeting                                                                                                                                   |

Time is checked before content. A decision older than the one held is obsolete whatever the content
did, so it is `DECISION_SUPERSEDED` (do not re-review it: a newer decision exists). A decision on a
posting whose review went back to pending after it, or on changed content, is `POSTING_CHANGED`
(re-fetch and re-review). A decision is stored only when every check passes, and the write itself
re-checks them, so no answer can let another's stale case through.

Any later edit by the company to a field RVM students see (company name, title, description,
requirements, benefits, pay, location, shift, experience, vacancy, audience or targeting) returns
the posting to `pending`. A decision counts only for the content it saw: BadaBhai stores its hash
with it and compares it on every read, so a posting edited after approval reads `pending` even
before anything resets it. A posting back at `pending` refuses a decision made more than 10 minutes
before it went back, with `POSTING_CHANGED`: the posting needs a fresh review, and a decision lost
in the network cannot land after the company edited the posting away and back (A→B→A). The 10
minutes cover Campus's clock running behind BadaBhai's plus delivery delay; a clock further behind
would keep answering `POSTING_CHANGED` to fresh reviews, so keep the Campus server NTP-synced. A
first decision on a posting with no review row always applies. The review never changes which
BadaBhai workers see the posting.

### PUT targeting-options

The whole current list of branches and courses a company may target. Send every option Campus
offers, each time; the position in the list is the order companies see.

```json
{
  "as_of": "2026-11-13T08:00:00.000+05:30",
  "branches": [
    { "id": 1, "name": "Faridabad" },
    { "id": 2, "name": "Pune" },
    { "id": 3, "name": "Ahmedabad" },
    { "id": 4, "name": "Lucknow" }
  ],
  "courses": [
    { "id": "cnc-programming", "name": "CNC Programming" },
    { "id": "cad-design", "name": "CAD Design" }
  ]
}
```

`as_of` is **required**: when Campus read this list, by its clock (from 2026-01-01 on, with an
offset within ±14:00). A list is
applied only when its `as_of` is newer than the last list applied. An older or same-instant list
that differs from what is held is `409 DECISION_SUPERSEDED` and changes nothing, so a late retry
never puts back an option Campus has since removed; one that equals what is held answers `200` with
nothing written (retrying the SAME body is safe; the key is validated, not stored). Earlier than
2026-01-01, or more than 60 seconds ahead of BadaBhai's clock, is `400 VALIDATION_FAILED`.

Both lists are required and must be NON-EMPTY: at least one branch and one course (to retire an
option, leave it out of a list that still names another). At most 50 branches and 100 courses (what
one posting may target), each id at most once per list. Branch `id` is the RVM location id (1 to
9,999,999,999). Course `id` is a Scheduler course id, 1 to 64 characters after trimming; a plain
space inside it is allowed, but no other separator and no control, format, private-use, unassigned
or lone-surrogate character; no other charset is imposed. `name` is 1 to 150 characters after
trimming, with no control, format (ZWNJ and ZWJ excepted), line or paragraph separator,
private-use, unassigned or lone-surrogate character. These bounds keep the largest valid body near
90 kB, under the 100 kB JSON limit. An option BadaBhai holds that is not in the list is marked
inactive, never deleted: postings that already target it keep it, and new targeting cannot pick
it. An option that returns is active again.

Answers `200` with what changed, per kind:

```json
{
  "branches": { "listed": 4, "added": 0, "updated": 1, "deactivated": 0 },
  "courses": { "listed": 2, "added": 1, "updated": 0, "deactivated": 1 }
}
```

`updated` counts a changed name or position, or an option that came back. No `job_audience` rollout
gate: the options are global, and companies see them only where their own rollout is on.

### POST job-postings

**#3285:** a post from Campus is accepted whatever the company's approval on BadaBhai, and waits for
the admin as it always has. `review_state` in the answer is the posting's real review state, read
exactly as the feed reads it (#3285 step 2), so a new posting answers `pending`. The job portal
accepts `pending | approved | rejected` since its release of 18 Dec 2026.

```json
{
  "company": { "phone": "9000000001", "name": "Sharma Precision Works" },
  "title": "CNC Operator",
  "description": "Run a 3-axis CNC lathe on day shift.",
  "city": "Faridabad",
  "state": "Haryana",
  "openings": 3,
  "pay": { "min": 16000, "max": 22000, "type": "in_hand" },
  "branch_ids": [1],
  "course_ids": ["cnc-programming"],
  "staff_ref": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"
}
```

Campus posts only for a company **it created** (owner decision, 14 Nov 2026, on the security
review). A phone BadaBhai does not know creates a **pending** company (its owner activates it by
signing in with a code; the `staff_ref` is in BadaBhai's audit log), and later postings for the
same phone reuse it. A phone that is a BadaBhai company Campus did not create answers 409
`COMPANY_NOT_CAMPUS_CREATED` (as does a Campus company that is suspended or archived, or that has
joined another employer's organisation): that company posts for RVM students from its own BadaBhai account, so
a Campus token can never publish in another employer's name. The posting is open, and waits for
the BadaBhai admin's decision before it reaches RVM students (#3117); `staff_ref` is recorded as who
made it, never as an approval.
Answers `201 { "posting_id", "company_id", "company_created", "review_state" }`, `review_state`
being `pending` for a new posting.
`openings` is stored as the matching `vacancy_band`. `city` and `state` are stored as sent (trimmed)
and come back in the feed's `location`. `state` is optional: a posting sent without one reads
`null`. So does every posting made before #3276 shipped (until then `state` was accepted but not
stored), and every job moved by the Campus import, which does not carry `state` over. State and
city move together: an edit on BadaBhai that changes or clears the job's city clears its state, so
the feed never pairs a new city with the old city's state. Workers see both, so both refuse contact details, a company name or a link with a 400
`VALIDATION_FAILED` naming the field. A posting has no lasting ref, so the
`Idempotency-Key` is held for minutes: a retry inside that window answers the first result (or
`REQUEST_IN_PROGRESS` while it still runs), never a second posting.

The texts companies and students read follow the targeting labels' rule. `company.name`, `title`,
`city`, `state` and `location_label` hold no control, format (ZWNJ and ZWJ excepted), surrogate,
private-use, unassigned, line or paragraph separator character. `description` may hold several
lines: a CR LF or a lone CR is stored as a newline and a tab as a space, and any other of those
characters is a 400 `VALIDATION_FAILED`. BadaBhai never removes one silently.

### GET companies/:company_id/logo

`200 { "logo_url", "expires_in", "logo_updated_at" }`: a signed link to the company's logo (PNG,
JPEG or WebP, at most 1 MB) that expires after `expires_in` seconds (one hour), or all three null
when the company has no logo or logos are not switched on. The image lives once, in BadaBhai's
private bucket: fetch a fresh link each time you show it, and never store the link (it expires).
`404` for a company with no posting for RVM students, so the route cannot list every company's logo.

### GET companies?phone=

`200 { "company": { "id", "name", "status": "active" | "pending" } }` for a company Campus created,
or `{ "company": null }` for any other phone, a BadaBhai company Campus did not create included,
so the route never tells whether a phone is a BadaBhai company.

### POST applications

```json
{
  "external_ref": "campus-app-000123",
  "posting_id": "b2c4e6f8-1a3b-4c5d-8e7f-90a1b2c3d4e5",
  "student_ref": "3c9e7b21-4f6a-4d8e-b1c2-a3d4e5f60718",
  "applied_at": "2026-11-13T11:15:00.000+05:30",
  "student_email": "student@example.com"
}
```

**`student_email` (#3227, ADR-0073, optional, additive):** the student's email, so a company on BadaBhai can send him an online interview (Google Meet) invite. RVM's Student API returns no email. BadaBhai stores it encrypted, only while online interviews are switched on, uses it for nothing else, and never echoes it. Leave it out when you don't have one.

Send the Campus application id as both `external_ref` and `Idempotency-Key`. Only the reference
travels: BadaBhai reads the student's agreed fields from RVM's Student API itself, under the
student's consent, so no name, phone, course or résumé link is sent here. BadaBhai sets the RVM tag
and the came-from itself. `applied_at` is kept as information only; BadaBhai orders and dates
applications by its own clock. One before 2026-01-01T00:00:00Z is a 400 `VALIDATION_FAILED`.

BadaBhai takes it only for a posting that is open and not hidden (`POSTING_NOT_OPEN`, also for one
that closes at the same moment, and since #3285 for a job whose company is rejected or suspended
while the company approval gate is on; the student's earlier applications stay), whose audience includes RVM students (`AUDIENCE_EXCLUDES_RVM`),
and whose review is approved for the content it has now (`POSTING_NOT_APPROVED`). Branch and
course targeting is Campus's to enforce: the Student API returns the student's branch only by
name. A second Campus ref for the same student and posting is `EXTERNAL_REF_CONFLICT`. The company
sees him in its applicant list labelled as an RVM student. Answers `201` with the application, or
`200` with the same application on a replay:

```json
{
  "application_id": "c0d1e2f3-a4b5-4c6d-9e8f-a0b1c2d3e4f5",
  "external_ref": "campus-app-000123",
  "posting_id": "b2c4e6f8-1a3b-4c5d-8e7f-90a1b2c3d4e5",
  "student_ref": "3c9e7b21-4f6a-4d8e-b1c2-a3d4e5f60718",
  "stage": "new",
  "changed_at": "2026-11-13T11:15:01.000+05:30"
}
```

### GET applications (status feed)

Query: `changed_since`, `cursor`, `limit`. Answers `{ "applications": [ …as above… ], "next_cursor" }`,
in `changed_at` order. `changed_since` reaches back two minutes further than asked, so a change
committed late is never skipped. Apply every item, upserting by `application_id`: as on
`GET job-postings`, a repeated `application_id` and `changed_at` can carry a newer state, because
`changed_at` is the later of the Campus record's and the company's stage change times, stamped by
different clocks. A `changed_since` before 2026-01-01T00:00:00Z reads from that time: nothing the
link records is older.
`stage` is one of `new`, `shortlist`, `selected`, `hired`, `passed`, `withdrawn`. `new`, `shortlist`
and `passed` exist today; `selected` and `hired` arrive with #2747. Campus maps `passed` to its own
`rejected`.

### DELETE applications/:external_ref

Withdraws: the company no longer sees him, and the feed says `withdrawn`. Idempotent; an unknown
ref is a 404. Answers the application with `stage: "withdrawn"`.

### PUT search-grants/:grant_ref

```json
{
  "company_id": "7d3f2a10-5b8e-4c1d-9a6f-0e2b4c6d8f10",
  "student_ref": "3c9e7b21-4f6a-4d8e-b1c2-a3d4e5f60718",
  "consent_ref": "consent-req-000456"
}
```

BadaBhai reads the student's own yes from RVM by `consent_ref` (RVM's consent-request `request_id`,
`GET /internal/campus/consent-requests/{id}`) before storing the grant. The reply must carry
`company.ref` equal to `company_id` (asked of RVM on Scheduler_Backend#162, 14 Nov 2026) and this
student's entry with `state: "yes"`. A mismatch, a missing company, or a student who said no gets
`STUDENT_NOT_AVAILABLE` and no row, and no BadaBhai worker row is created for him: one consent cannot
be replayed for another company. An unknown or barred `company_id` is a neutral 404. RVM down →
`RVM_UNAVAILABLE`, retryable. Answers
`{ "grant_ref", "company_id", "student_ref", "state": "active", "changed_at" }`; the same
`grant_ref` again answers the same grant, for good, and the same ref for another company or student
is `EXTERNAL_REF_CONFLICT`, as is a second live grant for one company and student.
`DELETE search-grants/:grant_ref` answers the same with `state: "revoked"` (idempotent; an unknown
ref is a 404). While a grant is live, the student appears in that company's candidate search only,
on the one skill his course maps to, and that company may open him (it pays as for an applicant,
#2750).

### PUT waivers

The placement team's switch (#2750 item 5; Campus #154 item 9, screens #159 items 5 and 6). Under
BadaBhai's credit rules an RVM student who applied costs a company one credit to open. A waiver on a
**company** makes every RVM student who applied to any of its jobs free to open; a waiver on a
**job** makes the RVM students who applied to that job free. Everyone else still pays, and a student
the company found only by search (a named-company grant) is not covered.

```json
{
  "scope": "company",
  "company_id": "7d3f2a10-5b8e-4c1d-9a6f-0e2b4c6d8f10",
  "active": true,
  "staff_ref": "7d0f6c1e-2b4a-4c8e-9f10-3a5b6c7d8e9f",
  "staff_label": "Placement desk, Pune",
  "reason": "Campus drive partner for the November batch"
}
```

- `scope` is `company` or `job`. A job waiver also sends `posting_id` (a BadaBhai posting of that
  company); a company waiver must not.
- `active: true` sets the waiver, `active: false` clears it. **Idempotent by state:** setting an
  active waiver again, or clearing one that is not set, stores nothing and answers
  `"changed": false` with the waiver as it stands. To change the reason, clear and set again.
- `staff_ref` is the staff member's uuid; `staff_label` is their name (up to 120 characters), stored
  **encrypted** and shown only on these routes and BadaBhai's admin console. `reason` is the staff
  member's own words (up to 500 characters). The same holds for a clear: who cleared it and why.
- An unknown or barred `company_id`, or a `posting_id` that is not that company's, is a neutral 404.
- `Idempotency-Key` is required, as on every write.
- **`ends_on`** (optional, #2778; only with `active: true`): the LAST DAY the new waiver applies,
  `YYYY-MM-DD` in India time, today or later. From the next day the waiver frees nobody: the company
  is charged the normal contact cost again, the waiver drops out of `GET waivers` and answers
  `"ended": true`. Nothing is deleted. Leave it out for a waiver that runs until cleared. Accepted
  only once BadaBhai switches end dates on (`RVM_WAIVER_END_DATES_ENABLED`); until then a body with
  `ends_on` is a 400 `VALIDATION_FAILED`. To change an end date, clear and set again: a set whose
  `ends_on` differs from the waiver in force (including one present where the other is absent) is
  a 409 `WAIVER_END_DATE_DIFFERS` and stores nothing. Setting a scope whose waiver has ENDED clears
  that one (by the same staff member, reason "Ended on …; replaced by a new waiver") and sets the
  new one.

Answers the scope's state after the call:

```json
{
  "active": true,
  "changed": true,
  "waiver": {
    "waiver_id": "0b6e2a4c-8d1f-4e3a-9b5c-7d2e1f0a3b4c",
    "scope": "company",
    "company_id": "7d3f2a10-5b8e-4c1d-9a6f-0e2b4c6d8f10",
    "posting_id": null,
    "active": true,
    "source": "campus",
    "set_by_ref": "7d0f6c1e-2b4a-4c8e-9f10-3a5b6c7d8e9f",
    "set_by_label": "Placement desk, Pune",
    "reason": "Campus drive partner for the November batch",
    "set_at": "2026-11-17T06:30:00.000Z",
    "cleared_at": null,
    "cleared_by_ref": null,
    "cleared_by_label": null,
    "clear_reason": null,
    "waived_opens": 0,
    "ends_on": "2026-12-15",
    "ended": false
  }
}
```

`waiver` is the active waiver after a set, the one just cleared after a clear, the newest one of the
scope when nothing changed and none is active, or `null` when the scope never had one. `source` is
`admin` for a waiver a BadaBhai super admin set from the admin console (`/admin/waivers`); either
side may clear either. `waived_opens` counts the contacts the waiver made free so far. `ends_on` is
the waiver's last day (`null`: it runs until cleared) and `ended` says that day has passed (#2778).

A waived open moves no credit: BadaBhai writes a zero-credit `waived` line on the company's ledger
and records which waiver paid for it. If a waiver is cleared (or reaches the end of its last day) while an
open is in flight, the open is refused and the company retries at the normal price.

### GET waivers

`?company_id=&cursor=&limit=` (limit 1 to 200, default 100). The waivers **in force** (active, and not past
their `ends_on`), newest first, each in the shape above; `company_id` narrows to one company (an unknown one is an
empty page). Answers `{ "waivers": [ ... ], "next_cursor": null }`. Campus keeps its own history in
`credit_waiver_log`; cleared waivers are read on BadaBhai's admin console.

### DELETE students/:student_ref

Unlinks: no new opens, copied fields erased, the BadaBhai row deleted when he has no BadaBhai
account of his own. Answers `{ "student_ref", "state": "unlinked" }`.

Call it when the student withdraws his RVM consent or asks RVM to delete him: an EXPLICIT signal
only (agreed with Campus, 12 Dec 2026). A 404 from RVM's Student API on Campus's nightly re-check
is not one (it can mean an account that is only inactive): BadaBhai re-reads his consent before
every open itself, and on RVM's refusal ends the link and erases the copied facts, never deleting
the row and never ending his Campus profile-form consent. Idempotent: a
reference BadaBhai never linked, or one already unlinked, answers the same and changes nothing.
Contacts companies opened before the unlink stay with them. A later consent links him again on his
next application.

**A student the import created on his Campus consent (#3204 B2).** The same call ends the consent
BadaBhai took from Campus: his imported consent is revoked and his Campus move consent is
withdrawn, so no later export acts on it. His BadaBhai row, profile and skills stay (owner ruling of
11 Dec 2026), and a consent he has since given on BadaBhai himself is untouched. Stop exporting him
as well; a consent he gives again on Campus later moves him again on the next export, and, if he
has never signed in to BadaBhai, his imported consent is written again (once he has signed in, he
agrees on BadaBhai's own consent screen).

### GET drive-requests

The placement team's queue (#2746). PULL, NOT PUSH: Campus reads the requests here and posts each
decision back; BadaBhai never calls Campus about a drive.

**No rollout switch here** (owner ruling R1, 14 Nov 2026). `CAMPUS_DRIVE_REQUESTS_ROLLOUT` gates a
company making a NEW request, nothing else. Every request that exists is listed and can be decided,
whether its company was removed from the pilot or the switch is off everywhere, and its
cancellation and an erasure of its contact reach the feed, and so does its deletion (`erased`,
below). Nothing is skipped, so a page holds `limit` entries (items and erasures together) unless
it is the last.

**The drive switch does not stop disclosure** (security re-check N5). Off, it stops new requests
only: this feed keeps returning the contact of every existing request. The kill-switches are
`CAMPUS_LINK_ENABLED` (the whole link, every route here the neutral 404) and rotating the Campus
token.

Only a verified employer can make a request: admin approval plus a GSTIN on file, and nothing else
(owner ruling 14 Nov 2026; the phone route can be added later). Agency accounts cannot.

Query: `status` (`requested`|`scheduled`|`declined`|`completed`|`cancelled`), `changed_since`
(ISO 8601 with offset), `cursor`, `limit` (1–200, default 100). Ordered by `changed_at`, then
`id`; `changed_since` returns requests changed at or after the instant. A `changed_since` before
`2026-01-01T00:00:00Z` (a first sync sending the epoch) is read as that date, never refused. The
page's `erased` list (#2811) follows the same order, `changed_since` and cursor; `status` does not
filter it.

`changed_at` is when BadaBhai last wrote the request, by the database's clock: a create, a
decision, a cancel, an erasure of its contact, or a change to its company's standing. Every
writer of that standing (an admin's suspension or reinstatement, a company archive or restore, a
change to the company's verification or GSTIN) re-stamps the company's requests in the same
transaction, so a company withdrawn or reinstated comes back in the feed with a newer
`changed_at`. The standing itself, and the company's display name, are read when the feed is
read: a rename shows the next time an item is read and does not move `changed_at`.

- **Overlap window: two minutes.** A write is stamped a moment before it commits, so a poll can miss
  a request stamped just before the last one it saw. Poll with `changed_since` = the largest
  `changed_at` you processed **minus two minutes**, and apply every item read in the overlap
  window, upserting by id; a repeated id and changed_at may carry a newer state. The same rule
  covers `erased`: count its `erased_at` among the times you processed.
- **Paging.** Follow `next_cursor` until it is `null`. An item may come back unchanged. A page may
  hold only erasures (`drive_requests: []`) and still have a `next_cursor`: keep following it.

```json
{
  "drive_requests": [
    {
      "id": "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      "company": { "id": "7d3f2a10-5b8e-4c1d-9a6f-0e2b4c6d8f10", "name": "Sharma Precision Works" },
      "company_withdrawn": false,
      "job_posting_id": "b2c4e6f8-1a3b-4c5d-8e7f-90a1b2c3d4e5",
      "branch_ids": [1],
      "preferred_from": "2026-12-01",
      "preferred_to": "2026-12-15",
      "openings": 12,
      "roles_note": "CNC operators and setters for two shifts. Fanuc experience a plus.",
      "contact": { "name": "Ravi Sharma", "phone": "+919000000001" },
      "status": "scheduled",
      "scheduled_on": "2026-12-05",
      "campus_drive_ref": "campus-drive:000417",
      "decided_at": "2026-11-20T03:30:00.000Z",
      "decided_by_ref": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
      "reason": null,
      "is_test": false,
      "requested_at": "2026-11-14T06:15:00.000Z",
      "cancelled_at": null,
      "changed_at": "2026-11-20T03:30:00.412851Z"
    }
  ],
  "erased": [
    { "id": "7c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "erased_at": "2026-11-21T08:05:11.093117Z" }
  ],
  "next_cursor": null
}
```

- `company.name` is the company's display name; `job_posting_id` (optional) is one of its own
  postings, as context for the roles. It may be a BadaBhai-only posting that `GET job-postings`
  never lists.
- `branch_ids`: preferred RVM location ids; empty means any branch.
- **`contact` is personal data**: the company's contact person for the drive, decrypted for the
  placement team to call and for nothing else. `phone` is E.164. Do not copy it beyond the
  drive's own record. It becomes `null` when BadaBhai erases it (a DPDP request, or the login that
  entered it was deleted); the request then comes back in the feed with `contact: null`, and
  Campus should drop its own copy.
- **`company_withdrawn: true`** (owner ruling R2): the company is no longer verified (its admin
  approval or its GSTIN was removed) or its account is suspended or archived. The item then
  KEEPS `id`, `status`, `company` (id and display name), `job_posting_id`, `branch_ids`,
  `preferred_from`, `preferred_to`, `openings`, `scheduled_on`, `campus_drive_ref`, `decided_at`,
  `decided_by_ref`, `reason`, `is_test`, `requested_at`, `cancelled_at` and `changed_at`, and
  DROPS `contact` and `roles_note` (both `null`). A decision is 409 `COMPANY_WITHDRAWN`. Drop the
  contact and the roles note you hold. When the company is reinstated the full item comes back
  (`company_withdrawn: false`, a newer `changed_at`) and decisions work again.
- **`erased`: requests that no longer exist (#2811).** When a request is DELETED (its company
  deleted its account, which removes its requests with it), BadaBhai records a tombstone in the same
  transaction and the feed serves it here: `{ "id", "erased_at" }` and nothing else. **Campus must
  delete its copy of the request with that `id`, the contact person's name and phone included.**
  An erasure is final: BadaBhai keeps nothing else about the request, and no later page serves the
  id as an item. Apply `erased` AFTER `drive_requests`: a request deleted while a page was read can
  appear in both on that page, and the erasure wins. `erased_at` is microsecond UTC by the
  database's clock, like `changed_at`, and an erasure is never an item, so a parser that requires
  every item field is not affected. A Campus that does not read `erased` yet ignores it (the page
  object is open). When Campus starts reading it, do ONE full read (no `changed_since`) first, so
  an erasure recorded before then is not left behind the incremental marker.
- `is_test: true` marks a test company's request. Test requests are listed like any other, so a
  pilot can be proved end to end in production: filter or label them on Campus's side.
- `decided_at`, `decided_by_ref` and `reason` are the latest decision, as Campus sent them.

### POST drive-requests/:id/decision

```json
{
  "decision": "scheduled",
  "decided_by_ref": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "decided_at": "2026-11-20T09:00:00.000+05:30",
  "scheduled_on": "2026-12-05",
  "campus_drive_ref": "campus-drive:000417"
}
```

- `decision`: `scheduled` | `declined` | `completed`. Cancelling is the company's alone.
- `decided_by_ref` (required): the staff member, a uuid. Stored as a reference, never resolved.
- `decided_at` (required): when the staff member decided, by Campus's clock. The review's clock
  rule: before `2026-01-01T00:00:00Z`, more than 60 seconds ahead of BadaBhai's clock, or a UTC
  offset beyond ±14:00 is 400 `VALIDATION_FAILED`. The review's reset floor does not apply: a
  drive request never goes back to `requested`. A `completed` dated (as a day in India) before
  the drive's `scheduled_on` is 409 `DECISION_NOT_ALLOWED`: a drive cannot have happened before
  its day.
- `scheduled_on` and `campus_drive_ref`: required with `scheduled`, refused with the others.
  `scheduled_on` runs from the LATER of the decision's day in India (the day of `decided_at`, not
  BadaBhai's today) and the day in India the request was made (`requested_at`) to a year after
  that; otherwise 400 `VALIDATION_FAILED`, nothing stored. It is checked
  after the replay below, so the same body retried after midnight still answers its 200 replay.
  `campus_drive_ref` is Campus's id for its drive record (1–200 characters of
  `A-Z a-z 0-9 . _ : -`), stored as sent.
- `reason` (optional, ≤ 500 characters): the company sees it as written, so write it for them.
  Hidden characters are removed as from a review note: control and invisible format characters
  go, newlines and ZWNJ / ZWJ (Indic spellings) stay; a reason of nothing else counts as no reason.

Answers `200 { "drive_request_id", "status", "scheduled_on", "campus_drive_ref", "decided_at",
"changed_at" }`: the request as it now stands. The `Idempotency-Key` is required and checked, not
stored: the decision is idempotent by content.

**The newest decision wins, by `decided_at`** (the owner's rule for Campus decisions, 14 Nov 2026),
checked under the request's row lock before anything else:

| Body's `decided_at` against the held decision      | Answer                                                    |
| -------------------------------------------------- | --------------------------------------------------------- |
| Older                                              | 409 `DECISION_SUPERSEDED`, nothing stored                 |
| The same instant, the same decision, still current | 200, the request unchanged (a replay: no write, no event) |
| The same instant, any field different              | 409 `DECISION_SUPERSEDED`, nothing stored                 |
| Newer, or no decision held yet                     | The transition rules below                                |

"The same decision" is the same `decision`, `decided_by_ref` and `reason`, and for `scheduled` the
same `scheduled_on` and `campus_drive_ref`. The same instant in another offset is the same instant.
A replay answers the held decision only while it is still the request's status: once the company
has cancelled, the same body is `DECISION_NOT_ALLOWED` (below). There is no reset floor as on the
review: a drive request never goes back to `requested` and the company cannot edit it, so a
request with no decision accepts any `decided_at` the clock rule allows.

**Transitions.** Anything not listed is 409 `DECISION_NOT_ALLOWED` with the current `status` in the
body, and stores nothing:

| From        | `scheduled`                | `declined`                 | `completed`                  |
| ----------- | -------------------------- | -------------------------- | ---------------------------- |
| `requested` | yes                        | yes                        | no (never scheduled)         |
| `scheduled` | yes (reschedule: new date) | yes (date and drive id go) | yes (date and drive id kept) |
| `declined`  | no                         | no                         | no                           |
| `completed` | no                         | no                         | no                           |
| `cancelled` | no                         | no                         | no                           |

The company may cancel from `requested` or `scheduled`; it takes the same row lock as a decision,
so the two run one after the other. A decision that arrives after a cancel, including a late retry
of the decision the company then cancelled, is 409 `DECISION_NOT_ALLOWED` (`status: "cancelled"`).
Cancelling never touches Campus's drive record: read it in the feed.

Which requests can be decided: every request that exists, whatever the rollout switch says (404, no
code, for an id that is not a request). A request whose company is withdrawn is 409
`COMPANY_WITHDRAWN`, nothing stored, until the company is reinstated. That is checked before the
replay: the same body retried after a withdrawal answers 409 `COMPANY_WITHDRAWN` although the
decision it carries is stored (the feed shows it). No tenancy is read or written.

A decision that changed the request writes, in one transaction, the request, the event
`campus_drive.decided` v1 (ids, enums and dates: never the reason text) and an `audit_logs` row
whose actor is `decided_by_ref` (`actor_type` `campus_staff`) and which names this call's
`X-Campus-Call-Id`.

### PUT applications-check

Campus's nightly applications check (Campus #155 item 13), reported to BadaBhai's daily flow check
(#2890). BadaBhai cannot read Campus's outbox or its application table, so these two counts reach
its alerts only this way. Send it after **every** successful run, including a clean one.

```json
{
  "checked_at": "2026-11-20T03:30:00.000+05:30",
  "outbox_undelivered": 1,
  "missing_on_badabhai": 0,
  "not_sent": 0,
  "dispatcher_on": true
}
```

- `checked_at`: when the check ran, Campus's clock (offset within ±14:00).
- `outbox_undelivered`: `badabhai.apply` and `badabhai.withdraw` outbox rows not delivered (pending,
  sending, failed or given up) that were made at least an hour before `checked_at`.
- `missing_on_badabhai` and `not_sent`: the run's findings of those two kinds. BadaBhai adds them up
  as "Campus application ids with no BadaBhai row" (#2782).
- `dispatcher_on`: whether `integration_outbox_dispatch_enabled` was on. It is logged with a breach,
  so "the dispatcher is off" reads at once.
- Counts and the flag only: the findings and their ids stay in Campus's `sync_runs`.

Answers `200 { "recorded": true }`, or `{ "recorded": false }` for the same `Idempotency-Key` again
(stored with the report, so a retry records once). A neutral 404 while BadaBhai's
`FLOW_CHECK_ENABLED` is off, as every route is while `CAMPUS_LINK_ENABLED` is.

BadaBhai's flow check runs at 05:00 IST and reads the newest report it **received** in the last
26 hours (`campus_report_max_age_hours`). While the link is on, no report in that time is itself a
breach (`campus_report_missing`): a Campus that stopped checking, or cannot reach BadaBhai, is what
it is there to catch. Any `outbox_undelivered` or missing id above zero is a breach by default.
Until Campus sends the report, BadaBhai sets `outbox_undelivered_max=off,campus_missing_max=off` in
`FLOW_CHECK_THRESHOLDS`, which also stops the missing report from alerting.

### GET trades/catalogue

**New (Campus profile form, B1, #3204).** The trade picker of the Campus profile form: the same
trades, labels and order a company sees when it posts a job on BadaBhai
(`GET /payer/posting-trades/catalogue`), served from the same code (`PostingTradesService`).

No query. Read-only: no `Idempotency-Key`, no event; the guard writes the audit row as for every
call. The examples for both `trades` routes are `TRADE_CATALOGUE_EXAMPLE` and `TRADE_FORM_EXAMPLE`
in `campus-link.examples.ts`, which CI parses against their schemas and whose versions it
recomputes.

```json
{
  "catalogue_version": "1c45698e7c98d3ed760ffd7ad60cfdb197fe6ddf5bb568819b27fd22508003bd",
  "trades": [
    {
      "role_kind": "cnc_turner",
      "role_label": "CNC Turner",
      "department": "machining",
      "department_label": "Machining",
      "kind": "shop_floor"
    }
  ]
}
```

- `trades`: every trade whose posting switch is on, in department order, then catalogue order.
  A trade switched off disappears from this list; a trade switched on appears.
- `catalogue_version`: the sha256 (hex) of `trades` as canonical JSON (keys sorted, arrays in
  order). It changes whenever anything in `trades` changes (a trade added or removed, a label or a
  department changed) and never otherwise, on any server. Store it with the student's trade answer.
- **Cache the last good copy** and serve the form from it. BadaBhai being down, slow or answering an
  error must never block a registration: keep the cached copy and try again later. Refreshing
  once an hour is enough.

### GET trades/:role_kind

**New (Campus profile form, B1, #3204).** One trade's levels and skills: the same choices a company
sees for that trade when it posts a job (`GET /payer/posting-trades/:roleKind`). The example is
shortened to two levels and one question.

`role_kind` is a value from the catalogue (lower-case letters, digits and `_`, up to 64
characters).

```json
{
  "role_kind": "cnc_turner",
  "role_label": "CNC Turner",
  "department": "machining",
  "match_skill_id": "mskill_cnc_turner",
  "form_version": "0fbca1ffe0a5f3124dc800696e984ba44357dfd35d2a6bcd03d8d3788852cdf4",
  "ladder": [
    { "rung": "trainee", "months_floor": "0-1", "evidence": "ITI, helper signals", "confirmed": false },
    { "rung": "operator", "months_floor": "1+", "evidence": "proven program, wear offset", "confirmed": false }
  ],
  "questions": [
    {
      "question_key": "turning_operation",
      "prompt": "Kaunse turning operation aap karte hain?",
      "answer_type": "multi_select",
      "options": [
        {
          "option_key": "facing_od",
          "value": "facing_od",
          "label": "Facing aur OD turning",
          "match": false,
          "match_skill_ids": []
        }
      ]
    }
  ]
}
```

- `ladder`: the trade's levels, lowest first. The student's level is one `rung`. The company form's
  unlock price tier is not part of this answer.
- `questions` / `options`: the skill choices. `match: true` marks an option that names a match skill
  (`match_skill_ids`); an option with `match: false` is a detail only and reaches no job. The trade's
  own `match_skill_id` always counts for a student who picks the trade.
- `form_version`: the sha256 (hex) of everything else in the answer as canonical JSON. It changes
  whenever anything above changes. Store it with the student's level and skill answers.
- **Old answers stay valid on their own version.** BadaBhai's import reads the `role_kind` and
  the `mskill_*` ids an answer carries (each `mskill_*` id is a closed vocabulary that is never
  reused), and never requires the version to be the current one. As for every Campus value, a trade
  whose posting switch is off when the import runs gives no skill and is reported. The bundle
  fields are in `docs/api/student-import-cli.md`, "Skills and months".
- `404` (no body code) for a trade that does not exist or is switched off, exactly as for an unknown
  route. Cache each trade's form with the catalogue.

### GET match-skills

**New (Campus job v2, B1, #3301).** The matching taxonomy Campus copies for campus-drive `trade`
jobs: the related-skill pairs, the posting scope and the vocabulary's labels. Built from the SINGLE
source in `packages/taxonomy` — `MATCH_SKILL_RELATION_PAIRS`, `POSTING_SCOPE_SKILL_IDS` and
`matchSkillLabel` — so a pair, scope id or label changes here with no second list to maintain.

No query. Read-only: no `Idempotency-Key`, no event; the guard writes the audit row as for every
call, and the route answers a neutral 404 while `CAMPUS_LINK_ENABLED` is off. The CI example is
`MATCH_SKILLS_EXAMPLE` in `campus-link.examples.ts` (shortened to one pair, one scope id and one
label); the contract test parses it and recomputes its version.

```json
{
  "match_version": "44f800c8240a727eaf659d0fb149547709bfd1eb1d5a917e5c380d67f5c97075",
  "related_skill_pairs": [["mskill_hmc_operator", "mskill_vmc_operator"]],
  "scope_skill_ids": ["mskill_vmc_operator"],
  "skill_labels": { "mskill_vmc_operator": "VMC Operator" }
}
```

- `related_skill_pairs`: one undirected entry per curated relation, sorted within each pair and
  across the list (the exact `MATCH_SKILL_RELATION_PAIRS` export). Campus expands each pair both
  ways and sorts per skill. There are no hops or distances.
- `scope_skill_ids`: the exact `POSTING_SCOPE_SKILL_IDS` list — the skills related expansion may
  reach, fixed to the 16 original trades. Sorted, deduped.
- `skill_labels`: the English label (`matchSkillLabel`) for every id in the pairs, the scope and
  the `MATCH_SKILLS` vocabulary, keyed by `mskill_*` id.
- `match_version`: the sha256 (hex) of the rest of the answer as canonical JSON (keys sorted,
  arrays in order), matching `catalogue_version` / `form_version`. It is identical on every server
  for the same taxonomy and changes whenever a pair, scope id or label changes. Store it with the
  cached copy and refresh when it moves; BadaBhai will tell Campus before any change (spec B4).
- **Cache the last good copy** and serve matching from it, like the trade catalogue. A refresh
  once an hour is enough; BadaBhai being down must not stop Campus matching.

The engine v1.2 release cases (E1–E18), worked examples 1–8 and level cases Campus replays against
its copy are checked in at `packages/match-engine/fixtures/campus-profile-form-v1.2.json` (#3302,
with engine version and source commit). `campus-profile-form-fixture.test.ts` replays the whole
fixture through the live engine in CI.

### PUT admin-events

**New (#3240, ADR-0074 §6).** Campus → BadaBhai facts about a Campus admin, sent through Campus's
integration outbox with the SAME `X-Service-Token` and address as every route here. The one
difference: this route answers even while `CAMPUS_LINK_ENABLED` is off (a deactivation must always
land). No `Idempotency-Key` needed: applying a fact twice changes nothing.

Body (strict JSON):

| field | type | |
|---|---|---|
| `event_id` | uuid | Campus's outbox id (echoed back) |
| `event_name` | `admin.deactivated` \| `admin.role_changed` \| `admin.reactivated` | a role change to `bot_readonly` is sent as `admin.deactivated` |
| `sub` | uuid | Campus `admins.id` (the id_token `sub`) |
| `campus_role` | `super_admin` \| `admin` \| `finance_admin` | required for `admin.role_changed` |
| `occurred_at` | ISO-8601 with offset | when it happened on Campus |

Answer `200 {"event_id": "…", "result": "applied" | "stale" | "unknown_admin"}`. `stale`: a newer
fact for that admin already landed (a deactivation also wins a tie). `unknown_admin`: nobody at
BadaBhai is linked to that `sub`; nothing to do. `400 VALIDATION_FAILED`: do not retry. `503` or
`429`: retry with backoff.

### PUT admin-scopes

**New (#3242, ADR-0075).** A Campus Job Admin's full company/job assignment snapshot, pushed
through Campus's integration outbox with the SAME `X-Service-Token` and address as every route
here. The route answers even while `CAMPUS_LINK_ENABLED` is off (a scope revocation must land).
Full replacement, newest `occurred_at` wins; a repeat or older snapshot is `stale`. No
`Idempotency-Key` needed.

Body (strict JSON, ≤ 1000 ids per list):

| field | type | |
|---|---|---|
| `event_id` | uuid | Campus's outbox id (echoed back) |
| `sub` | uuid | Campus `admins.id` (the id_token `sub`) |
| `company_ids` | uuid[] | BadaBhai company ROOT payer ids (whole-company grant) |
| `job_posting_ids` | uuid[] | BadaBhai `job_postings.id` values (single-job grant) |
| `occurred_at` | ISO-8601 with offset | when the assignment set changed on Campus |

Answer `200 {"event_id": "…", "result": "applied" | "stale" | "unknown_admin"}`.
`unknown_admin`: nobody at BadaBhai is linked to that `sub`, or the linked admin is
BadaBhai-owned (Campus does not scope BadaBhai-owned admins). Unknown/deleted target ids are
ignored and counted in the audit row. `400 VALIDATION_FAILED`: do not retry. `503` or `429`:
retry with backoff. A Campus Job Admin with no applied snapshot sees no companies/jobs (fail
closed).

### GET job-postings/:id/group-1-students

**New (#3204 B5).** Owner rulings of 11 Dec 2026 (Q1, Q2) and 12 Dec 2026 (which consent counts),
in `docs/sprint-plans/campus-profile-form-phase1.md`.

The students the RVM student app may notify about one job (D7): **Group 1** only, meaning a student
who holds one of the job's own skills, or a related skill with at least 36 months on it. The same
rule ranks applicants on BadaBhai (the rank key's tier with its 36-month floor), so the two never
disagree.

Query: `cursor`, `limit` (1–1000, default 500). Read-only: no `Idempotency-Key`, no event.

```json
{
  "job_posting_id": "b2c4e6f8-1a3b-4c5d-8e7f-90a1b2c3d4e5",
  "computed_at": "2026-12-15T04:00:00.000Z",
  "student_refs": ["0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a"],
  "next_cursor": null
}
```

- **`student_ref`s only.** No name, phone, skill, months or count leaves BadaBhai on this route. The
  push text is the student app's, and it names no company and no pay.
- **Who is listed.** A student with an active RVM link (his `student_ref`), whose BadaBhai account is
  not suspended or being deleted, who holds a live **BadaBhai** consent (his latest consent on
  BadaBhai exists and is not withdrawn: a student created from his Campus consent has one, and so
  does one who accepted in the worker app; a student linked only through a Campus application or
  grant does not), and who is in Group 1 for this job, from his skills as BadaBhai holds them when
  the call is made. Only skills he said he wants count, and only those in the job's reach set (a
  related skill the company unticked does not).
- **Hidden students.** A student BadaBhai has hidden from companies is listed for a job BadaBhai
  workers do not see (`rvm_students`, or a `both` job BadaBhai holds back from its workers while an
  admin decides), and left out of one they do (`both`).
- **Which jobs answer.** A job whose audience includes RVM students, that is open and not hidden,
  and that the placement team has approved. A job for BadaBhai workers only is a `404`, so the route
  cannot be used to probe other jobs. A job that is not open, or (#3285) whose company is rejected
  or suspended while the company approval gate is on: `409 POSTING_NOT_OPEN`. A job not
  approved: `409 POSTING_NOT_APPROVED`. A bad id, a `limit` outside 1–1000 or a `cursor` that is not
  well-formed: `400 VALIDATION_FAILED`.
- **What Campus still applies.** The job's branch and course targeting, the weekly limit of one push
  per student and the push text are the student app's (R2). BadaBhai filters on skills only.
- **When to call it.** After the placement team approves a new job (the `GET job-postings` feed shows
  `review_state: "approved"`). The list is computed on each call and stored nowhere: two calls can
  differ if a student's skills changed in between. Order is by `student_ref`; `next_cursor` pages.

## Decisions behind this shape (answers to Campus's points of 13 Nov 2026)

1. **Header:** `X-Service-Token`, as the Student API. Two live tokens during a rotation.
2. **Status back:** a pull feed (`GET applications`), not a push to Campus. One direction, one
   credential, and Campus's dispatcher already runs every minute.
3. **Job-changed nudge:** dropped. `changed_since` covers it; #179 is a proposed enhancement.
4. **Application payload:** the reference only. Student facts come from RVM under his consent, and
   the résumé link is fetched short-lived when a company opens his contact (#2747).
5. **`POST companies`:** not a route. `POST job-postings` finds or creates the company.
6. **Waiver and drive date:** owned by #2750 (waiver) and #2746 (drive requests: Campus pulls them
   and posts a decision carrying the date), mounted behind this guard.
7. **Courses:** `{id, name}`. Campus matches on the name today; ask the Student API
   (Scheduler_Backend#162) for `course_id` next to `branch_id`, then match on ids.
8. **Review carries the `content_hash` the reviewer saw** (owner, 14 Nov 2026), so an approval
   never lands on content nobody saw.
9. **Decisions carry `decided_at`** (owner, 14 Nov 2026), so a late retry never undoes a newer
   decision. The targeting list carries `as_of` for the same reason.

## Inside BadaBhai: how a student becomes a worker row (#2752 part B)

Not a route. `InstituteLinkService.linkStudent(student_ref)` runs inside the routes that need a
linked student (apply, grant):

1. Reads his six agreed fields from RVM's Student API (`RvmStudentApiClient`, Scheduler_Backend#162),
   before any write. RVM's refusal → `STUDENT_NOT_AVAILABLE`, nothing created. RVM down, slow or
   off-contract → `RVM_UNAVAILABLE`, retryable, nothing created, never read as a withdrawal.
2. In one transaction: finds or creates the `workers` row by the hashed +91 phone (a new row is
   `pending`, name and phone encrypted), writes `worker_institute_links` and, for a new row, a
   `worker_origins` row (`institute` / `rvm`), and emits `worker.institute_linked` v1
   (`worker_id`, `institute_code`, `worker_created`; ids only). No `worker_consents` row, no
   `worker.created`.
3. A worker who already uses BadaBhai keeps his own row, name and origin. RVM's phone change moves
   only a row that has never signed in.

Manual list (`audit_logs`, ids and a reason code): `institute_link.phone_mismatch`
(`phone_held_by_another_worker`, `worker_signs_in_himself`) and `institute_link.refused`
(`worker_linked_to_another_ref`, `worker_suspended`, `worker_deletion_scheduled`).

## Inside BadaBhai: who may see or open a linked student (#2752 part C)

Not routes. These rules hold with `CAMPUS_LINK_ENABLED` off too, because a link outlives the flag.

1. **Search.** An actively linked student never appears in a company's candidate search, even if
   he also accepted BadaBhai's own consent in the worker app (issue question 2: hidden while the
   link is active). The one exception: the company that holds his live named-company search grant
   sees him in its own search.
2. **Opening** (`InstituteOpenGate`, asked by unlock, reveal and résumé disclosure). A company opens
   him only if he applied to one of its jobs (through Campus or the worker app) or it holds his live
   search grant. His own BadaBhai
   consent does not widen that while the link is active. Every refusal is the same neutral body a
   company gets for anyone it may not open.
3. **Consent re-read before an open.** A confirmation older than `RVM_CONSENT_RECHECK_SECONDS`
   (default 300) is read again from RVM's Student API. RVM's `NOT_AVAILABLE` withdraws the link
   and erases the copied facts (`worker.institute_unlinked`, reason `consent_not_confirmed`), so a
   missed unlink call cannot leave him open. It never deletes a row: RVM gives that answer for any
   reason, an inactive account included. An outage refuses the open and ends nothing.
4. **Unlink** (`DELETE students/:student_ref`, reason `campus_request`). The link is withdrawn and
   its course, branch, status and score are erased. A row the link created is deleted with his
   applications when he never used it as a BadaBhai account (no BadaBhai consent, PIN or device);
   anyone else keeps his row, name and profile. Event `worker.institute_unlinked` v1: `worker_id`,
   `institute_code`, `reason` (`campus_request` | `consent_not_confirmed`), `worker_deleted`; ids
   only. Audit rows record the route template, never the reference in the path.
5. **Send `DELETE students/:student_ref` only for a withdrawal or a deletion request.** A retried
   DELETE that arrives after he consented again still unlinks him; his next application links him
   again.
6. **Admin.** A row the link created that he never signed in to (`pending`, origin `institute`) is
   in no onboarding-funnel cohort, has no worker journey (404) and is in no dashboard status count
   until his first worker-app sign-in. The admin candidates search labels an actively linked row
   (`institute_code: "rvm"`) and filters on it (`filters.institute_linked`).

## Setting the link up

1. Generate a token (32+ random bytes); give it to Campus as `SERVICE_OUTBOUND_BADABHAI_TOKEN`.
2. Put its sha256 hex in `CAMPUS_SERVICE_TOKEN_SHA256S` and the Campus server's **public** egress
   address in `CAMPUS_SERVICE_ALLOWED_IPS`. A refused call logs the address it came from (at most
   once a minute). Outside development a loopback, private or link-local peer is always refused:
   seeing one means the proxy hop is not trusted (`TRUST_PROXY_HOP_COUNT` must be 1 behind the box
   nginx), and that address is the proxy's, never Campus's.
3. Turn `CAMPUS_LINK_ENABLED` on and call `GET ping`.
4. Rotation: add the new hash beside the old, move Campus to the new token, then remove the old hash.
   Each audit row records which slot matched.

Production: these are not yet bridged from GitHub secrets (`docs/environment-variables.md`); the
bridge lands with the pilot.
