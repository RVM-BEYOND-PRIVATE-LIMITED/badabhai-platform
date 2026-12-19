import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { columnHeaders } from "../../../../test/grid-markup";
import { customerCell } from "../../../../test/customer-cell";

/**
 * What the Postings list RENDERS (route `/jobs`): its names (owner ruling 2026-10-01 — the job
 * entity is "Posting", headcount is "Openings"), its one "Clear filters", its recoveries, and
 * the empty state's link into the events log, offered only to a session that may open it.
 */
const stub = vi.hoisted(() => {
  /** Stands in for `AdminRequestError`, whose `status` is what separates the two failures. */
  class RequestError extends Error {
    constructor(readonly status: number) {
      super(`the admin API returned ${status}`);
    }
  }
  return {
    RequestError,
    capabilities: ["read_entities", "read_events"] as string[],
    scope: null as { mode: string } | null,
    page: null as { items: unknown[]; nextCursor: string | null } | null,
    failure: null as unknown,
    gates: [] as string[],
  };
});

vi.mock("../../../lib/auth", () => ({
  requireCapability: async (capability: string) => {
    stub.gates.push(capability);
    return {
      adminId: "a-1",
      role: "ops_admin",
      capabilities: stub.capabilities,
      ...(stub.scope ? { scope: stub.scope } : {}),
    };
  },
}));

vi.mock("../../../lib/admin-http", () => ({
  isAdminRequestError: (err: unknown) => err instanceof stub.RequestError,
}));

vi.mock("../../../lib/entities", () => ({
  listJobPostings: async () => {
    if (stub.failure) throw stub.failure;
    return stub.page;
  },
}));

// `useRouter` needs an app-router context this renderer does not provide.
vi.mock("./filter-bar", () => ({ JobFilterBar: () => null }));

const { default: JobsPage } = await import("./page");

const POSTING = {
  id: "b0b0b0b0-0001-4a00-8000-000000000001",
  payer_id: "6155050c-c91b-4c6e-96a7-8da023f1d2d2",
  org_label: "Acme Works Pune",
  role_title: "CNC Turner",
  location_label: "Chakan MIDC",
  city: "Pune",
  status: "open",
  verification_status: "unverified",
  vacancy_band: "2-5",
  pay_min: 18000,
  pay_max: 24000,
  published_at: "2026-09-20T09:00:00.000Z",
  closed_at: null,
  created_at: "2026-09-20T09:00:00.000Z",
};
const PAYER = POSTING.payer_id;

beforeEach(() => {
  stub.capabilities = ["read_entities", "read_events"];
  stub.scope = null;
  stub.page = { items: [POSTING], nextCursor: null };
  stub.failure = null;
  stub.gates.length = 0;
});

const render = async (searchParams: Record<string, string | string[] | undefined> = {}) =>
  renderToStaticMarkup(await JobsPage({ searchParams: Promise.resolve(searchParams) }));

describe("the gate", () => {
  it("is read_entities, unchanged by the rename", async () => {
    await render();
    expect(stub.gates).toEqual(["read_entities"]);
  });
});

/**
 * Agency postings (A6, #2576): the old "Agency match skills" section is a view of Postings now,
 * opened from this header — and only for a session whose role can read agency jobs at all
 * (`manage_agency_match_skills`, the gate on every agency-job read). The page's own gate is not
 * moved by it.
 */
describe("the way to Agency postings", () => {
  const link =
    '<a class="btn btn--ghost" href="/jobs/agency"><i class="ph-fill ph-tag" aria-hidden="true"></i>Agency postings</a>';

  it("is a header action for a session that may open it", async () => {
    stub.capabilities = ["read_entities", "manage_agency_match_skills"];
    const out = await render();
    expect(out).toContain(link);
    expect(out.indexOf(link)).toBeLessThan(out.indexOf("</header>"));
    expect(stub.gates).toEqual(["read_entities"]);
  });

  it("is absent for one that may not — no door to a refusal", async () => {
    const out = await render();
    expect(out).not.toContain("/jobs/agency");
    expect(out).not.toContain("Agency postings");
  });
});

describe("the names (owner ruling 2026-10-01)", () => {
  it("calls the page Postings and the headcount Openings", async () => {
    const out = await render();
    expect(out).toContain('<h1 class="page__title">Postings</h1>');
    expect(out).toContain("2-5 openings");
    expect(out).not.toContain("vacancies");
    expect(out).not.toContain(">Jobs<");
  });

  it("names the columns for what they hold", async () => {
    const out = await render();
    const headers = columnHeaders(out);
    expect(headers).toContain("Role title");
    expect(headers).toContain("Trust review");
    // The customer who published it: "Customer", never "Owner account" (owner ruling
    // 2026-10-01 — "Account" is the payer's own settings page).
    expect(headers).toContain("Customer");
    expect(out).not.toContain("Owner account");
    expect(headers).not.toContain("Role");
  });
});

describe("the empty list", () => {
  it("unfiltered: points at the events log for a session holding read_events", async () => {
    stub.page = { items: [], nextCursor: null };
    const out = await render();
    expect(out).toContain("No postings created yet");
    expect(out).toMatch(/href="\/events">(<i [^>]*><\/i>)?View events<\/a>/);
  });

  it("unfiltered, without read_events: no link into a log the session cannot open", async () => {
    stub.capabilities = ["read_entities"];
    stub.page = { items: [], nextCursor: null };
    const out = await render();
    expect(out).toContain("No postings created yet");
    expect(out).not.toContain('href="/events"');
  });

  it("filtered: ONE Clear filters, in the results head, not again in the state", async () => {
    stub.page = { items: [], nextCursor: null };
    const out = await render({ status: "closed" });
    expect(out).toContain("No postings match these filters");
    expect(out.split(">Clear filters<").length - 1).toBe(1);
    expect(out).toMatch(
      /href="\/jobs">(<i [^>]*><\/i>)?Clear filters(?:<span class="nav-pending" aria-hidden="true"><\/span>)?<\/a>/,
    );
  });
});

describe("a failed read: Retry repeats the query, Back to the first page drops the cursor", () => {
  it("keeps the cursor on Retry, and offers the first page as its own action", async () => {
    stub.failure = new Error("boom");
    const out = await render({ cursor: "Y3Vyc29y" });
    expect(out).toMatch(/href="\/jobs\?cursor=Y3Vyc29y">(<i [^>]*><\/i>)?Retry<\/a>/);
    expect(out).toMatch(/href="\/jobs">(<i [^>]*><\/i>)?Back to the first page<\/a>/);
  });

  it("with a filter set, Retry KEEPS it, and Clear filters stays in the results head — once", async () => {
    stub.failure = new Error("boom");
    const out = await render({ status: "open" });
    expect(out.split(">Clear filters<").length - 1).toBe(1);
    expect(out).toMatch(/href="\/jobs\?status=open">(<i [^>]*><\/i>)?Retry<\/a>/);
    expect(out).not.toContain("Back to the first page");
  });

  it("filtered AND past page one: both recoveries, both keeping every filter (sweep AW-06)", async () => {
    // The only exit used to be the head's Clear filters, which drops the filters it was paging.
    stub.failure = new Error("boom");
    const out = await render({ status: "open", payerId: PAYER, cursor: "Y3Vyc29y" });
    expect(out).toContain(
      `href="/jobs?status=open&amp;payerId=${PAYER}&amp;cursor=Y3Vyc29y"><i class="ph-fill ph-arrow-clockwise" aria-hidden="true"></i>Retry</a>`,
    );
    expect(out).toContain(`href="/jobs?status=open&amp;payerId=${PAYER}"><i`);
    expect(out).toContain("Back to the first page</a>");
    expect(out.split(">Clear filters<").length - 1).toBe(1);
  });
});

/**
 * A REFUSED read and an UNAVAILABLE one are different screens (sweep AW-05). A 500 with no
 * filter in the address used to read "The server rejected these filters".
 */
describe("a failed read is told apart by its cause", () => {
  it("an outage says the postings are unavailable — never that a filter was rejected", async () => {
    stub.failure = new TypeError("fetch failed");
    const out = await render();
    expect(out).toContain("Postings are unavailable");
    expect(out).toContain("a fault on our side");
    expect(out).toContain("Nothing was fetched.");
    expect(out).not.toContain("rejected");
  });

  it("a 500 from the API is an outage too, not a refusal", async () => {
    stub.failure = new stub.RequestError(500);
    const out = await render({ status: "open" });
    expect(out).toContain("Postings are unavailable");
    expect(out).not.toContain("rejected");
  });

  it("a 400 with a filter set is the refusal — and offers no Retry, which could only repeat it", async () => {
    stub.failure = new stub.RequestError(400);
    const out = await render({ payerId: "6155050c" });
    expect(out).toContain("The server rejected these filters");
    expect(out).toContain("That filter combination was rejected.");
    expect(out).toContain("A customer id must be a full UUID");
    expect(out).not.toContain("Postings are unavailable");
    expect(out).not.toContain(">Retry<");
    expect(out.split(">Clear filters<").length - 1).toBe(1);
    // …and that one Clear filters is IN the refusal, where the way out belongs.
    const state = out.slice(out.indexOf('class="state state--error"'));
    expect(state).toMatch(
      /href="\/jobs">(<i [^>]*><\/i>)?Clear filters(?:<span class="nav-pending" aria-hidden="true"><\/span>)?<\/a>/,
    );
  });

  it("a 400 with filters past page one: Clear filters — not a first page that keeps the refused filters", async () => {
    // The API refuses a page cursor only when it is longer than any it issues, so with filters
    // set the FILTERS were refused, and their first page would be refused again.
    stub.failure = new stub.RequestError(400);
    // A status the API refuses — a valid one beside a cursor leaves the CURSOR refused.
    const out = await render({ status: "nonsense", cursor: "c2" });
    expect(out).not.toContain("Back to the first page");
    expect(out).not.toContain(">Retry<");
    expect(out.split(">Clear filters<").length - 1).toBe(1);
  });

  it("a 400 with NOTHING in the address cannot be the operator's: it is an outage, with Retry", async () => {
    stub.failure = new stub.RequestError(400);
    const out = await render();
    expect(out).toContain("Postings are unavailable");
    expect(out).not.toContain("The server rejected");
    expect(out).toMatch(/href="\/jobs">(<i [^>]*><\/i>)?Retry<\/a>/);
  });

  it("a 400 on a cursor ALONE names the cursor — there are no filters to blame", async () => {
    stub.failure = new stub.RequestError(400);
    const out = await render({ cursor: "stale" });
    expect(out).toContain("The server rejected this page");
    expect(out).toContain("not one this list ever issued");
    expect(out).not.toContain("rejected these filters");
    expect(out).not.toContain("filter combination");
    expect(out).toMatch(/href="\/jobs">(<i [^>]*><\/i>)?Back to the first page<\/a>/);
  });
});

/** PAGE HEIGHT (final sweep AW-08): the 333px filter panel folds behind a toggle on a phone. */
describe("the filter panel (AW-08)", () => {
  it("is closed with no filter, open with the count when one is set", async () => {
    expect(await render()).toContain('data-open="false"');
    const out = await render({ status: "open", verificationStatus: "verified" });
    expect(out).toContain('data-open="true"');
    expect(out).toContain(">Filters (2)</button>");
  });
});

/**
 * THE CUSTOMER CELL (#2032, sweep AW-28). Every cell linked `/companies/<id>`, and an agency then
 * cost a redirect hop. With `payer_role` served beside `payer_id` the cell goes straight to the
 * customer's own section and names the persona; without it, it keeps the address that redirects.
 */
describe("the customer cell links the customer's own section", () => {
  const withRole = (payer_role: unknown) => {
    stub.page = { items: [{ ...POSTING, payer_role }], nextCursor: null };
  };

  it("an agency posting links the one customers section, /companies/<id>, named Agency", async () => {
    // One Companies section holds both kinds since A6 (#2576); the persona is still named.
    withRole("agent");
    const out = await render();
    expect(out).toContain(customerCell(PAYER, `/companies/${PAYER}`, "Agency", "</td>"));
    expect(out).not.toContain(`href="/agencies/`);
  });

  it("a company posting links /companies/<id>, named Company", async () => {
    withRole("employer");
    const out = await render();
    expect(out).toContain(customerCell(PAYER, `/companies/${PAYER}`, "Company", "</td>"));
    expect(out).not.toContain(`href="/agencies/${PAYER}"`);
  });

  it("a null role (an orphaned id) falls back to /companies/<id>, claiming no persona", async () => {
    withRole(null);
    const out = await render();
    expect(out).toContain(customerCell(PAYER, `/companies/${PAYER}`, null, "</td>"));
  });

  it("an absent role (an older API) falls back the same way", async () => {
    const out = await render();
    expect(POSTING).not.toHaveProperty("payer_role");
    expect(out).toContain(customerCell(PAYER, `/companies/${PAYER}`, null, "</td>"));
  });

  it("an ops-created posting still says so — there is no customer to link", async () => {
    stub.page = { items: [{ ...POSTING, payer_id: null, payer_role: null }], nextCursor: null };
    const out = await render();
    expect(out).toContain('<span class="table__meta">ops-created</span>');
    expect(out).not.toContain(`href="/companies/`);
    expect(out).not.toContain(`href="/agencies/`);
  });
});

describe("an assigned Campus Job Admin (#3242 / ADR-0075)", () => {
  it("shows the clear no-assignments state and hides global links", async () => {
    stub.scope = { mode: "assigned" };
    stub.capabilities = ["read_entities", "read_events", "manage_postings"];
    stub.page = { items: [], nextCursor: null };
    const out = await render();
    expect(out).toContain("No postings in your assigned scope yet");
    expect(out).toContain("Campus");
    expect(out).not.toContain("No postings created yet");
    expect(out).not.toContain("View events");
    expect(out).not.toContain("Failed RVM signals");
  });
});

/** Statuses the filters offer and a real customer id are never the refused part (delta review of #2095). */
describe("valid filters with a refused cursor get the cursor's copy", () => {
  it("a real status, verification and customer id beside an over-long cursor: the page was refused", async () => {
    stub.failure = new stub.RequestError(400);
    const out = await render({
      status: "open",
      verificationStatus: "verified",
      payerId: "6155050c-c91b-4c6e-96a7-8da023f1d2d2",
      cursor: "x".repeat(300),
    });
    expect(out).toContain("The server rejected this page");
    expect(out).not.toContain("The server rejected these filters");
    const state = out.slice(out.indexOf('class="state state--error"'));
    const first = /href="([^"]*)"><i [^>]*><\/i>Back to the first page<\/a>/.exec(state)?.[1] ?? "";
    expect(first).toContain("status=open");
    expect(first).not.toContain("cursor=");
    expect(state).not.toContain(">Clear filters<");
  });
});
