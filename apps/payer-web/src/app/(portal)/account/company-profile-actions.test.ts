import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanyProfile } from "../../../lib/contracts";

/**
 * Company-profile Server Action (#3098). Covers:
 *  - identity FIRST: `requirePayer()` (a lost session never reaches the seam);
 *  - role decides the SHAPE: an employer's body is validated against the employer schema, so
 *    the agency keys are refused before the seam; and vice versa;
 *  - validation failures never call the seam; a valid body passes through;
 *  - a duplicate-GSTIN 409 maps to its own resend-friendly message; every other failure is the
 *    one neutral retry message (no oracle).
 */

const requirePayer = vi.fn();
const submitCompanyProfile = vi.fn();
const updateCompanyProfile = vi.fn();

vi.mock("../../../lib/auth", () => ({ requirePayer: () => requirePayer() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../../../lib/payer-api", () => ({
  submitCompanyProfile: (i: unknown) => submitCompanyProfile(i),
  updateCompanyProfile: (i: unknown) => updateCompanyProfile(i),
}));

const { saveCompanyProfileAction, updateCompanyProfileAction } = await import(
  "./company-profile-actions"
);
const { COMPANY_PROFILE_DUPLICATE_GSTIN, COMPANY_PROFILE_SAVE_ERROR } = await import(
  "./company-profile-messages"
);
const { GSTIN_FORMAT_MESSAGE } = await import("../../../lib/contracts");
const { PayerValidationError } = await import("../../../lib/payer-errors");

const EMPLOYER_INPUT = {
  gst_number: "22aaaaa0000a1z5",
  phone: "+919876543210",
  contact_person: "Asha Rao",
  hq_city: "Pune",
  hq_state: "Maharashtra",
  industry: "Manufacturing",
  company_size: "51-200",
  terms_accepted: true,
};

const AGENCY_INPUT = {
  gst_number: "22AAAAA0000A1Z5",
  phone: "+919876543210",
  contact_person: "Asha Rao",
  hq_city: "Pune",
  hq_state: "Maharashtra",
  agency_type: "placement_agency",
  terms_accepted: true,
};

const PROFILE: CompanyProfile = {
  has_profile: true,
  kind: "employer",
  verification_status: "pending",
  website: null,
  hq_city: "Pune",
  hq_state: "Maharashtra",
  industry: "Manufacturing",
  company_size: "51-200",
  hiring_locations: ["Pune"],
  agency_type: null,
  operating_cities: [],
  recruiter_count: null,
  has_gstin: true,
  has_company_contact: true,
  contact: {
    gst_number: "22AAAAA0000A1Z5",
    company_phone_last4: "3210",
    company_email: "hello@acme.example",
    contact_person: "Asha Rao",
    address: "12 MG Road",
  },
  profile_updated_at: "2026-12-01T00:00:00.000Z",
};

beforeEach(() => {
  requirePayer.mockReset().mockResolvedValue({ role: "employer" });
  submitCompanyProfile.mockReset().mockResolvedValue(PROFILE);
  updateCompanyProfile.mockReset().mockResolvedValue(PROFILE);
});

describe("saveCompanyProfileAction — identity + shape", () => {
  it("calls requirePayer FIRST; a rejected session never reaches the seam", async () => {
    requirePayer.mockRejectedValueOnce(new Error("NEXT_REDIRECT:/login"));
    await expect(saveCompanyProfileAction(EMPLOYER_INPUT)).rejects.toThrow("NEXT_REDIRECT");
    expect(submitCompanyProfile).not.toHaveBeenCalled();
  });

  it("uppercases the GSTIN and passes the employer body through on success", async () => {
    const res = await saveCompanyProfileAction(EMPLOYER_INPUT);
    expect(res).toEqual({ ok: true, profile: PROFILE });
    expect(submitCompanyProfile).toHaveBeenCalledWith({
      ...EMPLOYER_INPUT,
      gst_number: "22AAAAA0000A1Z5",
    });
  });

  it("refuses an agency-shaped body on an employer account without calling the seam", async () => {
    const res = await saveCompanyProfileAction(AGENCY_INPUT);
    expect(res.ok).toBe(false);
    expect(submitCompanyProfile).not.toHaveBeenCalled();
  });

  it("refuses an invalid GSTIN without calling the seam, naming the GSTIN field", async () => {
    const res = await saveCompanyProfileAction({ ...EMPLOYER_INPUT, gst_number: "NOPE" });
    expect(res).toEqual({
      ok: false,
      duplicateGstin: false,
      error: GSTIN_FORMAT_MESSAGE,
      field: "gst_number",
    });
    expect(submitCompanyProfile).not.toHaveBeenCalled();
  });

  it("#3178 — GSTIN is OPTIONAL: no GSTIN (absent or blank) registers without one", async () => {
    const { gst_number: _g, ...noGst } = EMPLOYER_INPUT;
    expect(await saveCompanyProfileAction(noGst)).toEqual({ ok: true, profile: PROFILE });
    expect(submitCompanyProfile).toHaveBeenLastCalledWith(noGst);

    await saveCompanyProfileAction({ ...EMPLOYER_INPUT, gst_number: "  " });
    const body = submitCompanyProfile.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(body.gst_number).toBeUndefined();
  });

  it("requires the terms gate", async () => {
    const res = await saveCompanyProfileAction({ ...EMPLOYER_INPUT, terms_accepted: false });
    expect(res.ok).toBe(false);
    expect(submitCompanyProfile).not.toHaveBeenCalled();
  });

  it("uses the agency schema on an agent account", async () => {
    requirePayer.mockResolvedValueOnce({ role: "agent" });
    const res = await saveCompanyProfileAction(AGENCY_INPUT);
    expect(res).toEqual({ ok: true, profile: PROFILE });
    expect(submitCompanyProfile).toHaveBeenCalledWith(AGENCY_INPUT);
  });
});

describe("saveCompanyProfileAction — failure mapping", () => {
  it("maps a 409 (duplicate GSTIN) to the resend-friendly message", async () => {
    submitCompanyProfile.mockRejectedValueOnce(
      new Error("payer API /payer/company-profile returned 409"),
    );
    const res = await saveCompanyProfileAction(EMPLOYER_INPUT);
    expect(res).toEqual({
      ok: false,
      duplicateGstin: true,
      error: COMPANY_PROFILE_DUPLICATE_GSTIN,
    });
  });

  it("#3178 — the API's 400 on the GSTIN comes back under the GSTIN field", async () => {
    submitCompanyProfile.mockRejectedValueOnce(
      new PayerValidationError("/payer/company-profile", [
        { path: "gst_number", message: "Not a valid GSTIN" },
      ]),
    );
    expect(await saveCompanyProfileAction(EMPLOYER_INPUT)).toEqual({
      ok: false,
      duplicateGstin: false,
      error: GSTIN_FORMAT_MESSAGE,
      field: "gst_number",
    });
  });

  it("maps any other failure to the one neutral retry message", async () => {
    submitCompanyProfile.mockRejectedValueOnce(new Error("boom"));
    const res = await saveCompanyProfileAction(EMPLOYER_INPUT);
    expect(res).toEqual({
      ok: false,
      duplicateGstin: false,
      error: COMPANY_PROFILE_SAVE_ERROR,
    });
  });
});

describe("updateCompanyProfileAction — partial edit (#3109)", () => {
  it("calls requirePayer FIRST; a lost session never reaches the seam", async () => {
    requirePayer.mockRejectedValueOnce(new Error("NEXT_REDIRECT:/login"));
    await expect(updateCompanyProfileAction({ hq_city: "Mumbai" })).rejects.toThrow(
      "NEXT_REDIRECT",
    );
    expect(updateCompanyProfile).not.toHaveBeenCalled();
  });

  it("forwards ONLY the changed fields (PATCH semantics)", async () => {
    const res = await updateCompanyProfileAction({ hq_city: "Mumbai" });
    expect(res).toEqual({ ok: true, profile: PROFILE });
    expect(updateCompanyProfile).toHaveBeenCalledWith({ hq_city: "Mumbai" });
    expect(submitCompanyProfile).not.toHaveBeenCalled();
  });

  it("normalises a changed GSTIN and refuses an invalid one before the seam", async () => {
    await updateCompanyProfileAction({ gst_number: "22aaaaa0000a1z5" });
    expect(updateCompanyProfile).toHaveBeenCalledWith({ gst_number: "22AAAAA0000A1Z5" });

    updateCompanyProfile.mockClear();
    const res = await updateCompanyProfileAction({ gst_number: "NOPE" });
    expect(res.ok).toBe(false);
    expect(updateCompanyProfile).not.toHaveBeenCalled();
  });

  it("#3178 — null or blank removes the GSTIN (it is optional)", async () => {
    await updateCompanyProfileAction({ gst_number: null });
    expect(updateCompanyProfile).toHaveBeenLastCalledWith({ gst_number: null });
    await updateCompanyProfileAction({ gst_number: "" });
    expect(updateCompanyProfile).toHaveBeenLastCalledWith({ gst_number: null });
  });

  it("refuses an empty body (nothing to change)", async () => {
    const res = await updateCompanyProfileAction({});
    expect(res.ok).toBe(false);
    expect(updateCompanyProfile).not.toHaveBeenCalled();
  });

  it("maps a 409 (duplicate GSTIN) to the resend-friendly message", async () => {
    updateCompanyProfile.mockRejectedValueOnce(
      new Error("payer API /payer/company-profile returned 409"),
    );
    const res = await updateCompanyProfileAction({ gst_number: "22AAAAA0000A1Z5" });
    expect(res).toEqual({
      ok: false,
      duplicateGstin: true,
      error: COMPANY_PROFILE_DUPLICATE_GSTIN,
    });
  });

  it("maps any other failure to the one neutral retry message", async () => {
    updateCompanyProfile.mockRejectedValueOnce(new Error("boom"));
    const res = await updateCompanyProfileAction({ hq_city: "Mumbai" });
    expect(res).toEqual({
      ok: false,
      duplicateGstin: false,
      error: COMPANY_PROFILE_SAVE_ERROR,
    });
  });
});
