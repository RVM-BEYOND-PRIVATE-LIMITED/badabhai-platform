import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { AdminActionPerformedPayload } from "@badabhai/event-schema";
import { decodeEntityCursor } from "../admin/admin-entities.cursor";
import { OutboundSignalsAdminService } from "./outbound-signals-admin.service";
import type {
  AdminSignalRow,
  FailedSignalCursor,
  FailedSignalFilter,
  ReplayAudit,
} from "./outbound-signals.repository";

/**
 * #2770 — the dead-letter list and the replay, against a fake repository and a fake events
 * service. The database behaviour (the row lock, the reset the sender then claims, the real audit
 * and event rows) is `outbound-signal-replay.db.test.ts`.
 */

const SIGNAL = "4b8f0f7e-2a8c-4c55-9d3e-0c8a1f2b3c4d";
const WORKER = "0f0e0d0c-0b0a-4908-8706-050403020100";
const ADMIN = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const NOW = new Date("2026-12-07T10:00:00.000Z");
const CTX = { requestId: "req-1", correlationId: "11111111-2222-4333-8444-555555555555" };
const REASON = "RVM was down all night, sending it again";

function row(over: Partial<AdminSignalRow> = {}): AdminSignalRow {
  return {
    id: SIGNAL,
    destination: "rvm_selection_events",
    kind: "applicant_selected",
    workerId: WORKER,
    postingKind: "company_posting",
    postingId: "9a9a9a9a-9b9b-4c9c-8d9d-9e9e9e9e9e9e",
    stage: "selected",
    status: "dead",
    attempts: 14,
    lastFailure: "timeout",
    nextAttemptAt: new Date("2026-12-05T08:00:00.000Z"),
    createdAt: new Date("2026-12-04T08:00:00.123Z"),
    createdAtKey: "2026-12-04T08:00:00.123456Z",
    updatedAt: new Date("2026-12-05T20:00:00.000Z"),
    superseded: false,
    ...over,
  };
}

interface Fakes {
  locked?: AdminSignalRow | undefined;
  replayedBefore?: boolean;
  listed?: AdminSignalRow[];
  enabled?: boolean;
}

function build(f: Fakes = {}) {
  const tx = { tx: true };
  const repo = {
    withTransaction: vi.fn(async (work: (t: unknown) => Promise<unknown>) => work(tx)),
    listFailed: vi.fn(
      async (_f: FailedSignalFilter, _c: FailedSignalCursor | null, _l: number) => f.listed ?? [],
    ),
    lockOne: vi.fn(async () => ("locked" in f ? f.locked : row())),
    wasReplayed: vi.fn(async () => f.replayedBefore ?? false),
    resetForReplay: vi.fn(async () => true),
    insertReplayAudit: vi.fn(async (_a: ReplayAudit, _t: unknown) => undefined),
    findOne: vi.fn(async () =>
      row({ status: "pending", attempts: 0, nextAttemptAt: NOW, updatedAt: NOW }),
    ),
  };
  const events = { emit: vi.fn(async () => ({})) };
  const service = new OutboundSignalsAdminService(
    repo as never,
    events as never,
    { ADMIN_OUTBOUND_SIGNALS_ENABLED: f.enabled ?? true },
    () => NOW,
  );
  return { service, repo, events, tx };
}

/** The writes a replay makes; none of them may happen on a refusal or a repeat. */
function expectNoWrites(repo: ReturnType<typeof build>["repo"], events: { emit: unknown }) {
  expect(repo.resetForReplay).not.toHaveBeenCalled();
  expect(repo.insertReplayAudit).not.toHaveBeenCalled();
  expect(events.emit).not.toHaveBeenCalled();
}

describe("OutboundSignalsAdminService.list (#2770)", () => {
  it("lists failed signals faceless: ids, codes, counts, times, and whether the replay applies", async () => {
    const { service, repo } = build({
      listed: [row(), row({ id: "5c5c5c5c-5d5d-4e5e-8f5f-505050505050", superseded: true })],
    });
    const page = await service.list({ state: "dead", limit: 50 });
    expect(repo.listFailed).toHaveBeenCalledWith({ state: "dead" }, null, 51);
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]).toEqual({
      id: SIGNAL,
      destination: "rvm_selection_events",
      kind: "applicant_selected",
      worker_id: WORKER,
      posting_kind: "company_posting",
      posting_id: "9a9a9a9a-9b9b-4c9c-8d9d-9e9e9e9e9e9e",
      stage: "selected",
      status: "dead",
      attempts: 14,
      last_failure: "timeout",
      next_attempt_at: null,
      created_at: "2026-12-04T08:00:00.123Z",
      updated_at: "2026-12-05T20:00:00.000Z",
      replayable: true,
    });
    // A dead row whose chain has moved on is shown, but not replayable.
    expect(page.items[1]!.replayable).toBe(false);
    // Never the stored payload.
    expect(Object.keys(page.items[0]!)).not.toContain("payload");
  });

  it("passes the filters through, and a retrying row shows when it is next tried", async () => {
    const { service, repo } = build({
      listed: [row({ status: "pending", attempts: 3, lastFailure: "network" })],
    });
    const page = await service.list({
      state: "retrying",
      kind: "applicant_hired",
      failure: "network",
      worker_id: WORKER,
      limit: 10,
    });
    expect(repo.listFailed).toHaveBeenCalledWith(
      { state: "retrying", kind: "applicant_hired", failure: "network", workerId: WORKER },
      null,
      11,
    );
    expect(page.items[0]!.next_attempt_at).toBe("2026-12-05T08:00:00.000Z");
    expect(page.items[0]!.replayable).toBe(false);
  });

  it("over-fetches by one; the cursor carries the last row's microsecond key and is read back", async () => {
    const first = row({ id: "11111111-1111-4111-8111-111111111111" });
    const second = row({ id: "22222222-2222-4222-8222-222222222222" });
    const extra = row({ id: "33333333-3333-4333-8333-333333333333" });
    const { service, repo } = build({ listed: [first, second, extra] });
    const page = await service.list({ state: "dead", limit: 2 });
    expect(page.items.map((i) => i.id)).toEqual([first.id, second.id]);
    expect(decodeEntityCursor(page.nextCursor!)).toEqual({
      createdAt: "2026-12-04T08:00:00.123456Z",
      id: second.id,
    });
    await service.list({ state: "dead", limit: 2, cursor: page.nextCursor! });
    expect(repo.listFailed).toHaveBeenLastCalledWith(
      { state: "dead" },
      { createdAt: "2026-12-04T08:00:00.123456Z", id: second.id },
      3,
    );
  });

  it("is a 404 with the switch off, before any read", async () => {
    const { service, repo } = build({ enabled: false });
    await expect(service.list({ state: "dead", limit: 50 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(repo.listFailed).not.toHaveBeenCalled();
  });
});

describe("OutboundSignalsAdminService.replay (#2770)", () => {
  it("puts a dead row back, in one transaction: reset, audit row, event", async () => {
    const { service, repo, tx } = build();
    const out = await service.replay(ADMIN, SIGNAL, REASON, CTX);

    expect(repo.lockOne).toHaveBeenCalledWith(SIGNAL, tx);
    expect(repo.resetForReplay).toHaveBeenCalledWith(SIGNAL, NOW, tx);
    expect(out.outcome).toBe("replayed");
    expect(out.signal).toMatchObject({
      id: SIGNAL,
      status: "pending",
      attempts: 0,
      next_attempt_at: NOW.toISOString(),
      replayable: false,
    });
  });

  it("the audit row names the admin, the reason, and what the row died with", async () => {
    const { service, repo, tx } = build();
    await service.replay(ADMIN, SIGNAL, REASON, CTX);
    expect(repo.insertReplayAudit).toHaveBeenCalledTimes(1);
    expect(repo.insertReplayAudit).toHaveBeenCalledWith(
      {
        adminId: ADMIN,
        signalId: SIGNAL,
        action: "outbound_signal_replayed",
        reasonText: REASON,
        kind: "applicant_selected",
        failureBefore: "timeout",
        attemptsBefore: 14,
        at: NOW,
      },
      tx,
    );
  });

  it("emits a valid admin.action_performed, in the same transaction, with the admin as actor", async () => {
    const { service, events, tx } = build();
    await service.replay(ADMIN, SIGNAL, REASON, CTX);
    expect(events.emit).toHaveBeenCalledTimes(1);
    const [params] = events.emit.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(params).toMatchObject({
      event_name: "admin.action_performed",
      actor: { actor_type: "admin", actor_id: ADMIN },
      correlationId: CTX.correlationId,
      requestId: CTX.requestId,
      tx,
    });
    // The registered schema is `.strict()`: the payload is ids and a code, never the reason.
    const payload = AdminActionPerformedPayload.parse(params.payload);
    expect(payload).toEqual({
      admin_id: ADMIN,
      action_code: "outbound_signal_replayed",
      target_type: "outbound_signal",
      target_id: SIGNAL,
    });
  });

  it.each(["pending", "delivered", "cancelled"] as const)(
    "refuses a %s row that was never replayed (409 signal_not_dead), writing nothing",
    async (status) => {
      const { service, repo, events } = build({ locked: row({ status }) });
      const err = await service.replay(ADMIN, SIGNAL, REASON, CTX).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({
        statusCode: 409,
        reason: "signal_not_dead",
      });
      expectNoWrites(repo, events);
    },
  );

  it("a repeat after a replay is harmless: already_replayed, the row as it is now, nothing written", async () => {
    const { service, repo, events } = build({
      locked: row({ status: "pending", attempts: 0, nextAttemptAt: NOW }),
      replayedBefore: true,
    });
    const out = await service.replay(ADMIN, SIGNAL, REASON, CTX);
    expect(out.outcome).toBe("already_replayed");
    expect(out.signal).toMatchObject({ status: "pending", attempts: 0 });
    expect(repo.wasReplayed).toHaveBeenCalledWith(SIGNAL, "outbound_signal_replayed", {
      tx: true,
    });
    expectNoWrites(repo, events);
  });

  it("a row that died again after a replay can be replayed again", async () => {
    const { service, repo } = build({ locked: row({ status: "dead" }), replayedBefore: true });
    const out = await service.replay(ADMIN, SIGNAL, REASON, CTX);
    expect(out.outcome).toBe("replayed");
    expect(repo.resetForReplay).toHaveBeenCalledTimes(1);
    // The audit history is not consulted for a dead row.
    expect(repo.wasReplayed).not.toHaveBeenCalled();
  });

  it("refuses a dead row whose chain has moved on (409 signal_superseded), writing nothing", async () => {
    const { service, repo, events } = build({ locked: row({ superseded: true }) });
    const err = await service.replay(ADMIN, SIGNAL, REASON, CTX).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      reason: "signal_superseded",
    });
    expectNoWrites(repo, events);
  });

  it("an unknown signal is a 404", async () => {
    const { service, repo, events } = build({ locked: undefined });
    await expect(service.replay(ADMIN, SIGNAL, REASON, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expectNoWrites(repo, events);
  });

  it("is a 404 with the switch off, before any transaction", async () => {
    const { service, repo, events } = build({ enabled: false });
    await expect(service.replay(ADMIN, SIGNAL, REASON, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(repo.withTransaction).not.toHaveBeenCalled();
    expectNoWrites(repo, events);
  });
});
