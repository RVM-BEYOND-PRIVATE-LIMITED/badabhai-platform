import { describe, expect, it } from "vitest";
import type { CompanyProfile } from "../../../lib/contracts";
import { BILLING_DETAILS_COPY as COPY } from "./billing-details-messages";
import {
  billingDetailsErrors,
  billingErrorsFromIssues,
  billingPrefillFrom,
  gstStateCodeForName,
  normalizedBillingDetails,
} from "./billing-details-rules";

/**
 * #3178 (P-19) — the billing-details rules the form (browser) and the action (server) share: the
 * same checks `PUT /payer/billing-details` makes, each answered under its own field; the API's
 * 400 issues mapped to the same messages; and the prefill from the company profile.
 */

/** A real, check-character-valid GSTIN registered in Maharashtra (27). */
const GSTIN_MH = "27AAPFU0939F1ZV";

describe("billingDetailsErrors — one message per field", () => {
  it("a state alone is valid: GSTIN is optional (an unregistered company)", () => {
    expect(billingDetailsErrors({ stateCode: "27" })).toEqual({});
    expect(billingDetailsErrors({ stateCode: "27", gstin: "   ", legalName: null })).toEqual({});
  });

  it("no state, or a code not in the GST list, names the state", () => {
    expect(billingDetailsErrors({ stateCode: "" })).toEqual({ stateCode: COPY.state });
    expect(billingDetailsErrors({ stateCode: "25" })).toEqual({ stateCode: COPY.state });
  });

  it("a GSTIN of the wrong shape or length is a format message", () => {
    for (const gstin of ["27AAPFU0939F1Z", "27AAPFU0939F1ZVX", "NOT-A-GSTIN", "2AAPFU0939F1ZVX"]) {
      expect(
        billingDetailsErrors({ stateCode: "27", gstin, legalName: "Acme", address: "Pune" }),
        gstin,
      ).toEqual({ gstin: COPY.gstinFormat });
    }
  });

  it("a well-shaped GSTIN with a wrong check character is a typo message", () => {
    // The shape matches; the last character does not.
    expect(
      billingDetailsErrors({ stateCode: "27", gstin: "27AAPFU0939F1ZA", legalName: "A", address: "B" }),
    ).toEqual({ gstin: COPY.gstinCheck });
  });

  it("a valid GSTIN from another state names the mismatch", () => {
    expect(
      billingDetailsErrors({ stateCode: "29", gstin: GSTIN_MH, legalName: "Acme", address: "Pune" }),
    ).toEqual({ gstin: COPY.gstinState });
  });

  it("with a GSTIN, the legal name and the address are each required", () => {
    expect(billingDetailsErrors({ stateCode: "27", gstin: GSTIN_MH, legalName: " ", address: null })).toEqual({
      legalName: COPY.legalName,
      address: COPY.address,
    });
  });

  it("a lower-case GSTIN with spaces is read the API's way (valid)", () => {
    const input = { stateCode: "27", gstin: " 27aa pfu0939f1zv ", legalName: "Acme", address: "Pune" };
    expect(billingDetailsErrors(input)).toEqual({});
    expect(normalizedBillingDetails(input)).toEqual({
      stateCode: "27",
      gstin: GSTIN_MH,
      legalName: "Acme",
      address: "Pune",
    });
  });

  it("normalises blanks to null (the API's full replace clears them)", () => {
    expect(normalizedBillingDetails({ stateCode: "07", gstin: "", legalName: "", address: "  " })).toEqual({
      stateCode: "07",
      gstin: null,
      legalName: null,
      address: null,
    });
  });
});

describe("billingErrorsFromIssues — the API's 400 named per field, in our words", () => {
  it("maps each API path to its field", () => {
    expect(
      billingErrorsFromIssues([
        { path: "state_code", message: "Not a GST state code" },
        { path: "gstin", message: "Not a valid GSTIN" },
        { path: "legal_name", message: "A legal name is required with a GSTIN" },
        { path: "address", message: "An address is required with a GSTIN" },
      ]),
    ).toEqual({
      stateCode: COPY.state,
      gstin: COPY.gstinCheck,
      legalName: COPY.legalName,
      address: COPY.address,
    });
  });

  it("the GSTIN/state mismatch keeps its own message; the first issue per field wins", () => {
    expect(
      billingErrorsFromIssues([
        { path: "gstin", message: "The GSTIN's first two digits must be the state code" },
        { path: "gstin", message: "Not a valid GSTIN" },
      ]),
    ).toEqual({ gstin: COPY.gstinState });
  });

  it("an issue on no known field maps to nothing (the caller shows the retry line)", () => {
    expect(billingErrorsFromIssues([{ path: "(root)", message: "Unrecognized key" }])).toEqual({});
  });
});

describe("gstStateCodeForName — a head-office state typed as a name", () => {
  it("matches the GST list's names, whatever the case, spacing or '&'", () => {
    expect(gstStateCodeForName("Maharashtra")).toBe("27");
    expect(gstStateCodeForName("  tamil nadu ")).toBe("33");
    expect(gstStateCodeForName("Jammu & Kashmir")).toBe("01");
    expect(gstStateCodeForName("Andaman and Nicobar Islands")).toBe("35");
  });

  it("anything else is no guess", () => {
    expect(gstStateCodeForName("Narnia")).toBeNull();
    expect(gstStateCodeForName("")).toBeNull();
    expect(gstStateCodeForName(null)).toBeNull();
  });
});

describe("billingPrefillFrom — never ask again for what registration gave", () => {
  const profile = (over: Partial<CompanyProfile> = {}): CompanyProfile => ({
    has_profile: true,
    kind: "employer",
    verification_status: "pending",
    website: null,
    hq_city: "Pune",
    hq_state: "Maharashtra",
    industry: "Manufacturing",
    company_size: "51-200",
    hiring_locations: [],
    agency_type: null,
    operating_cities: [],
    recruiter_count: null,
    has_gstin: true,
    has_company_contact: true,
    contact: {
      gst_number: GSTIN_MH,
      company_phone_last4: "3210",
      company_email: null,
      contact_person: "Asha Rao",
      address: " 12 MG Road, Pune ",
    },
    profile_updated_at: null,
    ...over,
  });

  it("takes the GSTIN, ITS state and the address", () => {
    expect(billingPrefillFrom(profile({ hq_state: "Karnataka" }))).toEqual({
      stateCode: "27",
      gstin: GSTIN_MH,
      address: "12 MG Road, Pune",
    });
  });

  it("no GSTIN on file: the head-office state still fills the state", () => {
    expect(
      billingPrefillFrom(
        profile({ hq_state: "Gujarat", contact: { gst_number: null, address: null } }),
      ),
    ).toEqual({ stateCode: "24", gstin: null, address: null });
  });

  it("no record, no profile, or nothing usable: no prefill", () => {
    expect(billingPrefillFrom(null)).toBeNull();
    expect(billingPrefillFrom(profile({ has_profile: false }))).toBeNull();
    expect(
      billingPrefillFrom(profile({ hq_state: "Narnia", contact: { gst_number: null, address: null } })),
    ).toBeNull();
  });
});
