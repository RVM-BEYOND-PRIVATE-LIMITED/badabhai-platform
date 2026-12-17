# ADR-0074 — Campus admin single sign-on (Campus is the identity owner)

- **Status:** accepted (owner decision 15 Dec 2026; contract agreed with Campus the same day; security review 15 Dec: design blockers B1–B7 and code re-review blocker N-B1 resolved below)
- **Date:** 15 Dec 2026
- **Amends:**
  - [ADR-0025](0025-admin-ops-portal.md): OQ-3 (SSO deferred) is resolved by this ADR. The "Manage admin users" row of the capability matrix is delegated to Campus for Campus-created admins only (§4).
  - [ADR-0060](0060-admin-password-login-and-trusted-devices.md): a third first factor joins password and emailed code. The two-step gate and the trusted device are unchanged.
- **Issues:** #3240 (backend), #3241 (admin-web), #3242 (per-admin scoping, follow-up), #3243 (erasure of a Campus admin's details, follow-up)

## 1. Context

- Campus (jobs.rvmcad.org) has 11 active human admins: 4 super_admin, 6 Job Admin, 1 finance_admin. BadaBhai has 2 admins, both super_admin (production, 15 Dec).
- Owner decision: Campus admins get BadaBhai admin access by single sign-on, with Campus as the identity owner. A switch at the top of both admin sites moves between them with no second login.
- BadaBhai had no external sign-in. Admin first factors are emailed code and password. Both feed one two-step gate (`AdminAuthService.gateMfaThenMaybeMint`) before an HS256 session JWT and a Redis record exist. Every request re-reads the `admin_users` row.

## 2. Decision: the protocol

OAuth 2.1 authorization code with PKCE S256. First party, no consent screen.

1. **Start (admin-web → API, writes nothing).**
   - `GET https://admin.badabhai.ai/auth/campus/start?return_to=<path>` calls `POST /admin/sso/campus/begin`.
   - The API makes a 256-bit `state`, a PKCE verifier and a `nonce`. It returns them inside a **signed flow token**: HS256 with the admin JWT secret, `typ: admin_sso_flow` (never readable as a session), 10 min, also carrying `return_to` and the purpose.
   - Admin-web keeps the token in an httpOnly, Secure, SameSite=Lax `__Host-` cookie, then 302s to `https://jobs.rvmcad.org/admin/sso/badabhai?client_id=badabhai-admin&redirect_uri=…&state=…&code_challenge=…&code_challenge_method=S256&nonce=…`.
   - Nothing is stored server-side, so an anonymous flood of starts costs nothing and locks nobody out (review S7). The `__Host-` prefix stops a sibling `*.badabhai.ai` host planting a state (review S1).
2. **Campus.** Its own admin sign-in if needed. It refuses inactive admins and bot_readonly. It issues a single-use 60 s code only for a verified email, then 302s to the exact `redirect_uri` `https://admin.badabhai.ai/auth/campus/callback?code&state`.
3. **Callback (admin-web).**
   - It moves `code` and `state` into a short httpOnly `__Host-` cookie and 303s to a clean URL (`no-store`, no referrer).
   - The holding page's same-origin server action then finishes. The session and device cookies are SameSite=strict (ADR-0060 A3); the browser withholds them on the cross-site return, so finishing same-origin is what brings them along. They stay strict.
4. **Complete (API).** `POST /admin/sso/campus/complete {flow_token, state, code, device_token?}`:
   - The API verifies the flow token and compares its state with Campus's state in constant time.
   - It calls `POST https://jobs.rvmcad.org/api/v1/sso/badabhai/token` with JSON `{grant_type:"authorization_code", code, code_verifier, redirect_uri, client_id}`, `X-Service-Token: CAMPUS_SSO_CLIENT_SECRET` (Campus stores only its sha256) and a random `Idempotency-Key`. No redirect is followed; there is a timeout and a body cap; one retry on a network error or 5xx.
   - It verifies the returned `id_token` (§3), links or creates the admin (§4) and runs the two-step gate (§5).
5. **Outcomes:** `signed_in` | `mfa_required` (with an opaque `mfa_ticket`) | `awaiting_approval` | `refused`. A refusal is one neutral answer whatever the reason. The reason goes to the log only, as a code, never the token, code, email or name (ADR-0025 XB-H). Campus being down is a 503.
6. **`return_to`** is normalized (review S2):
   - Refused, so the default is used: control characters, backslashes, or encoded slashes or control characters; anything that doesn't start with exactly one "/".
   - Resolved against our own origin, which it must still equal. Only path and query are kept.
   - Never a sign-in route. The default is `/`, the portal home (`/dashboard` is not a page; fixed 16 Dec).

## 3. Decision: token verification (fail closed on any miss)

- **Shape.** Exactly three strict base64url segments, at most 8 KB. The signature is exactly 64 bytes (raw r‖s).
- **Header.** `alg` must be `ES256` (no `none`, no HS\*, no RS\*) and `kid` must be present. Every other header is refused, including `jku`, `x5u`, `jwk`, `x5c`, `crit`, `zip` and `enc`.
- **Keys.** From `https://jobs.rvmcad.org/.well-known/admin-sso-jwks.json`. Only `kty=EC`, `crv=P-256`, `use` absent or `sig`, `alg` absent or `ES256`, at most 20 keys. Each imported key is asserted to be EC prime256v1. Keys are cached 10 min and an unknown `kid` refetches at most once a minute. A key set not read successfully in the last 10 minutes is not used, so sign-in stops rather than trust a key Campus rotated out. Verification uses `node:crypto`, with no new dependency.
- **Claims.**
  - `iss` must equal the configured issuer.
  - `aud` must be `badabhai-admin`, as a string or a one-element array. `azp`, if present, must be the client id.
  - `exp` must be in the future (60 s skew), `iat` must not be in the future (60 s skew), and `0 < exp − iat ≤ 300`.
  - `nonce` must equal the flow's nonce and `email_verified` must be `true`.
  - `sub` is a UUID (Campus `admins.id`, never reused). `campus_role` must be one of `super_admin | admin | finance_admin`.
  - `jti`, `nonce`, `sub` and `email` are all required.
- **Single use.** `jti` is claimed with Redis `SET NX` until `exp` + 60 s, before anything is written. A Redis error is a 503.
- **Ignored.** `amr` is informational and skips nothing. `center` is not stored. The email is used only at creation and never refreshed from later tokens; identity is `sub`.

## 4. Decision: linking, ownership and roles

**Data.** Migration 0208 adds a **new table `admin_campus_links`** (one row per linked admin). No column is added to `admin_users`.
- **Why a table, not columns:** code deploys before the owner applies a migration, and `admin_users` is read with every schema column on every admin request. New columns would break every admin sign-in until 0208 was applied. With a table, every reader treats "relation does not exist" as "no links", which is the truth before the table exists.
- **Columns:** `admin_id` (PK, FK), `campus_admin_id` (uuid, UNIQUE), `role_source` (`badabhai` | `campus`), `campus_role`, `approved_at` / `approved_by`, `campus_deactivated`, `badabhai_suspended_at` / `_by`, `campus_synced_at` (the Campus clock of the last fact applied), `session_epoch`, and timestamps.
- **RLS:** ENABLE + FORCE + REVOKE, like every locked table. The backend role bypasses RLS; without that bypass `admin_users` itself would return no rows.

**Who owns what (C3):**
- **`role_source = 'campus'`** (created by a Campus sign-in): Campus owns the role and the active/deactivated state, but can never produce super_admin. BadaBhai can still suspend, stickily (below). A BadaBhai role change answers 409. The admin has no local door (§5).
- **`role_source = 'badabhai'`** (an existing admin who linked from Account, owner ruling R4): BadaBhai owns role and status. Campus facts end only that admin's Campus-born sessions.

**Role map (owner ruling R1).** Campus can never produce `super_admin`:

| Campus `campus_role` | BadaBhai role |
|---|---|
| `super_admin` | `ops_admin` |
| `finance_admin` | `analyst` |
| `admin` (Job Admin) | `analyst` |

**A later Campus promotion applies automatically** (owner ruling, 15 Dec, review S4). Every role change bumps the session epoch, so the admin signs in again and passes two-step for the new role (review B6).

**First Campus sign-in (`sub` not linked):**
- An existing BadaBhai admin with the same email → **refused** (C2: no email linking). That person links from their signed-in Account page.
- More than 50 admins already awaiting approval → refused (review S10).
- Otherwise the admin is created **`pending`** (owner ruling R2): mapped role, encrypted email and name with the email hash, no password, no second factor, and a `campus` link, in one transaction. The answer is `awaiting_approval`.

**Approval.** A BadaBhai super_admin approves once per person (`POST /admin/campus-sso/admins/:id/approve`, `manage_admins`), guarded `pending` → `active` in one transaction. The approver sees the person's name on the existing admin directory (an audited identity read). The awaiting list (`GET /admin/campus-sso/awaiting-approval`) carries ids and role codes.

**Every later sign-in:**
- A link that Campus deactivated, or that BadaBhai suspended, is **refused**. Only Campus's `admin.reactivated` undoes a deactivation (review B4), and nothing Campus sends undoes a BadaBhai suspension (review B5).
- For a Campus-owned admin, the role is refreshed from the claims before the gate, and a change bumps the epoch.
- `campus_synced_at` moves to `iat` only when newer. If an event newer than the token has already landed, the current state decides.
- `pending` → `awaiting_approval`; `suspended` → refused; `must_change_password` → refused (change the temporary password at the local door first).
- **A BadaBhai-owned admin needs two-step on and enrolled** (code re-review should-fix 2). Otherwise refused: the Campus password must never be its only factor, nor enrol a new authenticator after a reset. It signs in at the BadaBhai door until two-step is on again.

**Linking from Account (R4).**
- A signed-in admin with **two-step on** enters a **fresh authenticator code** (review S9; counted on the per-admin lockout), then runs the same round trip with purpose `link`, bound to their admin id. Linking fails if either side is already linked.
- Unlink (`role_source = 'badabhai'` only) deletes the row, which ends every Campus-born session of that admin.

**Sticky BadaBhai suspension (B5).** A BadaBhai suspend of a linked admin records `badabhai_suspended_at` and bumps the epoch, even when Campus had already suspended the row.

**Invites (review S5).** A pending Campus-created admin cannot be re-invited; the invite answers the existing value-free 409.

## 5. Decision: two-step and sessions

- **Two-step is unchanged.** A Campus sign-in is a first factor that enters `gateMfaThenMaybeMint` with a Campus origin. super_admin, ops_admin and support always need the authenticator code (ADR-0060 Amendments 2–3). analyst follows its own switch. A trusted device skips only the code. No `amr` value skips anything.
- **The ticket (review B1, S8).** After a Campus first factor, the gate issues a single-use ticket instead of the email-keyed "OTP passed" marker. Admin-web never learns the email.
  - The ticket is 256-bit, 5 min, stored only as its HMAC, and bound to the admin, the credential epoch, the link epoch, the absolute end and `return_to`.
  - The step is `POST /admin/sso/campus/mfa/verify {mfa_ticket, code, trust_device?}`, checked in this order: lockout first (peek), spend the ticket, re-check the row, both epochs and both suspension flags, then the code. One wrong code burns the ticket.
  - The email step `/admin/mfa/verify` cannot finish a Campus sign-in: no marker was set.
- **Every mint carries the origin.** The no-two-step branch, the trusted-device branch and the code branch all mint with the Campus origin (review B1). So does a password change on a Campus-born session (review B2).
- **Campus-born sessions.**
  - **Claims:** four additive JWT claims, `src:"campus"`, `cse` (the link's epoch), `csl` (the link's `linked_at`) and `sxp` (absolute end = mint + `ADMIN_SSO_SESSION_MAX_HOURS`, 12; owner ruling R3). `csl` names the link itself: an unlink deletes the row and a re-link starts a new row at epoch 0, so the epoch alone would revive an old session (code re-review N-B1).
  - **Storage:** an own Redis namespace `admin_sso_session:<sid>` (review B3: a build that predates this looks under `admin_session:`, finds nothing and refuses). The Redis record repeats `src`/`cse`/`csl`/`sxp` and must agree with the JWT.
  - **Lifetime:** Redis TTL and JWT `exp` never pass `sxp`. A refresh keeps all three, and the guard never rolls these sessions.
  - **Refused on any request when:** past `sxp`; the link is gone or replaced; its epoch moved; Campus says deactivated; BadaBhai suspended it; or SSO is off (the switch or the client secret, the same rule as the routes; a kill switch).
- **One invariant for a Campus-owned admin (review B2).** `validateAndTouch` refuses any session for it that is not Campus-born, whichever mint path produced it.
- **Local doors (C7).** For a Campus-owned admin these behave exactly as for an unknown email: neutral, nothing sent. They are the emailed code, password sign-in, forgot/reset password, the email-keyed two-step step, and setting a password from Account (409).

## 6. Decision: Campus → BadaBhai events (C9)

- **Endpoint:** `PUT /internal/campus/v1/admin-events`, behind `CampusAdminEventsGuard`.
  - The guard is `CampusServiceGuard` minus the `CAMPUS_LINK_ENABLED` switch (review B7): a deactivation lands even while the Campus link routes are off.
  - The IP allow-list, sha256 token, rate cap and audit row all apply. No new credential.
- **Body (strict):** `{event_id: uuid, event_name: admin.deactivated|admin.role_changed|admin.reactivated, sub: uuid, campus_role?, occurred_at}`. `campus_role` is required for `role_changed`.
- **Ordering:** a fact is applied only when `occurred_at` is newer than `campus_synced_at`. A **deactivation also wins a tie** (review B4). Repeats and out-of-order deliveries are harmless. An `occurred_at` more than 5 minutes in the future is a 400: it would freeze ordering for that admin.
- **Answers:**
  - 200 `{event_id, result: applied | stale | unknown_admin}`.
  - 400 on a contract error: don't retry.
  - 503 on any other database error, and 429: retry with backoff. Campus's outbox retries 5xx and 429.
  - Only "table missing" reads as `unknown_admin`.

| Event | `campus`-owned admin | `badabhai`-owned admin |
|---|---|---|
| `admin.deactivated` | active → `suspended` (pending stays pending, review N4); `campus_deactivated`; epoch+1 | `campus_deactivated`; epoch+1 |
| `admin.role_changed` | role = map(campus_role); epoch+1 | record `campus_role`; epoch+1 |
| `admin.reactivated` | clear `campus_deactivated`; `suspended` → `active` only if approved and never BadaBhai-suspended | clear `campus_deactivated` |

Sessions re-read the admin row and the link on every request, so an applied event takes effect on the admin's next request.

## 7. Events (audit)

- No new event name and no schema change. A session start is the existing `admin.session_started`.
- Every governed change is `admin.action_performed` v1 with a new `action_code` (a free string): `admin_sso_created`, `admin_sso_linked`, `admin_sso_unlinked`, `admin_campus_approved`, `admin_role_synced_from_campus`, `admin_suspended_by_campus`, `admin_reactivated_by_campus`, `admin_campus_sessions_ended`, and (#3243) `admin_details_erased`.
- **Actors:**
  - Campus-driven changes: `{system, null}`, with the target as `admin_id` and `target_id`.
  - Link and unlink: the admin themself.
  - An approval: the approving super_admin.
- The id_token, the code, the verifier, the ticket, the email and the name are never logged or evented.

## 8. Configuration

| Name | Kind | Default | Meaning |
|---|---|---|---|
| `CAMPUS_ADMIN_SSO_ENABLED` | Variable (bridged) | `false` | Off → the SSO routes 404, the status says disabled, Campus-born sessions are refused. The receiver, the local-door refusals and the session checks always run. |
| `CAMPUS_SSO_CLIENT_SECRET` | Secret (bridged) | unset | ≥32 chars. Unset → treated as disabled. Campus holds `SERVICE_INBOUND_BADABHAI_SSO_TOKEN_SHA256`. |
| `CAMPUS_SSO_ISSUER` | code default | `https://jobs.rvmcad.org` | `iss`, and the base of the authorize, token and JWKS paths. https, or http on loopback only (local test). |
| `CAMPUS_SSO_CLIENT_ID` | code default | `badabhai-admin` | |
| `CAMPUS_SSO_REDIRECT_URI` | code default | `https://admin.badabhai.ai/auth/campus/callback` | Exact. |
| `ADMIN_SSO_SESSION_MAX_HOURS` | code default | `12` | 1–24. |
| `ADMIN_SSO_MAX_PER_IP_PER_HOUR` | code default | `120` | The complete and ticket routes' own bucket. |

## 9. Rollout and rollback

**Rollout:**
1. Merge (off).
2. The owner applies 0208 and records it.
3. The owner sets `CAMPUS_SSO_CLIENT_SECRET` and sends Campus only its sha256.
4. Local stack test with Campus.
5. Campus sends one test `admin.deactivated` for an unknown sub; it must answer `unknown_admin`.
6. The owner sets the switch and reruns the deploy job.
7. Campus turns its outbox on.
8. The two BadaBhai super_admins link from Account.

**Rollback:**
- Switch off: ends every Campus-born session at once. Campus-owned admins can then sign in nowhere.
- Code rollback: an older build cannot find a Campus session (own namespace) and never names the table. It also lacks the local-door refusal, so **switch SSO off and suspend the Campus-owned admins before a code rollback**, or a Campus-created admin could sign in by emailed code into an uncapped session.
- Schema rollback: only with the switch off and the table empty.

## 10. Consequences and accepted risks

- A second identity provider now sits in front of the admin portal. Its trust is bounded:
  - Campus creates only `pending` admins, below super_admin.
  - A BadaBhai super_admin approves each person.
  - Two-step still runs.
  - Sessions last 12 h at most.
  - BadaBhai suspensions are sticky.
- **Accepted (N1).** For a linked BadaBhai super_admin, the Campus password becomes a first factor. Anyone who can reset that person's Campus password holds it. The authenticator code (or a trusted-device cookie) is then the barrier.
- **Accepted (N2, owner ruling R1).** Campus-created analysts with two-step off sign in on Campus's password alone and can read every BadaBhai company, job and payment: wider than their Campus row scope. #3242 must land before the placement team works on BadaBhai.
- **Erasure (owner ruling, 15 Dec, review S10).** A Campus-created admin's encrypted name and email stay while linked. A DPDP erasure request is handled by a super_admin action built in #3243.
  - **Status: built (#3243, 17 Dec 2026).** `POST /admin/admins/:id/erase-details` (`manage_admins`, reason required; [reference](../api/admin-erase-admin-details-api-reference.md)). In one transaction it tombstones the email hash (`erased:<random>`, which no email can hash to) and `email_enc`, clears `name_enc` and the admin's credentials (password, two-step seed, invite), suspends the admin, makes the link's BadaBhai suspension sticky and bumps its epoch, writes the reason to `audit_logs` (refused if it names the person or their email's local part) and emits `admin.action_performed` (`admin_details_erased`). The id and the link row stay. Idempotent. Campus-created admins only (`role_source = 'campus'`); any other admin is a 409. No migration.
  - **A later Campus sign-in.** The same `sub` is refused: the link is BadaBhai-suspended (§4, B5). A new Campus account for the same person is a first sign-in (identity is `sub`, §3): a new `pending` row that a super_admin approves again.
- **The flow token is signed, not encrypted.** It carries the PKCE verifier, so PKCE's protection rests on the `__Host-` httpOnly cookie staying private. Admin-web never logs it. Campus answering 401/403 to OUR client secret is an outage (503), not an admin's refusal.
- **Residual (pre-existing).** Admin-web calls the API server to server from one address, so the per-address buckets are effectively global. The SSO routes have their own bucket, and the start writes nothing.
