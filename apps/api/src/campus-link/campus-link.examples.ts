import type { z } from "zod";
import type {
  CampusApplicationsCheckBodySchema,
  CampusApplicationsCheckResponseSchema,
  CampusApplicationPageSchema,
  CampusApplicationSchema,
  CampusApplyBodySchema,
  CampusCompanyResponseSchema,
  CampusDriveDecisionBodySchema,
  CampusDriveDecisionResponseSchema,
  CampusDriveRequestErasureSchema,
  CampusDriveRequestPageSchema,
  CampusDriveRequestSchema,
  CampusGroup1PageSchema,
  CampusMatchSkillsSchema,
  CampusPostForCompanyBodySchema,
  CampusPostForCompanyResponseSchema,
  CampusPostingPageSchema,
  CampusPostingSchema,
  CampusReviewBodySchema,
  CampusReviewResponseSchema,
  CampusSearchGrantBodySchema,
  CampusSearchGrantSchema,
  CampusTargetingOptionsBodySchema,
  CampusTargetingOptionsResponseSchema,
  CampusTradeCatalogueSchema,
  CampusTradeFormSchema,
  CampusUnlinkResponseSchema,
  CampusWaiverBodySchema,
  CampusWaiverPageSchema,
  CampusWaiverResponseSchema,
  CampusWaiverSchema,
} from "./campus-link.contract";

/**
 * One worked example per Campus contract shape (#2752 item 1). `campus-link.contract.test.ts`
 * parses each against its schema, the mock server answers with them, and the API reference
 * quotes them, so the three cannot drift apart. Fictional throughout: no real company, phone or
 * student.
 */

const COMPANY_ID = "7d3f2a10-5b8e-4c1d-9a6f-0e2b4c6d8f10";
const STUDENT_REF = "3c9e7b21-4f6a-4d8e-b1c2-a3d4e5f60718";
const STAFF_REF = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
/** A fictional `content_hash`: BadaBhai computes the real one; Campus only echoes it. */
const CONTENT_HASH = "dae961f775f42c5205c320f1bc9eed1046f92b7856b4f97b1e3a1eed94300fc9";

export const POSTING_EXAMPLE: z.input<typeof CampusPostingSchema> = {
  id: "b2c4e6f8-1a3b-4c5d-8e7f-90a1b2c3d4e5",
  company: {
    id: COMPANY_ID,
    name: "Sharma Precision Works",
    logo_updated_at: "2026-12-03T11:00:00.000+05:30",
  },
  title: "CNC Operator",
  description: "Run a 3-axis CNC lathe on day shift. Fanuc control preferred.",
  location: { label: "Sector 24 industrial area", city: "Faridabad", state: "Haryana", area: null },
  pay: { min: 16000, max: 22000, type: "in_hand" },
  vacancy_band: "2-5",
  shift: "day",
  experience_years: { min: 0, max: 2 },
  requirements: ["ITI or diploma"],
  benefits: ["PF", "ESI"],
  interview: {
    mode: "campus_drive",
    address: "RVM Faridabad campus, Sector 24",
    at: "2026-12-10T10:00:00.000+05:30",
  },
  status: "open",
  audience: "both",
  branch_ids: [1],
  courses: [{ id: "cnc-programming", name: "CNC Programming" }],
  review_state: "approved",
  changed_at: "2026-11-13T09:30:00.000+05:30",
  content_hash: CONTENT_HASH,
};

export const POSTING_PAGE_EXAMPLE: z.input<typeof CampusPostingPageSchema> = {
  postings: [POSTING_EXAMPLE],
  next_cursor: null,
};

export const REVIEW_BODY_EXAMPLE: z.input<typeof CampusReviewBodySchema> = {
  state: "approved",
  reviewer_ref: STAFF_REF,
  branch_ids: [1],
  content_hash: CONTENT_HASH,
  decided_at: "2026-11-13T10:00:00.000+05:30",
};

export const REVIEW_RESPONSE_EXAMPLE: z.input<typeof CampusReviewResponseSchema> = {
  posting_id: POSTING_EXAMPLE.id,
  review_state: "approved",
  reviewed_at: "2026-11-13T10:00:00.000+05:30",
};

/** #2746 — the whole current list; list position is the order companies see. */
export const TARGETING_OPTIONS_BODY_EXAMPLE: z.input<typeof CampusTargetingOptionsBodySchema> = {
  as_of: "2026-11-13T08:00:00.000+05:30",
  branches: [
    { id: 1, name: "Faridabad" },
    { id: 2, name: "Pune" },
    { id: 3, name: "Ahmedabad" },
    { id: 4, name: "Lucknow" },
  ],
  courses: [
    { id: "cnc-programming", name: "CNC Programming" },
    { id: "cad-design", name: "CAD Design" },
  ],
};

export const TARGETING_OPTIONS_RESPONSE_EXAMPLE: z.input<
  typeof CampusTargetingOptionsResponseSchema
> = {
  branches: { listed: 4, added: 0, updated: 1, deactivated: 0 },
  courses: { listed: 2, added: 1, updated: 0, deactivated: 1 },
};

export const POST_FOR_COMPANY_BODY_EXAMPLE: z.input<typeof CampusPostForCompanyBodySchema> = {
  company: { phone: "9000000001", name: "Sharma Precision Works" },
  title: "CNC Operator",
  description: "Run a 3-axis CNC lathe on day shift.",
  city: "Faridabad",
  state: "Haryana",
  openings: 3,
  pay: { min: 16000, max: 22000, type: "in_hand" },
  branch_ids: [1],
  course_ids: ["cnc-programming"],
  staff_ref: STAFF_REF,
};

export const POST_FOR_COMPANY_RESPONSE_EXAMPLE: z.input<typeof CampusPostForCompanyResponseSchema> =
  {
    posting_id: POSTING_EXAMPLE.id,
    company_id: COMPANY_ID,
    company_created: false,
    // #3285 step 2 — a new posting waits for the BadaBhai admin.
    review_state: "pending",
  };

export const COMPANY_RESPONSE_EXAMPLE: z.input<typeof CampusCompanyResponseSchema> = {
  company: { id: COMPANY_ID, name: "Sharma Precision Works", status: "active" },
};

export const APPLY_BODY_EXAMPLE: z.input<typeof CampusApplyBodySchema> = {
  external_ref: "campus-app-000123",
  posting_id: POSTING_EXAMPLE.id,
  student_ref: STUDENT_REF,
  applied_at: "2026-11-13T11:15:00.000+05:30",
};

export const APPLICATION_EXAMPLE: z.input<typeof CampusApplicationSchema> = {
  application_id: "c0d1e2f3-a4b5-4c6d-9e8f-a0b1c2d3e4f5",
  external_ref: APPLY_BODY_EXAMPLE.external_ref,
  posting_id: POSTING_EXAMPLE.id,
  student_ref: STUDENT_REF,
  stage: "new",
  changed_at: "2026-11-13T11:15:01.000+05:30",
};

export const APPLICATION_PAGE_EXAMPLE: z.input<typeof CampusApplicationPageSchema> = {
  applications: [APPLICATION_EXAMPLE],
  next_cursor: null,
};

export const SEARCH_GRANT_BODY_EXAMPLE: z.input<typeof CampusSearchGrantBodySchema> = {
  company_id: COMPANY_ID,
  student_ref: STUDENT_REF,
  consent_ref: "consent-req-000456",
};

export const SEARCH_GRANT_EXAMPLE: z.input<typeof CampusSearchGrantSchema> = {
  grant_ref: "campus-grant-000789",
  company_id: COMPANY_ID,
  student_ref: STUDENT_REF,
  state: "active",
  changed_at: "2026-11-13T12:00:00.000+05:30",
};

export const WAIVER_BODY_EXAMPLE: z.input<typeof CampusWaiverBodySchema> = {
  scope: "company",
  company_id: COMPANY_ID,
  active: true,
  staff_ref: "7d0f6c1e-2b4a-4c8e-9f10-3a5b6c7d8e9f",
  staff_label: "Placement desk, Pune",
  reason: "Campus drive partner for the November batch",
};

export const WAIVER_EXAMPLE: z.input<typeof CampusWaiverSchema> = {
  waiver_id: "0b6e2a4c-8d1f-4e3a-9b5c-7d2e1f0a3b4c",
  scope: "company",
  company_id: COMPANY_ID,
  posting_id: null,
  active: true,
  source: "campus",
  set_by_ref: "7d0f6c1e-2b4a-4c8e-9f10-3a5b6c7d8e9f",
  set_by_label: "Placement desk, Pune",
  reason: "Campus drive partner for the November batch",
  set_at: "2026-11-17T12:00:00.000+05:30",
  cleared_at: null,
  cleared_by_ref: null,
  cleared_by_label: null,
  clear_reason: null,
  waived_opens: 3,
  ends_on: "2026-12-15",
  ended: false,
};

export const WAIVER_RESPONSE_EXAMPLE: z.input<typeof CampusWaiverResponseSchema> = {
  active: true,
  changed: true,
  waiver: WAIVER_EXAMPLE,
};

export const WAIVER_PAGE_EXAMPLE: z.input<typeof CampusWaiverPageSchema> = {
  waivers: [WAIVER_EXAMPLE],
  next_cursor: null,
};

export const UNLINK_RESPONSE_EXAMPLE: z.input<typeof CampusUnlinkResponseSchema> = {
  student_ref: STUDENT_REF,
  state: "unlinked",
};

/** #2746 — a company's campus-drive request, as the placement team's feed shows it. */
export const DRIVE_REQUEST_EXAMPLE: z.input<typeof CampusDriveRequestSchema> = {
  id: "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  company: { id: COMPANY_ID, name: "Sharma Precision Works" },
  company_withdrawn: false,
  job_posting_id: POSTING_EXAMPLE.id,
  branch_ids: [1],
  preferred_from: "2026-12-01",
  preferred_to: "2026-12-15",
  openings: 12,
  roles_note: "CNC operators and setters for two shifts. Fanuc experience a plus.",
  contact: { name: "Ravi Sharma", phone: "+919000000001" },
  status: "scheduled",
  scheduled_on: "2026-12-05",
  campus_drive_ref: "campus-drive:000417",
  decided_at: "2026-11-20T03:30:00.000Z",
  decided_by_ref: STAFF_REF,
  reason: null,
  is_test: false,
  requested_at: "2026-11-14T06:15:00.000Z",
  cancelled_at: null,
  changed_at: "2026-11-20T03:30:00.412851Z",
};

/** #2811 — a request that was deleted (its company deleted its account): Campus deletes its copy. */
export const DRIVE_REQUEST_ERASURE_EXAMPLE: z.input<typeof CampusDriveRequestErasureSchema> = {
  id: "7c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
  erased_at: "2026-11-21T08:05:11.093117Z",
};

export const DRIVE_REQUEST_PAGE_EXAMPLE: z.input<typeof CampusDriveRequestPageSchema> = {
  drive_requests: [DRIVE_REQUEST_EXAMPLE],
  erased: [DRIVE_REQUEST_ERASURE_EXAMPLE],
  next_cursor: null,
};

export const DRIVE_DECISION_BODY_EXAMPLE: z.input<typeof CampusDriveDecisionBodySchema> = {
  decision: "scheduled",
  decided_by_ref: STAFF_REF,
  decided_at: "2026-11-20T09:00:00.000+05:30",
  scheduled_on: "2026-12-05",
  campus_drive_ref: "campus-drive:000417",
};

export const DRIVE_DECISION_RESPONSE_EXAMPLE: z.input<typeof CampusDriveDecisionResponseSchema> = {
  drive_request_id: DRIVE_REQUEST_EXAMPLE.id,
  status: "scheduled",
  scheduled_on: "2026-12-05",
  campus_drive_ref: "campus-drive:000417",
  decided_at: "2026-11-20T09:00:00.000+05:30",
  changed_at: "2026-11-20T03:30:00.412851Z",
};

/** #2890 — Campus reports its nightly applications check: nothing missing, one stuck outbox row. */
export const APPLICATIONS_CHECK_BODY_EXAMPLE: z.input<typeof CampusApplicationsCheckBodySchema> = {
  checked_at: "2026-11-20T03:30:00.000+05:30",
  outbox_undelivered: 1,
  missing_on_badabhai: 0,
  not_sent: 0,
  dispatcher_on: true,
};

export const APPLICATIONS_CHECK_RESPONSE_EXAMPLE: z.input<
  typeof CampusApplicationsCheckResponseSchema
> = { recorded: true };

/**
 * #3204 B1 — the Campus profile form's trade picker. One trade shown; the real answer lists every
 * trade whose posting switch is on. `catalogue_version` is the sha256 of `trades`' canonical JSON
 * (`campus-trades.mapper.ts`), and the contract test recomputes it.
 */
export const TRADE_CATALOGUE_EXAMPLE: z.input<typeof CampusTradeCatalogueSchema> = {
  catalogue_version: "1c45698e7c98d3ed760ffd7ad60cfdb197fe6ddf5bb568819b27fd22508003bd",
  trades: [
    {
      role_kind: "cnc_turner",
      role_label: "CNC Turner",
      department: "machining",
      department_label: "Machining",
      kind: "shop_floor",
    },
  ],
};

/**
 * #3204 B1 — one trade's levels and skill choices, shortened to two levels and one question. A chip
 * with `match: false` is a detail only; `form_version` is recomputed by the contract test.
 */
export const TRADE_FORM_EXAMPLE: z.input<typeof CampusTradeFormSchema> = {
  role_kind: "cnc_turner",
  role_label: "CNC Turner",
  department: "machining",
  match_skill_id: "mskill_cnc_turner",
  form_version: "0fbca1ffe0a5f3124dc800696e984ba44357dfd35d2a6bcd03d8d3788852cdf4",
  ladder: [
    { rung: "trainee", months_floor: "0-1", evidence: "ITI, helper signals", confirmed: false },
    {
      rung: "operator",
      months_floor: "1+",
      evidence: "proven program, wear offset",
      confirmed: false,
    },
  ],
  questions: [
    {
      question_key: "turning_operation",
      prompt: "Kaunse turning operation aap karte hain?",
      answer_type: "multi_select",
      options: [
        {
          option_key: "facing_od",
          value: "facing_od",
          label: "Facing aur OD turning",
          match: false,
          match_skill_ids: [],
        },
      ],
    },
  ],
};

/**
 * #3204 B5 — one page of Group 1 students for the example posting: `student_ref`s only, the last
 * page (`next_cursor` null). Computed on the call, stored nowhere.
 */
export const GROUP_1_PAGE_EXAMPLE: z.input<typeof CampusGroup1PageSchema> = {
  job_posting_id: POSTING_EXAMPLE.id,
  computed_at: "2026-12-15T04:00:00.000Z",
  student_refs: ["0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a", "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d"],
  next_cursor: null,
};

/**
 * #3301 — the matching taxonomy on the Campus API, shortened to one pair, one scope id and one
 * label. The real answer lists every pair in `MATCH_SKILL_RELATION_PAIRS`, every id in
 * `POSTING_SCOPE_SKILL_IDS`, and every label in `MATCH_SKILLS`; `match_version` is the sha256 of
 * the rest as canonical JSON and the contract test recomputes it.
 */
export const MATCH_SKILLS_EXAMPLE: z.input<typeof CampusMatchSkillsSchema> = {
  match_version: "44f800c8240a727eaf659d0fb149547709bfd1eb1d5a917e5c380d67f5c97075",
  related_skill_pairs: [["mskill_hmc_operator", "mskill_vmc_operator"]],
  scope_skill_ids: ["mskill_vmc_operator"],
  skill_labels: { mskill_vmc_operator: "VMC Operator" },
};
