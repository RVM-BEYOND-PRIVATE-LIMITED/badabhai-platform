import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadServerConfig, type ServerConfig } from "@badabhai/config";
import { createDbClient, type DbClient } from "@badabhai/db";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { OnlineInterviewsRepository } from "./online-interviews.repository";
import { OnlineInterviewsService } from "./online-interviews.service";

/**
 * #3227 — online interviews for Campus students against real Postgres (migration 0207).
 *
 *   RUN_DB_TESTS=1 pnpm --filter @badabhai/api test online-interviews.db
 *
 * What only a real database proves, through the REAL repository, events and service (Google, the
 * mailer and the calendar faked):
 *  - the posting must be the tenant's own company posting (`findOwnedJobRef`), and the worker must
 *    have APPLIED to it;
 *  - only an ACTIVE Campus student with a stored email may have one;
 *  - one row per application: a reschedule moves it and keeps the Meet space, a cancel marks it,
 *    a new schedule revives it;
 *  - the student email is stored encrypted + hashed, replaced on a change, with one event;
 *  - the worker's deletion cascades both tables;
 *  - the CHECKs refuse a bad status, a bad duration and a cancelled row without its time.
 */
const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

describe.skipIf(!RUN)(
  "online interviews for Campus students (#3227) — against real Postgres",
  () => {
    let client: DbClient;
    let repo: OnlineInterviewsRepository;
    let pii: PiiCryptoService;
    let service: OnlineInterviewsService;
    const T = randomUUID().slice(0, 8);
    const CTX = { correlationId: randomUUID(), requestId: `online-interviews-db-${T}` };
    const payers: string[] = [];
    const workers: string[] = [];
    const postings: string[] = [];
    let spaceSeq = 0;
    const meet = {
      configured: true,
      organizerEmail: "interviews@fake-domain.test",
      createSpace: vi.fn(async () => {
        spaceSeq += 1;
        return {
          name: `spaces/db${spaceSeq}`,
          meetingUri: `https://meet.google.com/db-${spaceSeq}`,
          meetingCode: "x",
        };
      }),
      addMember: vi.fn(async () => true),
      listConferenceRecords: vi.fn(async () => []),
      listRecordings: vi.fn(async () => []),
    };
    const mailer = {
      sendToStudent: vi.fn(async () => true),
      sendToCompany: vi.fn(async () => true),
    };
    const calendar = { upsert: vi.fn(async () => false), cancel: vi.fn(async () => false) };

    const payer = async (): Promise<string> => {
      const id = randomUUID();
      payers.push(id);
      await client.sql`
      INSERT INTO payers (id, role, email_enc, email_hash, org_name_enc, status)
      VALUES (${id}::uuid, 'employer', ${pii.encrypt(`hr-${T}@fake.test`)}, ${`hash:3227-${T}-${id}`},
              ${pii.encrypt("Fake Industries")}, 'active')`;
      return id;
    };

    const posting = async (owner: string): Promise<string> => {
      const id = randomUUID();
      postings.push(id);
      await client.sql`
      INSERT INTO job_postings (id, created_by, payer_id, org_label, role_title, vacancy_band, status)
      VALUES (${id}::uuid, ${owner}::uuid, ${owner}::uuid, 'Fake Industries', 'CNC Operator', '1', 'open')`;
      return id;
    };

    const worker = async (link: "active" | "withdrawn" | "none" = "active"): Promise<string> => {
      const [w] = await client.sql<{ id: string }[]>`
      INSERT INTO workers (phone_e164, phone_hash, status)
      VALUES (${`enc-3227-${T}-${randomUUID()}`}, ${`hash-3227-${T}-${randomUUID()}`}, 'active')
      RETURNING id`;
      workers.push(w!.id);
      if (link !== "none") {
        await client.sql`
        INSERT INTO worker_institute_links (worker_id, institute_code, student_ref, status, synced_at, withdrawn_at)
        VALUES (${w!.id}::uuid, 'rvm', ${randomUUID()}, ${link}, now(),
                ${link === "withdrawn" ? new Date().toISOString() : null}::timestamptz)`;
      }
      return w!.id;
    };

    const apply = (workerId: string, postingId: string) =>
      client.sql`INSERT INTO applications (worker_id, job_posting_id, action) VALUES (${workerId}::uuid, ${postingId}::uuid, 'applied')`;

    const interviewOf = (workerId: string) =>
      client.sql<
        {
          status: string;
          meet_space_name: string | null;
          interview_at: Date;
          cancelled_at: Date | null;
          scheduled_by: string;
        }[]
      >`
      SELECT status, meet_space_name, interview_at, cancelled_at, scheduled_by FROM online_interviews WHERE worker_id = ${workerId}::uuid`;

    const eventsOf = (name: string, workerId: string) =>
      client.sql<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM events WHERE event_name = ${name} AND payload->>'worker_id' = ${workerId}`;

    const future = (days: number) => new Date(Date.now() + days * 86_400_000);

    beforeAll(async () => {
      client = createDbClient(DATABASE_URL, { max: 4 });
      const config = { ...loadServerConfig({ NODE_ENV: "test" }) } as ServerConfig;
      pii = new PiiCryptoService(config);
      const events = new EventsService(new EventsRepository(client.db), config);
      repo = new OnlineInterviewsRepository(client.db);
      const rollout = { isEnabledFor: async () => true, isLiveForServiceCaller: () => true };
      const tenancy = { resolve: async (id: string) => ({ actorPayerId: id, tenantKey: id }) };
      const payersRepo = {
        findById: async (id: string) =>
          (
            await client.sql<{ org_name_enc: string; email_enc: string | null }[]>`
          SELECT org_name_enc, email_enc FROM payers WHERE id = ${id}::uuid`
          ).map((r) => ({
            orgNameEnc: r.org_name_enc,
            emailEnc: r.email_enc,
          }))[0],
      };
      service = new OnlineInterviewsService(
        repo,
        rollout as never,
        tenancy as never,
        payersRepo as never,
        pii,
        events,
        meet as never,
        calendar as never,
        mailer as never,
      );
    });

    afterAll(async () => {
      if (!client) return;
      try {
        const { sql } = client;
        await sql`DELETE FROM events WHERE correlation_id = ${CTX.correlationId}::uuid`;
        for (const id of workers) {
          await sql`DELETE FROM online_interviews WHERE worker_id = ${id}::uuid`;
          await sql`DELETE FROM worker_institute_emails WHERE worker_id = ${id}::uuid`;
          await sql`DELETE FROM applications WHERE worker_id = ${id}::uuid`;
          await sql`DELETE FROM worker_institute_links WHERE worker_id = ${id}::uuid`;
          await sql`DELETE FROM workers WHERE id = ${id}::uuid`;
        }
        for (const id of postings) await sql`DELETE FROM job_postings WHERE id = ${id}::uuid`;
        for (const id of payers) await sql`DELETE FROM payers WHERE id = ${id}::uuid`;
      } finally {
        await client.sql.end({ timeout: 5 });
      }
    });

    it(
      "the student email: stored encrypted + hashed, replaced on change with one event each, unchanged writes nothing",
      { timeout: 30_000 },
      async () => {
        const w = await worker();
        await service.recordStudentEmail(w, "Student@Fake.test", "campus_application", CTX);
        await service.recordStudentEmail(w, "student@fake.test", "campus_application", CTX);
        const [row] = await client.sql<{ email_enc: string; email_hash: string; source: string }[]>`
      SELECT email_enc, email_hash, source FROM worker_institute_emails WHERE worker_id = ${w}::uuid`;
        expect(row!.email_enc).not.toContain("@");
        expect(pii.decrypt(row!.email_enc)).toBe("student@fake.test");
        expect(row!.email_hash).toBe(pii.hmac("student@fake.test"));
        expect(await eventsOf("worker.institute_email_recorded", w)).toHaveLength(1);

        await service.recordStudentEmail(w, "new@fake.test", "student_import", CTX);
        expect(await eventsOf("worker.institute_email_recorded", w)).toHaveLength(2);
      },
    );

    it(
      "a company schedules, moves and cancels its Campus student's interview; one row, the same Meet space",
      { timeout: 30_000 },
      async () => {
        const owner = await payer();
        const p = await posting(owner);
        const w = await worker();
        await apply(w, p);
        await service.recordStudentEmail(w, "student-a@fake.test", "campus_application", CTX);
        const actor = { kind: "company" as const, actorPayerId: owner };

        const first = await service.schedule(
          actor,
          { postingId: p, workerId: w, interviewAt: future(2) },
          CTX,
        );
        expect(first.meeting_url).toMatch(/^https:\/\/meet\.google\.com\//);
        const [made] = await interviewOf(w);
        expect(made).toMatchObject({ status: "scheduled", scheduled_by: "company" });

        const spacesBefore = meet.createSpace.mock.calls.length;
        await service.schedule(actor, { postingId: p, workerId: w, interviewAt: future(3) }, CTX);
        expect(meet.createSpace.mock.calls.length).toBe(spacesBefore); // the space is kept
        const moved = await interviewOf(w);
        expect(moved).toHaveLength(1);
        expect(moved[0]!.meet_space_name).toBe(made!.meet_space_name);

        await service.cancel(actor, p, w, CTX);
        expect((await interviewOf(w))[0]).toMatchObject({ status: "cancelled" });
        expect((await interviewOf(w))[0]!.cancelled_at).not.toBeNull();

        // A new schedule revives the same row.
        await service.schedule(actor, { postingId: p, workerId: w, interviewAt: future(4) }, CTX);
        expect((await interviewOf(w))[0]).toMatchObject({
          status: "scheduled",
          cancelled_at: null,
        });

        const scheduled = await eventsOf("online_interview.scheduled", w);
        expect(scheduled.map((e) => e.payload.is_reschedule)).toEqual([false, true, false]);
        expect(await eventsOf("online_interview.cancelled", w)).toHaveLength(1);
      },
    );

    it(
      "another company's posting, a worker who did not apply, a withdrawn link and no email are all refused, nothing written",
      { timeout: 30_000 },
      async () => {
        const owner = await payer();
        const other = await payer();
        const p = await posting(owner);
        const at = future(2);

        const w1 = await worker();
        await apply(w1, p);
        await service.recordStudentEmail(w1, "s1@fake.test", "campus_application", CTX);
        await expect(
          service.schedule(
            { kind: "company", actorPayerId: other },
            { postingId: p, workerId: w1, interviewAt: at },
            CTX,
          ),
        ).rejects.toMatchObject({ status: 404 });

        const w2 = await worker(); // applied nowhere
        await service.recordStudentEmail(w2, "s2@fake.test", "campus_application", CTX);
        await expect(
          service.schedule(
            { kind: "company", actorPayerId: owner },
            { postingId: p, workerId: w2, interviewAt: at },
            CTX,
          ),
        ).rejects.toMatchObject({ status: 404 });

        const w3 = await worker("withdrawn");
        await apply(w3, p);
        await service.recordStudentEmail(w3, "s3@fake.test", "campus_application", CTX);
        await expect(
          service.schedule(
            { kind: "company", actorPayerId: owner },
            { postingId: p, workerId: w3, interviewAt: at },
            CTX,
          ),
        ).rejects.toMatchObject({ response: { code: "ONLINE_INTERVIEW_NOT_CAMPUS_STUDENT" } });

        const w4 = await worker(); // no email
        await apply(w4, p);
        await expect(
          service.schedule(
            { kind: "company", actorPayerId: owner },
            { postingId: p, workerId: w4, interviewAt: at },
            CTX,
          ),
        ).rejects.toMatchObject({ response: { code: "ONLINE_INTERVIEW_NO_STUDENT_EMAIL" } });

        for (const w of [w1, w2, w3, w4]) expect(await interviewOf(w)).toHaveLength(0);
      },
    );

    it(
      "an admin schedules for the owner company; the worker's deletion cascades both tables",
      { timeout: 30_000 },
      async () => {
        const owner = await payer();
        const p = await posting(owner);
        const w = await worker();
        await apply(w, p);
        await service.recordStudentEmail(w, "s5@fake.test", "student_import", CTX);
        await service.schedule(
          { kind: "admin", adminId: randomUUID() },
          { postingId: p, workerId: w, interviewAt: future(2) },
          CTX,
        );
        expect((await interviewOf(w))[0]).toMatchObject({ scheduled_by: "admin" });

        await client.sql`DELETE FROM applications WHERE worker_id = ${w}::uuid`;
        await client.sql`DELETE FROM worker_institute_links WHERE worker_id = ${w}::uuid`;
        await client.sql`DELETE FROM workers WHERE id = ${w}::uuid`;
        expect(await interviewOf(w)).toHaveLength(0);
        const [left] = await client.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM worker_institute_emails WHERE worker_id = ${w}::uuid`;
        expect(left!.n).toBe(0);
      },
    );

    it(
      "the CHECKs refuse a bad status, a bad duration and a cancelled row without its time",
      { timeout: 30_000 },
      async () => {
        const owner = await payer();
        const p = await posting(owner);
        const w = await worker();
        await apply(w, p);
        const [app] = await client.sql<
          { id: string }[]
        >`SELECT id FROM applications WHERE worker_id = ${w}::uuid`;
        const base = {
          application_id: app!.id,
          job_posting_id: p,
          payer_id: owner,
          worker_id: w,
          interview_at: future(2).toISOString(),
          scheduled_by: "company",
          scheduled_by_id: owner,
        };
        const tryRow = async (over: Record<string, unknown>) => {
          try {
            await client.sql`INSERT INTO online_interviews ${client.sql({ ...base, ...over })}`;
            return null;
          } catch (err) {
            return (err as { constraint_name?: string }).constraint_name;
          }
        };
        expect(await tryRow({ status: "maybe" })).toBe("online_interviews_status_chk");
        expect(await tryRow({ duration_minutes: 5 })).toBe("online_interviews_duration_chk");
        expect(await tryRow({ status: "cancelled" })).toBe("online_interviews_cancelled_chk");
        expect(await tryRow({ recording_status: "lost" })).toBe(
          "online_interviews_recording_status_chk",
        );
      },
    );
  },
);
