import "reflect-metadata";
import { createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ConflictException, RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from "@nestjs/common/constants";
import {
  PayerCreateJobPostingWithAudienceSchema,
  PayerUpdateJobPostingSchema,
} from "../job-postings/job-postings.dto";
import type { Request } from "express";
import { RequestIdempotency } from "../common/idempotency/request-idempotency.service";
import { caught, renderedError } from "../common/idempotency/replay-fidelity.test-support";
import { assertExpectedPrice } from "../pricing/charge-price";
import { noActivePlanToTopUp } from "../posting-plans/no-active-plan-conflict";
import { PayerJobPostingsController, jobCreateFingerprint } from "./payer-job-postings.controller";
import type { AuthenticatedPayer } from "../payers/payer-auth.guard";
import type { RequestContext } from "../common/request-context";
import type { PostingStats } from "../posting-plans/posting-plans.service";

// Writes here are employer-only at the guard (#1885 — payer-job-postings-role-authz.test.ts);
// these tests call the controller directly (below the guard) to pin session-scoping, so they
// still cover both roles. `role` is required on AuthenticatedPayer since the ADR-0022 role claim.
const PAYER_A: AuthenticatedPayer = {
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  sid: "sid-a",
  role: "agent",
};
const PAYER_B: AuthenticatedPayer = {
  id: "bbbbbbbb-0000-4000-8000-000000000002",
  sid: "sid-b",
  role: "employer",
};
const CTX: RequestContext = {
  correlationId: "11111111-1111-4111-8111-111111111111",
  requestId: "req-1",
};
const POSTING = "cccccccc-0000-4000-8000-000000000003";

/** A request carrying no `Idempotency-Key` — the unguarded path every legacy client takes. */
const NO_KEY = { header: () => undefined } as unknown as Request;

/** A plan-less posting's honest stats. */
const NO_STATS: PostingStats = {
  plan_tier: null,
  applicant_visibility_quota: null,
  applicants_viewed_count: null,
  boosted: false,
};

/** A posting row with its stats and download count, as `PayerPostingPlansService`'s reads return it. */
type Row = {
  posting: { id: string; role_title?: string };
  stats: PostingStats;
  disclosuresCount: number;
};

function makeCtrl() {
  const jobPostings = {
    createForPayer: vi.fn(async (_payerId: string, _dto: unknown, _ctx: unknown) => ({
      id: POSTING,
    })),
    updateForPayer: vi.fn(async () => ({ id: POSTING })),
    closeForPayer: vi.fn(async () => ({ id: POSTING })),
    pauseForPayer: vi.fn(async () => ({ id: POSTING })),
    resumeForPayer: vi.fn(async () => ({ id: POSTING })),
  };
  // ADR-0053 P2c — the paid actions the seam hands back, ALREADY bound to the scope the posting's
  // ownership was checked in. Each takes only the DTO and the context: no id, no payer.
  const owned = {
    buyPlan: vi.fn(async (_dto: unknown, _ctx: unknown) => ({ plan: { id: "plan-1" } })),
    buyBoost: vi.fn(async (_dto: unknown, _ctx: unknown) => ({ boost: { id: "boost-1" } })),
    topUpQuota: vi.fn(async (_dto: unknown, _ctx: unknown) => ({
      plan: { id: "plan-1", quotaTopupCount: 10 },
    })),
  };
  const postingPlans = {
    forOwnedPosting: vi.fn(async (_id: string, _payerId: string) => owned),
    listWithStats: vi.fn(async (_payerId: string, _query: unknown): Promise<Row[]> => []),
    getOneWithStats: vi.fn(
      async (id: string, _payerId: string): Promise<Row> => ({
        posting: { id },
        stats: NO_STATS,
        disclosuresCount: 0,
      }),
    ),
  };
  // #2085 — a PASS-THROUGH double: these cases send NO Idempotency-Key, which is exactly the
  // path where runOnce runs the work unchanged. The keyed cases use the REAL seam (below).
  const idempotency = {
    runOnce: vi.fn(async (o: { work: () => Promise<unknown> }) => o.work()),
  };
  const ctrl = new PayerJobPostingsController(
    jobPostings as never,
    postingPlans as never,
    idempotency as never,
  );
  return { ctrl, jobPostings, postingPlans, owned };
}

/**
 * XB-A at the payer posting boundary: every action is bound to the SESSION payer
 * (`req.payer.id`); the body/query never supplies a `payer_id` or `created_by`. Proves
 * a payer cannot create-for / read / mutate another payer's postings from the edge —
 * the owner-scoped reads/writes + no-oracle 404 are proven in job-postings.service.test.ts
 * and payer-posting-plans.service.test.ts.
 */
describe("PayerJobPostingsController — identity from the session, never the body (ADR-0019 XB-A)", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });

  it("create stamps the SESSION payer as owner (the DTO carries no created_by / payer_id)", async () => {
    const dto = { org_label: "Acme", role_title: "VMC Operator", vacancy_band: "2-5" as const };
    await d.ctrl.create(dto, PAYER_A, NO_KEY, CTX);
    expect(d.jobPostings.createForPayer).toHaveBeenCalledWith(PAYER_A.id, dto, CTX);
    // No created_by/payer_id is ever forwarded from the controller (they aren't in the DTO).
    expect(d.jobPostings.createForPayer.mock.calls[0]![1]).not.toHaveProperty("created_by");
    expect(d.jobPostings.createForPayer.mock.calls[0]![1]).not.toHaveProperty("payer_id");
  });

  it("list scopes to the SESSION payer", async () => {
    await d.ctrl.list({ status: "open" }, PAYER_B);
    expect(d.postingPlans.listWithStats).toHaveBeenCalledWith(PAYER_B.id, { status: "open" });
    expect(d.postingPlans.listWithStats).not.toHaveBeenCalledWith(PAYER_A.id, expect.anything());
  });

  it("getOne reads the posting AND its stats through one seam call keyed on the SESSION payer", async () => {
    await d.ctrl.getOne(POSTING, PAYER_A);
    expect(d.postingPlans.getOneWithStats).toHaveBeenCalledTimes(1);
    expect(d.postingPlans.getOneWithStats).toHaveBeenCalledWith(POSTING, PAYER_A.id);
  });

  it("update forwards the SESSION payer as the ownership key", async () => {
    const dto = { role_title: "CNC Operator" };
    await d.ctrl.update(POSTING, dto, PAYER_A, CTX);
    expect(d.jobPostings.updateForPayer).toHaveBeenCalledWith(POSTING, PAYER_A.id, dto, CTX);
  });

  it("close forwards the SESSION payer as the ownership key", async () => {
    await d.ctrl.close(POSTING, PAYER_A, CTX);
    expect(d.jobPostings.closeForPayer).toHaveBeenCalledWith(POSTING, PAYER_A.id, CTX);
  });

  it("pause forwards the SESSION payer as the ownership key (B1)", async () => {
    await d.ctrl.pause(POSTING, PAYER_A, CTX);
    expect(d.jobPostings.pauseForPayer).toHaveBeenCalledWith(POSTING, PAYER_A.id, CTX);
  });

  it("resume forwards the SESSION payer as the ownership key (B1)", async () => {
    await d.ctrl.resume(POSTING, PAYER_B, CTX);
    expect(d.jobPostings.resumeForPayer).toHaveBeenCalledWith(POSTING, PAYER_B.id, CTX);
  });
});

/**
 * The My-jobs card shows HONEST per-posting stats: the list/getOne responses carry the
 * active-plan quota + used + boosted flag the seam read with the posting (one tenant
 * resolution per request, ADR-0053 P2c). A plan-less posting carries nulls/false — never a
 * fabricated number.
 */
// #3180 (P-60) - POST /payer/job-postings honours Idempotency-Key, through the same
// RequestIdempotency seam, scoped to the session payer, with the key bound to the body.
describe("#3180 - job create honours Idempotency-Key", () => {
  const withKey = (key: string): Request =>
    ({
      header: (n: string) => (n.toLowerCase() === "idempotency-key" ? key : undefined),
    }) as unknown as Request;

  function ctrlWithRealSeam() {
    const store = new Map<string, string>();
    const redis = {
      async set(key: string, value: string, _m: string, _s: number, nx?: string) {
        if (nx === "NX" && store.has(key)) return null;
        store.set(key, value);
        return "OK";
      },
      async get(key: string) {
        return store.get(key) ?? null;
      },
    };
    const pii = {
      hmac: (v: string) => createHash("sha256").update(v).digest("hex"),
      encrypt: (v: string) => v,
      decrypt: (v: string) => v,
    };
    const seam = new RequestIdempotency(pii as never, { client: Promise.resolve(redis) } as never);
    const d = makeCtrl();
    let created = 0;
    d.jobPostings.createForPayer.mockImplementation(async () => {
      created += 1;
      return { id: `posting-${created}` };
    });
    const ctrl = new PayerJobPostingsController(
      d.jobPostings as never,
      d.postingPlans as never,
      seam,
    );
    return { ctrl, create: d.jobPostings.createForPayer, store };
  }

  const DTO = { org_label: "Acme", role_title: "VMC Operator", vacancy_band: "2-5" as const };

  it("THE DUPLICATE: the same key and body twice creates ONE posting and replays the first result", async () => {
    const { ctrl, create } = ctrlWithRealSeam();
    const first = await ctrl.create(DTO, PAYER_A, withKey("post-1"), CTX);
    const second = await ctrl.create(DTO, PAYER_A, withKey("post-1"), CTX);
    expect(create).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ id: "posting-1" });
    expect(second).toStrictEqual(first);
  });

  it("a different key creates again", async () => {
    const { ctrl, create } = ctrlWithRealSeam();
    await ctrl.create(DTO, PAYER_A, withKey("post-a"), CTX);
    const second = await ctrl.create(DTO, PAYER_A, withKey("post-b"), CTX);
    expect(create).toHaveBeenCalledTimes(2);
    expect(second).toEqual({ id: "posting-2" });
  });

  it("no key behaves exactly as before and reserves nothing", async () => {
    const { ctrl, create, store } = ctrlWithRealSeam();
    await ctrl.create(DTO, PAYER_A, NO_KEY, CTX);
    await ctrl.create(DTO, PAYER_A, NO_KEY, CTX);
    expect(create).toHaveBeenCalledTimes(2);
    expect(store.size).toBe(0);
  });

  it("the same key with a different body is 422 idempotency_key_reused and never creates again", async () => {
    const { ctrl, create } = ctrlWithRealSeam();
    await ctrl.create(DTO, PAYER_A, withKey("post-2"), CTX);
    await expect(
      ctrl.create({ ...DTO, role_title: "CNC Operator" }, PAYER_A, withKey("post-2"), CTX),
    ).rejects.toMatchObject({ status: 422, response: { reason: "idempotency_key_reused" } });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("a duplicate landing mid-flight is 409 in_flight and never starts a second create", async () => {
    const { ctrl, create } = ctrlWithRealSeam();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    create.mockImplementationOnce(async () => {
      await gate;
      return { id: "posting-1" };
    });
    const inflight = ctrl.create(DTO, PAYER_A, withKey("post-3"), CTX);
    await expect(ctrl.create(DTO, PAYER_A, withKey("post-3"), CTX)).rejects.toBeInstanceOf(
      ConflictException,
    );
    release();
    await inflight;
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("a failed create is stored under the key and replayed without running the work twice", async () => {
    const { ctrl, create } = ctrlWithRealSeam();
    create.mockRejectedValueOnce(new ConflictException("The posting could not be saved"));
    await expect(ctrl.create(DTO, PAYER_A, withKey("post-4"), CTX)).rejects.toMatchObject({
      status: 409,
    });
    await expect(ctrl.create(DTO, PAYER_A, withKey("post-4"), CTX)).rejects.toMatchObject({
      status: 409,
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("uses its own scope and the session payer; another payer's key is a separate bucket", async () => {
    const { ctrl, create, store } = ctrlWithRealSeam();
    const raw = "raw-header-job-create";
    await ctrl.create(DTO, PAYER_A, withKey(raw), CTX);
    expect([...store.keys()][0]).toContain(`payer_idem:job_create:${PAYER_A.id}:`);
    expect([...store.keys()][0]).not.toContain(raw);
    await ctrl.create(DTO, PAYER_B, withKey(raw), CTX);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("the fingerprint is stable for the same body and changes with the body", () => {
    expect(jobCreateFingerprint(DTO)).toBe(jobCreateFingerprint({ ...DTO }));
    expect(jobCreateFingerprint(DTO)).not.toBe(
      jobCreateFingerprint({ ...DTO, role_title: "CNC Operator" }),
    );
  });
});

describe("PayerJobPostingsController — postings enriched with honest per-posting stats", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });

  it("list merges each posting's stats and résumé count, keyed on the SESSION payer", async () => {
    d.postingPlans.listWithStats.mockResolvedValueOnce([
      {
        posting: { id: "p1", role_title: "CNC Operator" },
        stats: {
          plan_tier: "pro",
          applicant_visibility_quota: 40,
          applicants_viewed_count: 12,
          boosted: true,
        },
        disclosuresCount: 5,
      },
      { posting: { id: "p2", role_title: "Fitter" }, stats: NO_STATS, disclosuresCount: 0 },
    ]);

    const result = await d.ctrl.list({}, PAYER_A);

    // ONE seam call carries the stats AND the download counts (ADR-0053 §5.4 — the controller
    // reads nothing per posting; payer-job-postings.single-resolution.test.ts pins the resolve).
    expect(d.postingPlans.listWithStats).toHaveBeenCalledTimes(1);
    expect(result[0]).toMatchObject({
      id: "p1",
      role_title: "CNC Operator",
      applicant_visibility_quota: 40,
      applicants_viewed_count: 12,
      boosted: true,
      disclosures_count: 5,
    });
    // A plan-less posting stays honest: nulls + not boosted + 0 downloads, never faked.
    expect(result[1]).toMatchObject({
      id: "p2",
      applicant_visibility_quota: null,
      applicants_viewed_count: null,
      boosted: false,
      disclosures_count: 0,
    });
  });

  it("getOne merges the posting's stats into the response", async () => {
    d.postingPlans.getOneWithStats.mockResolvedValueOnce({
      posting: { id: POSTING, role_title: "VMC Operator" },
      stats: {
        plan_tier: "standard",
        applicant_visibility_quota: 20,
        applicants_viewed_count: 3,
        boosted: false,
      },
      disclosuresCount: 3,
    });

    const result = await d.ctrl.getOne(POSTING, PAYER_A);

    expect(result).toMatchObject({
      id: POSTING,
      role_title: "VMC Operator",
      plan_tier: "standard",
      applicant_visibility_quota: 20,
      applicants_viewed_count: 3,
      boosted: false,
      disclosures_count: 3,
    });
  });

  it("getOne on an unknown OR foreign posting (the seam's 404) surfaces the 404 unchanged", async () => {
    d.postingPlans.getOneWithStats.mockRejectedValueOnce(new Error("Job posting not found"));
    await expect(d.ctrl.getOne(POSTING, PAYER_A)).rejects.toThrow("Job posting not found");
  });
});

/**
 * B3 / LC-1: the payer-authed money routes (buy-plan / buy-boost). The scope is the SESSION
 * payer's (never the body), and OWNERSHIP is asserted via the seam's `forOwnedPosting` BEFORE
 * any purchase. ADR-0053 P2c: the purchase is the handle that check returned, so it runs in the
 * SAME tenant scope — the controller never passes an id or a payer to it. Proves a payer can only
 * buy against their tenant's posting and can never inject another payer's id.
 */
describe("PayerJobPostingsController — buy plan/boost is session-scoped + ownership-gated (B3/LC-1)", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });

  it("buyPlan checks ownership FIRST, then buys through the handle that check returned", async () => {
    const dto = { tier: "standard" as const };
    await d.ctrl.buyPlan(POSTING, dto, PAYER_A, NO_KEY, CTX);
    expect(d.postingPlans.forOwnedPosting).toHaveBeenCalledTimes(1);
    expect(d.postingPlans.forOwnedPosting).toHaveBeenCalledWith(POSTING, PAYER_A.id);
    expect(d.owned.buyPlan).toHaveBeenCalledWith(dto, CTX);
    // The purchase is only reached AFTER the ownership read resolves.
    expect(d.postingPlans.forOwnedPosting.mock.invocationCallOrder[0]!).toBeLessThan(
      d.owned.buyPlan.mock.invocationCallOrder[0]!,
    );
    // No payer_id is ever forwarded from the controller (it isn't in the payer DTO).
    expect(d.owned.buyPlan.mock.calls[0]![0]).not.toHaveProperty("payer_id");
  });

  it("buyBoost checks ownership FIRST, then buys through the handle that check returned", async () => {
    const dto = { tier: "all_candidates" as const };
    await d.ctrl.buyBoost(POSTING, dto, PAYER_B, NO_KEY, CTX);
    expect(d.postingPlans.forOwnedPosting).toHaveBeenCalledWith(POSTING, PAYER_B.id);
    expect(d.owned.buyBoost).toHaveBeenCalledWith(dto, CTX);
    expect(d.owned.buyBoost.mock.calls[0]![0]).not.toHaveProperty("payer_id");
  });

  it("buyPlan on an unknown OR foreign posting (404) NEVER reaches the money path", async () => {
    d.postingPlans.forOwnedPosting.mockRejectedValueOnce(new Error("Job posting not found"));
    await expect(d.ctrl.buyPlan(POSTING, { tier: "pro" }, PAYER_A, NO_KEY, CTX)).rejects.toThrow();
    expect(d.owned.buyPlan).not.toHaveBeenCalled();
  });

  it("buyBoost on an unknown OR foreign posting (404) NEVER reaches the money path", async () => {
    d.postingPlans.forOwnedPosting.mockRejectedValueOnce(new Error("Job posting not found"));
    await expect(
      d.ctrl.buyBoost(POSTING, { tier: "all_candidates" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toThrow();
    expect(d.owned.buyBoost).not.toHaveBeenCalled();
  });
});

/**
 * B2: quota top-up is session-scoped + ownership-gated. The scope is the SESSION payer's
 * (never the body), and posting OWNERSHIP is asserted via `forOwnedPosting` BEFORE the paid
 * top-up — an unknown/foreign posting can never reach the money path.
 */
describe("PayerJobPostingsController — quota top-up is session-scoped + ownership-gated (B2)", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });

  it("checks ownership FIRST, then tops up through the handle that check returned", async () => {
    const dto = { tier: "topup_10" as const };
    await d.ctrl.topUpQuota(POSTING, dto, PAYER_A, NO_KEY, CTX);
    expect(d.postingPlans.forOwnedPosting).toHaveBeenCalledWith(POSTING, PAYER_A.id);
    expect(d.owned.topUpQuota).toHaveBeenCalledWith(dto, CTX);
    expect(d.postingPlans.forOwnedPosting.mock.invocationCallOrder[0]!).toBeLessThan(
      d.owned.topUpQuota.mock.invocationCallOrder[0]!,
    );
    expect(d.owned.topUpQuota.mock.calls[0]![0]).not.toHaveProperty("payer_id");
  });

  it("on an unknown OR foreign posting (404) NEVER reaches the money path", async () => {
    d.postingPlans.forOwnedPosting.mockRejectedValueOnce(new Error("Job posting not found"));
    await expect(
      d.ctrl.topUpQuota(POSTING, { tier: "topup_10" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toThrow();
    expect(d.owned.topUpQuota).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #2085 — POST /payer/job-postings/:id/quota-topup honours Idempotency-Key, through the SAME
// seam, scoping, window and conflict/replay semantics as POST /payer/capacity (#1148). These
// cases drive the REAL RequestIdempotency against an in-memory Redis.
// ---------------------------------------------------------------------------
describe("#2085 — one confirmed tap is one quota top-up", () => {
  const withKey = (key: string): Request =>
    ({
      header: (n: string) => (n.toLowerCase() === "idempotency-key" ? key : undefined),
    }) as unknown as Request;

  function ctrlWithRealSeam() {
    const store = new Map<string, string>();
    const redis = {
      async set(key: string, value: string, _m: string, _s: number, nx?: string) {
        if (nx === "NX" && store.has(key)) return null;
        store.set(key, value);
        return "OK";
      },
      async get(key: string) {
        return store.get(key) ?? null;
      },
    };
    const pii = {
      // A REAL digest, so distinct keys can never collide by construction of the double.
      hmac: (v: string) => createHash("sha256").update(v).digest("hex"),
      encrypt: (v: string) => v,
      decrypt: (v: string) => v,
    };
    const seam = new RequestIdempotency(pii as never, { client: Promise.resolve(redis) } as never);
    const d = makeCtrl();
    // Each charge stamps a DISTINGUISHABLE running total, as the real atomic increment does, so
    // "second equals first" can only come from a replay — never from two identical charges.
    let charges = 0;
    d.owned.topUpQuota.mockImplementation(async () => {
      charges += 1;
      return { plan: { id: "plan-1", quotaTopupCount: 10 * charges } };
    });
    const ctrl = new PayerJobPostingsController(
      d.jobPostings as never,
      d.postingPlans as never,
      seam,
    );
    return { ctrl, topUp: d.owned.topUpQuota, postingPlans: d.postingPlans, store };
  }

  const TOPUP = { tier: "topup_10" };

  it("THE DOUBLE CHARGE: the same key twice tops up ONCE and replays the original result", async () => {
    const { ctrl, topUp } = ctrlWithRealSeam();
    const first = await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("tap-1"), CTX);
    const second = await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("tap-1"), CTX);
    expect(topUp).toHaveBeenCalledTimes(1);
    expect(second).toStrictEqual(first);
    expect(second).toEqual({ plan: { id: "plan-1", quotaTopupCount: 10 } });
  });

  it("a DIFFERENT key tops up again — two confirmed purchases are two charges", async () => {
    const { ctrl, topUp } = ctrlWithRealSeam();
    await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("tap-a"), CTX);
    const second = await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("tap-b"), CTX);
    expect(topUp).toHaveBeenCalledTimes(2);
    expect(second).toEqual({ plan: { id: "plan-1", quotaTopupCount: 20 } });
  });

  it("NO key behaves exactly as before (legacy clients) and reserves nothing", async () => {
    const { ctrl, topUp, store } = ctrlWithRealSeam();
    await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, NO_KEY, CTX);
    await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, NO_KEY, CTX);
    expect(topUp).toHaveBeenCalledTimes(2);
    expect(store.size).toBe(0);
  });

  it("a duplicate landing MID-FLIGHT is refused 409 and never starts a second charge", async () => {
    const { ctrl, topUp } = ctrlWithRealSeam();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    topUp.mockImplementationOnce(async () => {
      await gate;
      return { plan: { id: "plan-1", quotaTopupCount: 10 } };
    });
    const inflight = ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("tap-2"), CTX);
    await expect(
      ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("tap-2"), CTX),
    ).rejects.toBeInstanceOf(ConflictException);
    release();
    await inflight;
    expect(topUp).toHaveBeenCalledTimes(1);
  });

  it("SAME KEY, DIFFERENT TIER replays the first purchase (capacity's decision: the key names the intent)", async () => {
    const { ctrl, topUp } = ctrlWithRealSeam();
    const first = await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("tap-3"), CTX);
    const second = await ctrl.topUpQuota(
      POSTING,
      { tier: "topup_25" },
      PAYER_B,
      withKey("tap-3"),
      CTX,
    );
    expect(topUp).toHaveBeenCalledTimes(1);
    expect(second).toStrictEqual(first);
  });

  it("a price-mismatch 409 is stored under the key and replayed — the retry is never charged", async () => {
    const { ctrl, topUp } = ctrlWithRealSeam();
    topUp.mockRejectedValueOnce(new ConflictException("The price changed"));
    const body = { tier: "topup_10", expected_price_inr: 1 };
    await expect(
      ctrl.topUpQuota(POSTING, body, PAYER_B, withKey("tap-4"), CTX),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      ctrl.topUpQuota(POSTING, body, PAYER_B, withKey("tap-4"), CTX),
    ).rejects.toMatchObject({ status: 409 });
    expect(topUp).toHaveBeenCalledTimes(1);
  });

  it("another payer's key does NOT reach this payer's bucket (XB-A)", async () => {
    const { ctrl, topUp } = ctrlWithRealSeam();
    await ctrl.topUpQuota(POSTING, TOPUP, PAYER_A, withKey("shared"), CTX);
    await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("shared"), CTX);
    expect(topUp).toHaveBeenCalledTimes(2);
  });

  it("uses its OWN scope, never the raw header, and checks ownership before reserving", async () => {
    const { ctrl, store, postingPlans, topUp } = ctrlWithRealSeam();
    const raw = "raw-header-2085";
    await ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey(raw), CTX);
    const keys = [...store.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain(`payer_idem:quota_topup_purchase:${PAYER_B.id}:`);
    expect(keys[0]).not.toContain(raw);
    expect(keys[0]).not.toMatch(/capacity_purchase|credits_purchase/);

    // A foreign/unknown posting is a neutral 404 BEFORE any reservation or charge.
    postingPlans.forOwnedPosting.mockRejectedValueOnce(new Error("Job posting not found"));
    await expect(
      ctrl.topUpQuota(POSTING, TOPUP, PAYER_B, withKey("foreign"), CTX),
    ).rejects.toThrow();
    expect(store.size).toBe(1);
    expect(topUp).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// #2103 — POST /payer/job-postings/:id/plan (and /boost) honour Idempotency-Key, configured
// exactly like quota top-up (#2085): own scope, session payer, same window, ownership 404
// before reserving, mid-flight duplicate → 409. Also: a replayed stored error carries the SAME
// structured body (the review finding) on every paid posting route. REAL RequestIdempotency
// against an in-memory Redis; error bodies rendered through the REAL global filter.
// ---------------------------------------------------------------------------

function postingCtrlWithRealSeam() {
  const store = new Map<string, string>();
  const redis = {
    async set(key: string, value: string, _m: string, _s: number, nx?: string) {
      if (nx === "NX" && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
  };
  const pii = {
    hmac: (v: string) => createHash("sha256").update(v).digest("hex"),
    encrypt: (v: string) => v,
    decrypt: (v: string) => v,
  };
  const seam = new RequestIdempotency(pii as never, { client: Promise.resolve(redis) } as never);
  const d = makeCtrl();
  // Distinguishable per-charge results, so "second equals first" can only be a replay.
  let charges = 0;
  d.owned.buyPlan.mockImplementation(async () => {
    charges += 1;
    return { plan: { id: `plan-${charges}` } };
  });
  d.owned.buyBoost.mockImplementation(async () => {
    charges += 1;
    return { boost: { id: `boost-${charges}` } };
  });
  const ctrl = new PayerJobPostingsController(
    d.jobPostings as never,
    d.postingPlans as never,
    seam,
  );
  return { ctrl, owned: d.owned, postingPlans: d.postingPlans, store };
}

type SeamCtx = ReturnType<typeof postingCtrlWithRealSeam>;
type ChargeMock = SeamCtx["owned"]["buyPlan"] | SeamCtx["owned"]["buyBoost"];

const keyed = (key: string): Request =>
  ({
    header: (n: string) => (n.toLowerCase() === "idempotency-key" ? key : undefined),
  }) as unknown as Request;

interface PaidRoute {
  readonly name: string;
  readonly scope: string;
  readonly call: (c: SeamCtx, payer: AuthenticatedPayer, req: Request) => Promise<unknown>;
  readonly charge: (c: SeamCtx) => ChargeMock;
}

const PLAN_ROUTE: PaidRoute = {
  name: "plan",
  scope: "plan_purchase",
  call: (c, payer, req) => c.ctrl.buyPlan(POSTING, { tier: "standard" }, payer, req, CTX),
  charge: (c) => c.owned.buyPlan,
};
const BOOST_ROUTE: PaidRoute = {
  name: "boost",
  scope: "boost_purchase",
  call: (c, payer, req) => c.ctrl.buyBoost(POSTING, { tier: "all_candidates" }, payer, req, CTX),
  charge: (c) => c.owned.buyBoost,
};

describe.each([PLAN_ROUTE, BOOST_ROUTE])(
  "#2103 — one confirmed tap is one $name purchase",
  (route) => {
    it("THE DOUBLE CHARGE: the same key twice charges ONCE and replays the original result", async () => {
      const c = postingCtrlWithRealSeam();
      const first = await route.call(c, PAYER_B, keyed("tap-1"));
      const second = await route.call(c, PAYER_B, keyed("tap-1"));
      expect(route.charge(c)).toHaveBeenCalledTimes(1);
      expect(second).toStrictEqual(first);
    });

    it("a DIFFERENT key charges again — two confirmed purchases are two charges", async () => {
      const c = postingCtrlWithRealSeam();
      const first = await route.call(c, PAYER_B, keyed("tap-a"));
      const second = await route.call(c, PAYER_B, keyed("tap-b"));
      expect(route.charge(c)).toHaveBeenCalledTimes(2);
      expect(second).not.toStrictEqual(first);
    });

    it("NO key behaves exactly as before (legacy clients) and reserves nothing", async () => {
      const c = postingCtrlWithRealSeam();
      await route.call(c, PAYER_B, NO_KEY);
      await route.call(c, PAYER_B, NO_KEY);
      expect(route.charge(c)).toHaveBeenCalledTimes(2);
      expect(c.store.size).toBe(0);
    });

    it("a duplicate landing MID-FLIGHT is refused 409 and never starts a second charge", async () => {
      const c = postingCtrlWithRealSeam();
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const charge = route.charge(c) as ReturnType<typeof vi.fn>;
      charge.mockImplementationOnce(async () => {
        await gate;
        return { id: "slow" };
      });
      const inflight = route.call(c, PAYER_B, keyed("tap-2"));
      await expect(route.call(c, PAYER_B, keyed("tap-2"))).rejects.toBeInstanceOf(
        ConflictException,
      );
      release();
      await inflight;
      expect(charge).toHaveBeenCalledTimes(1);
    });

    it("another payer's key does NOT reach this payer's bucket (XB-A)", async () => {
      const c = postingCtrlWithRealSeam();
      const a = await route.call(c, PAYER_A, keyed("shared"));
      const b = await route.call(c, PAYER_B, keyed("shared"));
      expect(route.charge(c)).toHaveBeenCalledTimes(2);
      expect(b).not.toStrictEqual(a);
    });

    it("uses its OWN scope + the session payer, never the raw header, and checks ownership before reserving", async () => {
      const c = postingCtrlWithRealSeam();
      const raw = "raw-header-2103";
      await route.call(c, PAYER_B, keyed(raw));
      const keys = [...c.store.keys()];
      expect(keys).toHaveLength(1);
      expect(keys[0]).toContain(`payer_idem:${route.scope}:${PAYER_B.id}:`);
      expect(keys[0]).not.toContain(raw);

      // A foreign/unknown posting is a neutral 404 BEFORE any reservation or charge.
      c.postingPlans.forOwnedPosting.mockRejectedValueOnce(new Error("Job posting not found"));
      await expect(route.call(c, PAYER_B, keyed("foreign"))).rejects.toThrow();
      expect(c.store.size).toBe(1);
      expect(route.charge(c)).toHaveBeenCalledTimes(1);
    });
  },
);

describe("#2103 — plan and boost never share a dedupe bucket", () => {
  it("the same key on plan then boost charges BOTH (separate scopes)", async () => {
    const c = postingCtrlWithRealSeam();
    await PLAN_ROUTE.call(c, PAYER_B, keyed("one-key"));
    const boost = await BOOST_ROUTE.call(c, PAYER_B, keyed("one-key"));
    expect(c.owned.buyPlan).toHaveBeenCalledTimes(1);
    expect(c.owned.buyBoost).toHaveBeenCalledTimes(1);
    expect(boost).toHaveProperty("boost");
  });
});

describe("#2103 — a replayed price_mismatch 409 carries the IDENTICAL structured body", () => {
  const ROUTES: readonly {
    readonly name: string;
    readonly charge: (c: SeamCtx) => ReturnType<typeof vi.fn>;
    readonly call: (c: SeamCtx, req: Request) => Promise<unknown>;
  }[] = [
    {
      name: "plan",
      charge: (c) => c.owned.buyPlan as ReturnType<typeof vi.fn>,
      call: (c, req) =>
        c.ctrl.buyPlan(POSTING, { tier: "standard", expected_price_inr: 1 }, PAYER_B, req, CTX),
    },
    {
      name: "boost",
      charge: (c) => c.owned.buyBoost as ReturnType<typeof vi.fn>,
      call: (c, req) =>
        c.ctrl.buyBoost(
          POSTING,
          { tier: "all_candidates", expected_price_inr: 1 },
          PAYER_B,
          req,
          CTX,
        ),
    },
    {
      name: "quota-topup",
      charge: (c) => c.owned.topUpQuota as ReturnType<typeof vi.fn>,
      call: (c, req) =>
        c.ctrl.topUpQuota(POSTING, { tier: "topup_10", expected_price_inr: 1 }, PAYER_B, req, CTX),
    },
  ];

  it.each(ROUTES)(
    "$name: the retry gets the same status and the same error body, uncharged",
    async (r) => {
      const c = postingCtrlWithRealSeam();
      const charge = r.charge(c);
      // The REAL price guard, so the body under test is exactly what production throws.
      charge.mockImplementationOnce(async () => {
        assertExpectedPrice(1, 499);
        return {};
      });
      const first = await caught(r.call(c, keyed("tap-pm")));
      const replay = await caught(r.call(c, keyed("tap-pm")));
      expect(charge).toHaveBeenCalledTimes(1);
      expect(replay).toMatchObject({ status: 409 });
      expect(renderedError(replay)).toStrictEqual(renderedError(first));
      expect(renderedError(replay)).toMatchObject({
        reason: "price_mismatch",
        expected_price_inr: 1,
        current_price_inr: 499,
      });
    },
  );
});

// ---------------------------------------------------------------------------
// #2111 — the 409s on the paid posting routes carry a machine-readable `reason`, so a client
// tells the in-flight duplicate from the business deny (`no_active_plan`, `price_mismatch`)
// without matching message text. The messages themselves are UNCHANGED (payer-web still
// matches them). Rendered through the REAL global filter against the REAL seam.
// ---------------------------------------------------------------------------

describe("#2111 — the in-flight 409 says reason in_flight, message unchanged", () => {
  const ROUTES: readonly {
    readonly name: string;
    readonly message: string;
    readonly charge: (c: SeamCtx) => ReturnType<typeof vi.fn>;
    readonly call: (c: SeamCtx, req: Request) => Promise<unknown>;
  }[] = [
    {
      name: "plan",
      message:
        "This plan purchase is already being processed; check the posting before trying again",
      charge: (c) => c.owned.buyPlan as ReturnType<typeof vi.fn>,
      call: (c, req) => c.ctrl.buyPlan(POSTING, { tier: "standard" }, PAYER_B, req, CTX),
    },
    {
      name: "boost",
      message:
        "This boost purchase is already being processed; check the posting before trying again",
      charge: (c) => c.owned.buyBoost as ReturnType<typeof vi.fn>,
      call: (c, req) => c.ctrl.buyBoost(POSTING, { tier: "all_candidates" }, PAYER_B, req, CTX),
    },
    {
      name: "quota-topup",
      message:
        "This quota top-up is already being processed; check the posting before trying again",
      charge: (c) => c.owned.topUpQuota as ReturnType<typeof vi.fn>,
      call: (c, req) => c.ctrl.topUpQuota(POSTING, { tier: "topup_10" }, PAYER_B, req, CTX),
    },
  ];

  it.each(ROUTES)("$name: a duplicate MID-FLIGHT gets reason in_flight", async (r) => {
    const c = postingCtrlWithRealSeam();
    let release!: () => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    r.charge(c).mockImplementationOnce(async () => {
      await gate;
      return {};
    });
    const inflight = r.call(c, keyed("tap-if"));
    const dup = await caught(r.call(c, keyed("tap-if")));
    release();
    await inflight;
    expect(dup).toBeInstanceOf(ConflictException);
    expect(renderedError(dup)).toStrictEqual({
      statusCode: 409,
      error: "Conflict",
      message: r.message,
      reason: "in_flight",
    });
    expect(r.charge(c)).toHaveBeenCalledTimes(1);
  });
});

describe("#2111 — quota top-up: no active plan is 409 reason no_active_plan, replayed intact", () => {
  it("the first answer and its replay under the same key carry the same reason and message", async () => {
    const c = postingCtrlWithRealSeam();
    // The REAL helper the service throws, so the body under test is what production sends.
    c.owned.topUpQuota.mockImplementationOnce(async () => {
      throw noActivePlanToTopUp();
    });
    const first = await caught(
      c.ctrl.topUpQuota(POSTING, { tier: "topup_10" }, PAYER_B, keyed("tap-np"), CTX),
    );
    const replay = await caught(
      c.ctrl.topUpQuota(POSTING, { tier: "topup_10" }, PAYER_B, keyed("tap-np"), CTX),
    );
    expect(c.owned.topUpQuota).toHaveBeenCalledTimes(1);
    expect(renderedError(first)).toStrictEqual({
      statusCode: 409,
      error: "Conflict",
      message: "no active plan to top up for this posting",
      reason: "no_active_plan",
    });
    expect(replay).toMatchObject({ status: 409 });
    expect(renderedError(replay)).toStrictEqual(renderedError(first));
  });
});

/**
 * #2746 — the audience surface at the HTTP edge: the company routes parse the PAYER-ONLY schemas,
 * the options route is keyed on the session and declared before `GET :id` (or Nest would route
 * `audience-options` into `getOne` as an id).
 */
describe("#2746 — job audience at the payer posting edge", () => {
  const bodyPipeSchema = (method: string): unknown => {
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, PayerJobPostingsController, method) as
      | Record<string, { pipes: unknown[] }>
      | undefined;
    // RouteParamtypes.BODY = 3.
    const body = Object.entries(args ?? {}).find(([k]) => k.startsWith("3:"))?.[1];
    const pipe = body?.pipes[0] as { schema?: unknown } | undefined;
    return pipe?.schema;
  };

  it("create and update parse the company schemas that carry the audience", () => {
    expect(bodyPipeSchema("create")).toBe(PayerCreateJobPostingWithAudienceSchema);
    expect(bodyPipeSchema("update")).toBe(PayerUpdateJobPostingSchema);
  });

  it("GET audience-options is its own static route, declared BEFORE GET :id", () => {
    const proto = PayerJobPostingsController.prototype as unknown as Record<string, object>;
    expect(Reflect.getMetadata(PATH_METADATA, proto.audienceOptions!)).toBe("audience-options");
    expect(Reflect.getMetadata(METHOD_METADATA, proto.audienceOptions!)).toBe(RequestMethod.GET);
    const order = Object.getOwnPropertyNames(PayerJobPostingsController.prototype);
    expect(order.indexOf("audienceOptions")).toBeGreaterThan(-1);
    expect(order.indexOf("audienceOptions")).toBeLessThan(order.indexOf("getOne"));
  });

  it("audience-options is keyed on the SESSION payer, nothing else", async () => {
    const d = makeCtrl();
    const options = { audiences: [], branches: [], courses: [] };
    const audienceOptionsForPayer = vi.fn(async (_payerId: string) => options);
    const ctrl = new PayerJobPostingsController(
      { ...d.jobPostings, audienceOptionsForPayer } as never,
      d.postingPlans as never,
      {} as never,
    );
    await expect(ctrl.audienceOptions(PAYER_B)).resolves.toBe(options);
    expect(audienceOptionsForPayer).toHaveBeenCalledWith(PAYER_B.id);
  });

  it("#2751 — GET posting-options is its own static route, declared BEFORE GET :id", () => {
    const proto = PayerJobPostingsController.prototype as unknown as Record<string, object>;
    expect(Reflect.getMetadata(PATH_METADATA, proto.postingOptions!)).toBe("posting-options");
    expect(Reflect.getMetadata(METHOD_METADATA, proto.postingOptions!)).toBe(RequestMethod.GET);
    const order = Object.getOwnPropertyNames(PayerJobPostingsController.prototype);
    expect(order.indexOf("postingOptions")).toBeGreaterThan(-1);
    expect(order.indexOf("postingOptions")).toBeLessThan(order.indexOf("getOne"));
  });

  it("#2751 — posting-options is keyed on the SESSION payer, nothing else", async () => {
    const d = makeCtrl();
    const options = { free: {}, free_plus_pack: {} };
    const postingOptionsForPayer = vi.fn(async (_payerId: string) => options);
    const ctrl = new PayerJobPostingsController(
      { ...d.jobPostings, postingOptionsForPayer } as never,
      d.postingPlans as never,
      {} as never,
    );
    await expect(ctrl.postingOptions(PAYER_B)).resolves.toBe(options);
    expect(postingOptionsForPayer).toHaveBeenCalledWith(PAYER_B.id);
  });

  it("#2751 — a publish carrying the posting choice reaches the service untouched", async () => {
    const d = makeCtrl();
    const dto = {
      status: "open" as const,
      posting_choice: "free_plus_pack" as const,
      surface: "app" as const,
    };
    await d.ctrl.update(POSTING, dto, PAYER_B, CTX);
    expect(d.jobPostings.updateForPayer).toHaveBeenCalledWith(POSTING, PAYER_B.id, dto, CTX);
  });

  it("an audience body reaches the service untouched (the controller decides nothing)", async () => {
    const d = makeCtrl();
    const dto = { audience: "both" as const, rvm_branch_ids: [1] };
    await d.ctrl.update(POSTING, dto, PAYER_B, CTX);
    expect(d.jobPostings.updateForPayer).toHaveBeenCalledWith(POSTING, PAYER_B.id, dto, CTX);
  });
});
