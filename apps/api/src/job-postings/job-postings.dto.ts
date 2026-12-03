import { z } from "zod";
import { uuidSchema } from "@badabhai/validators";
import { POSTING_CHOICES, POSTING_SURFACES, VACANCY_BANDS } from "@badabhai/types";
import { JOB_EMPLOYMENT_TYPES, JOB_INTERVIEW_MODES, JOB_POSTING_AUDIENCES } from "@badabhai/db";
import { looksLikePii } from "@badabhai/validators";
import { BranchIdSchema, CourseIdSchema } from "../campus-link/campus-link.contract";
import { clearFieldSchema, contradictoryClears } from "../common/clearable-fields";
import { tradeAnswersSchema, tradeLevelSchema } from "../common/trade-fields.schemas";
import {
  areaSchema,
  benefitsSchema,
  experienceWindowOrdered,
  experienceYearsSchema,
  neededBySchema,
  payAmountSchema,
  payBandOrdered,
  payTypeSchema,
  requirementsSchema,
  roleKindSchema,
  screenWorkerVisiblePlace,
  screenWorkerVisibleText,
  shiftSchema,
} from "../common/job-content.schemas";

// Length caps (chars). org/role/location are short labels; description is a
// longer free-text blurb. Enforced in the schema so oversize input never reaches
// the service or the table.
const LABEL_MAX = 200;
const DESCRIPTION_MAX = 2000;

/**
 * NOT SCREENED, and never shown to a worker. `org_label` IS the posting company's own name,
 * and `location_label` is the poster's free-text site label, which no worker read selects.
 * A long digit run in either is a legitimate pincode or plant code.
 */
const orgLabel = z.string().min(1).max(LABEL_MAX);
const locationLabel = z.string().min(1).max(LABEL_MAX);

/**
 * THE TITLE AND THE DESCRIPTION (#1823 B3). The worker feed, search and job detail show
 * `role_title` as the card title and `description` verbatim. So both run ADR-0024's
 * write-time screen, `screenWorkerVisibleText` (`looksLikePii`, `looksLikeOrgName`,
 * `looksLikeUrl`). It is the same function, and the same messages, as the agency `title`
 * and `description` these fields mirror. The `benefits` / `requirements` chips run it too
 * (`job-content.schemas.ts`).
 *
 * NOT THE ONLY WORKER-VISIBLE FREE TEXT. `city` and `area` below also reach the worker card
 * and job detail verbatim. Since #1848 both run the place variant of the same screen,
 * `screenWorkerVisiblePlace`, here and on the agency DTO.
 *
 * `role_title` used to be unscreened and `description` ran `looksLikePii` alone, while the
 * agency fields ran all three. This reverses ADR-0012 §(c), which kept the phone/email
 * heuristic off `role_title` (see that ADR's 2026-10-01 addendum). The tradeoff it named
 * still holds: a title with a seven-digit run, such as a dated job code, is now a 400. The
 * agency title has always taken that tradeoff. Every real role title the repository carries
 * passes the screen; `job-postings.dto.test.ts` measures them.
 *
 * WRITE-SIDE ONLY. No read path filters, so feed, search and detail stay consistent with
 * each other. A row stored before this screen keeps its text until an edit resends the
 * field. Every write route parses one of the three schemas below, so that edit is screened.
 */
const roleTitle = screenWorkerVisibleText(z.string().min(1).max(LABEL_MAX), {
  from: "the title",
  subject: "title",
});
const description = screenWorkerVisibleText(z.string().min(1).max(DESCRIPTION_MAX), {
  from: "the description",
  subject: "description",
});

/**
 * Raw vacancy count — INTAKE ONLY. An ops actor MAY supply a concrete head count
 * (e.g. `vacancies: 7`) instead of choosing a band; the service derives the band
 * via `bandForCount` and then DISCARDS the integer. Per ADR-0012 the raw count is
 * NEVER stored on a column and NEVER put in an event — only the derived
 * `vacancyBand` (the existing banded enum) is persisted/evented.
 */
const vacancies = z.number().int().positive();

/**
 * Create a job posting. `status` is intentionally NOT accepted — every posting
 * starts as `draft` (the service hard-codes it, ignoring any client value).
 *
 * `created_by` is a REQUIRED opaque ops-actor uuid: there is no ops auth in
 * alpha, so the caller supplies the actor id (used for both the column and the
 * event payload). Resolving it from an authenticated ops session is deferred to
 * Phase 2.
 *
 * Vacancy is supplied EXACTLY ONE of two ways: a pre-chosen `vacancy_band` (the
 * existing banded enum) OR a raw `vacancies` integer that the service derives to
 * a band. Both are optional on the object; the refine enforces "exactly one".
 * Existing callers that pass `vacancy_band` keep working unchanged.
 */

/**
 * ADR-0030 / TAX-6: optional skill PHRASES on a posting. Free text from the poster
 * (like `description`) — canonicalized into closed-set skill_ids by the SAME
 * canonicalize_skill pipeline the worker side uses; the ids stored are only ever
 * vector-layer-assigned (SG-3). Bounded: <=10 phrases, each 1..80 chars.
 */
const skillsInput = z.array(z.string().min(1).max(80)).max(10);

/**
 * A Matching V1 `mskill_*` id (ADR-0036). SHAPE only — closed-set membership is
 * checked in `MatchSkillsService` against `@badabhai/taxonomy`, because that is where
 * the vocabulary lives and a Zod enum here would be a second copy to keep in sync.
 * DISTINCT from `skillsInput` above: that is ADR-0030 descriptive free text and is
 * never matched on; these are the match inputs.
 */
const matchSkillId = z.string().regex(/^mskill_[a-z0-9_]+$/, "not a match skill id");

/**
 * THE WORKER-VISIBLE POSTING FIELDS — one definition, every write route (#1645/#1646/#1648).
 *
 * `job_postings` became THE SERVED entity at the 0054 cutover and gained the display
 * columns `jobs` used to carry; migration 0116 (#1561) added the rich card content on top.
 * Until now ONLY `PATCH` accepted any of them, so a payer could complete the entire create
 * flow, get a `201`, and have every one of these fields silently dropped by Zod — and with
 * `match_skill_ids` among them, `reach_skills` stayed empty, `materializeIfNeeded` returned
 * early at publish, `job_reach` got no rows, and the posting reached NO WORKER AT ALL while
 * showing the company a success state (#1645).
 *
 * Spread into BOTH create schemas and the update schema so the three can never disagree
 * again: a field added here is accepted on every route or on none.
 *
 * PII: every field is PII-free by its own classification — COARSE buckets (city, area),
 * integer ₹ bands, year counts, closed enums, and short chips screened fail-closed by
 * `../common/job-content.schemas` with all three heuristics. City and area run the place
 * variant of that screen (#1848).
 */
const postingContentFields = {
  // COARSE city bucket (never an address). `location_label` stays the poster's free text.
  // Worker-visible, so screened as a place (#1848); the base is unchanged.
  city: screenWorkerVisiblePlace(z.string().trim().min(1).max(80), {
    from: "the city",
    subject: "city",
  }).optional(),
  // COARSE locality bucket (e.g. "Chakan"), never an address and never derived from
  // `location_label` — see the repository note that keeps that wall.
  area: areaSchema.optional(),
  pay_min: payAmountSchema.optional(),
  pay_max: payAmountSchema.optional(),
  // #1648 — what the band MEANS. No default: omitted stores NULL and the card shows the
  // band with no pay-type pill. The platform never guesses net-vs-gross.
  pay_type: payTypeSchema.optional(),
  min_experience_years: experienceYearsSchema.optional(),
  max_experience_years: experienceYearsSchema.optional(),
  shift: shiftSchema.optional(),
  needed_by: neededBySchema.optional(),
  // Worker-visible chips, shown VERBATIM (ADR-0024 final addendum) — screened with
  // looksLikePii + looksLikeOrgName + looksLikeUrl, capped at 12 items of 80 chars.
  benefits: benefitsSchema.optional(),
  requirements: requirementsSchema.optional(),
  // Migration 0131 — the ROLE the payer picked, a declared kind. DISPLAY /
  // CLASSIFICATION ONLY (ADR-0036 addendum 2026-09-29): it is never a match input — that is
  // `match_skill_ids` below — and the worker card shows it only as art (2026-10-05). No default: omitted
  // stores NULL. The chat interview does not ask for it, so the draft never carries one —
  // the chat PUBLISH body may (#2490).
  role_kind: roleKindSchema.optional(),
  // ── The trade-specific posting form (migration 0141, 16 live trades) ──
  // `trade_level` is ONE display-only rung. `trade_answers` is the poster's selected
  // chips, keyed by the role pack's question_key. Both are optional and PII-free (closed
  // slugs). The SERVICE validates them against the role's pack and derives
  // `match_skill_ids` from the match-affecting chips; their presence here is shape only.
  trade_level: tradeLevelSchema.optional(),
  trade_answers: tradeAnswersSchema.optional(),
  // ADR-0071 (migration 0201) — the kind of job. A closed enum, so PII-free. The company and an
  // admin may both set it: it is a fact about the job, not a decision about who sees it.
  employment_type: z.enum(JOB_EMPLOYMENT_TYPES).optional(),
} as const;

/**
 * THE MATCHABLE HALF (ADR-0036). Distinct from `skills` above: that is ADR-0030 descriptive
 * free text and is explicitly never matched on; these are the match inputs.
 *
 * THE FINAL REACH SET IS NEVER A CLIENT INPUT. There is deliberately no `reach_skill_ids`
 * field: the server resolves it with `resolveReachSet`, which honours an untick only when
 * it names a SUGGESTED related skill and can never untick a POSTED one (Policy 10).
 *
 * NO `.max()` FROM THE CONFIG. The per-posting skill cap is `match_config
 * .max_skills_per_posting` — a runtime value — and a second copy here would disagree the
 * moment ops change it. `MatchSkillsService` enforces it and returns a 400; it never
 * truncates. The bounds below are anti-abuse ceilings, not the business rule.
 */
const matchSkillFields = {
  match_skill_ids: z.array(matchSkillId).min(1).max(50).optional(),
  unticked_related_ids: z.array(matchSkillId).max(200).optional(),
} as const;

/**
 * THE POSTING FIELDS A PATCH MAY UNSET (#1652).
 *
 * EVERY NAME HERE IS A NULLABLE COLUMN on `job_postings`, and that is the whole safety
 * property: `clear` can never reach a NOT NULL column because a NOT NULL column has no name
 * in this list. Note `city` IS here — `job_postings.city` is nullable — while the agency
 * contract's own list deliberately omits it, because `jobs.city` is NOT NULL. Same word,
 * different table, different answer.
 *
 * `benefits` / `requirements` are included even though an explicit `[]` already "clears"
 * them, because the two are NOT the same value: `[]` is "the poster stated no benefits" and
 * NULL is "the poster never said". Both jsonb columns have no DB default precisely so that
 * distinction survives, and the client renders them differently.
 *
 * DELIBERATELY ABSENT: `org_label`, `role_title`, `vacancy_band` and `status` (NOT NULL — a
 * posting with no role or no vacancy band is not a posting), and `match_skill_ids` /
 * `reach_skill_ids` / `unticked_related_ids`. The skill sets are NOT NULL `[]`-defaulted and
 * the reach set is server-resolved: emptying the posted skills is expressible as a normal
 * edit, and letting `clear` touch the RESOLVED set would be the Policy 10 hole again.
 */
const CLEARABLE_POSTING_FIELDS = [
  "location_label",
  "description",
  "city",
  "area",
  "pay_min",
  "pay_max",
  "pay_type",
  "min_experience_years",
  "max_experience_years",
  "shift",
  "needed_by",
  "benefits",
  "requirements",
  // Migration 0131 — nullable, so clearable: "no role picked" is a legitimate state.
  "role_kind",
  // Migration 0141 — the trade form is nullable; "the poster stated no trade fields" is a
  // legitimate state, and an edit that switches to a non-postable role must be able to
  // unset them.
  "trade_level",
  "trade_answers",
  // Migration 0201 (ADR-0071) — nullable; "the poster did not say" is a legitimate state.
  "employment_type",
] as const;
export type ClearablePostingField = (typeof CLEARABLE_POSTING_FIELDS)[number];
export { CLEARABLE_POSTING_FIELDS };

export const CreateJobPostingSchema = z
  .object({
    created_by: uuidSchema,
    org_label: orgLabel,
    role_title: roleTitle,
    location_label: locationLabel.optional(),
    description: description.optional(),
    vacancy_band: z.enum(VACANCY_BANDS).optional(),
    vacancies: vacancies.optional(),
    skills: skillsInput.optional(),
    // #1645/#1646/#1648 parity: the ops register creates the same entity the payer does,
    // so it accepts the same worker-visible content and the same match inputs. An ops
    // posting that could not carry a pay band or a reach set would be a second, thinner
    // create path — exactly the divergence that produced the original bug.
    ...postingContentFields,
    ...matchSkillFields,
  })
  .refine((o) => (o.vacancy_band !== undefined) !== (o.vacancies !== undefined), {
    message: "provide exactly one of vacancy_band or vacancies",
    path: ["vacancy_band"],
  })
  .refine(payBandOrdered, { message: "pay_max must be >= pay_min", path: ["pay_max"] })
  .refine(experienceWindowOrdered, {
    message: "max_experience_years must be >= min_experience_years",
    path: ["max_experience_years"],
  });
export type CreateJobPostingDto = z.infer<typeof CreateJobPostingSchema>;

/**
 * Payer self-serve create (ADR-0019 / ADR-0022 module 9). IDENTICAL to
 * {@link CreateJobPostingSchema} EXCEPT it has NO `created_by`: the owner/creator is
 * the verified SESSION payer (`req.payer.id`), stamped by the service — never a body
 * value (XB-A). Same "exactly one of vacancy_band | vacancies" intake rule.
 */
export const PayerCreateJobPostingSchema = z
  .object({
    org_label: orgLabel,
    role_title: roleTitle,
    location_label: locationLabel.optional(),
    description: description.optional(),
    vacancy_band: z.enum(VACANCY_BANDS).optional(),
    vacancies: vacancies.optional(),
    skills: skillsInput.optional(),
    // #1645/#1646/#1648 — the fields the payer app has been sending all along and Zod has
    // been stripping. See `postingContentFields` for why silently dropping them was a P0.
    ...postingContentFields,
    ...matchSkillFields,
  })
  .refine((o) => (o.vacancy_band !== undefined) !== (o.vacancies !== undefined), {
    message: "provide exactly one of vacancy_band or vacancies",
    path: ["vacancy_band"],
  })
  .refine(payBandOrdered, { message: "pay_max must be >= pay_min", path: ["pay_max"] })
  .refine(experienceWindowOrdered, {
    message: "max_experience_years must be >= min_experience_years",
    path: ["max_experience_years"],
  });
export type PayerCreateJobPostingDto = z.infer<typeof PayerCreateJobPostingSchema>;

/**
 * Edit a job posting and/or publish it (`draft -> open`). All free-text fields
 * and the vacancy band are optional; `status`, if present, may ONLY be `"open"`
 * (publish). Closing is a separate endpoint; any other status value is rejected
 * here. At least one field must be present.
 *
 * Vacancy may be edited EITHER as a pre-chosen `vacancy_band` OR as a raw
 * `vacancies` integer (intake-only; the service derives the band and discards the
 * number). Supplying both is ambiguous and rejected; supplying neither is fine
 * (vacancy is simply not part of this edit).
 */
export const UpdateJobPostingSchema = z
  .object({
    org_label: orgLabel.optional(),
    role_title: roleTitle.optional(),
    location_label: locationLabel.optional(),
    description: description.optional(),
    vacancy_band: z.enum(VACANCY_BANDS).optional(),
    vacancies: vacancies.optional(),
    skills: skillsInput.optional(),
    // Only "open" is a valid status transition via PATCH (publish a draft).
    status: z.literal("open").optional(),

    // The same two blocks the create schemas spread — see their definitions above. They
    // were declared inline here and NOWHERE ELSE until #1645; that asymmetry between the
    // create and update paths IS the bug this batch closes.
    ...postingContentFields,
    ...matchSkillFields,

    // #1652 — the fields a payer may UNSET. See `clearFieldSchema` for why this is a list
    // rather than an accepted `null`, and why a body that both sets and clears the same
    // field is a 400 rather than a precedence rule.
    clear: clearFieldSchema(CLEARABLE_POSTING_FIELDS),
  })
  .refine((o) => Object.values(o).some((v) => v !== undefined), {
    message: "no fields to update",
  })
  // #1652 — SET and CLEAR of the same field is a client bug, not a precedence puzzle.
  // Resolving it with a rule would mean one of the two things the payer asked for silently
  // did not happen; the 400 names the FIELD, never the value.
  .refine((o) => contradictoryClears(o as Record<string, unknown>, o.clear).length === 0, {
    message: "a field cannot be both set and cleared in one request",
    path: ["clear"],
  })
  .refine((o) => !(o.vacancy_band !== undefined && o.vacancies !== undefined), {
    message: "provide at most one of vacancy_band or vacancies",
    path: ["vacancy_band"],
  })
  // Both orderings are checked here only when BOTH ends arrive in the SAME patch; a
  // one-sided edit is validated against the STORED row in the service, which is the only
  // place that can see it.
  .refine(payBandOrdered, { message: "pay_max must be >= pay_min", path: ["pay_max"] })
  .refine(experienceWindowOrdered, {
    message: "max_experience_years must be >= min_experience_years",
    path: ["max_experience_years"],
  });
export type UpdateJobPostingDto = z.infer<typeof UpdateJobPostingSchema>;

/**
 * ADR-0071 (migration 0201) — HOW CANDIDATES ARE INTERVIEWED. ADMIN-ONLY.
 *
 * Spread into {@link AdminUpdateJobPostingSchema} and nowhere else: the company's create and
 * PATCH, the ops routes and the AI posting chat parse schemas without these keys, so Zod strips
 * them there and a company can never set them.
 *
 * `interview_address` is a real address (a walk-in or drive venue), so it does NOT run the
 * worker-visible place screen, which refuses addresses by design. It runs only `looksLikePii`'s
 * email and long-digit-run shapes, so a phone number or email cannot ride in it.
 */
const interviewAddress = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((s) => !looksLikePii(s), {
    message: "the interview address must not contain a phone number or email",
  });

/** Also spread into the admin's one-step job decision (`AudienceSetSchema`, #3117). */
export const ADMIN_INTERVIEW_FIELDS = {
  interview_mode: z.enum(JOB_INTERVIEW_MODES).optional(),
  interview_address: interviewAddress.optional(),
  interview_at: z.string().datetime({ offset: true }).optional(),
  // Clears all three interview fields together: they are one editorial act (one `interview`
  // event key). Separate from `clear`, whose list is the company's.
  clear_interview: z.literal(true).optional(),
} as const;

/**
 * The ADMIN posting edit (`AdminPostingsService`): {@link UpdateJobPostingSchema} plus the
 * interview fields. Whether an address fits the mode is checked here when both arrive together,
 * and against the STORED row in the service when only one does (the `pay_band` precedent).
 */
type InterviewInput = {
  interview_mode?: string;
  interview_address?: string;
  interview_at?: string;
  clear_interview?: true;
};

/** Set and clear of the interview in one request is a client bug, never a precedence rule. */
export function interviewNotSetAndCleared(o: InterviewInput): boolean {
  return (
    o.clear_interview === undefined ||
    (o.interview_mode === undefined &&
      o.interview_address === undefined &&
      o.interview_at === undefined)
  );
}

/** An address arriving with a `remote` mode in the same request is refused here. */
export function interviewAddressFitsMode(o: InterviewInput): boolean {
  return (
    o.interview_address === undefined ||
    o.interview_mode === undefined ||
    o.interview_mode !== "remote"
  );
}

export const INTERVIEW_SET_AND_CLEARED = "the interview cannot be both set and cleared in one request";
export const INTERVIEW_ADDRESS_NEEDS_VENUE =
  "an interview address needs a walk-in or campus drive interview";

export const AdminUpdateJobPostingSchema = UpdateJobPostingSchema.safeExtend(
  ADMIN_INTERVIEW_FIELDS,
)
  .refine(interviewNotSetAndCleared, {
    message: INTERVIEW_SET_AND_CLEARED,
    path: ["clear_interview"],
  })
  .refine(interviewAddressFitsMode, {
    message: INTERVIEW_ADDRESS_NEEDS_VENUE,
    path: ["interview_address"],
  });
export type AdminUpdateJobPostingDto = z.infer<typeof AdminUpdateJobPostingSchema>;

/**
 * #2746 — WHO SEES THE POSTING: its audience and the RVM branch / course targeting. PAYER-ONLY.
 *
 * Spread into the two COMPANY schemas below and nowhere else. The ops register and ops PATCH
 * (`/job-postings`, one shared token) parse {@link CreateJobPostingSchema} /
 * {@link UpdateJobPostingSchema}, the admin edit parses the latter, and the AI posting chat parses
 * {@link PayerCreateJobPostingSchema}: none of them can carry an audience, so Zod strips it there
 * and the posting keeps its stored audience (new postings the column default, BadaBhai workers).
 *
 * SHAPE ONLY. Whether the company may use them at all (the `job_audience` switch — off means the
 * fields are ignored, never an error), whether each id is an ACTIVE targeting option, and that
 * targeting needs an RVM audience are `PostingAudienceService`'s checks. The id shapes are the
 * Campus contract's, so one value means one thing on both sides of the link.
 */
const audienceFields = {
  audience: z.enum(JOB_POSTING_AUDIENCES).optional(),
  // `[]` = every branch / every course. Bounds mirror `job_postings_rvm_targeting_chk`.
  rvm_branch_ids: z.array(BranchIdSchema).max(50).optional(),
  rvm_course_ids: z.array(CourseIdSchema).max(100).optional(),
} as const;

/**
 * The company's create (`POST /payer/job-postings`): {@link PayerCreateJobPostingSchema} plus the
 * audience fields, with every one of its rules. `safeExtend` keeps the refinements.
 */
export const PayerCreateJobPostingWithAudienceSchema =
  PayerCreateJobPostingSchema.safeExtend(audienceFields);
export type PayerCreateJobPostingWithAudienceDto = z.infer<
  typeof PayerCreateJobPostingWithAudienceSchema
>;

/**
 * #2751 items 1 to 3 — WHICH POSTING BUTTON THE COMPANY TAPPED. PAYER PATCH ONLY, and only on the
 * publish (`status: "open"`): `posting_choice` (`free` / `free_plus_pack`) and the client it was
 * tapped on (`surface`: `web` / `app`), both or neither. SHAPE ONLY: whether the company records
 * one at all is the `posting_choice` switch (off, the fields are ignored, never an error), and the
 * job goes live whatever the choice — recording it can never fail the publish.
 */
const postingChoiceFields = {
  posting_choice: z.enum(POSTING_CHOICES).optional(),
  surface: z.enum(POSTING_SURFACES).optional(),
} as const;

/**
 * The company's PATCH (`PATCH /payer/job-postings/:id`): {@link UpdateJobPostingSchema} plus the
 * audience fields and (#2751) the posting choice. An audience-only body is a real edit ("no fields
 * to update" counts them). Not clearable through `clear`: the audience is NOT NULL, and `[]`
 * already means "every branch". The posting choice rides only on a publish, both fields together.
 */
export const PayerUpdateJobPostingSchema = UpdateJobPostingSchema.safeExtend({
  ...audienceFields,
  ...postingChoiceFields,
})
  .refine((o) => (o.posting_choice === undefined) === (o.surface === undefined), {
    message: "posting_choice and surface go together",
    path: ["posting_choice"],
  })
  .refine((o) => o.posting_choice === undefined || o.status === "open", {
    message: "posting_choice is sent only with status open (the publish)",
    path: ["posting_choice"],
  });
export type PayerUpdateJobPostingDto = z.infer<typeof PayerUpdateJobPostingSchema>;

/** The audience half of either company body, as `PostingAudienceService` reads it. */
export type PostingAudienceInput = Pick<PayerUpdateJobPostingDto, keyof typeof audienceFields>;

/**
 * Optional `?status=` filter for the list endpoint (includes `paused` — B1, and
 * `suspended` — ADR-0037 Decision 1, so ops can find the postings a payer suspension
 * froze). Enumerated EXPLICITLY rather than derived from `JOB_POSTING_STATUSES`: this is
 * request input, and a status added to the shared const for storage reasons must not
 * silently become a queryable filter value.
 */
export const ListJobPostingsQuerySchema = z.object({
  status: z.enum(["draft", "open", "paused", "suspended", "closed"]).optional(),
});
export type ListJobPostingsQueryDto = z.infer<typeof ListJobPostingsQuerySchema>;
