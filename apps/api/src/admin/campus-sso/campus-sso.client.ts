import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { type KeyObject, randomUUID } from "node:crypto";
import { z } from "zod";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../../config/config.module";
import { CAMPUS_SERVICE_TOKEN_HEADER } from "../../campus-link/campus-link.contract";
import { parseJwks } from "./campus-sso-jwt";
import { CAMPUS_SSO_PATHS, CampusSsoRefusal, CampusSsoUnavailable } from "./campus-sso.contract";

/** Injection token so tests hand in a fake fetch. */
export const CAMPUS_SSO_FETCH = "CAMPUS_SSO_FETCH";

const MAX_BODY_CHARS = 64 * 1024;
const JWKS_TTL_MS = 10 * 60_000;
/** An unknown kid refetches the JWKS at most this often (a flood of bad kids is one fetch). */
const JWKS_REFETCH_MIN_INTERVAL_MS = 60_000;
/**
 * Keys last read successfully longer ago than this are not used (security review S3). While the
 * JWKS cannot be read, sign-in stops after 10 minutes: a key Campus rotated out or revoked during
 * an outage is not trusted on.
 */
const JWKS_MAX_AGE_MS = JWKS_TTL_MS;

const TokenResponseSchema = z.object({
  id_token: z.string().min(1).max(8192),
  token_type: z.string().optional(),
  expires_in: z.number().optional(),
});

/**
 * #3240 / ADR-0074 — BadaBhai's two calls to Campus for admin SSO:
 *   - the code exchange (`POST <issuer>/api/v1/sso/badabhai/token`, `X-Service-Token` =
 *     CAMPUS_SSO_CLIENT_SECRET — its own credential, never CAMPUS_OUTBOUND_SERVICE_TOKEN);
 *   - the JWKS (`GET <issuer>/.well-known/admin-sso-jwks.json`), cached 10 minutes.
 * Both: no redirect is followed (the token header would ride along), a timeout, a body cap. The
 * URLs are built from config only — nothing a caller sends picks the host (no SSRF).
 */
@Injectable()
export class CampusSsoClient {
  private readonly logger = new Logger(CampusSsoClient.name);
  private readonly fetchImpl: typeof fetch;
  private keys = new Map<string, KeyObject>();
  /** Last SUCCESSFUL read. */
  private keysLoadedAt = 0;
  /** Last attempt, successful or not. */
  private keysAttemptedAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    @Optional() @Inject(CAMPUS_SSO_FETCH) fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  private url(path: string): string {
    return `${this.config.CAMPUS_SSO_ISSUER}${path}`;
  }

  /**
   * Exchange a single-use code for an id_token. A network failure or a 5xx is retried ONCE with
   * the same Idempotency-Key (Campus answers the same token for the same key and code inside the
   * code's 60 s life). 400 `invalid_grant` → a refusal; anything else unusable → unavailable.
   */
  async exchangeCode(code: string, codeVerifier: string): Promise<string> {
    const secret = this.config.CAMPUS_SSO_CLIENT_SECRET;
    if (!secret) throw new CampusSsoUnavailable("not_configured");
    const idempotencyKey = randomUUID();
    const body = JSON.stringify({
      grant_type: "authorization_code",
      code,
      code_verifier: codeVerifier,
      redirect_uri: this.config.CAMPUS_SSO_REDIRECT_URI,
      client_id: this.config.CAMPUS_SSO_CLIENT_ID,
    });

    for (let attempt = 1; ; attempt++) {
      let res: Response;
      let text: string;
      try {
        res = await this.fetchImpl(this.url(CAMPUS_SSO_PATHS.token), {
          method: "POST",
          headers: {
            [CAMPUS_SERVICE_TOKEN_HEADER]: secret,
            "content-type": "application/json",
            accept: "application/json",
            "idempotency-key": idempotencyKey,
          },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(this.config.CAMPUS_OUTBOUND_TIMEOUT_MS),
        });
        if (Number(res.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) {
          throw new CampusSsoUnavailable("body_too_large");
        }
        text = await res.text();
      } catch (err) {
        if (err instanceof CampusSsoUnavailable) throw err;
        if (attempt < 2) continue;
        const timedOut = err instanceof Error && err.name === "TimeoutError";
        throw new CampusSsoUnavailable(timedOut ? "timeout" : "network");
      }
      if (res.status >= 500 && attempt < 2) continue;
      // Campus refusing OUR credential (a wrong or rotated client secret) is an outage on our
      // side, not this admin's refusal: a 503 so it is noticed (re-review should-fix 3).
      if (res.status === 401 || res.status === 403) {
        throw new CampusSsoUnavailable(`credential status=${res.status}`);
      }
      if (text.length > MAX_BODY_CHARS) throw new CampusSsoUnavailable("body_too_large");
      const json = safeJson(text);
      if (res.status === 400) {
        // A Campus refusal of THIS code (`invalid_grant`). Not retryable.
        const error = (json as { error?: unknown } | undefined)?.error;
        throw new CampusSsoRefusal(
          "invalid_grant",
          `status=${res.status}${typeof error === "string" ? ` error=${error.slice(0, 40)}` : ""}`,
        );
      }
      if (!res.ok) throw new CampusSsoUnavailable(`status=${res.status}`);
      const parsed = TokenResponseSchema.safeParse(json);
      if (!parsed.success) throw new CampusSsoUnavailable("contract");
      return parsed.data.id_token;
    }
  }

  /** The verification key for `kid`, refetching the JWKS once when it is unknown or stale. */
  async keyFor(kid: string): Promise<KeyObject | undefined> {
    const now = Date.now();
    const sinceAttempt = now - this.keysAttemptedAt;
    const stale = now - this.keysLoadedAt > JWKS_TTL_MS;
    const unknown = !this.keys.has(kid);
    if ((stale || unknown) && sinceAttempt > JWKS_REFETCH_MIN_INTERVAL_MS) {
      await this.refreshKeys();
    }
    if (Date.now() - this.keysLoadedAt > JWKS_MAX_AGE_MS) return undefined;
    return this.keys.get(kid);
  }

  private async refreshKeys(): Promise<void> {
    // One fetch at a time: concurrent sign-ins share it.
    this.inflight ??= this.fetchKeys().finally(() => {
      this.inflight = null;
    });
    await this.inflight;
  }

  private async fetchKeys(): Promise<void> {
    this.keysAttemptedAt = Date.now();
    try {
      const res = await this.fetchImpl(this.url(CAMPUS_SSO_PATHS.jwks), {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(this.config.CAMPUS_OUTBOUND_TIMEOUT_MS),
      });
      if (Number(res.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) {
        throw new Error("jwks body too large");
      }
      const text = await res.text();
      if (!res.ok || text.length > MAX_BODY_CHARS) {
        throw new Error(`status=${res.status} size=${text.length}`);
      }
      // Replace the set only on a successful read: a Campus blip keeps the keys we already trust
      // until they age out, and never empties the set mid-rotation.
      this.keys = parseJwks(safeJson(text));
      this.keysLoadedAt = Date.now();
    } catch (err) {
      // The attempt time above keeps a dead JWKS from being fetched once per sign-in.
      this.logger.warn(
        `campus sso jwks fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
