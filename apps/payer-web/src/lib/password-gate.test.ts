import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3110 — the compulsory password gate, frontend half.
 *
 * `GET /payer/me` carries `has_password` (true only when a password is set AND not revoked; a
 * temporary password reads false). The session keeps it verbatim, and only an EXPLICIT `false`
 * holds the payer at `/set-password` — an older API's absent field must never trap anyone.
 *
 * The gate ORDER is company profile → password → portal, so the two redirects never compete.
 */

vi.mock("./auth/session-cookie", () => ({
  readApiToken: async () => "payer.jwt.token",
  API_TOKEN_COOKIE_NAME: "bb_payer_token",
  sessionCookieOptions: () => ({}),
}));

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const { payerAuth } = await import("./auth");
const { payerMeWireSchema } = await import("./contracts");
const {
  SET_PASSWORD_PATH,
  compulsoryStepFor,
  needsPassword,
} = await import("./password-gate");

const PAYER_ID = "11111111-1111-4111-8111-111111111111";

function meBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: PAYER_ID,
    role: "employer",
    status: "active",
    orgName: "Acme Tools",
    email: "owner@acme.example",
    phoneLast4: "4321",
    orgId: null,
    orgRole: "owner",
    postingOrgName: "Acme Tools",
    registration_complete: true,
    has_password: true,
    ...over,
  };
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  process.env.PAYER_API_URL = "http://api.test";
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("needsPassword — only an explicit false gates", () => {
  it("holds a payer with no usable password, and lets a password-holder through", () => {
    expect(needsPassword({ hasPassword: false })).toBe(true);
    expect(needsPassword({ hasPassword: true })).toBe(false);
    expect(needsPassword({ hasPassword: undefined })).toBe(false);
  });

  it("names the set-password route outside the portal group", () => {
    expect(SET_PASSWORD_PATH).toBe("/set-password");
  });
});

describe("compulsoryStepFor — company profile first, then password", () => {
  it("sends an incomplete company to onboarding even when it also has no password", () => {
    expect(compulsoryStepFor({ registrationComplete: false, hasPassword: false })).toBe(
      "/onboarding",
    );
  });

  it("sends a registered company with no password to set-password", () => {
    expect(compulsoryStepFor({ registrationComplete: true, hasPassword: false })).toBe(
      "/set-password",
    );
  });

  it("lets a complete, password-holder session into the portal", () => {
    expect(compulsoryStepFor({ registrationComplete: true, hasPassword: true })).toBeNull();
    // An older API's absent fields are not a gate.
    expect(compulsoryStepFor({})).toBeNull();
  });
});

describe("payerMeWireSchema — has_password is additive (#3110)", () => {
  it("parses true / false and keeps them", () => {
    expect(payerMeWireSchema.parse(meBody({ has_password: true })).has_password).toBe(true);
    expect(payerMeWireSchema.parse(meBody({ has_password: false })).has_password).toBe(false);
  });

  it("an older API that omits it reads as undefined — never a forced redirect", () => {
    const body = meBody();
    delete body.has_password;
    expect(payerMeWireSchema.parse(body).has_password).toBeUndefined();
  });
});

describe("currentSession — the password fact reaches the gate", () => {
  it("maps has_password:false into the session", async () => {
    fetchMock.mockResolvedValueOnce(json(meBody({ has_password: false })));
    const session = await payerAuth().currentSession();
    expect(session?.hasPassword).toBe(false);
    expect(needsPassword(session!)).toBe(true);
  });

  it("maps has_password:true into the session", async () => {
    fetchMock.mockResolvedValueOnce(json(meBody({ has_password: true })));
    const session = await payerAuth().currentSession();
    expect(session?.hasPassword).toBe(true);
    expect(needsPassword(session!)).toBe(false);
  });
});
