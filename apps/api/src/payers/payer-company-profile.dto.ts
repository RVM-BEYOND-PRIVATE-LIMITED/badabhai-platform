import { z } from "zod";
import { e164PhoneSchema } from "@badabhai/validators";
import {
  ADMIN_AGENCY_TYPES,
  ADMIN_COMPANY_SIZE_BANDS,
  GstinSchema,
} from "../admin/companies/admin-companies.dto";

/**
 * Self-serve company registration (job-portal parity) — `POST /payer/company-profile`.
 *
 * The job-portal flow collects the company record at registration; BadaBhai's signup
 * deliberately stays minimal (role + org_name + email/phone + OTP, XB-H), so this is the
 * SECOND step, behind `PayerAuthGuard`: the caller is already OTP-proven and the id is
 * the guard principal only — never a body `payer_id`, so nothing here can write another
 * company's record (the same binding as `PATCH /payer/me`).
 *
 * WHAT IT WRITES: the caller's OWN `employer_profiles` (role `employer`) or
 * `agency_profiles` (role `agent`) row, upserted 1:1 on the payer id. `verification_status`
 * is NOT accepted here — it stays `pending` until an admin verifies via the Companies
 * surface (the campus-drive gate is unchanged: verified + GSTIN).
 *
 * PRIVACY (B-R2): contact PII (GSTIN, address, phone, email, contact person) is accepted
 * here, encrypted at rest, and NEVER echoed into an event, a log, or the response — the
 * response carries only non-PII fields plus PRESENCE flags (`has_gstin`,
 * `has_company_contact`). `terms_accepted` must be `true` and is a gate, not a stored
 * column: this event's existence IS the proof of acceptance (the route refuses otherwise).
 *
 * GSTIN is OPTIONAL (owner, 9 Dec 2026, #3178): a company with no GST registration registers
 * without one, and its invoices are issued without a buyer GSTIN. A GSTIN that IS given is
 * format-checked and globally unique (409 on a duplicate — GSTINs are public registry data, so
 * no oracle is created). The partial-unique index is the race backstop; the read check first
 * gives the 409 its message.
 */

/** A blank GSTIN (empty or whitespace only) means "none given", never an invalid one. */
const blankToNull = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? null : value;

/**
 * #3178 — an optional GSTIN: absent, `null` or blank is "no GSTIN"; anything else must be a
 * well-formed GSTIN (normalised by `GstinSchema`).
 */
const OptionalGstinSchema = z.preprocess(blankToNull, GstinSchema.nullable()).optional();

const citySchema = z.string().trim().min(1).max(80);
const cityListSchema = z.array(citySchema).max(50);

const hqCitySchema = z.string().trim().min(2).max(100);
const hqStateSchema = z.string().trim().min(2).max(100);

const websiteSchema = z
  .string()
  .trim()
  .url()
  .max(200)
  .regex(/^https?:\/\//, "Website must be http(s)")
  .nullable()
  .optional();

const contactEmailSchema = z.string().trim().toLowerCase().email().max(254).nullable().optional();

const commonShape = {
  /**
   * Optional (#3178). When given: globally unique (409 on duplicate), normalised by
   * `GstinSchema`. Absent, null or blank registers the company without a GSTIN and never
   * clears one already on file.
   */
  gst_number: OptionalGstinSchema,
  /** Street address / premises. HQ city/state ride separately below. */
  address: z.string().trim().min(1).max(500).nullable().optional(),
  website: websiteSchema,
  /** The COMPANY's phone (distinct from the login phone on `payers`). */
  phone: e164PhoneSchema,
  /** The COMPANY's contact email (distinct from the login email). */
  email: contactEmailSchema,
  /** Contact person / HR name. */
  contact_person: z.string().trim().min(2).max(100),
  /** Head-office city/state — stored as separate columns, HQ city seeds hiring. */
  hq_city: hqCitySchema,
  hq_state: hqStateSchema,
  /** Gate, not stored: the event's existence proves acceptance. */
  terms_accepted: z.literal(true, {
    message: "Terms of Service and Privacy Policy must be accepted",
  }),
} as const;

/** `employer` — a company's first profile AND every later self-edit. */
export const EmployerCompanyProfileSchema = z
  .object({
    ...commonShape,
    industry: z.string().trim().min(2).max(100),
    company_size: z.enum(ADMIN_COMPANY_SIZE_BANDS),
    /** Defaults to `[hq_city]` when absent, so matching works day one. */
    hiring_locations: cityListSchema.optional(),
  })
  .strict();
export type EmployerCompanyProfileDto = z.infer<typeof EmployerCompanyProfileSchema>;

/** `agent` — an agency's first profile AND every later self-edit. */
export const AgencyCompanyProfileSchema = z
  .object({
    ...commonShape,
    agency_type: z.enum(ADMIN_AGENCY_TYPES),
    /** Defaults to `[hq_city]` when absent. */
    operating_cities: cityListSchema.optional(),
    recruiter_count: z.number().int().min(0).max(100_000).nullable().optional(),
  })
  .strict();
export type AgencyCompanyProfileDto = z.infer<typeof AgencyCompanyProfileSchema>;

export type PayerCompanyProfileDto = EmployerCompanyProfileDto | AgencyCompanyProfileDto;

/**
 * The `POST` body: exactly one variant parses (both are `.strict()` and disjoint —
 * an employer body names `industry`, an agency body names `agency_type`, and neither
 * tolerates the other's keys). The service re-checks the parsed variant against the
 * account's stored role, so a valid employer-shaped body on an agency account is a
 * 400, never a cross-kind write.
 */
export const PayerCompanyProfileBodySchema = z.union([
  EmployerCompanyProfileSchema,
  AgencyCompanyProfileSchema,
]);

/**
 * The caller's OWN contact details, decrypted (this IS the owner reading their own company
 * record — the same self-view posture as `GET /payer/me`). The company phone is returned
 * MASKED to its last four digits, exactly like the payer's own phone there; nothing else is
 * masked because it is not secret to the company that owns it. Never logged, never evented.
 */
export interface PayerCompanyContact {
  /** The GSTIN on file (public registry data), or null when none has been saved. */
  gst_number: string | null;
  /** Last 4 digits of the company phone, or null. The full number is never returned. */
  company_phone_last4: string | null;
  company_email: string | null;
  contact_person: string | null;
  address: string | null;
}

/**
 * What `POST` / `GET /payer/company-profile` return for the caller's OWN company.
 *
 * Non-PII fields in full, plus `contact` (above) so the Account screen can show what is on
 * file and offer an EDIT — re-typing unchanged details to change one field was the wrong
 * shape for a record the company owns. `has_gstin` / `has_company_contact` stay for
 * backward compatibility (older clients render them).
 */
export interface PayerCompanyProfileResponse {
  has_profile: boolean;
  kind: "employer" | "agent";
  verification_status: "pending" | "verified" | "rejected" | "suspended";
  website: string | null;
  hq_city: string | null;
  hq_state: string | null;
  industry: string | null;
  company_size: string | null;
  hiring_locations: string[];
  agency_type: string | null;
  operating_cities: string[];
  recruiter_count: number | null;
  has_gstin: boolean;
  has_company_contact: boolean;
  /** The company's own contact details (phone masked). Null with no profile. */
  contact: PayerCompanyContact | null;
  profile_updated_at: string | null;
}

/**
 * `PATCH /payer/company-profile` — the EDIT path. Every field is optional (send only what
 * changed; an empty body is a 400) and `terms_accepted` is NOT part of it: acceptance is a
 * one-time gate recorded by the registration event, not something an edit re-asserts.
 *
 * A field belonging to the OTHER kind (an agency's `agency_type` on an employer account) is
 * a 400 from the service, exactly like the admin Companies edit. `gst_number` is validated
 * and uniqueness-checked only when it is sent — the existing one stays untouched otherwise,
 * which is what makes "fix the city" a one-field edit. `null` (or blank) REMOVES the GSTIN on
 * file (#3178: GSTIN is optional, so a company can take a wrong one off).
 */
export const PayerCompanyProfilePatchSchema = z
  .object({
    gst_number: OptionalGstinSchema,
    address: z.string().trim().min(1).max(500).nullable().optional(),
    website: websiteSchema,
    phone: e164PhoneSchema.optional(),
    email: contactEmailSchema,
    contact_person: z.string().trim().min(2).max(100).optional(),
    hq_city: hqCitySchema.optional(),
    hq_state: hqStateSchema.optional(),
    industry: z.string().trim().min(2).max(100).optional(),
    company_size: z.enum(ADMIN_COMPANY_SIZE_BANDS).optional(),
    hiring_locations: cityListSchema.optional(),
    agency_type: z.enum(ADMIN_AGENCY_TYPES).optional(),
    operating_cities: cityListSchema.optional(),
    recruiter_count: z.number().int().min(0).max(100_000).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "No fields to change" });
export type PayerCompanyProfilePatchDto = z.infer<typeof PayerCompanyProfilePatchSchema>;

/**
 * #3121 — `POST /payer/company-profile/terms`: the company-details reminder's terms box. Only an
 * explicit `true` is accepted (the same literal as registration's `terms_accepted`).
 */
export const PayerAcceptTermsSchema = z
  .object({
    terms_accepted: z.literal(true, {
      message: "Terms of Service and Privacy Policy must be accepted",
    }),
  })
  .strict();
export type PayerAcceptTermsDto = z.infer<typeof PayerAcceptTermsSchema>;
