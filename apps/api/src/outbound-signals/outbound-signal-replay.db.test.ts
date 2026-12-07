import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConflictException } from "@nestjs/common";
import { createDbClient, type DbClient } from "@badabhai/db";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { OutboundSignalsAdminService } from "./outbound-signals-admin.service";
import { OutboundSignalsRepository } from "./outbound-signals.repository";
import { OUTBOUND_MAX_ATTEMPTS } from "./outbound-signals.sender";

/**
 * #2770 — the dead-letter list and the replay against a real Postgres (`outbound_signals`,
 * migration 0167; `audit_logs`; `events`).
 *
 * The unit suite proves the service SAYS the right thing. Only a database proves:
 *  - the list reads dead rows (and, asked, retrying ones) newest first, faceless, flags a dead row
 *    whose chain has moved on, and pages without skipping or repeating a row;
 *  - a replay resets the row to `pending`, due now, with 0 attempts — so the sweep's next claim
 *    TAKES it instead of giving it up as `abandoned` — and commits its `audit_logs` row (the admin,
 *    the reason, the failure and attempt count it died with) and its `admin.action_performed` event
 *    in the same transaction;
 *  - a repeat writes nothing more; a row that was never dead, and a superseded one, are refused.
 *
 * Fixtures are synthetic: a worker with a fake phone and hash, ids only in every payload.
 *
 * ── HOW TO RUN ────────────────────────────────────────────────────────────────
 *   RUN_DB_TESTS=1 pnpm --filter @badabhai/api exec vitest run outbound-signal-replay.db
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

const TAG = randomUUID().slice(0, 8);
const WORKER = randomUUID();
const ADMIN = randomUUID();
const POSTING = randomUUID();
const REASON = "RVM was down all night, sending it again";

/** The rows this file owns. */
const DEAD = randomUUID();
const DEAD_OLDER = randomUUID();
const SUPERSEDED = randomUUID();
const SUCCESSOR = randomUUID();
const RETRYING = randomUUID();
const DELIVERED = randomUUID();
const SIGNALS = [DEAD, DEAD_OLDER, SUPERSEDED, SUCCESSOR, RETRYING, DELIVERED];

describe.skipIf(!RUN)("outbound signal dead-letter + replay against Postgres (#2770)", () => {
  let client!: DbClient;
  let repo!: OutboundSignalsRepository;
  let service!: OutboundSignalsAdminService;
  const correlations: string[] = [];
  const clock = new Date(Date.now() + 60_000);

  const ctx = () => {
    const correlationId = randomUUID();
    correlations.push(correlationId);
    return { requestId: randomUUID(), correlationId };
  };

  async function insertSignal(input: {
    id: string;
    status: "pending" | "dead" | "delivered";
    attempts: number;
    failure: string | null;
    createdAt: Date;
    kind?: string;
    afterId?: string;
  }) {
    const payload: Record<string, string> = {
      posting_kind: "company_posting",
      posting_id: POSTING,
      worker_id: WORKER,
      stage: "selected",
      marked_on: "2026-12-01",
    };
    if (input.afterId !== undefined) payload.after_signal_id = input.afterId;
    const key = `rvm_selection_events:company_posting:${POSTING}:${WORKER}:selected:${input.id}`;
    const at = input.createdAt.toISOString();
    await client.sql`
      INSERT INTO outbound_signals (id, destination, kind, dedupe_key, worker_id, payload, status,
        attempts, next_attempt_at, delivered_at, last_failure, created_at, updated_at)
      VALUES (${input.id}::uuid, 'rvm_selection_events', ${input.kind ?? "applicant_selected"},
        ${key}, ${WORKER}::uuid, ${JSON.stringify(payload)}::jsonb, ${input.status},
        ${input.attempts}, ${at}::timestamptz,
        ${input.status === "delivered" ? at : null}::timestamptz,
        ${input.failure}, ${at}::timestamptz, ${at}::timestamptz)`;
  }

  async function signal(id: string) {
    const [row] = await client.sql<
      { status: string; attempts: number; last_failure: string | null; next_attempt_at: Date }[]
    >`SELECT status, attempts, last_failure, next_attempt_at FROM outbound_signals
      WHERE id = ${id}::uuid`;
    return row!;
  }

  async function audits(id: string) {
    return client.sql<
      { actor_type: string; actor_id: string; action: string; metadata: unknown }[]
    >`
      SELECT actor_type, actor_id, action, metadata FROM audit_logs
      WHERE entity_type = 'outbound_signal' AND entity_id = ${id}::uuid`;
  }

  async function events(id: string) {
    return client.sql<{ event_name: string; actor_id: string; payload: Record<string, unknown> }[]>`
      SELECT event_name, actor_id, payload FROM events
      WHERE event_name = 'admin.action_performed' AND payload->>'target_id' = ${id}`;
  }

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL, { max: 4 });
    repo = new OutboundSignalsRepository(client.db);
    const eventsService = new EventsService(new EventsRepository(client.db), {
      NODE_ENV: "test",
    } as never);
    service = new OutboundSignalsAdminService(
      repo,
      eventsService,
      { ADMIN_OUTBOUND_SIGNALS_ENABLED: true },
      () => clock,
    );
    await client.sql`
      INSERT INTO workers (id, phone_e164, phone_hash, status)
      VALUES (${WORKER}::uuid, ${`enc:replay-${TAG}`}, ${`hash:replay-${TAG}`}, 'active')`;
    // Far in the future, so this file's rows sort first in every list it reads.
    const base = Date.UTC(2099, 0, 1);
    const at = (minutes: number) => new Date(base + minutes * 60_000);
    await insertSignal({
      id: DEAD_OLDER,
      status: "dead",
      attempts: 3,
      failure: "rejected",
      createdAt: at(1),
    });
    await insertSignal({
      id: DELIVERED,
      status: "delivered",
      attempts: 1,
      failure: null,
      createdAt: at(2),
    });
    await insertSignal({
      id: SUPERSEDED,
      status: "dead",
      attempts: OUTBOUND_MAX_ATTEMPTS,
      failure: "timeout",
      createdAt: at(3),
    });
    await insertSignal({
      id: SUCCESSOR,
      status: "delivered",
      attempts: 1,
      failure: null,
      createdAt: at(4),
      kind: "applicant_mark_withdrawn",
      afterId: SUPERSEDED,
    });
    await insertSignal({
      id: RETRYING,
      status: "pending",
      attempts: 2,
      failure: "network",
      createdAt: at(5),
    });
    await insertSignal({
      id: DEAD,
      status: "dead",
      attempts: OUTBOUND_MAX_ATTEMPTS,
      failure: "timeout",
      createdAt: at(6),
    });
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    const { sql } = client;
    await sql`DELETE FROM audit_logs WHERE entity_type = 'outbound_signal' AND entity_id = ANY(${SIGNALS}::uuid[])`;
    if (correlations.length > 0) {
      await sql`DELETE FROM events WHERE correlation_id = ANY(${correlations}::uuid[])`;
    }
    await sql`DELETE FROM outbound_signals WHERE worker_id = ${WORKER}::uuid`;
    await sql`DELETE FROM workers WHERE id = ${WORKER}::uuid`;
    await sql.end({ timeout: 5 });
  });

  it("lists dead rows newest first, faceless, flagging the one whose chain moved on", async () => {
    const page = await service.list({ state: "dead", worker_id: WORKER, limit: 50 });
    expect(page.items.map((i) => i.id)).toEqual([DEAD, SUPERSEDED, DEAD_OLDER]);
    const dead = page.items[0]!;
    expect(dead).toMatchObject({
      kind: "applicant_selected",
      worker_id: WORKER,
      posting_kind: "company_posting",
      posting_id: POSTING,
      stage: "selected",
      status: "dead",
      attempts: OUTBOUND_MAX_ATTEMPTS,
      last_failure: "timeout",
      next_attempt_at: null,
      replayable: true,
    });
    expect(Object.keys(dead)).not.toContain("payload");
    expect(page.items[1]!.replayable).toBe(false);
  });

  it("lists retrying rows when asked, and filters by failure", async () => {
    const retrying = await service.list({ state: "retrying", worker_id: WORKER, limit: 50 });
    expect(retrying.items.map((i) => i.id)).toEqual([RETRYING]);
    const rejected = await service.list({
      state: "dead",
      worker_id: WORKER,
      failure: "rejected",
      limit: 50,
    });
    expect(rejected.items.map((i) => i.id)).toEqual([DEAD_OLDER]);
  });

  it("pages one row at a time without skipping or repeating", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 5; i += 1) {
      const page = await service.list({
        state: "dead",
        worker_id: WORKER,
        limit: 1,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      seen.push(...page.items.map((x) => x.id));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual([DEAD, SUPERSEDED, DEAD_OLDER]);
  });

  it("refuses a row that is not dead, and a superseded one, writing nothing", async () => {
    for (const [id, reason] of [
      [DELIVERED, "signal_not_dead"],
      [RETRYING, "signal_not_dead"],
      [SUPERSEDED, "signal_superseded"],
    ] as const) {
      const err = await service.replay(ADMIN, id, REASON, ctx()).catch((e: unknown) => e);
      expect(err, id).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({ reason });
      expect(await audits(id)).toHaveLength(0);
      expect(await events(id)).toHaveLength(0);
    }
    expect((await signal(SUPERSEDED)).status).toBe("dead");
  });

  it("replays a dead row: pending, due now, 0 attempts, one audit row, one event", async () => {
    const out = await service.replay(ADMIN, DEAD, REASON, ctx());
    expect(out.outcome).toBe("replayed");
    expect(out.signal).toMatchObject({ id: DEAD, status: "pending", attempts: 0 });

    const row = await signal(DEAD);
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(0);
    expect(new Date(row.next_attempt_at).getTime()).toBe(clock.getTime());

    const audit = await audits(DEAD);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_type: "admin",
      actor_id: ADMIN,
      action: "outbound_signal_replayed",
      metadata: {
        reason_text: REASON,
        kind: "applicant_selected",
        status_before: "dead",
        failure_before: "timeout",
        attempts_before: OUTBOUND_MAX_ATTEMPTS,
      },
    });

    const emitted = await events(DEAD);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ actor_id: ADMIN });
    expect(emitted[0]!.payload).toEqual({
      admin_id: ADMIN,
      action_code: "outbound_signal_replayed",
      target_type: "outbound_signal",
      target_id: DEAD,
    });
  });

  it("the sweep's next claim takes the replayed row instead of giving it up", async () => {
    const claimed = await repo.claimDue(
      clock,
      new Date(clock.getTime() + 300_000),
      100,
      OUTBOUND_MAX_ATTEMPTS,
    );
    const mine = claimed.find((r) => r.id === DEAD);
    expect(mine).toBeDefined();
    expect(mine!.attempts).toBe(1);
    expect((await signal(DEAD)).status).toBe("pending");
  });

  it("a repeat is harmless: already_replayed, no second audit row or event", async () => {
    const out = await service.replay(ADMIN, DEAD, REASON, ctx());
    expect(out.outcome).toBe("already_replayed");
    expect(await audits(DEAD)).toHaveLength(1);
    expect(await events(DEAD)).toHaveLength(1);
  });
});
