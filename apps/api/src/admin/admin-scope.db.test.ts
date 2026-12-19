import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type DbClient } from "@badabhai/db";
import { AdminEntitiesRepository } from "./admin-entities.repository";
import { AdminCampusLinkRepository } from "./campus-sso/admin-campus-link.repository";
import { AdminScopeRepository } from "./admin-scope.repository";
import { AdminScopeService } from "./admin-scope.service";

/**
 * #3242 / ADR-0075 — per-admin row scoping against real Postgres (migration 0210):
 *   - Campus snapshot grants canonicalise a member payer to the company root and ignore
 *     unknown job ids; stale snapshots change nothing; a newer snapshot replaces the set;
 *   - the live resolver turns a Campus-owned Job Admin with no grants into an empty assigned
 *     scope (deny), never `all`;
 *   - the entity reads (payers, jobs, applications) return only in-scope rows, while an
 *     out-of-scope detail id is indistinguishable from an unknown one (undefined).
 */
const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

function assertLocalDatabase(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`admin-scope.db refuses to write to a non-local host (${host})`);
  }
}

describe.skipIf(!RUN)("admin per-admin scoping (#3242) — against Postgres", () => {
  let client!: DbClient;
  let scopes!: AdminScopeRepository;
  let service!: AdminScopeService;
  let entities!: AdminEntitiesRepository;
  const T = randomUUID().slice(0, 8);
  const adminId = randomUUID();
  const rootPayer = randomUUID();
  const memberPayer = randomUUID();
  const otherPayer = randomUUID();
  const orgId = randomUUID();
  const workerId = randomUUID();
  const inJob = randomUUID();
  const outJob = randomUUID();
  const inApp = randomUUID();
  const outApp = randomUUID();
  const t0 = new Date("2026-12-15T10:00:00.000Z");
  const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

  async function snapshot(companyIds: string[], jobIds: string[], occurredAt: Date) {
    return scopes.replaceSnapshot({
      adminId,
      mode: "assigned",
      source: "campus",
      companyIds,
      jobIds,
      occurredAt,
    });
  }

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 4 });
    scopes = new AdminScopeRepository(client.db);
    const links = new AdminCampusLinkRepository(client.db);
    service = new AdminScopeService(links, scopes);
    entities = new AdminEntitiesRepository(client.db);

    await client.sql`
      INSERT INTO admin_users (id, role, status, email_enc, email_hash)
      VALUES (${adminId}::uuid, 'analyst', 'active', ${`enc:scope-${T}`}, ${`hash:scope-${T}`})`;
    await client.sql`
      INSERT INTO admin_campus_links
        (admin_id, campus_admin_id, role_source, campus_role, approved_at, campus_synced_at)
      VALUES (${adminId}::uuid, ${randomUUID()}::uuid, 'campus', 'admin', now(), ${t0.toISOString()}::timestamptz)`;
    await client.sql`
      INSERT INTO payers (id, role, email_enc, email_hash, org_name_enc, status)
      VALUES
        (${rootPayer}::uuid, 'employer', ${`enc:root-${T}`}, ${`hash:root-${T}`}, ${`enc:Root ${T}`}, 'active'),
        (${memberPayer}::uuid, 'employer', ${`enc:member-${T}`}, ${`hash:member-${T}`}, ${`enc:Root ${T}`}, 'active'),
        (${otherPayer}::uuid, 'employer', ${`enc:other-${T}`}, ${`hash:other-${T}`}, ${`enc:Other ${T}`}, 'active')`;
    await client.sql`
      INSERT INTO payer_orgs (id, root_payer_id, name_enc, status)
      VALUES (${orgId}::uuid, ${rootPayer}::uuid, ${`enc:Root ${T}`}, 'active')`;
    await client.sql`
      INSERT INTO payer_members (org_id, member_payer_id, org_role, status)
      VALUES (${orgId}::uuid, ${rootPayer}::uuid, 'owner', 'active'),
             (${orgId}::uuid, ${memberPayer}::uuid, 'recruiter', 'active')`;
    await client.sql`
      INSERT INTO workers (id, phone_e164, phone_hash, status)
      VALUES (${workerId}::uuid, ${`enc:worker-${T}`}, ${`hash:worker-${T}`}, 'active')`;
    await client.sql`
      INSERT INTO job_postings (id, created_by, payer_id, org_label, role_title, vacancy_band, status)
      VALUES
        (${inJob}::uuid, ${memberPayer}::uuid, ${memberPayer}::uuid, 'Root', 'In job', '1', 'open'),
        (${outJob}::uuid, ${otherPayer}::uuid, ${otherPayer}::uuid, 'Other', 'Out job', '1', 'open')`;
    await client.sql`
      INSERT INTO applications (id, worker_id, job_posting_id, action)
      VALUES
        (${inApp}::uuid, ${workerId}::uuid, ${inJob}::uuid, 'applied'),
        (${outApp}::uuid, ${workerId}::uuid, ${outJob}::uuid, 'applied')`;
  });

  afterAll(async () => {
    if (!client) return;
    try {
      await client.sql`DELETE FROM applications WHERE id IN (${inApp}::uuid, ${outApp}::uuid)`;
      await client.sql`DELETE FROM job_postings WHERE id IN (${inJob}::uuid, ${outJob}::uuid)`;
      await client.sql`DELETE FROM workers WHERE id = ${workerId}::uuid`;
      await client.sql`DELETE FROM payer_members WHERE org_id = ${orgId}::uuid`;
      await client.sql`DELETE FROM payer_orgs WHERE id = ${orgId}::uuid`;
      await client.sql`DELETE FROM payers WHERE id IN (${rootPayer}::uuid, ${memberPayer}::uuid, ${otherPayer}::uuid)`;
      await client.sql`DELETE FROM admin_users WHERE id = ${adminId}::uuid`;
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  it("a Campus Job Admin with no grants resolves to an EMPTY assigned scope, never all", async () => {
    expect(await service.resolve(adminId)).toEqual({
      mode: "assigned",
      companyIds: [],
      jobIds: [],
    });
    expect(await entities.listJobPostings({}, null, 50, await service.resolve(adminId))).toEqual(
      [],
    );
  });

  it("snapshot canonicalises a member payer to its root, ignores unknown targets, and is ordered", async () => {
    const first = await snapshot([memberPayer], [inJob, randomUUID()], at(10));
    expect(first.result).toBe("applied");
    expect(first.appliedCompanies).toEqual([rootPayer]);
    expect(first.appliedJobs).toEqual([inJob]);
    expect(first.ignoredJobs).toBe(1);

    const stale = await snapshot([otherPayer], [outJob], at(5));
    expect(stale.result).toBe("stale");
    expect(await service.resolve(adminId)).toEqual({
      mode: "assigned",
      companyIds: [rootPayer],
      jobIds: [inJob],
    });

    const newer = await snapshot([], [outJob], at(20));
    expect(newer.result).toBe("applied");
    expect(await service.resolve(adminId)).toEqual({
      mode: "assigned",
      companyIds: [],
      jobIds: [outJob],
    });
  });

  it("company scope filters payers, jobs and applications; out-of-scope detail is undefined (404)", async () => {
    await snapshot([rootPayer], [], at(30));
    const scope = await service.resolve(adminId);
    const payers = await entities.listPayers({}, null, 50, scope);
    expect(payers.map((p) => p.id)).toEqual(expect.arrayContaining([rootPayer, memberPayer]));
    expect(payers.map((p) => p.id)).not.toContain(otherPayer);

    const jobs = await entities.listJobPostings({}, null, 50, scope);
    expect(jobs.map((j) => j.id)).toContain(inJob);
    expect(jobs.map((j) => j.id)).not.toContain(outJob);
    expect(await entities.findJobPosting(inJob, scope)).toBeDefined();
    expect(await entities.findJobPosting(outJob, scope)).toBeUndefined();

    const apps = await entities.listApplications({}, null, 50, scope);
    expect(apps.map((a) => a.id)).toContain(inApp);
    expect(apps.map((a) => a.id)).not.toContain(outApp);
    expect(await entities.findPayer(rootPayer, scope)).toBeDefined();
    expect(await entities.findPayer(otherPayer, scope)).toBeUndefined();
  });

  it("a single-job grant covers that job and its applications, not the company's other jobs", async () => {
    await snapshot([], [inJob], at(40));
    const scope = await service.resolve(adminId);
    const jobs = await entities.listJobPostings({}, null, 50, scope);
    expect(jobs.map((j) => j.id)).toEqual([inJob]);
    const apps = await entities.listApplications({}, null, 50, scope);
    expect(apps.map((a) => a.id)).toEqual([inApp]);
  });
});
