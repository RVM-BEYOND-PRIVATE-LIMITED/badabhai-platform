import "reflect-metadata";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type DbClient } from "@badabhai/db";
import { rankKeyCompare, type RankInputs } from "@badabhai/match-engine";

import { MatchApplyService } from "./match-apply.service";
import { MatchConfigRepository } from "./match-config.repository";
import { MatchConfigService } from "./match-config.service";
import { WorkerSkillsRepository } from "./worker-skills.repository";

/**
 * ADR-0072 test 4 (#3204 B4): "the rank output for a worker with no Campus-form rows is
 * byte-identical before and after".
 *
 * THE GOLDEN WAS WRITTEN ON THE BASE CODE. The first commit of the B4 PR added this file and
 * `__fixtures__/skill-origin-rank-identity.golden.json` BEFORE any skill-origin change, by running
 * it once with `UPDATE_SKILL_ORIGIN_GOLDEN=1`. Every later run (B4's code, and every change after
 * it) must reproduce that file byte for byte. Never regenerate it to make this test pass: a
 * difference IS the regression this test exists to catch.
 *
 * WHAT "RANK OUTPUT" COVERS, end to end on a real Postgres, for workers who hold only
 * `derived_coarse`, `interview` and `ops` rows (wanted and not, exact and related, ties):
 *   1. moment ③: the `job_reach` rows the API's own materializer writes (tier, matched skill);
 *   2. moment ⑤: the frozen rank inputs `MatchApplyService.trySnapshot` computes at apply time;
 *   3. moment ⑥: the order `rankKeyCompare` gives those inputs.
 *
 *   RUN_DB_TESTS=1 pnpm --filter @badabhai/api run test skill-origin-rank-identity.db
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";
const GOLDEN = join(__dirname, "__fixtures__", "skill-origin-rank-identity.golden.json");

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

const INDUSTRY = "ind_industrial_manufacturing";
const POSTED = "mskill_cnc_turner";
/** A curated neighbour of the CNC Turner (`relatedMatchSkills`). */
const RELATED = "mskill_cnc_grinding_operator";
const OTHER = "mskill_vmc_operator";
const POSTING = uuid(0x72040101);
const PAYER = uuid(0x72040102);
const ACTIVE_AT = "2026-01-01T00:00:00.000Z";

type Source = "derived_coarse" | "interview" | "ops";
interface FixtureWorker {
  readonly label: string;
  readonly id: string;
  readonly skills: readonly (readonly [
    skill: string,
    months: number,
    wants: boolean,
    source: Source,
  ])[];
  readonly industryMonths?: number;
}

/** Every worker holds only the three pre-B4 sources. */
const WORKERS: readonly FixtureWorker[] = [
  { label: "exact-interview-24", id: uuid(0x72040001), skills: [[POSTED, 24, true, "interview"]] },
  {
    label: "exact-derived-48",
    id: uuid(0x72040002),
    skills: [[POSTED, 48, true, "derived_coarse"]],
    industryMonths: 60,
  },
  {
    label: "exact-ops-12-plus-other",
    id: uuid(0x72040003),
    skills: [
      [POSTED, 12, true, "ops"],
      [OTHER, 60, true, "interview"],
    ],
  },
  {
    label: "related-48-promoted",
    id: uuid(0x72040004),
    skills: [[RELATED, 48, true, "interview"]],
  },
  { label: "related-12", id: uuid(0x72040005), skills: [[RELATED, 12, true, "derived_coarse"]] },
  { label: "exact-not-wanted", id: uuid(0x72040006), skills: [[POSTED, 60, false, "interview"]] },
  {
    label: "exact-interview-24-tie",
    id: uuid(0x72040007),
    skills: [[POSTED, 24, true, "interview"]],
  },
  {
    label: "exact-and-related",
    id: uuid(0x72040008),
    skills: [
      [POSTED, 6, true, "ops"],
      [RELATED, 72, true, "derived_coarse"],
    ],
    industryMonths: 72,
  },
];

describe.skipIf(!RUN)("ADR-0072 test 4 — rank output without Campus-form rows is unchanged", () => {
  let client!: DbClient;

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL, { max: 1 });
    await cleanup(client);
    await seed(client);
  }, 60_000);

  afterAll(async () => {
    await cleanup(client);
    await client.sql.end({ timeout: 5 });
  });

  it("reproduces the golden written on the base code, byte for byte", async () => {
    const actual = `${JSON.stringify(await rankOutput(client), null, 2)}\n`;
    if (process.env.UPDATE_SKILL_ORIGIN_GOLDEN === "1") {
      writeFileSync(GOLDEN, actual, "utf8");
    }
    expect(existsSync(GOLDEN), "the golden file is missing").toBe(true);
    expect(actual).toBe(readFileSync(GOLDEN, "utf8"));
  }, 60_000);
});

/** Moments ③, ⑤ and ⑥ for the fixture, labelled so the output never names a generated id. */
async function rankOutput(client: DbClient) {
  const skills = new WorkerSkillsRepository(client.db);
  const config = new MatchConfigService(new MatchConfigRepository(client.db));
  const apply = new MatchApplyService(client.db, skills, config);
  const cfg = await config.get();
  const labelOf = new Map(WORKERS.map((w) => [w.id, w.label]));

  const reach = await client.sql<
    { worker_id: string; match_tier: number; matched_skill_id: string }[]
  >`
    SELECT worker_id::text, match_tier, matched_skill_id FROM job_reach
    WHERE job_posting_id = ${POSTING}::uuid ORDER BY worker_id`;

  const ranked: (RankInputs & { label: string })[] = [];
  const snapshots: Record<string, unknown> = {};
  for (const w of WORKERS) {
    const snap = await apply.trySnapshot(w.id, POSTING);
    snapshots[w.label] = snap;
    if (snap) {
      ranked.push({
        label: w.label,
        id: w.id,
        matchTier: snap.matchTier,
        skillMonths: snap.skillMonths,
        industryMonths: snap.industryMonths,
        lastWorkedAt: snap.lastWorkedAt,
        lastActiveAt: ACTIVE_AT,
      } as RankInputs & { label: string });
    }
  }
  ranked.sort((a, b) => rankKeyCompare(a, b, cfg));

  return {
    tierFloorMonths: cfg.tierFloorMonths,
    reach: reach.map((r) => ({
      worker: labelOf.get(r.worker_id) ?? "unknown",
      matchTier: r.match_tier,
      matchedSkillId: r.matched_skill_id,
    })),
    snapshots,
    order: ranked.map((r) => r.label),
  };
}

async function seed(client: DbClient): Promise<void> {
  const { sql } = client;
  for (const [skillId, label] of [
    [POSTED, "CNC Turner"],
    [RELATED, "CNC Grinding Operator"],
    [OTHER, "VMC Operator"],
  ] as const) {
    await sql`
      INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
      VALUES (${skillId}, ${label}, 'cnc-machining', 'rvm', 'active', 'match_skill', ${INDUSTRY})
      ON CONFLICT (skill_id) DO NOTHING`;
  }
  for (const w of WORKERS) {
    // Synthetic markers only: no real phone exists in this fixture.
    await sql`
      INSERT INTO workers (id, phone_e164, phone_hash, status)
      VALUES (${w.id}::uuid, ${`enc:rank-identity-${w.label}`}, ${`hash:rank-identity-${w.label}`},
              'active')`;
    for (const [skill, months, wants, source] of w.skills) {
      await sql`
        INSERT INTO worker_skill (worker_id, skill_id, industry_id, months_bucketed, wants, source)
        VALUES (${w.id}::uuid, ${skill}, ${INDUSTRY}, ${months}, ${wants}, ${source})`;
    }
    if (w.industryMonths !== undefined) {
      await sql`
        INSERT INTO worker_industry_tenure (worker_id, industry_id, calendar_months)
        VALUES (${w.id}::uuid, ${INDUSTRY}, ${w.industryMonths})`;
    }
  }
  await sql`
    INSERT INTO job_postings (id, created_by, payer_id, org_label, role_title, vacancy_band,
                              status, match_skill_ids, reach_skill_ids, published_at, city)
    VALUES (${POSTING}::uuid, ${PAYER}::uuid, ${PAYER}::uuid, 'Rank Identity Fixture',
            'CNC Turner', '1', 'open', ${JSON.stringify([POSTED])}::jsonb,
            ${JSON.stringify([POSTED, RELATED])}::jsonb, '2099-01-01T00:00:00Z'::timestamptz, 'Pune')`;
  await new WorkerSkillsRepository(client.db).materializeReachForPosting(
    POSTING,
    [POSTED],
    [POSTED, RELATED],
  );
}

async function cleanup(client: DbClient): Promise<void> {
  const { sql } = client;
  await sql`DELETE FROM job_reach WHERE job_posting_id = ${POSTING}::uuid`;
  await sql`DELETE FROM job_postings WHERE id = ${POSTING}::uuid`;
  for (const w of WORKERS) {
    await sql`DELETE FROM job_reach WHERE worker_id = ${w.id}::uuid`;
    await sql`DELETE FROM worker_industry_tenure WHERE worker_id = ${w.id}::uuid`;
    await sql`DELETE FROM worker_skill WHERE worker_id = ${w.id}::uuid`;
    await sql`DELETE FROM workers WHERE id = ${w.id}::uuid`;
  }
}
