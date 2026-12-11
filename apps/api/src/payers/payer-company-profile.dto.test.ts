import { describe, expect, it } from "vitest";

import {
  AgencyCompanyProfileSchema,
  EmployerCompanyProfileSchema,
  PayerCompanyProfileBodySchema,
  PayerCompanyProfilePatchSchema,
} from "./payer-company-profile.dto";

const BASE = {
  gst_number: "27aapfu0939f1zv",
  address: "MIDC Bhosari, Pune",
  website: "https://acme.example",
  phone: "+919876543210",
  email: "hr@acme.example",
  contact_person: "Ramesh Kumar",
  hq_city: "Pune",
  hq_state: "Maharashtra",
  terms_accepted: true,
} as const;

const EMPLOYER = {
  ...BASE,
  industry: "Automotive",
  company_size: "51-200",
  hiring_locations: ["Pune", "Chakan"],
} as const;

const AGENCY = {
  ...BASE,
  agency_type: "placement_agency",
  operating_cities: ["Pune"],
  recruiter_count: 4,
} as const;

describe("self-serve company profile DTO (job-portal parity)", () => {
  it("accepts a full employer body and normalises the GSTIN", () => {
    const parsed = EmployerCompanyProfileSchema.parse({ ...EMPLOYER });
    expect(parsed.gst_number).toBe("27AAPFU0939F1ZV");
    expect(parsed.hiring_locations).toEqual(["Pune", "Chakan"]);
  });

  it("accepts a full agency body", () => {
    const parsed = AgencyCompanyProfileSchema.parse({ ...AGENCY });
    expect(parsed.agency_type).toBe("placement_agency");
  });

  it("the union body accepts exactly one variant", () => {
    expect(() => PayerCompanyProfileBodySchema.parse({ ...EMPLOYER })).not.toThrow();
    expect(() => PayerCompanyProfileBodySchema.parse({ ...AGENCY })).not.toThrow();
    // Both shapes at once parses as neither (both are strict).
    expect(() =>
      PayerCompanyProfileBodySchema.parse({
        ...EMPLOYER,
        agency_type: "placement_agency",
      }),
    ).toThrow();
  });

  it("refuses the other kind's fields", () => {
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, agency_type: "consultant" }),
    ).toThrow();
    expect(() => AgencyCompanyProfileSchema.parse({ ...AGENCY, industry: "Automotive" })).toThrow();
  });

  it("verification_status is not accepted (admin-owned)", () => {
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, verification_status: "verified" }),
    ).toThrow();
  });

  it("#3178 — GSTIN is OPTIONAL: absent, null or blank registers without one", () => {
    const { gst_number: _g, ...noGst } = EMPLOYER;
    const absent = EmployerCompanyProfileSchema.parse(noGst);
    expect(absent.gst_number).toBeUndefined();
    expect("gst_number" in absent).toBe(false);
    expect(EmployerCompanyProfileSchema.parse({ ...EMPLOYER, gst_number: null }).gst_number).toBeNull();
    expect(EmployerCompanyProfileSchema.parse({ ...EMPLOYER, gst_number: "   " }).gst_number).toBeNull();
    const { gst_number: _a, ...agencyNoGst } = AGENCY;
    expect(AgencyCompanyProfileSchema.parse(agencyNoGst).gst_number).toBeUndefined();
    expect(PayerCompanyProfileBodySchema.parse(noGst)).not.toHaveProperty("gst_number");
  });

  it("a GSTIN that IS given is still format-checked", () => {
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, gst_number: "not-a-gstin" }),
    ).toThrow();
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, gst_number: "27AAPFU0939F1Z" }),
    ).toThrow();
  });

  it("company phone is compulsory (E.164); contact person needs 2+ chars", () => {
    const { phone: _p, ...noPhone } = EMPLOYER;
    expect(() => EmployerCompanyProfileSchema.parse(noPhone)).toThrow();
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, phone: "9876543210" }),
    ).toThrow();
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, contact_person: "A" }),
    ).toThrow();
  });

  it("terms must be accepted (gate, not stored)", () => {
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, terms_accepted: false }),
    ).toThrow();
    const { terms_accepted: _t, ...noTerms } = EMPLOYER;
    expect(() => EmployerCompanyProfileSchema.parse(noTerms)).toThrow();
  });

  it("rejects the portal's old size bands (ours apply)", () => {
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, company_size: "501-2000" }),
    ).toThrow();
    expect(() =>
      EmployerCompanyProfileSchema.parse({ ...EMPLOYER, company_size: "1000+" }),
    ).not.toThrow();
  });

  it("HQ city/state are compulsory, 2-100 chars", () => {
    const { hq_city: _c, ...noCity } = EMPLOYER;
    expect(() => EmployerCompanyProfileSchema.parse(noCity)).toThrow();
    expect(() => EmployerCompanyProfileSchema.parse({ ...EMPLOYER, hq_state: "M" })).toThrow();
  });
});

describe("PATCH /payer/company-profile — the partial edit body", () => {
  it("accepts a single field: fixing one detail never re-types the rest", () => {
    expect(PayerCompanyProfilePatchSchema.parse({ hq_city: "Faridabad" })).toEqual({
      hq_city: "Faridabad",
    });
    expect(PayerCompanyProfilePatchSchema.parse({ website: null })).toEqual({ website: null });
  });

  it("does NOT take terms_accepted — acceptance is the registration gate, not an edit", () => {
    expect(() =>
      PayerCompanyProfilePatchSchema.parse({ hq_city: "Pune", terms_accepted: true }),
    ).toThrow();
  });

  it("refuses an empty body (nothing to change)", () => {
    expect(() => PayerCompanyProfilePatchSchema.parse({})).toThrow();
  });

  it("refuses an unknown key and still validates a supplied GSTIN", () => {
    expect(() => PayerCompanyProfilePatchSchema.parse({ payer_id: "x" })).toThrow();
    expect(() => PayerCompanyProfilePatchSchema.parse({ gst_number: "nope" })).toThrow();
    expect(PayerCompanyProfilePatchSchema.parse({ gst_number: "27aapfu0939f1zv" })).toEqual({
      gst_number: "27AAPFU0939F1ZV",
    });
  });

  it("#3178 — null or blank removes the GSTIN (it is optional); absent leaves it alone", () => {
    expect(PayerCompanyProfilePatchSchema.parse({ gst_number: null })).toEqual({ gst_number: null });
    expect(PayerCompanyProfilePatchSchema.parse({ gst_number: "" })).toEqual({ gst_number: null });
    expect(PayerCompanyProfilePatchSchema.parse({ hq_city: "Pune" })).not.toHaveProperty(
      "gst_number",
    );
  });

  it("still rejects verification_status (admin-owned)", () => {
    expect(() =>
      PayerCompanyProfilePatchSchema.parse({ verification_status: "verified" }),
    ).toThrow();
  });
});
