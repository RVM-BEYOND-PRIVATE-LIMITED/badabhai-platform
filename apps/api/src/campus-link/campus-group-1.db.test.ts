import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql as dsql } from "drizzle-orm";
import { createDbClient, postingReviewContentHash, type DbClient } from "@badabhai/db";
import { DEFAULT_MATCH_CONFIG } from "@badabhai/match-engine";
import { relatedMatchSkills } from "@badabhai/taxonomy";
import type { MatchConfigService } from "../match/match-config.service";
import { WorkerSkillsRepository } from "../match/worker-skills.repository";
import { CampusRefusal } from "./campus-errors";
import { CampusGroup1PageSchema } from "./campus-link.contract";
import { CampusGroup1Repository } from "./campus-group-1.repository";
import { CampusGroup1Service } from "./campus-group-1.service";

/**
 * #3204 B5 against Postgres: who `GET job-postings/:id/group-1-students` lists, from the real
 * statement and the engine's rule (owner rulings Q1 and Q2 of 11 Dec 2026; the consent rule of
 * 12 Dec 2026). Synthetic ids only.
 *
 *   RUN_DB_TESTS=1 pnpm --filter @badabhai/api run test campus-group-1.db
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

function assertLocalDatabase(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`campus-group-1.db refuses to write to a non-local host (${host})`);
  }
}

const IND = "ind_industrial_manufacturing";
const TURNER = "mskill_cnc_turner";
const RELATED = relatedMatchSkills(TURNER)[0]!;

/** Every student this file seeds, and what each one tests. */
type StudentKey =
  | "exact"
  | "related36"
  | "related30"
  | "notWanted"
  | "linkWithdrawn"
  | "noConsent"
  | "consentRevoked"
  | "suspended"
  | "leaving"
  | "hidden"
  | "liveThenRevoked"
  | "revokedThenLive"
  | "tie";

describe.skipIf(!RUN)("#3204 B5 — the Group 1 students for one job", () => {
  let client!: DbClient;
  let svc!: CampusGroup1Service;
  const workers: string[] = [];
  const postings: string[] = [];
  const REF = {} as Record<StudentKey, string>;
  const P = {
    campusOnly: randomUUID(),
    both: randomUUID(),
    badabhaiOnly: randomUUID(),
    closed: randomUUID(),
    unapproved: randomUUID(),
    bothHeld: randomUUID(),
  };

  async function seedStudent(
    key: StudentKey,
    o: {
      skill?: string;
      months?: number;
      wants?: boolean;
      link?: "active" | "withdrawn";
      /** Each entry is one consent row: [days ago accepted, revoked?]. Default: one live row now. */
      consents?: readonly (readonly [number, boolean])[];
      status?: string;
      leaving?: boolean;
      hidden?: boolean;
    } = {},
  ): Promise<void> {
    const { sql } = client;
    const ref = randomUUID();
    REF[key] = ref;
    const [w] = await sql<{ id: string }[]>`
      INSERT INTO workers (phone_e164, phone_hash, status, deletion_scheduled_at)
      VALUES (${`enc-${ref}`}, ${`hash-${ref}`}, ${o.status ?? "active"},
              ${o.leaving ? new Date(Date.now() + 86_400_000).toISOString() : null}::timestamptz)
      RETURNING id`;
    const id = w!.id;
    workers.push(id);
    const withdrawn = o.link === "withdrawn";
    await sql`
      INSERT INTO worker_institute_links (worker_id, institute_code, student_ref, status, synced_at, withdrawn_at)
      VALUES (${id}::uuid, 'rvm', ${ref}, ${withdrawn ? "withdrawn" : "active"}, now(),
              ${withdrawn ? new Date().toISOString() : null}::timestamptz)`;
    for (const [daysAgo, revoked] of o.consents ?? [[0, false]]) {
      const accepted = new Date(Date.UTC(2026, 11, 1) - daysAgo * 86_400_000).toISOString();
      await sql`
        INSERT INTO worker_consents (worker_id, consent_version, purposes, accepted_at, revoked_at)
        VALUES (${id}::uuid, 'v1', ${JSON.stringify(["profiling"])}::jsonb, ${accepted}::timestamptz,
                ${revoked ? new Date().toISOString() : null}::timestamptz)`;
    }
    await sql`
      INSERT INTO worker_skill (worker_id, skill_id, industry_id, months_bucketed, wants, source)
      VALUES (${id}::uuid, ${o.skill ?? TURNER}, ${IND}, ${o.months ?? 0}, ${o.wants ?? true}, 'ops')`;
    if (o.hidden) {
      await sql`INSERT INTO student_visibility (worker_id, visible) VALUES (${id}::uuid, false)`;
    }
  }

  async function seedPosting(
    id: string,
    o: { audience: string; status?: string; approved?: boolean; campusHold?: boolean },
  ): Promise<void> {
    postings.push(id);
    await client.sql`
      INSERT INTO job_postings
        (id, created_by, org_label, role_title, vacancy_band, status, audience,
         match_skill_ids, reach_skill_ids)
      VALUES (${id}::uuid, ${randomUUID()}::uuid, 'Group 1 Test Works', 'CNC Turner', '1',
              ${o.status ?? "open"}, ${o.audience},
              ${JSON.stringify([TURNER])}::jsonb, ${JSON.stringify([TURNER, RELATED])}::jsonb)`;
    if (o.campusHold) {
      await client.sql`
        INSERT INTO job_posting_worker_visibility (job_posting_id, state, origin)
        VALUES (${id}::uuid, 'off', 'campus_posted')`;
    }
    if (o.approved ?? true) {
      // Approved for the content it has NOW: the hash is BadaBhai's own, computed in SQL.
      await client.db.execute(dsql`
        INSERT INTO job_posting_institute_reviews
          (job_posting_id, institute_code, state, reviewer_ref, reviewed_at, content_hash)
        SELECT jp.id, 'rvm', 'approved', ${randomUUID()}, now(), ${postingReviewContentHash("jp")}
        FROM job_postings jp WHERE jp.id = ${id}::uuid`);
    }
  }

  /** Every page, walked with `limit`, kept to this file's students. */
  async function listedOf(postingId: string, limit = 500): Promise<Set<StudentKey>> {
    const mine = new Map(Object.entries(REF).map(([k, ref]) => [ref, k as StudentKey]));
    const out = new Set<StudentKey>();
    let cursor: string | undefined;
    for (let pages = 0; pages < 1000; pages += 1) {
      const page = await svc.list(postingId, { limit, ...(cursor ? { cursor } : {}) });
      expect(CampusGroup1PageSchema.strict().safeParse(page).success).toBe(true);
      for (const ref of page.student_refs) {
        const key = mine.get(ref);
        if (key) out.add(key);
      }
      if (page.next_cursor === null) return out;
      cursor = page.next_cursor;
    }
    throw new Error("the pages never ended");
  }

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 2 });
    svc = new CampusGroup1Service(
      new CampusGroup1Repository(client.db),
      new WorkerSkillsRepository(client.db),
      {
        get: async () => DEFAULT_MATCH_CONFIG,
      } as unknown as MatchConfigService,
    );
    const { sql } = client;
    for (const [skill, label] of [
      [TURNER, "CNC Turner"],
      [RELATED, "Related"],
    ] as const) {
      await sql`
        INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
        VALUES (${skill}, ${label}, 'cnc-machining', 'rvm', 'active', 'match_skill', ${IND})
        ON CONFLICT (skill_id) DO NOTHING`;
    }
    await seedStudent("exact");
    await seedStudent("related36", { skill: RELATED, months: 36 });
    await seedStudent("related30", { skill: RELATED, months: 30 });
    await seedStudent("notWanted", { months: 120, wants: false });
    await seedStudent("linkWithdrawn", { link: "withdrawn" });
    await seedStudent("noConsent", { consents: [] });
    await seedStudent("consentRevoked", { consents: [[0, true]] });
    // Only the LATEST consent row counts; a tie counts as no consent.
    await seedStudent("liveThenRevoked", {
      consents: [
        [10, false],
        [1, true],
      ],
    });
    await seedStudent("revokedThenLive", {
      consents: [
        [10, true],
        [1, false],
      ],
    });
    await seedStudent("tie", {
      consents: [
        [1, false],
        [1, true],
      ],
    });
    await seedStudent("suspended", { status: "suspended" });
    await seedStudent("leaving", { leaving: true });
    await seedStudent("hidden", { hidden: true });
    await seedPosting(P.campusOnly, { audience: "rvm_students" });
    await seedPosting(P.both, { audience: "both" });
    await seedPosting(P.badabhaiOnly, { audience: "badabhai_workers" });
    await seedPosting(P.closed, { audience: "rvm_students", status: "closed" });
    await seedPosting(P.unapproved, { audience: "rvm_students", approved: false });
    await seedPosting(P.bothHeld, { audience: "both", campusHold: true });
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      const { sql } = client;
      for (const id of postings) {
        await sql`DELETE FROM job_posting_institute_reviews WHERE job_posting_id = ${id}::uuid`;
        await sql`DELETE FROM job_posting_worker_visibility WHERE job_posting_id = ${id}::uuid`;
        await sql`DELETE FROM job_postings WHERE id = ${id}::uuid`;
      }
      for (const id of workers) await sql`DELETE FROM workers WHERE id = ${id}::uuid`;
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  it("a Campus-only job lists exact and 36-month related students, hidden ones included", async () => {
    expect(await listedOf(P.campusOnly)).toEqual(
      new Set(["exact", "related36", "hidden", "revokedThenLive"]),
    );
  });

  it("never lists: 30 months related, a skill not wanted, a withdrawn link, no or a revoked consent, suspended, leaving", async () => {
    const listed = await listedOf(P.campusOnly);
    for (const key of [
      "related30",
      "notWanted",
      "linkWithdrawn",
      "noConsent",
      "consentRevoked",
      "liveThenRevoked",
      "tie",
      "suspended",
      "leaving",
    ] as const) {
      expect(listed.has(key), key).toBe(false);
    }
  });

  it("a job BadaBhai workers also see leaves the hidden student out (Q2)", async () => {
    expect(await listedOf(P.both)).toEqual(new Set(["exact", "related36", "revokedThenLive"]));
  });

  it("a both job under a Campus hold is one BadaBhai workers do not see: hidden students listed (Q2)", async () => {
    expect(await listedOf(P.bothHeld)).toEqual(
      new Set(["exact", "related36", "hidden", "revokedThenLive"]),
    );
  });

  it("pages of one ref walk to the same list", async () => {
    expect(await listedOf(P.campusOnly, 1)).toEqual(
      new Set(["exact", "related36", "hidden", "revokedThenLive"]),
    );
  }, 60_000);

  it("a BadaBhai-only job is a 404; a closed one 409 POSTING_NOT_OPEN; an unapproved one 409 POSTING_NOT_APPROVED", async () => {
    const refusal = async (id: string) => {
      const err = await svc.list(id, { limit: 500 }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CampusRefusal);
      return { code: (err as CampusRefusal).code, status: (err as CampusRefusal).status };
    };
    expect((await refusal(P.badabhaiOnly)).status).toBe(404);
    expect((await refusal(randomUUID())).status).toBe(404);
    expect(await refusal(P.closed)).toEqual({ code: "POSTING_NOT_OPEN", status: 409 });
    expect(await refusal(P.unapproved)).toEqual({ code: "POSTING_NOT_APPROVED", status: 409 });
  });
});
