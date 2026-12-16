import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PageHeaderContent } from "../../../../components/page-header";

/**
 * What one worker's DETAIL page renders after the 2026-08-18 name ruling.
 *
 * The CTO was shown the security recommendation to put names on the detail page only for v1 and
 * chose BOTH surfaces, so this page carries the name as its heading. That is the assertion this
 * file is really about: a heading is a single value with no dash convention behind it, so the
 * null case has to fall back to something rather than render an empty line — and the id it falls
 * back to must not disappear when a name IS present, because the id is the join onto the spine.
 */

const stub = vi.hoisted(() => {
  class RequestError extends Error {
    constructor(readonly status: number) {
      super(`the admin API returned ${status}`);
    }
  }
  return {
    RequestError,
    capabilities: ["read_entities", "read_identity"] as string[],
    worker: null as Record<string, unknown> | null,
    /** The props the page handed the (stubbed) client header on the last render. */
    headerProps: null as null | { timelineHref: string | null; journeyHref: string | null },
    /** Set to make the posting-decisions read fail. */
    appsFailure: null as unknown,
    /** The posting decisions the read returns (UI revamp P3b's grid test sets some). */
    apps: [] as unknown[],
  };
});

vi.mock("../../../../lib/auth", () => ({
  requireCapability: async () => ({
    adminId: "a-1",
    role: "ops_admin",
    capabilities: stub.capabilities,
  }),
}));

vi.mock("../../../../lib/admin-http", () => ({
  isAdminRequestError: (err: unknown) => err instanceof stub.RequestError,
}));

vi.mock("../../../../lib/entities", () => ({
  getWorker: async () => stub.worker,
  listApplications: async () => {
    if (stub.appsFailure) throw stub.appsFailure;
    return { items: stub.apps, nextCursor: null };
  },
}));

// The header is a Client Component using `useRouter`, which needs an app-router context this
// renderer does not provide. Stubbed to render the shared PageHeader from the server-built
// `header` it is handed (back link, title, description) — the part this file is testing.
vi.mock("./worker-detail-header", async () => {
  const { PageHeader } = await import("../../../../components/page-header");
  return {
    WorkerDetailHeader: (
      props: { header: PageHeaderContent } & NonNullable<typeof stub.headerProps>,
    ) => {
      stub.headerProps = props;
      return <PageHeader {...props.header} />;
    },
  };
});

const { default: WorkerDetailPage } = await import("./page");

const WORKER_ID = "5eeded00-0001-4a00-8000-000000000001";

const FACELESS = {
  id: WORKER_ID,
  status: "active",
  preferred_language: "hi",
  has_photo: false,
  resume_show_photo: true,
  resume_night_shift_ready: false,
  deletion_scheduled_at: null,
  created_at: "2026-08-19T09:00:00.000Z",
  updated_at: "2026-08-19T09:00:00.000Z",
  profile_status: "confirmed",
  profile_updated_at: "2026-08-19T09:30:00.000Z",
  has_resume: true,
  application_count: 3,
  unlock_count: 1,
};

beforeEach(() => {
  stub.capabilities = ["read_entities", "read_identity"];
  stub.worker = { ...FACELESS, full_name: "Ramesh Kumar" };
  stub.appsFailure = null;
});

const render = async () =>
  renderToStaticMarkup(await WorkerDetailPage({ params: Promise.resolve({ id: WORKER_ID }) }));

describe("the heading, when a name was disclosed", () => {
  it("is the NAME, and is not set in the monospace id face", async () => {
    // `mono` is an opaque-identifier treatment. A person's name in it reads as a machine token.
    const out = await render();
    expect(out).toContain('<h1 class="page__title">Ramesh Kumar</h1>');
  });

  it("keeps the full id on the page — as a record row, not only in a link", async () => {
    const out = await render();
    expect(out).toContain(`<span class="mono">${WORKER_ID}</span>`);
  });

  it("adds a Name row to the record, and says the plaintext is response-scoped", async () => {
    const out = await render();
    expect(out).toContain("Name");
    expect(out).toContain("decrypted for this response only");
  });

  it("says the page now answers WHO as well as what", async () => {
    const out = await render();
    expect(out).toContain("what they did, and who they are");
  });
});

describe("the heading, when the worker never gave us a name", () => {
  beforeEach(() => {
    stub.worker = { ...FACELESS, full_name: null };
  });

  it("falls back to the short id rather than rendering an empty heading", async () => {
    // The layout-collapse case, and the reason the heading is not simply `{worker.full_name}`.
    const out = await render();
    expect(out).toContain('<h1 class="page__title mono">5eed…0001</h1>');
  });

  it("drops the WHO clause instead of claiming an identity it does not have", async () => {
    const out = await render();
    expect(out).toContain("what they did, registered");
    expect(out).not.toContain("who they are");
  });

  it("still shows the Name row, dashed — this read WAS disclosed", async () => {
    // The distinction that makes the dash honest: the server told us nobody recorded a name.
    // Hiding the row here would make "disclosed and empty" look like "withheld".
    const out = await render();
    expect(out).toContain('title="No name on record for this account."');
  });

  it("renders a BLANK name exactly as a null one", async () => {
    stub.worker = { ...FACELESS, full_name: "   " };
    const out = await render();
    expect(out).toContain('<h1 class="page__title mono">5eed…0001</h1>');
    expect(out).toContain('title="No name on record for this account."');
  });
});

describe("an analyst", () => {
  beforeEach(() => {
    stub.capabilities = ["read_entities"];
    stub.worker = { ...FACELESS };
  });

  it("gets the id heading and NO Name row at all", async () => {
    const out = await render();
    expect(out).toContain('<h1 class="page__title mono">5eed…0001</h1>');
    expect(out).not.toContain("No name on record");
  });

  it("is told the omission is about their role, not about this worker", async () => {
    const out = await render();
    expect(out).toContain("Names are not served to your role");
    expect(out).not.toContain("decrypted for this response only");
  });

  it("sees no withheld banner", async () => {
    const out = await render();
    expect(out).not.toContain("Names are withheld on this page");
  });

  it("keeps the rest of the record intact", async () => {
    const out = await render();
    // The timeline/journey links live inside the stubbed header, so the record and activity
    // panels are what this asserts — everything the page itself renders.
    expect(out).toContain(`<span class="mono">${WORKER_ID}</span>`);
    expect(out).toContain("Resume generated");
    expect(out).toContain("Contact unlocks");
    expect(out).toContain("Night shift ready");
  });
});

describe("an entitled admin whose budget is spent", () => {
  beforeEach(() => {
    stub.capabilities = ["read_entities", "read_identity"];
    stub.worker = { ...FACELESS };
  });

  it("explains the id heading rather than leaving it looking like a regression", async () => {
    const out = await render();
    expect(out).toContain("Names are withheld on this page");
    expect(out).toContain("hourly name budget");
    expect(out).toContain('<h1 class="page__title mono">5eed…0001</h1>');
  });

  it("does NOT dash a Name row — nothing was disclosed to dash", async () => {
    const out = await render();
    expect(out).not.toContain("No name on record");
  });

  it("does not tell them their role lacks the capability", async () => {
    const out = await render();
    expect(out).not.toContain("Names are not served to your role");
  });

  it("does NOT claim a name was decrypted, eight lines under a banner saying none was", async () => {
    // The Record panel's subtitle was a two-way branch (`posture === "faceless" ? … : …`) over a
    // THREE-valued posture, so `capped` fell through into the named copy — the page rendered
    // "Names are withheld on this page" and then, in the panel below, "The name is decrypted for
    // this response only." Both on the same screen, one of them false.
    const out = await render();
    expect(out).not.toContain("The name is decrypted for this response only");
    expect(out).toContain("No name was decrypted for this response");
  });
});

describe("the deletion banner still wins its own space", () => {
  it("renders alongside a withheld banner rather than being replaced by it", async () => {
    // Two banners can be true at once, and the deletion one is the irreversible fact on the
    // page. A withheld-names notice must never be what pushes it off the screen.
    stub.worker = { ...FACELESS, deletion_scheduled_at: "2026-09-01T00:00:00.000Z" };
    const out = await render();
    expect(out).toContain("Names are withheld on this page");
    expect(out).toContain("Deletion scheduled.");
  });
});

describe("the header (owner ruling 2026-10-01)", () => {
  it("has a back link to the real parent, named as that page names itself", async () => {
    const out = await render();
    expect(out).toContain('<a class="backlink" href="/candidates">');
    expect(out).toContain("<span>Candidates</span></a>");
  });
});

describe("the event-timeline link follows read_events (an affordance; the route keeps its gate)", () => {
  it("is offered to a session that may open the timeline", async () => {
    stub.capabilities = ["read_entities", "read_events"];
    await render();
    expect(stub.headerProps?.timelineHref).toBe(`/candidates/${WORKER_ID}/timeline`);
  });

  it("is withheld from one that may not — the route would only redirect them", async () => {
    stub.capabilities = ["read_entities"];
    await render();
    expect(stub.headerProps?.timelineHref).toBeNull();
    // The journey is a different capability and stays.
    expect(stub.headerProps?.journeyHref).toBe(`/candidates/${WORKER_ID}/journey`);
  });
});

/**
 * A worker's apply or skip on a Posting is a POSTING decision — "Job" is a retired noun (owner
 * ruling 2026-10-01; sweep AW-13). And the decisions table's failure offers a Retry, like the
 * same state on the posting and customer pages (AW-15): it was prose alone.
 */
describe("the posting decisions", () => {
  it("are named posting decisions — the counter, the table and its empty state", async () => {
    const out = await render();
    expect(out).toContain("Posting decisions");
    expect(out).toContain("Recent posting decisions");
    expect(out).toContain("No posting decisions yet");
    expect(out).not.toMatch(/job decisions?/i);
  });

  it("a failed read says the table is missing, and offers a Retry of this page", async () => {
    stub.appsFailure = new TypeError("fetch failed");
    const out = await render();
    expect(out).toContain("Posting decisions could not be loaded");
    expect(out).toMatch(
      /href="\/candidates\/5eeded00-0001-4a00-8000-000000000001">(<i [^>]*><\/i>)?Retry<\/a>/,
    );
    // One instruction per failure: a Retry button, so the copy no longer also says "reload".
    expect(out).not.toMatch(/reload/i);
    expect(out).not.toMatch(/job decisions?/i);
  });
});

describe("recent posting decisions on the data grid (UI revamp P3b)", () => {
  it("draws the console's grid: 44px rows, the day at its end, the posting link and its copy", async () => {
    stub.apps = [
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
      expect(html).toContain('<caption class="sr-only">Recent posting decisions</caption>');
      expect(html).toContain('<table class="table grid__table"');
      expect(html).toContain(
        '<td class="grid__cell--num"><time dateTime="2026-12-10T06:00:00.000Z"',
      );
      expect(html).toContain('href="/jobs/10b00000-0000-4000-8000-000000000001"');
      expect(html).toContain("too far");
      // A decision has no page of its own: no row link, and no column chooser on a ten-row panel.
      expect(html).not.toContain('class="grid__link"');
      expect(html).not.toContain(">Columns<");
    } finally {
      stub.apps = [];
    }
  });
});
