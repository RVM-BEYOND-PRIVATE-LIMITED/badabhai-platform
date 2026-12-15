import { type KeyObject, createPublicKey, verify as verifySignature } from "node:crypto";
import { z } from "zod";
import {
  CampusIdTokenClaimsSchema,
  CampusSsoRefusal,
  SSO_CLOCK_SKEW_SECONDS,
  SSO_MAX_TOKEN_LIFETIME_SECONDS,
  type CampusIdTokenClaims,
} from "./campus-sso.contract";

/**
 * #3240 / ADR-0074 §3 — verify a Campus `id_token` (compact JWS, ES256). Pure: the key lookup is
 * passed in, so the whole check runs in a unit test with no network.
 *
 * Fail closed on any miss. ONLY `ES256` is accepted, whatever the header says: no `none`, no HS*
 * (an HMAC "signed" with the public key), no RS*. `kid` must be present and name a P-256 key.
 */

/** A JWK as Campus publishes it. Only EC P-256 signing keys are usable. */
const JwkSchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string().min(1).max(128),
  y: z.string().min(1).max(128),
  kid: z.string().min(1).max(128),
  alg: z.literal("ES256").optional(),
  use: z.literal("sig").optional(),
});

export const JwksSchema = z.object({ keys: z.array(z.unknown()).max(20) });

/** Parse a JWKS body into kid → public key. Unusable entries are skipped, never trusted. */
export function parseJwks(body: unknown): Map<string, KeyObject> {
  const parsed = JwksSchema.safeParse(body);
  const keys = new Map<string, KeyObject>();
  if (!parsed.success) return keys;
  for (const entry of parsed.data.keys) {
    const jwk = JwkSchema.safeParse(entry);
    if (!jwk.success) continue;
    try {
      const { kty, crv, x, y } = jwk.data;
      const key = createPublicKey({ key: { kty, crv, x, y }, format: "jwk" });
      // Belt and braces: the imported key must really be an EC P-256 public key.
      if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
        continue;
      }
      keys.set(jwk.data.kid, key);
    } catch {
      // A malformed point is skipped: the kid then reads as unknown.
    }
  }
  return keys;
}

const HeaderSchema = z
  .object({
    alg: z.string(),
    kid: z.string().min(1).max(128),
    typ: z.string().max(32).optional(),
  })
  // `.strict()`: ANY other header is refused. In particular `jku` / `x5u` / `jwk` / `x5c` (a token
  // naming its own key), `crit`, `zip` and `enc` (security review S3).
  .strict();

export interface VerifyIdTokenOptions {
  /** Resolve a kid to its key (may refetch the JWKS once). Undefined → unknown kid. */
  keyFor: (kid: string) => Promise<KeyObject | undefined>;
  issuer: string;
  expectedAud: string;
  /** Our client id: an `azp`, when present, must name it. */
  clientId: string;
  /** The nonce stored with this sign-in's flow. */
  nonce: string;
  nowSeconds: number;
}

const MAX_TOKEN_CHARS = 8192;

function b64urlJson(segment: string): unknown {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

function refuse(detail: string): never {
  throw new CampusSsoRefusal("token_invalid", detail);
}

export async function verifyCampusIdToken(
  token: string,
  opts: VerifyIdTokenOptions,
): Promise<CampusIdTokenClaims> {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_CHARS) {
    refuse("size");
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) refuse("shape");
  const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];

  let header: z.infer<typeof HeaderSchema>;
  try {
    const parsed = HeaderSchema.safeParse(b64urlJson(headerB64));
    if (!parsed.success) refuse("header");
    header = parsed.data;
  } catch (err) {
    if (err instanceof CampusSsoRefusal) throw err;
    refuse("header");
  }
  if (header.alg !== "ES256") refuse("alg");

  const key = await opts.keyFor(header.kid);
  if (!key) refuse("kid");

  const signature = Buffer.from(signatureB64, "base64url");
  // ES256 in JWS is the raw r||s pair, 64 bytes (not DER).
  if (signature.length !== 64) refuse("signature");
  const signedOk = verifySignature(
    "sha256",
    Buffer.from(`${headerB64}.${payloadB64}`, "ascii"),
    { key, dsaEncoding: "ieee-p1363" },
    signature,
  );
  if (!signedOk) refuse("signature");

  let claims: CampusIdTokenClaims;
  try {
    const parsed = CampusIdTokenClaimsSchema.safeParse(b64urlJson(payloadB64));
    if (!parsed.success) refuse("claims");
    claims = parsed.data;
  } catch (err) {
    if (err instanceof CampusSsoRefusal) throw err;
    refuse("claims");
  }

  if (claims.iss !== opts.issuer) refuse("iss");
  // A single `aud` only: a token minted for several relying parties is not ours alone.
  const aud = Array.isArray(claims.aud) ? claims.aud[0] : claims.aud;
  if (aud !== opts.expectedAud) refuse("aud");
  if (claims.azp !== undefined && claims.azp !== opts.clientId) refuse("azp");
  const now = opts.nowSeconds;
  if (claims.exp <= now - SSO_CLOCK_SKEW_SECONDS) refuse("expired");
  if (claims.iat > now + SSO_CLOCK_SKEW_SECONDS) refuse("iat_future");
  if (claims.exp <= claims.iat || claims.exp - claims.iat > SSO_MAX_TOKEN_LIFETIME_SECONDS) {
    refuse("lifetime");
  }
  if (claims.nonce !== opts.nonce) throw new CampusSsoRefusal("nonce_mismatch");
  return claims;
}
