import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3178 (P-71) — `requirePayer()` sends a signed-out company to sign in WITH the page it asked for
 * (`/login?next=…`), read from the header the middleware sets (src/middleware.ts). Only a safe
 * same-site path is carried (lib/return-path.ts); with no request scope there is nothing to carry.
 */

const redirect = vi.fn((to: string) => {
  throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
});
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

let requestHeaders: Headers | null = new Headers();
vi.mock("next/headers", () => ({
  headers: async () => {
    if (!requestHeaders) throw new Error("`headers` was called outside a request scope");
    return requestHeaders;
  },
}));

const currentSession = vi.fn();
vi.mock("./http-provider", () => ({
  httpPayerAuthProvider: { currentSession: () => currentSession() },
}));

const { requirePayer } = await import("./index");
const { REQUEST_PATH_HEADER } = await import("../return-path");
const { PayerSessionUnavailableError } = await import("./session-unavailable");

function asked(path: string | null): void {
  requestHeaders = new Headers(path === null ? {} : { [REQUEST_PATH_HEADER]: path });
}

beforeEach(() => {
  redirect.mockClear();
  currentSession.mockReset().mockResolvedValue(null);
  asked(null);
});

describe("requirePayer — sign in, then back to the page asked for", () => {
  it("a signed-in company gets its session (no redirect)", async () => {
    const session = { payerId: "p", role: "employer", displayLabel: "Co" };
    currentSession.mockResolvedValue(session);
    await expect(requirePayer()).resolves.toBe(session);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("an applicant link survives sign-in", async () => {
    asked("/postings/0b7c/applicants?status=new");
    await expect(requirePayer()).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith(
      `/login?next=${encodeURIComponent("/postings/0b7c/applicants?status=new")}`,
    );
  });

  it("a team-invite accept link survives sign-in, token and all", async () => {
    asked("/team/accept?token=abc.DEF-123");
    await expect(requirePayer()).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith(
      `/login?next=${encodeURIComponent("/team/accept?token=abc.DEF-123")}`,
    );
  });

  it("the dashboard root or no recorded path is plain /login", async () => {
    asked("/");
    await expect(requirePayer()).rejects.toThrow("NEXT_REDIRECT");
    asked(null);
    await expect(requirePayer()).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect.mock.calls.map(([to]) => to)).toEqual(["/login", "/login"]);
  });

  it("a header that is not a same-site path is dropped", async () => {
    for (const bad of ["//elsewhere.example/x", "https://elsewhere.example/", "/login?next=/x"]) {
      redirect.mockClear();
      asked(bad);
      await expect(requirePayer()).rejects.toThrow("NEXT_REDIRECT");
      expect(redirect).toHaveBeenCalledWith("/login");
    }
  });

  it("outside a request scope there is nothing to return to", async () => {
    requestHeaders = null;
    await expect(requirePayer()).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/login");
  });

  it("a session that could not be checked is NOT a sign-out (P-27): no redirect", async () => {
    currentSession.mockRejectedValue(new PayerSessionUnavailableError());
    await expect(requirePayer()).rejects.toBeInstanceOf(PayerSessionUnavailableError);
    expect(redirect).not.toHaveBeenCalled();
  });
});
