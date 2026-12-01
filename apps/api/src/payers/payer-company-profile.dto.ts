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
 * UNIQUENESS: GSTIN is compulsory and globally unique (409 on a duplicate — GSTINs are
 * public registry data, so no oracle is created). The partial-unique index is the race
 * backstop; the read check first gives the 409 its message.
 */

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
  /** Compulsory, globally unique (409 on duplicate). Normalised by `GstinSchema`. */
  gst_number: GstinSchema,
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
 * What `POST` / `GET /payer/company-profile` return for the caller's OWN company.
 * Non-PII fields in full; PII (GSTIN, address, phones, emails, contact person) only as
 * presence flags. `verification_status` is read-only here (admin-owned).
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
  profile_updated_at: string | null;
}
