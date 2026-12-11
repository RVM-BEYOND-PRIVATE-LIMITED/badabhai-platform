import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3178 — the REAL auth seam (http-provider.ts) over a faked network.
 *
 * P-27: `currentSession()` returns null ONLY when the API ends the session (401, or 403 / 410 for
 * an inactive or deleted account). A 5xx, a network failure or an unreadable answer throws
 * PayerSessionUnavailableError, so the company sees "trouble connecting" and keeps its session.
 *
 * P-30: a refused code request / verify carries a REASON read from the status. A wrong code, an
 * expired code and an unknown contact are one reason (401); too many requests or tries (429), a
 * barred account (403 on verify), and an outage each have their own.
 */

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
}));
const cookieSet = vi.fn();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: cookieSet, delete: () => undefined }),
}));
let cookieToken: string | null = "payer.jwt.token";
vi.mock("./session-cookie", () => ({
  readApiToken: async () => cookieToken,
  API_TOKEN_COOKIE_NAME: "bb_payer_token",
  sessionCookieOptions: () => ({}),
}));

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const { payerAuth } = await import("./index");
const { PayerSessionUnavailableError, isSessionUnavailableError } =
  await import("./session-unavailable");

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
const status = (code: number) => json({ statusCode: code, message: "x" }, code);

beforeEach(() => {
  vi.stubEnv("PAYER_AUTH_MODE", "api");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  cookieSet.mockReset();
  cookieToken = "payer.jwt.token";
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("currentSession — only the API's own answer signs a company out (P-27)", () => {
  it("a good /me answer is the session", async () => {
    fetchMock.mockResolvedValueOnce(json(meBody()));
    await expect(payerAuth().currentSession()).resolves.toMatchObject({ payerId: PAYER_ID });
  });

  it("no session cookie is no session (no request made)", async () => {
    cookieToken = null;
    await expect(payerAuth().currentSession()).resolves.toBeNull();
  });

  it.each([401, 403, 410])("%i ends the session → null (sign in again)", async (code) => {
    fetchMock.mockResolvedValueOnce(status(code));
    await expect(payerAuth().currentSession()).resolves.toBeNull();
  });

  it.each([500, 502, 503, 504])("%i is a connection problem, never a sign-out", async (code) => {
    fetchMock.mockResolvedValueOnce(status(code));
    await expect(payerAuth().currentSession()).rejects.toBeInstanceOf(PayerSessionUnavailableError);
  });

  it("a network failure is a connection problem, never a sign-out", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(payerAuth().currentSession()).rejects.toBeInstanceOf(PayerSessionUnavailableError);
  });

  it("an answer that is not a session (unreadable body, wrong shape) is a connection problem", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<html>gateway</html>", { status: 200 }));
    await expect(payerAuth().currentSession()).rejects.toBeInstanceOf(PayerSessionUnavailableError);
    fetchMock.mockResolvedValueOnce(json(meBody({ id: "not-a-uuid" })));
    await expect(payerAuth().currentSession()).rejects.toBeInstanceOf(PayerSessionUnavailableError);
  });

  it("the error carries the digest the error screens read (it survives the server/client boundary)", async () => {
    fetchMock.mockResolvedValueOnce(status(503));
    const err = await payerAuth()
      .currentSession()
      .catch((e: unknown) => e);
    expect(isSessionUnavailableError(err)).toBe(true);
    expect(isSessionUnavailableError({ digest: "PAYER_SESSION_UNAVAILABLE@abc" })).toBe(true);
    expect(isSessionUnavailableError(new Error("other"))).toBe(false);
    expect(String((err as Error).message)).not.toMatch(/token|jwt|cookie/i);
  });
});

describe("requestCode / signup — one reason per kind of refusal (P-30)", () => {
  const ask = () => payerAuth().requestCode({ email: "a@b.co" });
  const join = () => payerAuth().signup({ role: "employer", orgName: "Co", email: "a@b.co" });

  it("a sent code threads the cooldown through", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "code_sent", resend_in_seconds: 45 }));
    await expect(ask()).resolves.toEqual({ ok: true, resendInSeconds: 45 });
  });

  it.each([
    [429, "rate_limited"],
    [502, "send_failed"],
    [400, "send_failed"],
    [403, "send_failed"],
    [500, "unavailable"],
    [503, "unavailable"],
  ])("%i → %s (sign-in and sign-up alike)", async (code, reason) => {
    fetchMock.mockResolvedValueOnce(status(code));
    await expect(ask()).resolves.toEqual({ ok: false, reason });
    fetchMock.mockResolvedValueOnce(status(code));
    await expect(join()).resolves.toEqual({ ok: false, reason });
  });

  it("a network failure → unavailable", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(ask()).resolves.toEqual({ ok: false, reason: "unavailable" });
  });

  it("a 401 on the public request is the neutral send failure (never 'unavailable')", async () => {
    fetchMock.mockResolvedValueOnce(status(401));
    await expect(ask()).resolves.toEqual({ ok: false, reason: "send_failed" });
  });
});

describe("verifyCode — one reason per kind of refusal; a wrong code stays ONE reason (P-30)", () => {
  const verify = () => payerAuth().verifyCode({ email: "a@b.co", code: "123456" });

  it.each([
    [401, "invalid_code"],
    [400, "invalid_code"],
    [429, "too_many_attempts"],
    [403, "suspended"],
    [409, "password_change_required"],
    [500, "unavailable"],
    [502, "unavailable"],
    [503, "unavailable"],
  ])("%i → %s", async (code, reason) => {
    fetchMock.mockResolvedValueOnce(status(code));
    await expect(verify()).resolves.toEqual({ ok: false, reason });
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it("a network failure → unavailable", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(verify()).resolves.toEqual({ ok: false, reason: "unavailable" });
  });

  it("a right code opens the session", async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        access_token: "jwt",
        token_type: "Bearer",
        expires_in_seconds: 3600,
        payer_id: PAYER_ID,
        role: "employer",
        is_new_payer: false,
      }),
    );
    await expect(verify()).resolves.toMatchObject({ ok: true, isNewPayer: false });
    expect(cookieSet).toHaveBeenCalledTimes(1);
  });
});
