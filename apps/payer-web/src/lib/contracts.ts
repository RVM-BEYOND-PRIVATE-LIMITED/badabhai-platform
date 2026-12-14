import { z } from "zod";
import { GSTIN_PATTERN, normalizeGstinInput } from "@badabhai/pricing";
import {
  e164PhoneSchema,
  looksLikePii,
  looksLikeOrgName,
  looksLikeUrl,
} from "@badabhai/validators";
import { roleKindInputSchema } from "./job-roles";
import type { OrgRole } from "./auth/types";
import { APPLICANT_STAGES } from "./applicant-stages";

/**
 * Typed contracts (Zod) for every payer-portal data boundary (invariant #7 / §HARD
 * CONSTRAINTS — typed contracts, no `any`). These mirror the SHAPES the backend
 * payer-scoped endpoints will return; today the backend has NO payer-scoped route
 * group bound to `PayerAuthGuard`, so the data layer (`payer-api.ts`) serves these
 * from a MOCK store. Pinning them here means the swap to the real API is a one-file
 * change with the contracts already enforced.
 *
 * PII RULE (invariant #2 / B-R2): NOTHING in these shapes carries raw worker OR
 * payer PII. Applicants are FACELESS (opaque worker_id, banded, no name/phone/
 * employer). The masked resume carries masked initials + NO phone. `payer_id` is
 * the only payer token.
 */

/* ── Dashboard ──────────────────────────────────────────────────────────────── */

/**
 * #2746 — who sees a company posting: BadaBhai workers, RVM students, or both.
 * The audience block and its RVM review only arrive while the `job_audience` switch is on
 * for the company (or when the stored audience is not the default), so every field is
 * optional here and an absent block means "BadaBhai workers, no RVM review to show".
 */
export const jobAudienceSchema = z.enum(["badabhai_workers", "rvm_students", "both"]);
export type JobAudience = z.infer<typeof jobAudienceSchema>;

/** The placement team's decision on the RVM part of a posting, as the company reads it. */
export const rvmReviewSchema = z.object({
  state: z.enum(["pending", "approved", "rejected"]),
  reviewed_at: z.string().optional(),
  reason: z.string().optional(),
});
export type RvmReview = z.infer<typeof rvmReviewSchema>;

/** `GET /payer/job-postings/audience-options` — the audiences + active RVM options. */
export const audienceOptionsWireSchema = z.object({
  audiences: z.array(jobAudienceSchema),
  branches: z.array(
    z.object({ id: z.number().int(), label: z.string(), sort_order: z.number().int() }),
  ),
  courses: z.array(
    z.object({ id: z.string(), label: z.string(), sort_order: z.number().int() }),
  ),
});
export type AudienceOptions = z.infer<typeof audienceOptionsWireSchema>;
export type AudienceBranchOption = AudienceOptions["branches"][number];
export type AudienceCourseOption = AudienceOptions["courses"][number];

export const postingSummarySchema = z.object({
  id: z.string().uuid(),
  roleTitle: z.string(),
  locationLabel: z.string().nullable(),
  vacancyBand: z.string(),
  // "suspended" (ADR-0037 Decision 1) is a SYSTEM state a payer suspension freezes a posting
  // into; it is on the backend status list, so the projection must parse it (invariant #8).
  status: z.enum(["draft", "open", "closed", "paused", "suspended"]),
  applicantCount: z.number().int().nonnegative(),
  /**
   * How many applicant profiles this posting may disclose ("view more → pay more").
   * Config-derived (catalog posting-quota tiers, never a hardcoded literal); raised
   * by a TOP-UP. Optional for backward-compat with already-shipped mock rows.
   */
  applicantQuota: z.number().int().nonnegative().optional(),
  createdAt: z.string(),
  /**
   * #2746 — the audience block. Absent when the switch is off for the company and the
   * stored audience is the default, exactly as the API omits it.
   */
  audience: jobAudienceSchema.optional(),
  rvmBranchIds: z.array(z.number().int()).optional(),
  rvmCourseIds: z.array(z.string()).optional(),
  rvmReview: rvmReviewSchema.nullable().optional(),
});
export type PostingSummary = z.infer<typeof postingSummarySchema>;

/**
 * One open credit lot in the wallet (GET /payer/credits, #2749). Spend order is
 * soonest-expiry-first; `expires_at` is null for credits that never lapse. PII-free.
 */
export const creditLotWireSchema = z.object({
  source: z.string(),
  credits_remaining: z.number().int().nonnegative(),
  credits_granted: z.number().int().nonnegative(),
  expires_at: z.string().nullable(),
  pack_code: z.string().nullable(),
});
export type CreditLotWire = z.infer<typeof creditLotWireSchema>;

/** One wallet lot, mapped from the wire. PII-free: source, credits and a timestamp only. */
export const creditLotSchema = z.object({
  source: z.string(),
  creditsRemaining: z.number().int().nonnegative(),
  creditsGranted: z.number().int().nonnegative(),
  expiresAt: z.string().nullable(),
  packCode: z.string().nullable(),
});
export type CreditLot = z.infer<typeof creditLotSchema>;

/** A payer's own credit balance — the one legitimately-knowable signal (no-oracle). */
/**
 * How this company can buy credits now (`GET /payer/credits`'s `checkout`, #2749 item 10): `real`
 * (Razorpay), `free` (the packs that take no money), `none` (no purchase open for it). Play launch
 * PL-K20 (P-16): the Credits page draws its Buy buttons from this, the API's own answer, not from
 * the website's setting.
 */
export const checkoutModeSchema = z.enum(["real", "free", "none"]);
export type CheckoutMode = z.infer<typeof checkoutModeSchema>;

export const creditBalanceSchema = z.object({
  payerId: z.string().uuid(),
  balance: z.number().int().nonnegative(),
  /** Wallet lots, soonest expiry first. Absent for a pre-#2749 API build. */
  lots: z.array(creditLotSchema).optional(),
  /** Absent from an API that does not send it: the page then falls back to its own setting. */
  checkout: checkoutModeSchema.optional(),
});
export type CreditBalance = z.infer<typeof creditBalanceSchema>;

/**
 * A balance the portal's SERVER read, with when it read it (#2585) — so the browser can tell which
 * of two figures is newer (components/live-balance.ts). Not a wire shape: `GET /payer/credits`
 * carries no time, so `asOf` is the portal server's `Date.now()` just before that read.
 */
export interface BalanceReading {
  balance: number;
  /** Epoch ms on the portal server, taken just before `GET /payer/credits`. */
  asOf: number;
}

/**
 * One past unlock by THIS payer (payer-scoped). PII-free routing record only.
 *
 * An unlock is ONE grant per (payer, worker) — ADR-0010 sign-off resolution 1 ("per candidate
 * profile, not per (worker, job)"), held by the `unlocks_payer_worker_uq` index — so `workerId`
 * alone says which applicant it opens. Neither context id ever picks a row.
 *
 * CONTEXT: `jobPostingId` is the wire's `job_posting_id` (#2033) — the company posting the unlock
 * was made from. It is only a CLAIM until a reader finds it in this payer's own postings list; a
 * screen names or links a posting only then (see unlock-history.ts). The wire's `job_id` (an
 * agency `jobs` id) is not carried: no screen that renders this history reads the agency's jobs.
 * `grantedAt` and `jobPostingId` are optional so callers and fixtures that predate them still type.
 */
export const unlockHistoryItemSchema = z.object({
  unlockId: z.string().uuid(),
  workerId: z.string().uuid(),
  status: z.enum(["granted", "expired"]),
  createdAt: z.string(),
  expiresAt: z.string(),
  /** #2747 — null = open for good (a stored date ships as `expiresAt`). Absent = old server. */
  openUntil: z.string().nullable().optional(),
  /** When the current grant was made (a re-grant after a lapse moves it; `createdAt` does not). */
  grantedAt: z.string().nullable().optional(),
  /** The company posting the unlock was made from (#2033); null/absent = none recorded. */
  jobPostingId: z.string().uuid().nullable().optional(),
});
export type UnlockHistoryItem = z.infer<typeof unlockHistoryItemSchema>;

export const dashboardSchema = z.object({
  credits: creditBalanceSchema,
  postings: z.array(postingSummarySchema),
  unlocks: z.array(unlockHistoryItemSchema),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

/* ── Shared DEMAND primitives (employer postings + agency jobs) ──────────────────
 *
 * The trade enum and the C10 numeric ceilings are now used by BOTH demand surfaces —
 * the employer posting form ({@link createPostingInputSchema}) and the agency job form
 * ({@link agencyJobInputSchema}) — so they live here as one shared source. The trade
 * keys are the SAME manufacturing-alpha enum the backend `agency.dto.ts` accepts
 * (`REQUIRED_TRADE_KEYS`); an out-of-set value is rejected at the form boundary AND by
 * the backend Zod enum, so a job/posting can never carry an arbitrary string.
 */
export const TRADE_KEYS = [
  "cnc_operator",
  "vmc_operator",
  "cnc_vmc_setter",
  "cnc_programmer",
  "vmc_programmer",
  "cad_designer",
  "solidworks_designer",
  "autocad_draftsman",
  "quality_inspector",
  "production_engineer",
  "maintenance_technician",
  "tool_room_technician",
  "machine_operator",
  "assembly_technician",
  "fitter",
] as const;
export const tradeKeySchema = z.enum(TRADE_KEYS);
export type TradeKey = z.infer<typeof tradeKeySchema>;

// Numeric ceilings (C10 — anti-abuse / overflow guards, NOT business rules). MUST stay in
// parity with the backend `agency.dto.ts` consts PAY_MAX_INR / EXPERIENCE_MAX_YEARS —
// same VALUES (backend⇄frontend contract parity).
const PAY_MAX_INR = 10_000_000; // ₹/month sanity ceiling (₹1 crore)
const EXPERIENCE_MAX_YEARS = 60; // a plausible career length ceiling

/**
 * Coarse timing enum — mirrors db.JobNeededBy and BOTH the backend agency DTO and the
 * posting `UpdateJobPostingSchema` `needed_by`. Defined here (not in the agency block
 * below) so the shared demand schemas above can reference it before that block loads.
 */
export const NEEDED_BY = ["immediate", "soon", "flexible"] as const;
export const neededBySchema = z.enum(NEEDED_BY);
export type NeededBy = z.infer<typeof neededBySchema>;

/**
 * Coarse work-shift enum — mirrors the backend `UpdateJobPostingSchema` `shift`
 * (`day|night|rotational`). A closed enum, PII-free by construction.
 */
export const SHIFTS = ["day", "night", "rotational"] as const;
export const shiftSchema = z.enum(SHIFTS);
export type Shift = z.infer<typeof shiftSchema>;

/**
 * WHAT THE PAY BAND MEANS (#1648) — mirrors the backend `payTypeSchema` (db.JobPayType). A
 * closed, PII-free enum. There is NO default and no inference: an omitted value stores NULL and
 * the card shows the band with no pay-type pill (the platform never guesses net-vs-gross).
 */
export const PAY_TYPES = ["in_hand", "gross", "ctc"] as const;
export const payTypeSchema = z.enum(PAY_TYPES);
export type PayType = z.infer<typeof payTypeSchema>;

/**
 * One worker-visible chip (a requirement tag or a benefit) — shown VERBATIM. Screened
 * fail-closed with the SAME three heuristics the backend `benefitsSchema`/`requirementsSchema`
 * run (`looksLikePii` + `looksLikeOrgName` + `looksLikeUrl`); the server re-validates and stays
 * the authority. Capped at 80 chars / 12 items to mirror the DTO.
 */
function chipListSchema(kind: "requirement" | "benefit") {
  const label = kind === "requirement" ? "requirements" : "benefits";
  return z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(80)
        .refine((s) => !looksLikePii(s), { message: `Remove contact details from ${label}.` })
        .refine((s) => !looksLikeOrgName(s), { message: `Don't put a company name in ${label}.` })
        .refine((s) => !looksLikeUrl(s), { message: `Don't put links in ${label}.` }),
    )
    .max(12);
}
export const requirementsInputSchema = chipListSchema("requirement");
export const benefitsInputSchema = chipListSchema("benefit");

// PARITY (#1971): the constants and `pincodeExplainsContactRefusal` below MIRROR the server's
// `PINCODE_TOKEN` / `PHONE_MIN_DIGITS` / `pincodeExplainsContactRefusal`, which back
// `workerVisiblePlaceScreens` in apps/api/src/common/job-content.schemas.ts (#1848). Change
// one, change the other — `place-pincode-waiver.test.ts` pins the shared cases.
//
// A standalone six-digit Indian pincode (never starts with 0), bounded by whitespace, a comma
// or the value's ends. NOT `\b`: that treats "@" and "." as boundaries, so it would find
// "411026" inside "hr@411026.xyz" and cutting it out would hide the email.
const PINCODE_TOKEN = /(^|[\s,])([1-9]\d{5})(?=$|[\s,])/;
// The shortest Indian phone number a worker could dial: a ten-digit mobile.
const PHONE_MIN_DIGITS = 10;

/**
 * True when a pincode alone explains the `looksLikePii` refusal of a place value
 * ("Sector 63 201301" reads as the eight-digit run "63201301" once spaces are stripped).
 * Fail-closed, ALL must hold: no "@"; fewer than ten digits in total; a standalone pincode
 * token; `looksLikePii` passes once that token is replaced by a space.
 */
function pincodeExplainsContactRefusal(s: string): boolean {
  if (s.includes("@")) return false;
  if ((s.match(/\d/g)?.length ?? 0) >= PHONE_MIN_DIGITS) return false;
  const pincode = PINCODE_TOKEN.exec(s);
  if (!pincode) return false;
  const start = pincode.index + pincode[1]!.length;
  return !looksLikePii(`${s.slice(0, start)} ${s.slice(start + pincode[2]!.length)}`);
}

/**
 * The contact-details screen for a PLACE: `looksLikePii`, minus the pincode waiver the server
 * applies to city/area (#1848). Only this screen is waived; company-name and link are not.
 */
export function placeLooksLikeContact(s: string): boolean {
  return looksLikePii(s) && !pincodeExplainsContactRefusal(s);
}

/**
 * A worker-visible PLACE label (city or area) — shown VERBATIM on the job card via
 * `placeLabel` ("area, city"), so it is screened fail-closed with the SAME three heuristics as
 * the chips (`looksLikePii` + `looksLikeOrgName` + `looksLikeUrl`), with the server's one
 * pincode waiver on the contact-details screen ({@link placeLooksLikeContact}). Coarse
 * locality only — a payer must not be able to smuggle a phone number, a company name or a
 * link onto the worker surface through the location (invariant #2 / the reveal-gate). The
 * server re-validates and stays the authority. `max` mirrors each caller's existing cap.
 */
function placeFieldSchema(label: string, max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !placeLooksLikeContact(s), {
      message: `Remove contact details from the ${label}.`,
    })
    .refine((s) => !looksLikeOrgName(s), { message: `Don't put a company name in the ${label}.` })
    .refine((s) => !looksLikeUrl(s), { message: `Don't put links in the ${label}.` });
}

/* ── Post a job ─────────────────────────────────────────────────────────────── */

/**
 * Vacancy bands mirror packages/db (banded, never a raw headcount). NOTE: this FRONTEND
 * band-set is DISTINCT from the backend `@badabhai/types` VACANCY_BANDS (1 / 2-5 / 6-10 /
 * 11-25 / 25+). It is used ONLY for local applicant-quota stamping (pricing-config); the
 * live POST /payer/job-postings receives a raw `vacancies` count and derives its OWN band.
 */
export const VACANCY_BANDS = ["1-5", "6-20", "21-50", "50+"] as const;
export const vacancyBandSchema = z.enum(VACANCY_BANDS);
export type VacancyBand = z.infer<typeof vacancyBandSchema>;

/**
 * Create-posting input for the EMPLOYER self-serve form — brought to DEMAND-schema parity
 * with the agency job form ({@link agencyJobInputSchema}): a trade enum, ordered C10-bounded
 * ₹ pay bands, ordered bounded experience years, plus the kept role/location/description.
 *
 * Vacancy is a RAW integer (`vacancies`) — the PRIMARY input. The frontend derives a local
 * band (pricing-config `bandForVacancies`) ONLY to stamp the applicant quota; the live
 * endpoint receives the raw count and derives its OWN band server-side (the two band-sets
 * differ — see {@link VACANCY_BANDS}). The server Zod (backend `PayerCreateJobPostingSchema`)
 * + this schema in the action stay the AUTHORITY; the form mirrors it for inline UX (C9).
 *
 * PII (invariant #2 / D3 defense-in-depth): EVERY worker-visible free-text field is screened
 * fail-closed with `looksLikePii` + `looksLikeOrgName` + `looksLikeUrl` — `roleTitle`, the
 * `description`, the requirement/benefit chips (`chipListSchema`) AND the `city`/`area` place
 * labels (`placeFieldSchema`), which render verbatim on the card. `roleTitle` is screened too
 * (the backend `job-postings.dto.ts` runs the same ADR-0024 screen on `role_title`; the older
 * note here said it was unscreened) — the role is the worker's card TITLE, so a company name or
 * a link in it is the same leak. `roleKind` is a closed enum and needs no screen. The server
 * re-validates and remains the authority. There is deliberately NO employer-name field (the
 * payer's own org is the session identity, stamped server-side — never typed here).
 */
export const createPostingInputSchema = z
  .object({
    // PR-B: the ROLE the payer picked — one of the 21 declared kinds (display-only, never a
    // match input). It REPLACES the old `tradeKey` field on the COMPANY posting form (agency
    // keeps `trade_key`, its matching classifier). Optional at the boundary — the workerCardGap
    // rule (create/publish only) is what insists on it, not the API (which accepts a NULL role).
    roleKind: roleKindInputSchema.optional(),
    roleTitle: z
      .string()
      .min(2)
      .max(120)
      .refine((s) => !looksLikePii(s), {
        message: "Remove contact details (phone/email) from the role title.",
      })
      .refine((s) => !looksLikeOrgName(s), {
        message: "Don't put a company name in the role title.",
      })
      .refine((s) => !looksLikeUrl(s), {
        message: "Don't put links in the role title.",
      }),
    locationLabel: z.string().max(120).optional(),
    description: z
      .string()
      .min(1)
      .max(2000)
      .refine((s) => !looksLikePii(s), {
        message: "Remove contact details (phone/email) from the description.",
      })
      .refine((s) => !looksLikeOrgName(s), {
        message: "Don't put a company name in the description.",
      })
      .refine((s) => !looksLikeUrl(s), {
        message: "Don't put links in the description.",
      })
      .optional(),
    // Raw vacancy count — INTAKE ONLY. Mirrors the backend `vacancies` field (positive int);
    // the band is derived from it (locally for quota, server-side for the stored band).
    vacancies: z.number().int().positive(),
    // The WORKER-VISIBLE card fields the backend `PayerCreateJobPostingSchema` accepts (it spreads
    // `postingContentFields`, #1645/#1646/#1648). The posting form is the traceable SOURCE of
    // every card field, so create carries them all. Coarse + PII-free; chips are screened above.
    // Migration 0141 — the trade-specific form. Shape only; the API validates the keys
    // and options against the role's checked-in question pack and derives match skills.
    tradeLevel: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .max(40)
      .optional(),
    tradeAnswers: z
      .record(
        z.string().regex(/^[a-z][a-z0-9_]*$/),
        z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(20),
      )
      .optional(),
    city: placeFieldSchema("city", 80).optional(),
    area: placeFieldSchema("area", 120).optional(),
    payMin: z.number().int().nonnegative().max(PAY_MAX_INR).optional(),
    payMax: z.number().int().nonnegative().max(PAY_MAX_INR).optional(),
    payType: payTypeSchema.optional(),
    minExperienceYears: z.number().int().nonnegative().max(EXPERIENCE_MAX_YEARS).optional(),
    maxExperienceYears: z.number().int().nonnegative().max(EXPERIENCE_MAX_YEARS).optional(),
    shift: shiftSchema.optional(),
    neededBy: neededBySchema.optional(),
    requirements: requirementsInputSchema.optional(),
    benefits: benefitsInputSchema.optional(),
  })
  .refine((o) => o.payMin === undefined || o.payMax === undefined || o.payMax >= o.payMin, {
    message: "Max pay must be greater than or equal to min pay.",
    path: ["payMax"],
  })
  .refine(
    (o) =>
      o.minExperienceYears === undefined ||
      o.maxExperienceYears === undefined ||
      o.maxExperienceYears >= o.minExperienceYears,
    {
      message: "Max experience must be greater than or equal to min experience.",
      path: ["maxExperienceYears"],
    },
  );
export type CreatePostingInput = z.infer<typeof createPostingInputSchema>;

/**
 * The EDITABLE subset of a posting — exactly the fields the LIVE
 * `PATCH /payer/job-postings/:id` body carries (see `toPayerJobPostingPatchBody`).
 *
 * WIDER than {@link CreatePostingInput}'s wire body: the backend `UpdateJobPostingSchema`
 * accepts `city / pay_min / pay_max / shift / needed_by` on UPDATE (migration 0054's
 * worker-visible display fields) even though `PayerCreateJobPostingSchema` does not, so a
 * payer sets those self-serve HERE. NOT accepted by either schema — and therefore NOT
 * present — are `tradeKey`, `state`, and experience years; those stay collected-only.
 */
export const updatePostingInputSchema = z
  .object({
    // max 200 (NOT the create form's 120): the backend PATCH accepts up to 200, and an
    // ops-created posting with a 121–200-char title must stay saveable in the edit form.
    // Screened with the SAME three heuristics as create (the worker reads it as the card title).
    roleTitle: z
      .string()
      .min(2)
      .max(200)
      .refine((s) => !looksLikePii(s), {
        message: "Remove contact details (phone/email) from the role title.",
      })
      .refine((s) => !looksLikeOrgName(s), {
        message: "Don't put a company name in the role title.",
      })
      .refine((s) => !looksLikeUrl(s), {
        message: "Don't put links in the role title.",
      }),
    /**
     * OPTIONAL: omitted when the user did not touch the count, so an edit of another
     * field can NEVER silently re-derive (and possibly downgrade) the stored vacancy
     * band — the backend re-bands ONLY when a count is actually submitted.
     */
    vacancies: z.number().int().positive().optional(),
    locationLabel: z.string().max(120).optional(),
    description: z
      .string()
      .min(1)
      .max(2000)
      .refine((s) => !looksLikePii(s), {
        message: "Remove contact details (phone/email) from the description.",
      })
      .refine((s) => !looksLikeOrgName(s), {
        message: "Don't put a company name in the description.",
      })
      .refine((s) => !looksLikeUrl(s), {
        message: "Don't put links in the description.",
      })
      .optional(),
    // The SAME worker-visible card fields as create (backend `UpdateJobPostingSchema` spreads the
    // same `postingContentFields`). One data contract: Create/Edit/View/Card all read these.
    // Coarse + PII-free; pay rides straight through from form state (never invented/defaulted).
    roleKind: roleKindInputSchema.optional(),
    city: placeFieldSchema("city", 80).optional(),
    area: placeFieldSchema("area", 120).optional(),
    payMin: z.number().int().nonnegative().max(PAY_MAX_INR).optional(),
    payMax: z.number().int().nonnegative().max(PAY_MAX_INR).optional(),
    payType: payTypeSchema.optional(),
    minExperienceYears: z.number().int().nonnegative().max(EXPERIENCE_MAX_YEARS).optional(),
    maxExperienceYears: z.number().int().nonnegative().max(EXPERIENCE_MAX_YEARS).optional(),
    shift: shiftSchema.optional(),
    neededBy: neededBySchema.optional(),
    requirements: requirementsInputSchema.optional(),
    benefits: benefitsInputSchema.optional(),
    // Migration 0141 — the SAME trade form fields as create.
    tradeLevel: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .max(40)
      .optional(),
    tradeAnswers: z
      .record(
        z.string().regex(/^[a-z][a-z0-9_]*$/),
        z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(20),
      )
      .optional(),
  })
  .refine((o) => o.payMin === undefined || o.payMax === undefined || o.payMax >= o.payMin, {
    message: "Max pay must be greater than or equal to min pay.",
    path: ["payMax"],
  })
  .refine(
    (o) =>
      o.minExperienceYears === undefined ||
      o.maxExperienceYears === undefined ||
      o.maxExperienceYears >= o.minExperienceYears,
    {
      message: "Max experience must be greater than or equal to min experience.",
      path: ["maxExperienceYears"],
    },
  );
export type UpdatePostingInput = z.infer<typeof updatePostingInputSchema>;

/* ── Matching V1 — the posting form's skill surface (ADR-0036) ───────────────── */

/**
 * A closed-set `mskill_*` id. The payer portal NEVER invents one: the vocabulary comes
 * from `GET /payer/match/skills`, and anything the client sends is re-checked against
 * `@badabhai/taxonomy` server-side. The regex here is a wire-shape guard, not the
 * membership check.
 */
export const matchSkillIdSchema = z.string().regex(/^mskill_[a-z0-9_]+$/);

/** `GET /payer/match/skills` — the closed vocabulary + the curated relation map. */
export const matchSkillWireSchema = z.object({
  skill_id: matchSkillIdSchema,
  label: z.string().min(1),
  industry_id: z.string(),
  related_skill_ids: z.array(matchSkillIdSchema),
});
export const matchSkillListWireSchema = z.object({ skills: z.array(matchSkillWireSchema) });
export type MatchSkillWire = z.infer<typeof matchSkillWireSchema>;

/* ── Migration 0141 — the 16-trade posting form ─────────────────────────────── */

/**
 * `GET /payer/posting-trades` — the closed 16-trade catalogue, each trade's display-only
 * ladder and the chip questions the vacancy form may ask. `match` distinguishes a chip that
 * moves reach from a facet chip (same candidate set, matching candidates lead).
 */
export const postingTradeOptionWireSchema = z.object({
  option_key: z.string(),
  value: z.string(),
  label: z.string(),
  match: z.boolean(),
  match_skill_ids: z.array(matchSkillIdSchema),
});
export type PostingTradeOptionWire = z.infer<typeof postingTradeOptionWireSchema>;

export const postingTradeQuestionWireSchema = z.object({
  question_key: z.string(),
  prompt: z.string(),
  answer_type: z.enum(["single_select", "multi_select"]),
  options: z.array(postingTradeOptionWireSchema),
});
export type PostingTradeQuestionWire = z.infer<typeof postingTradeQuestionWireSchema>;

export const postingTradeLadderRungWireSchema = z.object({
  rung: z.string(),
  monthsFloor: z.string(),
  evidence: z.string(),
  confirmed: z.boolean(),
  priceTier: z.enum(["lower", "higher"]),
});
export type PostingTradeLadderRungWire = z.infer<typeof postingTradeLadderRungWireSchema>;

export const postingTradeFormWireSchema = z.object({
  role_kind: z.string(),
  role_label: z.string(),
  pack_id: z.string(),
  match_skill_id: matchSkillIdSchema,
  ladder: z.array(postingTradeLadderRungWireSchema),
  questions: z.array(postingTradeQuestionWireSchema),
});
export type PostingTradeFormWire = z.infer<typeof postingTradeFormWireSchema>;

export const postingTradeListWireSchema = z.object({
  trades: z.array(postingTradeFormWireSchema),
});

/**
 * `GET /payer/posting-trades/catalogue` — one picker row per postable trade, in department order
 * then pack order. The client never writes a trade or department name: both labels come from the
 * server. `kind` separates shop-floor trades from desk roles.
 */
export const postingTradeCatalogueEntryWireSchema = z.object({
  role_kind: z.string(),
  role_label: z.string(),
  department: z.string(),
  department_label: z.string(),
  kind: z.enum(["shop_floor", "desk"]),
});
export type PostingTradeCatalogueEntryWire = z.infer<
  typeof postingTradeCatalogueEntryWireSchema
>;

export const postingTradeCatalogueWireSchema = z.object({
  trades: z.array(postingTradeCatalogueEntryWireSchema),
});
export type PostingTradeCatalogueWire = z.infer<typeof postingTradeCatalogueWireSchema>;

/** `GET /payer/posting-trades/:roleKind` — one trade's full form, with its department added. */
export const postingTradeDetailWireSchema = postingTradeFormWireSchema.extend({
  department: z.string(),
});
export type PostingTradeDetailWire = z.infer<typeof postingTradeDetailWireSchema>;

/**
 * `POST /payer/match/reach-preview` — the live "reaches N workers" the payer decides on.
 *
 * `reach_count` on a related skill is that skill's OWN worker count, NOT a marginal
 * delta against the running set: a worker holding two related skills is counted under
 * both, so the per-skill numbers do NOT sum to `reach_total`. The UI must therefore
 * render them as "+N through this skill" and never as an addend of the total — the
 * server chose an order-independent number over one that summed, and presenting it as
 * a sum would reintroduce exactly the arithmetic it avoided.
 */
export const reachRelatedWireSchema = z.object({
  skill_id: matchSkillIdSchema,
  label: z.string().min(1),
  ticked: z.boolean(),
  reach_count: z.number().int().nonnegative(),
});
export const reachPreviewWireSchema = z.object({
  skills: z.array(
    z.object({
      skill_id: matchSkillIdSchema,
      label: z.string().min(1),
      reach_count: z.number().int().nonnegative(),
      related: z.array(reachRelatedWireSchema),
    }),
  ),
  reach_skill_ids: z.array(matchSkillIdSchema),
  reach_total: z.number().int().nonnegative(),
  reach_tier1: z.number().int().nonnegative(),
  zero_reach: z.boolean(),
  applied_unticked_ids: z.array(matchSkillIdSchema),
  max_skills_per_posting: z.number().int().positive(),
});
export type ReachPreview = z.infer<typeof reachPreviewWireSchema>;
export type ReachPreviewRelated = z.infer<typeof reachRelatedWireSchema>;

/**
 * The MATCHABLE half of a publish, as the form collects it.
 *
 * There is deliberately NO `reachSkillIds` here. The final reach set is resolved
 * SERVER-side by `resolveReachSet` from the posted skills + the honoured unticks; a
 * client-supplied set would let a payer widen past the curated relations, which
 * Policy 10 forbids. The preview's `reach_skill_ids` is for DISPLAY only.
 *
 * No `.max()` on `matchSkillIds`: the cap is `match_config.max_skills_per_posting`, a
 * runtime value the preview reports. Hard-coding 3 here would disagree with ops the
 * moment they raise it — the same reasoning as the backend DTO.
 */
export const matchSelectionInputSchema = z.object({
  matchSkillIds: z.array(matchSkillIdSchema).min(1),
  untickedRelatedIds: z.array(matchSkillIdSchema).default([]),
});
export type MatchSelectionInput = z.infer<typeof matchSelectionInputSchema>;

/* ── Applicant feed (FACELESS, banded) ──────────────────────────────────────── */

/**
 * Middle Way P5 — one stated rung on the candidate's card. OPTIONAL so a backend
 * that predates P5 still parses: absent reads as "no rung stated", exactly like an
 * empty array. Both labels are resolved server-side; the card only prints one.
 */
export const tradeLevelBadgeWireSchema = z.object({
  skillId: z.string(),
  skillLabel: z.string().nullable(),
  tradeLevel: z.string(),
  tradeLevelLabel: z.string(),
  levelConfirmed: z.boolean(),
});
export type TradeLevelBadgeWire = z.infer<typeof tradeLevelBadgeWireSchema>;

/**
 * "Level needed" fit for a COMPANY-posting applicant row (API #2548, ADR-0061).
 * `null` means the list has no level sort (flag off, "Any level", or a trade
 * outside the 4). OPTIONAL so an older API that predates the field still parses.
 * Present only while `LEVEL_NEEDED_SORT_ENABLED` is on; the server's order stays
 * authoritative and nothing here re-sorts or hides a row.
 */
export const levelFitSchema = z.enum(["meets", "not_confirmed", "below"]).nullable();
export type LevelFit = z.infer<typeof levelFitSchema>;

/**
 * One faceless applicant on a posting. NO name/phone/employer/raw-PII — only the
 * opaque worker_id + banded, post-masking signals the API authorizes (XB-C: no
 * existence/consent oracle leaks here either).
 */
/** #2747 — where an applicant came from. A label only; it never filters or reorders a row. */
export const APPLICANT_SOURCES = ["rvm_student", "badabhai_worker"] as const;
export const applicantSourceSchema = z.enum(APPLICANT_SOURCES);
export type ApplicantSource = z.infer<typeof applicantSourceSchema>;

/**
 * #2747 — the source label and the six facts before paying, appended to every applicant, inbox
 * and search row. Optional only for an older API (and the now-checked fixture): while
 * `APPLICANT_FACTS_ROLLOUT` is on all six keys are always present, each possibly `null`
 * ("not given"); while it is off none is. `source` has no switch.
 */
const applicantFactsWireFields = {
  source: applicantSourceSchema.optional(),
  /**
   * #3227 — "rvm" for an active BadaBhai Campus student, else null (or absent on an older API).
   * The one fact that says an online interview can be scheduled for this applicant.
   */
  instituteCode: z.string().nullable().optional(),
  firstName: z.string().nullable().optional(),
  tradeLine: z.string().nullable().optional(),
  expectedSalary: z.string().nullable().optional(),
  machines: z.array(z.string()).nullable().optional(),
  area: z.string().nullable().optional(),
  lastActiveOn: z.string().nullable().optional(),
};

export const facelessApplicantSchema = z.object({
  ...applicantFactsWireFields,
  /** True when the mapper saw any of the six keys — all-null still counts as ON. */
  factsOn: z.boolean().optional(),
  workerId: z.string().uuid(),
  /** Deterministic relevance rank from the RANK core (LIVE: payer reach view). */
  rank: z.number().int().nonnegative(),
  /** Relevance score (LLM-never-decides; deterministic). */
  score: z.number(),
  /** Whether the RANK core flags this candidate hot (LIVE). */
  hot: z.boolean(),
  /**
   * Coarse, PII-free signal reasons (the engine's score-component reasons) — used
   * as faceless relevance chips. Capped. Never employer names / free-text PII.
   */
  signals: z.array(z.string()).max(8),
  /**
   * The banded TAXONOMY labels (trade / experience / city / skills) are NOT in the
   * payer-authed reach projection yet (it returns ranking signals only). They are
   * OPTIONAL here: the mock shim fills them; the LIVE endpoint omits them until the
   * backend adds a faceless taxonomy projection (ESCALATE). PII-free either way.
   */
  experienceBand: z.string().optional(),
  tradeLabel: z.string().optional(),
  cityLabel: z.string().optional(),
  skills: z.array(z.string()).max(8).optional(),

  /**
   * Matching V1 (ADR-0036 moment ⑥). All OPTIONAL — the legacy weighted projection has
   * none of them, and the flag that switches between the two is server-side.
   *
   * Still faceless: a tier is set membership, the months are the worker's own bucketed
   * (6-month) estimate, and the skill label is a closed-set value. Nothing here narrows
   * to a person — identity is still bought through `/payer/unlocks`.
   */
  matchTier: z.number().int().optional(),
  effectiveTier: z.number().int().optional(),
  /** E18's badge: the label of the skill he actually matched on. */
  matchedSkillLabel: z.string().optional(),
  skillMonths: z.number().int().optional(),
  industryMonths: z.number().int().optional(),
  /**
   * Middle Way P5 — the rungs he stated, one per trade skill. DISPLAY ONLY: the card prints
   * the rung for the trade it is showing, never all of them, and nothing here feeds rank.
   * Optional because a backend that predates P5 (or the legacy weighted row) sends none.
   */
  tradeLevels: z.array(tradeLevelBadgeWireSchema).optional(),

  /**
   * "Level needed" fit (API #2548, ADR-0061) — company postings only. Absent or
   * `null` means there is no level sort; the card then shows no level tag.
   */
  levelFit: levelFitSchema.optional(),

  /**
   * The applicant's SAVED place on the payer's New / Shortlist / Passed board for this posting
   * (owner ruling 2026-10-07). Present on every row while the server saves stages, absent on
   * every row while it does not — the board reads which from the rows (`hasSavedStages`).
   */
  stage: z.enum(APPLICANT_STAGES).optional(),

  /**
   * #2753 item 7 — the "not recently active" mark, present on every row only
   * while `WORKER_ACTIVITY_ENABLED` is on; absent when it is off. A MARK, never
   * a filter: nothing hides or re-sorts a worker because of it.
   */
  notRecentlyActive: z.boolean().optional(),
});
export type FacelessApplicant = z.infer<typeof facelessApplicantSchema>;

export const applicantFeedSchema = z.object({
  postingId: z.string().uuid(),
  roleTitle: z.string(),
  applicants: z.array(facelessApplicantSchema),
});
export type ApplicantFeed = z.infer<typeof applicantFeedSchema>;

/* ── Unlock (no-oracle) ─────────────────────────────────────────────────────── */

/** The ONE distinguishable unlock success. Mirrors POST /unlocks granted branch. */
export const unlockGrantedSchema = z.object({
  ok: z.literal(true),
  unlockId: z.string().uuid(),
  status: z.literal("granted"),
  expiresAt: z.string(),
  /** #2750: the credits the open took (0 on a re-open); absent outside the credit rules. */
  creditsCharged: z.number().int().nonnegative().optional(),
  /** #2747 — null = open for good; absent = an older server. */
  openUntil: z.string().nullable().optional(),
});

/** The byte-identical neutral body shared by every deny branch (XB-C / no-oracle). */
export const unlockNeutralSchema = z.object({ status: z.literal("unavailable") });

/**
 * #2750 — the honest "not enough credits" refusal for a company under the credit rules.
 * Distinguishable from the neutral deny ONLY here; every other refusal stays neutral.
 */
export const unlockInsufficientSchema = z.object({
  status: z.literal("insufficient_credits"),
  creditsNeeded: z.number().int().nonnegative(),
  creditsAvailable: z.number().int().nonnegative(),
});

/** #2750 part D — the worker reached his weekly opening limit; nothing was charged. */
export const unlockWorkerWeekSchema = z.object({
  status: z.literal("worker_unavailable_this_week"),
});

/** #2750 part D — an agency reached its IST-day opening limit; nothing was charged. */
export const unlockDailyLimitSchema = z.object({
  status: z.literal("daily_limit_reached"),
  dailyLimit: z.number().int().positive(),
});

export const unlockResultSchema = z.union([
  unlockGrantedSchema,
  unlockInsufficientSchema,
  unlockWorkerWeekSchema,
  unlockDailyLimitSchema,
  unlockNeutralSchema,
]);
export type UnlockResult = z.infer<typeof unlockResultSchema>;

/**
 * `POST /payer/unlocks/quotes` — one page's contact prices (#2750), camelCase at the seam.
 * `quotes` is worker id → credits (0 = already open / free); `creditsAvailable` is the
 * company's spendable balance. The route answers 404 for a company outside the credit rules.
 */
export interface UnlockQuotes {
  quotes: Record<string, number>;
  creditsAvailable: number;
  /** #2750 part C — workers whose open is free because of an RVM waiver. */
  waived?: Record<string, true>;
}

/* ── Reveal → ROUTED contact handle (LIVE: POST /payer/unlocks/:id/reveal) ─────── */

/**
 * The reveal success body — mirrors the backend `ContactRevealedResponse` exactly:
 * an OPAQUE, non-reversible, expiring relay handle ONLY. There is NO phone, NO
 * number, NO name field on this type, so a raw phone is a COMPILE error, not a
 * review miss (ADR-0010 F-4 / the pinned reveal contract: NEVER a raw phone).
 */
export const revealRoutedSchema = z.object({
  relay_handle: z.string(),
  channel: z.enum(["in_app_relay", "proxy_number"]),
  expires_at: z.string(),
});

/** The byte-identical neutral reveal body (no-oracle, F-3) — same as the unlock one. */
export const revealNeutralSchema = z.object({ status: z.literal("unavailable") });

export const revealResultSchema = z.union([revealRoutedSchema, revealNeutralSchema]);
export type RevealResult = z.infer<typeof revealResultSchema>;

/* ── Masked resume reveal (LIVE — the payer-authed POST /payer/resume-disclosures;
 *    see maskedResumeWireSchema below for the exact wire union). ────────────────── */

/**
 * #3119 item 5 — where a disclosed résumé came from. `campus_own` is the student's
 * own upload on Campus for a Campus-only job; absent means the usual BadaBhai
 * masked PDF.
 */
export const resumeSourceSchema = z.enum(["campus_own"]);
export type ResumeSource = z.infer<typeof resumeSourceSchema>;

/**
 * The employer-facing resume (resume-disclosure addendum B-G / XB-E): masked
 * initials like "R***** K.", NO phone, no raw name. `resumeUrl` is a short-TTL
 * signed URL — never logged client-side.
 *
 * #3119 item 5 — a Campus-only application returns the student's OWN résumé
 * (`source: "campus_own"`) instead of a masked PDF. `contentType` then names the
 * uploaded file (a PDF or a Word type), so it is opened/downloaded, never rendered
 * as a masked PDF. The link lasts about 10 minutes and is never stored.
 */
export const maskedResumeSchema = z.object({
  ok: z.literal(true),
  disclosureId: z.string().uuid(),
  status: z.literal("disclosed"),
  /**
   * Masked initials only — e.g. "R***** K." NEVER a full name. OPTIONAL: the LIVE
   * disclosure response carries no initials field (the masking lives inside the PDF
   * artifact itself); the card renders a neutral label when absent.
   */
  displayInitials: z.string().optional(),
  /** Short-TTL signed URL to the résumé. No phone anywhere in the artifact. */
  resumeUrl: z.string().url(),
  expiresAt: z.string(),
  /** #3119 item 5 — present on a Campus-only application: the student's own file. */
  source: resumeSourceSchema.optional(),
  /** #3119 item 5 — the file type Campus named (e.g. `application/pdf`). */
  contentType: z.string().optional(),
});

export const maskedResumeNeutralSchema = z.object({ status: z.literal("unavailable") });

/**
 * #3119 item 5 — a Campus-only application whose student has no résumé link to
 * give (withdrew, consent lapsed, no file, or never applied). `retryable` is true
 * only when Campus could not be reached, so the screen can offer "Try again later".
 */
export const maskedResumeNotAvailableSchema = z.object({
  ok: z.literal(false),
  status: z.literal("resume_not_available"),
  source: z.literal("campus_own"),
  retryable: z.boolean(),
});

export const maskedResumeResultSchema = z.union([
  maskedResumeSchema,
  maskedResumeNeutralSchema,
  maskedResumeNotAvailableSchema,
]);
export type MaskedResumeResult = z.infer<typeof maskedResumeResultSchema>;

/**
 * LIVE wire of `POST /payer/resume-disclosures` (payer-authed; XB-A — the body carries
 * only worker_id + job_posting_id, never a payer_id). EXACTLY the backend
 * `DisclosureGrantedResponse` | the byte-identical neutral body (B-C no-oracle): every
 * deny cause (no consent / capped / unknown / no resume) is the SAME `unavailable`.
 * #3119 item 5 adds two keys to the success (a Campus-only application's
 * `source`/`content_type`) and a typed `resume_not_available` answer — not a deny.
 * PII-free: an opaque id + a short-TTL signed URL — no name, no phone, no deny reason.
 */
export const maskedResumeWireSchema = z.union([
  z.object({
    ok: z.literal(true),
    disclosure_id: z.string().uuid(),
    status: z.literal("disclosed"),
    // Rendered as an <a href> — fail CLOSED on a non-https scheme (javascript:/data:)
    // so the no-XSS property is structural, not backend trust. http://localhost is
    // allowed for local dev (a local Supabase signed URL).
    resume_url: z
      .string()
      .url()
      .refine((u) => u.startsWith("https://") || /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(u), {
        message: "resume_url must be https (or localhost in dev)",
      }),
    expires_at: z.string(),
    /** #3119 item 5 — `campus_own` on a Campus-only application; absent otherwise. */
    source: z.literal("campus_own").optional(),
    /** #3119 item 5 — the uploaded file type (PDF or Word). */
    content_type: z.string().optional(),
  }),
  z.object({ status: z.literal("unavailable") }),
  // #3119 item 5 — Campus could not give a link (HTTP 200).
  z.object({
    ok: z.literal(false),
    status: z.literal("resume_not_available"),
    source: z.literal("campus_own"),
    retryable: z.boolean(),
  }),
]);

/* ── Credit top-up (MOCK ledger) ────────────────────────────────────────────── */

/** A credit pack offered for purchase — sourced from config, never hardcoded here. */
export const creditPackSchema = z.object({
  code: z.string(),
  /** What buying the pack is charged (#2085) — shown on the tile and confirm, sent back as confirmed. */
  priceInr: z.number().int().positive(),
  /** The catalog list price, only when an active offer lowers `priceInr` below it. */
  listPriceInr: z.number().int().positive().optional(),
  /**
   * When that offer ends (#2102) — the `ChargedPrice.offerEndsAt` the pack is built from
   * (`offeredCreditPacks` spreads it in), so the tile can state the deadline beside the struck
   * figure. Only ever present beside `listPriceInr`, and only for a NAMED offer. (The API applies
   * no offer to a credit pack today — charge-price.ts — so this carries the shape, not a rule.)
   */
  offerEndsAt: z.string().min(1).optional(),
  credits: z.number().int().positive(),
  /**
   * Play launch PL-K20 (P-04): the API's GST line for the pack, e.g. `₹999 plus GST (₹1,179)` —
   * the total is what Razorpay charges. Absent when the catalogue did not send one.
   */
  priceDisplay: z.string().min(1).optional(),
  /**
   * #3223 — the rate the seller charges (`price.gstRateBps`): 0 while BadaBhai is not
   * GST-registered. Absent on an older catalogue. `0` suppresses every GST word on the tile.
   */
  gstRateBps: z.number().int().nonnegative().optional(),
  /** How long the pack's credits last, in days (null: the catalogue sets none). */
  validityDays: z.number().int().positive().nullable().optional(),
});
export type CreditPack = z.infer<typeof creditPackSchema>;

export const topUpResultSchema = z.object({
  payerId: z.string().uuid(),
  balance: z.number().int().nonnegative(),
  creditsAdded: z.number().int().positive(),
  packCode: z.string(),
  /** Always false in Phase 1 — MOCK ledger only (XT5 / E-R2). */
  realCall: z.literal(false),
});
export type TopUpResult = z.infer<typeof topUpResultSchema>;

/**
 * One top-up record for the caller's OWN credit history (ADR-0019 Phase 1). NOW LIVE:
 * derived from the authoritative `GET /payer/credits/ledger` rows (positive pack
 * movements), the source of the 12-month expiry schedule. PII-FREE by construction:
 * ids + amounts + a config pack code only — NEVER a worker name/phone. `priceInr` is
 * resolved from the @badabhai/pricing catalog (never a client/hardcoded amount, XT5).
 */
export const creditTopUpSchema = z.object({
  topUpId: z.string().uuid(),
  packCode: z.string(),
  credits: z.number().int().positive(),
  /**
   * What this purchase ACTUALLY cost — the ₹ STAMPED on the ledger row at purchase time
   * (D-6). ABSENT for legacy rows written before the stamp existed; the page then renders
   * a dash. It is NEVER back-filled from the CURRENT catalog: doing so let an ops price
   * edit retroactively rewrite what past purchases appear to have cost.
   */
  priceInr: z.number().int().nonnegative().optional(),
  createdAt: z.string(),
});
export type CreditTopUp = z.infer<typeof creditTopUpSchema>;

/**
 * LIVE wire of `GET /payer/credits/ledger` (payer-authed; XB-A — the ledger is the
 * SESSION payer's own movements, `limit` bounded server-side at 1..50). EXACTLY the
 * backend `{ payer_id, ledger: CreditLedgerItem[] }` projection: amounts + opaque ids
 * + a closed reason set only — PII-free by table design. `reason` is passed through as
 * a string (a closed backend enum; the page renders known labels + a fallback).
 */
export const creditLedgerEntryWireSchema = z.object({
  id: z.string().uuid(),
  delta: z.number().int(),
  reason: z.string(),
  unlock_id: z.string().uuid().nullable(),
  pack_code: z.string().nullable(),
  payment_ref: z.string().nullable(),
  /**
   * The ₹ amount STAMPED at purchase time (D-6). Null for movements with no amount
   * (debits/ops grants) AND for rows written before the column existed. `.nullish()` +
   * default null: an API that predates the column omits the key entirely, and this read
   * must not hard-fail against it (forward/backward compatible, invariant #8).
   */
  price_inr: z.number().int().nonnegative().nullish().default(null),
  created_at: z.string(),
});
export const creditLedgerWireSchema = z.object({
  payer_id: z.string().uuid(),
  ledger: z.array(creditLedgerEntryWireSchema),
});

/**
 * LIVE wire of `POST /payer/job-postings/:id/quota-topup` (B2 #180): the topped-up plan
 * + the engine quote. Parsed loosely — the seam only needs the call to succeed (the page
 * re-reads the posting row); plan/quote internals stay server-side concepts. PII-free.
 */
export const quotaTopUpWireSchema = z.object({
  plan: z.record(z.string(), z.unknown()),
  quote: z.record(z.string(), z.unknown()),
});

/* ── Capacity view (LIVE — GET /payer/capacity under PayerAuthGuard). PII-free
 *    counts only. ─────────────────────────────────────────────────────────────── */

/** One posting's applicant-quota usage row (quota purchased vs profiles disclosed). */
export const postingCapacityRowSchema = z.object({
  postingId: z.string().uuid(),
  roleTitle: z.string(),
  status: z.enum(["draft", "open", "closed", "paused", "suspended"]),
  vacancyBand: z.string(),
  /** Applicant profiles disclosed so far (config-bounded by quota). */
  applicantsUsed: z.number().int().nonnegative(),
  /** The posting's current applicant quota (config-derived; raised by top-up). */
  applicantQuota: z.number().int().nonnegative(),
});
export type PostingCapacityRow = z.infer<typeof postingCapacityRowSchema>;

/**
 * The payer's CAPACITY usage — concurrent active-vacancy allowance (ADR-0016) plus
 * per-posting applicant-quota usage. All counts; NO raw PII. `activeVacancyAllowance`
 * is config-derived (catalog capacity tier), never a hardcoded headcount.
 */
export const capacitySchema = z.object({
  payerId: z.string().uuid(),
  /** Postings currently in an active (non-closed/paused) state. */
  activeVacancies: z.number().int().nonnegative(),
  /** Config-derived concurrent active-vacancy allowance (baseline capacity tier). */
  activeVacancyAllowance: z.number().int().nonnegative(),
  /** Total applicant quota purchased across all postings (sum of per-posting quota). */
  applicantQuotaTotal: z.number().int().nonnegative(),
  /** Total applicant profiles disclosed across all postings. */
  applicantQuotaUsed: z.number().int().nonnegative(),
  postings: z.array(postingCapacityRowSchema),
});
export type Capacity = z.infer<typeof capacitySchema>;

/* ── REAL backend wire shapes (LIVE payer-authed endpoints) ─────────────────────
 *
 * These mirror the EXACT JSON the NestJS payer-authed controllers return (read off
 * their DTOs). The backend uses snake_case for the unlock/credits/reach group and
 * camelCase for GET /payer/me. The data seam (`payer-api.ts`) parses with THESE,
 * then maps onto the UI contracts above so pages stay decoupled from the wire.
 * NONE of these carry raw worker/payer PII (invariant #2 / B-R2).
 */

/**
 * ORG-member role on the wire — mirrors the backend `OrgRole` enum (`payer_members.org_role`,
 * ADR-0027) EXACTLY. Shared by `GET /payer/me` `orgRole` and the org-member directory
 * (`org-members.ts`), so the two readings of one enum can never drift.
 */
export const orgRoleWireSchema = z.enum(["owner", "recruiter"]) satisfies z.ZodType<OrgRole>;

/**
 * GET /payer/me — the payer's OWN account (their own org label + email + masked phone;
 * their own data, never eventized). Mirrors the backend `PayerMeSchema` (PROF-1). `email`
 * and `phoneLast4` are `.optional()` here so the consumer stays backward-compatible during
 * rollout (an older response without them still parses); the live backend always sends them.
 *
 * `email` is `.nullable()` for the phone-only account (#2497/#2499): the backend sends
 * `null` when the payer has NO email (null ⇔ phone-only, never an email account). An email
 * account still parses exactly as before.
 *
 * `orgId` / `orgRole` (#2079) are the caller's CURRENT org membership, read from the DB on every
 * call. `.optional()` so an API from before #2079 still parses (→ least privilege). `.catch(null)`
 * so a value outside the mirrored enum (or a malformed id) degrades to `null` = least privilege
 * INSTEAD of failing the whole read — this read IS the session (`currentSession()`), and an
 * unrecognised role must cost Owner rights, never sign the payer out.
 */
export const payerMeWireSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(["employer", "agent"]),
  // #2564 — `archived` mirrors the server's payer status list (an archived company is refused
  // at sign-in and by the guard, so it should never be served; the wire still parses it).
  status: z.enum(["pending", "active", "suspended", "archived"]),
  orgName: z.string(),
  email: z.string().email().nullable().optional(),
  phoneLast4: z.string().length(4).nullable().optional(),
  orgId: z.string().uuid().nullable().optional().catch(null),
  orgRole: orgRoleWireSchema.nullable().optional().catch(null),
  /**
   * #3103 — has the caller's COMPANY (tenant) completed registration? `false` holds the payer at
   * the compulsory onboarding step (the backend's `PayerCompanyProfileGuard` also 403s every
   * gated route with `code: "COMPANY_PROFILE_INCOMPLETE"`).
   *
   * OPTIONAL deliberately: the frontend ships BEFORE the gate is armed, so an older API that does
   * not send the field reads as `undefined` — "unknown", never a forced redirect. Only an explicit
   * `false` gates. ADDITIVE: older clients ignore it.
   */
  registration_complete: z.boolean().optional(),
  /**
   * #3110 — does this login have a USABLE password (set and not revoked)? A temporary password
   * counts as not usable, exactly like the API (it must be replaced before it can sign in).
   *
   * OPTIONAL for the same rollout reason as `registration_complete`: an older API that does not
   * send the field reads as `undefined` ("unknown"), and only an explicit `false` holds the payer
   * at the set-password step. ADDITIVE: older clients ignore it.
   */
  has_password: z.boolean().optional(),
  /**
   * ADR-0053 O-10 (#2189 / #2194) — the organisation name a posting this payer publishes
   * carries: their TENANT's. Equals `orgName` for a solo payer and for everyone while tenancy
   * is off; for a team member with tenancy on it is the founder's company name. `null` means
   * tenancy refuses this payer (they can publish nothing).
   *
   * OPTIONAL and WITHOUT `.catch()`, deliberately: `undefined` (an older API that does not send
   * the field) and `null` (tenancy denied) are different facts, and collapsing them would make
   * the posting form unable to tell "no such field" from "no org to post under".
   */
  postingOrgName: z.string().nullable().optional(),
  /**
   * #3121 — the company-details reminder. Optional so an older API reads as "no reminder"; an
   * explicit `gstin_missing` is kept for older clients that predate the list.
   */
  gstin_missing: z.boolean().optional(),
  profile_missing_fields: z
    .array(
      z.enum([
        "gst_number",
        "phone",
        "contact_person",
        "hq_city",
        "hq_state",
        "industry",
        "company_size",
        "agency_type",
        "terms_accepted",
      ]),
    )
    .optional(),
  moved_from_campus: z.boolean().optional(),
});
export type PayerMeWire = z.infer<typeof payerMeWireSchema>;

/* ── Self-serve company profile (POST/GET /payer/company-profile) ──────────────
 *
 * Job-portal parity (#3098): the payer completes their OWN company record after signup.
 * The API accepts one role's shape at a time; `kind` comes from the stored account role.
 * PII (GSTIN, phone, email, address, contact person) is WRITE-ONLY — the response carries
 * presence flags (`has_gstin`, `has_company_contact`) and never the values back.
 */

/** Company-size bands — mirrors `ADMIN_COMPANY_SIZE_BANDS` on the API. */
export const COMPANY_SIZE_BANDS = [
  "1-10",
  "11-50",
  "51-200",
  "201-500",
  "501-1000",
  "1000+",
] as const;
export type CompanySizeBand = (typeof COMPANY_SIZE_BANDS)[number];

/** Agency kinds — mirrors `ADMIN_AGENCY_TYPES` on the API. */
export const AGENCY_TYPES = [
  "placement_agency",
  "contractor",
  "training_partner",
  "consultant",
] as const;
export type AgencyType = (typeof AGENCY_TYPES)[number];

/**
 * GSTIN: 2-digit state code, PAN, entity digit, `Z`, check character (normalised first). The
 * shared pattern (`@badabhai/pricing`), the same one the API's company record checks.
 */
export const GSTIN_RE = GSTIN_PATTERN;

/** The one GSTIN format message (the browser and this contract say the same thing). */
export const GSTIN_FORMAT_MESSAGE = "Enter a valid 15-character GSTIN, e.g. 22AAAAA0000A1Z5.";

/**
 * #3178 — GSTIN is OPTIONAL (owner, 9 Dec 2026): a company with no GST registration registers
 * without one. A given GSTIN is normalised the API's way (upper case, every space removed) and
 * format-checked; a blank one means "none given", never an invalid one.
 */
const gstinValueSchema = z
  .string()
  .transform(normalizeGstinInput)
  .pipe(z.string().regex(GSTIN_RE, GSTIN_FORMAT_MESSAGE));
const blankTo =
  <T>(none: T) =>
  (value: unknown): unknown =>
    typeof value === "string" && value.trim() === "" ? none : value;

/**
 * The company's OWN contact details (#3109). `GET /payer/company-profile` returns them so the
 * Account screen can show what is on file; the company phone is masked to its last four digits
 * exactly like `GET /payer/me`. `has_gstin` / `has_company_contact` stay for older clients.
 */
export const companyProfileContactWireSchema = z.object({
  gst_number: z.string().nullish(),
  company_phone_last4: z.string().nullish(),
  company_email: z.string().nullish(),
  contact_person: z.string().nullish(),
  address: z.string().nullish(),
});
export type CompanyProfileContact = z.infer<typeof companyProfileContactWireSchema>;

/**
 * `GET` / `POST` / `PATCH` /payer/company-profile — the caller's OWN company. Non-PII fields in
 * full; PII comes back only to the owner (`contact`, phone masked). `verification_status` is
 * read-only (admin-owned).
 */
export const companyProfileWireSchema = z.object({
  has_profile: z.boolean(),
  kind: z.enum(["employer", "agent"]),
  verification_status: z.enum(["pending", "verified", "rejected", "suspended"]),
  website: z.string().nullish(),
  hq_city: z.string().nullish(),
  hq_state: z.string().nullish(),
  industry: z.string().nullish(),
  company_size: z.string().nullish(),
  hiring_locations: z.array(z.string()).default([]),
  agency_type: z.string().nullish(),
  operating_cities: z.array(z.string()).default([]),
  recruiter_count: z.number().int().nullish(),
  has_gstin: z.boolean(),
  has_company_contact: z.boolean(),
  contact: companyProfileContactWireSchema.nullish(),
  profile_updated_at: z.string().nullish(),
});
export type CompanyProfile = z.infer<typeof companyProfileWireSchema>;
/** #3116 — the company logo's short-lived read link and the upload handshake. */
export const companyLogoSchema = z.object({
  logo_url: z.string().nullable(),
  expires_in: z.number().nullable(),
  content_type: z.string().nullable(),
  updated_at: z.string().nullable(),
});
export type CompanyLogo = z.infer<typeof companyLogoSchema>;

export const companyLogoUploadUrlSchema = z.object({
  upload_url: z.string(),
  storage_key: z.string(),
  expires_in: z.number(),
});
export type CompanyLogoUploadUrl = z.infer<typeof companyLogoUploadUrlSchema>;

/** The API refuses anything else; the browser checks first for a fast message. */
export const COMPANY_LOGO_CONTENT_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type CompanyLogoContentType = (typeof COMPANY_LOGO_CONTENT_TYPES)[number];
export const COMPANY_LOGO_MAX_BYTES = 1_048_576;


const companyCitySchema = z.string().trim().min(1).max(80);
const companyCityListSchema = z.array(companyCitySchema).max(50);
const companyWebsiteSchema = z
  .string()
  .trim()
  .url("Enter a valid website URL.")
  .max(200)
  .regex(/^https?:\/\//, "Website must start with http:// or https://.");
const companyEmailSchema = z.string().trim().toLowerCase().email().max(254);
const companyCommonShape = {
  /** Optional (#3178); when given, globally unique (409 on duplicate). Blank = left out. */
  gst_number: z.preprocess(blankTo(undefined), gstinValueSchema.optional()).optional(),
  address: z.string().trim().min(1).max(500).nullable().optional(),
  website: companyWebsiteSchema.nullable().optional(),
  /** The COMPANY's phone (distinct from the login phone on `payers`). */
  phone: e164PhoneSchema,
  /** The COMPANY's contact email (distinct from the login email). */
  email: companyEmailSchema.nullable().optional(),
  contact_person: z
    .string()
    .trim()
    .min(2, "Enter the contact person's name (2–100 characters).")
    .max(100, "Contact person is too long (max 100 characters)."),
  hq_city: z
    .string()
    .trim()
    .min(2, "Enter the head-office city (2–100 characters).")
    .max(100, "City is too long (max 100 characters)."),
  hq_state: z
    .string()
    .trim()
    .min(2, "Enter the head-office state (2–100 characters).")
    .max(100, "State is too long (max 100 characters)."),
  /** Gate, not stored: the event's existence proves acceptance. */
  terms_accepted: z.literal(true, {
    message: "Accept the terms of service and privacy policy to continue.",
  }),
} as const;

/** `employer` shape — a company's first profile and every later self-edit. */
export const employerCompanyProfileInputSchema = z
  .object({
    ...companyCommonShape,
    industry: z.string().trim().min(2).max(100),
    company_size: z.enum(COMPANY_SIZE_BANDS),
    hiring_locations: companyCityListSchema.optional(),
  })
  .strict();
export type EmployerCompanyProfileInput = z.infer<typeof employerCompanyProfileInputSchema>;

/** `agency` shape — an agency's first profile and every later self-edit. */
export const agencyCompanyProfileInputSchema = z
  .object({
    ...companyCommonShape,
    agency_type: z.enum(AGENCY_TYPES),
    operating_cities: companyCityListSchema.optional(),
    recruiter_count: z.number().int().min(0).max(100_000).nullable().optional(),
  })
  .strict();
export type AgencyCompanyProfileInput = z.infer<typeof agencyCompanyProfileInputSchema>;

export type CompanyProfileInput = EmployerCompanyProfileInput | AgencyCompanyProfileInput;

/**
 * `PATCH /payer/company-profile` (#3109) — the EDIT path. Every field is optional and only the
 * ones sent are written, so changing the HQ city never re-types the GSTIN, phone or contact.
 * `terms_accepted` is deliberately absent: acceptance is the registration gate, not an edit.
 * `gst_number: null` (or blank) removes the GSTIN on file (#3178: it is optional).
 */
export const companyProfilePatchInputSchema = z
  .object({
    gst_number: z.preprocess(blankTo(null), gstinValueSchema.nullable()).optional(),
    address: z.string().trim().min(1).max(500).nullable().optional(),
    website: companyWebsiteSchema.nullable().optional(),
    phone: e164PhoneSchema.optional(),
    email: companyEmailSchema.nullable().optional(),
    contact_person: z
      .string()
      .trim()
      .min(2, "Enter the contact person's name (2–100 characters).")
      .max(100, "Contact person is too long (max 100 characters).")
      .optional(),
    hq_city: z
      .string()
      .trim()
      .min(2, "Enter the head-office city (2–100 characters).")
      .max(100, "City is too long (max 100 characters).")
      .optional(),
    hq_state: z
      .string()
      .trim()
      .min(2, "Enter the head-office state (2–100 characters).")
      .max(100, "State is too long (max 100 characters).")
      .optional(),
    industry: z.string().trim().min(2).max(100).optional(),
    company_size: z.enum(COMPANY_SIZE_BANDS).optional(),
    hiring_locations: companyCityListSchema.optional(),
    agency_type: z.enum(AGENCY_TYPES).optional(),
    operating_cities: companyCityListSchema.optional(),
    recruiter_count: z.number().int().min(0).max(100_000).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "No fields to change" });
export type CompanyProfilePatchInput = z.infer<typeof companyProfilePatchInputSchema>;

/**
 * `GET /payer/me/phone-proof` (#2754 item 3) — whether the account's CURRENT phone is proven
 * (it signs this company in by SMS code). A 404 means company SMS sign-in is switched off.
 */
export const payerPhoneProofStatusWireSchema = z.object({ proven: z.boolean() });

/** `POST /payer/me/phone-proof` — a code is on its way to the account's CURRENT phone. */
export const payerPhoneProofCodeWireSchema = z.object({
  status: z.literal("code_sent"),
  resend_in_seconds: z.number(),
});

/** `POST /payer/me/phone-proof/verify` — the account's current phone is proven. */
export const payerPhoneProofVerifiedWireSchema = z.object({ status: z.literal("proven") });

/**
 * The agency's OWN account identity for the dashboard identity card (mapped from
 * GET /payer/me). Carries ONLY the agency's own non-PII fields — role, account
 * status, and the org's own display label. NEVER a worker name/phone (faceless).
 */
export const agencyAccountSchema = z.object({
  role: z.enum(["employer", "agent"]),
  status: z.enum(["pending", "active", "suspended", "archived"]),
  displayLabel: z.string(),
});
export type AgencyAccount = z.infer<typeof agencyAccountSchema>;

/** GET /payer/credits — `{ payer_id, balance, lots }` (#2749; `lots` optional on older builds). */
export const creditsWireSchema = z.object({
  payer_id: z.string().uuid(),
  balance: z.number().int().nonnegative(),
  lots: z.array(creditLotWireSchema).optional().default([]),
  // An unknown word reads as absent, so a new mode never blanks the page.
  checkout: z.string().optional().transform((v) => checkoutModeSchema.safeParse(v).data),
});

/**
 * GET /payer/unlocks — `{ unlocks: UnlockProjection[] }` (PII-free projection).
 *
 * STATUS (#2033): the payer route lists payer-visible rows only, and `status` is exactly the
 * backend's `PAYER_UNLOCK_STATUSES` (apps/api `payer-unlock-view.ts`). The server DERIVES
 * `expired` for a granted/revealed row whose `expires_at` has passed at its read; `revoked` is
 * in that contract though nothing emits it today.
 */
export const unlockProjectionWireSchema = z.object({
  unlock_id: z.string().uuid(),
  payer_id: z.string().uuid(),
  // NULLABLE post-ADR-0026 Phase 5: a worker hard-delete (DSAR) SET-NULLs the identity
  // join — a non-nullable uuid here made the WHOLE unlock history fail parse after any
  // deletion. Null rows are skipped in getUnlocks (the candidate no longer exists).
  worker_id: z.string().uuid().nullable(),
  /** An agency `jobs` id (the agency context); null for a company unlock. */
  job_id: z.string().uuid().nullable(),
  /**
   * #2033 — the company `job_postings` id the unlock was made from (an FK, SET NULL when the
   * posting is deleted). OPTIONAL as well as nullable: an API build that predates #2033 (and its
   * apply-before-deploy migration 0132) sends no such key — the history must still parse.
   */
  job_posting_id: z.string().uuid().nullable().optional(),
  status: z.enum(["granted", "revealed", "expired", "revoked"]),
  reveal_count: z.number().int().nonnegative(),
  granted_at: z.string().nullable(),
  expires_at: z.string().nullable(),
  /** #2747 — null = open for good; absent = an older server. */
  open_until: z.string().nullable().optional(),
  created_at: z.string(),
});
export const unlocksListWireSchema = z.object({
  unlocks: z.array(unlockProjectionWireSchema),
});

/** POST /payer/unlocks — the ONE distinguishable success, snake_case. */
export const unlockGrantedWireSchema = z.object({
  ok: z.literal(true),
  unlock_id: z.string().uuid(),
  status: z.literal("granted"),
  expires_at: z.string(),
  /** #2750, additive: absent for a company outside the credit rules. */
  credits_charged: z.number().int().nonnegative().optional(),
  /** #2747 — null = open for good; absent = an older server. */
  open_until: z.string().nullable().optional(),
});
/** #2750 item 7 — POST/GET /payer/unlocks/:unlockId/couldnt-reach. */
export const reachCaseWireSchema = z.object({
  case_id: z.string().uuid(),
  unlock_id: z.string().uuid(),
  status: z.enum(["open", "reached_interested", "reached_declined", "not_reached"]),
  reported_at: z.string(),
  deadline_at: z.string(),
  resolved_at: z.string().nullable(),
  credits_returned: z.number().int().nonnegative(),
});
export type ReachCaseWire = z.infer<typeof reachCaseWireSchema>;

/* ── #2984 §4 — the company follow-up ("Did you hire this person?") ───────────── */

/** The three answers a company may give itself. */
export const unlockCompanyOutcomes = ["hired", "not_hired", "still_talking"] as const;
export const unlockCompanyOutcomeSchema = z.enum(unlockCompanyOutcomes);
export type UnlockCompanyOutcome = z.infer<typeof unlockCompanyOutcomeSchema>;

/** Every stored outcome, including the desk's `not_reached` (a company never sends it). */
export const unlockOutcomeSchema = z.enum([...unlockCompanyOutcomes, "not_reached"] as const);
export type UnlockOutcome = z.infer<typeof unlockOutcomeSchema>;

/** One contact due for an answer — ids, one timestamp and a closed outcome only. */
export const dueUnlockItemWireSchema = z.object({
  unlock_id: z.string().uuid(),
  worker_id: z.string().uuid(),
  granted_at: z.string(),
  outcome: unlockCompanyOutcomeSchema.nullable(),
});
export type DueUnlockItemWire = z.infer<typeof dueUnlockItemWireSchema>;

/** GET /payer/unlock-outcomes/due — the tenant's due contacts, oldest first. */
export const dueUnlocksPageWireSchema = z.object({
  items: z.array(dueUnlockItemWireSchema),
  nextCursor: z.string().nullable(),
});
export type DueUnlocksPageWire = z.infer<typeof dueUnlocksPageWireSchema>;

/** POST /payer/unlocks/:unlockId/outcome — the stored answer, before and after. */
export const recordedUnlockOutcomeWireSchema = z.object({
  unlock_id: z.string().uuid(),
  worker_id: z.string().uuid(),
  outcome: unlockCompanyOutcomeSchema,
  previous_outcome: unlockOutcomeSchema.nullable(),
  answered_at: z.string(),
  changed: z.boolean(),
});
export type RecordedUnlockOutcomeWire = z.infer<typeof recordedUnlockOutcomeWireSchema>;

/** A due contact as the portal consumes it (faceless: no name/phone ever crosses the seam). */
export interface DueUnlockOutcome {
  unlockId: string;
  workerId: string;
  grantedAt: string;
  outcome: UnlockCompanyOutcome | null;
}

/**
 * The due-list read is one of THREE states the dashboard needs to tell apart:
 *  - `off`   — the API answered 404 (the follow-up switch is off, or this surface is not ours):
 *              hide the control entirely.
 *  - `retry` — a 429/5xx/parse failure: show a neutral retry.
 *  - `ok`    — the page (possibly empty).
 */
export type DueUnlockOutcomesResult =
  | { status: "ok"; items: DueUnlockOutcome[]; nextCursor: string | null }
  | { status: "off" }
  | { status: "retry" };

/** A recorded answer, mapped from the wire (the worker id stays server-side). */
export interface RecordedUnlockOutcome {
  unlockId: string;
  workerId: string;
  outcome: UnlockCompanyOutcome;
  previousOutcome: UnlockOutcome | null;
  answeredAt: string;
  changed: boolean;
}

export const neutralWireSchema = z.object({ status: z.literal("unavailable") });
export const unlockInsufficientWireSchema = z.object({
  status: z.literal("insufficient_credits"),
  credits_needed: z.number().int().nonnegative(),
  credits_available: z.number().int().nonnegative(),
});
export const unlockWorkerWeekWireSchema = z.object({
  status: z.literal("worker_unavailable_this_week"),
});
export const unlockDailyLimitWireSchema = z.object({
  status: z.literal("daily_limit_reached"),
  daily_limit: z.number().int().positive(),
});
export const unlockResultWireSchema = z.union([
  unlockGrantedWireSchema,
  unlockInsufficientWireSchema,
  unlockWorkerWeekWireSchema,
  unlockDailyLimitWireSchema,
  neutralWireSchema,
]);

/** POST /payer/unlocks/quotes — snake_case (#2750). */
export const unlockQuoteWireSchema = z.object({
  worker_id: z.string().uuid(),
  credits: z.number().int().nonnegative(),
  /** Present only when true: the RVM placement team waived this open. */
  waived: z.literal(true).optional(),
});
export const unlockQuotesWireSchema = z.object({
  quotes: z.array(unlockQuoteWireSchema),
  credits_available: z.number().int().nonnegative(),
});
export type UnlockQuotesWire = z.infer<typeof unlockQuotesWireSchema>;

/**
 * #2747 — `GET /payer/unlocks/:unlockId/contact`, what a credit opens. The route answers `404`
 * while the rule is off for the company (the caller keeps today's opened screen); on it, the one
 * distinguishable success or the same neutral body as every other deny. `Cache-Control: no-store`
 * — this is read when the contact screen opens and never cached, stored or logged.
 */
export const unlockContactWireSchema = z.union([
  z.object({
    ok: z.literal(true),
    full_name: z.string().nullable(),
    phone: z.string(),
    opened_at: z.string().nullable(),
  }),
  neutralWireSchema,
]);

/**
 * POST /payer/credits — buy a credit pack (LIVE, @HttpCode(201)). The request body
 * carries ONLY the pack CODE (XB-A: no payer_id, no price, no credits — the server
 * resolves price + credits from config). The response mirrors
 * {@link import("../../api/src/unlocks/unlocks.service").UnlockService.purchaseCredits}:
 * `{ payer_id, balance, credits, pack_code }`. Money is MOCK (real_call:false; there is
 * NO Razorpay) — an unknown pack is a real 404 (catalog item, not a tenant oracle).
 */
export const buyPackResultWireSchema = z.object({
  payer_id: z.string().uuid(),
  balance: z.number().int().nonnegative(),
  credits: z.number().int().positive(),
  pack_code: z.string(),
});

/**
 * POST /payer/credits/order — create a REAL Razorpay order (LIVE only when
 * `PAYMENTS_ENABLE_REAL` is on; a neutral 404 otherwise).
 *
 * The request body carries ONLY the pack CODE — no payer_id, no amount, no currency. The
 * ₹ comes back from the server, resolved from the same pricing catalog the page rendered.
 *
 * `key_id` is the `rzp_*` KEY ID, which is PUBLIC by design (checkout.js needs it in the
 * browser). The key SECRET and the webhook secret exist only on the API server and appear
 * in no response, no bundle, and no NEXT_PUBLIC_* value.
 */
export const creditOrderWireSchema = z.object({
  order_id: z.string().min(1),
  key_id: z.string().min(1),
  /** Amount in PAISE — what Razorpay Checkout expects. */
  amount: z.number().int().positive(),
  /** The same amount in whole ₹ — what we display. */
  amount_inr: z.number().int().positive(),
  currency: z.string().min(1),
  pack_code: z.string().min(1),
  credits: z.number().int().positive(),
});
export type CreditOrder = z.infer<typeof creditOrderWireSchema>;

/**
 * `GET /payer/credits/orders/:orderId` — where one credit order stands (Play launch PL-K20, P-17).
 * Lenient on purpose: the page polls it while a payment settles, and only `paid`, `held`, `failed`
 * and `refunded` end the wait; any other word means "not settled yet".
 */
export const creditOrderStatusWireSchema = z.object({
  order_id: z.string().min(1),
  status: z.string().min(1),
  credits: z.number().int().nonnegative().optional(),
  balance: z.number().int().nonnegative().optional(),
});
export type CreditOrderStatusWire = z.infer<typeof creditOrderStatusWireSchema>;

/**
 * POST /payer/credits/verify — the browser-side confirmation fallback. Returns the payer's
 * post-purchase balance. `credits` is 0 when the webhook already granted (the purchase
 * still SUCCEEDED — the balance is authoritative), so the UI must key its success copy on
 * the balance, never on `credits > 0`.
 */
export const verifyPaymentWireSchema = z.object({
  payer_id: z.string().uuid(),
  balance: z.number().int().nonnegative(),
  credits: z.number().int().nonnegative(),
  pack_code: z.string(),
  /** #2750 item 9, additive: expired credits returned with this pack (already in `balance`). */
  credits_returned: z.number().int().nonnegative().optional().default(0),
});
export type VerifiedPayment = z.infer<typeof verifyPaymentWireSchema>;

/**
 * GET /payer/capacity — the caller's OWN hiring-capacity allowance (LIVE, Bearer only).
 * Mirrors {@link import("../../api/src/posting-plans/posting-plans.service").CapacityView}:
 * `{ payer_id, max_active_vacancies, active_plan_count, source_tier, expires_at }`.
 * Counts/codes only; NO raw worker/payer PII. `active_plan_count` is the REAL, derived
 * live count of the SESSION payer's active plans from the enforcement engine (XB-A:
 * `@CurrentPayer()`, never a body/param id) — the authoritative at-capacity signal.
 * `source_tier`/`expires_at` are null until a capacity pack is bought.
 */
export const payerCapacityWireSchema = z.object({
  payer_id: z.string().uuid(),
  max_active_vacancies: z.number().int().nonnegative(),
  /** REAL active-plan count from the enforcement engine (vs the seeded-mock posting rows). */
  active_plan_count: z.number().int().nonnegative(),
  source_tier: z.string().nullable(),
  expires_at: z.string().nullable(),
});

/**
 * POST /payer/capacity — buy/upgrade the caller's OWN capacity (LIVE, Bearer only, XB-A).
 * Mirrors {@link import("../../api/src/posting-plans/posting-plans.service").BuyCapacityResult}:
 * `{ payer_id, quote, max_active_vacancies, source_tier, expires_at, resumed_plan_ids }`.
 *
 * The request body carries ONLY the tier CODE (XT5: the client NEVER sends a price/amount/
 * quota — the server prices it via the pricing engine; XB-A: NO payer_id — the session token
 * is the identity). `quote` is the server-priced receipt (parsed permissively as it is NOT
 * surfaced to the UI — only `resumed_plan_ids` / `max_active_vacancies` / `source_tier` /
 * `expires_at` are mapped onto a typed result). Counts/codes/timestamps + an opaque id list;
 * NO raw worker/payer PII by construction.
 */
export const buyCapacityWireSchema = z.object({
  payer_id: z.string().uuid(),
  /** Server-priced receipt. NOT surfaced to the UI (XT5) — parsed permissively, never echoed. */
  quote: z.unknown(),
  max_active_vacancies: z.number().int().nonnegative(),
  source_tier: z.string().nullable(),
  expires_at: z.string().nullable(),
  /** Opaque plan ids auto-resumed paused→active under the new allowance. */
  resumed_plan_ids: z.array(z.string()),
});

/**
 * `stage` on an applicant-feed row (owner ruling 2026-10-07, API #2137): the applicant's place on
 * the payer's SAVED New / Shortlist / Passed board for that posting, appended to every row of both
 * row shapes (and of the Candidates inbox) while `PAYER_APPLICANT_STAGES_ENABLED` is on, and absent
 * from every row while it is off. OPTIONAL so both are a parse; a CLOSED enum, so a value this
 * client does not know is a parse failure (an honest error state), never a stage guessed at.
 */
export const applicantStageWireSchema = z.enum(APPLICANT_STAGES);

/** #2747 — `GET /payer/reach/applicant-stages`: what this company's board may do now. */
export const applicantStageOptionsWireSchema = z.object({
  stages: z.array(applicantStageWireSchema),
  outcomeStages: z.boolean(),
  rvmSignal: z.boolean(),
});
export type ApplicantStageOptions = z.infer<typeof applicantStageOptionsWireSchema>;

/** One contact read (#2747): the success body, or the one neutral deny. */
export type UnlockContactWire = z.infer<typeof unlockContactWireSchema>;

/**
 * GET /payer/reach/jobs/:jobId/applicants — faceless ranked rows (no PII).
 *
 * The backend reach projection (ApplicantRowDto) now also returns coarse, PII-free
 * banded taxonomy chips (`experienceBand` / `tradeLabel` / `cityLabel`) derived from
 * the worker's signal columns — opaque labels/bands only, never a name/phone/employer/
 * exact location. They are nullable+optional here so an older backend (or a worker with
 * no signal) parses fine; the seam maps `null -> undefined` onto the optional
 * {@link facelessApplicantSchema} band fields. `skills` is intentionally not in this
 * projection yet (stays optional on the UI type).
 */
export const reachApplicantWireSchema = z.object({
  ...applicantFactsWireFields,
  workerId: z.string().uuid(),
  rank: z.number().int(),
  score: z.number(),
  hot: z.boolean(),
  pushEligible: z.boolean(),
  components: z.array(z.unknown()),
  experienceBand: z.string().nullable().optional(),
  tradeLabel: z.string().nullable().optional(),
  cityLabel: z.string().nullable().optional(),
  levelFit: levelFitSchema.optional(),
  stage: applicantStageWireSchema.optional(),
  /** #2753 item 7 — present only while `WORKER_ACTIVITY_ENABLED` is on. */
  notRecentlyActive: z.boolean().optional(),
});

/**
 * The SAME route under Matching V1 (ADR-0036 moment ⑥). A STRUCTURALLY DIFFERENT ROW:
 * there is no `score`, no `hot` and no `components`, because V1 has no weights and no
 * model output — the order is a fixed lexicographic rank key and the row carries the
 * frozen inputs that produced it.
 *
 * `match_tier` is the RAW tier (E18): 2 means "he holds a related skill, not the one
 * you posted", and the card must say so even when the 36-month floor promoted him into
 * tier-1 ordering. `effectiveTier` is what he was ORDERED by, so the list's order is
 * explainable from the row rather than only reproducible by re-running the rule.
 */
export const matchCandidateWireSchema = z.object({
  ...applicantFactsWireFields,
  workerId: z.string().uuid(),
  applicationId: z.string().uuid(),
  rank: z.number().int(),
  matchTier: z.number().int().nullable(),
  effectiveTier: z.number().int().nullable(),
  skillMonths: z.number().int().nullable(),
  industryMonths: z.number().int().nullable(),
  lastWorkedAt: z.string().nullable(),
  matchedSkillLabel: z.string().nullable(),
  engineVersion: z.string().nullable(),
  tradeLevels: z.array(tradeLevelBadgeWireSchema).optional(),
  levelFit: levelFitSchema.optional(),
  stage: applicantStageWireSchema.optional(),
  /** #2753 item 7 — present only while `WORKER_ACTIVITY_ENABLED` is on. */
  notRecentlyActive: z.boolean().optional(),
});

/**
 * The applicants read parses EITHER shape.
 *
 * `MATCH_V1_ENABLED` is a SERVER flag: the portal cannot know which implementation is
 * serving, and the flip is meant to be reversible at any moment. A single-shape schema
 * made the page throw a ZodError the instant the flag went on — measured, not assumed
 * (the V1 row is missing `score`/`hot`/`pushEligible`/`components`). A union means the
 * flip, and its rollback, are both invisible to this client.
 *
 * `z.union` (not `discriminatedUnion`): the two shapes have no shared literal tag, they
 * are told apart by which keys exist at all.
 */
export const reachApplicantListWireSchema = z.object({
  jobId: z.string().uuid(),
  applicants: z.array(z.union([reachApplicantWireSchema, matchCandidateWireSchema])),
});
export type MatchCandidateWire = z.infer<typeof matchCandidateWireSchema>;
export type ReachApplicantWire = z.infer<typeof reachApplicantWireSchema>;

/* ── Candidates inbox — GET /payer/reach/applicants ───────────────────────────── */

/** Which table a Candidates row's posting lives in — the two sources the per-posting route serves. */
export const inboxPostingKindSchema = z.enum(["agency_job", "company_posting"]);
export type InboxPostingKind = z.infer<typeof inboxPostingKindSchema>;

/**
 * The posting an inbox row belongs to — the backend `InboxPostingRefDto` exactly. `id` is the id
 * the per-posting route and the unlock's `job_id` context take; `title` is the payer's OWN title
 * for it (`jobs.title` / `job_postings.role_title`), never worker data.
 */
export function inboxPostingRefWireSchema<K extends InboxPostingKind>(kind: K) {
  return z.object({ id: z.string().uuid(), title: z.string(), kind: z.literal(kind) });
}

/**
 * ONE inbox row = EXACTLY the per-posting feed row for that applicant + `posting`
 * (`InboxApplicantRowDto`): the legacy weighted row on an agency job, the Matching V1 row on a
 * company posting — so the per-posting schemas are reused as-is. The kind and the row shape are
 * PAIRED: an `agency_job` row without a score, or a `company_posting` row without an application
 * id, matches neither member and fails the parse, as does a kind this client does not know.
 * `rank` (and `hot`) are the applicant's place on HIS posting's list, not in the inbox.
 */
export const inboxAgencyRowWireSchema = reachApplicantWireSchema.extend({
  posting: inboxPostingRefWireSchema("agency_job"),
});
export const inboxCompanyRowWireSchema = matchCandidateWireSchema.extend({
  posting: inboxPostingRefWireSchema("company_posting"),
});
export type InboxAgencyRowWire = z.infer<typeof inboxAgencyRowWireSchema>;
export type InboxCompanyRowWire = z.infer<typeof inboxCompanyRowWireSchema>;

/** `PayerApplicantInboxDto`: newest application first; `nextCursor` null on the last page. */
export const candidateInboxWireSchema = z.object({
  applicants: z.array(z.union([inboxAgencyRowWireSchema, inboxCompanyRowWireSchema])),
  nextCursor: z.string().nullable(),
  /**
   * Issue #2636 — how many applicants the inbox holds under the same filters. Optional on the
   * wire so a deploy-skewed old server (no total) still parses; the pager keeps its "Showing
   * A–B" fallback until it arrives.
   */
  total: z.number().int().nonnegative().optional(),
});

/**
 * The inbox query the seam sends — the backend `PayerApplicantInboxStagedQuerySchema` minus what
 * the server owns: NO payer id (the session is the payer, XB-A). The cursor is the previous page's
 * `nextCursor`, passed back untouched (≤256 chars).
 *
 * `stage` narrows the page to one stage of the saved board — ONLY while the server saves stages:
 * with `PAYER_APPLICANT_STAGES_ENABLED` off the API refuses `?stage=` with a 400 (never a filter
 * that silently does nothing), so a caller sends it only for a stage the payer chose, and reads a
 * 400 as "stages are not saved here" (the Candidates page re-reads without it). A cursor is a
 * position, not a filter: a new stage starts again from the first page.
 */
export const candidateInboxQuerySchema = z
  .object({
    postingId: z.string().uuid().optional(),
    cursor: z.string().min(1).max(256).optional(),
    limit: z.number().int().min(1).max(50).optional(),
    stage: applicantStageWireSchema.optional(),
  })
  .strict();
export type CandidateInboxQuery = z.infer<typeof candidateInboxQuerySchema>;

/** The posting a mapped row names: the wire ref, unchanged. */
export const inboxPostingRefSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  kind: inboxPostingKindSchema,
});
export type InboxPostingRef = z.infer<typeof inboxPostingRefSchema>;

/** A Candidates row as the UI takes it: the same faceless applicant the feed renders + its posting. */
export const candidateInboxRowSchema = facelessApplicantSchema.extend({
  posting: inboxPostingRefSchema,
});
export type CandidateInboxRow = z.infer<typeof candidateInboxRowSchema>;

export const candidateInboxSchema = z.object({
  applicants: z.array(candidateInboxRowSchema),
  nextCursor: z.string().nullable(),
  /** Issue #2636 — absent until the API ships `total`; the pager falls back to "Showing A–B". */
  total: z.number().int().nonnegative().optional(),
});
export type CandidateInbox = z.infer<typeof candidateInboxSchema>;

/* ── All candidates — POST /payer/candidates/search · GET /payer/candidates/filters ──────────
 *
 * The payer's ALL-CANDIDATES search (ADR-0040, phase E2; owner rulings 2026-11-03): every worker
 * in the eligible pool — the API decides membership — ranked, MASKED, with the counts beside the
 * list. Pinned for all three parsers by packages/types/fixtures/candidate-search-contract.json
 * (candidate-search.contract.test.ts parses it with THESE schemas). Request bodies are snake_case,
 * responses camelCase, like the routes beside them.
 */

/** A closed-vocabulary id with its display label (a role, an industry, an experience bucket). */
export const labelledIdWireSchema = z.object({ id: z.string().min(1), label: z.string() });
export type LabelledId = z.infer<typeof labelledIdWireSchema>;

/**
 * One MASKED candidate — the backend `CandidateSearchRowDto` exactly. Closed vocabularies, bucketed
 * months and counts only: NO name, phone, photo, employer, salary, address or free text — identity
 * stays behind `POST /payer/unlocks`. `workerId` is the SAME id that route takes.
 *  - `matchesFilters`: every supplied filter matched (always true unfiltered);
 *  - `matchTier`: only with a role filter — 1 holds a picked role, 2 holds one related to it, null
 *    neither (or no role filter);
 *  - `skillMonths`: months on `role`, bucketed to 6 (never exact);
 *  - `industryMonths` / `city`: null = not recorded (never a guess);
 *  - `tradeLevels`: the rungs he stated (display only) — the applicant card's own badge source;
 *  - `isSample`: a synthetic seed row, not a person (R74) — badged, never offered an unlock.
 *    Always sent; the API also refuses its unlock with the neutral body.
 */
export const candidateSearchRowWireSchema = z.object({
  ...applicantFactsWireFields,
  workerId: z.string().uuid(),
  matchesFilters: z.boolean(),
  matchTier: z.union([z.literal(1), z.literal(2)]).nullable(),
  role: labelledIdWireSchema,
  otherRoles: z.array(labelledIdWireSchema),
  skillMonths: z.number().int().nonnegative(),
  industry: labelledIdWireSchema,
  industryMonths: z.number().int().nonnegative().nullable(),
  city: z.string().nullable(),
  tradeLevels: z.array(tradeLevelBadgeWireSchema),
  isSample: z.boolean(),
  /** #2753 item 7 — present only while `WORKER_ACTIVITY_ENABLED` is on. */
  notRecentlyActive: z.boolean().optional(),
});
export type CandidateSearchRow = z.infer<typeof candidateSearchRowWireSchema>;

/**
 * `CandidateSearchResponseDto`: the page AND its counts, from ONE response (ADR-0040 Decision 3 —
 * the screen says why it shows what it shows). THREE numbers, never folded: `total` is the eligible
 * pool, `matched` those whose RECORDED values match every filter, `unrecorded` those kept only
 * because a filtered field is unrecorded. `filtered` is true when any filter was sent; `strict`
 * echoes the request. `nextCursor` is opaque — passed back verbatim, null on the last page.
 */
export const candidateSearchWireSchema = z.object({
  total: z.number().int().nonnegative(),
  matched: z.number().int().nonnegative(),
  unrecorded: z.number().int().nonnegative(),
  filtered: z.boolean(),
  strict: z.boolean(),
  candidates: z.array(candidateSearchRowWireSchema),
  nextCursor: z.string().nullable(),
});
export type CandidateSearchPage = z.infer<typeof candidateSearchWireSchema>;

/**
 * `CandidateFiltersDto` — the options the filter controls offer, served so no client keeps a copy
 * (experience is offered as BUCKETS: the months behind them are bucketed to 6). `cities` are the
 * ones the pool actually records. `maxRoles` is the API's cap on one search's roles; this portal
 * sends at most one (a single Role select).
 */
export const candidateFiltersWireSchema = z.object({
  roles: z.array(labelledIdWireSchema.extend({ industryId: z.string() })),
  industries: z.array(labelledIdWireSchema),
  experienceBuckets: z.array(labelledIdWireSchema),
  cities: z.array(z.string()),
  maxRoles: z.number().int().positive(),
});
export type CandidateFilters = z.infer<typeof candidateFiltersWireSchema>;

/**
 * The search body the seam sends — the backend `CandidateSearchSchema` minus what the server owns:
 * NO payer id (the session is the payer, XB-A; `.strict()` refuses one here as the API does). Every
 * key is optional and OMITTED when unset (the API's own defaults: no filter, not strict, 20 a
 * page). A SHAPE guard only — the page sends nothing but values the filters read offered
 * (lib/candidate-search.ts); membership is the server's. The cursor is the previous page's
 * `nextCursor`, untouched (≤256 chars, the server's bound).
 */
const closedVocabIdSchema = z.string().regex(/^[a-z0-9_]{1,64}$/);
/** The API's own cap on one search's roles (`CANDIDATE_SEARCH_MAX_ROLES`). */
const CANDIDATE_SEARCH_MAX_ROLES = 5;
export const candidateSearchBodySchema = z
  .object({
    skill_ids: z.array(matchSkillIdSchema).max(CANDIDATE_SEARCH_MAX_ROLES).optional(),
    experience: closedVocabIdSchema.optional(),
    industry_id: closedVocabIdSchema.optional(),
    industry_experience: closedVocabIdSchema.optional(),
    city: z.string().trim().min(1).max(80).optional(),
    strict: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).optional(),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();
export type CandidateSearchBody = z.infer<typeof candidateSearchBodySchema>;

/* ── Saved applicant stage — PUT /payer/reach/jobs/:jobId/applicants/:workerId/stage ───────── */

/**
 * The stage route's `200` (API #2137): the same body for a change and for a no-op, so a retry
 * reads exactly like the first success — `changed: false` means he already held `stage` (nothing
 * written, no event). Ids and closed enums only: nothing here is worker data.
 */
export const applicantStageChangeWireSchema = z.object({
  postingId: z.string().uuid(),
  postingKind: inboxPostingKindSchema,
  workerId: z.string().uuid(),
  stage: applicantStageWireSchema,
  previousStage: applicantStageWireSchema,
  changed: z.boolean(),
});
export type ApplicantStageChange = z.infer<typeof applicantStageChangeWireSchema>;

/**
 * GET/POST/PATCH /payer/job-postings(/:id) — the EMPLOYER self-serve posting row, exactly
 * the `JobPostingApi` the payer-authed {@link
 * import("../../api/src/payer-portal/payer-job-postings.controller").PayerJobPostingsController}
 * returns (snake_case keys matching `apps/api/src/job-postings/job-postings.repository.ts`;
 * `Date` columns serialize to ISO strings → `z.string()`). Status is
 * the FULL four-state backend lifecycle `draft|open|paused|closed` (`paused` landed with the
 * payer pause/resume routes, #178).
 *
 * PII NOTE (invariant #2 / B-R2): this WIRE shape carries the payer's OWN identity fields
 * (`payer_id`/`created_by` — the session payer's own id) plus the payer's OWN `org_label` +
 * free-text `description`. Those are the PAYER's own data (the org they registered + the blurb
 * they typed), NEVER worker PII — but they are NOT needed by any page, so the seam's wire→domain
 * mapper DROPS them: only the faceless {@link postingSummarySchema} fields reach the UI. No raw
 * worker PII exists on this row by construction (applicants are a separate faceless reach feed).
 */
/** #2938 — GET /payer/job-postings/posting-options (404 while the switch is off). */
export const postingOptionsWireSchema = z.object({
  free: z.object({
    choice: z.literal("free"),
    offered: z.literal(true),
    label: z.string(),
    welcome_credits: z.number().nullable(),
  }),
  free_plus_pack: z.object({
    choice: z.literal("free_plus_pack"),
    offered: z.boolean(),
    label: z.string().nullable(),
    pack: z
      .object({
        code: z.string(),
        price_inr: z.number(),
        total_paise: z.number(),
        credits: z.number(),
      })
      .nullable(),
    checkout_origin: z.literal("posting_flow"),
  }),
});
export type PostingOptions = z.infer<typeof postingOptionsWireSchema>;

/** The additive `posting_choice` block on a publish answer (#2938). */
export const postingChoiceWireSchema = z.object({
  choice: z.enum(["free", "free_plus_pack"]),
  surface: z.enum(["web", "app"]),
  recorded: z.boolean(),
  checkout: z
    .object({
      pack_code: z.string(),
      expected_price_inr: z.number(),
      origin: z.literal("posting_flow"),
      origin_job_posting_id: z.string(),
    })
    .nullable(),
});
export type PostingChoice = z.infer<typeof postingChoiceWireSchema>;

export const jobPostingWireSchema = z.object({
  id: z.string().uuid(),
  /** #2938 — present only on a publish that recorded a choice. */
  posting_choice: postingChoiceWireSchema.optional(),
  payer_id: z.string().uuid().nullable(),
  created_by: z.string().uuid(),
  org_label: z.string(),
  role_title: z.string(),
  location_label: z.string().nullable(),
  description: z.string().nullable(),
  vacancy_band: z.string(),
  // "suspended" (ADR-0037 Decision 1) landed on the backend status list; the wire must parse it.
  status: z.enum(["draft", "open", "closed", "paused", "suspended"]),
  skill_phrases: z.array(z.string()),
  skill_ids: z.array(z.string()),
  // THE WORKER-VISIBLE CARD FIELDS the backend `JobPostingApi` projection returns (migrations
  // 0054 + 0116 + 0131). Read here so the edit form + the detail preview can prefill EXACTLY what
  // the posting says — the whole lineage. Coarse + PII-free (a city/area bucket, integer ₹ bands,
  // year counts, closed enums, short chips, the display role_kind), the payer's OWN data, never
  // worker PII. All `nullable().optional()` because a pre-migration row (or a fixture) may omit
  // them; unset reads as null. `role_kind` is DISPLAY-only (never a match input, #1823).
  city: z.string().nullable().optional(),
  area: z.string().nullable().optional(),
  pay_min: z.number().nullable().optional(),
  pay_max: z.number().nullable().optional(),
  pay_type: z.string().nullable().optional(),
  min_experience_years: z.number().nullable().optional(),
  max_experience_years: z.number().nullable().optional(),
  shift: z.string().nullable().optional(),
  needed_by: z.string().nullable().optional(),
  requirements: z.array(z.string()).nullable().optional(),
  benefits: z.array(z.string()).nullable().optional(),
  role_kind: z.string().nullable().optional(),
  /** The stored trade's server label, when the projection carries it (#3020). */
  role_label: z.string().nullable().optional(),
  // Migration 0141 — the display-only rung + the poster's chip answers.
  trade_level: z.string().nullable().optional(),
  trade_answers: z.record(z.string(), z.array(z.string())).nullable().optional(),
  // The MATCHABLE half echoed back on the row, so the edit form can prefill the skill picker.
  // Never rendered on the card (role_kind is display; these are the match inputs).
  match_skill_ids: z.array(z.string()).nullable().optional(),
  unticked_related_ids: z.array(z.string()).nullable().optional(),
  // #2746 — the audience block. Absent while the switch is off for the company and the stored
  // audience is the default; present whenever the stored audience is not `badabhai_workers`.
  audience: jobAudienceSchema.optional(),
  rvm_branch_ids: z.array(z.number().int()).optional(),
  rvm_course_ids: z.array(z.string()).optional(),
  rvm_review: rvmReviewSchema.nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
  closed_at: z.string().nullable(),
});

export type JobPostingWire = z.infer<typeof jobPostingWireSchema>;
export const jobPostingListWireSchema = z.array(jobPostingWireSchema);

/* ── Campus-drive requests (#2746, #2813) — employer-only, payer-web only ─────── */

export const campusDriveStatusSchema = z.enum([
  "requested",
  "scheduled",
  "declined",
  "completed",
  "cancelled",
]);
export type CampusDriveStatus = z.infer<typeof campusDriveStatusSchema>;

/**
 * One request as its company reads it. `contact` carries the name plus only the phone's last
 * four digits (the API's house rule), never the number; `roles_note` and `decision_reason` are
 * the placement team's/company's own words and must be rendered as PLAIN TEXT only.
 */
export const campusDriveRequestWireSchema = z.object({
  id: z.string().uuid(),
  job_posting_id: z.string().uuid().nullable(),
  branch_ids: z.array(z.number().int()),
  preferred_from: z.string(),
  preferred_to: z.string(),
  openings: z.number().int(),
  roles_note: z.string().nullable(),
  contact: z
    .object({ name: z.string(), phone_last4: z.string() })
    .nullable(),
  status: campusDriveStatusSchema,
  scheduled_on: z.string().nullable(),
  campus_drive_ref: z.string().nullable(),
  decision_reason: z.string().nullable(),
  decided_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type CampusDriveRequest = z.infer<typeof campusDriveRequestWireSchema>;

export const campusDriveRequestPageWireSchema = z.object({
  drive_requests: z.array(campusDriveRequestWireSchema),
  next_cursor: z.string().nullable(),
});
export type CampusDriveRequestPage = z.infer<typeof campusDriveRequestPageWireSchema>;

/**
 * `POST /payer/campus-drive-requests` body. Strict on the wire: the server refuses unknown keys,
 * so this is a closed set. `branchIds: []` means any branch; dates are `YYYY-MM-DD`.
 */
export const campusDriveCreateInputSchema = z.object({
  jobPostingId: z.string().uuid().optional(),
  branchIds: z.array(z.number().int().positive()).max(50).default([]),
  preferredFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  preferredTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  openings: z.number().int().min(1).max(1000),
  rolesNote: z.string().max(1000).optional(),
  contactName: z.string().trim().min(1).max(120),
  contactPhone: z.string().regex(/^\+[1-9]\d{7,14}$/),
});
export type CampusDriveCreateInput = z.infer<typeof campusDriveCreateInputSchema>;

/** Map the form's camelCase input to the API's strict snake_case body. */
export function toCampusDriveCreateBody(
  input: CampusDriveCreateInput,
): Record<string, unknown> {
  return {
    ...(input.jobPostingId !== undefined ? { job_posting_id: input.jobPostingId } : {}),
    branch_ids: input.branchIds,
    preferred_from: input.preferredFrom,
    preferred_to: input.preferredTo,
    openings: input.openings,
    ...(input.rolesNote !== undefined && input.rolesNote.trim() !== ""
      ? { roles_note: input.rolesNote.trim() }
      : {}),
    contact_name: input.contactName,
    contact_phone: input.contactPhone,
  };
}

/* ── Agency Supply Portal — DEMAND on the faceless `jobs` entity (ADR-0022) ──────
 *
 * LIVE agency-role (payers.role='agent') wire shapes for the agency's OWN jobs +
 * invite funnel, mirroring `apps/api/src/agency/agency.dto.ts` + `AgencyService`. Every
 * shape is COARSE + non-PII: a trade enum, generic labels, integer ₹ bands, year counts,
 * a coarse timing enum, and counts. There is NEVER an employer name, an address, or any
 * worker identity by construction. `payer_id` is NEVER a field — tenancy is the SESSION
 * (XB-A), stamped server-side. Distinct from the @parked SUPPLY shells below (payouts/KYC).
 */

/**
 * One faceless agency job — the EXACT camelCase projection `AgencyService.toJobView`
 * returns (`Date` fields serialize to ISO strings over the wire → `z.string()`). Status
 * is `open|closed` ONLY (Phase-1 `JobStatus`; pause == close). NO `payer_id` — the owner
 * is never returned (XB-A). NO worker identity by construction.
 */
export const agencyJobWireSchema = z.object({
  id: z.string().uuid(),
  // Phase-1 pause became REVERSIBLE (#1202): a job now sits in `open|paused|closed`, and
  // `suspended` is the SYSTEM-owned state (ADR-0037). The four-state view mirrors `AgencyJobView`.
  status: z.enum(["open", "paused", "suspended", "closed"]),
  tradeKey: z.string(),
  title: z.string(),
  city: z.string(),
  area: z.string().nullable(),
  payMin: z.number().int().nullable(),
  payMax: z.number().int().nullable(),
  minExperienceYears: z.number().int().nullable(),
  maxExperienceYears: z.number().int().nullable(),
  neededBy: neededBySchema.nullable(),
  // THE WORKER-VISIBLE CARD CONTENT the owner view returns (#1647/#1648 + migration 0131). These
  // were write-only until the projection added them; the card + edit prefill read them now.
  // `roleKind` is the display role; the MATCH input is `matchSkillIds` below — ADR-0050 C4 made
  // the pick explicit, and `tradeKey` above is never read for matching any more.
  shift: shiftSchema.nullable().optional(),
  payType: payTypeSchema.nullable().optional(),
  description: z.string().nullable().optional(),
  requirements: z.array(z.string()).nullable().optional(),
  benefits: z.array(z.string()).nullable().optional(),
  roleKind: z.string().nullable().optional(),
  /**
   * ADR-0050 C4 — the job's EXPLICIT match pick (`jobs.match_skill_ids`), echoed back by
   * `AgencyService.toJobView` so the edit form can prefill the skill picker. Never rendered on
   * the worker card (`roleKind` is the display role; this is the MATCH input, and the only one:
   * `trade_key` is never read for matching, ADR-0050 C4).
   *
   * `nullable().optional()` for the same rollout reason as the card fields above: an API older
   * than #2069 omits the key, and absent reads as "not chosen yet" — exactly what `[]` means on
   * the column (its own migration-0132 default). Loose `z.string()` not `matchSkillIdSchema`: a
   * vocabulary the portal does not know yet must not fail the whole row's parse, and only the
   * server decides which ids are live.
   */
  matchSkillIds: z.array(z.string()).nullable().optional(),
  /** Migration 0141 — the display-only rung + the poster's chip answers. */
  tradeLevel: z.string().nullable().optional(),
  tradeAnswers: z.record(z.string(), z.array(z.string())).nullable().optional(),
  applicantsReceived: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AgencyJob = z.infer<typeof agencyJobWireSchema>;
export const agencyJobListWireSchema = z.array(agencyJobWireSchema);

/**
 * Create/edit input for an agency job — the COARSE, non-PII demand fields ONLY. There is
 * deliberately NO employer-name field (ADR-0009 §2 / ADR-0022 privacy line). Mirrors the
 * backend `CreateAgencyJobSchema` (camelCase here; mapped to snake_case at the seam).
 */
export const agencyJobInputSchema = z
  .object({
    // `tradeKey` stays REQUIRED with NO default — the job's 15-trade classifier. PR-B adds
    // `roleKind` beside it as the display role (21 kinds); the two are distinct and both required
    // so an agency job traces to a card exactly like a company posting. NEITHER matches: since
    // ADR-0050 C4 the match input is `matchSkillIds` below, and a trade is never read for it.
    tradeKey: tradeKeySchema,
    roleKind: roleKindInputSchema,
    title: z.string().min(1).max(200),
    city: placeFieldSchema("city", 120),
    area: placeFieldSchema("area", 120).optional(),
    payMin: z.number().int().nonnegative().max(PAY_MAX_INR).optional(),
    payMax: z.number().int().nonnegative().max(PAY_MAX_INR).optional(),
    payType: payTypeSchema.optional(),
    minExperienceYears: z.number().int().nonnegative().max(EXPERIENCE_MAX_YEARS).optional(),
    maxExperienceYears: z.number().int().nonnegative().max(EXPERIENCE_MAX_YEARS).optional(),
    shift: shiftSchema.optional(),
    neededBy: neededBySchema.optional(),
    description: z
      .string()
      .min(1)
      .max(2000)
      .refine((s) => !looksLikePii(s), {
        message: "Remove contact details (phone/email) from the description.",
      })
      .refine((s) => !looksLikeOrgName(s), {
        message: "Don't put a company name in the description.",
      })
      .refine((s) => !looksLikeUrl(s), { message: "Don't put links in the description." })
      .optional(),
    requirements: requirementsInputSchema.optional(),
    benefits: benefitsInputSchema.optional(),
    /** Migration 0141 — the trade-specific form, same shape as the company posting. */
    tradeLevel: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .max(40)
      .optional(),
    tradeAnswers: z
      .record(
        z.string().regex(/^[a-z][a-z0-9_]*$/),
        z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(20),
      )
      .optional(),
    /**
     * ADR-0050 §6.1 step 2 - the match pick, mirroring the backend `matchSkillIds` field
     * (agency.dto.ts) exactly: `.min(1)` and OPTIONAL, because an empty pick is expressed by
     * OMITTING the key (create stores `[]`; edit leaves the stored pick UNCHANGED) and never by
     * sending `[]`, so a form that serialized an untouched picker cannot erase a stored pick.
     * `.max(50)` is the same anti-abuse request bound; the BUSINESS cap is
     * `match_config.max_skills_per_posting`, which only the server knows (the picker reads it
     * from the live reach preview) — a `.max(3)` here would disagree the moment ops change it.
     *
     * Q9: optional at the API, REQUIRED by the payer-web form. The requirement is the FORM's
     * rule, not this schema's: an edit that did not touch the pick omits the key legitimately.
     */
    matchSkillIds: z.array(matchSkillIdSchema).min(1).max(50).optional(),
  })
  .refine((o) => o.payMin === undefined || o.payMax === undefined || o.payMax >= o.payMin, {
    message: "Max pay must be greater than or equal to min pay.",
    path: ["payMax"],
  })
  .refine(
    (o) =>
      o.minExperienceYears === undefined ||
      o.maxExperienceYears === undefined ||
      o.maxExperienceYears >= o.minExperienceYears,
    {
      message: "Max experience must be greater than or equal to min experience.",
      path: ["maxExperienceYears"],
    },
  );
export type AgencyJobInput = z.infer<typeof agencyJobInputSchema>;

/**
 * GET /payer/agency/referrals/summary — AGGREGATE-ONLY funnel counts with a k-anon floor
 * ALREADY applied server-side: any stage count strictly below `minBucket` is returned as
 * 0 (suppressed). A 0 therefore means "below the floor", NOT literally zero — the UI
 * surfaces it as "<minBucket" so a single named invitee's consent can never be inferred
 * (no oracle). NO per-invitee / per-worker rows ever (ADR-0022 C.1 #2).
 */
export const agencyReferralsSummaryWireSchema = z.object({
  created: z.number().int().nonnegative(),
  clicked: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  minBucket: z.number().int().positive(),
});
export type AgencyReferralsSummary = z.infer<typeof agencyReferralsSummaryWireSchema>;

/**
 * POST /payer/agency/invites — returns an OPAQUE code only (faceless: the mint takes no
 * phone/name/email/worker-id, only an optional non-PII campaign tag). The agency shows
 * the code/link to copy & share; it never types a contact.
 */
export const agencyInviteWireSchema = z.object({
  agency_invite_id: z.string().uuid(),
  code: z.string(),
  link: z.string(),
});
export type AgencyInvite = z.infer<typeof agencyInviteWireSchema>;

/**
 * POST /payer/agency/invites/batch — the SAME faceless mint, N codes in one call.
 *
 * Identical privacy shape to the singular mint: the request carries a `count` and the same
 * optional non-PII `campaign` tag and NOTHING else (no phone/name/email/worker-id — there is
 * nowhere to put one), and the response is a list of OPAQUE codes/links. The array length
 * equals the requested count; the agency shares the codes, it never types a contact.
 */
export const agencyInviteBatchWireSchema = z.object({
  invites: z.array(agencyInviteWireSchema),
});
export type AgencyInviteBatch = z.infer<typeof agencyInviteBatchWireSchema>;

/**
 * GET /payer/agency/workers — the ENGAGEMENT view of the workers THIS agency referred.
 *
 * FACELESS BY CONSTRUCTION (CLAUDE.md §2 #2). Every field here is either an opaque handle,
 * a count, a boolean, or a coarse day:
 *  - `ref` is a PER-AGENCY HMAC pseudonym (16 hex), NOT the worker uuid. Two agencies that
 *    referred the same worker see two unrelated handles, so they cannot join their lists,
 *    and neither handle is joinable against anything else on the platform.
 *  - `appliedCount` / `unlockedCount` are COUNTS ONLY — never WHICH job was applied to and
 *    never WHO unlocked him. There is no drill-down because there is nothing to drill into.
 *  - `lastActiveOn` is a coarse UTC DAY (`YYYY-MM-DD`) or null — never a time of day.
 *
 * CONSENT (invariant #6): the backend selects only workers carrying an ACTIVE
 * `agent_activity_visibility` consent. A worker without it is ABSENT — and absent
 * identically to "never referred", so the list is not a consent oracle. Consequently an
 * EMPTY list is the normal, correct state, not a failure.
 */
export const agencyWorkerWireSchema = z.object({
  ref: z.string(),
  profileComplete: z.boolean(),
  appliedCount: z.number().int().nonnegative(),
  unlockedCount: z.number().int().nonnegative(),
  lastActiveOn: z.string().nullable(),
});
export const agencyWorkerListWireSchema = z.object({
  workers: z.array(agencyWorkerWireSchema),
});
export type AgencyWorker = z.infer<typeof agencyWorkerWireSchema>;

/* ── Agency SUPPLY money — earnings / KYC / payout (ADR-0022 Amendment 2, LIVE) ────
 *
 * The agency's OWN referral-earnings surface: mock-money rev-share accrued on contact
 * unlocks of workers THIS agency referred, its KYC status, and payout requests. All
 * routes are agent-role-gated + payer-authed (XB-A: the session is the identity, NEVER
 * a body payer_id) and MOCK-money (no real disbursement).
 *
 * GATE (fail-closed): while `AGENCY_PAYOUTS_ENABLED` is OFF (default) every
 * `/payer/agency/{kyc,earnings,payouts}` route returns 404 — the seam maps that 404 to
 * a "not enabled" signal (`null`) so the UI renders a graceful "coming soon" inert
 * state, NOT an error.
 *
 * PII: the wire NEVER carries a raw PAN / bank number — only the MASKED last-4
 * (`panLast4` / `bankLast4`), the sibling of the masked-initials motif. The raw values
 * are write-only (the KYC submit BODY, never a response). Amounts are whole ₹ integers.
 */

/** Agency KYC state — mirrors the backend `status` enum (never a raw document). */
export const AGENCY_KYC_STATUSES = [
  "not_submitted",
  "pending",
  "verified",
  "rejected",
  "forbidden",
] as const;
export const agencyKycStatusSchema = z.enum(AGENCY_KYC_STATUSES);
export type AgencyKycStatusValue = z.infer<typeof agencyKycStatusSchema>;

/**
 * GET/POST /payer/agency/kyc — the caller's OWN KYC status (LIVE, gated). MASKED-only:
 * `panLast4` / `bankLast4` are the last-4 the API returns for display (`••••234F`);
 * the raw PAN/bank are NEVER in a response. `rejectReason` is set only when rejected;
 * `updatedAt` is null before a first submit. `.nullish()` keeps an older/partial
 * response parseable (forward/backward compatible, invariant #8).
 */
export const agencyKycWireSchema = z.object({
  status: agencyKycStatusSchema,
  panLast4: z.string().nullish(),
  bankLast4: z.string().nullish(),
  rejectReason: z.string().nullish(),
  updatedAt: z.string().nullish(),
});
export type AgencyKyc = z.infer<typeof agencyKycWireSchema>;

/**
 * Client + server-action validation for the KYC submit form. The regexes MIRROR the
 * backend DTO (the server re-validates and is the authority). PAN/IFSC are uppercased
 * before the regex runs (the server uppercases too), so a lower-case entry is accepted
 * and normalized. There is NO worker field here — this is the agency's OWN identity.
 */
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const BANK_ACCOUNT_RE = /^[0-9]{9,18}$/;

export const agencyKycInputSchema = z.object({
  pan: z
    .string()
    .trim()
    .toUpperCase()
    .regex(PAN_RE, "Enter a valid PAN — 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F)."),
  bankAccount: z
    .string()
    .trim()
    .regex(BANK_ACCOUNT_RE, "Enter a valid bank account number (9–18 digits)."),
  ifsc: z.string().trim().toUpperCase().regex(IFSC_RE, "Enter a valid IFSC — e.g. HDFC0001234."),
  accountHolderName: z
    .string()
    .trim()
    .min(2, "Enter the account holder's name (2–120 characters).")
    .max(120, "Account holder name is too long (max 120 characters)."),
});
export type AgencyKycInput = z.infer<typeof agencyKycInputSchema>;

/** Why a payout request is blocked (earnings gate) — a closed set, or null when allowed. */
export const AGENCY_PAYOUT_BLOCKED_REASONS = [
  "kyc_not_verified",
  "below_threshold",
  "disabled",
] as const;
export const agencyPayoutBlockedReasonSchema = z.enum(AGENCY_PAYOUT_BLOCKED_REASONS);
export type AgencyPayoutBlockedReason = z.infer<typeof agencyPayoutBlockedReasonSchema>;

/**
 * GET /payer/agency/earnings — the caller's OWN referral-earnings summary (LIVE, gated).
 * All amounts are whole ₹ integers. `rateBps` × `basisInr` over `windowDays` is the
 * accrual BASIS (config-sourced, never hard-coded in the UI). `canRequest` +
 * `blockedReason` drive the payout button state.
 */
export const agencyEarningsWireSchema = z.object({
  totalAccruedInr: z.number().int().nonnegative(),
  requestableInr: z.number().int().nonnegative(),
  inRequestInr: z.number().int().nonnegative(),
  paidInr: z.number().int().nonnegative(),
  accrualCount: z.number().int().nonnegative(),
  kycStatus: agencyKycStatusSchema,
  thresholdInr: z.number().int().nonnegative(),
  basisInr: z.number().int().nonnegative(),
  rateBps: z.number().int().nonnegative(),
  windowDays: z.number().int().nonnegative(),
  payoutsEnabled: z.boolean(),
  canRequest: z.boolean(),
  blockedReason: agencyPayoutBlockedReasonSchema.nullable(),
});
export type AgencyEarnings = z.infer<typeof agencyEarningsWireSchema>;

/** Payout-request lifecycle status — mirrors the backend enum. */
export const AGENCY_PAYOUT_STATUSES = ["requested", "paid", "rejected"] as const;
export const agencyPayoutStatusSchema = z.enum(AGENCY_PAYOUT_STATUSES);
export type AgencyPayoutStatus = z.infer<typeof agencyPayoutStatusSchema>;

/** GET /payer/agency/payouts — one past payout request (LIVE, gated). PII-free. */
export const agencyPayoutWireSchema = z.object({
  id: z.string(),
  amountInr: z.number().int().nonnegative(),
  accrualCount: z.number().int().nonnegative(),
  status: agencyPayoutStatusSchema,
  createdAt: z.string(),
});
export type AgencyPayout = z.infer<typeof agencyPayoutWireSchema>;
export const agencyPayoutListWireSchema = z.array(agencyPayoutWireSchema);

/**
 * POST /payer/agency/payouts — request a payout of the requestable balance (LIVE, gated).
 * The session is the identity (XB-A); the body is empty (the server computes the amount).
 * A success carries the created request; a blocked result carries the closed reason
 * (`reason` typed loosely so a slightly different backend reason still parses — the UI
 * maps known reasons to friendly copy and falls back to a generic message).
 */
export const agencyPayoutRequestWireSchema = z.union([
  z.object({
    ok: z.literal(true),
    requestId: z.string(),
    amountInr: z.number().int().nonnegative(),
    accrualCount: z.number().int().nonnegative(),
  }),
  z.object({
    ok: z.literal(false),
    blocked: z.literal(true),
    reason: z.string(),
  }),
]);
export type AgencyPayoutRequestWire = z.infer<typeof agencyPayoutRequestWireSchema>;

/* ── AI JOB-POSTING CHAT (ADR-0035) — the 5 frozen payer-authed endpoints ─────────
 *
 * Wire shapes for `/payer/job-posting-chat/*` (all behind PayerAuthGuard). Mirrors
 * ADR-0035 §Decision 4/5 (snake_case, the `packages/ai-contracts` convention the
 * backend module re-exports). Every shape here is deliberately TOLERANT (optionals +
 * defaults) so a backend that ships an extra field still parses — the strict part is
 * what we REFUSE to model:
 *
 *  - **No `org_label` on the draft (ADR-0035 §Decision 3 / design rule A).** The payer's
 *    own company name is NEVER asked in the chat and NEVER sent to the LLM; the server
 *    auto-fills it from `payers.orgNameEnc` at publish time. Modelling it here would
 *    invite a UI field for it, so the field does not exist in this contract.
 *  - **No `payer_id` anywhere in a REQUEST body (XB-A).** Tenancy is the session Bearer.
 *  - **`vacancy_band` is BANDED, never an integer (ADR-0012).** The band set below is the
 *    BACKEND set (`bandForCount` in @badabhai/validators) — deliberately DISTINCT from
 *    the pricing package's frontend `VACANCY_BANDS` ("1-5"/"6-20"/"21-50"/"50+"), which is
 *    a quota-display concept only and must never be conflated with this one.
 *
 * SHAPE CONVENTION: each schema is a PLAIN Zod object (no `.transform`) paired with an
 * exported PURE `to*` mapper, exactly like `jobPostingWireSchema` + `toPostingSummary`.
 * `payerFetch`'s `schema: z.ZodType<T>` bound requires input === output, so a transforming
 * schema cannot be handed to the transport; keeping the wire→domain mapping in a pure
 * function also keeps it unit-pinnable on its own.
 */

/**
 * The BACKEND vacancy bands (ADR-0012 / `bandForCount`). NOT the pricing package's
 * frontend `VACANCY_BANDS` — see the section note above.
 */
export const POSTING_VACANCY_BANDS = ["1", "2-5", "6-10", "11-25", "25+"] as const;
export const postingVacancyBandSchema = z.enum(POSTING_VACANCY_BANDS);
export type PostingVacancyBand = z.infer<typeof postingVacancyBandSchema>;

/** Chat-session lifecycle — mirrors `db.PayerJobPostingChatStatus` (migration 0050). */
export const JOB_POSTING_CHAT_STATUSES = [
  "active",
  "draft_ready",
  "published",
  "abandoned",
] as const;
export const jobPostingChatStatusSchema = z.enum(JOB_POSTING_CHAT_STATUSES);
export type JobPostingChatStatus = z.infer<typeof jobPostingChatStatusSchema>;

/**
 * One transcript row. `direction`/`message_type` REUSE the shipped shared unions
 * (`@badabhai/types` MESSAGE_DIRECTIONS / MESSAGE_TYPES — see the `payer_job_posting_chat_messages`
 * schema comment): inbound = the payer's turn, outbound = the assistant's.
 */
export const jobPostingChatMessageWireSchema = z.object({
  id: z.string().uuid(),
  direction: z.enum(["inbound", "outbound"]),
  message_type: z.enum(["text", "voice", "system"]).optional(),
  body_text: z.string().nullable().optional(),
  created_at: z.string(),
});

export interface JobPostingChatMessage {
  id: string;
  /** UI-facing role: who said it. Derived from the shared direction union. */
  role: "payer" | "assistant";
  messageType: "text" | "voice" | "system";
  text: string;
  createdAt: string;
}

export function toJobPostingChatMessage(
  wire: z.infer<typeof jobPostingChatMessageWireSchema>,
): JobPostingChatMessage {
  return {
    id: wire.id,
    role: wire.direction === "inbound" ? "payer" : "assistant",
    messageType: wire.message_type ?? "text",
    text: wire.body_text ?? "",
    createdAt: wire.created_at,
  };
}

/**
 * `JobPostingDraft` (ADR-0035 §Decision 4) — the live draft the chat fills in, which maps
 * 1:1 onto `PayerCreateJobPostingSchema` at publish. NOTE the absent fields: no `org_label`
 * (rule A) and no raw vacancy INTEGER (rule B — the band is the only representation).
 */
export const jobPostingChatDraftWireSchema = z.object({
  role_title: z.string().nullable().optional(),
  trade_key: z.string().nullable().optional(),
  skill_phrases: z.array(z.string()).optional(),
  location_label: z.string().nullable().optional(),
  vacancy_band: postingVacancyBandSchema.nullable().optional(),
  pay_min: z.number().int().nullable().optional(),
  pay_max: z.number().int().nullable().optional(),
  shift: z.string().nullable().optional(),
  benefits: z.array(z.string()).optional(),
  requirements: z.array(z.string()).optional(),
  description: z.string().nullable().optional(),
  // #1727 — the worker-card fields the interview now collects. TOLERANT on
  // purpose (nullable + optional, defaults in the mapper): a key this build
  // models too strictly would throw inside `payerFetch`, and the enums are
  // plain strings here so a value added server-side reaches the humaniser
  // rather than the error path.
  city: z.string().nullable().optional(),
  // #2493 — the COARSE area/locality bucket the interview derives from the
  // location answer (or asks one follow-up for). Optional: absent stays null.
  area: z.string().nullable().optional(),
  pay_type: z.string().nullable().optional(),
  min_experience_years: z.number().int().nullable().optional(),
  max_experience_years: z.number().int().nullable().optional(),
  needed_by: z.string().nullable().optional(),
  confidence: z.number().nullable().optional(),
  missing_fields: z.array(z.string()).optional(),
  clarification_questions: z.array(z.string()).optional(),
});
export interface JobPostingDraft {
  roleTitle: string | null;
  tradeKey: string | null;
  skillPhrases: string[];
  locationLabel: string | null;
  /** BANDED, never a raw count (ADR-0012 / rule B). */
  vacancyBand: PostingVacancyBand | null;
  payMin: number | null;
  payMax: number | null;
  shift: string | null;
  benefits: string[];
  requirements: string[];
  description: string | null;
  /** The coarse card city — never derived from `locationLabel` (poster free text). */
  city: string | null;
  /** #2493 — the coarse area/locality beside the city, or null when unanswered. */
  area: string | null;
  /** `in_hand` | `gross` | `ctc`, raw — humanised at the display edge. */
  payType: string | null;
  /** Either end may be null on its own; 0 is a real value (a fresher). */
  minExperienceYears: number | null;
  maxExperienceYears: number | null;
  /** `immediate` | `soon` | `flexible`, raw — humanised at the display edge. */
  neededBy: string | null;
  confidence: number | null;
  missingFields: string[];
  clarificationQuestions: string[];
  // NOTE: there is deliberately NO org/company-name field here (rule A).
}

export function toJobPostingDraft(
  wire: z.infer<typeof jobPostingChatDraftWireSchema>,
): JobPostingDraft {
  return {
    roleTitle: wire.role_title ?? null,
    tradeKey: wire.trade_key ?? null,
    skillPhrases: wire.skill_phrases ?? [],
    locationLabel: wire.location_label ?? null,
    vacancyBand: wire.vacancy_band ?? null,
    payMin: wire.pay_min ?? null,
    payMax: wire.pay_max ?? null,
    shift: wire.shift ?? null,
    benefits: wire.benefits ?? [],
    requirements: wire.requirements ?? [],
    description: wire.description ?? null,
    city: wire.city ?? null,
    area: wire.area ?? null,
    payType: wire.pay_type ?? null,
    minExperienceYears: wire.min_experience_years ?? null,
    maxExperienceYears: wire.max_experience_years ?? null,
    neededBy: wire.needed_by ?? null,
    confidence: wire.confidence ?? null,
    missingFields: wire.missing_fields ?? [],
    clarificationQuestions: wire.clarification_questions ?? [],
  };
}

/**
 * The ENGINE TURN returned by both `POST …/session` (the opener) and `POST …/message`.
 * `suggested_replies` are the deterministic engine's suggested-answer chips (invariant #4 —
 * the engine decides the topic order; the LLM only rephrases).
 */
export const jobPostingChatTurnWireSchema = z.object({
  session_id: z.string().uuid(),
  status: jobPostingChatStatusSchema.optional(),
  reply_text: z.string(),
  suggested_replies: z.array(z.string()).optional(),
  draft: jobPostingChatDraftWireSchema.nullable().optional(),
  draft_ready: z.boolean().optional(),
  message_id: z.string().uuid().nullable().optional(),
  /** True when the privacy gateway blocked the turn and a safe fallback was returned. */
  blocked: z.boolean().optional(),
});

export interface JobPostingChatTurn {
  sessionId: string;
  status: JobPostingChatStatus;
  replyText: string;
  suggestedReplies: string[];
  draft: JobPostingDraft | null;
  /** The DETERMINISTIC engine's readiness signal — never inferred from the draft fields. */
  draftReady: boolean;
  messageId: string | null;
  blocked: boolean;
}

export function toJobPostingChatTurn(
  wire: z.infer<typeof jobPostingChatTurnWireSchema>,
): JobPostingChatTurn {
  return {
    sessionId: wire.session_id,
    status: wire.status ?? "active",
    replyText: wire.reply_text,
    suggestedReplies: wire.suggested_replies ?? [],
    draft: wire.draft ? toJobPostingDraft(wire.draft) : null,
    draftReady: wire.draft_ready ?? false,
    messageId: wire.message_id ?? null,
    blocked: wire.blocked ?? false,
  };
}

/**
 * One row of `GET /payer/job-posting-chat/sessions` — the CROSS-DEVICE "continue where you
 * left off" list (a session started on the phone shows up here on the web, because ownership
 * is the payer ACCOUNT, never a device/browser session).
 */
export const jobPostingChatSessionWireSchema = z.object({
  session_id: z.string().uuid(),
  status: jobPostingChatStatusSchema,
  draft_ready: z.boolean().optional(),
  /** The draft's role title, when the chat has got that far — a resume-card label only. */
  role_title: z.string().nullable().optional(),
  /** #1727 — the draft's coarse card city, so a resume row can say where. */
  city: z.string().nullable().optional(),
  started_at: z.string(),
  last_message_at: z.string().nullable().optional(),
  published_job_posting_id: z.string().uuid().nullable().optional(),
});

export interface JobPostingChatSessionSummary {
  sessionId: string;
  status: JobPostingChatStatus;
  draftReady: boolean;
  roleTitle: string | null;
  city: string | null;
  startedAt: string;
  lastMessageAt: string | null;
  publishedJobPostingId: string | null;
}

export function toJobPostingChatSessionSummary(
  wire: z.infer<typeof jobPostingChatSessionWireSchema>,
): JobPostingChatSessionSummary {
  return {
    sessionId: wire.session_id,
    status: wire.status,
    draftReady: wire.draft_ready ?? false,
    roleTitle: wire.role_title ?? null,
    city: wire.city ?? null,
    startedAt: wire.started_at,
    lastMessageAt: wire.last_message_at ?? null,
    publishedJobPostingId: wire.published_job_posting_id ?? null,
  };
}

/** Accepts either a bare array or `{ sessions: [...] }` (both list conventions ship in-repo). */
export const jobPostingChatSessionListWireSchema = z.union([
  z.array(jobPostingChatSessionWireSchema),
  z.object({ sessions: z.array(jobPostingChatSessionWireSchema) }),
]);

/** Normalize either list convention to the domain rows. */
export function toJobPostingChatSessions(
  wire: z.infer<typeof jobPostingChatSessionListWireSchema>,
): JobPostingChatSessionSummary[] {
  const rows = Array.isArray(wire) ? wire : wire.sessions;
  return rows.map(toJobPostingChatSessionSummary);
}

/** `GET /payer/job-posting-chat/sessions/:id/messages` — full transcript hydration. */
export const jobPostingChatTranscriptWireSchema = z.object({
  session_id: z.string().uuid(),
  status: jobPostingChatStatusSchema.optional(),
  draft: jobPostingChatDraftWireSchema.nullable().optional(),
  draft_ready: z.boolean().optional(),
  suggested_replies: z.array(z.string()).optional(),
  messages: z.array(jobPostingChatMessageWireSchema).optional(),
});

export interface JobPostingChatTranscript {
  sessionId: string;
  status: JobPostingChatStatus;
  draft: JobPostingDraft | null;
  draftReady: boolean;
  suggestedReplies: string[];
  messages: JobPostingChatMessage[];
}

export function toJobPostingChatTranscript(
  wire: z.infer<typeof jobPostingChatTranscriptWireSchema>,
): JobPostingChatTranscript {
  return {
    sessionId: wire.session_id,
    status: wire.status ?? "active",
    draft: wire.draft ? toJobPostingDraft(wire.draft) : null,
    draftReady: wire.draft_ready ?? false,
    suggestedReplies: wire.suggested_replies ?? [],
    messages: (wire.messages ?? []).map(toJobPostingChatMessage),
  };
}

/**
 * `POST /payer/job-posting-chat/sessions/:id/publish` — the session's draft validated against
 * `PayerCreateJobPostingSchema` and handed to the UNCHANGED `JobPostingsService.createForPayer`
 * (which already emits `job_posting.created`). Returns the id of the REAL posting so the UI can
 * route to its EXISTING detail page — this slice builds no new posting-detail surface.
 */
export const jobPostingChatPublishWireSchema = z.object({
  job_posting_id: z.string().uuid(),
  session_id: z.string().uuid().optional(),
  status: jobPostingChatStatusSchema.optional(),
  // #1727 — the worker-card columns the created posting holds NULL, and the
  // legacy carry-over report beside it. `z.array(z.string())` rather than an
  // enum: this response arrives AFTER the posting has been created, so a key
  // this build has not seen must never make the parse throw.
  unset_card_fields: z.array(z.string()).optional(),
  unmapped_fields: z.array(z.string()).optional(),
});

export interface JobPostingChatPublishResult {
  jobPostingId: string;
  /**
   * Worker-card columns the posting holds NULL. FACTS, not a validation failure:
   * publish deliberately never refuses a thin draft, and not every entry is a
   * problem (a "5+ years" window legitimately has no max).
   */
  unsetCardFields: string[];
  /** Collected fields the create path had nowhere to put. A DIFFERENT report. */
  unmappedFields: string[];
}

/**
 * What the payer may type in one chat turn. The BACKEND (pseudonymize fail-closed +
 * its own DTO) stays the authority; this is the same UX-parity screen the manual
 * posting form's description field runs — an OBVIOUS phone/email never leaves the browser.
 */
export const jobPostingChatMessageInputSchema = z.object({
  sessionId: z.string().uuid(),
  text: z
    .string()
    .trim()
    .min(1, "Type an answer first.")
    .max(2000, "That message is too long — keep it under 2000 characters.")
    .refine((t) => !looksLikePii(t), {
      message:
        "Remove contact details (phone/email) — share those only after you unlock an applicant.",
    }),
});
export type JobPostingChatMessageInput = z.infer<typeof jobPostingChatMessageInputSchema>;

/**
 * Draft a posting description from a Hinglish voice transcript (#2719/#2720).
 *
 * The server filters the draft to the posting's trade/role and ALWAYS answers
 * English. `description: null` means keep the poster's own text (mock posture,
 * deadline, blocked input, all-irrelevant transcript, unreachable ai-service).
 * The draft is never stored by this call.
 */
export const jobDescriptionDraftInputSchema = z.object({
  spokenText: z.string().trim().min(1).max(2000),
  tradeLabel: z.string().max(80).optional(),
  roleLabel: z.string().max(200).optional(),
});
export type JobDescriptionDraftInput = z.infer<typeof jobDescriptionDraftInputSchema>;

export const jobDescriptionDraftWireSchema = z.object({
  description: z.string().max(2000).nullable(),
  is_mock: z.boolean(),
});
export type JobDescriptionDraft = {
  description: string | null;
  isMock: boolean;
};
