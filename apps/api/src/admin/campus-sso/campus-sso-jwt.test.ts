import { createHmac, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseJwks, verifyCampusIdToken } from "./campus-sso-jwt";
import { CampusSsoRefusal } from "./campus-sso.contract";

/**
 * #3240 / ADR-0074 §3 — the Campus id_token check. Every way a token can be wrong must refuse,
 * with no network: keys are generated here and the lookup is a map.
 */
const ISS = "https://jobs.rvmcad.org";
const AUD = "badabhai-admin";
const NONCE = "n".repeat(43);
const NOW = 1_800_000_000;
const SUB = "3f0c1d6e-1b8a-4c3e-9a51-2f8d7c6b5a49";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const other = generateKeyPairSync("ec", { namedCurve: "P-256" });

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

function claims(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISS,
    aud: AUD,
    sub: SUB,
    email: "Admin@Campus.Example",
    email_verified: true,
    name: "Campus Admin",
    campus_role: "super_admin",
    center: null,
    nonce: NONCE,
    amr: ["pwd"],
    auth_time: NOW - 30,
    iat: NOW - 10,
    exp: NOW + 290,
    jti: "jti-0123456789",
    ...over,
  };
}

function es256(payload: Record<string, unknown>, header: Record<string, unknown> = {}, key: KeyObject = privateKey) {
  const h = b64({ alg: "ES256", kid: "k1", typ: "JWT", ...header });
  const p = b64(payload);
  const sig = sign("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" });
  return `${h}.${p}.${sig.toString("base64url")}`;
}

const keys = new Map<string, KeyObject>([["k1", publicKey]]);
const opts = {
  keyFor: async (kid: string) => keys.get(kid),
  issuer: ISS,
  expectedAud: AUD,
  clientId: AUD,
  nonce: NONCE,
  nowSeconds: NOW,
};

async function reason(token: string, o: Partial<typeof opts> = {}): Promise<string> {
  try {
    await verifyCampusIdToken(token, { ...opts, ...o });
    return "accepted";
  } catch (err) {
    if (err instanceof CampusSsoRefusal) return err.detail ? `${err.reason}:${err.detail}` : err.reason;
    throw err;
  }
}

describe("verifyCampusIdToken", () => {
  it("accepts a well-formed ES256 token and normalises the email", async () => {
    const out = await verifyCampusIdToken(es256(claims()), opts);
    expect(out.sub).toBe(SUB);
    expect(out.email).toBe("admin@campus.example");
    expect(out.campus_role).toBe("super_admin");
  });

  it("refuses every algorithm but ES256 (none, HS256 keyed with anything, RS256)", async () => {
    const p = b64(claims());
    expect(await reason(`${b64({ alg: "none", kid: "k1" })}.${p}.AA`)).toBe("token_invalid:alg");
    const h = b64({ alg: "HS256", kid: "k1" });
    // An attacker's own key: any HMAC "signature" must be refused before a key is even chosen.
    const mac = createHmac("sha256", randomBytes(32)).update(`${h}.${p}`).digest("base64url");
    expect(await reason(`${h}.${p}.${mac}`)).toBe("token_invalid:alg");
    expect(await reason(es256(claims(), { alg: "RS256" }))).toBe("token_invalid:alg");
  });

  it("refuses a token that names its own key or carries any unknown header", async () => {
    for (const extra of [
      { jku: "https://evil.example/jwks" },
      { x5u: "https://evil.example/cert" },
      { jwk: { kty: "EC" } },
      { x5c: ["MII"] },
      { crit: ["exp"] },
      { zip: "DEF" },
    ]) {
      expect(await reason(es256(claims(), extra))).toBe("token_invalid:header");
    }
  });

  it("refuses an unknown kid, a missing kid and a key that did not sign it", async () => {
    expect(await reason(es256(claims(), { kid: "k9" }))).toBe("token_invalid:kid");
    expect(await reason(es256(claims(), { kid: undefined }))).toBe("token_invalid:header");
    expect(await reason(es256(claims(), {}, other.privateKey))).toBe("token_invalid:signature");
  });

  it("refuses a tampered payload and a malformed shape", async () => {
    const [h, , s] = es256(claims()).split(".");
    expect(await reason(`${h}.${b64(claims({ campus_role: "super_admin", sub: SUB.replace("3", "4") }))}.${s}`)).toBe(
      "token_invalid:signature",
    );
    expect(await reason("a.b")).toBe("token_invalid:shape");
    expect(await reason(`${h}.${b64(claims())}.${s}.x`)).toBe("token_invalid:shape");
    expect(await reason(`${h}.${b64(claims())}.AAAA`)).toBe("token_invalid:signature");
  });

  it("refuses the wrong issuer, audience, several audiences and a foreign azp", async () => {
    expect(await reason(es256(claims({ iss: "https://evil.example" })))).toBe("token_invalid:iss");
    expect(await reason(es256(claims({ aud: "someone-else" })))).toBe("token_invalid:aud");
    expect(await reason(es256(claims({ aud: [AUD, "other"] })))).toBe("token_invalid:claims");
    expect(await reason(es256(claims({ aud: [AUD] })))).toBe("accepted");
    expect(await reason(es256(claims({ azp: "other-client" })))).toBe("token_invalid:azp");
  });

  it("refuses expired, future-dated and over-long tokens (60 s skew)", async () => {
    expect(await reason(es256(claims({ iat: NOW - 400, exp: NOW - 100 })))).toBe("token_invalid:expired");
    expect(await reason(es256(claims({ iat: NOW - 300, exp: NOW - 30 })))).toBe("accepted");
    expect(await reason(es256(claims({ iat: NOW + 120, exp: NOW + 400 })))).toBe("token_invalid:iat_future");
    expect(await reason(es256(claims({ iat: NOW, exp: NOW + 301 })))).toBe("token_invalid:lifetime");
    expect(await reason(es256(claims({ iat: NOW, exp: NOW })))).toBe("token_invalid:lifetime");
  });

  it("refuses a nonce from another sign-in, an unverified email and a non-signing role", async () => {
    expect(await reason(es256(claims({ nonce: "m".repeat(43) })))).toBe("nonce_mismatch");
    expect(await reason(es256(claims({ email_verified: false })))).toBe("token_invalid:claims");
    expect(await reason(es256(claims({ campus_role: "bot_readonly" })))).toBe("token_invalid:claims");
    expect(await reason(es256(claims({ jti: undefined })))).toBe("token_invalid:claims");
    expect(await reason(es256(claims({ sub: "not-a-uuid" })))).toBe("token_invalid:claims");
  });
});

describe("parseJwks", () => {
  it("keeps EC P-256 signing keys and skips everything else", () => {
    const jwk = publicKey.export({ format: "jwk" });
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "jwk" });
    const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" }).publicKey.export({ format: "jwk" });
    const set = parseJwks({
      keys: [
        { ...jwk, kid: "good", use: "sig", alg: "ES256" },
        { ...jwk, kid: "enc", use: "enc" },
        { ...rsa, kid: "rsa" },
        { ...p384, kid: "p384" },
        { ...jwk, kid: "hs", alg: "HS256" },
        { kty: "EC", crv: "P-256", x: "AA", y: "AA", kid: "bad-point" },
        "garbage",
      ],
    });
    expect([...set.keys()]).toEqual(["good"]);
  });

  it("reads a non-JWKS body as no keys", () => {
    expect(parseJwks(undefined).size).toBe(0);
    expect(parseJwks({ keys: "nope" }).size).toBe(0);
  });
});
