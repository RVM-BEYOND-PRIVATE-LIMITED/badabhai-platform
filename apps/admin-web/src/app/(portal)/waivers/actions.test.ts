import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #2992 — the waiver action's end-date rules. A set carries `ends_on` only when the operator
 * filled it; a past India day or a malformed day never reaches the API; the API's 409 (an
 * end date already in force) and its switched-off 400 get their own clear sentences.
 */
const adminFetch = vi.fn();

class FakeRequestError extends Error {
  status: number;
  body?: Record<string, unknown>;
  constructor(status: number, message = "boom", body?: Record<string, unknown>) {
    super(message);
    this.name = "AdminRequestError";
    this.status = status;
    this.body = body;
  }
}

vi.mock("../../../lib/admin-http", () => ({
  adminFetch: (...args: unknown[]) => adminFetch(...args),
  AdminRequestError: FakeRequestError,
  isAdminRequestError: (e: unknown) => e instanceof FakeRequestError,
  isAdminUnauthorized: (e: unknown) => e instanceof FakeRequestError && e.status === 401,
  isAdminForbidden: (e: unknown) => e instanceof FakeRequestError && e.status === 403,
}));

const { setWaiverAction } = await import("./actions");
const { WAIVER_END_DATE_INVALID, WAIVER_END_DATE_PAST } = await import(
  "../../../lib/waiver-end-date"
);

const COMPANY = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";
const REASON = "Placement team waived the contact cost for this drive.";
const TODAY = new Date("2026-11-20T05:00:00.000Z");

const response = (over: Record<string, unknown> = {}) => ({
  active: true,
  changed: true,
  waiver: null,
  ...over,
});

beforeEach(() => {
  adminFetch.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("setWaiverAction end dates", () => {
  it("sends ends_on on a set that has one", async () => {
    adminFetch.mockResolvedValueOnce(response());
    const result = await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: true,
      reasonText: REASON,
      endsOn: "2026-12-31",
    });
    expect(result.ok).toBe(true);
    const [, opts] = adminFetch.mock.calls[0]! as [
      string,
      { body: Record<string, unknown> },
    ];
    expect(opts.body.ends_on).toBe("2026-12-31");
  });

  it("omits ends_on on an open-ended set", async () => {
    adminFetch.mockResolvedValueOnce(response());
    await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: true,
      reasonText: REASON,
    });
    const [, opts] = adminFetch.mock.calls[0]! as [string, { body: Record<string, unknown> }];
    expect(opts.body).not.toHaveProperty("ends_on");
  });

  it("omits ends_on on a clear", async () => {
    adminFetch.mockResolvedValueOnce(response({ active: false }));
    await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: false,
      reasonText: REASON,
    });
    const [, opts] = adminFetch.mock.calls[0]! as [string, { body: Record<string, unknown> }];
    expect(opts.body).not.toHaveProperty("ends_on");
  });

  it("refuses an end date on a clear before calling the API", async () => {
    const result = await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: false,
      reasonText: REASON,
      endsOn: "2026-12-31",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("only sent when setting");
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("refuses a past India day before calling the API", async () => {
    const result = await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: true,
      reasonText: REASON,
      endsOn: "2026-11-19",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe(WAIVER_END_DATE_PAST);
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("accepts today in India and refuses a malformed day", async () => {
    adminFetch.mockResolvedValueOnce(response());
    const today = await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: true,
      reasonText: REASON,
      endsOn: "2026-11-20",
    });
    expect(today.ok).toBe(true);

    const malformed = await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: true,
      reasonText: REASON,
      endsOn: "2026-02-30",
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error).toBe(WAIVER_END_DATE_INVALID);
  });

  it("maps a 409 to the clear-then-set-again sentence, not the generic conflict copy", async () => {
    adminFetch.mockRejectedValueOnce(
      new FakeRequestError(409, "the waiver in force has another end date; clear it first"),
    );
    const result = await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: true,
      reasonText: REASON,
      endsOn: "2026-12-31",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe(
        "This waiver is in force with a different end date. Clear it, then set it again.",
      );
      // The page shows a stale switch; the dialog reloads it so "Clear the waiver" is offered.
      expect(result.refresh).toBe(true);
    }
  });

  it("maps the API's past-day refusal to the plain past-date sentence", async () => {
    adminFetch.mockRejectedValueOnce(
      new FakeRequestError(400, "ends_on is before today (India time)"),
    );
    const result = await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: true,
      reasonText: REASON,
      endsOn: "2026-11-20",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe(WAIVER_END_DATE_PAST);
      expect(result.refresh).toBeUndefined();
    }
  });

  it("surfaces the API's switched-off answer for a 400 end-date refusal", async () => {
    adminFetch.mockRejectedValueOnce(
      new FakeRequestError(400, "end dates on waivers are not switched on"),
    );
    const result = await setWaiverAction({
      scope: "company",
      companyId: COMPANY,
      active: true,
      reasonText: REASON,
      endsOn: "2026-12-31",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("not switched on");
  });
});
