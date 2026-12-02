import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3103 — the compulsory company-registration gate, frontend half.
 *
 * `GET /payer/me` carries `registration_complete` (computed on the COMPANY/tenant). The session
 * keeps it verbatim, and only an EXPLICIT `false` holds the payer at onboarding: the frontend
 * ships before the rollout is armed, so an older API's absent field must never trap anyone.
 */

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("./auth/session-cookie", () => ({
  readApiToken: async () => "payer.jwt.token",
  API_TOKEN_COOKIE_NAME: "bb_payer_token",
  sessionCookieOptions: () => ({}),
}));

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const { payerAuth } = await import("./auth");
const { payerMeWireSchema } = await import("./contracts");
const { COMPANY_PROFILE_ONBOARDING_PATH, needsCompanyProfile } = await import(
  "./company-profile-gate"
);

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

describe("needsCompanyProfile — only an explicit false gates", () => {
  it("holds an incomplete company, and lets a complete (or older-API) payer through", () => {
    expect(needsCompanyProfile({ registrationComplete: false })).toBe(true);
    expect(needsCompanyProfile({ registrationComplete: true })).toBe(false);
    expect(needsCompanyProfile({ registrationComplete: undefined })).toBe(false);
  });

  it("names the onboarding route outside the portal group", () => {
    expect(COMPANY_PROFILE_ONBOARDING_PATH).toBe("/onboarding");
  });
});

describe("payerMeWireSchema — registration_complete is additive (#3103)", () => {
  it("parses true / false and keeps them", () => {
    expect(payerMeWireSchema.parse(meBody({ registration_complete: true })).registration_complete).toBe(
      true,
    );
    expect(payerMeWireSchema.parse(meBody({ registration_complete: false })).registration_complete).toBe(
      false,
    );
  });

  it("an older API that omits it reads as undefined — never a forced redirect", () => {
    expect(payerMeWireSchema.parse(meBody()).registration_complete).toBeUndefined();
  });
});

describe("currentSession — the company fact reaches the gate", () => {
  it("maps registration_complete:false into the session", async () => {
    fetchMock.mockResolvedValueOnce(json(meBody({ registration_complete: false })));
    const session = await payerAuth().currentSession();
    expect(session?.registrationComplete).toBe(false);
    expect(needsCompanyProfile(session!)).toBe(true);
  });

  it("maps registration_complete:true into the session", async () => {
    fetchMock.mockResolvedValueOnce(json(meBody({ registration_complete: true })));
    const session = await payerAuth().currentSession();
    expect(session?.registrationComplete).toBe(true);
    expect(needsCompanyProfile(session!)).toBe(false);
  });
});
