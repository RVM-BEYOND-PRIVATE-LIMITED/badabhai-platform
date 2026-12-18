import "reflect-metadata";
import { describe, it, expect, vi } from "vitest";
import { DEFAULT_MATCH_CONFIG, type MatchConfig } from "@badabhai/match-engine";
import type { RequestContext } from "../common/request-context";
import { MatchFeedService } from "./match-feed.service";
import type { MatchFeedRow } from "./match-feed.repository";

/**
 * MOMENT ④ — the worker feed (ADR-0036 §2/§6, E14/E18).
 *
 * Everything here is asserted on VALUES the service produced, not on the fact that a
 * collaborator was called. The three properties that would silently ruin the surface if
 * they broke:
 *
 *   1. the max-per-company rule is a PERMUTATION — a presentation rule that reorders and
 *      never drops or duplicates a job. A "rule" that quietly loses cards is a supply
 *      leak nobody would see in a screenshot;
 *   2. one `feed.shown_v2` per SHOWN card — the overfetched rows the worker never saw
 *      must not enter the audit spine as impressions (invariant #1 is about a TRUE
 *      audit, not a loud one);
 *   3. the card never carries the company key the interleave runs on (the open
 *      org_label privacy question in ADR-0036 stays open).
 */

const WORKER = "11111111-1111-4111-8111-111111111111";
const CTX: RequestContext = {
  correlationId: "22222222-2222-4222-8222-222222222222",
  requestId: "req-feed-1",
};

const PAYER_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const PAYER_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const PAYER_C = "cccccccc-0000-4000-8000-00000000000c";

/** A posting row exactly as `MatchFeedRepository.listFeed` hands it over. */
function row(id: string, payerKey: string, over: Partial<MatchFeedRow> = {}): MatchFeedRow {
  return {
    jobPostingId: id,
    payerKey,
    matchTier: 1,
    matchedSkillId: "mskill_vmc_operator",
    boosted: false,
    publishedAt: new Date("2026-07-30T10:00:00.000Z"),
    publishedKey: "2026-07-30T10:00:00.000000Z",
    roleTitle: "VMC Operator",
    city: "Pune",
    area: null,
    minExperienceYears: null,
    maxExperienceYears: null,
    description: null,
    benefits: null,
    requirements: null,
    payMin: 18000,
    payMax: 25000,
    payType: null,
    shift: "day",
    neededBy: null,
    roleKind: null,
    ...over,
  };
}

type EmittedFeedEvent = {
  event_name: string;
  actor: { actor_type: string; actor_id: string };
  subject: { subject_type: string; subject_id: string };
  payload: {
    worker_id: string;
    job_posting_id: string;
    rank: number;
    match_tier: number;
    boosted: boolean;
    matched_skill_id: string;
  };
  correlationId: string;
  requestId: string;
};

function setup(rows: MatchFeedRow[], cfg: Partial<MatchConfig> = {}) {
  const repo = { listFeed: vi.fn(async () => rows) };
  const config = { get: vi.fn(async () => ({ ...DEFAULT_MATCH_CONFIG, ...cfg })) };
  const emitted: EmittedFeedEvent[][] = [];
  const events = {
    emitMany: vi.fn(async (list: EmittedFeedEvent[]) => {
      emitted.push(list);
      return list;
    }),
  };
  const svc = new MatchFeedService(repo as never, config as never, events as never);
  /** Every event emitted across all batches, flattened. */
  const allEvents = () => emitted.flat();
  return { svc, repo, config, events, allEvents };
}

const companies = (jobs: { job_id: string }[], rows: MatchFeedRow[]) =>
  jobs.map((j) => rows.find((r) => r.jobPostingId === j.job_id)!.payerKey);

/** Longest run of identical consecutive entries — what the max-N rule bounds. */
function longestRun(keys: string[]): number {
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const k of keys) {
    run = k === prev ? run + 1 : 1;
    prev = k;
    if (run > best) best = run;
  }
  return best;
}

describe("MatchFeedService — overfetch is what gives the interleave material", () => {
  it("reads 3x the page and returns EXACTLY the page", async () => {
    // 30 candidates back, 10 asked for: the rule needs the extra 20 to have anywhere to
    // move a card TO, but the worker must still get 10.
    const rows = Array.from({ length: 30 }, (_, i) => row(`job-${i}`, i % 2 ? PAYER_A : PAYER_B));
    const { svc, repo } = setup(rows);

    const out = await svc.getFeed(WORKER, 10, {}, CTX);

    expect(repo.listFeed).toHaveBeenCalledWith(WORKER, 30, {}, undefined, undefined);
    expect(out.jobs).toHaveLength(10);
  });

  it("caps the overfetch, so a huge `limit` cannot become an unbounded scan", async () => {
    const { svc, repo } = setup([]);
    // 500 * 3 = 1500 rows would be a table scan dressed as a feed request.
    await svc.getFeed(WORKER, 500, {}, CTX);
    expect(repo.listFeed).toHaveBeenCalledWith(WORKER, 300, {}, undefined, undefined);
  });

  it("hands the worker's own filters through untouched (a dropped filter is a wrong feed)", async () => {
    const { svc, repo } = setup([]);
    const filters = { city: "Pune", shift: "night", payMin: 20000 };
    await svc.getFeed(WORKER, 10, filters, CTX);
    expect(repo.listFeed).toHaveBeenCalledWith(WORKER, 30, filters, undefined, undefined);
  });
});

describe("MatchFeedService — E14: max-2-per-company is a PERMUTATION, not a filter", () => {
  // Six cards, three companies, arriving fully clustered — the worst case the rule exists
  // for, and the shape a real "one factory posted eight jobs this morning" feed has.
  const CLUSTERED = [
    row("a1", PAYER_A),
    row("a2", PAYER_A),
    row("a3", PAYER_A),
    row("b1", PAYER_B),
    row("b2", PAYER_B),
    row("c1", PAYER_C),
  ];

  it("never drops or duplicates a job (the output is the same multiset)", async () => {
    const { svc } = setup(CLUSTERED);
    const out = await svc.getFeed(WORKER, 6, {}, CTX);

    // A presentation rule that loses a card is a supply leak that looks like nothing.
    expect(out.jobs.map((j) => j.job_id).sort()).toEqual(
      CLUSTERED.map((r) => r.jobPostingId).sort(),
    );
    expect(new Set(out.jobs.map((j) => j.job_id)).size).toBe(6);
  });

  it("actually REORDERS a clustered feed (the rule is not a pass-through)", async () => {
    const { svc } = setup(CLUSTERED);
    const out = await svc.getFeed(WORKER, 6, {}, CTX);
    expect(out.jobs.map((j) => j.job_id)).not.toEqual(CLUSTERED.map((r) => r.jobPostingId));
  });

  it("leaves NO THREE consecutive cards from one company (default max = 2)", async () => {
    const { svc } = setup(CLUSTERED);
    const out = await svc.getFeed(WORKER, 6, {}, CTX);
    expect(longestRun(companies(out.jobs, CLUSTERED))).toBeLessThanOrEqual(2);
  });

  it("honours a TIGHTER config (max 1 => no two in a row), so the knob is real", async () => {
    const { svc } = setup(CLUSTERED, { maxConsecutiveSameCompany: 1 });
    const out = await svc.getFeed(WORKER, 6, {}, CTX);
    expect(longestRun(companies(out.jobs, CLUSTERED))).toBe(1);
  });

  it("preserves each company's INTERNAL order (a stable permutation, not a shuffle)", async () => {
    const { svc } = setup(CLUSTERED);
    const out = await svc.getFeed(WORKER, 6, {}, CTX);
    // Within one company the SQL's boost/tier/recency order is the only order there is —
    // the interleave may move a card later, never above its own company's earlier card.
    const aOrder = out.jobs.map((j) => j.job_id).filter((id) => id.startsWith("a"));
    expect(aOrder).toEqual(["a1", "a2", "a3"]);
  });

  it("degrades honestly when one company is all there is (no drops, original order)", async () => {
    const only = [row("a1", PAYER_A), row("a2", PAYER_A), row("a3", PAYER_A)];
    const { svc } = setup(only);
    const out = await svc.getFeed(WORKER, 3, {}, CTX);
    // The rule cannot conjure a second employer; padding or truncating here would be
    // the feed lying about supply.
    expect(out.jobs.map((j) => j.job_id)).toEqual(["a1", "a2", "a3"]);
  });
});

describe("MatchFeedService — the interleave over a MIXED-TIER page (direct before related, 2026-10-05)", () => {
  // Rows arrive in the repository's order: boost, then tier ASC, then recency, then id.
  // The interleave runs AFTER that fetch; these pin that it is a stable permutation of
  // that order — it moves a related card above a direct card ONLY when the max-N rule
  // forces it, and never otherwise.

  it("is the IDENTITY when no company run needs breaking — tier order survives untouched", async () => {
    const rows = [
      row("a1", PAYER_A, { matchTier: 1, boosted: true }),
      row("b1", PAYER_B, { matchTier: 2, boosted: true }),
      row("c1", PAYER_C, { matchTier: 1 }),
      row("a2", PAYER_A, { matchTier: 1 }),
      row("b2", PAYER_B, { matchTier: 2 }),
      row("c2", PAYER_C, { matchTier: 2 }),
    ];
    const { svc } = setup(rows);
    const out = await svc.getFeed(WORKER, 6, {}, CTX);
    expect(out.jobs.map((j) => j.job_id)).toEqual(["a1", "b1", "c1", "a2", "b2", "c2"]);
    expect(out.jobs.map((j) => j.via_related)).toEqual([false, true, false, false, true, true]);
  });

  it("lifts a related card above a direct one ONLY where the max-2 rule forces it", async () => {
    // Three direct cards from A lead; the third would be A's third in a row. The
    // earliest card that does not extend the run is b1 (related), so it is pulled
    // up exactly one slot — and a3 follows immediately, ahead of c1.
    const rows = [
      row("a1", PAYER_A, { matchTier: 1 }),
      row("a2", PAYER_A, { matchTier: 1 }),
      row("a3", PAYER_A, { matchTier: 1 }),
      row("b1", PAYER_B, { matchTier: 2 }),
      row("c1", PAYER_C, { matchTier: 2 }),
    ];
    const { svc } = setup(rows);
    const out = await svc.getFeed(WORKER, 5, {}, CTX);
    expect(out.jobs.map((j) => j.job_id)).toEqual(["a1", "a2", "b1", "a3", "c1"]);
    // Within each tier, the relative order is the fetch order.
    const direct = out.jobs.filter((j) => !j.via_related).map((j) => j.job_id);
    const related = out.jobs.filter((j) => j.via_related).map((j) => j.job_id);
    expect(direct).toEqual(["a1", "a2", "a3"]);
    expect(related).toEqual(["b1", "c1"]);
  });

  it("overfetch still feeds the rule: a related card past the page edge fills the forced slot", async () => {
    // limit 3 → reads 9. b1 sits at position 4, OUTSIDE the page; only the overfetch
    // lets the rule reach it. Without it the page would be a1,a2,a3 (a run of 3).
    const rows = [
      row("a1", PAYER_A, { matchTier: 1 }),
      row("a2", PAYER_A, { matchTier: 1 }),
      row("a3", PAYER_A, { matchTier: 1 }),
      row("b1", PAYER_B, { matchTier: 2 }),
    ];
    const { svc, repo } = setup(rows);
    const out = await svc.getFeed(WORKER, 3, {}, CTX);
    expect(repo.listFeed).toHaveBeenCalledWith(WORKER, 9, {}, undefined, undefined);
    expect(out.jobs.map((j) => j.job_id)).toEqual(["a1", "a2", "b1"]);
    expect(out.jobs.map((j) => j.rank)).toEqual([1, 2, 3]);
  });

  it("is deterministic — the same fetch yields the same page and the same ranks", async () => {
    const rows = [
      row("a1", PAYER_A, { matchTier: 1 }),
      row("a2", PAYER_A, { matchTier: 1 }),
      row("a3", PAYER_A, { matchTier: 1 }),
      row("b1", PAYER_B, { matchTier: 2 }),
      row("a4", PAYER_A, { matchTier: 2 }),
    ];
    const first = await setup(rows).svc.getFeed(WORKER, 5, {}, CTX);
    const second = await setup(rows).svc.getFeed(WORKER, 5, {}, CTX);
    expect(second.jobs).toEqual(first.jobs);
  });
});

describe("MatchFeedService — ranks and the feed.shown_v2 audit line up", () => {
  const ROWS = [
    row("a1", PAYER_A, { matchTier: 1, boosted: true }),
    row("a2", PAYER_A, { matchTier: 2 }),
    row("b1", PAYER_B, { matchTier: 2, matchedSkillId: "mskill_cnc_turner" }),
  ];

  it("numbers the page 1..n in the order the worker actually sees", async () => {
    const { svc } = setup(ROWS);
    const out = await svc.getFeed(WORKER, 3, {}, CTX);
    expect(out.jobs.map((j) => j.rank)).toEqual([1, 2, 3]);
  });

  it("emits ONE event per SHOWN card — never for the overfetched rows", async () => {
    // 12 candidates read, 4 shown. Emitting 12 would put 8 impressions in the audit
    // spine for cards no worker ever saw, and the LEARN corpus would inherit the lie.
    const rows = Array.from({ length: 12 }, (_, i) => row(`job-${i}`, i % 2 ? PAYER_A : PAYER_B));
    const { svc, allEvents } = setup(rows);

    const out = await svc.getFeed(WORKER, 4, {}, CTX);

    expect(out.jobs).toHaveLength(4);
    expect(allEvents()).toHaveLength(4);
    expect(allEvents().map((e) => e.payload.job_posting_id)).toEqual(out.jobs.map((j) => j.job_id));
  });

  it("stamps each event with the card's OWN rank and posting id (post-interleave)", async () => {
    const { svc, allEvents } = setup(ROWS);
    const out = await svc.getFeed(WORKER, 3, {}, CTX);

    // If the events were built from the pre-interleave order, rank 2 would name a
    // different job than the card at position 2 — and every downstream funnel metric
    // would be attributed to the wrong posting.
    for (const [i, card] of out.jobs.entries()) {
      expect(allEvents()[i]!.payload).toMatchObject({
        worker_id: WORKER,
        job_posting_id: card.job_id,
        rank: card.rank,
      });
    }
    expect(allEvents().map((e) => e.payload.rank)).toEqual([1, 2, 3]);
  });

  it("carries the row's REAL match_tier / boosted / matched_skill_id into the payload", async () => {
    const { svc, allEvents } = setup([row("a1", PAYER_A, { matchTier: 2, boosted: true })]);
    await svc.getFeed(WORKER, 5, {}, CTX);

    expect(allEvents()[0]).toMatchObject({
      event_name: "feed.shown_v2",
      actor: { actor_type: "worker", actor_id: WORKER },
      subject: { subject_type: "job_posting", subject_id: "a1" },
      correlationId: CTX.correlationId,
      requestId: CTX.requestId,
    });
    expect(allEvents()[0]!.payload).toMatchObject({
      match_tier: 2,
      boosted: true,
      matched_skill_id: "mskill_vmc_operator",
    });
  });

  it("emits NOTHING for an empty feed (no empty batch write)", async () => {
    const { svc, events } = setup([]);
    const out = await svc.getFeed(WORKER, 10, {}, CTX);
    expect(out.jobs).toEqual([]);
    expect(events.emitMany).not.toHaveBeenCalled();
  });
});

describe("MatchFeedService — E18 related badge and the honest null", () => {
  it("flags a tier-2 card as via_related and a tier-1 card as not", async () => {
    const { svc } = setup([row("a1", PAYER_A, { matchTier: 2 }), row("b1", PAYER_B)]);
    const out = await svc.getFeed(WORKER, 5, {}, CTX);

    const byId = new Map(out.jobs.map((j) => [j.job_id, j]));
    expect(byId.get("a1")!.via_related).toBe(true);
    expect(byId.get("b1")!.via_related).toBe(false);
  });

  it("resolves the matched skill to its LABEL, not its id", async () => {
    const { svc } = setup([row("a1", PAYER_A, { matchedSkillId: "mskill_cnc_turner" })]);
    const out = await svc.getFeed(WORKER, 5, {}, CTX);
    expect(out.jobs[0]!.matched_skill_label).toBe("CNC Turner");
  });

  it("returns NULL for a skill id outside the closed set (the card hides the line)", async () => {
    // The card must not invent a reason. An id the taxonomy does not know is a data bug;
    // rendering "mskill_forklift_xyz" or a prettified guess to a worker sells him a
    // match nobody curated.
    const { svc } = setup([row("a1", PAYER_A, { matchedSkillId: "mskill_not_a_real_skill" })]);
    const out = await svc.getFeed(WORKER, 5, {}, CTX);

    expect(out.jobs[0]!.matched_skill_label).toBeNull();
    // ...and the id still reaches the audit trail, so the bad row is findable.
    expect(out.jobs[0]!.trade_key).toBe("mskill_not_a_real_skill");
  });
});

describe("MatchFeedService — the card stays faceless (ADR-0036 open org_label question)", () => {
  it("never leaks the company key the interleave runs on", async () => {
    const rows = [row("a1", PAYER_A), row("a2", PAYER_A), row("b1", PAYER_B)];
    const { svc, allEvents } = setup(rows);

    const out = await svc.getFeed(WORKER, 5, {}, CTX);

    // `payerKey` is `payer_id`/`created_by`. It is the interleave key and nothing else:
    // whether company identity may render on a worker card is still an open ADR-0036
    // question awaiting security sign-off, so it must not arrive by accident.
    const serialized = JSON.stringify({ out, events: allEvents() });
    expect(serialized).not.toContain(PAYER_A);
    expect(serialized).not.toContain(PAYER_B);
  });

  it("returns the legacy card keys plus the additive #1561/#1648/#1649 keys, and nothing more", async () => {
    const { svc } = setup([row("a1", PAYER_A)]);
    const out = await svc.getFeed(WORKER, 5, {}, CTX);
    expect(Object.keys(out.jobs[0]!).sort()).toEqual(
      [
        "area",
        "benefits",
        "city",
        "description",
        "job_id",
        "matched_skill_label",
        "max_experience_years",
        "min_experience_years",
        "needed_by",
        "pay_max",
        "pay_min",
        // #1648 — what the band MEANS. #1649 — when it was posted. Both ADDITIVE, both
        // nullable; a client that ignores them renders exactly what it rendered before.
        "pay_type",
        "posted_at",
        "rank",
        "requirements",
        "shift",
        "title",
        // Owner ruling 2026-10-05 — the card's role illustration. ADDITIVE, nullable.
        "role_kind",
        "trade_key",
        "via_related",
      ].sort(),
    );
  });

  describe("role_kind — card art, gated to the closed set (owner ruling 2026-10-05)", () => {
    it("passes a declared kind through", async () => {
      const { svc } = setup([row("a1", PAYER_A, { roleKind: "welder" })]);
      const out = await svc.getFeed(WORKER, 5, {}, CTX);
      expect(out.jobs[0]!.role_kind).toBe("welder");
    });

    it("is null when the posting has no role picked", async () => {
      const { svc } = setup([row("a1", PAYER_A)]);
      const out = await svc.getFeed(WORKER, 5, {}, CTX);
      expect(out.jobs[0]!.role_kind).toBeNull();
    });

    it.each(["Welder", "cnc_operator", "welder ", "", "<script>"])(
      "fails closed to null on an undeclared value (%j)",
      async (value) => {
        const { svc } = setup([row("a1", PAYER_A, { roleKind: value })]);
        const out = await svc.getFeed(WORKER, 5, {}, CTX);
        expect(out.jobs[0]!.role_kind).toBeNull();
      },
    );

    it("never rides feed.shown_v2 (no event schema change)", async () => {
      const { svc, allEvents } = setup([row("a1", PAYER_A, { roleKind: "welder" })]);
      await svc.getFeed(WORKER, 5, {}, CTX);
      const events = allEvents();
      expect(events.length).toBeGreaterThan(0);
      for (const e of events) {
        expect(e.payload).not.toHaveProperty("role_kind");
        expect(JSON.stringify(e)).not.toContain("welder");
      }
    });
  });

  it("renders a missing city as the empty string and passes card content through honestly", async () => {
    const { svc } = setup([
      row("a1", PAYER_A, {
        city: null,
        area: "Chakan",
        minExperienceYears: 1,
        maxExperienceYears: 4,
        description: "Fanuc CNC machine operate karna.",
        benefits: ["PF + ESI"],
        requirements: ["Fanuc control"],
        neededBy: "immediate",
      }),
    ]);
    const out = await svc.getFeed(WORKER, 5, {}, CTX);

    const card = out.jobs[0]!;
    expect(card.city).toBe("");
    // Straight pass-through, nulls preserved: a posting with content shows it, one
    // without shows none. `area` is still never derived from `location_label` — that
    // would put payer free text on a worker card.
    expect(card.area).toBe("Chakan");
    expect(card.min_experience_years).toBe(1);
    expect(card.max_experience_years).toBe(4);
    expect(card.description).toBe("Fanuc CNC machine operate karna.");
    expect(card.benefits).toEqual(["PF + ESI"]);
    expect(card.requirements).toEqual(["Fanuc control"]);
    expect(card.needed_by).toBe("immediate");
  });

  it("renders honest nulls for a posting with no card content (never fabricated)", async () => {
    const { svc } = setup([row("a1", PAYER_A, { city: null })]);
    const out = await svc.getFeed(WORKER, 5, {}, CTX);

    const card = out.jobs[0]!;
    expect(card.city).toBe("");
    expect(card.area).toBeNull();
    expect(card.min_experience_years).toBeNull();
    expect(card.max_experience_years).toBeNull();
    expect(card.description).toBeNull();
    expect(card.benefits).toBeNull();
    expect(card.requirements).toBeNull();
    expect(card.needed_by).toBeNull();
  });
});

describe("MatchFeedService.composePage — the feed's order with no impression emitted", () => {
  it("returns exactly the rows getFeed serves, in the same order, and emits nothing itself", async () => {
    const rows = [
      row("p1", PAYER_A),
      row("p2", PAYER_A),
      row("p3", PAYER_A),
      row("p4", PAYER_B),
      row("p5", PAYER_C),
    ];
    const { svc, events } = setup(rows);

    const page = await svc.composePage(WORKER, 4, {});
    expect(events.emitMany).not.toHaveBeenCalled();

    const { jobs } = await svc.getFeed(WORKER, 4, {}, CTX);
    expect(page.map((r) => r.jobPostingId)).toEqual(jobs.map((j) => j.job_id));
    // The E14 interleave is applied (not just the repository order).
    expect(longestRun(page.map((r) => r.payerKey))).toBeLessThanOrEqual(2);
  });
});
