import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AdminRequestError } from "../../../../lib/admin-http";

/**
 * What the failed RVM signals screen renders (#3155).
 *
 * The page is an async Server Component, so it is awaited into an element tree and rendered
 * with `renderToStaticMarkup`. Three markup-only mistakes are what this file exists to catch:
 *
 *   1. a replay control offered to a session without `replay_outbound_signals`, or on a row the
 *      API says is not `replayable` (a superseded row, or one that is not dead);
 *   2. the feature switch's 404 rendered as an outage (or worse, as an empty list);
 *   3. the failure code rendered raw, when the whole point of the screen is plain words.
 *
 * The order assertion on the gate is also load-bearing: a gate that resolves after the read has
 * already begun has gated nothing.
 */

const stub = vi.hoisted(() => {
  return {
    order: [] as string[],
    requests: [] as Array<Record<string, unknown>>,
    page: { items: [] as unknown[], nextCursor: null as string | null },
    failure: null as unknown,
    capabilities: ["read_entities"] as string[],
  };
});

vi.mock("../../../../lib/auth", () => ({
  requireCapability: async (capability: string) => {
    stub.order.push(`gate:${capability}`);
    return { adminId: "a-1", role: "ops_admin", capabilities: stub.capabilities };
  },
}));

vi.mock("../../../../lib/outbound-signals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/outbound-signals")>();
  return {
    ...actual,
    listOutboundSignals: async (filters: Record<string, unknown>) => {
      stub.order.push("fetch");
      stub.requests.push(filters);
      if (stub.failure) throw stub.failure;
      return stub.page;
    },
  };
});

// Both are client components that need an app-router context this renderer does not provide.
vi.mock("./filter-bar", () => ({ FailedSignalsFilterBar: () => null }));
vi.mock("./replay-signal-button", () => ({
  ReplaySignalButton: ({ signalId }: { signalId: string }) => (
    <span data-replay={signalId}>Send again</span>
  ),
}));

const { default: FailedSignalsPage } = await import("./page");

const WORKER_ID = "5eeded00-0001-4a00-8000-000000000001";
const POSTING_ID = "90aabbcc-0001-4a00-8000-000000000001";

const DEAD_ROW = {
  id: "aa000000-0001-4a00-8000-000000000001",
  destination: "rvm_selection_events",
  kind: "applicant_selected",
  worker_id: WORKER_ID,
  posting_kind: "company_posting",
  posting_id: POSTING_ID,
  stage: "selected",
  status: "dead",
  attempts: 14,
  last_failure: "timeout",
  next_attempt_at: null,
  created_at: "2026-12-07T09:00:00.000Z",
  updated_at: "2026-12-07T10:00:00.000Z",
  replayable: true,
};

const RETRYING_ROW = {
  ...DEAD_ROW,
  id: "aa000000-0002-4a00-8000-000000000002",
  kind: "applicant_hired",
  status: "pending",
  attempts: 3,
  last_failure: "not_available",
  next_attempt_at: "2026-12-07T11:00:00.000Z",
  replayable: false,
};

beforeEach(() => {
  stub.order.length = 0;
  stub.requests.length = 0;
  stub.page = { items: [], nextCursor: null };
  stub.failure = null;
  stub.capabilities = ["read_entities"];
});

const render = async (searchParams: Record<string, string | string[] | undefined> = {}) =>
  renderToStaticMarkup(await FailedSignalsPage({ searchParams: Promise.resolve(searchParams) }));

describe("the gate and the request", () => {
  it("requires read_entities BEFORE the read runs", async () => {
    await render();
    expect(stub.order).toEqual(["gate:read_entities", "fetch"]);
  });

  it("asks for dead signals by default, one short page", async () => {
    await render();
    expect(stub.requests[0]).toEqual({
      state: "dead",
      kind: undefined,
      failure: undefined,
      workerId: undefined,
      cursor: undefined,
      limit: 50,
    });
  });

  it("forwards a state, kind, failure, worker and cursor from the address", async () => {
    await render({
      state: "retrying",
      kind: "applicant_hired",
      failure: "not_available",
      worker_id: WORKER_ID,
      cursor: "Y3Vyc29y",
    });
    expect(stub.requests[0]).toEqual({
      state: "retrying",
      kind: "applicant_hired",
      failure: "not_available",
      workerId: WORKER_ID,
      cursor: "Y3Vyc29y",
      limit: 50,
    });
  });

  it("forwards values the server will REFUSE rather than dropping them", async () => {
    await render({ kind: "nope", failure: "nope", worker_id: "not-a-uuid" });
    expect(stub.requests[0]!.kind).toBe("nope");
    expect(stub.requests[0]!.failure).toBe("nope");
    expect(stub.requests[0]!.workerId).toBe("not-a-uuid");
  });
});

describe("the feature switch", () => {
  it("renders the unavailable state on a 404, not an outage and not an empty list", async () => {
    stub.failure = new AdminRequestError(404, "Not found");
    const out = await render();
    expect(out).toContain("Failed RVM signals are not switched on yet");
    expect(out).not.toContain("Failed RVM signals are unavailable");
    expect(out).not.toContain("No failed signals");
    expect(out).not.toContain("Send again");
  });
});

describe("the replay control", () => {
  beforeEach(() => {
    stub.page = { items: [DEAD_ROW], nextCursor: null };
  });

  it("is offered on a replayable row when the session holds replay_outbound_signals", async () => {
    stub.capabilities = ["read_entities", "replay_outbound_signals"];
    const out = await render();
    expect(out).toContain(`data-replay="${DEAD_ROW.id}"`);
  });

  it("is NOT offered without the capability", async () => {
    // `read_entities` is what the list needs; the replay is a separate write grant.
    stub.capabilities = ["read_entities"];
    const out = await render();
    expect(out).not.toContain("data-replay=");
    expect(out).not.toContain("Send again");
  });

  it("is NOT offered on a row the API says is not replayable", async () => {
    stub.capabilities = ["read_entities", "replay_outbound_signals"];
    stub.page = { items: [{ ...DEAD_ROW, replayable: false }], nextCursor: null };
    const out = await render();
    expect(out).not.toContain("data-replay=");
    expect(out).toContain("newer signal for this mark exists");
  });

  it("is NOT offered on a retrying row even with the capability", async () => {
    stub.capabilities = ["read_entities", "replay_outbound_signals"];
    stub.page = { items: [RETRYING_ROW], nextCursor: null };
    const out = await render();
    expect(out).not.toContain("data-replay=");
    expect(out).toContain("Only a dead signal can be sent again.");
  });
});

describe("a row", () => {
  it("uses plain words for the failure and keeps the raw code reachable", async () => {
    stub.page = { items: [DEAD_ROW], nextCursor: null };
    const out = await render();
    expect(out).toContain("RVM could not be reached");
    expect(out).toContain('title="timeout"');
    expect(out).not.toContain(">timeout<");
  });

  it("names the kind and stage, the worker id and the posting", async () => {
    stub.page = { items: [DEAD_ROW], nextCursor: null };
    const out = await render();
    expect(out).toContain(">Selected<");
    expect(out).toContain(">selected<");
    expect(out).toContain("5eed…0001");
    expect(out).toContain(`href="/candidates/${WORKER_ID}"`);
    expect(out).toContain(`href="/jobs/${POSTING_ID}"`);
    expect(out).toContain(">14<");
  });

  it("links an agency posting to its own screen, not to the company posting route", async () => {
    stub.page = {
      items: [{ ...DEAD_ROW, posting_kind: "agency_job", posting_id: "job-1" }],
      nextCursor: null,
    };
    const out = await render();
    expect(out).toContain('href="/jobs/agency/job-1"');
    expect(out).not.toContain('href="/jobs/job-1"');
  });

  it("says a retrying signal has not been given up, rather than dating it", async () => {
    stub.page = { items: [RETRYING_ROW], nextCursor: null };
    const out = await render();
    expect(out).toContain(">Retrying<");
    expect(out).toContain("Still retrying; not given up.");
    expect(out).toContain("RVM says the student is not available");
  });

  it("renders a missing posting as an honest dash, not as an empty link", async () => {
    stub.page = {
      items: [{ ...DEAD_ROW, posting_kind: null, posting_id: null }],
      nextCursor: null,
    };
    const out = await render();
    expect(out).toContain("No posting was recorded for this signal.");
    expect(out).not.toContain(`href="/jobs/${POSTING_ID}"`);
  });
});

describe("the empty and refused screens are different claims", () => {
  it("unfiltered and empty: says nothing was given up on", async () => {
    const out = await render();
    expect(out).toContain("No failed signals");
    expect(out).not.toContain("No signals match these filters");
  });

  it("filtered and empty: says the filters matched nothing", async () => {
    const out = await render({ failure: "timeout" });
    expect(out).toContain("No signals match these filters");
    expect(out).not.toContain("No failed signals");
  });

  it("a 400 with an unacceptable filter is a refusal, not an outage", async () => {
    stub.failure = new AdminRequestError(400, "Invalid filter value.");
    const out = await render({ kind: "nope" });
    expect(out).toContain("The server rejected this request");
    expect(out).toContain("Clear filters");
    expect(out).not.toContain("Failed RVM signals are unavailable");
  });

  it("a 500 is our fault and retries the same query", async () => {
    stub.failure = new AdminRequestError(500, "boom");
    const out = await render({ state: "retrying", failure: "timeout" });
    expect(out).toContain("Failed RVM signals are unavailable");
    expect(out).toContain(
      'href="/operations/failed-signals?state=retrying&amp;failure=timeout"',
    );
  });

  it("paging carries every filter and only the newest cursor", async () => {
    stub.page = { items: [DEAD_ROW], nextCursor: "bmV4dA" };
    const out = await render({ kind: "applicant_selected", cursor: "Y3Vyc29y" });
    expect(out).toContain(
      'href="/operations/failed-signals?kind=applicant_selected&amp;cursor=bmV4dA"',
    );
    expect(out).not.toContain("cursor=Y3Vyc29y");
  });
});
