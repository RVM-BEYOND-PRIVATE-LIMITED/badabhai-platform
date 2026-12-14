import { createSign } from "node:crypto";
import type { ServerConfig } from "@badabhai/config";

/**
 * #3227 — the Google service-account token, ported from the Campus job portal
 * (`lib/interviews/meet-rest-api-client.ts` / `google-calendar-client.ts`). Same account, same
 * flow: a JWT signed with the account's private key (RS256), asking for `scopes` and acting as
 * `GOOGLE_WORKSPACE_ORGANIZER_EMAIL` (domain-wide delegation), exchanged at Google's token endpoint
 * for an access token, cached until a minute before it expires.
 *
 * Signed with `node:crypto` instead of Campus's `jose`: the same RS256 JWT, no new dependency.
 *
 * ONE TOKEN PER SCOPE SET, cached apart (the Campus rule): Google mints one token per JWT, so if a
 * scope the Workspace admin has not granted rode in the Meet JWT, the exchange itself would fail and
 * take Meet down with it. The calendar asks for its own token with its own scope.
 *
 * Every failure is logged with the ACTION that fixes it ({@link explainGoogleApiError}) and answers
 * null; never the key, the token or a body that could echo one.
 */
export type GoogleAccountConfig = Partial<
  Pick<
    ServerConfig,
    "GOOGLE_CLIENT_EMAIL" | "GOOGLE_PRIVATE_KEY" | "GOOGLE_WORKSPACE_ORGANIZER_EMAIL"
  >
>;

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_MARGIN_MS = 60_000;

/** True when all three account settings are present (the feature cannot reach Google otherwise). */
export function isGoogleAccountConfigured(config: GoogleAccountConfig): boolean {
  return !!(
    config.GOOGLE_CLIENT_EMAIL &&
    config.GOOGLE_PRIVATE_KEY &&
    config.GOOGLE_WORKSPACE_ORGANIZER_EMAIL
  );
}

/** A PEM pasted as one `\n`-escaped line, or wrapped in quotes, becomes a real PEM (as on Campus). */
export function normalizePrivateKey(raw: string): string {
  let v = raw.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1);
  }
  return v.replace(/\\n/g, "\n");
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

/** The signed assertion Google's token endpoint exchanges. Pure but for the signature. */
export function signServiceAccountJwt(input: {
  clientEmail: string;
  privateKeyPem: string;
  subject: string;
  scopes: string;
  nowSeconds: number;
}): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: input.clientEmail,
      sub: input.subject,
      aud: GOOGLE_TOKEN_URL,
      scope: input.scopes,
      iat: input.nowSeconds,
      exp: input.nowSeconds + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  signer.end();
  return `${header}.${claims}.${base64url(signer.sign(input.privateKeyPem))}`;
}

/**
 * Turn a Google API error body into the ACTION that fixes it (ported from Campus). Every call is
 * best-effort, so a misconfiguration degrades quietly: links stop and recording stops with them.
 * The log line therefore carries the fix, not just the status. Null when it is not a known class.
 */
export function explainGoogleApiError(status: number, body: string): string | null {
  if (/has not been used in project|SERVICE_DISABLED|is disabled/i.test(body)) {
    const project = body.match(/project (\d+)/)?.[1];
    return (
      "ACTION REQUIRED — the Google Meet API is DISABLED in the GCP project" +
      (project ? ` (${project})` : "") +
      '. Enable it at console.cloud.google.com → APIs & Services → Library → "Google Meet API", ' +
      "wait about 2 minutes, then retry. Until then NO meeting links are created and NO " +
      "interviews are recorded."
    );
  }
  if (status === 401 || /unauthorized_client/i.test(body)) {
    return (
      "ACTION REQUIRED — domain-wide delegation is not accepting this service account. Check " +
      "admin.google.com → Security → API controls → Domain-wide delegation: the account's client " +
      "ID must be allow-listed, and GOOGLE_WORKSPACE_ORGANIZER_EMAIL must be a real user there."
    );
  }
  if (/ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient|PERMISSION_DENIED|scope/i.test(body)) {
    return (
      "ACTION REQUIRED — the token lacks a required scope. Add every scope this client requests to " +
      "the domain-wide delegation allow-list (admin.google.com → Security → API controls)."
    );
  }
  return null;
}

/** What a failed call is logged with: the status and, for a known class, the fix. Never the body. */
export function describeGoogleFailure(status: number, body: string): string {
  const action = explainGoogleApiError(status, body);
  return action ? `status=${status} ${action}` : `status=${status}`;
}

interface CachedToken {
  readonly token: string;
  readonly expiresAt: number;
  readonly signature: string;
}

/** The fetch this module and its clients call (a parameter, so tests never reach Google). */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Injection token for a replacement fetch (tests only; the app binds none and uses `fetch`). */
export const GOOGLE_FETCH = Symbol("GOOGLE_FETCH");

/**
 * One cached access token for one scope set. A config change (another account or organizer) is a
 * cache miss, as on Campus. `log` receives one line per failure, with no secret in it.
 */
export class GoogleAccessToken {
  private cached: CachedToken | null = null;

  constructor(
    private readonly scopes: string,
    private readonly config: GoogleAccountConfig,
    private readonly log: (line: string) => void,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
    private readonly now: () => number = () => Date.now(),
  ) {}

  async get(): Promise<string | null> {
    if (!isGoogleAccountConfigured(this.config)) return null;
    const signature = `${this.config.GOOGLE_CLIENT_EMAIL}::${this.config.GOOGLE_WORKSPACE_ORGANIZER_EMAIL}::${this.scopes}`;
    if (
      this.cached &&
      this.cached.signature === signature &&
      this.cached.expiresAt > this.now() + TOKEN_REFRESH_MARGIN_MS
    ) {
      return this.cached.token;
    }

    let assertion: string;
    try {
      assertion = signServiceAccountJwt({
        clientEmail: this.config.GOOGLE_CLIENT_EMAIL!,
        privateKeyPem: normalizePrivateKey(this.config.GOOGLE_PRIVATE_KEY!),
        subject: this.config.GOOGLE_WORKSPACE_ORGANIZER_EMAIL!,
        scopes: this.scopes,
        nowSeconds: Math.floor(this.now() / 1000),
      });
    } catch (err) {
      this.log(
        `google token: the private key could not sign (${errorName(err)}); check GOOGLE_PRIVATE_KEY`,
      );
      return null;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), GOOGLE_REQUEST_TIMEOUT_MS);
    try {
      const res = await this.fetchFn(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }).toString(),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = (await res.text().catch(() => "")).slice(0, 500);
        this.log(`google token exchange failed ${describeGoogleFailure(res.status, body)}`);
        return null;
      }
      const data = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!data.access_token) {
        this.log("google token exchange answered without an access token");
        return null;
      }
      this.cached = {
        token: data.access_token,
        expiresAt: this.now() + (data.expires_in ?? 3600) * 1000,
        signature,
      };
      return data.access_token;
    } catch (err) {
      this.log(`google token exchange error (${errorName(err)})`);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export function errorName(err: unknown): string {
  if (err instanceof Error) return err.name === "AbortError" ? "TIMEOUT" : err.name;
  return "UnknownError";
}
