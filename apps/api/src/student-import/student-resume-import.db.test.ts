import "reflect-metadata";
import { rm } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  createDbClient,
  events,
  studentImportBatches,
  studentMoveConsents,
  studentResumeImports,
  workerResumeImports,
  workers,
  type DbClient,
} from "@badabhai/db";

import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { CampusResumeParseKickService } from "../profiling/resume-import/campus-resume-parse-kick.service";
import { readCampusStudentBundle, type CampusStudentBundle } from "./campus-student-bundle";
import type { StudentOutcome } from "./import-campus-students";
import { importStudentResumes, type ResumeStepDeps } from "./import-student-resumes";
import {
  fakePdf,
  syntheticStudent,
  TEST_PASSPHRASE,
  writeSyntheticBundle,
} from "./student-bundle.test-support";

/**
 * #3125 item 4 — DB gate: a moved student's own Campus résumé becomes HIS résumé import, against
 * real Postgres (migrations 0182, 0203, 0204 and the résumé-import table), with the real
 * EventsService (envelope validation, a UUID correlation id) and a recording storage upload.
 *
 *   - imported once, as `worker_resume_import` (uploaded) + `student_resume_imports`, with the
 *     same `profile.resume_imported` event his own upload writes (system actor);
 *   - a second run imports nothing (`resume_already_imported`);
 *   - his own résumé import is kept (`resume_own_kept`), a withdrawn consent writes nothing,
 *     the switch off writes nothing, a dry run writes nothing, a .doc is skipped;
 *   - the API's kick claims and queues each due parse once, never for a withdrawn student.
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

const W = {
  fresh: "00000000-0000-4000-8000-00000003125a",
  own: "00000000-0000-4000-8000-00000003125b",
  withdrawn: "00000000-0000-4000-8000-00000003125c",
  doc: "00000000-0000-4000-8000-00000003125d",
} as const;
const ALL = Object.values(W);

describe.skipIf(!RUN)("student résumé import (#3125 item 4, migration 0204)", () => {
  let client!: DbClient;
  let bundle!: CampusStudentBundle;
  let dir!: string;
  let batchId!: string;
  let eventsService!: EventsService;
  const uploads: { key: string; bytes: Buffer; type: string; bucket: string }[] = [];

  const deps = (over: Partial<ResumeStepDeps> = {}): ResumeStepDeps => ({
    enabled: true,
    bucket: "resume-uploads-test",
    maxBytes: 10 * 1024 * 1024,
    upload: async (key, bytes, type, bucket) => {
      uploads.push({ key, bytes, type, bucket });
    },
    events: eventsService,
    ...over,
  });

  const outcome = (sourceId: string, workerId: string): StudentOutcome => ({
    sourceId,
    candidateType: "rvm",
    action: "linked",
    reason: null,
    workerId,
    fieldsWritten: [],
  });
  const outcomes = (): StudentOutcome[] => [
    outcome("cand-fresh", W.fresh),
    outcome("cand-own", W.own),
    outcome("cand-withdrawn", W.withdrawn),
    outcome("cand-doc", W.doc),
  ];

  async function importsOf(workerId: string) {
    return client.db
      .select()
      .from(workerResumeImports)
      .where(eq(workerResumeImports.workerId, workerId));
  }

  async function cleanup() {
    await client.db.delete(events).where(inArray(events.subjectId, ALL));
    await client.db.delete(workers).where(inArray(workers.id, ALL));
  }

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL, { max: 2 });
    eventsService = new EventsService(new EventsRepository(client.db), {
      NODE_ENV: "test",
    } as never);
    await cleanup();
    for (const id of ALL) {
      await client.db.insert(workers).values({
        id,
        phoneE164: `v1.student-resume-db-test-${id}`,
        phoneHash: `student-resume-db-test-${id}`,
        status: "active" as const,
      });
      await client.db.insert(studentMoveConsents).values({
        workerId: id,
        textVersion: "student_move_v1",
        ...(id === W.withdrawn ? { withdrawnAt: new Date(Date.now() + 1_000) } : {}),
      });
    }
    // His own résumé import, uploaded in the app before the move.
    await client.db.insert(workerResumeImports).values({
      workerId: W.own,
      storageKey: `resume-uploads/${W.own}/00000000-0000-4000-8000-000000000001.pdf`,
      mime: "application/pdf",
      byteSize: 1234,
    });
    const [batch] = await client.db
      .insert(studentImportBatches)
      .values({ source: "campus", label: "db-test 3125 résumés", status: "running" })
      .returning({ id: studentImportBatches.id });
    batchId = batch!.id;

    const pdf = (label: string) => ({ bytes: fakePdf(label), contentType: "application/pdf" });
    dir = await writeSyntheticBundle({
      students: [
        syntheticStudent("cand-fresh", "9876500011"),
        syntheticStudent("cand-own", "9876500012"),
        syntheticStudent("cand-withdrawn", "9876500013"),
        syntheticStudent("cand-doc", "9876500014"),
      ],
      resumes: {
        "cand-fresh": pdf("fresh"),
        "cand-own": pdf("own"),
        "cand-withdrawn": pdf("withdrawn"),
        "cand-doc": { bytes: fakePdf("doc"), contentType: "application/msword" },
      },
    });
    bundle = await readCampusStudentBundle(dir, TEST_PASSPHRASE);
  });

  afterAll(async () => {
    await cleanup();
    if (batchId) {
      await client.db.delete(studentImportBatches).where(eq(studentImportBatches.id, batchId));
    }
    await rm(dir, { recursive: true, force: true });
    await client.sql.end();
  });

  beforeEach(() => {
    expect(RUN).toBe(true);
  });

  it("the switch off writes nothing and counts every résumé", async () => {
    const out = await importStudentResumes(
      client.db,
      bundle,
      outcomes(),
      deps({ enabled: false }),
      {
        apply: true,
        batchId,
      },
    );
    expect(out.counts.resume_switch_off).toBe(4);
    expect(uploads).toEqual([]);
    expect(await importsOf(W.fresh)).toEqual([]);
  });

  it("a dry run plans without writing", async () => {
    const out = await importStudentResumes(client.db, bundle, outcomes(), deps(), {
      apply: false,
      batchId: null,
    });
    expect(out.counts).toMatchObject({
      resume_imported: 2, // fresh + withdrawn (the consent is re-read only on the write)
      resume_own_kept: 1,
      resume_skipped: 1,
    });
    expect(uploads).toEqual([]);
    expect(await importsOf(W.fresh)).toEqual([]);
  });

  it("imports the résumé once, as his own résumé import, with the same event as his upload", async () => {
    const out = await importStudentResumes(client.db, bundle, outcomes(), deps(), {
      apply: true,
      batchId,
    });
    expect(out.counts).toMatchObject({
      resume_imported: 1,
      resume_own_kept: 1,
      resume_skipped: 1, // the .doc
      resume_failed: 1, // the withdrawn consent
    });

    const [row] = await importsOf(W.fresh);
    expect(row).toMatchObject({ status: "uploaded", mime: "application/pdf" });
    expect(row!.storageKey).toMatch(new RegExp(`^resume-uploads/${W.fresh}/[0-9a-f-]{36}\\.pdf$`));
    expect(row!.byteSize).toBe(fakePdf("fresh").length);

    const fresh = uploads.find((u) => u.key === row!.storageKey)!;
    expect(fresh.bytes.equals(fakePdf("fresh"))).toBe(true);
    expect(fresh).toMatchObject({ type: "application/pdf", bucket: "resume-uploads-test" });

    const [link] = await client.db
      .select()
      .from(studentResumeImports)
      .where(eq(studentResumeImports.workerId, W.fresh));
    expect(link).toMatchObject({ importId: row!.id, sourceId: "cand-fresh", batchId });
    expect(link!.parseRequestedAt).toBeNull();

    const [event] = await client.db
      .select()
      .from(events)
      .where(and(eq(events.subjectId, W.fresh), eq(events.eventName, "profile.resume_imported")));
    expect(event).toMatchObject({ actorType: "system", eventVersion: 1 });
    expect(event!.payload).toEqual({
      worker_id: W.fresh,
      import_id: row!.id,
      mime: "application/pdf",
      byte_size: fakePdf("fresh").length,
    });

    // His own import is untouched; the withdrawn and the .doc students got no row.
    expect(await importsOf(W.own)).toHaveLength(1);
    expect(await importsOf(W.withdrawn)).toEqual([]);
    expect(await importsOf(W.doc)).toEqual([]);
  });

  it("a second run imports nothing more", async () => {
    const before = uploads.length;
    const out = await importStudentResumes(client.db, bundle, outcomes(), deps(), {
      apply: true,
      batchId,
    });
    expect(out.counts.resume_already_imported).toBe(1);
    expect(out.counts.resume_imported).toBe(0);
    expect(await importsOf(W.fresh)).toHaveLength(1);
    // Only the withdrawn student is tried again (and refused again).
    expect(uploads.length - before).toBe(1);
  });

  it("the API's kick queues each due parse once, never for a withdrawn student", async () => {
    const added: { name: string; data: { importId: string; workerId: string } }[] = [];
    const queue = {
      add: async (name: string, data: { importId: string; workerId: string }) => {
        added.push({ name, data });
      },
    };
    const kick = new CampusResumeParseKickService(client.db, queue as never, {
      STUDENT_RESUME_IMPORT_ENABLED: true,
    });
    const [row] = await importsOf(W.fresh);

    await kick.kick();
    const ours = () => added.filter((a) => ALL.includes(a.data.workerId as (typeof ALL)[number]));
    expect(ours()).toEqual([
      { name: "parse", data: expect.objectContaining({ importId: row!.id, workerId: W.fresh }) },
    ]);
    const [link] = await client.db
      .select()
      .from(studentResumeImports)
      .where(eq(studentResumeImports.workerId, W.fresh));
    expect(link!.parseRequestedAt).not.toBeNull();

    await kick.kick();
    expect(ours()).toHaveLength(1);

    const off = new CampusResumeParseKickService(client.db, queue as never, {
      STUDENT_RESUME_IMPORT_ENABLED: false,
    });
    expect(await off.kick()).toBe(0);
  });

  it("a refused enqueue releases the claim for the next tick", async () => {
    await client.db
      .update(studentResumeImports)
      .set({ parseRequestedAt: null })
      .where(eq(studentResumeImports.workerId, W.fresh));
    const failing = new CampusResumeParseKickService(
      client.db,
      {
        add: async () => {
          throw new Error("redis down");
        },
      } as never,
      { STUDENT_RESUME_IMPORT_ENABLED: true },
    );
    await failing.kick();
    const [link] = await client.db
      .select()
      .from(studentResumeImports)
      .where(eq(studentResumeImports.workerId, W.fresh));
    expect(link!.parseRequestedAt).toBeNull();
  });
});
