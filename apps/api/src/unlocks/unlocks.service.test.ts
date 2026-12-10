import "reflect-metadata";
import { describe, it, expect, vi } from "vitest";

// #2747 (ADR-0064 §3.8) — no notice describing the brief's rules is approved yet, so the real list
// is empty; these tests add one TEST-ONLY version to prove the gate in both directions. A worker on
// the real 2026-11-04 notice is the default below and must never get the brief's rules.
vi.mock("@badabhai/types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@badabhai/types")>()),
  BRIEF_CONTACT_NOTICE_VERSIONS: ["test-brief-notice"],
}));
import { Logger, NotFoundException } from "@nestjs/common";
import type { Queue } from "bullmq";
import type { ServerConfig } from "@badabhai/config";
import type { RequestContext } from "../common/request-context";
import type { ReferralBonusJobData } from "../queue/queue.constants";
import type { EventsService } from "../events/events.service";
import type { ConsentRepository } from "../consent/consent.repository";
import type { WorkersRepository } from "../workers/workers.repository";
import type { PiiCryptoService } from "../common/pii-crypto.service";
import { DEFAULT_CATALOG, DEFAULT_CREDIT_RULES } from "@badabhai/pricing";
import { DEFAULT_MATCH_CONFIG } from "@badabhai/match-engine";
import { workforceUuid } from "@badabhai/db";
import { istDayStart, UnlockService } from "./unlocks.service";
import type { ContactCostFactsRow, UnlocksRepository } from "./unlocks.repository";
import type { PricingService } from "../pricing/pricing.service";
import { PaymentGateway } from "./payment-gateway";
import type { RazorpayClient } from "./razorpay.client";
import { neutralUnavailable } from "./unlock-response";
import { OPEN_FOR_GOOD_UNTIL } from "./open-grant";
import { PayerTenantScopeService } from "../payers/payer-tenant-scope.service";
import type { PayerOrgsRepository } from "../payers/payer-orgs.repository";
import type {
  ActiveMembershipFacts,
  PayerOrgTenancyMode,
  TenantKey,
} from "../payers/payer-tenant-scope";

const CTX = { correlationId: "corr-1", requestId: "req-1" } as RequestContext;
const PAYER = "11111111-1111-1111-1111-111111111111";
const WORKER = "22222222-2222-2222-2222-222222222222";
const SENTINEL_PHONE = "+919876500000"; // a value that must NEVER appear in events/response
/** The tenant key `PAYER` resolves to in mode `off` (or as a solo payer in `on`) — itself. */
const PAYER_KEY = PAYER as TenantKey;

/**
 * The REAL resolver (ADR-0053) over a fake membership read, so these tests exercise the same
 * `off`/`on` decision production makes and never mint a tenant key by hand. `memberships` maps
 * a payer id to its ACTIVE memberships; anyone absent has none (in `off` that resolves to
 * themselves; in `on` the heal finds no payer and the resolver fails closed).
 */
function tenancyService(
  mode: PayerOrgTenancyMode = "off",
  memberships: Record<string, ActiveMembershipFacts[]> = {},
): PayerTenantScopeService {
  return new PayerTenantScopeService(
    { PAYER_ORG_TENANCY_MODE: mode } as unknown as ServerConfig,
    {
      listActiveMembershipsWithAnchor: vi.fn(async (id: string) => memberships[id] ?? []),
      ensureSoloOrg: vi.fn(async () => null),
    } as unknown as PayerOrgsRepository,
  );
}

const CAPS = {
  UNLOCK_MAX_REVEALS_PER_WORKER_PER_DAY: 5,
  UNLOCK_MAX_PAYERS_PER_WORKER_PER_WEEK: 10,
  UNLOCK_MAX_ATTEMPTS_PER_UNLOCK: 3,
  UNLOCK_LATENCY_TARGET_MS: 0,
  PAYMENTS_ENABLE_REAL: false,
} as unknown as ServerConfig;

interface SetupOpts {
  balance?: number;
  consentPurposes?: string[] | null; // null => no consent row
  consentRevoked?: boolean;
  workerExists?: boolean;
  pendingDeletion?: boolean; // ADR-0031: worker inside the deletion grace window
  /** #2562 — the worker's durable status is `suspended` (frozen like pending deletion). */
  workerSuspended?: boolean;
  existingUnlock?: Record<string, unknown>;
  existingRouting?: Record<string, unknown>; // P-021: a routing row an earlier reveal wrote
  /** E0 resolution: the routing row `findRoutingByHandle` returns, and the exact projection. */
  routingByHandle?: Record<string, unknown>;
  projection?: Record<string, unknown>;
  reveals?: number; // countRevealsSince
  payers?: number; // countDistinctPayersSince
  debitOk?: boolean;
  /** #1903: whether the request's job context names a `jobs` row (legacyJobExists). */
  jobRowExists?: boolean;
  /** #1899: the job / posting ids each payer OWNS (findOwnedJobRef), keyed by ref id. */
  ownedRefs?: Record<string, { payerId: string; kind: "job" | "posting" }>;
  /** ADR-0050: agency TWIN posting id → its source `jobs` id (findAgencyTwinSourceJobId). */
  twins?: Record<string, string>;
  /** ADR-0053: the tenant resolver the service is built with (default: mode `off`). */
  tenancy?: PayerTenantScopeService;
  /** #2752: what the institute open gate answers (default: not a linked student). */
  institute?: "not_linked" | "open" | "closed";
  /** #2954 — may the quote treat an RVM student as one (default yes: he applied, or a grant). */
  quotesAsStudent?: boolean;
  /** #2747: the `contact_rules` switch for the company (default: no rollout service = off). */
  contactRules?: boolean;
  /** #2747: the worker's encrypted full name (the contact read decrypts it). */
  workerFullName?: string | null;
  /** #2747 §3.8: the notice version of his latest consent (default: the real 2026-11-04 one). */
  consentVersion?: string;
  /** #2747: the pilot list could not be read (`stateFor` → unavailable). */
  rolloutUnavailable?: boolean;
  /** #2749: spendable credits for the F-1 precondition (default: `balance`). */
  spendable?: number;
  /** #2750: the `credit_rules` switch for the company (default: no credit rules service = off). */
  creditRules?: "on" | "off" | "unavailable";
  /** #2751 item 11: the `managed_hiring` switch for the company (default: off). */
  managedHiring?: "on" | "off" | "unavailable";
  /** #2751 item 11: the workers on this company's PAID Managed Hiring trackers. */
  tracked?: readonly string[];
  /** #2750: the worker's price facts (default: stated nothing). */
  costFacts?: Partial<ContactCostFactsRow>;
  /** #2750: the multi-credit debit's takes (default: all from one lot). */
  debitTakes?: { lotId: string; credits: number }[];
  /** #2750 item 5: the waiver that frees him for this company (default: no waiver reader). */
  waiver?: { waiverId: string; scope: "company" | "job" } | null;
  /** #2750 item 5: whether the waiver is still active under the open's lock (default: yes). */
  waiverStillActive?: boolean;
  /** #2750 item 6: the worker's new opens in the rolling 7 days, all companies (default 0). */
  weeklyOpens?: number;
  /** #2750 item 6: this company's new opens today (IST) (default 0). */
  todayOpens?: number;
  /** #2750 item 6: whether he applied to this company (default no). */
  appliedToTenant?: boolean;
  /** #2750 item 6: the company's account role (default employer). */
  payerRole?: "employer" | "agent";
  /** DV-04: `PAYER_DAILY_OPEN_MAX` (default: absent from CAPS, so no company daily limit). */
  dailyOpenMax?: number;
}

function setup(opts: SetupOpts = {}) {
  const balance = opts.balance ?? 5;
  const consentPurposes =
    opts.consentPurposes === undefined ? ["employer_sharing"] : opts.consentPurposes;
  const workerExists = opts.workerExists ?? true;
  // ADR-0031: NULL = active worker; a Date = pending deletion (the grace marker).
  const deletionScheduledAt = opts.pendingDeletion ? new Date("2026-07-21T10:00:00.000Z") : null;

  const txMethods = {
    findByPayerWorker: vi.fn(async () => opts.existingUnlock),
    findByIdForUpdate: vi.fn(async () => opts.existingUnlock),
    lockWorker: vi.fn(async () => undefined),
    countRevealsSince: vi.fn(async () => opts.reveals ?? 0),
    countDistinctPayersSince: vi.fn(async () => opts.payers ?? 0),
    upsertGrant: vi.fn(async (_tx: unknown, input: Record<string, unknown>) => ({
      id: "unlock-1",
      ...input,
      status: "granted",
      revealCount: 0,
    })),
    recordDeny: vi.fn(async (_tx: unknown, input: Record<string, unknown>) => ({
      id: "unlock-deny-1",
      ...input,
      status: "denied",
    })),
    incrementReveal: vi.fn(async () => 1),
    // #2747 — store "open for good" on a grant and its relay row.
    extendOpenUntil: vi.fn(async () => undefined),
    // P-021: echo the input so the reveal response reads the STORED row (the service no
    // longer answers from the in-memory handle it just minted).
    createRouting: vi.fn(async (_tx: unknown, input: Record<string, unknown>) => ({
      id: "routing-1",
      ...input,
    })),
    findRoutingByUnlock: vi.fn(async () => opts.existingRouting),
    // E0 item 1 — the handle-keyed read the relay resolution starts from.
    findRoutingByHandle: vi.fn(async () => opts.routingByHandle),
    appendLedger: vi.fn(async () => undefined),
    // #2749 — the debit names the lot the credit came from (the ledger line carries it).
    tryDebit: vi.fn(async () =>
      (opts.debitOk ?? true) ? { balanceAfter: balance - 1, lotId: "lot-1" } : undefined,
    ),
    // ADR-0031: the tx-scoped deletion-grace marker read (the in-tx re-checks). #2562 adds
    // the durable status so a suspended worker freezes exactly like a pending-deletion one.
    getWorkerDeletionMarker: vi.fn(async () =>
      workerExists
        ? {
            deletionScheduledAt,
            status: opts.workerSuspended ? "suspended" : "active",
          }
        : undefined,
    ),
    // Middle Way P5: the tx-scoped rung read for the price-tier hook. Default: no
    // stated rung, so the hook prices Lower — the ₹40 flat debit is untouched.
    findTradeLevels: vi.fn(async (): Promise<{ skillId: string; tradeLevel: string }[]> => []),
    // #2750 item 6 — the weekly limit's "a company he applied to" read (appliedToTenantStatement).
    execute: vi.fn(async () => (opts.appliedToTenant ? [{ member: 1 }] : [])),
    // #2750 — the priced debit (n credits, one take per lot).
    tryDebitCredits: vi.fn(async (_tx: unknown, _tenant: string, credits: number) =>
      (opts.debitOk ?? true)
        ? {
            balanceAfter: balance - credits,
            takes: opts.debitTakes ?? [{ lotId: "lot-1", credits }],
            expiredLots: [],
          }
        : undefined,
    ),
  };

  // #2750 item 5 — the placement team's waivers: the same match for every id asked.
  const waivers =
    opts.waiver === undefined
      ? undefined
      : {
          waiversFor: vi.fn(async (_tenant: string, ids: readonly string[]) => {
            const out = new Map<string, { waiverId: string; scope: "company" | "job" }>();
            if (opts.waiver) for (const id of ids) out.set(id, opts.waiver);
            return out;
          }),
          isActiveForShare: vi.fn(async () => opts.waiverStillActive ?? true),
          recordUse: vi.fn(async () => undefined),
        };

  const repo = {
    withTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(txMethods)),
    getBalance: vi.fn(async () => balance),
    // #2749 review — the F-1 precondition reads SPENDABLE credits (due lots out). Defaults to the
    // balance (no lot is past due); a test overrides it to model a wallet of due lots.
    getSpendableBalance: vi.fn(async () => opts.spendable ?? balance),
    // #1903: a global-pool read, so it lives on the repo only — NOT in txMethods, where a
    // call through the locked `tx` handle would be the pool-vs-lock deadlock shape.
    legacyJobExists: vi.fn(async (_jobId: string) => opts.jobRowExists ?? true),
    // #1899: the payer-scoped ownership read — also global-pool, also repo-only.
    findOwnedJobRef: vi.fn(async (refId: string, payerId: string) => {
      const owned = opts.ownedRefs?.[refId];
      return owned && owned.payerId === payerId ? { kind: owned.kind, id: refId } : null;
    }),
    // ADR-0050 §4.5: a twin id → its source job id (global-pool, repo-only like the two above).
    findAgencyTwinSourceJobId: vi.fn(async (id: string) => opts.twins?.[id] ?? null),
    listByPayer: vi.fn(async () => []),
    // #2033: the payer route's status-filtered read.
    listByPayerWithStatus: vi.fn(async (): Promise<unknown[]> => []),
    // The wallet's ledger read and the mock pack credit (ADR-0053 tests key-check both).
    listCreditLedgerByPayer: vi.fn(async (): Promise<unknown[]> => []),
    // #2749 — the wallet's open lots on GET /payer/credits.
    listOpenLots: vi.fn(async (): Promise<unknown[]> => []),
    // #2750 item 6 — the opening limits' counts and the agency lock.
    countOpensSince: vi.fn(async () => opts.weeklyOpens ?? 0),
    countTenantOpensSince: vi.fn(async () => opts.todayOpens ?? 0),
    lockTenantOpens: vi.fn(async () => undefined),
    // #2750 — the price facts (global pool, repo-only): the same row for every id asked.
    // #2751 item 11 — the company's paid Managed Hiring trackers (read only while its switch is on).
    findManagedHiringTracked: vi.fn(
      async (_tenant: string, ids: readonly string[]) =>
        new Set(ids.filter((id) => (opts.tracked ?? []).includes(id))),
    ),
    readContactCostFacts: vi.fn(async (_tenant: string, ids: readonly string[]) => {
      const out = new Map<string, ContactCostFactsRow>();
      for (const id of ids) {
        out.set(id, {
          rungs: [],
          totalYears: null,
          rvmStudent: false,
          grant: null,
          ...opts.costFacts,
        });
      }
      return out;
    }),
    creditPack: vi.fn(async (input: { credits: number }) => balance + input.credits),
    // reveal() reads the projection (tx-external) BEFORE the lock to run the consent
    // gate; return a worker_id-bearing projection whenever an unlock exists so that
    // pre-lock consent check fires in the reveal tests.
    // worker_id is `string | null` post-ADR-0026 Phase 5 (DSAR SET NULL) — type the literal so
    // a test can mockResolvedValue a null-worker_id projection (the deleted-worker guard).
    getProjection: vi.fn(
      async (): Promise<{ worker_id: string | null; payer_id: string } | undefined> =>
        opts.projection !== undefined
          ? (opts.projection as { worker_id: string | null; payer_id: string })
          : opts.existingUnlock
            ? { worker_id: WORKER, payer_id: PAYER }
            : undefined,
    ),
    ...txMethods,
  };

  const instituteGate = {
    decide: vi.fn(async () => opts.institute ?? "not_linked"),
    quotesAsStudent: vi.fn(async () => opts.quotesAsStudent ?? true),
  };
  const consents = {
    findLatestByWorker: vi.fn(async () =>
      consentPurposes === null
        ? undefined
        : {
            purposes: consentPurposes,
            revokedAt: opts.consentRevoked ? new Date() : null,
            consentVersion: opts.consentVersion ?? "2026-11-04",
          },
    ),
  };

  const workers = {
    findById: vi.fn(async () =>
      workerExists
        ? {
            id: WORKER,
            phoneE164: "ciphertext",
            fullName: opts.workerFullName ?? null,
            deletionScheduledAt,
            status: opts.workerSuspended ? "suspended" : "active",
          }
        : undefined,
    ),
  };

  const pii = { decrypt: vi.fn(() => SENTINEL_PHONE) };

  const events = { emit: vi.fn(async (p: Record<string, unknown>) => p) };

  // D-6: the gateway resolves packs through the pricing engine (since #2749 only a pack the
  // catalog lists and has on sale). Serve the typed default catalog — pack_50/200/1000, the
  // same values the legacy constants carry, so every existing expectation here is unchanged.
  const pricing = {
    getActiveCatalog: vi.fn(async () => ({
      catalog: DEFAULT_CATALOG,
      revision: 1,
      source: "db" as const,
    })),
  };
  // Real payments are OFF in this suite (CAPS carries PAYMENTS_ENABLE_REAL:false), so the
  // provider client is a NOT-live stub whose createOrder throws if anything ever reaches it.
  const razorpay = {
    isLive: false,
    keyId: null,
    createOrder: vi.fn(async () => {
      throw new Error("createOrder must never run while real payments are off");
    }),
  };
  const payments = new PaymentGateway(
    repo as unknown as UnlocksRepository,
    CAPS,
    pricing as unknown as PricingService,
    razorpay as unknown as RazorpayClient,
  );

  // §X.6 — leg 2 of the activation-bonus rule is enqueued after a grant commits.
  const referralBonusQueue = { add: vi.fn(async () => undefined) };

  const svc = new UnlockService(
    repo as unknown as UnlocksRepository,
    consents as unknown as ConsentRepository,
    workers as unknown as WorkersRepository,
    pii as unknown as PiiCryptoService,
    payments,
    events as unknown as EventsService,
    opts.dailyOpenMax === undefined
      ? CAPS
      : ({ ...CAPS, PAYER_DAILY_OPEN_MAX: opts.dailyOpenMax } as unknown as ServerConfig),
    referralBonusQueue as unknown as Queue<ReferralBonusJobData>,
    // ADR-0036 §7 — read only for `free_tier_credits` on the credits_exhausted signal.
    // The DEFAULTS are the shipped V1 values, so the stub returns them rather than a
    // fabricated number.
    { get: vi.fn().mockResolvedValue(DEFAULT_MATCH_CONFIG) } as never,
    // ADR-0037 Decision 6 — the lifecycle read behind the suspended-capture alert. These
    // suites exercise the UNLOCK path (spending), not a capture, so `active` keeps the
    // alert inert; it is wired rather than stubbed out because the helper is fail-open and
    // an undefined dependency would be silently swallowed by its catch.
    {
      findAuthFacts: vi.fn(async () => ({ role: opts.payerRole ?? "employer", status: "active" })),
    } as never,
    opts.tenancy ?? tenancyService("off"),
    instituteGate as never,
    // #2747 — the rollout service only when a test names the switch; absent reads as off.
    opts.contactRules === undefined && !opts.rolloutUnavailable && opts.creditRules === undefined
      ? undefined
      : ({
          isEnabledFor: vi.fn(async () => opts.contactRules === true),
          stateFor: vi.fn(async (feature: string) =>
            feature === "credit_rules"
              ? (opts.creditRules ?? "off")
              : feature === "managed_hiring"
                ? (opts.managedHiring ?? "off")
                : opts.rolloutUnavailable
                  ? "unavailable"
                  : opts.contactRules
                    ? "on"
                    : "off",
          ),
        } as never),
    // #2750 — the credit rules service only when a test names the switch.
    opts.creditRules === undefined
      ? undefined
      : ({ get: vi.fn(async () => DEFAULT_CREDIT_RULES) } as never),
    // #2750 item 5 — the waiver reader only when a test names a waiver.
    waivers as never,
  );
  return {
    svc,
    waivers,
    repo,
    txMethods,
    consents,
    workers,
    pii,
    events,
    referralBonusQueue,
    instituteGate,
  };
}

function emitted(events: { emit: { mock: { calls: unknown[][] } } }): string[] {
  return events.emit.mock.calls.map((c) => (c[0] as { event_name: string }).event_name);
}

describe("UnlockService — F-1 (no consent oracle for a zero-credit payer)", () => {
  it("returns a BYTE-IDENTICAL neutral body for a consented-uncapped vs a non-consented worker", async () => {
    // Consented + uncapped worker, but zero credits.
    const a = setup({ balance: 0, consentPurposes: ["employer_sharing"] });
    const outConsented = await a.svc.requestUnlock(
      { payerId: PAYER, workerId: WORKER, jobId: null },
      CTX,
    );

    // Non-consented worker, zero credits.
    const b = setup({ balance: 0, consentPurposes: null });
    const outNoConsent = await b.svc.requestUnlock(
      { payerId: PAYER, workerId: WORKER, jobId: null },
      CTX,
    );

    expect(outConsented).toEqual({ status: "unavailable" });
    expect(outNoConsent).toEqual({ status: "unavailable" });
    // Byte-identical serialization (the no-oracle guarantee).
    expect(JSON.stringify(outConsented)).toBe(JSON.stringify(outNoConsent));

    // Worker state was NOT consulted on the zero-credit path (no consent/cap read).
    expect(a.consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(a.repo.withTransaction).not.toHaveBeenCalled();
    expect(b.consents.findLatestByWorker).not.toHaveBeenCalled();
    // No debit, no grant.
    expect(a.txMethods.tryDebit).not.toHaveBeenCalled();
  });
});

describe("UnlockService — F-3 (every deny branch returns the identical neutral body)", () => {
  it("no_consent, capped, unknown_worker, already-owned-by-another all return the same body", async () => {
    const bodies: string[] = [];

    // no_consent (worker exists, has credits, but no employer_sharing consent)
    const noConsent = setup({ balance: 5, consentPurposes: ["profiling"] });
    bodies.push(
      JSON.stringify(
        await noConsent.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX),
      ),
    );

    // capped (consented but over daily reveals cap)
    const capped = setup({ balance: 5, consentPurposes: ["employer_sharing"], reveals: 5 });
    bodies.push(
      JSON.stringify(
        await capped.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX),
      ),
    );

    // unknown_worker (no worker row, no consent)
    const unknown = setup({ balance: 5, consentPurposes: null, workerExists: false });
    bodies.push(
      JSON.stringify(
        await unknown.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX),
      ),
    );

    // already-owned-by-another: a live grant exists for a DIFFERENT payer would, for THIS
    // payer, simply have no existing row → falls to consent/caps; modelled here as no row,
    // consent absent → neutral. (A second payer cannot tell the worker is unlockable.)
    const ownedByOther = setup({ balance: 5, consentPurposes: null });
    bodies.push(
      JSON.stringify(
        await ownedByOther.svc.requestUnlock(
          { payerId: PAYER, workerId: WORKER, jobId: null },
          CTX,
        ),
      ),
    );

    // All four bodies identical.
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toBe(JSON.stringify({ status: "unavailable" }));
  });

  it("reveal returns the neutral body (not a 404) for an unknown/expired/revoked unlock", async () => {
    const unknown = setup({ existingUnlock: undefined });
    expect(await unknown.svc.reveal("33333333-3333-3333-3333-333333333333", CTX)).toEqual({
      status: "unavailable",
    });

    const expired = setup({
      existingUnlock: {
        id: "unlock-1",
        payerId: PAYER,
        workerId: WORKER,
        status: "granted",
        routingTokenRef: "44444444-4444-4444-4444-444444444444",
        revealCount: 0,
        expiresAt: new Date(Date.now() - 1000), // expired
      },
    });
    expect(await expired.svc.reveal("unlock-1", CTX)).toEqual({ status: "unavailable" });
  });
});

describe("UnlockService — consent gate", () => {
  it("a worker with profiling but NOT employer_sharing is denied (neutral) + emits internal unlock.denied", async () => {
    const { svc, events, txMethods } = setup({
      consentPurposes: ["profiling", "resume_generation"],
    });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toEqual({ status: "unavailable" });
    expect(emitted(events)).toContain("unlock.denied");
    const deny = events.emit.mock.calls.find(
      (c) => (c[0] as { event_name: string }).event_name === "unlock.denied",
    );
    expect((deny![0] as { payload: { reason: string } }).payload.reason).toBe("no_consent");
    // No debit, no reveal.
    expect(txMethods.tryDebit).not.toHaveBeenCalled();
    expect(txMethods.createRouting).not.toHaveBeenCalled();
  });

  it("a revoked employer_sharing consent fails closed (neutral)", async () => {
    const { svc } = setup({ consentPurposes: ["employer_sharing"], consentRevoked: true });
    expect(await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX)).toEqual(
      {
        status: "unavailable",
      },
    );
  });

  it("an UNKNOWN worker returns neutral WITHOUT an FK-constrained insert (F-A no-oracle)", async () => {
    // Regression for the F-A finding: the old code called recordDeny for a non-existent
    // worker, which violates the unlocks.worker_id FK → 500 → a worker-enumeration oracle
    // distinguishable from the 200 neutral body. recordDeny must NOT be called; the audit
    // event is emitted row-less (unlock_id null, subject = worker).
    const { svc, events, txMethods } = setup({
      balance: 5,
      consentPurposes: null,
      workerExists: false,
    });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toEqual({ status: "unavailable" });
    expect(
      txMethods.recordDeny,
      "no unlocks row for an unknown worker (FK would 500)",
    ).not.toHaveBeenCalled();
    const deny = events.emit.mock.calls.find(
      (c) => (c[0] as { event_name: string }).event_name === "unlock.denied",
    );
    expect(deny, "unlock.denied must still be emitted for the audit spine").toBeDefined();
    const ev = deny![0] as {
      payload: { reason: string; unlock_id: string | null };
      subject: { subject_type: string };
    };
    expect(ev.payload.reason).toBe("unknown_worker");
    expect(ev.payload.unlock_id).toBeNull();
    expect(ev.subject.subject_type).toBe("worker");
  });
});

describe("UnlockService — #2752 institute rule for a linked student", () => {
  it("refuses a closed verdict with the neutral body even when he holds employer_sharing", async () => {
    const { svc, events, txMethods, instituteGate } = setup({
      consentPurposes: ["employer_sharing"],
      institute: "closed",
    });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toEqual({ status: "unavailable" });
    // Asked about THIS company (the tenant key: the caller itself in mode off).
    expect(instituteGate.decide).toHaveBeenCalledWith(WORKER, { tenant: PAYER }, CTX);
    expect(txMethods.tryDebit).not.toHaveBeenCalled();
    const deny = events.emit.mock.calls.find(
      (c) => (c[0] as { event_name: string }).event_name === "unlock.denied",
    );
    expect((deny![0] as { payload: { reason: string } }).payload.reason).toBe("no_consent");
  });

  it("grants on an open verdict without his BadaBhai consent, which the rule replaces", async () => {
    const { svc, txMethods, consents } = setup({ consentPurposes: null, institute: "open" });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toMatchObject({ status: "granted" });
    expect(txMethods.tryDebit).toHaveBeenCalledTimes(1);
    expect(consents.findLatestByWorker).not.toHaveBeenCalled();
  });

  it("leaves a worker who is not linked to his own consent, unchanged", async () => {
    const { svc, consents } = setup({ consentPurposes: null, institute: "not_linked" });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toEqual({ status: "unavailable" });
    expect(consents.findLatestByWorker).toHaveBeenCalled();
  });

  it("refuses a reveal on a closed verdict, asked about the company that holds the unlock, before any decrypt", async () => {
    const { svc, pii, instituteGate } = setup({
      consentPurposes: ["employer_sharing"],
      institute: "closed",
      existingUnlock: {
        id: "unlock-1",
        payerId: PAYER,
        workerId: WORKER,
        status: "granted",
        routingTokenRef: "44444444-4444-4444-4444-444444444444",
        revealCount: 0,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(await svc.reveal("unlock-1", CTX)).toEqual({ status: "unavailable" });
    expect(instituteGate.decide).toHaveBeenCalledWith(WORKER, { unlockId: "unlock-1" }, CTX);
    expect(pii.decrypt).not.toHaveBeenCalled();
  });
});

describe("UnlockService — caps (F-2: payment NOT attempted when capped)", () => {
  it("daily reveals cap → cap_exceeded emitted, NO debit, neutral body", async () => {
    const { svc, events, txMethods } = setup({ consentPurposes: ["employer_sharing"], reveals: 5 });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toEqual({ status: "unavailable" });
    expect(emitted(events)).toContain("unlock.cap_exceeded");
    expect(txMethods.tryDebit).not.toHaveBeenCalled(); // caps precede payment ([2] before [3])
  });
});

describe("UnlockService — happy path (apply→grant) emits the right PII-free events", () => {
  it("emits requested → payment.authorized → payment.captured → granted, debits once, grants once", async () => {
    const { svc, events, txMethods } = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toMatchObject({ ok: true, unlock_id: "unlock-1", status: "granted" });
    expect((out as { expires_at: string }).expires_at).toMatch(/Z$/);

    const names = emitted(events);
    expect(names).toEqual([
      "unlock.requested",
      "payment.authorized",
      "payment.captured",
      "unlock.granted",
      // E0 C-1 — the worker is told he was unlocked, AFTER the grant is durable.
      "profile.viewed_v2",
    ]);
    expect(txMethods.tryDebit).toHaveBeenCalledTimes(1);
    expect(txMethods.upsertGrant).toHaveBeenCalledTimes(1);
    expect(txMethods.appendLedger).toHaveBeenCalledTimes(1);
    // #2749 — the debit line names the lot the credit came from (one credit, one lot, one line).
    expect(txMethods.appendLedger).toHaveBeenCalledWith(expect.anything(), {
      payerId: PAYER,
      delta: -1,
      reason: "unlock_debit",
      unlockId: "unlock-1",
      lotId: "lot-1",
    });

    // Every payment.* event carries real_call:false (mock honesty, F-6).
    for (const c of events.emit.mock.calls) {
      const e = c[0] as { event_name: string; payload: Record<string, unknown> };
      if (e.event_name.startsWith("payment.")) expect(e.payload.real_call).toBe(false);
    }
  });

  // ---- E0 C-1 (owner ruling 2026-09-21, route ii-v2) ----

  it("Middle Way P5 — the grant reads the rung for the price tier and still debits one credit", async () => {
    // HOOK ONLY: the tier flows to the log line, the debit stays exactly one credit
    // (₹40 flat live). A setter rung prices Higher; the money path is unchanged.
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    try {
      const { svc, txMethods } = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
      txMethods.findTradeLevels.mockResolvedValue([
        { skillId: "mskill_cnc_turner", tradeLevel: "setter" },
      ]);
      const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
      expect(out).toMatchObject({ ok: true, status: "granted" });
      expect(txMethods.tryDebit).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("tier=higher"));
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    // A4 item 8: the same `technician` key, priced by each trade's own sheet.
    // CEO pack v2 sheet T38 (#3000) prices Higher from senior_technician; the live
    // v1 override is removed, so technician is Lower like the other sheets.
    ["mskill_plc_automation_tech", "technician", "lower"],
    ["mskill_plc_automation_tech", "senior_technician", "higher"],
    ["mskill_industrial_electrician", "technician", "lower"],
  ])(
    "A4 item 8 — %s %s prices %s on its own sheet, and the debit is still one credit",
    async (skillId, tradeLevel, tier) => {
      const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
      try {
        const { svc, txMethods } = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
        txMethods.findTradeLevels.mockResolvedValue([{ skillId, tradeLevel }]);
        const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
        expect(out).toMatchObject({ ok: true, status: "granted" });
        expect(txMethods.tryDebit).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(expect.stringContaining(`tier=${tier}`));
      } finally {
        log.mockRestore();
      }
    },
  );

  it("Middle Way P5 — no stated rung prices Lower, and the debit is still one credit", async () => {
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    try {
      // Default mock: findTradeLevels resolves [] — the worker stated no rung.
      const { svc, txMethods } = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
      const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
      expect(out).toMatchObject({ ok: true, status: "granted" });
      expect(txMethods.tryDebit).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("tier=lower"));
    } finally {
      log.mockRestore();
    }
  });

  it("tells the worker he was unlocked — profile.viewed_v2, opaque ids, job_id OMITTED with no posting", async () => {
    const { svc, events } = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
    await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);

    const viewed = events.emit.mock.calls.find(
      (c) => (c[0] as { event_name: string }).event_name === "profile.viewed_v2",
    );
    expect(
      viewed,
      "the unlock path must EMIT profile.viewed_v2, not merely register it",
    ).toBeDefined();
    const evt = viewed![0] as {
      payload: Record<string, unknown>;
      actor: Record<string, unknown>;
      subject: Record<string, unknown>;
      idempotencyKey: string;
    };
    // An absent key, not null — the payload's job_id is optional by design.
    expect(evt.payload).toEqual({ worker_id: WORKER, viewer_payer_id: PAYER });
    expect(evt.actor).toEqual({ actor_type: "payer", actor_id: PAYER });
    expect(evt.subject).toEqual({ subject_type: "worker", subject_id: WORKER });
    expect(evt.idempotencyKey).toBe("profile.viewed_v2:unlock-1");
    // The counterparty id is `viewer_payer_id` — a payload key literally named `payer_id`
    // would fail the Alerts feed's own payload-shape ban at test time.
    expect(Object.keys(evt.payload)).not.toContain("payer_id");
    expect(JSON.stringify(evt)).not.toContain(SENTINEL_PHONE);
  });

  it("carries job_id when the unlock's context is a jobs row (search-found unlocks omit it)", async () => {
    const JOB = "55555555-5555-4555-8555-555555555555";
    const { svc, events } = setup({
      balance: 5,
      consentPurposes: ["employer_sharing"],
      jobRowExists: true,
    });
    await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: JOB }, CTX);
    const viewed = events.emit.mock.calls.find(
      (c) => (c[0] as { event_name: string }).event_name === "profile.viewed_v2",
    );
    expect((viewed![0] as { payload: Record<string, unknown> }).payload).toEqual({
      worker_id: WORKER,
      viewer_payer_id: PAYER,
      job_id: JOB,
    });
  });

  it("an already-live grant for THIS payer returns the SAME grant with no second debit (idempotent, F-6)", async () => {
    const { svc, txMethods, events } = setup({
      balance: 5,
      consentPurposes: ["employer_sharing"],
      existingUnlock: {
        id: "unlock-1",
        payerId: PAYER,
        workerId: WORKER,
        status: "granted",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toMatchObject({ ok: true, unlock_id: "unlock-1", status: "granted" });
    expect(txMethods.tryDebit).not.toHaveBeenCalled(); // no second debit
    expect(txMethods.upsertGrant).not.toHaveBeenCalled();
    // Only the entry unlock.requested event (no second grant/payment events).
    expect(emitted(events)).toEqual(["unlock.requested"]);
  });

  // ---- §X.6: a granted unlock is LEG 2 of the ₹20 activation-bonus rule ----

  it("enqueues a referral-bonus evaluation on a NEW grant (worker id + trigger, no PII)", async () => {
    const { svc, referralBonusQueue } = setup({
      balance: 5,
      consentPurposes: ["employer_sharing"],
    });
    await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(referralBonusQueue.add).toHaveBeenCalledWith("evaluate", {
      invitedWorkerId: WORKER,
      trigger: "unlock_granted",
    });
    // The payer is NOT in the payload — the inviter is resolved server-side from `invites`,
    // so no caller can nominate who gets paid.
    expect(JSON.stringify(referralBonusQueue.add.mock.calls)).not.toContain(PAYER);
  });

  it("does NOT enqueue when no grant happens (insufficient credits)", async () => {
    const { svc, referralBonusQueue } = setup({ balance: 0 });
    await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(referralBonusQueue.add).not.toHaveBeenCalled();
  });

  it("a bonus-enqueue failure does NOT break the unlock (post-commit, log-and-continue)", async () => {
    const { svc, referralBonusQueue } = setup({
      balance: 5,
      consentPurposes: ["employer_sharing"],
    });
    referralBonusQueue.add.mockRejectedValueOnce(new Error("redis down"));
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    // The grant is already committed; flushEvents swallows a failed deferred thunk.
    expect(out).toMatchObject({ ok: true, status: "granted" });
  });
});

describe("UnlockService — #1903 job context is normalised before the lock (FK to jobs)", () => {
  // `unlocks.job_id` references `jobs.id`. payer-web sends a company POSTING id as the job
  // context; storing it violated the FK (500, debit rolled back). Owner ruling O9: store
  // null for any id that is not a `jobs` row — on the row AND on every emitter.
  const POSTING = "66666666-6666-4666-8666-666666666666"; // a job_postings id: no jobs row
  const JOB = "77777777-7777-4777-8777-777777777777"; // a legacy jobs row
  const withJob = (jobId: string | null) => ({ payerId: PAYER, workerId: WORKER, jobId });

  function payloadOf(t: ReturnType<typeof setup>, name: string): Record<string, unknown> {
    const call = t.events.emit.mock.calls.find(
      (c) => (c[0] as { event_name: string }).event_name === name,
    );
    expect(call, `${name} must be emitted`).toBeDefined();
    return (call![0] as { payload: Record<string, unknown> }).payload;
  }

  it("a posting id GRANTS — debit + grant commit, job context null on the row and every event", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"], jobRowExists: false });
    const out = await t.svc.requestUnlock(withJob(POSTING), CTX);

    expect(out).toMatchObject({ ok: true, unlock_id: "unlock-1", status: "granted" });
    expect(t.repo.legacyJobExists).toHaveBeenCalledTimes(1);
    expect(t.repo.legacyJobExists).toHaveBeenCalledWith(POSTING);
    expect(t.txMethods.tryDebit).toHaveBeenCalledTimes(1);
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: null }),
    );
    expect(payloadOf(t, "unlock.requested").job_id).toBeNull();
    expect(payloadOf(t, "unlock.granted").job_id).toBeNull();
    // v2 OMITS the key, never null — the payload's job_id is optional by design.
    expect(payloadOf(t, "profile.viewed_v2")).toEqual({
      worker_id: WORKER,
      viewer_payer_id: PAYER,
    });
    // The posting id reaches no write and no event.
    expect(JSON.stringify(t.txMethods.upsertGrant.mock.calls)).not.toContain(POSTING);
    expect(JSON.stringify(t.events.emit.mock.calls)).not.toContain(POSTING);
  });

  it("a jobs id is KEPT on the row and every event (profile.viewed_v2 carries it)", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"], jobRowExists: true });
    await t.svc.requestUnlock(withJob(JOB), CTX);

    expect(t.repo.legacyJobExists).toHaveBeenCalledWith(JOB);
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: JOB }),
    );
    expect(payloadOf(t, "unlock.requested").job_id).toBe(JOB);
    expect(payloadOf(t, "unlock.granted").job_id).toBe(JOB);
    expect(payloadOf(t, "profile.viewed_v2")).toEqual({
      worker_id: WORKER,
      viewer_payer_id: PAYER,
      job_id: JOB,
    });
  });

  it("null stays null and is never looked up", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
    await t.svc.requestUnlock(withJob(null), CTX);

    expect(t.repo.legacyJobExists).not.toHaveBeenCalled();
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: null }),
    );
    expect(payloadOf(t, "unlock.requested").job_id).toBeNull();
    expect(payloadOf(t, "unlock.granted").job_id).toBeNull();
    expect(payloadOf(t, "profile.viewed_v2")).not.toHaveProperty("job_id");
  });

  it("resolves the context BEFORE the entry audit and BEFORE the advisory-locked tx", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"], jobRowExists: false });
    await t.svc.requestUnlock(withJob(POSTING), CTX);

    const lookup = t.repo.legacyJobExists.mock.invocationCallOrder[0]!;
    expect(lookup).toBeLessThan(t.events.emit.mock.invocationCallOrder[0]!);
    expect(lookup).toBeLessThan(t.repo.withTransaction.mock.invocationCallOrder[0]!);
    expect(lookup).toBeLessThan(t.txMethods.lockWorker.mock.invocationCallOrder[0]!);
  });

  const NO_CONSENT: SetupOpts = { consentPurposes: ["profiling"] };
  const CAPPED: SetupOpts = { consentPurposes: ["employer_sharing"], reveals: 5 };
  const UNKNOWN: SetupOpts = { consentPurposes: null, workerExists: false };
  const denyCases: { reason: string; opts: SetupOpts; writesRow: boolean }[] = [
    { reason: "no_consent", opts: NO_CONSENT, writesRow: true },
    { reason: "capped", opts: CAPPED, writesRow: true },
    { reason: "unknown_worker", opts: UNKNOWN, writesRow: false },
  ];

  it.each(denyCases)(
    "$reason deny: a posting id is stored and evented as null",
    async ({ reason, opts, writesRow }) => {
      const t = setup({ balance: 5, ...opts, jobRowExists: false });
      const out = await t.svc.requestUnlock(withJob(POSTING), CTX);

      expect(out).toEqual(neutralUnavailable());
      if (writesRow) {
        expect(t.txMethods.recordDeny).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ jobId: null, denyReason: reason }),
        );
      } else {
        // F-A: no row for an unknown worker — the row-less audit event still normalises.
        expect(t.txMethods.recordDeny).not.toHaveBeenCalled();
      }
      expect(payloadOf(t, "unlock.requested").job_id).toBeNull();
      expect(payloadOf(t, "unlock.denied")).toMatchObject({ job_id: null, reason });
      expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
      expect(JSON.stringify(t.events.emit.mock.calls)).not.toContain(POSTING);
    },
  );

  it("a deny keeps a jobs id on the row and on unlock.denied", async () => {
    const t = setup({ balance: 5, consentPurposes: ["profiling"], jobRowExists: true });
    await t.svc.requestUnlock(withJob(JOB), CTX);

    expect(t.txMethods.recordDeny).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: JOB, denyReason: "no_consent" }),
    );
    expect(payloadOf(t, "unlock.denied")).toMatchObject({ job_id: JOB, reason: "no_consent" });
  });

  it("a failed jobs lookup fails the request before any emit, lock or debit (fail closed)", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
    t.repo.legacyJobExists.mockRejectedValueOnce(new Error("db down"));

    await expect(t.svc.requestUnlock(withJob(POSTING), CTX)).rejects.toThrow("db down");
    expect(t.events.emit).not.toHaveBeenCalled();
    expect(t.repo.withTransaction).not.toHaveBeenCalled();
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
  });
});

describe("UnlockService — #1899 payer-session job reference must be null or the payer's own", () => {
  // POST /payer/unlocks passes "payer_owned". Agents own agency `jobs` rows (and may still own a
  // pre-#1969 posting); employers own company postings. Ownership is the SESSION payer's id —
  // the role never widens or narrows it (the unlock route carries no @PayerRoles).
  const AGENT = "a9e00000-0000-4000-8000-000000000001";
  const EMPLOYER = "e3900000-0000-4000-8000-000000000002";
  const AGENT_JOB = "a9e00000-0000-4000-8000-0000000000a1"; // jobs row, payer_id = AGENT
  const AGENT_OLD_POSTING = "a9e00000-0000-4000-8000-0000000000a2"; // pre-#1969 posting
  const EMPLOYER_POSTING = "e3900000-0000-4000-8000-0000000000e1"; // job_postings, EMPLOYER
  const UNKNOWN = "deadbeef-0000-4000-8000-000000000000";
  const ownedRefs = {
    [AGENT_JOB]: { payerId: AGENT, kind: "job" as const },
    [AGENT_OLD_POSTING]: { payerId: AGENT, kind: "posting" as const },
    [EMPLOYER_POSTING]: { payerId: EMPLOYER, kind: "posting" as const },
  };
  const consented: SetupOpts = { balance: 5, consentPurposes: ["employer_sharing"], ownedRefs };

  async function unlockAs(payerId: string, jobId: string | null, opts: SetupOpts = consented) {
    const t = setup(opts);
    const out = await t.svc.requestUnlock({ payerId, workerId: WORKER, jobId }, CTX, "payer_owned");
    return { t, out };
  }

  function expectNothingHappened(t: ReturnType<typeof setup>) {
    expect(t.events.emit).not.toHaveBeenCalled(); // not even unlock.requested
    expect(t.repo.getSpendableBalance).not.toHaveBeenCalled();
    expect(t.consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(t.repo.withTransaction).not.toHaveBeenCalled();
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(t.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(t.txMethods.recordDeny).not.toHaveBeenCalled();
  }

  // `stored` is `job_id`; `posting` is #2033's `job_posting_id` — at most one is set.
  const allowed: {
    who: string;
    payer: string;
    ref: string | null;
    stored: string | null;
    posting: string | null;
  }[] = [
    {
      who: "agent · own jobs row (kept)",
      payer: AGENT,
      ref: AGENT_JOB,
      stored: AGENT_JOB,
      posting: null,
    },
    {
      who: "agent · own pre-#1969 posting (job_id null, posting kept)",
      payer: AGENT,
      ref: AGENT_OLD_POSTING,
      stored: null,
      posting: AGENT_OLD_POSTING,
    },
    { who: "agent · null", payer: AGENT, ref: null, stored: null, posting: null },
    {
      who: "employer · own posting (job_id null, posting kept)",
      payer: EMPLOYER,
      ref: EMPLOYER_POSTING,
      stored: null,
      posting: EMPLOYER_POSTING,
    },
    { who: "employer · null", payer: EMPLOYER, ref: null, stored: null, posting: null },
  ];

  it.each(allowed)("$who → grants", async ({ payer, ref, stored, posting }) => {
    const { t, out } = await unlockAs(payer, ref);
    expect(out).toMatchObject({ ok: true, status: "granted" });
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ payerId: payer, jobId: stored, jobPostingId: posting }),
    );
    // #2033: the posting id is ROW-ONLY — no event carries it, and job_id on the spine stays
    // the `jobs` context (event schemas are never mutated).
    const payloads = JSON.stringify(t.events.emit.mock.calls.map((c) => c[0]));
    if (posting !== null) expect(payloads).not.toContain(posting);
    for (const call of t.events.emit.mock.calls) {
      const payload = (call[0] as { payload: Record<string, unknown> }).payload;
      expect(payload).not.toHaveProperty("job_posting_id");
      if ("job_id" in payload) expect(payload.job_id).toBe(stored);
    }
    if (ref === null) expect(t.repo.findOwnedJobRef).not.toHaveBeenCalled();
    else expect(t.repo.findOwnedJobRef).toHaveBeenCalledWith(ref, payer);
    // The ownership read replaces the #1903 existence read on this route.
    expect(t.repo.legacyJobExists).not.toHaveBeenCalled();
  });

  const refused: { who: string; payer: string; ref: string }[] = [
    { who: "agent · employer's posting (foreign)", payer: AGENT, ref: EMPLOYER_POSTING },
    { who: "agent · unknown id", payer: AGENT, ref: UNKNOWN },
    { who: "employer · agent's jobs row (foreign)", payer: EMPLOYER, ref: AGENT_JOB },
    { who: "employer · agent's posting (foreign)", payer: EMPLOYER, ref: AGENT_OLD_POSTING },
    { who: "employer · unknown id", payer: EMPLOYER, ref: UNKNOWN },
  ];

  it.each(refused)(
    "$who → the neutral body, and nothing is emitted, read or written",
    async ({ payer, ref }) => {
      const { t, out } = await unlockAs(payer, ref);
      expect(out).toEqual(neutralUnavailable());
      expect(t.repo.findOwnedJobRef).toHaveBeenCalledWith(ref, payer);
      expectNothingHappened(t);
    },
  );

  it("unknown vs foreign vs an existing deny (no consent) are byte-identical (no id oracle)", async () => {
    const foreign = (await unlockAs(EMPLOYER, AGENT_JOB)).out;
    const unknown = (await unlockAs(EMPLOYER, UNKNOWN)).out;
    const noConsent = (
      await unlockAs(EMPLOYER, EMPLOYER_POSTING, { ...consented, consentPurposes: ["profiling"] })
    ).out;
    expect(JSON.stringify(foreign)).toBe(JSON.stringify(unknown));
    expect(JSON.stringify(unknown)).toBe(JSON.stringify(noConsent));
  });

  it("a refusal is still latency-padded (the early return sits inside the try/finally)", async () => {
    const t = setup(consented);
    const pad = vi.spyOn(
      t.svc as unknown as { padToTarget: (s: number) => Promise<void> },
      "padToTarget",
    );
    await t.svc.requestUnlock(
      { payerId: AGENT, workerId: WORKER, jobId: UNKNOWN },
      CTX,
      "payer_owned",
    );
    expect(pad).toHaveBeenCalledOnce();
  });

  it("refuses even a zero-balance payer the same way (the reference is checked first)", async () => {
    const { t, out } = await unlockAs(AGENT, UNKNOWN, { ...consented, balance: 0 });
    expect(out).toEqual(neutralUnavailable());
    expectNothingHappened(t); // no payment.failed either — a refused write emits nothing new
  });

  it("an ownership read error fails closed before any emit, lock or debit", async () => {
    const t = setup(consented);
    t.repo.findOwnedJobRef.mockRejectedValueOnce(new Error("db down"));
    await expect(
      t.svc.requestUnlock(
        { payerId: AGENT, workerId: WORKER, jobId: AGENT_JOB },
        CTX,
        "payer_owned",
      ),
    ).rejects.toThrow("db down");
    expectNothingHappened(t);
  });

  it("#2033 — a deny on an owned posting records the posting context on the deny row", async () => {
    const { t, out } = await unlockAs(EMPLOYER, EMPLOYER_POSTING, {
      ...consented,
      consentPurposes: ["profiling"], // worker exists, no employer_sharing → no_consent deny
    });
    expect(out).toEqual(neutralUnavailable());
    expect(t.txMethods.recordDeny).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobId: null,
        jobPostingId: EMPLOYER_POSTING,
        denyReason: "no_consent",
      }),
    );
  });

  it("the ops default ('normalise') is unchanged: no ownership read, an unknown id stores null", async () => {
    const t = setup({ ...consented, jobRowExists: false });
    const out = await t.svc.requestUnlock(
      { payerId: AGENT, workerId: WORKER, jobId: UNKNOWN },
      CTX,
    );
    expect(out).toMatchObject({ ok: true, status: "granted" });
    expect(t.repo.findOwnedJobRef).not.toHaveBeenCalled();
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: null, jobPostingId: null }),
    );
  });
});

describe("UnlockService.listOwnForPayer — #2033 payer-visible states only, expiry derived", () => {
  const NOW = new Date("2026-10-06T12:00:00.000Z");
  const PAST = new Date("2026-10-06T11:59:59.999Z");
  const FUTURE = new Date("2026-10-20T12:00:00.000Z");
  const row = (id: string, status: string, expiresAt: Date | null) => ({
    unlock_id: id,
    payer_id: PAYER,
    worker_id: WORKER,
    job_id: null,
    job_posting_id: null,
    status,
    reveal_count: 0,
    granted_at: null,
    expires_at: expiresAt,
    created_at: NOW,
  });

  it("asks the repository for ONLY the stored payer-visible statuses (filtered in SQL)", async () => {
    const t = setup();
    await t.svc.listOwnForPayer(PAYER, NOW);
    expect(t.repo.listByPayerWithStatus).toHaveBeenCalledWith(PAYER, [
      "granted",
      "revealed",
      "expired",
    ]);
    expect(t.repo.listByPayer).not.toHaveBeenCalled();
  });

  it("derives expired from expires_at, keeps live states, and drops anything internal", async () => {
    const t = setup();
    t.repo.listByPayerWithStatus.mockResolvedValueOnce([
      row("live-granted", "granted", FUTURE),
      row("lapsed-granted", "granted", PAST),
      row("boundary-granted", "granted", NOW), // expires_at == now is NOT live (grant uses `>`)
      row("live-revealed", "revealed", FUTURE),
      row("lapsed-revealed", "revealed", PAST),
      row("stored-expired", "expired", FUTURE),
      // Defence in depth: even if the SQL filter regressed, these never leave the service.
      row("denied", "denied", null),
      row("requested", "requested", null),
    ]);
    const { unlocks } = await t.svc.listOwnForPayer(PAYER, NOW);
    expect(unlocks.map((u) => [u.unlock_id, u.status])).toEqual([
      ["live-granted", "granted"],
      ["lapsed-granted", "expired"],
      ["boundary-granted", "expired"],
      ["live-revealed", "revealed"],
      ["lapsed-revealed", "expired"],
      ["stored-expired", "expired"],
    ]);
    for (const u of unlocks)
      expect(["granted", "revealed", "expired", "revoked"]).toContain(u.status);
  });

  it("passes the posting context through untouched", async () => {
    const t = setup();
    const posting = "e3900000-0000-4000-8000-0000000000e1";
    t.repo.listByPayerWithStatus.mockResolvedValueOnce([
      { ...row("u", "granted", FUTURE), job_posting_id: posting },
    ]);
    const { unlocks } = await t.svc.listOwnForPayer(PAYER, NOW);
    expect(unlocks[0]).toMatchObject({ job_id: null, job_posting_id: posting });
  });

  it("the ops list (listByPayer) is unchanged — no status filter, no derivation", async () => {
    const t = setup();
    await t.svc.listByPayer(PAYER);
    expect(t.repo.listByPayer).toHaveBeenCalledWith(PAYER);
    expect(t.repo.listByPayerWithStatus).not.toHaveBeenCalled();
  });
});

describe("UnlockService — F-6 (insufficient credits → neutral, payment.failed, no grant)", () => {
  it("a zero-balance payer never grants and emits payment.failed (insufficient_credits)", async () => {
    const { svc, events, txMethods } = setup({ balance: 0 });
    const out = await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toEqual({ status: "unavailable" });
    const names = emitted(events);
    expect(names).toContain("payment.failed");
    expect(names).not.toContain("unlock.granted");
    expect(txMethods.upsertGrant).not.toHaveBeenCalled();
    const failed = events.emit.mock.calls.find(
      (c) => (c[0] as { event_name: string }).event_name === "payment.failed",
    );
    expect((failed![0] as { payload: { real_call: boolean } }).payload.real_call).toBe(false);
  });
});

describe("UnlockService — reveal (F-5: sentinel phone never leaks)", () => {
  function grantedUnlock() {
    return {
      id: "unlock-1",
      payerId: PAYER,
      workerId: WORKER,
      status: "granted",
      routingTokenRef: "44444444-4444-4444-4444-444444444444",
      revealCount: 0,
      expiresAt: new Date(Date.now() + 60_000),
    };
  }

  it("a happy reveal returns an opaque relay handle (NOT the phone) and emits contact.revealed (channel KIND only)", async () => {
    const { svc, events, pii } = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: grantedUnlock(),
    });
    const out = await svc.reveal("unlock-1", CTX);
    expect(out).toMatchObject({ channel: "in_app_relay" });
    const handle = (out as { relay_handle: string }).relay_handle;
    expect(handle).toMatch(/^relay_/);
    // The decrypt happened (the only site) but the phone is NOWHERE in the response.
    expect(pii.decrypt).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(out)).not.toContain(SENTINEL_PHONE);

    // contact.revealed carries channel KIND + counts only — never the number/handle.
    const revealed = events.emit.mock.calls.find(
      (c) => (c[0] as { event_name: string }).event_name === "contact.revealed",
    );
    const payload = (revealed![0] as { payload: Record<string, unknown> }).payload;
    expect(Object.keys(payload).sort()).toEqual(
      ["channel", "payer_id", "reveal_count", "unlock_id", "worker_id"].sort(),
    );
    expect(JSON.stringify(payload)).not.toContain(SENTINEL_PHONE);
    expect(JSON.stringify(payload)).not.toContain(handle); // the handle is not evented either
  });

  // ---- P-021 (owner ruling 2026-09-21): the second reveal is idempotent, not a 500 ----

  it("a SECOND reveal re-serves the SAME handle, writes NO second routing row, and never re-decrypts the phone", async () => {
    const u = grantedUnlock();
    const stored = {
      id: "routing-1",
      unlockId: "unlock-1",
      routingToken: u.routingTokenRef,
      channel: "in_app_relay",
      relayHandle: "relay_unlock-1_stored-handle",
      expiresAt: u.expiresAt,
    };
    const t = setup({ consentPurposes: ["employer_sharing"], existingUnlock: u });
    // First reveal: no routing row yet → wires + inserts. Second: reads the stored row.
    t.txMethods.findRoutingByUnlock.mockResolvedValueOnce(undefined).mockResolvedValue(stored);
    t.txMethods.createRouting.mockResolvedValueOnce(stored);

    const first = await t.svc.reveal("unlock-1", CTX);
    const second = await t.svc.reveal("unlock-1", CTX);

    expect(first).toMatchObject({ relay_handle: stored.relayHandle, channel: "in_app_relay" });
    expect(second).toMatchObject({ relay_handle: stored.relayHandle, channel: "in_app_relay" });
    // ONE routing row for the unlock, and the phone read exactly once — the whole point.
    expect(t.txMethods.createRouting).toHaveBeenCalledTimes(1);
    expect(t.pii.decrypt).toHaveBeenCalledTimes(1);
    // Both reveals still count against the cap and are audited.
    expect(t.txMethods.incrementReveal).toHaveBeenCalledTimes(2);
    expect(emitted(t.events).filter((n) => n === "contact.revealed")).toHaveLength(2);
    expect(JSON.stringify([first, second])).not.toContain(SENTINEL_PHONE);
  });

  it("the routing token is NEVER in the response or the contact.revealed event (F-4)", async () => {
    const u = grantedUnlock();
    const { svc, events } = setup({ consentPurposes: ["employer_sharing"], existingUnlock: u });
    const out = await svc.reveal("unlock-1", CTX);
    const serializedEvents = JSON.stringify(events.emit.mock.calls.map((c) => c[0]));
    expect(JSON.stringify(out)).not.toContain(u.routingTokenRef);
    expect(serializedEvents).not.toContain(u.routingTokenRef);
  });

  it("a provider/relay error carrying the phone never reaches the response or logs (fail closed → neutral)", async () => {
    const { svc, pii } = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: grantedUnlock(),
    });
    // Make decrypt throw WITH the sentinel phone in the message.
    pii.decrypt.mockImplementationOnce(() => {
      throw new Error(`provider failed for ${SENTINEL_PHONE}`);
    });
    const out = await svc.reveal("unlock-1", CTX);
    expect(out).toEqual({ status: "unavailable" }); // fail closed, neutral
    expect(JSON.stringify(out)).not.toContain(SENTINEL_PHONE);
  });

  it("reveal after revocation fails closed (neutral), no channel resolved", async () => {
    const { svc, txMethods } = setup({
      consentPurposes: ["employer_sharing"],
      consentRevoked: true,
      existingUnlock: grantedUnlock(),
    });
    expect(await svc.reveal("unlock-1", CTX)).toEqual({ status: "unavailable" });
    expect(txMethods.createRouting).not.toHaveBeenCalled();
  });

  it("reveal over the per-unlock attempt cap → cap_exceeded, neutral, no new routing", async () => {
    const { svc, events, txMethods } = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: { ...grantedUnlock(), revealCount: 3 }, // == UNLOCK_MAX_ATTEMPTS_PER_UNLOCK
    });
    expect(await svc.reveal("unlock-1", CTX)).toEqual({ status: "unavailable" });
    expect(emitted(events)).toContain("unlock.cap_exceeded");
    expect(txMethods.createRouting).not.toHaveBeenCalled();
  });

  // ---- ADR-0026 Phase 5: a hard-deleted worker SET-NULLs unlocks.worker_id ----

  it("reveal on a NULL worker_id (worker deleted, DSAR SET NULL) returns the neutral body, no crash, no oracle", async () => {
    // The paid-grant row survives the worker hard-delete with worker_id nulled. A reveal must
    // NOT relay to a gone worker — it returns the IDENTICAL neutral body, never an error/404,
    // and never passes null into the consent check or the worker lock.
    const { svc, txMethods, consents, pii } = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: { ...grantedUnlock(), workerId: null },
    });
    // The pre-lock projection reports a null worker_id (the SET-NULL result).
    txMethods.findByIdForUpdate.mockResolvedValue({ ...grantedUnlock(), workerId: null });
    (svc as unknown as { repo: { getProjection: ReturnType<typeof vi.fn> } }).repo.getProjection =
      vi.fn(async () => ({ worker_id: null, payer_id: PAYER }));

    const out = await svc.reveal("unlock-1", CTX);
    expect(out).toEqual({ status: "unavailable" }); // byte-identical neutral
    // The null worker_id is guarded BEFORE consent / lock / relay — none of these fire.
    expect(consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(txMethods.lockWorker).not.toHaveBeenCalled();
    expect(txMethods.createRouting).not.toHaveBeenCalled();
    expect(pii.decrypt).not.toHaveBeenCalled(); // the phone is never decrypted for a gone worker
  });

  it("the pre-lock projection guard catches a NULL worker_id before the tx even opens (no oracle)", async () => {
    // Even if the projection (the tx-external pre-lock read) reports a null worker_id, the
    // reveal short-circuits to neutral WITHOUT opening the transaction — the strongest
    // no-oracle posture for a DSAR-erased worker.
    const { svc, repo, txMethods } = setup({
      existingUnlock: { ...grantedUnlock(), workerId: null },
    });
    repo.getProjection.mockResolvedValue({ worker_id: null, payer_id: PAYER });
    const out = await svc.reveal("unlock-1", CTX);
    expect(out).toEqual({ status: "unavailable" });
    expect(repo.withTransaction).not.toHaveBeenCalled(); // never opened the tx
    expect(txMethods.findByIdForUpdate).not.toHaveBeenCalled();
  });
});

describe("UnlockService — no PII anywhere in emitted events", () => {
  it("a full grant + reveal flow never serializes the sentinel phone into any event", async () => {
    const { svc, events } = setup({
      balance: 5,
      consentPurposes: ["employer_sharing"],
    });
    await svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);

    const r = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: {
        id: "unlock-1",
        payerId: PAYER,
        workerId: WORKER,
        status: "granted",
        routingTokenRef: "44444444-4444-4444-4444-444444444444",
        revealCount: 0,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    await r.svc.reveal("unlock-1", CTX);

    const allEvents = JSON.stringify([
      ...events.emit.mock.calls.map((c) => c[0]),
      ...r.events.emit.mock.calls.map((c) => c[0]),
    ]);
    for (const k of ["phone", "phone_e164", "full_name", "relay_handle", SENTINEL_PHONE]) {
      expect(allEvents).not.toContain(k);
    }
  });
});

describe("UnlockService — reveal ownership (XB-A: payer-self path, ADR-0019)", () => {
  const OWNER = PAYER;
  const OTHER_PAYER = "99999999-9999-4999-8999-999999999999";

  function grantedOwnedByOwner() {
    return {
      id: "unlock-1",
      payerId: OWNER,
      workerId: WORKER,
      status: "granted",
      routingTokenRef: "44444444-4444-4444-4444-444444444444",
      revealCount: 0,
      expiresAt: new Date(Date.now() + 60_000),
    };
  }

  it("a payer revealing ANOTHER payer's unlock gets the IDENTICAL neutral body (no 403, no routing, no contact.revealed)", async () => {
    const r = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: grantedOwnedByOwner(),
    });
    // The projection (pre-lock read) reports the TRUE owner; the caller is someone else.
    r.repo.getProjection.mockResolvedValue({ worker_id: WORKER, payer_id: OWNER });
    const out = await r.svc.reveal("unlock-1", CTX, OTHER_PAYER);
    expect(out).toEqual({ status: "unavailable" }); // byte-identical neutral (no-oracle)
    expect(r.txMethods.createRouting).not.toHaveBeenCalled();
    expect(emitted(r.events)).not.toContain("contact.revealed");
  });

  it("the OWNER revealing their OWN unlock succeeds (expectedPayerId matches)", async () => {
    const r = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: grantedOwnedByOwner(),
    });
    r.repo.getProjection.mockResolvedValue({ worker_id: WORKER, payer_id: OWNER });
    const out = await r.svc.reveal("unlock-1", CTX, OWNER);
    expect(out).toMatchObject({ channel: "in_app_relay" });
    expect(emitted(r.events)).toContain("contact.revealed");
  });

  it("an unknown unlock returns neutral for a payer too (no existence oracle) and never reaches the tx", async () => {
    const r = setup({ existingUnlock: undefined });
    const out = await r.svc.reveal("33333333-3333-4333-8333-333333333333", CTX, OTHER_PAYER);
    expect(out).toEqual({ status: "unavailable" });
    expect(r.txMethods.createRouting).not.toHaveBeenCalled();
  });

  it("OPS reveal (no expectedPayerId) is UNAFFECTED by the ownership gate (backward-compat)", async () => {
    const r = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: grantedOwnedByOwner(),
    });
    r.repo.getProjection.mockResolvedValue({ worker_id: WORKER, payer_id: OWNER });
    const out = await r.svc.reveal("unlock-1", CTX); // ops path — no expectedPayerId
    expect(out).toMatchObject({ channel: "in_app_relay" });
    expect(emitted(r.events)).toContain("contact.revealed");
  });
});

// ---- R74 (owner ruling 2026-11-04): a SAMPLE candidate is never unlocked ----

describe("UnlockService — R74 sample candidates (seeded workers) are never unlocked", () => {
  const SAMPLE = workforceUuid("worker", 7);

  it("a consented sample worker → the neutral body; no tx, no debit, no deny row", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
    const out = await t.svc.requestUnlock({ payerId: PAYER, workerId: SAMPLE, jobId: null }, CTX);
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    expect(t.repo.withTransaction).not.toHaveBeenCalled();
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(t.txMethods.recordDeny).not.toHaveBeenCalled();
    expect(emitted(t.events)).toEqual(["unlock.requested"]);
  });

  it("the SAME setup with a real worker id is granted (the gate is the id, nothing else)", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"] });
    const out = await t.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(JSON.stringify(out)).not.toBe(JSON.stringify(neutralUnavailable()));
    expect(t.txMethods.tryDebit).toHaveBeenCalled();
  });

  it("runs AFTER the credit precondition: a zero-balance payer gets the usual no-credit path", async () => {
    const t = setup({ balance: 0, consentPurposes: ["employer_sharing"] });
    const out = await t.svc.requestUnlock({ payerId: PAYER, workerId: SAMPLE, jobId: null }, CTX);
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    expect(emitted(t.events)).toEqual(["unlock.requested", "payment.failed"]);
  });
});

// ---- ADR-0031 payer-surface freeze (ruling (b)): pending-deletion worker ----

describe("UnlockService — ADR-0031 pending-deletion freeze (byte-identical neutral, no oracle)", () => {
  function grantedUnlock() {
    return {
      id: "unlock-1",
      payerId: PAYER,
      workerId: WORKER,
      status: "granted",
      routingTokenRef: "44444444-4444-4444-4444-444444444444",
      revealCount: 0,
      expiresAt: new Date(Date.now() + 60_000),
    };
  }

  it("requestUnlock during grace → the BYTE-IDENTICAL neutral body; no tx, no debit, no deny row", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"], pendingDeletion: true });
    const out = await t.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    // Byte-equality with the canonical neutral constructor (the no-oracle guarantee).
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    // Denied PRE-lock: the tx never opens; nothing is debited, granted, or recorded.
    expect(t.repo.withTransaction).not.toHaveBeenCalled();
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(t.txMethods.recordDeny).not.toHaveBeenCalled();
    // Only the entry audit event — no denied/granted/payment events for the freeze.
    expect(emitted(t.events)).toEqual(["unlock.requested"]);
  });

  it("a pending-deletion deny is INDISTINGUISHABLE from a no-consent deny (no leaving-oracle)", async () => {
    const pending = setup({
      balance: 5,
      consentPurposes: ["employer_sharing"],
      pendingDeletion: true,
    });
    const noConsent = setup({ balance: 5, consentPurposes: ["profiling"] });
    const a = await pending.svc.requestUnlock(
      { payerId: PAYER, workerId: WORKER, jobId: null },
      CTX,
    );
    const b = await noConsent.svc.requestUnlock(
      { payerId: PAYER, workerId: WORKER, jobId: null },
      CTX,
    );
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("the in-tx RE-CHECK closes the schedule-vs-unlock race (deletion scheduled after the pre-lock read)", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"] }); // active at the pre-lock read
    t.txMethods.getWorkerDeletionMarker.mockResolvedValue({
      deletionScheduledAt: new Date(),
      status: "active",
    });
    const out = await t.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(t.txMethods.upsertGrant).not.toHaveBeenCalled();
  });

  it("reveal during grace → the IDENTICAL neutral body; no tx, no decrypt, no routing, no contact.revealed", async () => {
    const t = setup({
      consentPurposes: ["employer_sharing"],
      pendingDeletion: true,
      existingUnlock: grantedUnlock(),
    });
    const out = await t.svc.reveal("unlock-1", CTX);
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    expect(t.repo.withTransaction).not.toHaveBeenCalled(); // caught by the pre-lock guard
    expect(t.pii.decrypt).not.toHaveBeenCalled(); // a frozen worker's phone is NEVER resolved
    expect(t.txMethods.createRouting).not.toHaveBeenCalled();
    expect(emitted(t.events)).not.toContain("contact.revealed");
  });

  it("reveal TOCTOU: a deletion scheduled between the pre-lock read and the lock still freezes", async () => {
    const t = setup({ consentPurposes: ["employer_sharing"], existingUnlock: grantedUnlock() });
    // The pre-lock read sees an ACTIVE worker; the tx-scoped marker read sees the schedule.
    t.txMethods.getWorkerDeletionMarker.mockResolvedValue({
      deletionScheduledAt: new Date(),
      status: "active",
    });
    const out = await t.svc.reveal("unlock-1", CTX);
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    expect(t.pii.decrypt).not.toHaveBeenCalled();
    expect(t.txMethods.createRouting).not.toHaveBeenCalled();
    expect(emitted(t.events)).not.toContain("contact.revealed");
  });
});

// #2562 — suspension uses the SAME payer-surface freeze as pending deletion: invisible on
// every list, and refused at unlock/reveal with the byte-identical neutral body.
describe("#2562 - a suspended worker is frozen on every unlock surface", () => {
  function grantedUnlock() {
    return {
      id: "unlock-1",
      payerId: PAYER,
      workerId: WORKER,
      status: "granted",
      routingTokenRef: "44444444-4444-4444-4444-444444444444",
      revealCount: 0,
      expiresAt: new Date(Date.now() + 60_000),
    };
  }

  it("requestUnlock while suspended → byte-identical neutral; no tx, no debit, no deny row", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"], workerSuspended: true });
    const out = await t.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    expect(t.repo.withTransaction).not.toHaveBeenCalled();
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(t.txMethods.recordDeny).not.toHaveBeenCalled();
    expect(emitted(t.events)).toEqual(["unlock.requested"]);
  });

  it("requestUnlock TOCTOU: a suspension landing after the pre-lock read still freezes", async () => {
    const t = setup({ balance: 5, consentPurposes: ["employer_sharing"] }); // active pre-lock
    t.txMethods.getWorkerDeletionMarker.mockResolvedValue({
      deletionScheduledAt: null,
      status: "suspended",
    });
    const out = await t.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(t.txMethods.upsertGrant).not.toHaveBeenCalled();
  });

  it("reveal while suspended → neutral; no tx, no decrypt, no routing", async () => {
    const t = setup({
      consentPurposes: ["employer_sharing"],
      workerSuspended: true,
      existingUnlock: grantedUnlock(),
    });
    const out = await t.svc.reveal("unlock-1", CTX);
    expect(JSON.stringify(out)).toBe(JSON.stringify(neutralUnavailable()));
    expect(t.repo.withTransaction).not.toHaveBeenCalled();
    expect(t.pii.decrypt).not.toHaveBeenCalled();
    expect(t.txMethods.createRouting).not.toHaveBeenCalled();
    expect(emitted(t.events)).not.toContain("contact.revealed");
  });
});

/**
 * ADR-0036 §7 — `payer.credits_exhausted`, the metered-free-tier conversion signal.
 *
 * This is the event the telecaller/PQL follow-up funnel fires on, so the property that
 * matters is not "it happens" but "it happens EXACTLY ONCE, on the >0 → 0 edge". Both
 * failure modes are business-visible: a missed edge loses the conversion moment, and a
 * repeated one would call the same payer on every subsequent exhausted attempt.
 *
 * The edge is structural rather than re-read: the debit updates a row only when
 * `balance >= 1`, so a returned `balanceAfter === 0` means the balance was exactly 1
 * before it — which is why these tests drive it through `tryDebit`'s RETURN value
 * instead of stubbing a balance read.
 */
/**
 * #2749 — `payer.credits_expired` from the spend path, and the review's F-1/F-3 fix.
 *
 * The event is written ON the unlock transaction (`tx`), one per lot the spend expired, so it
 * commits or rolls back with the expiry. A spend that cannot happen writes nothing (the wallet
 * helper), and a wallet whose credits are all past due is refused at F-1 on its SPENDABLE
 * credits, before any worker state is read.
 */
describe("UnlockService — #2749 payer.credits_expired and the spendable F-1", () => {
  const grantFixture = { payerId: PAYER, workerId: WORKER, jobId: null };
  const lot = (lotId: string, credits: number) => ({
    lotId,
    credits,
    source: "pack" as const,
    expiresAt: new Date("2026-11-10T00:00:00.000Z"),
  });

  /** Track the commit: the fake transaction "commits" when its work resolves. */
  function withCommitTracking(t: ReturnType<typeof setup>) {
    const state = { committed: false, expiredEmittedInsideTx: 0 };
    t.repo.withTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => {
      const out = await work(t.txMethods);
      state.committed = true;
      return out;
    });
    t.events.emit.mockImplementation(async (e: Record<string, unknown>) => {
      if (e.event_name === "payer.credits_expired" && !state.committed) {
        state.expiredEmittedInsideTx += 1;
      }
      return e;
    });
    return state;
  }

  type Emitted = { event_name: string; payload: Record<string, unknown>; tx?: unknown };
  function expiredEvents(t: ReturnType<typeof setup>) {
    return t.events.emit.mock.calls
      .map((c) => c[0] as Emitted)
      .filter((e) => e.event_name === "payer.credits_expired");
  }

  it("emits ONE event per expired lot, ON the unlock transaction (before it commits)", async () => {
    const t = setup({ balance: 5 });
    const state = withCommitTracking(t);
    t.txMethods.tryDebit.mockResolvedValueOnce({
      ok: true,
      balanceAfter: 4,
      lotId: "lot-1",
      expiredLots: [lot("lot-a", 3), lot("lot-b", 1)],
    } as never);

    const out = await t.svc.requestUnlock(grantFixture, CTX);
    expect(out).toMatchObject({ ok: true, status: "granted" });

    const fired = expiredEvents(t);
    expect(fired).toHaveLength(2);
    // Inside the transaction, on its handle: the event shares the expiry's commit or rollback.
    expect(state.expiredEmittedInsideTx).toBe(2);
    for (const e of fired) expect(e.tx).toBe(t.txMethods);
    expect(fired[0]).toMatchObject({
      actor: { actor_type: "payer", actor_id: PAYER },
      subject: { subject_type: "payer", subject_id: PAYER },
      payload: {
        payer_id: PAYER,
        lot_id: "lot-a",
        credits: 3,
        source: "pack",
        expires_at: "2026-11-10T00:00:00.000Z",
        trigger: "spend",
      },
      idempotencyKey: "payer.credits_expired:lot-a",
      correlationId: CTX.correlationId,
    });
    expect(fired[1]!.payload).toMatchObject({ lot_id: "lot-b", credits: 1 });
  });

  it("emits NOTHING when nothing expired", async () => {
    const t = setup({ balance: 5 }); // the default debit expires nothing
    await t.svc.requestUnlock(grantFixture, CTX);
    expect(expiredEvents(t)).toHaveLength(0);
    expect(emitted(t.events)).toContain("unlock.granted");
  });

  it("a debit that cannot happen (wrote nothing) emits no credits_expired, and the body is neutral", async () => {
    const t = setup({ balance: 2, debitOk: false });
    expect(await t.svc.requestUnlock(grantFixture, CTX)).toEqual({ status: "unavailable" });
    expect(t.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(t.txMethods.appendLedger).not.toHaveBeenCalled();
    expect(expiredEvents(t)).toHaveLength(0);
    expect(emitted(t.events)).toContain("payment.failed");
  });

  it("F-1 reads SPENDABLE credits: a balance held only in lots past due is refused before any worker read", async () => {
    // balance 3, all of it in lots past their date → spendable 0.
    const t = setup({ balance: 3, spendable: 0 });
    expect(await t.svc.requestUnlock(grantFixture, CTX)).toEqual({ status: "unavailable" });
    expect(t.repo.getSpendableBalance).toHaveBeenCalledWith(PAYER);
    // No worker state consulted, nothing locked, nothing debited or expired.
    expect(t.consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(t.repo.withTransaction).not.toHaveBeenCalled();
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(emitted(t.events)).toEqual(["unlock.requested", "payment.failed"]);
  });

  it("F-1 answers byte-identically whether the worker consented or does not exist (no oracle)", async () => {
    const consented = setup({ balance: 3, spendable: 0 });
    const unknown = setup({ balance: 3, spendable: 0, workerExists: false, consentPurposes: null });
    const a = await consented.svc.requestUnlock(grantFixture, CTX);
    const b = await unknown.svc.requestUnlock(grantFixture, CTX);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(emitted(consented.events)).toEqual(emitted(unknown.events));
  });
});

describe("UnlockService — ADR-0036 §7 credits_exhausted (the conversion signal)", () => {
  const grantFixture = { payerId: PAYER, workerId: WORKER, jobId: null };

  function exhaustionEvents(events: { emit: { mock: { calls: unknown[][] } } }) {
    return events.emit.mock.calls
      .map(
        (c) =>
          c[0] as { event_name: string; payload: Record<string, unknown>; idempotencyKey?: string },
      )
      .filter((e) => e.event_name === "payer.credits_exhausted");
  }

  it("fires EXACTLY ONCE on the >0 → 0 edge (last free credit spent)", async () => {
    // balance 1 ⇒ tryDebit returns 0 ⇒ this debit is the one that drained the account.
    const t = setup({ balance: 1 });
    await t.svc.requestUnlock(grantFixture, CTX);

    const fired = exhaustionEvents(t.events);
    expect(fired).toHaveLength(1);
    // Ordering: the signal follows the grant it was caused by, never precedes it.
    const names = emitted(t.events);
    expect(names.indexOf("payer.credits_exhausted")).toBeGreaterThan(
      names.indexOf("unlock.granted"),
    );
  });

  it("does NOT fire while credits remain (balance lands above zero)", async () => {
    const t = setup({ balance: 5 }); // tryDebit → 4
    await t.svc.requestUnlock(grantFixture, CTX);

    expect(exhaustionEvents(t.events)).toHaveLength(0);
    expect(emitted(t.events)).toContain("unlock.granted"); // the unlock itself still succeeded
  });

  it("does NOT re-fire on a SUBSEQUENT already-exhausted attempt", async () => {
    // The already-drained payer: the F-1 precondition denies BEFORE any debit runs, so
    // there is no >0 → 0 edge to report and the telecaller is not re-notified.
    const t = setup({ balance: 0 });
    await t.svc.requestUnlock(grantFixture, CTX);

    expect(exhaustionEvents(t.events)).toHaveLength(0);
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    // The attempt is still audited — as a payment failure, not a fresh exhaustion.
    expect(emitted(t.events)).toContain("payment.failed");
  });

  it("is keyed on the DEBITING unlock and is faceless (opaque ids + one integer)", async () => {
    const t = setup({ balance: 1 });
    await t.svc.requestUnlock(grantFixture, CTX);

    const fired = exhaustionEvents(t.events);
    expect(fired).toHaveLength(1);
    const signal = fired[0];
    if (!signal) throw new Error("expected exactly one payer.credits_exhausted signal");
    // Keyed on the unlock that caused it: a post-commit flush replay dedups, but a payer
    // who tops up and drains again gets a NEW event rather than being silenced forever.
    expect(signal.idempotencyKey).toBe("payer.credits_exhausted:unlock-1");
    expect(signal.payload).toEqual({
      payer_id: PAYER,
      unlock_id: "unlock-1",
      // The free-tier grant SIZE, so a consumer can tell "burned 50 free unlocks" apart
      // from "burned a purchased pack" — read from match_config, not hard-coded here.
      free_tier_credits: DEFAULT_MATCH_CONFIG.freeUnlockCredits,
    });
    // §2: no phone/name/email anywhere in the signal.
    expect(JSON.stringify(signal)).not.toContain(SENTINEL_PHONE);
  });

  it("reports the CONFIGURED free-tier size, not a hard-coded 50", async () => {
    // Re-point the config stub the way an ops edit to `match_config` would.
    const t = setup({ balance: 1 });
    (t.svc as unknown as { matchConfig: { get: () => Promise<unknown> } }).matchConfig.get = vi
      .fn()
      .mockResolvedValue({ ...DEFAULT_MATCH_CONFIG, freeUnlockCredits: 25 });

    await t.svc.requestUnlock(grantFixture, CTX);

    expect(exhaustionEvents(t.events)[0]?.payload.free_tier_credits).toBe(25);
  });
});

describe("UnlockService — E0 relay resolution (item 1, and C-3's use-time reach)", () => {
  const HANDLE = "relay_44444444-4444-4444-4444-444444444444_55555555-5555-4555-8555-555555555555";
  const future = new Date(Date.now() + 60_000);
  const BOTH = ["profiling", "employer_sharing", "employer_messaging"];

  function liveProjection(overrides: Record<string, unknown> = {}) {
    return {
      unlock_id: "unlock-1",
      payer_id: PAYER,
      worker_id: WORKER,
      job_id: null,
      status: "granted",
      reveal_count: 1,
      granted_at: new Date(),
      expires_at: future,
      created_at: new Date(),
      ...overrides,
    };
  }

  function routingRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "routing-1",
      unlockId: "unlock-1",
      routingToken: "44444444-4444-4444-4444-444444444444",
      channel: "in_app_relay",
      relayHandle: HANDLE,
      expiresAt: future,
      createdAt: new Date(),
      ...overrides,
    };
  }

  it("resolves a live, caller-owned unlock whose worker holds BOTH employer purposes", async () => {
    const { svc } = setup({
      consentPurposes: BOTH,
      routingByHandle: routingRow(),
      projection: liveProjection(),
    });
    expect(await svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toEqual({
      unlockId: "unlock-1",
      workerId: WORKER,
    });
  });

  it("fails closed for an unknown handle", async () => {
    const { svc } = setup({ consentPurposes: BOTH, projection: liveProjection() });
    expect(await svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();
  });

  it("fails closed when the caller does not own the unlock (no oracle)", async () => {
    const { svc } = setup({
      consentPurposes: BOTH,
      routingByHandle: routingRow(),
      projection: liveProjection({ payer_id: "99999999-9999-4999-8999-999999999999" }),
    });
    expect(await svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();
  });

  it("C-3: fails closed when the latest consent row omits employer_messaging — the C-2 exit reaches live unlocks", async () => {
    const { svc } = setup({
      consentPurposes: ["profiling", "employer_sharing"],
      routingByHandle: routingRow(),
      projection: liveProjection(),
    });
    expect(await svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();
  });

  it("fails closed when employer_sharing is missing or the row is revoked", async () => {
    const missing = setup({
      consentPurposes: ["profiling", "employer_messaging"],
      routingByHandle: routingRow(),
      projection: liveProjection(),
    });
    expect(await missing.svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();

    const revoked = setup({
      consentPurposes: BOTH,
      consentRevoked: true,
      routingByHandle: routingRow(),
      projection: liveProjection(),
    });
    expect(await revoked.svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();
  });

  it("fails closed on an expired unlock or an expired handle", async () => {
    const expiredUnlock = setup({
      consentPurposes: BOTH,
      routingByHandle: routingRow(),
      projection: liveProjection({ expires_at: new Date(Date.now() - 1_000) }),
    });
    expect(await expiredUnlock.svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();

    const expiredHandle = setup({
      consentPurposes: BOTH,
      routingByHandle: routingRow({ expiresAt: new Date(Date.now() - 1_000) }),
      projection: liveProjection(),
    });
    expect(await expiredHandle.svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();
  });

  it("fails closed for a pending-deletion worker and for a DSAR null worker_id", async () => {
    const leaving = setup({
      consentPurposes: BOTH,
      pendingDeletion: true,
      routingByHandle: routingRow(),
      projection: liveProjection(),
    });
    expect(await leaving.svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();

    const gone = setup({
      consentPurposes: BOTH,
      routingByHandle: routingRow(),
      projection: liveProjection({ worker_id: null }),
    });
    expect(await gone.svc.resolveRelayForPayer(HANDLE, PAYER_KEY)).toBeNull();
  });

  it("worker side: resolves the caller's own live unlock, and fails closed for a foreign worker", async () => {
    const mine = setup({
      consentPurposes: BOTH,
      projection: liveProjection(),
    });
    expect(await mine.svc.resolveRelayForWorker("unlock-1", WORKER)).toEqual({
      unlockId: "unlock-1",
      workerId: WORKER,
    });

    const foreign = setup({
      consentPurposes: BOTH,
      projection: liveProjection({ worker_id: "99999999-9999-4999-8999-999999999999" }),
    });
    expect(await foreign.svc.resolveRelayForWorker("unlock-1", WORKER)).toBeNull();
  });

  it("worker side: a withdrawn employer_messaging closes the worker's own read/reply path too", async () => {
    const { svc } = setup({
      consentPurposes: ["profiling", "employer_sharing"],
      projection: liveProjection(),
    });
    expect(await svc.resolveRelayForWorker("unlock-1", WORKER)).toBeNull();
  });
});

describe("UnlockService — ADR-0050 §4.5: an unlock on an agency TWIN stores the SOURCE job id", () => {
  const AGENCY = "a9e00000-0000-4000-8000-000000000011";
  const SOURCE = "a9e00000-0000-4000-8000-0000000000b1"; // the agency's jobs row
  const TWIN = "a9e00000-0000-4000-8000-0000000000b2"; // its system-owned twin
  const OTHER = "e3900000-0000-4000-8000-000000000012";
  const base: SetupOpts = {
    balance: 5,
    consentPurposes: ["employer_sharing"],
    jobRowExists: false,
    twins: { [TWIN]: SOURCE },
    ownedRefs: { [SOURCE]: { payerId: AGENCY, kind: "job" } },
  };

  it("ops ('normalise'): a twin id is stored and evented as its source id — never the twin id", async () => {
    const t = setup(base);
    await t.svc.requestUnlock({ payerId: AGENCY, workerId: WORKER, jobId: TWIN }, CTX);
    expect(t.repo.findAgencyTwinSourceJobId).toHaveBeenCalledWith(TWIN);
    // The SOURCE's id space: job_id = source, and #2033's job_posting_id stays NULL.
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: SOURCE, jobPostingId: null }),
    );
    expect(JSON.stringify(t.events.emit.mock.calls)).not.toContain(TWIN);
  });

  it("ops ('normalise'): a non-twin posting id still stores null (#1903 unchanged)", async () => {
    const t = setup({ ...base, twins: {} });
    await t.svc.requestUnlock({ payerId: AGENCY, workerId: WORKER, jobId: TWIN }, CTX);
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: null }),
    );
  });

  it("payer session: the agency that owns the SOURCE may unlock from its twin's context", async () => {
    const t = setup(base);
    const out = await t.svc.requestUnlock(
      { payerId: AGENCY, workerId: WORKER, jobId: TWIN },
      CTX,
      "payer_owned",
    );
    expect(out).toMatchObject({ ok: true, status: "granted" });
    // A twin is not a company posting: #2033's job_posting_id is NOT set to the twin's id (C5).
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: SOURCE, jobPostingId: null }),
    );
    expect(JSON.stringify(t.txMethods.upsertGrant.mock.calls)).not.toContain(TWIN);
  });

  it("composes with #2033: an OWNED company posting still lands as job_posting_id, never resolved as a twin", async () => {
    const POSTING = "e3900000-0000-4000-8000-0000000000c1";
    const t = setup({
      ...base,
      ownedRefs: { ...base.ownedRefs, [POSTING]: { payerId: AGENCY, kind: "posting" } },
    });
    await t.svc.requestUnlock(
      { payerId: AGENCY, workerId: WORKER, jobId: POSTING },
      CTX,
      "payer_owned",
    );
    expect(t.repo.findAgencyTwinSourceJobId).not.toHaveBeenCalled();
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ jobId: null, jobPostingId: POSTING }),
    );
  });

  it("payer session: anyone else naming the twin gets the neutral refusal — nothing emitted or written", async () => {
    const t = setup(base);
    await t.svc.requestUnlock(
      { payerId: OTHER, workerId: WORKER, jobId: TWIN },
      CTX,
      "payer_owned",
    );
    expect(t.events.emit).not.toHaveBeenCalled();
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(t.txMethods.upsertGrant).not.toHaveBeenCalled();
  });

  it("fails closed: a read error on the twin lookup propagates before anything is written", async () => {
    const t = setup(base);
    t.repo.findAgencyTwinSourceJobId.mockRejectedValueOnce(new Error("db down"));
    await expect(
      t.svc.requestUnlock({ payerId: AGENCY, workerId: WORKER, jobId: TWIN }, CTX),
    ).rejects.toThrow();
    expect(t.txMethods.upsertGrant).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// ADR-0053 (PAY-DB-01) Phase 2b — the ORG is the tenant: one wallet, one set of unlocks.
// ---------------------------------------------------------------------------------------------

describe("UnlockService — ADR-0053 org tenancy: tenant rows by the TENANT key, the envelope by the ACTOR", () => {
  const ANCHOR = PAYER; // A — founded the org; its existing wallet IS the org wallet (O-1)
  const MEMBER = "33333333-3333-4333-8333-333333333333"; // B — an active recruiter in A's org
  const OUTSIDER = "55555555-5555-4555-8555-555555555555"; // C — a solo payer, no tie to A
  const OTHER_ANCHOR = "66666666-6666-4666-8666-666666666666";
  const POSTING = "77777777-7777-4777-8777-777777777777";

  const facts = (
    anchor: string,
    orgRole: "owner" | "recruiter",
    acceptedAt: string,
  ): ActiveMembershipFacts => ({
    orgId: `0${anchor.slice(1)}`,
    orgRole,
    acceptedAt: new Date(acceptedAt),
    orgStatus: "active",
    anchorPayerId: anchor,
    anchorRole: "employer",
    anchorStatus: "active",
    memberRole: "employer",
  });
  // B anchors their own solo org AND is an active recruiter in A's — exactly what the accept
  // path leaves behind (ADR-0053 §3.5). Everyone else is solo.
  const MEMBERSHIPS: Record<string, ActiveMembershipFacts[]> = {
    [ANCHOR]: [facts(ANCHOR, "owner", "2026-05-01")],
    [MEMBER]: [facts(MEMBER, "owner", "2026-05-02"), facts(ANCHOR, "recruiter", "2026-07-01")],
    [OUTSIDER]: [facts(OUTSIDER, "owner", "2026-05-03")],
  };
  const on = () => tenancyService("on", MEMBERSHIPS);
  const off = () => tenancyService("off", MEMBERSHIPS);

  type Emitted = {
    event_name: string;
    actor: { actor_id: string | null };
    subject: { subject_id: string | null };
    payload: Record<string, unknown>;
  };
  const sent = (events: { emit: { mock: { calls: unknown[][] } } }): Emitted[] =>
    events.emit.mock.calls.map((c) => c[0] as Emitted);
  /** The payer reference a payload carries: `payer_id`, or `profile.viewed_v2`'s `viewer_payer_id`. */
  const payloadPayer = (e: Emitted): unknown => e.payload.payer_id ?? e.payload.viewer_payer_id;

  /** Every key the unlock request handed a tenant-row method — the debit, the grant, the ledger. */
  function keysUsed(t: ReturnType<typeof setup>): unknown[] {
    const arg = (calls: unknown[][], i: number): unknown[] => calls.map((c) => c[i]);
    const payerIdOf = (calls: unknown[][]): unknown[] =>
      calls.map((c) => (c[1] as { payerId: unknown }).payerId);
    return [
      ...arg(t.repo.getSpendableBalance.mock.calls as unknown[][], 0),
      ...arg(t.txMethods.findByPayerWorker.mock.calls as unknown[][], 1),
      ...arg(t.txMethods.tryDebit.mock.calls as unknown[][], 1),
      ...payerIdOf(t.txMethods.upsertGrant.mock.calls as unknown[][]),
      ...payerIdOf(t.txMethods.appendLedger.mock.calls as unknown[][]),
    ];
  }

  it("on: a teammate's unlock checks, debits and stamps the ORG's wallet and unlock — never their own", async () => {
    const t = setup({ balance: 1, tenancy: on() });
    const out = await t.svc.requestUnlock({ payerId: MEMBER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toMatchObject({ ok: true, status: "granted" });

    const keys = keysUsed(t);
    expect(keys).toHaveLength(5); // balance, existing-grant read, debit, grant, ledger line
    expect(new Set(keys)).toEqual(new Set([ANCHOR]));
    expect(t.txMethods.tryDebit).toHaveBeenCalledWith(expect.anything(), ANCHOR, 1);
  });

  it("on: every event names the teammate on the envelope and the ORG in the payload (§7) — schemas unchanged", async () => {
    // Balance 1 → the debit lands on zero, so payer.credits_exhausted fires too.
    const t = setup({ balance: 1, tenancy: on() });
    await t.svc.requestUnlock({ payerId: MEMBER, workerId: WORKER, jobId: null }, CTX);

    const all = sent(t.events);
    expect(all.map((e) => e.event_name)).toEqual([
      "unlock.requested",
      "payment.authorized",
      "payment.captured",
      "unlock.granted",
      "profile.viewed_v2",
      "payer.credits_exhausted",
    ]);
    for (const e of all) {
      expect(e.actor.actor_id, e.event_name).toBe(MEMBER);
      expect(payloadPayer(e), e.event_name).toBe(ANCHOR);
    }
    // The wallet that ran dry is the org's.
    expect(all.at(-1)?.subject.subject_id).toBe(ANCHOR);
  });

  it("off: the SAME teammate is keyed to themself, and every event names them twice — identical to before ADR-0053", async () => {
    const t = setup({ balance: 1, tenancy: off() });
    await t.svc.requestUnlock({ payerId: MEMBER, workerId: WORKER, jobId: null }, CTX);
    expect(new Set(keysUsed(t))).toEqual(new Set([MEMBER]));
    for (const e of sent(t.events)) {
      expect(e.actor.actor_id, e.event_name).toBe(MEMBER);
      expect(payloadPayer(e), e.event_name).toBe(MEMBER);
    }
  });

  it("on: a solo payer is unaffected (solo identity, ADR-0053 §5.3)", async () => {
    const t = setup({ balance: 3, tenancy: on() });
    await t.svc.requestUnlock({ payerId: OUTSIDER, workerId: WORKER, jobId: null }, CTX);
    expect(new Set(keysUsed(t))).toEqual(new Set([OUTSIDER]));
  });

  it("on: a refused tenancy (two team memberships, R3) is the resolver's 403 BEFORE any read, write or event", async () => {
    const tangled = tenancyService("on", {
      [MEMBER]: [...MEMBERSHIPS[MEMBER]!, facts(OTHER_ANCHOR, "recruiter", "2026-08-01")],
    });
    const t = setup({ balance: 5, tenancy: tangled });
    await expect(
      t.svc.requestUnlock({ payerId: MEMBER, workerId: WORKER, jobId: null }, CTX),
    ).rejects.toMatchObject({ status: 403 });
    expect(t.repo.getSpendableBalance).not.toHaveBeenCalled();
    expect(t.repo.withTransaction).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it("on: a teammate re-unlocking a worker the ORG already holds gets the org's grant, uncharged (T6)", async () => {
    const t = setup({
      balance: 5,
      tenancy: on(),
      existingUnlock: {
        id: "unlock-org",
        payerId: ANCHOR,
        workerId: WORKER,
        status: "granted",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const out = await t.svc.requestUnlock({ payerId: MEMBER, workerId: WORKER, jobId: null }, CTX);
    expect(out).toMatchObject({ ok: true, unlock_id: "unlock-org" });
    expect(t.txMethods.findByPayerWorker).toHaveBeenCalledWith(expect.anything(), ANCHOR, WORKER);
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(t.txMethods.appendLedger).not.toHaveBeenCalled();
  });

  it("on: a payer-session job context must be the ORG's posting — a teammate may use it, an outsider is refused", async () => {
    const ownedRefs = { [POSTING]: { payerId: ANCHOR, kind: "posting" as const } };
    const mine = setup({ balance: 5, tenancy: on(), ownedRefs });
    const granted = await mine.svc.requestUnlock(
      { payerId: MEMBER, workerId: WORKER, jobId: POSTING },
      CTX,
      "payer_owned",
    );
    expect(granted).toMatchObject({ ok: true });
    expect(mine.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ payerId: ANCHOR, jobPostingId: POSTING }),
    );

    const foreign = setup({ balance: 5, tenancy: on(), ownedRefs });
    const refused = await foreign.svc.requestUnlock(
      { payerId: OUTSIDER, workerId: WORKER, jobId: POSTING },
      CTX,
      "payer_owned",
    );
    expect(refused).toEqual(neutralUnavailable());
    expect(foreign.repo.withTransaction).not.toHaveBeenCalled();
    expect(foreign.events.emit).not.toHaveBeenCalled();
  });

  /** A live grant held by the ORG (A's key), as the locked read returns it. */
  function orgGrant() {
    return {
      id: "unlock-1",
      payerId: ANCHOR,
      workerId: WORKER,
      status: "granted",
      routingTokenRef: "44444444-4444-4444-4444-444444444444",
      revealCount: 0,
      expiresAt: new Date(Date.now() + 60_000),
    };
  }

  it("on: a teammate may reveal the ORG's unlock; contact.revealed names the teammate and the org", async () => {
    const t = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: orgGrant(),
      tenancy: on(),
    });
    t.repo.getProjection.mockResolvedValue({ worker_id: WORKER, payer_id: ANCHOR });
    const out = await t.svc.reveal("unlock-1", CTX, MEMBER);
    expect(out).toMatchObject({ channel: "in_app_relay" });
    const revealed = sent(t.events).find((e) => e.event_name === "contact.revealed");
    expect(revealed?.actor.actor_id).toBe(MEMBER);
    expect(revealed?.payload.payer_id).toBe(ANCHOR);
  });

  it("on: an outsider revealing the org's unlock gets the byte-identical neutral body — no decrypt, no event", async () => {
    const t = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: orgGrant(),
      tenancy: on(),
    });
    t.repo.getProjection.mockResolvedValue({ worker_id: WORKER, payer_id: ANCHOR });
    expect(await t.svc.reveal("unlock-1", CTX, OUTSIDER)).toEqual(neutralUnavailable());
    expect(t.pii.decrypt).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it("off: the teammate is NOT the org — revealing A's unlock is the neutral body, as before ADR-0053", async () => {
    const t = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: orgGrant(),
      tenancy: off(),
    });
    t.repo.getProjection.mockResolvedValue({ worker_id: WORKER, payer_id: ANCHOR });
    expect(await t.svc.reveal("unlock-1", CTX, MEMBER)).toEqual(neutralUnavailable());
    expect(t.pii.decrypt).not.toHaveBeenCalled();
  });

  it("ownership is re-asserted on the LOCKED row: a row the pre-lock read did not see is held to the same rule", async () => {
    // The pre-lock projection read finds nothing (the row did not exist yet, or the read raced);
    // the locked read then finds a live grant held by ANOTHER tenant. Neutral, never a reveal.
    const t = setup({
      consentPurposes: ["employer_sharing"],
      existingUnlock: orgGrant(),
      tenancy: on(),
    });
    t.repo.getProjection.mockResolvedValue(undefined);
    expect(await t.svc.reveal("unlock-1", CTX, OUTSIDER)).toEqual(neutralUnavailable());
    expect(t.pii.decrypt).not.toHaveBeenCalled();
    expect(t.txMethods.createRouting).not.toHaveBeenCalled();
  });

  it("on: the teammate's balance, ledger and unlock lists are the ORG's; each response echoes the CALLER", async () => {
    const t = setup({ balance: 9, tenancy: on() });

    // #2749 — `checkout: "free"`: real payments off and no rollout service (the mock packs).
    expect(await t.svc.getCredits(MEMBER)).toEqual({
      payer_id: MEMBER,
      balance: 9,
      lots: [],
      checkout: "free",
    });
    expect(t.repo.getBalance).toHaveBeenLastCalledWith(ANCHOR);
    // #2749 — the lots are the ORG wallet's too, never the teammate's own.
    expect(t.repo.listOpenLots).toHaveBeenLastCalledWith(ANCHOR);

    expect(await t.svc.getCreditLedger(MEMBER, 25)).toEqual({ payer_id: MEMBER, ledger: [] });
    expect(t.repo.listCreditLedgerByPayer).toHaveBeenCalledWith(ANCHOR, 25);

    await t.svc.listOwnForPayer(MEMBER);
    expect(t.repo.listByPayerWithStatus).toHaveBeenCalledWith(ANCHOR, expect.any(Array));

    // The ops list takes its payer id through the same resolver (§5.2 rule 4).
    await t.svc.listByPayer(MEMBER);
    expect(t.repo.listByPayer).toHaveBeenCalledWith(ANCHOR);
  });

  it("on: an outsider's balance and lists stay their own — no org row reaches them", async () => {
    const t = setup({ balance: 4, tenancy: on() });
    await t.svc.getCredits(OUTSIDER);
    await t.svc.getCreditLedger(OUTSIDER, 10);
    await t.svc.listOwnForPayer(OUTSIDER);
    expect(t.repo.getBalance).toHaveBeenCalledWith(OUTSIDER);
    expect(t.repo.listOpenLots).toHaveBeenCalledWith(OUTSIDER);
    expect(t.repo.listCreditLedgerByPayer).toHaveBeenCalledWith(OUTSIDER, 10);
    expect(t.repo.listByPayerWithStatus).toHaveBeenCalledWith(OUTSIDER, expect.any(Array));
    for (const fn of [
      t.repo.getBalance,
      t.repo.listCreditLedgerByPayer,
      t.repo.listByPayerWithStatus,
    ]) {
      expect((fn.mock.calls as unknown[][]).flat()).not.toContain(ANCHOR);
    }
  });

  it("on: a teammate's (mock) purchase credits the ORG wallet; payment.* name the teammate and the org; the body echoes the caller", async () => {
    const t = setup({ balance: 10, tenancy: on() });
    const out = await t.svc.purchaseCredits(MEMBER, "pack_50", CTX);
    expect(out).toMatchObject({ payer_id: MEMBER, credits: 50, pack_code: "pack_50" });
    expect(t.repo.creditPack).toHaveBeenCalledWith(expect.objectContaining({ payerId: ANCHOR }));
    const pay = sent(t.events);
    expect(pay.map((e) => e.event_name)).toEqual(["payment.authorized", "payment.captured"]);
    for (const e of pay) {
      expect(e.actor.actor_id).toBe(MEMBER);
      expect(e.payload.payer_id).toBe(ANCHOR);
    }
  });

  it("on: #2085 price_mismatch still refuses a teammate BEFORE any ledger write or event", async () => {
    const t = setup({ balance: 10, tenancy: on() });
    await expect(t.svc.purchaseCredits(MEMBER, "pack_50", CTX, 1)).rejects.toMatchObject({
      status: 409,
      response: { reason: "price_mismatch" },
    });
    expect(t.repo.creditPack).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalled();
  });
});

// =============================================================================================
// #2747 (ADR-0064 §3.3–3.4) — the `contact_rules` switch: open for good, and the contact read.
// =============================================================================================
const BRIEF = "test-brief-notice";

describe("UnlockService — #2747 contact rules: open for good", () => {
  const LAPSED = new Date("2026-01-01T00:00:00.000Z");
  const held = (over: Record<string, unknown> = {}) => ({
    id: "unlock-old",
    payerId: PAYER,
    workerId: WORKER,
    status: "granted",
    expiresAt: LAPSED,
    revealCount: 0,
    routingTokenRef: "routing-token",
    ...over,
  });
  const req = { payerId: PAYER, workerId: WORKER, jobId: null };

  it("rule off: a lapsed grant is re-granted with a debit; open_until is the window's end", async () => {
    const t = setup({ contactRules: false, existingUnlock: held() });
    const res = (await t.svc.requestUnlock(req, CTX)) as unknown as Record<string, unknown>;
    expect(t.txMethods.upsertGrant).toHaveBeenCalledTimes(1);
    expect(t.txMethods.appendLedger).toHaveBeenCalledTimes(1);
    expect(t.txMethods.extendOpenUntil).not.toHaveBeenCalled();
    expect(res.open_until).toBe(res.expires_at);
  });

  it("no rollout service at all reads as off (the shipped behaviour)", async () => {
    const t = setup({ existingUnlock: held() });
    await t.svc.requestUnlock(req, CTX);
    expect(t.txMethods.appendLedger).toHaveBeenCalledTimes(1);
  });

  it("rule on: a lapsed held contact re-opens FREE, stored for good, open_until null", async () => {
    const t = setup({ consentVersion: BRIEF, contactRules: true, existingUnlock: held() });
    const res = await t.svc.requestUnlock(req, CTX);
    expect(res).toEqual({
      ok: true,
      unlock_id: "unlock-old",
      status: "granted",
      expires_at: OPEN_FOR_GOOD_UNTIL.toISOString(),
      open_until: null,
    });
    expect(t.txMethods.extendOpenUntil).toHaveBeenCalledWith(
      expect.anything(),
      "unlock-old",
      OPEN_FOR_GOOD_UNTIL,
    );
    // Never charged twice: no grant row, no ledger line, no wallet debit.
    expect(t.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(t.txMethods.appendLedger).not.toHaveBeenCalled();
    expect(t.txMethods.tryDebit).not.toHaveBeenCalled();
  });

  it("rule on: a held contact already stored for good is returned with no write", async () => {
    const t = setup({
      consentVersion: BRIEF,
      contactRules: true,
      existingUnlock: held({ expiresAt: OPEN_FOR_GOOD_UNTIL }),
    });
    const res = (await t.svc.requestUnlock(req, CTX)) as unknown as Record<string, unknown>;
    expect(res.open_until).toBeNull();
    expect(t.txMethods.extendOpenUntil).not.toHaveBeenCalled();
    expect(t.txMethods.appendLedger).not.toHaveBeenCalled();
  });

  it("rule on: a NEW grant is stored for good (one debit)", async () => {
    const t = setup({ consentVersion: BRIEF, contactRules: true });
    const res = (await t.svc.requestUnlock(req, CTX)) as unknown as Record<string, unknown>;
    expect(t.txMethods.upsertGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ expiresAt: OPEN_FOR_GOOD_UNTIL }),
    );
    expect(t.txMethods.appendLedger).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ expires_at: OPEN_FOR_GOOD_UNTIL.toISOString(), open_until: null });
  });

  it("rule on: a lapsed contact reveals, is stored for good, and a repeat reveal past the attempt cap keeps its handle", async () => {
    const t = setup({
      consentVersion: BRIEF,
      contactRules: true,
      existingUnlock: held({ status: "revealed", revealCount: 9 }),
      existingRouting: {
        relayHandle: "relay-1",
        channel: "in_app_relay",
        expiresAt: OPEN_FOR_GOOD_UNTIL,
      },
    });
    const res = await t.svc.reveal("unlock-old", CTX, PAYER);
    expect(res).toMatchObject({ relay_handle: "relay-1", channel: "in_app_relay" });
    expect(t.txMethods.extendOpenUntil).toHaveBeenCalledWith(
      expect.anything(),
      "unlock-old",
      OPEN_FOR_GOOD_UNTIL,
    );
    expect(emitted(t.events)).not.toContain("unlock.cap_exceeded");
  });

  it("rule on: the attempt cap still limits a FIRST reveal (no relay wired yet)", async () => {
    const t = setup({
      consentVersion: BRIEF,
      contactRules: true,
      existingUnlock: held({ revealCount: 9 }),
    });
    expect(await t.svc.reveal("unlock-old", CTX, PAYER)).toEqual(neutralUnavailable());
    expect(t.txMethods.createRouting).not.toHaveBeenCalled();
  });

  it("rule off: a lapsed contact does not reveal", async () => {
    const t = setup({ contactRules: false, existingUnlock: held() });
    expect(await t.svc.reveal("unlock-old", CTX, PAYER)).toEqual(neutralUnavailable());
    expect(t.txMethods.extendOpenUntil).not.toHaveBeenCalled();
  });

  it("the payer list reads STORED dates: a contact stored for good has no end, a lapsed one reads expired", async () => {
    const row = (expiresAt: Date) => ({
      unlock_id: "unlock-old",
      payer_id: PAYER,
      worker_id: WORKER,
      job_id: null,
      job_posting_id: null,
      status: "granted",
      reveal_count: 0,
      granted_at: LAPSED,
      expires_at: expiresAt,
      created_at: LAPSED,
    });
    const t = setup({ consentVersion: BRIEF, contactRules: true });
    t.repo.listByPayerWithStatus.mockResolvedValue([row(OPEN_FOR_GOOD_UNTIL), row(LAPSED)]);
    const [forGood, lapsed] = (await t.svc.listOwnForPayer(PAYER)).unlocks;
    expect(forGood).toMatchObject({ status: "granted", open_until: null });
    expect(lapsed).toMatchObject({ status: "expired", open_until: LAPSED.toISOString() });
  });

  // ---- §3.8: the worker's own notice decides, whatever the company's switch ----

  it("a worker on the 2026-11-04 notice keeps the 14-day window: a lapsed contact is re-granted with a debit", async () => {
    const t = setup({ contactRules: true, existingUnlock: held() });
    const res = (await t.svc.requestUnlock(req, CTX)) as unknown as Record<string, unknown>;
    expect(t.txMethods.extendOpenUntil).not.toHaveBeenCalled();
    expect(t.txMethods.appendLedger).toHaveBeenCalledTimes(1);
    expect(res.open_until).not.toBeNull();
  });

  it("a worker on the 2026-11-04 notice: a new grant is the 14-day window, never for good", async () => {
    const t = setup({ contactRules: true });
    await t.svc.requestUnlock(req, CTX);
    const input = t.txMethods.upsertGrant.mock.calls[0]![1] as { expiresAt: Date };
    expect(input.expiresAt.getTime()).toBeLessThan(OPEN_FOR_GOOD_UNTIL.getTime());
  });

  it("a pilot list that cannot be read never re-charges a held contact: neutral, nothing written", async () => {
    const t = setup({ consentVersion: BRIEF, rolloutUnavailable: true, existingUnlock: held() });
    expect(await t.svc.requestUnlock(req, CTX)).toEqual(neutralUnavailable());
    expect(t.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(t.txMethods.appendLedger).not.toHaveBeenCalled();
    expect(t.txMethods.extendOpenUntil).not.toHaveBeenCalled();
  });

  it("a pilot list that cannot be read does not block a FIRST open (read as off: the 14-day window)", async () => {
    const t = setup({ consentVersion: BRIEF, rolloutUnavailable: true });
    const res = (await t.svc.requestUnlock(req, CTX)) as unknown as Record<string, unknown>;
    expect(res).toMatchObject({ ok: true, status: "granted" });
    expect(res.open_until).not.toBeNull();
    expect(t.txMethods.appendLedger).toHaveBeenCalledTimes(1);
  });

  it("a re-open is audited as unlock.reopened (ids only), never as a grant", async () => {
    const t = setup({ consentVersion: BRIEF, contactRules: true, existingUnlock: held() });
    await t.svc.requestUnlock(req, CTX);
    expect(emitted(t.events)).toContain("unlock.reopened");
    expect(emitted(t.events)).not.toContain("unlock.granted");
    const ev = t.events.emit.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find((e) => e.event_name === "unlock.reopened")!;
    expect(ev.payload).toEqual({ unlock_id: "unlock-old", payer_id: PAYER, worker_id: WORKER });
  });

  it("a worker who withdrew consent is never re-opened", async () => {
    const t = setup({
      consentVersion: BRIEF,
      contactRules: true,
      consentPurposes: ["profiling"],
      existingUnlock: held(),
    });
    await t.svc.requestUnlock(req, CTX);
    expect(t.txMethods.extendOpenUntil).not.toHaveBeenCalled();
  });

  it("a REPEAT reveal is not counted (reveal_count feeds the per-worker daily caps)", async () => {
    const t = setup({
      consentVersion: BRIEF,
      contactRules: true,
      existingUnlock: held({ status: "revealed", revealCount: 1 }),
      existingRouting: {
        relayHandle: "relay-1",
        channel: "in_app_relay",
        expiresAt: OPEN_FOR_GOOD_UNTIL,
      },
    });
    await t.svc.reveal("unlock-old", CTX, PAYER);
    expect(t.txMethods.incrementReveal).not.toHaveBeenCalled();
  });

  it("a FIRST reveal is still counted", async () => {
    const t = setup({ consentVersion: BRIEF, contactRules: true, existingUnlock: held() });
    await t.svc.reveal("unlock-old", CTX, PAYER);
    expect(t.txMethods.incrementReveal).toHaveBeenCalledTimes(1);
  });

  it("a worker on the 2026-11-04 notice: a lapsed contact does not reveal, whatever the switch", async () => {
    const t = setup({ contactRules: true, existingUnlock: held() });
    expect(await t.svc.reveal("unlock-old", CTX, PAYER)).toEqual(neutralUnavailable());
  });
});

describe("UnlockService — #2747 the contact read (GET /payer/unlocks/:id/contact)", () => {
  const GRANTED_AT = new Date("2025-12-01T10:00:00.000Z");
  const projection = (over: Record<string, unknown> = {}) => ({
    unlock_id: "unlock-1",
    payer_id: PAYER,
    worker_id: WORKER,
    job_id: null,
    job_posting_id: null,
    status: "revealed",
    reveal_count: 1,
    granted_at: GRANTED_AT,
    // Lapsed under the old 14-day window: open for good while the rule is on.
    expires_at: new Date("2025-12-15T10:00:00.000Z"),
    created_at: GRANTED_AT,
    ...over,
  });
  function contactSetup(opts: SetupOpts = {}) {
    const t = setup({
      consentVersion: BRIEF,
      contactRules: true,
      projection: projection(),
      workerFullName: "name-ciphertext",
      ...opts,
    });
    t.pii.decrypt.mockImplementation(((token: string) =>
      token === "name-ciphertext" ? "Ramesh Kumar Yadav" : SENTINEL_PHONE) as never);
    return t;
  }

  it("shows the full name and phone of a contact the company opened, long after the old window", async () => {
    const t = contactSetup();
    const res = await t.svc.readContact("unlock-1", PAYER, CTX);
    expect(res).toEqual({
      ok: true,
      full_name: "Ramesh Kumar Yadav",
      phone: SENTINEL_PHONE,
      opened_at: GRANTED_AT.toISOString(),
    });
  });

  it("writes contact.viewed (ids only, never the name or the number) before answering", async () => {
    const t = contactSetup();
    await t.svc.readContact("unlock-1", PAYER, CTX);
    expect(emitted(t.events)).toEqual(["contact.viewed"]);
    const event = t.events.emit.mock.calls[0]![0] as Record<string, unknown>;
    expect(event.payload).toEqual({ unlock_id: "unlock-1", payer_id: PAYER, worker_id: WORKER });
    expect(event.actor).toEqual({ actor_type: "payer", actor_id: PAYER });
    expect(JSON.stringify(event)).not.toContain(SENTINEL_PHONE);
    expect(JSON.stringify(event)).not.toMatch(/Ramesh|Yadav/);
  });

  it("an audit event that cannot be written fails the read: no number leaves", async () => {
    const t = contactSetup();
    t.events.emit.mockRejectedValueOnce(new Error("events table unreachable"));
    await expect(t.svc.readContact("unlock-1", PAYER, CTX)).rejects.toThrow(
      "events table unreachable",
    );
  });

  it("is not there (404) while the rule is off for the company", async () => {
    const t = contactSetup({ contactRules: false });
    await expect(t.svc.readContact("unlock-1", PAYER, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.pii.decrypt).not.toHaveBeenCalled();
  });

  it.each<[string, SetupOpts]>([
    [
      "another tenant's unlock",
      { projection: projection({ payer_id: "99999999-9999-4999-8999-999999999999" }) },
    ],
    ["an erased worker (worker_id set null)", { projection: projection({ worker_id: null }) }],
    ["a grant that never opened (denied)", { projection: projection({ status: "denied" }) }],
    ["a worker pending deletion", { pendingDeletion: true }],
    ["a suspended worker", { workerSuspended: true }],
    ["a withdrawn employer_sharing consent", { consentPurposes: ["profiling"] }],
    ["an RVM student the institute rule closes", { institute: "closed" }],
  ])("%s: the one neutral body, no decrypt, no event", async (_label, opts) => {
    const t = contactSetup(opts);
    expect(await t.svc.readContact("unlock-1", PAYER, CTX)).toEqual(neutralUnavailable());
    expect(t.pii.decrypt).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it("an unknown unlock: the same neutral body", async () => {
    const t = contactSetup();
    t.repo.getProjection.mockResolvedValue(undefined);
    expect(await t.svc.readContact("unlock-1", PAYER, CTX)).toEqual(neutralUnavailable());
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it("a phone that does not decrypt is the neutral body (logged by unlock id only)", async () => {
    const t = contactSetup();
    t.pii.decrypt.mockImplementation(() => {
      throw new Error(`bad tag ${SENTINEL_PHONE}`);
    });
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    expect(await t.svc.readContact("unlock-1", PAYER, CTX)).toEqual(neutralUnavailable());
    const lines = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(lines).toContain("unlock-1");
    expect(lines).not.toContain(SENTINEL_PHONE);
    warn.mockRestore();
  });

  it("a name that does not decrypt is not given; the number still shows", async () => {
    const t = contactSetup();
    t.pii.decrypt.mockImplementation(((token: string) => {
      if (token === "name-ciphertext") throw new Error("bad tag");
      return SENTINEL_PHONE;
    }) as never);
    expect(await t.svc.readContact("unlock-1", PAYER, CTX)).toMatchObject({
      full_name: null,
      phone: SENTINEL_PHONE,
    });
  });
});

describe("UnlockService — #2747 the contact read: the notice, sample workers, the freeze row", () => {
  const projection = {
    unlock_id: "unlock-1",
    payer_id: PAYER,
    worker_id: WORKER,
    job_id: null,
    job_posting_id: null,
    status: "revealed",
    reveal_count: 1,
    granted_at: new Date("2025-12-01T10:00:00.000Z"),
    expires_at: new Date("2025-12-15T10:00:00.000Z"),
    created_at: new Date("2025-12-01T10:00:00.000Z"),
  };

  it("a worker on the 2026-11-04 notice: the one neutral body, no decrypt — his number never reaches the screen", async () => {
    const t = setup({ contactRules: true, projection });
    expect(await t.svc.readContact("unlock-1", PAYER, CTX)).toEqual(neutralUnavailable());
    expect(t.pii.decrypt).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it("a sample candidate (R74): the one neutral body", async () => {
    const sample = workforceUuid("worker", 7);
    const t = setup({
      consentVersion: BRIEF,
      contactRules: true,
      projection: { ...projection, worker_id: sample },
    });
    expect(await t.svc.readContact("unlock-1", PAYER, CTX)).toEqual(neutralUnavailable());
    expect(t.pii.decrypt).not.toHaveBeenCalled();
  });

  it("a deletion scheduled on the row being decrypted closes it (the freeze re-read on the same row)", async () => {
    const t = setup({ consentVersion: BRIEF, contactRules: true, projection });
    let reads = 0;
    t.workers.findById.mockImplementation((async () => {
      reads += 1;
      return {
        id: WORKER,
        phoneE164: "ciphertext",
        fullName: null,
        // Active at the freeze check, scheduled by the time the row is read for the decrypt.
        deletionScheduledAt: reads === 1 ? null : new Date(),
        status: "active",
      };
    }) as never);
    expect(await t.svc.readContact("unlock-1", PAYER, CTX)).toEqual(neutralUnavailable());
    expect(t.pii.decrypt).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// #2750 item 2 / item 3 (ADR-0066) — the credit rules on the open, and the quote
// ===========================================================================
describe("#2750 credit rules — the priced open", () => {
  const SETTER_4Y = {
    rungs: [{ skillId: "mskill_cnc_turner", tradeLevel: "setter", months: 48 }],
  };
  const open = (s: ReturnType<typeof setup>) =>
    s.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
  const eventsNamed = (s: ReturnType<typeof setup>, name: string) =>
    s.events.emit.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((e) => e.event_name === name);

  it("off: one credit, the body exactly as today (no credits_charged), the price never read", async () => {
    const s = setup({ creditRules: "off", costFacts: SETTER_4Y });
    const out = await open(s);
    expect(out).toMatchObject({ ok: true, status: "granted" });
    expect(out).not.toHaveProperty("credits_charged");
    expect(s.repo.readContactCostFacts).not.toHaveBeenCalled();
    expect(s.txMethods.tryDebit).toHaveBeenCalledTimes(1);
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
  });

  it("on: a 4-year setter costs 2, debited at once; the ledger line and the events say 2", async () => {
    const s = setup({ creditRules: "on", costFacts: SETTER_4Y });
    const out = await open(s);
    expect(out).toMatchObject({ ok: true, status: "granted", credits_charged: 2 });
    expect(s.txMethods.tryDebitCredits).toHaveBeenCalledWith(expect.anything(), PAYER, 2);
    expect(s.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(s.txMethods.appendLedger).toHaveBeenCalledWith(expect.anything(), {
      payerId: PAYER,
      delta: -2,
      reason: "unlock_debit",
      unlockId: "unlock-1",
      lotId: "lot-1",
    });
    for (const name of ["payment.authorized", "payment.captured"]) {
      expect(eventsNamed(s, name)[0]?.payload).toMatchObject({ amount_credits: 2 });
    }
  });

  it("on: credits taken from two lots write one ledger line per lot", async () => {
    const s = setup({
      creditRules: "on",
      costFacts: SETTER_4Y,
      debitTakes: [
        { lotId: "lot-soon", credits: 1 },
        { lotId: "lot-later", credits: 1 },
      ],
    });
    await open(s);
    const lines = s.txMethods.appendLedger.mock.calls.map((c) => (c as unknown[])[1]);
    expect(lines).toEqual([
      expect.objectContaining({ delta: -1, lotId: "lot-soon", reason: "unlock_debit" }),
      expect.objectContaining({ delta: -1, lotId: "lot-later", reason: "unlock_debit" }),
    ]);
  });

  it("on: a worker who stated nothing costs the standard 1", async () => {
    const s = setup({ creditRules: "on" });
    expect(await open(s)).toMatchObject({ credits_charged: 1 });
    expect(s.txMethods.tryDebitCredits).toHaveBeenCalledWith(expect.anything(), PAYER, 1);
  });

  it("on: 1 credit and a 2-credit worker: the honest answer, nothing debited or opened (B7-11)", async () => {
    const s = setup({ creditRules: "on", costFacts: SETTER_4Y, balance: 1 });
    expect(await open(s)).toEqual({
      status: "insufficient_credits",
      credits_needed: 2,
      credits_available: 1,
    });
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
    expect(s.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(s.txMethods.recordDeny).not.toHaveBeenCalled();
    // Decided BEFORE any worker-state read: no consent or institute read happened.
    expect(s.consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(s.instituteGate.decide).not.toHaveBeenCalled();
    expect(eventsNamed(s, "payment.failed")).toHaveLength(1);
  });

  it("on: the answer is the same whether or not he consented or exists (no oracle)", async () => {
    const a = setup({ creditRules: "on", costFacts: SETTER_4Y, balance: 1 });
    const b = setup({
      creditRules: "on",
      costFacts: SETTER_4Y,
      balance: 1,
      consentPurposes: null,
      workerExists: false,
    });
    expect(await open(a)).toEqual(await open(b));
  });

  it("on: SPENDABLE credits decide (credits in past-due lots do not count)", async () => {
    const s = setup({ creditRules: "on", costFacts: SETTER_4Y, balance: 5, spendable: 1 });
    expect(await open(s)).toMatchObject({ status: "insufficient_credits", credits_available: 1 });
  });

  it("on: a refused consent is still the ONE neutral body, never a reason", async () => {
    const s = setup({ creditRules: "on", consentPurposes: null });
    expect(await open(s)).toEqual(neutralUnavailable());
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
  });

  it("on: a contact already held is free and says so (credits_charged 0, no debit)", async () => {
    const s = setup({
      creditRules: "on",
      costFacts: SETTER_4Y,
      existingUnlock: {
        id: "unlock-held",
        status: "granted",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    expect(await open(s)).toMatchObject({ unlock_id: "unlock-held", credits_charged: 0 });
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
  });

  it("#2751 item 11 — a worker on the company's paid Managed Hiring tracker opens free: no credit needed, none debited", async () => {
    const s = setup({
      creditRules: "on",
      managedHiring: "on",
      tracked: [WORKER],
      costFacts: SETTER_4Y,
      balance: 0,
      spendable: 0,
    });
    expect(await open(s)).toMatchObject({ credits_charged: 0 });
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
    expect(s.repo.findManagedHiringTracked).toHaveBeenCalledWith(PAYER, [WORKER]);
  });

  it("on: losing the debit race after the precondition is the neutral body, nothing written", async () => {
    const s = setup({ creditRules: "on", debitOk: false });
    expect(await open(s)).toEqual(neutralUnavailable());
    expect(s.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(s.txMethods.appendLedger).not.toHaveBeenCalled();
  });

  it("an unreadable pilot list refuses: neutral body, nothing read about the worker or written", async () => {
    const s = setup({ creditRules: "unavailable", costFacts: SETTER_4Y });
    expect(await open(s)).toEqual(neutralUnavailable());
    expect(s.repo.getSpendableBalance).not.toHaveBeenCalled();
    expect(s.repo.readContactCostFacts).not.toHaveBeenCalled();
    expect(s.txMethods.upsertGrant).not.toHaveBeenCalled();
  });
});

describe("#2750 item 3 — the quote", () => {
  const OTHER = "33333333-3333-3333-3333-333333333333";

  it("404 unless the company is under the credit rules", async () => {
    for (const creditRules of ["off", "unavailable"] as const) {
      const s = setup({ creditRules });
      await expect(s.svc.quoteContacts(PAYER, [WORKER])).rejects.toBeInstanceOf(NotFoundException);
      expect(s.repo.readContactCostFacts).not.toHaveBeenCalled();
    }
  });

  it("prices each worker with the same rule as the open, and returns the spendable balance", async () => {
    const s = setup({
      creditRules: "on",
      balance: 7,
      costFacts: {
        rungs: [{ skillId: "mskill_cam_programmer", tradeLevel: "programmer", months: 36 }],
      },
    });
    expect(await s.svc.quoteContacts(PAYER, [WORKER, OTHER])).toEqual({
      quotes: [
        { worker_id: WORKER, credits: 2 },
        { worker_id: OTHER, credits: 2 },
      ],
      credits_available: 7,
    });
    expect(s.repo.readContactCostFacts).toHaveBeenCalledWith(PAYER, [WORKER, OTHER]);
  });

  it("a contact the company holds open quotes 0", async () => {
    const s = setup({
      creditRules: "on",
      costFacts: { grant: { status: "revealed", expiresAt: new Date(Date.now() + 86_400_000) } },
    });
    expect((await s.svc.quoteContacts(PAYER, [WORKER])).quotes[0]?.credits).toBe(0);
  });

  it("#2751 item 11 — a worker on a paid Managed Hiring tracker quotes 0, only while its switch is on", async () => {
    const SETTER = { rungs: [{ skillId: "mskill_cnc_turner", tradeLevel: "setter", months: 48 }] };
    const on = setup({
      creditRules: "on",
      managedHiring: "on",
      tracked: [WORKER],
      costFacts: SETTER,
    });
    expect((await on.svc.quoteContacts(PAYER, [WORKER, OTHER])).quotes).toEqual([
      { worker_id: WORKER, credits: 0 },
      { worker_id: OTHER, credits: 2 },
    ]);
    for (const managedHiring of ["off", "unavailable"] as const) {
      const off = setup({ creditRules: "on", managedHiring, tracked: [WORKER], costFacts: SETTER });
      expect((await off.svc.quoteContacts(PAYER, [WORKER])).quotes[0]?.credits).toBe(2);
      expect(off.repo.findManagedHiringTracked).not.toHaveBeenCalled();
    }
  });

  it("reads no consent, writes nothing and emits nothing", async () => {
    const s = setup({ creditRules: "on" });
    await s.svc.quoteContacts(PAYER, [WORKER]);
    expect(s.consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(s.instituteGate.decide).not.toHaveBeenCalled();
    expect(s.events.emit).not.toHaveBeenCalled();
    expect(s.repo.withTransaction).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// #2750 item 5 — the placement team's waiver: a free open, and the quote that says so
// ===========================================================================
describe("#2750 item 5 — a waived open", () => {
  const RVM = { rvmStudent: true };
  const WAIVER = { waiverId: "waiver-1", scope: "company" as const };
  const open = (s: ReturnType<typeof setup>) =>
    s.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);

  it("an RVM student under a waiver opens for 0: no debit, one zero-credit waived line, the use", async () => {
    const s = setup({ creditRules: "on", costFacts: RVM, waiver: WAIVER });
    const out = await open(s);
    expect(out).toMatchObject({ ok: true, status: "granted", credits_charged: 0 });
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
    expect(s.txMethods.tryDebit).not.toHaveBeenCalled();
    expect(s.txMethods.appendLedger.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
      {
        payerId: PAYER,
        delta: 0,
        reason: "waived",
        unlockId: "unlock-1",
        idempotencyKey: "waived:unlock-1",
      },
    ]);
    expect(s.waivers!.recordUse).toHaveBeenCalledWith(expect.anything(), {
      waiverId: "waiver-1",
      unlockId: "unlock-1",
      tenant: PAYER,
    });
  });

  it("a waived open needs no credit: a company with none still opens him", async () => {
    const s = setup({ creditRules: "on", costFacts: RVM, waiver: WAIVER, balance: 0 });
    expect(await open(s)).toMatchObject({ status: "granted", credits_charged: 0 });
  });

  it("a waived open takes no payment, so it emits no payment events and no exhausted signal", async () => {
    const s = setup({ creditRules: "on", costFacts: RVM, waiver: WAIVER, balance: 0 });
    await open(s);
    const names = emitted(s.events);
    expect(names).toContain("unlock.granted");
    expect(names).not.toContain("payment.authorized");
    expect(names).not.toContain("payment.captured");
    expect(names).not.toContain("payer.credits_exhausted");
  });

  it("a waiver cleared since the price was read refuses the open: neutral, nothing written", async () => {
    const s = setup({
      creditRules: "on",
      costFacts: RVM,
      waiver: WAIVER,
      waiverStillActive: false,
    });
    expect(await open(s)).toEqual({ status: "unavailable" });
    expect(s.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(s.txMethods.appendLedger).not.toHaveBeenCalled();
    expect(s.waivers!.recordUse).not.toHaveBeenCalled();
  });

  it("a waiver frees only an RVM student: anyone else under it still pays", async () => {
    const s = setup({ creditRules: "on", costFacts: { rvmStudent: false }, waiver: WAIVER });
    expect(await open(s)).toMatchObject({ credits_charged: 1 });
    expect(s.txMethods.tryDebitCredits).toHaveBeenCalledWith(expect.anything(), PAYER, 1);
    expect(s.waivers!.isActiveForShare).not.toHaveBeenCalled();
    expect(s.waivers!.recordUse).not.toHaveBeenCalled();
  });

  it("an RVM student with no waiver costs the standard 1 (B2-37, B6-04)", async () => {
    const s = setup({ creditRules: "on", costFacts: RVM, waiver: null });
    expect(await open(s)).toMatchObject({ credits_charged: 1 });
    expect(s.waivers!.recordUse).not.toHaveBeenCalled();
  });

  it("off: no waiver is read and the open costs one credit, as before", async () => {
    const s = setup({ creditRules: "off", costFacts: RVM, waiver: WAIVER });
    await open(s);
    expect(s.waivers!.waiversFor).not.toHaveBeenCalled();
    expect(s.txMethods.tryDebit).toHaveBeenCalledTimes(1);
  });

  it("the quote says 0 and `waived` for a waived RVM student, and nothing extra for anyone else", async () => {
    const s = setup({ creditRules: "on", costFacts: RVM, waiver: WAIVER });
    expect((await s.svc.quoteContacts(PAYER, [WORKER])).quotes).toEqual([
      { worker_id: WORKER, credits: 0, waived: true },
    ]);
    const plain = setup({ creditRules: "on", costFacts: RVM, waiver: null });
    expect((await plain.svc.quoteContacts(PAYER, [WORKER])).quotes).toEqual([
      { worker_id: WORKER, credits: 1 },
    ]);
  });
});

// ===========================================================================
// #2954 — the quote never tells a company that a worker it could not open is an RVM student
// ===========================================================================
describe("#2954 — the quote hides an RVM student the company could not open", () => {
  const SETTER_4Y = { rungs: [{ skillId: "mskill_cnc_turner", tradeLevel: "setter", months: 48 }] };
  const WAIVER = { waiverId: "waiver-1", scope: "company" as const };

  it("not entitled: priced exactly like an ordinary worker with the same facts (Higher stays Higher)", async () => {
    const hidden = setup({
      creditRules: "on",
      costFacts: { ...SETTER_4Y, rvmStudent: true },
      quotesAsStudent: false,
    });
    const ordinary = setup({ creditRules: "on", costFacts: { ...SETTER_4Y, rvmStudent: false } });
    const quote = (await hidden.svc.quoteContacts(PAYER, [WORKER])).quotes;
    expect(quote).toEqual((await ordinary.svc.quoteContacts(PAYER, [WORKER])).quotes);
    expect(quote).toEqual([{ worker_id: WORKER, credits: 2 }]);
    expect(hidden.instituteGate.quotesAsStudent).toHaveBeenCalledWith(WORKER, PAYER);
  });

  it("not entitled: a company-wide waiver does not quote him free, so the waiver tells nothing either", async () => {
    const s = setup({
      creditRules: "on",
      costFacts: { rvmStudent: true },
      waiver: WAIVER,
      quotesAsStudent: false,
    });
    expect((await s.svc.quoteContacts(PAYER, [WORKER])).quotes).toEqual([
      { worker_id: WORKER, credits: 1 },
    ]);
  });

  it("entitled (he applied, a grant, or admin-visible): the RVM price and the waiver, as the open charges", async () => {
    const s = setup({
      creditRules: "on",
      costFacts: { ...SETTER_4Y, rvmStudent: true },
      waiver: WAIVER,
    });
    expect((await s.svc.quoteContacts(PAYER, [WORKER])).quotes).toEqual([
      { worker_id: WORKER, credits: 0, waived: true },
    ]);
  });

  it("asks the quote gate only about RVM students, and never the consent-checking open gate", async () => {
    const s = setup({ creditRules: "on", costFacts: { rvmStudent: false } });
    await s.svc.quoteContacts(PAYER, [WORKER]);
    expect(s.instituteGate.quotesAsStudent).not.toHaveBeenCalled();
    expect(s.instituteGate.decide).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// #2750 item 6 — the opening limits (pilot companies): the worker's week, the agency's day
// ===========================================================================
describe("#2750 item 6 — the opening limits", () => {
  const open = (s: ReturnType<typeof setup>) =>
    s.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
  const limitEvents = (s: ReturnType<typeof setup>) =>
    s.events.emit.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((e) => e.event_name === "unlock.limit_reached");

  it("a worker opened 5 times this week: the 6th company is told he is not available, nothing debited", async () => {
    const s = setup({ creditRules: "on", weeklyOpens: 5 });
    expect(await open(s)).toEqual({ status: "worker_unavailable_this_week" });
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
    expect(s.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(s.txMethods.recordDeny).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ denyReason: "capped" }),
    );
    expect(limitEvents(s).map((e) => e.payload)).toEqual([
      { payer_id: PAYER, worker_id: WORKER, limit: "worker_weekly_opens", max: 5 },
    ]);
    expect(emitted(s.events)).toContain("unlock.denied");
  });

  it("4 opens this week: the 5th still opens", async () => {
    const s = setup({ creditRules: "on", weeklyOpens: 4 });
    expect(await open(s)).toMatchObject({ status: "granted" });
  });

  it("a company he applied to is never blocked by his weekly limit (B7-12)", async () => {
    const s = setup({ creditRules: "on", weeklyOpens: 9, appliedToTenant: true });
    expect(await open(s)).toMatchObject({ status: "granted" });
    expect(limitEvents(s)).toEqual([]);
  });

  it("under the rules the env caps do not apply; off, the env caps do and the weekly limit does not", async () => {
    const on = setup({ creditRules: "on" });
    await open(on);
    expect(on.txMethods.countRevealsSince).not.toHaveBeenCalled();
    const off = setup({ creditRules: "off", weeklyOpens: 50 });
    expect(await open(off)).toMatchObject({ status: "granted" });
    expect(off.repo.countOpensSince).not.toHaveBeenCalled();
  });

  it("an agency account at 40 opens today is refused before anything about the worker is read", async () => {
    const s = setup({ creditRules: "on", payerRole: "agent", todayOpens: 40 });
    expect(await open(s)).toEqual({ status: "daily_limit_reached", daily_limit: 40 });
    expect(s.consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(s.repo.withTransaction).not.toHaveBeenCalled();
    expect(limitEvents(s).map((e) => e.payload)).toEqual([
      { payer_id: PAYER, worker_id: null, limit: "agency_daily_opens", max: 40 },
    ]);
  });

  it("an agency account at 39 opens, re-checked under its lock inside the transaction", async () => {
    const s = setup({ creditRules: "on", payerRole: "agent", todayOpens: 39 });
    expect(await open(s)).toMatchObject({ status: "granted" });
    expect(s.repo.lockTenantOpens).toHaveBeenCalledTimes(1);
    expect(s.repo.countTenantOpensSince).toHaveBeenCalledTimes(2);
  });

  it("the in-transaction re-check refuses an agency that reached the line meanwhile", async () => {
    const s = setup({ creditRules: "on", payerRole: "agent", todayOpens: 39 });
    s.repo.countTenantOpensSince.mockResolvedValueOnce(39).mockResolvedValueOnce(40);
    expect(await open(s)).toEqual({ status: "daily_limit_reached", daily_limit: 40 });
    expect(s.txMethods.upsertGrant).not.toHaveBeenCalled();
  });

  it("an employer account is never stopped by the agency limit (B4C-18), only by the company one", async () => {
    // DV-04 — every company has the company daily limit; set high, the agency rule's 40 is not used.
    const s = setup({
      creditRules: "on",
      payerRole: "employer",
      todayOpens: 500,
      dailyOpenMax: 1000,
    });
    expect(await open(s)).toMatchObject({ status: "granted" });
    expect(limitEvents(s)).toEqual([]);
  });

  it("the IST day starts at 18:30 UTC the evening before", () => {
    expect(istDayStart(new Date("2026-11-17T18:29:59Z")).toISOString()).toBe(
      "2026-11-16T18:30:00.000Z",
    );
    expect(istDayStart(new Date("2026-11-17T18:30:00Z")).toISOString()).toBe(
      "2026-11-17T18:30:00.000Z",
    );
  });
});

// ===========================================================================
// DV-04 — the company daily open limit (PAYER_DAILY_OPEN_MAX), every company
// ===========================================================================
describe("DV-04 — the company daily open limit", () => {
  const open = (s: ReturnType<typeof setup>) =>
    s.svc.requestUnlock({ payerId: PAYER, workerId: WORKER, jobId: null }, CTX);
  const named = (s: ReturnType<typeof setup>, name: string) =>
    s.events.emit.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((e) => e.event_name === name);

  it("an employer OUTSIDE the credit rules at 40 opens today is refused before the worker is read", async () => {
    const s = setup({ dailyOpenMax: 40, todayOpens: 40 });
    expect(await open(s)).toEqual({ status: "daily_limit_reached", daily_limit: 40 });
    expect(s.consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(s.repo.withTransaction).not.toHaveBeenCalled();
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
    expect(named(s, "unlock.company_daily_limit_reached").map((e) => e.payload)).toEqual([
      { payer_id: PAYER, max: 40 },
    ]);
    expect(named(s, "unlock.limit_reached")).toEqual([]);
  });

  it("at 39 the open goes ahead, re-checked under the company lock inside the transaction", async () => {
    const s = setup({ dailyOpenMax: 40, todayOpens: 39 });
    expect(await open(s)).toMatchObject({ status: "granted" });
    expect(s.repo.lockTenantOpens).toHaveBeenCalledTimes(1);
    expect(s.repo.countTenantOpensSince).toHaveBeenCalledTimes(2);
    expect(named(s, "unlock.company_daily_limit_reached")).toEqual([]);
  });

  it("the in-transaction re-check refuses a company that reached the line meanwhile", async () => {
    const s = setup({ dailyOpenMax: 40, todayOpens: 39 });
    s.repo.countTenantOpensSince.mockResolvedValueOnce(39).mockResolvedValueOnce(40);
    expect(await open(s)).toEqual({ status: "daily_limit_reached", daily_limit: 40 });
    expect(s.txMethods.upsertGrant).not.toHaveBeenCalled();
    expect(s.txMethods.tryDebitCredits).not.toHaveBeenCalled();
    expect(named(s, "unlock.company_daily_limit_reached")).toHaveLength(1);
  });

  it("an employer under the credit rules is capped too (pilot or not)", async () => {
    const s = setup({ dailyOpenMax: 40, creditRules: "on", payerRole: "employer", todayOpens: 40 });
    expect(await open(s)).toEqual({ status: "daily_limit_reached", daily_limit: 40 });
  });

  it("an agency under the credit rules keeps its own lower limit and its own event", async () => {
    const s = setup({ dailyOpenMax: 60, creditRules: "on", payerRole: "agent", todayOpens: 40 });
    expect(await open(s)).toEqual({ status: "daily_limit_reached", daily_limit: 40 });
    expect(named(s, "unlock.limit_reached").map((e) => e.payload)).toEqual([
      { payer_id: PAYER, worker_id: null, limit: "agency_daily_opens", max: 40 },
    ]);
    expect(named(s, "unlock.company_daily_limit_reached")).toEqual([]);
  });

  it("a company limit LOWER than the agency rule wins for that agency", async () => {
    const s = setup({ dailyOpenMax: 20, creditRules: "on", payerRole: "agent", todayOpens: 20 });
    expect(await open(s)).toEqual({ status: "daily_limit_reached", daily_limit: 20 });
    expect(named(s, "unlock.company_daily_limit_reached").map((e) => e.payload)).toEqual([
      { payer_id: PAYER, max: 20 },
    ]);
  });

  it("an agency outside the credit rules gets the company limit", async () => {
    const s = setup({ dailyOpenMax: 40, payerRole: "agent", todayOpens: 40 });
    expect(await open(s)).toEqual({ status: "daily_limit_reached", daily_limit: 40 });
    expect(named(s, "unlock.company_daily_limit_reached")).toHaveLength(1);
  });
});
