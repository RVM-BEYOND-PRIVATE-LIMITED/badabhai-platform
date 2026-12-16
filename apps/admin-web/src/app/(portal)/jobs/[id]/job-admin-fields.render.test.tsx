import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("./job-admin-fields-actions", () => ({ updateJobAdminFieldsAction: vi.fn() }));

const { JobAdminFields } = await import("./job-admin-fields");

/**
 * UI revamp P3b — the posting's admin-only edit form folds under its panel heading: every value it
 * sets is in "Posting content" below, so the page leads with the record, and the fields open with
 * one click. Folded is not removed: the form is still in the page.
 */
describe("the interview and job details form, folded", () => {
  const html = renderToStaticMarkup(
    <JobAdminFields
      postingId="10b00000-0000-4000-8000-000000000001"
      job={
        {
          id: "10b00000-0000-4000-8000-000000000001",
          employment_type: "full_time",
          interview_mode: "walk_in",
          interview_address: "Plot 12, MIDC Bhosari",
          interview_at: null,
          location_label: "MIDC Bhosari",
          city: "Pune",
          area: "Bhosari",
        } as never
      }
    />,
  );

  it("keeps the panel heading and sits closed under it", () => {
    expect(html).toContain(">Interview and job details</h2>");
    expect(html).toContain('<details class="disclosure job-admin__edit">');
    expect(html).toContain("Edit interview and job details</summary>");
  });

  it("still holds the whole form and its save button", () => {
    const fold = html.indexOf('<details class="disclosure job-admin__edit">');
    expect(html.indexOf("<form", fold)).toBeGreaterThan(fold);
    expect(html).toContain("Save job details");
  });
});
