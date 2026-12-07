import "reflect-metadata";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { sql } from "drizzle-orm";
import { loadServerConfig } from "@badabhai/config";
import { createDbClient, type Database, type DbClient } from "@badabhai/db";
import { AdminActionsRepository } from "../admin/admin-actions.repository";
import { AdminCompaniesRepository } from "../admin/companies/admin-companies.repository";
import { AdminCompaniesService } from "../admin/companies/admin-companies.service";
import { AdminCampusDriveContactRepository } from "../admin/campus-drives/admin-campus-drive-contact.repository";
import { AdminCampusDriveContactService } from "../admin/campus-drives/admin-campus-drive-contact.service";
import {
  CampusDriveDecisionBodySchema,
  CampusDriveRequestPageSchema,
  CampusDriveRequestsQuerySchema,
} from "../campus-link/campus-link.contract";
import { sqlStateOf } from "../common/db-error";
import type { RequestContext } from "../common/request-context";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { PostingAudienceRepository } from "../job-postings/posting-audience.repository";
import { PayerAccountDeletionService } from "../payers/payer-account-deletion.service";
import { PayerRoleGuard } from "../payers/payer-role.guard";
import { PayersRepository } from "../payers/payers.repository";
import { defaultModeResolver } from "../payers/payer-tenant-scope.test-support";
import { CampusDriveContactErasureRepository } from "./campus-drive-contact-erasure.repository";
import { addDays, indiaDay } from "./campus-drive-dates";
import { CampusDriveDecisionsService } from "./campus-drive-decisions.service";
import { PayerCreateCampusDriveRequestSchema } from "./campus-drive-requests.dto";
import {
  CampusDriveRequestsRepository,
  type DriveRequestRow,
} from "./campus-drive-requests.repository";
import { CampusDriveRequestsService } from "./campus-drive-requests.service";
import { memoryIdempotency, rolloutWith, testPii } from "./campus-drive-requests.test-support";
import { PayerCampusDriveRequestsController } from "./payer-campus-drive-requests.controller";

/**
 * #2746 PR 6 — CAMPUS-DRIVE REQUESTS, against a real Postgres.
 *
 * The real `CampusDriveRequestsService` (the company) and `CampusDriveDecisionsService` (Campus)
 * over the real repository and a migrated database. What only Postgres can show:
 *
 *   - the issue's checks: a company submits a drive request; it appears in the service list for
 *     Campus (contact decrypted for the placement team); after the decision call the company sees
 *     the scheduled date. Repeating the create with the same Idempotency-Key creates ONE request,
 *     after Redis has forgotten it and when two creates race on two connections (the second's
 *     insert waits on the first's key, then `ON CONFLICT DO NOTHING` returns no row). An agency
 *     account cannot ask;
 *   - tenancy in the query: another company's request and posting are the same 404 as unknown;
 *   - ordering in SQL: `decided_at` compared by Postgres, microsecond exact, whatever the offset;
 *     a `changed_since` before 2026-01-01 (year 0000, the epoch) clamped, never refused;
 *   - owner ruling R1: the switch gates NEW requests only — off or removed from the pilot, a
 *     company still cancels, and Campus still lists and decides, cancellations and erasures
 *     included;
 *   - owner ruling R2, through the REAL admin writers (migration review M1): a verification
 *     change, a GSTIN removal, a suspension and an archive each re-stamp the company's requests in
 *     their own transaction, so the request re-enters the feed with a newer `changed_at` and the
 *     withdrawn shape (no contact, no roles note), and cannot be decided; each restore brings the
 *     full item back the same way; a login, which stamps `payers.updated_at`, moves nothing;
 *   - THE RACE: a Campus decision and the company's cancel on two connections serialise on the
 *     request row's `FOR UPDATE` (the second waits on the parked backend — `pg_blocking_pids` —
 *     then decides
 *     against the committed row), never a 40P01, and one wins cleanly either way round;
 *   - DPDP erasure: the account deletion erases the contacts a login entered on requests that
 *     outlive it, in the row delete's transaction (a delete that fails erases nothing),
 *     `cdr_contact_chk` refuses a half-erasure, and the company's own requests go with its
 *     `payers` row;
 *   - #2811, the owners' gate: a VERIFIED company (company record and all) is deleted in ONE
 *     transaction; each of its requests leaves a faceless erasure written by the database's delete
 *     trigger in that transaction, and Campus's next feed read carries it in `erased` (never as an
 *     item); a delete that fails after the cascade rolls the erasures back with it; an erasure
 *     written while Campus pages is merged into the same order under the same cursor;
 *     `changed_since` applies to erasures and `status` does not hide them;
 *   - #2991: an admin erases ONE request's contact through the real service; Campus's next feed
 *     read carries `contact: null`, the audit row and both events exist with no contact in them, a
 *     repeat writes nothing, and an unknown id is a 404.
 *
 * ── HOW TO RUN ────────────────────────────────────────────────────────────────
 *   RUN_DB_TESTS=1 DATABASE_URL=<a migrated LOCAL database> \
 *     pnpm --filter @badabhai/api run test campus-drives.db
 *
 * Runs in CI as one of the DB-backed gates in `ci.yml`, which asserts per-file that it EXECUTED.
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

const CORRELATION = uuid(0x2746d0001);
const CTX: RequestContext = { correlationId: CORRELATION, requestId: "campus-drives-db" };
const CALL = { ctx: CTX, callId: uuid(0x2746d0002) };
/** A verified employer: admin-approved, GST on file. */
const COMPANY = uuid(0x2746d0010);
/** A second verified employer, for the cross-tenant cases. */
const OTHER = uuid(0x2746d0011);
/** An employer with no approval and no GST. */
const UNVERIFIED = uuid(0x2746d0012);
/** An agency account (its own `agency_profiles` world; it never reaches an employer record). */
const AGENCY = uuid(0x2746d0013);
/** A login that typed a contact on COMPANY's request and then deleted its account. */
const LEAVER = uuid(0x2746d0014);
/** A verified employer an admin later withdraws and reinstates (owner ruling R2). */
const WITHDRAWN = uuid(0x2746d0015);
/** A login (no `payers` row) whose typed contacts are erased while the switch is off. */
const ERASED_LOGIN = uuid(0x2746d0016);
/** A company with a team (org `TEAM_ORG`): archived while its member's account is deleted. */
const TEAM_ROOT = uuid(0x2746d0017);
const TEAM_MEMBER = uuid(0x2746d0018);
const TEAM_ORG = uuid(0x2746d0019);
/** A verified employer archived while one of its logins tries to make a request (I-3). */
const ARCHIVED_CO = uuid(0x2746d001a);
/** A verified employer for the cap's tests (#2768); each starts it with no request. */
const CAPPED = uuid(0x2746d001b);
/** #2811: a verified company (every payer side table, a solo org) that deletes its account. */
const DOOMED = uuid(0x2746d001c);
const DOOMED_ORG = uuid(0x2746d001d);
/** #2811: a verified company whose deletion fails after the cascade (rolled back whole). */
const ROLLED_BACK = uuid(0x2746d001e);
/** #2811: a verified company whose requests are deleted while Campus pages the feed. */
const PAGED = uuid(0x2746d001f);
const COMPANY_POSTING = uuid(0x2746d0020);
const OTHER_POSTING = uuid(0x2746d0021);
const STAFF = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
/** #2991: the session admin who erases a contact (audit_logs.actor_id has no FK). */
const ERASING_ADMIN = uuid(0x2991a0001);
/** Fixture branch refs: digits (`rto_branch_ref_chk`), none a real RVM location. */
const BRANCH_A = 2746401;
const BRANCH_B = 2746402;
const BRANCH_RETIRED = 2746409;
const COMPANIES = [
  COMPANY,
  OTHER,
  UNVERIFIED,
  AGENCY,
  LEAVER,
  WITHDRAWN,
  TEAM_ROOT,
  TEAM_MEMBER,
  ARCHIVED_CO,
  CAPPED,
  DOOMED,
  ROLLED_BACK,
  PAGED,
];

/** Synthetic contact: no real person or number. */
const CONTACT_NAME = "Fixture Contact t2746d";
const CONTACT_PHONE = "+919000027460";
const ROLES_NOTE = "CNC operators and setters t2746d";

/** Dates relative to today in India, inside the one-year caps (security review L1, L2). */
const TODAY = indiaDay();
const PREFERRED_FROM = addDays(TODAY, 30);
const PREFERRED_TO = addDays(TODAY, 44);
const DRIVE_DAY = addDays(TODAY, 34);

const ON = { CAMPUS_DRIVE_REQUESTS_ROLLOUT: "on" };
/** #2768: the cap, out of the way of the tests that are not about it. */
const ROOMY_CAP = { CAMPUS_DRIVE_MAX_OPEN_REQUESTS: "1000" };
const pii = testPii();

describe.skipIf(!RUN)("#2746 PR 6 — campus-drive requests (Postgres)", () => {
  let client!: DbClient;
  let raceClient!: DbClient;
  let events!: EventsService;
  /** The database's clock when the suite began: its erasures (#2811) are those written since. */
  let suiteStart: string | undefined;

  /**
   * The company side over `repo` (and `db` for its other reads), with the switch at `settings`.
   * `config` is the other server settings: the suite's companies hold many requests, so the cap
   * (#2768) is roomy unless a test asks for another (`{}` is the real default, 3).
   */
  function companyOver(
    repo: CampusDriveRequestsRepository,
    db: DbClient["db"],
    settings: Record<string, string> = ON,
    pilot: string[] = [],
    config: Record<string, string> = ROOMY_CAP,
  ) {
    return new CampusDriveRequestsService(
      repo,
      new PostingAudienceRepository(db),
      rolloutWith(settings, pilot),
      defaultModeResolver(),
      memoryIdempotency(pii).seam,
      pii,
      new EventsService(new EventsRepository(db), { NODE_ENV: "test" } as never),
      loadServerConfig({ NODE_ENV: "test", ...config }),
    );
  }

  function company(db = client.db, settings: Record<string, string> = ON, pilot: string[] = []) {
    return companyOver(new CampusDriveRequestsRepository(db), db, settings, pilot);
  }

  /** Campus's side: no switch and no tenancy (owner ruling R1). */
  function campus(repo = new CampusDriveRequestsRepository(client.db)) {
    return new CampusDriveDecisionsService(repo, pii, events);
  }

  const body = (over: Record<string, unknown> = {}) =>
    PayerCreateCampusDriveRequestSchema.parse({
      branch_ids: [BRANCH_B, BRANCH_A],
      preferred_from: PREFERRED_FROM,
      preferred_to: PREFERRED_TO,
      openings: 12,
      roles_note: ROLES_NOTE,
      contact_name: CONTACT_NAME,
      contact_phone: CONTACT_PHONE,
      ...over,
    });

  const decision = (over: Record<string, unknown> = {}) =>
    CampusDriveDecisionBodySchema.parse({
      decision: "scheduled",
      decided_by_ref: STAFF,
      decided_at: new Date(Date.now() - 60_000).toISOString(),
      scheduled_on: DRIVE_DAY,
      campus_drive_ref: "campus-drive:t2746d",
      ...over,
    });

  const feedOf = async (query: Record<string, string> = {}) =>
    campus().list(CampusDriveRequestsQuerySchema.parse({ limit: "200", ...query }));

  type Stored = {
    id: string;
    payer_id: string;
    created_by: string;
    status: string;
    branch_ids: number[];
    contact_name_enc: string | null;
    contact_phone_enc: string | null;
    contact_erased_at: string | null;
    is_test: boolean;
    idempotency_key: string;
    scheduled_on: string | null;
    updated_at: string;
  };
  async function stored(where: { id?: string; payerId?: string }): Promise<Stored[]> {
    return client.sql<Stored[]>`
      SELECT id, payer_id, created_by, status, branch_ids, contact_name_enc, contact_phone_enc,
             contact_erased_at, is_test, idempotency_key, scheduled_on::text AS scheduled_on,
             updated_at::text AS updated_at
        FROM campus_drive_requests
       WHERE (${where.id ?? null}::uuid IS NULL OR id = ${where.id ?? null}::uuid)
         AND (${where.payerId ?? null}::uuid IS NULL OR payer_id = ${where.payerId ?? null}::uuid)
       ORDER BY created_at, id`;
  }

  async function eventsNamed(name: string): Promise<Record<string, unknown>[]> {
    const rows = await client.sql<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM events
       WHERE event_name = ${name} AND correlation_id = ${CORRELATION}::uuid
       ORDER BY occurred_at, id`;
    return rows.map((r) => r.payload);
  }

  async function caught(run: () => Promise<unknown>): Promise<unknown> {
    try {
      await run();
    } catch (err) {
      return err;
    }
    return undefined;
  }

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL, { max: 4 });
    raceClient = createDbClient(DATABASE_URL, { max: 2 });
    const [clock] = await client.sql<{ now: string }[]>`SELECT clock_timestamp()::text AS now`;
    suiteStart = clock!.now;
    await cleanup(client, suiteStart);
    await seed(client);
    events = new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never);
  }, 60_000);

  afterAll(async () => {
    // The race connections first, so no transaction a failed race left open holds a row the
    // cleanup must delete.
    if (raceClient !== undefined) await raceClient.sql.end({ timeout: 5 });
    if (client !== undefined) {
      if (suiteStart !== undefined) await cleanup(client, suiteStart);
      await client.sql.end({ timeout: 5 });
    }
  }, 60_000);

  // ── The issue's checks ──────────────────────────────────────────────────────

  it("a company submits a drive request; Campus lists it; after the decision the company sees the scheduled date", async () => {
    const svc = company();
    const made = await svc.create(
      COMPANY,
      body({ job_posting_id: COMPANY_POSTING }),
      "t2746d-key-0001",
      CTX,
    );
    expect(made).toMatchObject({
      status: "requested",
      job_posting_id: COMPANY_POSTING,
      branch_ids: [BRANCH_A, BRANCH_B],
      contact: { name: CONTACT_NAME, phone_last4: "7460" },
      scheduled_on: null,
    });

    // At rest: ciphertext only, the test marker copied, the key stored.
    const [row] = await stored({ id: made.id });
    expect(row).toMatchObject({
      payer_id: COMPANY,
      created_by: COMPANY,
      status: "requested",
      is_test: true,
      idempotency_key: "t2746d-key-0001",
      contact_erased_at: null,
    });
    expect(row!.contact_name_enc).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain(CONTACT_NAME);
    expect(JSON.stringify(row)).not.toContain("9000027460");
    const requested = (await eventsNamed("campus_drive.requested")).filter(
      (p) => p.campus_drive_request_id === made.id,
    );
    expect(requested).toHaveLength(1);
    expect(JSON.stringify(requested)).not.toContain(CONTACT_NAME);

    // Campus's feed: the request, its company name and its contact, decrypted for the team.
    const item = (await feedOf()).drive_requests.find((r) => r.id === made.id);
    expect(item).toMatchObject({
      company: { id: COMPANY, name: "Fixture Works t2746d" },
      company_withdrawn: false,
      job_posting_id: COMPANY_POSTING,
      contact: { name: CONTACT_NAME, phone: CONTACT_PHONE },
      roles_note: ROLES_NOTE,
      status: "requested",
      is_test: true,
    });
    expect(item!.changed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);

    // The decision.
    const decided = await campus().decide(made.id, decision(), CALL);
    expect(decided).toMatchObject({ status: "scheduled", scheduled_on: DRIVE_DAY });
    expect(
      (await eventsNamed("campus_drive.decided")).filter(
        (p) => p.campus_drive_request_id === made.id,
      ),
    ).toHaveLength(1);
    const audits = await client.sql<
      { actor_type: string; actor_id: string; metadata: Record<string, unknown> }[]
    >`
      SELECT actor_type, actor_id::text AS actor_id, metadata FROM audit_logs
       WHERE entity_type = 'campus_drive_request' AND entity_id = ${made.id}::uuid`;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_type: "campus_staff",
      actor_id: STAFF,
      metadata: { decision: "scheduled", campus_call_id: CALL.callId },
    });

    // The company sees the date.
    await expect(svc.getOne(COMPANY, made.id)).resolves.toMatchObject({
      status: "scheduled",
      scheduled_on: DRIVE_DAY,
      campus_drive_ref: "campus-drive:t2746d",
    });
  }, 30_000);

  it("repeating the create with the same Idempotency-Key creates ONE request, after Redis forgot it too", async () => {
    const first = await company().create(COMPANY, body({ openings: 5 }), "t2746d-key-0002", CTX);
    // A fresh service: a fresh, empty Redis, as after the window.
    const again = await company().create(COMPANY, body({ openings: 5 }), "t2746d-key-0002", CTX);
    expect(again.id).toBe(first.id);
    const rows = (await stored({ payerId: COMPANY })).filter(
      (r) => r.idempotency_key === "t2746d-key-0002",
    );
    expect(rows).toHaveLength(1);
    // The same key for a different request is refused, and still writes nothing.
    const err = await caught(() =>
      company().create(COMPANY, body({ openings: 6 }), "t2746d-key-0002", CTX),
    );
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      reason: "idempotency_key_reused",
    });
  }, 30_000);

  it("the second guard, with the create lock bypassed: two creates with one key racing, B's insert waits on A's key, then ON CONFLICT returns no row and B answers A's request", async () => {
    // #2768's create lock now serialises these two before either inserts (the cap tests below
    // race through it). This test takes the lock out of B's path on purpose, to keep proving the
    // LASTING guard under it: the unique (payer_id, idempotency_key) and ON CONFLICT DO NOTHING.
    const before = (await eventsNamed("campus_drive.requested")).length;
    const inserts: { who: "A" | "B"; row: DriveRequestRow | undefined }[] = [];

    // A parks INSIDE its transaction right after its insert, holding the key uncommitted.
    const repoA = new CampusDriveRequestsRepository(client.db);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inserted!: () => void;
    const holding = new Promise<void>((r) => (inserted = r));
    let pidA = 0;
    const insertA = repoA.insert.bind(repoA);
    repoA.insert = async (tx, row) => {
      const made = await insertA(tx, row);
      inserts.push({ who: "A", row: made });
      pidA = await backendPid(tx);
      inserted();
      await gate;
      return made;
    };
    const repoB = new CampusDriveRequestsRepository(raceClient.db);
    const insertB = repoB.insert.bind(repoB);
    repoB.insert = async (...args) => {
      const row = await insertB(...args);
      inserts.push({ who: "B", row });
      return row;
    };
    // B skips the create lock (see above), so it reaches its insert while A still holds the key.
    repoB.lockCreates = async () => undefined;

    const creatingA = companyOver(repoA, client.db).create(
      COMPANY,
      body({ openings: 7 }),
      "t2746d-key-0003",
      CTX,
    );
    let creatingB: Promise<unknown> | undefined;
    try {
      await holding;
      creatingB = companyOver(repoB, raceClient.db).create(
        COMPANY,
        body({ openings: 7 }),
        "t2746d-key-0003",
        CTX,
      );
      // B's insert is a lock waiter on A's uncommitted key: blocked by A's backend, not any other.
      await waitForLockWaiter(pidA);
      release();
      const [a, b] = await Promise.allSettled([creatingA, creatingB]);
      expect(a.status).toBe("fulfilled");
      expect(b.status).toBe("fulfilled");
      const idA = (a as PromiseFulfilledResult<{ id: string }>).value.id;
      expect((b as PromiseFulfilledResult<{ id: string }>).value.id).toBe(idA);
      // A's insert wrote the row; B's, released after A's commit, returned NO row.
      expect(inserts.map((i) => [i.who, i.row?.id ?? null])).toEqual([
        ["A", idA],
        ["B", null],
      ]);
      expect(
        (await stored({ payerId: COMPANY })).filter((r) => r.idempotency_key === "t2746d-key-0003"),
      ).toHaveLength(1);
      expect(await eventsNamed("campus_drive.requested")).toHaveLength(before + 1);
    } finally {
      release();
      await Promise.allSettled([creatingA, creatingB ?? Promise.resolve()]);
    }
  }, 30_000);

  it("an agency account cannot ask for a drive: the route's 403, and the service refuses it too", async () => {
    const guard = new PayerRoleGuard(new Reflector());
    const handler = (
      PayerCampusDriveRequestsController.prototype as unknown as Record<string, () => unknown>
    ).create!;
    const ctx = {
      getHandler: () => handler,
      getClass: () => PayerCampusDriveRequestsController,
      switchToHttp: () => ({
        getRequest: () => ({ payer: { id: AGENCY, sid: "s", role: "agent" } }),
      }),
    } as unknown as ExecutionContext;
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);

    const err = await caught(() => company().create(AGENCY, body(), "t2746d-key-0004", CTX));
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(await stored({ payerId: AGENCY })).toEqual([]);
  }, 30_000);

  it("an unverified employer gets 403 company_not_verified, naming what is missing", async () => {
    const err = await caught(() => company().create(UNVERIFIED, body(), "t2746d-key-0005", CTX));
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      reason: "company_not_verified",
      missing: ["admin_approval", "gst_number"],
    });
    expect(await stored({ payerId: UNVERIFIED })).toEqual([]);
  }, 30_000);

  it("a branch Campus retired is refused; an active one is taken", async () => {
    const err = await caught(() =>
      company().create(COMPANY, body({ branch_ids: [BRANCH_RETIRED] }), "t2746d-key-0006", CTX),
    );
    expect((err as { getResponse(): unknown }).getResponse()).toMatchObject({
      reason: "targeting_option_not_offered",
    });
  }, 30_000);

  // ── Tenancy ─────────────────────────────────────────────────────────────────

  it("another company's request and posting are the same 404 as unknown ones", async () => {
    const mine = await company().create(COMPANY, body({ openings: 9 }), "t2746d-key-0007", CTX);
    const svc = company();
    await expect(svc.getOne(OTHER, mine.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.cancel(OTHER, mine.id, CTX)).rejects.toBeInstanceOf(NotFoundException);
    expect((await svc.list(OTHER, { limit: 100 })).drive_requests.map((r) => r.id)).not.toContain(
      mine.id,
    );
    // A foreign posting on a create is the unknown-posting 404.
    await expect(
      svc.create(COMPANY, body({ job_posting_id: OTHER_POSTING }), "t2746d-key-0008", CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    // Untouched by the foreign cancel.
    expect((await stored({ id: mine.id }))[0]!.status).toBe("requested");
  }, 30_000);

  it("the company list is newest first and keyset-paged on the payer index", async () => {
    const svc = company();
    const all = await svc.list(COMPANY, { limit: 100 });
    expect(all.drive_requests.length).toBeGreaterThanOrEqual(3);
    const created = all.drive_requests.map((r) => r.created_at);
    expect([...created].sort().reverse()).toEqual(created);
    const { decodeDriveCursor } = await import("./campus-drive-cursor");
    const first = await svc.list(COMPANY, { limit: 1 });
    const second = await svc.list(COMPANY, {
      limit: 1,
      cursor: decodeDriveCursor("company", first.next_cursor!)!,
    });
    expect(second.drive_requests[0]!.id).toBe(all.drive_requests[1]!.id);
  }, 30_000);

  // ── Ordering, in SQL ────────────────────────────────────────────────────────

  it("decided_at is compared by Postgres: the same instant in another offset is a replay, an older one superseded", async () => {
    const made = await company().create(COMPANY, body({ openings: 11 }), "t2746d-key-0009", CTX);
    const at = new Date(Date.now() - 120_000);
    const iso = at.toISOString();
    // The same instant written +05:30.
    const ist = new Date(at.getTime() + 5.5 * 3600_000).toISOString().replace("Z", "+05:30");
    await campus().decide(made.id, decision({ decided_at: iso }), CALL);
    const decided = (await eventsNamed("campus_drive.decided")).length;
    await expect(
      campus().decide(made.id, decision({ decided_at: ist }), CALL),
    ).resolves.toMatchObject({
      status: "scheduled",
    });
    expect(await eventsNamed("campus_drive.decided")).toHaveLength(decided);
    const older = new Date(at.getTime() - 1).toISOString();
    const decline = CampusDriveDecisionBodySchema.parse({
      decision: "declined",
      decided_by_ref: STAFF,
      decided_at: older,
    });
    const err = await caught(() => campus().decide(made.id, decline, CALL));
    expect((err as ConflictException).getResponse()).toEqual({ code: "DECISION_SUPERSEDED" });
    // Completed straight from requested is refused by name.
    const fresh = await company().create(COMPANY, body({ openings: 13 }), "t2746d-key-0010", CTX);
    const notAllowed = await caught(() =>
      campus().decide(
        fresh.id,
        CampusDriveDecisionBodySchema.parse({
          decision: "completed",
          decided_by_ref: STAFF,
          decided_at: iso,
        }),
        CALL,
      ),
    );
    expect((notAllowed as ConflictException).getResponse()).toEqual({
      code: "DECISION_NOT_ALLOWED",
      status: "requested",
    });
  }, 30_000);

  it("Campus's feed pages in change order with microsecond cursors, and filters by changed_since", async () => {
    const feed = campus();
    const all: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await feed.list(
        CampusDriveRequestsQuerySchema.parse({ limit: "2", ...(cursor ? { cursor } : {}) }),
      );
      all.push(...page.drive_requests.map((r) => r.id));
      cursor = page.next_cursor;
    } while (cursor);
    // No duplicates, nothing skipped: the same set as one big page.
    const whole = await feedOf();
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(whole.drive_requests.map((r) => r.id));
    const last = whole.drive_requests.at(-1)!;
    const since = await feedOf({ changed_since: last.changed_at });
    expect(since.drive_requests.map((r) => r.id)).toContain(last.id);
  }, 30_000);

  it.each([["0000-01-01T00:00:00Z"], ["1970-01-01T00:00:00Z"]])(
    "a changed_since of %s is clamped to the 2026-01-01 floor before SQL: no 22008, every request listed",
    async (early) => {
      const whole = await feedOf();
      const clamped = await feedOf({ changed_since: early });
      expect(clamped.drive_requests.map((r) => r.id)).toEqual(
        whole.drive_requests.map((r) => r.id),
      );
    },
    30_000,
  );

  // ── Owner ruling R1: the switch gates NEW requests only ─────────────────────

  it("R1: removed from the pilot, then switched off — the company still reads and cancels, Campus still lists and decides, and every change reaches the feed", async () => {
    const pilot = { CAMPUS_DRIVE_REQUESTS_ROLLOUT: "pilot" };
    const made = await company(client.db, pilot, [COMPANY]).create(
      COMPANY,
      body({ openings: 61 }),
      "t2746d-key-0061",
      CTX,
    );
    // Removed from the pilot: no new request…
    const removed = company(client.db, pilot, []);
    await expect(
      removed.create(COMPANY, body({ openings: 62 }), "t2746d-key-0062", CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    // …but the one it made is still its own to read, and Campus still decides it.
    await expect(removed.getOne(COMPANY, made.id)).resolves.toMatchObject({ id: made.id });
    await expect(campus().decide(made.id, decision(), CALL)).resolves.toMatchObject({
      status: "scheduled",
    });
    const since = (await feedOf()).drive_requests.find((r) => r.id === made.id)!.changed_at;

    // Switched off everywhere: create is 404, cancel works, and the cancel reaches the feed.
    const off = company(client.db, { CAMPUS_DRIVE_REQUESTS_ROLLOUT: "off" });
    await expect(
      off.create(COMPANY, body({ openings: 63 }), "t2746d-key-0063", CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(off.cancel(COMPANY, made.id, CTX)).resolves.toMatchObject({
      status: "cancelled",
    });
    const after = await feedOf({ changed_since: since });
    expect(after.drive_requests.find((r) => r.id === made.id)).toMatchObject({
      status: "cancelled",
    });
    // The feed still carries every existing request.
    expect((await feedOf()).drive_requests.map((r) => r.id)).toContain(made.id);
  }, 30_000);

  it("R1: an erasure while the switch is off reaches the feed as contact: null", async () => {
    const [row] = await client.sql<{ id: string }[]>`
      INSERT INTO campus_drive_requests (payer_id, created_by, branch_ids, preferred_from,
             preferred_to, openings, contact_name_enc, contact_phone_enc, idempotency_key)
      VALUES (${COMPANY}::uuid, ${ERASED_LOGIN}::uuid, '[]'::jsonb, ${PREFERRED_FROM}::date,
              ${PREFERRED_TO}::date, 4, ${pii.encrypt(CONTACT_NAME)}, ${pii.encrypt(CONTACT_PHONE)},
              't2746d-key-0064')
      RETURNING id`;
    const since = (await feedOf()).drive_requests.find((r) => r.id === row!.id)!.changed_at;
    expect(
      await new CampusDriveContactErasureRepository(client.db).eraseEnteredBy(ERASED_LOGIN),
    ).toBe(1);
    const after = await feedOf({ changed_since: since });
    expect(after.drive_requests.find((r) => r.id === row!.id)).toMatchObject({ contact: null });
  }, 30_000);

  // ── Owner ruling R2: withdrawn from Campus ──────────────────────────────────

  it("R2 through the REAL admin writers: verification, GSTIN, suspension and archive each re-enter the feed with a newer changed_at, withdrawn; each restore brings the full item back the same way", async () => {
    const made = await company().create(WITHDRAWN, body({ openings: 71 }), "t2746d-key-0071", CTX);
    const companies = new AdminCompaniesRepository(client.db);
    const actions = new AdminActionsRepository(client.db);
    const inTx = <T>(work: (tx: Database) => Promise<T>): Promise<T> =>
      client.db.transaction((tx) => work(tx as unknown as Database));
    const itemOf = async (since?: string) =>
      (await feedOf(since === undefined ? {} : { changed_since: since })).drive_requests.find(
        (r) => r.id === made.id,
      );

    let last = (await itemOf())!;
    expect(last).toMatchObject({ company_withdrawn: false, roles_note: ROLES_NOTE });
    expect(last.contact).toEqual({ name: CONTACT_NAME, phone: CONTACT_PHONE });

    /**
     * After a writer: read from the last `changed_at`, as Campus polls, the request is there with a
     * STRICTLY newer `changed_at` (microsecond UTC text, so a string compare is a time compare), in
     * the withdrawn or the full shape.
     */
    const reenters = async (writer: string, withdrawn: boolean) => {
      const next = await itemOf(last.changed_at);
      expect(next, `${writer}: the request re-entered the feed`).toBeDefined();
      expect(next!.changed_at > last.changed_at, `${writer}: ${next!.changed_at}`).toBe(true);
      if (withdrawn) {
        expect(next, writer).toMatchObject({
          company_withdrawn: true,
          contact: null,
          roles_note: null,
          openings: 71,
          branch_ids: [BRANCH_A, BRANCH_B],
          preferred_from: PREFERRED_FROM,
          preferred_to: PREFERRED_TO,
        });
        expect(JSON.stringify(next), writer).not.toContain(CONTACT_NAME);
      } else {
        expect(next, writer).toMatchObject({ company_withdrawn: false, roles_note: ROLES_NOTE });
        expect(next!.contact, writer).toEqual({ name: CONTACT_NAME, phone: CONTACT_PHONE });
      }
      last = next!;
    };
    const refusedWhileWithdrawn = async (writer: string) => {
      const reschedule = decision({ decided_at: new Date(Date.now() - 1_000).toISOString() });
      const err = await caught(() => campus().decide(made.id, reschedule, CALL));
      expect((err as ConflictException).getResponse(), writer).toMatchObject({
        code: "COMPANY_WITHDRAWN",
      });
    };

    // The admin Companies surface withdraws the verification, then approves the company again.
    await inTx((tx) =>
      companies.upsertProfile("employer", WITHDRAWN, { verificationStatus: "pending" }, tx),
    );
    await reenters("verification withdrawn", true);
    await refusedWhileWithdrawn("verification withdrawn");
    expect((await stored({ id: made.id }))[0]!.status).toBe("requested");
    await inTx((tx) =>
      companies.upsertProfile("employer", WITHDRAWN, { verificationStatus: "verified" }, tx),
    );
    await reenters("verification restored", false);
    await expect(campus().decide(made.id, decision(), CALL)).resolves.toMatchObject({
      status: "scheduled",
    });
    last = (await itemOf())!;

    // The GSTIN removed, then put back.
    await inTx((tx) =>
      companies.upsertProfile(
        "employer",
        WITHDRAWN,
        { gstNumberEnc: null, gstNumberHash: null },
        tx,
      ),
    );
    await reenters("GSTIN removed", true);
    await refusedWhileWithdrawn("GSTIN removed");
    await inTx((tx) =>
      companies.upsertProfile(
        "employer",
        WITHDRAWN,
        { gstNumberEnc: pii.encrypt("27ABCDE1234F1Z5") },
        tx,
      ),
    );
    await reenters("GSTIN restored", false);

    // The account suspended (ADR-0037), then reinstated.
    expect(await inTx((tx) => actions.suspendPayer(WITHDRAWN, tx))).toMatchObject({
      status: "suspended",
    });
    await reenters("suspended", true);
    await refusedWhileWithdrawn("suspended");
    expect(await inTx((tx) => actions.reinstatePayer(WITHDRAWN, tx))).toMatchObject({
      status: "active",
    });
    await reenters("reinstated", false);

    // The company archived (#2564), then restored.
    expect(await inTx((tx) => companies.archiveLogin(WITHDRAWN, tx))).toMatchObject({
      id: WITHDRAWN,
    });
    await reenters("archived", true);
    await refusedWhileWithdrawn("archived");
    expect(await inTx((tx) => companies.restoreLogin(WITHDRAWN, tx))).toMatchObject({
      status: "active",
    });
    await reenters("restored", false);

    // A login stamps payers.updated_at and changes no standing: the request does not move.
    await new PayersRepository(client.db, pii).recordLogin(WITHDRAWN);
    expect((await itemOf())!.changed_at).toBe(last.changed_at);
  }, 30_000);

  // ── The race ────────────────────────────────────────────────────────────────

  /**
   * Holds `run` inside its transaction right after it took the request row lock, until released.
   * Returns a repository whose lock read parks, and the latch to open.
   */
  function parkedAfterLock(db: DbClient["db"]) {
    const repo = new CampusDriveRequestsRepository(db);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const holding = new Promise<void>((r) => (locked = r));
    const parked = { pid: 0 };
    const lockForDecision = repo.lockForDecision.bind(repo);
    repo.lockForDecision = async (tx, id, decidedAt) => {
      const row = await lockForDecision(tx, id, decidedAt);
      parked.pid = await backendPid(tx);
      locked();
      await gate;
      return row;
    };
    const lockOwn = repo.lockOwn.bind(repo);
    repo.lockOwn = async (tx, tenant, id) => {
      const row = await lockOwn(tx, tenant, id);
      parked.pid = await backendPid(tx);
      locked();
      await gate;
      return row;
    };
    return { repo, release, holding, parked };
  }

  /**
   * Waits until a statement on `campus_drive_requests` is blocked by the PARKED transaction's
   * backend (`pg_blocking_pids`), so a lock wait elsewhere in the database cannot pass for it.
   */
  async function waitForLockWaiter(
    blockerPid: number,
    statement = "%campus_drive_requests%",
  ): Promise<void> {
    expect(blockerPid, "the parked transaction's backend pid").toBeGreaterThan(0);
    for (let i = 0; i < 100; i += 1) {
      const [row] = await client.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database()
           AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
           AND query ILIKE ${statement}`;
      if ((row?.n ?? 0) >= 1) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no statement waited on the parked backend ${blockerPid}`);
  }

  it("decision first, cancel waits: the drive is scheduled, then cancelled from scheduled; no 40P01", async () => {
    const made = await company().create(COMPANY, body({ openings: 21 }), "t2746d-key-0021", CTX);
    const parked = parkedAfterLock(raceClient.db);
    const deciding = campus(parked.repo).decide(made.id, decision(), CALL);
    let cancelling: Promise<unknown> | undefined;
    try {
      await parked.holding;
      cancelling = company().cancel(COMPANY, made.id, CTX);
      await waitForLockWaiter(parked.parked.pid);
      parked.release();
      const [decided, cancelled] = await Promise.allSettled([deciding, cancelling]);
      for (const r of [decided, cancelled]) {
        if (r.status === "rejected") expect(sqlStateOf(r.reason)).not.toBe("40P01");
      }
      expect(decided).toMatchObject({ status: "fulfilled", value: { status: "scheduled" } });
      expect(cancelled).toMatchObject({ status: "fulfilled", value: { status: "cancelled" } });
      const cancels = (await eventsNamed("campus_drive.cancelled")).filter(
        (p) => p.campus_drive_request_id === made.id,
      );
      expect(cancels).toEqual([
        { campus_drive_request_id: made.id, payer_id: COMPANY, previous_status: "scheduled" },
      ]);
    } finally {
      parked.release();
      await Promise.allSettled([deciding, cancelling ?? Promise.resolve()]);
    }
  }, 30_000);

  it("cancel first, decision waits: cancelled stands, the decision is DECISION_NOT_ALLOWED and stores nothing; no 40P01", async () => {
    const made = await company().create(COMPANY, body({ openings: 22 }), "t2746d-key-0022", CTX);
    const parked = parkedAfterLock(raceClient.db);
    const cancelling = companyOver(parked.repo, raceClient.db).cancel(COMPANY, made.id, CTX);
    let deciding: Promise<unknown> | undefined;
    try {
      await parked.holding;
      deciding = campus().decide(made.id, decision(), CALL);
      await waitForLockWaiter(parked.parked.pid);
      parked.release();
      const [cancelled, decided] = await Promise.allSettled([cancelling, deciding]);
      expect(cancelled).toMatchObject({ status: "fulfilled", value: { status: "cancelled" } });
      expect(decided.status).toBe("rejected");
      const reason = (decided as PromiseRejectedResult).reason;
      expect(sqlStateOf(reason)).not.toBe("40P01");
      expect(reason).toBeInstanceOf(ConflictException);
      expect((reason as ConflictException).getResponse()).toEqual({
        code: "DECISION_NOT_ALLOWED",
        status: "cancelled",
      });
      const [row] = await stored({ id: made.id });
      expect(row).toMatchObject({ status: "cancelled", scheduled_on: null });
      const decidedEvents = (await eventsNamed("campus_drive.decided")).filter(
        (p) => p.campus_drive_request_id === made.id,
      );
      expect(decidedEvents).toEqual([]);
    } finally {
      parked.release();
      await Promise.allSettled([cancelling, deciding ?? Promise.resolve()]);
    }
  }, 30_000);

  it("a decision on a company suspended while it waited for the row lock is 409 COMPANY_WITHDRAWN (security re-check L3)", async () => {
    const made = await company().create(WITHDRAWN, body({ openings: 72 }), "t2746d-key-0072", CTX);
    // The suspend runs on its own connection and parks AFTER its re-stamp, holding the request row.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let parked!: () => void;
    const holding = new Promise<void>((r) => (parked = r));
    let pid = 0;
    const suspending = raceClient.db.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      await new AdminActionsRepository(raceClient.db).suspendPayer(WITHDRAWN, tx);
      pid = await backendPid(tx);
      parked();
      await gate;
    });
    let deciding: Promise<unknown> | undefined;
    try {
      await holding;
      deciding = campus().decide(made.id, decision(), CALL);
      await waitForLockWaiter(pid);
      release();
      const [suspended, decided] = await Promise.allSettled([suspending, deciding]);
      expect(suspended.status).toBe("fulfilled");
      expect(decided.status).toBe("rejected");
      const reason = (decided as PromiseRejectedResult).reason;
      expect(sqlStateOf(reason)).not.toBe("40P01");
      expect((reason as ConflictException).getResponse()).toMatchObject({
        code: "COMPANY_WITHDRAWN",
      });
      expect((await stored({ id: made.id }))[0]!.status).toBe("requested");
    } finally {
      release();
      await Promise.allSettled([suspending, deciding ?? Promise.resolve()]);
      await client.db.transaction((raw) =>
        new AdminActionsRepository(client.db).reinstatePayer(WITHDRAWN, raw as unknown as Database),
      );
    }
  }, 30_000);

  it("a company archive against a QA delete of its team member on two connections: no 40P01, both finish (migration re-check F1)", async () => {
    // TEAM_MEMBER typed the contact on TEAM_ROOT's request (a team member under tenancy `on`).
    const [row] = await client.sql<{ id: string; updated_at: string }[]>`
      INSERT INTO campus_drive_requests (payer_id, created_by, branch_ids, preferred_from,
             preferred_to, openings, contact_name_enc, contact_phone_enc, idempotency_key)
      VALUES (${TEAM_ROOT}::uuid, ${TEAM_MEMBER}::uuid, '[]'::jsonb, ${PREFERRED_FROM}::date,
              ${PREFERRED_TO}::date, 5, ${pii.encrypt(CONTACT_NAME)}, ${pii.encrypt(CONTACT_PHONE)},
              't2746d-key-0081')
      RETURNING id, updated_at::text AS updated_at`;

    // The QA delete of the member parks inside its transaction, right after its payers row delete
    // and before it erases the contacts the member typed (so it holds payers[TEAM_MEMBER]).
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let parked!: () => void;
    const holding = new Promise<void>((r) => (parked = r));
    let pid = 0;
    const erasure = new CampusDriveContactErasureRepository(raceClient.db);
    const eraseEnteredBy = erasure.eraseEnteredBy.bind(erasure);
    erasure.eraseEnteredBy = async (payerId, executor) => {
      pid = await backendPid(executor!);
      parked();
      await gate;
      return eraseEnteredBy(payerId, executor);
    };
    const deletion = new PayerAccountDeletionService(
      raceClient.db,
      new PayersRepository(raceClient.db, pii),
      { revokeAllForPayer: async () => 0 } as never,
      events,
      erasure,
    );
    const archive = new AdminCompaniesService(
      new AdminCompaniesRepository(client.db),
      new AdminActionsRepository(client.db),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { revokeAllForPayer: async () => undefined } as never,
      {} as never,
      events,
    );

    const deleting = deletion.execute(TEAM_MEMBER, CTX);
    let archiving: Promise<unknown> | undefined;
    try {
      await holding;
      archiving = archive.archiveCompany(
        { id: STAFF, role: "ops_admin", sid: "s" } as never,
        TEAM_ROOT,
        { reason_code: "inactive", reason_text: "Company confirmed it has stopped hiring" },
        CTX,
      );
      // The archive waits on the member's row: locked BEFORE it re-stamps any request.
      await waitForLockWaiter(pid, "%payers%");
      release();
      const [deleted, archived] = await Promise.allSettled([deleting, archiving]);
      for (const r of [deleted, archived]) {
        if (r.status === "rejected") expect(sqlStateOf(r.reason)).not.toBe("40P01");
      }
      expect(deleted).toMatchObject({ status: "fulfilled", value: { deleted: true } });
      expect(archived).toMatchObject({ status: "fulfilled", value: { changed: true } });
      const [after] = await stored({ id: row!.id });
      expect(after).toMatchObject({ contact_name_enc: null, contact_phone_enc: null });
      // The archive's re-stamp came after the delete's erasure stamp, near the archive's commit.
      expect(Date.parse(after!.updated_at)).toBeGreaterThan(Date.parse(row!.updated_at));
      const [root] = await client.sql<{ status: string }[]>`
        SELECT status FROM payers WHERE id = ${TEAM_ROOT}::uuid`;
      expect(root!.status).toBe("archived");
    } finally {
      release();
      await Promise.allSettled([deleting, archiving ?? Promise.resolve()]);
    }
  }, 30_000);

  it("a create behind a held suspend waits on the company's row, then gets 403 company_not_active (security re-check I-3)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let parked!: () => void;
    const holding = new Promise<void>((r) => (parked = r));
    let pid = 0;
    const suspending = raceClient.db.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      await new AdminActionsRepository(raceClient.db).suspendPayer(WITHDRAWN, tx);
      pid = await backendPid(tx);
      parked();
      await gate;
    });
    let creating: Promise<unknown> | undefined;
    try {
      await holding;
      creating = company().create(WITHDRAWN, body({ openings: 73 }), "t2746d-key-0073", CTX);
      // The create's FOR SHARE read of the company's row waits on the suspend.
      await waitForLockWaiter(pid, "%payers%");
      release();
      const [suspended, created] = await Promise.allSettled([suspending, creating]);
      expect(suspended.status).toBe("fulfilled");
      expect(created.status).toBe("rejected");
      const reason = (created as PromiseRejectedResult).reason;
      expect(sqlStateOf(reason)).not.toBe("40P01");
      expect(reason).toBeInstanceOf(ForbiddenException);
      expect((reason as ForbiddenException).getResponse()).toMatchObject({
        reason: "company_not_active",
      });
      expect(
        (await stored({ payerId: WITHDRAWN })).filter(
          (r) => r.idempotency_key === "t2746d-key-0073",
        ),
      ).toEqual([]);
    } finally {
      release();
      await Promise.allSettled([suspending, creating ?? Promise.resolve()]);
      await client.db.transaction((raw) =>
        new AdminActionsRepository(client.db).reinstatePayer(WITHDRAWN, raw as unknown as Database),
      );
    }
  }, 30_000);

  it("a create during an archive in progress waits rather than deadlocks, then gets 403 company_not_active", async () => {
    // A request the archive re-stamps (so it holds request rows while the create waits).
    await client.sql`
      INSERT INTO campus_drive_requests (payer_id, created_by, branch_ids, preferred_from,
             preferred_to, openings, contact_name_enc, contact_phone_enc, idempotency_key)
      VALUES (${ARCHIVED_CO}::uuid, ${ARCHIVED_CO}::uuid, '[]'::jsonb, ${PREFERRED_FROM}::date,
              ${PREFERRED_TO}::date, 6, ${pii.encrypt(CONTACT_NAME)}, ${pii.encrypt(CONTACT_PHONE)},
              't2746d-key-0082')`;
    // The archive parks after its writes and its re-stamps, just before its audit row.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let parked!: () => void;
    const holding = new Promise<void>((r) => (parked = r));
    let pid = 0;
    const companies = new AdminCompaniesRepository(raceClient.db);
    const writeAudit = companies.writeAudit.bind(companies);
    companies.writeAudit = async (tx, audit) => {
      pid = await backendPid(tx);
      parked();
      await gate;
      return writeAudit(tx, audit);
    };
    const archive = new AdminCompaniesService(
      companies,
      new AdminActionsRepository(raceClient.db),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { revokeAllForPayer: async () => undefined } as never,
      {} as never,
      events,
    );
    const archiving = archive.archiveCompany(
      { id: STAFF, role: "ops_admin", sid: "s" } as never,
      ARCHIVED_CO,
      { reason_code: "inactive", reason_text: "Company confirmed it has stopped hiring" },
      CTX,
    );
    let creating: Promise<unknown> | undefined;
    try {
      await holding;
      creating = company().create(ARCHIVED_CO, body({ openings: 83 }), "t2746d-key-0083", CTX);
      await waitForLockWaiter(pid, "%payers%");
      release();
      const [archived, created] = await Promise.allSettled([archiving, creating]);
      for (const r of [archived, created]) {
        if (r.status === "rejected") expect(sqlStateOf(r.reason)).not.toBe("40P01");
      }
      expect(archived).toMatchObject({ status: "fulfilled", value: { changed: true } });
      expect(created.status).toBe("rejected");
      expect(
        ((created as PromiseRejectedResult).reason as ForbiddenException).getResponse(),
      ).toMatchObject({
        reason: "company_not_active",
      });
      expect((await stored({ payerId: ARCHIVED_CO })).map((r) => r.idempotency_key)).toEqual([
        "t2746d-key-0082",
      ]);
    } finally {
      release();
      await Promise.allSettled([archiving, creating ?? Promise.resolve()]);
    }
  }, 30_000);

  // ── DPDP erasure ────────────────────────────────────────────────────────────

  // ── The cap (#2768, risk R85; owner ruling 15 Nov 2026) ─────────────────────

  /** CAPPED with no request, so each cap test starts from zero open. */
  async function emptyCapped(): Promise<void> {
    await client.sql`DELETE FROM campus_drive_requests WHERE payer_id = ${CAPPED}::uuid`;
  }

  /** A repository whose insert parks inside its transaction (the create lock held) until released. */
  function parkedAfterInsert(db: DbClient["db"]) {
    const repo = new CampusDriveRequestsRepository(db);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inserted!: () => void;
    const holding = new Promise<void>((r) => (inserted = r));
    const parked = { pid: 0 };
    const insert = repo.insert.bind(repo);
    repo.insert = async (tx, row) => {
      const made = await insert(tx, row);
      parked.pid = await backendPid(tx);
      inserted();
      await gate;
      return made;
    };
    return { repo, release, holding, parked };
  }

  const LIMIT_ONE = { CAMPUS_DRIVE_MAX_OPEN_REQUESTS: "1" };
  const capRefusal = (err: unknown) => (err as ConflictException).getResponse();

  it("the cap in SQL: 3 open by default; a scheduled request holds its place, a cancel or a decline frees one", async () => {
    await emptyCapped();
    const svc = companyOver(new CampusDriveRequestsRepository(client.db), client.db, ON, [], {});
    const made: { id: string }[] = [];
    for (let i = 1; i <= 3; i += 1) {
      made.push(await svc.create(CAPPED, body({ openings: 60 + i }), `t2746d-cap-000${i}`, CTX));
    }
    await campus().decide(made[0]!.id, decision(), CALL);

    const full = await caught(() =>
      svc.create(CAPPED, body({ openings: 64 }), "t2746d-cap-0004", CTX),
    );
    expect(full).toBeInstanceOf(ConflictException);
    expect(capRefusal(full)).toMatchObject({
      reason: "drive_request_limit_reached",
      limit: 3,
      open: 3,
    });
    expect(await stored({ payerId: CAPPED })).toHaveLength(3);

    // The company cancels one, the placement team declines another: two places.
    await svc.cancel(CAPPED, made[1]!.id, CTX);
    await campus().decide(
      made[2]!.id,
      CampusDriveDecisionBodySchema.parse({
        decision: "declined",
        decided_by_ref: STAFF,
        decided_at: new Date(Date.now() - 60_000).toISOString(),
      }),
      CALL,
    );
    await svc.create(CAPPED, body({ openings: 65 }), "t2746d-cap-0005", CTX);
    await svc.create(CAPPED, body({ openings: 66 }), "t2746d-cap-0006", CTX);
    const again = await caught(() =>
      svc.create(CAPPED, body({ openings: 67 }), "t2746d-cap-0007", CTX),
    );
    expect(capRefusal(again)).toMatchObject({ reason: "drive_request_limit_reached", open: 3 });
    const statuses = (await stored({ payerId: CAPPED })).map((r) => r.status).sort();
    expect(statuses).toEqual(["cancelled", "declined", "requested", "requested", "scheduled"]);
  }, 30_000);

  it("two creates at the cap's edge on two connections: B waits on A's create lock, then counts A's row and is refused", async () => {
    await emptyCapped();
    const a = parkedAfterInsert(client.db);
    const creatingA = companyOver(a.repo, client.db, ON, [], LIMIT_ONE).create(
      CAPPED,
      body({ openings: 71 }),
      "t2746d-cap-0011",
      CTX,
    );
    let creatingB: Promise<unknown> | undefined;
    try {
      await a.holding;
      creatingB = companyOver(
        new CampusDriveRequestsRepository(raceClient.db),
        raceClient.db,
        ON,
        [],
        LIMIT_ONE,
      ).create(CAPPED, body({ openings: 72 }), "t2746d-cap-0012", CTX);
      // B is blocked by A's backend on the create lock. Without it, B would count 0 (A's row is
      // not committed yet) and insert a second open request.
      await waitForLockWaiter(a.parked.pid, "%pg_advisory_xact_lock%");
      a.release();
      const [ra, rb] = await Promise.allSettled([creatingA, creatingB]);
      expect(ra.status).toBe("fulfilled");
      expect(rb.status).toBe("rejected");
      expect(capRefusal((rb as PromiseRejectedResult).reason)).toMatchObject({
        reason: "drive_request_limit_reached",
        limit: 1,
        open: 1,
      });
      expect(await stored({ payerId: CAPPED })).toHaveLength(1);
    } finally {
      a.release();
      await Promise.allSettled([creatingA, creatingB ?? Promise.resolve()]);
    }
  }, 30_000);

  it("the same key at the cap on two connections: B waits on A's create lock, then answers A's request, never the cap's 409", async () => {
    await emptyCapped();
    const before = (await eventsNamed("campus_drive.requested")).length;
    const a = parkedAfterInsert(client.db);
    const creatingA = companyOver(a.repo, client.db, ON, [], LIMIT_ONE).create(
      CAPPED,
      body({ openings: 73 }),
      "t2746d-cap-0013",
      CTX,
    );
    let creatingB: Promise<{ id: string }> | undefined;
    try {
      await a.holding;
      const repoB = new CampusDriveRequestsRepository(raceClient.db);
      let insertedB = false;
      const insertB = repoB.insert.bind(repoB);
      repoB.insert = async (...args) => {
        insertedB = true;
        return insertB(...args);
      };
      creatingB = companyOver(repoB, raceClient.db, ON, [], LIMIT_ONE).create(
        CAPPED,
        body({ openings: 73 }),
        "t2746d-cap-0013",
        CTX,
      );
      await waitForLockWaiter(a.parked.pid, "%pg_advisory_xact_lock%");
      a.release();
      const [ra, rb] = await Promise.allSettled([creatingA, creatingB]);
      expect(ra.status).toBe("fulfilled");
      expect(rb.status).toBe("fulfilled");
      const idA = (ra as PromiseFulfilledResult<{ id: string }>).value.id;
      expect((rb as PromiseFulfilledResult<{ id: string }>).value.id).toBe(idA);
      // B found A's row on its own transaction after the lock: it never reached its insert.
      expect(insertedB).toBe(false);
      expect(await stored({ payerId: CAPPED })).toHaveLength(1);
      expect(await eventsNamed("campus_drive.requested")).toHaveLength(before + 1);
    } finally {
      a.release();
      await Promise.allSettled([creatingA, creatingB ?? Promise.resolve()]);
    }
  }, 30_000);

  it("the create lock is the company's own: another company's create does not wait on it", async () => {
    await emptyCapped();
    const a = parkedAfterInsert(client.db);
    const creatingA = companyOver(a.repo, client.db, ON, [], LIMIT_ONE).create(
      CAPPED,
      body({ openings: 74 }),
      "t2746d-cap-0014",
      CTX,
    );
    try {
      await a.holding;
      // OTHER's create runs to its commit while CAPPED's transaction is still parked.
      await expect(
        companyOver(new CampusDriveRequestsRepository(raceClient.db), raceClient.db).create(
          OTHER,
          body({ openings: 74 }),
          "t2746d-cap-0014",
          CTX,
        ),
      ).resolves.toMatchObject({ status: "requested" });
    } finally {
      a.release();
      await creatingA.catch(() => undefined);
    }
    await client.sql`DELETE FROM campus_drive_requests WHERE idempotency_key = 't2746d-cap-0014'`;
  }, 30_000);

  it("cdr_contact_chk refuses a half-erasure: the contact is both ciphertexts or neither, dated", async () => {
    const made = await company().create(COMPANY, body({ openings: 31 }), "t2746d-key-0031", CTX);
    const err = await caught(
      () =>
        client.sql`UPDATE campus_drive_requests SET contact_name_enc = NULL WHERE id = ${made.id}::uuid`,
    );
    expect(sqlStateOf(err)).toBe("23514");
    const undated = await caught(
      () => client.sql`
        UPDATE campus_drive_requests SET contact_name_enc = NULL, contact_phone_enc = NULL
         WHERE id = ${made.id}::uuid`,
    );
    expect(sqlStateOf(undated)).toBe("23514");
  }, 30_000);

  it("#2991: an admin erases one request's contact; Campus's next feed read carries contact: null, the audit row and both events exist without the contact, a repeat writes nothing, an unknown id is 404", async () => {
    const reason = "The person named on this request asked us by letter to erase their details";
    const erase = new AdminCampusDriveContactService(
      new AdminCampusDriveContactRepository(client.db),
      new CampusDriveContactErasureRepository(client.db),
      pii,
      events,
    );
    const admin = { id: ERASING_ADMIN, role: "ops_admin" as const, sid: "s" };
    const made = await company().create(COMPANY, body({ openings: 29 }), "t2746d-key-2991", CTX);
    const before = (await feedOf()).drive_requests.find((r) => r.id === made.id)!;
    expect(before.contact).toMatchObject({ name: CONTACT_NAME, phone: CONTACT_PHONE });

    await expect(erase.eraseContact(admin, made.id, { reason_text: reason }, CTX)).resolves.toEqual(
      { campus_drive_request_id: made.id, changed: true },
    );

    // Campus's next pull, from where it left off, carries the request again with no contact.
    const after = (await feedOf({ changed_since: before.changed_at })).drive_requests.find(
      (r) => r.id === made.id,
    );
    expect(after).toMatchObject({ id: made.id, status: "requested", contact: null });
    const [row] = await stored({ id: made.id });
    expect(row).toMatchObject({ contact_name_enc: null, contact_phone_enc: null });
    expect(row!.contact_erased_at).not.toBeNull();

    // The audit row: the admin, the request, the company and the reason; never the contact.
    const audits = await client.sql<
      { actor_type: string; actor_id: string; entity_type: string; metadata: unknown }[]
    >`
      SELECT actor_type, actor_id, entity_type, metadata FROM audit_logs
       WHERE action = 'campus_drive_contact_erased' AND entity_id = ${made.id}::uuid`;
    expect(audits).toEqual([
      {
        actor_type: "admin",
        actor_id: ERASING_ADMIN,
        entity_type: "campus_drive_request",
        metadata: { reason_text: reason, payer_id: COMPANY },
      },
    ]);
    const erasedEvents = (await eventsNamed("campus_drive.contact_erased")).filter(
      (p) => p.campus_drive_request_id === made.id,
    );
    expect(erasedEvents).toEqual([{ campus_drive_request_id: made.id, payer_id: COMPANY }]);
    const actions = (await eventsNamed("admin.action_performed")).filter(
      (p) => p.target_id === made.id,
    );
    expect(actions).toEqual([
      {
        admin_id: ERASING_ADMIN,
        action_code: "campus_drive_contact_erased",
        target_type: "campus_drive_request",
        target_id: made.id,
      },
    ]);
    const written = JSON.stringify([audits, erasedEvents, actions]);
    expect(written).not.toContain(CONTACT_NAME);
    expect(written).not.toContain("9000027460");

    // A repeat changes nothing: no second audit row or event, the row not re-stamped.
    await expect(erase.eraseContact(admin, made.id, { reason_text: reason }, CTX)).resolves.toEqual(
      { campus_drive_request_id: made.id, changed: false },
    );
    const [again] = await stored({ id: made.id });
    expect(again!.updated_at).toBe(row!.updated_at);
    const [count] = await client.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_logs
       WHERE action = 'campus_drive_contact_erased' AND entity_id = ${made.id}::uuid`;
    expect(count?.n).toBe(1);
    expect(
      (await eventsNamed("campus_drive.contact_erased")).filter(
        (p) => p.campus_drive_request_id === made.id,
      ),
    ).toHaveLength(1);

    await expect(
      erase.eraseContact(admin, uuid(0x2991a00ff), { reason_text: reason }, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
  }, 30_000);

  it("a QA delete that FAILS after the cascade rolls everything back: no request, contact or erasure moves", async () => {
    // ROLLED_BACK's own request (cascaded, and erased by the trigger, if the delete committed)…
    const own = await company().create(ROLLED_BACK, body({ openings: 38 }), "t2746d-key-0038", CTX);
    // …and a request OTHER owns that ROLLED_BACK's login typed (its contact erased if it committed).
    const [typed] = await client.sql<{ id: string }[]>`
      INSERT INTO campus_drive_requests (payer_id, created_by, branch_ids, preferred_from,
             preferred_to, openings, contact_name_enc, contact_phone_enc, idempotency_key)
      VALUES (${OTHER}::uuid, ${ROLLED_BACK}::uuid, '[]'::jsonb, ${PREFERRED_FROM}::date,
              ${PREFERRED_TO}::date, 2, ${pii.encrypt(CONTACT_NAME)}, ${pii.encrypt(CONTACT_PHONE)},
              't2746d-key-0039')
      RETURNING id`;
    // The last step fails AFTER the row delete, its cascade and the contact erasure ran.
    class FailingErasure extends CampusDriveContactErasureRepository {
      override async eraseEnteredBy(payerId: string, executor?: Database): Promise<number> {
        await super.eraseEnteredBy(payerId, executor);
        throw new Error("t2746d: the last step of the deletion failed");
      }
    }
    const deletion = new PayerAccountDeletionService(
      client.db,
      new PayersRepository(client.db, pii),
      { revokeAllForPayer: async () => 0 } as never,
      events,
      new FailingErasure(client.db),
    );
    await expect(deletion.execute(ROLLED_BACK, CTX)).rejects.toThrow("last step");

    // Nothing committed: the company, its record, its request (contact and all), the typed
    // contact, and NO erasure for the request the cascade had deleted.
    const [left] = await client.sql<{ payers: number; profiles: number; erasures: number }[]>`
      SELECT (SELECT count(*)::int FROM payers WHERE id = ${ROLLED_BACK}::uuid) AS payers,
             (SELECT count(*)::int FROM employer_profiles WHERE payer_id = ${ROLLED_BACK}::uuid)
               AS profiles,
             (SELECT count(*)::int FROM campus_drive_request_erasures
               WHERE request_id = ${own.id}::uuid) AS erasures`;
    expect(left).toEqual({ payers: 1, profiles: 1, erasures: 0 });
    const [ownAfter] = await stored({ id: own.id });
    expect(ownAfter!.contact_name_enc).toMatch(/^v1\./);
    const [typedAfter] = await stored({ id: typed!.id });
    expect(typedAfter!.contact_erased_at).toBeNull();
    expect(typedAfter!.contact_phone_enc).toMatch(/^v1\./);
    const feed = await feedOf();
    expect(feed.drive_requests.map((r) => r.id)).toContain(own.id);
    expect(feed.erased.map((e) => e.id)).not.toContain(own.id);
  }, 30_000);

  it("#2811: a VERIFIED company is deleted in one transaction, and Campus's next feed read carries an erasure for each of its requests and no item for them", async () => {
    const made = [
      await company().create(DOOMED, body({ openings: 81 }), "t2746d-key-0081", CTX),
      await company().create(DOOMED, body({ openings: 82 }), "t2746d-key-0082", CTX),
      await company().create(DOOMED, body({ openings: 83 }), "t2746d-key-0083", CTX),
    ];
    const ids = made.map((r) => r.id).sort();
    // Campus has read the three, contact included.
    const before = await feedOf();
    for (const id of ids) {
      expect(before.drive_requests.find((r) => r.id === id)?.contact).toEqual({
        name: CONTACT_NAME,
        phone: CONTACT_PHONE,
      });
    }
    const since = before.drive_requests
      .filter((r) => ids.includes(r.id))
      .map((r) => r.changed_at)
      .sort()
      .at(-1)!;

    const deletion = new PayerAccountDeletionService(
      client.db,
      new PayersRepository(client.db, pii),
      { revokeAllForPayer: async () => 0 } as never,
      events,
      new CampusDriveContactErasureRepository(client.db),
    );
    // Before #2811 this was 23503 (`employer_profiles_payer_id_fkey`, NO ACTION).
    await expect(deletion.execute(DOOMED, CTX)).resolves.toEqual({
      deleted: true,
      sessionsRevoked: 0,
      soloOrgDeleted: true,
    });

    // The company and every side table are gone (the four foreign keys now cascade), and so are
    // its requests.
    const [left] = await client.sql<Record<string, number>[]>`
      SELECT (SELECT count(*)::int FROM payers WHERE id = ${DOOMED}::uuid) AS payers,
             (SELECT count(*)::int FROM employer_profiles WHERE payer_id = ${DOOMED}::uuid) AS employer,
             (SELECT count(*)::int FROM agency_profiles WHERE payer_id = ${DOOMED}::uuid) AS agency,
             (SELECT count(*)::int FROM payer_capabilities WHERE payer_id = ${DOOMED}::uuid) AS caps,
             (SELECT count(*)::int FROM payer_member_invites WHERE payer_id = ${DOOMED}::uuid) AS invites,
             (SELECT count(*)::int FROM payer_orgs WHERE id = ${DOOMED_ORG}::uuid) AS orgs,
             (SELECT count(*)::int FROM campus_drive_requests WHERE payer_id = ${DOOMED}::uuid) AS requests`;
    expect(left).toEqual({
      payers: 0,
      employer: 0,
      agency: 0,
      caps: 0,
      invites: 0,
      orgs: 0,
      requests: 0,
    });

    // One erasure per request, all written by ONE transaction (the deletion's: one xmin), and
    // faceless: the table holds an id and a time, nothing else.
    const tombstones = await client.sql<{ request_id: string; tx: string }[]>`
      SELECT request_id, xmin::text AS tx FROM campus_drive_request_erasures
       WHERE request_id = ANY(${ids}::uuid[]) ORDER BY request_id`;
    expect(tombstones.map((t) => t.request_id)).toEqual(ids);
    expect(new Set(tombstones.map((t) => t.tx)).size).toBe(1);
    const columns = await client.sql<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'campus_drive_request_erasures'
       ORDER BY column_name`;
    expect(columns.map((c) => c.column_name)).toEqual(["erased_at", "request_id"]);

    // Campus's next read (its incremental one, and a full one): an erasure for each, no item.
    for (const page of [await feedOf({ changed_since: since }), await feedOf()]) {
      expect(page.drive_requests.map((r) => r.id).filter((id) => ids.includes(id))).toEqual([]);
      const erased = page.erased.filter((e) => ids.includes(e.id));
      expect(erased.map((e) => e.id).sort()).toEqual(ids);
      for (const e of erased) {
        expect(Object.keys(e).sort()).toEqual(["erased_at", "id"]);
        expect(Date.parse(e.erased_at)).toBeGreaterThanOrEqual(Date.parse(since));
      }
    }
    // The page parses as Campus's contract says, and the contact is nowhere in it.
    const page = await feedOf({ changed_since: since });
    expect(CampusDriveRequestPageSchema.safeParse(page).success).toBe(true);
    expect(JSON.stringify(page.erased)).not.toContain("9000027460");
  }, 30_000);

  it("#2811: changed_since applies to erasures (at or after), and the status filter does not hide them", async () => {
    const made = await company().create(PAGED, body({ openings: 91 }), "t2746d-key-0091", CTX);
    // A raw delete: the trigger covers every delete path, not only the account deletion.
    await client.sql`DELETE FROM campus_drive_requests WHERE id = ${made.id}::uuid`;
    const [row] = await client.sql<{ at: string }[]>`
      SELECT to_char(erased_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
        FROM campus_drive_request_erasures WHERE request_id = ${made.id}::uuid`;
    const at = row!.at;

    const atIt = await feedOf({ changed_since: at });
    expect(atIt.erased).toContainEqual({ id: made.id, erased_at: at });
    const justAfter = new Date(Date.parse(at) + 1).toISOString();
    expect((await feedOf({ changed_since: justAfter })).erased.map((e) => e.id)).not.toContain(
      made.id,
    );
    for (const status of ["requested", "declined", "cancelled"]) {
      const filtered = await feedOf({ status, changed_since: at });
      expect(filtered.erased.map((e) => e.id)).toContain(made.id);
    }
  }, 30_000);

  it("#2811: erasures written while Campus pages are merged into one order under one cursor: nothing skipped, nothing repeated", async () => {
    const [clock] = await client.sql<{ start: string }[]>`
      SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS start`;
    const start = clock!.start;
    const ids: string[] = [];
    for (let n = 0; n < 6; n++) {
      const made = await company().create(
        PAGED,
        body({ openings: 92 + n }),
        `t2746d-key-009${2 + n}`,
        CTX,
      );
      ids.push(made.id);
    }
    // Deleted before the read starts: an erasure, never an item.
    await client.sql`DELETE FROM campus_drive_requests WHERE id = ${ids[1]!}::uuid`;

    type Served = { kind: "item" | "erased"; id: string; key: string };
    const pages: Served[][] = [];
    let cursor: string | null | undefined;
    do {
      const page = await campus().list(
        CampusDriveRequestsQuerySchema.parse({
          limit: "2",
          changed_since: start,
          ...(cursor ? { cursor } : {}),
        }),
      );
      pages.push([
        ...page.drive_requests.map((r) => ({
          kind: "item" as const,
          id: r.id,
          key: `${r.changed_at}|${r.id}`,
        })),
        ...page.erased.map((e) => ({
          kind: "erased" as const,
          id: e.id,
          key: `${e.erased_at}|${e.id}`,
        })),
      ]);
      expect(pages.at(-1)!.length).toBeLessThanOrEqual(2);
      if (pages.length === 1) {
        // MID-PAGE: one request Campus has just been served, and one it has not reached yet.
        const shown = page.drive_requests.find((r) => ids.includes(r.id))!.id;
        await client.sql`DELETE FROM campus_drive_requests WHERE id = ${shown}::uuid`;
        await client.sql`DELETE FROM campus_drive_requests WHERE id = ${ids[4]!}::uuid`;
      }
      cursor = page.next_cursor;
    } while (cursor && pages.length < 50);
    expect(cursor).toBeFalsy();

    // ONE order, (time, id), across both kinds and every page boundary: each page's entries,
    // sorted, then the pages in turn, are the whole stream sorted.
    const served = pages.flat();
    expect(pages.flatMap((p) => p.map((e) => e.key).sort())).toEqual(
      served.map((e) => e.key).sort(),
    );

    const mine = served.filter((e) => ids.includes(e.id));
    const items = mine.filter((e) => e.kind === "item").map((e) => e.id);
    const erased = mine.filter((e) => e.kind === "erased").map((e) => e.id);
    // Nothing repeated.
    expect(new Set(items).size).toBe(items.length);
    expect(new Set(erased).size).toBe(erased.length);
    // The one deleted before the read and the one deleted ahead of the cursor: erasures only.
    expect(items).not.toContain(ids[1]);
    expect(items).not.toContain(ids[4]);
    // The one Campus had been served, deleted behind the cursor: its erasure is stamped after the
    // cursor, so the same run serves it later in the stream.
    const shown = pages[0]!.find((e) => e.kind === "item" && ids.includes(e.id))!.id;
    expect([...erased].sort()).toEqual([ids[1]!, ids[4]!, shown].sort());
    // Every request is accounted for: an item, an erasure, or (the one served first) both.
    for (const id of ids) expect(items.includes(id) || erased.includes(id)).toBe(true);
  }, 60_000);

  it("deleting a login erases the contacts it entered on requests that outlive it; Campus then lists contact: null", async () => {
    // A request COMPANY owns but LEAVER typed (as a team member under org tenancy `on`).
    const [row] = await client.sql<{ id: string; updated_at: string }[]>`
      INSERT INTO campus_drive_requests (payer_id, created_by, branch_ids, preferred_from,
             preferred_to, openings, contact_name_enc, contact_phone_enc, idempotency_key)
      VALUES (${COMPANY}::uuid, ${LEAVER}::uuid, '[]'::jsonb, ${PREFERRED_FROM}::date,
              ${PREFERRED_TO}::date, 3, ${pii.encrypt(CONTACT_NAME)}, ${pii.encrypt(CONTACT_PHONE)},
              't2746d-key-0041')
      RETURNING id, updated_at::text AS updated_at`;
    const deletion = new PayerAccountDeletionService(
      client.db,
      new PayersRepository(client.db, pii),
      { revokeAllForPayer: async () => 0 } as never,
      events,
      new CampusDriveContactErasureRepository(client.db),
    );
    const out = await deletion.execute(LEAVER, CTX);
    expect(out.deleted).toBe(true);

    const [after] = await stored({ id: row!.id });
    expect(after).toMatchObject({
      payer_id: COMPANY,
      contact_name_enc: null,
      contact_phone_enc: null,
      status: "requested",
    });
    expect(after!.contact_erased_at).not.toBeNull();
    expect(Date.parse(after!.updated_at)).toBeGreaterThan(Date.parse(row!.updated_at));

    const item = (await feedOf()).drive_requests.find((r) => r.id === row!.id);
    expect(item?.contact).toBeNull();
    await expect(company().getOne(COMPANY, row!.id)).resolves.toMatchObject({ contact: null });
    // Erasing again changes nothing.
    expect(await new CampusDriveContactErasureRepository(client.db).eraseEnteredBy(LEAVER)).toBe(0);
  }, 30_000);

  it("a company's own requests go with its payers row (ON DELETE CASCADE), each leaving its erasure", async () => {
    const made = await company().create(OTHER, body({ openings: 51 }), "t2746d-key-0051", CTX);
    const all = (await stored({ payerId: OTHER })).map((r) => r.id);
    await client.sql`DELETE FROM job_postings WHERE payer_id = ${OTHER}::uuid`;
    // #2811: the company record no longer holds the row (employer_profiles now cascades).
    await client.sql`DELETE FROM payers WHERE id = ${OTHER}::uuid`;
    expect(await stored({ id: made.id })).toEqual([]);
    const tombstones = await client.sql<{ request_id: string }[]>`
      SELECT request_id FROM campus_drive_request_erasures WHERE request_id = ANY(${all}::uuid[])`;
    expect(tombstones.map((t) => t.request_id).sort()).toEqual([...all].sort());
  }, 30_000);
});

/** The backend pid of the connection running `tx`. */
async function backendPid(tx: Database): Promise<number> {
  const rows = (await tx.execute(sql`SELECT pg_backend_pid()::int AS pid`)) as unknown as {
    pid: number;
  }[];
  return Number(rows[0]!.pid);
}

async function seed(client: DbClient): Promise<void> {
  const { sql } = client;
  const payer = (id: string, role: "employer" | "agent", name: string, isTest = false) => sql`
    INSERT INTO payers (id, role, email_enc, email_hash, org_name_enc, status, is_test_account)
    VALUES (${id}::uuid, ${role}, ${`enc:t2746d-${id.slice(-4)}`}, ${`hash:t2746d-${id.slice(-4)}`},
            ${pii.encrypt(name)}, 'active', ${isTest})`;
  await payer(COMPANY, "employer", " Fixture Works t2746d ", true);
  await payer(OTHER, "employer", "Other Fixture Works t2746d");
  await payer(UNVERIFIED, "employer", "Unverified Works t2746d");
  await payer(AGENCY, "agent", "Fixture Agency t2746d");
  await payer(LEAVER, "employer", "Leaver Login t2746d");
  await payer(WITHDRAWN, "employer", "Withdrawn Works t2746d");
  await payer(TEAM_ROOT, "employer", "Team Works t2746d");
  await payer(ARCHIVED_CO, "employer", "Archived Works t2746d");
  await payer(TEAM_MEMBER, "employer", "Team Member Login t2746d");
  await payer(CAPPED, "employer", "Capped Works t2746d");
  await payer(DOOMED, "employer", "Doomed Works t2746d");
  await payer(ROLLED_BACK, "employer", "Rolled Back Works t2746d");
  await payer(PAGED, "employer", "Paged Works t2746d");
  await sql`
    INSERT INTO payer_orgs (id, root_payer_id, name_enc, status)
    VALUES (${TEAM_ORG}::uuid, ${TEAM_ROOT}::uuid, ${pii.encrypt("Team Works t2746d")}, 'active')`;
  await sql`
    INSERT INTO payer_members (org_id, member_payer_id, org_role, status)
    VALUES (${TEAM_ORG}::uuid, ${TEAM_ROOT}::uuid, 'owner', 'active'),
           (${TEAM_ORG}::uuid, ${TEAM_MEMBER}::uuid, 'recruiter', 'active')`;
  for (const id of [COMPANY, OTHER, WITHDRAWN, ARCHIVED_CO, CAPPED, DOOMED, ROLLED_BACK, PAGED]) {
    await sql`
      INSERT INTO employer_profiles (payer_id, verification_status, gst_number_enc)
      VALUES (${id}::uuid, 'verified', ${pii.encrypt("27ABCDE1234F1Z5")})`;
  }
  await sql`
    INSERT INTO employer_profiles (payer_id, verification_status) VALUES (${UNVERIFIED}::uuid, 'pending')`;
  // #2811: DOOMED holds a row in EVERY table whose foreign key to `payers` was NO ACTION (each now
  // cascades), and founded a solo org (`payer_orgs.root_payer_id` RESTRICT: the service removes it).
  await sql`INSERT INTO agency_profiles (payer_id) VALUES (${DOOMED}::uuid)`;
  await sql`INSERT INTO payer_capabilities (payer_id) VALUES (${DOOMED}::uuid)`;
  await sql`
    INSERT INTO payer_member_invites (payer_id, invited_email_hash, invited_email_enc, role,
           invite_token_hash, expires_at)
    VALUES (${DOOMED}::uuid, 'hash:t2746d-invite', 'enc:t2746d-invite', 'recruiter',
            'token:t2746d-invite', now() + interval '7 days')`;
  await sql`
    INSERT INTO payer_orgs (id, root_payer_id, name_enc, status)
    VALUES (${DOOMED_ORG}::uuid, ${DOOMED}::uuid, ${pii.encrypt("Doomed Works t2746d")}, 'active')`;
  await sql`
    INSERT INTO payer_members (org_id, member_payer_id, org_role, status)
    VALUES (${DOOMED_ORG}::uuid, ${DOOMED}::uuid, 'owner', 'active')`;
  await sql`
    INSERT INTO rvm_targeting_options (kind, ref, label, active, sort_order) VALUES
      ('branch', ${String(BRANCH_A)}, 'Fixture branch A t2746d', true, 1),
      ('branch', ${String(BRANCH_B)}, 'Fixture branch B t2746d', true, 2),
      ('branch', ${String(BRANCH_RETIRED)}, 'Fixture retired t2746d', false, 3)`;
  for (const [id, owner] of [
    [COMPANY_POSTING, COMPANY],
    [OTHER_POSTING, OTHER],
  ] as const) {
    await sql`
      INSERT INTO job_postings (id, created_by, payer_id, org_label, role_title, vacancy_band)
      VALUES (${id}::uuid, ${owner}::uuid, ${owner}::uuid, 'Fixture t2746d', 'CNC Operator t2746d', '2-5')`;
  }
}

/**
 * #2811: the erasures name no company, so the suite's own are found by request id (the fixture
 * companies' requests the cleanup deletes) and by time: every erasure written since the suite
 * started (`since`, the database's clock). This file is the only one that makes drive requests, and
 * the DB gates run one file at a time.
 */
async function cleanup(client: DbClient, since: string): Promise<void> {
  const { sql } = client;
  const gone = await sql<{ id: string }[]>`
    DELETE FROM campus_drive_requests WHERE payer_id = ANY(${COMPANIES}::uuid[]) RETURNING id`;
  await sql`
    DELETE FROM campus_drive_request_erasures
     WHERE request_id = ANY(${gone.map((r) => r.id)}::uuid[]) OR erased_at >= ${since}::timestamptz`;
  await sql`DELETE FROM job_postings WHERE payer_id = ANY(${COMPANIES}::uuid[])`;
  await sql`DELETE FROM employer_profiles WHERE payer_id = ANY(${COMPANIES}::uuid[])`;
  await sql`DELETE FROM agency_profiles WHERE payer_id = ANY(${COMPANIES}::uuid[])`;
  await sql`DELETE FROM payer_capabilities WHERE payer_id = ANY(${COMPANIES}::uuid[])`;
  await sql`DELETE FROM payer_member_invites WHERE payer_id = ANY(${COMPANIES}::uuid[])`;
  await sql`
    DELETE FROM audit_logs
     WHERE action IN ('campus_link.drive_request_decided', 'campus_drive_contact_erased')
       AND metadata->>'payer_id' = ANY(${COMPANIES})`;
  await sql`
    DELETE FROM rvm_targeting_options
     WHERE kind = 'branch' AND ref IN (${String(BRANCH_A)}, ${String(BRANCH_B)}, ${String(BRANCH_RETIRED)})`;
  await sql`DELETE FROM payer_members WHERE org_id = ANY(${[TEAM_ORG, DOOMED_ORG]}::uuid[])`;
  await sql`DELETE FROM payer_members WHERE member_payer_id = ANY(${COMPANIES}::uuid[])`;
  await sql`DELETE FROM payer_orgs WHERE root_payer_id = ANY(${COMPANIES}::uuid[])`;
  await sql`DELETE FROM payers WHERE id = ANY(${COMPANIES}::uuid[])`;
  await sql`DELETE FROM events WHERE correlation_id = ${CORRELATION}::uuid`;
}
