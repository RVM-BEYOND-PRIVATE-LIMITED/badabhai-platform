import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PageHeaderContent } from "../../../../components/page-header";
import type * as NavigationModule from "next/navigation";
import type * as EntitiesModule from "../../../../lib/entities";
import { customerCell } from "../../../../../test/customer-cell";

/**
 * What the job-posting DETAIL page renders after PR-A widened the admin projection with the
 * rest of the card content (`role_kind`, `area`, min/max experience, `pay_type`, `requirements`,
 * `benefits`). The projection is mocked, so these assertions are about the PAGE: that every new
 * field surfaces, that a role kind is LABELLED (never rendered raw as if it were prose), that an
 * unknown kind degrades to a legible raw id rather than a blank or a crash, and that a poster who
 * set none of them reads as an honest absence rather than an empty grid.
 *
 * `role_kind` is DISPLAY-ONLY and NOT worker-visible, so the panel copy must no longer claim the
 * content is "exactly what workers see" — the last describe pins that.
 */

const stub = vi.hoisted(() => {
  class RequestError extends Error {
    constructor(readonly status: number) {
      super(`the admin API returned ${status}`);
    }
  }
  return {
    RequestError,
    job: null as Record<string, unknown> | null,
    capabilities: ["read_entities"] as string[],
    /** The props the page handed the (stubbed) client header on the last render. */
    headerProps: null as null | { timelineHref: string | null; canForceClose: boolean },
    /** The posting decisions the read returns (UI revamp P3b's grid test sets some). */
    decisions: [] as unknown[],
  };
});

vi.mock("../../../../lib/auth", () => ({
  requireCapability: async () => ({
    adminId: "a-1",
    role: "ops_admin",
    capabilities: stub.capabilities,
  }),
}));

// The real rule (a capability is held iff it is listed), over the stubbed session — so a page
// decision taken from `can(...)` is exercised for both answers, not pinned to one.
vi.mock("../../../../lib/auth/capabilities", () => ({
  can: (held: readonly string[], capability: string) => held.includes(capability),
}));

vi.mock("../../../../lib/admin-http", () => ({
  isAdminRequestError: (err: unknown) => err instanceof stub.RequestError,
}));

vi.mock("../../../../lib/entities", () => ({
  getJobPosting: async () => stub.job,
  listApplications: async () => ({ items: stub.decisions, nextCursor: null }),
}));

// The header is a Client Component using `useRouter`, which needs an app-router context this
// renderer does not provide. Stubbed to render the shared PageHeader from the server-built
// `header` it is handed (back link, title, description) — the part this file asserts on.
vi.mock("./job-detail-header", async () => {
  const { PageHeader } = await import("../../../../components/page-header");
  return {
    JobDetailHeader: (
      props: { header: PageHeaderContent } & NonNullable<typeof stub.headerProps>,
    ) => {
      stub.headerProps = props;
      return <PageHeader {...props.header} />;
    },
  };
});

// The panels a `manage_postings` session sees are Client Components that ask for the router.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof NavigationModule>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

const { default: JobDetailPage } = await import("./page");

const JOB_ID = "70b12000-0001-4a00-8000-000000000001";

/** A full, wire-shaped projection — dates as ISO strings, every field present. */
const BASE = {
  id: JOB_ID,
  payer_id: "8a110000-0001-4a00-8000-000000000001",
  org_label: "A Pune workshop",
  role_title: "Machine operator wanted",
  location_label: "Pune",
  city: "Pune",
  status: "open",
  verification_status: "verified",
  vacancy_band: "1-5",
  pay_min: 18000,
  pay_max: 25000,
  published_at: "2026-09-20T09:00:00.000Z",
  closed_at: null,
  created_at: "2026-09-19T09:00:00.000Z",
  description: "Operate a CNC lathe on the day shift.",
  shift: "day",
  needed_by: "immediate",
  role_kind: "cnc_turner",
  area: "Pimpri-Chinchwad",
  min_experience_years: 2,
  max_experience_years: 5,
  pay_type: "in_hand",
  requirements: ["ITI Fitter", "2 years CNC"],
  benefits: ["PF + ESI", "Canteen"],
  boosted_until: null,
  previous_status: null,
  applied_count: 4,
  skipped_count: 1,
  updated_at: "2026-09-21T09:00:00.000Z",
} as const;

beforeEach(() => {
  stub.job = { ...BASE };
  stub.capabilities = ["read_entities"];
  stub.headerProps = null;
});

const render = async () =>
  renderToStaticMarkup(await JobDetailPage({ params: Promise.resolve({ id: JOB_ID }) }));

describe("the full projection renders every new card field", () => {
  it("labels the role kind rather than echoing the stored key", async () => {
    const out = await render();
    // `cnc_turner` → "CNC Turner" via jobRoleLabel; the raw key must not appear at all.
    expect(out).toContain("CNC Turner");
    expect(out).not.toContain("cnc_turner");
  });

  it("renders each of the seven fields' rows", async () => {
    const out = await render();
    // Exact `<dt>` text, so the classification row is not the "Role title" row matching loosely
    // — the two are different fields and carry different labels (owner ruling 2026-10-01).
    expect(out).toContain('<dt class="kv__k">Role classification</dt>');
    expect(out).toContain('<dt class="kv__k">Role title</dt>');
    expect(out).not.toContain('<dt class="kv__k">Role</dt>');
    expect(out).toContain('<dt class="kv__k">Area / locality</dt>');
    // Owner label ruling (#1900): "City", not "Match city".
    expect(out).toContain('<dt class="kv__k">City</dt>');
    expect(out).not.toContain("Match city");
    expect(out).toContain('<dt class="kv__k">Openings</dt>');
    expect(out).not.toContain('<dt class="kv__k">Vacancies</dt>');
    expect(out).toContain('<dt class="kv__k">Pay type</dt>');
    expect(out).toContain('<dt class="kv__k">Experience</dt>');
    expect(out).toContain('<dt class="kv__k">Requirements</dt>');
    expect(out).toContain('<dt class="kv__k">Benefits</dt>');
  });

  it("renders the scalar values", async () => {
    const out = await render();
    expect(out).toContain("Pimpri-Chinchwad");
    expect(out).toContain("In-hand");
    expect(out).toContain("2–5 years");
  });

  it("renders requirements and benefits as chips", async () => {
    const out = await render();
    expect(out).toContain('<ul class="chips">');
    expect(out).toContain('<li class="chip">ITI Fitter</li>');
    expect(out).toContain('<li class="chip">2 years CNC</li>');
    expect(out).toContain('<li class="chip">PF + ESI</li>');
    expect(out).toContain('<li class="chip">Canteen</li>');
  });
});

describe("an unknown role kind", () => {
  it("falls back to the raw id in the monospace face — legible, never a blank or a crash", async () => {
    stub.job = { ...BASE, role_kind: "blacksmith" };
    const out = await render();
    expect(out).toContain('<span class="mono">blacksmith</span>');
  });

  it("does not invent a friendly label for a kind it does not know", async () => {
    stub.job = { ...BASE, role_kind: "blacksmith" };
    const out = await render();
    expect(out).not.toContain("Blacksmith");
  });
});

describe("a poster who set none of the card content", () => {
  beforeEach(() => {
    stub.job = {
      ...BASE,
      role_kind: null,
      area: null,
      pay_type: null,
      min_experience_years: null,
      max_experience_years: null,
      requirements: null,
      benefits: null,
    };
  });

  it("reads as honest absence, not empty cells, and never crashes", async () => {
    const out = await render();
    // Role has no dash convention behind it — a missing role is "not set", not "—".
    expect(out).toContain(
      '<dt class="kv__k">Role classification</dt><dd class="kv__v">not set</dd>',
    );
    // The list fields say so in words rather than rendering an empty <ul>.
    expect(out).toContain('<dt class="kv__k">Requirements</dt><dd class="kv__v">none listed</dd>');
    expect(out).toContain('<dt class="kv__k">Benefits</dt><dd class="kv__v">none listed</dd>');
    expect(out).not.toContain('<ul class="chips">');
    // "not stated" is the page's own phrase for a missing scalar (Area / Pay type / Experience).
    expect(out).toContain('<dt class="kv__k">Experience</dt><dd class="kv__v">not stated</dd>');
  });

  it("treats an EMPTY array exactly like a missing one — not an empty chip list", async () => {
    stub.job = { ...BASE, requirements: [], benefits: [] };
    const out = await render();
    expect(out).toContain('<dt class="kv__k">Requirements</dt><dd class="kv__v">none listed</dd>');
    expect(out).toContain('<dt class="kv__k">Benefits</dt><dd class="kv__v">none listed</dd>');
    expect(out).not.toContain('<ul class="chips">');
  });
});

describe("the apply-rate tile", () => {
  /** The whole `.stat` tile whose label is `label`, or null. */
  const tile = (out: string, label: string) => {
    const end = out.indexOf(`<span class="stat__label">${label}</span></div>`);
    if (end < 0) return null;
    return out.slice(out.lastIndexOf('<div class="stat', end), end);
  };

  it("keeps its label and states the absence in the VALUE before anyone has seen the posting", async () => {
    stub.job = { ...BASE, applied_count: 0, skipped_count: 0 };
    const out = await render();
    // The Stat component's absent value: a statement in the sans face, not a KPI figure.
    expect(tile(out, "Apply rate")).toBe(
      '<div class="stat"><span class="stat__value stat__value--absent">Not seen yet</span>',
    );
    // The label no longer swaps: there is no tile NAMED "Not seen yet", and no dash figure.
    expect(out).not.toContain('<span class="stat__label">Not seen yet</span>');
    expect(out).not.toContain('<span class="stat__value">—</span>');
  });

  it("shows the measured rate as an ordinary figure under the same label", async () => {
    // BASE: 4 applied, 1 skipped → 80%.
    const out = await render();
    expect(tile(out, "Apply rate")).toBe('<div class="stat"><span class="stat__value">80%</span>');
    expect(out).not.toContain("Not seen yet");
  });

  it("does not call a posting unseen once any decision exists, even with zero applies", async () => {
    stub.job = { ...BASE, applied_count: 0, skipped_count: 3 };
    const out = await render();
    expect(tile(out, "Apply rate")).toBe('<div class="stat"><span class="stat__value">0%</span>');
  });
});

describe("the copy no longer over-claims worker visibility", () => {
  it("drops the false 'workers see' claim and names the role classification as internal", async () => {
    const out = await render();
    expect(out).not.toContain("Exactly what the poster wrote and workers see");
    expect(out).not.toContain("exactly as workers see it");
    expect(out).toContain("The role classification is internal and is not shown to workers");
  });
});

describe("the detail schema is the real contract behind the render", () => {
  it("accepts the full projection and keeps the seven fields", async () => {
    const actual =
      await vi.importActual<typeof EntitiesModule>("../../../../lib/entities");
    const parsed = actual.jobPostingDetailSchema.parse({ ...BASE });
    expect(parsed.role_kind).toBe("cnc_turner");
    expect(parsed.area).toBe("Pimpri-Chinchwad");
    expect(parsed.min_experience_years).toBe(2);
    expect(parsed.max_experience_years).toBe(5);
    expect(parsed.pay_type).toBe("in_hand");
    expect(parsed.requirements).toEqual(["ITI Fitter", "2 years CNC"]);
    expect(parsed.benefits).toEqual(["PF + ESI", "Canteen"]);
  });

  it("keeps role_kind a plain string so an unknown kind survives the parse", async () => {
    const actual =
      await vi.importActual<typeof EntitiesModule>("../../../../lib/entities");
    // If role_kind were narrowed to the closed enum, this would throw — and the page could
    // never receive an unknown kind to fall back on.
    const parsed = actual.jobPostingDetailSchema.parse({ ...BASE, role_kind: "blacksmith" });
    expect(parsed.role_kind).toBe("blacksmith");
  });

  it("tolerates an older server that omits the seven fields entirely", async () => {
    const actual =
      await vi.importActual<typeof EntitiesModule>("../../../../lib/entities");
    const legacy: Record<string, unknown> = { ...BASE };
    for (const k of [
      "role_kind",
      "area",
      "min_experience_years",
      "max_experience_years",
      "pay_type",
      "requirements",
      "benefits",
    ]) {
      delete legacy[k];
    }
    const parsed = actual.jobPostingDetailSchema.parse(legacy);
    expect(parsed.role_kind).toBeUndefined();
    expect(parsed.requirements).toBeUndefined();
  });
});

describe("the header (owner ruling 2026-10-01)", () => {
  it("has a back link to the posting list", async () => {
    const out = await render();
    expect(out).toContain('<a class="backlink" href="/jobs">');
    expect(out).toContain("<span>Postings</span></a>");
  });
});

describe("the event-timeline link (header and result banner) follows read_events", () => {
  // The header renders "View event timeline" from `timelineHref`, and the action-result banner
  // links the same href through `timelineLink(timelineHref)` — so null withholds both.
  it("is handed to the header with read_events", async () => {
    stub.capabilities = ["read_entities", "read_events"];
    await render();
    expect(stub.headerProps?.timelineHref).toBe(`/jobs/${JOB_ID}/timeline`);
  });

  it("is withheld without it — the route would only redirect this reader", async () => {
    stub.capabilities = ["read_entities"];
    await render();
    expect(stub.headerProps?.timelineHref).toBeNull();
  });

  it("is not repeated in the no-decisions state — the header carries it", async () => {
    stub.capabilities = ["read_entities", "read_events"];
    const out = await render();
    expect(out).toContain("No posting decisions yet");
    expect(out).not.toContain("/timeline");
  });

  it("offers the owner once, in the record row, not again in the header", async () => {
    stub.capabilities = ["read_entities", "read_events"];
    const out = await render();
    expect(out.split(`href="/companies/${BASE.payer_id}"`).length - 1).toBe(1);
    expect(stub.headerProps).not.toHaveProperty("payerHref");
  });
});

describe("the posting page calls the posting a posting (owner ruling 2026-10-01)", () => {
  it("never says 'this job' about it", async () => {
    const out = await render();
    expect(out).toContain("What the poster set for this posting.");
    expect(out).not.toMatch(/this job\b/i);
  });

  it("nor in the no-description state", async () => {
    stub.job = { ...BASE, description: null };
    const out = await render();
    expect(out).toContain("The poster published this posting without one");
    expect(out).not.toMatch(/this job\b/i);
  });

  it("names a worker's apply or skip a posting decision — never a job decision (sweep AW-13)", async () => {
    const out = await render();
    expect(out).toContain("Recent posting decisions");
    expect(out).toContain("No posting decisions yet");
    expect(out).not.toMatch(/job decisions?/i);
  });

  it("names the customer who published it 'Customer' — never 'Owner account' (sweep AW-12)", async () => {
    const out = await render();
    expect(out).toContain('<dt class="kv__k">Customer</dt>');
    expect(out).not.toContain("Owner account");
  });
});

/** "Account" is the payer's own settings page; the posting's publisher is its customer. */
describe("the posting page calls its publisher the customer — never an account", () => {
  it("in the suspension notice", async () => {
    stub.job = { ...BASE, status: "suspended", previous_status: "open" };
    const out = await render();
    expect(out).toContain("Its customer is suspended");
    expect(out).toContain("Reinstating the customer restores it to");
    expect(out).not.toMatch(/\baccounts?\b/i);
  });

  it("for a posting ops created directly", async () => {
    stub.job = { ...BASE, payer_id: null };
    const out = await render();
    expect(out).toContain("ops-created (no customer)");
    expect(out).not.toMatch(/\baccounts?\b/i);
  });
});

/**
 * THE CUSTOMER ROW (#2032, sweep AW-28): straight to the customer's own section when the API
 * names the payer's role, with the persona beside the id; the redirecting address when it does not.
 */
describe("the Customer row links the customer's own section", () => {
  const PAYER = BASE.payer_id;

  it("an agency's posting links the one customers section, /companies/<id>, named Agency", async () => {
    // One Companies section holds both kinds since A6 (#2576); the persona is still named.
    stub.job = { ...BASE, payer_role: "agent" };
    const out = await render();
    expect(out).toContain(customerCell(PAYER, `/companies/${PAYER}`, "Agency", "</dd>"));
    expect(out).not.toContain(`href="/agencies/`);
  });

  it("a company's posting links /companies/<id>, named Company", async () => {
    stub.job = { ...BASE, payer_role: "employer" };
    const out = await render();
    expect(out).toContain(customerCell(PAYER, `/companies/${PAYER}`, "Company", "</dd>"));
  });

  it("a null role (an orphaned id) falls back to /companies/<id>, claiming no persona", async () => {
    stub.job = { ...BASE, payer_role: null };
    const out = await render();
    expect(out).toContain(customerCell(PAYER, `/companies/${PAYER}`, null, "</dd>"));
  });

  it("an absent role (an older API) falls back the same way", async () => {
    expect(BASE).not.toHaveProperty("payer_role");
    const out = await render();
    expect(out).toContain(customerCell(PAYER, `/companies/${PAYER}`, null, "</dd>"));
  });
});

describe("recent posting decisions on the data grid (UI revamp P3b)", () => {
  it("draws the console's grid with the worker link; a skip has no online-interview control", async () => {
    stub.decisions = [
      {
          id: "ap-1",
          worker_id: "44444444-4444-4444-8444-44444444440a",
          job_id: "10b00000-0000-4000-8000-000000000001",
          job_posting_id: "10b00000-0000-4000-8000-000000000001",
          action: "skipped",
          reason: "too_far",
          source_surface: "feed",
          match_tier: 1,
          engine_version: "v7",
          created_at: "2026-12-10T06:00:00.000Z",
        },
    ];
    try {
      const html = await render();
      expect(html).toContain('<caption class="sr-only">Recent decisions on this posting</caption>');
      expect(html).toContain('<table class="table grid__table"');
      expect(html).toContain('href="/candidates/44444444-4444-4444-8444-44444444440a"');
      expect(html).not.toContain('class="grid__link"');
    } finally {
      stub.decisions = [];
    }
  });
});

/**
 * #3274 — an ops admin publishes a job staff drafted for a company (owner ruling 16 Dec 2026).
 * Offered only where the API would accept it: a staff draft, for `manage_postings`.
 */
describe("Publish now on a staff draft", () => {
  const STAFF_DRAFT = { ...BASE, status: "draft", posted_by: "staff", published_at: null };
  const OPS = ["read_entities", "manage_postings"];
  const button = /<button type="button" class="btn btn--primary">.*?<span>Publish now<\/span>/;

  it("is offered on a staff draft, with the company it would be published for", async () => {
    stub.capabilities = OPS;
    stub.job = { ...STAFF_DRAFT };
    const out = await render();
    expect(out).toContain("Staff draft, not live yet");
    expect(out).toContain("<strong>A Pune workshop</strong>");
    expect(out).toMatch(button);
  });

  it.each([
    ["a company's own draft", OPS, { posted_by: "company" }],
    ["a staff job that is already live", OPS, { status: "open" }],
    ["a closed staff job", OPS, { status: "closed" }],
    ["an analyst", ["read_entities"], {}],
  ])("is not offered for %s", async (_who, capabilities, over) => {
    stub.capabilities = [...capabilities];
    stub.job = { ...STAFF_DRAFT, ...over };
    const out = await render();
    expect(out).not.toContain("Publish now");
    expect(out).not.toContain("Staff draft, not live yet");
  });

  it.each([
    ["names no trade", null],
    ["names a role companies can't post", "cnc_operator"],
  ])("says why instead of offering a publish that must fail when it %s", async (_why, roleKind) => {
    stub.capabilities = OPS;
    stub.job = { ...STAFF_DRAFT, role_kind: roleKind };
    const out = await render();
    expect(out).toContain("Staff draft, not live yet");
    expect(out).toContain("The company picks a trade, then");
    expect(out).not.toMatch(button);
  });
});
