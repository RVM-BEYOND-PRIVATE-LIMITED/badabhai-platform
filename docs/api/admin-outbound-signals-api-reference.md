# Admin API — outbound signals: dead-letter view and replay (`/admin/outbound-signals`)

Issue #2770 · code: `apps/api/src/outbound-signals/*` (`admin-outbound-signals.*`, `outbound-signals-admin.*`) · table `outbound_signals` (migration 0167, no new migration) · switch `ADMIN_OUTBOUND_SIGNALS_ENABLED` (default off)

`outbound_signals` holds each mark BadaBhai owes RVM (ADR-0064 §3.6): a selection, a hire, or (#2771) the withdrawal of an undone mark. The sender retries a failed send with back-off and gives a row up as `dead` after 14 attempts, or at once on a refusal no retry can change. These two routes let an admin see the failed rows and put one dead row back on the sender's work list.

## Who gets in

Both routes: admin session (`AdminAuthGuard`), then `AdminOutboundSignalsEnabledGuard`, then `AdminRolesGuard`.

| Caller                                         | `GET` list | `POST` replay |
| ---------------------------------------------- | ---------- | ------------- |
| no admin session                               | `401`      | `401`         |
| `ADMIN_OUTBOUND_SIGNALS_ENABLED` off, any role | `404`      | `404`         |
| on, super_admin or ops_admin                   | `200`      | `200` / `409` |
| on, support or analyst                         | `200`      | `403`         |

- List: capability `read_entities` (all four roles).
- Replay: capability `replay_outbound_signals`, held by super_admin and ops_admin (new row, owner ruling 2026-12-07).

While the switch is off, both routes answer Nest's bare `404` body before any pipe or query.

## `GET /admin/outbound-signals` — failed signals

| Query       | Values                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------- |
| `state`     | `dead` (default): given up · `retrying`: still `pending` after a failed attempt              |
| `kind`      | `applicant_selected` / `applicant_hired` / `applicant_mark_withdrawn` (optional)             |
| `failure`   | a `last_failure` code (optional; the list below)                                             |
| `worker_id` | uuid (optional)                                                                              |
| `cursor`    | opaque keyset from the previous page's `nextCursor`; a malformed one reads as the first page |
| `limit`     | 1–100, default 50                                                                            |

Any other query key, or an unknown value, is a `400`.

Newest row first, keyset on `(created_at, id)` DESC (to the microsecond). `nextCursor` is `null` on the last page.

```ts
{
  items: {
    id: string; // the signal; also the event_id RVM de-duplicates on
    destination: "rvm_selection_events";
    kind: "applicant_selected" | "applicant_hired" | "applicant_mark_withdrawn";
    worker_id: string;
    posting_kind: "company_posting" | "agency_job" | null;
    posting_id: string | null; // a job_postings id or a jobs id, by posting_kind
    stage: "selected" | "hired" | null; // the mark; for a withdrawal, the mark withdrawn
    status: "dead" | "pending";
    attempts: number; // claims so far; a replay resets it to 0
    last_failure: string | null; // closed code, never a response body
    next_attempt_at: string | null; // ISO; when the sender next takes it (pending rows only)
    created_at: string; // ISO
    updated_at: string; // ISO; for a dead row, when it was given up
    replayable: boolean; // dead and the newest row of its mark's chain: show the replay button
  }
  [];
  nextCursor: string | null;
}
```

`last_failure` codes: `not_configured`, `timeout`, `network`, `http_status`, `contract`, `not_available`, `rejected`, `link_inactive`, `context_missing`, `mark_undone`, `worker_inactive`, `abandoned`, `mark_never_sent`, `mark_restored`, `mark_already_sent`. The ones that make a row `dead`:

| Code                                | Meaning                                                                    | Replay worth trying?               |
| ----------------------------------- | -------------------------------------------------------------------------- | ---------------------------------- |
| `timeout`, `network`, `http_status` | 14 attempts (about 32 hours) failed to reach RVM or got a retryable status | yes, once RVM is reachable again   |
| `abandoned`                         | claimed 14 times with no outcome (a sender crashing on it)                 | after the crash is fixed           |
| `not_available`                     | RVM answered `404 NOT_AVAILABLE` (the student is not available there)      | only if RVM has fixed the student  |
| `rejected`                          | RVM refused the body (400/413/415/422)                                     | only after RVM's route accepts it  |
| `contract`                          | the stored row or the built body does not match the contract               | no, until the code is fixed        |
| `context_missing`                   | the posting, its title or the company name is gone                         | no, unless the posting is restored |

FACELESS: ids, closed codes, counts and times. Never the stored payload, the student's RVM reference, a company name or a job title (the sender builds those at send time and stores none). No `Cache-Control: no-store`.

## `POST /admin/outbound-signals/:id/replay` — put one dead signal back

| Body   | `{ "reason_text": string }` — 15–500 characters, no email, phone or other hard identifier (it is stored on `audit_logs`) |
| ------ | ------------------------------------------------------------------------------------------------------------------------ |
| Strict | any other body key is a `400`; a non-uuid `:id` is a `400`                                                               |
| Actor  | always the session admin; no body field names one                                                                        |

One transaction:

1. Lock the row.
2. Refuse unless it is `dead` and the newest row of its mark's chain.
3. Set it back to `pending`, due now, with `attempts` 0, so it gets the full 14-attempt budget again. `last_failure` stays until the next attempt replaces or clears it.
4. Write one `audit_logs` row: `actor_type: "admin"`, `actor_id`, `action: "outbound_signal_replayed"`, `entity_type: "outbound_signal"`, `entity_id`, and `metadata { reason_text, kind, status_before: "dead", failure_before, attempts_before }`.
5. Emit `admin.action_performed` v1 `{ admin_id, action_code: "outbound_signal_replayed", target_type: "outbound_signal", target_id }`, with the admin as actor.

The sender takes the row on its next tick (every minute, while `OUTBOUND_SIGNALS_ROLLOUT` is on and RVM's settings are set). Before anything leaves, it re-checks everything it always checks: the board still shows the mark, the worker is active, his RVM link is active. A mark undone since then is `cancelled`, not sent.

### Answers

| Status | Body                                                                           | When                                                                                    |
| ------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `200`  | `{ outcome: "replayed", signal: <item> }`                                      | the row was dead and is now `pending`                                                   |
| `200`  | `{ outcome: "already_replayed", signal: <item> }`                              | a repeat: the row is no longer dead and an admin replayed it before. Nothing is written |
| `404`  | Nest's bare body                                                               | no such signal (or the switch is off)                                                   |
| `409`  | `{ statusCode: 409, error: "Conflict", message, reason: "signal_not_dead" }`   | the row was never dead (pending, delivered or cancelled, and never replayed)            |
| `409`  | `{ statusCode: 409, error: "Conflict", message, reason: "signal_superseded" }` | a later row for the same mark exists (`replayable: false` on the list)                  |

`<item>` is the list item above, as the row stands after the call.

A REPEAT IS HARMLESS. Two clicks, or a retry after a lost response, give `already_replayed` with no second audit row or event. A row that died again after a replay is `dead`, so it can be replayed again, with a new audit row.

WHY `signal_superseded`. A mark's signals form a chain (ADR-0064 §3.6, #2771): a withdrawal after a selection, a fresh selection after a withdrawal. Once a later row exists, sending an older dead one could tell RVM a mark it has already been told about under another `event_id`. The later row carries the mark from there.

## Switch

`ADMIN_OUTBOUND_SIGNALS_ENABLED` — `booleanFromString`, default off. A production **Variable** (#3147): `gh variable set ADMIN_OUTBOUND_SIGNALS_ENABLED --env production --body true`, then a deploy. Compose `${ADMIN_OUTBOUND_SIGNALS_ENABLED:-false}`, `ci.yml` `env:` + `envs:`, preflighted in `scripts/deploy/staging-deploy.sh`. It does not depend on `OUTBOUND_SIGNALS_ROLLOUT`. A replayed row waits while the sender is off, and goes once it is on.
