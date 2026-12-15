import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Same-origin batched company metrics for the Companies list. The route accepts one bounded,
 * deduplicated list of ids from the already-rendered page and forwards each to the same
 * faceless payer detail + payment history reads the server page used before; failed reads
 * still return `ok: true` rows carrying `countsLoaded`/`paymentsLoaded` so the cells render
 * honest dashes.
 */
const stub = vi.hoisted(() => {
  class Unauthorized extends Error {}
  return {
    Unauthorized,
    session: { adminId: "a-1", role: "ops_admin", capabilities: ["read_entities"] } as {
      adminId: string;
      role: string;
      capabilities: string[];
    } | null,
    calls: [] as string[][],
    error: null as unknown,
  };
});

vi.mock("../../../../lib/auth", () => ({
  currentSession: async () => stub.session,
}));
vi.mock("../../../../lib/admin-http", () => ({
  isAdminUnauthorized: (err: unknown) => err instanceof stub.Unauthorized,
}));
vi.mock("../../../../lib/companies", () => ({
  getCompanyMetricsFor: async (ids: string[]) => {
    stub.calls.push([...ids]);
    if (stub.error) throw stub.error;
    return new Map(
      ids.map((id) => [
        id,
        {
          openPostings: 2,
          totalPostings: 5,
          balance: 42,
          lastPaymentAt: "2026-10-02T10:00:00.000Z",
          lastPaymentInr: 2000,
          countsLoaded: true,
          paymentsLoaded: true,
        },
      ]),
    );
  },
}));

const { GET } = await import("./route");

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

const call = (query: string) => GET(new Request(`http://admin.test/companies/metrics${query}`));

beforeEach(() => {
  stub.session = { adminId: "a-1", role: "ops_admin", capabilities: ["read_entities"] };
  stub.calls.length = 0;
  stub.error = null;
});

describe("GET /companies/metrics", () => {
  it("answers 401 without a session", async () => {
    stub.session = null;
    const res = await call(`?ids=${ID_A}`);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ ok: false });
    expect(stub.calls).toEqual([]);
  });

  it("answers 403 without read_entities", async () => {
    stub.session = { adminId: "a-2", role: "support", capabilities: ["read_events"] };
    const res = await call(`?ids=${ID_A}`);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false });
    expect(stub.calls).toEqual([]);
  });

  it.each([
    ["missing", ""],
    ["empty", "?ids="],
    ["not a uuid", "?ids=hello"],
    ["mixed valid + invalid", `?ids=${ID_A},hello`],
    [
      "more than 100",
      `?ids=${Array.from({ length: 101 }, (_, i) => `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`).join(",")}`,
    ],
  ])("rejects a %s id list with 400 before reading", async (_label, query) => {
    const res = await call(query);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false });
    expect(stub.calls).toEqual([]);
  });

  it("deduplicates ids, reads once, and returns the map with no-store", async () => {
    const res = await call(`?ids=${ID_A},${ID_B},${ID_A}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(stub.calls).toEqual([[ID_A, ID_B]]);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.metrics[ID_A]).toMatchObject({ openPostings: 2, balance: 42 });
    expect(body.metrics[ID_B]).toMatchObject({ countsLoaded: true, paymentsLoaded: true });
  });

  it("maps a lost session from the read to 401", async () => {
    stub.error = new stub.Unauthorized();
    const res = await call(`?ids=${ID_A}`);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ ok: false });
  });

  it("answers 502 without leaking the internal error when the read throws", async () => {
    stub.error = new Error("connect ECONNREFUSED 10.0.0.4:3001");
    const res = await call(`?ids=${ID_A}`);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toEqual({ ok: false });
    expect(JSON.stringify(body)).not.toContain("ECONNREFUSED");
  });
});
