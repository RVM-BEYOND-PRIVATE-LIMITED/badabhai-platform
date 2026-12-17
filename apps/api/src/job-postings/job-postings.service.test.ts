import "reflect-metadata";
import { describe, it, expect, vi } from "vitest";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { fakeAiTraceRecorder } from "../ai/ai-trace-recorder.fake";
import { EventsService } from "../events/events.service";
import type { CompanyApprovalService } from "../company-approval/company-approval.service";
import { approvalHarness } from "../company-approval/company-approval.test-support";
import { JobPostingsService } from "./job-postings.service";
import { PostingAudienceService } from "./posting-audience.service";
import { inertPostingAudience } from "./posting-audience.test-support";
import type { PayerTenantScopeService } from "../payers/payer-tenant-scope.service";
import {
  defaultModeResolver,
  ownScope,
  resolverOver,
} from "../payers/payer-tenant-scope.test-support";
import type { ServerConfig } from "@badabhai/config";
import { AGENCY_TWIN_READ_ONLY_MESSAGE } from "../common/agency-twin-fence";
import { TRADE_FORM_KINDS_ALL } from "@badabhai/types";
import {
  CreateJobPostingSchema,
  PayerCreateJobPostingSchema,
  UpdateJobPostingSchema,
  type CreateJobPostingDto,
} from "./job-postings.dto";

const POSTING_ID = "33333333-3333-4333-8333-333333333333";
const CREATED_BY = "44444444-4444-4444-8444-444444444444";
const PAYER_ID = "55555555-5555-4555-8555-555555555555";
const CTX = { correlationId: "22222222-2222-4222-8222-222222222222", requestId: "req-1" };

// Free-text values used in tests — NONE of these may ever appear in an emitted
// payload (the events carry the FACT, not the value).
const ORG = "Acme CNC Works Pvt Ltd";
const ROLE = "VMC Operator";
const LOCATION = "Pune, Maharashtra 411001";
const DESC = "Night shift, 2 years experience preferred, own transport.";
const FREE_TEXT = [ORG, ROLE, LOCATION, DESC];

type Row = {
  id: string;
  createdBy: string;
  orgLabel: string;
  roleTitle: string;
  locationLabel: string | null;
  description: string | null;
  vacancyBand: string;
  status: "draft" | "open" | "paused" | "closed";
  verificationStatus: "unverified" | "verified" | "rejected";
  skillPhrases: string[];
  skillIds: string[];
  /**
   * The posting's CANONICAL `jd_*` domain (migration 0076). NULL in the fixture because
   * it is NULL in production: the column is unbackfilled and no write path in this module
   * sets it. Tests that exercise the canonical canonicalization scope override it.
   */
  jobDomainId: string | null;
  untickedRelatedIds: string[];
  /** Migration 0131 — the display role. NULL for every posting nobody picked one for. */
  roleKind: string | null;
  /** Migration 0141 — the display-only trade rung and the poster's chip answers. */
  tradeLevel: string | null;
  tradeAnswers: Record<string, string[]> | null;
  /** ADR-0050 — 'agency_job' on a system-owned agency twin, NULL on every other posting. */
  syncSource: string | null;
  /** #2746 (migration 0162) — who sees it; the column default on every fixture. */
  audience: "badabhai_workers" | "rvm_students" | "both";
  rvmBranchIds: number[];
  rvmCourseIds: string[];
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
};

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: POSTING_ID,
    createdBy: CREATED_BY,
    orgLabel: ORG,
    roleTitle: ROLE,
    locationLabel: null,
    description: null,
    vacancyBand: "2-5",
    status: "draft",
    verificationStatus: "unverified",
    skillPhrases: [],
    skillIds: [],
    jobDomainId: null,
    untickedRelatedIds: [],
    roleKind: null,
    tradeLevel: null,
    tradeAnswers: null,
    syncSource: null,
    audience: "badabhai_workers",
    rvmBranchIds: [],
    rvmCourseIds: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    closedAt: null,
    ...overrides,
  };
}

/** Convert a camelCase Row to the JobPostingApi snake_case shape the service expects. */
function toApi(r: Row) {
  return {
    id: r.id,
    created_by: r.createdBy,
    payer_id: null,
    org_label: r.orgLabel,
    role_title: r.roleTitle,
    location_label: r.locationLabel,
    description: r.description,
    vacancy_band: r.vacancyBand,
    status: r.status,
    verification_status: r.verificationStatus,
    verified: r.verificationStatus === "verified",
    skill_phrases: r.skillPhrases,
    skill_ids: r.skillIds,
    job_domain_id: r.jobDomainId,
    // ADR-0036 (migration 0054) — the matchable + worker-visible fields the served
    // entity gained. The real mapper always populates these (both jsonb columns default
    // to '[]', so neither is ever null); the fixture mirrors that rather than omitting
    // them, so the service is exercised against a row shaped like a real one.
    match_skill_ids: [],
    reach_skill_ids: [],
    // #1645 — the poster's untick REQUEST, stored on the row since migration 0121. Defaults
    // '[]' in the DB, so the fixture mirrors that rather than omitting it.
    unticked_related_ids: r.untickedRelatedIds,
    city: null,
    // #1646/#1648 — the worker-visible card content. jsonb with NO default, so NULL is the
    // honest "never stated" and the fixture carries NULL, not [].
    area: null,
    min_experience_years: null,
    max_experience_years: null,
    benefits: null,
    requirements: null,
    pay_min: null,
    pay_max: null,
    pay_type: null,
    // Migration 0141 — the trade form, NULL on every pre-0141 row.
    trade_level: r.tradeLevel,
    trade_answers: r.tradeAnswers,
    shift: null,
    needed_by: null,
    // Migration 0131 — mapped off the row like the real `toJobPostingApi`, so a create that
    // stores a role echoes it back and the created event can be asserted on it.
    role_kind: r.roleKind,
    published_at: null,
    boosted_until: null,
    created_at: r.createdAt,
    updated_at: r.updatedAt,
    closed_at: r.closedAt,
    sync_source: r.syncSource,
    audience: r.audience,
    rvm_branch_ids: r.rvmBranchIds,
    rvm_course_ids: r.rvmCourseIds,
  };
}

type PostingApi = ReturnType<typeof toApi>;

function make(
  existing?: Row,
  opts: {
    events?: unknown;
    /** ADR-0053 — the REAL resolver; the default mode (`off`) unless a case builds another. */
    tenancy?: PayerTenantScopeService;
    /** Migration 0141 — override the trade-form validator (default: a no-op stub). */
    postingTrades?: unknown;
    /** #2746 — the audience service (default: inert, no field is ever requested). */
    audience?: PostingAudienceService;
    /** #2751 — the posting choice recorder (default: absent, as a hand-built instance). */
    postingChoice?: unknown;
    /** #3285 — the company-approval gate (default: absent, as a hand-built instance). */
    companyApproval?: CompanyApprovalService;
  } = {},
) {
  const emit = vi.fn().mockResolvedValue(undefined);
  // #1928 — A TRANSACTION THAT BEHAVES LIKE ONE. A posting written on the `tx` handed to the
  // `withTransaction` callback is returned at once but PERSISTS only when the callback
  // resolves; a throw discards it, as a ROLLBACK would. A write with NO executor autocommits,
  // which is what `create` did before #1928 — so "no posting survives a failed emit" fails
  // against a service that writes the row outside the transaction.
  const TX = { executor: "job-postings-test-tx" };
  const persisted: PostingApi[] = [];
  let pending: PostingApi[] | null = null;
  const stage = (posting: PostingApi, tx?: unknown): Promise<PostingApi> => {
    if (tx === undefined) persisted.push(posting);
    else if (tx === TX && pending !== null) pending.push(posting);
    else throw new Error("posting written on an executor that is not the open transaction");
    return Promise.resolve(posting);
  };
  const withTransaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
    pending = [];
    try {
      const out = await work(TX);
      persisted.push(...pending);
      return out;
    } finally {
      pending = null;
    }
  });
  const create = vi
    .fn()
    .mockImplementation((input: Partial<Row>, tx?: unknown) => stage(toApi(row(input)), tx));
  const findById = vi.fn().mockResolvedValue(existing ? toApi(existing) : undefined);
  const update = vi
    .fn()
    .mockImplementation((id: string, patch: Partial<Row>) =>
      Promise.resolve(existing ? toApi(row({ ...existing, ...patch, id })) : undefined),
    );
  const close = vi
    .fn()
    .mockImplementation((id: string, _prev: "draft" | "open", closedAt: Date) =>
      Promise.resolve(
        existing ? toApi(row({ ...existing, id, status: "closed", closedAt })) : undefined,
      ),
    );
  const list = vi.fn().mockResolvedValue([]);
  // Payer owner-scoped repo methods (default: the row IS owned; tests override
  // findByIdAndPayer with undefined to exercise the not-owned / no-oracle path).
  const findByIdAndPayer = vi.fn().mockResolvedValue(existing ? toApi(existing) : undefined);
  // #2746 — the locked read an audience write decides against (the same row, under FOR NO KEY
  // UPDATE).
  const findOwnedForUpdate = vi.fn().mockResolvedValue(existing ? toApi(existing) : undefined);
  const listByPayer = vi.fn().mockResolvedValue([]);
  const updateOwned = vi
    .fn()
    .mockImplementation((id: string, _payerId: string, patch: Partial<Row>) =>
      Promise.resolve(existing ? toApi(row({ ...existing, ...patch, id })) : undefined),
    );
  const closeOwned = vi
    .fn()
    .mockImplementation((id: string, _payerId: string, _prev: "draft" | "open", closedAt: Date) =>
      Promise.resolve(
        existing ? toApi(row({ ...existing, id, status: "closed", closedAt })) : undefined,
      ),
    );
  // Owner + status-guarded transition (B1): only transitions when the existing row's status
  // matches `fromStatus` (mirrors the DB WHERE guard); otherwise undefined → the service 409s.
  const transitionOwned = vi
    .fn()
    .mockImplementation(
      (id: string, _payerId: string, fromStatus: Row["status"], toStatus: Row["status"]) =>
        Promise.resolve(
          existing && existing.status === fromStatus
            ? toApi(row({ ...existing, id, status: toStatus }))
            : undefined,
        ),
    );
  const canonicalize = vi
    .fn()
    .mockResolvedValue({ status: "unresolved", skill_id: null, score: null, ai_metadata: null });
  // Typed to `AiCostRecorder.record`'s real signature so `mock.calls[n][i]` stays checked —
  // an untyped `vi.fn()` makes every argument assertion below silently `any`.
  const recordAiCost = vi.fn(
    async (
      _meta: unknown,
      _taskType: string,
      _aiJobId: string | null,
      _correlationId: string,
      _requestId: string,
    ) => {},
  );
  const traces = fakeAiTraceRecorder();
  const materializeReach = vi.fn().mockResolvedValue({
    jobPostingId: "posting",
    matchSkillIds: [],
    reachSkillIds: [],
    appliedUntickedIds: [],
    reachTotal: 0,
    reachTier1: 0,
    reachTier2: 0,
    zeroReach: true,
  });
  const resolveForPublish = vi.fn().mockResolvedValue({
    postedSkillIds: [],
    reachSkillIds: [],
    appliedUntickedIds: [],
  });
  const opsWiden = vi.fn().mockResolvedValue({});
  // #2746 — the status-free reach clear after an audience write (rows left).
  const reconcileAudience = vi.fn().mockResolvedValue(0);
  const svc = new JobPostingsService(
    {
      withTransaction,
      create,
      findById,
      update,
      close,
      list,
      findByIdAndPayer,
      findOwnedForUpdate,
      listByPayer,
      updateOwned,
      closeOwned,
      transitionOwned,
    } as never,
    // #1928: a test can pass the REAL EventsService (over a fake events repository) to prove
    // the transaction reaches the events insert; every other test counts calls on `emit`.
    (opts.events ?? { emit }) as never,
    // TAX-6: AiService stub — canonicalize returns UNRESOLVED unless a test overrides.
    { canonicalizeSkill: canonicalize } as never,
    // #745: one `ai.cost_recorded` per canonicalized phrase. Stubbed so a test can count
    // the fan-out — a 3-skill posting must produce 3 records, not 1.
    { record: recordAiCost } as never,
    // 0083: the trace recorder, as the SHARED fake rather than a stub — it reproduces the
    // real recorder's short-circuits, so `traces.dropped` below is a claim about production
    // behaviour (payer spend has no worker, so no trace is ever stored) rather than about
    // this double.
    traces.recorder,
    // ADR-0036 moment ③. These cases exercise the ops/payer lifecycle, not reach; a
    // resolving stub keeps `materializeIfNeeded` inert. Reach materialization has its
    // own coverage in `apps/api/src/match/`.
    { materialize: materializeReach, opsWiden, reconcileAudience } as never,
    // #1645 — closed-set + cap validation for `match_skill_ids` AT CREATE. Resolves by
    // default so the lifecycle cases stay about the lifecycle; the create-path cases
    // override it to assert that an unknown id 400s on the form rather than at publish.
    { resolveForPublish: resolveForPublish } as never,
    // Migration 0141 — the trade form validator. Not exercised by the lifecycle cases;
    // the migration's own cases below pass a stub with a known selection.
    // #3005 — `isReleased` answers the release switch for the 44 trades-v2 kinds; off by default
    // (they ship switched off), so a publish naming one is refused like an unknown role.
    {
      isReleased: vi.fn(async () => false),
      ...((opts.postingTrades as object | undefined) ?? { normalizeSelection: vi.fn() }),
    } as never,
    opts.tenancy ?? defaultModeResolver(),
    // #2746 — inert unless a case passes the real service (the audience cases do).
    opts.audience ?? inertPostingAudience(),
    // #2750 item 4 — welcome credits (not exercised here).
    undefined,
    // #2751 — the posting choice recorder.
    opts.postingChoice as never,
    // #3285 — the company-approval gate.
    opts.companyApproval,
  );
  return {
    svc,
    emit,
    opsWiden,
    reconcileAudience,
    TX,
    persisted,
    stage,
    withTransaction,
    resolveForPublish,
    canonicalize,
    recordAiCost,
    traces,
    materializeReach,
    create,
    findById,
    update,
    close,
    list,
    findByIdAndPayer,
    findOwnedForUpdate,
    listByPayer,
    updateOwned,
    closeOwned,
    transitionOwned,
  };
}

/** Deep-scan any emitted payload for forbidden free-text values. */
function assertNoFreeText(payload: Record<string, unknown>): void {
  const serialized = JSON.stringify(payload);
  for (const text of FREE_TEXT) {
    expect(serialized).not.toContain(text);
  }
}

/**
 * #745 — skill_embedding spend reaches the ledger.
 *
 * The defect this locks: `AiCostRecorder` swallows emit failures by design, so an
 * uninstrumented surface does not raise — it produces an empty result for
 * `SELECT ... WHERE task_type = 'skill_embedding'`, which reads as "no spend" rather than
 * "not instrumented". Only a test that COUNTS the records can tell those apart.
 */
describe("JobPostingsService — one cost record per embed (#745)", () => {
  const THREE_SKILLS = ["welding", "vmc operation", "fanuc control"];

  it("records ONE ai.cost_recorded_v2 per phrase — a 3-skill posting is 3 billable embeds", async () => {
    const { svc, recordAiCost, canonicalize } = make();
    canonicalize.mockResolvedValue({
      status: "matched",
      skill_id: "skill_welding",
      score: 0.91,
      ai_metadata: { ai_call_id: "call-1", model_name: "text-embedding-004", real_call: true },
    });

    await svc.create(
      { created_by: CREATED_BY, org_label: ORG, role_title: ROLE, skills: THREE_SKILLS },
      CTX as never,
    );

    // The fan-out is the whole point: a per-POSTING record would report 1 and under-count
    // this surface by the number of skills on every posting ever created.
    expect(recordAiCost).toHaveBeenCalledTimes(3);
    for (const call of recordAiCost.mock.calls) {
      expect(call[1]).toBe("skill_embedding");
      // No `ai_jobs` row backs an inline posting write — null is the honest job id.
      expect(call[2]).toBeNull();
    }
  });

  it("records the embed even when the phrase does NOT resolve — a miss costs the same", async () => {
    // Ledgering only the matches would under-count exactly the phrases the vocabulary is
    // worst at, which are the ones that justify growing it.
    const { svc, recordAiCost } = make(); // default stub returns `unresolved`
    await svc.create(
      { created_by: CREATED_BY, org_label: ORG, role_title: ROLE, skills: THREE_SKILLS },
      CTX as never,
    );
    expect(recordAiCost).toHaveBeenCalledTimes(3);
    expect(recordAiCost.mock.calls[0]![1]).toBe("skill_embedding");
  });

  it("passes null metadata straight through when the ai-service is unreachable", async () => {
    // `canonicalizeSkill` resolves null on an unreachable service. `record` no-ops on null,
    // so nothing is emitted — an absent record, never a fabricated ₹0 one.
    const { svc, recordAiCost, canonicalize } = make();
    canonicalize.mockResolvedValue(null);
    await svc.create(
      { created_by: CREATED_BY, org_label: ORG, role_title: ROLE, skills: THREE_SKILLS },
      CTX as never,
    );
    expect(recordAiCost).toHaveBeenCalledTimes(3);
    for (const call of recordAiCost.mock.calls) expect(call[0]).toBeNull();
  });

  it("makes no cost call at all when the posting carries no skills", async () => {
    const { svc, recordAiCost } = make();
    await svc.create({ created_by: CREATED_BY, org_label: ORG, role_title: ROLE }, CTX as never);
    expect(recordAiCost).not.toHaveBeenCalled();
  });
});

describe("JobPostingsService.create", () => {
  it("creates as draft and emits job_posting.created with correct flags", async () => {
    const { svc, emit, create } = make();
    await svc.create(
      {
        created_by: CREATED_BY,
        org_label: ORG,
        role_title: ROLE,
        location_label: LOCATION,
        description: DESC,
        vacancy_band: "6-10",
      },
      CTX as never,
    );

    // status forced to draft regardless of input shape.
    expect(create.mock.calls[0]![0]).toMatchObject({ status: "draft" });

    expect(emit).toHaveBeenCalledOnce();
    const arg = emit.mock.calls[0]![0];
    expect(arg.event_name).toBe("job_posting.created");
    expect(arg.actor).toEqual({ actor_type: "ops", actor_id: CREATED_BY });
    expect(arg.subject).toEqual({ subject_type: "job_posting", subject_id: POSTING_ID });
    expect(arg.payload).toEqual({
      job_posting_id: POSTING_ID,
      vacancy_band: "6-10",
      status: "draft",
      created_by: CREATED_BY,
      has_location: true,
      has_description: true,
      // Migration 0131 — no role picked on this create, so the event says so explicitly.
      role_kind: null,
    });
    assertNoFreeText(arg.payload);
  });

  it("sets has_location/has_description false when omitted", async () => {
    const { svc, emit } = make();
    await svc.create(
      { created_by: CREATED_BY, org_label: ORG, role_title: ROLE, vacancy_band: "1" },
      CTX as never,
    );
    const arg = emit.mock.calls[0]![0];
    expect(arg.payload.has_location).toBe(false);
    expect(arg.payload.has_description).toBe(false);
    assertNoFreeText(arg.payload);
  });

  it("derives the band from a raw vacancies count and stores/events ONLY the band", async () => {
    const { svc, emit, create } = make();
    await svc.create(
      { created_by: CREATED_BY, org_label: ORG, role_title: ROLE, vacancies: 7 },
      CTX as never,
    );

    // 7 -> "6-10" persisted; the raw integer is never written.
    const storeArg = create.mock.calls[0]![0];
    expect(storeArg.vacancyBand).toBe("6-10");
    expect("vacancies" in storeArg).toBe(false);

    // ...and only the derived band is evented — never the raw count.
    const arg = emit.mock.calls[0]![0];
    expect(arg.payload.vacancy_band).toBe("6-10");
    expect(JSON.stringify(arg.payload)).not.toContain("vacancies");
    expect(JSON.stringify(arg.payload)).not.toContain(":7");
    assertNoFreeText(arg.payload);
  });
});

/**
 * #1928 — THE POSTING ROW AND ITS `job_posting.created` COMMIT TOGETHER, OR NEITHER DOES.
 *
 * The insert used to commit on its own, and the emit ran after it outside any transaction. An
 * emit that threw (`createEvent` rejecting the payload, or a failed `events` insert) left a
 * committed posting with no `job_posting.created` on the spine. The chat publish saw the throw,
 * released its claim, and a retry created a SECOND posting.
 *
 * `make()`'s repository fake models a transaction (see there). These cases run both create
 * surfaces, because both go through the one `insertAndEmit` chokepoint and both inherit the
 * atomicity. The real-Postgres proof, through the chat publish, is the #1928 block in
 * `job-posting-chat.repository.db.test.ts`.
 */
describe("#1928 — create commits the posting row and job_posting.created atomically", () => {
  const OPS_DTO = {
    created_by: CREATED_BY,
    org_label: ORG,
    role_title: ROLE,
    vacancy_band: "2-5" as const,
  };
  const PAYER_DTO = { org_label: ORG, role_title: ROLE, vacancy_band: "2-5" as const };
  type Svc = ReturnType<typeof make>["svc"];
  const SURFACES: [string, (svc: Svc) => Promise<{ id: string }>][] = [
    ["ops create", (svc) => svc.create(OPS_DTO, CTX as never)],
    ["payer createForPayer", (svc) => svc.createForPayer(PAYER_ID, PAYER_DTO, CTX as never)],
  ];

  it.each(SURFACES)(
    "%s: an emit that throws AFTER the insert persists no posting, and the error reaches the caller",
    async (_surface, run) => {
      const d = make();
      d.emit.mockRejectedValueOnce(new Error("events insert failed"));

      await expect(run(d.svc)).rejects.toThrow("events insert failed");
      // The insert DID run. This is the after-the-insert case the issue names, not a refusal
      // before it, so an empty store means the row was rolled back, not never written.
      expect(d.create).toHaveBeenCalledOnce();
      expect(d.emit).toHaveBeenCalledOnce();
      expect(d.persisted).toEqual([]);
    },
  );

  it.each(SURFACES)(
    "%s: the event rides the SAME transaction as the row, and both persist on success",
    async (_surface, run) => {
      const d = make();
      const created = await run(d.svc);

      expect(d.withTransaction).toHaveBeenCalledOnce();
      expect(d.create.mock.calls[0]![1]).toBe(d.TX);
      expect(d.emit).toHaveBeenCalledOnce();
      expect(d.emit.mock.calls[0]![0].event_name).toBe("job_posting.created");
      expect(d.emit.mock.calls[0]![0].tx).toBe(d.TX);
      expect(d.persisted.map((p) => p.id)).toEqual([created.id]);
    },
  );

  it("through the REAL EventsService: the transaction is the events insert's executor, and a failed insert persists no posting", async () => {
    const insert = vi.fn(
      async (_event: unknown, _key?: string | null, _executor?: unknown): Promise<boolean> => {
        throw new Error("could not write to the events table");
      },
    );
    const events = new EventsService({ insert } as never, { NODE_ENV: "test" } as never);
    const d = make(undefined, { events });

    await expect(d.svc.createForPayer(PAYER_ID, PAYER_DTO, CTX as never)).rejects.toThrow(
      "could not write to the events table",
    );
    expect(insert).toHaveBeenCalledOnce();
    // `EmitParams.tx` reached `EventsRepository.insert`, so the event row is written on the
    // posting's transaction rather than standalone on the injected db.
    expect(insert.mock.calls[0]![2]).toBe(d.TX);
    expect(d.persisted).toEqual([]);
  });

  it("through the REAL EventsService: a payload createEvent() rejects after the insert persists no posting", async () => {
    const insert = vi.fn(async (): Promise<boolean> => true);
    const events = new EventsService({ insert } as never, { NODE_ENV: "test" } as never);
    const d = make(undefined, { events });
    // A stored value the event registry does not accept, e.g. a role added to the column
    // before the event enum learned it. The row exists, then building its event throws.
    d.create.mockImplementationOnce((input: Partial<Row>, tx?: unknown) =>
      d.stage({ ...toApi(row(input)), role_kind: "not_a_registered_role" }, tx),
    );

    await expect(d.svc.createForPayer(PAYER_ID, PAYER_DTO, CTX as never)).rejects.toThrow();
    expect(d.create).toHaveBeenCalledOnce();
    expect(insert).not.toHaveBeenCalled();
    expect(d.persisted).toEqual([]);
  });

  it("opens the transaction only AFTER the ai-service fan-out and the closed-set check, so no transaction is held across a network call", async () => {
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      { ...PAYER_DTO, skills: ["welding"], match_skill_ids: ["mskill_welding"] },
      CTX as never,
    );

    const opened = d.withTransaction.mock.invocationCallOrder[0]!;
    expect(opened).toBeDefined();
    // canonicalize is an ai-service round trip (up to the client timeout per phrase), and the
    // cost record is a write of its own. Neither may run while the posting's transaction is open.
    expect(d.canonicalize.mock.invocationCallOrder[0]!).toBeLessThan(opened);
    expect(d.recordAiCost.mock.invocationCallOrder[0]!).toBeLessThan(opened);
    expect(d.resolveForPublish.mock.invocationCallOrder[0]!).toBeLessThan(opened);
  });
});

describe("CreateJobPostingSchema vacancy intake (band XOR raw count)", () => {
  const base = { created_by: CREATED_BY, org_label: ORG, role_title: ROLE };

  it("accepts a pre-chosen vacancy_band (existing callers unchanged)", () => {
    expect(CreateJobPostingSchema.safeParse({ ...base, vacancy_band: "6-10" }).success).toBe(true);
  });

  it("accepts a raw vacancies count", () => {
    expect(CreateJobPostingSchema.safeParse({ ...base, vacancies: 7 }).success).toBe(true);
  });

  it("rejects neither vacancy_band nor vacancies", () => {
    expect(CreateJobPostingSchema.safeParse({ ...base }).success).toBe(false);
  });

  it("rejects BOTH vacancy_band and vacancies", () => {
    expect(
      CreateJobPostingSchema.safeParse({ ...base, vacancy_band: "6-10", vacancies: 7 }).success,
    ).toBe(false);
  });

  it("rejects a non-positive / non-integer vacancies", () => {
    expect(CreateJobPostingSchema.safeParse({ ...base, vacancies: 0 }).success).toBe(false);
    expect(CreateJobPostingSchema.safeParse({ ...base, vacancies: -3 }).success).toBe(false);
    expect(CreateJobPostingSchema.safeParse({ ...base, vacancies: 2.5 }).success).toBe(false);
  });
});

describe("UpdateJobPostingSchema vacancy intake", () => {
  it("accepts a raw vacancies count on update", () => {
    expect(UpdateJobPostingSchema.safeParse({ vacancies: 12 }).success).toBe(true);
  });

  it("rejects BOTH vacancy_band and vacancies on update", () => {
    expect(UpdateJobPostingSchema.safeParse({ vacancy_band: "11-25", vacancies: 12 }).success).toBe(
      false,
    );
  });
});

describe("JobPostingsService.update", () => {
  it("emits job_posting.updated with changed_fields KEYS only (no free-text values)", async () => {
    const { svc, emit } = make(row({ status: "draft", vacancyBand: "2-5" }));
    await svc.update(
      POSTING_ID,
      { role_title: "CNC Operator", vacancy_band: "11-25" },
      CTX as never,
    );

    const arg = emit.mock.calls[0]![0];
    expect(arg.event_name).toBe("job_posting.updated");
    expect(arg.actor).toEqual({ actor_type: "ops", actor_id: CREATED_BY });
    expect(arg.subject).toEqual({ subject_type: "job_posting", subject_id: POSTING_ID });
    expect(arg.payload.changed_fields).toEqual(["role_title", "vacancy_band"]);
    expect(arg.payload.vacancy_band).toBe("11-25");
    expect(arg.payload.status).toBe("draft");
    // KEYS only — never the new values.
    assertNoFreeText(arg.payload);
    expect(arg.payload.changed_fields).not.toContain("CNC Operator");
  });

  it("derives the band from a raw vacancies count on update (stores/events band only)", async () => {
    const { svc, emit, update } = make(row({ status: "draft", vacancyBand: "2-5" }));
    await svc.update(POSTING_ID, { vacancies: 7 }, CTX as never);

    // 7 -> "6-10" patched; never the raw integer.
    const patch = update.mock.calls[0]![1];
    expect(patch.vacancyBand).toBe("6-10");
    expect("vacancies" in patch).toBe(false);

    const arg = emit.mock.calls[0]![0];
    expect(arg.payload.changed_fields).toEqual(["vacancy_band"]);
    expect(arg.payload.vacancy_band).toBe("6-10");
    expect(JSON.stringify(arg.payload)).not.toContain(":7");
  });

  it("publishes draft -> open via status, with vacancy_band null when band unchanged", async () => {
    const { svc, emit } = make(row({ status: "draft", vacancyBand: "2-5" }));
    await svc.update(POSTING_ID, { status: "open" }, CTX as never);

    const arg = emit.mock.calls[0]![0];
    expect(arg.payload.changed_fields).toEqual(["status"]);
    expect(arg.payload.status).toBe("open");
    expect(arg.payload.vacancy_band).toBeNull();
  });

  it("404s when the posting is missing and does not emit", async () => {
    const { svc, emit } = make(undefined);
    await expect(svc.update(POSTING_ID, { role_title: "X" }, CTX as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it("409s on any edit to a closed posting (terminal) and does not emit", async () => {
    const { svc, emit } = make(row({ status: "closed" }));
    await expect(svc.update(POSTING_ID, { role_title: "X" }, CTX as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it("409s on an open -> draft attempt is impossible via DTO; open->open publish rejected", async () => {
    // status="open" on an already-open posting is not a valid transition (only
    // draft->open is allowed via PATCH).
    const { svc, emit } = make(row({ status: "open" }));
    await expect(svc.update(POSTING_ID, { status: "open" }, CTX as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it("rejects a no-op edit (no effective changes) without emitting", async () => {
    const { svc, emit } = make(row({ status: "draft", roleTitle: ROLE }));
    await expect(svc.update(POSTING_ID, { role_title: ROLE }, CTX as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("JobPostingsService.close", () => {
  it("closes a draft posting and emits previous_status=draft", async () => {
    const { svc, emit } = make(row({ status: "draft" }));
    await svc.close(POSTING_ID, CTX as never);

    const arg = emit.mock.calls[0]![0];
    expect(arg.event_name).toBe("job_posting.closed");
    expect(arg.actor).toEqual({ actor_type: "ops", actor_id: CREATED_BY });
    expect(arg.subject).toEqual({ subject_type: "job_posting", subject_id: POSTING_ID });
    expect(arg.payload).toEqual({
      job_posting_id: POSTING_ID,
      previous_status: "draft",
      status: "closed",
    });
    assertNoFreeText(arg.payload);
  });

  it("closes an open posting and emits previous_status=open", async () => {
    const { svc, emit } = make(row({ status: "open" }));
    await svc.close(POSTING_ID, CTX as never);
    expect(emit.mock.calls[0]![0].payload.previous_status).toBe("open");
  });

  it("404s when the posting is missing and does not emit", async () => {
    const { svc, emit } = make(undefined);
    await expect(svc.close(POSTING_ID, CTX as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(emit).not.toHaveBeenCalled();
  });

  it("409s when the posting is already closed and does not emit", async () => {
    const { svc, emit } = make(row({ status: "closed" }));
    await expect(svc.close(POSTING_ID, CTX as never)).rejects.toBeInstanceOf(ConflictException);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("JobPostingsService.pauseForPayer / resumeForPayer (B1)", () => {
  const PAYER = "aaaaaaaa-0000-4000-8000-000000000001";

  it("pauses an OPEN posting (open -> paused) and emits a PII-free job_posting.paused (payer actor)", async () => {
    const { svc, emit, transitionOwned } = make(row({ status: "open" }));
    const res = await svc.pauseForPayer(POSTING_ID, PAYER, CTX as never);
    expect(res.status).toBe("paused");
    expect(transitionOwned).toHaveBeenCalledWith(POSTING_ID, PAYER, "open", "paused");
    const arg = emit.mock.calls[0]![0];
    expect(arg.event_name).toBe("job_posting.paused");
    expect(arg.actor).toEqual({ actor_type: "payer", actor_id: PAYER });
    expect(arg.subject).toEqual({ subject_type: "job_posting", subject_id: POSTING_ID });
    expect(arg.payload).toEqual({
      job_posting_id: POSTING_ID,
      previous_status: "open",
      status: "paused",
    });
    assertNoFreeText(arg.payload);
  });

  it("resumes a PAUSED posting (paused -> open) and emits job_posting.resumed", async () => {
    const { svc, emit, transitionOwned } = make(row({ status: "paused" }));
    const res = await svc.resumeForPayer(POSTING_ID, PAYER, CTX as never);
    expect(res.status).toBe("open");
    expect(transitionOwned).toHaveBeenCalledWith(POSTING_ID, PAYER, "paused", "open");
    const arg = emit.mock.calls[0]![0];
    expect(arg.event_name).toBe("job_posting.resumed");
    expect(arg.payload).toEqual({
      job_posting_id: POSTING_ID,
      previous_status: "paused",
      status: "open",
    });
    assertNoFreeText(arg.payload);
  });

  it("409s when pausing a non-open posting (draft) and does not emit", async () => {
    const { svc, emit } = make(row({ status: "draft" }));
    await expect(svc.pauseForPayer(POSTING_ID, PAYER, CTX as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it("409s when resuming a non-paused posting (open) and does not emit", async () => {
    const { svc, emit } = make(row({ status: "open" }));
    await expect(svc.resumeForPayer(POSTING_ID, PAYER, CTX as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it("404s (no-oracle) when the posting is unknown OR another payer's, and does not emit", async () => {
    const { svc, emit } = make(undefined); // findByIdAndPayer → undefined (not-found OR foreign)
    await expect(svc.pauseForPayer(POSTING_ID, PAYER, CTX as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("JobPostingsService.getOne / list", () => {
  it("404s on a missing posting", async () => {
    const { svc } = make(undefined);
    await expect(svc.getOne(POSTING_ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("passes the status filter through to the repository", async () => {
    const { svc, list } = make();
    await svc.list({ status: "open" });
    expect(list).toHaveBeenCalledWith("open");
  });
});

// ---------------------------------------------------------------------------
// DTO guards (Zod) — length caps on all four free-text fields, and the
// worker-visible screen on role_title + description only (org_label and
// location_label stay unscreened). The full screen matrix lives in
// `job-postings.dto.test.ts` (#1823 B3).
// ---------------------------------------------------------------------------
describe("CreateJobPostingSchema PII + length guards", () => {
  const base = {
    created_by: CREATED_BY,
    org_label: ORG,
    role_title: ROLE,
    vacancy_band: "1" as const,
  };

  it("rejects a phone number in the description", () => {
    const r = CreateJobPostingSchema.safeParse({
      ...base,
      description: "Call the supervisor at 9876543210 to apply.",
    });
    expect(r.success).toBe(false);
  });

  it("rejects an email in the description", () => {
    const r = CreateJobPostingSchema.safeParse({
      ...base,
      description: "Send your details to hr@acme.example.com",
    });
    expect(r.success).toBe(false);
  });

  it("ALLOWS a long digit run in org_label (machine model / job code — not screened)", () => {
    const r = CreateJobPostingSchema.safeParse({
      ...base,
      org_label: "Haas VF-2SS 1234567890 Line",
    });
    expect(r.success).toBe(true);
  });

  it("ALLOWS a pincode-like digit run in location_label (not screened)", () => {
    const r = CreateJobPostingSchema.safeParse({
      ...base,
      location_label: "MIDC Bhosari 411026",
    });
    expect(r.success).toBe(true);
  });

  it("rejects an over-length org_label (>200)", () => {
    const r = CreateJobPostingSchema.safeParse({ ...base, org_label: "a".repeat(201) });
    expect(r.success).toBe(false);
  });

  it("rejects an over-length description (>2000)", () => {
    const r = CreateJobPostingSchema.safeParse({ ...base, description: "a".repeat(2001) });
    expect(r.success).toBe(false);
  });

  it("ignores a client-supplied status (not part of the create schema)", () => {
    const parsed = CreateJobPostingSchema.parse({
      ...base,
      status: "open",
    } as unknown as CreateJobPostingDto);
    expect("status" in parsed).toBe(false);
  });
});

describe("UpdateJobPostingSchema status guard", () => {
  it("rejects status='closed' via PATCH (close is a separate endpoint)", () => {
    const r = UpdateJobPostingSchema.safeParse({ status: "closed" });
    expect(r.success).toBe(false);
  });

  it("rejects status='draft' via PATCH (no reopen / un-publish)", () => {
    const r = UpdateJobPostingSchema.safeParse({ status: "draft" });
    expect(r.success).toBe(false);
  });

  it("accepts status='open' (publish)", () => {
    const r = UpdateJobPostingSchema.safeParse({ status: "open" });
    expect(r.success).toBe(true);
  });

  it("rejects an empty patch", () => {
    const r = UpdateJobPostingSchema.safeParse({});
    expect(r.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// PAYER self-serve surface (ADR-0019 / ADR-0022 module 9) — owner-scoped CRUD,
// session payer stamped as owner, payer event actor, no-oracle 404.
// ---------------------------------------------------------------------------
describe("JobPostingsService — payer self-serve (*ForPayer)", () => {
  it("createForPayer stamps the SESSION payer as owner AND created_by, status=draft", async () => {
    const { svc, create, TX } = make();
    await svc.createForPayer(
      PAYER_ID,
      { org_label: ORG, role_title: ROLE, vacancy_band: "2-5" },
      CTX as never,
    );
    // The row is created with payerId = createdBy = the session payer; status draft — on the
    // transaction its `job_posting.created` rides (#1928).
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ payerId: PAYER_ID, createdBy: PAYER_ID, status: "draft" }),
      TX,
    );
  });

  it("createForPayer emits job_posting.created with the PAYER actor, payload PII-free + payer-free", async () => {
    const { svc, emit } = make();
    await svc.createForPayer(
      PAYER_ID,
      { org_label: ORG, role_title: ROLE, location_label: LOCATION, vacancies: 7 },
      CTX as never,
    );
    const arg = emit.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg.event_name).toBe("job_posting.created");
    expect(arg.actor).toEqual({ actor_type: "payer", actor_id: PAYER_ID });
    const payload = arg.payload as Record<string, unknown>;
    // created_by carries the opaque payer id; there is NO payer_id payload key.
    expect(payload.created_by).toBe(PAYER_ID);
    expect(payload).not.toHaveProperty("payer_id");
    assertNoFreeText(payload); // org/role/location free text never leaves the row
  });

  it("listInScope + getOneInScope key the session payer's own scope", async () => {
    const { svc, listByPayer, findByIdAndPayer } = make(row({ payerId: PAYER_ID } as Partial<Row>));
    const scope = await ownScope(PAYER_ID);
    await svc.listInScope(scope, { status: "open" });
    expect(listByPayer).toHaveBeenCalledWith(PAYER_ID, "open");
    await svc.getOneInScope(POSTING_ID, scope);
    expect(findByIdAndPayer).toHaveBeenCalledWith(POSTING_ID, PAYER_ID);
  });

  it("getOneInScope 404s (no-oracle) for an unknown OR another payer's posting", async () => {
    const { svc, findByIdAndPayer } = make();
    findByIdAndPayer.mockResolvedValueOnce(undefined); // not found OR not owned — same result
    await expect(svc.getOneInScope(POSTING_ID, await ownScope(PAYER_ID))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("updateForPayer reads + writes owner-scoped and emits the PAYER actor", async () => {
    const existing = row({ status: "draft", payerId: PAYER_ID } as Partial<Row>);
    const { svc, emit, findByIdAndPayer, updateOwned, update, TX } = make(existing);
    await svc.updateForPayer(POSTING_ID, PAYER_ID, { role_title: "CNC Operator" }, CTX as never);
    expect(findByIdAndPayer).toHaveBeenCalledWith(POSTING_ID, PAYER_ID);
    // #2746 — on the edit's transaction (the RVM review row commits with it).
    expect(updateOwned).toHaveBeenCalledWith(
      POSTING_ID,
      PAYER_ID,
      expect.objectContaining({ roleTitle: "CNC Operator" }),
      TX,
    );
    // The ops (unscoped) update path is NEVER used by the payer surface.
    expect(update).not.toHaveBeenCalled();
    const arg = emit.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg.actor).toEqual({ actor_type: "payer", actor_id: PAYER_ID });
  });

  it("updateForPayer 404s (no-oracle) for a not-owned posting BEFORE any write", async () => {
    const { svc, findByIdAndPayer, updateOwned } = make();
    findByIdAndPayer.mockResolvedValueOnce(undefined);
    await expect(
      svc.updateForPayer(POSTING_ID, PAYER_ID, { role_title: "X" }, CTX as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(updateOwned).not.toHaveBeenCalled();
  });

  it("closeForPayer reads + closes owner-scoped and emits the PAYER actor", async () => {
    const existing = row({ status: "open", payerId: PAYER_ID } as Partial<Row>);
    const { svc, emit, closeOwned, close } = make(existing);
    await svc.closeForPayer(POSTING_ID, PAYER_ID, CTX as never);
    expect(closeOwned).toHaveBeenCalledWith(POSTING_ID, PAYER_ID, "open", expect.any(Date));
    expect(close).not.toHaveBeenCalled(); // never the ops (unscoped) close
    const arg = emit.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg.event_name).toBe("job_posting.closed");
    expect(arg.actor).toEqual({ actor_type: "payer", actor_id: PAYER_ID });
  });

  it("closeForPayer 404s (no-oracle) for a not-owned posting BEFORE any write", async () => {
    const { svc, findByIdAndPayer, closeOwned } = make();
    findByIdAndPayer.mockResolvedValueOnce(undefined);
    await expect(svc.closeForPayer(POSTING_ID, PAYER_ID, CTX as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(closeOwned).not.toHaveBeenCalled();
  });

  it("closeForPayer 409s when the owned row was already closed (concurrent close)", async () => {
    const existing = row({ status: "open", payerId: PAYER_ID } as Partial<Row>);
    const { svc, closeOwned } = make(existing);
    closeOwned.mockResolvedValueOnce(undefined); // guarded update found nothing to close
    await expect(svc.closeForPayer(POSTING_ID, PAYER_ID, CTX as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe("TAX-6 — job-side skill canonicalization (shared id space, ADR-0030)", () => {
  const SKILLS = ["VMC operator", "Fanuc", "VMC operator"]; // dup on purpose

  it("create canonicalizes each phrase and stores DEDUPED vector-assigned ids + the raw phrases", async () => {
    const { svc, create, canonicalize } = make();
    canonicalize
      .mockResolvedValueOnce({ status: "matched", skill_id: "skill_milling", score: 0.9 })
      .mockResolvedValueOnce({ status: "matched", skill_id: "skill_fanuc", score: 0.88 })
      .mockResolvedValueOnce({ status: "matched", skill_id: "skill_milling", score: 0.9 });
    await svc.create(
      {
        created_by: CREATED_BY,
        org_label: ORG,
        role_title: ROLE,
        vacancy_band: "2-5",
        skills: SKILLS,
      } as never,
      CTX as never,
    );
    expect(canonicalize).toHaveBeenCalledTimes(3);
    expect(canonicalize).toHaveBeenCalledWith(
      { phrase: "VMC operator", domain_id: "cnc-machining", lang: "en" },
      CTX,
    );
    // BL-19: ONE trace for the whole fan-out. Every phrase carries the WRITE'S ctx, so a
    // 3-skill posting is three calls under one correlation id rather than three orphans.
    for (const call of canonicalize.mock.calls) expect(call[1]).toEqual(CTX);
    const values = create.mock.calls[0]![0] as Record<string, unknown>;
    expect(values.skillPhrases).toEqual(SKILLS); // poster text kept verbatim
    expect(values.skillIds).toEqual(["skill_milling", "skill_fanuc"]); // deduped, store-assigned only
  });

  it("UNRESOLVED phrases store NO id (SG-3: never free text into matchable fields)", async () => {
    const { svc, create, canonicalize } = make();
    canonicalize.mockResolvedValue({ status: "unresolved", skill_id: null, score: null });
    await svc.create(
      {
        created_by: CREATED_BY,
        org_label: ORG,
        role_title: ROLE,
        vacancy_band: "1",
        skills: ["kharad"],
      } as never,
      CTX as never,
    );
    const values = create.mock.calls[0]![0] as Record<string, unknown>;
    expect(values.skillPhrases).toEqual(["kharad"]);
    expect(values.skillIds).toEqual([]); // no id invented for a miss
  });

  it("an AI-service outage NEVER blocks the posting (best-effort: ids empty, phrases kept)", async () => {
    const { svc, create, canonicalize } = make();
    canonicalize.mockRejectedValue(new Error("ai-service down"));
    await svc.create(
      {
        created_by: CREATED_BY,
        org_label: ORG,
        role_title: ROLE,
        vacancy_band: "1",
        skills: ["milling"],
      } as never,
      CTX as never,
    );
    const values = create.mock.calls[0]![0] as Record<string, unknown>;
    expect(values.skillIds).toEqual([]);
    expect(values.skillPhrases).toEqual(["milling"]); // raw phrase survives (status quo)
  });

  it("update with changed skills re-canonicalizes, patches ids, and emits changed_fields [skills] — names only", async () => {
    const existing = row({ status: "open" } as Partial<Row>);
    const { svc, update, emit, canonicalize } = make(existing);
    canonicalize.mockResolvedValueOnce({
      status: "matched",
      skill_id: "skill_turning",
      score: 0.91,
    });
    await svc.update(POSTING_ID, { skills: ["lathe operation"] } as never, CTX as never);
    const patch = update.mock.calls[0]![1] as Record<string, unknown>;
    expect(patch.skillPhrases).toEqual(["lathe operation"]);
    expect(patch.skillIds).toEqual(["skill_turning"]);
    const arg = emit.mock.calls[0]![0] as { payload: { changed_fields: string[] } };
    expect(arg.payload.changed_fields).toContain("skills");
    // The PHRASE/id values never ride the spine — field NAMES only.
    expect(JSON.stringify(arg)).not.toContain("lathe operation");
    expect(JSON.stringify(arg)).not.toContain("skill_turning");
  });

  it("resending IDENTICAL phrases while stored ids are empty re-canonicalizes (outage backfill, #226 M3)", async () => {
    // Created during an ai-service outage: phrases stored, ids []. Re-PATCHing the SAME
    // skills must be a valid retry (previously 400 'no effective changes' — ids were
    // unbackfillable forever without editing the phrases).
    const existing = row({
      status: "open",
      skillPhrases: ["milling"],
      skillIds: [],
    } as Partial<Row>);
    const { svc, update, canonicalize } = make(existing);
    canonicalize.mockResolvedValueOnce({
      status: "matched",
      skill_id: "skill_milling",
      score: 0.9,
    });
    await svc.update(POSTING_ID, { skills: ["milling"] } as never, CTX as never);
    const patch = update.mock.calls[0]![1] as Record<string, unknown>;
    expect(patch.skillIds).toEqual(["skill_milling"]); // backfilled on retry
  });

  it("resending identical phrases when ids are ALREADY stored is still a no-op 400", async () => {
    const existing = row({
      status: "open",
      skillPhrases: ["milling"],
      skillIds: ["skill_milling"],
    } as Partial<Row>);
    const { svc, canonicalize } = make(existing);
    await expect(
      svc.update(POSTING_ID, { skills: ["milling"] } as never, CTX as never),
    ).rejects.toThrow(/no effective changes/i);
    expect(canonicalize).not.toHaveBeenCalled(); // no wasted round-trips on a true no-op
  });

  // ── Phase 1.5 canonicalizer cutover — which DOMAIN the fan-out anchors to ──
  //
  // Migration 0076 gave `job_postings` its first real domain column and demoted the
  // hardcoded "cnc-machining" anchor to a transitional fallback. Both arms are pinned
  // because the fallback is not dead code: `job_domain_id` is NULLABLE with no backfill,
  // so it is NULL for every posting that exists today and for every posting this API
  // creates. Deleting the fallback would not "use the canonical domain" — it would stop
  // canonicalizing skills on 100% of postings, silently, with no error anywhere.

  it("a posting WITH a canonical job_domain_id canonicalizes against it, not the legacy anchor", async () => {
    const existing = row({ status: "open", jobDomainId: "jd_nco_7223_0100" } as Partial<Row>);
    const { svc, canonicalize } = make(existing);
    canonicalize.mockResolvedValueOnce({
      status: "matched",
      skill_id: "skill_turning",
      score: 0.91,
    });
    await svc.update(POSTING_ID, { skills: ["lathe operation"] } as never, CTX as never);

    // EXACTLY ONE domain rides the contract — sending both is a 400 on the far side.
    expect(canonicalize).toHaveBeenCalledWith(
      { phrase: "lathe operation", job_domain_id: "jd_nco_7223_0100", lang: "en" },
      CTX,
    );
    const sent = canonicalize.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty("domain_id");
  });

  it("a posting with a NULL job_domain_id still uses the transitional legacy anchor", async () => {
    // The state of every row in production. If this regresses to "no domain", the
    // canonicalizer rejects the call and every posting loses its skill ids.
    const existing = row({ status: "open", jobDomainId: null } as Partial<Row>);
    const { svc, canonicalize } = make(existing);
    canonicalize.mockResolvedValueOnce({ status: "matched", skill_id: "skill_x", score: 0.9 });
    await svc.update(POSTING_ID, { skills: ["lathe operation"] } as never, CTX as never);

    expect(canonicalize).toHaveBeenCalledWith(
      { phrase: "lathe operation", domain_id: "cnc-machining", lang: "en" },
      CTX,
    );
    const sent = canonicalize.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty("job_domain_id");
  });

  it("the payer edit path reads the domain from the CALLER'S OWN posting, never the body", async () => {
    // Authorization discipline: the domain comes from the owner-scoped read
    // (`findByIdAndPayer`), so a payer cannot canonicalize against someone else's trade
    // by putting an id in the request body — the DTO has no such field at all.
    const existing = row({ status: "open", jobDomainId: "jd_nco_7212_0301" } as Partial<Row>);
    const { svc, canonicalize } = make(existing);
    canonicalize.mockResolvedValueOnce({ status: "matched", skill_id: "skill_weld", score: 0.9 });
    await svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { skills: ["gas welding"], job_domain_id: "jd_attacker_supplied" } as never,
      CTX as never,
    );

    expect(canonicalize).toHaveBeenCalledWith(
      { phrase: "gas welding", job_domain_id: "jd_nco_7212_0301", lang: "en" },
      CTX,
    );
  });

  it("CREATE has no posting yet, so it anchors to the legacy domain (unchanged)", async () => {
    // Pinned separately from the update path: neither create DTO accepts a domain and
    // nothing in this module writes the column, so create can only ever take the
    // fallback. When the payer flow starts capturing a domain, THIS is the test that
    // should change.
    const { svc, canonicalize } = make();
    await svc.create(
      { created_by: CREATED_BY, org_label: ORG, role_title: ROLE, skills: ["milling"] } as never,
      CTX as never,
    );
    expect(canonicalize).toHaveBeenCalledWith(
      { phrase: "milling", domain_id: "cnc-machining", lang: "en" },
      CTX,
    );
  });
});

describe("JobPostingsService — ops verification (job_posting.verification_updated)", () => {
  it("verify sets verification_status='verified', flips `verified`, and emits the transition", async () => {
    const d = make(row({ verificationStatus: "unverified" }));

    const result = await d.svc.verify(POSTING_ID, CTX as never);

    expect(result.verification_status).toBe("verified");
    expect(result.verified).toBe(true);
    expect(d.update).toHaveBeenCalledWith(
      POSTING_ID,
      expect.objectContaining({ verificationStatus: "verified" }),
    );
    const ev = d.emit.mock.calls.at(-1)![0];
    expect(ev.event_name).toBe("job_posting.verification_updated");
    expect(ev.subject).toMatchObject({ subject_type: "job_posting", subject_id: POSTING_ID });
    expect(ev.payload).toMatchObject({
      job_posting_id: POSTING_ID,
      verification_status: "verified",
      previous_status: "unverified",
    });
    // PII-free: no free-text value ever rides the payload.
    const payloadStr = JSON.stringify(ev.payload);
    for (const t of FREE_TEXT) expect(payloadStr).not.toContain(t);
  });

  it("reject sets verification_status='rejected' and emits the transition", async () => {
    const d = make(row({ verificationStatus: "unverified" }));

    const result = await d.svc.reject(POSTING_ID, CTX as never);

    expect(result.verification_status).toBe("rejected");
    expect(result.verified).toBe(false);
    const ev = d.emit.mock.calls.at(-1)![0];
    expect(ev.payload).toMatchObject({
      verification_status: "rejected",
      previous_status: "unverified",
    });
  });

  it("is IDEMPOTENT: re-verifying an already-verified posting writes nothing and emits nothing", async () => {
    const d = make(row({ verificationStatus: "verified" }));

    const result = await d.svc.verify(POSTING_ID, CTX as never);

    expect(result.verification_status).toBe("verified");
    expect(d.update).not.toHaveBeenCalled();
    expect(d.emit).not.toHaveBeenCalled();
  });

  it("404s an unknown posting", async () => {
    const d = make(); // findById → undefined

    await expect(d.svc.verify(POSTING_ID, CTX as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(d.emit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #1645 / #1646 / #1648 — the create path used to accept 7 keys and answer 201.
//
// The payer app has been sending city, pay_min, pay_max, shift, needed_by,
// match_skill_ids and unticked_related_ids in the same body since Matching V1, and Zod
// stripped all seven. With `match_skill_ids` gone the row's `match_skill_ids` stayed [],
// so at publish `materializeIfNeeded` saw an empty list, returned early, `job_reach` got
// no rows, and THE POSTING REACHED NO WORKER — while the company saw a success state and
// a live posting. #1646 adds the card content (area / experience / benefits /
// requirements) that no route could write at all, and #1648 the pay-type claim.
// ---------------------------------------------------------------------------
describe("#1645/#1646/#1648 — create persists everything the payer sent", () => {
  /** Exactly the body the Flutter payer client builds (http_payer_api_client.dart). */
  const PAYER_BODY = {
    org_label: ORG,
    role_title: ROLE,
    vacancy_band: "2-5" as const,
    city: "Pune",
    area: "Chakan",
    pay_min: 18000,
    pay_max: 25000,
    pay_type: "in_hand" as const,
    min_experience_years: 2,
    max_experience_years: 5,
    shift: "night" as const,
    needed_by: "immediate" as const,
    benefits: ["PF + ESI"],
    requirements: ["Fanuc control"],
    match_skill_ids: ["mskill_vmc_operator"],
    unticked_related_ids: ["mskill_cnc_turner"],
  };

  it("the payer create SCHEMA no longer strips a single field the app sends", () => {
    const parsed = PayerCreateJobPostingSchema.safeParse(PAYER_BODY);
    expect(parsed.success).toBe(true);
    // Key-for-key, not a spot check: the bug was silent STRIPPING, so what matters is
    // that nothing the client sent went missing between the body and the parsed DTO.
    expect(Object.keys(parsed.data!).sort()).toEqual(Object.keys(PAYER_BODY).sort());
  });

  it("writes every one of them to the row (the P0: they reached no column before)", async () => {
    const d = make();
    await d.svc.createForPayer(PAYER_ID, PAYER_BODY as never, CTX as never);

    const stored = d.create.mock.calls[0]![0] as Record<string, unknown>;
    expect(stored).toMatchObject({
      city: "Pune",
      area: "Chakan",
      payMin: 18000,
      payMax: 25000,
      payType: "in_hand",
      minExperienceYears: 2,
      maxExperienceYears: 5,
      shift: "night",
      neededBy: "immediate",
      benefits: ["PF + ESI"],
      requirements: ["Fanuc control"],
      matchSkillIds: ["mskill_vmc_operator"],
      untickedRelatedIds: ["mskill_cnc_turner"],
    });
    // The RESOLVED reach set is still never written by a create: a draft reaches nobody,
    // and `reach_skill_ids` belongs to `PublishReachService` alone (Policy 10).
    expect("reachSkillIds" in stored).toBe(false);
  });

  it("a create carrying match_skill_ids is what makes the posting MATERIALIZE at publish", async () => {
    // The whole causal chain of #1645 in one test: create stores the ids, the publish
    // PATCH carries NO skills of its own, and the reach is still materialized from what
    // the row has been holding since the create. Before this batch the stored list was
    // empty, `materializeIfNeeded` returned early, and `job_reach` got no rows.
    // A company may publish only a 16-trade posting (#2635), so this one names VMC.
    const draft = row({ status: "draft", untickedRelatedIds: ["mskill_cnc_turner"] });
    const d = make(draft);
    d.findByIdAndPayer.mockResolvedValue({
      ...toApi(draft),
      payer_id: PAYER_ID,
      role_kind: "vmc_milling",
      match_skill_ids: ["mskill_vmc_operator"],
    });
    d.updateOwned.mockResolvedValue({
      ...toApi(row({ status: "open", untickedRelatedIds: ["mskill_cnc_turner"] })),
      payer_id: PAYER_ID,
      role_kind: "vmc_milling",
      match_skill_ids: ["mskill_vmc_operator"],
    });

    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never);

    expect(d.materializeReach).toHaveBeenCalledTimes(1);
    const [postingId, input] = d.materializeReach.mock.calls[0]! as [
      string,
      { matchSkillIds: string[]; untickedIds: string[]; trigger: string; roleKind: string },
    ];
    expect(postingId).toBe(POSTING_ID);
    expect(input.matchSkillIds).toEqual(["mskill_vmc_operator"]);
    expect(input.trigger).toBe("publish");
    // The trade rides into the reach step, which scopes the set to it (#2635).
    expect(input.roleKind).toBe("vmc_milling");
    // AND THE UNTICKS SURVIVED create -> publish. This PATCH sent none; before 0121 they
    // existed only as a PATCH body value, so a create-time untick evaporated and the reach
    // silently widened past what the payer chose.
    expect(input.untickedIds).toEqual(["mskill_cnc_turner"]);
  });

  it("MUTATION CHECK: with no stored match skills the publish materializes an EMPTY set", async () => {
    // The inverse of the test above, and what makes it evidence rather than a coincidence.
    // `materialize` still runs once on a publish (so the E13 alert can fire) with the EMPTY
    // stored list: this service invents no skills. The only addition is the trade's own base
    // skill, and that is the reach step's scoping (#2635, `MatchSkillsService`), not this one.
    const draft = row({ status: "draft" });
    const d = make(draft);
    d.findByIdAndPayer.mockResolvedValue({
      ...toApi(draft),
      payer_id: PAYER_ID,
      role_kind: "vmc_milling",
    });
    d.updateOwned.mockResolvedValue({
      ...toApi(row({ status: "open" })),
      payer_id: PAYER_ID,
      role_kind: "vmc_milling",
    });

    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never);

    const [, input] = d.materializeReach.mock.calls[0]! as [
      string,
      { matchSkillIds: string[]; roleKind: string },
    ];
    expect(input.matchSkillIds).toEqual([]);
    expect(input.roleKind).toBe("vmc_milling");
  });

  it("400s an unknown match skill id AT CREATE, not at publish", async () => {
    // Closed-set membership lives in `MatchSkillsService` (the vocabulary and the runtime
    // cap live there, not in a second Zod copy). Running it at create means a typo is a
    // 400 on the form the payer is looking at, rather than a 400 at publish against a
    // draft they have already moved on from.
    const d = make();
    d.resolveForPublish.mockRejectedValue(new BadRequestException("unknown match skill id(s)"));

    await expect(
      d.svc.createForPayer(
        PAYER_ID,
        { ...PAYER_BODY, match_skill_ids: ["mskill_not_a_real_skill"] } as never,
        CTX as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    // ...and NOTHING was written. A create that cannot name valid skills must not leave a
    // half-built posting behind.
    expect(d.create).not.toHaveBeenCalled();
    expect(d.emit).not.toHaveBeenCalled();
  });

  it("a create that names no skills does not call the resolver at all", async () => {
    // Vacuity guard for the test above: if `resolveForPublish` ran unconditionally, the
    // rejection case would prove nothing about `match_skill_ids` being the trigger.
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      { org_label: ORG, role_title: ROLE, vacancy_band: "1" } as never,
      CTX as never,
    );
    expect(d.resolveForPublish).not.toHaveBeenCalled();
    expect(d.create).toHaveBeenCalledOnce();
  });

  it("omitted fields store NULL, never a fabricated default (pay_type especially)", async () => {
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      { org_label: ORG, role_title: ROLE, vacancy_band: "1" } as never,
      CTX as never,
    );
    const stored = d.create.mock.calls[0]![0] as Record<string, unknown>;
    // `pay_type` is the one that matters most: NULL means "the poster did not state it"
    // and the card then shows the band with NO pay-type pill. Defaulting it to `gross`
    // would make the platform assert a net-vs-gross claim nobody made — which is the
    // dishonesty #1648 exists to end, not a convenience.
    expect(stored.payType).toBeNull();
    expect(stored.city).toBeNull();
    expect(stored.area).toBeNull();
    // jsonb with no DB default: NULL is honest absence, distinguishable from an empty list.
    expect(stored.benefits).toBeNull();
    expect(stored.requirements).toBeNull();
    // The two skill columns DO default to [] in the DB, so the insert mirrors that.
    expect(stored.matchSkillIds).toEqual([]);
    expect(stored.untickedRelatedIds).toEqual([]);
  });

  it("the ops create takes the same fields — one entity, not two create paths", async () => {
    const d = make();
    await d.svc.create({ ...PAYER_BODY, created_by: CREATED_BY } as never, CTX as never);
    expect(d.create.mock.calls[0]![0]).toMatchObject({
      city: "Pune",
      payType: "in_hand",
      matchSkillIds: ["mskill_vmc_operator"],
      benefits: ["PF + ESI"],
    });
  });
});

describe("#1646/#1648 — the update path reports the new fields as changed KEYS", () => {
  it("emits area / experience / pay_type / benefits / requirements as keys, never values", async () => {
    const current = row({ status: "open" });
    const d = make(current);
    d.update.mockResolvedValue(toApi(row({ status: "open" })));

    await d.svc.update(
      POSTING_ID,
      {
        area: "Chakan",
        min_experience_years: 2,
        max_experience_years: 5,
        pay_type: "gross",
        benefits: ["Canteen"],
        requirements: ["ITI"],
      } as never,
      CTX as never,
    );

    const arg = d.emit.mock.calls[0]![0];
    expect(arg.event_name).toBe("job_posting.updated");
    expect([...arg.payload.changed_fields].sort()).toEqual(
      ["area", "benefits", "experience", "pay_type", "requirements"].sort(),
    );
    // ONE key for the whole experience window, exactly as `pay_band` is one key for
    // pay_min+pay_max: the window is a single editorial act, and two keys would tell a
    // reader which END of the range the payer moved.
    expect(arg.payload.changed_fields).not.toContain("min_experience_years");
    // The screened free text itself never enters the payload.
    expect(JSON.stringify(arg.payload)).not.toContain("Chakan");
    expect(JSON.stringify(arg.payload)).not.toContain("Canteen");
    assertNoFreeText(arg.payload);
  });

  it("rejects a ONE-SIDED pay edit that would invert the stored band", async () => {
    // The DTO refines can only compare two values that arrived together. A patch carrying
    // `pay_max` alone has to be checked against the ROW, and the service is the only place
    // that can see it.
    const current = row({ status: "open" });
    const d = make(current);
    d.findById.mockResolvedValue({ ...toApi(current), pay_min: 20000, pay_max: 30000 });

    await expect(
      d.svc.update(POSTING_ID, { pay_max: 15000 } as never, CTX as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(d.update).not.toHaveBeenCalled();
  });

  it("rejects a ONE-SIDED experience edit that would invert the stored window", async () => {
    const current = row({ status: "open" });
    const d = make(current);
    d.findById.mockResolvedValue({
      ...toApi(current),
      min_experience_years: 5,
      max_experience_years: 8,
    });

    await expect(
      d.svc.update(POSTING_ID, { max_experience_years: 2 } as never, CTX as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(d.update).not.toHaveBeenCalled();
  });

  it("a benefits list stated as EMPTY is a change from NULL (not-stated is not empty)", async () => {
    const current = row({ status: "open" });
    const d = make(current);
    d.findById.mockResolvedValue({ ...toApi(current), benefits: null });
    d.update.mockResolvedValue(toApi(row({ status: "open" })));

    await d.svc.update(POSTING_ID, { benefits: [] } as never, CTX as never);

    expect(d.update.mock.calls[0]![1]).toMatchObject({ benefits: [] });
    expect(d.emit.mock.calls[0]![0].payload.changed_fields).toContain("benefits");
  });
});

// ---------------------------------------------------------------------------
// #1652 — a PATCH could SET a field but never UNSET one. Every key was
// `<type>.optional()` and the service applied a key only when `!== undefined`, so a payer
// who set a pay band, a shift or a city by mistake could only overwrite it with a
// different wrong value. On the worker card that left a wage the employer no longer stood
// behind on screen indefinitely.
//
// Owner ruling (2026-09-22): a `clear: [...]` LIST, not an accepted `null`.
// ---------------------------------------------------------------------------
describe("#1652 — clearing a posting field", () => {
  /** A posting with every clearable field actually SET, so a clear has something to remove. */
  function populated() {
    const current = row({ status: "open" });
    const d = make(current);
    const full = {
      ...toApi(current),
      city: "Pune",
      area: "Chakan",
      pay_min: 18000,
      pay_max: 25000,
      pay_type: "in_hand" as const,
      min_experience_years: 2,
      max_experience_years: 5,
      shift: "night" as const,
      needed_by: "immediate" as const,
      benefits: ["PF + ESI"],
      requirements: ["Fanuc control"],
      description: DESC,
      location_label: LOCATION,
    };
    d.findById.mockResolvedValue(full);
    d.update.mockResolvedValue(full);
    return { d, full };
  }

  it("writes NULL for every cleared field", async () => {
    const { d } = populated();
    await d.svc.update(
      POSTING_ID,
      { clear: ["city", "shift", "pay_type", "description", "needed_by"] } as never,
      CTX as never,
    );
    expect(d.update.mock.calls[0]![1]).toMatchObject({
      city: null,
      shift: null,
      payType: null,
      description: null,
      neededBy: null,
    });
  });

  it("VACUITY GUARD: the fields it cleared were genuinely set beforehand", async () => {
    // A NULL in the patch proves nothing if the row was already NULL — the assertion
    // above would pass against an empty posting for the wrong reason.
    const { full } = populated();
    expect(full.city).not.toBeNull();
    expect(full.shift).not.toBeNull();
    expect(full.pay_type).not.toBeNull();
    expect(full.description).not.toBeNull();
    expect(full.needed_by).not.toBeNull();
  });

  it("reports the cleared fields on changed_fields, by KEY", async () => {
    const { d } = populated();
    await d.svc.update(POSTING_ID, { clear: ["city", "area", "shift"] } as never, CTX as never);
    const arg = d.emit.mock.calls[0]![0];
    expect([...arg.payload.changed_fields].sort()).toEqual(["area", "city", "shift"].sort());
    assertNoFreeText(arg.payload);
  });

  it("clearing ONE end of the pay band is legal and keeps the other end", async () => {
    // THE CASE THE ISSUE ASKS FOR, and the one the `??` ordering check would have broken:
    // a cleared field sits in the patch as an explicit null, and `patch.payMin ??
    // current.pay_min` would read it as "not supplied" and validate against the pay_min
    // that is about to disappear.
    const { d } = populated();
    await d.svc.update(POSTING_ID, { clear: ["pay_min"] } as never, CTX as never);
    const patch = d.update.mock.calls[0]![1] as Record<string, unknown>;
    expect(patch.payMin).toBeNull();
    expect("payMax" in patch).toBe(false); // untouched, still 25000
    expect(d.emit.mock.calls[0]![0].payload.changed_fields).toContain("pay_band");
  });

  it("clearing pay_min while SETTING a lower pay_max is still legal", async () => {
    // Stored band is 18000-25000. Clearing the floor and lowering the ceiling to 9000 is
    // fine — there is no floor left to violate. Under the old `??` this would have been
    // compared against 18000 and rejected.
    const { d } = populated();
    await d.svc.update(POSTING_ID, { pay_max: 9000, clear: ["pay_min"] } as never, CTX as never);
    expect(d.update.mock.calls[0]![1]).toMatchObject({ payMin: null, payMax: 9000 });
  });

  it("still rejects an edit that would invert a band it did NOT clear", async () => {
    // The mutation-proof for the test above: the ordering check must still BITE.
    const { d } = populated();
    await expect(
      d.svc.update(POSTING_ID, { pay_max: 9000 } as never, CTX as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(d.update).not.toHaveBeenCalled();
  });

  it("clearing a field that is ALREADY null is not a change", async () => {
    const d = make(row({ status: "open" })); // fixture has city/shift null
    await expect(
      d.svc.update(POSTING_ID, { clear: ["city"] } as never, CTX as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(d.update).not.toHaveBeenCalled();
    expect(d.emit).not.toHaveBeenCalled();
  });

  it("clearing benefits stores NULL, which is NOT the same as an empty list", async () => {
    // `[]` = "the poster stated no benefits"; NULL = "the poster never said". Both columns
    // have no DB default precisely so the client can tell them apart.
    const { d } = populated();
    await d.svc.update(POSTING_ID, { clear: ["benefits"] } as never, CTX as never);
    expect(d.update.mock.calls[0]![1]).toMatchObject({ benefits: null });

    const d2 = populated().d;
    await d2.svc.update(POSTING_ID, { benefits: [] } as never, CTX as never);
    expect(d2.update.mock.calls[0]![1]).toMatchObject({ benefits: [] });
  });
});

describe("#1652 — the clear CONTRACT", () => {
  it("rejects a field that is both SET and CLEARED", () => {
    const r = UpdateJobPostingSchema.safeParse({ pay_min: 5000, clear: ["pay_min"] });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain("both set and cleared");
  });

  it("allows setting one field while clearing a DIFFERENT one", () => {
    expect(UpdateJobPostingSchema.safeParse({ pay_min: 5000, clear: ["shift"] }).success).toBe(
      true,
    );
  });

  it("rejects a name that is not a clearable column", () => {
    // Closed set, never a free string: `clear` must be unable to reach a NOT NULL column.
    for (const name of ["org_label", "role_title", "vacancy_band", "status", "reach_skill_ids"]) {
      expect(UpdateJobPostingSchema.safeParse({ clear: [name] }).success, name).toBe(false);
    }
  });

  it("rejects an EMPTY clear list (it expresses nothing)", () => {
    expect(UpdateJobPostingSchema.safeParse({ clear: [] }).success).toBe(false);
  });

  it("accepts `clear` as the ONLY key — clearing IS an edit", () => {
    expect(UpdateJobPostingSchema.safeParse({ clear: ["shift"] }).success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Migration 0131 — the posting's ROLE (ADR-0036 addendum 2026-09-29). One of the 21 declared
// kinds, picked by the payer. It is stored, echoed, evented by KEY on update and by VALUE on
// create (a closed, PII-free enum). Since #2635 a role that is one of the 16 postable trades
// BOUNDS the match set (its base skill always, nothing outside the trade); any other role is
// still display-only.
// ---------------------------------------------------------------------------
describe("migration 0131 — role_kind on the posting routes", () => {
  it("create stores the role and puts it on job_posting.created", async () => {
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      { org_label: ORG, role_title: ROLE, vacancy_band: "1", role_kind: "welder" } as never,
      CTX as never,
    );
    expect(d.create.mock.calls[0]![0]).toMatchObject({ roleKind: "welder" });
    const payload = d.emit.mock.calls[0]![0].payload as Record<string, unknown>;
    expect(payload.role_kind).toBe("welder");
    assertNoFreeText(payload);
  });

  it("the ops create takes it too — one entity, not two create paths", async () => {
    const d = make();
    await d.svc.create(
      {
        created_by: CREATED_BY,
        org_label: ORG,
        role_title: ROLE,
        vacancy_band: "1",
        role_kind: "fitter",
      } as never,
      CTX as never,
    );
    expect(d.create.mock.calls[0]![0]).toMatchObject({ roleKind: "fitter" });
    expect(d.emit.mock.calls[0]![0].payload.role_kind).toBe("fitter");
  });

  it("an omitted role stores NULL and events null — never a guessed role", async () => {
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      { org_label: ORG, role_title: ROLE, vacancy_band: "1" } as never,
      CTX as never,
    );
    expect(d.create.mock.calls[0]![0]).toMatchObject({ roleKind: null });
    expect(d.emit.mock.calls[0]![0].payload.role_kind).toBeNull();
  });

  it("#2635 — a 16-trade role alone stores its trade's base skill, validated, and no reach", async () => {
    // Matching runs only for the 16 trades, so naming one IS a match input: the trade's own
    // skill is always in the set, and it goes through the same closed-set + cap check.
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      { org_label: ORG, role_title: ROLE, vacancy_band: "1", role_kind: "welder" } as never,
      CTX as never,
    );
    expect(d.resolveForPublish).toHaveBeenCalledWith([], [], { roleKind: "welder" });
    const stored = d.create.mock.calls[0]![0] as Record<string, unknown>;
    expect(stored.matchSkillIds).toEqual(["mskill_welder"]);
    expect(stored.jobDomainId).toBeUndefined();
    expect("reachSkillIds" in stored).toBe(false);
  });

  it("a role OUTSIDE the posting catalogue is still never a match input — no resolver call, no skills", async () => {
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      {
        org_label: ORG,
        role_title: ROLE,
        vacancy_band: "1",
        role_kind: "mould_die_maker",
      } as never,
      CTX as never,
    );
    expect(d.resolveForPublish).not.toHaveBeenCalled();
    const stored = d.create.mock.calls[0]![0] as Record<string, unknown>;
    expect(stored.matchSkillIds).toEqual([]);
  });

  it('an update reports changed_fields ["role_kind"] — the KEY, never the value', async () => {
    const d = make(row({ status: "open" }));
    await d.svc.update(POSTING_ID, { role_kind: "welder" } as never, CTX as never);

    expect(d.update.mock.calls[0]![1]).toMatchObject({ roleKind: "welder" });
    const arg = d.emit.mock.calls[0]![0];
    expect(arg.event_name).toBe("job_posting.updated");
    expect(arg.payload.changed_fields).toEqual(["role_kind"]);
    expect(JSON.stringify(arg.payload)).not.toContain("welder");
  });

  it("a role change is its OWN key — never reported as a match_skills change", async () => {
    // A reader of the spine must be able to tell "the reach inputs moved" from "the display
    // role moved". Folding them would make every role edit look like a reach edit.
    const d = make(row({ status: "open" }));
    await d.svc.update(POSTING_ID, { role_kind: "welder" } as never, CTX as never);
    expect(d.emit.mock.calls[0]![0].payload.changed_fields).not.toContain("match_skills");
  });

  it("#2635 — moving an OPEN posting into a 16 trade rebuilds its reach, scoped to that trade", async () => {
    // The match set of a 16-trade posting follows its trade, so a live posting that changes
    // trade must stop reaching the old trade's workers even though the edit sent no skills.
    const d = make(row({ status: "open" }));
    await d.svc.update(POSTING_ID, { role_kind: "welder" } as never, CTX as never);
    expect(d.materializeReach).toHaveBeenCalledTimes(1);
    const [, input] = d.materializeReach.mock.calls[0]! as [
      string,
      { trigger: string; roleKind: string },
    ];
    expect(input.trigger).toBe("edit");
    expect(input.roleKind).toBe("welder");
  });

  it("…while a role change between two roles outside the catalogue still moves no reach", async () => {
    const d = make(row({ status: "open" }));
    await d.svc.update(
      POSTING_ID,
      { role_kind: "mould_die_maker" } as never,
      CTX as never,
    );
    expect(d.materializeReach).not.toHaveBeenCalled();
  });

  it("the payer update path carries it the same way", async () => {
    const d = make(row({ status: "draft" }));
    await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { role_kind: "cam_programmer" } as never,
      CTX as never,
    );
    expect(d.updateOwned.mock.calls[0]![2]).toMatchObject({ roleKind: "cam_programmer" });
    expect(d.emit.mock.calls[0]![0].payload.changed_fields).toEqual(["role_kind"]);
  });

  it('clear: ["role_kind"] stores NULL and reports the key', async () => {
    const d = make(row({ status: "open", roleKind: "welder" }));
    await d.svc.update(POSTING_ID, { clear: ["role_kind"] } as never, CTX as never);
    expect(d.update.mock.calls[0]![1]).toMatchObject({ roleKind: null });
    expect(d.emit.mock.calls[0]![0].payload.changed_fields).toEqual(["role_kind"]);
  });

  it("VACUITY GUARD: the clear case above started from a real role", () => {
    expect(toApi(row({ roleKind: "welder" })).role_kind).toBe("welder");
  });

  it("re-sending the SAME role is no change — 400, no write, no event", async () => {
    const d = make(row({ status: "open", roleKind: "welder" }));
    await expect(
      d.svc.update(POSTING_ID, { role_kind: "welder" } as never, CTX as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(d.update).not.toHaveBeenCalled();
    expect(d.emit).not.toHaveBeenCalled();
  });

  it("clearing a role that is ALREADY null is no change either", async () => {
    const d = make(row({ status: "open" }));
    await expect(
      d.svc.update(POSTING_ID, { clear: ["role_kind"] } as never, CTX as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(d.update).not.toHaveBeenCalled();
  });
});

describe("migration 0131 — the role_kind CONTRACT on the posting DTOs", () => {
  const BASE = { org_label: ORG, role_title: ROLE, vacancy_band: "1" };

  it.each(TRADE_FORM_KINDS_ALL)("accepts %s on create and update — all 21 are postable", (kind) => {
    expect(PayerCreateJobPostingSchema.safeParse({ ...BASE, role_kind: kind }).success).toBe(true);
    expect(UpdateJobPostingSchema.safeParse({ role_kind: kind }).success).toBe(true);
  });

  it("a parsed create keeps the role — the schema does not strip it", () => {
    const parsed = PayerCreateJobPostingSchema.parse({ ...BASE, role_kind: "welder" });
    expect(parsed.role_kind).toBe("welder");
    const ops = CreateJobPostingSchema.parse({
      ...BASE,
      created_by: CREATED_BY,
      role_kind: "welder",
    });
    expect(ops.role_kind).toBe("welder");
  });

  it("rejects anything outside the 21 — a trade key, a label, free text", () => {
    for (const bad of ["cnc_operator", "Welder", "welder ", "Ramesh 9876543210", ""]) {
      expect(PayerCreateJobPostingSchema.safeParse({ ...BASE, role_kind: bad }).success, bad).toBe(
        false,
      );
      expect(UpdateJobPostingSchema.safeParse({ role_kind: bad }).success, bad).toBe(false);
    }
  });

  it("rejects an explicit null — unsetting is `clear`, never a stray null (#1652)", () => {
    expect(PayerCreateJobPostingSchema.safeParse({ ...BASE, role_kind: null }).success).toBe(false);
    expect(UpdateJobPostingSchema.safeParse({ role_kind: null }).success).toBe(false);
  });

  it("role_kind is a clearable name, and SET + CLEAR of it is a 400", () => {
    expect(UpdateJobPostingSchema.safeParse({ clear: ["role_kind"] }).success).toBe(true);
    const both = UpdateJobPostingSchema.safeParse({ role_kind: "welder", clear: ["role_kind"] });
    expect(both.success).toBe(false);
    expect(JSON.stringify(both.error?.issues)).toContain("both set and cleared");
  });
});

describe("ADR-0050 §4.3 — the ops write fences refuse an agency TWIN with one identical 409", () => {
  const twin = () => make(row({ status: "open", syncSource: "agency_job" }));

  it.each([
    [
      "update",
      (d: ReturnType<typeof make>) =>
        d.svc.update(POSTING_ID, { role_title: "X" } as never, CTX as never),
    ],
    ["close", (d: ReturnType<typeof make>) => d.svc.close(POSTING_ID, CTX as never)],
    ["verify", (d: ReturnType<typeof make>) => d.svc.verify(POSTING_ID, CTX as never)],
    ["reject", (d: ReturnType<typeof make>) => d.svc.reject(POSTING_ID, CTX as never)],
    [
      "ops widen",
      (d: ReturnType<typeof make>) =>
        d.svc.opsWidenReach(POSTING_ID, ["mskill_cnc_turner"], CREATED_BY, CTX as never),
    ],
  ] as const)("%s → 409, nothing written, nothing emitted", async (_name, act) => {
    const d = twin();
    const err = await act(d).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as Error).message).toBe(AGENCY_TWIN_READ_ONLY_MESSAGE);
    expect(d.update).not.toHaveBeenCalled();
    expect(d.close).not.toHaveBeenCalled();
    expect(d.opsWiden).not.toHaveBeenCalled();
    expect(d.emit).not.toHaveBeenCalled();
  });

  it("a NATIVE posting is unaffected (vacuity guard: the same calls go through)", async () => {
    const d = make(row({ status: "open" }));
    await d.svc.verify(POSTING_ID, CTX as never);
    expect(d.update).toHaveBeenCalledTimes(1);
    await d.svc.opsWidenReach(POSTING_ID, ["mskill_cnc_turner"], CREATED_BY, CTX as never);
    expect(d.opsWiden).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// ADR-0053 (PAY-DB-01) P2a — the payer path is keyed by the TENANT, the event by the LOGIN.
// The REAL resolver over an in-memory membership table; the repository fakes below honour the
// tenant key they are handed exactly as their WHERE does (`id = $1 AND payer_id = $2`).
// ---------------------------------------------------------------------------
describe("ADR-0053 P2a — JobPostingsService's payer path follows the TENANT", () => {
  const ANCHOR = PAYER_ID;
  const MEMBER = "66666666-6666-4666-8666-666666666666";
  const OUTSIDER = "77777777-7777-4777-8777-777777777777";
  const TEAM = [{ anchor: ANCHOR, members: [MEMBER] }];
  const ON = { PAYER_ORG_TENANCY_MODE: "on" } as unknown as ServerConfig;
  const DTO = { org_label: ORG, role_title: ROLE, vacancy_band: "2-5" as const };

  /** The ANCHOR's posting, behind owner-scoped fakes that match only the anchor's key. */
  function teamWorld(status: Row["status"], tenancy: PayerTenantScopeService) {
    const owned = (patch: Partial<Row> = {}) =>
      toApi(row({ status, ...patch, payerId: ANCHOR } as Partial<Row>));
    const d = make(row({ status }), { tenancy });
    d.findByIdAndPayer.mockImplementation(async (_id: string, tenant: string) =>
      tenant === ANCHOR ? owned() : undefined,
    );
    d.updateOwned.mockImplementation(async (_id: string, tenant: string, patch: Partial<Row>) =>
      tenant === ANCHOR ? owned(patch) : undefined,
    );
    d.closeOwned.mockImplementation(async (_id: string, tenant: string) =>
      tenant === ANCHOR ? owned({ status: "closed" }) : undefined,
    );
    d.transitionOwned.mockImplementation(
      async (_id: string, tenant: string, from: Row["status"], to: Row["status"]) =>
        tenant === ANCHOR && from === status ? owned({ status: to }) : undefined,
    );
    return { ...d, resolve: vi.spyOn(tenancy, "resolve") };
  }

  const actorsOf = (emit: ReturnType<typeof vi.fn>) =>
    emit.mock.calls.map((c) => (c[0] as { actor: unknown }).actor);

  it("on: a teammate's create is the ORG's row — payer_id = the anchor; created_by and the event actor = the login", async () => {
    const d = make(undefined, { tenancy: resolverOver(ON, TEAM) });
    await d.svc.createForPayer(MEMBER, DTO, CTX as never);
    expect(d.create).toHaveBeenCalledWith(
      expect.objectContaining({ payerId: ANCHOR, createdBy: MEMBER, status: "draft" }),
      d.TX,
    );
    const arg = d.emit.mock.calls[0]![0] as { actor: unknown; payload: Record<string, unknown> };
    expect(arg.actor).toEqual({ actor_type: "payer", actor_id: MEMBER });
    expect(arg.payload.created_by).toBe(MEMBER);
    expect(arg.payload).not.toHaveProperty("payer_id"); // no event schema change (ADR-0053 §7)
  });

  it("on: createInScope (the chat publish's seam) stamps the scope it is handed and resolves nothing itself", async () => {
    const tenancy = resolverOver(ON, TEAM);
    const scope = await tenancy.resolve(MEMBER);
    const d = make(undefined, { tenancy });
    const resolve = vi.spyOn(tenancy, "resolve");
    await d.svc.createInScope(scope, DTO, CTX as never);
    expect(resolve).not.toHaveBeenCalled();
    expect(d.create).toHaveBeenCalledWith(
      expect.objectContaining({ payerId: ANCHOR, createdBy: MEMBER }),
      d.TX,
    );
  });

  it("on: a teammate lists and reads under the ANCHOR's key", async () => {
    const tenancy = resolverOver(ON, TEAM);
    const d = teamWorld("open", tenancy);
    const scope = await tenancy.resolve(MEMBER);
    await d.svc.listInScope(scope, { status: "open" });
    expect(d.listByPayer).toHaveBeenCalledWith(ANCHOR, "open");
    await expect(d.svc.getOneInScope(POSTING_ID, scope)).resolves.toMatchObject({
      id: POSTING_ID,
    });
    expect(d.findByIdAndPayer).toHaveBeenCalledWith(POSTING_ID, ANCHOR);
  });

  it("on: a teammate's edit, close, pause and resume write under the ANCHOR's key; every event names the LOGIN", async () => {
    const tenancy = resolverOver(ON, TEAM);
    const draft = teamWorld("draft", tenancy);
    await draft.svc.updateForPayer(
      POSTING_ID,
      MEMBER,
      { role_title: "CNC Operator" },
      CTX as never,
    );
    expect(draft.updateOwned).toHaveBeenCalledWith(POSTING_ID, ANCHOR, expect.anything(), draft.TX);
    const open = teamWorld("open", tenancy);
    await open.svc.pauseForPayer(POSTING_ID, MEMBER, CTX as never);
    expect(open.transitionOwned).toHaveBeenCalledWith(POSTING_ID, ANCHOR, "open", "paused");
    await open.svc.closeForPayer(POSTING_ID, MEMBER, CTX as never);
    expect(open.closeOwned).toHaveBeenCalledWith(POSTING_ID, ANCHOR, "open", expect.any(Date));
    const paused = teamWorld("paused", tenancy);
    await paused.svc.resumeForPayer(POSTING_ID, MEMBER, CTX as never);
    expect(paused.transitionOwned).toHaveBeenCalledWith(POSTING_ID, ANCHOR, "paused", "open");
    for (const d of [draft, open, paused]) {
      expect(d.emit).toHaveBeenCalled();
      for (const actor of actorsOf(d.emit)) {
        expect(actor).toEqual({ actor_type: "payer", actor_id: MEMBER });
      }
    }
  });

  it("on: an outsider gets the SAME 404 as for an unknown id on every route; nothing is written or emitted", async () => {
    const tenancy = resolverOver(ON, TEAM);
    type World = ReturnType<typeof teamWorld>;
    const routes: ((d: World) => Promise<unknown>)[] = [
      async (d) => d.svc.getOneInScope(POSTING_ID, await tenancy.resolve(OUTSIDER)),
      (d) => d.svc.updateForPayer(POSTING_ID, OUTSIDER, { role_title: "X" }, CTX as never),
      (d) => d.svc.closeForPayer(POSTING_ID, OUTSIDER, CTX as never),
      (d) => d.svc.pauseForPayer(POSTING_ID, OUTSIDER, CTX as never),
      (d) => d.svc.resumeForPayer(POSTING_ID, OUTSIDER, CTX as never),
    ];
    for (const call of routes) {
      const d = teamWorld("open", tenancy);
      const foreign = await call(d).catch((e: unknown) => e);
      expect(foreign).toBeInstanceOf(NotFoundException);
      expect(d.findByIdAndPayer).toHaveBeenCalledWith(POSTING_ID, OUTSIDER);
      d.findByIdAndPayer.mockResolvedValueOnce(undefined); // an id nobody owns
      const unknown = await call(d).catch((e: unknown) => e);
      expect((foreign as NotFoundException).getResponse()).toEqual(
        (unknown as NotFoundException).getResponse(),
      );
      for (const write of [d.updateOwned, d.closeOwned, d.transitionOwned, d.emit]) {
        expect(write).not.toHaveBeenCalled();
      }
    }
  });

  it("each entry point resolves the session payer exactly ONCE, though it reads and then writes", async () => {
    const tenancy = resolverOver(ON, TEAM);
    const calls: ((d: ReturnType<typeof teamWorld>) => Promise<unknown>)[] = [
      (d) => d.svc.updateForPayer(POSTING_ID, MEMBER, { role_title: "CNC Operator" }, CTX as never),
      (d) => d.svc.closeForPayer(POSTING_ID, MEMBER, CTX as never),
      (d) => d.svc.pauseForPayer(POSTING_ID, MEMBER, CTX as never),
    ];
    for (const call of calls) {
      const d = teamWorld("open", tenancy);
      d.resolve.mockClear();
      await call(d);
      expect(d.resolve).toHaveBeenCalledTimes(1);
      expect(d.resolve).toHaveBeenCalledWith(MEMBER);
    }
  });

  it("off (the default): the SAME teammate is their own tenant — today's stamps and predicates, byte for byte", async () => {
    const tenancy = defaultModeResolver(TEAM);
    const d = teamWorld("open", tenancy);
    await d.svc.createForPayer(MEMBER, DTO, CTX as never);
    expect(d.create).toHaveBeenCalledWith(
      expect.objectContaining({ payerId: MEMBER, createdBy: MEMBER }),
      d.TX,
    );
    const scope = await tenancy.resolve(MEMBER);
    await d.svc.listInScope(scope, {});
    expect(d.listByPayer).toHaveBeenCalledWith(MEMBER, undefined);
    // The anchor's posting is a 404 for the teammate, as it is on main today.
    await expect(d.svc.getOneInScope(POSTING_ID, scope)).rejects.toBeInstanceOf(NotFoundException);
    expect(d.findByIdAndPayer).toHaveBeenCalledWith(POSTING_ID, MEMBER);
  });
});

describe("migration 0141 — the trade form is the server-derived match input", () => {
  const DTO = { org_label: ORG, role_title: ROLE, vacancy_band: "2-5" as const };
  const SELECTION = {
    tradeLevel: "setter",
    tradeAnswers: { controller_brand: ["fanuc"] },
    matchSkillIds: ["mskill_cnc_turner"],
  };

  it("a create stores the derived set, never the wider ids the client also sent", async () => {
    const normalizeSelection = vi.fn().mockResolvedValue(SELECTION);
    const d = make(undefined, { postingTrades: { normalizeSelection } });

    await d.svc.createForPayer(
      PAYER_ID,
      {
        ...DTO,
        role_kind: "cnc_turner",
        trade_level: "setter",
        trade_answers: { controller_brand: ["fanuc"] },
        // A client that tries to widen reach through the same body. The server must ignore it.
        match_skill_ids: ["mskill_vmc_operator", "mskill_cnc_turner"],
      } as never,
      CTX as never,
    );

    expect(normalizeSelection).toHaveBeenCalledWith("cnc_turner", "setter", {
      controller_brand: ["fanuc"],
    });
    // The closed-set check and the row both see the DERIVED set, not the body's list.
    expect(d.resolveForPublish).toHaveBeenCalledWith(["mskill_cnc_turner"], [], {
      roleKind: "cnc_turner",
    });
    expect(d.create.mock.calls[0]![0]).toMatchObject({
      tradeLevel: "setter",
      tradeAnswers: { controller_brand: ["fanuc"] },
      matchSkillIds: ["mskill_cnc_turner"],
    });
    // #2635 — the override is on the record: the client's extra VMC id was not stored.
    const scoped = d.emit.mock.calls.find(
      (c) => c[0].event_name === "job_posting.match_skills_scoped",
    );
    expect(scoped?.[0].payload).toMatchObject({
      role_kind: "cnc_turner",
      trigger: "create",
      dropped_skill_ids: ["mskill_vmc_operator"],
    });
  });

  it("a rung-only edit derives the same set and does not request a reach rebuild", async () => {
    const normalizeSelection = vi.fn().mockResolvedValue(SELECTION);
    const existing = row({
      status: "open",
      roleKind: "cnc_turner",
      tradeLevel: "operator",
      tradeAnswers: { controller_brand: ["fanuc"] },
    });
    const d = make(existing, { postingTrades: { normalizeSelection } });
    d.findByIdAndPayer.mockResolvedValue({
      ...toApi(existing),
      payer_id: PAYER_ID,
      match_skill_ids: ["mskill_cnc_turner"],
    });

    await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { trade_level: "setter", trade_answers: { controller_brand: ["fanuc"] } } as never,
      CTX as never,
    );

    const patch = d.updateOwned.mock.calls[0]![2] as Record<string, unknown>;
    // Only the rung moved; the answer map is unchanged, so it is not re-written.
    expect(patch).toMatchObject({ tradeLevel: "setter" });
    expect(patch).not.toHaveProperty("tradeAnswers");
    // `match_skill_ids` present is the materializer's trigger. The derived set did not move,
    // so the rung must not rebuild every reach row for a display-only change.
    expect(patch.matchSkillIds).toBeUndefined();
    expect(d.materializeReach).not.toHaveBeenCalled();
  });

  it("#2635 — a client's own ids never ride a trade-form edit into the reach rebuild", async () => {
    // The derived set is unchanged, so the chips request no rebuild. The client's wider list
    // used to survive into `materializeIfNeeded` (it read the RAW request) and widen the reach.
    const normalizeSelection = vi.fn().mockResolvedValue(SELECTION);
    const existing = row({ status: "open", roleKind: "cnc_turner", tradeLevel: "operator" });
    const d = make(existing, { postingTrades: { normalizeSelection } });
    d.findByIdAndPayer.mockResolvedValue({
      ...toApi(existing),
      payer_id: PAYER_ID,
      match_skill_ids: ["mskill_cnc_turner"],
    });

    await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      {
        trade_level: "setter",
        match_skill_ids: ["mskill_cnc_turner", "mskill_delivery_rider"],
      } as never,
      CTX as never,
    );

    expect(d.materializeReach).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #2635 — matching runs only for the 16 postable trades (owner ruling 2026-11-04).
// ---------------------------------------------------------------------------
describe("#2635 — company jobs match only within the 16 postable trades", () => {
  const DTO = { org_label: ORG, role_title: ROLE, vacancy_band: "1" as const };

  it("a create scopes a legacy client's ids to the trade and records what it dropped", async () => {
    // The 2026-11-03 production Welder job: no trade fields, a free skill list.
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      {
        ...DTO,
        role_kind: "welder",
        match_skill_ids: [
          "mskill_arc_welder",
          "mskill_cnc_grinding_operator",
          "mskill_cnc_operator_general",
        ],
      } as never,
      CTX as never,
    );

    expect(d.create.mock.calls[0]![0]).toMatchObject({
      matchSkillIds: ["mskill_welder", "mskill_arc_welder"],
    });
    const names = d.emit.mock.calls.map((c) => c[0].event_name);
    expect(names).toEqual(["job_posting.created", "job_posting.match_skills_scoped"]);
    const scoped = d.emit.mock.calls[1]![0];
    expect(scoped.payload).toEqual({
      job_posting_id: expect.any(String),
      role_kind: "welder",
      trigger: "create",
      kept_skill_ids: ["mskill_welder", "mskill_arc_welder"],
      dropped_skill_ids: ["mskill_cnc_grinding_operator", "mskill_cnc_operator_general"],
    });
    // Same transaction as the create: the row never commits without the record of why.
    expect(scoped.tx).toBe(d.TX);
  });

  it("emits no scoping event when nothing was dropped", async () => {
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      { ...DTO, role_kind: "welder", match_skill_ids: ["mskill_tig_welder"] } as never,
      CTX as never,
    );
    expect(d.emit.mock.calls.map((c) => c[0].event_name)).toEqual(["job_posting.created"]);
  });

  it("a company PUBLISH of a posting with no trade is a 400 with a reason — and writes nothing", async () => {
    const draft = row({ status: "draft" });
    const d = make(draft);
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(draft), payer_id: PAYER_ID });

    const err = await d.svc
      .updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      reason: "posting_trade_required",
    });
    expect(d.updateOwned).not.toHaveBeenCalled();
    expect(d.materializeReach).not.toHaveBeenCalled();
  });

  it("…and so is one whose trade is outside the 16", async () => {
    const draft = row({ status: "draft", roleKind: "injection_moulding_operator" });
    const d = make(draft);
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(draft), payer_id: PAYER_ID });
    await expect(
      d.svc.updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("#2668 — a publish carrying trade_answers on a role outside the 16 returns posting_trade_required", async () => {
    // Both payer clients always send trade fields since #2662/#2666, so this is the live
    // shape. The gate must run before `normalizeSelection`, which would otherwise 400 with
    // "trade fields are only available for a postable role" and no reason.
    const draft = row({ status: "draft", roleKind: "injection_moulding_operator" });
    const normalizeSelection = vi
      .fn()
      .mockRejectedValue(
        new BadRequestException("trade fields are only available for a postable role"),
      );
    const d = make(draft, { postingTrades: { normalizeSelection } });
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(draft), payer_id: PAYER_ID });

    const err = await d.svc
      .updateForPayer(
        POSTING_ID,
        PAYER_ID,
        { status: "open", trade_answers: {} } as never,
        CTX as never,
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      reason: "posting_trade_required",
    });
    expect(normalizeSelection).not.toHaveBeenCalled();
    expect(d.updateOwned).not.toHaveBeenCalled();
    expect(d.materializeReach).not.toHaveBeenCalled();
  });

  it("#2668 — moving a LIVE posting off the 16 with trade fields still returns posting_trade_required", async () => {
    const live = row({ status: "open", roleKind: "welder" });
    const normalizeSelection = vi
      .fn()
      .mockRejectedValue(
        new BadRequestException("trade fields are only available for a postable role"),
      );
    const d = make(live, { postingTrades: { normalizeSelection } });
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(live), payer_id: PAYER_ID });

    const err = await d.svc
      .updateForPayer(
        POSTING_ID,
        PAYER_ID,
        { role_kind: "injection_moulding_operator", trade_answers: {} } as never,
        CTX as never,
      )
      .catch((e: unknown) => e);

    expect((err as BadRequestException).getResponse()).toMatchObject({
      reason: "posting_trade_required",
    });
    expect(normalizeSelection).not.toHaveBeenCalled();
    expect(d.updateOwned).not.toHaveBeenCalled();
  });

  it("#2668 — a DRAFT role change off the 16 with trade fields keeps the trade-form 400", async () => {
    // Drafts may change role freely; the gate is at publish/live, so a malformed trade form
    // on a draft still surfaces the validator's error (no reason), not posting_trade_required.
    const draft = row({ status: "draft", roleKind: "fitter" });
    const normalizeSelection = vi
      .fn()
      .mockRejectedValue(
        new BadRequestException("trade fields are only available for a postable role"),
      );
    const d = make(draft, { postingTrades: { normalizeSelection } });
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(draft), payer_id: PAYER_ID });

    const err = await d.svc
      .updateForPayer(
        POSTING_ID,
        PAYER_ID,
        { role_kind: "injection_moulding_operator", trade_answers: {} } as never,
        CTX as never,
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).not.toMatchObject({
      reason: "posting_trade_required",
    });
    expect(normalizeSelection).toHaveBeenCalledTimes(1);
    expect(d.updateOwned).not.toHaveBeenCalled();
  });

  it("a company publish that names the trade IN the same PATCH is allowed", async () => {
    const draft = row({ status: "draft" });
    const d = make(draft);
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(draft), payer_id: PAYER_ID });
    d.updateOwned.mockResolvedValue({
      ...toApi(row({ status: "open", roleKind: "fitter" })),
      payer_id: PAYER_ID,
    });
    await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { status: "open", role_kind: "fitter" } as never,
      CTX as never,
    );
    expect(d.updateOwned).toHaveBeenCalledTimes(1);
  });

  it("a company cannot move a LIVE posting off the 16 — clearing its trade is a 400", async () => {
    const live = row({ status: "open", roleKind: "welder" });
    const d = make(live);
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(live), payer_id: PAYER_ID });
    const err = await d.svc
      .updateForPayer(POSTING_ID, PAYER_ID, { clear: ["role_kind"] } as never, CTX as never)
      .catch((e: unknown) => e);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      reason: "posting_trade_required",
    });
    expect(d.updateOwned).not.toHaveBeenCalled();
  });

  it("…and so is moving a PAUSED posting to a role outside the 16", async () => {
    const paused = row({ status: "paused", roleKind: "fitter" });
    const d = make(paused);
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(paused), payer_id: PAYER_ID });
    await expect(
      d.svc.updateForPayer(
        POSTING_ID,
        PAYER_ID,
        { role_kind: "injection_moulding_operator" } as never,
        CTX as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(d.updateOwned).not.toHaveBeenCalled();
  });

  it("#3033 — a create with ONLY the general CNC skill is refused, and writes nothing", async () => {
    // The posting form already requires a machine trade; an old Campus job on the general
    // skill waits in the admin narrow queue. A new job — company or placement-team — must
    // never be saved that way.
    const d = make();
    const err = await d.svc
      .createForPayer(
        PAYER_ID,
        {
          org_label: ORG,
          role_title: ROLE,
          vacancy_band: "1",
          match_skill_ids: ["mskill_cnc_operator_general"],
        } as never,
        CTX as never,
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).message).toContain("general CNC");
    expect(d.create).not.toHaveBeenCalled();
  });

  it("#3033 — …but the general skill beside a real skill is not the refused shape", async () => {
    // The refusal is the singleton: "saved with the general CNC skill ALONE".
    const d = make();
    await d.svc.createForPayer(
      PAYER_ID,
      {
        org_label: ORG,
        role_title: ROLE,
        vacancy_band: "1",
        match_skill_ids: ["mskill_cnc_operator_general", "mskill_welder"],
      } as never,
      CTX as never,
    );
    expect(d.create).toHaveBeenCalledTimes(1);
  });

  it("…while a DRAFT may change its role freely (the gate is at publish)", async () => {
    const draft = row({ status: "draft", roleKind: "fitter" });
    const d = make(draft);
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(draft), payer_id: PAYER_ID });
    await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { role_kind: "injection_moulding_operator" } as never,
      CTX as never,
    );
    expect(d.updateOwned).toHaveBeenCalledTimes(1);
  });

  it("an OPS posting moved OUT of the 16 rebuilds its reach unscoped (role rides along)", async () => {
    // A live 16-trade posting always carries at least its base skill.
    const d = make(row({ status: "open", roleKind: "welder" }));
    d.update.mockResolvedValue({
      ...toApi(row({ status: "open", roleKind: "injection_moulding_operator" })),
      match_skill_ids: ["mskill_welder"],
    });
    await d.svc.update(
      POSTING_ID,
      { role_kind: "injection_moulding_operator" } as never,
      CTX as never,
    );
    expect(d.materializeReach).toHaveBeenCalledTimes(1);
    const [, input] = d.materializeReach.mock.calls[0]! as [string, { roleKind: string }];
    expect(input.roleKind).toBe("injection_moulding_operator");
  });

  it("…but an edit that leaves the role alone is never refused, even on a legacy live row", async () => {
    // A live posting from before #2635 with no trade must stay editable (backward compatible).
    const legacy = row({ status: "open" });
    const d = make(legacy);
    d.findByIdAndPayer.mockResolvedValue({ ...toApi(legacy), payer_id: PAYER_ID });
    d.updateOwned.mockResolvedValue({
      ...toApi(row({ status: "open" })),
      shift: "night",
      payer_id: PAYER_ID,
    });
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { shift: "night" } as never, CTX as never);
    expect(d.updateOwned).toHaveBeenCalledTimes(1);
  });

  it("an OPS publish without a trade is unchanged — the gate is the company surface's", async () => {
    const d = make(row({ status: "draft" }));
    await d.svc.update(POSTING_ID, { status: "open" } as never, CTX as never);
    expect(d.update).toHaveBeenCalledTimes(1);
  });

  it("a skill-cap 400 on a 16-trade publish surfaces BEFORE the write, not as a silent zero reach", async () => {
    const FOUR = ["mskill_welder", "mskill_arc_welder", "mskill_mig_welder", "mskill_tig_welder"];
    const draft = row({ status: "draft", roleKind: "welder" });
    const d = make(draft);
    d.findByIdAndPayer.mockResolvedValue({
      ...toApi(draft),
      payer_id: PAYER_ID,
      match_skill_ids: FOUR,
    });
    d.resolveForPublish.mockRejectedValue(
      new BadRequestException("a posting may name at most 3 skills (got 4)"),
    );

    await expect(
      d.svc.updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(d.resolveForPublish).toHaveBeenCalledWith(FOUR, [], { roleKind: "welder" });
    expect(d.updateOwned).not.toHaveBeenCalled();
  });
});

describe("#2746 — who sees a company posting: the payer write path", () => {
  const DTO = { org_label: ORG, role_title: ROLE, vacancy_band: "2-5" as const };
  const AUDIENCE_KEYS = ["audience", "rvmBranchIds", "rvmCourseIds"];

  /** The REAL audience service over faked rollout / repository, emitting into the case's `emit`. */
  function audienceWorld(existing: Row | undefined, opts: { enabled?: boolean } = {}) {
    const emit = vi.fn().mockResolvedValue(undefined);
    const rollout = { isEnabledFor: vi.fn(async () => opts.enabled ?? true) };
    const audienceRepo = {
      activeOptionRefs: vi.fn(async (_k: string, refs: readonly string[]) => new Set(refs)),
      listActiveOptions: vi.fn(async () => []),
      ensurePendingReview: vi.fn(async () => undefined),
      resetStaleDecision: vi.fn(async () => false),
      touchReview: vi.fn(async () => undefined),
      reviewStatesFor: vi.fn(async () => new Map()),
    };
    const audience = new PostingAudienceService(
      rollout as never,
      audienceRepo as never,
      { emit } as never,
    );
    const d = make(existing, { events: { emit }, audience });
    return { ...d, emit, rollout, audienceRepo };
  }

  const emitted = (emit: ReturnType<typeof vi.fn>) =>
    emit.mock.calls.map(
      (c) => c[0] as { event_name: string; tx?: unknown; payload: Record<string, unknown> },
    );

  it("create with an RVM audience: the row, the pending review and audience_set share ONE transaction", async () => {
    const d = audienceWorld(undefined);
    const out = await d.svc.createForPayer(
      PAYER_ID,
      { ...DTO, audience: "both", rvm_branch_ids: [2, 1] },
      CTX as never,
    );
    expect(d.create).toHaveBeenCalledWith(
      expect.objectContaining({
        audience: "both",
        rvmBranchIds: [1, 2],
        rvmCourseIds: [],
        status: "draft",
      }),
      d.TX,
    );
    expect(d.audienceRepo.ensurePendingReview).toHaveBeenCalledWith(POSTING_ID, d.TX);
    expect(emitted(d.emit).map((e) => [e.event_name, e.tx])).toEqual([
      ["job_posting.created", d.TX],
      ["job_posting.audience_set", d.TX],
    ]);
    expect(emitted(d.emit)[1]!.payload).toMatchObject({
      audience: "both",
      previous_audience: null,
    });
    // The response carries the block (the stored audience is not the default).
    expect(out).toMatchObject({
      audience: "both",
      rvm_branch_ids: [1, 2],
      rvm_review: { state: "pending" },
    });
  });

  it("create with the switch OFF: the fields are ignored — default stored, no review row, no audience_set", async () => {
    const d = audienceWorld(undefined, { enabled: false });
    const out = await d.svc.createForPayer(
      PAYER_ID,
      { ...DTO, audience: "rvm_students", rvm_course_ids: ["cnc"] },
      CTX as never,
    );
    const input = d.create.mock.calls[0]![0] as Record<string, unknown>;
    for (const key of AUDIENCE_KEYS) expect(input).not.toHaveProperty(key);
    expect(d.audienceRepo.ensurePendingReview).not.toHaveBeenCalled();
    expect(emitted(d.emit).map((e) => e.event_name)).toEqual(["job_posting.created"]);
    expect(out).not.toHaveProperty("audience");
  });

  it("createInScope (the AI chat seam) never stores an audience, even when handed one", async () => {
    const d = audienceWorld(undefined);
    const scope = await defaultModeResolver().resolve(PAYER_ID);
    await d.svc.createInScope(scope, { ...DTO, audience: "rvm_students" } as never, CTX as never);
    const input = d.create.mock.calls[0]![0] as Record<string, unknown>;
    for (const key of AUDIENCE_KEYS) expect(input).not.toHaveProperty(key);
    expect(d.rollout.isEnabledFor).not.toHaveBeenCalled();
    expect(emitted(d.emit).map((e) => e.event_name)).toEqual(["job_posting.created"]);
  });

  it("an audience-only edit locks the row, writes in the transaction, emits ONLY audience_set, and clears reach on a live posting", async () => {
    const d = audienceWorld(row({ status: "open", roleKind: "cnc_turner" }));
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "rvm_students" }, CTX as never);
    expect(d.findOwnedForUpdate).toHaveBeenCalledWith(POSTING_ID, PAYER_ID, d.TX);
    expect(d.updateOwned).toHaveBeenCalledWith(
      POSTING_ID,
      PAYER_ID,
      expect.objectContaining({ audience: "rvm_students", rvmBranchIds: [], rvmCourseIds: [] }),
      d.TX,
    );
    expect(d.audienceRepo.ensurePendingReview).toHaveBeenCalledWith(POSTING_ID, d.TX);
    expect(d.audienceRepo.touchReview).toHaveBeenCalledWith(POSTING_ID, d.TX);
    expect(emitted(d.emit).map((e) => [e.event_name, e.tx])).toEqual([
      ["job_posting.audience_set", d.TX],
    ]);
    expect(emitted(d.emit)[0]!.payload).toMatchObject({
      previous_audience: "badabhai_workers",
      audience: "rvm_students",
      review_state: "pending",
    });
    // BadaBhai visibility flipped on a live posting: the one reach core runs (it purges).
    expect(d.materializeReach).toHaveBeenCalledTimes(1);
    expect((d.materializeReach.mock.calls[0]![1] as { trigger: string }).trigger).toBe("edit");
  });

  it("an open flip to RVM-only clears through the edit's own rebuild, so the status-free clear does not run twice", async () => {
    const d = audienceWorld(row({ status: "open", roleKind: "cnc_turner" }));
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "rvm_students" }, CTX as never);
    expect(d.materializeReach).toHaveBeenCalledTimes(1);
    expect(d.reconcileAudience).not.toHaveBeenCalled();
  });

  it("leaving the BadaBhai audience clears reach WHATEVER the status (a draft, a posting with no skills)", async () => {
    // No skills and no 16-trade role: the publish-path rebuild short-circuits, so only the
    // status-free clear can purge a leftover row.
    const d = audienceWorld(row({ status: "paused" }));
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "rvm_students" }, CTX as never);
    expect(d.materializeReach).not.toHaveBeenCalled();
    expect(d.reconcileAudience).toHaveBeenCalledWith(POSTING_ID);

    const draft = audienceWorld(row({ status: "draft" }));
    await draft.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "both" }, CTX as never);
    expect(draft.reconcileAudience).not.toHaveBeenCalled(); // `both` reaches BadaBhai workers
    await draft.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { audience: "rvm_students" },
      CTX as never,
    );
    expect(draft.reconcileAudience).toHaveBeenCalledTimes(1);
  });

  it("a targeting-only edit of an RVM-only posting re-runs the clear too (any audience or targeting change)", async () => {
    const d = audienceWorld(
      row({ status: "paused", roleKind: "cnc_turner", audience: "rvm_students" }),
    );
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { rvm_branch_ids: [4] }, CTX as never);
    expect(d.materializeReach).not.toHaveBeenCalled(); // no visibility flip, no skills change
    expect(d.reconcileAudience).toHaveBeenCalledWith(POSTING_ID);
  });

  it("a content-only edit runs no reach clear; a failed clear never fails the committed edit", async () => {
    const plain = audienceWorld(row({ status: "open", audience: "rvm_students" }));
    await plain.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { description: "Day shift." },
      CTX as never,
    );
    expect(plain.reconcileAudience).not.toHaveBeenCalled();

    const d = audienceWorld(row({ status: "paused" }));
    d.reconcileAudience.mockRejectedValueOnce(new Error("connection reset"));
    await expect(
      d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "rvm_students" }, CTX as never),
    ).resolves.toMatchObject({ audience: "rvm_students" });
  });

  it("the reach clear runs only AFTER the edit's transaction resolved (the core locks the row FOR SHARE)", async () => {
    const d = audienceWorld(row({ status: "paused" }));
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "rvm_students" }, CTX as never);
    expect(d.reconcileAudience.mock.invocationCallOrder[0]!).toBeGreaterThan(
      d.updateOwned.mock.invocationCallOrder[0]!,
    );
    expect(d.reconcileAudience.mock.invocationCallOrder[0]!).toBeGreaterThan(
      d.emit.mock.invocationCallOrder.at(-1)!,
    );
  });

  it("a paused posting is live too: flipping it back to BadaBhai workers rebuilds its reach", async () => {
    const d = audienceWorld(
      row({ status: "paused", roleKind: "cnc_turner", audience: "rvm_students" }),
    );
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "both" }, CTX as never);
    expect(d.materializeReach).toHaveBeenCalledTimes(1);
  });

  it("badabhai_workers → both moves no BadaBhai reach, so nothing is rebuilt", async () => {
    const d = audienceWorld(row({ status: "open", roleKind: "cnc_turner" }));
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "both" }, CTX as never);
    expect(d.materializeReach).not.toHaveBeenCalled();
    expect(emitted(d.emit).map((e) => e.event_name)).toEqual(["job_posting.audience_set"]);
  });

  it("re-sending the stored audience alone is the usual 400, with nothing written", async () => {
    const d = audienceWorld(row({ status: "draft" }));
    await expect(
      d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "badabhai_workers" }, CTX as never),
    ).rejects.toThrow("no effective changes to apply");
    expect(d.updateOwned).not.toHaveBeenCalled();
    expect(d.emit).not.toHaveBeenCalled();
  });

  it("switch OFF: an audience-only body is the 400 it always was, and the row is never locked", async () => {
    const d = audienceWorld(row({ status: "draft" }), { enabled: false });
    await expect(
      d.svc.updateForPayer(POSTING_ID, PAYER_ID, { audience: "rvm_students" }, CTX as never),
    ).rejects.toThrow("no effective changes to apply");
    expect(d.findOwnedForUpdate).not.toHaveBeenCalled();
    expect(d.updateOwned).not.toHaveBeenCalled();
  });

  it("switch OFF: a content edit of a stored RVM posting still resets a stale decision (stored state is honoured)", async () => {
    const d = audienceWorld(row({ status: "open", audience: "both" }), { enabled: false });
    const out = await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { description: "Day shift, Fanuc control.", audience: "rvm_students" },
      CTX as never,
    );
    // The audience field was ignored; the content edit landed in the transaction.
    const patch = d.updateOwned.mock.calls[0]![2] as Record<string, unknown>;
    expect(patch).not.toHaveProperty("audience");
    expect(d.updateOwned.mock.calls[0]![3]).toBe(d.TX);
    expect(d.audienceRepo.resetStaleDecision).toHaveBeenCalledWith(POSTING_ID, d.TX);
    expect(emitted(d.emit).map((e) => [e.event_name, e.tx])).toEqual([
      ["job_posting.updated", d.TX],
    ]);
    // Stored state is visible whatever the switch says.
    expect(out).toMatchObject({ audience: "both" });
  });

  it("the OPS update and the ADMIN edit cannot carry an audience: the shared schema strips it", async () => {
    const parsed = UpdateJobPostingSchema.parse({
      role_title: "CNC Operator",
      audience: "rvm_students",
      rvm_branch_ids: [1],
    });
    expect(parsed).not.toHaveProperty("audience");

    const ops = audienceWorld(row({ status: "open" }));
    await ops.svc.update(POSTING_ID, parsed, CTX as never);
    const patch = ops.update.mock.calls[0]![1] as Record<string, unknown>;
    for (const key of AUDIENCE_KEYS) expect(patch).not.toHaveProperty(key);
    expect(ops.rollout.isEnabledFor).not.toHaveBeenCalled();

    const admin = audienceWorld(row({ status: "open" }));
    const prepared = await admin.svc.prepareAdminEdit(POSTING_ID, parsed, CTX as never);
    for (const key of AUDIENCE_KEYS) expect(prepared.patch).not.toHaveProperty(key);
  });
});

describe("JobPostingsService — #2750 welcome credits after an ops approval", () => {
  const OWNER = "d0000000-0000-4000-8000-0000000000aa";
  function withWelcome(d: ReturnType<typeof make>) {
    const welcome = { afterPostingApproved: vi.fn(async () => "granted") };
    (d.svc as unknown as { welcome: unknown }).welcome = welcome;
    d.update.mockImplementation((id: string, patch: Partial<Row>) =>
      Promise.resolve({ ...toApi(row({ ...patch, id })), payer_id: OWNER }),
    );
    return welcome;
  }

  it("verify asks for the owner's welcome credits, after the approval is stored", async () => {
    const d = make(row({ verificationStatus: "unverified" }));
    const welcome = withWelcome(d);
    await d.svc.verify(POSTING_ID, CTX as never);
    expect(welcome.afterPostingApproved).toHaveBeenCalledWith(OWNER, CTX);
  });

  it("reject never does", async () => {
    const d = make(row({ verificationStatus: "unverified" }));
    const welcome = withWelcome(d);
    await d.svc.reject(POSTING_ID, CTX as never);
    expect(welcome.afterPostingApproved).not.toHaveBeenCalled();
  });
});

/**
 * #2751 items 1 to 3 — the posting choice rides on the company publish. It is recorded only on the
 * publish (draft -> open), only AFTER the publish committed, and nothing it does can fail it.
 */
describe("JobPostingsService — the posting choice on the company publish (#2751)", () => {
  const OUTCOME = { choice: "free_plus_pack", surface: "web", recorded: true, checkout: null };

  function publishable(status: "draft" | "open" = "draft") {
    const current = row({ status });
    const recordAfterPublish = vi.fn().mockResolvedValue(OUTCOME);
    const d = make(current, { postingChoice: { recordAfterPublish } });
    d.findByIdAndPayer.mockResolvedValue({
      ...toApi(current),
      payer_id: PAYER_ID,
      role_kind: "vmc_milling",
    });
    d.updateOwned.mockResolvedValue({
      ...toApi(row({ status: "open" })),
      payer_id: PAYER_ID,
      role_kind: "vmc_milling",
    });
    return { ...d, recordAfterPublish };
  }

  it("a publish with a choice records it after the commit and answers the outcome", async () => {
    const d = publishable();
    const out = await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { status: "open", posting_choice: "free_plus_pack", surface: "web" },
      CTX as never,
    );
    expect(d.recordAfterPublish).toHaveBeenCalledTimes(1);
    const [input] = d.recordAfterPublish.mock.calls[0]! as [
      { jobPostingId: string; choice: string; surface: string; scope: { tenantKey: string } },
    ];
    expect(input).toMatchObject({ jobPostingId: POSTING_ID, choice: "free_plus_pack", surface: "web" });
    expect(input.scope.tenantKey).toBe(PAYER_ID);
    // After the publish transaction committed, never inside it.
    expect(d.withTransaction.mock.invocationCallOrder[0]!).toBeLessThan(
      d.recordAfterPublish.mock.invocationCallOrder[0]!,
    );
    expect(out.posting_choice).toEqual(OUTCOME);
    expect(out.status).toBe("open");
  });

  it("a publish without a choice records nothing and answers no block", async () => {
    const d = publishable();
    const out = await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never);
    expect(d.recordAfterPublish).not.toHaveBeenCalled();
    expect(out).not.toHaveProperty("posting_choice");
  });

  it("the switch off (the recorder answers null) leaves the answer exactly as before", async () => {
    const d = publishable();
    d.recordAfterPublish.mockResolvedValue(null);
    const out = await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { status: "open", posting_choice: "free", surface: "app" },
      CTX as never,
    );
    expect(out).not.toHaveProperty("posting_choice");
    expect(out.status).toBe("open");
  });

  it("A RECORDER THAT THROWS NEVER FAILS THE PUBLISH", async () => {
    const d = publishable();
    d.recordAfterPublish.mockRejectedValue(Object.assign(new Error("boom"), { code: "42P01" }));
    const out = await d.svc.updateForPayer(
      POSTING_ID,
      PAYER_ID,
      { status: "open", posting_choice: "free", surface: "web" },
      CTX as never,
    );
    expect(out.status).toBe("open");
    expect(out).not.toHaveProperty("posting_choice");
    expect(d.materializeReach).toHaveBeenCalledTimes(1);
  });
});

/**
 * #3266 (owner ruling 16 Dec 2026) — an ops admin publishes a draft staff created for a company.
 * The publish is the company's own path (trade gate, reach), under the admin as actor, with no
 * posting choice. Only a staff draft: never a company's own draft, never a live posting.
 */
describe("JobPostingsService.publishStaffDraft (#3266)", () => {
  const ADMIN_ID = "66666666-6666-4666-8666-666666666666";
  const emitted = (emit: ReturnType<typeof vi.fn>) =>
    emit.mock.calls.map((c) => c[0] as { event_name: string; actor: unknown });

  function staffDraft(
    overrides: { status?: "draft" | "open"; posted_by?: "staff" | "company"; role_kind?: string | null } = {},
  ) {
    const current = row({ status: overrides.status ?? "draft" });
    const recordAfterPublish = vi.fn().mockResolvedValue(null);
    const d = make(current, { postingChoice: { recordAfterPublish } });
    const stored = {
      ...toApi(current),
      payer_id: PAYER_ID,
      posted_by: overrides.posted_by ?? "staff",
      role_kind: overrides.role_kind === undefined ? "vmc_milling" : overrides.role_kind,
    };
    d.findById.mockResolvedValue(stored);
    d.findByIdAndPayer.mockResolvedValue(stored);
    d.updateOwned.mockResolvedValue({ ...stored, status: "open" });
    return { ...d, recordAfterPublish };
  }

  it("opens the staff draft in the company's own scope, as the admin, and builds the reach", async () => {
    const d = staffDraft();
    const out = await d.svc.publishStaffDraft(POSTING_ID, ADMIN_ID, CTX as never);
    expect(out.status).toBe("open");
    expect(d.updateOwned).toHaveBeenCalledWith(
      POSTING_ID,
      PAYER_ID,
      expect.objectContaining({ status: "open" }),
      d.TX,
    );
    const updated = emitted(d.emit).find((e) => e.event_name === "job_posting.updated");
    expect(updated?.actor).toEqual({ actor_type: "admin", actor_id: ADMIN_ID });
    expect(d.materializeReach).toHaveBeenCalledTimes(1);
    // No posting choice is ever recorded for an admin publish: no payment path exists.
    expect(d.recordAfterPublish).not.toHaveBeenCalled();
  });

  it("refuses a company's own draft and a staff posting that is already live (409), writing nothing", async () => {
    for (const d of [staffDraft({ posted_by: "company" }), staffDraft({ status: "open" })]) {
      await expect(d.svc.publishStaffDraft(POSTING_ID, ADMIN_ID, CTX as never)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(d.updateOwned).not.toHaveBeenCalled();
      expect(d.emit).not.toHaveBeenCalled();
    }
  });

  it("an unknown posting, or one with no company, is not found", async () => {
    const missing = staffDraft();
    missing.findById.mockResolvedValue(undefined);
    await expect(missing.svc.publishStaffDraft(POSTING_ID, ADMIN_ID, CTX as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const opsOwned = staffDraft();
    opsOwned.findById.mockResolvedValue({ ...toApi(row({ status: "draft" })), posted_by: "staff" });
    await expect(opsOwned.svc.publishStaffDraft(POSTING_ID, ADMIN_ID, CTX as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(opsOwned.updateOwned).not.toHaveBeenCalled();
  });

  it("the company's trade gate still applies: a draft with no postable trade is refused", async () => {
    const d = staffDraft({ role_kind: null });
    await expect(d.svc.publishStaffDraft(POSTING_ID, ADMIN_ID, CTX as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(d.updateOwned).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #3276 (owner, 17 Dec 2026) — state and city move together, state first. No edit surface
// carries a state, so a city change or clear drops the stored one; any other edit leaves it.
// One builder (`prepareUpdate`) serves the ops PATCH, the company PATCH and the admin edit.
// ---------------------------------------------------------------------------
describe("#3276 — a city edit clears the stored state", () => {
  function withCity() {
    const current = row({ status: "open" });
    const d = make(current);
    const full = { ...toApi(current), city: "Faridabad" };
    d.findById.mockResolvedValue(full);
    d.update.mockResolvedValue(full);
    return d;
  }

  it("a changed city writes NULL to the state", async () => {
    const d = withCity();
    await d.svc.update(POSTING_ID, { city: "Pune" } as never, CTX as never);
    expect(d.update.mock.calls[0]![1]).toMatchObject({ city: "Pune", state: null });
    expect(d.emit.mock.calls[0]![0].payload.changed_fields).toEqual(["city"]);
  });

  it("a cleared city writes NULL to the state", async () => {
    const d = withCity();
    await d.svc.update(POSTING_ID, { clear: ["city"] } as never, CTX as never);
    expect(d.update.mock.calls[0]![1]).toMatchObject({ city: null, state: null });
  });

  it("re-sending the same city with another edit leaves the state alone", async () => {
    const d = withCity();
    await d.svc.update(POSTING_ID, { city: "Faridabad", shift: "night" } as never, CTX as never);
    expect(d.update.mock.calls[0]![1]).not.toHaveProperty("state");
  });

  it("an edit that does not send the city leaves the state alone", async () => {
    const d = withCity();
    await d.svc.update(POSTING_ID, { shift: "night" } as never, CTX as never);
    expect(d.update.mock.calls[0]![1]).not.toHaveProperty("state");
  });
});

describe("#3285 — a company not approved by an admin cannot publish (COMPANY_APPROVAL_GATE_ENABLED)", () => {
  const ADMIN_ID = "66666666-6666-4666-8666-666666666666";

  /** A draft company posting in a postable trade, ready for the publish PATCH. */
  function draftFor(opts: {
    enabled: boolean;
    status: "pending" | "verified" | "rejected" | "suspended";
    postedBy?: "staff" | "company";
  }) {
    const approval = approvalHarness({
      enabled: opts.enabled,
      company: { role: "employer", verificationStatus: opts.status },
    });
    const draft = row({ status: "draft" });
    const d = make(draft, { companyApproval: approval.service });
    const stored = {
      ...toApi(draft),
      payer_id: PAYER_ID,
      posted_by: opts.postedBy ?? "company",
      role_kind: "vmc_milling",
    };
    d.findById.mockResolvedValue(stored);
    d.findByIdAndPayer.mockResolvedValue(stored);
    d.updateOwned.mockResolvedValue({ ...stored, status: "open" });
    return { ...d, approval };
  }

  it("switch OFF: a pending company publishes exactly as today (no read, no refusal event)", async () => {
    const d = draftFor({ enabled: false, status: "pending" });
    const out = await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never);
    expect(out.status).toBe("open");
    expect(d.approval.find).not.toHaveBeenCalled();
    expect(d.approval.emitted).toEqual([]);
  });

  it("switch ON: a VERIFIED company publishes", async () => {
    const d = draftFor({ enabled: true, status: "verified" });
    const out = await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never);
    expect(out.status).toBe("open");
    expect(d.approval.find).toHaveBeenCalledWith(PAYER_ID);
    expect(d.approval.emitted).toEqual([]);
  });

  it.each(["pending", "rejected", "suspended"] as const)(
    "switch ON: a %s company's publish is a 403 before any write, with one refusal event",
    async (status) => {
      const d = draftFor({ enabled: true, status });
      const err = await d.svc
        .updateForPayer(POSTING_ID, PAYER_ID, { status: "open" }, CTX as never)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        reason: "company_not_approved",
        company_status: status,
      });
      expect(d.updateOwned).not.toHaveBeenCalled();
      expect(d.withTransaction).not.toHaveBeenCalled();
      expect(d.materializeReach).not.toHaveBeenCalled();
      expect(d.emit).not.toHaveBeenCalled();
      expect(d.approval.emitted).toHaveLength(1);
      expect(d.approval.emitted[0]).toMatchObject({
        event_name: "payer.publish_refused_unapproved",
        actor: { actor_type: "payer", actor_id: PAYER_ID },
        payload: {
          payer_id: PAYER_ID,
          company_kind: "employer",
          verification_status: status,
          action: "company_publish",
          target_type: "job_posting",
          target_id: POSTING_ID,
        },
      });
    },
  );

  it("switch ON: a pending company may still edit its DRAFT (no publish, no refusal)", async () => {
    const d = draftFor({ enabled: true, status: "pending" });
    d.updateOwned.mockResolvedValue({ ...toApi(row({ status: "draft" })), payer_id: PAYER_ID });
    await d.svc.updateForPayer(POSTING_ID, PAYER_ID, { description: "Night shift, two machines." } as never, CTX as never);
    expect(d.approval.find).not.toHaveBeenCalled();
    expect(d.updateOwned).toHaveBeenCalledTimes(1);
  });

  it("switch ON: an admin's Publish now of a staff draft is refused the same way, as staff_publish", async () => {
    const d = draftFor({ enabled: true, status: "pending", postedBy: "staff" });
    await expect(d.svc.publishStaffDraft(POSTING_ID, ADMIN_ID, CTX as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(d.updateOwned).not.toHaveBeenCalled();
    expect(d.approval.emitted[0]).toMatchObject({
      actor: { actor_type: "admin", actor_id: ADMIN_ID },
      payload: { action: "staff_publish", payer_id: PAYER_ID },
    });
  });

  it("switch OFF: an admin's Publish now opens the staff draft as today", async () => {
    const d = draftFor({ enabled: false, status: "rejected", postedBy: "staff" });
    const out = await d.svc.publishStaffDraft(POSTING_ID, ADMIN_ID, CTX as never);
    expect(out.status).toBe("open");
  });

  describe("resume (paused -> open)", () => {
    function pausedFor(enabled: boolean, status: "verified" | "suspended" | "pending") {
      const approval = approvalHarness({
        enabled,
        company: { role: "employer", verificationStatus: status },
      });
      return { ...make(row({ status: "paused" }), { companyApproval: approval.service }), approval };
    }

    it("switch ON: a suspended company's resume is a 403 before the transition", async () => {
      const d = pausedFor(true, "suspended");
      await expect(d.svc.resumeForPayer(POSTING_ID, PAYER_ID, CTX as never)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(d.transitionOwned).not.toHaveBeenCalled();
      expect(d.approval.emitted[0]).toMatchObject({
        payload: { action: "company_resume", verification_status: "suspended" },
      });
    });

    it("switch ON: a verified company resumes", async () => {
      const d = pausedFor(true, "verified");
      const out = await d.svc.resumeForPayer(POSTING_ID, PAYER_ID, CTX as never);
      expect(out.status).toBe("open");
    });

    it("switch OFF: a pending company resumes as today", async () => {
      const d = pausedFor(false, "pending");
      const out = await d.svc.resumeForPayer(POSTING_ID, PAYER_ID, CTX as never);
      expect(out.status).toBe("open");
      expect(d.approval.find).not.toHaveBeenCalled();
    });
  });
});

describe("#3285 — review follow-ups: the ops publish and a resume of a posting that is not paused", () => {
  const gate = (enabled: boolean, status: "pending" | "verified") =>
    approvalHarness({ enabled, company: { role: "employer", verificationStatus: status } });

  it("switch ON: the ops route's publish of a pending COMPANY's draft is a 403 (ops_publish), nothing written", async () => {
    const approval = gate(true, "pending");
    const draft = row({ status: "draft" });
    const d = make(draft, { companyApproval: approval.service });
    d.findById.mockResolvedValue({ ...toApi(draft), payer_id: PAYER_ID });
    await expect(
      d.svc.update(POSTING_ID, { status: "open" } as never, CTX as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(d.update).not.toHaveBeenCalled();
    expect(approval.emitted[0]).toMatchObject({
      actor: { actor_type: "ops" },
      payload: { action: "ops_publish", payer_id: PAYER_ID, target_id: POSTING_ID },
    });
  });

  it("switch ON: an ops posting (no company) publishes through the ops route as today", async () => {
    const approval = gate(true, "pending");
    const d = make(row({ status: "draft" }), { companyApproval: approval.service });
    await d.svc.update(POSTING_ID, { status: "open" } as never, CTX as never);
    expect(approval.find).not.toHaveBeenCalled();
    expect(d.update).toHaveBeenCalledTimes(1);
  });

  it("switch ON: resuming a posting that is not paused is today's 409, with no refusal event", async () => {
    const approval = gate(true, "pending");
    const d = make(row({ status: "open" }), { companyApproval: approval.service });
    await expect(d.svc.resumeForPayer(POSTING_ID, PAYER_ID, CTX as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(approval.find).not.toHaveBeenCalled();
    expect(approval.emitted).toEqual([]);
  });
});
