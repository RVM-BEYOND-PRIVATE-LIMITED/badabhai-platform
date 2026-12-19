/**
 * Q1 — the match-vocabulary tripwire.
 *
 * The safety property under test is ONE distinction:
 *
 *     MISSING_DECISION            no key   -> must FAIL
 *     INTENTIONALLY_UNMATCHED   key, []  -> may PASS
 *
 * Both reach nothing at match time. Only one of them is an answer. Every other assertion here
 * exists to stop that distinction being eroded — by widening the universe back to
 * `SKILL_CORPUS`, by treating an absent key as an empty decision, or by counting a mapping
 * that points at an `mskill_*` which does not exist.
 *
 * These tests read committed files and code only. No database, no pooler.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ATTRIBUTE_TO_MATCH_SKILLS, MATCH_SKILLS, SKILL_CORPUS } from "@badabhai/taxonomy";

import { batchScopeSkillIds } from "./embed-skill-aliases";
import { CRITERIA } from "./promote-skills";
import { missingProvenance } from "./evidence-provenance";
import {
  classifyVocabularyDecision,
  vocabularyCoverage,
  vocabularyTripwireError,
} from "./match-vocabulary-coverage";

const BATCH = "data/taxonomy/batches/batch_2026-08-16T14-30-41Z-remediation-phase9d";
const VALID = new Set(["mskill_fitter", "mskill_plumber"]);

interface Artifact {
  batch: string;
  universe: string;
  promotable_skills: number;
  promotable_also_in_skill_corpus: number;
  skill_corpus_size: number;
  match_vocabulary_size: number;
  bridge_keys: number;
  counts: Record<string, number>;
  by_decision: Record<string, string[]>;
  blocking: string[];
  tripwire_passed: boolean;
  decisions_generated: number;
  mappings_proposed: number;
}

const artifact = JSON.parse(
  readFileSync(
    join(
      __dirname,
      "..",
      "..",
      "..",
      "docs",
      "registers",
      "taxonomy-decisions",
      "q1-match-vocabulary-coverage.json",
    ),
    "utf8",
  ),
) as Artifact;

// ---------------------------------------------------------------------------
// THE DISTINCTION.
// ---------------------------------------------------------------------------
describe("missing a decision is not the same as deciding not to match", () => {
  it("an ABSENT key is MISSING_DECISION", () => {
    expect(classifyVocabularyDecision("skill_x", {}, VALID)).toBe("MISSING_DECISION");
  });

  it("a PRESENT key with [] is an explicit decision, and passes", () => {
    expect(classifyVocabularyDecision("skill_x", { skill_x: [] }, VALID)).toBe(
      "INTENTIONALLY_UNMATCHED",
    );
    expect(vocabularyCoverage(["skill_x"], { skill_x: [] }, VALID).passed).toBe(true);
  });

  it("the two are distinguished even though BOTH reach nothing at match time", () => {
    const missing = vocabularyCoverage(["a"], {}, VALID);
    const decided = vocabularyCoverage(["a"], { a: [] }, VALID);
    expect(missing.passed).toBe(false);
    expect(decided.passed).toBe(true);
    // Same runtime reach, opposite verdicts. That IS the safety property.
    expect(missing.counts.MISSING_DECISION).toBe(1);
    expect(decided.counts.INTENTIONALLY_UNMATCHED).toBe(1);
  });

  it("an inherited property is not a decision — hasOwnProperty, not `in`", () => {
    // `{}.toString` is truthy through the prototype chain; a naive `id in bridge` or
    // `bridge[id] !== undefined` would read Object.prototype members as decisions.
    expect(classifyVocabularyDecision("toString", {}, VALID)).toBe("MISSING_DECISION");
    expect(classifyVocabularyDecision("constructor", {}, VALID)).toBe("MISSING_DECISION");
  });
});

describe("a mapping must resolve to be a mapping", () => {
  it("maps to a real mskill -> MATCHED", () => {
    expect(classifyVocabularyDecision("a", { a: ["mskill_fitter"] }, VALID)).toBe("MATCHED");
  });

  it("maps to an unknown mskill -> INVALID_TARGET, and blocks", () => {
    const cov = vocabularyCoverage(["a"], { a: ["mskill_typo"] }, VALID);
    expect(cov.counts.INVALID_TARGET).toBe(1);
    expect(cov.passed).toBe(false);
    expect(cov.blocking).toEqual(["a"]);
  });

  it("one bad target among good ones still blocks", () => {
    expect(classifyVocabularyDecision("a", { a: ["mskill_fitter", "mskill_nope"] }, VALID)).toBe(
      "INVALID_TARGET",
    );
  });
});

describe("the refusal", () => {
  it("is null when everything is decided", () => {
    expect(
      vocabularyTripwireError(vocabularyCoverage(["a"], { a: [] }, VALID), "s", "b"),
    ).toBeNull();
  });

  it("names the blocking skills and both ways to resolve them", () => {
    const msg = vocabularyTripwireError(vocabularyCoverage(["a"], {}, VALID), "s", "b") ?? "";
    expect(msg).toContain("a");
    expect(msg).toContain("ATTRIBUTE_TO_MATCH_SKILLS");
    expect(msg).toMatch(/mapping into the match vocabulary/);
    expect(msg).toMatch(/stays an attribute/);
    // It must say it will not decide for you.
    expect(msg).toMatch(/NOT waivable/);
  });
});

// ---------------------------------------------------------------------------
// THE UNIVERSE. The specific way this went wrong before.
// ---------------------------------------------------------------------------
describe("the universe is the promotable batch, NOT SKILL_CORPUS", () => {
  const scope = batchScopeSkillIds(BATCH);

  it("is the batch that would actually promote", () => {
    expect(scope).toHaveLength(96);
    expect(artifact.promotable_skills).toBe(96);
    expect(artifact.universe).toMatch(/promotable batch/);
  });

  it("and SKILL_CORPUS is a DIFFERENT, non-overlapping set — the whole reason the gap existed", () => {
    const corpusIds = new Set(SKILL_CORPUS.map((s) => s.skillId));
    expect(corpusIds.size).toBe(49);
    // Zero overlap. The exhaustiveness test in @badabhai/taxonomy therefore asks its question
    // of NONE of the 96. If this ever becomes non-zero the two universes are converging and
    // the note below should be revisited — but it must never be assumed.
    expect(scope.filter((id) => corpusIds.has(id))).toEqual([]);
    expect(artifact.promotable_also_in_skill_corpus).toBe(0);
  });

  it("the SKILL_CORPUS universe never ASKS about the 96 — the trap, stated durably", () => {
    // Both universes pass now that the dispositions are applied, so pass/fail no longer
    // distinguishes them. The durable statement of the trap is about COVERAGE, not verdict:
    // running over the corpus examines 49 skills and says nothing whatsoever about the 96.
    // That silence is what let them be promotable-and-unreachable in the first place, and it
    // would be just as silent about a 97th skill added tomorrow.
    const valid = new Set(MATCH_SKILLS.map((m) => m.skillId));
    const wrongUniverse = vocabularyCoverage(
      SKILL_CORPUS.map((s) => s.skillId),
      ATTRIBUTE_TO_MATCH_SKILLS,
      valid,
    );
    const rightUniverse = vocabularyCoverage(
      batchScopeSkillIds(BATCH),
      ATTRIBUTE_TO_MATCH_SKILLS,
      valid,
    );

    expect(wrongUniverse.total).toBe(49);
    expect(rightUniverse.total).toBe(96);
    const examined = new Set([
      ...wrongUniverse.byDecision.MATCHED,
      ...wrongUniverse.byDecision.INTENTIONALLY_UNMATCHED,
      ...wrongUniverse.byDecision.MISSING_DECISION,
      ...wrongUniverse.byDecision.INVALID_TARGET,
    ]);
    for (const id of batchScopeSkillIds(BATCH)) expect(examined.has(id), id).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// THE MEASUREMENT.
// ---------------------------------------------------------------------------
describe("current coverage, as committed", () => {
  it("the artifact carries provenance", () => {
    expect(missingProvenance(artifact)).toEqual([]);
  });

  it("all 96 now carry a decision — the tripwire PASSES (owner-ratified 2026-08-26)", () => {
    // This test previously asserted the opposite: 96/96 MISSING and a failing tripwire. It was
    // updated deliberately, in the commit that applied the ratified dispositions, which is the
    // only way it should ever change.
    expect(artifact.counts["MATCHED"]).toBe(5);
    expect(artifact.counts["INTENTIONALLY_UNMATCHED"]).toBe(91);
    expect(artifact.counts["MISSING_DECISION"]).toBe(0);
    expect(artifact.counts["INVALID_TARGET"]).toBe(0);
    expect(artifact.tripwire_passed).toBe(true);
    expect(artifact.blocking).toEqual([]);
  });

  it("passing means DECIDED, not mapped — 91 of the 96 still reach nothing", () => {
    // The gate's whole point is that these two are different. A PASS here must never be read
    // as "the 96 are matched"; it means somebody answered the question for each of them.
    expect(artifact.counts["INTENTIONALLY_UNMATCHED"]).toBeGreaterThan(
      (artifact.counts["MATCHED"] ?? 0) * 15,
    );
  });

  it("the tripwire reproduces from source — the artifact is not a stale hand-edit", () => {
    const live = vocabularyCoverage(
      batchScopeSkillIds(BATCH),
      ATTRIBUTE_TO_MATCH_SKILLS,
      new Set(MATCH_SKILLS.map((m) => m.skillId)),
    );
    expect(live.counts).toEqual(artifact.counts);
    expect(live.blocking).toEqual(artifact.blocking);
    expect(live.passed).toBe(artifact.tripwire_passed);
  });
});

// ---------------------------------------------------------------------------
// WHERE THE TRIPWIRE LIVES, and why it is not a criterion.
// ---------------------------------------------------------------------------
describe("the tripwire is a batch precondition, not a per-skill criterion", () => {
  it("the closed criteria set is still exactly seven — it was NOT grown", () => {
    // `promote-skills.test.ts` records a deliberate decision to fold new invariants into
    // existing composites rather than extend CRITERIA. Coverage is a property of the SET
    // being promoted, not of one skill's readiness, so it is enforced the way --sweep and
    // --eval are: a precondition that runs before judging.
    expect(CRITERIA).toHaveLength(7);
    for (const c of CRITERIA) expect(c).not.toMatch(/VOCAB|MATCH_SKILL/);
  });

  it("is structurally unwaivable — the refusal takes no waiver set", () => {
    // Every criterion can be waived by a human who reviewed the evidence. This one cannot,
    // because there is no such thing as reviewing a decision that was never made: the only
    // way to clear it is to make the decision. Enforced by the signature, not by convention.
    expect(vocabularyTripwireError).toHaveLength(3); // coverage, script, batchDir — no waivers
  });
});

// ---------------------------------------------------------------------------
// WHAT TASK 20 MUST NOT HAVE DONE.
// ---------------------------------------------------------------------------
describe("the tripwire itself still decides nothing", () => {
  it("it generated no mapping — every decision came from the owner", () => {
    expect(artifact.decisions_generated).toBe(0);
    expect(artifact.mappings_proposed).toBe(0);
  });

  it("the bridge now covers BOTH universes: 49 corpus + 96 promotable", () => {
    // Widened by the ratified Q1 decision. Before it, a promotable skill could go live
    // reaching nothing with no test failing, because the exhaustiveness question was only
    // ever asked of the corpus.
    expect(Object.keys(ATTRIBUTE_TO_MATCH_SKILLS)).toHaveLength(145);
    expect(artifact.bridge_keys).toBe(145);
  });

  it("MATCH_SKILLS was NOT expanded to make the batch fit", () => {
    // 62 of the 96 are in trades the vocabulary does not represent. The owner ruled they stay
    // unmatched rather than earning new concepts; vocabulary expansion is a separate decision.
    // The artifact is the dated record (18). #2022 (owner ruling 2026-10-06) later APPENDED eight
    // skills for trade forms that derived nothing; no promotable skill maps to any of them.
    // Middle Way E0 (Q3, owner-approved 2026-10-31) minted ONE more — mskill_3d_designer,
    // split off the generic designer — again as its own approved decision, not batch fit.
    // The CEO-pack reconcile (2026-11-02) minted TWO more — mskill_cad_designer_3d (the
    // trade's permanent ID) and the mskill_welder umbrella — same carve-out, not batch fit.
    // + 1: Phase 2 #6 (CEO Launch Plan Pack v1, sheet 14, 2026-11-03) minted the PLC trade.
    // + 1: Phase 2 #7 (sheet 16, 2026-11-03) minted the EDM / wire-cut trade.
    // + 1: Phase 2 #9 (sheet 22, 2026-11-04) minted the injection-moulding trade.
    // + 1: Phase 2 #8 (sheet 17, 2026-11-04) minted the heat-treatment trade.
    // + 1: Phase 2 #10 (sheet 23, 2026-11-04) minted the production supervisor.
    // + 1: Phase 2 #11 (sheet 19, 2026-11-04) minted the foundry / forging trade.
    // + 38: CEO pack v2 (#3001, ruled 2026-11-23) minted one skill per new trade.
    // + 2: #3278 (owner ruling 2026-12-19) minted one skill per design trade.
    expect(MATCH_SKILLS).toHaveLength(18 + 8 + 9 + 38 + 2);
    expect(artifact.match_vocabulary_size).toBe(18);
  });

  it("the pending D-7 decisions are still pending", () => {
    // skill_boring and skill_chassis_fitting must not have acquired a mapping as a side
    // effect of closing a coverage hole.
    expect(ATTRIBUTE_TO_MATCH_SKILLS["skill_boring"]).toEqual([]);
    expect(ATTRIBUTE_TO_MATCH_SKILLS["skill_dimensional_inspection"]).toEqual([
      "mskill_quality_inspector",
    ]);
    // chassis_fitting is not a corpus skill and must not have been added to the bridge.
    expect(
      Object.prototype.hasOwnProperty.call(ATTRIBUTE_TO_MATCH_SKILLS, "skill_chassis_fitting"),
    ).toBe(false);
  });
});
