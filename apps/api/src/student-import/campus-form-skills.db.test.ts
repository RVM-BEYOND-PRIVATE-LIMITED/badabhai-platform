import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type DbClient } from "@badabhai/db";
import { TRADE_CATALOGUE } from "@badabhai/taxonomy";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { WorkerSkillsRepository } from "../match/worker-skills.repository";
import {
  CURRENT_STUDENT_MOVE_CONSENT_VERSION,
  StudentMoveConsentRepository,
} from "../student-move/student-move-consent";
import { WorkerFieldSourcesRepository } from "../student-move/worker-field-sources";
import { readCampusStudentBundle } from "./campus-student-bundle";
import { importCampusStudents, MATCH_SKILLS_LEDGER_KEY } from "./import-campus-students";
import {
  PAID_CURRENT_RVM,
  syntheticStudent,
  TEST_PASSPHRASE,
  writeSyntheticBundle,
} from "./student-bundle.test-support";

/**
 * ADR-0072 tests 1–3 and the plan's B6 (#3204 B4), against Postgres, through the real import:
 *
 *   1. a Campus role change removes the old Campus-form skills, adds the new ones, keeps the skills
 *      the worker edited on BadaBhai and the admin's `ops` corrections, and rebuilds his reach;
 *   2. a worker with skills of his own (and a `skills` field he edited) still receives his
 *      Campus-form skills;
 *   3. an admin `ops` correction survives every import run, even on a skill Campus names.
 *
 *   RUN_DB_TESTS=1 pnpm --filter @badabhai/api run test campus-form-skills.db
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

function assertLocalDatabase(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`campus-form-skills.db refuses to write to a non-local host (${host})`);
  }
}

const phone10 = () => `9${String(randomInt(0, 1_000_000_000)).padStart(9, "0")}`;

const INDUSTRY = "ind_industrial_manufacturing";
const TURNER = "mskill_cnc_turner";
const GRINDING = "mskill_cnc_grinding_operator";
const VMC = "mskill_vmc_operator";
/** His own skill, from BadaBhai (an `interview` row). */
const HIS_OWN = "mskill_designer";
/** Every kind released, so a shared test DB's switches cannot move the fixture. */
const ALL = new Set(TRADE_CATALOGUE.map((e) => e.roleKind));

interface SkillRow {
  skill_id: string;
  source: string;
  months_bucketed: number;
  wants: boolean;
  updated_at: string;
}

describe.skipIf(!RUN)("ADR-0072 — Campus-form skills have their own origin (#3204 B4)", () => {
  let client!: DbClient;
  let pii!: PiiCryptoService;
  const T = randomUUID().slice(0, 8);
  const SOURCE_ID = `cand-b4-${T}`;
  const PHONE = phone10();
  const P_TURNER = randomUUID();
  const P_GRINDING = randomUUID();
  const PAYER = randomUUID();
  let workerId = "";
  const batches: string[] = [];

  /** One line in the form's shape: `role_kind` and its skills. */
  const line = (roleKind: string, skills: readonly Record<string, unknown>[]) =>
    syntheticStudent(SOURCE_ID, PHONE, {
      rvm: PAID_CURRENT_RVM,
      form: { role_kind: roleKind, skills, catalogue_version: "a".repeat(64) },
    });

  async function run(student: Record<string, unknown>, label: string) {
    const bundle = await readCampusStudentBundle(
      await writeSyntheticBundle({ students: [student] }),
      TEST_PASSPHRASE,
    );
    const report = await importCampusStudents(client.db, pii, bundle, {
      apply: true,
      events: new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never),
      batchLabel: `${label} ${T}`,
      since: false,
      postingEnabled: ALL,
    });
    batches.push(report.batchId!);
    return report.students.find((s) => s.sourceId === SOURCE_ID)!;
  }

  const skillRows = async (): Promise<SkillRow[]> =>
    client.sql<SkillRow[]>`
      SELECT skill_id, source, months_bucketed, wants, updated_at::text
      FROM worker_skill WHERE worker_id = ${workerId}::uuid ORDER BY skill_id`;
  const reach = async () =>
    (
      await client.sql<{ job_posting_id: string }[]>`
        SELECT job_posting_id::text FROM job_reach
        WHERE worker_id = ${workerId}::uuid AND job_posting_id IN (${P_TURNER}::uuid, ${P_GRINDING}::uuid)
        ORDER BY job_posting_id`
    ).map((r) => r.job_posting_id);
  const byId = (rows: SkillRow[], id: string) => rows.find((r) => r.skill_id === id);

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 2 });
    pii = new PiiCryptoService({
      PII_HASH_PEPPER: `campus-form-skills-pepper-${T}`,
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
      PIN_PEPPER: "campus-form-skills-pin",
    } as never);
    const { sql } = client;
    for (const [skillId, label] of [
      [TURNER, "CNC Turner"],
      [GRINDING, "CNC Grinding Operator"],
      [VMC, "VMC Operator"],
      [HIS_OWN, "Draughtsman"],
    ] as const) {
      await sql`
        INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
        VALUES (${skillId}, ${label}, 'cnc-machining', 'rvm', 'active', 'match_skill', ${INDUSTRY})
        ON CONFLICT (skill_id) DO NOTHING`;
    }
    // He signed up on his own phone and agreed to the move (#3125), so the import links him.
    const e164 = `+91${PHONE}`;
    const [w] = await sql<{ id: string }[]>`
      INSERT INTO workers (phone_e164, phone_hash, status)
      VALUES (${pii.encrypt(e164)}, ${pii.hashPhone(e164)}, 'active') RETURNING id`;
    workerId = w!.id;
    await new StudentMoveConsentRepository(client.db).record({
      workerId,
      textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      ipHash: null,
      userAgent: null,
    });
    // His own skill (edited on BadaBhai), and an admin correction on a skill Campus will name.
    await sql`
      INSERT INTO worker_skill (worker_id, skill_id, industry_id, months_bucketed, wants, source)
      VALUES (${workerId}::uuid, ${HIS_OWN}, ${INDUSTRY}, 12, true, 'interview'),
             (${workerId}::uuid, ${VMC}, ${INDUSTRY}, 6, true, 'ops')`;
    // He also edited his skills field: under the old field lock no Campus skill would arrive.
    await client.db.transaction(async (tx) => {
      await new WorkerFieldSourcesRepository(client.db).markWorkerOwned(
        tx as unknown as typeof client.db,
        workerId,
        ["skills"],
      );
    });
    // Two open postings, one per Campus trade, so his reach can be read back.
    for (const [id, skill] of [
      [P_TURNER, TURNER],
      [P_GRINDING, GRINDING],
    ] as const) {
      await sql`
        INSERT INTO job_postings (id, created_by, payer_id, org_label, role_title, vacancy_band,
                                  status, match_skill_ids, reach_skill_ids, published_at, city)
        VALUES (${id}::uuid, ${PAYER}::uuid, ${PAYER}::uuid, 'Campus Form Fixture', 'Role', '1',
                'open', ${JSON.stringify([skill])}::jsonb, ${JSON.stringify([skill])}::jsonb,
                now(), 'Pune')`;
      await new WorkerSkillsRepository(client.db).materializeReachForPosting(id, [skill], [skill]);
    }
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      const { sql } = client;
      await sql`DELETE FROM job_reach WHERE job_posting_id IN (${P_TURNER}::uuid, ${P_GRINDING}::uuid)`;
      await sql`DELETE FROM job_postings WHERE id IN (${P_TURNER}::uuid, ${P_GRINDING}::uuid)`;
      if (workerId) await sql`DELETE FROM workers WHERE id = ${workerId}::uuid`;
      for (const b of batches) {
        await sql`DELETE FROM student_import_rows WHERE batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_subjects WHERE first_batch_id = ${b}::uuid OR last_batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_batches WHERE id = ${b}::uuid`;
      }
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  let before: SkillRow[] = [];

  it("test 2: a worker with skills of his own still receives his Campus-form skills", async () => {
    before = await skillRows();
    const outcome = await run(
      line("cnc_turner", [{ skill_id: TURNER, learned: "job", band: "1_3y" }]),
      "b4 first",
    );
    expect(outcome).toMatchObject({ action: "linked", workerId });
    expect(outcome.fieldsWritten).toContain(MATCH_SKILLS_LEDGER_KEY);
    const rows = await skillRows();
    expect(byId(rows, TURNER)).toMatchObject({ source: "campus_form", months_bucketed: 24 });
    expect(await reach()).toEqual([P_TURNER]);
  }, 60_000);

  it("test 3 (first run): his own row and the admin's correction are byte-identical", async () => {
    const rows = await skillRows();
    expect(byId(rows, HIS_OWN)).toEqual(byId(before, HIS_OWN));
    expect(byId(rows, VMC)).toEqual(byId(before, VMC));
  });

  it("test 1: a role change replaces only Campus-form skills and rebuilds his reach", async () => {
    const outcome = await run(
      line("cnc_grinding", [
        { skill_id: GRINDING, learned: "course", band: null },
        // The admin corrected VMC; Campus naming it must not take the row over.
        { skill_id: VMC, learned: "job", band: "5_10y" },
      ]),
      "b4 role change",
    );
    expect(outcome).toMatchObject({ action: "updated", workerId });
    const rows = await skillRows();
    expect(byId(rows, TURNER)).toBeUndefined();
    expect(byId(rows, GRINDING)).toMatchObject({ source: "campus_form", months_bucketed: 0 });
    expect(byId(rows, HIS_OWN)).toEqual(byId(before, HIS_OWN));
    expect(byId(rows, VMC)).toEqual(byId(before, VMC));
    expect(await reach()).toEqual([P_GRINDING]);
  }, 60_000);

  it("a derived rebuild leaves Campus-form rows alone (it owns derived_coarse only)", async () => {
    const rows = await skillRows();
    await new WorkerSkillsRepository(client.db).replaceDerivedSkillsAndTenure(
      workerId,
      [],
      [],
      new Date(),
    );
    expect(await skillRows()).toEqual(rows);
  }, 60_000);

  it("test 3 (every run): an unchanged run and a run naming nothing leave the correction alone", async () => {
    const same = await run(
      line("cnc_grinding", [
        { skill_id: GRINDING, learned: "course", band: null },
        { skill_id: VMC, learned: "job", band: "5_10y" },
      ]),
      "b4 unchanged",
    );
    expect(same.action).toBe("unchanged");
    // A line from before the form that maps nothing: his Campus-form rows go, nothing else does.
    const empty = await run(
      syntheticStudent(SOURCE_ID, PHONE, {
        rvm: PAID_CURRENT_RVM,
        profile: { job_role: "Spoken English Trainer", skills: [], cad_software: [] },
        experience: [],
        skill_experience: [],
        rvm_certifications: [],
      }),
      "b4 empty",
    );
    expect(empty.action).toBe("updated");
    const rows = await skillRows();
    expect(rows.filter((r) => r.source === "campus_form")).toEqual([]);
    expect(byId(rows, HIS_OWN)).toEqual(byId(before, HIS_OWN));
    expect(byId(rows, VMC)).toEqual(byId(before, VMC));
    expect(await reach()).toEqual([]);
  }, 60_000);
});
