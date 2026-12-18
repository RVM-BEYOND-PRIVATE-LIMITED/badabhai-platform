import "server-only";
import { redirect } from "next/navigation";
import type { z } from "zod";
import { payerServerConfig } from "./server-config";
import { readApiToken } from "./auth/session-cookie";
import { visitorIpHeaders } from "./visitor-ip";
import { COMPANY_PROFILE_ONBOARDING_PATH } from "./company-profile-gate";
import {
  PayerBadRequestError,
  PayerConflictError,
  PayerForbiddenError,
  PayerHttpError,
  PayerValidationError,
  PriceMismatchError,
  isCompanyProfileIncomplete,
  type ApiFieldIssue,
} from "./payer-errors";
import { rethrowNavigation } from "./navigation-signal";

/**
 * SERVER-ONLY HTTP transport to the payer-authed NestJS endpoints (ADR-0019 LC-1).
 *
 * SECURITY:
 *  - The payer JWT is read from the httpOnly server cookie ({@link readApiToken}) and
 *    sent as `Authorization: Bearer <jwt>` — it NEVER touches the client bundle.
 *  - TENANCY (XB-A): the payer is the SESSION identity carried by that token. This
 *    transport NEVER sends a client-supplied `payer_id`; a body never carries one
 *    (the backend derives it from `req.payer.id`). Callers pass only worker/job ids.
 *  - Every response is parsed with a Zod schema (invariant #7, no `any`); a parse
 *    failure or a non-2xx throws so the page renders an honest error state. A non-2xx is a
 *    {@link PayerHttpError} carrying its TYPED `status` (a seam branches on
 *    `isPayerStatus(e, 404)`, never on the message), or one of its 400 / 409 subclasses.
 *
 * The API base URL is the SERVER-side `payerServerConfig().apiBaseUrl` — not a
 * `NEXT_PUBLIC_*` value — so the browser never learns the internal API origin.
 *
 * VISITOR IP (#2542): every call carries the visitor's public IP as ONE plain
 * `X-Forwarded-For` ({@link visitorIpHeaders}) — the API's per-IP rate-limit key, nothing more.
 * This is the ONLY place payer-web calls the API (api-seam-fence.test.ts).
 */

class PayerUnauthorizedError extends Error {
  constructor() {
    super("payer session expired or missing");
    this.name = "PayerUnauthorizedError";
  }
}

export function isPayerUnauthorized(err: unknown): boolean {
  return err instanceof PayerUnauthorizedError;
}

interface RequestOptions<T> {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Request body (JSON). NEVER include a payer_id — the session token carries it. */
  body?: unknown;
  /**
   * Zod schema the response is validated against. Its INPUT side is `unknown` on purpose: the
   * transport parses untyped JSON, so only the schema's OUTPUT (`T`) matters here — and a schema
   * that degrades a field (e.g. `.catch(null)`) legitimately accepts any input for it.
   */
  schema: z.ZodType<T>;
  /** When true, omit the Authorization header (public auth endpoints). */
  public?: boolean;
  /**
   * Optional `Idempotency-Key` for a MUTATING purchase (POST /payer/credits, /payer/capacity,
   * /payer/job-postings/:id/quota-topup — #1046/#1148/#2085). When present the SAME key across
   * a re-tap makes the backend charge ONCE and replay the first result; a second in-flight
   * duplicate answers 409 with no renderable figure.
   * PII-free (a random UUID minted per purchase). Absent ⇒ the header is OMITTED and the call
   * behaves exactly as before (backward compatible — the header is optional by design).
   */
  idempotencyKey?: string;
  /** Aborts the call (a best-effort caller's timeout - the invite click ping). */
  signal?: AbortSignal;
  /** Request timeout in ms (default 15 seconds) so a stalled API never freezes a page. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/** Low-level authed JSON call to the payer API. Throws on 401 / non-2xx / parse fail. */
export async function payerFetch<T>(path: string, opts: RequestOptions<T>): Promise<T> {
  const { apiBaseUrl } = payerServerConfig();
  // The visitor IP first (or nothing), so no later header can be shadowed by it.
  const headers: Record<string, string> = {
    ...(await visitorIpHeaders()),
    "content-type": "application/json",
  };

  if (!opts.public) {
    const token = await readApiToken();
    if (!token) throw new PayerUnauthorizedError();
    headers.authorization = `Bearer ${token}`;
  }

  // Per-purchase idempotency (#1046/#1148). The key is minted CLIENT-side (per purchase intent)
  // and threaded through the server action + seam to here — it is NOT regenerated server-side,
  // so a retry of the same tap carries the same key and the backend dedupes it.
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;

  const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const res = await fetch(`${apiBaseUrl}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    cache: "no-store",
    signal,
  });

  if (res.status === 401) throw new PayerUnauthorizedError();
  if (!res.ok) {
    // A 400 is the ONE status whose body is a safe, structured refusal: the shared
    // ZodValidationPipe (and the chat publish) return `error.issues[]` naming the
    // FIELD and a static reason — never the offending value. Capture it so a form
    // can show the refused field inline; anything else stays a class-only error
    // (no-oracle / no PII, unchanged).
    if (res.status === 400) {
      const refusal = await readBadRequest(res);
      if (refusal.issues.length > 0) throw new PayerValidationError(path, refusal.issues);
      // #2635 — a refusal that names no field but a machine-readable `reason`
      // (`posting_trade_required`). Only the code is carried, never the message.
      if (refusal.reason !== null) throw new PayerBadRequestError(path, refusal.reason);
    }
    // 403 = a gated surface refusing this member: a company payer on a recruiter-only
    // surface (#2187), or a recruiter on an owner-only money surface (#2178, ADR-0053
    // O-5). Surface it as a typed forbidden — no PII, no oracle — so a page can render
    // its neutral owner-only / agency-only state instead of a retryable error,
    // identical to the Flutter app's AgencyEarningsStatus.forbidden handling.
    //
    // #3103 — ONE 403 is a NAVIGATION signal, not an error: the compulsory company-profile
    // gate (`code: COMPANY_PROFILE_INCOMPLETE`). Bounce to onboarding HERE, in the one fetch
    // layer, so no page or action has to special-case it. It is handled before the throw so a
    // caller's error UI never sees it; the onboarding route is exempt server-side, so this
    // cannot loop.
    if (res.status === 403) {
      const forbidden = await readForbidden(path, res);
      if (isCompanyProfileIncomplete(forbidden)) redirect(COMPANY_PROFILE_ONBOARDING_PATH);
      throw forbidden;
    }
    // A 409 is read too (#2085): a `price_mismatch` must reach the payer as "the price
    // changed", and must never be read as a purchase seam's other 409s. Nothing from the
    // body is rendered except the API's current price.
    if (res.status === 409) throw await readConflict(path, res);
    // Body may carry a deny reason — do NOT surface it (no-oracle / no PII). Status only.
    throw new PayerHttpError(path, res.status);
  }

  // 204 / empty body (e.g. logout) → parse against an empty object.
  if (res.status === 204) return opts.schema.parse({});
  const text = await res.text();
  const json: unknown = text.length > 0 ? JSON.parse(text) : {};
  return opts.schema.parse(json);
}

/**
 * The fields of an error body. The API's exception filter nests the thrown payload under `error`
 * (`{ statusCode, error: { reason, message, … }, requestId, … }`); a flat body is read as it is.
 * A body that is not an object has none. The one reading of the envelope a 400 and a 409 share.
 */
function envelopeFields(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null) return {};
  const nested = (body as { error?: unknown }).error;
  return (typeof nested === "object" && nested !== null ? nested : body) as Record<string, unknown>;
}

/** The machine-readable `reason` an error body's fields name, or null when they name none. */
function reasonOf(fields: Record<string, unknown>): string | null {
  return typeof fields.reason === "string" && fields.reason.length > 0 ? fields.reason : null;
}

/**
 * Classify a 409 body, defensively ({@link envelopeFields}: nested under `error` or flat).
 * `reason: "price_mismatch"` → {@link PriceMismatchError} with the body's `current_price_inr`;
 * anything else (including an unreadable body) → {@link PayerConflictError}, a status-409
 * {@link PayerHttpError} carrying the API's `reason` (#2135 — `in_flight`, `no_active_plan`) when
 * the body names one, else null (an API before #2135), and its `message`.
 */
async function readConflict(path: string, res: Response): Promise<Error> {
  let fields: Record<string, unknown> = {};
  try {
    fields = envelopeFields(await res.json());
  } catch (err) {
    rethrowNavigation(err);
    fields = {};
  }
  if (fields.reason === "price_mismatch") {
    const current = fields.current_price_inr;
    const usable = typeof current === "number" && Number.isInteger(current) && current >= 0;
    return new PriceMismatchError(path, usable ? current : null);
  }
  return new PayerConflictError(
    path,
    typeof fields.message === "string" ? fields.message : null,
    reasonOf(fields),
    typeof fields.code === "string" && fields.code.length > 0 ? fields.code : null,
  );
}

/**
 * Read a 403 body ONCE, defensively. A campus-drive `company_not_verified` names its `reason` and
 * the `missing` steps, both closed tokens the app may show; the company-registration gate names a
 * `code` (#3103). Every other 403 names neither and keeps the historic class-only behaviour. Never
 * echoes free text from the body.
 */
async function readForbidden(path: string, res: Response): Promise<PayerForbiddenError> {
  let fields: Record<string, unknown> = {};
  try {
    fields = envelopeFields(await res.json());
  } catch (err) {
    rethrowNavigation(err);
    fields = {};
  }
  const missing = Array.isArray(fields.missing)
    ? fields.missing.filter((m): m is string => typeof m === "string")
    : [];
  const code =
    typeof fields.code === "string" && fields.code.length > 0 ? fields.code : null;
  const companyStatus =
    typeof fields.company_status === "string" && fields.company_status.length > 0
      ? fields.company_status
      : null;
  return new PayerForbiddenError(path, reasonOf(fields), missing, code, companyStatus);
}

/**
 * Read a 400 body ONCE, defensively: its field `issues` and its machine-readable `reason` (#2635 —
 * read from the same {@link envelopeFields} as a 409's). A malformed or unreadable body yields
 * neither (the class-only 400, as before).
 */
async function readBadRequest(
  res: Response,
): Promise<{ issues: ApiFieldIssue[]; reason: string | null }> {
  try {
    const body: unknown = await res.json();
    return { issues: fieldIssuesIn(body), reason: reasonOf(envelopeFields(body)) };
  } catch (err) {
    rethrowNavigation(err);
    return { issues: [], reason: null };
  }
}

/**
 * Extract `issues: [{ path, message }]` from a 400 body.
 *
 * The Nest exception filter wraps the pipe's payload as `{ error: { message, issues } }`;
 * both that nesting and a flat `{ issues }` are accepted so a filter change degrades to
 * the old class-only error rather than a parse crash. A malformed body yields `[]`.
 */
function fieldIssuesIn(body: unknown): ApiFieldIssue[] {
  if (typeof body !== "object" || body === null) return [];
  const record = body as { error?: { issues?: unknown }; issues?: unknown };
  const raw = record.error?.issues ?? record.issues;
  if (!Array.isArray(raw)) return [];
  const issues: ApiFieldIssue[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const { path, message } = item as { path?: unknown; message?: unknown };
    if (typeof message !== "string" || message.length === 0) continue;
    issues.push({ path: typeof path === "string" ? path : "", message });
  }
  return issues;
}

/**
 * PUT one file to a PRESIGNED storage URL (the company logo, #3115/#3116).
 *
 * This is the second and last network entry point in the app. It is deliberately NOT `payerFetch`:
 * a storage URL already carries its own signature, so the payer Bearer token and the visitor IP
 * must not be sent to the storage host. The signed URL is short-lived and scoped to one object.
 */
export async function uploadToSignedUrl(input: {
  url: string;
  bytes: ArrayBuffer;
  contentType: string;
}): Promise<void> {
  const res = await fetch(input.url, {
    method: "PUT",
    body: new Blob([input.bytes], { type: input.contentType }),
    headers: { "content-type": input.contentType },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new PayerHttpError("company logo upload", res.status);
  }
}
