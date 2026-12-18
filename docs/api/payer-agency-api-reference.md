# BadaBhai Payer & Agency API — Mobile Integration Reference

> For Android engineers building the native Payer (Company) + Agency app. This document is derived from the verified backend source. Where the original extraction and the verification verdict differ, the **verified correction wins** and is called out inline.

> **Status / provenance (2026-06-29):** Generated from an adversarially-verified extraction of `apps/api` (7 of 8 areas were dedicated-verified against source). **§4.4 (Unlock/Reveal & Credits)** was reconstructed from adjacent verified areas (its dedicated verification pass is being re-run) — treat exact field names there as **provisional; confirm in staging before relying**. Source of truth is the code — regenerate this doc when endpoints change. Owner: Divyanshu (backend) + Prakash. Consumer: Rishi (Android/Flutter).

---

## 1. Overview & Environments

The Payer/Agency API is the NestJS backend (`apps/api`) that powers the self-serve Company (`employer`) and Agency (`agent`) portal (ADR-0019 / ADR-0022). Today it is consumed by the Next.js web portal (`apps/payer-web`); the Android app calls the **same** HTTP endpoints directly.

### Base URL

| Environment | Base URL                   | Notes                                                                                                                   |
| ----------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Local dev   | `http://localhost:3001`    | Backend default. Configurable via the backend's `PAYER_API_URL` (default `http://localhost:3001`).                      |
| Staging     | (deployment-specific host) | Use HTTPS. CORS allow-list applies to browser/WebView clients; native HTTP clients send no `Origin` and are unaffected. |
| Prod        | (deployment-specific host) | HTTPS only. `JWT_SECRET` must be overridden (fail-closed at boot).                                                      |

Pointing the app at an environment: make the base URL a build-config/flavor value (e.g. `BuildConfig.API_BASE_URL`). Do not hardcode. All payer/agency routes are under the `/payer/*` prefix (plus agency `/payer/agency/*`). Do **not** call the ops-only surfaces `/job-postings`, `/reach`, or `/unlocks` (those are internal/ops, not payer-authed).

Health probe: `GET /health` → `200` when Postgres + Redis are up, `503` otherwise. Unauthenticated; safe for a connectivity check.

---

## 2. Authentication (Mobile) — READ THIS FIRST

This is the most important section for the Android build.

### 2.1 The login flow (non-browser client)

The payer login is a **passwordless email-code (OTP) flow**. There is no password.

```
1. POST /payer/signup        (new account)   ─┐
   POST /payer/login/request  (existing)      ─┴─►  { status: 'code_sent', resend_in_seconds }
                                                     (code is EMAILED, never in the response)

2. user reads the code from their email inbox

3. POST /payer/login/verify  { email, code } ──►  { access_token, token_type: 'Bearer',
                                                     expires_in_seconds, payer_id, role,
                                                     is_new_payer }
   ◄── STORE access_token securely

4. every authed call:  Authorization: Bearer <access_token>
```

The email code is **REAL-ONLY** (ZeptoMail/SMTP). There is no mock code returned to the client in any environment. The user must read it from their email.

### 2.2 How the token is obtained and sent — CRITICAL

> **BIG CALLOUT — the token comes ONLY from the response body, never a cookie or header.**
>
> - `POST /payer/login/verify` returns the JWT in the **response body** field `access_token`. The backend does **NOT** send `Set-Cookie`. (The web portal stores it in an httpOnly cookie `bb_payer_token` on the server side — that is a payer-web detail and does NOT apply to mobile.)
> - On every subsequent request, send `Authorization: Bearer <access_token>`. **This is the only auth mechanism. There are no cookies for mobile.**
> - The token is an HS256 JWT with claims `{ sub: payer_id, sid: session_id, typ: 'payer', role, exp }`. **Do not parse or validate it client-side** — the server validates it. Treat it as opaque.
> - Store it in **Android Keystore / EncryptedSharedPreferences**, never plaintext `SharedPreferences` and never in logs.
> - Session TTL default is **7 days** (`SESSION_TTL_DAYS`).

### 2.3 Refresh

`POST /payer/refresh` (auth: `Authorization: Bearer <token>`, empty body) → `{ access_token, token_type: 'Bearer', expires_in_seconds }`.

- Rolling refresh: past the half-life of the session TTL, a fresh JWT is returned in the **response body** `access_token`. **Use the body token.**
- The backend ALSO sets an `x-session-token` **response header** when rolling a token — this exists for browser clients. **Mobile must ignore `x-session-token` and always use the body `access_token`.**
- **There is NO `x-session-token` REQUEST header.** `PayerAuthGuard` reads **only** `Authorization: Bearer`. Do not attempt to send a refresh token in any header other than `Authorization`.
- Refresh proactively (past half-life), not reactively. A typical interceptor: on `401`, refresh once and retry; if refresh fails, drop to re-login.

### 2.4 Logout

`POST /payer/logout` (auth Bearer, empty body) → `204 No Content`. Revokes the Redis session record (best-effort). After logout, delete the stored token locally. Note: the JWT itself remains cryptographically valid until natural expiry, but the server-side Redis lookup will fail and the guard returns `401`.

### 2.5 Resolving session on app restart

`GET /payer/me` (auth Bearer) → the payer's own account. Use this on cold start to check the stored token is still valid and to read `role`/`status`. `Cache-Control: no-store` — do not cache.

### 2.6 BIG CALLOUT — is current payer auth cookie-only? NO (verified)

The web portal uses an httpOnly cookie, which can make it _look_ cookie-only. **It is not.** The backend `POST /payer/login/verify` returns the token in the response **body**, and `PayerAuthGuard` accepts a plain `Authorization: Bearer` header (verified: `apps/api/src/payers/payer-auth.guard.ts` extracts only the `Authorization: Bearer` header). **Mobile is fully supported today with Bearer tokens — no backend change is required for the core auth flow.**

Caveats the Android dev must still honor:

- The backend does **not** read any `x-session-token` _request_ header — there is no separate refresh-token grant. The refresh model is "call `/payer/refresh` with your current Bearer, get a new Bearer in the body." If a future spec assumes an `x-session-token` request header, that is a gap that does not exist in the backend today.
- There is **no** org-member (owner vs recruiter) auth model — see §5. Each payer account is a single principal.

### 2.7 `is_new_payer` — VERIFIED CORRECTION

> `POST /payer/login/verify` returns `is_new_payer` but **it is always hardcoded `false`** (verified: `apps/api/src/payer-portal/payer-auth.service.ts` returns `is_new_payer: false`). Do **not** use it to branch onboarding UI — it never signals newness. To detect a fresh account, rely on `GET /payer/me` `status` (`pending` vs `active`) or your own first-run state. Treat `is_new_payer` as unreliable/deprecated.

### 2.8 `POST /payer/password/set` — set, change or reset the password (#2497, #3110, P-24 #3178)

Bearer-guarded. Body `{ password, current_password? }` → `204`. `password` follows the shared policy (8–128 characters, at least one letter and one digit). On success every OTHER session of the account ends (the caller's is kept), `payer.password_set` is emitted (`payer_id` only) and the security notice is emailed.

- **First password** (`GET /payer/me` `has_password: false`): `current_password` is not needed and is ignored. Unchanged since #3110.
- **Changing an existing password** (`has_password: true`): send `current_password`. Without it the answer is `400 { error: { reason: 'current_password_required' } }`. A wrong one, or one sent while the account's password attempts are paused (the same counter and window as `POST /payer/login/password`), is `400 { error: { reason: 'current_password_not_accepted' } }`. A sent `current_password` is always checked.
- **Forgot password:** for 15 minutes after `POST /payer/login/verify` opens a session (email or SMS code), that session may set a new password WITHOUT `current_password`. After that, it needs one like any other session.
- Both refusals are `400`, never `401`: the session is still good. Nothing is written before a refusal. The password values are never logged or evented.
- Additive: a client that never sends `current_password` keeps working for a first password and right after a code sign-in (the payer app's sign-up step).

---

## 3. Conventions

### 3.1 Content-Type & headers

- Request bodies: `Content-Type: application/json`.
- Authed routes: `Authorization: Bearer <jwt>`.
- No other custom request headers are required. All tenancy/IDs ride in the JWT or in the path/body. **Never send `payer_id` in body or query** (XB-A: payer identity is session-derived; a client-supplied `payer_id` is ignored/rejected on payer-authed routes).

### 3.2 Error / response envelope

The global exceptions filter returns:

```json
{
  "statusCode": 400,
  "error": { "message": "string OR nested field object" },
  "requestId": "opaque-uuid",
  "path": "/payer/...",
  "timestamp": "ISO8601"
}
```

Stack traces are never leaked; `requestId` is for support correlation.

When a route throws a structured body, the filter puts that **whole body** under `error` — nothing is lifted to the top level. A purchase `409` (#2111) therefore reads its machine-readable reason at `error.reason`, never at `reason`:

```json
{
  "statusCode": 409,
  "error": { "statusCode": 409, "error": "Conflict", "message": "…", "reason": "in_flight" },
  "requestId": "opaque-uuid",
  "path": "/payer/job-postings/…/quota-topup",
  "timestamp": "ISO8601"
}
```

Purchase `409` reasons: `price_mismatch` (#2085), `in_flight` and `no_active_plan` (#2111) — see [Purchase idempotency](#purchase-idempotency-idempotency-key) and [Price confirmation](#price-confirmation-expected_price_inr). Branch on `error.reason`; `error.message` is advice copy for humans. Do not reword the in-flight copy (`already being processed`) while payer-web builds that predate `reason` support are live — they tell the two quota top-up 409s apart by that text.

### 3.3 Status codes

| Code | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Mobile action                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 200  | Success (most GET/PATCH; auth verify/refresh)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | —                                                      |
| 201  | Created (POST creates: postings, jobs, credits, capacity, invites)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | —                                                      |
| 204  | No Content (logout)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | clear token                                            |
| 400  | Zod validation failure / bad lifecycle transition (e.g. closed job edit)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | fix request; show field error from `error.message`     |
| 401  | Missing/invalid/expired Bearer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | refresh once, retry; else re-login                     |
| 403  | Role mismatch: an employer on an agent-only `/payer/agency/*` route, or an agent on a company-posting write (`/payer/job-postings` writes, chat publish — #1885). Body: `error.message` = `"Payer role is not permitted for this resource"`                                                                                                                                                                                                                                                                                                                                                                                                                                     | check role; route agents to `/payer/agency/jobs`       |
| 403  | Org tenancy refused (ADR-0053 R3–R7; only with `PAYER_ORG_TENANCY_MODE=on`, which production runs only once the owner arms it, O-8): the caller's organization could not be resolved — e.g. in two teams, the org or its owner suspended, a role mismatch, or (ops routes) a `payer_id` that names no payer. Body: `error.message` = `"Not permitted for this organization"`, no reason given. On the plan / boost / quota-top-up routes and `GET`/`POST /payer/capacity` it is returned before any plan, boost or capacity row is read or written, and nothing is charged (on `POST /payer/capacity` a sent `Idempotency-Key` is reserved first, so a retry replays the `403`) | contact support; not retryable                         |
| 403  | `error.reason: "company_not_approved"` (#3285, only while `COMPANY_APPROVAL_GATE_ENABLED` is on): the company is not approved by an admin yet, so it cannot publish. Sent by every publish: the posting publish, resume, agency job create and resume, and a Managed Hiring order. `error.company_status` is `pending`, `rejected` or `suspended`. Nothing is written. See §3.7                                                                                                                                                                                                                                                                                                 | show "waiting for admin approval"; drafts still save   |
| 404  | Unknown **or** not-owned resource (no-oracle)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | treat as generic "not found"                           |
| 409  | Conflict. On a purchase route the body carries `error.reason` (§3.2): `price_mismatch`, `in_flight`, `no_active_plan` (quota top-up). Other 409s (lifecycle, an active boost) carry no `reason`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | branch on `error.reason`; no reason → generic conflict |
| 429  | Rate limit exceeded (fail-closed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | back off; show neutral "try again later"               |
| 500  | Server error                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | retry with backoff; surface `requestId`                |

### 3.4 No-oracle / neutral responses (privacy by design)

- **404 is byte-identical** for "unknown resource" and "belongs to another payer." Do not try to distinguish; treat both as not-found.
- **Unlock / reveal / resume-disclosure** return HTTP `200` with a neutral body `{ status: 'unavailable' }` on **every** denial branch (no credits, capped, no consent, expired, not owned, …). You get the same body regardless of reason — surface a generic "Not available right now." Never infer the deny reason.
- **Auth**: signup and `login/request` return an identical `{ status: 'code_sent', resend_in_seconds }` for new/known/unknown emails (no account-enumeration). `login/verify` failure is one neutral `401` "Incorrect or expired code".
- **Agency referral summary** suppresses counts below a k-anonymity floor (`minBucket`, default 5) to `0` — a `0` means "below floor," not literally zero. Render as `<minBucket` (e.g. `<5`).

### 3.5 Pagination

- Most list endpoints return the **full set** (no offset/cursor), newest-first by `createdAt`.
- Some lists accept `?limit=` (clamped `1–500`, default `100`); responses are bare arrays with **no `totalCount`**. There is no way to page beyond the limit today.
- The applicant feed returns **every worker who applied** (agency job: all of them, ranked; company posting: capped server-side) with **no pagination params** — virtualize long lists; escalate to backend if you need server paging.

### 3.6 Rate limits (all fail-closed; Redis down ⇒ reject)

| Scope                                   | Default                                                                | Applies to                                                                                               |
| --------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Per-IP / hour (public auth)             | `PAYER_AUTH_MAX_PER_IP_PER_HOUR` ≈ 20                                  | signup, login/request, login/verify                                                                      |
| Per-payer disclosure / hour             | `PAYER_DISCLOSURE_MAX_PER_HOUR` (default 30)                           | `POST /payer/unlocks` + reveal (shared cap)                                                              |
| Per-payer reach / hour                  | `PAYER_REACH_MAX_PER_HOUR` (default 60)                                | applicant feed reads + `GET /payer/reach/applicants` pages (one shared bucket)                           |
| Per-payer candidate search / hour       | `PAYER_CANDIDATE_SEARCH_MAX_PER_HOUR` (default 120)                    | `POST /payer/candidates/search` pages (its own bucket — never the reach budget)                          |
| Per-payer invite-mint / hour            | `AGENCY_INVITE_MINT_MAX_PER_HOUR` (default 60)                         | agency invite mint                                                                                       |
| Per-payer applicant-stage writes / hour | `PAYER_APPLICANT_STAGE_MAX_PER_HOUR` (default 600)                     | `PUT /payer/reach/jobs/:jobId/applicants/:workerId/stage` (its own bucket — never the reach read budget) |
| Per-payer follow-up answers / hour      | `PAYER_UNLOCK_OUTCOME_MAX_PER_HOUR` (default 600)                      | `POST /payer/unlocks/:unlockId/outcome` (its own bucket — never the disclosure budget)                   |
| Per-payer credit order status / hour    | `PAYER_ORDER_STATUS_MAX_PER_HOUR` (default 600)                        | `GET /payer/credits/orders/:orderId` (its own bucket — the website polls it after checkout)              |
| Global OTP sends / day                  | `PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY` (default 2000; `0` = kill-switch) | total payer email sends                                                                                  |

Per-worker protection caps also gate unlocks server-side (`UNLOCK_MAX_REVEALS_PER_WORKER_PER_DAY` default 5, `UNLOCK_MAX_PAYERS_PER_WORKER_PER_WEEK` default 10, `UNLOCK_MAX_ATTEMPTS_PER_UNLOCK` default 3) — these surface to you only as a neutral `unavailable`. The per-payer disclosure cap is **shared** across unlock + reveal + resume-disclosure.

Client: exponential backoff on `429`; honor `resend_in_seconds` on the auth flow.

---

### 3.7 Company approval gates publishing (#3285)

Owner rulings of 17 Dec 2026. Behind `COMPANY_APPROVAL_GATE_ENABLED` (default **off**: every route behaves exactly as before). With it on:

- **Who:** every company. An employer is judged on `employer_profiles.verification_status`, an agency on `agency_profiles.verification_status`, the record an admin sets with `PATCH /admin/companies/:id`. A company with no record is `pending`. A login answers to its own record and to its team's: `suspended` or `rejected` on either wins; otherwise a team login is judged on its team's record, a solo login on its own.
- **Only `verified` may publish.** A company that is `pending`, `rejected` or `suspended` can sign in, set up its profile and save drafts, but every request that would put a job live is refused **before anything is written**:
  - `PATCH /payer/job-postings/:id` with `status: "open"` (the publish). A draft edit without `status` is never refused.
  - `POST /payer/job-postings/:id/resume`.
  - `POST /payer/agency/jobs` (an agency job opens on create; there is no agency draft) and `POST /payer/agency/jobs/:jobId/resume`.
  - `POST /payer/managed-hiring/orders` (see the Managed Hiring reference).
  - On the admin side: "Publish now" of a staff draft (`POST /admin/postings/:id/publish-for-company`) and `POST /admin/postings/:id/resume` for a company or agency job. Internally, the ops route `PATCH /job-postings/:id` publishing a company's draft.
  - A resume of a posting that is not paused is still the usual `409`; the approval is checked only on a real resume.
- **The refusal** is a `403`, nested under `error` (§3.2). Branch on `error.reason`; `error.company_status` says which state the company is in:

  ```json
  {
    "statusCode": 403,
    "error": {
      "statusCode": 403,
      "error": "Forbidden",
      "message": "Your company is waiting for admin approval. You can save drafts, but you cannot publish yet.",
      "reason": "company_not_approved",
      "company_status": "pending"
    }
  }
  ```

  It is checked first, before the trade check (`posting_trade_required`), so the company is told the real reason.

- **Event:** each refusal emits `payer.publish_refused_unapproved` v1 (ids and enums only: `payer_id`, `company_kind`, `verification_status`, `action`, `target_type`, `target_id`), at most once per company, action and job per India day; the `403` is answered every time.
- **Rejected or suspended later:** the company's open jobs are **hidden** from workers and students (feed, search, detail, apply, the Campus feed). They are not closed and no row changes: the company still sees them, and existing applicants stay on its list. When an admin approves the company again, the jobs come back.
- **Campus posts** (`POST /internal/campus/v1/job-postings`) are still accepted, and wait for the admin as before.

## 4. Endpoint Reference

Conventions: request fields use the casing the endpoint expects (auth/unlock/posting bodies are **snake_case**; responses are **camelCase** for posting/job views, **snake_case** for auth/unlock/capacity payloads — matched below). Auth column states the guard and role.

### 4.1 Auth / Identity

#### `POST /payer/signup`

- **Auth:** none (public, IP rate-limited).
- **Body:** `{ role: 'employer'|'agent', email: string (≤254), org_name: string (1–200), phone?: E.164 }`.
- **Response:** `{ status: 'code_sent', resend_in_seconds: number }` (identical for new/known/unknown — no enumeration).
- **Events:** `payer.created` (once, first signup); `payer.otp_send_cap_exceeded` (global daily breach only).
- **Mobile gotchas:** Code is emailed, never returned. `org_name`/`email`/`phone` are PII — sent in the request but never echoed/eventized. 429 = IP cap.

#### `POST /payer/login/request`

- **Auth:** none (public, IP rate-limited).
- **Body:** `{ email: string }` or `{ phone: string }` (E.164, `+91…`; email wins when both are sent).
- **Response:** `{ status: 'code_sent', resend_in_seconds: number }`.
- **Events:** `payer.login_requested` (only if the contact matches an existing account; unknown → nothing emitted). A code sent by SMS emits `payer.login_requested_v2` with `method: 'sms_otp'` instead (#2754).
- **Phone sign-in by SMS (#2754, `PAYER_SMS_OTP_ENABLED`, default off):** with it on, an Indian mobile (`+91` followed by 10 digits starting 6–9) gets its code by SMS on the company DLT template **only if a company has PROVEN it** (#2754 item 3: `POST /payer/me/phone-proof`, below). The code goes to the ONE account that proved the phone (one account per proven phone), whichever other accounts also have it typed in. Any other phone never gets an SMS. A phone nobody has proven (typed at sign-up or in `PATCH /payer/me`), an unknown phone, a suspended or archived company's phone, and every phone while the proof table is not migrated get the same neutral response and no message; those companies keep email sign-in. A phone-only **sign-up** therefore gets no SMS code: a brand-new account's phone is unproven. With the switch off, a phone gets no SMS. Company SMS has its own daily ceiling (`PAYER_SMS_OTP_GLOBAL_MAX_SENDS_PER_DAY`, default 500; a breach is the same neutral 429 plus `payer.sms_send_cap_exceeded`). Arming it needs `FAST2SMS_PAYER_DLT_TEMPLATE_ID`: the deploy preflight and the boot guard both refuse the switch without it.
- **Mobile gotchas:** No enumeration — unknown contacts get the identical timing/response.

#### `POST /payer/login/verify`

- **Auth:** none (public, IP rate-limited).
- **Body:** `{ email: string, code: string (4–8 digits) }` or `{ phone: string, code }` — the same contact the request carried.
- **Response:** `{ access_token, token_type: 'Bearer', expires_in_seconds, payer_id (UUID), role: 'employer'|'agent', is_new_payer (always false) }`.
- **Events:** `payer.session_started`; an SMS-code sign-in emits `payer.session_started_v2` with `method: 'sms_otp'` instead (#2754). With SMS on, a phone signs in only the one account that PROVED it and still holds it (#2754 item 3); any other phone is the same `401`.
- **Mobile gotchas:** Token is in the **body**, not `Set-Cookie`. Failure = single neutral `401`. **`is_new_payer` is always `false` — do not branch on it** (verified correction). Single-use code (deleted on success).

#### `POST /payer/refresh`

- **Auth:** `PayerAuthGuard` (Bearer).
- **Body:** empty.
- **Response:** `{ access_token, token_type: 'Bearer', expires_in_seconds }`.
- **Events:** none.
- **Mobile gotchas:** Use the body `access_token`; ignore the `x-session-token` response header. New token carries the resolved role.

#### `POST /payer/logout`

- **Auth:** `PayerAuthGuard` (Bearer).
- **Body:** empty.
- **Response:** `204 No Content`.
- **Mobile gotchas:** Revokes Redis session (best-effort). Clear local token after.

#### `GET /payer/me`

- **Auth:** `PayerAuthGuard` (Bearer).
- **Response:** `{ id: UUID, role: 'employer'|'agent', status: 'pending'|'active'|'suspended', orgName: string, email: string, phoneLast4: string|null, orgId: UUID|null, orgRole: 'owner'|'recruiter'|null, postingOrgName: string|null, registration_complete: boolean, gstin_missing: boolean, profile_missing_fields: string[], moved_from_campus: boolean, has_password: boolean, deletion_scheduled_for?: string }`. `deletion_scheduled_for` is present ONLY while a self-serve deletion is pending during its 7-day grace window (same contract as the worker `/auth/me`; omitted, never null, otherwise).
- **Org role (#2079, additive):** `orgId`/`orgRole` are the caller's CURRENT active org membership, read from `payer_members` on every call (never from the token). `null` = no active membership → treat as least privilege (`recruiter`). This is the authoritative read for UI owner affordances; the server enforces owner-only routes itself.
- **`registration_complete` (compulsory registration, additive):** whether the caller's COMPANY has a company record (checked on the tenant, so a team member inherits the company's record). `false` means the portal holds the login at the registration step: while `COMPANY_PROFILE_GATE_ROLLOUT` is on for the company, every portal route but the registration path answers `403 { code: 'company_profile_incomplete' }`. Branch the post-login onboarding redirect on this field (see `POST /payer/company-profile`), not on `is_new_payer`. A company **moved from Campus** (#3121) reads `true` even with no record: it is never held.
- **A joined team member is registered (#3178, every tenancy mode):** a payer who has no company record of their own but is an active member of another org's team reads `registration_complete: true` once the inviting company has a record or moved from Campus, with an empty `profile_missing_fields` and `gstin_missing: false` (the company-details reminder is the owner's, whose record it is). This holds while `PAYER_ORG_TENANCY_MODE` is still `off`/`shadow`, where the tenant is the login itself; the read never changes the tenant, and any error keeps the payer's own standing.
- **`profile_missing_fields`, `gstin_missing`, `moved_from_campus` (#3121, the company-details reminder, additive):** for a REGISTERED company (moved from Campus or not), the compulsory registration fields its record still lacks, named as the registration body names them, in form order: `gst_number`, `phone`, `contact_person`, `hq_city`, `hq_state`, then `industry` + `company_size` (company) or `agency_type` (agency), plus `terms_accepted` while the company has not accepted the Terms of Service and Privacy Policy. Empty when complete, and empty when the company is not registered (the registration form asks for everything). `gstin_missing` = the list includes `gst_number`. Remind the company once each time it opens the app until the list is empty; NEVER block it. Save fields with `PATCH /payer/company-profile` and the terms with `POST /payer/company-profile/terms`. `moved_from_campus` is for the reminder's wording only.
- **`has_password` (additive):** whether this login has a usable password. `false` for an account that never set one (every self-serve web signup before the password step shipped) and for a TEMPORARY password, which cannot open a session until it is replaced. The web uses it to choose "Create a password" vs "Change password". The password, its hash and its age never appear here.
- **`postingOrgName` (ADR-0053 O-10, PAY-DB-01 P3, additive):** the organisation name a posting this payer publishes carries — their **tenant's**. For a team member, once org tenancy is `on`, it is the org founder's company name; for everyone else, and for every payer while tenancy is `off`, it equals `orgName`. **Prefill the posting form's `org_label` from `postingOrgName`, not from `orgName`** (`orgName` is the person's own account label; the AI chat publish already stamps the tenant's name). `null` only when tenancy refuses the payer (`on`, e.g. their org's founder is suspended), who can then publish nothing. Read in the same per-request resolution as `orgId`/`orgRole` (one membership read; one extra primary-key read of the founder's name for a team member). Never logged or evented.
- **Events:** none.
- **Mobile gotchas:** Self-scoped only. Phone is masked to last 4 (`phoneLast4`); raw E.164 never returned. `Cache-Control: no-store` — do not cache.

#### `PATCH /payer/me`

- **Auth:** `PayerAuthGuard` (Bearer).
- **Body:** `{ orgName?: string (2–120 graphemes), phone?: E.164 }` — at least one field; `.strict()` rejects unknown keys and any `email`/`role`/`status`/`payer_id`.
- **Response:** same shape as `GET /payer/me` (including `postingOrgName`: an org founder who renames their org gets the new name back, and their teammates read it on their next `GET`).
- **Events:** `payer.account_updated` (carries `changed_fields` = field **keys** only, never values).
- **A new phone starts unproven (#2754 item 3):** changing `phone` drops the account's phone proof in the same write, so the new number cannot sign in by SMS code until the company proves it again (`POST /payer/me/phone-proof`). Saving the same number again keeps the proof. A real change also emails the account's own address the security notice used for password changes ("The phone number on your BadaBhai account was changed"; no number in it); a phone-only account gets none.
- **Mobile gotchas:** `email`/`role`/`status` are immutable. Empty patch → `400`. `no-store`.

#### `DELETE /payer/me` · `POST /payer/me/delete` · `POST /payer/me/delete/cancel` (#3180, P-09)

Real self-serve payer account deletion, mirroring the worker flow's grace window (ADR-0031 shape):

- **Auth:** `PayerAuthGuard` + `PayerCompanyProfileGuard` (Bearer). Identity is the guard's `payer.id` only — no body id/payload; a missing/unknown payer answers the neutral `404` used by `GET /payer/me`.
- **`DELETE /payer/me` (alias `POST /payer/me/delete`)** schedules the deletion 7 days from now (`ACCOUNT_DELETION_GRACE_DAYS`) and returns `200 { scheduled_for: string }` (ISO-8601 due time). IDEMPOTENT: repeating it while pending returns the SAME due time and never extends the clock. Emits `payer.deletion_scheduled` (`payer_id`, `scheduled_for`). `Cache-Control: no-store`.
- **`POST /payer/me/delete/cancel`** cancels a pending deletion during grace, returning `200 { cancelled: boolean }` (`false` when nothing was pending — idempotent no-op). Emits `payer.deletion_cancelled` (`payer_id` only) only when it actually cancelled. During grace the account stays `active` so the payer can sign in and cancel; `GET /payer/me` carries `deletion_scheduled_for`.
- **Sweep:** the hourly account-deletion sweep erases payers whose `payers.deletion_scheduled_at <= now` through the same erasure service (sessions revoked first, solo org removed, `payer.account_deleted` event emitted, company logo swept). A shared-team owner still gets `409` at erasure time — remove or transfer the team first.
- **Public web address:** `https://badabhai.ai/delete-account` (static page on the public marketing site).

#### `POST /payer/company-profile` · `GET /payer/company-profile` (self-serve company registration, job-portal parity)

The caller completes their OWN company record after signup (or edits it later). Employer writes `industry`/`company_size`/`hiring_locations`; agency writes `agency_type`/`operating_cities`/`recruiter_count`; both write GSTIN (OPTIONAL since #3178: absent, `null` or blank registers the company without one; a GSTIN that is given must be well formed), company phone (compulsory, E.164), contact person (compulsory), HQ city/state (compulsory), plus optional address/website/company email, and `terms_accepted: true` (gate, not stored — the completion event is the proof). `verification_status` is NOT accepted (stays `pending` until an admin verifies).

- **Auth:** `PayerAuthGuard` (Bearer) + company-profile gate (always passes its own route — this IS the registration path). The id is the guard principal only; a valid employer body on an agency account (or vice versa) is `400`.
- **GSTIN uniqueness:** `409` when the GSTIN is already registered (globally, across employer and agency records). GSTINs are public registry data, so no oracle is created. A registration without a GSTIN is checked for nothing, stores none and never clears one already on file; its event does not name `gst_number`. Its invoices are issued without a buyer GSTIN (the invoice reads only the billing details, below).
- **Response:** non-PII fields in full, plus `contact` — the company's OWN details: `{ gst_number, company_phone_last4, company_email, contact_person, address }`. This is the owner reading their own record (the `GET /payer/me` self-view posture): the company phone is MASKED to its last four digits, everything else is returned as stored, and a ciphertext that does not decrypt fails closed with a generic `404` rather than leaking internals. `has_gstin` / `has_company_contact` stay for older clients. `GET` returns `{ has_profile: false, ...nulls, contact: null }` when no record exists yet (never 404 — a missing record is the normal pre-registration state).
- **`PATCH /payer/company-profile` — the EDIT path.** Partial by construction: every field is optional and only the fields SENT are written, so correcting the HQ city never means re-typing the GSTIN, the phone and the contact person. `terms_accepted` is NOT part of an edit (acceptance is the one-time registration gate). `gst_number: null` (or blank) removes the GSTIN on file (#3178). An empty body is a `400`, the other kind's fields are a `400`, a GSTIN held by another company is a `409`, and editing before registering is a `409` — except for a company moved from Campus with no record, whose first edit creates it (#3121). Emits the same `payer.company_profile_completed` with the changed KEYS.
- **Events:** `payer.company_profile_completed` (actor = the payer; `changed_fields` keys only, never values), in the same transaction as the write. Registration also emits `payer.terms_accepted` (`source: "registration"`, one per company).
- **`POST /payer/company-profile/terms` (#3121) — accept the terms from the reminder.** Body `{ "terms_accepted": true }` (anything else is a `400`). Answers `{ terms_accepted: true }` and emits `payer.terms_accepted` (`source: "reminder"`, one per company, repeat calls are no-ops). For a company moved from Campus or registered before acceptance was recorded; never a block.
- **Compulsory step:** while `COMPANY_PROFILE_GATE_ROLLOUT` (`off`/`pilot`/`on`, default `off`) is on for the company, a company with NO record gets `403 { code: 'company_profile_incomplete', message }` on every portal route but the registration path itself (`company-profile`, `me`, `logout`, `refresh`, `password/set`, `phone-proof`, theme, `invites/accept`, QA delete). Completeness is read on the tenant: an invited recruiter passes as soon as the company they joined has a record. Branch the post-login redirect on `GET /payer/me` `registration_complete`, and bounce any `company_profile_incomplete` back to onboarding.
- **Team members pass in every tenancy mode (#3178):** a caller with no record of their own who is an active member of a registered team (or of a team moved from Campus) passes the gate, also while `PAYER_ORG_TENANCY_MODE` is `off`/`shadow`. An invitee who has not accepted yet is not a member: accept first (`invites/accept` is exempt), then the gate lets them through. A failed team read holds the caller (fails closed).

#### `GET /payer/me/phone-proof` · `POST /payer/me/phone-proof` · `POST /payer/me/phone-proof/verify` (#2754 item 3)

The signed-in company proves the phone on its account, so that phone signs it in by SMS code. One account per proven phone.

- **Auth:** `PayerAuthGuard` (Bearer), `employer` and `agent` alike. The account is the token's; no id in the path or body. The two `POST`s carry the per-IP cap of the public sign-in routes.
- **The switch:** all three routes are a plain `404` while `PAYER_SMS_OTP_ENABLED` is off.
- **`GET /payer/me/phone-proof`:** **Response:** `{ proven: boolean }`. `true` only while a proof names the account's CURRENT phone; `false` for no phone, a phone not yet proven, a phone changed since its proof, and while the proof table is not migrated (never a `503`), so the screen simply offers to prove the number. A read: no per-IP cap, no events.
- **`POST /payer/me/phone-proof`** (no body): sends a code by SMS to the account's CURRENT stored phone (company template). **Response:** `{ status: 'code_sent', resend_in_seconds: number }`. The same bounds as an SMS sign-in code: a resend cooldown, the per-number hourly cap (shared with sign-in codes to that number) and the company-SMS daily ceiling (`429`, plus `payer.sms_send_cap_exceeded`). `409 { reason: 'no_phone_on_account' }`: add a phone with `PATCH /payer/me` first. `409 { reason: 'phone_not_provable' }`: only an Indian mobile (`+91`, 10 digits from 6–9) can be confirmed by SMS. `502`: the SMS could not be sent; retry. `503`: Redis down, or the proof table not migrated yet (no SMS goes out).
- **`POST /payer/me/phone-proof/verify`:** body `{ code: string (4–8 digits) }`, `.strict()`. **Response:** `{ status: 'proven' }`. `401` wrong or expired code (one message). `429` too many attempts. `409 { reason: 'phone_changed' }`: the phone changed after the code was sent; request a new one. `409 { reason: 'phone_linked_to_another_account' }`: another BadaBhai account already holds this phone's proof; the company contacts support, who move it by hand. `503` Redis or the table. **Send an `Idempotency-Key`**: a retry with the same key replays the first answer (the code is single-use, so a re-run would otherwise answer `401` to a company whose phone was in fact proven). A duplicate while the first is still running is `409 { reason: 'in_flight' }`.
- **A proof code is not a sign-in code**, and a sign-in code is not a proof code: each fails the other door with the same `401`.
- **Events:** `payer.phone_proven` v1 (`payer_id`, `method: 'sms_code'`) on a successful verify, in the same transaction as the proof. Never the number, its hash or the code.
- **Mobile gotchas:** `no-store` on all three. Read `GET /payer/me/phone-proof` to decide whether to show "Confirm your number" (a `404` means the switch is off: show nothing). After `PATCH /payer/me` changes the phone, `proven` goes back to `false` and the company must confirm again.

#### `GET /payer/me/display-prefs` · `PATCH /payer/me/display-prefs` (#2819)

The login's own theme, saved on the server so payer-web and the payer app agree. Full reference (all three realms): [`display-prefs-api-reference.md`](./display-prefs-api-reference.md).

- **Auth:** `PayerAuthGuard` (Bearer) only — `employer` and `agent` alike. Its own path, so it never collides with `GET`/`PATCH /payer/me`.
- **Whose row:** the token's LOGIN (`payers.id`), a personal preference: two teammates keep two themes. No id is read from a path or the body.
- **Body (`PATCH`):** `{ theme: 'light'|'dark'|'system' }`, `.strict()` — any other key (a `payer_id`, anything) or an empty body → `400`.
- **Response (both):** `{ theme: 'light'|'dark'|'system', theme_open: boolean }`. No stored row → `light`. `PATCH` returns the resulting prefs; the same theme again writes nothing.
- **The switch (`THEME_ROLLOUT`, #2820):** closed for this login (`off`, or `pilot` and the company is not listed by its tenant key) → `GET` answers `{ theme: 'light', theme_open: false }` whatever is stored, and `PATCH` a plain `404` that writes nothing; the stored choice waits for the pilot. A team member inherits the company's pilot place under `PAYER_ORG_TENANCY_MODE=on`; a tenancy refusal closes the theme, never a `403`. Before migration 0165: the same closed answers, never a `500`.
- **Events:** one `display_prefs.changed` v1 per real change (`subject_kind: 'payer_user'`, the login id, `from`, `to`); none for a `GET` or a repeat.
- **Mobile gotchas:** **`theme_open: false` → show no theme choice and use light** (also on any non-`200` `GET`). A `404` on `PATCH` means the switch closed: fall back to light. Printed output stays light. `no-store`.

### 4.2 Job Postings (Company / Employer)

> Payer-owned postings live under `/payer/job-postings`. Ownership is enforced from the session; unknown-or-foreign IDs return a neutral `404`.
>
> **Employer-only writes (#1885, owner ruling 2026-10-01).** Agencies post agency jobs to `/payer/agency/jobs` (§4.6), never company postings. Every WRITE here — `POST /payer/job-postings`, `PATCH /payer/job-postings/:id` (edit + publish), `POST …/:id/close`, `…/pause`, `…/resume`, `…/plan`, `…/boost`, `…/quota-topup` — and the AI chat `POST /payer/job-posting-chat/sessions/:id/publish` require `PayerRoleGuard` role=`employer`. An `agent` session gets `403` with the same body an employer gets on an agent-only route (`"Payer role is not permitted for this resource"`); the role check runs before validation and ownership, so the refusal is the same for any posting id. The READS (`GET /payer/job-postings`, `GET /payer/job-postings/:id`) stay open to both roles: a `job_postings` row an agent account created before the ruling is **read-only** for it (list/detail, and applicants via `/payer/reach`), and every write on it is refused. No rows were changed. The `/job-postings` (no `/payer`) routes are **OPS-ONLY, unauthenticated alpha** — do **not** call them from mobile (see appendix).

#### `POST /payer/job-postings`

- **Headers:** `Idempotency-Key?: string` (#3180, P-60). Optional, backward compatible: a retry after a timeout carrying the same key and the same body replays the first answer (the same posting, `201`) and creates no duplicate; the same key with a different body is `422` `error.reason: "idempotency_key_reused"`; a duplicate while the first is still running is `409` `error.reason: "in_flight"` (`"This job posting is already being created; check your postings before trying again"`). Scoped per session payer (`payer_idem:job_create`). Without the key the old behaviour is unchanged.

- **Auth:** `PayerAuthGuard` + `PayerRoleGuard` role=`employer` (Bearer); session-scoped. Agent → `403`.
- **Body:** `{ org_label: string, role_title: string (1–200, screened), location_label?: string, description?: string (1–2000, screened), vacancy_band?: '1'|'2-5'|'6-10'|'11-25'|'25+' | vacancies?: positive int, city?: string (1–80, screened as a place), area?: string (1–120, screened as a place), pay_min?: int, pay_max?: int, pay_type?: 'in_hand'|'gross'|'ctc', min_experience_years?: int, max_experience_years?: int, shift?: 'day'|'night'|'rotational', needed_by?: 'immediate'|'soon'|'flexible', benefits?: string[] (≤12 × ≤80 chars, screened), requirements?: string[] (same caps), role_kind?: RoleKind, match_skill_ids?: 'mskill_*'[], unticked_related_ids?: 'mskill_*'[] }` — **exactly one** of `vacancy_band` / `vacancies`. No `payer_id`/`created_by` (session-stamped).
- **Response:** the full posting row — **snake_case on the wire** (`JobPostingApi`), including `city`, `area`, `pay_min`, `pay_max`, `pay_type`, `min_experience_years`, `max_experience_years`, `shift`, `needed_by`, `benefits`, `requirements`, `role_kind`, `match_skill_ids`, `reach_skill_ids`, `unticked_related_ids`, `status: 'draft'`, `created_at`, `updated_at`, `closed_at: null`. (This line used to list camelCase keys; the API has always returned snake_case here.)
- **Events:** `job_posting.created` (actor `payer`; payload — `vacancy_band`, `status`, `has_location`, `has_description`, and `role_kind` (the closed enum value, or `null`) — never free text).
- **Atomic create (#1928).** The posting row and its `job_posting.created` commit in one transaction. If the event cannot be written, the request fails (`5xx`) and **no posting exists**, so a retry cannot leave a duplicate behind. The AI chat publish (`POST /payer/job-posting-chat/sessions/:id/publish`) uses the same create. When that create fails, the conversation goes back to its live status, and publishing it again creates exactly one posting.
- **Mobile gotchas:** Send `vacancies` as a **raw integer**; the backend derives the band. `org_label` is the session org: prefill it from `GET /payer/me` `postingOrgName` (ADR-0053 O-10; it equals `orgName` while org tenancy is `off`, and is the org founder's company name for a team member once it is `on`); never collect raw company PII. The server never overrides a client-sent `org_label`. Free-through-launch — **no price/quota in the body**. `201`.
- **#1645 (2026-09-22) — the create used to accept only the first six keys and answer `201` anyway.** Everything else was stripped silently by Zod. Because `match_skill_ids` was among the dropped fields the row's reach set stayed empty, publish skipped materialization, `job_reach` got no rows, and **the posting reached no worker at all** while the company saw a success state. The payer app worked around it with an immediate follow-up `PATCH`; **that workaround can now be deleted.**
- **Worker-visible free-text screen (#1823 B3).** Workers see `role_title` as the card title and `description` verbatim, on the feed, search and job detail. So both run the agency job's write-time screen: phone/email, legal-entity company name, and link. The `benefits` / `requirements` chips already ran it. This applies on `POST`, on `PATCH` (both `/payer/job-postings` and the ops `/job-postings`) and on the chat publish. A hit is a `400` that names the field and never echoes the value. The messages are the agency job's: `remove contact details from the title` / `title must not contain a company name` / `title must not contain links`, and the same three with `description`.
  - The screen runs at write time only. A row stored before it keeps its text until an edit resends the field, and that edit is screened. A client that always resends `role_title` (payer-web's edit form does) gets a `400` until the title is fixed.
  - **The AI job-posting chat runs the same screen on every turn (#1911, #1921), not only at publish.** A refused `role_title` or `description` is dropped from the draft, and so is each refused `benefits` / `requirements` chip. The field is re-asked in that turn's `reply_text`. The reply names the field and the reason (contact details, a company name, website links) and never quotes the text. On that turn `asked_question_id` is the field (`role_title` / `benefits` / `requirements` / `description`), `draft_ready` is `false`, and a `draft_ready` session goes back to `active`. When the field is asked from the start, `suggested_replies` is the question bank's benefits options on a `benefits` re-ask and `[]` on the other three. Publish keeps its screen, so a draft stored before #1911 / #1921 can still `400` there until the payer's next message re-asks it.
    - If the field held a clean value before that turn, the value is kept rather than dropped. This is the usual case for the description: after the wrap-up, any later message is taken as a new description. The reply then says the earlier value is still in the draft, and that replying `no` keeps it. Any other answer replaces it.
    - A chip list loses only its refused chips; the clean ones stay in the draft. When some are left, the reply says the rest are still in the draft and asks for any others: `no` keeps the list as it is, and any other answer is added to it. `suggested_replies` is then the benefits options the list does not already hold, followed by `No` (just `["No"]` for requirements). Tapping `No` keeps the list. A typed "no more" or "that's it" is not read as no and is added as a chip. When none are left, the field is listed in `missing_fields` again and asked from the start.
    - A list re-asked at the wrap-up takes the one answer that follows. The wrap-up after it gives later messages back to the description. Limit: if the interview wrapped up on its ask ceiling before the description was ever asked, later messages still go to the topic asked last, and that can be a list.
    - A client must take `draft_ready: false` as sent on a non-blocked turn. payer-app latches readiness, so it keeps Publish enabled on a re-ask (#1920). payer-web reads it fresh on every turn.
  - Not a hit (#1914): a `co-` compound (`and co-ordinate`, `& co-workers`, `and co operative`, `co.ordinator`) is not a company name, and the degrees `B.Com` / `M.Com` are not links. `Sharma & Co` / `Sharma and Co.` / `Sharma Co.-Pune`, the co-operative names `Cosmos Co.op. Bank` / `Shanti Co. Operative Housing Society`, and any other host (`acme.com`, `x.in`) still are. One dotted co-op form is a place, not a firm (#1970): a co-operative industrial estate (`Gokul Shirgaon Co. Op. Industrial Estate`, `Co.op Indl. Estate`). Every other co-op tail (bank, society, dairy, store) and an estate written with a suffix (`… Estate Ltd`) are still refused. The price: a `& Co` / `and Co` firm glued to any dash (`Sharma & Co-Pune`, `Sharma & Co—Pune`) or followed across a space by a listed compound word — worker(s), operation / operative / operate, op, curricular, ordinat…, `2 weld` / `2 gas` (`Sharma & Co workers chahiye`) — passes, and so do the bare hosts `b.com` / `m.com`, with or without a path, port or query. The same helpers back the companion career-answer `named_employer` gate, the skill certifier's org and link walls and the general-form brief's organisation and link walls, so the narrowing applies there too.
  - A seven-digit run in the title, such as a dated job code, is now a `400`. The agency title has always behaved this way. This reverses ADR-0012 §(c) for `role_title`; see that ADR's 2026-10-01 addendum.
  - `org_label` and `location_label` stay unscreened. They are the company's own name and site label, and no worker read selects them.
  - **`city` and `area` run the same screen as places (#1848).** Both reach the worker card and job detail verbatim. They are screened on `POST`, `PATCH` and the chat publish here, and on the agency job routes (§4.6). Messages: `remove contact details from the city` / `city must not contain a company name` / `city must not contain links`, and the same three with `area`. One difference from the text fields: a pincode beside a sector, phase or plot number (`Sector 63 201301`, `MIDC Phase 2 411026`) is **not** refused as a phone number. The phone/email check is waived only when the value contains no `@`, has fewer than ten digits in total, contains a six-digit pincode standing alone between spaces, commas or the value's ends, and still passes the phone/email check once the pincode is removed. A 10-digit mobile, an 11-digit landline and an email are still refused, pincode or not. The company-name and link checks are unchanged. A co-operative industrial estate passes in any spelling, dotted (`Co. Op. Industrial Estate`, since #1970) or hyphenated (`Co-op` / `Co-operative`). A dotted housing society (`Shanti Co. Operative Housing Society`) is still refused as a company name; the owner ruled estates only.
  - Write-side only, like the other fields. A stored `city` / `area` is re-screened only when a write resends it. payer-web's edit form resends both, so a stored value the screen refuses must be corrected before that form can save. payer-web's own client-side check does not yet apply the pincode waiver, so the pincode forms above still fail in the form until it does.
  - The chat's per-turn screen does not cover `city`, so a refused `city` in a chat draft is first reported at publish (`400`, path `city`).
- `pay_type` (#1648) states what the ₹ band MEANS. **Omit it rather than guess** — `NULL` renders the band with no pay-type pill, and there is no server-side default.
- `unticked_related_ids` is now **persisted on the draft** (migration 0121), so unticks chosen on the create form survive to publish. `reach_skill_ids` remains server-resolved and is never accepted from a client (Policy 10).
- **`role_kind` (migration 0131, 2026-09-29) — the posting's ROLE.** `RoleKind` is exactly one of the 21 declared worker-side roles:
  `'cnc_turner'|'vmc_milling'|'cnc_grinding'|'cam_programmer'|'cad_draughtsman'|'conventional_machinist'|'tool_die_maker'|'welder'|'sheet_metal_worker'|'press_operator'|'painter_coating'|'fitter'|'maintenance_technician'|'industrial_electrician'|'assembly_line_worker'|'quality_inspector'|'injection_moulding_operator'|'mould_die_maker'|'blow_moulding_operator'|'rubber_moulding_operator'|'plastic_process_technician'`
  (`TRADE_FORM_KINDS_ALL` in `@badabhai/types`; display labels in `JOB_ROLE_LABELS` / `jobRoleLabel()`).
  - **Display / classification only** (ADR-0036 addendum 2026-09-29): it is **never a match input** — sending `role_kind` without `match_skill_ids` still reaches nobody — and, since the owner ruling of 2026-10-05 ([ADR-0024 addendum](../decisions/0024-worker-visible-job-fields-pii.md)), it reaches the worker card **as a role illustration only** (`/feed` and job detail; not `/jobs/search`), never as text.
  - Optional, **no default**: omitted stores `null` ("no role picked"). A chat-published posting always has `role_kind: null`.
  - **Errors:** anything outside the 21 (a trade key such as `cnc_operator`, a display label such as `"Welder"`, free text) → `400`; an explicit `role_kind: null` → `400` (unset with `clear`, see PATCH).
  - **Deploy note:** an API older than migration 0131 strips this key silently (Zod), so clients must not ship a role picker ahead of the API.

#### `GET /payer/job-postings`

- **Auth:** `PayerAuthGuard` (Bearer). Any role. Scoped to the caller's own rows; for an agent those all predate #1885 and are read-only.
- **Query:** `status?: 'draft'|'open'|'closed'`.
- **Response:** array of posting rows (own only), newest-first, limit 100.
- **Mobile gotchas:** Rows include `orgLabel`/`description` at REST; do not display raw company labels you didn't collect — treat as faceless. No applicant count in this projection.

#### `GET /payer/job-postings/:id`

- **Auth:** `PayerAuthGuard` (Bearer). Any role.
- **Response:** posting row, or neutral `404` (unknown OR not-owned).

#### `PATCH /payer/job-postings/:id`

- **Auth:** `PayerAuthGuard` + `PayerRoleGuard` role=`employer` (Bearer). Agent → `403`.
- **Body:** every field `POST` accepts (see above), all optional, plus `status?: 'open'` — at least one field; `status` may only be `'open'` (publish draft→open). No `org_label`/`payer_id`.
- **Response:** updated posting row.
- **Events:** `job_posting.updated` (changed-field **keys** only; publish surfaces as `status` in keys). Keys added 2026-09-22: `area`, `experience` (ONE key for both ends of the window, as `pay_band` is one key for `pay_min`+`pay_max`), `pay_type`, `benefits`, `requirements`. Key added 2026-09-29: `role_kind` (its own key — a role change is never reported as `match_skills`). Additive enum widening — every shipped payload still validates, no version bump.
- **Ordering is re-checked against the STORED row**, so a one-sided edit (`pay_max` alone) that would invert the band or the experience window is a `400`.
- **#1652 (2026-09-22) — `clear: [...]` unsets a field.** The contract used to be value-or-absent, so a payer could overwrite a wrong pay band or shift but never REMOVE it, and the stale wage stayed on the worker card. Send `{ "clear": ["pay_min", "shift"] }` to store NULL. Clearable: `location_label`, `description`, `city`, `area`, `pay_min`, `pay_max`, `pay_type`, `min_experience_years`, `max_experience_years`, `shift`, `needed_by`, `benefits`, `requirements`, `role_kind` (0131).
  - **`role_kind` edits:** `{ "role_kind": "welder" }` sets it (`changed_fields: ["role_kind"]`); `{ "clear": ["role_kind"] }` stores `null`; re-sending the stored value, or clearing an already-null role, is no change (`400 no effective changes` if nothing else changed); an unknown value or `null` is a `400`.
  - **A field that is both set and cleared is a `400`**, naming the field — not a precedence rule. Resolving it silently would mean one of the two things you asked for did not happen.
  - **Clearing one end of a band is legal** (`clear: ["pay_min"]` keeps `pay_max`). The ordering re-check runs against the RESULT, so it does not compare against the value you are erasing.
  - **`clear: ["benefits"]` stores NULL, `benefits: []` stores an empty list.** Different values: "never stated" vs "stated: none". The client renders them differently.
  - Clearing a field that is already NULL is not a change; if nothing else changed you get the usual `400 no effective changes`.
  - `org_label` / `role_title` / `vacancy_band` / `status` and the skill sets are **not clearable** — the closed set is what keeps `clear` away from a NOT NULL column or the server-resolved reach set.
- **Mobile gotchas:** Lifecycle: `draft→open` publish only; `closed` is terminal (editing a closed posting → `400`/conflict). No-op edits rejected. Closing is a **separate** endpoint.
- **#3285 — company approval.** With `COMPANY_APPROVAL_GATE_ENABLED` on, `status: "open"` from a company that is not approved by an admin is a `403` with `error.reason: "company_not_approved"` and nothing is written (§3.7). Draft edits are unaffected.
- **#2635 (2026-11-04) — matching runs only for the 16 postable trades.**
  - **A live job needs a trade.** `status: 'open'` on a posting whose `role_kind` (stored, or set in the same PATCH) is not one of the 16, or changing / clearing the `role_kind` of a posting that is already `open` or `paused` to a non-16 value, is a `400` with `reason: "posting_trade_required"` (message `"a live job must name one of the 16 trades"`), nested under `error`. Nothing is written. Branch on `reason`. A draft may change its role freely; an edit that leaves the role alone is never refused.
  - **A 16-trade posting's skills come from its trade.** On create, edit, publish and unpause the server keeps the trade's own `mskill_*` (always) plus every sent id that trade owns, and **drops** the rest — never a `400`. A sent id outside the closed vocabulary is still a `400`. `max_skills_per_posting` counts the ids the client sent (the base skill the server adds is free) and is checked before the write.
  - **Related reach stays inside the 16.** A Fitter job never reaches plumbers; a VMC job never reaches CNC setter / general operators.
  - **Events:** `job_posting.match_skills_scoped` v1 (ids only: `role_kind`, `trigger`, `kept_skill_ids`, `dropped_skill_ids` = requested ids the trade does not own), emitted only when something was dropped.
  - **Ops routes:** the publish / live-role gate is company-only, but an ops posting with a 16-trade `role_kind` is scoped the same way. Ops / agency postings with no 16-trade role resolve exactly as before.
  - **`POST /payer/match/reach-preview`** keeps related reach inside the 16 and takes an optional `role_kind`; send it so the preview scopes the posted ids exactly as publish will.

#### Who sees a posting — audience and RVM targeting (#2746)

Behind the `job_audience` switch (`JOB_AUDIENCE_ROLLOUT`: `off` | `pilot` | `on`, read per company by its tenant key). **Default `off`.**

- **Body fields** on `POST /payer/job-postings` and `PATCH /payer/job-postings/:id` only:
  - `audience?: 'badabhai_workers' | 'rvm_students' | 'both'`. Omitted on create = `badabhai_workers`.
  - `rvm_branch_ids?: int[]` (RVM location ids, positive, ≤ 50) and `rvm_course_ids?: string[]` (Scheduler course ids, 1–64 chars, ≤ 100). `[]` = every branch / every course. Stored sorted and de-duplicated.
  - Not clearable through `clear`. An audience-only `PATCH` body is a real edit.
- **Switch off for the company:** the three fields are **ignored**, as an unknown key always was. They are never an error: an audience-only `PATCH` gets the usual `400 no effective changes`. The switch gates the capability only. A posting that already stores an RVM audience keeps it and is shown with it, whatever the switch says.
- **Not on any other surface.** The ops `POST`/`PATCH /job-postings`, the admin edit (`PATCH /admin/postings/:id/edit`) and the AI chat publish strip the fields. Their postings keep the stored audience, which is `badabhai_workers` for every chat-published job.
- **Who may:** employer accounts only (`PayerRoleGuard`). An `agent` session gets the house `403` (`"Payer role is not permitted for this resource"`) on every write and on `audience-options`. An agency job's twin is pinned to `badabhai_workers` by a database CHECK.
- **Validation (`400`, reason in `error.reason`):**
  - `targeting_needs_rvm_audience`: non-empty targeting with an audience that has no RVM part (stored or sent).
  - `targeting_option_not_offered`: an id that is not an **active** option of its kind. The message names the ids, which are reference ids, never personal data. An id the posting already holds stays valid after Campus retires it.
- **RVM review.** An `rvm_students` / `both` posting has a placement-team review row:
  - It starts `pending` in the same transaction as the write.
  - A decision counts only for the content it saw. Any later company edit to a field RVM students see (company name, title, description, requirements, benefits, pay, location, shift, experience, vacancy, audience or targeting) returns it to `pending`. An edit to anything else (`needed_by`, `role_kind`, the trade form, skills) does not.
  - Withdrawing the RVM part keeps the row; Campus's feed is driven from it. `badabhai_workers` and `both` reach BadaBhai workers at once and never wait for the review.
- **Reach** follows the audience after the edit commits:
  - Any audience or targeting change that leaves the posting `rvm_students` clears its BadaBhai reach, whatever its status.
  - A live (`open` / `paused`) posting that comes back to a BadaBhai audience gets its reach rebuilt. A non-live one is rebuilt when it next goes live.
  - An `rvm_students` posting raises no `zero_reach` alert, and the materialization result reports `zeroReach: false` for it.
- **Reads** (`GET` list and detail, and every write's response) carry an audience block. The block is present while the switch is on for the company, or whenever the stored audience is not `badabhai_workers`:
  `{ audience, rvm_branch_ids, rvm_course_ids, rvm_review: { state: 'pending'|'approved'|'rejected', reviewed_at?, reason? } | null }`
  - `rvm_review` is `null` when the audience has no RVM part.
  - A decision on content the company has since changed reads `pending`.
  - `reason` is the placement team's note to the company on a decision, shown verbatim.
- **Free to post.** No credit, plan or payment is read or required for any audience.
- **Events:** `job_posting.audience_set` v1 (ids and enums only: `job_posting_id`, `audience`, `previous_audience` (`null` on create), `branch_ids`, `course_ids`, `review_state`). It is emitted in the write's transaction on a create with a non-default audience and on every change of audience or targeting. An audience-only edit emits only this. A content edit still emits `job_posting.updated`, now in the same transaction as the review row.

#### `GET /payer/job-postings/audience-options` (#2746)

- **Auth:** `PayerAuthGuard` + `PayerRoleGuard` role=`employer`. Agent → `403`.
- **Response:** `{ audiences: ('badabhai_workers'|'rvm_students'|'both')[], branches: { id: int, label: string, sort_order: int }[], courses: { id: string, label: string, sort_order: int }[] }`. Active options only, in Campus's order.
- **Switch off for the company:** neutral `404` (no body detail). A static path, declared before `GET :id`.

`POST /payer/match/reach-preview` takes an optional `audience`. With `rvm_students` every BadaBhai count is `0` and `zero_reach` is `false`: the posting reaches no BadaBhai worker by design and is not "a posting into a void". Without it, or with `badabhai_workers` / `both`, the preview is unchanged.

#### `POST /payer/job-postings/:id/close`

- **Auth:** `PayerAuthGuard` + `PayerRoleGuard` role=`employer` (Bearer). Agent → `403`.
- **Body:** empty.
- **Response:** posting row with `status: 'closed'`, `closedAt` set. `404` unknown/foreign; `409` already closed.
- **Events:** `job_posting.closed` (`previous_status`, `status: 'closed'`).
- **Mobile gotchas:** Terminal — no reopen.

### 4.3 Posting Plans, Boosts & Hiring Capacity

> **Capacity** is fully payer-authed and live. **Plans/Boosts** are **NOT mobile-ready** (unauthenticated, IDOR — see appendix).

#### `GET /payer/capacity`

- **Auth:** `PayerAuthGuard` (Bearer). `payer_id` from session.
- **Response:** `{ payer_id, max_active_vacancies: int, active_plan_count: int (REAL, from enforcement engine), source_tier: string|null, expires_at: ISO8601|null }`.
- **Mobile gotchas:** `active_plan_count` is the live count. Enforcement is **INERT by default** (`CAPACITY_ENFORCEMENT_ENABLED=false`) — over-cap does not pause anything in Phase 1. Use this endpoint as the source of truth for the capacity banner.
- **Org tenancy (PAY-DB-01 P2c, inert while `PAYER_ORG_TENANCY_MODE=off`):** with the mode `on`, the allowance and `active_plan_count` are the **org's** (one allowance per team, its plans counted whichever member bought them); `payer_id` still echoes the caller. Shapes unchanged. A caller whose org cannot be resolved gets the neutral `403` `"Not permitted for this organization"` (§3.2 table) on both capacity routes, before any capacity read or charge.

#### `POST /payer/capacity`

- **Auth:** `PayerAuthGuard` (Bearer). `payer_id` from session.
- **Headers:** `Idempotency-Key?: string` (#1148) — see [Purchase idempotency](#purchase-idempotency-idempotency-key).
- **Body:** `{ tier: string (1–64), coupon?: string (1–64), expected_price_inr?: int (0–10,000,000) }` — **no** `payer_id`, **no** price/amount (XT5: send the tier **code** only; server resolves price). `expected_price_inr` (#2085) is a guard, never charged — see [Price confirmation](#price-confirmation-expected_price_inr).
- **Response:** `{ payer_id, quote, max_active_vacancies, source_tier, expires_at, resumed_plan_ids: UUID[] }`.
- **Events:** `payment.authorized`, `payment.captured`, `capacity.purchased`, `posting_plan.resumed` (one per auto-resumed plan), `coupon.redeemed` (if coupon).
- **Errors:** `400` unknown tier · `409 in_flight` — same key still in flight (`"This capacity purchase is already being processed; check your capacity before trying again"`) · `409 price_mismatch`. The reason is `error.reason` (§3.2).
- **Mobile gotchas:** **MOCK payment** (`PAYMENTS_ENABLE_REAL=false`; `real_call:false`) — no real money in Phase 1. `quote` is informational; don't echo it as an authoritative charge. `resumed_plan_ids` tells you how many paused plans were auto-resumed. Atomic per-payer (advisory-locked); concurrent buys serialize. `201`.
- **Dropped products (#2749 item 11, ADR-0065, behind `RETIRED_PRODUCTS_OFF_SALE`, default `false` = still on sale):** while it is `true` this route answers the neutral `404` (`error.message` `"Not Found"`, as when real payments are off on `POST /payer/credits/order`) before the purchase reads, locks, charges or emits anything, and the product is absent from `GET /payer/pricing/catalog`. The `Idempotency-Key` reservation runs first, so under a key the `404` is stored and replayed for the key's 180 s window. Hide the button before the owner switches it. What was already bought keeps working to its end date, and every read (`GET /payer/capacity`, a posting's stats) is unchanged.

#### `POST /payer/job-postings/:id/plan` · `POST /payer/job-postings/:id/boost`

- **Auth:** `PayerAuthGuard` + `PayerRoleGuard` role=`employer`. Ownership first: unknown/foreign posting → neutral `404` (checked **before** any idempotency reservation).
- **Headers:** `Idempotency-Key?: string` (#2103) — the same seam, scope rules, window and replay semantics as `POST /payer/capacity` / `…/quota-topup`; scopes `plan_purchase` and `boost_purchase` (separate — one key on plan and boost is two purchases). See [Purchase idempotency](#purchase-idempotency-idempotency-key).
- **Body:** plan `{ tier: 'standard'|'pro', coupon?, expected_price_inr? }` · boost `{ tier: 'boost_7'|'boost_15'|'boost_30'|'all_candidates', coupon?, expected_price_inr? }`.
- **Errors:** `400` unknown tier · `409 price_mismatch` (#2085) — refused before the plan/boost row or any payment event · boost: `409` an active boost already exists (no `reason`) · `409 in_flight` (#2111) — same key still in flight (`"This plan purchase is already being processed; check the posting before trying again"` / `"This boost purchase is already being processed; …"`). The reason is `error.reason` (§3.2).
- A replay under the same key emits no event and charges nothing.
- **Dropped products (#2749 item 11, ADR-0065, behind `RETIRED_PRODUCTS_OFF_SALE`, default `false` = still on sale):** while it is `true` both routes (and the ops `POST /job-postings/:id/plan` / `/boost`) answer the neutral `404` (`error.message` `"Not Found"`, as when real payments are off on `POST /payer/credits/order`) before the purchase reads, locks, charges or emits anything, and the product is absent from `GET /payer/pricing/catalog`. The posting-ownership read and then the `Idempotency-Key` reservation run first (an unknown or foreign posting is the same `404`), so under a key the `404` is stored and replayed for the key's 180 s window. Hide the button before the owner switches it. What was already bought keeps working to its end date, and every read (`GET /payer/capacity`, a posting's stats) is unchanged.
- **Org tenancy (PAY-DB-01 P2c, inert while `PAYER_ORG_TENANCY_MODE=off`):** with the mode `on`, a teammate may buy a plan / boost / quota top-up on any of the org's postings; the receipt is the org's (`payerId` = the org owner's id), counted against the org's capacity, and a coupon's per-payer limit is per org. Ownership is checked and the purchase made in one tenant resolution. Same routes, bodies and error model (`in_flight` / `no_active_plan` / `price_mismatch`), plus the neutral `403` `"Not permitted for this organization"` (§3.2 table) when the caller's org cannot be resolved — returned before ownership, the idempotency reservation or any charge. The ops `POST /job-postings/:id/plan` and `/boost` (`InternalServiceGuard`) resolve their body `payer_id` the same way: in `on`, an id that names no payer, or one the resolver refuses, gets that `403` and nothing is written.

#### `POST /payer/job-postings/:id/quota-topup`

- **Auth:** `PayerAuthGuard` + `PayerRoleGuard` role=`employer`. Ownership first: unknown/foreign posting → neutral `404` (checked **before** any idempotency reservation).
- **Headers:** `Idempotency-Key?: string` (#2085) — the same seam, scope rules, window and replay semantics as `POST /payer/capacity`; scope `quota_topup_purchase`. See [Purchase idempotency](#purchase-idempotency-idempotency-key).
- **Body:** `{ tier: string (1–64, e.g. 'topup_10'), coupon?: string (1–64), expected_price_inr?: int (0–10,000,000) }`. No `payer_id`.
- **Dropped products (#2749 item 11, ADR-0065, behind `RETIRED_PRODUCTS_OFF_SALE`, default `false` = still on sale):** while it is `true` this route answers the neutral `404` (`error.message` `"Not Found"`, as when real payments are off on `POST /payer/credits/order`) before the purchase reads, locks, charges or emits anything, and the product is absent from `GET /payer/pricing/catalog`. The `Idempotency-Key` reservation runs first, so under a key the `404` is stored and replayed for the key's 180 s window. Hide the button before the owner switches it. What was already bought keeps working to its end date, and every read (`GET /payer/capacity`, a posting's stats) is unchanged.
- **Response:** `{ plan, quote }` — `plan.quotaTopupCount` is the running top-up total.
- **Events:** `payment.authorized`, `payment.captured`, `posting_plan.quota_topped`, `coupon.redeemed` (if coupon). Unchanged by #2085; a replay emits nothing.
- **Errors:** `400` unknown tier · three `409`s, told apart by `error.reason` (§3.2; #2111):
  - `no_active_plan` — the posting has no active, unexpired plan of yours to top up (`"no active plan to top up for this posting"`). Nothing charged. Buy a plan first. Stored under the key and replayed like any outcome.
  - `in_flight` — the same `Idempotency-Key` is still running (`"This quota top-up is already being processed; check the posting before trying again"`). Outcome unknown: re-read `GET /payer/job-postings/:id`, never re-post.
  - `price_mismatch` — see [Price confirmation](#price-confirmation-expected_price_inr).

  The messages are unchanged from before #2111; `reason` is additive. A client on a pre-#2111 API sees no `reason` and must keep its message fallback until it drops support for that build.

- `201`. **MOCK payment** (`real_call:false`).

#### Purchase idempotency (`Idempotency-Key`)

Routes: `POST /payer/credits`, `POST /payer/credits/order` (#2749), `POST /payer/capacity`, `POST /payer/job-postings/:id/plan`, `…/boost`, `…/quota-topup`.

- **Optional.** No header (or a blank one) → the request runs exactly as before; nothing is reserved.
- Mint **one key per confirmed purchase** and reuse it only for retries of that purchase. A new purchase (a renewal, a second top-up) needs a new key.
- Keys are scoped per route **and** per session payer, and honoured for **180 s**.
- **Same key, first attempt finished** → the stored outcome is replayed: the same `201` body, or the same error status **and the same error body** (#2103). The work does not run again, so nothing is charged twice and no event is emitted twice.
- **Same key, first attempt still running** → `409` with `error.reason: "in_flight"` (#2111, on all five routes) and the route's in-flight message (unchanged). Re-read state (`GET /payer/capacity`, `GET /payer/job-postings/:id`, `GET /payer/credits`) rather than resubmitting. This `409` is never stored, so it is never replayed.
- **Same key, different body** → on `POST /payer/credits/order` (#2749) the key is **bound to the body**: a different `pack_code`, `expected_price_inr`, `origin` or `origin_job_posting_id` under a used key is a `422` with `error.reason: "idempotency_key_reused"` (also while the first is still running), never a replay of the first order; nothing is stored for it. On the other routes the body is **not** compared: the first purchase's outcome is replayed. Either way the key names the intent; a client that changes the body under one key has a bug.
- **After a 5xx, send a FRESH key.** A failure is stored and replayed like a success for the key's whole window (180 s), so retrying a `5xx` under the same key only replays that `5xx`. A retry after a timeout or a lost response (no status at all) keeps the key — that is what the key is for.
- **Replayed error body (#2103):** identical to the first response's `error` object — every field, e.g. a replayed `409 price_mismatch` still carries `reason`, `expected_price_inr`, `current_price_inr`. Only the envelope's `requestId`/`path`/`timestamp` differ (they describe the retry). Outcomes stored by a pre-#2103 build (at most 180 s around the deploy) replay as `{ message }` only.
- If Redis is unavailable the request runs undeduplicated (fail open at this one step; all money paths stay fail-closed).

#### Price confirmation (`expected_price_inr`)

Routes: `POST /payer/job-postings/:id/plan`, `…/boost`, `…/quota-topup`, `POST /payer/capacity`, `POST /payer/credits`, `POST /payer/credits/order` (#2085).

- **Optional** integer, whole rupees, `0–10,000,000`. A non-integer, negative or string value is a `400`. Absent → behaviour unchanged.
- It is compared to the **final** price the purchase would be charged at that moment — after the active offer and any valid `coupon`. It is never used as the charge.
- Mismatch → `409`, **nothing charged**: no entitlement row, no ledger row, no provider order, no `payment.*` event. The wire body (the global filter nests the thrown body under `error` — §3.2; read `error.reason`, `error.current_price_inr`):
  ```json
  {
    "statusCode": 409,
    "error": {
      "statusCode": 409,
      "error": "Conflict",
      "reason": "price_mismatch",
      "message": "The price changed: you confirmed ₹1000 but the current price is ₹750. Nothing was charged; re-read the price and confirm again",
      "expected_price_inr": 1000,
      "current_price_inr": 750
    },
    "requestId": "opaque-uuid",
    "path": "/payer/job-postings/…/quota-topup",
    "timestamp": "ISO8601"
  }
  ```
  Re-read `GET /payer/pricing/catalog`, show the new price, and ask the payer to confirm again (with a **new** `Idempotency-Key`; the old key replays this `409`).
- Send the `price_inr` from `GET /payer/pricing/catalog` for that tier. With a coupon, the catalog price is pre-coupon, so expect a `409` unless you send the post-coupon amount.

#### `GET /payer/pricing/catalog`

- **Auth:** `PayerAuthGuard` (Bearer). No role guard and no payer input: an agency account and an employer get the same body, so the same packs at the same prices (B2-48).
- **Response:** `{ revision: int, source: 'db'|'default', products: Product[], prices: PayerTierPrice[], priced_at: ISO8601 }`. `prices` + `priced_at` are additive (#2085):
  `PayerTierPrice = { product_code, tier_code, base_price_inr: int, price_inr: int, discount_inr: int, offer: { code: string, ends_at: ISO8601 } | null }`.
- `price_inr` is what a purchase of that tier is charged at `priced_at` without a coupon. It is computed by the same function the purchase routes charge through, so shown == charged. `offer` is the automatic ops offer applied, or `null`. Coupons and `floorPriceInr` never ship.
- Credit packs (`contact_unlock`) are charged at list price and take no offer, so their `offer` is always `null`.
- **Dropped products (#2749 item 11, ADR-0065):** while `RETIRED_PRODUCTS_OFF_SALE` is `true`, every product but the credit pack (`job_posting`, `job_boost` incl. `all_candidates`, `hiring_capacity`, `quota_topup`) is absent from `products` **and** `prices`, so the body lists credit packs only and carries no offer. Default `false`: unchanged. Read the products you render from this body; never assume a plan or boost product exists.
- An offer can expire after `priced_at`; `expected_price_inr` catches that.
- **`price` is what a purchase charges (#2749 part 3).** `POST /payer/credits/order` creates the Razorpay order for `price.totalPaise` (its `amount`). (The mock `POST /payer/credits`, which takes no money and is retired when real payments switch on, still stamps the list price `priceInr` on its ledger line.) `expected_price_inr` is still compared with `priceInr`, the list price **before** GST (`price_inr` in `prices`). Show `price.display` (`₹999 plus GST (₹1,179)`) or build from `price.totalPaise`.
- **Credit packs (#2749): only packs that can be sold now, each with its GST price.** Only the `contact_unlock` product is listed (the one product the purchase routes sell; any other `credit_pack` product is never shown), and only its tiers that can be sold at `priced_at`; `prices` has rows only for those. A tier cannot be sold when the catalogue marks it `offered: false`, before 00:00 IST on its `onSaleFrom` date, or when its GST line cannot be computed (an impossibly large price; the tier is skipped and logged, the rest of the catalogue still answers). If the stored catalogue row fails validation, **no** pack is listed (the server falls back to the default catalogue for everything else, but never sells the default packs in place of a published catalogue; with no stored row at all, the default packs are listed as before). A hidden pack sends nothing: no tier, no price row, and its code, price and date are absent. If no pack can be sold, the `credit_pack` product is left out of `products`. `POST /payer/credits` and `POST /payer/credits/order` accept exactly the packs listed here (any other code → `404`, never a `409`, even with a wrong `expected_price_inr`).
  Each credit-pack tier is built from a fixed list of keys. Other or future catalogue fields never ship, and `onSaleFrom` / `offered` are never sent:
  ```
  { code, priceInr: int,          // whole rupees, before GST (the catalogue contract)
    credits: int,
    windowDays: int,              // the OLD 14-day contact-access window; kept for older readers
    validityDays: int | null,     // how long the credits last, in days; null = the catalogue sets none
    price: { taxablePaise: int, gstPaise: int, roundOffPaise: int, totalPaise: int,
             gstRateBps: int,     // 1800 = 18%
             display: string } }  // e.g. "₹999 plus GST (₹1,179)"
  ```
  `price` is the charged price taxed, all in integer **paise**: taxable = price × 100; GST = 18% of it, **rounded half-up to the whole rupee** (owner ruling 2026-11-18, #2749 part 4); total = taxable + GST; `roundOffPaise` is always `0` (kept for older readers). Example, ₹999: `99900 / 18000 / 0 / 117900` (₹179.82 of GST rounds to ₹180; the total ₹1,179 is unchanged from the earlier round-off rule for every pack). `display` is the brief's line, with en-IN grouping (`₹1,599 plus GST (₹1,887)`).
- Other products (posting plans, boosts, hiring capacity, quota top-ups) are unchanged: their tiers ship as the catalogue holds them.
- **Mobile gotchas:** show `price.display` (or build from `price.totalPaise`); never compute GST on the client. Do not read `windowDays` as credit validity. Production serves the default catalogue today, whose packs set no `validityDays` (`null`): their credits never expire. Mobile apps never take a payment (CLAUDE.md §12).
- **Events:** none (read-only).

#### Pricing (read-only, ops-intent, unauthenticated)

- `GET /pricing/catalog` → `{ catalog, revision, source: 'db'|'default' }`.
- `GET /pricing/quote?product=&tier=&coupon=&payer_id=` → **VERIFIED CORRECTION:** the failure shape is `{ ok: false, reason: 'unavailable' }` (an enum `reason`, **not** a free-form `error` string); success is `{ ok: true, quote }`. The `payer_id` query param is accepted but **unused** by the quote path (coupon caps are enforced at purchase, not preview).
- `PUT /pricing/catalog` is an ops-only write — not for mobile. Since #2749 it also refuses, with a `400` that names the field: an unknown key on a credit-pack tier (a misspelt `onSaleFrom` or `offered` would otherwise be dropped and the pack sold at once), and a credit pack whose `priceInr` exceeds `10,000,000`.
- **Mobile gotchas:** These have no auth guard (ops-intent). If you display pricing, prefer reading it as part of an authed purchase flow rather than depending on these public endpoints in-product.

### 4.4 Unlock / Reveal & Credits

> ✅ **VERIFIED 2026-06-29** against `apps/api/src/.../payer-unlocks.controller.ts` + `payer-disclosure.controller.ts` (the payer-self surface — `PayerAuthGuard`, `@CurrentPayer`, session `payer_id`; distinct from the ops `unlocks.controller.ts` which uses `InternalServiceGuard` + body `payer_id`). The only path to a worker's contact. Faceless: you get a **routed relay handle**, never a raw phone.

#### `GET /payer/credits`

- **Auth:** `PayerAuthGuard` (Bearer) only — any authenticated payer, any `org_role` (owner ruling 2026-10-07). With org tenancy `off` (production today) the balance is the **caller's own** `payer_id` wallet. With it `on` (PAY-DB-01; the code is complete since P3, arming is owner action O-8) it is the **org wallet** — the founder's — for every member (ADR-0053 O-1), and `payer_id` still echoes the caller. Shape unchanged.
- **Response:** `{ payer_id, balance: number (≥0), lots: [{ source, credits_remaining, credits_granted, expires_at: string | null, pack_code: string | null }], checkout: 'real' | 'free' | 'none' }` (`PayerCreditsResponse` in `@badabhai/types`).
- **`checkout` (#2749 item 10, ADR-0065, additive):** how the caller's company can buy credits **now**, from the same gates the purchase routes apply: `real` = `POST /payer/credits/order` is open for it (real payments live, the company in `CREDIT_CHECKOUT_ROLLOUT`, and, since Play launch PL-K21 (P-07), the contact rules on for it too: `CONTACT_RULES_ROLLOUT`, so a paid open always shows a number to call); `free` = `POST /payer/credits` grants the mock packs (real payments off and the company not in the rollout; production today); `none` = neither (a company outside the pilot while real payments are live, a company whose contact rules are off, or a pilot list that could not be read). `POST /payer/credits/order` answers its neutral 404 in every `none` case. **Show the buy button from this field**, never from a client-side copy of `PAYMENTS_ENABLE_REAL`. The ops `GET /payers/:payerId/credits` returns the same field for that payer.
- **Lots (#2749, additive):** the wallet's OPEN lots (`credits_remaining > 0`) in the order credits are spent — the soonest `expires_at` first, a lot that never expires (`expires_at: null`) last. `source` is one of `pack`, `welcome`, `goodwill`, `returned`, `migrated`, `legacy` (a balance held before lots existed, and the signup free-tier grant); `pack_code` is set only for a `pack` lot. `balance` = the sum of `credits_remaining`. No lot id and no payment reference are returned. A `pack` lot expires `validityDays` days after the grant (the purchase, or the Razorpay settle) when its pack sets `validityDays`, computed by the database clock; production's default packs set none, so today every lot reads `expires_at: null`. When a lot's date passes, its credits stop being spendable at once; the expiry sweep (every 15 minutes), or the next contact open that spends a credit, removes them with one `expired` line on `GET /payer/credits/ledger` and one `payer.credits_expired` event (`{ payer_id, lot_id, credits, source, expires_at, trigger: "spend" | "sweep" }`); until then the lot is still listed. The ops route `GET /payers/:payerId/credits` returns the same shape.
- **Mobile gotchas:** a reader that knows only `{ payer_id, balance }` is unaffected (the field is additive). A ledger reader must accept the new `reason` value `expired` (a negative `delta`).

#### `POST /payer/credits`

- **Auth:** `PayerAuthGuard` (Bearer) only — **any authenticated payer may buy credits**, whatever their `org_role` (`owner` or `recruiter`) and with or without an active org membership (owner ruling 2026-10-07; matches ADR-0027 D3). The same applies to `POST /payer/credits/order` and `POST /payer/credits/verify` (real-payments routes). This reverses the owner-only gate #2098 added for #2079 (removed by #2109): there is no org-role `403` on any credit route.
- **Headers:** `Idempotency-Key?: string` (#1046) — see [Purchase idempotency](#purchase-idempotency-idempotency-key).
- **Body:** `{ pack_code: string, expected_price_inr?: int }` — code only; price/credits resolved server-side. `expected_price_inr` (#2085): mismatch → `409 price_mismatch`, no ledger row, no credits (see [Price confirmation](#price-confirmation-expected_price_inr)). `POST /payer/credits/order` accepts the same optional field; a mismatch creates no provider order and no `payment_orders` row.
- **Response:** `{ payer_id, balance, credits, pack_code }`.
- **Events:** `payment.authorized`, `payment.captured`.
- **Stamped:** the ledger line's `price_inr` is the pack's list price `priceInr` (before GST), and so is `amount_inr` on `payment.authorized` / `payment.captured` — unchanged by #2749, because this mock route takes no money and is retired when real payments switch on. A real order (below) charges the GST-inclusive total. Since #2749 part 3 the pack lot expires `validityDays` after the purchase when the pack sets one (see `GET /payer/credits`).
- **Mobile gotchas:** **MOCK money** (`real_call:false`). Unknown pack → `404`; since #2749 so is any code `GET /payer/pricing/catalog` does not list right now (an off-sale pack, or an old code such as `pack_10` / `pack_25`). `201`.
- **Closed company by company (#2749 hardening 1, ADR-0065):** the same neutral `404` (before any idempotency reservation) for a company the new money rules apply to (`CREDIT_CHECKOUT_ROLLOUT` `on`, or `pilot` and the company listed), whatever `PAYMENTS_ENABLE_REAL` says, and for every company while real payments are live. Default `off`: unchanged. The ops `POST /payers/:payerId/credits` answers `409` `error.reason: "real_payments_live"` for every company while real payments are live, and otherwise `409` `error.reason: "credit_checkout_rollout"` for such a company; nothing is granted either way.

#### `POST /payer/credits/order`

- **Real payments only.** With `PAYMENTS_ENABLE_REAL` off (production today) → a neutral `404`, the same as a route that does not exist. With it on, `POST /payer/credits` answers that `404` instead.
- **Pilot first (#2749 item 10, ADR-0065).** Open only when real payments are live **and** the new money rules apply to the company (`CREDIT_CHECKOUT_ROLLOUT` `on`, or `pilot` and the company listed in `feature_pilot_payers`). Any other company gets the same neutral `404` here, so while real payments are live a company outside the pilot can buy no credits at all. `POST /payer/credits/verify` is **not** gated by the rollout (only by real payments being live): a company that leaves the pilot after paying is still settled by its verify, and by the webhook.
- **Auth:** `PayerAuthGuard` (Bearer) only, like `POST /payer/credits`.
- **Headers:** `Idempotency-Key?: string` (#2749) — see [Purchase idempotency](#purchase-idempotency-idempotency-key); scope `credits_order`. **Clients should send one per confirmed purchase**: a retry under the same key replays the first response (the same `order_id`) and creates no second Razorpay order; a duplicate while the first is running is `409` `in_flight` (`"This checkout is already being prepared; wait a moment before trying again"`). The key is bound to the body: the same key with any other body is `422` `idempotency_key_reused`. After a `5xx` send a **fresh** key (the failure is replayed for 180 s). Without the header every call creates a new provider order, as before.
- **Body:** `{ pack_code: string, expected_price_inr?: int, origin?: string, origin_job_posting_id?: uuid }`. `expected_price_inr` is the pack's `priceInr`, the list price **before** GST (see [Price confirmation](#price-confirmation-expected_price_inr)). `origin` (#2749 item 9) is where the purchase started, one of `credits_page`, `unlock_prompt`, `candidate_search`, `posting_flow`, `dashboard`, `other` (anything else → `400`). `origin_job_posting_id` is the job posting it came from; it is stored only when it is a posting of the caller's own company, and any other id is dropped silently (never a `404`). Both are optional.
- **Response `201`:** `{ order_id, key_id, amount: int, amount_inr: int, currency: 'INR', pack_code, credits, price: { taxable_paise, gst_paise, round_off_paise, total_paise, gst_rate_bps }, validity_days: int | null }`. **Since #2749 part 3 `amount` (paise) is the GST-inclusive total, equal to the pack's `price.totalPaise` on `GET /payer/pricing/catalog`** (₹999 → `117900`), and `amount_inr` is the same total in rupees (`1179`). `price` and `validity_days` are additive. `key_id` is the public `rzp_*` key id; no secret is ever returned.
- **`503`** (`"Checkout is unavailable right now; nothing was charged. Please try again."`): Razorpay's order came back for a different amount or currency than the stamped total, so nothing was stored and no checkout is handed out. Retry with a fresh key.
- **Every payment needs a GST invoice (#2749 part 4).** Once the route is open for the company (after the `404` gates above), and before any order or `Idempotency-Key` reservation: **`503` `{ code: 'INVOICES_UNAVAILABLE' }`** while the seller's tax details are not configured (no order, no money); **`409` `{ code: 'BILLING_DETAILS_REQUIRED' }`** while the company has not saved its billing details (`PUT /payer/billing-details`, below). Save them and retry (the same key is fine: a refusal here is not stored under it). The mock `POST /payer/credits` is not gated, and neither is a checkout while the api runs on a Razorpay **test** key (no invoice is issued then).
- **Settlement:** `POST /payments/razorpay/webhook` (`payment.captured`) is the source of truth, `POST /payer/credits/verify` the browser fallback; they settle the same order once. **The verify settles only a payment Razorpay reports `captured`** (#2749): an `authorized` (held, not yet taken) or `failed` payment is the neutral `404` and nothing is granted; the webhook settles it on `payment.captured`, so re-read `GET /payer/credits` rather than telling the buyer the payment failed. The Razorpay account must capture automatically. The webhook verifies its signature with `RAZORPAY_WEBHOOK_SECRET`, so it answers `401` to every delivery while real payments are not live. **Both check the captured amount first**: the webhook from its payment entity, the verify by reading the payment back from Razorpay (`GET /payments/:id`). A different amount, no amount, or a currency other than INR **grants nothing** and moves the order to `held` (one `payment.held` event: `{ payment_order_id, payer_id, pack_code, expected_paise, captured_paise, reason: 'amount_mismatch' | 'amount_missing' | 'currency_mismatch', order_status: 'held', real_call }`). A held order is never settled afterwards: a webhook replay no-ops and `/credits/verify` answers its neutral `404`. Ops resolve it in the Razorpay dashboard. If the verify cannot read the payment back (network, a Razorpay 5xx) it settles nothing and answers the same neutral `404`; retry, or let the webhook settle. A mismatched capture reported for an order **already paid** changes nothing (the grant stands) and records `payment.held` with `order_status: 'paid'`. The settled lot expires `validity_days` after the settle when set. **Returned credits (#2750 item 9, ADR-0066 §2.10):** for a company under the credit rules, the settle also gives back credits that expired unused on its earlier real paid packs (up to 20 in all, old pack expired within 6 months, only the first real pack after the expiry), in a `returned` lot that expires with the new pack; the verify answer carries `credits_returned` (already in `balance`; `0` when none or when the webhook settled first). The webhook path records `payer.pack_credits_returned`.
- **Events:** `payment.authorized` (one per order row; `amount_inr` = the total). At settle: `invoice.issued` `{ invoice_id, payment_order_id, payer_id, financial_year, supply_type, total_paise, is_test }`, or — if the invoice could not be issued; **the credits are granted anyway** — `payment.invoice_not_issued` `{ payment_order_id, payer_id, reason: 'seller_not_configured' | 'seller_config_invalid' | 'price_line_missing' | 'test_mode' | 'issue_failed' }` (`test_mode`: the api runs on a Razorpay test key, so no invoice is ever issued for that payment). **#3223:** an order charged at **0% GST** (sold while `SELLER_GST_MODE=unregistered`) gets a **payment receipt** instead of an invoice: `receipt.issued` `{ receipt_id, payment_order_id, payer_id, financial_year, total_paise, is_test }`, or `payment.receipt_not_issued` `{ payment_order_id, payer_id, reason: 'seller_not_configured' | 'test_mode' | 'issue_failed' }` (the credits are granted anyway). Never `invoice.issued` or `payment.invoice_not_issued` for such an order.
- **Receipt email (#3170):** when a credit-pack order is settled (by the webhook or the verify, whichever settles it; once per order), the company account owner (the login the wallet belongs to: the org's anchor under org tenancy, else the buyer) gets one email: the credits added, the amount paid (GST included), the order reference, and that the GST invoice is on the Credits page. It carries no link. Sent after the settle commits and not awaited: a mail failure is logged (order id only) and never fails or undoes the grant. A login with no email on file gets none. It follows the platform's email settings (`EMAIL_PROVIDER`); no switch of its own. Not sent for a held order or a Managed Hiring order (which has its own email).
- **Mobile gotchas:** web only — mobile apps never take a payment (CLAUDE.md §12).

#### `GET /payer/credits/orders/:orderId`

- **What:** where one of the caller's company's credit-pack checkouts stands (#3170), so the website can follow a payment after the checkout window closes. `:orderId` is the `order_id` `POST /payer/credits/order` returned (≤ 128 characters, else `400`).
- **Real payments only**, gated like `POST /payer/credits/verify`: with `PAYMENTS_ENABLE_REAL` off → the neutral `404`. Not gated by `CREDIT_CHECKOUT_ROLLOUT`, so a company taken out of the pilot can still follow an order it paid.
- **Auth:** `PayerAuthGuard` (Bearer) only, like the purchase routes (any authenticated payer). The order must belong to the caller's **company** (the tenant key, as on verify): an unknown order, another company's order and a Managed Hiring order all get the **same** neutral `404`.
- **Rate limit:** its own per-login hourly bucket (`payer_order_status`, `PAYER_ORDER_STATUS_MAX_PER_HOUR`, default 600), charged before any read; fails closed (`429`). Poll every few seconds, for a few minutes at most.
- **Response `200`:** `{ order_id: string, status: 'created' | 'paid' | 'failed' | 'held', credits: int, balance: int }` (`PayerCreditOrderStatusResponse` in `@badabhai/types`). `Cache-Control: no-store`.
  - `created` — no captured payment yet. A payment the bank **authorised** but Razorpay has not **captured** stays `created` (the verify refuses it, see Settlement above); it turns `paid` when the capture is settled. Keep polling.
  - `paid` — the credits were added; `balance` includes them.
  - `failed` — the last attempt failed, but the buyer may still pay on the same order, so it is **not** final.
  - `held` — a payment was captured but nothing was added (the amount did not match); the team sorts it out. Final for the website.
  - A refund does not change the status (the order stays `paid`).
  - `credits` is what the order buys (stamped at order creation; added only when `paid`); `balance` is the company wallet now, as on `GET /payer/credits`.
- **Events:** none — a read. It never asks Razorpay and never settles anything.
- **Mobile gotchas:** web only (CLAUDE.md §12).

#### GST billing details and invoices (#2749 part 4, ADR-0065 §3.7)

All five routes: **`PayerAuthGuard` (Bearer) only**, like the credit purchase (any authenticated payer). Keyed by the caller's **company** (the tenant key): a team shares one set of billing details and one invoice list. `Cache-Control: no-store`. Never log a response body or a signed URL.

##### `GET /payer/billing-details`

- **Response `200`:** `{ saved: boolean, state_code: string | null, gstin: string | null, legal_name: string | null, address: string | null }` — all nulls (and `saved: false`) until the company saves them.

##### `PUT /payer/billing-details`

- **Body (strict):** `{ state_code: string, gstin?: string | null, legal_name?: string | null, address?: string | null }`. A full replace: a field left out is cleared.
  - `state_code`: a two-digit GST state / UT code (`06` Haryana, `27` Maharashtra, …; the retired `25` and `28` are refused). It is the **place of supply** on every invoice: `06` (the seller's state) → CGST + SGST, any other → IGST.
  - `gstin`: optional; upper-cased and spaces removed; must be a valid GSTIN (15 characters, the check character right) whose first two digits equal `state_code`.
  - `legal_name` (≤ 200) and `address` (≤ 500, line breaks kept): **required with a GSTIN**, optional without.
- **Response `200`:** the saved details, as `GET`. **`400`** on a validation failure (the field is named, the value never echoed).
- **Events:** `payer.billing_details_updated` `{ payer_id, state_code, has_gstin }` — never the GSTIN, name or address.
- Real checkout requires a saved set (`409 BILLING_DETAILS_REQUIRED` on `POST /payer/credits/order`). Each invoice keeps the details as they were at its payment.

##### `GET /payer/invoices`

- **Response `200`:** `{ invoices: [{ id, invoice_number, issued_at, description, supply_type: 'intra' | 'inter', taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, credit_note: { id, credit_note_number, issued_at, total_paise } | null }], receipts: [{ id, receipt_number, issued_at, description, total_paise }] }`, each newest first (at most 200). **`receipts` (#3223, additive)**: the payment receipts of payments made while BadaBhai was not GST-registered (`RC/2026-27/0001`), with no tax fields because no GST was charged; `[]` for a company that never paid at 0%. One invoice per real paid order (`BB/2026-27/0001`); `credit_note` is set once the order was refunded (`CN/2026-27/0001`). Inside the seller's state CGST = SGST ± ₹1 (CGST takes an odd rupee) and IGST is 0; across states only IGST. No round-off.

##### `GET /payer/invoices/:invoiceId/download`, `GET /payer/credit-notes/:creditNoteId/download` and `GET /payer/receipts/:receiptId/download` (#3223)

- **Response `200`:** `{ url: string, expires_in_seconds: int }` — a short-lived signed link (default 300 s) to the PDF. Rendered on first request when it is not stored yet.
- **`404`** (neutral): unknown id, or another company's document. **`400`**: not a uuid. **`503` `{ code: 'INVOICE_PDF_UNAVAILABLE' }`**: the PDF cannot be rendered or stored right now; retry later.

#### `GET /payer/unlocks`

- **Auth:** `PayerAuthGuard` (Bearer).
- **Query:** none (corrected 2026-10-06 — the route never read a `limit`). Newest first, capped at 500 rows.
- **Response:** `{ unlocks: [{ unlock_id, payer_id, worker_id|null, job_id|null, job_posting_id|null, status: 'granted'|'revealed'|'expired'|'revoked', reveal_count, granted_at, expires_at, created_at }] }`.
- **Status (#2033):** only payer-visible rows are listed — internal attempt/deny rows never are. `expired` is **derived**: a `granted`/`revealed` row whose `expires_at` is at or before the server's now reads `expired`. `revoked` is in the contract but nothing emits it today.
- **Context (#2033):** `job_id` is an agency `jobs` id; `job_posting_id` (additive, migration 0132) is the owned company posting the unlock was made from. At most one is set; both are `null` for search, the ops route, and rows written before 0132.
- **Mobile gotchas:** PII-free routing records only — opaque IDs, no names/phones. `worker_id` is `null` after a worker's DSAR deletion.
- **`open_until` (#2747):** every row carries it, read from the STORED dates: a contact opened, re-opened or revealed for good (`expires_at` = `2099-12-31T23:59:59.000Z`) has `open_until: null` and never reads `expired`; any other row's `open_until` is its window's end (= `expires_at`). A lapsed contact that would re-open free still reads `expired` here — `POST /payer/unlocks` re-opens it (free, see below).

#### `POST /payer/unlocks`

- **Auth:** `PayerAuthGuard` (Bearer). Per-payer hourly disclosure cap.
- **Body:** `{ worker_id: UUID, job_id: UUID|null }` — no `payer_id`. `job_id` is optional context and must be `null` or a job / posting the **session payer owns** (#1899): an owned `jobs` id (agency vacancy) is stored; an owned company posting's id is accepted, stored as `job_id: null` (#1903) and kept as `job_posting_id` (#2033, migration 0132; row-only — no event carries it). An unknown or another payer's id gets the neutral `200 { status: 'unavailable' }` body — byte-identical to every other deny — with nothing emitted, debited or written. A malformed id is a `400` (syntax only).
- **Response:** SUCCESS `{ ok: true, unlock_id, status: 'granted', expires_at, open_until }` **OR** NEUTRAL `{ status: 'unavailable' }` (HTTP `200` in both cases). `open_until` (#2747): `null` = open for good; otherwise the window's end. `expires_at` stays a date string.
- **Open for good (#2747, ADR-0064, behind `CONTACT_RULES_ROLLOUT` — off | pilot | on, default off — AND only for a worker whose own consent notice describes it, ADR-0064 §3.8; a worker on the 2026-11-04 notice, which says "14 din tak", keeps the 14-day window whatever your switch says):** while it applies, a contact you opened never lapses and **re-opening it costs nothing** — a second `POST` for the same worker returns the same `unlock_id` with no debit, even for a contact opened under the old 14-day window. Off, the 14-day window applies (a lapsed grant re-opens with a new debit). A contact opened, re-opened or revealed while the rule was on stays open if it is later turned off. Erasure, a pending deletion, a suspension or a withdrawn consent still close a contact.
- **A worker who left company search (#2753 item 6, behind `SEARCH_EXIT_ENABLED`, default off) can be opened only by a company he applied to** (an `applied` decision on one of your postings or agency jobs that he has not taken back), or by a company that already holds an open contact of him (a re-open or a reveal of it). Any other company — one holding his `worker_id` from a search page it loaded before he left, say — gets the same neutral `{ status: 'unavailable' }`, with no credit spent and no row written. Off, nothing changes.
- **Events:** on success `unlock.requested` + `unlock.granted` + `payment.authorized` + `payment.captured`; on deny `unlock.denied` (plus `unlock.cap_exceeded` if a per-worker cap is hit, or `payment.failed` if no credit). The deny **reason is internal-only**, never echoed in the response. #2749: the no-credit check counts only SPENDABLE credits (a balance held in lots past their date does not count, and nothing is written then). When an open that does spend finds a lot past its date, it expires the lot first and writes one `payer.credits_expired` (`trigger: "spend"`) per expired lot in the same transaction.
- **Mobile gotchas:** Spends 1 credit on grant. All denials (no credit / capped / no consent / protected) return the **same** neutral `unavailable` — never infer why. Fail-closed ordering (credit precondition → consent → cap → grant). Branch on the `ok` field, not the HTTP status.
- **Credit rules (#2750, ADR-0066, behind `CREDIT_RULES_ROLLOUT`, which is off / pilot / on, default off):** for a company under the rules, an open costs what `POST /payer/unlocks/quotes` quoted: 1 or 2 credits by the worker's rung and experience, 1 for an RVM student, 0 for a contact you already hold.
  - A success adds `credits_charged` (the credits taken; `0` on a re-open).
  - **Placement-team waivers (#2750 item 5):** an RVM student who applied to a job of yours that RVM's placement team waived (that job, or your whole company) opens for `0` (`credits_charged: 0`), even with no credits. No payment events are written for it; your ledger gets a zero-credit `waived` line. If the waiver is cleared between the quote and the tap, that one open is refused (the neutral body); quote again.
  - When you cannot afford the contact, the answer is `200 { status: 'insufficient_credits', credits_needed, credits_available }` instead of the neutral body. Nothing is debited or opened; offer a pack. This is decided before anything about the worker is read, so it says nothing about him.
  - **Opening limits (#2750 item 6):** a worker opened 5 times in the last 7 days (by any company) answers `200 { status: 'worker_unavailable_this_week' }`, unless he applied to one of your jobs. An agency account that opened 40 new contacts today (IST) answers `200 { status: 'daily_limit_reached', daily_limit }` (the company limit below still applies to employers). Nothing is debited or opened. The numbers are the credit rules' settings. Under the rules these replace the old per-worker caps.
  - Every other refusal is still the neutral `unavailable`.
  - Off, nothing changes: one credit, no `credits_charged`, and no-credit is the neutral body.
  - **Company daily limit (DV-04), rules on or off:** every company (employer or agency, pilot or not) that opened `PAYER_DAILY_OPEN_MAX` (40) new contacts today (IST) answers `200 { status: 'daily_limit_reached', daily_limit }`. It is decided from your own count before anything about the worker is read; nothing is debited or opened. An agency under the credit rules keeps its own daily limit when that is lower. Re-opening a contact you already hold does not count toward it, but is refused with the same answer while you are at the limit.

#### `POST /payer/unlocks/quotes` (#2750: the number on the open button)

- **Auth:** `PayerAuthGuard` (Bearer). Not on the disclosure cap: it opens nothing.
- **Body:** `{ worker_ids: UUID[] }`, 1 to 50 ids, no repeats, strict.
- **Response:** `200 { quotes: [{ worker_id, credits, waived? }], credits_available }`. `waived: true` is present only when a placement-team waiver makes the contact free (`credits: 0`); show who made it free (for example "Free: RVM placement team"). Each worker is priced by the same rule as the open, from facts on his card only. A contact you hold open quotes `0`. An unknown id is priced like a worker who stated nothing, so the answer never tells you whether an id exists. `credits_available` is your spendable balance.
- **Off** (`CREDIT_RULES_ROLLOUT` off for your company): `404`.
- **Mobile gotchas:** Show "Open for N credit(s)" from `credits`, and the Starter pack when `credits > credits_available`. Re-quote after a purchase. The open charges the price at the tap; if the worker's card changed in between, that price can differ from the quote.

#### `POST /payer/unlocks/:unlockId/couldnt-reach` and `GET` the same (#2750: the working-number guarantee)

- **Auth:** `PayerAuthGuard` (Bearer). For a company under the credit rules only (`CREDIT_RULES_ROLLOUT`); off, both are `404`.
- **POST (report):** empty body. Accepted up to day 7 after the open (IST calendar days; day 7 accepted, day 8 refused with `409 { code: "REPORT_WINDOW_CLOSED" }`). The open must be yours and a contact (`404` otherwise). Opens one case per open; a second report answers the same case (idempotent).
- **Response (both):** `200 { case_id, unlock_id, status, reported_at, deadline_at, resolved_at, credits_returned }`. `status` is `open` until the worker desk closes it: `reached_interested`, `reached_declined`, or `not_reached`. Not reached gives back every credit the open took (`credits_returned`), as new credits that keep the spent credits' expiry while it is ahead, else 30 days. A case still open at `deadline_at` (48 hours) closes as `not_reached` on its own. **GET** is `404` when you never reported that open.
- **Mobile gotchas:** Show "Couldn't reach?" on an opened contact for 7 days. After a report, show the case's status and, when `not_reached`, the credits returned. Your ledger shows a `returned` line naming the open.

#### `POST /payer/unlocks/:unlockId/reveal`

- **Auth:** `PayerAuthGuard` (Bearer). Shares the disclosure cap.
- **Body:** empty.
- **Response:** SUCCESS `{ relay_handle: string (opaque), channel: 'in_app_relay'|'proxy_number', expires_at }` **OR** NEUTRAL `{ status: 'unavailable' }` (HTTP `200`).
- **Events:** `contact.revealed` (payload carries `channel` **KIND only** — never the handle or phone); `unlock.cap_exceeded` if the per-unlock attempt cap (`UNLOCK_MAX_ATTEMPTS_PER_UNLOCK`, default 3) is hit.
- **Mobile gotchas:** **Never a raw phone** — `relay_handle` is an opaque routed in-app handle (`relay_<unlockId>_<uuid>`, ADR-0010 Stream A), not derived from the number. Ownership checked server-side; not-owned/expired/capped → neutral `unavailable`. Render the handle in the in-app relay UI; do not log it.
- **#2747 (`CONTACT_RULES_ROLLOUT` on):** an open contact reveals whatever its date, and the attempt cap limits only the FIRST reveal — once the relay is wired, a repeat reveal returns the same handle.

#### `GET /payer/unlocks/:unlockId/contact` (#2747 — what a credit opens)

- **Only while `CONTACT_RULES_ROLLOUT` is on for your company** (off: `404`, the route is not there). ADR-0064 §3.3.
- **Auth:** `PayerAuthGuard` (Bearer). Counts against the same per-login hourly disclosure cap as an unlock or a reveal (`PAYER_DISCLOSURE_MAX_PER_HOUR`, default 30; `429` over it).
- **Response:** SUCCESS `{ ok: true, full_name: string|null, phone: string (E.164), opened_at: string|null }` **OR** NEUTRAL `{ status: 'unavailable' }` (HTTP `200`). Sent with `Cache-Control: no-store`.
- **Neutral when:** the unlock is not your company's (or unknown); the worker was erased; the row never opened; he is a sample candidate, pending deletion or suspended; he no longer consents to employer sharing (for an RVM student: the RVM rule closes him); or **his consent is on a notice that does not describe this** (the 2026-11-04 notice promises initials and 14 days, ADR-0064 §3.8 — today that is every BadaBhai worker). Open for good never outlives these.
- **Events:** `contact.viewed` on every read (ids only — never the name or the number), written BEFORE the answer: if it cannot be written the request fails and nothing is shown. `contact.revealed` is unchanged.
- **Mobile gotchas:** Read it when the contact screen opens; do not cache or log the body. `full_name` is `null` when he never gave one. Not a credit spend — the credit was spent on `POST /payer/unlocks`.

#### The company follow-up (#2753 item 10) — what became of a contact you opened

- **Only while `UNLOCK_FOLLOWUP_ENABLED` is on** (default off: both routes are a `404`, the route is not there). The answers are what the launch numbers count, so the switch goes on only after the `unlock_outcomes` migration is applied.
- **"Due", defined.** A contact is due for the follow-up when ALL of these hold: it is your company's (the tenant's) unlock; it was opened — `granted`, `revealed` or lapsed (`expired`), never a request or a denial; it was granted at least `UNLOCK_FOLLOWUP_AFTER_DAYS` ago (default **7**, whole days of 24 hours; exactly 7 × 24 h counts); and either you have not answered, or your answer is `still_talking` and is itself at least that old. A `hired`, `not_hired` or the desk's `not_reached` closes it for good. A worker who was erased, is pending deletion or is suspended is never listed. "Due" is computed when you read the list — nothing is marked by a background job — so it is always current. There is no notification yet: read the list when the screen opens.

#### `GET /payer/unlock-outcomes/due`

- **Auth:** `PayerAuthGuard` (Bearer), either role. In org tenancy `on` a teammate sees the org's contacts (the `GET /payer/unlocks` rule). No rate limit (a read of your own unlocks, like `GET /payer/unlocks`).
- **Query:** `limit` (1–50, default 20), `cursor` (the previous page's `nextCursor`, passed back untouched). Anything else, or a cursor the server did not mint, is a `400`.
- **Response:** `{ items: [{ unlock_id, worker_id, granted_at, outcome: null | 'still_talking' }], nextCursor: string | null }` — ids only: no name, no phone, no posting. Oldest grant first. Sent with `Cache-Control: no-store`.
- **Events:** none.
- **Mobile gotchas:** an answered contact drops off the list, so walk it with the cursor rather than an offset; the position after an answered row stays valid.

#### `POST /payer/unlocks/:unlockId/outcome`

- **Auth:** `PayerAuthGuard` (Bearer), either role. Own per-payer hourly bucket (`payer_unlock_outcome`, `PAYER_UNLOCK_OUTCOME_MAX_PER_HOUR`, default 600), one unit per request (a repeat and a `404` count too), charged before anything is read; fails closed (Redis down → the same `429`).
- **Headers:** `Idempotency-Key?: string` — the [Purchase idempotency](#purchase-idempotency-idempotency-key) seam (scope `unlock_outcome`, per session payer, 180 s); in-flight duplicate → `409 in_flight` (`"This answer is already being saved; check the contact before trying again"`): re-read the due list, never re-post.
- **Body:** `{ outcome: 'hired' | 'not_hired' | 'still_talking' }` — strict. `not_reached` is the desk's answer (#2750) and is a `400` here, like any other value or extra key (no `payer_id`). A malformed `:unlockId` is a `400`.
- **Ownership:** the unlock must be your company's (the tenant's — the same check as reveal and the contact read) and an opened contact whose worker still exists. An unknown id, another company's unlock, a request, a denial or an erased worker is one bare `404`, byte-identical to the switch-off `404`. Not due yet is **not** a refusal: you may answer early.
- **Response (200):** `{ unlock_id, worker_id, outcome, previous_outcome: string|null, answered_at, changed: boolean }`.
- **One answer per contact:** a later answer replaces the earlier one (`still_talking` → `hired`); the history is on the spine. A repeat is `changed: false` and writes no event; a repeated `still_talking` moves `answered_at` (the contact waits the full period again before it is due), any other repeat changes nothing.
- **Hire record:** a `hired` answer also confirms your company's hire record in the same transaction when `HIRE_RECORDS_ENABLED` is on **and** the unlock was opened from a posting (`job_posting_id` or `job_id`). An unlock opened from search names no posting: the answer is stored, no hire record is written. A later `not_hired` does not take a confirmed hire back (only the desk can).
- **Events:** `unlock.outcome_recorded` `{ unlock_id, worker_id, outcome, answered_by: 'company' }` on each real change (ids only; the login that answered is the envelope's actor); `hire.recorded` (`source: company_answer`) when the hire record changes.

#### `POST /payer/resume-disclosures` (masked résumé — VERIFIED LIVE)

- **Auth:** `PayerAuthGuard` (Bearer). Shares the per-payer disclosure cap. **Free — no credit debit.**
- **Requires a LIVE unlock (2026-11-03):** the session payer (its tenant) must hold an unexpired `granted`/`revealed` unlock of `worker_id`; otherwise the neutral body, before any consent read, row or event. The employer copy carries the worker's phone (#1594), and once `POST /payer/candidates/search` hands out every consented worker id this is what keeps it a post-unlock artifact. The ops route `POST /resume-disclosures` is unchanged.
- **Body:** `{ worker_id: UUID, job_posting_id: UUID|null }` — no `payer_id`. `job_posting_id` is the context the résumé was opened from and must be `null` or a posting / job the **session payer owns** (#1899): an owned company posting is stored; an owned agency `jobs` id (from the agency applicants page) is accepted and **stored as `null`** (#1898, the #1903 approach) — the disclosure still succeeds and `GET` lists it with `posting_id: null`. An unknown or another payer's id gets the neutral body — byte-identical to every other deny — with nothing written or emitted. A malformed id is a `400` (syntax only).
- **Response:** SUCCESS `{ ok: true, disclosure_id: UUID, status: 'disclosed', resume_url: string (short-TTL signed), expires_at }` **OR** NEUTRAL `{ status: 'unavailable' }` (HTTP `200`).
- **Events:** `resume.disclosed` (fact only — payload never includes the PDF bytes, the worker's name, or the signed URL).
- **Mobile gotchas:** The worker's real name is decrypted server-side at render-time, masked to **initials** in the PDF, then discarded — you only ever get a signed `resume_url` to a masked PDF. **Render the URL short-lived; never log it.** payer-web currently still mocks this; the backend is live (safe to integrate, verify in staging).
- **#2747 (`CONTACT_RULES_ROLLOUT` on for your company, and the worker's own notice describing it — ADR-0064 §3.8):** the PDF prints his **full name**; "live unlock" means an OPEN contact whatever its date (open for good); and the per-worker daily cap no longer stops you RE-reading the résumé of a contact you opened (your first résumé of him is still capped). Otherwise all three are as above.
- **#3119 item 5 — a Campus-only job (audience `rvm_students`), while `CAMPUS_RESUME_LINK_ENABLED` is on:** the company gets the **student's own résumé**, never the BadaBhai one. The request, the gates before it (live unlock, consent or the institute rule, the deletion freeze) and the neutral body are unchanged. Two answers change:
  - **Success** carries two more keys: `{ ok: true, disclosure_id, status: 'disclosed', resume_url, expires_at, source: 'campus_own', content_type }`. `resume_url` is Campus's own link, valid about **10 minutes** (`expires_at`). The file is whatever the student uploaded, named by `content_type` (`application/pdf`, or a Word type): open it, or download it, don't render it as a masked PDF. Ask again for a fresh link each time; never store it. Without `source` the success is today's BadaBhai résumé.
  - **New: not available** `{ ok: false, status: 'resume_not_available', source: 'campus_own', retryable: boolean }` (HTTP `200`). He applied on Campus but Campus gave no link: he withdrew, his jobs consent lapsed, he has no résumé there, or he never applied there. Show "Résumé not available". When `retryable` is true Campus could not be reached; offer "Try again later".
  - The disclosure is listed by `GET` like any other, and counts in the job's download count.

#### `GET /payer/resume-disclosures` (VERIFIED LIVE)

- **Auth:** `PayerAuthGuard` (Bearer).
- **Response:** `{ disclosures: [{ disclosure_id, worker_id, posting_id|null, status, expires_at, … }] }` — PII-free projection (no `resume_url`, no name, no deny reason).

### 4.5 Applicant Feed (Faceless Reach)

#### `GET /payer/reach/jobs/:jobId/applicants`

- **Auth:** `PayerAuthGuard` (Bearer). Per-payer hourly reach cap (default 60), checked before any read. `jobId` must be a `jobs` row or a `job_postings` row the session payer owns.
- **Request:** path `jobId` (UUID); no body; **no pagination**. Query (only while `PAYER_APPLICANT_STAGES_ENABLED` is on, #2737): `stage` — `new` (default when absent), `shortlist`, `passed`, or `all`. `new` is the actionable feed: applicants moved to Shortlist or Passed are **not returned**, so a rejected/selected applicant stays gone on refresh/reload regardless of client. `all` is the full saved board (every row, each labelled), which payer-web asks for so its three tabs keep one source. While the flag is off the query is ignored and the route is exactly what it was before `stage` existed.
- **Source selection** (`PayerApplicantsService.listForOwned`, #1823/#1898; first owner-scoped hit wins; **independent of `MATCH_V1_ENABLED`**):
  1. An owned agency/seed `jobs` row → **only the workers who applied to it** (`applications.job_id` = that job, `action = 'applied'`), ordered by the deterministic reach ranking (the legacy shape below). A worker who skipped or never decided is never listed; a job nobody applied to returns `200` with `applicants: []`. (#1898 — before it, this returned the whole ranked worker pool, and with `MATCH_V1_ENABLED` on it 404'd.)
  2. Otherwise an owned company posting → that posting's **actual applicants** (the V1 shape). Not gated by `FEED_POSTINGS_UNION_ENABLED`, so disarming the worker-feed union never hides people who already applied. Applications without a rank snapshot sort last.
  3. Otherwise → neutral `404` in the §3.2 envelope with `error.message = "Job not found"`. The `error` object is identical for an unknown id, another payer's job and another payer's posting (no existence oracle); only the per-request `path`, `requestId` and `timestamp` differ.
- **Membership:** neither list ever includes a worker inside the account-deletion grace window (ADR-0031 ruling (b)); a cancelled deletion puts him back.
- **`stage` (owner ruling 2026-10-07; server-side filter #2737 — behind `PAYER_APPLICANT_STAGES_ENABLED`, default on):** while the flag is on, **every row in both shapes below also carries `stage: 'new' | 'shortlist' | 'passed' | 'selected' | 'hired'`** (`selected` / `hired` since #2747: only a company with `OUTCOME_STAGES_ROLLOUT` on can set them, but a stored one is always reported as itself, so accept all five), appended as the row's last key — the applicant's place on the payer's saved New / Shortlist / Passed board for this posting (`new` when nobody has moved him). The feed then returns only the requested `stage` (default `new`); `?stage=all` is the full labelled board. Every other key and value is unchanged by the filter. While the flag is off **no row carries `stage`** — treat its absence as "the server does not persist stages" and keep the local board. Set it with `PUT …/applicants/:workerId/stage` below.
- **Response (agency `jobs` row — its appliers):**
  ```
  { jobId, applicants: [ {
      workerId,            // opaque UUID
      rank,                // 1-based, deterministic
      score,               // 0..1 relevance (LLM never decides)
      hot,                 // boolean high-signal flag
      pushEligible,        // boolean, response-only
      components: [ { signal, raw, weight, reason } ],
      experienceBand,      // '<1 yr'|'1-2 yrs'|'3-5 yrs'|'6-10 yrs'|'10+ yrs' | null
      tradeLabel,          // canonical label e.g. 'VMC Operator' | null
      cityLabel            // coarse slug e.g. 'pune' | null
  } ] }
  ```
- **Response (company posting — its applicants):**
  ```
  { jobId, applicants: [ {
      workerId, applicationId, rank,
      matchTier, effectiveTier,            // number | null (null when no rank snapshot)
      skillMonths, industryMonths,         // number | null
      lastWorkedAt, matchedSkillLabel, engineVersion,  // string | null
      instituteCode,                       // "rvm" for an RVM student (BadaBhai Campus, #2752), else null
      tradeLevels,                         // [ TradeLevelBadge ] — live, display only (Middle Way P5)
      levelFit                             // 'meets' | 'not_confirmed' | 'below' | null (engine v1.1)
  } ] }
  ```
- **`source` and the facts before paying (#2747, brief 4B.3 and 4B.5).** Both shapes above, the inbox rows below and the search rows (§4.8) carry these keys, appended after the row's own keys:
  - `source` — **always present**: `'rvm_student'` for an applicant with an active BadaBhai Campus link (the same fact as `instituteCode: "rvm"`), else `'badabhai_worker'`. One list shows both, each labelled. A label, not a filter: nobody is added, removed or reordered by it.
  - `notRecentlyActive` — boolean, **present on every row only while `WORKER_ACTIVITY_ENABLED` is on** (#2753 item 7; default off, and then the key is absent): `true` when his last active day is **more than** `NOT_RECENTLY_ACTIVE_DAYS` (default 90) days before today in India, so a worker last active 90 days ago is not marked and 91 days ago is. A worker never seen is `false`. Any activity clears it: opening the app, an apply, a reply to you, a Campus application. A mark, not a filter: nobody is hidden or reordered by it. Like `source` it does not depend on `APPLICANT_FACTS_ROLLOUT` or on his consent. His last active day is one definition, the later of the newest day he used the app (`worker_activity`) and the newest day a device of his signed in.
  - **Only while `APPLICANT_FACTS_ROLLOUT` is on for your company** (`off` | `pilot` | `on`, default `off`; `pilot` = the companies in `feature_pilot_payers` for `applicant_facts`), every row also carries all six keys below. Each key is always present then, and `null` means **"not given"** — print it so. While off, none of the six is sent.
    ```
    firstName,      // the first word of the name he gave, after any title or initial ("Md. Aslam Khan" → "Aslam"); null for a "name" with a digit or "@"
    tradeLine,      // his trade from the closed taxonomy; for an RVM student, his course as RVM reports it; with no taxonomy role on his profile, the skill he is matched on (#2850)
    expectedSalary, // as the résumé prints it: "₹24,000 – ₹28,000 / month", "₹18,000 / month", "₹50,000+ / month", "₹800 / day"
    machines,       // [ label ] from the closed vocabulary, at most 8; null when none
    area,           // a gazetteer city; for an RVM student, his branch's city when the branch name is a known city
    lastActiveOn    // 'yyyy-mm-dd', the IST day he was last active; null when never seen (see below)
    ```
  - The salary follows the résumé's precedence (an admin correction, then the profile's extraction, then the worker's own band) and never invents a range: a one-sided band prints one figure. A live admin correction also applies to `area` and `tradeLine`.
  - **Consent decides, row by row.** A worker whose latest consent was given on a notice that does not describe facts before paying (the 2026-11-04 notice says his name is not shown before an unlock — ADR-0064 §3.8; today that is every BadaBhai worker), or no longer shares his profile with employers (he used the "stop employer contact" exit, or an under-18 declaration withdrew it) still appears on a list he applied to, but every one of the six facts is `null`. An actively linked RVM student is decided by the RVM rule instead (#2752).
  - `lastActiveOn` is the newest day a device of his signed in. **While `WORKER_ACTIVITY_ENABLED` is on** it is the same one definition `notRecentlyActive` reads (the later of that and the newest day he used the app), so the date and the mark on a card always agree. A date only, never a time. The card's activity band (`lastActiveBand`, #2736) is unchanged for older clients.
  - Still withheld before paying: surname, phone number, photo, employer names, address and anything he typed in his own words. Contact details are bought through `/payer/unlocks`.
- **"Level needed" sort (engine v1.1, CEO ruling 30 Oct 2026, [ADR-0061](../decisions/0061-level-needed-applicant-sort.md) — behind `LEVEL_NEEDED_SORT_ENABLED`, default off). Company postings only.** When the flag is on, a posting whose `role_kind` is `cnc_turner`, `vmc_milling`, `cnc_grinding` or `cam_programmer` and whose `trade_level` names a rung ("Setter needed" = Setter **and above**) groups its applicants **inside each trade group** (after the effective tier, before months): `meets` first, then `not_confirmed` (no rung stated, a rung this trade's ladder does not know, or an upper rung whose separating question he answered "koi aur" — tag the card **"Level not confirmed"**), then `below`. Months, industry months and recency order each group as before. **Nobody is added or removed**, and the related-trade floor (36 months) is unchanged. The group comes from the rung **frozen on the application at apply time**, so a worker who edits his level later never moves; applications from before migration 0153 have no frozen rung and sit in `not_confirmed`. `levelFit` is `null` on every row when the list has no level sort: the flag is off, the posting says "Any level" (`trade_level` null), or its trade is not one of the four — and then the order is exactly the previous one. `levelFit` is additive: a client that ignores it keeps working.
- **Events:** agency `jobs` list only: `feed.shown` (one per rendered applier — none for an empty list, actor `payer`, batch all-or-nothing; payload `worker_id`/`job_id`/`rank`/`score`/`hot` — PII-free). The posting list emits nothing (people who already applied are not a feed impression), so a posting-list read is rate-limited (Redis, hourly) but **not durably audited**.
- **Errors:** `404` as above. `429` on the reach cap. A DB failure is a `5xx`, never folded into the `404`.
- **Mobile gotchas:**
  - **FREE — no credit debit.** Spending happens only on unlock/reveal.
  - Agency `jobs` list: every applier, ranked, no limit/offset — virtualize long lists. Posting list: actual applicants, capped server-side. Neither list ever contains a worker who did not apply.
  - Branch on the row shape (`score` vs `applicationId`), never on the id — both lists share the route.
  - Faceless: opaque `workerId` + banded chips only — **never** display/expect names/phones/employers. The one exception is `firstName`, and only while `APPLICANT_FACTS_ROLLOUT` is on for the company (#2747); never expect a surname or phone here.
  - Neutral `404` for unknown-or-not-owned job. `429` on reach cap. `5xx` → retry with backoff.
  - Safe to cache client-side briefly (≤1h, information-only), but ranks/scores may shift — don't serve stale long.

#### `GET /payer/reach/applicants` — every applicant across the payer's own postings (Candidates tab)

- **Auth:** `PayerAuthGuard` (Bearer), either role. The **same** per-payer hourly reach bucket as the per-posting list (`payer_reach`, `PAYER_REACH_MAX_PER_HOUR`, default 60): **one unit per page**, checked before any read, shared with `GET /payer/reach/jobs/:jobId/applicants` (not a second budget). Fails closed: Redis down → the same `429`.
- **Scope:** every worker who **applied** to a posting the **session** payer owns — agency `jobs` rows (`jobs.payer_id`) and company `job_postings` (`job_postings.payer_id`), the same two ownership rules the per-posting list resolves an id with, all statuses. `payer_id` comes from the session only; the query has no slot for one.
- **Query** (all optional; any other key, including `payer_id`, is a `400` — and so is `stage` while `PAYER_APPLICANT_STAGES_ENABLED` is off):
  - `postingId` (UUID) — only that posting's applicants; matches an agency job id or a company posting id. **Neutral result:** an unknown id and another payer's id return `200 { applicants: [], nextCursor: null }` — byte-identical to an owned posting nobody has applied to (no existence oracle, one read in every case).
  - `limit` — integer `1..50`, default `20`.
  - `cursor` — the previous response's `nextCursor`, passed back untouched (≤256 chars). Empty = first page. Anything the server did not mint is a `400`, including a cursor whose timestamp is not a real instant (e.g. 30 February, year 0000). Opaque is not secret: it decodes to the last row's application `created_at` and id.
  - `stage` — `new` | `shortlist` | `passed` (owner ruling 2026-10-07). **Only while `PAYER_APPLICANT_STAGES_ENABLED` is on**; off, `?stage=` is the same `400` it always was (never a filter that silently does nothing). Keeps only applicants in that stage of the saved board; `new` matches an applicant nobody has moved **and** one moved back to New. Composes with `postingId` and with paging: the filter narrows the same order without changing it, so pages under a filter never skip or repeat a row. A cursor is a position, not a filter — when you change `stage`, start again from the first page (no cursor). An applicant moved between two of your page reads is shown or skipped by the stage he holds when his page is read, never twice.
- **Order:** newest application first — `applications.created_at DESC`, then `applications.id DESC` as the tiebreak (a total order, so pages never skip or repeat a row). Keyset pagination; the cursor is opaque base64url of `{ v: 1, t: <created_at, microsecond UTC>, id: <application id> }`.
- **Response:**

  ```
  { applicants: [ <row> ], nextCursor: string | null }   // null = last page
  ```

  Each `<row>` is **exactly** the row `GET /payer/reach/jobs/:jobId/applicants` returns for that applicant (same code builds both, same values), **plus** `posting`:

  ```
  // agency job applicant — the legacy weighted row
  { workerId, rank, score, hot, pushEligible, components, experienceBand, tradeLabel, cityLabel,
    posting: { id, title, kind: 'agency_job' } }
  // company posting applicant — the V1 candidate row
  { workerId, applicationId, rank, matchTier, effectiveTier, skillMonths, industryMonths,
    lastWorkedAt, matchedSkillLabel, engineVersion, instituteCode, tradeLevels, levelFit,
    posting: { id, title, kind: 'company_posting' } }
  ```

  - `posting.id` is the id the per-posting route and the unlock's `job_id` context take; `posting.title` is the payer's own title (`jobs.title` / `job_postings.role_title`); branch on `posting.kind` (or, as on the per-posting route, on `score` vs `applicationId`).
  - `rank` (and `hot` on an agency row) is the applicant's position on **his posting's** list ("#2 on Welder"), not his position in this inbox. A worker who applied to two of your postings is two rows. On a "Level needed" posting (engine v1.1, see the per-posting route) that rank includes the level group, and `levelFit` is his group on that posting.
  - `stage` — present on every row **only while `PAYER_APPLICANT_STAGES_ENABLED` is on**: the same value the per-posting route shows for him on that posting (a worker's two rows have two independent stages, one per posting). Absent while off.
  - `source`, `notRecentlyActive` while `WORKER_ACTIVITY_ENABLED` is on, and the six facts while `APPLICANT_FACTS_ROLLOUT` is on for your company — exactly as on the per-posting route (§4.5, "`source` and the facts before paying").

- **Membership:** the per-posting lists' — `action = 'applied'` only, never a worker inside the deletion grace window (ADR-0031 (b)), and an agency applier only if he has a profile row (the agency list ranks profiles). An application that names both one of your agency jobs and one of your postings is listed once, under the agency job. The per-posting company list stops at 500 rows; this list is paginated instead, so a company posting's applicants ranked 501st and below appear only here, with their true posting `rank`.
- **Faceless:** the rows carry exactly the per-posting projection — opaque ids, banded chips and rank inputs; no name, phone, employer or contact, except the first name among the six facts while `APPLICANT_FACTS_ROLLOUT` is on for your company (#2747). Identity is still bought through `/payer/unlocks`.
- **Events:** the per-posting posture, row for row: each **agency** row on the page emits the same `feed.shown` the per-job list emits for it (actor `payer`, payload `worker_id`/`job_id`/`rank`/`score`/`hot`, one all-or-nothing batch); **company** rows emit nothing. A company-only page is therefore rate-limited but not durably audited (the per-posting list's existing residual).
- **Errors:** `400` bad query / cursor; `429` reach cap (or Redis down); a DB failure is a `5xx`. No `404` — a filter that matches nothing is an empty page.
- **Mobile/web gotchas:** FREE (no credit debit). Pass `nextCursor` back verbatim; never build one. New applications arriving mid-scroll appear on the next first page, not mid-list. An agent account's older company postings are included, as on the per-posting route.

#### `GET` / `PUT` / `DELETE /payer/reach/jobs/:jobId/applicants/:workerId/online-interview` — an online interview with a Campus student (#3227)

Ported from the Campus job portal (ADR-0073). **Behind `ONLINE_INTERVIEWS_ROLLOUT` per company: while it is off for the company every method is a neutral `404`.**

- **Auth:** `PayerAuthGuard` + `PayerCompanyProfileGuard`. The posting must be the company's own **company posting** (`findOwnedJobRef`); another company's, an agency job, an unknown id and a worker who did not apply are the same neutral `404`.
- **`GET`** → `{ interview: OnlineInterview | null }`.
- **`PUT`** body (strict): `{ interview_at: string /* ISO with offset, future, ≤ 90 days */, duration_minutes?: int /* 15–180, default 45 */ }` → `{ interview: OnlineInterview }`. Sets the interview, or moves it (the Meet link stays the same). BadaBhai creates the Google Meet space (auto-record and auto-transcript on), emails the student and the company the time and the link, and (with `ONLINE_INTERVIEW_CALENDAR_SYNC`) puts it on both calendars.
  - **`409 ONLINE_INTERVIEW_NOT_CAMPUS_STUDENT`:** the applicant is not an active Campus (RVM) student.
  - **`409 ONLINE_INTERVIEW_NO_STUDENT_EMAIL`:** BadaBhai has no email for him yet.
  - **`503 ONLINE_INTERVIEW_MEET_UNAVAILABLE`:** Google could not make the link; nothing was saved. Retry.
- **`DELETE`** → `{ interview }` with `status: 'cancelled'`; both are emailed. `404` when there is no scheduled interview.
- **`OnlineInterview`:** `{ id, status: 'scheduled' | 'cancelled', interview_at, duration_minutes, meeting_url: string | null /* null once cancelled */, scheduled_by: 'company' | 'admin', recording_status: 'not_started' | 'live' | 'ended' | 'processing' | 'available' | 'not_recorded' | 'failed' | null, recording_url: string | null /* only when available: the Drive link */ }`.
- **Events:** `online_interview.scheduled` `{ online_interview_id, application_id, job_posting_id, payer_id, worker_id, scheduled_by, interview_at, is_reschedule, has_meet_link }`, `online_interview.cancelled` `{ online_interview_id, application_id, payer_id, worker_id, cancelled_by }`, and later `online_interview.recording_ready` `{ online_interview_id, application_id, payer_id }`. Never a link or an email.
- `Cache-Control: no-store` on all three. The company's email never names the student.
- **Admin:** the same three at `/admin/online-interviews/jobs/:jobId/applicants/:workerId` (`manage_postings`), for any company, following the owner company's place on the switch.
- **Worker read (#3231):** `GET /worker/applications/:applicationId/online-interview` (`WorkerAuthGuard` then `ConsentGuard`; the worker id is the session identity, never a query/body value) → `{ interview: WorkerOnlineInterview | null }` for the signed-in worker's own applied application. `WorkerOnlineInterview` is `OnlineInterview` without `scheduled_by`: `{ id, status, interview_at, duration_minutes, meeting_url, recording_status, recording_url }`. A neutral `404` while `ONLINE_INTERVIEWS_ROLLOUT` is off, for another worker's or unknown application, and while the application's company is off the switch; a malformed application id is `400`. `Cache-Control: no-store`. Read only; no event.

#### `PUT /payer/reach/jobs/:jobId/applicants/:workerId/stage` — move an applicant on the pipeline board

Owner ruling 2026-10-07: payer-web's New / Shortlist / Passed board is saved server-side (it survives a reload and every session with access to the posting sees the same board). **`PAYER_APPLICANT_STAGES_ENABLED` is ON by default since #2737; off remains the kill switch: while off this route is a neutral `404` for every caller** (after the `401` for no session) and the feeds carry no `stage`.

- **Auth:** `PayerAuthGuard` (Bearer), either role. No role gate: like the feed it annotates, the board is governed by **posting ownership** alone — an agent's agency job and an employer's company posting alike. Own per-payer hourly bucket (`payer_applicant_stage`, `PAYER_APPLICANT_STAGE_MAX_PER_HOUR`, default 600), one unit per request (a no-op and a `404` count too), charged before any read; fails closed (Redis down → the same `429`).
- **Path:** `jobId` — the id `GET /payer/reach/jobs/:jobId/applicants` takes: an agency `jobs` id **or** a company `job_postings` id; the server resolves which, exactly as the feed does (jobs first). `workerId` — the row's `workerId`. Both UUIDs (malformed → `400`).
- **Body:** `{ "stage": "new" | "shortlist" | "passed" | "selected" | "hired" }` — strict; any other key (`payer_id`, a note, a posting kind) is a `400`. `new` moves the applicant back to New.
- **The outcome stages `selected` and `hired` (#2747, brief 4B.8)** — a company marks an applicant selected, then hired. **Only while `OUTCOME_STAGES_ROLLOUT` is on for your company** (`off` | `pilot` | `on`, default `off`; `pilot` = the companies in `feature_pilot_payers` for `outcome_stages`). While it is off, either value gets **the same `400` body it always got** (the body validation error naming the three stages), before the posting is looked up. Unlike before, the request reaches that check first: it is charged one unit of the hourly write cap (so it can be a `429`), and a re-send of a stage the row already holds is that `400` too, not `changed: false`. Moving an applicant **out** of an outcome stage (back to Shortlist, say) works whatever the switch says. Requires migration 0166 on the database first.
- **Who may set it:** the session payer must **own** the posting (`jobs.payer_id` / `job_postings.payer_id` — the same check the feed uses), **and** the worker must be on that posting's applicant feed (applied, not withdrawn/skipped, not inside the deletion grace window, and — on an agency job — with a profile, exactly the feed's membership). Otherwise → `404` with `error.message = "Job not found"`, **identical** to the feed's 404 for an unknown id, another payer's posting, or a worker who is not an applicant (no existence oracle). When org tenancy lands (PAY-DB-01) ownership widens to the org and so does the board — the route does not change.
- **Response `200`** (the same shape for a change and for a no-op):
  ```
  { postingId, postingKind: 'company_posting' | 'agency_job', workerId,
    stage, previousStage, changed: boolean }
  ```
  `previousStage` is what the board held before this request (`new` if nobody had moved him). `changed: false` = he already held `stage`: nothing written, no event.
- **Idempotent:** retrying the same body is safe (`changed: false`, same body otherwise). Two sessions moving the same applicant at once serialise; the last write wins, and each response's `previousStage` is the stage it actually replaced.
- **Events:** one event per **real** change, in the same transaction as the write — actor `payer` (the session payer), subject `worker`, payload `{ posting_kind, posting_id, worker_id, stage, previous_stage }` (ids + closed enums only). A move between `new`, `shortlist` and `passed` is `payer.applicant_stage_changed` v1, exactly as before; a move to or from `selected` / `hired` is `payer.applicant_stage_changed_v2` (#2747). No move is reported under both names. A no-op emits nothing.
- **The signal to RVM (#2747 part D):** a real move into `selected` or `hired` of a worker who is an actively linked RVM student also queues one signal to RVM in the same transaction, while `OUTBOUND_SIGNALS_ROLLOUT` is on for your company. It is sent ten minutes later, and only if the mark still stands then. RVM then asks the student for proof and opens a verification task; your mark alone never releases any reward. The response does not change. If the pilot list cannot be read, the move answers `503` and nothing is saved; retry it. The same mark is signalled once, ever: moving him back and marking him again sends nothing new, and an undo sends nothing.
- **The hire record (#2753 item 9):** while `HIRE_RECORDS_ENABLED` is on (default off), a real move into `hired` also confirms your company's hire record for that worker and posting, and a real move out of `hired` takes it back when nothing else (your follow-up answer, the worker desk) confirmed it. Same transaction, nothing in the response changes, and a no-op writes nothing. The records are an admin read (`GET /admin/hires`, [reference](./admin-hires-api-reference.md)).
- **Errors:** `400` bad ids / body, or an outcome stage while `OUTCOME_STAGES_ROLLOUT` is off for your company; `401` no session; `404` flag off, or not settable (above); `429` cap or Redis down; a DB failure is a `5xx`, never folded into the `404`.
- **Web gotchas:** read `stage` from the feed rows (absent ⇒ the flag is off ⇒ keep the local board and do not call this route). Update the row optimistically, then reconcile with the response's `stage`; on `404` re-fetch the feed (the applicant left it). Stages are per posting: the same worker on two postings has two independent stages. payer-web's board still draws three tabs: until the outcome stages get their own, a `selected` or `hired` row shows under Shortlist (`boardTabOf`) with its own badge and no move buttons. The inbox's `?stage=shortlist` filter matches the stored stage exactly, so it does not include them; `?stage=selected` / `?stage=hired` do. **Draw Selected / Hired only when `GET /payer/reach/applicant-stages` says `outcomeStages: true`** (below), not by trying a move.

#### `GET /payer/reach/applicant-stages` — what this company's board may do now (#2747, #2852)

So a screen can draw the Selected and Hired controls only when a move would be accepted, and say that RVM is told only when it is.

- **Auth:** `PayerAuthGuard` (Bearer), either role, then the board flag: **`404` while `PAYER_APPLICANT_STAGES_ENABLED` is off**, exactly like the stage route. No write cap and no event. Sent with `Cache-Control: no-store`.
- **Request:** no params, no query, no body. The company is the session payer's (its tenant key, the same key the stage route uses).
- **Response `200`:**

  ```
  { stages: ('new'|'shortlist'|'passed'|'selected'|'hired')[], outcomeStages: boolean, rvmSignal: boolean }
  ```

  - `stages` — the stages a move may target now, in board order: `['new','shortlist','passed']`, plus `'selected','hired'` while `OUTCOME_STAGES_ROLLOUT` is on for your company.
  - `outcomeStages` — `true` exactly when `stages` includes `selected` and `hired`.
  - `rvmSignal` — `true` when a move into `selected` or `hired` of an **RVM student** (a feed row with `source: 'rvm_student'`) is also sent to RVM: `OUTBOUND_SIGNALS_ROLLOUT` on for your company, and `outcomeStages` too. A BadaBhai worker's mark is never sent, whatever this says.

- **Fails closed, never `5xx` for a switch:** a pilot list that cannot be read answers `false`. Both switches are read at each request, so the answer is a forecast: a move can still be refused (`400`) or answer `503` if a switch changes in between. Re-read on either.
- **Web gotchas:** read it once per board load (and again after a `400` on an outcome move). While `outcomeStages` is `false`, keep today's board: a stored `selected` / `hired` row shows under Shortlist with its badge and no move buttons, and moving it back out still works. Show "RVM is told" only on an `rvm_student` row when `rvmSignal` is `true`; never mention a reward.

### 4.6 Agency (role `agent` only)

> All `/payer/agency/*` routes require `PayerAuthGuard` **+ `PayerRoleGuard` role=`agent`**. A non-agent gets `403` (or no-oracle `404`). `payer_id` is session-derived; never in body. Responses are faceless camelCase views with **no `payer_id`**.
>
> **Org tenancy (ADR-0053, `PAYER_ORG_TENANCY_MODE`; production `off` until the owner arms it).** With it `on`, every agency route works on the agency ORG, not the login: a recruiter's job or invite is owned by the org; every member reads the same jobs, referrals summary and referred-worker list (the same `ref` handles). No request or response shape changes; with it `off` each login is its own agency, as before.

#### `POST /payer/agency/jobs`

- **Body:** `{ trade_key: enum, title: string (1–200, screened), city: string (1–120, screened as a place), area?: string (1–120, screened as a place), pay_min?: int (0–10M), pay_max?: int (0–10M, ≥pay_min), pay_type?: 'in_hand'|'gross'|'ctc', min_experience_years?: int (0–60), max_experience_years?: int (0–60, ≥min_exp), needed_by?: 'immediate'|'soon'|'flexible', description?: string (1–2000, screened), shift?: 'day'|'night'|'rotational', benefits?: string[] (≤12 × ≤80, screened), requirements?: string[] (same caps), role_kind?: RoleKind, match_skill_ids?: 'mskill_*'[] (1–50) }` — `RoleKind` is the same 21-value enum as on `/payer/job-postings`.
- **Response:** `AgencyJobView { id, status: 'open', tradeKey, title, city, area, payMin, payMax, payType, minExperienceYears, maxExperienceYears, neededBy, description, shift, benefits, requirements, roleKind, matchSkillIds, applicantsReceived, createdAt, updatedAt }`.
- **Events:** `job.created` (PII-free: opaque IDs + coarse bands + `role_kind`, the closed enum value or `null`).
- **Mobile gotchas:** Starts `open` (no draft). Pay is whole INR (no paise). `201`.
- **#3285 — agency approval.** Because the job opens at once, creating one is a publish: with `COMPANY_APPROVAL_GATE_ENABLED` on, an agency that is not approved by an admin gets `403` `error.reason: "company_not_approved"` and nothing is created (§3.7). The same applies to `POST /payer/agency/jobs/:jobId/resume`.
- **#1647 (2026-09-22) — `description`, `shift`, `benefits` and `requirements` are now RETURNED.** They were accepted and stored by `POST`/`PATCH` and projected by nothing, so a payer could not see what they had posted and the edit screen had to start those inputs empty with an overwrite warning. **That warning can now be removed** — the view prefills.
- `pay_type` (#1648) states what the ₹ band means; omit it rather than guess. `NULL` renders no pay-type pill.
- **`city` / `area` are screened as places (#1848)** on `POST` and `PATCH`, with the same messages and the same pincode waiver as `/payer/job-postings` (see "`city` and `area` run the same screen as places" in §4.2). A `PATCH` that omits them does not re-screen the stored values.
- **`role_kind` (migration 0131, 2026-09-29) — a SECOND classifier beside `trade_key`, not a replacement.** `trade_key` (15 trades) stays required and stays the job's matching classifier; `role_kind` (21 roles) is display / classification only and never a match input; since 2026-10-05 it reaches the worker card as a role illustration only (ADR-0024 addendum). Optional with no default (`roleKind: null` when omitted — never inferred from `trade_key`). Same errors as the posting contract: unknown value or explicit `null` → `400`.
- **`match_skill_ids` (#1983, ADR-0050 §6.1 step 2) — the job's explicit match input.** The closed `mskill_*` ids the agent picked (the same vocabulary as `GET /payer/match/skills` and the posting form). It feeds only the job's ADR-0050 V1 twin, and it is never inferred from `trade_key`. It is **optional**: omitted stores `[]` (`matchSkillIds: []`, "not chosen yet"). Validation is the **posting form's own**: an id outside the closed set → `400 "unknown match skill id(s): …"`; more than `match_config.max_skills_per_posting` (3 at launch) → `400 "a posting may name at most N skills (got M)"`; `[]` or `null` → `400` (to unset it, use `clear` on PATCH). Duplicates are de-duplicated. `job.created` does **not** carry it (v1 unchanged).

#### `GET /payer/agency/jobs`

- **Response:** `AgencyJobView[]`, newest-first. No pagination.

#### `GET /payer/agency/jobs/:jobId`

- **Response:** `AgencyJobView`, or neutral `404` (unknown/not-owned).

#### `PATCH /payer/agency/jobs/:jobId`

- **Body:** any subset of the create fields (≥1 required), plus `clear?: string[]`. Ordering re-validated against the **result** row (handles one-sided edits).
- **#1652 — `clear: [...]` unsets a field.** Clearable here: `area`, `pay_min`, `pay_max`, `pay_type`, `min_experience_years`, `max_experience_years`, `needed_by`, `description`, `shift`, `benefits`, `requirements`, `role_kind` (0131), `match_skill_ids` (#1983).
  - **`match_skill_ids` edits (#1983):** when present the set **replaces** the stored pick. It is compared order-free, so re-sending the same skills in another order is no change. Omitted leaves it unchanged. `{ "clear": ["match_skill_ids"] }` resets it to `[]` (never `null`; the column is `NOT NULL`). A changed set is validated exactly as on create and reported as `changed_fields: ["match_skills"]` (the key only, never the ids).
  - **`city`, `title` and `trade_key` are NOT clearable on this contract** — they are `NOT NULL` on `jobs`. Note `city` IS clearable on `/payer/job-postings` because `job_postings.city` is nullable: same word, different table, different answer.
  - Same rules as the posting contract: set-and-clear of one field is a `400`, clearing one end of a band is legal, `clear: ["benefits"]` stores NULL while `benefits: []` stores an empty list, and clearing an already-NULL field is not a change.
- **Response:** updated `AgencyJobView`.
- **Events:** `job.updated` (`changed_fields` = keys only; `role_kind` is its own key since 2026-09-29, never reported as `trade_key`; `match_skills` since #1983, an additive key-enum member with no version bump).
- **Mobile gotchas:** Editing a **closed** job → `400` (terminal). Status is not edited here (use close/pause).

#### `POST /payer/agency/jobs/:jobId/close`

- **Body:** empty. **Response:** `AgencyJobView` `status: 'closed'`. `400` if already closed; neutral `404` unknown/not-owned.
- **Events:** `job.closed`. Terminal — no reopen.

#### `POST /payer/agency/jobs/:jobId/pause`

- **Body:** empty. **Response:** `AgencyJobView` `status: 'closed'`.
- **Events:** `job.updated` (`changed_fields: ['status']` — a serving-state toggle, distinct from terminal close).
- **Mobile gotchas:** **Phase-1 reality: pause == close** (the schema has only `open|closed`; there is no `paused` state and **no resume**). The reach feed stops serving a closed job. Do not build a resume affordance against this endpoint.

#### `POST /payer/agency/invites`

- **Body:** `{ campaign?: string (1–64, non-PII tag) }` — **no** phone/name/email/worker-id (faceless).
- **Response:** `{ agency_invite_id: UUID, code: string (opaque, ~12 hex), link: '/i/<code>' }`.
- **Events:** `agency_invite.created` (channel `whatsapp`, optional campaign).
- **Mobile gotchas:** Per-payer hourly mint cap; `429` on cap OR Redis fail-closed (neutral, no reason). The agency shares the `link` manually — **there is no real WhatsApp send** (mock provider; `MESSAGING_ENABLE_REAL=false`). `201`.

#### `GET /payer/agency/referrals/summary`

- **Response:** `{ created: int, clicked: int, accepted: int, minBucket: int }`.
- **Mobile gotchas:** Aggregate-only, no per-invitee rows. Any count `0` may mean "below `minBucket`" — render as `<minBucket` (default `<5`). Worker attribution is **not yet wired** (see appendix), so `accepted` will stay low/zero in Phase 1.

#### `POST /payer/agency/invites/:code/click` — **NOT a primary mobile call (STUB)**

- **Auth:** agency-scoped stub. **Response:** **VERIFIED CORRECTION:** `{ ok: true }` always (even for unknown code — no-oracle), **not** `{ code, status, clicked_at }`.
- **Mobile gotchas:** Local funnel metric only; does not attribute a worker. The real invitee click is the public `POST /invites/:code/click` (worker funnel), not this. You generally do not need to call this from the agency app.

#### `PUT /ops/agency-jobs/:jobId/match-skills` — **OPS ONLY, not a payer/mobile route** (#1983)

- **Auth:** `InternalServiceGuard`, `AdminAuthGuard` **and** the `manage_agency_match_skills` capability (currently `super_admin` only), all required (the `POST /job-postings/:id/reach/widen` precedent, plus the same capability as the Admin Portal twin below, #2902). Any other admin role gets `403`. The recorded actor is the authenticated admin, never a body field.
- **Body:** `{ match_skill_ids: 'mskill_*'[] (0–50) }` (`.strict()`). This is the full desired set; `[]` resets it to "not chosen yet".
- **Response:** `{ job_id, match_skill_ids, changed: boolean }`. An unchanged set (in any order) returns `changed: false` with no write and no event.
- **Errors:** a job that is not an **agency** job (unknown id, a seed/ops row, an employer-owned legacy row) → neutral `404 "Job not found"`. A closed job → `400 "Job is closed and cannot be edited"`. Vocabulary and cap errors are the same as on the agency form.
- **Events:** one `job.updated` v1, actor `ops` (admin id), `payer_id` = the owning agency, `changed_fields: ["match_skills"]`.
- **Why:** ADR-0050 §6.3 step (c) requires ops to set match skills on the live agency jobs before the V1 flip.

#### `GET /admin/agency-jobs` and `GET|PUT /admin/agency-jobs/:jobId/match-skills` — **Admin Portal** (#2144)

- **Auth:** `AdminAuthGuard` plus the dedicated `manage_agency_match_skills` capability. The capability is currently `super_admin` only. These routes do not require `InternalServiceGuard`.
- **Read response:** `{ job_id, payer_id, title, city, status, match_skill_ids, updated_at }`; `GET /admin/agency-jobs` returns the newest agency jobs, bounded by `limit` (1–100, default 50). Unknown or non-agency ids return the neutral `404 "Job not found"`.
- **Write body/response:** the same strict `{ match_skill_ids: string[] }` body and `{ job_id, match_skill_ids, changed }` response as the internal ops route. Validation uses the same closed vocabulary and runtime cap as payer/agency forms.
- **Events:** one `job.updated` v1 on a changed set, with the authenticated admin as actor; unchanged sets write nothing and emit nothing.

#### `GET /admin/match/skills` — **Admin Portal** editor vocabulary (#2207)

- **Auth:** `AdminAuthGuard` plus `manage_agency_match_skills` (currently `super_admin` only), the same gate as the agency-jobs routes above.
- **Response:** `{ skills: [{ skill_id, label, industry_id, related_skill_ids }], max_skills_per_posting }`. `skills` is the same closed vocabulary `GET /payer/match/skills` serves, sorted by `skill_id`. `max_skills_per_posting` is the live `match_config` cap that the PUT enforces, read on every call.
- **Events:** none. It is a read-only route, and the PUT records the decision taken with it.

#### The numbers screen — **Admin Portal** (#2755)

- `GET /admin/numbers/definitions` (the catalogue of the weekly figures), `PUT|DELETE /admin/numbers/test-accounts/:payerId` (mark or unmark a test company, `payers.is_test_account`) and `GET /admin/numbers/weekly?city=&trade=&weeks=` (every figure with this week, last week, the change and the series, read only from the `numbers_weekly` snapshot a nightly sweep keeps; 503 before its migration). Capability `read_business_numbers` (super_admin, ops_admin), NOT the `read_entities` floor that `GET /admin/finance/summary` uses; a neutral 404 while `ADMIN_NUMBERS_ENABLED` is off. Contract: [admin-numbers-api-reference.md](./admin-numbers-api-reference.md).

### 4.7 Admin posting detail (NOT a payer/mobile route — for reference)

#### `GET /admin/job-postings/:id`

- **Auth:** `AdminAuthGuard` + capability `read_entities`. Never called by the payer app.
- **Response (`AdminJobPostingDetail`, snake_case):** the list fields plus `description`, `shift`, `needed_by`, `boosted_until`, `previous_status`, `applied_count`, `skipped_count`, `updated_at`, and — **added 2026-09-29** — `area`, `min_experience_years`, `max_experience_years`, `pay_type`, `requirements`, `benefits`, `role_kind`. Every one is a nullable, PII-free card field the owning payer already reads back; `role_kind` is returned **raw** (the admin UI labels it with `jobRoleLabel()` and shows the raw id when it is not one of the 21). Explicit column select — never a bare `select()`.
- **`payer_role` (added 2026-10-06, #2032):** `'employer' | 'agent' | null`, next to `payer_id`, on `GET /admin/job-postings` (list) and `GET /admin/job-postings/:id`, and on every row of `GET /admin/finance/ledger` and `GET /admin/finance/orders` — and, **added 2026-10-07 (#2106)**, on every `top_balances[]` row of `GET /admin/finance/summary` (`{ payer_id, payer_role, balance }`). It is `payers.role`, read through one `LEFT JOIN payers ON payers.id = <row>.payer_id` inside the page query (no per-row lookup). `null` when `payer_id` is null or resolves to no `payers` row (these columns carry no FK). Additive — consumers that ignore it are unaffected; admin-web uses it to link to `/companies/:id` (`employer`) or `/agencies/:id` (`agent`) and falls back to `/companies/:id` on `null` — on `top_balances` too since the admin-web pass-through (#2138), which also treats an absent `payer_role` as `null`.

---

### 4.8 All-candidates search (ADR-0040 / E2 — the "Candidates" tab and the app's Find)

Owner rulings 2026-11-03: payer-web's **Candidates** opens on **All candidates** (this search) with the applicant inbox one click away as **Applied**; the payer app's Find tab has the same two views. Company **and** agency sessions. The card, the 1-credit unlock (`POST /payer/unlocks` with `job_id: null`), the relay reveal and the masked résumé are the applicant flow, unchanged. Wire examples for both routes: `packages/types/fixtures/candidate-search-contract.json` (parsed by the API, payer-web and the payer app).

#### `POST /payer/candidates/search`

- **Auth:** `PayerAuthGuard` (Bearer), either role. Own per-payer hourly bucket (`payer_candidate_search`, `PAYER_CANDIDATE_SEARCH_MAX_PER_HOUR`, default 120), one unit per page, charged before any read; fails closed (Redis down → the same `429`). `200`, not `201` — it creates nothing.
- **Body** (snake_case, `.strict()` — any other key, including `payer_id`, is a `400`; a missing body is `{}`):
  - `skill_ids` — up to 5 closed `mskill_*` ids (`GET /payer/candidates/filters` → `roles`). Unknown ids and duplicates are a `400`, never ignored. An id whose label another id shares ("3D CAD Designer") searches both.
  - `experience` — years on the lead role: `under_1` | `1_3` | `3_5` | `5_10` | `10_plus` (`[min, max)` months, bucketed to 6).
  - `industry_id` — `ind_industrial_manufacturing` | `ind_quick_commerce`.
  - `industry_experience` — the same buckets, over calendar months in the lead role's industry.
  - `city` — a city the gazetteer recognises (any other text is a `400`, so the filter can never probe a free-text location the card hides), matched against every spelling of it the pool records (offer the `cities` from the filters route).
  - `strict` — default `false`. Opt-in, never remembered (ADR-0040 Decision 2).
  - `limit` `1..50` (default 20); `cursor` — the previous `nextCursor`, untouched.
- **Who is in the pool (membership, never a filter, both modes):** the worker's LATEST consent row is unrevoked and lists `employer_sharing` (a tie on `accepted_at` must pass on every tied row); `deletion_scheduled_at IS NULL`; `status` `pending` or `active`; at least one `worker_skill` with `wants = true`. Nobody else is served or counted. Skills a worker switched off are invisible (never matched, never on the card).
- **A worker who left company search is not in it (#2753 item 6, behind `SEARCH_EXIT_ENABLED`, default off):** a worker can turn "companies can find me" off in the worker app while keeping his consent. While he is out he is absent from every company's search, its counts and the `cities` filter — a student your company holds a named-company search grant for included — and he comes back when he turns it on again. A company he applied to still sees him on its applicant lists and can still open him (below). Off, nothing changes.
- **Filters reorder by default (ADR-0040 Decision 1):** candidates whose RECORDED values match every filter lead; everyone else follows by the rank key; nobody is removed. `strict: true` drops only the definite non-matches. An **unrecorded** value is neither a match nor a "no": strict keeps it, and it is counted in `unrecorded`, never in `matched` (Decision 4). Unrecorded means: a NULL city or one the gazetteer does not recognise; 0 role months; and no industry-tenure row or a 0-month one (the derivation writes 0 for "we do not know"). The counts arrive with every page, empty or not (Decision 3).
- **Order:** `filter_match DESC`, then the ADR-0036 §2 key with the role filter standing in for the posting's skills: effective tier (asked role 1, related role 2 — promoted to 1 at the live `tier_floor_months` — neither 3) ASC, role months DESC, industry months DESC (unrecorded last), last-active day DESC, worker id ASC. No score, no weight; nothing a payer buys enters it.
- **Response:**

  ```
  { total, matched, unrecorded, filtered, strict,
    candidates: [ { workerId, matchesFilters, matchTier: 1|2|null,
                    role: {id,label}, otherRoles: [{id,label}],          // wanted roles only, ≤4 others
                    skillMonths,                                          // bucketed to 6
                    industry: {id,label}, industryMonths: number|null,    // floored to 6; null = not recorded
                    city: string|null,                                    // gazetteer-recognised only
                    tradeLevels: [ TradeLevelBadge ],
                    isSample: boolean } ],                                // R74: a seeded demo profile
    nextCursor: string|null }
  ```

  `workerId` is the id `POST /payer/unlocks` takes (`job_id: null` for a search row). **Masked:** no name, phone, photo, employer, salary, address or free text — identity is only released by an unlock.

  **#2747:** every row also carries `source` (`'rvm_student'` only for a student your company holds a named-company search grant for, §4.5), `notRecentlyActive` while `WORKER_ACTIVITY_ENABLED` is on (#2753, §4.5; a mark only, the search order is unchanged), and, while `APPLICANT_FACTS_ROLLOUT` is on for your company, the six facts before paying (`firstName`, `tradeLine`, `expectedSalary`, `machines`, `area`, `lastActiveOn`; §4.5). With the switch on, the "no name, no salary" line above becomes "no surname, no phone".

  **#2838 daily cap (search only):** your company sees the facts for at most `APPLICANT_FACTS_SEARCH_DAILY_DISTINCT_CAP` (default 300) different workers per IST day. A worker already shown today keeps his facts on later pages; a new worker past the cap is still listed, with every fact `null` ("not given"), exactly like a worker who has not agreed to share. The cap never changes who is listed, the order, or the counts. The applicant lists (`/payer/applicants`, the posting inbox) are not capped.

- **Sample candidates (R74, 2026-11-04):** `isSample: true` marks a synthetic-workforce seed row shown for demos, not a person. Clients badge the card "Sample candidate" and offer no unlock. `POST /payer/unlocks` for a sample worker returns the normal neutral `unavailable` body with **no credit debited and no unlock row written** (only `unlock.requested` is recorded). Sample rows are ranked and counted like any other candidate.
- **Cursor:** opaque base64url of `{ v: 1, f: <search fingerprint>, w: <last worker served>, o: <rows served> }` — it names who you were last shown, never a sort key. Bound to its search: reused under different filters or `strict` → `400`. The next page resumes after that worker's current position (or, if he has left the pool, at position `o`).
- **Events:** one `payer.candidate_search_performed` v1 per page — the shape (closed role ids, which filters were engaged as booleans, strict, first page, page size, the three counts); never a worker id or a city. While the facts switch is on, `payer.candidate_search_volume_alert` v1 once per company per IST day when the distinct workers shown facts reach half the daily cap, and once at the cap (#2838).
- **Errors:** `400` bad body / unknown role / malformed or foreign cursor; `401` no session; `429` cap or Redis down; a DB failure is a `5xx`.

#### `GET /payer/candidates/filters`

- **Auth:** `PayerAuthGuard` (Bearer), either role. Its own per-payer bucket (`payer_candidate_filters`, the same `PAYER_CANDIDATE_SEARCH_MAX_PER_HOUR` cap), never the search's. The city list is cached per process for a minute.
- **Response:** `{ roles: [{id,label,industryId}], industries: [{id,label}], experienceBuckets: [{id,label}], cities: string[], maxRoles: 5 }`. `roles` is one option per label; `cities` are the gazetteer-canonical cities the eligible pool actually records (A→Z).

### 4.9 Campus-drive requests (#2746)

A company asks RVM's placement team for a campus drive; the team schedules it in BadaBhai Campus and the company sees the date here. The drive itself is a Campus record; BadaBhai keeps the request, the decision and Campus's reference (`campus_drive_ref`).

Behind the `campus_drive_requests` switch (`CAMPUS_DRIVE_REQUESTS_ROLLOUT`: `off` | `pilot` | `on`, read per company by its tenant key). **Default `off`.** The switch gates NEW requests only (owner ruling R1, 14 Nov 2026): while it is not live for the company (removed from the pilot, or off everywhere), **`POST /payer/campus-drive-requests` is a plain `404`** (no body detail), and the list, read and cancel of requests the company already made keep working.

- **Auth (every route):** `PayerAuthGuard` + `PayerRoleGuard` role=`employer`. An `agent` session gets the house `403` (`"Payer role is not permitted for this resource"`) on every route, reads included. The company is the session's: no body or path carries a company id. Every read and write is tenant-scoped in the query; another company's request is the same `404` as an unknown one.
- **Who may ask (create only):** a **verified** employer: the company record's admin review is `verified` (`PATCH /admin/companies/:id`, `verification_status`) **and** a GSTIN is on file, and nothing else (owner ruling 14 Nov 2026; the phone route can be added later). A phone-verified owner does not count. Otherwise `403` with `error.reason: "company_not_verified"` and `error.missing: ("admin_approval" | "gst_number")[]`, in that order, for the app to list. Under org tenancy `on` a team member is judged by the company's record; in `off`, only the company's own login is. The company's ACCOUNT must be `active` as well (under tenancy `on`, the company's founding account, not the team member's login): otherwise `403` with `error.reason: "company_not_active"`, checked before the verification.
- **Cap on open requests (#2768, owner ruling 15 Nov 2026):** a company holds at most `CAMPUS_DRIVE_MAX_OPEN_REQUESTS` (default **3**) OPEN requests, `requested` or `scheduled`, counted per company (the org under tenancy `on`). A new request above it is `409` with `error.reason: "drive_request_limit_reached"`, `error.limit` and `error.open`; nothing is written. Cancelled, declined and completed requests do not count, so a cancel (or the placement team declining or completing one) frees a place. The cap is checked last: a body another rule refuses gets that refusal first.
- **Not built here:** an email when a drive is decided (#2767).

#### `POST /payer/campus-drive-requests`

- **Headers:** `Idempotency-Key` **required**: 8–200 characters of `A-Z a-z 0-9 . _ : -`. Missing or malformed → `400` `error.reason: "idempotency_key_required"`. Mint one key per request the user means to make and reuse it on every retry of that request.
- **Body (strict: an unknown key is a `400`):**
  - `job_posting_id?: uuid`: one of the company's **own** postings, any audience (it is context for the roles). A foreign or unknown id → `404`.
  - `branch_ids?: int[]` (≤ 50): RVM location ids, each an **active** branch option (`GET /payer/job-postings/audience-options` lists them). `[]` or omitted = any branch. Stored sorted and de-duplicated.
  - `preferred_from`, `preferred_to`: `YYYY-MM-DD`, real dates, `from ≤ to`, `from` not before **today in India**, `to` at most a year after it.
  - `openings: int` (1–1000).
  - `roles_note?: string` (1–1000): free text for the placement team. Hidden characters (control, invisible format, bidi, lone surrogates) are removed; ZWNJ and ZWJ, which Indic spellings need, are kept. **Refused** when it holds a phone number, an email or another ID (the house hard-identifier check, run on the note itself AND on a normalised copy, digits of any script read as ASCII, full-width characters folded, combining marks dropped; either refuses, and the note is stored as cleaned, never as the normalised copy): put the contact person in the contact fields. A long digit run joined by a hyphen or a space reads as a phone or an ID and is refused, commas or not (`15000-18000`, `15,000-18,000`), and so are batch years joined that way (`2024-2025-2026 pass-outs`, `2024 2025 2026 pass-outs`): write a range with words (`15,000 to 18,000`) and years with a slash (`2024/2025/2026`). A slash is not a separator, so dates (`12/11/2026 - 15/11/2026`), class years (`2024/2025/2026 pass-outs`), machine models (`VMC 850/1060/1260`), PIN codes (`411057/411018`) and `12000/18000` are accepted. A note with nothing visible left (only spaces, newlines, ZWNJ or ZWJ) is stored as no note.
  - `contact_name: string` (1–120) and `contact_phone: string` (E.164, `+919876543210`): the person the placement team calls. Stored only as AES ciphertext. The name follows the note's hidden-character rule on one line (a tab or line break becomes a space); a name with nothing visible left (only spaces, ZWNJ or ZWJ) is `400` `contact_name_required`.
- **Response `201`:** the request (shape below), `status: "requested"`.
- **Repeats:** the same key with the same body answers the **first** request (`201`, same `id`), for as long as the request exists: the key is stored on the row and unique per company. The same key with a **different** body → `409` `error.reason: "idempotency_key_reused"`. A duplicate that arrives while the first is still running → `409` `error.reason: "in_flight"`: re-read the list, do not re-post. A refused attempt stores nothing, so the same key works for the corrected body (a refusal is still replayed for that key and body for the 180-second retry window, the house rule: after `drive_request_limit_reached`, a new ask is a new key). A repeat of a stored key answers its request even when the company is at the cap.
- **Errors (`error.reason`):** `400` `preferred_dates_in_past`, `preferred_dates_too_far`, `roles_note_has_identifier` (`error.identifier`: `phone` | `email` | …; the text is never echoed), `contact_name_required`, `targeting_option_not_offered` (names the branch ids); `403` `company_not_active`, `company_not_verified`; `404` posting not the company's; `409` as above, and `drive_request_limit_reached` (`error.limit`, `error.open`): show it with a pointer to the company's open requests, where it can cancel one.
- **Events:** `campus_drive.requested` v1 in the same transaction (ids, enums and dates only: `campus_drive_request_id`, `payer_id`, `job_posting_id`, `branch_ids`, `preferred_from`, `preferred_to`, `openings`, `has_roles_note`, `is_test`). Never the contact or the note.

#### `GET /payer/campus-drive-requests`

- **Query:** `limit` (1–100, default 20), `cursor` (the previous page's `next_cursor`, untouched; anything else → `400`). Unknown keys → `400`.
- **Response:** `{ drive_requests: Request[], next_cursor: string | null }`, newest first.

#### `GET /payer/campus-drive-requests/:id`

- One of the company's own requests. Unknown or foreign → `404`; a malformed id → `400`.

#### `POST /payer/campus-drive-requests/:id/cancel`

- **Body:** empty. Allowed from `requested` **and `scheduled`** (a company may call off a scheduled drive; Campus reads the cancellation in its feed and handles its own drive record). A repeat cancel → `200` with the request unchanged.
- **Errors:** `409` `error.reason: "drive_request_not_cancellable"` (`error.status`: `declined` | `completed`); `404` unknown or foreign.
- **Concurrency:** the cancel and the placement team's decision take the same row lock and run one after the other. Whichever commits first stands: a decision that arrives after a cancel is refused.
- **Events:** `campus_drive.cancelled` v1 (`campus_drive_request_id`, `payer_id`, `previous_status`), once.

#### The request, as the company reads it

```json
{
  "id": "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  "job_posting_id": "b2c4e6f8-1a3b-4c5d-8e7f-90a1b2c3d4e5",
  "branch_ids": [1],
  "preferred_from": "2026-12-01",
  "preferred_to": "2026-12-15",
  "openings": 12,
  "roles_note": "CNC operators and setters for two shifts.",
  "contact": { "name": "Ravi Sharma", "phone_last4": "0001" },
  "status": "scheduled",
  "scheduled_on": "2026-12-05",
  "campus_drive_ref": "campus-drive:000417",
  "decision_reason": null,
  "decided_at": "2026-11-20T03:30:00.000Z",
  "cancelled_at": null,
  "created_at": "2026-11-14T06:15:00.000Z",
  "updated_at": "2026-11-20T03:30:00.412Z"
}
```

- `status`: `requested` → `scheduled` | `declined` (the placement team); `scheduled` → `scheduled` (a reschedule: new date) | `declined` | `completed`; `requested` | `scheduled` → `cancelled` (the company). `declined`, `completed` and `cancelled` are final.
- `scheduled_on` and `campus_drive_ref`: set while `scheduled`, kept on `completed`, cleared on `declined`.
- `decision_reason`: the placement team's note on its latest decision (a decline's reason), shown as written.
- `contact`: what the company entered, the phone only as its last four digits (the `GET /payer/me` rule). `null` once erased (a DPDP request, or the login that entered it deleted its account); the request stays.

## 5. Role Model

| Concept      | Value      | Meaning                                                                                                                                                                                                                                    |
| ------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account role | `employer` | Company / direct hirer. Uses `/payer/job-postings/*`, capacity, unlocks, reach, credits.                                                                                                                                                   |
| Account role | `agent`    | Agency. Posts agency jobs via `/payer/agency/*` (agency jobs, invites, referrals); shares capacity, unlocks, reach and credits with employers. **Cannot write company postings** (#1885) — reads its own pre-existing `job_postings` only. |

- The role is set at account creation (`signup` `role`) and is carried in the JWT and returned by `login/verify` + `GET /payer/me`. Use it for UI gating, but **the backend enforces it** (`PayerRoleGuard` + `@PayerRoles('agent')` on `/payer/agency/*`; `@PayerRoles('employer')` on the `/payer/job-postings` writes and chat publish — #1885). Do not rely on client-side role checks for security.
- **Owner vs recruiter (org-member roles, ADR-0027 / B5.3, #2079).** Every payer is a member of one org with `org_role` `owner` | `recruiter` (a self-signed-up payer is the `owner` of their solo org). Read it from `GET /payer/me` `orgRole` (always current). The payer JWT also carries `org_id` + `org_role` claims minted at login/refresh — a display hint only, absent on tokens minted before #2079 (treat absent as `recruiter`). **Owner-only, enforced server-side** by `PayerOrgRoleGuard` (current role from the DB per request): `POST /payer/org/members`, `DELETE /payer/org/members/:id` → `403` for a recruiter; and the agency money routes `POST`/`GET /payer/agency/kyc`, `GET /payer/agency/earnings`, `POST`/`GET /payer/agency/payouts` (ADR-0053 O-5) — a recruiter gets the same `403`, but only once `AGENCY_PAYOUTS_ENABLED` is on: while it is off every caller gets the same neutral `404`. **Credit purchase is NOT owner-only** (owner ruling 2026-10-07): `POST /payer/credits`, `/credits/order` and `/credits/verify` are open to any authenticated payer, recruiters and payers with no org membership included. Mobile must not surface payment flows anyway (CLAUDE.md §12).
- **Invite email outcome (#3178, additive).** `POST /payer/org/members` answers the masked member view plus `delivery`: `sent` only when the invite email was handed to the email service, `not_sent` while real invite email is off (`MEMBER_INVITES_ENABLE_REAL`, default off). On `not_sent` a client must not say the invite was sent: the invitee has no link yet. A failed real send is a `503` after the invite is saved; inviting the same email again issues a fresh link and sends again. The response never carries the link or its token.

Which surface each role can call:

| Endpoint group                                                                                                                                    | `employer`     | `agent`                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------- |
| Auth / `/payer/me` / credits / capacity                                                                                                           | ✅             | ✅                            |
| `GET /payer/job-postings`, `GET /payer/job-postings/:id`                                                                                          | ✅             | ✅ (own rows only, read-only) |
| `/payer/job-postings` writes (create, PATCH, close, pause, resume, plan, boost, quota-topup), `POST /payer/job-posting-chat/sessions/:id/publish` | ✅             | ❌ `403` (#1885)              |
| `/payer/unlocks/*`, `/payer/reach/*`, `/payer/resume-disclosures`                                                                                 | ✅             | ✅                            |
| `/payer/agency/*` (jobs, invites, referrals)                                                                                                      | ❌ `403`/`404` | ✅                            |

---

## 6. PII / Faceless Rules the App MUST Honor (Invariant #2)

- **All worker references are opaque UUIDs** (`workerId`). Never expect, request, display, or log a worker's name, phone, address, employer, or ID-doc data — they are not in any response by construction.
- **Applicant feed is faceless**: only `workerId` + ranking signals + **coarse banded** fields (`experienceBand`, `tradeLabel`, `cityLabel`) and label-only `reason` strings. No free-text PII.
- **Contact reveal returns a routed relay handle only** (`relay_handle` + `channel`), **never a raw phone**. Render it inside the in-app relay; do not log it. Resume-disclosure (when wired) carries masked initials only.
- **The payer's own contact is masked**: `GET /payer/me` returns `phoneLast4` (last 4 digits) — never raw E.164. This is the payer's own data, returned only to themselves, never eventized.
- **Never send `payer_id`** in body/query — session is the identity (XB-A).
- **Never send price/amount/credits/quota** — send only the `tier` / `pack_code` code; the server resolves money from config.
- **Secure logging**: log only opaque IDs, HTTP status, timestamps, and `requestId`. Never log tokens, names, phones, relay handles, signed URLs, or amounts.
- **Events are PII-free and keys-only** on updates (`changed_fields` carries field names, not values) — you never need to (and must not) reconstruct PII from them.

---

## 7. Appendix — Endpoints NOT Yet Mobile-Ready

Stub or back these out behind a feature flag; do not ship them as working flows.

| Endpoint / feature                                                                                     | Status                                          | Why / what's needed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /job-postings/:id/plan` (buy plan tier)                                                          | **NOT READY — IDOR / auth-gap**                 | Unauthenticated; trusts body `payer_id` (no guard). Any caller can buy for any payer. Mobile must wait for a payer-authed `POST /payer/job-postings/:id/plan`. Also mock-payment only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /job-postings/:id/boost` (buy boost)                                                             | **NOT READY — IDOR / auth-gap**                 | Same as plan: unauthenticated, body `payer_id` trusted. Needs a payer-authed route. Mock-payment only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /payer/resume-disclosures` + `GET /payer/resume-disclosures` (masked resume)                     | **BACKEND LIVE, FRONTEND MOCK**                 | The payer-authed endpoint exists (returns `{ ok, disclosure_id, status:'disclosed', resume_url (signed), expires_at }` or neutral `unavailable`; free, no credit). But payer-web still mocks it. Safe to integrate against the live backend; verify in staging first. Render the signed `resume_url` short-lived; never log it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Posting **pause / resume / quota top-up** (company postings)                                           | **NOT READY — no backend**                      | Web portal `pausePosting`/`resumePosting`/`topUpPostingQuota` are **mock-store only**. The `job_postings` schema has **no `paused` state** and **no quota column**. Stub in the app until backend wires `POST /payer/job-postings/:id/pause` + resume + quota.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Posting **plans/boosts for payers** (payer-authed)                                                     | **MISSING ENDPOINT**                            | No payer-authed plan/boost purchase route exists; only the IDOR ops routes above. Buyers are blocked until built.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Credit **history / top-up ledger**                                                                     | **PARTIAL — balance live, history synthesized** | `GET /payer/credits` (balance) and `GET /payer/unlocks` (spends) are live; there is **no** credit-ledger/top-up-history endpoint. Build history from those two; do not expect a server ledger.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Per-posting **applicant quota** field                                                                  | **MOCK-ONLY**                                   | Live posting rows have no `applicantQuota`; it's config-sourced. Do not display a per-posting quota for live rows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Org-member / team management** (owner vs recruiter)                                                  | **LIVE (web)**                                  | `GET/POST /payer/org/members`, `DELETE /payer/org/members/:id`, `POST /payer/org/invites/accept` (B5.3); writes owner-only. The caller's role is `GET /payer/me` `orgRole` (#2079). Accept answers **409** `"This invite can't be accepted with this account"` (one body, no reason given) when the caller is already in another team, owns a team with other members, or has a different role (employer vs agent) from the inviting org's owner (ADR-0053 §3.5). The token is not consumed. Two accepts by the same account at the same instant cannot both land, and neither can an owner's invite racing that owner's own accept of another org's invite: both paths run under one per-account lock (risk R65, PAY-DB-01 P3). The losing invite answers **409** `"This organization can't invite members right now"` and sends no email. Mobile: no team UI planned. |
| Worker **attribution** to agency invite                                                                | **STUB — no caller**                            | `attributeWorkerToInvite()` exists server-side (consent-gated) but is **not wired** to onboarding; `agency_invite.accepted` does not fire yet. Referral `accepted` counts stay ~0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Real **WhatsApp invite send**                                                                          | **MOCK**                                        | `MESSAGING_ENABLE_REAL=false`. Agency copies the `link` manually; no platform send.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Real **payments** (credits/capacity/any purchase)                                                      | **MOCK**                                        | `PAYMENTS_ENABLE_REAL=false` (fail-closed). All money flows are mock ledgers in Phase 1; `real_call:false`. Do not integrate a real payment SDK.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Agency **payouts / commissions / KYC**                                                                 | **FLAG-GATED (legal-gated)**                    | Server-side routes exist — `POST`/`GET /payer/agency/kyc`, `GET /payer/agency/earnings`, `POST`/`GET /payer/agency/payouts` — but answer a neutral `404` to everyone while `AGENCY_PAYOUTS_ENABLED` is off (the default; launch is behind legal/§7 human gates). When on: agent-only, **owner-only** (ADR-0053 O-5: a recruiter gets `403`), org-level, mock money. Do not build against them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Production **identity provider** (`supabase` login)                                                    | **INERT**                                       | `PAYER_LOGIN_METHOD` supports `supabase` but it's inert without keys. Email-OTP is the live method. WhatsApp OTP is mock.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Ops surfaces: `/job-postings/*`, `/reach/jobs/:jobId/applicants`, `/unlocks/*`, `PUT /pricing/catalog` | **OPS-ONLY / unauthenticated**                  | Not payer-authed; do **not** call from mobile. Use the `/payer/*` equivalents. `/reach/jobs/:jobId/applicants` is the ops **ranked worker pool** (suggested workers, not applicants) — never a payer list (#1898).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /payer/agency/invites/:code/click`                                                               | **STUB**                                        | Returns `{ ok: true }` always; local funnel only, no worker attribution. Generally not needed from the app.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

---

### Quick auth recap for the impatient

1. `POST /payer/signup` or `POST /payer/login/request` → user gets emailed a code.
2. `POST /payer/login/verify { email, code }` → store **body** `access_token` (Keystore).
3. Send `Authorization: Bearer <token>` on every call. **No cookies. Ignore `x-session-token`.**
4. On `401`: `POST /payer/refresh` (Bearer) once → new **body** token → retry; else re-login.
5. `POST /payer/logout` → `204`, then wipe the local token.
6. `is_new_payer` is always `false` — don't trust it.
