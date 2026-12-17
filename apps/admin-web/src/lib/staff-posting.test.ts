import { beforeEach, describe, expect, it, vi } from "vitest";

const adminFetch = vi.fn();
vi.mock("./admin-http", () => ({ adminFetch: (...a: unknown[]) => adminFetch(...a) }));

const { createStaffPosting, listPostableCompanies, publishStaffPosting } = await import(
  "./staff-posting"
);

const POSTING = "70b12000-0001-4a00-8000-000000000001";
const COMPANY = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";
const REASON = "The company asked us to put it live.";

beforeEach(() => {
  adminFetch.mockReset();
});

describe("publishStaffPosting (#3274)", () => {
  it("POSTs the reason, and nothing else, to publish-for-company", async () => {
    adminFetch.mockResolvedValueOnce({ posting_id: POSTING, company_id: COMPANY, status: "open" });
    await publishStaffPosting(POSTING, { reasonCode: "other", reasonText: REASON });
    expect(adminFetch).toHaveBeenCalledWith(
      `/admin/postings/${POSTING}/publish-for-company`,
      expect.objectContaining({
        method: "POST",
        body: { reason_code: "other", reason_text: REASON },
      }),
    );
  });
});

describe("createStaffPosting names the trade", () => {
  const input = {
    companyId: COMPANY,
    orgLabel: "Acme Tools",
    roleTitle: "CNC Turner",
    reasonCode: "other",
    reasonText: REASON,
  };
  const body = () => (adminFetch.mock.calls[0]![1] as { body: Record<string, unknown> }).body;

  it("sends role_kind when one was chosen: without it the draft can never be published", async () => {
    adminFetch.mockResolvedValueOnce({});
    await createStaffPosting({ ...input, roleKind: "cnc_turner" });
    expect(body().role_kind).toBe("cnc_turner");
  });

  it("leaves it out when the company is to pick the trade", async () => {
    adminFetch.mockResolvedValueOnce({});
    await createStaffPosting(input);
    expect(body()).not.toHaveProperty("role_kind");
  });
});

describe("listPostableCompanies", () => {
  const item = (id: string, status: string, org_name?: string | null) => ({ id, status, org_name });
  const page = (items: unknown[], total = items.length) => ({
    items,
    page: 1,
    page_size: 25,
    total,
    total_pages: 1,
    name_search_available: true,
  });
  const query = (call: number) =>
    new URLSearchParams(String(adminFetch.mock.calls[call]![0]).split("?")[1]);

  it("reads active and pending employers, and never suspended or archived ones", async () => {
    adminFetch
      .mockResolvedValueOnce(page([item("c-1", "active", "Acme Tools")]))
      .mockResolvedValueOnce(page([item("c-2", "pending", "Campus Forge")]));
    const result = await listPostableCompanies();

    expect(adminFetch).toHaveBeenCalledTimes(2);
    expect([query(0).get("status"), query(1).get("status")]).toEqual(["active", "pending"]);
    expect([query(0).get("kind"), query(1).get("kind")]).toEqual(["employer", "employer"]);
    expect(result).toEqual({
      companies: [
        { id: "c-1", name: "Acme Tools", pending: false },
        { id: "c-2", name: "Campus Forge", pending: true },
      ],
      more: false,
      searchAvailable: true,
    });
  });

  it("says when this environment cannot search names, so the screen does not offer it", async () => {
    adminFetch.mockResolvedValue({ ...page([]), name_search_available: false });
    expect((await listPostableCompanies()).searchAvailable).toBe(false);
  });

  it("spends at most 50 names of the hourly name budget per read", async () => {
    adminFetch.mockResolvedValue(page([]));
    await listPostableCompanies();
    expect(Number(query(0).get("page_size")) + Number(query(1).get("page_size"))).toBe(50);
  });

  it("passes the name to both reads, and says when more companies match than are listed", async () => {
    adminFetch
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page([item("c-2", "pending", "Forge One")], 480));
    const result = await listPostableCompanies("forge");
    expect([query(0).get("name"), query(1).get("name")]).toEqual(["forge", "forge"]);
    expect(result.more).toBe(true);
  });

  it("keeps a company whose name was not disclosed, as no name", async () => {
    adminFetch.mockResolvedValueOnce(page([item("c-1", "active")])).mockResolvedValueOnce(page([]));
    expect((await listPostableCompanies()).companies[0]).toEqual({
      id: "c-1",
      name: null,
      pending: false,
    });
  });
});
