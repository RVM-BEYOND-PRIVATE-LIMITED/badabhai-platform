import {
  MATCH_SKILLS,
  MATCH_SKILL_RELATION_PAIRS,
  POSTING_SCOPE_SKILL_IDS,
  RELATED_MATCH_SKILLS,
  matchSkillLabel,
  type MatchSkillId,
} from "@badabhai/taxonomy";
import { describe, expect, it } from "vitest";
import { CampusMatchSkillsSchema } from "./campus-link.contract";
import { buildCampusMatchSkills, toCampusMatchSkills } from "./campus-match-skills.mapper";
import { contentVersion } from "./campus-version";

describe("toCampusMatchSkills (#3301)", () => {
  const answer = toCampusMatchSkills();

  it("parses against the published schema and carries every matching label", () => {
    expect(CampusMatchSkillsSchema.safeParse(answer).success).toBe(true);
    const expectedLabels = Object.fromEntries(
      [...MATCH_SKILLS]
        .map((s) => [s.skillId, matchSkillLabel(s.skillId)] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    expect(answer.skill_labels).toEqual(expectedLabels);
    expect(Object.keys(answer.skill_labels)).toHaveLength(MATCH_SKILLS.length);
  });

  it("agrees with the engine's RELATED_MATCH_SKILLS edge for edge, both directions", () => {
    const fromPairs = new Map<string, Set<string>>();
    for (const skill of MATCH_SKILLS) fromPairs.set(skill.skillId, new Set());
    for (const [a, b] of answer.related_skill_pairs) {
      fromPairs.get(a)?.add(b);
      fromPairs.get(b)?.add(a);
    }
    for (const skill of MATCH_SKILLS) {
      expect([...(fromPairs.get(skill.skillId) ?? [])].sort(), skill.skillId).toEqual([
        ...RELATED_MATCH_SKILLS[skill.skillId as MatchSkillId],
      ]);
    }
    // The published pair list is the taxonomy export itself, not a re-spelt copy.
    expect(answer.related_skill_pairs).toEqual(MATCH_SKILL_RELATION_PAIRS.map(([a, b]) => [a, b]));
  });

  it("publishes exactly the posting scope the engine uses", () => {
    expect(answer.scope_skill_ids).toEqual([...POSTING_SCOPE_SKILL_IDS]);
    for (const id of answer.scope_skill_ids) {
      expect(answer.skill_labels[id], id).toBeDefined();
    }
    for (const [a, b] of answer.related_skill_pairs) {
      expect(answer.skill_labels[a], a).toBeDefined();
      expect(answer.skill_labels[b], b).toBeDefined();
    }
  });

  it("stamps the version of everything else in the answer", () => {
    const { match_version, ...rest } = answer;
    expect(match_version).toBe(contentVersion(rest));
    expect(match_version).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is stable across calls, and changes when any pair, scope id or label changes", () => {
    const base = toCampusMatchSkills();
    expect(toCampusMatchSkills()).toEqual(answer);
    expect(base.match_version).toBe(answer.match_version);

    const source = {
      pairs: answer.related_skill_pairs as [string, string][],
      scopeSkillIds: [...answer.scope_skill_ids],
      skillLabels: { ...answer.skill_labels },
    };
    const original = buildCampusMatchSkills(source).match_version;
    expect(original).toBe(answer.match_version);

    const pairChanged = buildCampusMatchSkills({
      ...source,
      pairs: [...source.pairs, ["mskill_fitter", "mskill_vmc_operator"]],
    });
    expect(pairChanged.match_version).not.toBe(original);

    const pairOrderChanged = buildCampusMatchSkills({
      ...source,
      pairs: source.pairs.map(([a, b]) => [b, a]),
    });
    expect(pairOrderChanged.match_version).not.toBe(original);

    const scopeChanged = buildCampusMatchSkills({
      ...source,
      scopeSkillIds: source.scopeSkillIds.slice(1),
    });
    expect(scopeChanged.match_version).not.toBe(original);

    const labelChanged = buildCampusMatchSkills({
      ...source,
      skillLabels: { ...source.skillLabels, mskill_vmc_operator: "VMC Operator (old)" },
    });
    expect(labelChanged.match_version).not.toBe(original);
  });
});
