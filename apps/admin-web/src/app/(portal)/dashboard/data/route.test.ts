import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Same-origin BFF for the Dashboard's 7/30/90-day window switch. No browser-to-API token is
 * ever issued: the route resolves the session from the httpOnly cookie, reads only the windows
 * the browser may choose, and degrades one failed read to null rather than blanking the page.
 */
const stub = vi.hoisted(() => {
  class Unauthorized extends Error {}
  class Forbidden extends Error {}
  return {
    Unauthorized,
    Forbidden,
    session: null as {
      adminId: string;
      role: string;
      capabilities: string[];
    } | null,
    calls: [] as Array<{ fn: string; windowDays: number }>,
    overviewError: null as unknown,
    metricsError: null as unknown,
    summaryError: null as unknown,
  };
});

vi.mock("../../../../lib/auth", () => ({
  currentSession: async () => stub.session,
}));
vi.mock("../../../../lib/admin-http", () => ({
  isAdminUnauthorized: (err: unknown) => err instanceof stub.Unauthorized,
  isAdminForbidden: (err: unknown) => err instanceof stub.Forbidden,
}));
vi.mock("../../../../lib/dashboard-overview", () => ({
  getDashboardOverview: async (windowDays: number) => {
    stub.calls.push({ fn: "overview", windowDays });
    if (stub.overviewError) throw stub.overviewError;
    return { window_days: windowDays, marker: "overview" };
  },
}));
vi.mock("../../../../lib/events", () => ({
  getMetrics: async (windowDays: number) => {
    stub.calls.push({ fn: "metrics", windowDays });
    if (stub.metricsError) throw stub.metricsError;
    return { window_days: windowDays, marker: "metrics" };
  },
}));
vi.mock("../../../../lib/dashboard", () => ({
  getDashboardSummary: async (windowDays: number) => {
    stub.calls.push({ fn: "summary", windowDays });
    if (stub.summaryError) throw stub.summaryError;
    return { marker: "summary" };
  },
}));

const { GET, dynamic } = await import("./route");

const call = (query: string) => GET(new Request(`http://admin.test/dashboard/data${query}`));

const fullSession = {
  adminId: "a-1",
  role: "ops_admin",
  capabilities: ["read_entities", "read_events"],
};

beforeEach(() => {
  stub.session = { ...fullSession };
  stub.calls.length = 0;
  stub.overviewError = null;
  stub.metricsError = null;
  stub.summaryError = null;
});

describe("GET /dashboard/data", () => {
  it("is rendered per request", () => {
    expect(dynamic).toBe("force-dynamic");
  });

  it("answers 401 when the session is gone, before any read", async () => {
    stub.session = null;
    const res = await call("?window=7");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      ok: false,
      error: "Your session has ended. Sign in again.",
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(stub.calls).toEqual([]);
  });

  it("rejects windows outside 7 / 30 / 90 with 400, before any read", async () => {
    for (const query of ["?window=13", "?window=0", "?window=abc", "?window=7.5"]) {
      const res = await call(query);
      expect(res.status, query).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false });
    }
    expect(stub.calls).toEqual([]);
  });

  it("defaults a missing window to 30 days and reads all three seams at that window", async () => {
    const res = await call("");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(stub.calls).toEqual([
      { fn: "overview", windowDays: 30 },
      { fn: "metrics", windowDays: 30 },
      { fn: "summary", windowDays: 30 },
    ]);
    expect(await res.json()).toEqual({
      ok: true,
      data: {
        windowDays: 30,
        overview: { window_days: 30, marker: "overview" },
        metrics: { window_days: 30, marker: "metrics" },
        summary: { marker: "summary" },
      },
    });
  });

  it.each([7, 30, 90])("forwards window=%i to every read", async (days) => {
    const res = await call(`?window=${days}`);
    expect(res.status).toBe(200);
    expect(stub.calls.map((c) => c.windowDays)).toEqual([days, days, days]);
    expect(await res.json()).toMatchObject({ ok: true, data: { windowDays: days } });
  });

  it("asks only for capabilities the session holds", async () => {
    stub.session = { adminId: "a-2", role: "ops_admin", capabilities: ["read_events"] };
    const res = await call("?window=7");
    expect(res.status).toBe(200);
    expect(stub.calls).toEqual([{ fn: "metrics", windowDays: 7 }]);
    const body = await res.json();
    expect(body.data).toMatchObject({
      overview: null,
      metrics: { marker: "metrics" },
      summary: null,
    });
  });

  it("turns a dead session discovered by a read into 401", async () => {
    stub.overviewError = new stub.Unauthorized();
    const res = await call("?window=7");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ ok: false });
  });

  it("degrades one failed read to null while the others still answer", async () => {
    stub.summaryError = new Error("boom");
    const res = await call("?window=7");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      data: {
        windowDays: 7,
        overview: { marker: "overview" },
        metrics: { marker: "metrics" },
        summary: null,
      },
    });
  });
});
