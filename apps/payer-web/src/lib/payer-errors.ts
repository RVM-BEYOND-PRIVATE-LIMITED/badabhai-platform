/**
 * Typed payer-API errors, dependency-free so both the server-only transport and
 * the Server Actions (and their node-env tests) can share them without pulling
 * `server-only` into a test import graph.
 */

/**
 * A non-2xx answer from the payer API, with its HTTP status TYPED (`status`) — the transport's
 * class-only error (`payer-http.ts`). No body is carried: a deny reason is never surfaced
 * (no-oracle / no PII), so the status is all a seam may branch on.
 *
 * The message is the transport's historic `payer API <path> returned <status>` shape, byte for
 * byte, so anything that still reads the message (a log line, an older handler, a page that shows
 * it) is unchanged. A seam reads the status through {@link httpStatusOf} / {@link isPayerStatus},
 * never by matching the message.
 */
export class PayerHttpError extends Error {
  readonly status: number;
  /** The API path the request went to (no origin) — the same text the message names. */
  readonly path: string;

  constructor(path: string, status: number) {
    super(`payer API ${path} returned ${status}`);
    this.name = "PayerHttpError";
    this.path = path;
    this.status = status;
  }
}

/**
 * The transport's message shape, for an error built OUTSIDE it — a test's fake transport, or a
 * module instance other than this one (`instanceof` is per module instance). Anchored at both
 * ends and read from the END, so `returned 4000` is no status and `… returned 400 returned 500`
 * is a 500 — exactly what the old `endsWith(" returned 429")` checks read.
 */
const TRANSPORT_MESSAGE = /^payer API .+ returned (\d{3})$/;

/**
 * The HTTP status of a payer-API failure, or null when `e` is not one (a network error, a parse
 * failure, a {@link PriceMismatchError} — deliberately never read as a bare 409 — or the 401
 * session expiry, which has its own class).
 *
 * Reads a {@link PayerHttpError}'s typed `status`. An `Error` whose message is exactly the
 * transport's `payer API <path> returned <status>` shape counts too, so an error made elsewhere in
 * that shape (a test's fake transport) keeps working; nothing else does.
 */
export function httpStatusOf(e: unknown): number | null {
  if (e instanceof PayerHttpError) return e.status;
  if (!(e instanceof Error)) return null;
  const match = TRANSPORT_MESSAGE.exec(e.message);
  return match ? Number(match[1]) : null;
}

/** Did the payer API answer `status`? (See {@link httpStatusOf} for what counts.) */
export function isPayerStatus(e: unknown, status: number): boolean {
  return httpStatusOf(e) === status;
}

/** One field issue from a validation 400 — `{ path, message }`, never the value. */
export interface ApiFieldIssue {
  /** The offending field path, e.g. `role_title` or `requirements.0`. */
  path: string;
  /** A static, field-naming reason. Never echoes the offending content. */
  message: string;
}

/**
 * A 400 the API refused with per-field `issues`. A {@link PayerHttpError} (status 400, the
 * transport's historic `payer API <path> returned 400` message), so every 400 check still
 * matches it; `issues` is the additive payload a form maps to inline field errors.
 *
 * SAFE TO SURFACE: the backend builds every message from a FIELD NAME and a fixed
 * reason (see `screenWorkerVisibleText`), never from the refused value — so echoing
 * it back to the payer is not the leak the refusal just prevented.
 */
export class PayerValidationError extends PayerHttpError {
  readonly issues: readonly ApiFieldIssue[];

  constructor(path: string, issues: readonly ApiFieldIssue[]) {
    super(path, 400);
    this.name = "PayerValidationError";
    this.issues = issues;
  }
}

/**
 * A 403 on a gated surface: a company payer on a recruiter-only surface (#2187), or a
 * recruiter on an owner-only money surface (#2178, ADR-0053 O-5 — `Org role is not
 * permitted for this resource`). A {@link PayerHttpError} (status 403, the transport's
 * historic message), so every 403 check still matches it — the same pattern as
 * {@link PayerValidationError}. A seam that wants the neutral owner-only / agency-only
 * state narrows it with {@link isPayerForbiddenError} (or {@link isPayerStatus} 403,
 * which reads the same status across module instances).
 */
export class PayerForbiddenError extends PayerHttpError {
  /** The API's machine-readable `reason` when the 403 names one (a campus-drive refusal). */
  readonly reason: string | null;
  /**
   * A campus-drive `403 company_not_verified` names the steps missing, in order
   * (`admin_approval` | `gst_number`). Empty for every other 403, which names none.
   */
  readonly missing: readonly string[];
  /**
   * #3103 — the API's machine-readable `code` when the 403 names one. The compulsory
   * company-registration gate answers `code: "COMPANY_PROFILE_INCOMPLETE"`; every other 403
   * names none. Compared case-insensitively through {@link isCompanyProfileIncomplete}.
   */
  readonly code: string | null;
  /**
   * #3290 — the company's approval state when the API refused a publish/resume/order with
   * `reason: company_not_approved` (`pending` | `rejected` | `suspended`); null for every other
   * 403. The message for each state lives in `company-approval-messages.ts`.
   */
  readonly companyStatus: string | null;

  constructor(
    path: string,
    reason: string | null = null,
    missing: readonly string[] = [],
    code: string | null = null,
    companyStatus: string | null = null,
  ) {
    super(path, 403);
    this.reason = reason;
    this.missing = missing;
    this.code = code;
    this.companyStatus = companyStatus;
  }
}

export function isPayerForbiddenError(e: unknown): e is PayerForbiddenError {
  return e instanceof PayerForbiddenError;
}

/**
 * #3103 — the `code` the compulsory company-registration gate answers a gated route with. The
 * API's guard throws `{ code: "COMPANY_PROFILE_INCOMPLETE" }`; the frontend compares
 * case-insensitively so a lower-case variant (the issue's spelling) is read too.
 */
export const COMPANY_PROFILE_INCOMPLETE_CODE = "COMPANY_PROFILE_INCOMPLETE";

/**
 * Was this 403 the company-registration gate? A redirect signal, never a generic error: the
 * fetch layer bounces the payer to onboarding, and no surface may render it as an outage.
 */
export function isCompanyProfileIncomplete(e: unknown): boolean {
  if (!(e instanceof PayerForbiddenError)) return false;
  const code = (e.code ?? e.reason ?? "").toUpperCase();
  return code === COMPANY_PROFILE_INCOMPLETE_CODE;
}

export function isPayerValidationError(e: unknown): e is PayerValidationError {
  return e instanceof PayerValidationError;
}

/**
 * A 400 the API refused with a machine-readable `reason` and no field `issues` (#2635:
 * `posting_trade_required`). A {@link PayerHttpError} (status 400, the transport's historic
 * message), so every 400 check still matches it — the same pattern as {@link PayerConflictError}.
 * Only the `reason` is carried, a closed code a seam branches on; the API's message never is.
 */
export class PayerBadRequestError extends PayerHttpError {
  readonly reason: string;

  constructor(path: string, reason: string) {
    super(path, 400);
    this.name = "PayerBadRequestError";
    this.reason = reason;
  }
}

/**
 * #2635 — the `reason` on the 400 a company gets when a write would leave a LIVE job outside the
 * 16 postable trades: publishing one that names none of them, or moving a live one off them.
 */
export const POSTING_TRADE_REQUIRED_REASON = "posting_trade_required";

/** Was a company job refused for want of one of the 16 trades? Read by `reason`, never the message. */
export function isPostingTradeRequired(e: unknown): boolean {
  return e instanceof PayerBadRequestError && e.reason === POSTING_TRADE_REQUIRED_REASON;
}

/**
 * #2746 — a posting write named targeting with an audience that has no RVM part.
 * Read by the API's `reason`, never its message.
 */
export const TARGETING_NEEDS_RVM_AUDIENCE_REASON = "targeting_needs_rvm_audience";
/** #2746 — a targeting id is not an active option of its kind (an id already held stays valid). */
export const TARGETING_OPTION_NOT_OFFERED_REASON = "targeting_option_not_offered";

export function isTargetingNeedsRvmAudience(e: unknown): boolean {
  return (
    e instanceof PayerBadRequestError && e.reason === TARGETING_NEEDS_RVM_AUDIENCE_REASON
  );
}

export function isTargetingOptionNotOffered(e: unknown): boolean {
  return (
    e instanceof PayerBadRequestError && e.reason === TARGETING_OPTION_NOT_OFFERED_REASON
  );
}

/**
 * P-24 (#3178) — `POST /payer/password/set` refusing a change of an EXISTING password: no current
 * password was sent and this session was not opened by a sign-in code a few minutes ago.
 */
export const CURRENT_PASSWORD_REQUIRED_REASON = "current_password_required";
/** P-24 — the current password sent was not accepted (wrong, or attempts are paused: one answer). */
export const CURRENT_PASSWORD_NOT_ACCEPTED_REASON = "current_password_not_accepted";

/** Which current-password refusal a password change got, or null when it was another failure. */
export function currentPasswordRefusalOf(e: unknown): "required" | "not_accepted" | null {
  if (!(e instanceof PayerBadRequestError)) return null;
  if (e.reason === CURRENT_PASSWORD_REQUIRED_REASON) return "required";
  if (e.reason === CURRENT_PASSWORD_NOT_ACCEPTED_REASON) return "not_accepted";
  return null;
}

/**
 * A 409 the API refused with, other than a price mismatch. A {@link PayerHttpError} (status 409,
 * the transport's historic `payer API <path> returned 409` message), so every 409 check still
 * matches it. Neither field is ever rendered:
 *  - `reason` is the API's machine-readable reason (#2135: `in_flight` on every purchase route,
 *    `no_active_plan` on the quota top-up), or null when the body names none — every 409 from an
 *    API before #2135. A seam decides on it when present.
 *  - `detail` is the API's own message — the fallback a seam reads to tell two 409s on one route
 *    apart (the quota top-up's in-flight duplicate vs no active plan) when `reason` is null.
 */
export class PayerConflictError extends PayerHttpError {
  readonly detail: string | null;
  readonly reason: string | null;
  /**
   * #3227 — the API's machine-readable `code` when a 409 names one (`ONLINE_INTERVIEW_*`). The
   * backend uses `code`, not `reason`, for the online-interview refusals; both are closed tokens.
   */
  readonly code: string | null;

  constructor(
    path: string,
    detail: string | null,
    reason: string | null = null,
    code: string | null = null,
  ) {
    super(path, 409);
    this.name = "PayerConflictError";
    this.detail = detail;
    this.reason = reason;
    this.code = code;
  }
}

/**
 * The catalog option the payer confirmed is gone, or no longer what the dialog described (e.g.
 * ops re-sized or removed the quota top-up tier between the confirm and the submit). Raised
 * BEFORE any purchase request, so nothing was bought. The seam never substitutes another option.
 */
export class PurchaseOptionChangedError extends Error {
  constructor() {
    super("the confirmed purchase option changed");
    this.name = "PurchaseOptionChangedError";
  }
}

/**
 * A 409 `price_mismatch` (#2085): the `expected_price_inr` the payer confirmed is not the price
 * the purchase would be charged, so the API refused BEFORE any write or event. Nothing was bought.
 *
 * Deliberately NOT a {@link PayerHttpError}, and its message is NOT `returned 409`: the purchase
 * seams read a bare 409 as "a duplicate is still in flight" or "no active plan", and a price change
 * must never be mistaken for either — so {@link httpStatusOf} reads no status from it.
 * `currentPriceInr` is the API's current price, or null when the body did not carry a usable one.
 */
export class PriceMismatchError extends Error {
  readonly currentPriceInr: number | null;

  constructor(path: string, currentPriceInr: number | null) {
    super(`payer API ${path} refused the confirmed price (price_mismatch)`);
    this.name = "PriceMismatchError";
    this.currentPriceInr = currentPriceInr;
  }
}

/**
 * A 429 from the payer API: a per-payer hourly cap (the reach bucket, the disclosure bucket …)
 * or the same cap failing closed while Redis is down — one status for both, and no reason in the
 * body (the transport never surfaces one). Read from the transport's typed status
 * ({@link isPayerStatus}), so a page can say "too many requests" instead of "failed".
 */
export function isPayerRateLimited(e: unknown): boolean {
  return isPayerStatus(e, 429);
}

/**
 * A 400 from the payer API — the server refused what the request carried. Both of the
 * transport's 400 shapes count: a {@link PayerValidationError} (the pipe named the field) and a
 * class-only {@link PayerHttpError} 400 (a body with no readable issues). Read from the typed
 * status, as {@link isPayerRateLimited} reads a 429, so a page can tell a refusal apart from an
 * outage: repeating a refused request cannot succeed, so it never offers Retry.
 */
export function isPayerBadRequest(e: unknown): boolean {
  return isPayerStatus(e, 400);
}
