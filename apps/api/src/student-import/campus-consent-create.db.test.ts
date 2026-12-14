import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type DbClient } from "@badabhai/db";
import { TRADE_CATALOGUE } from "@badabhai/taxonomy";
import { PiiCryptoService } from "../common/pii-crypto.service";
import type { RequestContext } from "../common/request-context";
import { consentAcceptedFrom } from "../consent/consent-flag";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { InstituteLinkRepository } from "../campus-link/institute-link.repository";
import { InstituteLinkService } from "../campus-link/institute-link.service";
import type { RvmStudentApiClient } from "../campus-link/rvm-student-api.client";
import { IMPORTED_CONSENT_PURPOSES } from "../student-move/imported-consent";
import {
  CURRENT_STUDENT_MOVE_CONSENT_VERSION,
  StudentMoveConsentRepository,
} from "../student-move/student-move-consent";
import { WorkersRepository } from "../workers/workers.repository";
import { CAMPUS_CONSENT_PURPOSE, CAMPUS_CONSENT_V2_TEXT_VERSIONS } from "./campus-consent";
import { readCampusStudentBundle } from "./campus-student-bundle";
import { importCampusStudents, rollbackStudentImport } from "./import-campus-students";
import {
  PAID_CURRENT_RVM,
  syntheticStudent,
  TEST_PASSPHRASE,
  writeSyntheticBundle,
} from "./student-bundle.test-support";

/**
 * #3204 B2 (ADR-0067 amendment of 11 Dec 2026; owner rulings Q2–Q5, Q11), against Postgres:
 *
 *   - a NEW student who consented on Campus becomes a pending, hidden worker with his institute
 *     link, his Campus profile and Campus-form skills, the imported `campus_import:` consent with
 *     the five purposes, and a `campus_form_consent_*` move consent; no `worker.created`;
 *   - an EXISTING worker is linked on his Campus consent, and his own consent row stays his latest;
 *   - no `student_ref` yet: created on his Campus id without an institute link; the ref is linked
 *     when a later export carries it, never onto a ref someone else holds (Campus Q1, option b);
 *   - a withdrawal Campus marks in its export fully cancels the Campus consent of a student created
 *     without a ref (the imported row revoked, one `consent.revoked`); his account stays;
 *   - a Campus withdrawal cancels only the consent (the worker, profile and skills stay), with one
 *     `consent.revoked`; a later run does not act on the consent he withdrew;
 *   - `--rollback` still removes a created worker who never signed in.
 *
 *   RUN_DB_TESTS=1 pnpm --filter @badabhai/api run test campus-consent-create.db
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

function assertLocalDatabase(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`campus-consent-create.db refuses to write to a non-local host (${host})`);
  }
}

const phone10 = () => `9${String(randomInt(0, 1_000_000_000)).padStart(9, "0")}`;
const INDUSTRY = "ind_industrial_manufacturing";
const TURNER = "mskill_cnc_turner";
const ALL = new Set(TRADE_CATALOGUE.map((e) => e.roleKind));
const V2 = CAMPUS_CONSENT_V2_TEXT_VERSIONS[0];
/** Before the synthetic bundle's export time (17 Nov 2026), as a real Campus consent is. */
const GIVEN_AT = "2026-11-10T10:00:00.000Z";
const CTX: RequestContext = { correlationId: randomUUID(), requestId: "campus-consent-create-db" };

describe.skipIf(!RUN)("#3204 B2 — the import creates a student on his Campus consent", () => {
  let client!: DbClient;
  let pii!: PiiCryptoService;
  let events!: EventsService;
  let links!: InstituteLinkService;
  const T = randomUUID().slice(0, 8);
  const ID = {
    fresh: `b2-fresh-${T}`,
    existing: `b2-existing-${T}`,
    noRef: `b2-noref-${T}`,
    noRef2: `b2-noref2-${T}`,
  };
  const PHONE = { fresh: phone10(), existing: phone10(), noRef: phone10(), noRef2: phone10() };
  const REF = { fresh: randomUUID(), existing: randomUUID(), noRef: randomUUID() };
  const created: string[] = [];
  const batches: string[] = [];
  let existingWorker = "";
  let freshWorker = "";
  let firstBatch = "";

  const campusConsent = (given = GIVEN_AT) => ({
    basis: "campus_consent",
    campus_records: [
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, source: "campus", given_at: given },
    ],
  });
  const form = {
    role_kind: "cnc_turner",
    skills: [{ skill_id: TURNER, learned: "job", band: "1_3y" }],
  };
  const students = (over: Partial<Record<keyof typeof ID, Record<string, unknown>>> = {}) => [
    syntheticStudent(ID.fresh, PHONE.fresh, {
      rvm: PAID_CURRENT_RVM,
      student_ref: REF.fresh,
      consent: campusConsent(),
      form,
      ...over.fresh,
    }),
    syntheticStudent(ID.existing, PHONE.existing, {
      rvm: PAID_CURRENT_RVM,
      student_ref: REF.existing,
      consent: campusConsent(),
      form,
      ...over.existing,
    }),
    syntheticStudent(ID.noRef, PHONE.noRef, {
      rvm: PAID_CURRENT_RVM,
      student_ref: null,
      consent: campusConsent(),
      form,
      ...over.noRef,
    }),
    syntheticStudent(ID.noRef2, PHONE.noRef2, {
      rvm: PAID_CURRENT_RVM,
      student_ref: null,
      consent: campusConsent(),
      form,
      ...over.noRef2,
    }),
  ];
  async function run(lines: Record<string, unknown>[], label: string) {
    const bundle = await readCampusStudentBundle(
      await writeSyntheticBundle({ students: lines }),
      TEST_PASSPHRASE,
    );
    const report = await importCampusStudents(client.db, pii, bundle, {
      apply: true,
      events: new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never),
      batchLabel: `${label} ${T}`,
      since: false,
      postingEnabled: ALL,
      createWithoutRef: true,
    });
    batches.push(report.batchId!);
    return report;
  }
  const outcome = (r: Awaited<ReturnType<typeof run>>, id: string) =>
    r.students.find((s) => s.sourceId === id)!;
  const workerOnPhone = async (phone: string) =>
    (
      await client.sql<{ id: string; status: string }[]>`
        SELECT id, status FROM workers WHERE phone_hash = ${pii.hashPhone(`+91${phone}`)}`
    )[0];

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 2 });
    pii = new PiiCryptoService({
      PII_HASH_PEPPER: `campus-consent-create-pepper-${T}`,
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString("base64"),
      PIN_PEPPER: "campus-consent-create-pin",
    } as never);
    events = new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never);
    links = new InstituteLinkService(
      new InstituteLinkRepository(client.db),
      new WorkersRepository(client.db),
      {} as unknown as RvmStudentApiClient,
      pii,
      events,
      { RVM_CONSENT_RECHECK_SECONDS: 300 } as never,
    );
    const { sql } = client;
    await sql`
      INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
      VALUES (${TURNER}, 'CNC Turner', 'cnc-machining', 'rvm', 'active', 'match_skill', ${INDUSTRY})
      ON CONFLICT (skill_id) DO NOTHING`;
    // A BadaBhai worker long before, with his own consent to BadaBhai's notice.
    const e164 = `+91${PHONE.existing}`;
    const [w] = await sql<{ id: string }[]>`
      INSERT INTO workers (phone_e164, phone_hash, status)
      VALUES (${pii.encrypt(e164)}, ${pii.hashPhone(e164)}, 'active') RETURNING id`;
    existingWorker = w!.id;
    created.push(existingWorker);
    await sql`
      INSERT INTO worker_consents (worker_id, consent_version, purposes, accepted_at)
      VALUES (${existingWorker}::uuid, 'v1', ${JSON.stringify(["profiling", "resume_generation"])}::jsonb, now())`;
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      const { sql } = client;
      for (const id of created) await sql`DELETE FROM workers WHERE id = ${id}::uuid`;
      for (const b of batches) {
        await sql`DELETE FROM student_import_rows WHERE batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_subjects WHERE first_batch_id = ${b}::uuid OR last_batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_batches WHERE id = ${b}::uuid`;
      }
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  it("a new student with a Campus consent is created: pending, linked by ref, hidden", async () => {
    const report = await run(students(), "b2 first");
    firstBatch = report.batchId!;
    const o = outcome(report, ID.fresh);
    expect(o.action).toBe("created");
    freshWorker = o.workerId!;
    created.push(freshWorker);
    const { sql } = client;
    expect(await workerOnPhone(PHONE.fresh)).toEqual({ id: freshWorker, status: "pending" });
    const [row] = await sql<{ action: string; worker_created: boolean }[]>`
      SELECT action, worker_created FROM student_import_rows
      WHERE batch_id = ${firstBatch}::uuid AND source_id = ${ID.fresh}`;
    expect(row).toEqual({ action: "created", worker_created: true });
    const [link] = await sql<{ student_ref: string; status: string }[]>`
      SELECT student_ref, status FROM worker_institute_links WHERE worker_id = ${freshWorker}::uuid`;
    expect(link).toEqual({ student_ref: REF.fresh, status: "active" });
    const [origin] = await sql<{ kind: string; ref: string }[]>`
      SELECT kind, ref FROM worker_origins WHERE worker_id = ${freshWorker}::uuid`;
    expect(origin).toEqual({ kind: "institute", ref: "rvm" });
    const [vis] = await sql<{ visible: boolean }[]>`
      SELECT visible FROM student_visibility WHERE worker_id = ${freshWorker}::uuid`;
    expect(vis).toEqual({ visible: false });
    const skills = await sql<{ skill_id: string; source: string; months_bucketed: number }[]>`
      SELECT skill_id, source, months_bucketed FROM worker_skill WHERE worker_id = ${freshWorker}::uuid`;
    expect(skills).toEqual([{ skill_id: TURNER, source: "campus_form", months_bucketed: 24 }]);
    // No welcome, no grant: he has not signed in.
    const [made] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events
      WHERE event_name = 'worker.created' AND subject_id = ${freshWorker}`;
    expect(made!.n).toBe(0);
  }, 60_000);

  it("his Campus consent is the imported row (five purposes) and a Campus move consent", async () => {
    const { sql } = client;
    const consents = await sql<
      { consent_version: string; purposes: string[]; accepted_at: Date; revoked_at: Date | null }[]
    >`SELECT consent_version, purposes, accepted_at, revoked_at FROM worker_consents
      WHERE worker_id = ${freshWorker}::uuid`;
    expect(consents).toHaveLength(1);
    expect(consents[0]!.consent_version).toBe(`campus_import:${V2}`);
    expect([...consents[0]!.purposes].sort()).toEqual([...IMPORTED_CONSENT_PURPOSES].sort());
    expect(new Date(consents[0]!.accepted_at).toISOString()).toBe(GIVEN_AT);
    // First sign-in still shows BadaBhai's own consent screen once.
    expect(
      consentAcceptedFrom({
        revokedAt: consents[0]!.revoked_at,
        consentVersion: consents[0]!.consent_version,
      }),
    ).toBe(false);
    const moves = await sql<{ text_version: string; withdrawn_at: Date | null }[]>`
      SELECT text_version, withdrawn_at FROM student_move_consents WHERE worker_id = ${freshWorker}::uuid`;
    expect(moves).toEqual([{ text_version: `campus_form_consent_${V2}`, withdrawn_at: null }]);
  });

  it("an existing worker is linked on his Campus consent; his own consent stays his latest", async () => {
    const { sql } = client;
    const [last] = await sql<{ action: string; reason: string | null; worker_id: string }[]>`
      SELECT action, reason, worker_id FROM student_import_rows
      WHERE batch_id = ${firstBatch}::uuid AND source_id = ${ID.existing}`;
    expect(last).toEqual({ action: "updated", reason: "linked", worker_id: existingWorker });
    const consents = await sql<{ consent_version: string }[]>`
      SELECT consent_version FROM worker_consents WHERE worker_id = ${existingWorker}::uuid`;
    expect(consents.map((c) => c.consent_version)).toEqual(["v1"]);
    // Never hidden, never re-labelled: no visibility, origin or institute link row.
    for (const table of ["student_visibility", "worker_origins", "worker_institute_links"]) {
      const [n] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ${sql(table)} WHERE worker_id = ${existingWorker}::uuid`;
      expect(n!.n, table).toBe(0);
    }
    const moves = await sql<{ text_version: string }[]>`
      SELECT text_version FROM student_move_consents WHERE worker_id = ${existingWorker}::uuid`;
    expect(moves.map((m) => m.text_version)).toEqual([`campus_form_consent_${V2}`]);
  });

  it("no student_ref yet: created on his Campus id, hidden, with his Campus consent, no link", async () => {
    const { sql } = client;
    const [row] = await sql<{ action: string; worker_id: string }[]>`
      SELECT action, worker_id FROM student_import_rows
      WHERE batch_id = ${firstBatch}::uuid AND source_id = ${ID.noRef}`;
    expect(row!.action).toBe("created");
    const worker = await workerOnPhone(PHONE.noRef);
    expect(worker).toEqual({ id: row!.worker_id, status: "pending" });
    const [counts] = await sql<
      { links: number; imported: number; moves: number; hidden: number }[]
    >`
      SELECT (SELECT count(*)::int FROM worker_institute_links WHERE worker_id = ${worker!.id}::uuid) AS links,
             (SELECT count(*)::int FROM worker_consents
               WHERE worker_id = ${worker!.id}::uuid AND revoked_at IS NULL
                 AND starts_with(consent_version, 'campus_import:')) AS imported,
             (SELECT count(*)::int FROM student_move_consents
               WHERE worker_id = ${worker!.id}::uuid AND withdrawn_at IS NULL) AS moves,
             (SELECT count(*)::int FROM student_visibility
               WHERE worker_id = ${worker!.id}::uuid AND NOT visible) AS hidden`;
    expect(counts).toEqual({ links: 0, imported: 1, moves: 1, hidden: 1 });
  });

  it("the same bundle again changes nothing", async () => {
    const again = await run(students(), "b2 again");
    expect(outcome(again, ID.fresh).action).toBe("unchanged");
    expect(outcome(again, ID.existing).action).toBe("unchanged");
  }, 60_000);

  it("a Campus withdrawal cancels only the consent: the worker, profile and skills stay", async () => {
    await links.unlinkStudent(REF.fresh, "campus_request", CTX);
    const { sql } = client;
    expect(await workerOnPhone(PHONE.fresh)).toEqual({ id: freshWorker, status: "pending" });
    const [consent] = await sql<{ revoked_at: Date | null }[]>`
      SELECT revoked_at FROM worker_consents WHERE worker_id = ${freshWorker}::uuid`;
    expect(consent!.revoked_at).not.toBeNull();
    const [move] = await sql<{ withdrawn_at: Date | null }[]>`
      SELECT withdrawn_at FROM student_move_consents WHERE worker_id = ${freshWorker}::uuid`;
    expect(move!.withdrawn_at).not.toBeNull();
    const [skills] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM worker_skill WHERE worker_id = ${freshWorker}::uuid`;
    expect(skills!.n).toBe(1);
    const revoked = await sql<{ actor_type: string }[]>`
      SELECT actor_type FROM events
      WHERE event_name = 'consent.revoked' AND subject_id = ${freshWorker}`;
    expect(revoked.map((e) => e.actor_type)).toEqual(["system"]);
  }, 60_000);

  it("a later run does not act on the consent he withdrew", async () => {
    const changed = students({ fresh: { city: "Nashik" } });
    const report = await run(changed, "b2 after withdrawal");
    expect(outcome(report, ID.fresh)).toMatchObject({ action: "held", reason: "awaiting_consent" });
  }, 60_000);

  it("R90: Campus's withdrawal marker reaches the LINKED worker; his own BadaBhai consent stays", async () => {
    const { sql } = client;
    const marked = students({
      existing: {
        city: "Pune",
        consent: {
          basis: "campus_consent",
          campus_records: [
            {
              purpose: CAMPUS_CONSENT_PURPOSE,
              text_version: V2,
              source: "campus",
              given_at: GIVEN_AT,
              withdrawn_at: "2026-11-12T10:00:00.000Z",
            },
          ],
        },
      },
    });
    const report = await run(marked, "r90 marker");
    expect(report.campusWithdrawals).toEqual({ marked: 1, closed: 1, revoked: 0 });
    // No other consent to move on: held, and nothing more is written onto him.
    expect(outcome(report, ID.existing)).toMatchObject({
      action: "held",
      reason: "awaiting_consent",
    });
    const moves = await sql<{ withdrawn_at: string | Date | null }[]>`
      SELECT withdrawn_at FROM student_move_consents WHERE worker_id = ${existingWorker}::uuid`;
    expect(moves).toHaveLength(1);
    expect(new Date(moves[0]!.withdrawn_at!).toISOString()).toBe("2026-11-12T10:00:00.000Z");
    const consents = await sql<{ consent_version: string; revoked_at: Date | null }[]>`
      SELECT consent_version, revoked_at FROM worker_consents WHERE worker_id = ${existingWorker}::uuid`;
    expect(consents).toEqual([{ consent_version: "v1", revoked_at: null }]);
    // The same marker again closes nothing more.
    const again = await run(marked, "r90 marker again");
    expect(again.campusWithdrawals).toEqual({ marked: 1, closed: 0, revoked: 0 });
  }, 60_000);

  const withdrawnRecord = (withdrawn: string) => ({
    purpose: CAMPUS_CONSENT_PURPOSE,
    text_version: V2,
    source: "campus",
    given_at: GIVEN_AT,
    withdrawn_at: withdrawn,
  });
  const REGIVEN_AT = "2026-11-14T10:00:00.000Z";

  it("R90: a consent he gave again after the marker survives it and moves him", async () => {
    const { sql } = client;
    const regiven = students({
      existing: {
        city: "Pune",
        consent: {
          basis: "campus_consent",
          campus_records: [
            withdrawnRecord("2026-11-12T10:00:00.000Z"),
            { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: REGIVEN_AT },
          ],
        },
      },
    });
    const report = await run(regiven, "r90 regiven");
    expect(report.campusWithdrawals).toEqual({ marked: 1, closed: 0, revoked: 0 });
    expect(outcome(report, ID.existing).action).toBe("updated");
    // His line carries a ref, but he came to BadaBhai himself: never linked (it would hide him).
    expect(outcome(report, ID.existing).refLinked).toBeUndefined();
    const [links] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM worker_institute_links WHERE worker_id = ${existingWorker}::uuid`;
    expect(links!.n).toBe(0);
    const live = await sql<{ accepted_at: string | Date }[]>`
      SELECT accepted_at FROM student_move_consents
      WHERE worker_id = ${existingWorker}::uuid AND withdrawn_at IS NULL`;
    expect(live.map((r) => new Date(r.accepted_at).toISOString())).toEqual([REGIVEN_AT]);
  }, 60_000);

  it("R90: an unreadable marker withdraws every live Campus row, at now", async () => {
    const { sql } = client;
    const before = Date.now();
    const unreadable = students({
      existing: {
        city: "Pune",
        consent: {
          basis: "campus_consent",
          campus_records: [
            withdrawnRecord("2026-11-12T10:00:00.000Z"),
            {
              purpose: CAMPUS_CONSENT_PURPOSE,
              text_version: V2,
              given_at: REGIVEN_AT,
              withdrawn_at: "0",
            },
          ],
        },
      },
    });
    const report = await run(unreadable, "r90 unreadable");
    expect(report.campusWithdrawals).toEqual({ marked: 1, closed: 1, revoked: 0 });
    expect(outcome(report, ID.existing)).toMatchObject({
      action: "held",
      reason: "awaiting_consent",
    });
    const rows = await sql<{ withdrawn_at: string | Date | null }[]>`
      SELECT withdrawn_at FROM student_move_consents
      WHERE worker_id = ${existingWorker}::uuid ORDER BY accepted_at`;
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.withdrawn_at !== null)).toBe(true);
    expect(new Date(rows[1]!.withdrawn_at!).getTime()).toBeGreaterThanOrEqual(before - 5_000);
  }, 60_000);

  const linkOf = async (phone: string) =>
    client.sql<{ student_ref: string; status: string }[]>`
      SELECT l.student_ref, l.status FROM worker_institute_links l
      JOIN workers w ON w.id = l.worker_id
      WHERE w.phone_hash = ${pii.hashPhone(`+91${phone}`)}`;

  it("Campus Q1: with the switch off, a student without a ref is held student_ref_missing", async () => {
    const bundle = await readCampusStudentBundle(
      await writeSyntheticBundle({
        students: [
          syntheticStudent(`b2-off-${T}`, phone10(), {
            rvm: PAID_CURRENT_RVM,
            student_ref: null,
            consent: campusConsent(),
            form,
          }),
        ],
      }),
      TEST_PASSPHRASE,
    );
    const report = await importCampusStudents(client.db, pii, bundle, {
      apply: false,
      batchLabel: null,
      since: false,
      postingEnabled: ALL,
    });
    expect(report.students[0]).toMatchObject({ action: "held", reason: "student_ref_missing" });
  }, 60_000);

  it("Campus Q1: a later ref already someone else's fails the line, and links nothing", async () => {
    const report = await run(
      students({ noRef2: { student_ref: REF.fresh, city: "Pune" } }),
      "noref conflict",
    );
    expect(outcome(report, ID.noRef2)).toMatchObject({
      action: "failed",
      reason: "student_ref_linked_elsewhere",
    });
    expect(await linkOf(PHONE.noRef2)).toEqual([]);
  }, 60_000);

  it("Campus Q1: the export marker fully cancels the Campus consent of a student created without a ref", async () => {
    const { sql } = client;
    const worker = (await workerOnPhone(PHONE.noRef2))!;
    const marked = students({
      noRef2: {
        city: "Pune",
        consent: {
          basis: "campus_consent",
          campus_records: [
            {
              purpose: CAMPUS_CONSENT_PURPOSE,
              text_version: V2,
              source: "campus",
              given_at: GIVEN_AT,
              withdrawn_at: "2026-11-12T10:00:00.000Z",
            },
          ],
        },
      },
    });
    const report = await run(marked, "noref marker");
    expect(report.campusWithdrawals).toEqual({ marked: 1, closed: 1, revoked: 1 });
    expect(outcome(report, ID.noRef2)).toMatchObject({
      action: "held",
      reason: "awaiting_consent",
    });
    expect(await workerOnPhone(PHONE.noRef2)).toEqual({ id: worker.id, status: "pending" });
    const [counts] = await sql<{ imported: number; moves: number }[]>`
      SELECT (SELECT count(*)::int FROM worker_consents
               WHERE worker_id = ${worker.id}::uuid AND revoked_at IS NULL) AS imported,
             (SELECT count(*)::int FROM student_move_consents
               WHERE worker_id = ${worker.id}::uuid AND withdrawn_at IS NULL) AS moves`;
    expect(counts).toEqual({ imported: 0, moves: 0 });
    const revoked = await sql<{ actor_type: string }[]>`
      SELECT actor_type FROM events
      WHERE event_name = 'consent.revoked' AND subject_id = ${worker.id}`;
    expect(revoked.map((e) => e.actor_type)).toEqual(["system"]);
    // The same marker again revokes nothing more and writes no second event.
    const again = await run(marked, "noref marker again");
    expect(again.campusWithdrawals).toEqual({ marked: 1, closed: 0, revoked: 0 });
    const [n] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events
      WHERE event_name = 'consent.revoked' AND subject_id = ${worker.id}`;
    expect(n!.n).toBe(1);
  }, 60_000);

  it("withdrawn and consented again, both in one export: his imported consent row is back", async () => {
    const { sql } = client;
    const worker = (await workerOnPhone(PHONE.noRef2))!;
    const report = await run(
      students({
        noRef2: {
          city: "Pune",
          consent: {
            basis: "campus_consent",
            campus_records: [
              {
                purpose: CAMPUS_CONSENT_PURPOSE,
                text_version: V2,
                source: "campus",
                given_at: GIVEN_AT,
                withdrawn_at: "2026-11-12T10:00:00.000Z",
              },
              {
                purpose: CAMPUS_CONSENT_PURPOSE,
                text_version: V2,
                source: "campus",
                given_at: "2026-11-14T10:00:00.000Z",
              },
            ],
          },
        },
      }),
      "noref reconsent",
    );
    expect(outcome(report, ID.noRef2)).toMatchObject({ action: "updated", consentRestored: true });
    expect(report.consentsRestored).toBe(1);
    const [counts] = await sql<{ imported: number; moves: number }[]>`
      SELECT (SELECT count(*)::int FROM worker_consents
               WHERE worker_id = ${worker.id}::uuid AND revoked_at IS NULL
                 AND starts_with(consent_version, 'campus_import:')) AS imported,
             (SELECT count(*)::int FROM student_move_consents
               WHERE worker_id = ${worker.id}::uuid AND withdrawn_at IS NULL) AS moves`;
    expect(counts).toEqual({ imported: 1, moves: 1 });
    // The same export again restores nothing more.
    const again = await run(
      students({
        noRef2: {
          city: "Pune",
          consent: {
            basis: "campus_consent",
            campus_records: [
              {
                purpose: CAMPUS_CONSENT_PURPOSE,
                text_version: V2,
                given_at: GIVEN_AT,
                withdrawn_at: "2026-11-12T10:00:00.000Z",
              },
              {
                purpose: CAMPUS_CONSENT_PURPOSE,
                text_version: V2,
                given_at: "2026-11-14T10:00:00.000Z",
              },
            ],
          },
        },
      }),
      "noref reconsent again",
    );
    expect(again.consentsRestored).toBe(0);
  }, 60_000);

  it("Campus Q1: a later export carrying his ref links the student created without one", async () => {
    const report = await run(students({ noRef: { student_ref: REF.noRef } }), "noref link");
    expect(outcome(report, ID.noRef)).toMatchObject({ action: "updated", refLinked: true });
    expect(report.refsLinked).toBe(1);
    expect(await linkOf(PHONE.noRef)).toEqual([{ student_ref: REF.noRef, status: "active" }]);
    const worker = (await workerOnPhone(PHONE.noRef))!;
    const linked = await client.sql<{ payload: { worker_created: boolean } }[]>`
      SELECT payload FROM events
      WHERE event_name = 'worker.institute_linked' AND subject_id = ${worker.id}`;
    expect(linked.map((e) => e.payload.worker_created)).toEqual([false]);
    // Linked once: the same line again links nothing more.
    const again = await run(students({ noRef: { student_ref: REF.noRef } }), "noref link again");
    expect(again.refsLinked).toBe(0);
  }, 60_000);

  it("Campus Q1: once linked, a different or malformed ref is counted, changes nothing and fails nothing", async () => {
    const other = randomUUID();
    const changed = await run(
      students({ noRef: { student_ref: other, city: "Nashik" } }),
      "noref ref changed",
    );
    expect(outcome(changed, ID.noRef)).toMatchObject({ action: "updated", refMismatch: true });
    expect(changed.refsMismatched).toBe(1);
    expect(await linkOf(PHONE.noRef)).toEqual([{ student_ref: REF.noRef, status: "active" }]);
    const malformed = await run(
      students({ noRef: { student_ref: "not-a-uuid", city: "Thane" } }),
      "noref ref malformed",
    );
    expect(outcome(malformed, ID.noRef)).toMatchObject({ action: "updated", refMismatch: true });
    expect(await linkOf(PHONE.noRef)).toEqual([{ student_ref: REF.noRef, status: "active" }]);
  }, 60_000);

  it("review item 6: an RVM re-read refusal ends his link but never his Campus consent", async () => {
    const { sql } = client;
    const worker = (await workerOnPhone(PHONE.noRef))!;
    await links.unlinkStudent(REF.noRef, "consent_not_confirmed", CTX);
    expect(await linkOf(PHONE.noRef)).toEqual([{ student_ref: REF.noRef, status: "withdrawn" }]);
    const [live] = await sql<{ imported: number; moves: number; revokedEvents: number }[]>`
      SELECT (SELECT count(*)::int FROM worker_consents
               WHERE worker_id = ${worker.id}::uuid AND revoked_at IS NULL
                 AND starts_with(consent_version, 'campus_import:')) AS imported,
             (SELECT count(*)::int FROM student_move_consents
               WHERE worker_id = ${worker.id}::uuid AND withdrawn_at IS NULL) AS moves,
             (SELECT count(*)::int FROM events
               WHERE event_name = 'consent.revoked' AND subject_id = ${worker.id}) AS "revokedEvents"`;
    expect(live).toEqual({ imported: 1, moves: 1, revokedEvents: 0 });
  }, 60_000);

  it("--rollback of the first run removes the worker it created, who never signed in", async () => {
    const report = await rollbackStudentImport(client.db, firstBatch, events);
    // fresh and the two students created without a ref: none of them ever signed in.
    expect(report.removed).toBe(3);
    expect(await workerOnPhone(PHONE.fresh)).toBeUndefined();
    expect(await workerOnPhone(PHONE.noRef)).toBeUndefined();
    expect(await workerOnPhone(PHONE.noRef2)).toBeUndefined();
    expect(report.notReverted).toContain(existingWorker);
  }, 60_000);
});

/**
 * The security review of #3204 B2: no withdrawn consent is ever acted on again, from either side,
 * and nothing is written onto a worker who is suspended.
 */
describe.skipIf(!RUN)("#3204 B2 — a withdrawn consent is never acted on again", () => {
  let client!: DbClient;
  let pii!: PiiCryptoService;
  let links!: InstituteLinkService;
  let moves!: StudentMoveConsentRepository;
  const T = randomUUID().slice(0, 8);
  const ID = {
    student: `b2s-st-${T}`,
    oldApp: `b2s-old-${T}`,
    suspended: `b2s-sus-${T}`,
    ownRevoked: `b2s-own-${T}`,
    pinReset: `b2s-pin-${T}`,
  };
  const PHONE = {
    student: phone10(),
    oldApp: phone10(),
    suspended: phone10(),
    ownRevoked: phone10(),
    pinReset: phone10(),
  };
  const REF = randomUUID();
  const created: string[] = [];
  const batches: string[] = [];
  let student = "";

  const consentAt = (given: string) => ({
    basis: "campus_consent",
    campus_records: [{ purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: given }],
  });
  const line = (id: keyof typeof ID, over: Record<string, unknown> = {}) =>
    syntheticStudent(ID[id], PHONE[id], {
      rvm: PAID_CURRENT_RVM,
      student_ref: id === "student" ? REF : randomUUID(),
      consent: consentAt(GIVEN_AT),
      form: { role_kind: "cnc_turner", skills: [{ skill_id: TURNER, learned: "course" }] },
      ...over,
    });
  async function run(
    lines: Record<string, unknown>[],
    label: string,
    generatedAt?: string,
    now?: Date,
  ) {
    const bundle = await readCampusStudentBundle(
      await writeSyntheticBundle({ students: lines, ...(generatedAt ? { generatedAt } : {}) }),
      TEST_PASSPHRASE,
    );
    const report = await importCampusStudents(client.db, pii, bundle, {
      apply: true,
      events: new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never),
      batchLabel: `${label} ${T}`,
      since: false,
      postingEnabled: ALL,
      ...(now ? { now } : {}),
    });
    batches.push(report.batchId!);
    return report;
  }
  const outcome = (r: Awaited<ReturnType<typeof run>>, id: string) =>
    r.students.find((s) => s.sourceId === id)!;
  const liveCampusRows = async (workerId: string) =>
    (
      await client.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM student_move_consents
        WHERE worker_id = ${workerId}::uuid AND withdrawn_at IS NULL
          AND starts_with(text_version, 'campus_form_consent_')`
    )[0]!.n;
  const liveImportedRows = async (workerId: string) =>
    (
      await client.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM worker_consents
        WHERE worker_id = ${workerId}::uuid AND revoked_at IS NULL
          AND starts_with(consent_version, 'campus_import:')`
    )[0]!.n;
  /** A Campus consent time 1 s after his last recorded revocation, and a run 1 s after that. */
  async function justAfterRevocation(workerId: string): Promise<{ given: string; runAt: Date }> {
    const [r] = await client.sql<{ at: string | Date }[]>`
      SELECT max(revoked_at) AS at FROM worker_consents WHERE worker_id = ${workerId}::uuid`;
    const givenMs = new Date(r!.at).getTime() + 1000;
    return { given: new Date(givenMs).toISOString(), runAt: new Date(givenMs + 1000) };
  }
  async function worker(phone: string, status: string): Promise<string> {
    const e164 = `+91${phone}`;
    const [w] = await client.sql<{ id: string }[]>`
      INSERT INTO workers (phone_e164, phone_hash, status)
      VALUES (${pii.encrypt(e164)}, ${pii.hashPhone(e164)}, ${status}) RETURNING id`;
    created.push(w!.id);
    return w!.id;
  }

  beforeAll(async () => {
    assertLocalDatabase(DATABASE_URL);
    client = createDbClient(DATABASE_URL, { max: 2 });
    pii = new PiiCryptoService({
      PII_HASH_PEPPER: `campus-consent-review-pepper-${T}`,
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 6).toString("base64"),
      PIN_PEPPER: "campus-consent-review-pin",
    } as never);
    const events = new EventsService(new EventsRepository(client.db), {
      NODE_ENV: "test",
    } as never);
    links = new InstituteLinkService(
      new InstituteLinkRepository(client.db),
      new WorkersRepository(client.db),
      {} as unknown as RvmStudentApiClient,
      pii,
      events,
      { RVM_CONSENT_RECHECK_SECONDS: 300 } as never,
    );
    moves = new StudentMoveConsentRepository(client.db);
    await client.sql`
      INSERT INTO skill (skill_id, label_en, domain_id, source, status, kind, industry_id)
      VALUES (${TURNER}, 'CNC Turner', 'cnc-machining', 'rvm', 'active', 'match_skill', ${INDUSTRY})
      ON CONFLICT (skill_id) DO NOTHING`;
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      const { sql } = client;
      for (const id of created) await sql`DELETE FROM workers WHERE id = ${id}::uuid`;
      for (const b of batches) {
        await sql`DELETE FROM student_import_rows WHERE batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_subjects WHERE first_batch_id = ${b}::uuid OR last_batch_id = ${b}::uuid`;
        await sql`DELETE FROM student_import_batches WHERE id = ${b}::uuid`;
      }
    } finally {
      await client.sql.end({ timeout: 5 });
    }
  });

  it("withdrawn on Campus, then agreed in the app: he moves on the app consent, never on the old Campus one", async () => {
    const first = await run([line("student")], "review created");
    student = outcome(first, ID.student).workerId!;
    created.push(student);
    await links.unlinkStudent(REF, "campus_request", CTX);
    await moves.record({
      workerId: student,
      textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      ipHash: null,
      userAgent: null,
    });
    const again = await run([line("student", { city: "Nashik" })], "review app consent");
    expect(outcome(again, ID.student).action).toBe("updated");
    // The withdrawn Campus consent was not recorded again.
    expect(await liveCampusRows(student)).toBe(0);
  }, 60_000);

  it("a new consent on Campus moves him again, and a second Campus withdrawal still reaches it", async () => {
    // Given just after his recorded withdrawal, and never later than the run (a future consent
    // is not believed): both times are taken from the database's own record.
    const { given, runAt } = await justAfterRevocation(student);
    await run(
      [line("student", { city: "Pune", consent: consentAt(given) })],
      "review re-consent",
      runAt.toISOString(),
      runAt,
    );
    expect(await liveCampusRows(student)).toBe(1);
    // His imported consent row is back, with its own consent.accepted (#3204 re-consent gap).
    expect(await liveImportedRows(student)).toBe(1);
    const accepted = await client.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events e
      JOIN worker_consents wc ON wc.id = e.subject_id
      WHERE e.event_name = 'consent.accepted' AND wc.worker_id = ${student}::uuid
        AND wc.revoked_at IS NULL`;
    expect(accepted[0]!.n).toBe(1);
    // The link ended at the first withdrawal; Campus's second withdrawal must still land.
    await links.unlinkStudent(REF, "campus_request", CTX);
    expect(await liveCampusRows(student)).toBe(0);
    expect(await liveImportedRows(student)).toBe(0);
  }, 60_000);

  it("once he has signed in, a newer Campus consent never restores the imported row (his own withdrawal or under-18 answer revokes the same row)", async () => {
    const first = await run([line("ownRevoked")], "review own created");
    const w = outcome(first, ID.ownRevoked).workerId!;
    created.push(w);
    // He signed in (activated), then withdrew on BadaBhai or answered under 18: either revokes the
    // imported row IN PLACE, exactly as a Campus withdrawal would (security review, B1).
    await client.sql`UPDATE workers SET status = 'active' WHERE id = ${w}::uuid`;
    await client.sql`
      UPDATE worker_consents SET revoked_at = now()
      WHERE worker_id = ${w}::uuid AND starts_with(consent_version, 'campus_import:')`;
    const { given, runAt } = await justAfterRevocation(w);
    const report = await run(
      [line("ownRevoked", { city: "Pune", consent: consentAt(given) })],
      "review own reconsent",
      runAt.toISOString(),
      runAt,
    );
    expect(outcome(report, ID.ownRevoked).consentRestored).toBeUndefined();
    expect(report.consentsRestored).toBe(0);
    const [latest] = await client.sql<{ consent_version: string; revoked: boolean }[]>`
      SELECT consent_version, revoked_at IS NOT NULL AS revoked FROM worker_consents
      WHERE worker_id = ${w}::uuid ORDER BY accepted_at DESC LIMIT 1`;
    expect(latest!.revoked).toBe(true);
    expect(latest!.consent_version.startsWith("campus_import:")).toBe(true);
    expect(await liveImportedRows(w)).toBe(0);
  }, 60_000);

  it("a PIN reset gives a pending student a session: his own revocation is never restored over", async () => {
    const first = await run([line("pinReset")], "review pin created");
    const w = outcome(first, ID.pinReset).workerId!;
    created.push(w);
    // Forgot-PIN on a pending account: a PIN is written and a session minted, the row stays
    // pending; he then answers under 18 (or withdraws), revoking the imported row in place.
    await client.sql`
      INSERT INTO worker_credentials (worker_id, pin_hash) VALUES (${w}::uuid, 'test-pin-hash')`;
    await client.sql`
      UPDATE worker_consents SET revoked_at = now()
      WHERE worker_id = ${w}::uuid AND starts_with(consent_version, 'campus_import:')`;
    const { given, runAt } = await justAfterRevocation(w);
    const report = await run(
      [line("pinReset", { city: "Pune", consent: consentAt(given) })],
      "review pin reconsent",
      runAt.toISOString(),
      runAt,
    );
    expect(report.consentsRestored).toBe(0);
    expect(await liveImportedRows(w)).toBe(0);
  }, 60_000);

  it("a 3 Dec student who withdrew in the app is not moved on an older Campus consent", async () => {
    const w = await worker(PHONE.oldApp, "active");
    await moves.record({
      workerId: w,
      textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      ipHash: null,
      userAgent: null,
    });
    await moves.withdraw(w);
    const report = await run([line("oldApp")], "review old app withdrawal");
    expect(outcome(report, ID.oldApp)).toMatchObject({
      action: "held",
      reason: "awaiting_consent",
    });
    expect(await liveCampusRows(w)).toBe(0);
  }, 60_000);

  it("nothing is written onto a suspended worker, Campus consent or not", async () => {
    const w = await worker(PHONE.suspended, "suspended");
    const report = await run([line("suspended")], "review suspended");
    expect(outcome(report, ID.suspended)).toMatchObject({
      action: "failed",
      reason: "worker_unavailable",
    });
    expect(await liveCampusRows(w)).toBe(0);
    const [skills] = await client.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM worker_skill WHERE worker_id = ${w}::uuid`;
    expect(skills!.n).toBe(0);
  }, 60_000);
});
