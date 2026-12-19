import { randomInt, randomUUID } from "node:crypto";
import { OnlineInterviewsRepository } from "../online-interviews/online-interviews.repository";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  applications,
  createDbClient,
  events,
  jobPostings,
  payers,
  workerCertificates,
  workerConsents,
  workerCredentials,
  workerInstituteLinks,
  workerSkills,
  workers,
  materializeJobReachWithin,
  CAMPUS_POSTING_CREATED_AUDIT_ACTION,
  type DbClient,
} from "@badabhai/db";
import type { RequestContext } from "../common/request-context";
import type { PayerOrgsRepository } from "../payers/payer-orgs.repository";
import type { TenantKey } from "../payers/payer-tenant-scope";
import { PayerTenantScopeService } from "../payers/payer-tenant-scope.service";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { CandidateSearchRepository } from "../candidates/candidate-search.repository";
import { MatchFeedRepository } from "../match/match-feed.repository";
import { PayerApplicantInboxRepository } from "../payer-portal/payer-applicant-inbox.repository";
import { ConsentRepository } from "../consent/consent.repository";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { WorkersRepository } from "../workers/workers.repository";
import { InstituteAiGate, InstituteAiRefusedError } from "./institute-ai-gate.service";
import { InstituteLinkRepository } from "./institute-link.repository";
import { InstituteLinkService } from "./institute-link.service";
import { InstituteOpenGate } from "./institute-open-gate.service";
import { WorkerSkillsRepository } from "../match/worker-skills.repository";
import { consentAcceptedFrom } from "../consent/consent-flag";
import { readCampusStudentBundle } from "../student-import/campus-student-bundle";
import {
  importCampusStudents,
  rollbackStudentImport,
} from "../student-import/import-campus-students";
import {
  PAID_CURRENT_RVM,
  syntheticStudent,
  TEST_PASSPHRASE,
  writeSyntheticBundle,
} from "../student-import/student-bundle.test-support";
import {
  CURRENT_CAMPUS_CANDIDATE_CONSENT_VERSION,
  CURRENT_STUDENT_MOVE_CONSENT_VERSION,
  StudentMoveConsentRepository,
} from "../student-move/student-move-consent";
import { AdminCampusHeldRolesService } from "../admin/campus-held-roles/admin-campus-held-roles.service";
import { LIVE_POSTING_TRADE_KINDS } from "@badabhai/taxonomy";
import { recordImportedConsent } from "../student-move/imported-consent";
import {
  markWorkerEditedWithin,
  WorkerFieldSourcesRepository,
} from "../student-move/worker-field-sources";
import {
  RvmStudentApiUnavailableError,
  type RvmStudentApiClient,
  type RvmStudentLookup,
  type RvmStudentRead,
} from "./rvm-student-api.client";

/**
 * #2752 part C — the tag rules' POSTGRES contract:
 *   - the open gate: not linked → the caller's own rule; linked → open only for a company he
 *     applied to, with his RVM consent fresh or re-read; an RVM refusal withdraws the link and
 *     never deletes, an outage ends nothing; both refuse the open; a refusal older than a newer
 *     confirmation stands down;
 *   - unlink (Campus's request): a link-created row he never used as an account (no consent,
 *     PIN or device) is deleted with his applications; anyone else keeps his row and loses only the
 *     copied facts; a repeat or an unknown reference does nothing; one ids-only
 *     `worker.institute_unlinked` per unlink;
 *   - company search leaves out an actively linked student even when he holds BadaBhai's own
 *     consent and a wanted skill, and lets him back once the link is withdrawn.
 */
const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

function assertLocalDatabase(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`institute-tag-rules.db refuses to write to a non-local host (${host})`);
  }
}

const CTX: RequestContext = { correlationId: randomUUID(), requestId: "institute-tag-rules-db" };
const RECHECK_SECONDS = 300;
const TAG = randomUUID().slice(0, 8);

const phone10 = () => `9${String(randomInt(0, 1_000_000_000)).padStart(9, "0")}`;

function student(overrides: Partial<RvmStudentRead> = {}): RvmStudentRead {
  return {
    name: "Test Student",
    phone: phone10(),
    course: "CNC Programming",
    branch: "Faridabad",
    status: "current_student",
    test_score: 72.5,
    ...overrides,
  };
}

interface Company {
  payerId: string;
  postingId: string;
  tenant: TenantKey;
}

describe.skipIf(!RUN)("#2752 tag rules — against Postgres", () => {
  let client!: DbClient;
  let pii!: PiiCryptoService;
  let workersRepo!: WorkersRepository;
  let links!: InstituteLinkService;
  let gate!: InstituteOpenGate;
  let search!: CandidateSearchRepository;
  /** What the fake Student API answers next, per reference; every read is counted. */
  const answers = new Map<string, RvmStudentLookup | Error>();
  const reads: string[] = [];
  const touchedWorkers = new Set<string>();
  const touchedPayers: string[] = [];
  /** A company that owns one open posting, and one that owns another. */
  let companyA!: Company;
  let companyB!: Company;
  /** The real resolver in mode `off` (no memberships), so a tenant key is never minted by hand. */
  const tenancy = new PayerTenantScopeService(
    { PAYER_ORG_TENANCY_MODE: "off" } as never,
    {
      listActiveMembershipsWithAnchor: async () => [],
      ensureSoloOrg: async () => null,
    } as unknown as PayerOrgsRepository,
  );

  async function company(label: string): Promise<Company> {
    const [payer] = await client.db
      .insert(payers)
      .values({
        role: "employer",
        emailEnc: `enc:2752c-${label}-${TAG}`,
        emailHash: `hash:2752c-${label}-${TAG}`,
        orgNameEnc: `enc:company-${label}-${TAG}`,
        status: "active",
      })
      .returning({ id: payers.id });
    touchedPayers.push(payer!.id);
    const [posting] = await client.db
      .insert(jobPostings)
      .values({
        createdBy: payer!.id,
        payerId: payer!.id,
        orgLabel: `Company ${label} ${TAG}`,
        roleTitle: "CNC Operator",
        vacancyBand: "2-5",
        status: "open",
      })
      .returning({ id: jobPostings.id });
    const { tenantKey } = await tenancy.resolve(payer!.id);
    return { payerId: payer!.id, postingId: posting!.id, tenant: tenantKey };
  }

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 4 });
    const eventsService = new EventsService(new EventsRepository(client.db), {
      NODE_ENV: "test",
    } as never);
    pii = new PiiCryptoService({
      PII_HASH_PEPPER: "institute-tag-rules-test-pepper",
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      PIN_PEPPER: "institute-tag-rules-test-pin",
    } as never);
    workersRepo = new WorkersRepository(client.db);
    const rvm = {
      readStudent: async (ref: string) => {
        reads.push(ref);
        const answer = answers.get(ref);
        if (answer === undefined) throw new Error(`no fake answer for ${ref}`);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    } as unknown as RvmStudentApiClient;
    const repo = new InstituteLinkRepository(client.db);
    links = new InstituteLinkService(repo, workersRepo, rvm, pii, eventsService, {
      RVM_CONSENT_RECHECK_SECONDS: RECHECK_SECONDS,
    } as never);
    gate = new InstituteOpenGate(repo, links);
    search = new CandidateSearchRepository(client.db);
    companyA = await company("a");
    companyB = await company("b");
  });

  afterAll(async () => {
    if (!client) return;
    try {
      await client.sql`DELETE FROM events WHERE correlation_id = ${CTX.correlationId}::uuid`;
      for (const id of touchedWorkers) {
        await client.sql`DELETE FROM audit_logs WHERE entity_id = ${id}::uuid`;
        await client.sql`DELETE FROM workers WHERE id = ${id}::uuid`;
      }
      for (const id of touchedPayers) {
        await client.sql`DELETE FROM unlocks WHERE payer_id = ${id}::uuid`;
        await client.sql`DELETE FROM job_postings WHERE payer_id = ${id}::uuid`;
        await client.sql`DELETE FROM payers WHERE id = ${id}::uuid`;
      }
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  /** Links a fresh consenting student; his link is confirmed now. */
  async function linkedStudent(s: RvmStudentRead = student()) {
    const ref = randomUUID();
    answers.set(ref, { kind: "available", student: s });
    const linked = await links.linkStudent(ref, CTX);
    touchedWorkers.add(linked.workerId);
    return { ref, workerId: linked.workerId, student: s };
  }

  /** A worker who signed up in the worker app himself, with the phone given. */
  async function ownWorker(p10: string) {
    const row = await workersRepo.create({
      phoneE164: pii.encrypt(`+91${p10}`),
      phoneHash: pii.hashPhone(`+91${p10}`),
      fullName: pii.encrypt("His Own Name"),
      status: "active",
    });
    touchedWorkers.add(row.id);
    return row;
  }

  const applyTo = (workerId: string, postingId: string) =>
    client.db.insert(applications).values({ jobPostingId: postingId, workerId, action: "applied" });

  /** Makes his last RVM confirmation older than the re-check window. */
  const ageConfirmation = (workerId: string) =>
    client.db
      .update(workerInstituteLinks)
      .set({ syncedAt: new Date(Date.now() - (RECHECK_SECONDS + 60) * 1000) })
      .where(eq(workerInstituteLinks.workerId, workerId));

  const linkOf = async (workerId: string) =>
    (
      await client.db
        .select()
        .from(workerInstituteLinks)
        .where(eq(workerInstituteLinks.workerId, workerId))
    )[0];
  const workerOf = async (workerId: string) =>
    (await client.db.select().from(workers).where(eq(workers.id, workerId)))[0];
  const unlinkedEvents = (workerId: string) =>
    client.db
      .select()
      .from(events)
      .where(
        and(eq(events.subjectId, workerId), eq(events.eventName, "worker.institute_unlinked")),
      );
  /** #2753 item 13 — the erasure record every path that deletes a workers row writes once. */
  const accountDeletedEvents = (workerId: string) =>
    client.db
      .select()
      .from(events)
      .where(and(eq(events.subjectId, workerId), eq(events.eventName, "worker.account_deleted")));

  describe("the open gate", () => {
    it("leaves a worker who is not linked to the caller's own rule", async () => {
      const own = await ownWorker(phone10());

      expect(await gate.decide(own.id, { tenant: companyA.tenant }, CTX)).toBe("not_linked");
    });

    it("is closed to a company he never applied to, without asking RVM", async () => {
      const { workerId, ref } = await linkedStudent();
      await applyTo(workerId, companyA.postingId);
      await ageConfirmation(workerId);

      expect(await gate.decide(workerId, { tenant: companyB.tenant }, CTX)).toBe("closed");
      expect(reads.filter((r) => r === ref)).toHaveLength(1); // the link's own read only
    });

    it("opens for the company he applied to while his confirmation is fresh, without asking RVM", async () => {
      const { workerId, ref } = await linkedStudent();
      await applyTo(workerId, companyA.postingId);

      expect(await gate.decide(workerId, { tenant: companyA.tenant }, CTX)).toBe("open");
      expect(reads.filter((r) => r === ref)).toHaveLength(1);
    });

    it("on a reveal, opens only for the company that holds the unlock, read from the unlock row", async () => {
      const { workerId } = await linkedStudent();
      await applyTo(workerId, companyA.postingId);
      const [held, other] = await client.sql<{ id: string }[]>`
        INSERT INTO unlocks (payer_id, worker_id, status, granted_at, expires_at) VALUES
          (${companyA.payerId}::uuid, ${workerId}::uuid, 'granted', now(), now() + interval '14 days'),
          (${companyB.payerId}::uuid, ${workerId}::uuid, 'granted', now(), now() + interval '14 days')
        RETURNING id`;

      expect(await gate.decide(workerId, { unlockId: held!.id }, CTX)).toBe("open");
      expect(await gate.decide(workerId, { unlockId: other!.id }, CTX)).toBe("closed");
    });

    it("re-reads a stale confirmation and opens when RVM still answers for him", async () => {
      const { workerId, ref } = await linkedStudent();
      await applyTo(workerId, companyA.postingId);
      await ageConfirmation(workerId);
      answers.set(ref, { kind: "available", student: student({ course: "Refreshed" }) });

      expect(await gate.decide(workerId, { tenant: companyA.tenant }, CTX)).toBe("open");
      const link = await linkOf(workerId);
      expect(link?.course).toBe("Refreshed");
      expect(Date.now() - link!.syncedAt!.getTime()).toBeLessThan(60_000);
    });

    it("withdraws the link when RVM no longer answers for him, refuses the open, and deletes nothing", async () => {
      const { workerId, ref } = await linkedStudent();
      await applyTo(workerId, companyA.postingId);
      await ageConfirmation(workerId);
      answers.set(ref, { kind: "not_available" });

      expect(await gate.decide(workerId, { tenant: companyA.tenant }, CTX)).toBe("closed");
      // RVM says NOT_AVAILABLE for any reason, so this signal never deletes: the row and his
      // application stay; the link is withdrawn and the copied facts are gone.
      expect((await workerOf(workerId))?.status).toBe("pending");
      expect(await linkOf(workerId)).toMatchObject({ status: "withdrawn", course: null });
      const kept = await client.db
        .select()
        .from(applications)
        .where(eq(applications.workerId, workerId));
      expect(kept).toHaveLength(1);
      const ended = await unlinkedEvents(workerId);
      expect(ended.map((e) => e.payload)).toEqual([
        {
          worker_id: workerId,
          institute_code: "rvm",
          reason: "consent_not_confirmed",
          worker_deleted: false,
        },
      ]);
      // Withdrawn, he is no longer linked; with no BadaBhai consent his own rule refuses him too.
      expect(await gate.decide(workerId, { tenant: companyA.tenant }, CTX)).toBe("not_linked");
    });

    it("lets a refusal older than a newer confirmation stand down", async () => {
      const { workerId, ref } = await linkedStudent();
      const before = new Date(Date.now() - 60_000);

      await links.unlinkStudent(ref, "consent_not_confirmed", CTX, before);

      expect((await linkOf(workerId))?.status).toBe("active");
      expect(await unlinkedEvents(workerId)).toHaveLength(0);
    });

    it("ends nothing when RVM is down, and still refuses the open", async () => {
      const { workerId, ref } = await linkedStudent();
      await applyTo(workerId, companyA.postingId);
      await ageConfirmation(workerId);
      answers.set(ref, new RvmStudentApiUnavailableError("timeout"));

      expect(await gate.decide(workerId, { tenant: companyA.tenant }, CTX)).toBe("closed");
      expect((await linkOf(workerId))?.status).toBe("active");
      expect(await unlinkedEvents(workerId)).toHaveLength(0);
    });
  });

  describe("unlink", () => {
    it("deletes the row the link created when he never signed in, his applications with it", async () => {
      const { workerId, ref } = await linkedStudent();
      await applyTo(workerId, companyA.postingId);

      await links.unlinkStudent(ref, "campus_request", CTX);

      expect(await workerOf(workerId)).toBeUndefined();
      expect(await linkOf(workerId)).toBeUndefined();
      const left = await client.db
        .select()
        .from(applications)
        .where(eq(applications.workerId, workerId));
      expect(left).toHaveLength(0);
      const ended = await unlinkedEvents(workerId);
      expect(ended).toHaveLength(1);
      expect(ended[0]!.payload).toEqual({
        worker_id: workerId,
        institute_code: "rvm",
        reason: "campus_request",
        worker_deleted: true,
      });
      expect(JSON.stringify(ended[0])).not.toContain(ref);
      // #2753 item 13 — and exactly one erasure record, written with the delete.
      const erased = await accountDeletedEvents(workerId);
      expect(erased).toHaveLength(1);
      expect(erased[0]!.payload).toEqual({
        worker_id: workerId,
        sessions_revoked: 0,
        devices_revoked: 0,
        storage_objects_deleted: 0,
        storage_objects_failed: 0,
        had_pin: false,
      });
      expect(erased[0]!.actorType).toBe("system");
      expect(erased[0]!.idempotencyKey).toBe(`worker.account_deleted:${workerId}`);
      expect(JSON.stringify(erased[0])).not.toContain(ref);
    });

    // #2753 item 13 — the unlink is one transaction whatever ACCOUNT_DELETION_EVENT_IN_TX says, so
    // the switch changes nothing on this path: one record with it on, one with it off.
    it.each([false, true])(
      "writes exactly one worker.account_deleted with ACCOUNT_DELETION_EVENT_IN_TX=%s",
      async (eventInTx) => {
        const own = new InstituteLinkService(
          new InstituteLinkRepository(client.db),
          workersRepo,
          {
            readStudent: async (ref: string) => {
              const answer = answers.get(ref);
              if (answer === undefined || answer instanceof Error) throw new Error("no answer");
              return answer;
            },
          } as unknown as RvmStudentApiClient,
          pii,
          new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never),
          {
            RVM_CONSENT_RECHECK_SECONDS: RECHECK_SECONDS,
            ACCOUNT_DELETION_EVENT_IN_TX: eventInTx,
          } as never,
        );
        const { workerId, ref } = await linkedStudent();

        await own.unlinkStudent(ref, "campus_request", CTX);
        await own.unlinkStudent(ref, "campus_request", CTX);

        expect(await workerOf(workerId)).toBeUndefined();
        expect(await accountDeletedEvents(workerId)).toHaveLength(1);
      },
    );

    it("writes no worker.account_deleted when the row stays (only the link ends)", async () => {
      const s = student();
      const own = await ownWorker(s.phone);
      const { ref } = await linkedStudent(s);

      await links.unlinkStudent(ref, "campus_request", CTX);

      expect(await workerOf(own.id)).toBeDefined();
      expect(await accountDeletedEvents(own.id)).toHaveLength(0);
    });

    it("erases the Campus email kept for online interviews with the link, on both unlink reasons", async () => {
      for (const reason of ["campus_request", "consent_not_confirmed"] as const) {
        const s = student();
        const own = await ownWorker(s.phone);
        const { ref } = await linkedStudent(s);
        const email = `student-${ref}@fake.test`;
        await client.sql`
          INSERT INTO worker_institute_emails (worker_id, email_enc, email_hash, source)
          VALUES (${own.id}::uuid, ${pii.encrypt(email)}, ${pii.hmac(email)}, 'student_import')`;
        const emailRows = () =>
          client.sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM worker_institute_emails WHERE worker_id = ${own.id}::uuid`;

        expect((await emailRows())[0]!.n).toBe(1);
        await links.unlinkStudent(ref, reason, CTX);
        expect((await emailRows())[0]!.n).toBe(0);
        expect(await workerOf(own.id)).toBeDefined();
      }
    });

    it("keeps a worker with his own BadaBhai account and erases only what came from RVM", async () => {
      const s = student();
      const own = await ownWorker(s.phone);
      const { ref } = await linkedStudent(s);

      await links.unlinkStudent(ref, "campus_request", CTX);

      const worker = await workerOf(own.id);
      expect(worker?.status).toBe("active");
      expect(pii.decrypt(worker!.fullName!)).toBe("His Own Name");
      expect(await linkOf(own.id)).toMatchObject({
        studentRef: ref,
        status: "withdrawn",
        studentStatus: null,
        course: null,
        branch: null,
        testScore: null,
        consentVersion: null,
        consentAt: null,
      });
      expect((await linkOf(own.id))?.withdrawnAt).toBeInstanceOf(Date);
      expect((await unlinkedEvents(own.id)).map((e) => e.payload)).toEqual([
        {
          worker_id: own.id,
          institute_code: "rvm",
          reason: "campus_request",
          worker_deleted: false,
        },
      ]);
    });

    it("keeps a pending link-created row that holds a PIN (a PIN reset leaves it pending)", async () => {
      const { workerId, ref } = await linkedStudent();
      await client.db
        .insert(workerCredentials)
        .values({ workerId, pinHash: "scrypt-v1.test.test" });

      await links.unlinkStudent(ref, "campus_request", CTX);

      expect((await workerOf(workerId))?.status).toBe("pending");
      expect((await linkOf(workerId))?.status).toBe("withdrawn");
      expect((await unlinkedEvents(workerId))[0]!.payload).toMatchObject({ worker_deleted: false });
    });

    it("keeps a pending link-created row that has accepted BadaBhai's consent", async () => {
      const { workerId, ref } = await linkedStudent();
      await client.db.insert(workerConsents).values({
        workerId,
        consentVersion: "test-2752c",
        purposes: ["profiling"],
        acceptedAt: new Date(),
      });

      await links.unlinkStudent(ref, "campus_request", CTX);

      expect(await workerOf(workerId)).toBeDefined();
      expect((await linkOf(workerId))?.status).toBe("withdrawn");
    });

    it("keeps a link-created row once he has signed in to it himself", async () => {
      const { workerId, ref, student: s } = await linkedStudent();
      await workersRepo.activatePending(workerId, pii.hashPhone(`+91${s.phone}`));

      await links.unlinkStudent(ref, "campus_request", CTX);

      expect((await workerOf(workerId))?.status).toBe("active");
      expect((await linkOf(workerId))?.status).toBe("withdrawn");
    });

    it("is idempotent: a second unlink changes nothing and emits nothing", async () => {
      const s = student();
      const own = await ownWorker(s.phone);
      const { ref } = await linkedStudent(s);

      await links.unlinkStudent(ref, "campus_request", CTX);
      await links.unlinkStudent(ref, "campus_request", CTX);

      expect(await unlinkedEvents(own.id)).toHaveLength(1);
    });

    it("does nothing for a reference BadaBhai never linked", async () => {
      await expect(
        links.unlinkStudent(randomUUID(), "campus_request", CTX),
      ).resolves.toBeUndefined();
    });

    it("lets a withdrawn student link again when he consents again", async () => {
      const s = student();
      const own = await ownWorker(s.phone);
      const { ref } = await linkedStudent(s);
      await links.unlinkStudent(ref, "campus_request", CTX);

      answers.set(ref, { kind: "available", student: s });
      await links.linkStudent(ref, CTX);

      expect(await linkOf(own.id)).toMatchObject({ status: "active", course: "CNC Programming" });
    });
  });

  describe("the AI gate (item 13)", () => {
    const aiGate = () =>
      new InstituteAiGate(new InstituteLinkRepository(client.db), new ConsentRepository(client.db));

    it("lets a worker who was never linked through", async () => {
      const own = await ownWorker(phone10());
      await expect(aiGate().assertMayRunAi(own.id)).resolves.toBeUndefined();
    });

    it("refuses a linked student until he accepts BadaBhai's own consent", async () => {
      const { workerId } = await linkedStudent();
      await expect(aiGate().assertMayRunAi(workerId)).rejects.toBeInstanceOf(
        InstituteAiRefusedError,
      );

      await client.db.insert(workerConsents).values({
        workerId,
        consentVersion: "test-2752c",
        purposes: ["profiling"],
        acceptedAt: new Date(),
      });
      await expect(aiGate().assertMayRunAi(workerId)).resolves.toBeUndefined();
    });

    it("still refuses him once the link is withdrawn, with no BadaBhai consent", async () => {
      const { workerId, ref } = await linkedStudent();
      await links.unlinkStudent(ref, "consent_not_confirmed", CTX);

      expect((await linkOf(workerId))?.status).toBe("withdrawn");
      await expect(aiGate().assertMayRunAi(workerId)).rejects.toBeInstanceOf(
        InstituteAiRefusedError,
      );
    });
  });

  describe("company search", () => {
    it("leaves out an actively linked student with BadaBhai's own consent, and lets him back once unlinked", async () => {
      // The same taxonomy row the candidate-search suite seeds; a no-op where it exists.
      const SKILL = "mskill_cnc_turner";
      const MFG = "ind_industrial_manufacturing";
      await client.sql`
        INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
        VALUES (${SKILL}, 'CNC Turner', 'cnc-machining', 'rvm', 'active', 'match_skill', ${MFG})
        ON CONFLICT (skill_id) DO NOTHING`;
      const s = student();
      const own = await ownWorker(s.phone);
      await client.db.insert(workerConsents).values({
        workerId: own.id,
        consentVersion: "test-2752c",
        purposes: ["profiling", "employer_sharing"],
        acceptedAt: new Date(),
      });
      await client.db.insert(workerSkills).values({
        workerId: own.id,
        skillId: SKILL,
        industryId: MFG,
        monthsBucketed: 12,
        wants: true,
        source: "ops",
      });
      // Before the link he is in the pool, which proves the fixture is a searchable worker.
      expect(await search.findCardRow(own.id)).not.toBeNull();

      const { ref } = await linkedStudent(s);
      expect(await search.findCardRow(own.id)).toBeNull();

      await links.unlinkStudent(ref, "campus_request", CTX);
      expect(await search.findCardRow(own.id)).not.toBeNull();
    });

    it("#3204 R91: a student the import created without a ref is out of search and closed, switch off", async () => {
      const SKILL = "mskill_cnc_turner";
      const MFG = "ind_industrial_manufacturing";
      await client.sql`
        INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
        VALUES (${SKILL}, 'CNC Turner', 'cnc-machining', 'rvm', 'active', 'match_skill', ${MFG})
        ON CONFLICT (skill_id) DO NOTHING`;
      const s = student();
      const w = await ownWorker(s.phone);
      await client.db.insert(workerConsents).values({
        workerId: w.id,
        consentVersion: "campus_import:badabhai_v2",
        purposes: ["profiling", "employer_sharing"],
        acceptedAt: new Date(),
      });
      await client.db.insert(workerSkills).values({
        workerId: w.id,
        skillId: SKILL,
        industryId: MFG,
        monthsBucketed: 12,
        wants: true,
        source: "campus_form",
      });
      // A searchable worker before the origin: proof the fixture is in the pool.
      expect(await search.findCardRow(w.id)).not.toBeNull();

      // What the import writes for a student with no ref yet: the institute origin, no link row.
      await client.sql`
        INSERT INTO worker_origins (worker_id, kind, ref) VALUES (${w.id}::uuid, 'institute', 'rvm')`;
      expect(await search.findCardRow(w.id)).toBeNull();
      expect(await gate.decide(w.id, { tenant: companyA.tenant }, CTX)).toBe("closed");
      await applyTo(w.id, companyA.postingId);
      expect(await gate.decide(w.id, { tenant: companyA.tenant }, CTX)).toBe("open");
      // He withdraws (or Campus does): his application stays, the open does not (review of R91).
      await client.sql`UPDATE worker_consents SET revoked_at = now() WHERE worker_id = ${w.id}::uuid`;
      expect(await gate.decide(w.id, { tenant: companyA.tenant }, CTX)).toBe("closed");
      await client.db.insert(workerConsents).values({
        workerId: w.id,
        consentVersion: "campus_import:badabhai_v2",
        purposes: ["profiling", "employer_sharing"],
        acceptedAt: new Date(Date.now() + 1000),
      });
      expect(await gate.decide(w.id, { tenant: companyA.tenant }, CTX)).toBe("open");

      // Any link row ends the rule: here one that already ended (an unlinked student is ordinary).
      await client.db.insert(workerInstituteLinks).values({
        workerId: w.id,
        instituteCode: "rvm",
        studentRef: randomUUID(),
        status: "withdrawn",
        withdrawnAt: new Date(),
        syncedAt: new Date(),
      });
      expect(await search.findCardRow(w.id)).not.toBeNull();
    });
  });

  /**
   * #2772 — THE COMPANY LISTS. `rvm-student-lists.static.test.ts` makes every company route say how
   * it keeps an actively linked student out of the lists of people who did not apply. Each route it
   * classes `excludes_linked` or `applicants_only` is proven HERE, and that test fails if a route
   * key in either class is not named in this file:
   *   excludes_linked: POST /payer/candidates/search, GET /payer/candidates/filters
   *   applicants_only: GET /payer/reach/jobs/:P/applicants, GET /payer/reach/applicants,
   *                    PUT /payer/reach/jobs/:P/applicants/:P/stage,
   *                    GET /payer/reach/jobs/:P/applicants/:P/online-interview,
   *                    PUT /payer/reach/jobs/:P/applicants/:P/online-interview,
   *                    DELETE /payer/reach/jobs/:P/applicants/:P/online-interview (#3227)
   */
  describe("#2772 the company lists", () => {
    it("a linked student is out of search and the city filter, and listed only by the company whose job he applied to", async () => {
      const SKILL = "mskill_cnc_turner";
      const MFG = "ind_industrial_manufacturing";
      await client.sql`
        INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
        VALUES (${SKILL}, 'CNC Turner', 'cnc-machining', 'rvm', 'active', 'match_skill', ${MFG})
        ON CONFLICT (skill_id) DO NOTHING`;
      const feed = new MatchFeedRepository(client.db);
      const inbox = new PayerApplicantInboxRepository(client.db);
      // A city only this worker holds, so the facet answer is about him alone.
      const CITY = `Zz2772 ${TAG}`;

      const s = student();
      const own = await ownWorker(s.phone);
      await client.db.update(workers).set({ currentCity: CITY }).where(eq(workers.id, own.id));
      await client.db.insert(workerConsents).values({
        workerId: own.id,
        consentVersion: "test-2772",
        purposes: ["profiling", "employer_sharing"],
        acceptedAt: new Date(),
      });
      await client.db.insert(workerSkills).values({
        workerId: own.id,
        skillId: SKILL,
        industryId: MFG,
        monthsBucketed: 12,
        wants: true,
        source: "ops",
      });
      // Unlinked, he is in both pool reads: proof the fixture is a searchable worker.
      expect(await search.findCardRow(own.id)).not.toBeNull();
      expect(await search.listPoolCities()).toContain(CITY);

      await linkedStudent(s);
      // POST /payer/candidates/search and GET /payer/candidates/filters: out.
      expect(await search.findCardRow(own.id)).toBeNull();
      expect(await search.listPoolCities()).not.toContain(CITY);

      await applyTo(own.id, companyA.postingId);
      // Applying to company A's job does not put him back into anyone's search.
      expect(await search.findCardRow(own.id)).toBeNull();

      // GET /payer/reach/jobs/:P/applicants: on A's job, labelled; never on B's.
      const onA = await feed.listCandidates(companyA.postingId, 0, 100);
      expect(onA.find((r) => r.workerId === own.id)?.instituteCode).toBe("rvm");
      const onB = await feed.listCandidates(companyB.postingId, 0, 100);
      expect(onB.map((r) => r.workerId)).not.toContain(own.id);

      // GET /payer/reach/applicants (and the stage route, which acts on these rows): A's inbox
      // only. PUT /payer/reach/jobs/:P/applicants/:P/stage reads the same applied rows.
      const inboxA = await inbox.listPage(companyA.tenant, { limit: 100 });
      expect(inboxA.map((r) => r.workerId)).toContain(own.id);
      const inboxB = await inbox.listPage(companyB.tenant, { limit: 100 });
      expect(inboxB.map((r) => r.workerId)).not.toContain(own.id);

      // #3227 — GET / PUT / DELETE /payer/reach/jobs/:P/applicants/:P/online-interview resolve the
      // posting through the same ownership chokepoint and then his APPLIED row: A reaches him on
      // A's job; B cannot reach A's job at all, and finds no applied row of his on B's own job.
      const interviews = new OnlineInterviewsRepository(client.db);
      expect(await interviews.findOwnedPosting(companyA.postingId, companyA.tenant)).not.toBeNull();
      expect(await interviews.findApplicationId(companyA.postingId, own.id)).not.toBeNull();
      expect(await interviews.findOwnedPosting(companyA.postingId, companyB.tenant)).toBeNull();
      expect(await interviews.findApplicationId(companyB.postingId, own.id)).toBeNull();
    });
  });
});

/**
 * #2887 — moved students against real Postgres: a hidden one is reached by no posting (always, once the
 * table exists) and is out of company search (STUDENT_MOVE_ENABLED on); one an admin made visible is reached and searchable like
 * any worker; a worker who was never moved is untouched. Plus the field marker and the imported
 * consent row.
 */
describe.skipIf(!RUN)("#2887 moved students — reach, search, markers, consent", () => {
  let client: ReturnType<typeof createDbClient>;
  const SKILL = "mskill_cnc_turner";
  const MFG = "ind_industrial_manufacturing";
  const T = randomUUID().slice(0, 8);
  const COMPANY = randomUUID();
  const POSTING = randomUUID();
  const HIDDEN = randomUUID();
  const VISIBLE = randomUUID();
  const NEVER = randomUUID();
  const workersAll = [HIDDEN, VISIBLE, NEVER];
  let batchId: string;
  const on = { STUDENT_MOVE_ENABLED: true };

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL, { max: 4 });
    const { sql } = client;
    await sql`
      INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
      VALUES (${SKILL}, 'CNC Turner', 'cnc-machining', 'rvm', 'active', 'match_skill', ${MFG})
      ON CONFLICT (skill_id) DO NOTHING`;
    await sql`
      INSERT INTO payers (id, role, email_enc, email_hash, org_name_enc, status)
      VALUES (${COMPANY}::uuid, 'employer', ${`enc:2887-${T}`}, ${`hash:2887-${T}`},
              ${`enc:co-${T}`}, 'active')`;
    await sql`
      INSERT INTO job_postings
        (id, created_by, payer_id, org_label, role_title, vacancy_band, status, verification_status,
         match_skill_ids, reach_skill_ids)
      VALUES (${POSTING}::uuid, ${COMPANY}::uuid, ${COMPANY}::uuid, 'Move Co', 'CNC Turner', '1',
              'open', 'verified', ${JSON.stringify([SKILL])}::jsonb, ${JSON.stringify([SKILL])}::jsonb)`;
    const [batch] = await sql<{ id: string }[]>`
      INSERT INTO student_import_batches (source, label) VALUES ('campus', ${`test ${T}`})
      RETURNING id`;
    batchId = batch!.id;
    for (const id of workersAll) {
      await sql`
        INSERT INTO workers (id, phone_e164, phone_hash, status)
        VALUES (${id}::uuid, ${`enc:2887-${T}-${id}`}, ${`hash:2887-${T}-${id}`}, 'pending')`;
      await sql`
        INSERT INTO worker_skill (worker_id, skill_id, industry_id, months_bucketed, wants, source)
        VALUES (${id}::uuid, ${SKILL}, ${MFG}, 24, true, 'ops')`;
      await client.db.transaction((tx) =>
        recordImportedConsent(tx as never, id, {
          campusConsentVersion: "v3",
          campusConsentedAt: new Date("2026-08-01T10:00:00Z"),
        }),
      );
    }
    await sql`
      INSERT INTO student_visibility (worker_id, visible, batch_id)
      VALUES (${HIDDEN}::uuid, false, ${batchId}::uuid), (${VISIBLE}::uuid, true, ${batchId}::uuid)`;
  });

  afterAll(async () => {
    if (!client) return;
    try {
      const { sql } = client;
      await sql`DELETE FROM job_reach WHERE job_posting_id = ${POSTING}::uuid`;
      await sql`DELETE FROM job_postings WHERE id = ${POSTING}::uuid`;
      await sql`DELETE FROM workers WHERE phone_hash LIKE ${`hash:2887-${T}-%`}`;
      await sql`DELETE FROM student_import_batches WHERE id = ${batchId}::uuid`;
      await sql`DELETE FROM payers WHERE id = ${COMPANY}::uuid`;
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  const reached = async (): Promise<string[]> => {
    const rows = await client.sql<{ worker_id: string }[]>`
      SELECT worker_id FROM job_reach WHERE job_posting_id = ${POSTING}::uuid ORDER BY worker_id`;
    return rows.map((r) => r.worker_id).filter((w) => (workersAll as string[]).includes(w));
  };

  it("publish: the hidden student is not reached; the visible and never-moved are", async () => {
    await client.db.transaction((tx) =>
      materializeJobReachWithin(tx as never, POSTING, [SKILL], [SKILL]),
    );
    expect(await reached()).toEqual([VISIBLE, NEVER].sort());
  });

  it("an admin turns him visible: his reconcile reaches him; hidden again: his row goes", async () => {
    const repo = new WorkerSkillsRepository(client.db);
    await client.sql`UPDATE student_visibility SET visible = true WHERE worker_id = ${HIDDEN}::uuid`;
    await repo.reconcileReachForWorker(HIDDEN, [SKILL]);
    expect(await reached()).toContain(HIDDEN);
    await client.sql`UPDATE student_visibility SET visible = false WHERE worker_id = ${HIDDEN}::uuid`;
    await repo.reconcileReachForWorker(HIDDEN, [SKILL]);
    expect(await reached()).not.toContain(HIDDEN);
    // The posting side agrees: made visible, a re-materialization reaches him; hidden again, the
    // next one purges his row.
    await client.sql`UPDATE student_visibility SET visible = true WHERE worker_id = ${HIDDEN}::uuid`;
    await client.db.transaction((tx) =>
      materializeJobReachWithin(tx as never, POSTING, [SKILL], [SKILL]),
    );
    expect(await reached()).toContain(HIDDEN);
    await client.sql`UPDATE student_visibility SET visible = false WHERE worker_id = ${HIDDEN}::uuid`;
    await client.db.transaction((tx) =>
      materializeJobReachWithin(tx as never, POSTING, [SKILL], [SKILL]),
    );
    expect(await reached()).not.toContain(HIDDEN);
  });

  it("company search with the switch on: hidden out, visible in (his imported consent shares him)", async () => {
    const search = new CandidateSearchRepository(client.db, { ...on, SEARCH_EXIT_ENABLED: false });
    expect(await search.findCardRow(HIDDEN)).toBeNull();
    expect(await search.findCardRow(VISIBLE)).not.toBeNull();
    expect(await search.findCardRow(NEVER)).not.toBeNull();
    // Off: nothing about the move is read — the hidden student is an ordinary consenting worker.
    expect(await new CandidateSearchRepository(client.db).findCardRow(HIDDEN)).not.toBeNull();
  });

  it("the field marker: his own edit makes a field his; the import may still write the rest", async () => {
    await client.db.transaction((tx) => markWorkerEditedWithin(tx as never, VISIBLE, ["skills"]));
    const sources = new WorkerFieldSourcesRepository(client.db);
    await client.db.transaction((tx) =>
      sources.markImported(tx as never, VISIBLE, ["skills", "experience"], batchId),
    );
    expect([...(await sources.importableFields(VISIBLE, ["skills", "experience"]))]).toEqual([
      "experience",
    ]);
    const rows = await client.sql<{ field_key: string; source: string }[]>`
      SELECT field_key, source FROM worker_field_sources WHERE worker_id = ${VISIBLE}::uuid
      ORDER BY field_key`;
    expect(rows.map((r) => [r.field_key, r.source])).toEqual([
      ["experience", "campus_import"],
      ["skills", "worker"],
    ]);
  });

  it("the imported consent is his latest, active, and reads as not yet accepted at sign-in", async () => {
    const latest = await new ConsentRepository(client.db).findLatestByWorker(HIDDEN);
    expect(latest).toMatchObject({ consentVersion: "campus_import:v3", revokedAt: null });
    expect(latest!.purposes).toContain("employer_sharing");
    expect(consentAcceptedFrom(latest)).toBe(false);
  });
});

/**
 * #3125 — THE MOVE, CONSENT FIRST AND LINKED NOT SKIPPED, against real Postgres, from a synthetic
 * Campus bundle (format v1, encrypted as the doc says):
 *   - a student moves only after he signed in on his own phone and agreed (`student_move_consents`):
 *     no account → `awaiting_sign_up`, an account that has not agreed → `awaiting_consent`, and
 *     neither writes anything; the import creates no worker;
 *   - a student whose phone is already a BadaBhai worker is LINKED to that worker, never skipped;
 *     the worker's own data is never overwritten or hidden: a field he holds is marked `worker`
 *     and left alone, an empty one is filled and marked `campus_import`; no origin, institute link,
 *     visibility or `worker_consents` row is written;
 *   - only a student who qualifies moves (paid, from the Student API, or an alumnus, who counts as
 *     having completed the course); a current student's legacy row is held;
 *   - a re-run changes nothing; a student who agrees later is linked on the next run; one who
 *     withdraws is held and nothing more moves; a rollback of a link run removes nobody.
 */
describe.skipIf(!RUN)("#3125 the student move — consent first, linked not skipped", () => {
  let client: DbClient;
  let pii: PiiCryptoService;
  let consents: StudentMoveConsentRepository;
  const T = randomUUID().slice(0, 8);
  const SKILL_3D = "mskill_cad_designer_3d";
  const SKILL_2D = "mskill_designer";
  const MFG = "ind_industrial_manufacturing";
  const PHONE = {
    fresh: phone10(),
    own: phone10(),
    notYet: phone10(),
    noAccount: phone10(),
    legacy: phone10(),
    alumnus: phone10(),
  };
  const ID = {
    fresh: `cand-fresh-${T}`,
    own: `cand-own-${T}`,
    notYet: `cand-notyet-${T}`,
    noAccount: `cand-noacct-${T}`,
    legacy: `cand-legacy-${T}`,
    noPhone: `cand-nophone-${T}`,
    alumnus: `cand-alumnus-${T}`,
  };
  const W: Record<"fresh" | "own" | "notYet" | "legacy" | "alumnus", string> = {
    fresh: "",
    own: "",
    notYet: "",
    legacy: "",
    alumnus: "",
  };
  const batches: string[] = [];

  const paid = (id: string, phone: string | null, over: Record<string, unknown> = {}) =>
    syntheticStudent(id, phone, { rvm: PAID_CURRENT_RVM, ...over });
  const students = () => [
    paid(ID.fresh, PHONE.fresh),
    paid(ID.own, PHONE.own),
    paid(ID.notYet, PHONE.notYet),
    paid(ID.noAccount, PHONE.noAccount),
    syntheticStudent(ID.legacy, PHONE.legacy), // legacy-sourced: jobs access null
    paid(ID.noPhone, null),
    // An alumnus counts as completed the course (owner, 4 Dec 2026): a legacy row with no jobs
    // access still moves once he agreed.
    syntheticStudent(ID.alumnus, PHONE.alumnus, {
      rvm: { ...PAID_CURRENT_RVM, status: "alumnus", status_source: "legacy", jobs_access: null },
    }),
  ];
  const run = async (list: Record<string, unknown>[], label: string, apply = true) => {
    const bundle = await readCampusStudentBundle(
      await writeSyntheticBundle({ students: list }),
      TEST_PASSPHRASE,
    );
    const report = await importCampusStudents(client.db, pii, bundle, {
      apply,
      events: new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never),
      batchLabel: apply ? label : null,
      since: false,
    });
    if (report.batchId) batches.push(report.batchId);
    return report;
  };
  const outcome = (report: Awaited<ReturnType<typeof run>>, id: string) =>
    report.students.find((o) => o.sourceId === id)!;
  const markers = async (workerId: string) =>
    Object.fromEntries(
      (
        await client.sql<{ field_key: string; source: string }[]>`
          SELECT field_key, source FROM worker_field_sources WHERE worker_id = ${workerId}::uuid`
      ).map((r) => [r.field_key, r.source]),
    );
  const count = async (table: string, workerId: string): Promise<number> => {
    const rows = await client.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM ${client.sql(table)} WHERE worker_id = ${workerId}::uuid`;
    return Number(rows[0]!.n);
  };
  let first: Awaited<ReturnType<typeof run>>;

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 4 });
    pii = new PiiCryptoService({
      PII_HASH_PEPPER: `student-move-test-pepper-${T}`,
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
      PIN_PEPPER: "student-move-test-pin",
    } as never);
    consents = new StudentMoveConsentRepository(client.db);
    const { sql } = client;
    for (const [skill, label] of [
      [SKILL_3D, "3D CAD Designer"],
      [SKILL_2D, "2D CAD Draughtsman"],
      // #3204 B4: the changed record's CAM Programmer is written as a Campus-form row (ADR-0072).
      ["mskill_cam_programmer", "CAM Programmer"],
    ] as const) {
      await sql`
        INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
        VALUES (${skill}, ${label}, 'cnc-machining', 'rvm', 'active', 'match_skill', ${MFG})
        ON CONFLICT (skill_id) DO NOTHING`;
    }
    // Workers who signed up on BadaBhai themselves (OTP), each on a student's phone.
    for (const key of ["fresh", "own", "notYet", "legacy", "alumnus"] as const) {
      const e164 = `+91${PHONE[key]}`;
      const [w] = await sql<{ id: string }[]>`
        INSERT INTO workers (phone_e164, phone_hash, status, current_city)
        VALUES (${pii.encrypt(e164)}, ${pii.hashPhone(e164)}, 'active',
                ${key === "own" ? "Mumbai" : null})
        RETURNING id`;
      W[key] = w!.id;
    }
    // "fresh" accepted BadaBhai's own notice; the move must never touch that row.
    await client.db.insert(workerConsents).values({
      workerId: W.fresh,
      consentVersion: `badabhai_test_${T}`,
      purposes: ["profiling"],
      acceptedAt: new Date("2026-12-01T10:00:00Z"),
    });
    // "own" was a BadaBhai worker long before: his own city (above) and his own certificate.
    await client.db.insert(workerCertificates).values({
      workerId: W.own,
      name: "His own welding ticket",
      issuer: null,
      year: 2020,
      sortOrder: 0,
    });
    // Four agreed to the move in the app; "notYet" has not.
    for (const key of ["fresh", "own", "legacy", "alumnus"] as const) {
      await consents.record({
        workerId: W[key],
        textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
        ipHash: null,
        userAgent: "test",
      });
    }
    first = await run(students(), `test link ${T}`);
  }, 120_000);

  afterAll(async () => {
    if (!client) return;
    try {
      const { sql } = client;
      for (const id of Object.values(W))
        if (id) await sql`DELETE FROM workers WHERE id = ${id}::uuid`;
      await sql`DELETE FROM workers WHERE phone_hash = ${pii.hashPhone(`+91${PHONE.noAccount}`)}`;
      for (const b of batches) {
        await sql`DELETE FROM student_import_subjects WHERE first_batch_id = ${b}::uuid OR last_batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_batches WHERE id = ${b}::uuid`;
      }
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  it("a dry run decides the same and writes nothing", async () => {
    // Runs after the apply in beforeAll, so it checks the students that apply left untouched.
    const dry = await run(students(), "", false);
    expect(dry.mode).toBe("dry_run");
    expect(dry.batchId).toBeNull();
    expect(dry.consentRecords).toBe("present");
    expect(outcome(dry, ID.notYet)).toMatchObject({ action: "held", reason: "awaiting_consent" });
    expect(outcome(dry, ID.noAccount)).toMatchObject({
      action: "held",
      reason: "awaiting_sign_up",
    });
  }, 60_000);

  it("links every student who agreed, holds the rest, and never holds an existing worker as such", async () => {
    expect(first.totals).toMatchObject({ linked: 3, updated: 0, held: 4, failed: 0 });
    expect(first.heldByReason).toEqual({
      awaiting_consent: 1,
      awaiting_sign_up: 1,
      fee_status_unknown: 1,
      phone_missing: 1,
    });
    expect(JSON.stringify(first)).not.toContain("already_badabhai_worker");
    expect(outcome(first, ID.fresh)).toMatchObject({ action: "linked", workerId: W.fresh });
    expect(outcome(first, ID.own)).toMatchObject({ action: "linked", workerId: W.own });
    expect(outcome(first, ID.alumnus)).toMatchObject({ action: "linked", workerId: W.alumnus });
    expect(JSON.stringify(first)).not.toContain("course_completion_unknown");
    // The ledger: a link is `updated` + `linked`, no worker created.
    const rows = await client.sql<
      { action: string; reason: string | null; worker_created: boolean }[]
    >`
      SELECT action, reason, worker_created FROM student_import_rows
      WHERE batch_id = ${first.batchId!}::uuid AND source_id = ${ID.own}`;
    expect(rows).toEqual([{ action: "updated", reason: "linked", worker_created: false }]);
  });

  it("the import creates no worker: no account on his phone means nothing moved", async () => {
    const rows = await client.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM workers WHERE phone_hash = ${pii.hashPhone(`+91${PHONE.noAccount}`)}`;
    expect(Number(rows[0]!.n)).toBe(0);
  });

  it("NO MOVE WITHOUT CONSENT: a worker who has not agreed gets nothing at all", async () => {
    const w = W.notYet;
    expect(await count("worker_profiles", w)).toBe(0);
    expect(await count("worker_skill", w)).toBe(0);
    expect(await count("worker_certificate", w)).toBe(0);
    expect(await count("worker_employment", w)).toBe(0);
    expect(await count("worker_field_sources", w)).toBe(0);
    expect(await count("student_import_subjects", w)).toBe(0);
    // The ledger records the hold with no worker id: no link he has not made.
    const [row] = await client.sql<{ worker_id: string | null; reason: string }[]>`
      SELECT worker_id, reason FROM student_import_rows
      WHERE batch_id = ${first.batchId!}::uuid AND source_id = ${ID.notYet}`;
    expect(row).toEqual({ worker_id: null, reason: "awaiting_consent" });
    // A legacy row who agreed is still held: he is not shown to qualify.
    expect(await count("worker_profiles", W.legacy)).toBe(0);
  });

  it("a worker with no data of his own gets the Campus profile, marked campus_import", async () => {
    const w = W.fresh;
    const { sql } = client;
    const [row] = await sql<{ status: string; current_city: string | null }[]>`
      SELECT status, current_city FROM workers WHERE id = ${w}::uuid`;
    expect(row).toEqual({ status: "active", current_city: "Pune" });
    const skills = await sql<{ skill_id: string; source: string }[]>`
      SELECT skill_id, source FROM worker_skill WHERE worker_id = ${w}::uuid ORDER BY skill_id`;
    // ADR-0072 (#3204 B4): the import's own origin, never the admin's `ops`.
    expect(skills.map((r) => [r.skill_id, r.source])).toEqual([
      [SKILL_3D, "campus_form"],
      [SKILL_2D, "campus_form"],
    ]);
    expect(await count("worker_certificate", w)).toBe(2);
    expect(await count("worker_employment", w)).toBe(1);
    expect(await markers(w)).toEqual({
      current_city: "campus_import",
      role: "campus_import",
      skills: "campus_import",
      experience: "campus_import",
      work_history: "campus_import",
      certifications: "campus_import",
    });
    // Nothing that would re-label or hide him: no origin, institute link or visibility row, and
    // his own BadaBhai consent is still his latest and only consent row.
    expect(await count("worker_origins", w)).toBe(0);
    expect(await count("worker_institute_links", w)).toBe(0);
    expect(await count("student_visibility", w)).toBe(0);
    expect(await count("worker_consents", w)).toBe(1);
    const latest = await new ConsentRepository(client.db).findLatestByWorker(w);
    expect(latest?.consentVersion).toBe(`badabhai_test_${T}`);
  });

  it("LINK, NOT SKIP: an existing worker's own data is untouched and marked his", async () => {
    const w = W.own;
    const { sql } = client;
    const [row] = await sql<{ current_city: string }[]>`
      SELECT current_city FROM workers WHERE id = ${w}::uuid`;
    expect(row!.current_city).toBe("Mumbai");
    const certs = await sql<{ name: string }[]>`
      SELECT name FROM worker_certificate WHERE worker_id = ${w}::uuid ORDER BY sort_order`;
    expect(certs.map((c) => c.name)).toEqual(["His own welding ticket"]);
    // The fields he held are recorded as his; the empty ones came from Campus.
    expect(await markers(w)).toEqual({
      current_city: "worker",
      certifications: "worker",
      role: "campus_import",
      skills: "campus_import",
      experience: "campus_import",
      work_history: "campus_import",
    });
    expect(outcome(first, ID.own).fieldsWritten).not.toContain("current_city");
    expect(outcome(first, ID.own).fieldsWritten).not.toContain("certifications");
    expect(await count("student_visibility", w)).toBe(0);
    expect(await count("worker_institute_links", w)).toBe(0);
  });

  it("the same bundle again changes nothing", async () => {
    const again = await run(students(), `test rerun ${T}`);
    expect(again.totals).toMatchObject({ linked: 0, updated: 0, unchanged: 3, held: 4 });
  }, 60_000);

  it("a student who agrees later is linked on the next run", async () => {
    await consents.record({
      workerId: W.notYet,
      textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      ipHash: null,
      userAgent: "test",
    });
    const next = await run(students(), `test later ${T}`);
    expect(outcome(next, ID.notYet)).toMatchObject({ action: "linked", workerId: W.notYet });
    expect(await count("worker_profiles", W.notYet)).toBe(1);
    expect(await consents.linkedAt(W.notYet)).toBeInstanceOf(Date);
  }, 60_000);

  it("a changed record skips what he edited, and a withdrawal stops every further write", async () => {
    const w = W.fresh;
    await client.db.transaction((tx) => markWorkerEditedWithin(tx as never, w, ["skills"]));
    const changed = students();
    changed[0] = paid(ID.fresh, PHONE.fresh, {
      city: "Nashik",
      profile: { job_role: "CAM Programmer", skills: ["Mastercam"], total_experience_months: 18 },
    });
    const updated = await run(changed, `test change ${T}`);
    expect(outcome(updated, ID.fresh)).toMatchObject({ action: "updated" });
    expect(outcome(updated, ID.fresh).fieldsWritten).not.toContain("skills");
    // ADR-0072 (#3204 B4): his edited `skills` field still locks the profile's skill names, but
    // no longer his Campus match skills: the Campus role change replaces his Campus-form rows.
    const matchSkills = await client.sql<{ skill_id: string; source: string }[]>`
      SELECT skill_id, source FROM worker_skill WHERE worker_id = ${w}::uuid ORDER BY skill_id`;
    // His old 2D row (AutoCAD) is gone; SolidWorks (still in his experience) and the new CAM role
    // are his Campus-form rows now.
    expect(matchSkills.map((r) => [r.skill_id, r.source])).toEqual([
      [SKILL_3D, "campus_form"],
      ["mskill_cam_programmer", "campus_form"],
    ]);
    const city = async () =>
      (
        await client.sql<
          { c: string }[]
        >`SELECT current_city AS c FROM workers WHERE id = ${w}::uuid`
      )[0]!.c;
    expect(await city()).toBe("Nashik");

    expect(await consents.withdraw(w)).toBe(1);
    changed[0] = paid(ID.fresh, PHONE.fresh, { city: "Nagpur" });
    const after = await run(changed, `test withdrawn ${T}`);
    expect(outcome(after, ID.fresh)).toMatchObject({
      action: "held",
      reason: "awaiting_consent",
      workerId: w,
    });
    expect(await city()).toBe("Nashik");
  }, 60_000);

  it("rollback of a link run removes nobody and reports the linked workers", async () => {
    const events = new EventsService(new EventsRepository(client.db), {
      NODE_ENV: "test",
    } as never);
    const report = await rollbackStudentImport(client.db, first.batchId!, events);
    expect(report.removed).toBe(0);
    expect([...report.notReverted].sort()).toEqual([W.fresh, W.own, W.alumnus].sort());
    const rows = await client.sql<{ id: string }[]>`
      SELECT id FROM workers WHERE id IN (${W.fresh}::uuid, ${W.own}::uuid)`;
    expect(rows).toHaveLength(2);
  }, 60_000);
});

/**
 * #3127 — OUTSIDE CAMPUS CANDIDATES (switch-over phase 8), against real Postgres:
 *   - a line Campus marks `external` (no RVM record) moves by the same rules as an RVM student
 *     (signed in on his own phone, agreed, linked), but only to his OWN text
 *     (`campus_candidate_v1`), and only with CAMPUS_CANDIDATE_MOVE_ENABLED on;
 *   - an RVM student's consent never moves an outside candidate, and the other way round;
 *   - a line that says external yet carries an RVM record is held;
 *   - the report counts outside candidates on their own.
 */
describe.skipIf(!RUN)("#3127 outside Campus candidates — their own consent, behind the switch", () => {
  let client: DbClient;
  let pii: PiiCryptoService;
  let consents: StudentMoveConsentRepository;
  const T = randomUUID().slice(0, 8);
  const PHONE = { ext: phone10(), extRvmText: phone10(), rvmCandText: phone10() };
  const ID = {
    ext: `cand-ext-${T}`,
    extRvmText: `cand-extrvm-${T}`,
    rvmCandText: `cand-rvmcand-${T}`,
    conflict: `cand-conflict-${T}`,
  };
  const W: Record<keyof typeof PHONE, string> = { ext: "", extRvmText: "", rvmCandText: "" };
  const batches: string[] = [];

  const external = (id: string, phone: string, over: Record<string, unknown> = {}) =>
    syntheticStudent(id, phone, {
      candidate_student_type: "external",
      rvm: null,
      rvm_certifications: [],
      ...over,
    });
  const students = () => [
    external(ID.ext, PHONE.ext),
    external(ID.extRvmText, PHONE.extRvmText),
    syntheticStudent(ID.rvmCandText, PHONE.rvmCandText, { rvm: PAID_CURRENT_RVM }),
    external(ID.conflict, phone10(), { rvm: PAID_CURRENT_RVM }),
  ];
  const run = async (candidateMoveEnabled: boolean, label: string) => {
    const bundle = await readCampusStudentBundle(
      await writeSyntheticBundle({ students: students() }),
      TEST_PASSPHRASE,
    );
    const report = await importCampusStudents(client.db, pii, bundle, {
      apply: true,
      events: new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never),
      batchLabel: label,
      since: false,
      candidateMoveEnabled,
    });
    if (report.batchId) batches.push(report.batchId);
    return report;
  };
  const outcome = (report: Awaited<ReturnType<typeof run>>, id: string) =>
    report.students.find((o) => o.sourceId === id)!;
  const profiles = async (workerId: string): Promise<number> => {
    const rows = await client.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM worker_profiles WHERE worker_id = ${workerId}::uuid`;
    return Number(rows[0]!.n);
  };

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 4 });
    pii = new PiiCryptoService({
      PII_HASH_PEPPER: `candidate-move-test-pepper-${T}`,
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
      PIN_PEPPER: "candidate-move-test-pin",
    } as never);
    consents = new StudentMoveConsentRepository(client.db);
    for (const key of Object.keys(PHONE) as (keyof typeof PHONE)[]) {
      const e164 = `+91${PHONE[key]}`;
      const [w] = await client.sql<{ id: string }[]>`
        INSERT INTO workers (phone_e164, phone_hash, status)
        VALUES (${pii.encrypt(e164)}, ${pii.hashPhone(e164)}, 'active')
        RETURNING id`;
      W[key] = w!.id;
    }
    // Each agreed in the app, but to which text is the point:
    //   ext          → the outside-candidate text (his own);
    //   extRvmText   → only an RVM student's text;
    //   rvmCandText  → an RVM student who agreed only to the outside-candidate text.
    const record = (workerId: string, textVersion: "student_move_v1" | "campus_candidate_v1") =>
      consents.record({ workerId, textVersion, ipHash: null, userAgent: "test" });
    await record(W.ext, CURRENT_CAMPUS_CANDIDATE_CONSENT_VERSION);
    await record(W.extRvmText, CURRENT_STUDENT_MOVE_CONSENT_VERSION);
    await record(W.rvmCandText, CURRENT_CAMPUS_CANDIDATE_CONSENT_VERSION);
  }, 120_000);

  afterAll(async () => {
    if (!client) return;
    try {
      const { sql } = client;
      for (const id of Object.values(W))
        if (id) await sql`DELETE FROM workers WHERE id = ${id}::uuid`;
      for (const b of batches) {
        await sql`DELETE FROM student_import_subjects WHERE first_batch_id = ${b}::uuid OR last_batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_batches WHERE id = ${b}::uuid`;
      }
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  it("the consent store reads each path's own text only", async () => {
    expect((await consents.live(W.ext, "campus_candidate"))?.textVersion).toBe(
      CURRENT_CAMPUS_CANDIDATE_CONSENT_VERSION,
    );
    expect(await consents.live(W.ext, "rvm_student")).toBeNull();
    expect(await consents.live(W.extRvmText, "campus_candidate")).toBeNull();
  });

  it("switch off: every outside candidate is held candidate_move_off and gets nothing", async () => {
    const off = await run(false, `test candidates off ${T}`);
    expect(outcome(off, ID.ext)).toMatchObject({
      candidateType: "external",
      action: "held",
      reason: "candidate_move_off",
    });
    expect(outcome(off, ID.conflict)).toMatchObject({ reason: "student_type_conflict" });
    // An RVM student who agreed only to the outside-candidate text does not move either.
    expect(outcome(off, ID.rvmCandText)).toMatchObject({
      candidateType: "rvm",
      action: "held",
      reason: "awaiting_consent",
    });
    expect(off.externals).toEqual({
      lines: 3,
      totals: { created: 0, linked: 0, updated: 0, unchanged: 0, held: 3, failed: 0 },
      heldByReason: { candidate_move_off: 2, student_type_conflict: 1 },
    });
    expect(await profiles(W.ext)).toBe(0);
  }, 60_000);

  it("switch on: linked only with his own text; the counts stand apart in the report and ledger", async () => {
    const on = await run(true, `test candidates on ${T}`);
    expect(outcome(on, ID.ext)).toMatchObject({
      candidateType: "external",
      action: "linked",
      workerId: W.ext,
    });
    expect(outcome(on, ID.extRvmText)).toMatchObject({ action: "held", reason: "awaiting_consent" });
    expect(outcome(on, ID.rvmCandText)).toMatchObject({ action: "held", reason: "awaiting_consent" });
    expect(on.externals).toEqual({
      lines: 3,
      totals: { created: 0, linked: 1, updated: 0, unchanged: 0, held: 2, failed: 0 },
      heldByReason: { awaiting_consent: 1, student_type_conflict: 1 },
    });
    // His Campus profile arrived, marked campus_import; nothing re-labels him as an RVM student.
    expect(await profiles(W.ext)).toBe(1);
    const marks = await client.sql<{ source: string }[]>`
      SELECT DISTINCT source FROM worker_field_sources WHERE worker_id = ${W.ext}::uuid`;
    expect(marks.map((m) => m.source)).toEqual(["campus_import"]);
    for (const table of ["worker_institute_links", "student_visibility", "worker_origins"]) {
      const rows = await client.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ${client.sql(table)} WHERE worker_id = ${W.ext}::uuid`;
      expect(Number(rows[0]!.n)).toBe(0);
    }
    const [batch] = await client.sql<{ counts: { externals: unknown } }[]>`
      SELECT counts FROM student_import_batches WHERE id = ${on.batchId!}::uuid`;
    expect(batch!.counts.externals).toMatchObject({
      lines: 3,
      linked: 1,
      held: 2,
      held_by_reason: { awaiting_consent: 1, student_type_conflict: 1 },
    });
  }, 60_000);

  it("a withdrawal stops him like anyone else", async () => {
    expect(await consents.withdraw(W.ext)).toBe(1);
    const after = await run(true, `test candidates withdrawn ${T}`);
    expect(outcome(after, ID.ext)).toMatchObject({ action: "held", reason: "awaiting_consent" });
  }, 60_000);
});

/**
 * #3014 — the Campus table in the student import, and the held list, against Postgres.
 *   - a dry run over a fixture bundle lists the held role and course (with the reason) and
 *     writes nothing;
 *   - applied, the student is created and gets NO skill for a held role or course;
 *   - the admin held list reads those names (and a Campus-made job's title) back, names and counts
 *     only.
 */
describe.skipIf(!RUN)("#3014 the Campus table — import held roles, and the held list", () => {
  let client: DbClient;
  let pii: PiiCryptoService;
  const T = randomUUID().slice(0, 8);
  const E = `cand-e-${T}`;
  const PHONE_E = phone10();
  const HELD_ROLE = `Senior CNC Operator ${T}`;
  const HELD_COURSE = `Spoken English ${T}`;
  const HELD_JOB = `Urgent Turner Helper ${T}`;
  const COMPANY = randomUUID();
  const POSTING = randomUUID();
  /** The 0198 seed: the 16 live kinds (passed in, so a shared test DB's switches cannot move it). */
  const LIVE = new Set<string>(LIVE_POSTING_TRADE_KINDS);
  const created: string[] = [];
  const batches: string[] = [];

  const student = () =>
    syntheticStudent(E, PHONE_E, {
      rvm: { ...PAID_CURRENT_RVM, course: HELD_COURSE },
      profile: {
        total_experience_months: 12,
        is_fresher: false,
        skills: [],
        cad_software: [],
        job_domain: "Production",
        job_role: HELD_ROLE,
      },
      experience: [{ job_role: "Quality Engineer", skills: [], duration_months: 12 }],
      skill_experience: [],
      rvm_certifications: [],
    });
  const bundleOf = async () =>
    readCampusStudentBundle(await writeSyntheticBundle({ students: [student()] }), TEST_PASSPHRASE);

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 2 });
    pii = new PiiCryptoService({
      PII_HASH_PEPPER: `campus-table-test-pepper-${T}`,
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      PIN_PEPPER: "campus-table-test-pin",
    } as never);
    const { sql } = client;
    await sql`
      INSERT INTO payers (id, role, email_enc, email_hash, org_name_enc, status)
      VALUES (${COMPANY}::uuid, 'employer', ${`enc:3014-${T}`}, ${`hash:3014-${T}`},
              ${`enc:co-${T}`}, 'active')`;
    await sql`
      INSERT INTO job_postings
        (id, created_by, payer_id, org_label, role_title, vacancy_band, status, verification_status)
      VALUES (${POSTING}::uuid, ${COMPANY}::uuid, ${COMPANY}::uuid, 'Campus Co', ${HELD_JOB},
              '1', 'open', 'verified')`;
    await sql`
      INSERT INTO audit_logs (actor_type, actor_id, action, entity_type, entity_id, metadata)
      VALUES ('campus_service', NULL, ${CAMPUS_POSTING_CREATED_AUDIT_ACTION}, 'job_posting',
              ${POSTING}::uuid, ${JSON.stringify({ institute_code: "rvm" })}::jsonb)`;
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      const { sql } = client;
      await sql`DELETE FROM audit_logs WHERE entity_id = ${POSTING}::uuid`;
      await sql`DELETE FROM job_postings WHERE id = ${POSTING}::uuid`;
      await sql`DELETE FROM payers WHERE id = ${COMPANY}::uuid`;
      for (const id of created) await sql`DELETE FROM workers WHERE id = ${id}::uuid`;
      for (const b of batches) {
        await sql`DELETE FROM student_import_subjects WHERE first_batch_id = ${b}::uuid OR last_batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_batches WHERE id = ${b}::uuid`;
      }
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  it("a dry run lists the held roles with the reason, never the course (D5); writes nothing", async () => {
    const report = await importCampusStudents(client.db, pii, await bundleOf(), {
      apply: false,
      batchLabel: null,
      since: false,
      postingEnabled: LIVE,
    });
    expect(report.mode).toBe("dry_run");
    expect(report.batchId).toBeNull();
    expect(report.unmapped).toEqual(
      expect.arrayContaining([
        { field: "job_role", value: HELD_ROLE, reason: "not_in_table", students: 1 },
        { field: "job_role", value: "Quality Engineer", reason: "trade_switched_off", students: 1 },
      ]),
    );
    // #3204 B3 (ADR-0067 amendment of 11 Dec 2026, D5): the import no longer reads the course.
    expect(report.unmapped.filter((u) => u.field === "course")).toEqual([]);
    const rows = await client.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM workers WHERE phone_hash = ${pii.hashPhone(`+91${PHONE_E}`)}`;
    expect(Number(rows[0]!.n)).toBe(0);
  }, 60_000);

  it("applied, the student is linked and gets no skill for a held role or course", async () => {
    // #3125: he signed up on his own phone and agreed to the move first.
    const e164 = `+91${PHONE_E}`;
    const [w] = await client.sql<{ id: string }[]>`
      INSERT INTO workers (phone_e164, phone_hash, status)
      VALUES (${pii.encrypt(e164)}, ${pii.hashPhone(e164)}, 'active') RETURNING id`;
    created.push(w!.id);
    await new StudentMoveConsentRepository(client.db).record({
      workerId: w!.id,
      textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      ipHash: null,
      userAgent: null,
    });
    const report = await importCampusStudents(client.db, pii, await bundleOf(), {
      apply: true,
      events: new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never),
      batchLabel: `test 3014 ${T}`,
      since: false,
      postingEnabled: LIVE,
    });
    batches.push(report.batchId!);
    const outcome = report.students.find((o) => o.sourceId === E)!;
    expect(outcome).toMatchObject({ action: "linked", workerId: w!.id });
    const skills = await client.sql<{ skill_id: string }[]>`
      SELECT skill_id FROM worker_skill WHERE worker_id = ${outcome.workerId!}::uuid`;
    expect(skills).toEqual([]);
  }, 60_000);

  it("the held list names the held student role and the Campus job title, names and counts only", async () => {
    const service = new AdminCampusHeldRolesService(client.db, {
      postingEnabledKinds: async () => LIVE,
    } as never);
    const out = await service.held();
    expect(out.roles).toEqual(
      expect.arrayContaining([
        { role_label: HELD_ROLE, count: 1, jobs: 0, students: 1, reason: "not_in_table" },
        { role_label: HELD_JOB, count: 1, jobs: 1, students: 0, reason: "not_in_table" },
      ]),
    );
    for (const r of out.roles) {
      expect(Object.keys(r).sort()).toEqual(["count", "jobs", "reason", "role_label", "students"]);
    }
  }, 60_000);
});
