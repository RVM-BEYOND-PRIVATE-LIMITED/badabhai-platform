import { randomUUID } from "node:crypto";
import { sql as dsql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database, type DbClient } from "@badabhai/db";
import { runGrandfatherVerified } from "./grandfather-verified-companies.cli";
import { buildGrandfatherWriter, GRANDFATHER_REASON_TEXT } from "./grandfather-verified.writer";

/**
 * #3285 ruling 3 — the one-time approval step against Postgres: the evidence SQL, the buckets,
 * the admin PATCH's own write (row + audit + both events), one transaction, and a no-op re-run.
 *
 * NOT A CI GATE: the step reads and writes EVERY company in the database it is pointed at, so it
 * runs only against a throwaway database (`RUN_DB_TESTS=1`, local host enforced below).
 */
const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

function assertLocalDatabase(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`grandfather-verified.db refuses to write to a non-local host (${host})`);
  }
}

const TAG = randomUUID().slice(0, 8);
const SEED_CORR = randomUUID();

// One company per case. Letters match the comments in the seed.
const C = {
  publishedAt: randomUUID(), // A: pending, a posting with published_at
  campusHeld: randomUUID(), // B: NO profile row, a closed Campus posting seen only by the spine
  agency: randomUUID(), // C: agency, pending, an own `jobs` row
  rejected: randomUUID(), // D: rejected, open posting
  suspended: randomUUID(), // E: suspended, open posting
  verified: randomUUID(), // F: already verified, open posting
  draftOnly: randomUUID(), // G: pending, a draft and nothing else (never published)
  archived: randomUUID(), // H: pending but archived, open posting
  orgRoot: randomUUID(), // I: pending org root; its MEMBER published
  member: randomUUID(), // I: active team login of orgRoot (not a company)
  frozen: randomUUID(), // J: pending, a posting suspended from open (ADR-0037)
  rollback: randomUUID(), // K: pending, open posting; used by the rollback proof first
  accountSuspended: randomUUID(), // L: pending, but the ACCOUNT is suspended (ADR-0037 freeze)
  createdOpen: randomUUID(), // M: pending, closed posting; the spine says it was CREATED open
  closedFromOpen: randomUUID(), // N: pending, closed posting; the spine says it closed from open
  bothProfiles: randomUUID(), // O: pending, open posting, rows in BOTH profile tables
};
const ORG = randomUUID();
const ALL: string[] = Object.values(C);

const lines: string[] = [];
const log = (l: string) => lines.push(l);

describe.skipIf(!RUN)("#3285 grandfather step — against Postgres", () => {
  let client!: DbClient;
  let sql!: DbClient["sql"];
  let admin!: string;
  let support!: string;
  const correlations: string[] = [];

  const approval = async (id: string): Promise<string | null> => {
    const [r] = await sql<{ s: string | null }[]>`
      SELECT COALESCE(
        (SELECT verification_status FROM employer_profiles WHERE payer_id = ${id}::uuid),
        (SELECT verification_status FROM agency_profiles WHERE payer_id = ${id}::uuid)) AS s`;
    return r!.s;
  };

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 4 });
    sql = client.sql;

    const [a] = await sql<{ id: string }[]>`
      INSERT INTO admin_users (role, status, email_enc, email_hash)
      VALUES ('super_admin', 'active', 'x', ${`hash:3285-${TAG}-sa`}) RETURNING id`;
    admin = a!.id;
    const [s] = await sql<{ id: string }[]>`
      INSERT INTO admin_users (role, status, email_enc, email_hash)
      VALUES ('support', 'active', 'x', ${`hash:3285-${TAG}-support`}) RETURNING id`;
    support = s!.id;

    for (const [key, id] of Object.entries(C)) {
      const role = id === C.agency ? "agent" : "employer";
      const status =
        id === C.archived ? "archived" : id === C.accountSuspended ? "suspended" : "active";
      await sql`
        INSERT INTO payers (id, role, email_enc, email_hash, org_name_enc, status)
        VALUES (${id}::uuid, ${role}, ${`enc:${key}-${TAG}`}, ${`hash:${key}-${TAG}`},
                ${`enc:${key}`}, ${status})`;
    }
    const profile = (id: string, status: string) =>
      sql`INSERT INTO employer_profiles (payer_id, verification_status) VALUES (${id}::uuid, ${status})`;
    await profile(C.publishedAt, "pending");
    await sql`INSERT INTO agency_profiles (payer_id, verification_status) VALUES (${C.agency}::uuid, 'pending')`;
    await profile(C.rejected, "rejected");
    await profile(C.suspended, "suspended");
    await profile(C.verified, "verified");
    await profile(C.draftOnly, "pending");
    await profile(C.archived, "pending");
    await profile(C.orgRoot, "pending");
    await profile(C.frozen, "pending");
    await profile(C.rollback, "pending");
    await profile(C.accountSuspended, "pending");
    await profile(C.createdOpen, "pending");
    await profile(C.closedFromOpen, "pending");
    await profile(C.bothProfiles, "pending");
    await sql`INSERT INTO agency_profiles (payer_id, verification_status)
              VALUES (${C.bothProfiles}::uuid, 'pending')`;

    await sql`INSERT INTO payer_orgs (id, root_payer_id, name_enc, status)
              VALUES (${ORG}::uuid, ${C.orgRoot}::uuid, 'enc:org', 'active')`;
    await sql`INSERT INTO payer_members (org_id, member_payer_id, org_role, status)
              VALUES (${ORG}::uuid, ${C.orgRoot}::uuid, 'owner', 'active'),
                     (${ORG}::uuid, ${C.member}::uuid, 'recruiter', 'active')`;

    const posting = async (
      payer: string,
      status: string,
      extra: { publishedAt?: boolean; previousStatus?: string } = {},
    ): Promise<string> => {
      const [p] = await sql<{ id: string }[]>`
        INSERT INTO job_postings (created_by, payer_id, org_label, role_title, vacancy_band,
                                  status, published_at, previous_status)
        VALUES (${payer}::uuid, ${payer}::uuid, 'Org', 'Role', '1', ${status},
                ${extra.publishedAt ? new Date().toISOString() : null}::timestamptz,
                ${extra.previousStatus ?? null})
        RETURNING id`;
      return p!.id;
    };
    await posting(C.publishedAt, "closed", { publishedAt: true });
    const campus = await posting(C.campusHeld, "closed");
    await sql`
      INSERT INTO events (event_name, event_version, occurred_at, actor_type, actor_id,
                          subject_type, subject_id, correlation_id, payload)
      VALUES ('job_posting.updated', 1, now(), 'payer', ${C.campusHeld}::uuid, 'job_posting',
              ${campus}::uuid, ${SEED_CORR}::uuid,
              ${JSON.stringify({ job_posting_id: campus, changed_fields: ["status"], status: "open", vacancy_band: "1" })}::jsonb)`;
    await sql`INSERT INTO jobs (trade_key, title, city, status, payer_id)
              VALUES ('cnc_operator', 'CNC Operator', 'Pune', 'closed', ${C.agency}::uuid)`;
    await posting(C.rejected, "open");
    await posting(C.suspended, "open");
    await posting(C.verified, "open");
    await posting(C.draftOnly, "draft");
    await posting(C.archived, "open");
    await posting(C.member, "open");
    await posting(C.frozen, "suspended", { previousStatus: "open" });
    await posting(C.rollback, "open");
    await posting(C.bothProfiles, "open");
    await posting(C.accountSuspended, "suspended", { previousStatus: "open", publishedAt: true });

    const event = (name: string, payer: string, postingId: string, payload: object) => sql`
      INSERT INTO events (event_name, event_version, occurred_at, actor_type, actor_id,
                          subject_type, subject_id, correlation_id, payload)
      VALUES (${name}, 1, now(), 'payer', ${payer}::uuid, 'job_posting', ${postingId}::uuid,
              ${SEED_CORR}::uuid, ${JSON.stringify(payload)}::jsonb)`;
    const created = await posting(C.createdOpen, "closed");
    await event("job_posting.created", C.createdOpen, created, {
      job_posting_id: created,
      status: "open",
    });
    const closed = await posting(C.closedFromOpen, "closed");
    await event("job_posting.closed", C.closedFromOpen, closed, {
      job_posting_id: closed,
      previous_status: "open",
      status: "closed",
    });
    // The spine's NEGATIVE cases: a draft edit and a close straight from draft are not a publish.
    const [draft] = await sql<{ id: string }[]>`
      SELECT id FROM job_postings WHERE payer_id = ${C.draftOnly}::uuid`;
    await event("job_posting.updated", C.draftOnly, draft!.id, {
      job_posting_id: draft!.id,
      changed_fields: ["role_title"],
      status: "draft",
    });
    await event("job_posting.closed", C.draftOnly, draft!.id, {
      job_posting_id: draft!.id,
      previous_status: "draft",
      status: "closed",
    });
  });

  afterAll(async () => {
    if (!client) return;
    try {
      await sql`DELETE FROM audit_logs WHERE entity_id IN ${sql(ALL)}`;
      await sql`DELETE FROM events WHERE correlation_id IN ${sql([SEED_CORR, ...correlations])}`;
      await sql`DELETE FROM job_postings WHERE payer_id IN ${sql(ALL)}`;
      await sql`DELETE FROM jobs WHERE payer_id IN ${sql(ALL)}`;
      await sql`DELETE FROM employer_profiles WHERE payer_id IN ${sql(ALL)}`;
      await sql`DELETE FROM agency_profiles WHERE payer_id IN ${sql(ALL)}`;
      await sql`DELETE FROM payer_members WHERE org_id = ${ORG}::uuid`;
      await sql`DELETE FROM payer_orgs WHERE id = ${ORG}::uuid`;
      await sql`DELETE FROM payers WHERE id IN ${sql(ALL)}`;
      await sql`DELETE FROM admin_users WHERE id IN ${sql([admin, support])}`;
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  it("refuses an admin whose role may not edit companies, before reading anything", async () => {
    await expect(
      runGrandfatherVerified(
        client.db,
        { apply: true, adminId: support },
        { nodeEnv: "test", log },
      ),
    ).rejects.toThrow(/manage_companies/);
    expect(await approval(C.publishedAt)).toBe("pending");
  });

  it("a dry run with no admin named lists who may apply (active super/ops admins only)", async () => {
    const before = lines.length;
    await runGrandfatherVerified(
      client.db,
      { apply: false, adminId: null },
      { nodeEnv: "test", log },
    );
    const listed = lines
      .slice(before)
      .filter((l) => /^ {4}\S+ (super_admin|ops_admin|support|analyst) /.test(l));
    expect(listed.some((l) => l.includes(`${admin} super_admin last_sign_in=never`))).toBe(true);
    expect(listed.some((l) => l.includes(support))).toBe(false);
  });

  it("the dry run finds each case by the right source and writes nothing", async () => {
    const { summary } = await runGrandfatherVerified(
      client.db,
      { apply: false, adminId: admin },
      { nodeEnv: "test", log },
    );
    const mine = (ids: readonly string[]) => ids.filter((i) => ALL.includes(i));
    expect(new Set(mine(summary.verified))).toEqual(
      new Set([
        C.publishedAt,
        C.campusHeld,
        C.agency,
        C.orgRoot,
        C.frozen,
        C.rollback,
        C.createdOpen,
        C.closedFromOpen,
      ]),
    );
    expect(mine(summary.accountSuspended)).toEqual([C.accountSuspended]);
    expect(mine(summary.bothProfiles)).toEqual([C.bothProfiles]);
    expect(mine(summary.rejected)).toEqual([C.rejected]);
    expect(mine(summary.suspended)).toEqual([C.suspended]);
    expect(mine(summary.archived)).toEqual([C.archived]);
    // The member is never a company: its evidence counted for the org root.
    expect(mine(summary.teamLogins)).toEqual([]);
    expect(lines.some((l) => l.includes(C.member))).toBe(false);
    expect(lines.some((l) => l.includes(C.draftOnly))).toBe(false);
    expect(lines.find((l) => l.includes(C.campusHeld))).toContain("sources=events (no profile row");
    expect(lines.find((l) => l.includes(C.agency))).toContain(
      "agent would be verified sources=agency_jobs",
    );
    expect(lines.find((l) => l.includes(C.frozen))).toContain("sources=status");

    for (const id of ALL) {
      const [r] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM audit_logs WHERE entity_id = ${id}::uuid`;
      expect(r!.n).toBe(0);
    }
    expect(await approval(C.campusHeld)).toBeNull();
  });

  it("the writes share ONE transaction: a failure after a write rolls the write back", async () => {
    const ctx = { correlationId: randomUUID(), requestId: `gf-rollback-${TAG}` };
    correlations.push(ctx.correlationId);
    await expect(
      client.db.transaction(async (tx) => {
        const write = buildGrandfatherWriter({
          db: tx as unknown as Database,
          admin: { id: admin, role: "super_admin" },
          ctx,
          nodeEnv: "test",
        });
        await write(C.rollback);
        expect(await approvalIn(tx as unknown as Database, C.rollback)).toBe("verified");
        throw new Error("stop after one write");
      }),
    ).rejects.toThrow("stop after one write");
    expect(await approval(C.rollback)).toBe("pending");
    const [r] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events WHERE correlation_id = ${ctx.correlationId}::uuid`;
    expect(r!.n).toBe(0);
  });

  it("--apply moves only pending to verified, through the admin PATCH's records", async () => {
    const { summary, correlationId } = await runGrandfatherVerified(
      client.db,
      { apply: true, adminId: admin },
      { nodeEnv: "test", log },
    );
    correlations.push(correlationId!);
    const moved = [
      C.publishedAt,
      C.campusHeld,
      C.agency,
      C.orgRoot,
      C.frozen,
      C.rollback,
      C.createdOpen,
      C.closedFromOpen,
    ];
    expect(new Set(summary.verified.filter((i) => ALL.includes(i)))).toEqual(new Set(moved));

    for (const id of moved) expect(await approval(id)).toBe("verified");
    expect(await approval(C.rejected)).toBe("rejected");
    expect(await approval(C.suspended)).toBe("suspended");
    expect(await approval(C.verified)).toBe("verified");
    expect(await approval(C.draftOnly)).toBe("pending");
    expect(await approval(C.archived)).toBe("pending");
    expect(await approval(C.accountSuspended)).toBe("pending");
    expect(await approval(C.bothProfiles)).toBe("pending");
    expect(await approval(C.member)).toBeNull();
    // The row-less company got its row in the table its role names.
    const [created] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM employer_profiles WHERE payer_id = ${C.campusHeld}::uuid`;
    expect(created!.n).toBe(1);

    // Per company: one audit row and the PATCH's two events, the admin as actor.
    const audits = await sql<
      { entity_id: string; actor_id: string; action: string; metadata: Record<string, unknown> }[]
    >`
      SELECT entity_id::text, actor_id::text, action, metadata FROM audit_logs
       WHERE entity_id IN ${sql(ALL)}`;
    expect(new Set(audits.map((a) => a.entity_id))).toEqual(new Set(moved));
    for (const a of audits) {
      expect(a.actor_id).toBe(admin);
      expect(a.action).toBe("company_updated");
      expect(a.metadata).toMatchObject({
        reason_code: "verification_review",
        reason_text: GRANDFATHER_REASON_TEXT,
        changed_fields: ["verification_status"],
      });
    }
    const events = await sql<
      {
        event_name: string;
        actor_type: string;
        actor_id: string;
        subject_id: string;
        payload: Record<string, unknown>;
      }[]
    >`
      SELECT event_name, actor_type, actor_id::text, subject_id::text, payload FROM events
       WHERE correlation_id = ${correlationId!}::uuid AND subject_id IN ${sql(ALL)}`;
    const updated = events.filter((e) => e.event_name === "payer.company_updated");
    const actions = events.filter((e) => e.event_name === "admin.action_performed");
    expect(new Set(updated.map((e) => e.subject_id))).toEqual(new Set(moved));
    expect(new Set(actions.map((e) => e.subject_id))).toEqual(new Set(moved));
    expect(updated).toHaveLength(moved.length);
    expect(actions).toHaveLength(moved.length);
    for (const e of updated) {
      expect(e).toMatchObject({ actor_type: "admin", actor_id: admin });
      expect(e.payload).toEqual({
        payer_id: e.subject_id,
        changed_fields: ["verification_status"],
      });
    }
    for (const e of actions) {
      expect(e.payload).toMatchObject({ admin_id: admin, action_code: "company_updated" });
    }
  });

  it("a second run changes nothing", async () => {
    const { summary, correlationId } = await runGrandfatherVerified(
      client.db,
      { apply: true, adminId: admin },
      { nodeEnv: "test", log },
    );
    correlations.push(correlationId!);
    expect(summary.verified).toEqual([]);
    const [ev] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events WHERE correlation_id = ${correlationId!}::uuid`;
    expect(ev!.n).toBe(0);
    const [au] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_logs WHERE entity_id IN ${sql(ALL)}`;
    expect(au!.n).toBe(8);
  });
});

async function approvalIn(db: Database, id: string): Promise<string | null> {
  const rows = (await db.execute(dsql`
    SELECT verification_status AS s FROM employer_profiles WHERE payer_id = ${id}::uuid`)) as unknown as Array<{
    s: string;
  }>;
  return rows[0]?.s ?? null;
}
