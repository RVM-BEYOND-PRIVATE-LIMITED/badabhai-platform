import { describe, it, expect, vi, beforeEach } from "vitest";
import type { z } from "zod";
import type * as SessionCookieModule from "../../../lib/auth/session-cookie";

/**
 * #3241 / ADR-0074 — the admin-web half of Campus sign-in, with the API faked:
 *   - /auth/campus/start sends the browser to Campus and keeps the flow token in an httpOnly,
 *     SameSite=Lax cookie; any failure goes back to /login with one neutral note;
 *   - /auth/campus/callback moves `code` + `state` OUT of the URL into a cookie and 303s to a clean
 *     URL; an `error` from Campus, or a malformed pair, goes back to /login;
 *   - finishing reads AND clears both cookies; a session goes into the httpOnly cookie, never to the
 *     page; two-step keeps the ticket in a cookie, never on the page;
 *   - the two-step step spends the ticket even when the code is wrong.
 */
const jar = new Map<string, { value: string; opts?: Record<string, unknown> }>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)!.value } : undefined),
    set: (name: string, value: string, opts?: Record<string, unknown>) => {
      if (value === "") jar.delete(name);
      else jar.set(name, { value, opts });
    },
  }),
}));

const writeAdminToken = vi.fn();
const writeAdminDeviceToken = vi.fn();
const readAdminDeviceToken = vi.fn<() => Promise<string | null>>(async () => null);
vi.mock("../../../lib/auth/session-cookie", async (importOriginal) => {
  const real = await importOriginal<typeof SessionCookieModule>();
  return {
    isDeviceTokenShape: real.isDeviceTokenShape,
    writeAdminToken: (...a: unknown[]) => writeAdminToken(...a),
    writeAdminDeviceToken: (...a: unknown[]) => writeAdminDeviceToken(...a),
    readAdminDeviceToken: () => readAdminDeviceToken(),
  };
});

class FakeRequestError extends Error {
  constructor(readonly status: number) {
    super("boom");
    this.name = "AdminRequestError";
  }
}
const adminFetch = vi.fn();
vi.mock("../../../lib/admin-http", () => ({
  adminFetch: (...a: unknown[]) => adminFetch(...a),
  isAdminRequestError: (e: unknown) => e instanceof FakeRequestError,
  isAdminUnauthorized: () => false,
}));

function respond(raw: unknown) {
  adminFetch.mockImplementationOnce(async (_p: string, opts: { schema?: z.ZodType }) => {
    if (!opts.schema) return undefined;
    const parsed = opts.schema.safeParse(raw);
    if (!parsed.success) throw new FakeRequestError(200);
    return parsed.data;
  });
}

const { GET: start } = await import("./start/route");
const { GET: callback } = await import("./callback/route");
const { finishCampusAction, verifyCampusMfaAction } = await import("./actions");
const { CAMPUS_CALLBACK_COOKIE, CAMPUS_FLOW_COOKIE, CAMPUS_TICKET_COOKIE } = await import(
  "../../../lib/campus-sso"
);

const { NextRequest } = await import("next/server");
const req = (url: string) => new NextRequest(new URL(url, "https://admin.badabhai.ai"));
const FLOW = "f".repeat(40);
const STATE = "s".repeat(43);

beforeEach(() => {
  jar.clear();
  adminFetch.mockReset();
  writeAdminToken.mockReset();
  writeAdminDeviceToken.mockReset();
});

describe("GET /auth/campus/start", () => {
  it("302s to Campus and keeps the flow token in an httpOnly, Lax cookie", async () => {
    respond({ authorize_url: "https://jobs.rvmcad.org/admin/sso/badabhai?x=1", flow_token: FLOW, expires_in_seconds: 600 });
    const res = await start(req("/auth/campus/start?return_to=/companies"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://jobs.rvmcad.org/admin/sso/badabhai?x=1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const set = res.headers.get("set-cookie") ?? "";
    expect(set).toContain(`${CAMPUS_FLOW_COOKIE()}=s.${FLOW}`);
    expect(set.toLowerCase()).toContain("httponly");
    expect(set.toLowerCase()).toContain("samesite=lax");
    expect(adminFetch.mock.calls[0]![1]).toMatchObject({ method: "POST", public: true, body: { return_to: "/companies" } });
  });

  it("goes back to the sign-in page when Campus sign-in cannot start", async () => {
    adminFetch.mockRejectedValueOnce(new FakeRequestError(404));
    const res = await start(req("/auth/campus/start"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/login?campus=unavailable");
  });
});

describe("GET /auth/campus/callback", () => {
  it("moves code and state into a cookie and 303s to a clean URL", async () => {
    const res = await callback(req(`/auth/campus/callback?code=abc123&state=${STATE}`));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/campus/finish");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("set-cookie") ?? "").toContain(`${CAMPUS_CALLBACK_COOKIE()}=`);
  });

  it.each([
    [`/auth/campus/callback?error=access_denied&state=${STATE}`],
    [`/auth/campus/callback?state=${STATE}`],
    [`/auth/campus/callback?code=abc&state=short`],
  ])("goes back to /login for %s", async (url) => {
    const res = await callback(req(url));
    expect(res.headers.get("location")).toBe("/login?campus=refused");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

function primeCookies(purpose: "s" | "l" = "s") {
  jar.set(CAMPUS_FLOW_COOKIE(), { value: `${purpose}.${FLOW}` });
  jar.set(CAMPUS_CALLBACK_COOKIE(), { value: JSON.stringify({ code: "abc123", state: STATE }) });
}

describe("finishCampusAction", () => {
  it("with no cookies, the sign-in has expired and the API is never called", async () => {
    expect(await finishCampusAction()).toEqual({ next: "expired" });
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("signed in: the token goes to the httpOnly cookie, both round-trip cookies are cleared", async () => {
    primeCookies();
    respond({ status: "signed_in", access_token: "jwt", expires_in_seconds: 3600, return_to: "/companies", admin_id: "a", role: "ops_admin", token_type: "Bearer" });
    expect(await finishCampusAction()).toEqual({ next: "signed_in", returnTo: "/companies" });
    expect(writeAdminToken).toHaveBeenCalledWith("jwt", 3600);
    expect(jar.has(CAMPUS_FLOW_COOKIE())).toBe(false);
    expect(jar.has(CAMPUS_CALLBACK_COOKIE())).toBe(false);
    expect(adminFetch.mock.calls[0]![0]).toBe("/admin/sso/campus/complete");
    expect(adminFetch.mock.calls[0]![1]).toMatchObject({ body: { flow_token: FLOW, state: STATE, code: "abc123" } });
  });

  it("two-step: the ticket is kept in a Strict cookie and never returned", async () => {
    primeCookies();
    respond({ status: "mfa_required", needs_enrollment: false, mfa_ticket: "t".repeat(43), return_to: "/" });
    const out = await finishCampusAction();
    expect(out).toEqual({ next: "mfa", enrollment: undefined });
    expect(JSON.stringify(out)).not.toContain("ttttt");
    expect(jar.get(CAMPUS_TICKET_COOKIE())?.opts).toMatchObject({ httpOnly: true, sameSite: "strict" });
  });

  it("awaiting approval and refused pass through; Campus down is 'unavailable'", async () => {
    primeCookies();
    respond({ status: "awaiting_approval" });
    expect(await finishCampusAction()).toEqual({ next: "awaiting_approval" });
    primeCookies();
    respond({ status: "refused" });
    expect(await finishCampusAction()).toEqual({ next: "refused" });
    primeCookies();
    adminFetch.mockRejectedValueOnce(new FakeRequestError(503));
    expect(await finishCampusAction()).toEqual({ next: "unavailable" });
  });

  it("a link round trip completes the link, not a sign-in", async () => {
    primeCookies("l");
    respond({ status: "linked" });
    expect(await finishCampusAction()).toEqual({ next: "linked" });
    expect(adminFetch.mock.calls[0]![0]).toBe("/admin/me/campus-link/complete");
    expect(writeAdminToken).not.toHaveBeenCalled();
  });
});

describe("verifyCampusMfaAction", () => {
  it("spends the ticket even when the code is wrong (one guess per Campus sign-in)", async () => {
    jar.set(CAMPUS_TICKET_COOKIE(), { value: "t".repeat(43) });
    adminFetch.mockRejectedValueOnce(new FakeRequestError(401));
    const out = await verifyCampusMfaAction({ code: "123456" });
    expect(out).toMatchObject({ ok: false, restart: true });
    expect(jar.has(CAMPUS_TICKET_COOKIE())).toBe(false);
  });

  it("a right code writes the session and goes where the admin was going", async () => {
    jar.set(CAMPUS_TICKET_COOKIE(), { value: "t".repeat(43) });
    respond({ status: "signed_in", access_token: "jwt", expires_in_seconds: 100, return_to: "/jobs" });
    expect(await verifyCampusMfaAction({ code: "123456" })).toEqual({ ok: true, returnTo: "/jobs" });
    expect(writeAdminToken).toHaveBeenCalledWith("jwt", 100);
  });

  it("no ticket: start again, and the API is never called", async () => {
    expect(await verifyCampusMfaAction({ code: "123456" })).toMatchObject({ ok: false, restart: true });
    expect(adminFetch).not.toHaveBeenCalled();
  });
});
