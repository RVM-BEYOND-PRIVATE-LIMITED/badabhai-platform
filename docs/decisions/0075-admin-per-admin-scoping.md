# ADR-0075 — Per-admin row scoping for Campus Job Admins (assigned jobs and companies)

- **Status:** **Accepted (owner rulings S1–S7 recorded 19 Dec 2026) — implemented in the backend
  on `feat/3242-admin-scoping`; migration 0210 awaits the owner's apply/confirm. Security review
  recorded in §7. The admin-web follow-up is a separate frontend issue (S10).**
- **Date:** 19 Dec 2026
- **Issues:** #3242 (this ADR + backend), #3307 (admin-web follow-up)
- **Amends / extends:**
  - [ADR-0025](0025-admin-ops-portal.md) Decision 3: the capability matrix stays role → capability;
    row scope is a separate, orthogonal restriction (§4).
  - [ADR-0074](0074-campus-admin-sso.md) §4 R1 and §10 N2: the accepted risk "Campus-created
    analysts can read every BadaBhai company, job and payment" is closed by this ADR once built
    and the placement team's Job Admins are restricted to their assignments.
  - [ADR-0004](0004-pii-at-rest-and-rls.md): the new scope tables follow the locked-table posture
    (RLS enabled + forced, every role revoked).
- **Builds on (verified in the repo, 19 Dec 2026):**
  - `admin_campus_links` (migration 0208, ADR-0074) records Campus `sub`, `campus_role`,
    `role_source`, approval, deactivation, suspension and session epoch.
  - `admin-capabilities.ts` / `admin-roles.guard.ts`: `@RequireAdminRole` declares exactly one
    capability per route; `AdminRolesGuard` is deny-by-default; there is no per-row or per-company
    filter anywhere.
  - `admin-auth.guard.ts` attaches `{ id, role, sid, passwordEpoch, campus? }` to `req.admin`.
  - Admin routes live across `apps/api/src/admin/**`, `admin-postings/**`, `hires/**`,
    `agency/**`, `outbound-signals/**`, `flow-check/**`, and `pay-on-joining/**`; every one is a
    read or action on platform-wide data.
  - Campus Job Admins (`campus_role = admin`) map to `analyst` (owner ruling R1, ADR-0074), which
    holds `read_events`, `read_entities` and `read_candidates` — read-only and faceless (no names
    or contact PII), but platform-wide.

---

## 1. Context

Campus row-scopes a Job Admin to the jobs and companies assigned to them on Campus. When a Job
Admin signs in to BadaBhai through Campus SSO, Campus sends only the identity claims (no
assignment list), and BadaBhai maps the role to `analyst`. `analyst` can read every company, job,
payment, candidate profile (faceless), event and aggregate on BadaBhai.

ADR-0074 accepted that over-read temporarily (N2) with a named trigger: **#3242 must land before
the placement team works on BadaBhai**. The admin authorization model has only a vertical axis
(role → capability). There is no horizontal axis (which companies/jobs an authenticated admin may
read or act on), and no source in BadaBhai that records Campus assignments.

This ADR defines that horizontal axis, its source of truth, its enforcement at every admin read
and action, and its relationship to the capability matrix. It authorizes design only until the
owner rulings in §5 are recorded.

---

## 2. Decision — proposed model

### 2.1 Capability and scope are two orthogonal gates

Effective access for an authenticated admin is:

```
may(admin, capability, resource) =
    can(admin.role, capability)          // existing ADR-0025 vertical gate
    AND inScope(admin, resource)         // new horizontal gate
```

- **Role stays `analyst`** for a Campus Job Admin. The ADR-0025 capability matrix and
  `ADMIN_CAPABILITY_MATRIX` / `ADMIN_CAPABILITIES` are unchanged. A scope can only narrow what a
  role already permits; it never grants a capability the role lacks. A capability never overrides
  a scope restriction.
- **Scope has an explicit mode:**
  - `all` — unscoped admin (all existing `super_admin`, `ops_admin`, `support`, `analyst`
    accounts; Campus `super_admin` → `ops_admin`; Campus `finance_admin` → `analyst`).
  - `assigned` — row-scoped admin (Campus Job Admin, `campus_role = admin`, while approved and
    active). **`assigned` with no grants means no rows, never all rows.**
- A missing, unreadable, malformed or failed scope lookup is **deny** (fail closed), never a
  fallback to `all`.
- Scope is **not** a capability and **not** a new role. The capability matrix describes what a
  role may do and which data classes it may see; scope describes which company/job records that
  role may reach. Adding a role per scope would multiply the matrix rows/cells and break the
  role's meaning when an admin is also scoped.

### 2.2 Data model — additive tables, no columns on hot tables

Two new tables (names illustrative until migration review):

1. **`admin_access_scopes`** — one row per scoped admin:
   - `admin_id` PK, FK `admin_users(id)` ON DELETE CASCADE;
   - `mode` (`all` | `assigned`);
   - `source` (`campus` | `badabhai`);
   - `scope_synced_at` (the Campus clock of the last applied snapshot, for stale-write ordering);
   - timestamps. No PII: ids, codes and times only.
2. **`admin_scope_grants`** — the allow-list rows for an `assigned` admin:
   - `admin_id` FK `admin_users(id)` ON DELETE CASCADE;
   - `company_id` FK `payers(id)` ON DELETE CASCADE, nullable;
   - `job_posting_id` FK `job_postings(id)` ON DELETE CASCADE, nullable;
   - CHECK exactly one of `company_id` / `job_posting_id` is set;
   - unique per `(admin_id, company_id)` and `(admin_id, job_posting_id)`;
   - indexes on both target columns and on `admin_id`.
   - `company_id` is the **company tenant anchor / root payer id** — the id
     `GET /admin/companies/:id` uses — so one grant covers the company record, its team logins,
     its postings, its credits/payments and its applications. `job_posting_id` is the canonical
     `job_postings.id`; agency jobs resolve through their twin to the same check.

No column is added to `admin_users`, `payers`, `job_postings` or any other bare-selected table
(the ADR-0074 / migration lesson: a new column read by a bare select breaks sign-in or lists
before the migration is applied). A deleted company or job removes its grant by cascade, which
only narrows access.

Both tables are locked tables: RLS enabled + forced and every role revoked, like
`admin_campus_links`. The backend role keeps its existing bypass.

**Before the migration exists** (code deploys first): the code treats the scope tables as absent.
For an ordinary/unscoped admin that is `mode = all` (unchanged behaviour). For a Campus-created
Job Admin (the link row already says `role_source = campus`, `campus_role = admin`) that is
`mode = assigned` with an empty grant set — no data. Never `all`.

### 2.3 Where scope comes from

Campus is the source of truth for a Campus-created Job Admin's assignments. BadaBhai stores the
enforced copy; it does not maintain a second, drifting assignment list.

- **Campus push (recommended):** a new internal route under `/internal/campus/v1/admin-scopes`
  behind the existing `CampusServiceGuard` (same token, IP allow-list, rate cap and per-call audit
  row; no new credential). Body is a strict full snapshot:
  `{ event_id, sub, company_ids[], job_posting_ids[], occurred_at }`.
  - One transaction replaces the admin's grant rows; newest `occurred_at` wins, stale snapshots
    are ignored (same ordering discipline as ADR-0074 `admin-events`).
  - Answers: `200 {event_id, result: applied | stale | unknown_admin}`, `400` on contract error,
    `503` on database failure, `429` on rate cap. Unknown/deleted target ids are ignored and
    counted in the audit row rather than stored; unknown `sub` is `unknown_admin`.
  - The Campus client must send BadaBhai ids (`payer` root id and `job_postings.id`) or BadaBhai
    must resolve Campus ids through its import/mirror ledger — **an open contract question with
    Campus (§5 S7)**. Campus already holds `badabhai_posting_id` for mirrored jobs and the import
    ledger maps imported jobs/companies, but this needs confirmation before build.
  - Initial snapshot for a Job Admin who already has assignments before this ships: Campus sends
    one for every linked Job Admin (or BadaBhai pulls the current snapshot on first sign-in once
    Campus exposes it). Until a valid snapshot arrives, the admin sees nothing — fail closed.
- **BadaBhai-side alternative:** a `super_admin` (`manage_admins`) route writes the same
  `admin_scope_grants` rows directly. This is self-contained and uses BadaBhai ids, but duplicates
  the Campus assignment and requires BadaBhai staff to keep it in sync. If the owner prefers it,
  it becomes the v1 source and Campus sync can feed the same tables later.
- **Role transitions:** `campus_role = admin` is `assigned`; `super_admin` and `finance_admin`
  are `all`. A Campus `admin.role_changed` event (already bumps the session epoch) must also move
  the mode. Moving `super_admin`/`finance_admin` → Job Admin switches to `assigned` immediately;
  until a snapshot exists the admin sees nothing. Moving away from Job Admin switches to `all`
  within the mapped role; old grants are cleared or ignored.
- **Linked BadaBhai-owned admins:** under ADR-0074 C3, Campus does not own their role or status.
  They stay `all` unless the owner rules they should be scoped too (§5 S5).
- **Token claims are not used for assignments:** the id_token is capped at 8 KB and a Campus-born
  session lasts up to 12 h; assignment revocations must take effect on the next request, not on
  the next sign-in.
- **Live enforcement:** scope is read from the database on each admin request (same as the admin
  row/link in `AdminSessionService`), or from a cache invalidated by the sync transaction. A
  scope-only change does not need to end the session; a revocation applies to the next request.
  A read error is fail-closed (503/deny), never `all`.

### 2.4 Enforcement — deny by default at every admin read and action

A route is not protected for a scoped admin merely because it has `@RequireAdminRole` and
`AdminRolesGuard`. Two new layers enforce the horizontal gate:

1. **Route declaration (guard):**
   - A route metadata decorator declares its scope binding, e.g. `@AdminScopeResource("company")`,
     `@AdminScopeResource("job")`, `@AdminScopeQuery(...)`, or `@AdminGlobal` for routes that are
     intrinsically platform-wide or self-service.
   - A route with **no** scope declaration is denied to an `assigned` admin at runtime (403/neutral
     refusal) and fails a build-blocker test, mirroring the `@RequireAdminRole` no-missing-decorator
     rule. The static test enumerates every admin controller/route (including controllers outside
     `AdminModule`) and requires exactly one capability and one scope classification.
   - A `global`-only route (admin self-service/auth, admin directory/management, capabilities,
     system/kill switches, global policy/trade/campus/app-release settings, taxonomy/skills,
     business numbers, launch tests, etc.) is **denied** to an `assigned` admin. Being an analyst
     does not make a global screen scoped.
2. **Data layer (repository/service):**
   - Scoped reads and actions receive a required `AdminDataScope` object (never an optional
     default-`all` argument). List/search/aggregate queries intersect the caller's filters with a
     mandatory SQL predicate derived from the allowed company/job ids in the same statement;
     counts, summaries, facets and cursors are computed over the scoped set only.
   - Detail/action handlers resolve the target, check that it is in scope, and only then read,
     write, emit an event or write an audit row. Out-of-scope ids return the **same 404** as a
     nonexistent id (no existence oracle) and produce no side effect.
   - Composite routes check every target (e.g. `jobs/:jobId/applicants/:workerId` checks the job
     and that the worker belongs to that job; `payment-orders/:id/refund` resolves the order's
     company and checks it; multi-id/batch bodies check every id).
   - Derived resources map through their parent:
     - companies, company detail, credits, payment history, ledger/orders/refunds → company scope;
     - job postings, posting audience/visibility, online interviews → job scope (or its company's
       scope);
     - applications / applicant lists → their job or company scope;
     - workers/candidates → see S3; until ruled they are **global-only** for scoped admins (denied
       by default), not silently global.
   - **Global surfaces without a faithful row predicate** (event explorer, global dashboard/
     funnel/metrics, match-engine searches, feedback, skill discovery, admin directory, number/
     launch-test screens, etc.) are denied to `assigned` admins by default. If the owner wants a
     scoped version (e.g. an entity timeline or scoped dashboard counts), it is a separate route
     with its own scope predicate, not a relaxation of the global route.
   - Fail-closed at every boundary: missing scope row, unknown scope mode, DB/Redis error → deny
     (never all). A scoped admin cannot reach a route just because a writable repository query
     forgot to pass the scope; the build-blocker tests and security review must treat any
     unscoped repository path reachable from an admin route as a release blocker.

**Workers / candidates / applications on assigned jobs.** The trigger says "assigned jobs and
companies"; it does not say whether a Job Admin should see the workers who applied to those jobs.
A worker can apply to jobs at many companies, so "workers of an assigned company" is not a clean
row predicate. The recommended default is: no global candidate search, worker directory or
candidate detail for a scoped admin; if the placement team needs applicants, add a dedicated
job/company-applicant surface scoped to applications on assigned jobs (faceless, as analysts
already are). Owner ruling S3 decides this.

**Admin-web.** The server is the enforcement point. `GET /admin/me` gets one additive field
describing the mode (`scope: { mode: "all" | "assigned" }`) so the portal can render scoped
navigation/empty states; `GET /admin/capabilities` remains the role matrix unchanged. Any
admin-web UI work is a separate frontend issue (CLAUDE.md §6).

### 2.5 Audit and events

- A whole-snapshot sync writes an `audit_logs` row (actor Campus / `system`, target admin id,
  source, applied counts, ignored-id count, `occurred_at`) and one existing
  `admin.action_performed` v1 event with a new `action_code` (e.g. `admin_scope_synced`, target
  the admin, ids/counts only — no PII). No new event name or schema change is required.
- If a BadaBhai-side writer is chosen, every grant/revoke is one audited
  `admin.action_performed` with the acting super_admin and the target admin/company/job ids.
- Scope change does not emit a new session; it applies on the next request. It does not change
  the existing ADR-0074 event ordering for role/deactivation facts.

### 2.6 Rollout, rollback and consequences

- **Rollout:** owner rulings (§5) → Campus contract (if Campus sync) → security review → additive
  migration → backend scope layer + route coverage → backfill/sync assignments → admin-web
  follow-up. Enforcement is always on once shipped; there is no `all`-fallback switch for Job
  Admins.
- **Existing Job Admins:** the 6 active Campus Job Admins (if approved) immediately become
  `assigned`; any without a synced snapshot see nothing until Campus sends one. This is the
  intended fail-closed state and must be sequenced with the placement team's start.
- **Rollback:** rolling back the enforcement code would re-open every company/job/payment to
  Campus Job Admins (the accepted N2 risk). If code rollback is ever needed, switch Campus SSO
  off and/or suspend the Campus-created Job Admins first. The schema rollback is safe only with
  the enforcement code rolled back and rows empty.
- **Consequences:** the ADR-0025 capability matrix remains one source of truth for verbs/data
  classes; scope is a second mandatory gate on records. Every future admin route must declare a
  scope binding or be global-only, so the build-blocker test keeps new routes from silently
  leaking to scoped admins.

---

## 3. Rejected alternatives

- **A new role per scope (e.g. `job_admin`).** Multiplies the ADR-0025 matrix, changes R1's role
  mapping, and conflates verbs/data classes with row membership. Scope is orthogonal.
- **Inferring scope from `campus_role` alone and reading assignments from Campus on every admin
  request.** Adds a synchronous dependency on Campus to every request and still needs a local
  contract/cache; BadaBhai's enforced copy is required for fail-closed availability.
- **Putting assignment lists in the id_token.** 8 KB cap, stale for the 12 h session, and claims
  must not carry authorization data that needs immediate revocation.
- **Returning `all` when a scope row is missing.** Fails open on a migration gap or data error;
  the whole point of S1/N2 is deny-by-default.
- **Filtering only in admin-web / hiding nav items.** UI is not enforcement; direct API calls
  must be denied server-side.
- **Using the shared `INTERNAL_SERVICE_TOKEN` for Campus sync.** The Campus link has its own
  guard/token, IP allow-list, rate cap and audit row (ADR-0074 §6); reuse that, not the ops token.

---

## 4. Relationship to the capability matrix (ADR-0025 Decision 3)

| Question                                   | Decision                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Does a scoped admin get a new role?        | No. Campus Job Admin remains `analyst` (ADR-0074 R1).                                                   |
| Does the capability matrix change?         | No. `ADMIN_CAPABILITY_MATRIX`, `can()`, `capabilitiesFor()` and `/admin/capabilities` stay as they are. |
| Does scope grant anything?                 | No. Scope only narrows rows; a capability is still required for the route.                              |
| Does a capability bypass scope?            | No. Even a future `ops_admin` with `assigned` scope is restricted to assigned records.                  |
| How does the UI know?                      | `GET /admin/me` adds `scope: { mode }`; capabilities stay the role list. The server re-checks both.     |
| What if a route has no faithful row scope? | It is global-only and denied to `assigned` admins; it is never left unscoped.                           |

---

## 5. Owner rulings required before build

### Owner rulings (19 Dec 2026)

- **S1 → (a) Orthogonal scope.** Role stays `analyst`; capability matrix unchanged; scope only
  narrows rows and never grants a capability.
- **S2 → (a) Campus sync.** Campus is the source of truth for Campus-created Job Admins; BadaBhai
  stores the enforced copy. BadaBhai-side assignment management is not built.
- **S3 → (a) Company and job coverage.** A company grant covers the company record, all its jobs,
  applications, credits/payments/orders; a job grant covers that job and its applications (plus
  only parent company id/name). **No global worker/candidate search, event explorer or global
  metrics in v1**; scoped applicant/timeline routes may be added later if needed.
- **S4 → (a) Only Campus-created Job Admins are scoped.** `role_source = campus` with
  `campus_role = admin`; BadaBhai-owned linked admins remain `all`.
- **S5 → (a) Campus pushes full snapshots** behind `CampusServiceGuard` with BadaBhai company/job
  ids. Campus must confirm the id mapping and initial-snapshot delivery for the existing Job
  Admins; this is a contract dependency, not assumed.
- **S6 → (a) No admin write route in v1.** Campus sync is the only writer; a BadaBhai super_admin
  gets audit/diagnostic visibility only.
- **S7 → (a) Fail-closed on deploy.** Enforcement is always on; existing Job Admins see nothing
  until their assignment snapshot arrives, sequenced with snapshots and the placement-team start.

### Follow-ups after this build

| #       | Item                             | Needed                                                                                                                                                            |
| ------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S8**  | **Security review**              | Reviewed during implementation (§7): default-deny guard, fail-closed resolution, scoped SQL predicates, no-oracle 404s, locked tables, no PII.                    |
| **S9**  | **Campus contract confirmation** | Campus confirms it can send full snapshots keyed by BadaBhai `payer` root id / `job_postings.id`, and sends initial snapshots for the existing linked Job Admins. |
| **S10** | **Admin-web follow-up issue**    | Opened as #3307 for scoped navigation/empty states using `/admin/me.scope` (CLAUDE.md §6); the server remains the enforcement point.                      |

---

## 6. Acceptance criteria (implemented in the backend)

- Every admin route has exactly one capability by existing static guards; a route without a
  scope declaration is denied to `assigned` admins by `AdminRolesGuard` (fail closed), and every
  route that opts in with `@AdminScoped` carries the corresponding data-layer predicate.
- A scoped admin sees only assigned companies/jobs (and ruled derived resources) on the scoped
  routes: `GET /admin/companies`, `/admin/companies/:id`, `/admin/payers`, `/admin/payers/:id`,
  `/admin/payers/:id/credits`, `/admin/payers/:id/payment-history`, `/admin/job-postings`,
  `/admin/job-postings/:id`, `/admin/applications`, `/admin/finance/summary`,
  `/admin/finance/ledger`, `/admin/finance/orders`, `/admin/directory/companies/summary`.
  Out-of-scope ids return the same 404 as nonexistent ids with no side effect.
- `assigned` with no grants, a failed scope read, or a missing scope table never returns global
  data for a Job Admin; `AdminAuthGuard` fails closed (503) when the scope read errors.
- Campus sync (`PUT /internal/campus/v1/admin-scopes`) is idempotent, ordered by `occurred_at`,
  rejects bad contracts, audits ids/counts only, and never stores PII.
- Non-scoped admins (`all`) keep the existing query shape and behaviour.
- The admin-web follow-up (`/admin/me.scope` rendering) is separate; the server enforces scope
  regardless of what the client renders.

---

## 7. Implementation record and security review (19 Dec 2026)

- **Schema/migration:** add `packages/db/src/schema/admin-scope.ts`, migration
  `0210_admin_scope.sql` (new tables `admin_access_scopes`, `admin_scope_grants`, RLS enabled +
  forced + four revokes, cascade FKs), registered in `schema-contract.ts` and the e2e RLS list.
  No column on `admin_users`, `payers` or `job_postings`.
- **Resolution/enforcement:** `AdminScopeService` derives `assigned` for a Campus-owned Job Admin
  from live grants (`role_source = campus`, `campus_role = admin`), honours an explicit
  BadaBhai-owned assigned header for future scoped roles, and returns `all` otherwise.
  `AdminAuthGuard` resolves the scope on every request and attaches `req.admin.scope`; a scope
  read error is a 503, never `all`. `AdminRolesGuard` rejects `assigned` admins on any route
  without `@AdminScoped` (including every global surface and every action).
- **Data layer:** mandatory SQL predicates (`admin-data-scope.ts`) are applied in the entity,
  company, payment-history, finance and directory-summary repositories. `company_id` grants
  resolve to the company root payer and cover active member logins; `job_posting_id` grants
  cover the job and its company's applications. Assigned admins with empty grants get empty lists
  and 404 details. Out-of-scope ids use the existing 404 paths, never a new oracle.
- **Campus sync:** `PUT /internal/campus/v1/admin-scopes` behind `CampusAdminEventsGuard`
  (`CampusServiceGuard` + switch bypass), strict zod body, bounded lists, future-time refusal,
  dedupe, canonical root-payer resolution, unknown target ids ignored/counted, atomic replace
  with stale ordering, one `audit_logs` row + one `admin.action_performed` (`admin_scope_synced`)
  per applied snapshot. Role changes out of Job Admin clear scope facts in the same transaction.
- **Security review checks:** capability never bypasses scope; scope never grants capability;
  missing table/grants/read errors fail closed; missing scope decorator denies by default; no
  global worker/event/candidate route is opened; actions/global routes denied by default;
  `POST /job-postings/:id/reach/widen` (AdminAuthGuard-only) explicitly denies assigned admins;
  tables are RLS-locked; sync uses the Campus guard with no new secret; no PII in new tables,
  events or audit metadata; existing unscoped query paths are unchanged.
- **Rollout:** owner applies `0210_admin_scope.sql` (single transaction, `lock_timeout='3s'`,
  retry 55P03) and records it; then deploy/merge. Until Campus sends snapshots, Campus Job Admins
  see nothing (fail closed). Roll back code only after disabling Campus SSO/suspending Job Admins.
