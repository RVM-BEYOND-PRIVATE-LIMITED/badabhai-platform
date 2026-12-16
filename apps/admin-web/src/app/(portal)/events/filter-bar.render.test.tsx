import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const { EventFilterBar } = await import("./filter-bar");

/**
 * UI revamp P2d — the Events filters fit ONE row: event name, actor type, subject type and Apply.
 * The correlation id and the date window fold under "More filters", open with a count whenever
 * one of them is set: a row's correlation-id link lands on a list it narrows, and that filter is
 * never hidden behind a closed toggle.
 */
const NONE = {
  eventName: "",
  actorType: "",
  subjectType: "",
  correlationId: "",
  occurredFrom: "",
  occurredTo: "",
};
const render = (over: Partial<typeof NONE> = {}) =>
  renderToStaticMarkup(<EventFilterBar {...NONE} {...over} />);
const labels = (html: string) =>
  [...html.matchAll(/class="field__label">([^<]+)</g)].map((m) => m[1]);

describe("one row of event filters, the rest under More filters", () => {
  it("the first row is the event, its actor and subject types, and Apply", () => {
    const html = render();
    const more = html.indexOf('<details class="filters__more"');
    expect(more).toBeGreaterThan(0);
    expect(labels(html.slice(0, more))).toEqual(["Event name", "Actor type", "Subject type"]);
    expect(html.slice(0, more)).toContain(">Apply");
    expect(labels(html.slice(more))).toEqual(["Correlation id", "From (IST)", "To (IST)"]);
  });

  it("is closed on the bare list and open with a count when a folded filter is set", () => {
    expect(render()).toContain('<details class="filters__more">');
    const linked = render({ correlationId: "0b7c5d2e-1f3a-4c8e-9d61-2a4f6b8c0e13" });
    expect(linked).toContain('<details class="filters__more" open="">');
    expect(linked).toContain("More filters (1)</summary>");
    // A first-row filter does not open it.
    expect(render({ actorType: "worker" })).toContain('<details class="filters__more">');
  });
});
