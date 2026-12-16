import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { decl, globalsCss, rules } from "../../../../test/css-rules";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const { CompanyFilterBar } = await import("./company-filter-bar");

/**
 * UI revamp P2b — the Companies filters fit ONE row: name, status, verification and Apply. Kind
 * (which also has its chips above the panel), city, GSTIN, the two dates, the order and the page
 * size fold under "More filters", which is open whenever one of them is set — a filter narrowing
 * the list is never hidden behind a closed toggle.
 */
const NONE = {
  name: "",
  kind: "",
  status: "",
  verification: "",
  city: "",
  gst: "",
  registeredFromDate: "",
  registeredToDate: "",
  sort: "",
  size: "25",
  nameSearchAvailable: true,
};
const render = (over: Partial<typeof NONE> = {}) =>
  renderToStaticMarkup(<CompanyFilterBar {...NONE} {...over} />);
const labels = (html: string) =>
  [...html.matchAll(/class="field__label">([^<]+)</g)].map((m) => m[1]);

describe("one row of filters, the rest under More filters", () => {
  it("the first row is name, status, verification and Apply; seven fields fold below", () => {
    const html = render();
    const more = html.indexOf('<details class="filters__more"');
    expect(more).toBeGreaterThan(0);
    expect(labels(html.slice(0, more))).toEqual(["Name", "Status", "Verification"]);
    expect(html.slice(0, more)).toContain(">Apply");
    expect(labels(html.slice(more))).toEqual([
      "Kind",
      "City",
      "GSTIN",
      "Registered on or after (IST)",
      "Registered on or before (IST)",
      "Order",
      "Per page",
    ]);
  });

  it("is closed and uncounted on the bare list", () => {
    const html = render();
    expect(html).toContain('<details class="filters__more">');
    expect(html).toContain("More filters</summary>");
  });

  it("opens, with a count, when a folded filter is set (a non-default page size counts)", () => {
    const html = render({ city: "Pune", sort: "oldest", size: "50" });
    expect(html).toContain('<details class="filters__more" open="">');
    expect(html).toContain("More filters (3)</summary>");
    // A first-row filter does not open it.
    expect(render({ status: "active" })).toContain('<details class="filters__more">');
  });

  it("the disclosure spans the panel, and its toggle is a quiet tertiary button", () => {
    const html = render();
    expect(html).toContain('<summary class="btn btn--tertiary btn--sm">');
    const more = rules(globalsCss()).find((r) => r.selector === ".filters__more");
    expect(decl(more!.body, "grid-column")).toBe("1 / -1");
  });
});
