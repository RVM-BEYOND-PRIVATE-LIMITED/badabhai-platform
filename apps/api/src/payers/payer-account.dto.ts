import { z } from "zod";
import { e164PhoneSchema } from "@badabhai/validators";
import { PROFILE_MISSING_FIELDS } from "./company-profile-gaps";

/**
 * Wire contract for the payer-authenticated SELF read (ADR-0019 LC-1, slice 1; PROF-1).
 *
 * This is the backend shape behind `GET /payer/me`. It is the payer's view of their OWN
 * account, returned ONLY over their own authenticated session. `orgName`, `email`, and the
 * masked `phoneLast4` are the payer's own contact data (server→client to themselves) — which
 * is acceptable here BUT must never be eventized or logged (invariant #2 / B-R2: `payer_id`
 * is the only token in events/logs). The phone is returned MASKED (last 4 only); the raw
 * E.164 number is never sent. Sourced by decrypting the `payers` ciphertext columns inside
 * the self-scoped service — never on a list/admin path.
 *
 * Mirrors the `apps/payer-web` `payerMeWireSchema` (Zod↔Zod parity).
 */
export const PayerMeSchema = z.object({
  /** The opaque payer id — the ONLY tenant token used elsewhere (events/logs). */
  id: z.string().uuid(),
  /** `employer` (company) | `agent` (agency) — mirrors db `PayerRole`. */
  role: z.enum(["employer", "agent"]),
  /** Account lifecycle — mirrors db `PayerStatus`. */
  status: z.enum(["pending", "active", "suspended", "archived"]),
  /** The payer's own org display label. Their own data; never logged/eventized. */
  orgName: z.string(),
  /**
   * The payer's OWN login email — returned only to themselves; never logged/eventized.
   * NULL for phone-only accounts (#2497 — additive: email accounts still validate).
   */
  email: z.string().email().nullable(),
  /** Last 4 digits of the payer's OWN contact phone (masked), or null if none is set. */
  phoneLast4: z.string().length(4).nullable(),
  /**
   * #2079 — the caller's org id (ADR-0027 / B5), resolved from their CURRENT active
   * `payer_members` row on every read. `null` when they have no active membership.
   */
  orgId: z.string().uuid().nullable(),
  /**
   * #2079 — the caller's CURRENT org role (`owner` | `recruiter`), read from the DB on every
   * request (never from the token, never client-supplied), so a demotion/removal shows up on
   * the very next read. `null` = no active membership → readers MUST treat it as least
   * privilege. A label for UI affordances; the server enforces owner-only routes itself
   * (`PayerOrgRoleGuard`). ADDITIVE: older clients ignore it.
   */
  orgRole: z.enum(["owner", "recruiter"]).nullable(),
  /**
   * ADR-0053 O-10 (PAY-DB-01 P3) — the organisation name a posting this payer publishes
   * carries: their TENANT's. For a team member (tenancy `on`) that is the org founder's company
   * name; for everyone else — and for every payer while tenancy is `off` — it equals `orgName`.
   * The posting form prefills `org_label` from THIS field, never from `orgName` (the person's own
   * account label). `null` only when tenancy refuses the payer (they can publish nothing).
   * Their org's own data, returned to a member of it; never logged/eventized. ADDITIVE: older
   * clients ignore it.
   */
  postingOrgName: z.string().nullable(),
  /**
   * Whether the caller's COMPANY has completed registration (a company record exists for
   * the tenant). Drives the compulsory onboarding redirect: false means the portal holds
   * the login at the registration step (see `PayerCompanyProfileGuard`). ADDITIVE.
   *
   * #3121 — also TRUE for a company moved from Campus with no record at all: it is never held.
   */
  registration_complete: z.boolean(),
  /**
   * #3121 — the GSTIN reminder: `profile_missing_fields` includes `gst_number`. True for a
   * registered company (moved from Campus or not) whose record holds no GSTIN. The portal
   * reminds it once each time it opens the app until the GSTIN is saved
   * (`PATCH /payer/company-profile`), and NEVER blocks it. False when the company is not
   * registered (the registration form asks for the GSTIN itself). Never the GSTIN. ADDITIVE.
   */
  gstin_missing: z.boolean(),
  /**
   * #3121 — the company-details reminder: the compulsory registration fields the caller's
   * COMPANY still lacks, named as the registration body names them, in form order
   * (`gst_number`, `phone`, `contact_person`, `hq_city`, `hq_state`, then `industry` and
   * `company_size` for a company or `agency_type` for an agency), plus `terms_accepted` while
   * the company has not accepted the Terms of Service and Privacy Policy. Filled through
   * `PATCH /payer/company-profile` and `POST /payer/company-profile/terms`; the portal reminds
   * the company once each time it opens the app until the list is empty, and NEVER blocks it.
   * Empty when complete, and empty when the company is not registered at all
   * (`registration_complete` false: the registration form asks for everything). ADDITIVE.
   */
  profile_missing_fields: z.array(z.enum(PROFILE_MISSING_FIELDS)),
  /**
   * #3121 — whether the caller's COMPANY was moved from Campus (the Campus import placed it on
   * this account), for the reminder's wording. Not a permission. ADDITIVE.
   */
  moved_from_campus: z.boolean(),
  /**
   * Whether this login has a usable password (set, and not revoked). The web needs it to
   * offer "Create a password" during registration and "Change password" afterwards, and a
   * temporary password counts as NOT usable (it must be replaced before sign-in). ADDITIVE;
   * never the password, never its hash.
   */
  has_password: z.boolean(),
  /**
   * #3180 (P-09) - present ONLY while a self-serve account deletion is pending in its 7-day
   * grace window: the PII-free ISO-8601 instant the hard-delete becomes due. Omitted (never
   * null) otherwise, matching the worker `/auth/me` contract.
   */
  deletion_scheduled_for: z.string().datetime().optional(),
});
export type PayerMeDto = z.infer<typeof PayerMeSchema>;

/**
 * Wire contract for the payer-authenticated SELF EDIT (PROF-3) behind `PATCH /payer/me`.
 *
 * A payer may edit ONLY their OWN org display name and/or contact phone. The login
 * identity (`email`), `role`, and `status` are IMMUTABLE here — they are not fields on
 * this schema, and `.strict()` rejects them (and any other unknown key, e.g. a body
 * `payer_id`) with a 400. The authenticated id is ALWAYS the guard principal, never the
 * body, so there is nothing here an attacker can vary to reach another payer's account.
 *
 * Both fields are optional (partial update), BUT an EMPTY patch (neither field) is a 400
 * via the `.refine` below — "nothing to update" is the documented choice (no silent no-op).
 *
 * PRIVACY: these are the raw B-R2 contact PII (org-name / phone) — accepted here, encrypted
 * at rest in `payers`, and NEVER echoed into an event or a log (invariant #2 / B-R2).
 */
export const PayerUpdateSchema = z
  .object({
    /**
     * Org display label, 2..120 by GRAPHEME/code-point count (`[...trim()].length`, NOT
     * `.length`) so emoji / surrogate pairs are counted as a single unit.
     */
    orgName: z
      .string()
      .transform((v) => v.trim())
      .refine((v) => [...v].length >= 2 && [...v].length <= 120, {
        message: "orgName must be 2 to 120 characters",
      })
      .optional(),
    /** Contact phone — strict E.164 (reuses the shared `@badabhai/validators` schema). */
    phone: e164PhoneSchema.optional(),
  })
  .strict()
  .refine((body) => body.orgName !== undefined || body.phone !== undefined, {
    message: "nothing to update",
  });
export type PayerUpdateDto = z.infer<typeof PayerUpdateSchema>;

/**
 * Response of `POST /payer/me/delete/immediate` — the QA-only immediate
 * complete-erasure seam (the payer mirror of
 * `POST /auth/account/delete/immediate`). ALWAYS `{ ok: true }` when the flag is
 * armed (the erasure is idempotent; an already-gone payer is still a 200). The
 * route 404s while `TEST_IMMEDIATE_DELETE_ENABLED` is off.
 */
export interface PayerDeleteImmediateResponse {
  ok: true;
}

/** #3180 (P-09) - response of scheduling a real self-serve payer account deletion. */
export interface PayerDeleteScheduledResponse {
  scheduled_for: string;
}

/** #3180 (P-09) - response of cancelling a pending payer deletion during grace. */
export interface PayerDeleteCancelResponse {
  cancelled: boolean;
}
