import { describe, expect, it, vi } from "vitest";
import { deriveWorkerSkills, matchTierFor, workerSkillDeriveInput } from "@badabhai/match-engine";
import { loadQuestionPackCorpus, type PackRecord } from "@badabhai/db";
import {
  PACK_ANSWER_SKILLS,
  POSTING_TRADE_KINDS,
  TRADE_CATALOGUE,
  isInPostingScope,
  matchSkillLabel,
  packAnswerFromStoredRow,
  postingTradeFor,
  postingTradeSkillIds,
  scopePostingSkills,
  type MatchSkillId,
} from "@badabhai/taxonomy";
import type { QuestionPack } from "@badabhai/ai-contracts";

import { CandidateSearchSchema } from "../candidates/candidate-search.dto";
import type {
  CandidatePoolQuery,
  CandidateSearchRepository,
} from "../candidates/candidate-search.repository";
import {
  CandidateSearchService,
  expandSameLabelRoles,
} from "../candidates/candidate-search.service";
import type { RequestContext } from "../common/request-context";
import type { EventsService } from "../events/events.service";
import { PostingTradesService } from "../posting-trades/posting-trades.service";
import { toCorpusItem } from "../profiling/corpus-packs.fixture";
import type { PackRegistryService } from "../profiling/pack-registry.service";
import { releaseServiceFor } from "../trade-release/trade-release.test-support";
import { attributesFor } from "./form-onboarding.test-support";
import type { MatchConfigService } from "./match-config.service";
import type { WorkerSkillsRepository } from "./worker-skills.repository";

/**
 * Wave 4 end-to-end, offline half (#3278).
 *
 * The two design trades added on 17 Dec 2026's owner ruling:
 *  - T61 Civil / Structural Designer
 *  - T62 Architectural / Interior Designer
 *
 * For each trade:
 *  - a synthetic worker answering the claim question holds the base skill;
 *  - a posting for the trade scopes to that skill and no global scope entry is added;
 *  - related pairs reach the issue's named neighbours at tier 2 and unrelated skills never;
 *  - the company search filter maps the skill.
 */

const WAVE4 = TRADE_CATALOGUE.filter((e) => e.wave === 4);
const CORPUS = loadQuestionPackCorpus().packs;

function activePack(packId: string): PackRecord {
  const active = CORPUS.filter((p) => p.pack_id === packId && p.status === "active");
  if (active.length !== 1) throw new Error(`${packId} has ${active.length} active versions`);
  return active[0]!;
}

function derivedSkills(packId: string, answers: Record<string, readonly string[]>): string[] {
  const pack = activePack(packId);
  const packAnswers = attributesFor(pack, answers).flatMap((attribute) => {
    const answer = packAnswerFromStoredRow({
      packId: pack.pack_id,
      attributeKey: attribute.attributeKey,
      valueText: attribute.valueKind === "text" ? (attribute.value as string) : null,
      valueTextList:
        attribute.valueKind === "text_list" ? [...(attribute.value as readonly string[])] : null,
    });
    return answer ? [answer] : [];
  });
  const input = workerSkillDeriveInput({ profile: null, secondaryRoleIds: [], packAnswers });
  return input === null
    ? []
    : deriveWorkerSkills(input)
        .map((row) => row.skillId)
        .sort();
}

const ENGINE_PACKS = new Map<string, QuestionPack | null>();
function activeEnginePack(familyId: string): QuestionPack | null {
  if (!ENGINE_PACKS.has(familyId)) {
    const active = CORPUS.filter((p) => p.family_id === familyId && p.status === "active");
    const record = active.length === 1 ? active[0]! : null;
    ENGINE_PACKS.set(
      familyId,
      record === null
        ? null
        : {
            pack_id: record.pack_id,
            version: record.version,
            family_id: record.family_id,
            locale: record.locale ?? "hi-IN",
            status: "active",
            content_hash: `corpus_${record.pack_id}_${record.version}`,
            items: (record.items as unknown as Array<Record<string, unknown>>).map(toCorpusItem),
          },
    );
  }
  return ENGINE_PACKS.get(familyId)!;
}

function postingTrades(): PostingTradesService {
  const packs = {
    loadForFamily: async (familyId: string) => activeEnginePack(familyId),
  } as unknown as PackRegistryService;
  return new PostingTradesService(packs, releaseServiceFor(WAVE4.map((e) => e.roleKind)));
}

function searchHarness() {
  const repo = {
    searchPool: vi.fn(async (_query: CandidatePoolQuery) => ({
      counts: { total: 0, matched: 0, unrecorded: 0 },
      rows: [],
    })),
    listPoolCities: vi.fn(async () => [] as string[]),
    listWantedRoles: vi.fn(async () => [] as string[]),
  };
  const service = new CandidateSearchService(
    repo as unknown as CandidateSearchRepository,
    { listStatedTradeLevels: vi.fn(async () => []) } as unknown as WorkerSkillsRepository,
    { get: vi.fn(async () => ({ tierFloorMonths: 36 })) } as unknown as MatchConfigService,
    { emit: vi.fn(async () => undefined) } as unknown as EventsService,
  );
  return { service, repo };
}

const PAYER = "11111111-1111-4111-8111-111111111111";
const CTX = { correlationId: "corr-3278", requestId: "req-3278" } as RequestContext;

/** First non-escape chip of the claim question that the ACTIVE pack still offers. */
function firstClaimChip(packId: string, claimKey: string): string {
  const pack = activePack(packId);
  const item = pack.items.find((i) => i.question_key === claimKey)!;
  const offered = new Set(
    (item.options ?? []).filter((o) => o.is_none_of_above !== true).map((o) => o.option_key),
  );
  const mapped = Object.keys(PACK_ANSWER_SKILLS[packId]?.[claimKey] ?? {});
  const chip = mapped.find((o) => offered.has(o));
  if (!chip) throw new Error(`${packId}.${claimKey} has no mapped chip on the active pack`);
  return chip;
}

describe("wave 4 catalogue shape (#3278)", () => {
  it("covers the two design trades and their owner-ruled related pairs", () => {
    expect(WAVE4.map((e) => e.code).sort()).toEqual(["T61", "T62"]);
    for (const e of WAVE4) expect(e.claimQuestionKey, e.code).toBeDefined();
    const byCode = new Map(WAVE4.map((e) => [e.code, e]));
    expect(byCode.get("T61")?.relatedTo).toEqual(["mskill_designer", "mskill_cad_designer_3d"]);
    expect(byCode.get("T62")?.relatedTo).toEqual(["mskill_interior_designer"]);
  });

  it("stays out of the 16-trade global posting scope (Wave 1-3 pattern)", () => {
    expect(POSTING_TRADE_KINDS).toEqual(
      expect.arrayContaining(["civil_structural_designer", "architectural_designer"]),
    );
    for (const trade of WAVE4) {
      expect(isInPostingScope(trade.matchSkillId), trade.code).toBe(false);
      expect(postingTradeSkillIds(trade.roleKind), trade.code).toContain(trade.matchSkillId);
    }
  });

  it("pairs each trade with the issue's named neighbours and nothing else", () => {
    expect(matchTierFor(["mskill_designer"], ["mskill_civil_structural_designer"])).toBe(2);
    expect(matchTierFor(["mskill_cad_designer_3d"], ["mskill_civil_structural_designer"])).toBe(2);
    expect(matchTierFor(["mskill_interior_designer"], ["mskill_architectural_designer"])).toBe(2);
    expect(matchTierFor(["mskill_cnc_turner"], ["mskill_civil_structural_designer"])).toBeNull();
    expect(matchTierFor(["mskill_cnc_turner"], ["mskill_architectural_designer"])).toBeNull();
  });
});

describe.each(WAVE4)("$code $packId — profile, posting, tier, search", (trade) => {
  const claimKey = trade.claimQuestionKey!;
  const chip = firstClaimChip(trade.packId, claimKey);

  it("a synthetic worker answering the claim question holds the base skill", () => {
    expect(derivedSkills(trade.packId, { [claimKey]: [chip] })).toContain(trade.matchSkillId);
  });

  it("a posting for the trade stores and scopes to that skill alone", async () => {
    const service = postingTrades();
    const form = await service.formFor(trade.roleKind);
    expect(form?.pack_id, `${trade.code} form`).toBe(trade.packId);
    const rungs = postingTradeFor(trade.roleKind)!.ladder;
    for (const { rung } of rungs.slice(0, 3)) {
      const selection = await service.normalizeSelection(trade.roleKind, rung, {});
      expect(selection.matchSkillIds).toEqual([trade.matchSkillId as MatchSkillId]);
    }
    expect(scopePostingSkills(trade.roleKind, [])).toEqual({
      kept: [trade.matchSkillId],
      dropped: [],
    });
  });

  it("tier 1 for the holder, tier 2 for a named related holder, null for an unrelated holder", () => {
    expect(
      matchTierFor([trade.matchSkillId as MatchSkillId], [trade.matchSkillId as MatchSkillId]),
    ).toBe(1);
    for (const related of trade.relatedTo) {
      expect(matchTierFor([related as MatchSkillId], [trade.matchSkillId as MatchSkillId])).toBe(2);
    }
    expect(
      matchTierFor(["mskill_plumber" as MatchSkillId], [trade.matchSkillId as MatchSkillId]),
    ).toBeNull();
  });

  it("the company search filter maps the skill", async () => {
    expect(CandidateSearchSchema.safeParse({ skill_ids: [trade.matchSkillId] }).success).toBe(true);
    const { service, repo } = searchHarness();
    const { roles } = await service.filters();
    const option = roles.find((role) =>
      expandSameLabelRoles([role.id]).includes(trade.matchSkillId),
    );
    expect(option, `${trade.code} search option`).toBeDefined();
    expect(option!.label).toBe(matchSkillLabel(trade.matchSkillId as MatchSkillId));
    await service.search(PAYER, CandidateSearchSchema.parse({ skill_ids: [option!.id] }), CTX);
    expect(repo.searchPool.mock.calls[0]![0].skillIds).toContain(trade.matchSkillId);
  });
});
