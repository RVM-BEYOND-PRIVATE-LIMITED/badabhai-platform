import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #2750 / #2992 — the waiver wire. Every waiver carries `ends_on` (null when open-ended) and
 * `ended`; a set sends `ends_on` only when it is a set with a date, and a clear never sends one.
 */
const adminFetch = vi.fn();

vi.mock("./admin-http", () => ({
  adminFetch: (...args: unknown[]) => adminFetch(...args),
}));

const { setWaiver, waiverSchema } = await import("./waivers");

const ID = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";
const REASON = "Placement team waived the contact cost for this drive.";

const waiver = (over: Record<string, unknown> = {}) => ({
  waiver_id: "w-1",
  scope: "company" as const,
  company_id: ID,
  posting_id: null,
  active: true,
  source: "admin" as const,
  set_by_ref: "a-1",
  set_by_label: "Asha",
  reason: REASON,
  set_at: "2026-11-20T08:00:00.000Z",
  cleared_at: null,
  cleared_by_ref: null,
  cleared_by_label: null,
  clear_reason: null,
  waived_opens: 0,
  ends_on: null,
  ended: false,
  ...over,
});

beforeEach(() => {
  adminFetch.mockReset();
});

describe("waiverSchema", () => {
  it("accepts an open-ended waiver (ends_on null, ended false)", () => {
    expect(waiverSchema.safeParse(waiver()).success).toBe(true);
  });

  it("accepts a dated waiver with its ended state", () => {
    const parsed = waiverSchema.parse(waiver({ ends_on: "2026-12-31", ended: true }));
    expect(parsed.ends_on).toBe("2026-12-31");
    expect(parsed.ended).toBe(true);
  });

  it("requires both new fields", () => {
    const { ends_on: _ends, ...withoutEnds } = waiver();
    expect(waiverSchema.safeParse(withoutEnds).success).toBe(false);
    const { ended: _ended, ...withoutEnded } = waiver();
    expect(waiverSchema.safeParse(withoutEnded).success).toBe(false);
  });
});

describe("setWaiver", () => {
  it("sends ends_on on a set that has one", async () => {
    adminFetch.mockResolvedValueOnce({ active: true, changed: true, waiver: null });
    await setWaiver({
      scope: "company",
      companyId: ID,
      active: true,
      reasonText: REASON,
      endsOn: "2026-12-31",
    });
    const [, opts] = adminFetch.mock.calls[0]! as [
      string,
      { method: string; body: Record<string, unknown> },
    ];
    expect(adminFetch.mock.calls[0]![0]).toBe("/admin/waivers");
    expect(opts.method).toBe("PUT");
    expect(opts.body.ends_on).toBe("2026-12-31");
  });

  it("omits ends_on on an open-ended set", async () => {
    adminFetch.mockResolvedValueOnce({ active: true, changed: true, waiver: null });
    await setWaiver({
      scope: "company",
      companyId: ID,
      active: true,
      reasonText: REASON,
    });
    const [, opts] = adminFetch.mock.calls[0]! as [
      string,
      { body: Record<string, unknown> },
    ];
    expect(opts.body).not.toHaveProperty("ends_on");
  });

  it("never sends ends_on on a clear, even if one is passed", async () => {
    adminFetch.mockResolvedValueOnce({ active: false, changed: true, waiver: null });
    await setWaiver({
      scope: "company",
      companyId: ID,
      active: false,
      reasonText: REASON,
      endsOn: "2026-12-31",
    });
    const [, opts] = adminFetch.mock.calls[0]! as [
      string,
      { body: Record<string, unknown> },
    ];
    expect(opts.body).not.toHaveProperty("ends_on");
  });
});
