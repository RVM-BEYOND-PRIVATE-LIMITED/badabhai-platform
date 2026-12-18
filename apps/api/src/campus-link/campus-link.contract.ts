import { z } from "zod";
import { VACANCY_BANDS } from "@badabhai/types";
import type { JobInterviewMode, JobPayType, JobShift } from "@badabhai/db";
import { isCanonicalUuid } from "../common/uuid";
import {
  hasForbiddenIdCharacter,
  hasForbiddenLabelCharacter,
  hasForbiddenTextCharacter,
  hasVisibleCharacter,
  normaliseTextLayout,
} from "./campus-characters";

/**
 * THE CAMPUS LINK CONTRACT, v1 (#2752 item 1): every route BadaBhai Campus calls under
 * `/internal/campus/v1`, as zod schemas. BadaBhai publishes these; Campus's
 * `lib/integrations/contracts/badabhai.ts` follows them. The prose version, with examples and
 * the decisions behind each shape, is `docs/api/campus-link-v1-api-reference.md`.
 *
 * REQUESTS ARE STRICT, RESPONSES ARE OPEN. A request body with an unknown key is a 400: a caller
 * that sends a field we do not read is a caller whose intent we would silently ignore. A
 * response may gain fields in a later release without a version bump, so a client must ignore
 * keys it does not know; removing or retyping a field is a v2.
 *
 * ONE DIRECTION. Campus calls BadaBhai for everything here, including the status of its
 * applications (the `GET applications` feed): BadaBhai holds no Campus credential for these
 * routes and pushes nothing. The one call the other way, the short-lived résumé link, is #2747's.
 */

export const CAMPUS_LINK_BASE_PATH = "internal/campus/v1";

/** Campus's service token. The same header RVM's Student API takes (Scheduler_Backend#162). */
export const CAMPUS_SERVICE_TOKEN_HEADER = "x-service-token";

/** Required on every POST, PUT and DELETE. */
export const CAMPUS_IDEMPOTENCY_KEY_HEADER = "idempotency-key";

/** Set on every authenticated answer: the id of this call's `audit_logs` row, for correlation. */
export const CAMPUS_CALL_ID_HEADER = "x-campus-call-id";

/** The `error.code` values a Campus route answers with. A 404 carries none: it is neutral. */
export const CAMPUS_ERROR_CODES = [
  "ADDRESS_NOT_ALLOWED",
  "UNAUTHENTICATED",
  "RATE_LIMITED",
  "VALIDATION_FAILED",
  "IDEMPOTENCY_KEY_REQUIRED",
  "EXTERNAL_REF_CONFLICT",
  "POSTING_NOT_OPEN",
  "POSTING_NOT_APPROVED",
  "AUDIENCE_EXCLUDES_RVM",
  "STUDENT_NOT_AVAILABLE",
  "RVM_UNAVAILABLE",
  /**
   * #2746: the posting changed after the reviewer saw it: its `content_hash` moved, or its review
   * went back to pending (a company edit) after the decision was made. Nothing was stored;
   * re-fetch the posting and re-review it.
   */
  "POSTING_CHANGED",
  /**
   * #2746: a newer decision (`decided_at`) or list (`as_of`) is already held, or one at the same
   * instant that differs. Nothing was stored; do not retry this body, and do not re-review: the
   * newer decision stands.
   */
  "DECISION_SUPERSEDED",
  // #2752 item 5 (owner decision 2026-11-14): the phone is a BadaBhai company Campus did not create.
  "COMPANY_NOT_CAMPUS_CREATED",
  // A retry of POST job-postings with the same key while the first is still running.
  "REQUEST_IN_PROGRESS",
  /**
   * #2746: the drive request's status does not allow this decision (declined, completed and
   * cancelled are final; `completed` needs `scheduled` first and its day). The body carries the
   * `status`.
   */
  "DECISION_NOT_ALLOWED",
  /**
   * #2746 (owner ruling R2, 14 Nov 2026): the drive request's company is withdrawn from Campus: its
   * verification or GSTIN was removed, or its account is suspended or archived. Nothing stored;
   * the request can be decided again once the company is reinstated.
   */
  "COMPANY_WITHDRAWN",
  /**
   * #2778: `PUT waivers` asked for a waiver that is already in force with ANOTHER end date (or none
   * where one was sent, or the reverse). Nothing was stored; clear it, then set it again.
   */
  "WAIVER_END_DATE_DIFFERS",
] as const;
export type CampusErrorCode = (typeof CAMPUS_ERROR_CODES)[number];

/**
 * #2746 — how far AHEAD of BadaBhai's clock a Campus `decided_at` / `as_of` may be. Further ahead
 * is 400 `VALIDATION_FAILED`: a time from the future would outrank every later decision, and a
 * Campus clock that far ahead would lock out corrections for that long.
 */
export const CAMPUS_MAX_CLOCK_SKEW_MS = 60 * 1000;

/**
 * #2746 — the tolerance of the review's RESET FLOOR: a review row that went back to pending (a
 * company edit's reset) refuses a decision dated more than this before it went back, with 409
 * `POSTING_CHANGED` (re-fetch and re-review). It covers Campus's clock running BEHIND BadaBhai's
 * plus the decision's delivery delay, so a Campus clock a few minutes slow cannot lock a posting
 * out of review. Separate from {@link CAMPUS_MAX_CLOCK_SKEW_MS}, which bounds running ahead.
 */
export const CAMPUS_RESET_FLOOR_TOLERANCE_MS = 10 * 60 * 1000;

/**
 * #2746 — the earliest `decided_at` / `as_of` BadaBhai accepts: before the link existed, so no
 * real decision is older. Earlier is 400 `VALIDATION_FAILED` (a year-0000 time parses in
 * JavaScript but not as a Postgres `timestamptz`).
 */
export const CAMPUS_EARLIEST_DECISION_TIME = "2026-01-01T00:00:00.000Z";

// ─── Primitives ──────────────────────────────────────────────────────────────

/** Same charset and band Campus writes (its outbox row id), so one value can serve as both. */
export const CampusIdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{8,200}$/);

/** A Campus-side id BadaBhai stores verbatim: an application id, a grant id, a consent id. */
export const CampusExternalRefSchema = CampusIdempotencyKeySchema;

/**
 * The hand-off token's `sub`: the Student API account uuid. Text up to 128 characters on both
 * sides; the uuid shape check is one refine, so relaxing it is a one-line change. Lower-cased,
 * because the uuid check ignores case and the stored reference is unique as written.
 */
export const StudentRefSchema = z
  .string()
  .max(128)
  .refine(isCanonicalUuid, "must be a uuid")
  .transform((ref) => ref.toLowerCase());

/** A Campus staff member (reviewer or poster). Stored as a reference, never resolved here. */
export const StaffRefSchema = z.string().max(128).refine(isCanonicalUuid, "must be a uuid");

/** Ten digits starting 6 to 9. BadaBhai hashes it as +91 E.164, the form every row is keyed on. */
export const Phone10Schema = z.string().regex(/^[6-9]\d{9}$/);

/** An RVM location id: the same number as Campus's `allowed_location_ids`. */
export const BranchIdSchema = z.number().int().positive();

/**
 * A Scheduler course id. Matching happens on the id once the Student API returns one. Trimmed;
 * no control, format, surrogate, private-use, unassigned or separator character, except a plain
 * ASCII space inside the id (`hasForbiddenIdCharacter`, `./campus-characters`). A NUL would reach
 * Postgres and fail the row (22021); a lone surrogate is rewritten to U+FFFD by the driver, so two
 * distinct ids would collapse into one key. Deliberately no charset beyond that: the Scheduler's
 * id format is not confirmed.
 */
export const CourseIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(
    (id) => !hasForbiddenIdCharacter(id),
    "no control, format, separator (but a plain space), surrogate, private-use or unassigned characters",
  );

/**
 * The largest UTC offset a Campus time may carry: ±14:00, the widest real one (UTC+14, Line
 * Islands). zod and V8 accept up to ±23:59, but Postgres refuses past ±15:59 (22009, a 500), so a
 * wider offset is a 400 here, on every Campus time field (`decided_at`, `as_of`, `changed_since`,
 * `applied_at` and every `changed_at`).
 */
const MAX_OFFSET_MINUTES = 14 * 60;

/** The offset of an ISO 8601 time, in minutes: `Z` is 0; `±HH`, `±HHMM` and `±HH:MM` are read. */
function offsetMinutes(value: string): number {
  const match = /([+-])(\d{2})(?::?(\d{2}))?$/.exec(value);
  if (match === null) return 0;
  return Number(match[2]) * 60 + Number(match[3] ?? "0");
}

const IsoDateTime = z
  .string()
  .datetime({ offset: true })
  .refine(
    (value) => offsetMinutes(value) <= MAX_OFFSET_MINUTES,
    "the UTC offset must be within +14:00 and -14:00",
  );
const Id = z.string().uuid();

/**
 * #2746 — what a review decision is FOR: the sha256 (lower-case hex) of every field an RVM student
 * sees, computed by BadaBhai (`postingReviewContentHash`). The feed exposes it, the review echoes
 * it; Campus never computes it. Opaque: it changes whenever the posting's student-visible content
 * does, and when BadaBhai changes what the hash covers.
 */
export const ContentHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const POSTING_AUDIENCES = ["rvm_students", "both"] as const;
export const REVIEW_STATES = ["pending", "approved", "rejected"] as const;
const PAY_TYPES = ["in_hand", "gross", "ctc"] as const satisfies readonly JobPayType[];
const SHIFTS = ["day", "night", "rotational"] as const satisfies readonly JobShift[];
/** ADR-0071 — how candidates are interviewed; `campus_drive` is the campus drive. Admin-set. */
const INTERVIEW_MODES = [
  "walk_in",
  "campus_drive",
  "remote",
] as const satisfies readonly JobInterviewMode[];

/**
 * An application's stage as Campus sees it. `new`, `shortlist` and `passed` exist today; `selected`
 * and `hired` arrive with #2747 and `withdrawn` with the DELETE below. Campus maps `passed` to its
 * own `rejected`.
 */
export const CAMPUS_APPLICATION_STAGES = [
  "new",
  "shortlist",
  "selected",
  "hired",
  "passed",
  "withdrawn",
] as const;

const PageLimit = z.coerce.number().int().min(1).max(200).default(100);
const Cursor = z.string().min(1).max(512);

// ─── GET ping ────────────────────────────────────────────────────────────────

/** Proves the token, the address and the flag. Read-only; audited like every call. */
export const CampusPingResponseSchema = z.object({ ok: z.literal(true), call_id: Id });

// ─── GET job-postings ────────────────────────────────────────────────────────

export const CampusPostingsQuerySchema = z.strictObject({
  review_state: z.enum(REVIEW_STATES).optional(),
  branch_id: z.coerce.number().int().positive().optional(),
  course_id: CourseIdSchema.optional(),
  /** Postings changed at or after this instant, closed ones included, so Campus sees a close. */
  changed_since: IsoDateTime.optional(),
  cursor: Cursor.optional(),
  limit: PageLimit,
});

export const CampusPostingSchema = z.object({
  id: Id,
  /**
   * `name` is the company's display label, the one students see on Campus today.
   *
   * `logo_updated_at` (#3115, additive): when the company's logo last changed, or null when it has
   * none. The logo itself is NOT in the feed: Campus asks `GET companies/:company_id/logo` for a
   * short-lived link each time it shows it (the bucket is private, and a stored link would expire).
   * Use the time as a cache key. A logo change also moves the posting's `changed_at`.
   */
  company: z.object({ id: Id, name: z.string(), logo_updated_at: IsoDateTime.nullable() }),
  title: z.string(),
  description: z.string().nullable(),
  location: z.object({
    label: z.string().nullable(),
    city: z.string().nullable(),
    state: z.string().nullable(),
    area: z.string().nullable(),
  }),
  pay: z.object({
    min: z.number().int().nullable(),
    max: z.number().int().nullable(),
    type: z.enum(PAY_TYPES).nullable(),
  }),
  vacancy_band: z.enum(VACANCY_BANDS),
  shift: z.enum(SHIFTS).nullable(),
  experience_years: z.object({
    min: z.number().int().nullable(),
    max: z.number().int().nullable(),
  }),
  requirements: z.array(z.string()),
  benefits: z.array(z.string()),
  /**
   * ADR-0071 (#3113 / #3115, additive): how candidates are interviewed, set by a BadaBhai admin.
   * `campus_drive` is the campus drive. `address` only with `walk_in` / `campus_drive`. Every part
   * may be null (not set). Admin-set, so not in `content_hash`: no company edit can move it.
   */
  interview: z.object({
    mode: z.enum(INTERVIEW_MODES).nullable(),
    address: z.string().nullable(),
    at: IsoDateTime.nullable(),
  }),
  /** `open` takes applications (once approved); everything else is `closed` to Campus. */
  status: z.enum(["open", "closed"]),
  audience: z.enum(POSTING_AUDIENCES),
  /** Empty means every branch. */
  branch_ids: z.array(BranchIdSchema),
  /** Empty means every course. The name is for display and for matching until ids are shared. */
  courses: z.array(z.object({ id: CourseIdSchema, name: z.string() })),
  review_state: z.enum(REVIEW_STATES),
  /** A feed position, not a version: upsert by `id`, as a repeated value can carry a newer state. */
  changed_at: IsoDateTime,
  /**
   * The hash of the content above, as of this read (#2746, owner decision 2026-11-14). Send it back
   * unchanged on `PUT job-postings/:id/review`: a decision counts only for the content its reviewer
   * saw, and a posting that changed since answers 409 `POSTING_CHANGED`.
   */
  content_hash: ContentHashSchema,
});

export const CampusPostingPageSchema = z.object({
  postings: z.array(CampusPostingSchema),
  next_cursor: Cursor.nullable(),
});

// ─── PUT job-postings/:id/review ─────────────────────────────────────────────

/**
 * A narrowed branch or course list replaces the posting's own, for RVM students only. Non-empty
 * when sent: an empty list means "every branch", so it would widen, not narrow (the database's
 * `jpir_narrowing_chk` holds the same line).
 */
export const CampusReviewBodySchema = z.strictObject({
  state: z.enum(["approved", "rejected"]),
  reviewer_ref: StaffRefSchema,
  branch_ids: z.array(BranchIdSchema).min(1).max(50).optional(),
  course_ids: z.array(CourseIdSchema).min(1).max(100).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
  /**
   * REQUIRED (owner decision 2026-11-14): the posting's `content_hash` from the feed read the
   * reviewer decided on. BadaBhai compares it with the posting's hash under a row lock; a mismatch
   * is 409 `POSTING_CHANGED` and stores nothing, so an approval never lands on content nobody saw.
   */
  content_hash: ContentHashSchema,
  /**
   * REQUIRED (owner decision 2026-11-14): when the reviewer decided, by Campus's clock. The row
   * keeps the newest decision only: a decision older than the one held, or one at the same
   * instant that differs, is 409 `DECISION_SUPERSEDED`; the same decision again is a replay. On a
   * review that went back to pending (a company edit), one dated more than
   * `CAMPUS_RESET_FLOOR_TOLERANCE_MS` before it went back is 409 `POSTING_CHANGED`. Before
   * `CAMPUS_EARLIEST_DECISION_TIME`, or more than `CAMPUS_MAX_CLOCK_SKEW_MS` ahead of BadaBhai's
   * clock, is 400 `VALIDATION_FAILED`.
   */
  decided_at: IsoDateTime,
});

export const CampusReviewResponseSchema = z.object({
  posting_id: Id,
  review_state: z.enum(REVIEW_STATES),
  /** The decision's `decided_at`, echoed: BadaBhai stores Campus's decision time as the review time. */
  reviewed_at: IsoDateTime,
});

// ─── PUT targeting-options (#2746) ───────────────────────────────────────────

/**
 * The bounds of one targeting list. Chosen so the LARGEST valid body, in plain UTF-8, fits the
 * api's 100 kB JSON limit (Express's default): 50 branches (the most a posting may target) and
 * 100 courses (likewise), each label up to 150 characters, each course id up to 64. Every Indian
 * script character is 3 bytes, so the worst case is about 90 kB. `rto_label_chk` allows 200; the
 * body stops at 150 for the size bound.
 */
export const CAMPUS_TARGETING_LIMITS = {
  branches: 50,
  courses: 100,
  labelLength: 150,
  /** `rvm_targeting_options.ref` holds a branch id as at most ten digits (`rto_branch_ref_chk`). */
  maxBranchId: 9_999_999_999,
} as const;

/**
 * A place or course name as companies see it: reference data, never personal data (`rto_label_chk`).
 * Shown verbatim, so no control, format, surrogate, private-use, unassigned, line or paragraph
 * separator character, except ZWNJ / ZWJ, which Indic spellings need (`hasForbiddenLabelCharacter`).
 * Spaces are allowed.
 */
const TargetingLabelSchema = campusLabel(CAMPUS_TARGETING_LIMITS.labelLength);

/**
 * A one-line text a company or a student reads, under the label rule above, with at least one
 * visible character (joiners and spaces alone pass the character rule yet render blank).
 */
function campusLabel(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (label) => !hasForbiddenLabelCharacter(label),
      "no control, format (but ZWNJ/ZWJ), surrogate, private-use, unassigned or line-separator characters",
    )
    .refine(hasVisibleCharacter, "at least one visible character");
}

const TargetingBranchSchema = z.strictObject({
  id: BranchIdSchema.max(CAMPUS_TARGETING_LIMITS.maxBranchId),
  name: TargetingLabelSchema,
});

/** The course id is the shared `CourseIdSchema`, so a review narrowing and an option agree. */
const TargetingCourseSchema = z.strictObject({
  id: CourseIdSchema,
  name: TargetingLabelSchema,
});

/** True when no two entries share an id. */
function idsUnique(entries: readonly { id: number | string }[]): boolean {
  return new Set(entries.map((e) => e.id)).size === entries.length;
}

/**
 * THE WHOLE CURRENT LIST of branches and courses a company may target. Campus sends every option
 * it offers, each time; the position in its list is the order companies see. An option BadaBhai
 * holds that is not in the list is marked inactive, never deleted, because postings hold the refs.
 * Both lists are required and NON-EMPTY (an applied list must stamp at least one row, the
 * high-water mark below; to retire an option, leave it out of a list that still names another);
 * an id appears at most once in its list.
 *
 * `as_of` (REQUIRED): when Campus read this list, by its clock. A list is applied only when it is
 * newer than the last one applied; an older or same-instant list that differs from what is held is
 * 409 `DECISION_SUPERSEDED`, so a late retry never puts back an option Campus has since removed.
 * Before `CAMPUS_EARLIEST_DECISION_TIME`, or more than `CAMPUS_MAX_CLOCK_SKEW_MS` ahead of
 * BadaBhai's clock, is 400 `VALIDATION_FAILED`.
 */
export const CampusTargetingOptionsBodySchema = z.strictObject({
  branches: z
    .array(TargetingBranchSchema)
    .min(1)
    .max(CAMPUS_TARGETING_LIMITS.branches)
    .refine(idsUnique, "each branch id at most once"),
  courses: z
    .array(TargetingCourseSchema)
    .min(1)
    .max(CAMPUS_TARGETING_LIMITS.courses)
    .refine(idsUnique, "each course id at most once"),
  as_of: IsoDateTime,
});

/** What one kind's replacement did. `listed` is the number now active. */
export const CampusTargetingOptionCountsSchema = z.object({
  listed: z.number().int().min(0),
  added: z.number().int().min(0),
  /** Label or order changed, or the option came back after being inactive. */
  updated: z.number().int().min(0),
  /** Left the list: inactive now, kept for the postings that target it. */
  deactivated: z.number().int().min(0),
});

export const CampusTargetingOptionsResponseSchema = z.object({
  branches: CampusTargetingOptionCountsSchema,
  courses: CampusTargetingOptionCountsSchema,
});

// ─── POST job-postings (the placement team posts for a company) ──────────────

// The texts companies and students read follow `./campus-characters` (#2746 PR 5's rules): a name
// or a title cannot hide a bidi override or a zero-width character.
export const CampusPostForCompanyBodySchema = z.strictObject({
  /**
   * A company Campus created with this phone, or a new pending one its owner activates by code.
   * A phone that is a BadaBhai company Campus did NOT create is refused (`COMPANY_NOT_CAMPUS_CREATED`;
   * owner decision 2026-11-14 on the security review): a Campus token never publishes in another
   * employer's name.
   */
  company: z.strictObject({
    phone: Phone10Schema,
    name: campusLabel(200),
  }),
  title: campusLabel(200),
  /** Several lines; a CR LF or a tab is normalised, any other hidden character refused. */
  description: z
    .string()
    .trim()
    .max(20_000)
    .transform(normaliseTextLayout)
    .refine(
      (text) => !hasForbiddenTextCharacter(text),
      "no control (but a line end or tab), format (but ZWNJ/ZWJ), surrogate, private-use, unassigned or line-separator characters",
    ),
  city: campusLabel(100),
  state: campusLabel(100).optional(),
  location_label: campusLabel(300).optional(),
  /** Stored as the matching `vacancy_band`. */
  openings: z.number().int().min(1).max(1000),
  pay: z
    .strictObject({
      min: z.number().int().min(0).optional(),
      max: z.number().int().min(0).optional(),
      type: z.enum(PAY_TYPES),
    })
    .refine((p) => p.min === undefined || p.max === undefined || p.max >= p.min, {
      message: "max must be at least min",
      path: ["max"],
    })
    .optional(),
  branch_ids: z.array(BranchIdSchema).max(50),
  course_ids: z.array(CourseIdSchema).max(100),
  staff_ref: StaffRefSchema,
});

/**
 * The posting waits for the BadaBhai admin's decision (#3117, 3 Dec 2026): `staff_ref` is recorded
 * as who made it, never as an approval. `review_state` is the posting's real review state, read
 * exactly as the feed reads it (#3285 step 2, owner ruling 17 Dec 2026), so a new posting answers
 * `pending`. Its audience is `both` (#2891): it reaches BadaBhai workers only after a BadaBhai
 * admin turns its worker visibility on, and that decision never changes its review state.
 */
export const CampusPostForCompanyResponseSchema = z.object({
  posting_id: Id,
  company_id: Id,
  company_created: z.boolean(),
  review_state: z.enum(REVIEW_STATES),
});

// ─── GET companies ───────────────────────────────────────────────────────────

export const CampusCompanyQuerySchema = z.strictObject({ phone: Phone10Schema });

/** #3115 — `GET companies/:company_id/logo`: a company that has a posting for RVM students. */
export const CampusCompanyLogoParamsSchema = z.strictObject({ company_id: Id });

/**
 * #3115 — a short-lived link to the company's logo, or `logo_url: null` when it has none (or logos
 * are not switched on). Fetch it when showing the logo; never store the link.
 */
export const CampusCompanyLogoResponseSchema = z.object({
  logo_url: z.string().url().nullable(),
  expires_in: z.number().int().positive().nullable(),
  logo_updated_at: IsoDateTime.nullable(),
});

export const CampusCompanyResponseSchema = z.object({
  company: z.object({ id: Id, name: z.string(), status: z.enum(["active", "pending"]) }).nullable(),
});

// ─── POST / GET / DELETE applications ────────────────────────────────────────

/**
 * Idempotent on `external_ref` (the Campus application id), for good: the same ref again answers
 * the row it made. The same ref with a different posting or student is EXTERNAL_REF_CONFLICT.
 * BadaBhai reads the student's fields from RVM itself, so nothing about him travels here, except
 * (#3227, ADR-0073, additive and optional) his email: RVM's Student API does not return one, and an
 * online interview invite needs it. It is stored encrypted and used for nothing else.
 */
export const CampusApplyBodySchema = z.strictObject({
  external_ref: CampusExternalRefSchema,
  posting_id: Id,
  student_ref: StudentRefSchema,
  /** #3227 — the student's email, for online interview invites only. Optional; never echoed. */
  student_email: z.string().trim().email().max(254).optional(),
  /**
   * Kept as information only. BadaBhai orders and dates applications by its own clock. Stored, so
   * not before `CAMPUS_EARLIEST_DECISION_TIME` (a year-0000 time would fail the `timestamptz` cast).
   */
  applied_at: IsoDateTime.refine(
    (value) => Date.parse(value) >= Date.parse(CAMPUS_EARLIEST_DECISION_TIME),
    `not before ${CAMPUS_EARLIEST_DECISION_TIME}`,
  ).optional(),
});

export const CampusApplicationSchema = z.object({
  application_id: Id,
  external_ref: CampusExternalRefSchema,
  posting_id: Id,
  student_ref: StudentRefSchema,
  stage: z.enum(CAMPUS_APPLICATION_STAGES),
  /** A feed position, not a version: upsert by `application_id`, as with the posting feed. */
  changed_at: IsoDateTime,
});

/** The status feed Campus polls instead of receiving a push. */
export const CampusApplicationsQuerySchema = z.strictObject({
  changed_since: IsoDateTime.optional(),
  cursor: Cursor.optional(),
  limit: PageLimit,
});

export const CampusApplicationPageSchema = z.object({
  applications: z.array(CampusApplicationSchema),
  next_cursor: Cursor.nullable(),
});

// ─── PUT / DELETE search-grants/:grant_ref ───────────────────────────────────

/**
 * After the student's own yes, read from RVM by `consent_ref` before the grant is stored. The
 * consent RVM returns must name this same `student_ref` and this same company; any mismatch is
 * STUDENT_NOT_AVAILABLE and no row, so one consent can never be replayed for another company.
 */
export const CampusSearchGrantBodySchema = z.strictObject({
  company_id: Id,
  student_ref: StudentRefSchema,
  consent_ref: CampusExternalRefSchema,
});

export const CampusSearchGrantSchema = z.object({
  grant_ref: CampusExternalRefSchema,
  company_id: Id,
  student_ref: StudentRefSchema,
  state: z.enum(["active", "revoked"]),
  changed_at: IsoDateTime,
});

// ─── PUT / GET waivers (#2750 item 5) ────────────────────────────────────────

/** Who a waiver frees: every RVM applicant of one company, or the RVM applicants of one job. */
export const CAMPUS_WAIVER_SCOPES = ["company", "job"] as const;

/**
 * #2778 — a waiver's last day: `YYYY-MM-DD`, a day that exists (2026-02-30 is refused). Whether it
 * is today or later (India time) is checked by the service. The admin route shares it.
 */
export const WaiverEndDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
  .refine(isRealCalendarDate, "not a valid date");

/**
 * The placement team's switch (#2750 item 5, Campus #154 item 9): set (`active: true`) or clear
 * (`active: false`) the waiver of the contact cost for ONE company or ONE job. Under the credit
 * rules a waived company opens an RVM student who applied to it (to the waived job, for a job
 * waiver) for no credit; everyone else still pays.
 *
 * Idempotent BY STATE, not by key: setting an active waiver again, or clearing a cleared one,
 * stores nothing and answers `changed: false` with the waiver as it stands. A new reason needs a
 * clear and a new set. `posting_id` is required for a job waiver and refused for a company waiver;
 * the posting must be this company's (else the neutral 404, like an unknown company).
 *
 * `staff_label` is the staff member's name, stored ENCRYPTED and shown only on these routes and
 * BadaBhai's admin console. `reason` is the staff member's own words (up to 500 characters).
 *
 * #2778 `ends_on` (optional, with `active: true` only): the LAST DAY (`YYYY-MM-DD`, India time) the
 * new waiver applies, today or later; from the next day the normal contact cost applies again.
 * Absent: the waiver runs until cleared. Accepted only once BadaBhai switches end dates on (before
 * that, 400 `VALIDATION_FAILED`). A waiver already in force with another end date answers 409
 * `WAIVER_END_DATE_DIFFERS`: clear it and set it again.
 */
export const CampusWaiverBodySchema = z
  .strictObject({
    scope: z.enum(CAMPUS_WAIVER_SCOPES),
    company_id: Id,
    posting_id: Id.optional(),
    active: z.boolean(),
    staff_ref: StaffRefSchema,
    staff_label: campusLabel(120),
    reason: campusLabel(500),
    ends_on: WaiverEndDateSchema.optional(),
  })
  .refine((b) => (b.scope === "job") === (b.posting_id !== undefined), {
    message: "posting_id is required for a job waiver and refused for a company waiver",
    path: ["posting_id"],
  })
  .refine((b) => b.active || b.ends_on === undefined, {
    message: "ends_on is only sent with active: true",
    path: ["ends_on"],
  });

/** One waiver: who set it and why, whether it still stands, and how many opens it paid for. */
export const CampusWaiverSchema = z.object({
  waiver_id: Id,
  scope: z.enum(CAMPUS_WAIVER_SCOPES),
  company_id: Id,
  posting_id: Id.nullable(),
  active: z.boolean(),
  /** `admin` when a BadaBhai super admin set it from the admin console. */
  source: z.enum(["campus", "admin"]),
  set_by_ref: z.string(),
  /** Null when the name cannot be shown (an admin with no stored name). */
  set_by_label: z.string().nullable(),
  reason: z.string(),
  set_at: IsoDateTime,
  cleared_at: IsoDateTime.nullable(),
  cleared_by_ref: z.string().nullable(),
  cleared_by_label: z.string().nullable(),
  clear_reason: z.string().nullable(),
  /** Contacts this waiver made free so far ("contacts opened under it", Campus #159 item 6). */
  waived_opens: z.number().int().min(0),
  /** #2778: the last day it applies (`YYYY-MM-DD`, India time); null when it runs until cleared. */
  ends_on: z.string().nullable(),
  /** #2778: its last day has passed; it frees nobody, though `active` stays true until cleared. */
  ended: z.boolean(),
});

/**
 * The scope's state after the call. `waiver` is the active waiver (on), the one just cleared or
 * the newest one of the scope (off), or null when the scope never had one.
 */
export const CampusWaiverResponseSchema = z.object({
  active: z.boolean(),
  changed: z.boolean(),
  waiver: CampusWaiverSchema.nullable(),
});

/** "Waivers in force" (Campus #159 item 6): active waivers, newest first; one company's if named. */
export const CampusWaiversQuerySchema = z.strictObject({
  company_id: Id.optional(),
  cursor: Cursor.optional(),
  limit: PageLimit,
});

export const CampusWaiverPageSchema = z.object({
  waivers: z.array(CampusWaiverSchema),
  next_cursor: Cursor.nullable(),
});

// ─── DELETE students/:student_ref ────────────────────────────────────────────

export const CampusUnlinkResponseSchema = z.object({
  student_ref: StudentRefSchema,
  state: z.literal("unlinked"),
});

// ─── GET drive-requests, POST drive-requests/:id/decision (#2746) ───────────

/**
 * A campus-drive request's status (`campus_drive_requests.status`, `cdr_status_chk`). `requested`
 * is open; `scheduled` is open and dated; `declined`, `completed` and `cancelled` are final.
 */
export const CAMPUS_DRIVE_REQUEST_STATUSES = [
  "requested",
  "scheduled",
  "declined",
  "completed",
  "cancelled",
] as const;

/** What the placement team may decide. `cancelled` is the company's alone. */
export const CAMPUS_DRIVE_DECISIONS = ["scheduled", "declined", "completed"] as const;

/** True when `s` (already `YYYY-MM-DD`) names a day that exists, in year 1 or later. */
function isRealCalendarDate(s: string): boolean {
  const ms = Date.parse(`${s}T00:00:00.000Z`);
  if (Number.isNaN(ms) || Number(s.slice(0, 4)) < 1) return false;
  return new Date(ms).toISOString().slice(0, 10) === s;
}

/**
 * A calendar date as Postgres `date` stores it: `YYYY-MM-DD`, a day that exists (2026-02-30 is
 * refused, never rolled over), year 1 or later (Postgres has no year 0).
 */
export const CampusDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
  .refine(isRealCalendarDate, "not a valid date");

/**
 * Campus's id for the drive it created: `cdr_refs_chk`'s charset, so never a name or an email.
 * ASCII letters, digits and `. _ : -` only, which is stricter than the shared id rule
 * (`hasForbiddenIdCharacter`, `./campus-characters`): no space, no format or hidden character.
 */
export const CampusDriveRefSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);

/**
 * The drive-request feed: EVERY request (no rollout filter, owner ruling R1). Ordered by
 * `changed_at`, then id. `changed_since` returns requests changed at or after the instant; an
 * instant before `CAMPUS_EARLIEST_DECISION_TIME` (the epoch, year 0000) is read as that floor, not
 * refused. Poll with the largest `changed_at` you processed MINUS TWO MINUTES, because a write
 * commits a moment after it is stamped, and apply every item read in the overlap window, upserting
 * by id; a repeated id and changed_at may carry a newer state. Follow `next_cursor` until it is
 * `null`. #2811: a deleted request comes back in the page's `erased` list (not as an item), in the
 * same order and under the same `changed_since` and cursor; `status` does not filter it.
 */
export const CampusDriveRequestsQuerySchema = z.strictObject({
  status: z.enum(CAMPUS_DRIVE_REQUEST_STATUSES).optional(),
  changed_since: IsoDateTime.optional(),
  cursor: Cursor.optional(),
  limit: PageLimit,
});

export const CampusDriveRequestSchema = z.object({
  id: Id,
  /** `name` is the company's display name, so the placement team knows who is asking. */
  company: z.object({ id: Id, name: z.string() }),
  /**
   * Owner ruling R2: the company is withdrawn from Campus (verification or GSTIN removed, account
   * suspended or archived). The item then KEEPS every field but two: `id`, `status`, `company`
   * (id and display name), `job_posting_id`, `branch_ids`, the preferred dates, `openings`,
   * `scheduled_on`, `campus_drive_ref`, `decided_at`, `decided_by_ref`, `reason`, `is_test` and the
   * times; it DROPS `contact` and `roles_note` (both `null`). A decision is 409
   * `COMPANY_WITHDRAWN`. Back to `false`, with the full item, once the company is reinstated.
   */
  company_withdrawn: z.boolean(),
  /** One of the company's own postings, as context for the roles. Not necessarily for RVM. */
  job_posting_id: Id.nullable(),
  /** RVM location ids the company prefers. Empty means any branch. */
  branch_ids: z.array(BranchIdSchema),
  preferred_from: CampusDateSchema,
  preferred_to: CampusDateSchema,
  openings: z.number().int(),
  /** The company's own words about the roles, as written (hidden characters removed). */
  roles_note: z.string().nullable(),
  /**
   * The company's contact person for the drive, decrypted for the placement team to call. `phone`
   * is E.164 (`+919876543210`). `null` once erased (DPDP request, or the login that entered it was
   * deleted); the request itself stays.
   */
  contact: z.object({ name: z.string(), phone: z.string() }).nullable(),
  status: z.enum(CAMPUS_DRIVE_REQUEST_STATUSES),
  /** The drive's date: set while `scheduled` and kept on `completed`. */
  scheduled_on: CampusDateSchema.nullable(),
  /** Campus's drive id, as sent with `scheduled`. */
  campus_drive_ref: CampusDriveRefSchema.nullable(),
  /** The latest decision's time, by Campus's clock: the instant Campus sent, in UTC. */
  decided_at: IsoDateTime.nullable(),
  decided_by_ref: StaffRefSchema.nullable(),
  /** The latest decision's note, as BadaBhai stored it (and the company sees it). */
  reason: z.string().nullable(),
  /** A test company's request (`payers.is_test_account`). Listed like any other: filter on it. */
  is_test: z.boolean(),
  requested_at: IsoDateTime,
  cancelled_at: IsoDateTime.nullable(),
  /**
   * When BadaBhai last wrote the request, microsecond UTC, by the database's clock: its own writes,
   * and the re-stamp every writer of its company's standing runs in its own transaction (a
   * withdrawal or a reinstatement moves it). The feed's order, filter and cursor. The standing and
   * the company name are read with the item.
   */
  changed_at: IsoDateTime,
});

/**
 * #2811 — A DRIVE REQUEST THAT NO LONGER EXISTS (a tombstone). Written by the database in the
 * transaction that deleted the request, whatever deleted it: a company delete (its requests go with
 * its account), or any other delete. Campus MUST DELETE ITS COPY of the request with this `id`,
 * the contact person's name and phone included. An erasure is final: BadaBhai keeps nothing else
 * about the request (no company, no contact), and no later page serves the id as an item.
 */
export const CampusDriveRequestErasureSchema = z.object({
  /** The deleted request's `id`, as the feed served it. */
  id: Id,
  /**
   * When BadaBhai deleted it, microsecond UTC, by the database's clock: the same clock, order,
   * `changed_since` filter and cursor as an item's `changed_at`.
   */
  erased_at: IsoDateTime,
});

/**
 * One page of the feed. `drive_requests` and `erased` are ONE stream in `(changed_at | erased_at,
 * id)` order, split by kind; `next_cursor` follows both, and `limit` counts both. `erased` is
 * served whatever `status` asks (an erasure has no status). Apply `erased` AFTER `drive_requests`:
 * a request deleted while the page was read can appear in both, and the erasure wins. Read with the
 * same overlap rule as the items (`changed_since` = the newest `changed_at` or `erased_at` processed
 * MINUS TWO MINUTES).
 */
export const CampusDriveRequestPageSchema = z.object({
  drive_requests: z.array(CampusDriveRequestSchema),
  erased: z.array(CampusDriveRequestErasureSchema),
  next_cursor: Cursor.nullable(),
});

/** The fields every decision carries. */
const driveDecisionShared = {
  decided_by_ref: StaffRefSchema,
  /**
   * When the placement team decided, by Campus's clock. The NEWEST decision wins: an older one, or
   * one at the same instant with any other field different, is 409 `DECISION_SUPERSEDED`; the same
   * decision again is a replay (200, nothing written) while that decision is still the request's
   * state. Before `CAMPUS_EARLIEST_DECISION_TIME` or more than `CAMPUS_MAX_CLOCK_SKEW_MS` ahead of
   * BadaBhai's clock is 400 `VALIDATION_FAILED` (the review's rule, `assertCampusTime`).
   */
  decided_at: IsoDateTime,
  /**
   * Shown to the company as written: write it for them. Hidden characters are removed as from a
   * review note (newlines and ZWNJ / ZWJ kept).
   */
  reason: z.string().trim().min(1).max(500).optional(),
};

/**
 * The placement team's decision on a drive request. `scheduled` carries the date and Campus's drive
 * id (a later `scheduled` reschedules); `declined` and `completed` carry neither.
 */
export const CampusDriveDecisionBodySchema = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("scheduled"),
    ...driveDecisionShared,
    /**
     * From the later of the decision's day in India (`decided_at`'s) and the request's
     * (`requested_at`'s) to a year after that (400 `VALIDATION_FAILED` otherwise), checked after
     * the replay.
     */
    scheduled_on: CampusDateSchema,
    campus_drive_ref: CampusDriveRefSchema,
  }),
  z.strictObject({ decision: z.literal("declined"), ...driveDecisionShared }),
  z.strictObject({ decision: z.literal("completed"), ...driveDecisionShared }),
]);

export const CampusDriveDecisionResponseSchema = z.object({
  drive_request_id: Id,
  status: z.enum(CAMPUS_DRIVE_REQUEST_STATUSES),
  scheduled_on: CampusDateSchema.nullable(),
  campus_drive_ref: CampusDriveRefSchema.nullable(),
  decided_at: IsoDateTime,
  changed_at: IsoDateTime,
});

// ─── PUT applications-check (#2890) ──────────────────────────────────────────

/** A count Campus reports. A day's backlog, never near this bound. */
const CheckCount = z.number().int().min(0).max(1_000_000);

/**
 * Campus's nightly applications check (Campus #155 item 13), reported to BadaBhai's daily flow
 * check, which cannot read Campus's outbox or application table itself. COUNTS AND A FLAG ONLY: the
 * findings (Campus and BadaBhai ids) stay in Campus's own run record. Send it after every
 * successful run, including a clean one: while the link is on, BadaBhai treats no report for a day
 * as a breach of its own. A neutral 404 while BadaBhai's flow check is off.
 */
export const CampusApplicationsCheckBodySchema = z.strictObject({
  /** When the check ran, by Campus's clock. */
  checked_at: IsoDateTime,
  /**
   * `badabhai.apply` and `badabhai.withdraw` outbox rows not delivered (pending, sending, failed or
   * given up) that were made at least an hour before `checked_at`.
   */
  outbox_undelivered: CheckCount,
  /** The run's `missing_on_badabhai` findings: Campus holds a BadaBhai id BadaBhai does not. */
  missing_on_badabhai: CheckCount,
  /** The run's `not_sent` findings: neither on BadaBhai nor refused, past the retry window. */
  not_sent: CheckCount,
  /** Was `integration_outbox_dispatch_enabled` on when the check ran? */
  dispatcher_on: z.boolean(),
});

export const CampusApplicationsCheckResponseSchema = z.object({
  /** False when the same Idempotency-Key was already recorded: the replay changed nothing. */
  recorded: z.boolean(),
});

// ─── GET trades/catalogue, GET trades/:role_kind (Campus profile form, B1, #3204) ──

/**
 * A trade's role kind: lower-case letters, digits and `_`, up to 64 characters. Anything else names
 * no trade, so the route answers the plain 404 the payer route gives (it is not a 400).
 */
export const CAMPUS_TRADE_ROLE_KIND = /^[a-z0-9_]{1,64}$/;

/** `catalogue_version` / `form_version`: sha256 hex of the answer's canonical JSON. */
export const CampusTradeVersionSchema = ContentHashSchema;

export const CampusTradeCatalogueRowSchema = z.object({
  role_kind: z.string().regex(CAMPUS_TRADE_ROLE_KIND),
  role_label: z.string().min(1),
  department: z.string().min(1),
  department_label: z.string().min(1),
  kind: z.enum(["shop_floor", "desk"]),
});

export const CampusTradeCatalogueSchema = z.object({
  catalogue_version: CampusTradeVersionSchema,
  trades: z.array(CampusTradeCatalogueRowSchema),
});

/** One level of a trade. The payer form's price tier is not part of the Campus answer. */
export const CampusTradeLadderRungSchema = z.object({
  rung: z.string().min(1),
  months_floor: z.string(),
  evidence: z.string(),
  confirmed: z.boolean(),
});

export const CampusTradeOptionSchema = z.object({
  option_key: z.string().min(1),
  value: z.string(),
  label: z.string(),
  match: z.boolean(),
  match_skill_ids: z.array(z.string().regex(/^mskill_[a-z0-9_]+$/)),
});

export const CampusTradeQuestionSchema = z.object({
  question_key: z.string().min(1),
  prompt: z.string(),
  answer_type: z.enum(["single_select", "multi_select"]),
  options: z.array(CampusTradeOptionSchema),
});

export const CampusTradeFormSchema = z.object({
  role_kind: z.string().regex(CAMPUS_TRADE_ROLE_KIND),
  role_label: z.string().min(1),
  department: z.string().min(1),
  match_skill_id: z.string().regex(/^mskill_[a-z0-9_]+$/),
  form_version: CampusTradeVersionSchema,
  ladder: z.array(CampusTradeLadderRungSchema),
  questions: z.array(CampusTradeQuestionSchema),
});

// ─── GET match-skills (#3301, Campus job v2 B1) ──────────────────────────────────────────

/** A match skill id from the closed `mskill_*` vocabulary. */
export const CampusMatchSkillIdSchema = z.string().regex(/^mskill_[a-z0-9_]+$/);

/**
 * #3301 — the related-skill pairs, the posting scope and the vocabulary's labels for Campus's
 * copy of the engine's matching rules (Campus job v2 B1, owner ruling R7 of 17 Dec 2026).
 *
 * Built from the SINGLE taxonomy source: `MATCH_SKILL_RELATION_PAIRS` (undirected pairs, one entry
 * per edge), `POSTING_SCOPE_SKILL_IDS` (the 16-trade scope) and `MATCH_SKILLS` labels through
 * `matchSkillLabel`. `match_version` is the sha256 hex of the rest as canonical JSON, matching
 * `catalogue_version` / `form_version`. A response is OPEN like every other Campus shape.
 */
export const CampusMatchSkillsSchema = z.object({
  match_version: ContentHashSchema,
  related_skill_pairs: z.array(z.tuple([CampusMatchSkillIdSchema, CampusMatchSkillIdSchema])),
  scope_skill_ids: z.array(CampusMatchSkillIdSchema),
  skill_labels: z.record(CampusMatchSkillIdSchema, z.string().min(1)),
});

// ─── GET job-postings/:id/group-1-students ───────────────────────────────────

/**
 * #3204 B5 (owner rulings Q1, Q2 of 11 Dec 2026) — the students the RVM student app may notify
 * about one job: Group 1 only, as `student_ref`s. The posting id in the path.
 */
export const CampusJobPostingIdSchema = Id;

/** A page of up to 1000 refs (default 500): a whole branch's list in a call or two. */
export const CampusGroup1QuerySchema = z.strictObject({
  cursor: Cursor.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

/**
 * `student_ref`s ONLY: no name, phone, skill, months or count leaves BadaBhai on this route.
 * `computed_at` is when the list was computed (it is stored nowhere); ordered by `student_ref`.
 */
export const CampusGroup1PageSchema = z.object({
  job_posting_id: Id,
  computed_at: IsoDateTime,
  student_refs: z.array(StudentRefSchema),
  next_cursor: Cursor.nullable(),
});

// ─── Errors ──────────────────────────────────────────────────────────────────

/** The api's one error envelope (`AllExceptionsFilter`), with Campus's `code` inside `error`. */
export const CampusErrorBodySchema = z.object({
  statusCode: z.number().int(),
  error: z.object({ code: z.enum(CAMPUS_ERROR_CODES).optional(), message: z.unknown().optional() }),
  requestId: z.string().optional(),
  path: z.string(),
  timestamp: z.string(),
});
