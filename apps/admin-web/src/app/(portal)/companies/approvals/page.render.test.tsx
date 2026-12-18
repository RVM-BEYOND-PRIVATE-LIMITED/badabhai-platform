import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { columnHeaders } from "../../../../../test/grid-markup";

/** #3286 — the company approval queue: what it reads, who may open it, and each row's decision. */
const stub = vi.hoisted(() => {
  class RequestError extends Error {
    constructor(readonly status: number) {
      super(`the admin API returned ${status}`);
    }
  }
  return {
    RequestError,
    capabilities: [] as string[],
    page: null as unknown,
    failure: null as unknown,
    calls: [] as Array<Record<string, unknown>>,
    gates: [] as string[][],
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/companies/approvals",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../lib/auth", () => ({
  requireCapabilities: async (capabilities: string[]) => {
    stub.gates.push(capabilities);
    return { adminId: "a-1", role: "ops_admin", capabilities: stub.capabilities };
  },
}));
vi.mock("../../../../lib/admin-http", () => ({
  isAdminRequestError: (err: unknown) => err instanceof stub.RequestError,
  isAdminForbidden: (err: unknown) => err instanceof stub.RequestError && err.status === 403,
  isAdminUnauthorized: (err: unknown) => err instanceof stub.RequestError && err.status === 401,
}));
vi.mock("../../../../lib/companies", () => ({
  listCompanies: async (filters: Record<string, unknown>) => {
    stub.calls.push(filters);
    if (stub.failure) throw stub.failure;
    return stub.page;
  },
}));
vi.mock("./actions", () => ({ decideCompanyApprovalAction: async () => ({ ok: true }) }));

const { default: CompanyApprovalsPage } = await import("./page");

const row = (over: Record<string, unknown> = {}) => ({
  id: "6155050c-c91b-4c6e-96a7-8da023f1d2d2",
  org_id: null,
  org_name: "Acme Fabrication",
  kind: "employer",
  status: "active",
  previous_status: null,
  verification_status: "pending",
  cities: ["Pune"],
  member_count: 0,
  members: [],
  last_login_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  ...over,
});
/** A row whose name was not disclosed: the API leaves the key out, it does not send null. */
const unnamed = () => {
  const { org_name: _withheld, ...rest } = row();
  return rest;
};
const pageOf = (items: unknown[], total = items.length) => ({
  items,
  page: 1,
  page_size: 25,
  total,
  total_pages: Math.max(1, Math.ceil(total / 25)),
  name_search_available: true,
});
const render = async (searchParams: Record<string, string | string[] | undefined> = {}) =>
  renderToStaticMarkup(await CompanyApprovalsPage({ searchParams: Promise.resolve(searchParams) }));

beforeEach(() => {
  stub.capabilities = ["read_entities", "manage_companies", "read_identity", "read_events"];
  stub.page = pageOf([row()]);
  stub.failure = null;
  stub.calls.length = 0;
  stub.gates.length = 0;
});

describe("the queue's read", () => {
  it("is closed to a role that cannot decide", async () => {
    await render();
    expect(stub.gates).toEqual([["read_entities", "manage_companies"]]);
  });

  it("asks for pending companies only, longest wait first, on the page in the address", async () => {
    await render({ page: "3" });
    expect(stub.calls).toEqual([{ verification: "pending", sort: "oldest", page: 3, pageSize: 25 }]);
  });

  it("falls back to page one for a page the address made up", async () => {
    await render({ page: "nonsense" });
    expect(stub.calls[0]!.page).toBe(1);
  });
});

describe("a row", () => {
  it("shows what a decision needs, and links the name to the company's record", async () => {
    const html = await render();
    expect(columnHeaders(html)).toEqual(["Name", "Kind", "Account", "Registered", "Decision"]);
    expect(html).toContain('href="/companies/6155050c-c91b-4c6e-96a7-8da023f1d2d2"');
  });

  it("says what approval and refusal do now that the gate is on", async () => {
    const html = await render();
    expect(html).toContain("brings its open jobs back for workers and students");
    expect(html).toContain("hides its open jobs until it is approved again");
    expect(html).not.toContain("No decision here changes its postings");
  });

  it("offers the three decisions, each naming its company", async () => {
    const html = await render();
    for (const action of ["Approve", "Reject", "Suspend"]) {
      expect(html).toContain(`aria-label="${action} Acme Fabrication"`);
    }
  });

  it("offers none for an archived company, which the API refuses to edit", async () => {
    stub.page = pageOf([row({ status: "archived" })]);
    const html = await render();
    expect(html).toContain("Restore it to decide");
    expect(html).not.toContain('aria-label="Approve');
  });

  it("is identified by id, with no name column of dashes, for a role without name access", async () => {
    stub.capabilities = ["read_entities", "manage_companies"];
    stub.page = pageOf([unnamed()]);
    const html = await render();
    expect(html).toContain("6155…d2d2");
    expect(html).toContain('aria-label="Approve 6155…d2d2"');
  });

  it("says why names are missing when the hourly budget is spent", async () => {
    stub.page = pageOf([unnamed()]);
    expect(await render()).toContain("hourly name budget");
  });
});

describe("the id of the read", () => {
  it("is new for every read, so a refresh starts with nothing decided", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const tree = await CompanyApprovalsPage({ searchParams: Promise.resolve({}) });
      const children = (tree as ReactElement<{ children: ReactElement<{ readId?: string }>[] }>).props.children;
      ids.push(children.map((c) => c?.props?.readId).find(Boolean)!);
    }
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[1]).not.toBe(ids[0]);
  });
});

describe("with no row to show", () => {
  it("says the queue is empty", async () => {
    stub.page = pageOf([]);
    const html = await render();
    expect(html).toContain("Nothing is waiting");
    // The button that led here holds the focus, so it must not vanish with the last row.
    expect(html).toContain("Refresh queue");
  });

  it("does not claim that on a page past the end: companies still wait on earlier ones", async () => {
    stub.page = pageOf([], 12);
    const html = await render({ page: "2" });
    expect(html).not.toContain("Nothing is waiting");
    expect(html).toMatch(/<a [^>]*href="\/companies\/approvals"[^>]*>\s*Back to the first page/);
  });

  it("calls a failed read a failure, and retries the same page", async () => {
    stub.failure = new stub.RequestError(503);
    const html = await render({ page: "2" });
    expect(html).toContain("The queue is unavailable");
    expect(html).not.toContain("Nothing is waiting");
    expect(html).toContain('href="/companies/approvals?page=2"');
  });

  it("leaves an ended session to the portal", async () => {
    stub.failure = new stub.RequestError(401);
    await expect(render()).rejects.toThrow("401");
  });
});
