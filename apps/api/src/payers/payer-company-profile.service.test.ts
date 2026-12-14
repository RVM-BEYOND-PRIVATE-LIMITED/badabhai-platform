import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";

import { PayerCompanyProfileService } from "./payer-company-profile.service";

const CTX = { requestId: "req-1", correlationId: "corr-1" } as const;
const PAYER = "11111111-1111-4111-8111-111111111111";

const BODY = {
  gst_number: "27AAPFU0939F1ZV",
  address: "MIDC Bhosari, Pune",
  website: "https://acme.example",
  phone: "+919876543210",
  email: "hr@acme.example",
  contact_person: "Ramesh Kumar",
  hq_city: "Pune",
  hq_state: "Maharashtra",
  terms_accepted: true as const,
  industry: "Automotive",
  company_size: "51-200" as const,
  hiring_locations: ["Pune"],
};

function setup(
  opts: {
    role?: "employer" | "agent";
    status?: string;
    existing?: unknown;
    hasProfile?: boolean;
    gstTaken?: boolean;
    failWith?: unknown;
    moved?: boolean;
  } = {},
) {
  const row = { id: PAYER, role: opts.role ?? "employer", status: opts.status ?? "active" };
  const findById = vi.fn(async () => row);
  let written = false;
  const upsertProfile = vi.fn(async () => {
    written = true;
  });
  const savedProfile = {
    website: "https://acme.example",
    hqCity: "Pune",
    hqState: "Maharashtra",
    industry: "Automotive",
    companySize: "51-200",
    hiringLocations: ["Pune"],
    agencyType: null,
    operatingCities: [],
    recruiterCount: null,
    verificationStatus: "pending",
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    gstNumberEnc: "enc:27AAPFU0939F1ZV",
    addressEnc: "enc:MIDC Bhosari, Pune",
    companyPhoneEnc: "enc:+919876543210",
    companyEmailEnc: "enc:hr@acme.example",
    contactPersonEnc: "enc:Ramesh Kumar",
  };
  const findProfile = vi.fn(async () => {
    if (opts.existing !== undefined) return opts.existing;
    return written || opts.hasProfile ? savedProfile : undefined;
  });
  const gstHashTaken = vi.fn(async () => opts.gstTaken ?? false);
  const isMovedFromCampus = vi.fn(async () => opts.moved ?? false);
  const payers = {
    findById,
    withTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      if (opts.failWith !== undefined) throw opts.failWith;
      return work({} as never);
    }),
  };
  const emitted: unknown[] = [];
  const events = { emit: vi.fn(async (p: unknown) => void emitted.push(p)) };
  const pii = {
    encrypt: (v: string) => `enc:${v}`,
    decrypt: (v: string) => v.replace(/^enc:/, ""),
    hashGstin: (v: string) => `gst:${v}`,
  };
  const svc = new PayerCompanyProfileService(
    payers as never,
    { findProfile, gstHashTaken, upsertProfile, isMovedFromCampus } as never,
    pii as never,
    events as never,
  );
  return { svc, findById, upsertProfile, findProfile, gstHashTaken, emitted };
}

describe("PayerCompanyProfileService", () => {
  it("writes the encrypted profile, defaults hiring to HQ, and emits keys-only", async () => {
    const { svc, upsertProfile, emitted } = setup();
    const { hiring_locations: _h, ...noLocations } = BODY;
    const res = await svc.completeOwnProfile(PAYER, noLocations, CTX);

    expect(res.has_profile).toBe(true);
    expect(res.is_new_profile).toBe(true);
    expect(upsertProfile).toHaveBeenCalledExactlyOnceWith(
      "employer",
      PAYER,
      {
        gstNumberEnc: "enc:27AAPFU0939F1ZV",
        gstNumberHash: "gst:27AAPFU0939F1ZV",
        addressEnc: "enc:MIDC Bhosari, Pune",
        website: "https://acme.example",
        hqCity: "Pune",
        hqState: "Maharashtra",
        companyPhoneEnc: "enc:+919876543210",
        companyEmailEnc: "enc:hr@acme.example",
        contactPersonEnc: "enc:Ramesh Kumar",
        industry: "Automotive",
        companySize: "51-200",
        hiringLocations: ["Pune"],
      },
      {},
    );
    // The profile event, then (#3121) the terms acceptance the route refuses to save without.
    expect(emitted).toHaveLength(2);
    expect(emitted[1]).toMatchObject({
      event_name: "payer.terms_accepted",
      actor: { actor_type: "payer", actor_id: PAYER },
      subject: { subject_type: "payer", subject_id: PAYER },
      payload: { payer_id: PAYER, source: "registration" },
      idempotencyKey: `payer.terms_accepted:${PAYER}`,
    });
    const event = emitted[0] as {
      event_name: string;
      actor: unknown;
      payload: Record<string, unknown>;
    };
    expect(event.event_name).toBe("payer.company_profile_completed");
    expect(event.actor).toEqual({ actor_type: "payer", actor_id: PAYER });
    expect(event.payload).toEqual({
      payer_id: PAYER,
      changed_fields: [
        "gst_number",
        "address",
        "website",
        "phone",
        "email",
        "contact_person",
        "hq_city",
        "hq_state",
        "industry",
        "company_size",
        "hiring_locations",
      ],
    });
    // No value ever rides the event.
    expect(JSON.stringify(event)).not.toContain("Ramesh");
    expect(JSON.stringify(event)).not.toContain("AAPFU");
  });

  it("an edit keeps the same GSTIN (own row is not a duplicate)", async () => {
    const { svc, upsertProfile } = setup({ hasProfile: true });
    const res = await svc.completeOwnProfile(PAYER, BODY, CTX);
    expect(res.is_new_profile).toBe(false);
    expect(upsertProfile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["absent", undefined],
    ["null", null],
  ] as const)(
    "#3178 — no GSTIN (%s): registers, writes no GSTIN column, checks no duplicate, names none",
    async (_label, gst) => {
      const { svc, upsertProfile, gstHashTaken, emitted } = setup();
      const { gst_number: _g, ...noGst } = BODY;
      const body = gst === undefined ? noGst : { ...noGst, gst_number: gst };
      const res = await svc.completeOwnProfile(PAYER, body, CTX);

      expect(res.has_profile).toBe(true);
      expect(gstHashTaken).not.toHaveBeenCalled();
      const columns = (upsertProfile.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
      // Not even a null: a re-registration without a GSTIN never clears one already on file.
      expect(columns).not.toHaveProperty("gstNumberEnc");
      expect(columns).not.toHaveProperty("gstNumberHash");
      expect(columns).toMatchObject({ companyPhoneEnc: "enc:+919876543210", hqCity: "Pune" });
      const event = emitted[0] as { payload: { changed_fields: string[] } };
      expect(event.payload.changed_fields).not.toContain("gst_number");
      expect(event.payload.changed_fields).toContain("phone");
      // The terms are still recorded: registration without a GSTIN is a full registration.
      expect(emitted[1]).toMatchObject({ event_name: "payer.terms_accepted" });
    },
  );

  it("a GSTIN on another company is a 409 (no write, no event)", async () => {
    const { svc, upsertProfile, emitted } = setup({ gstTaken: true });
    await expect(svc.completeOwnProfile(PAYER, BODY, CTX)).rejects.toMatchObject({
      status: 409,
    });
    expect(upsertProfile).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
  });

  it("the race the read check cannot close maps 23505 to the same 409", async () => {
    const { svc, upsertProfile, emitted } = setup({
      failWith: Object.assign(new Error("duplicate key"), { code: "23505" }),
    });
    await expect(svc.completeOwnProfile(PAYER, BODY, CTX)).rejects.toMatchObject({
      status: 409,
    });
    expect(upsertProfile).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
  });

  it("an agency-shaped body on an employer account is a 400 (never a cross-kind write)", async () => {
    const { svc, upsertProfile } = setup();
    const { industry: _i, company_size: _s, hiring_locations: _l, ...agencyBody } = BODY;
    await expect(
      svc.completeOwnProfile(
        PAYER,
        { ...agencyBody, agency_type: "placement_agency" } as never,
        CTX,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(upsertProfile).not.toHaveBeenCalled();
  });

  it("a barred account gets no session of editing (403)", async () => {
    const { svc, upsertProfile } = setup({ status: "suspended" });
    await expect(svc.completeOwnProfile(PAYER, BODY, CTX)).rejects.toMatchObject({
      status: 403,
    });
    expect(upsertProfile).not.toHaveBeenCalled();
  });

  it("getOwnProfile shows the owner their own details, with the phone MASKED", async () => {
    const { svc } = setup({ hasProfile: true });
    const res = await svc.getOwnProfile(PAYER);
    expect(res.has_profile).toBe(true);
    expect(res.has_gstin).toBe(true);
    expect(res.hq_city).toBe("Pune");
    expect(res.contact).toEqual({
      gst_number: "27AAPFU0939F1ZV",
      company_phone_last4: "3210",
      company_email: "hr@acme.example",
      contact_person: "Ramesh Kumar",
      address: "MIDC Bhosari, Pune",
    });
    // The full number never leaves the service.
    expect(JSON.stringify(res)).not.toContain("9876543210");
  });

  it("getOwnProfile reports no profile when none was saved", async () => {
    const { svc } = setup();
    const res = await svc.getOwnProfile(PAYER);
    expect(res).toMatchObject({ has_profile: false, kind: "employer", contact: null });
  });
});

describe("PayerCompanyProfileService — PATCH (partial edit)", () => {
  it("writes ONLY the sent fields, so fixing one detail never re-types the rest", async () => {
    const { svc, upsertProfile, emitted } = setup({ hasProfile: true });
    const res = await svc.updateOwnProfile(PAYER, { hq_city: "Faridabad" }, CTX);

    expect(res.hq_city).toBe("Pune"); // the profile read is the stub's stored row
    expect(upsertProfile).toHaveBeenCalledExactlyOnceWith(
      "employer",
      PAYER,
      { hqCity: "Faridabad" },
      {},
    );
    const event = emitted[0] as { payload: Record<string, unknown>; event_name: string };
    expect(event.event_name).toBe("payer.company_profile_completed");
    expect(event.payload).toEqual({ payer_id: PAYER, changed_fields: ["hq_city"] });
  });

  it("encrypts a changed contact field and checks a changed GSTIN for duplicates", async () => {
    const { svc, upsertProfile, gstHashTaken } = setup({ hasProfile: true });
    await svc.updateOwnProfile(
      PAYER,
      { contact_person: "Suresh Rao", gst_number: "29AABCU9603R1ZM" },
      CTX,
    );
    expect(gstHashTaken).toHaveBeenCalledWith("gst:29AABCU9603R1ZM", PAYER);
    expect(upsertProfile).toHaveBeenCalledExactlyOnceWith(
      "employer",
      PAYER,
      expect.objectContaining({
        contactPersonEnc: "enc:Suresh Rao",
        gstNumberEnc: "enc:29AABCU9603R1ZM",
        gstNumberHash: "gst:29AABCU9603R1ZM",
      }),
      {},
    );
  });

  it("#3178 — gst_number null REMOVES the GSTIN (both columns), with no duplicate check", async () => {
    const { svc, upsertProfile, gstHashTaken, emitted } = setup({ hasProfile: true });
    await svc.updateOwnProfile(PAYER, { gst_number: null }, CTX);
    expect(gstHashTaken).not.toHaveBeenCalled();
    expect(upsertProfile).toHaveBeenCalledExactlyOnceWith(
      "employer",
      PAYER,
      { gstNumberEnc: null, gstNumberHash: null },
      {},
    );
    const event = emitted[0] as { payload: Record<string, unknown> };
    expect(event.payload).toEqual({ payer_id: PAYER, changed_fields: ["gst_number"] });
  });

  it("#3178 — an edit that does not send a GSTIN leaves it alone", async () => {
    const { svc, upsertProfile } = setup({ hasProfile: true });
    await svc.updateOwnProfile(PAYER, { hq_state: "Gujarat" }, CTX);
    const columns = (upsertProfile.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
    expect(columns).toEqual({ hqState: "Gujarat" });
  });

  it("refuses the other kind's fields (400) and a taken GSTIN (409) with no write", async () => {
    const crossKind = setup({ hasProfile: true });
    await expect(
      crossKind.svc.updateOwnProfile(PAYER, { agency_type: "consultant" } as never, CTX),
    ).rejects.toMatchObject({ status: 400 });
    expect(crossKind.upsertProfile).not.toHaveBeenCalled();

    const taken = setup({ hasProfile: true, gstTaken: true });
    await expect(
      taken.svc.updateOwnProfile(PAYER, { gst_number: "27AAPFU0939F1ZV" }, CTX),
    ).rejects.toMatchObject({ status: 409 });
    expect(taken.upsertProfile).not.toHaveBeenCalled();
  });

  it("an edit before registration is a 409, never a partial record", async () => {
    const { svc, upsertProfile } = setup({ existing: null });
    await expect(svc.updateOwnProfile(PAYER, { hq_city: "Faridabad" }, CTX)).rejects.toMatchObject({
      status: 409,
    });
    expect(upsertProfile).not.toHaveBeenCalled();
  });

  it("#3121: a company MOVED FROM CAMPUS with no record creates it from its first edit (one field at a time)", async () => {
    const { svc, upsertProfile, emitted } = setup({ existing: null, moved: true });
    await svc.updateOwnProfile(PAYER, { hq_city: "Faridabad" }, CTX);
    expect(upsertProfile).toHaveBeenCalledExactlyOnceWith(
      "employer",
      PAYER,
      { hqCity: "Faridabad" },
      {},
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      event_name: "payer.company_profile_completed",
      payload: { payer_id: PAYER, changed_fields: ["hq_city"] },
    });
  });

  it("#3121: acceptTerms records one acceptance per company from the reminder", async () => {
    const { svc, emitted } = setup();
    await expect(svc.acceptTerms(PAYER, CTX)).resolves.toEqual({ terms_accepted: true });
    expect(emitted).toEqual([
      expect.objectContaining({
        event_name: "payer.terms_accepted",
        payload: { payer_id: PAYER, source: "reminder" },
        idempotencyKey: `payer.terms_accepted:${PAYER}`,
      }),
    ]);
  });

  it("#3121: a barred account cannot accept the terms (403, no event)", async () => {
    const { svc, emitted } = setup({ status: "archived" });
    await expect(svc.acceptTerms(PAYER, CTX)).rejects.toMatchObject({ status: 403 });
    expect(emitted).toHaveLength(0);
  });
});
