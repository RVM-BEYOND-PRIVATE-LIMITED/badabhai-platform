import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * What the Dashboard RENDERS around its partial failures and its links into the log.
 *
 *  - The summary read (AI spend + volume) failing left prose alone — "Reload to try again" —
 *    where the same partial failure on a detail page offers a Retry (sweep AW-15).
 *  - The Recent activity panel is gone: the dashboard no longer links the whole `/events`
 *    log. A single breach kind links its filtered slice; several kinds carry no log link.
 *
 * The three data seams are mocked; the page and its components are real.
 */
const stub = vi.hoisted(() => ({
  metrics: null as unknown,
  /** The window each read was asked for, in call order (#2572). */
  metricsWindows: [] as (number | undefined)[],
  summaryWindows: [] as (number | undefined)[],
  overviewWindows: [] as number[],
}));

vi.mock("../../lib/auth", () => ({
  requireSession: async () => ({
    adminId: "a-1",
    role: "ops_admin",
    capabilities: ["read_events", "read_entities"],
  }),
}));

vi.mock("../../lib/events", () => ({
  getMetrics: async (windowDays?: number) => {
    stub.metricsWindows.push(windowDays);
    return stub.metrics;
  },
  getHealth: async () => ({
    status: "ok",
    service: "api",
    environment: "production",
    timestamp: "2026-10-01T09:00:00.000Z",
    checks: { db: "up" },
  }),
}));

// The summary read FAILS throughout: its failure state is what this file asserts, and the two
// panels it would otherwise feed have their own render tests.
vi.mock("../../lib/dashboard", () => ({
  getDashboardSummary: async (windowDays?: number) => {
    stub.summaryWindows.push(windowDays);
    throw new TypeError("fetch failed");
  },
}));

vi.mock("../../lib/dashboard-overview", () => ({
  getDashboardOverview: async (windowDays: number) => {
    stub.overviewWindows.push(windowDays);
    return {
      generated_at: "2026-12-15T06:00:00.000Z",
      window_days: windowDays,
      comparison_days: windowDays,
      candidates: {
        total: 120,
        new_in_window: windowDays,
        previous_new: 10,
        by_status: [
          { key: "active", count: 110 },
          { key: "pending", count: 8 },
          { key: "suspended", count: 2 },
        ],
      },
      companies: {
        total: 40,
        new_in_window: 4,
        previous_new: 2,
        by_kind: [{ key: "employer", count: 33 }],
        by_status: [{ key: "active", count: 36 }],
        by_verification: [{ key: "verified", count: 30 }],
      },
      activity: {
        applications_applied: 12,
        previous_applications_applied: 8,
        unlocks_issued: 5,
        previous_unlocks_issued: 4,
        postings_published: 3,
        previous_postings_published: 2,
        postings_open: 4,
        postings_total: 10,
      },
      series: [
        {
          day: "2026-12-14",
          new_candidates: 2,
          new_companies: 1,
          postings_published: 1,
          applications_applied: 3,
          unlocks_issued: 1,
        },
      ],
    };
  },
}));

const { default: DashboardPage } = await import("./page");

const metrics = (breaches: { key: string; count: number }[]) => ({
  window_days: 7,
  by_event_name: [],
  by_day: [],
  by_actor_type: [],
  funnel: [],
  breaches,
  k_anon_floor: 5,
});

beforeEach(() => {
  stub.metrics = metrics([]);
  stub.metricsWindows = [];
  stub.summaryWindows = [];
  stub.overviewWindows = [];
});

const render = async (searchParams: Record<string, string | undefined> = {}) =>
  renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve(searchParams) }));

describe("the summary's partial failure", () => {
  it("offers a Retry of this page — and the copy no longer also says reload", async () => {
    const out = await render();
    expect(out).toContain("AI spend and volume could not be loaded");
    expect(out).toMatch(/href="\/">(<i [^>]*><\/i>)?Retry<\/a>/);
    expect(out).not.toMatch(/reload/i);
  });

  it("repeats the address as it was asked for", async () => {
    const out = await render({ denied: "manage_admins" });
    expect(out).toMatch(/href="\/\?denied=manage_admins">(<i [^>]*><\/i>)?Retry<\/a>/);
  });
});

describe("no whole-log link on the dashboard", () => {
  const eventsLinks = (out: string) => out.split('href="/events"').length - 1;

  it("with one kind of cap tripped, only the filtered breach link exists", async () => {
    stub.metrics = metrics([
      { key: "ai.spend_cap_exceeded", count: 2 },
      { key: "unlock.cap_exceeded", count: 0 },
    ]);
    const out = await render();
    expect(out).toContain("2 cap breaches");
    expect(out).toContain('href="/events?eventName=ai.spend_cap_exceeded"');
    expect(eventsLinks(out)).toBe(0);
    // "View events" names the whole log — the dashboard no longer links it.
    expect(out.split(">View events<").length - 1).toBe(0);
    expect(out).toContain(">View these breaches<");
  });

  it("with several kinds tripped, there is no link to the log at all", async () => {
    stub.metrics = metrics([
      { key: "ai.spend_cap_exceeded", count: 2 },
      { key: "unlock.cap_exceeded", count: 1 },
    ]);
    const out = await render();
    expect(out).toContain("3 cap breaches");
    expect(eventsLinks(out)).toBe(0);
    expect(out.split(">View events<").length - 1).toBe(0);
  });
});

describe("the 7 / 30 / 90-day window (#2572)", () => {
  /** The segment the control marks as chosen. */
  const current = (out: string) =>
    /<a [^>]*class="seg__option"[^>]*aria-current="page"[^>]*>([^<]*)<\/a>/.exec(out)?.[1] ??
    /<a [^>]*aria-current="page"[^>]*class="seg__option"[^>]*>([^<]*)<\/a>/.exec(out)?.[1];

  it("defaults to 30 days — both APIs' own default, so `/` reads the same numbers", async () => {
    const out = await render();
    expect(current(out)).toBe("30 days");
    expect(stub.metricsWindows).toEqual([30]);
    expect(stub.summaryWindows).toEqual([30]);
    expect(stub.overviewWindows).toEqual([30]);
  });

  it("sends the chosen window to ALL reads", async () => {
    const out = await render({ window: "90" });
    expect(current(out)).toBe("90 days");
    expect(stub.metricsWindows).toEqual([90]);
    expect(stub.summaryWindows).toEqual([90]);
    expect(stub.overviewWindows).toEqual([90]);
  });

  it("ignores a window it does not offer, rather than forwarding it", async () => {
    await render({ window: "13" });
    expect(stub.metricsWindows).toEqual([30]);
    expect(stub.overviewWindows).toEqual([30]);
  });

  it("renders the windowed overview beside the existing panels", async () => {
    const out = await render({ window: "30" });
    expect(out).toContain("Marketplace momentum");
    expect(out).toContain("New candidates per IST day over the last 30 days.");
    expect(out).toContain("This window: 3 postings published");
    // All four momentum metric switches are present as real buttons.
    for (const label of [
      "New candidates",
      "New companies",
      "Postings published",
      "Applications",
      "Unlocks",
    ]) {
      expect(out).toContain(`>${label}</button>`);
    }
  });

  it("replaces the 'Window' tile — the period is a choice, not a figure", async () => {
    const out = await render();
    expect(out).toContain('aria-label="Reporting window"');
    expect(out).not.toMatch(/stat__label">Window</);
    expect(out).toContain('href="/?window=7"');
    expect(out).toContain('href="/?window=90"');
  });

  it("keeps the window and the denied notice in Retry", async () => {
    const out = await render({ window: "7", denied: "manage_admins" });
    expect(out).toMatch(/href="\/\?window=7&amp;denied=manage_admins">(<i [^>]*><\/i>)?Retry<\/a>/);
  });
});

describe("a simulated dependency is announced once (#2572)", () => {
  it("the health panel no longer repeats the mock explanation", async () => {
    const out = await render();
    expect(out).not.toContain("means that dependency is simulated");
  });
});
