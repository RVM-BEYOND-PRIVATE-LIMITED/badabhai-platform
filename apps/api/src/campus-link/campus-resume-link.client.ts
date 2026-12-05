import { Inject, Injectable, Optional } from "@nestjs/common";
import { z } from "zod";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import { CAMPUS_SERVICE_TOKEN_HEADER } from "./campus-link.contract";
import { isCanonicalUuid } from "../common/uuid";

/** Injection token for the `fetch` the client calls; tests substitute a stub. */
export const CAMPUS_RESUME_LINK_FETCH = Symbol("CAMPUS_RESUME_LINK_FETCH");

/** A Campus answer is a few hundred bytes; anything far bigger is not Campus's contract. */
const MAX_BODY_CHARS = 8_192;

/**
 * Campus's 200 (RVMBeyond_jobportal#247): `{ success: true, data: { url, expires_in, content_type } }`.
 * The data object is strict: an extra key is a broken contract and the read fails closed.
 */
const ResumeLinkBodySchema = z.object({
  success: z.literal(true),
  data: z.strictObject({
    url: z
      .string()
      .url()
      .max(4_096)
      .refine((raw) => new URL(raw).protocol === "https:", "must be https"),
    expires_in: z.number().int().min(1).max(3_600),
    content_type: z.string().trim().min(1).max(200),
  }),
});

/** Campus's one neutral refusal: 404 `{ success: false, error: { code: "NOT_FOUND" } }`. */
const NotFoundBodySchema = z.object({
  success: z.literal(false),
  error: z.object({ code: z.literal("NOT_FOUND") }),
});

export interface CampusResumeLink {
  /** Campus's signed link to the student's own résumé. NEVER logged, evented or stored. */
  readonly url: string;
  readonly expiresInSeconds: number;
  readonly contentType: string;
}

/**
 * `refused` is Campus's one neutral answer for every reason (withdrawn, not a Campus-only mirror,
 * no live jobs consent, no résumé). Anything else that is not a valid link throws
 * {@link CampusResumeLinkUnavailableError}.
 */
export type CampusResumeLinkLookup = { kind: "link"; link: CampusResumeLink } | { kind: "refused" };

export type CampusResumeLinkFailure =
  | "not_configured"
  | "timeout"
  | "network"
  | "http_status"
  | "contract";

/** Campus gave no usable answer. Retryable; carries no body, no URL and no personal data. */
export class CampusResumeLinkUnavailableError extends Error {
  constructor(
    readonly failure: CampusResumeLinkFailure,
    detail?: string,
  ) {
    super(`Campus résumé link unavailable (${failure}${detail ? `: ${detail}` : ""})`);
    this.name = "CampusResumeLinkUnavailableError";
  }
}

/**
 * #3119 item 5 — BadaBhai's own call to Campus for a student's own résumé on a Campus-only job:
 * `GET <CAMPUS_JOBS_BASE_URL>/api/v1/internal/badabhai/applications/:application_id/resume-link
 * ?job_posting_id=<uuid>`, token in `X-Service-Token` (Campus's withServiceAuth, caller
 * `badabhai`). Never follows a redirect (the token would ride along), never caches, never logs the
 * link.
 */
@Injectable()
export class CampusResumeLinkClient {
  private readonly fetchImpl: typeof fetch;

  constructor(
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    @Optional() @Inject(CAMPUS_RESUME_LINK_FETCH) fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async resumeLink(
    campusApplicationId: string,
    jobPostingId: string,
  ): Promise<CampusResumeLinkLookup> {
    const token = this.config.CAMPUS_OUTBOUND_SERVICE_TOKEN;
    if (!token) throw new CampusResumeLinkUnavailableError("not_configured");
    // Campus's route takes uuids only; anything else could never be one of its applications.
    if (!isCanonicalUuid(campusApplicationId.toLowerCase()) || !isCanonicalUuid(jobPostingId)) {
      return { kind: "refused" };
    }

    const base = this.config.CAMPUS_JOBS_BASE_URL.replace(/\/+$/, "");
    const url =
      `${base}/api/v1/internal/badabhai/applications/${encodeURIComponent(campusApplicationId)}` +
      `/resume-link?job_posting_id=${encodeURIComponent(jobPostingId)}`;
    let res: Response;
    let text: string;
    try {
      res = await this.fetchImpl(url, {
        method: "GET",
        headers: { [CAMPUS_SERVICE_TOKEN_HEADER]: token, accept: "application/json" },
        // Never follow a redirect: `X-Service-Token` would ride along to wherever it points.
        // Node's fetch keeps no HTTP cache, so every call asks Campus afresh.
        redirect: "error",
        signal: AbortSignal.timeout(this.config.CAMPUS_OUTBOUND_TIMEOUT_MS),
      });
      text = await res.text();
    } catch (err) {
      const timedOut = err instanceof Error && err.name === "TimeoutError";
      throw new CampusResumeLinkUnavailableError(timedOut ? "timeout" : "network");
    }
    if (text.length > MAX_BODY_CHARS) throw new CampusResumeLinkUnavailableError("contract");

    const body = parseJson(text);
    if (res.status === 404) {
      // Only Campus's own NOT_FOUND is a refusal; a bare 404 (a wrong base URL) is an outage.
      if (NotFoundBodySchema.safeParse(body).success) return { kind: "refused" };
      throw new CampusResumeLinkUnavailableError("http_status", "404");
    }
    if (res.status !== 200) {
      throw new CampusResumeLinkUnavailableError("http_status", String(res.status));
    }
    const parsed = ResumeLinkBodySchema.safeParse(body);
    if (!parsed.success) throw new CampusResumeLinkUnavailableError("contract");
    return {
      kind: "link",
      link: {
        url: parsed.data.data.url,
        expiresInSeconds: parsed.data.data.expires_in,
        contentType: parsed.data.data.content_type,
      },
    };
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
