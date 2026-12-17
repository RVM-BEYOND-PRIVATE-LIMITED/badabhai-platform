import { beforeEach, describe, expect, it, vi } from "vitest";

/** #3274 — "Publish now" for a job staff drafted for a company. */
const adminFetch = vi.fn();

class FakeRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: Record<string, unknown>,
  ) {
    super(message);
  }
}

vi.mock("../../../../lib/admin-http", () => ({
  adminFetch: (...a: unknown[]) => adminFetch(...a),
  isAdminRequestError: (e: unknown) => e instanceof FakeRequestError,
  isAdminUnauthorized: () => false,
  isAdminForbidden: () => false,
}));

const { publishStaffDraftAction } = await import("./publish-staff-draft-actions");
const { PUBLISH_UNANSWERED } = await import("./publish-staff-draft-copy");

const POSTING = "70b12000-0001-4a00-8000-000000000001";
const input = {
  postingId: POSTING,
  reasonCode: "other",
  reasonText: "The company asked us to put it live.",
};
const refusal = async (err: Error) => {
  const res = await refused(err);
  return res.ok ? "" : res.error;
};
const refused = async (err: Error) => {
  adminFetch.mockRejectedValueOnce(err);
  const res = await publishStaffDraftAction(input);
  expect(res.ok).toBe(false);
  return res;
};

beforeEach(() => {
  adminFetch.mockReset();
});

describe("publishStaffDraftAction", () => {
  it("publishes with the trimmed reason and says the job is live", async () => {
    adminFetch.mockResolvedValueOnce({ posting_id: POSTING, company_id: "c", status: "open" });
    const res = await publishStaffDraftAction({ ...input, reasonText: `  ${input.reasonText}  ` });
    expect(adminFetch).toHaveBeenCalledWith(
      `/admin/postings/${POSTING}/publish-for-company`,
      expect.objectContaining({
        method: "POST",
        body: { reason_code: "other", reason_text: input.reasonText },
      }),
    );
    expect(res).toEqual({
      ok: true,
      changed: true,
      message: "The job is live in the company's name. The company is emailed if it has an address.",
    });
  });

  it.each([
    ["a short reason", { ...input, reasonText: "too short" }],
    ["an unknown reason code", { ...input, reasonCode: "because" }],
    ["an id that is not one", { ...input, postingId: ".." }],
  ])("sends nothing for %s", async (_what, bad) => {
    expect((await publishStaffDraftAction(bad)).ok).toBe(false);
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("names the missing trade, read from the refusal's reason and not its text", async () => {
    const text = await refusal(
      new FakeRequestError(400, "reworded", { reason: "posting_trade_required" }),
    );
    expect(text).toContain("A live job must name a trade companies can post");
  });

  it("does not blame the trade for another 400", async () => {
    expect(await refusal(new FakeRequestError(400, "reason_text refused"))).not.toContain("trade");
  });

  it("says a 404 may be a suspended or archived company", async () => {
    expect(await refusal(new FakeRequestError(404, "Job posting not found"))).toContain(
      "suspended or archived",
    );
  });

  it("says a 409 may already be live", async () => {
    expect(await refusal(new FakeRequestError(409, "only a draft staff created"))).toContain(
      "may already be live",
    );
  });

  // The API publishes, then emails the company: a slow email outlasts this portal's 15s timeout.
  it.each([
    ["a timeout", 0],
    ["a server error after the publish", 500],
    ["a gateway timeout", 504],
    ["an answer that could not be read", 200],
  ])("never says try again about a job that may be live: %s", async (_what, status) => {
    expect(await refusal(new FakeRequestError(status, "x"))).toBe(PUBLISH_UNANSWERED);
  });

  it.each([
    [0, true],
    [500, true],
    [409, true],
    [400, undefined],
    [404, undefined],
  ])("marks the job as maybe live only when it may be (status %s)", async (status, maybeLive) => {
    expect((await refused(new FakeRequestError(status, "x"))).maybeLive).toBe(maybeLive);
  });

  it("sends the operator to the job page: a refresh of the create form would lose the draft", async () => {
    for (const status of [0, 409]) {
      const text = await refusal(new FakeRequestError(status, "x"));
      expect(text).toContain("Open the job page to check");
      expect(text).not.toMatch(/refresh/i);
    }
  });
});
