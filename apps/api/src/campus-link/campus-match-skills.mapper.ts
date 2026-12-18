import {
  MATCH_SKILLS,
  MATCH_SKILL_RELATION_PAIRS,
  POSTING_SCOPE_SKILL_IDS,
  matchSkillLabel,
} from "@badabhai/taxonomy";
import type { z } from "zod";
import type { CampusMatchSkillsSchema } from "./campus-link.contract";
import { contentVersion } from "./campus-version";

/**
 * #3301 — the Campus API's view of the matching taxonomy (Campus job v2 B1, spec §6 B1, owner
 * ruling R7 of 17 Dec 2026).
 *
 * Built from the SINGLE source: `MATCH_SKILL_RELATION_PAIRS` (undirected, one entry per edge),
 * `POSTING_SCOPE_SKILL_IDS` and the `MATCH_SKILLS` vocabulary's labels (`matchSkillLabel`). No
 * second list is kept here; adding a pair, scope id or label in `packages/taxonomy` changes the
 * answer and therefore `match_version`.
 *
 * THE VERSION IS THE CONTENT. `match_version` is the sha256 hex of everything else in the answer as
 * canonical JSON (keys sorted, arrays in order), so every server gives the same string for the same
 * catalogue and any change to a pair, scope id or label changes it. Campus stores it with the
 * cached copy and watches for a change (spec B4).
 */

type CampusMatchSkills = z.input<typeof CampusMatchSkillsSchema>;

export interface CampusMatchSkillsInput {
  readonly pairs: readonly (readonly [string, string])[];
  readonly scopeSkillIds: readonly string[];
  readonly skillLabels: Readonly<Record<string, string>>;
}

/** Shape any taxonomy snapshot into the Campus answer, stamping its content version. */
export function buildCampusMatchSkills(input: CampusMatchSkillsInput): CampusMatchSkills {
  const body = {
    related_skill_pairs: input.pairs.map(([a, b]) => [a, b] as [string, string]),
    scope_skill_ids: [...input.scopeSkillIds],
    skill_labels: Object.fromEntries(
      Object.entries(input.skillLabels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  };
  return { match_version: contentVersion(body), ...body };
}

/** The live answer, straight from `@badabhai/taxonomy`. */
export function toCampusMatchSkills(): CampusMatchSkills {
  const ids = new Set<string>();
  for (const [a, b] of MATCH_SKILL_RELATION_PAIRS) {
    ids.add(a);
    ids.add(b);
  }
  for (const id of POSTING_SCOPE_SKILL_IDS) ids.add(id);
  for (const skill of MATCH_SKILLS) ids.add(skill.skillId);

  const skillLabels: Record<string, string> = {};
  for (const id of [...ids].sort()) {
    const label = matchSkillLabel(id);
    if (label === undefined) {
      // Fail closed: every id here comes from the closed match-skill vocabulary.
      throw new Error(`match skill has no label: ${id}`);
    }
    skillLabels[id] = label;
  }

  return buildCampusMatchSkills({
    pairs: MATCH_SKILL_RELATION_PAIRS,
    scopeSkillIds: POSTING_SCOPE_SKILL_IDS,
    skillLabels,
  });
}
