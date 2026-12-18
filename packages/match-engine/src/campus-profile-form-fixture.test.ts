import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LEVEL_FIT_ORDER,
  LEVEL_SORT_LADDERS,
  LEVEL_SORT_TRADE_KINDS,
  POSTING_SCOPE_SKILL_IDS,
  levelFitFor,
  levelNeededSpec,
  matchSkillIndustry,
  type IndustryId,
  type MatchSkillId,
} from "@badabhai/taxonomy";
import { describe, expect, it } from "vitest";
import { DEFAULT_MATCH_CONFIG } from "./config";
import { effectiveTier, rankKeyCompare, skillMonthsFor } from "./rank";
import { matchTierFor, resolveReachSet, wantedSkillIds } from "./reach";
import { computeIndustryTenure, tenureFor } from "./tenure";
import type { RankInputs, WorkerSkillRow } from "./types";

/**
 * #3302 — the engine v1.2 fixture Campus copies for campus-drive `trade` jobs.
 *
 * The checked-in JSON is the contract (E1–E18, worked examples 1–8, level cases, band/months
 * rules). This test replays every scenario through the real engine and taxonomy so the fixture
 * cannot drift from v1.2: if an engine rule changes, this suite fails until the fixture is
 * regenerated and Campus is told (spec B4).
 */

interface SkillIn {
  skill_id: string;
  learned_in: "course" | "job";
  band: keyof typeof BANDS | null;
}
interface StudentIn {
  id: string;
  trade_level?: string | null;
  level_confirmed?: boolean;
  applied_at?: string;
  skills: SkillIn[];
}
interface JobIn {
  trade_role_kind: string;
  trade_level?: string | null;
  posted_skill_ids: string[];
  unticked_related_skill_ids?: string[];
}
interface Expected {
  reach_skill_ids: string[];
  suggested_related_skill_ids: string[];
  gate: Record<string, "match" | "no_match" | "unranked">;
  rank_keys: Record<
    string,
    {
      tier: 1 | 2;
      effective_tier: 1 | 2;
      level_group: "meets" | "not_confirmed" | "below" | null;
      skill_months: number;
      industry_months: number;
    }
  >;
  order: string[];
}
interface Scenario {
  name: string;
  job: JobIn;
  students: StudentIn[];
  expected: Expected;
}
interface Case {
  id: string | number;
  title: string;
  campus_note?: string;
  scenarios: Scenario[];
}

const BANDS = {
  course: 0,
  under_1y: 0,
  "1_3y": 24,
  "3_5y": 48,
  "5_10y": 84,
  over_10y: 144,
} as const;

interface LevelWorker {
  id: string;
  match_tier: 1 | 2;
  months: number;
  rung: string | null;
  level_confirmed?: boolean | null;
}
interface LevelOrderCase {
  name: string;
  trade_role_kind: string;
  needed: string | null;
  workers: LevelWorker[];
  expected: { order: string[]; fits: Record<string, string | null> };
}

const FIXTURE = JSON.parse(
  readFileSync(join(__dirname, "..", "fixtures", "campus-profile-form-v1.2.json"), "utf8"),
) as {
  schema: string;
  engine_version: string;
  source_commit: string;
  source_paths: string[];
  config: {
    engine_version: string;
    tier_floor_months: number;
    month_bucket: number;
    max_skills_per_posting: number;
    related_skills_default: string;
    band_months: typeof BANDS;
    campus_stored_job_months: Record<string, number>;
    posting_scope_skill_ids: string[];
    level_sort_trade_kinds: string[];
    level_ladders: Record<
      string,
      { rungs: string[]; aliases: Record<string, string>; confirm_from: string }
    >;
  };
  months_cases: { skill: SkillIn; expected_months: number }[];
  release_cases: Case[];
  worked_examples: Case[];
  level_cases: {
    spec_cases: { trade_role_kind: string | null; needed: string | null; expected: unknown }[];
    skip_cases: {
      trade_role_kind: string | null;
      needed: string | null;
      expected_spec: unknown;
      expected_level_group: null;
    }[];
    fit_cases: {
      trade_role_kind: string;
      needed: string;
      rung: string | null;
      level_confirmed: boolean | null;
      expected: "meets" | "not_confirmed" | "below";
    }[];
    order_cases: LevelOrderCase[];
  };
};

function monthsOf(s: SkillIn): number {
  return s.learned_in === "job" && s.band ? BANDS[s.band] : 0;
}

function rowsOf(skills: readonly SkillIn[]): WorkerSkillRow[] {
  return skills.map((s) => {
    const industryId = matchSkillIndustry(s.skill_id) as IndustryId | undefined;
    if (!industryId) throw new Error(`unknown skill ${s.skill_id}`);
    return {
      skillId: s.skill_id as MatchSkillId,
      industryId,
      monthsBucketed: monthsOf(s),
      wants: true,
      startedAt: null,
      endedAt: null,
    };
  });
}

function replay(scenario: Scenario): Expected {
  const j = scenario.job;
  const posted = j.posted_skill_ids;
  const reach = resolveReachSet({
    postedSkillIds: posted,
    relatedDefault: DEFAULT_MATCH_CONFIG.relatedSkillsDefault,
    untickedIds: j.unticked_related_skill_ids ?? [],
    scopeSkillIds: POSTING_SCOPE_SKILL_IDS,
  });
  const reachSet = new Set(reach.reachSkillIds);
  const postedSet = new Set(posted);
  const gate: Expected["gate"] = {};
  const rankKeys: Expected["rank_keys"] = {};
  const inputs: RankInputs[] = [];
  const levelSpec = levelNeededSpec(j.trade_role_kind, j.trade_level ?? null);

  for (const st of scenario.students) {
    if (st.skills.length === 0) {
      gate[st.id] = "unranked";
      continue;
    }
    const rows = rowsOf(st.skills);
    const wanted = wantedSkillIds(rows);
    const heldReach = wanted.filter((id) => reachSet.has(id));
    if (heldReach.length === 0) {
      gate[st.id] = "no_match";
      continue;
    }
    gate[st.id] = "match";
    const tier = matchTierFor(wanted, posted);
    if (tier === null) throw new Error(`no tier for ${st.id}`);
    const skillMonths = skillMonthsFor({
      workerRows: rows,
      postedSkillIds: posted,
      matchedTier: tier,
    });
    const monthsBySkill = new Map<string, number>();
    for (const r of rows) {
      monthsBySkill.set(r.skillId, Math.max(monthsBySkill.get(r.skillId) ?? 0, r.monthsBucketed));
    }
    const pool = heldReach.filter((id) => (tier === 1 ? postedSet.has(id) : true));
    const matchedSkillId = [...pool].sort(
      (a, b) =>
        (monthsBySkill.get(b) ?? 0) - (monthsBySkill.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0),
    )[0]!;
    const industry = matchSkillIndustry(matchedSkillId) as IndustryId;
    const industryMonths = Math.max(
      skillMonths,
      tenureFor(computeIndustryTenure(rows, null, DEFAULT_MATCH_CONFIG.monthBucket), industry),
    );
    const levelGroup = levelSpec
      ? levelFitFor(levelSpec, st.trade_level ?? null, st.level_confirmed ?? null)
      : null;
    const eff = effectiveTier(tier, skillMonths, DEFAULT_MATCH_CONFIG.tierFloorMonths);
    rankKeys[st.id] = {
      tier,
      effective_tier: eff,
      level_group: levelGroup,
      skill_months: skillMonths,
      industry_months: industryMonths,
    };
    inputs.push({
      id: st.id,
      matchTier: tier,
      skillMonths,
      industryMonths,
      ...(levelGroup ? { levelOrder: LEVEL_FIT_ORDER[levelGroup] } : {}),
      lastWorkedAt: null,
      lastActiveAt: st.applied_at ?? "2026-12-01T00:00:00Z",
    });
  }
  return {
    reach_skill_ids: reach.reachSkillIds,
    suggested_related_skill_ids: reach.suggestedRelatedIds,
    gate,
    rank_keys: rankKeys,
    order: [...inputs].sort((a, b) => rankKeyCompare(a, b, DEFAULT_MATCH_CONFIG)).map((x) => x.id),
  };
}

describe("Campus profile-form matching fixture v1.2 (#3302)", () => {
  const root = join(__dirname, "..", "..", "..");

  it("pins engine v1.2, a real source commit and the paths it was read from", () => {
    expect(FIXTURE.schema).toBe("badabhai.campus-match-fixture/1");
    expect(FIXTURE.engine_version).toBe("v1.2");
    expect(FIXTURE.engine_version).toBe(DEFAULT_MATCH_CONFIG.engineVersion);
    expect(FIXTURE.source_commit).toMatch(/^[0-9a-f]{40}$/);
    expect(FIXTURE.source_paths.length).toBeGreaterThan(0);
    for (const path of FIXTURE.source_paths) {
      expect(existsSync(join(root, path)), path).toBe(true);
    }
  });

  it("matches the live engine config, taxonomy scope and level ladders", () => {
    expect(FIXTURE.config.engine_version).toBe(DEFAULT_MATCH_CONFIG.engineVersion);
    expect(FIXTURE.config.tier_floor_months).toBe(DEFAULT_MATCH_CONFIG.tierFloorMonths);
    expect(FIXTURE.config.month_bucket).toBe(DEFAULT_MATCH_CONFIG.monthBucket);
    expect(FIXTURE.config.max_skills_per_posting).toBe(DEFAULT_MATCH_CONFIG.maxSkillsPerPosting);
    expect(FIXTURE.config.related_skills_default).toBe(DEFAULT_MATCH_CONFIG.relatedSkillsDefault);
    expect(FIXTURE.config.band_months).toEqual(BANDS);
    expect(FIXTURE.config.campus_stored_job_months).toEqual({
      under_1y: 6,
      "1_3y": 24,
      "3_5y": 48,
      "5_10y": 84,
      over_10y: 144,
    });
    expect(FIXTURE.config.posting_scope_skill_ids).toEqual([...POSTING_SCOPE_SKILL_IDS]);
    expect(FIXTURE.config.level_sort_trade_kinds).toEqual([...LEVEL_SORT_TRADE_KINDS]);
    for (const kind of LEVEL_SORT_TRADE_KINDS) {
      const ladder = LEVEL_SORT_LADDERS[kind];
      const pinned = FIXTURE.config.level_ladders[kind]!;
      expect(pinned.rungs, kind).toEqual([...ladder.rungs]);
      expect(pinned.aliases, kind).toEqual(ladder.aliases);
    }
  });

  it("pins every band's months, including under_1y = 0 and course = 0", () => {
    for (const c of FIXTURE.months_cases) {
      expect(monthsOf(c.skill)).toBe(c.expected_months);
    }
  });

  it("contains E1..E18 exactly once, plus worked examples 1..8", () => {
    expect(FIXTURE.release_cases.map((c) => c.id)).toEqual(
      Array.from({ length: 18 }, (_, i) => `E${i + 1}`),
    );
    expect(FIXTURE.worked_examples.map((c) => c.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  for (const group of [
    { label: "release cases", cases: FIXTURE.release_cases },
    { label: "worked examples", cases: FIXTURE.worked_examples },
  ]) {
    it.each(group.cases)(`${group.label} $id agrees with engine v1.2`, (c) => {
      for (const s of c.scenarios) {
        expect(s.expected, `${c.id} ${s.name}`).toEqual(replay(s));
      }
    });
  }

  it.each(FIXTURE.level_cases.spec_cases)(
    "levelNeededSpec($trade_role_kind, $needed) agrees with the fixture",
    (c) => {
      expect(levelNeededSpec(c.trade_role_kind, c.needed)).toEqual(c.expected);
    },
  );

  it.each(FIXTURE.level_cases.skip_cases)(
    "level sort is skipped for $trade_role_kind / $needed",
    (c) => {
      expect(levelNeededSpec(c.trade_role_kind, c.needed)).toBe(c.expected_spec);
      expect(c.expected_spec).toBeNull();
      expect(c.expected_level_group).toBeNull();
    },
  );

  it.each(FIXTURE.level_cases.fit_cases)(
    "levelFitFor($trade_role_kind, $needed, $rung, $level_confirmed) = $expected",
    (c) => {
      const spec = levelNeededSpec(c.trade_role_kind, c.needed);
      expect(spec).not.toBeNull();
      expect(levelFitFor(spec!, c.rung, c.level_confirmed)).toBe(c.expected);
    },
  );

  it.each(FIXTURE.level_cases.order_cases)("level order: $name", (c) => {
    const spec = levelNeededSpec(c.trade_role_kind, c.needed);
    const inputs: RankInputs[] = c.workers.map((w) => ({
      id: w.id,
      matchTier: w.match_tier,
      skillMonths: w.months,
      industryMonths: w.months,
      ...(spec
        ? { levelOrder: LEVEL_FIT_ORDER[levelFitFor(spec, w.rung, w.level_confirmed ?? null)] }
        : {}),
      lastWorkedAt: null,
      lastActiveAt: "2026-11-01T00:00:00.000Z",
    }));
    const order = [...inputs]
      .sort((a, b) => rankKeyCompare(a, b, DEFAULT_MATCH_CONFIG))
      .map((x) => x.id);
    expect(order).toEqual(c.expected.order);
    expect([...order].sort()).toEqual(c.workers.map((w) => w.id).sort());
    for (const w of c.workers) {
      expect(
        spec ? levelFitFor(spec, w.rung, w.level_confirmed ?? null) : null,
        `${c.name} ${w.id}`,
      ).toBe(c.expected.fits[w.id]);
    }
  });
});
