import { z } from "zod";
import {
  VACANCY_BANDS,
  JOB_POSTING_STATUSES,
  JOB_POSTING_VERIFICATION_STATUSES,
  WORKER_FEEDBACK_CATEGORIES,
  WORKER_FEEDBACK_APP_BUILD_MAX,
  WORKER_APP_SCREEN_TEMPLATES,
  TRADE_FORM_KINDS_ALL,
  PROFILING_TIERS,
  RESUME_SKINS,
  REFERRAL_LINK_KINDS,
  RESUME_DEGRADED_POSTURES,
  RESUME_EXTRACTION_METHODS,
  RESUME_GENERATION_TRIGGERS,
  RESUME_IMPORT_FAILURES,
  RESUME_IMPORT_ROUTES,
  RESUME_SOURCES,
  RESUME_UPLOAD_MIME_TYPES,
  COMPANION_TRIGGERS,
  COMPANION_INTENTS,
  COMPANION_NUDGES,
  COMPANION_JOBS_SCOPES,
  COMPANION_V2_INTENTS,
  COMPANION_V2_INTENT_SOURCES,
  COMPANION_V2_INTENT_SOURCES_V3,
  COMPANION_V2_OUTCOMES,
  COMPANION_V2_EDIT_SECTIONS,
  COMPANION_V2_UNSUPPORTED_EDIT_TARGETS,
  COMPANION_V2_CONFIDENCE_BUCKETS,
  COMPANION_V2_CAREER_REFUSAL_TOPICS,
  COMPANION_V3_INTENTS,
  COMPANION_V3_OUTCOMES,
  FREE_CHAT_RESUME_ACTIONS,
  PROFILING_LANES,
  PROFILING_LANE_REASONS,
  SKILLS_GATE_REPLIES,
  SKILLS_STAGE_OUTCOMES,
  GENERAL_FORM_QUESTION_KEYS,
  GENERAL_FORM_ANSWER_STATUSES,
  WORK_HISTORY_ANSWERS,
  WORK_HISTORY_STATES,
  GENERAL_FORM_BRIEF_MIN_CHARS,
  GENERAL_FORM_BRIEF_MAX_CHARS,
  FREE_CHAT_MODES,
  FREE_CHAT_CATEGORIES,
  FREE_CHAT_REFUSAL_TOPICS,
  FREE_CHAT_DECIDED_BY,
  FREE_CHAT_OUTCOMES,
  FREE_CHAT_MODE_TRIGGERS,
  FREE_CHAT_SUMMARY_OUTCOMES,
  FREE_CHAT_NEWS_KINDS,
  FREE_CHAT_NEWS_OUTCOMES,
  FREE_CHAT_REPLY_LANGUAGES,
  FREE_CHAT_LANGUAGE_TRIGGERS,
  APPLICANT_POSTING_KINDS,
  APPLICANT_STAGES,
  APPLICANT_STAGES_V1,
  APPLICANT_OUTCOME_STAGES,
  PROFILING_TURN_INTENTS,
  PROFILING_EDIT_OPS,
  PROFILING_EDIT_CANCEL_REASONS,
  DISPLAY_THEMES,
  DISPLAY_PREFS_SUBJECT_KINDS,
  HIRE_STATUSES,
  HIRE_RECORD_SOURCES,
  UNLOCK_OUTCOMES,
  UNLOCK_OUTCOME_ANSWERERS,
  CREDIT_LOT_SOURCES,
  CREDIT_LOT_EXPIRY_TRIGGERS,
  CREDIT_CALL_RESULTS,
  PAYMENT_HOLD_REASONS,
  PAYMENT_HELD_ORDER_STATUSES,
  PAYMENT_REFUND_FAILURES,
  PAYMENT_REFUND_RULES,
  PAYMENT_REFUND_STATUSES,
  LAUNCH_TEST_RESULTS,
  POSTING_CHOICES,
  POSTING_SURFACES,
  INVOICE_SUPPLY_TYPES,
  INVOICE_NOT_ISSUED_REASONS,
  RECEIPT_NOT_ISSUED_REASONS,
  ONLINE_INTERVIEW_SCHEDULERS,
  STUDENT_EMAIL_SOURCES,
  MANAGED_HIRING_CALLBACK_REASONS,
  MANAGED_HIRING_TIERS,
} from "@badabhai/types";
import { uuidSchema, isoDateTimeSchema } from "./envelope";

/**
 * Event payloads.
 *
 * PRIVACY RULES (enforced by convention + review):
 * - Payloads carry IDs and HASHES, never raw PII.
 * - Never put raw phone, full name, address, employer name, or ID-doc tokens
 *   in a payload. Use `*_hash` or opaque IDs instead.
 * - Free-text fields are limited to non-PII signals (counts, statuses, lengths).
 */

const phoneHash = z.string().min(1).max(128);

// ---------------------------------------------------------------------------
// worker.*
// ---------------------------------------------------------------------------
export const WorkerCreatedPayload = z.object({
  worker_id: uuidSchema,
  phone_hash: phoneHash,
  status: z.enum(["pending", "active", "suspended"]).default("pending"),
});

export const WorkerOtpRequestedPayload = z.object({
  phone_hash: phoneHash,
  channel: z.enum(["sms", "whatsapp"]).default("sms"),
});

export const WorkerOtpVerifiedPayload = z.object({
  worker_id: uuidSchema,
  phone_hash: phoneHash,
  is_new_worker: z.boolean(),
});

// D-3 — a worker session was minted via the GATED test-login seam (POST
// /auth/test-login; TEST_LOGIN_ENABLED + TEST_LOGIN_TOKEN, prod-boot-blocked).
// DISTINCT from worker.otp_verified so a test mint can never masquerade as a real
// OTP login on the audit spine. Mirrors WorkerOtpVerifiedPayload exactly — opaque
// worker_id + the keyed phone HASH + is_new_worker; `.strict()` so no extra field
// (a raw phone, the gate token) can ever ride in.
export const WorkerTestLoginPayload = z
  .object({
    worker_id: uuidSchema,
    phone_hash: phoneHash,
    is_new_worker: z.boolean(),
  })
  .strict();

// The worker recorded their real name. PII-free: the name itself is encrypted at
// rest in workers.full_name and NEVER appears here — only the fact that it was set.
export const WorkerNameRecordedPayload = z.object({
  worker_id: uuidSchema,
});

// The worker recorded their coarse home location on the first onboarding screen (#1428).
//
// THE VALUES DO NOT TRAVEL, and that is the same decision `WorkerEmploymentRecordedPayload` below
// took for the same reason. A city is NOT an identifier — the 2026-07-31 owner ruling is explicit
// that it must never be redacted from an AI prompt, because it is the strongest matching signal
// this product has. But a city plus a state plus a worker id plus a timestamp narrows a person
// considerably, and an audit trail needs none of it: what it needs to know is that the worker
// answered, and which halves they gave. `worker-preferences.service.ts` states the same rule as
// "COUNTS, NEVER THE ANSWERS".
//
// A SEPARATE EVENT FROM `worker.name_recorded` rather than two more fields on it. They ride one
// PATCH, but they are different facts with different lifetimes — a name is set once and a location
// can be re-stated — and widening a shipped payload is the schema mutation §3 forbids.
export const WorkerLocationRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    /** Whether this write supplied a city. Never which city. */
    city_recorded: z.boolean(),
    /** Whether this write supplied a state. Never which state. */
    state_recorded: z.boolean(),
  })
  .strict();

// ADR-0042 D9 / Layer A (a) — the worker recorded, replaced or cleared an optional WhatsApp
// number (PATCH /workers/me/whatsapp).
//
// PII-FREE BY CONSTRUCTION. The number is AES-256-GCM ciphertext in
// `workers.whatsapp_enc`; it never appears on the spine, in a log line, or in an analytics
// read. This event carries the RESULTING STATE, not the value — the same "counts, never the
// answers" rule `WorkerLocationRecordedPayload` follows, and for the same reason: a number
// plus a worker id is identity.
export const WorkerWhatsappRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    /** TRUE when a number is now on file; FALSE when the worker cleared it. */
    has_whatsapp: z.boolean(),
  })
  .strict();

// ADR-0042 D9 / Layer A (b) — the worker recorded how they know each language they listed
// (PUT /workers/me/languages, migration 0110).
//
// COUNTS, NEVER THE LANGUAGES. A single language slug is not an identifier, but a regional
// language plus a worker id plus a timestamp narrows a person considerably — the same ruling
// `worker.qualifications_recorded` carries, and the spine needs to know the page was answered
// rather than what it said.
export const WorkerLanguagesRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    language_count: z.number().int().nonnegative(),
    replaced_existing: z.boolean(),
  })
  .strict();

// ADR-0042 D9 / Layer A (e) — the worker replaced their portfolio (PUT /workers/me/portfolio,
// migration 0113).
//
// COUNTS ONLY. A caption is worker-typed free text and a storage key is a pointer to personal
// media; neither may ride the spine. `item_count` is the resulting list length.
export const WorkerPortfolioRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    item_count: z.number().int().min(0).max(12),
    replaced_existing: z.boolean(),
  })
  .strict();

// ADR-0042 D9 / Layer A (f) — the worker replaced their list of SECONDARY occupations
// (PUT /workers/me/occupations, migration 0114).
//
// COUNTS ONLY. The role ids are a closed public vocabulary, but a per-worker list of trades he
// can also do is a supply profile the spine has no reader for — the same rule
// `worker.match_skills_rebuilt` already applies to skill ids.
export const WorkerOccupationsRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    occupation_count: z.number().int().min(0).max(4),
    replaced_existing: z.boolean(),
  })
  .strict();

// The worker recorded their work history on the post-interview form.
//
// PII-FREE, AND THIS ONE TOOK A DECISION RATHER THAN A CONVENTION. The employer name IS the
// feature here and it is exactly what may not travel: it is encrypted at rest in
// `worker_employment.employer_name_enc` and it never appears on the spine, in a log or in an
// analytics row. The city does not travel either — it is not an identifier, but a city plus a
// worker id plus a date range narrows a person considerably and the event needs none of it.
//
// What DOES travel is the shape of what was recorded, which is what an audit trail is for:
// how many employers, how many of them stated dates, and whether the worker was editing or
// filling the form for the first time.
export const WorkerEmploymentRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    employer_count: z.number().int().min(0).max(4),
    /** How many of those carry a real start month (§11 #3's "duration not stated" split). */
    durations_stated: z.number().int().min(0).max(4),
    /** True when this replaced an existing history rather than creating the first one. */
    replaced_existing: z.boolean(),
  })
  .strict();

// The worker chose WHICH text prints for one free-text answer of his — his own words, or the
// model's rewrite of them (#1485).
//
// A SEPARATE EVENT RATHER THAN REUSING `worker.employment_recorded`, which is what the #1354
// employment route emits for the same decision. That payload counts EMPLOYERS, and this is the
// path for a worker who has none: emitting `employer_count: 1` for a fresher would write a fact
// into the audit trail that is not true. Two different subjects, two events.
//
// PII-FREE, AND NEITHER TEXT TRAVELS — not the worker's sentence and not the rewrite of it. The
// whole point of the route is that one of them may be false, and an audit trail does not need to
// know which words were involved to record that he made the choice.
//
// `attribute_key` IS A QUESTION KEY, NOT AN ANSWER — closed vocabulary from the pack corpus, on
// exactly the shape `wa_attribute_key_chk` enforces on the column, so no free text can reach the
// spine through it. Shaped rather than enumerated so that a second free-text item in a future pack
// needs no schema edit: widening a shipped payload is the mutation §3 forbids.
export const WorkerAnswerTextSourceSetPayload = z
  .object({
    worker_id: uuidSchema,
    attribute_key: z
      .string()
      .regex(/^[a-z_]+$/)
      .max(40),
    /** Which text he chose to print. `own_words` is a refusal of the rewrite. */
    source: z.enum(["own_words", "polished"]),
  })
  .strict();

// R6 §4 — the worker answered the finishing form's closed-set page (languages, documents,
// shift, job type, preferred cities, relocation, accommodation).
//
// PII-FREE, AND IT CARRIES NO ANSWER — only which keys were written and which were cleared.
// The values themselves are closed-vocabulary labels and would be safe to carry, but the SET of
// them is not: languages plus preferred cities plus a worker id is a good deal of what it takes
// to pick a person out of a shop floor, and an audit trail needs to know that the form was
// answered, not what was ticked. `keys_written` is a COUNT for the same reason the employment
// event carries a count rather than a list.
export const WorkerPreferencesRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    /**
     * How many attribute keys this submission set.
     *
     * BOUND RAISED 16 → 32 (2026-09-26), AND IT WAS A LIVE OUTAGE. `PREFERENCE_KEYS` reached 17,
     * so a page with every field answered wrote 17 rows — and this emit, which runs AFTER the
     * rows commit, threw on validation: the data was saved, the worker got a 500, and the résumé
     * re-render that follows the emit never ran. The bound is deliberately loose (not derived
     * from the key count), so the next key does not reopen it.
     */
    keys_written: z.number().int().min(0).max(32),
    /** How many it explicitly CLEARED — a real edit, and distinguishable from "not answered". */
    keys_cleared: z.number().int().min(0).max(32),
  })
  .strict();

/**
 * THE WORKER RECORDED THEIR CREDENTIALS — Zone 5's Education and Certificates rows
 * (migration 0098).
 *
 * ═══ WHY NOT MORE COUNTS ON `worker.preferences_recorded` ═══
 *
 * That payload counts ATTRIBUTE KEYS, and its `keys_written` is bounded at 32 — deliberately loose,
 * not derived from `PREFERENCE_KEYS` (17 as of 2026-09-26; the old bound of 16 was overtaken by the
 * map and failed a full page submission). Certificates and educations are rows in their own tables
 * with their own uniqueness constraint and their own endpoint; folding their counts into a field
 * named for attribute keys would make the number mean two things and its bound meaningless. This
 * is the shape `worker.employment_recorded` already has, for a table of the same kind.
 *
 * ═══ COUNTS ONLY, NEVER THE CREDENTIALS ═══
 *
 * A council slug on its own would be harmless. The SET is not: an institute plus a year plus a
 * worker id narrows a person considerably, and the spine needs to know the page was answered
 * rather than what it said. The certificate name and the issuer are exactly what may not travel —
 * an issuer can be an employer, which is the disclosure `worker.employment_recorded` withholds by
 * carrying a count instead of a name.
 *
 * `replaced_existing` DISTINGUISHES AN EDIT FROM A FIRST ANSWER, which no count can: zero
 * certificates with `replaced_existing: true` is a worker deleting the ones they had, and zero
 * with `false` is a worker who never had any. The funnel needs to tell those apart.
 */
export const WorkerQualificationsRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    /** How many certificates this submission stored. Zero can mean "cleared" — see below. */
    certificate_count: z.number().int().min(0).max(8),
    /** How many education rows this submission stored. */
    education_count: z.number().int().min(0).max(4),
    /**
     * ADR-0042 D9 / Layer A (d) — how many TRAINING rows this submission stored.
     *
     * OPTIONAL, AND THAT IS THE SCHEMA-CONTRACT POSTURE: rows emitted before migration 0112
     * carry no such field and must stay valid (invariant #8), so this is `.optional()` rather
     * than defaulted. New rows always carry it.
     */
    training_count: z.number().int().min(0).max(8).optional(),
    /** True when this replaced rows the worker already had, rather than creating the first ones. */
    replaced_existing: z.boolean(),
  })
  .strict();
export type WorkerQualificationsRecordedPayload = z.infer<
  typeof WorkerQualificationsRecordedPayload
>;

// The worker updated their resume display prefs on the "Aap control karte hain"
// edit screen. PII-FREE: only worker_id + the two boolean flags — never the
// name/phone/photo. Carries the RESULTING values (post-update) of both flags.
export const WorkerResumePrefsUpdatedPayload = z
  .object({
    worker_id: uuidSchema,
    show_photo: z.boolean(),
    night_shift_ready: z.boolean(),
  })
  .strict(); // no extra fields — a stray name/phone can never ride along (§2)

// #643 — the worker flipped their push notification preference. A material state
// change (it gates the ADR-0034 fan-out), so it IS emitted — unlike the read
// watermark, which is a read-position marker and emits nothing (§1). PII-FREE:
// worker_id + the RESULTING boolean only.
export const WorkerNotificationPrefsUpdatedPayload = z
  .object({
    worker_id: uuidSchema,
    notifications_enabled: z.boolean(),
  })
  .strict();

// ADR-0032 — the worker uploaded (or replaced) their profile photo. The photo is a
// high-sensitivity PII class living ONLY in the private WORKER_PHOTOS_BUCKET; this
// event carries the opaque worker_id and NOTHING else — never the object key, a URL,
// dimensions, or bytes (§2). Replacing a photo re-emits this same event.
export const WorkerPhotoUploadedPayload = z
  .object({
    worker_id: uuidSchema,
  })
  .strict();

// ADR-0032 — the worker removed their profile photo (pointer cleared + object
// best-effort deleted). Same PII posture: opaque worker_id only.
export const WorkerPhotoRemovedPayload = z
  .object({
    worker_id: uuidSchema,
  })
  .strict();

// ADR-0026 Phase 1 — opaque rotating refresh token reuse detection. A previously
// USED refresh token was replayed (token theft / a leaked token re-presented) ⇒ the
// whole token FAMILY is revoked and the worker is forced back to OTP. PII-FREE: the
// opaque worker id + the opaque family id (a UUID lineage handle) ONLY — the refresh
// TOKEN VALUE (and its sha256) is NEVER carried (CLAUDE.md invariant #2; mirrors the
// OTP HMAC rule). No phone, no token, no session-secret.
export const WorkerRefreshReuseDetectedPayload = z.object({
  worker_id: uuidSchema,
  family_id: uuidSchema,
});

// ADR-0026 Phase 1 — the worker revoked every active session (logout-all). PII-FREE:
// the opaque worker id + the non-negative count of sessions revoked ONLY. No session
// ids, no tokens, no phone.
export const WorkerLoggedOutAllPayload = z.object({
  worker_id: uuidSchema,
  sessions_revoked: z.number().int().nonnegative(),
});

// ADR-0026 Phase 2 — trusted-device binding. A device was registered on a fresh OTP
// login / revoked from the device list. PII-FREE: the opaque worker id + the device ROW
// uuid (`worker_devices.id`) ONLY. The `device_hash` (keyed HMAC of the client device
// id), the raw client device id, the `push_token`, and platform/model/app_version —
// NONE appear here (CLAUDE.md invariant #2; mirrors how the events above carry the
// family/session uuid, never the token value). The device row uuid is an opaque handle.
export const WorkerDeviceRegisteredPayload = z.object({
  worker_id: uuidSchema,
  device_id: uuidSchema,
});

export const WorkerDeviceRevokedPayload = z.object({
  worker_id: uuidSchema,
  device_id: uuidSchema,
});

// ADR-0034 — server-initiated push. A push was SENT / FAILED for a worker.
//
// PII-FREE and DELIBERATELY MINIMAL. The `push_token` is the delivery ADDRESS and a
// secret: it must NEVER appear here (nor in logs / ai_jobs / audit_logs) — the same
// line `worker_devices.push_token` already holds. The rendered COPY is never carried
// either: it is static and server-rendered from NOTIFICATION_TEMPLATES, so it is fully
// reconstructible from `type` alone. `source_event_id` is the event that triggered the
// push, so the spine stays traceable without duplicating anything.
//
// `.strict()` on BOTH so a future field cannot be smuggled in without a version bump
// (§8) — in particular a token or a body of provider output.
export const WorkerPushSentPayload = z
  .object({
    worker_id: uuidSchema,
    source_event_id: uuidSchema,
    /** Coarse NotificationType (e.g. "security") — never free text. */
    type: z.string().min(1).max(64),
    /** How many devices it went to. A count, never the device ids or tokens. */
    device_count: z.number().int().nonnegative(),
  })
  .strict();

export const WorkerPushSendFailedPayload = z
  .object({
    worker_id: uuidSchema,
    source_event_id: uuidSchema,
    /** Closed enum — never a provider response body (which echoes the token). */
    reason: z.enum(["unregistered", "invalid_argument", "quota", "transport", "provider_error"]),
  })
  .strict();

// TD92 — a push token was claimed FROM another worker's device rows (steal on register /
// push-token update). PII-FREE: opaque losing worker id + count of stale rows that were
// cleared. The ACTOR (winning worker) is the event envelope's actor_id. The token itself
// NEVER appears (CLAUDE.md invariant #2). v1.
export const WorkerPushTokenClaimedPayload = z
  .object({
    /** The worker WHO LOST the token (their devices were cleared). */
    worker_id: uuidSchema,
    /** How many of that worker's stale device rows were cleared. */
    device_count: z.number().int().nonnegative(),
  })
  .strict();

// ADR-0026 Phase 5 — DPDP worker-initiated account deletion. The worker's identity row
// their identity join nulled (D3). PII-FREE: the now-erased worker's opaque id + non-negative
// COUNTS/FLAGS only — sessions/devices revoked, storage objects deleted/failed, and whether a
// PIN existed. The phone, phone_hash, name, device hash, resume object keys, and the OTP code
// NEVER appear here (CLAUDE.md invariant #2; "record the fact + counts, never the value"). This
// event is the DURABLE record of the deletion — the worker row itself is gone.
export const WorkerAccountDeletedPayload = z
  .object({
    worker_id: uuidSchema,
    sessions_revoked: z.number().int().nonnegative(),
    devices_revoked: z.number().int().nonnegative(),
    storage_objects_deleted: z.number().int().nonnegative(),
    storage_objects_failed: z.number().int().nonnegative(),
    had_pin: z.boolean(),
  })
  .strict();

// ADR-0031 — the 7-day grace window around the erasure above. `scheduled_for` is the DUE
// time of the hard-delete (a system timestamp, not PII). Opaque worker_id ONLY — never a
// phone/phone_hash/name; .strict() so a stray PII field can never ride along (§2).
export const WorkerDeletionScheduledPayload = z
  .object({
    worker_id: uuidSchema,
    scheduled_for: isoDateTimeSchema,
  })
  .strict();

// ADR-0031 — the worker cancelled a pending deletion during grace. Deliberately carries
// NOTHING but the opaque id: what was cancelled (and when it was due) is recoverable from
// the paired worker.deletion_scheduled event on the same worker_id.
export const WorkerDeletionCancelledPayload = z
  .object({
    worker_id: uuidSchema,
  })
  .strict();

// ---------------------------------------------------------------------------
// worker.pin_* — device-bound unlock PIN (ADR-0026 Phase 3).
//
// The PIN NEVER authenticates from scratch — a correct PIN only unlocks an already
// device-bound session. These record the PIN lifecycle (set / verified / verify-failed /
// locked / reset) for the audit spine — the PIN sibling of the `worker.device_*` events.
//
// PII-FREE BY CONSTRUCTION (CLAUDE.md invariant #2): the raw PIN, the `pin_hash`, the
// throttle state, the raw client device id / device fingerprint, and the phone NEVER
// appear here. The ONLY fields are the opaque worker id, the opaque device ROW uuid
// (`worker_devices.id`, same handle the `device_*` events carry), and bounded ints/bools
// for the lockout escalation. `.strict()` STRUCTURALLY rejects any extra (potentially
// PII-shaped) key at validation time — a careless caller cannot smuggle a value onto the
// spine. All v1 (version-never-mutate).
// ---------------------------------------------------------------------------

/** A worker set (or replaced) their device-unlock PIN. The opaque worker id ONLY —
 * never the PIN, the pin_hash, or any throttle/device value. `.strict()` backstop. */
export const WorkerPinSetPayload = z
  .object({
    worker_id: uuidSchema,
  })
  .strict();
export type WorkerPinSetPayload = z.infer<typeof WorkerPinSetPayload>;

/** A device-bound PIN was verified successfully (a fresh session was minted). The opaque
 * worker id + the device ROW uuid the PIN rode ONLY — never the PIN or any secret. */
export const WorkerPinVerifiedPayload = z
  .object({
    worker_id: uuidSchema,
    device_id: uuidSchema,
  })
  .strict();
export type WorkerPinVerifiedPayload = z.infer<typeof WorkerPinVerifiedPayload>;

/** A device-bound PIN verify FAILED (wrong PIN / locked / untrusted-device / invalidated
 * — the client sees ONE neutral 401; ops gets this distinct PII-free fact). The opaque
 * worker id + the device ROW uuid ONLY — never the submitted PIN or a reason value. */
export const WorkerPinVerifyFailedPayload = z
  .object({
    worker_id: uuidSchema,
    device_id: uuidSchema,
  })
  .strict();
export type WorkerPinVerifyFailedPayload = z.infer<typeof WorkerPinVerifyFailedPayload>;

/** A PIN lockout escalation step fired: the transient lockout cycle bumped, and when it
 * reaches the configured K cycles `force_otp` is true (the PIN is durably invalidated until
 * an OTP-gated reset). Opaque worker id + device ROW uuid + the integer cycle + the boolean
 * ONLY — never the PIN, the hash, or any throttle timestamp. */
export const WorkerPinLockedPayload = z
  .object({
    worker_id: uuidSchema,
    device_id: uuidSchema,
    lockout_cycle: z.number().int().nonnegative(),
    force_otp: z.boolean().default(false),
  })
  .strict();
export type WorkerPinLockedPayload = z.infer<typeof WorkerPinLockedPayload>;

/** A worker reset their PIN through the OTP-gated reset flow (a new PIN was set, clearing
 * the throttle + force-OTP state). The opaque worker id ONLY — never the new PIN, the old
 * hash, the OTP, or the phone. `.strict()` backstop. */
export const WorkerPinResetPayload = z
  .object({
    worker_id: uuidSchema,
  })
  .strict();
export type WorkerPinResetPayload = z.infer<typeof WorkerPinResetPayload>;

// ---------------------------------------------------------------------------
// *.otp_send_cap_exceeded — OTP-5 global daily send circuit-breaker (the SPEND
// ceiling) breach, on BOTH the worker SMS and payer email real-send paths.
//
// AGGREGATE / PII-FREE BY CONSTRUCTION: this records the FACT that the platform-wide
// daily REAL-send breaker tripped — it carries NO worker/payer identity, NO phone,
// NO email, NO raw IP, NO code, NO hash of any of those (CLAUDE.md invariant #2). The
// ONLY fields are the channel KIND enum, the cap KIND literal, the integer limit, and
// the UTC-day string the breach happened on. There is deliberately NO id field that
// could carry an account handle — exactly the "record the fact, not the value" rule.
// Emitted ONCE per breach, in addition to (never instead of) the neutral throttle
// response the caller already returns — so ops can alert on the spend ceiling without
// parsing any per-account data. `worker.otp_send_cap_exceeded` (channel "worker_sms")
// and `payer.otp_send_cap_exceeded` (channel "payer_email") share this exact shape.
// ---------------------------------------------------------------------------

/** Which real-send path the global breaker tripped on. Enum-only → no PII. */
export const OTP_SEND_CAP_CHANNELS = ["worker_sms", "payer_email"] as const;
export const OtpSendCapChannel = z.enum(OTP_SEND_CAP_CHANNELS);
export type OtpSendCapChannel = z.infer<typeof OtpSendCapChannel>;

/** The aggregate, PII-free breach payload (worker + payer share this shape). */
const otpSendCapExceededShape = {
  channel: OtpSendCapChannel,
  // Pinned literal — there is exactly one cap kind (the global daily ceiling). Keeping
  // it a literal (not free text) STRUCTURALLY guarantees no PII can be smuggled here.
  cap: z.literal("global_daily"),
  /** The configured limit the breach was measured against (0 = paused = kill-switch). */
  limit: z.number().int().nonnegative(),
  /** The UTC-day window the breach happened on (`YYYYMMDD`) — never a timestamp/PII. */
  window: z.string().regex(/^\d{8}$/, "window must be a UTC-day stamp YYYYMMDD"),
} as const;

export const WorkerOtpSendCapExceededPayload = z.object(otpSendCapExceededShape);
export type WorkerOtpSendCapExceededPayload = z.infer<typeof WorkerOtpSendCapExceededPayload>;

export const PayerOtpSendCapExceededPayload = z.object(otpSendCapExceededShape);
export type PayerOtpSendCapExceededPayload = z.infer<typeof PayerOtpSendCapExceededPayload>;

/**
 * #2754 item 2 — the company sign-in SMS path's own daily ceiling tripped
 * (`PAYER_SMS_OTP_GLOBAL_MAX_SENDS_PER_DAY`). Its own event, not a third `channel` on the shape
 * above: that enum is closed. The same aggregate, PII-free facts: the cap kind, the limit and the
 * UTC day. No payer id, phone, IP or code.
 */
export const PayerSmsSendCapExceededPayload = z
  .object({
    cap: otpSendCapExceededShape.cap,
    limit: otpSendCapExceededShape.limit,
    window: otpSendCapExceededShape.window,
  })
  .strict();
export type PayerSmsSendCapExceededPayload = z.infer<typeof PayerSmsSendCapExceededPayload>;

// ---------------------------------------------------------------------------
// worker.otp_send_failed — F4 (#168): provider-side SMS send-failure signal on the
// worker OTP path. Fast2SMS is the ONLY send path (real-only, no console/mock), so a
// send failure was previously visible only as a logger.error — invisible to the event
// spine ops watches. AGGREGATE / PII-FREE BY CONSTRUCTION: the provider LITERAL + a
// failure-KIND enum ONLY — no phone, no phone_hash, no worker id, no OTP code, no HTTP
// status code, and no free text a status/response body could smuggle PII through
// (CLAUDE.md invariant #2 — "record the fact, not the value"). Emitted ONCE per failed
// send, in addition to (never instead of) the neutral 502 the caller already returns.
// ---------------------------------------------------------------------------

/**
 * How the real send failed. Enum-only → no PII / no status-code free text:
 *   - "transport"          the HTTPS request itself failed (network/DNS/TLS)
 *   - "http_error"         the provider answered with a non-2xx HTTP status
 *   - "provider_rejected"  the provider answered 200 but did not accept the message
 *                          (`return:false`) or returned an unparseable body
 */
export const OTP_SEND_FAILURE_REASONS = ["transport", "http_error", "provider_rejected"] as const;
export const OtpSendFailureReason = z.enum(OTP_SEND_FAILURE_REASONS);
export type OtpSendFailureReason = z.infer<typeof OtpSendFailureReason>;

/** The aggregate, PII-free send-failure payload. `.strict()` backstop. */
export const WorkerOtpSendFailedPayload = z
  .object({
    // Pinned literal — Fast2SMS is the only worker-SMS provider (§1 exit criteria).
    // Keeping it a literal (not free text) STRUCTURALLY guarantees no PII here.
    provider: z.literal("fast2sms"),
    reason: OtpSendFailureReason,
  })
  .strict();
export type WorkerOtpSendFailedPayload = z.infer<typeof WorkerOtpSendFailedPayload>;

/**
 * The RETENTION signal (§X.6, previously NOT FOUND on the spine): an authenticated worker
 * was active on a given UTC day. This is the denominator every activation/retention question
 * needs — "did the referred worker come back?" — and without it the referral funnel ends at
 * install and goes dark.
 *
 * AT MOST ONCE PER WORKER PER UTC DAY, by construction: the producer keys the events-table
 * idempotency key on `worker.active:<worker_id>:<day>`, so a worker making a thousand requests
 * writes exactly one row. The event is therefore a coarse DAILY-ACTIVE fact, NOT a request
 * log — it deliberately carries no route, no session id, no ip/ip_hash, no user-agent, and no
 * timestamp finer than the day, so it can never be turned into a per-worker movement trace.
 *
 * PII-FREE: the opaque worker id + a `YYYY-MM-DD` UTC day bucket ONLY. `.strict()` blocks
 * smuggling a phone / route / device id alongside.
 */
export const WorkerActivePayload = z
  .object({
    worker_id: uuidSchema,
    /** COARSE UTC day bucket `YYYY-MM-DD` — never a timestamp (that would be a trace). */
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "day must be a UTC day bucket YYYY-MM-DD"),
  })
  .strict();
export type WorkerActivePayload = z.infer<typeof WorkerActivePayload>;

/**
 * #2701 — a SUSPENDED worker was issued the short-lived restricted token that opens only the
 * DPDP exits. PII-FREE: the opaque worker id and the token lifetime in seconds ONLY. Never the
 * token, a scope string, a phone, a phone hash, a route or a reason.
 */
export const WorkerRestrictedSessionIssuedPayload = z
  .object({
    worker_id: uuidSchema,
    expires_in_seconds: z.number().int().positive().max(3600),
  })
  .strict();
export type WorkerRestrictedSessionIssuedPayload = z.infer<
  typeof WorkerRestrictedSessionIssuedPayload
>;

// ---------------------------------------------------------------------------
// consent.*
// ---------------------------------------------------------------------------
export const ConsentAcceptedPayload = z.object({
  worker_id: uuidSchema,
  consent_id: uuidSchema,
  consent_version: z.string().min(1).max(32),
  purposes: z.array(z.string().min(1).max(64)).min(1),
  accepted_at: isoDateTimeSchema,
});

/** TD69 — DPDP consent withdrawal (`POST /consent/withdraw`). PII-free: opaque
 * worker id + an aggregate count of sessions revoked, no session ids. */
export const ConsentRevokedPayload = z.object({
  worker_id: uuidSchema,
  sessions_revoked: z.number().int().min(0),
});

/**
 * E0 C-2 — the per-purpose exit: a NEW consent row was written omitting the two
 * employer-contact purposes, while everything else was carried over. PII-free: the
 * opaque ids and the closed purpose strings that were REMOVED. Distinct from
 * `consent.revoked` (all-or-nothing + session revocation) because the audit trail must
 * say which act happened; a later reader cannot reconstruct that from a new row alone.
 */
export const ConsentPurposesWithdrawnPayload = z.object({
  worker_id: uuidSchema,
  consent_id: uuidSchema,
  withdrawn_purposes: z.array(z.string().min(1).max(64)).min(1).max(20),
});

/**
 * #2541 (CEO pack v1 A4 #9) — the worker's answer to the sign-up age question, given with
 * `POST /consent/accept`. THIS IS THE RECORD OF THE DECLARATION; no table holds it.
 *
 * `age_18_plus: true` → consent was recorded and `consent_id` names that row.
 * `age_18_plus: false` → nothing was recorded (no consent row, so nothing may be processed) and
 * `consent_id` is null. The refine pins that pairing so a "minor with a consent row" can never
 * be written to the spine.
 *
 * PII-free: a self-declared yes/no only — never a birth year or a date of birth (owner ruling
 * 2026-11-04). `.strict()` keeps a later "helpful" field from carrying one.
 */
export const ConsentAgeDeclaredPayload = z
  .object({
    worker_id: uuidSchema,
    age_18_plus: z.boolean(),
    consent_id: uuidSchema.nullable(),
  })
  .strict()
  .refine((v) => v.age_18_plus === (v.consent_id !== null), {
    message: "consent_id is set exactly when age_18_plus is true",
  });
export type ConsentAgeDeclaredPayload = z.infer<typeof ConsentAgeDeclaredPayload>;

/**
 * `consent.purposes_granted` v1 (2026-11-04) — the mirror of `consent.purposes_withdrawn`: an existing
 * worker, shown the approved employer-sharing notice, opted in, and the server wrote a NEW consent
 * row adding the employer-contact purposes to everything his latest row already held. The two
 * purposes are a CLOSED set (a grant can add nothing else), and `consent_version` is the notice
 * version he was shown. `.strict()`: no name, phone or purpose list beyond the grant rides along.
 */
export const ConsentPurposesGrantedPayload = z
  .object({
    worker_id: uuidSchema,
    consent_id: uuidSchema,
    consent_version: z.string().min(1).max(32),
    granted_purposes: z
      .array(z.enum(["employer_sharing", "employer_messaging"]))
      .min(1)
      .max(2),
  })
  .strict();

// ---------------------------------------------------------------------------
// chat.*
// ---------------------------------------------------------------------------
const messageType = z.enum(["text", "voice", "system"]);

export const ChatSessionStartedPayload = z.object({
  session_id: uuidSchema,
  worker_id: uuidSchema,
});

export const ChatMessageReceivedPayload = z.object({
  session_id: uuidSchema,
  worker_id: uuidSchema,
  message_id: uuidSchema,
  message_type: messageType,
  has_voice_note: z.boolean().default(false),
});

export const ChatMessageSentPayload = z.object({
  session_id: uuidSchema,
  worker_id: uuidSchema,
  message_id: uuidSchema,
  message_type: messageType,
});

/**
 * A session that did not finish, closed by the system rather than by the worker: the idle sweep,
 * or (#1744) a worker's explicit redo superseding an early-finish leftover. Same payload either way.
 *
 * COUNTS ONLY — no message text, no answer values, no free text of any kind. This is the
 * audit fact that an interview ended without finishing plus the shape of what was
 * salvaged; the words themselves live in `chat_messages` and never in an event (§2).
 *
 * `transcript_recovered` is the honest half of the record. The in-flight interview lives
 * in Redis under an idle TTL, so a session found after that TTL lapsed has no transcript
 * left to write — only the periodic `conversation_state` checkpoint. Without this flag a
 * reader cannot tell "abandoned with 12 messages preserved" from "abandoned, transcript
 * already gone", and those are very different data-loss stories.
 */
export const ChatSessionAbandonedPayload = z.object({
  session_id: uuidSchema,
  worker_id: uuidSchema,
  /** Whether the Redis buffer was still alive, i.e. whether the transcript was saved. */
  transcript_recovered: z.boolean(),
  /** `chat_messages` rows written by the sweep. 0 when the buffer had already expired. */
  messages_preserved: z.number().int().nonnegative(),
  /** `worker_pack_answers` rows written by the sweep. */
  answers_preserved: z.number().int().nonnegative(),
  /**
   * Whole minutes between the session's last recorded activity and the close. At least
   * CHAT_ABANDON_AFTER_SECONDS / 60 for a sweep close; possibly less when a redo superseded an
   * early-finish leftover (#1744).
   */
  idle_minutes: z.number().int().nonnegative(),
  /**
   * HOW FAR INTO THE INTERVIEW THE WORKER GOT BEFORE WALKING AWAY (R6 §5).
   *
   * WHY THIS FIELD IS THE POINT OF THE EVENT NOW. `profile.interview_completed` already carries
   * `ask_count`, so completion-by-ask-index was computable for workers who FINISHED — which is
   * the half that cannot tell you where people leave. Without this the drop-off curve has no
   * numerator, and the real ceiling on interview length stays a matter of argument rather than
   * measurement. R6 §5: "If drop-off spikes at ask 28, that is the answer and no amount of
   * budget changes it."
   *
   * NULLABLE, AND NULL IS A REAL STATE rather than a default nobody set: the sweep runs on a
   * session whose Redis buffer may already have expired (`transcript_recovered: false`), and in
   * that case the ask count is genuinely unknown. Recording 0 would put a fabricated spike at
   * index zero into the one number this field exists to make honest.
   *
   * ADDITIVE AND DEFAULTED, so every row written before it validates unchanged and no consumer
   * of this event has to know it exists.
   */
  engine_asks: z.number().int().nonnegative().max(200).nullable().default(null),
});

// ---------------------------------------------------------------------------
// voice_note.*
// ---------------------------------------------------------------------------
/** Max voice-note duration is 120 seconds in Phase 1. */
export const MAX_VOICE_NOTE_SECONDS = 120;
const voiceDuration = z.number().positive().max(MAX_VOICE_NOTE_SECONDS);

export const VoiceNoteUploadedPayload = z.object({
  voice_note_id: uuidSchema,
  worker_id: uuidSchema,
  session_id: uuidSchema,
  duration_seconds: voiceDuration,
  storage_path: z.string().min(1).max(512),
});

export const VoiceNoteTranscriptionRequestedPayload = z.object({
  voice_note_id: uuidSchema,
  worker_id: uuidSchema,
  ai_job_id: uuidSchema,
});

export const VoiceNoteTranscriptionCompletedPayload = z.object({
  voice_note_id: uuidSchema,
  worker_id: uuidSchema,
  ai_job_id: uuidSchema,
  transcript_confidence: z.number().min(0).max(1).nullable().default(null),
  transcript_length: z.number().int().nonnegative().nullable().default(null),
  // COUNT only of the derived English translation — never the text itself (raw
  // worker PII lives only on the voice_notes row). Nullable/defaulted → additive
  // and backward compatible with already-emitted v1 events.
  transcript_english_length: z.number().int().nonnegative().nullable().default(null),
});

/** Terminal failure of an async transcription job (mirrors profile.extraction_failed). */
export const VoiceNoteTranscriptionFailedPayload = z.object({
  voice_note_id: uuidSchema,
  worker_id: uuidSchema,
  ai_job_id: uuidSchema,
  reason: z.string().min(1).max(256),
});

// ---------------------------------------------------------------------------
// profile.*
// ---------------------------------------------------------------------------
const profileStatus = z.enum(["draft", "extracting", "extracted", "confirmed"]);
// Task 1 — the road that produced the profile (`worker_profiles.source`).
// Closed vocabulary, shared by the profile/resume payloads below. Nullable
// with a null default: rows written before migration 0107 carry no road, and
// an additive field must never break an old emitter or reader.
const profileSource = z.enum(["form", "chat"]);

export const ProfileExtractionRequestedPayload = z.object({
  worker_id: uuidSchema,
  session_id: uuidSchema.nullable().default(null),
  ai_job_id: uuidSchema,
});

export const ProfileExtractionCompletedPayload = z.object({
  worker_id: uuidSchema,
  profile_id: uuidSchema,
  ai_job_id: uuidSchema,
  profile_status: profileStatus,
  field_count: z.number().int().nonnegative().default(0),
});

export const ProfileConfirmedPayload = z.object({
  worker_id: uuidSchema,
  profile_id: uuidSchema,
  confirmed_at: isoDateTimeSchema,
  profile_source: profileSource.nullable().default(null),
});

/** Terminal failure of an async (BullMQ) extraction job — keeps failures in the stream. */
export const ProfileExtractionFailedPayload = z.object({
  worker_id: uuidSchema,
  session_id: uuidSchema.nullable().default(null),
  ai_job_id: uuidSchema,
  reason: z.string().min(1).max(256),
});

/**
 * The stateful interview has collected enough to extract a profile — emitted by
 * the chat turn when the engine flips `extraction_ready`. Lets the backend gate
 * extraction on a worker signal rather than guessing. PII-free: ids, the
 * role-family slug, interview topic ids, and counts only.
 */
export const ProfileExtractionReadyPayload = z.object({
  worker_id: uuidSchema,
  session_id: uuidSchema.nullable().default(null),
  role_family: z.string().min(1).max(64).default("cnc_vmc"),
  turn_count: z.number().int().nonnegative().default(0),
  /** Interview topic ids answered so far (e.g. "role", "machines") — never PII.
   * Must be lowercase slugs (a-z, underscore) only — enforced by regex. */
  answered_topics: z
    .array(
      z
        .string()
        .min(1)
        .max(40)
        .regex(/^[a-z_]+$/, "topic_id must be lowercase slug ([a-z_]+)"),
    )
    .max(50)
    .default([]),
});

// ---------------------------------------------------------------------------
// action.* — worker-side behavioural actions (the Learn-layer event stream).
//
// Generic, extensible recorder: one event name carries a controlled
// `action_type` so new actions are a DATA change (extend ACTION_TYPES), never a
// schema rebuild — matching the "taxonomy as data" mandate. PRIVACY: payloads
// carry ids/enums/short non-PII signals only; the API boundary rejects raw PII.
// NOTE: employer/match feedback signals (shortlist/reject/hire/no-show) are NOT
// here — that learning loop is deferred with matching.
// ---------------------------------------------------------------------------
export const ACTION_TYPES = [
  "profile_reviewed", // worker reviewed the extracted profile before confirming (BR-W-05)
  "profile_edited", // worker corrected/edited a profile field (BR-W-09)
  "profile_enriched", // worker added/enriched profile detail when prompted
  "resume_viewed", // worker opened the generated resume
  "resume_downloaded", // worker downloaded the resume PDF (BR-W-04)
  "resume_shared", // worker shared the resume
  "voice_note_played", // worker played back a voice note
  "onboarding_step_completed", // worker finished an onboarding step (offline-tolerant resume)
  "app_opened", // engagement signal
  "language_changed", // worker switched preferred language
  // ── The voice form (#639/#694) ────────────────────────────────────────────────
  // Both are ENGAGEMENT signals with a worker attached, which is the whole reason
  // they belong here and not only in the Firebase mirror: "this worker cannot read
  // the screen" is only actionable if you know WHICH worker, and Firebase carries no
  // join key back to one by design.
  //
  // A MANUAL replay of a question's audio — never autoplay. A deliberate replay is
  // the cleanest signal available that the worker is not reading the screen;
  // autoplay noise would destroy it, which is why the client only records the tap.
  "question_audio_played",
  // The worker answered a voice-form question BY SPEAKING rather than tapping a chip.
  "profiling_answer_spoken",
] as const;
export const ActionType = z.enum(ACTION_TYPES);
export type ActionType = z.infer<typeof ActionType>;

/** What the action was about (the worker is always the actor + subject). */
export const ACTION_TARGET_TYPES = [
  "profile",
  "resume",
  "voice_note",
  "chat_session",
  "onboarding",
  "app",
  "language",
] as const;
export const ActionTargetType = z.enum(ACTION_TARGET_TYPES);
export type ActionTargetType = z.infer<typeof ActionTargetType>;

/** Where the action originated. */
export const ACTION_SOURCE_SURFACES = ["worker_app", "ops_console", "system"] as const;
export const ActionSourceSurface = z.enum(ACTION_SOURCE_SURFACES);

/**
 * Bounded, non-PII context bag. Values are primitives only and strings are
 * short — this keeps the behavioural stream cheap and makes it hard to smuggle
 * PII through. The API also rejects phone/email-like strings at capture time.
 */
const actionContextValue = z.union([z.string().max(120), z.number(), z.boolean()]);
export const ActionContextSchema = z
  .record(z.string().min(1).max(40), actionContextValue)
  .refine((o) => Object.keys(o).length <= 20, { message: "context may have at most 20 keys" });

export const ActionRecordedPayload = z.object({
  worker_id: uuidSchema,
  action_type: ActionType,
  target_type: ActionTargetType.nullable().default(null),
  target_id: uuidSchema.nullable().default(null),
  /** Client-reported time the action happened (supports offline batch flush). */
  client_occurred_at: isoDateTimeSchema.nullable().default(null),
  source_surface: ActionSourceSurface.default("worker_app"),
  context: ActionContextSchema.default({}),
});

// ---------------------------------------------------------------------------
// resume.*
// ---------------------------------------------------------------------------
// ADR-0043 — résumé history. Which flow a generated résumé was made from, and what started the
// generation. Closed vocabularies shared with the database CHECKs (`RESUME_SOURCES`,
// `RESUME_GENERATION_TRIGGERS`); both nullable with a null default so an emitter that predates
// them — and every pre-0125 row a regenerate reads — stays valid.
const resumeSource = z.enum(RESUME_SOURCES);
const resumeGenerationTrigger = z.enum(RESUME_GENERATION_TRIGGERS);

export const ResumeGeneratedPayload = z.object({
  worker_id: uuidSchema,
  profile_id: uuidSchema,
  resume_id: uuidSchema,
  version: z.number().int().positive().default(1),
  format: z.enum(["text", "json"]).default("text"),
  profile_source: profileSource.nullable().default(null),
  /** The history card's label: `profile_source`, except an accepted CV import wins (ruling R1). */
  resume_source: resumeSource.nullable().default(null),
  trigger: resumeGenerationTrigger.nullable().default(null),
});

/** A worker downloaded a resume (the PDF, or the raw text/json). IDs + enum only. */
export const ResumeDownloadedPayload = z.object({
  worker_id: uuidSchema,
  resume_id: uuidSchema,
  version: z.number().int().positive().default(1),
  format: z.enum(["pdf", "text", "json"]).default("pdf"),
});

/** A newer resume version was generated for a worker (re-run as the profile grows). */
export const ResumeRegeneratedPayload = z.object({
  worker_id: uuidSchema,
  profile_id: uuidSchema,
  resume_id: uuidSchema,
  version: z.number().int().positive().default(1),
  previous_version: z.number().int().positive().nullable().default(null),
  format: z.enum(["text", "json"]).default("text"),
  resume_source: resumeSource.nullable().default(null),
  trigger: resumeGenerationTrigger.nullable().default(null),
});

/** A worker shared a resume. `channel` is an enum (no free text → no PII / no link leakage). */
export const ResumeSharedPayload = z.object({
  worker_id: uuidSchema,
  resume_id: uuidSchema,
  version: z.number().int().positive().default(1),
  channel: z.enum(["whatsapp", "link", "download", "other"]).default("link"),
});

/**
 * A worker corrected an extracted profile field (#1311 backend half, NOT #1318).
 *
 * IDS + CLOSED FIELD ENUM ONLY — the corrected values live in the authored stores
 * (`worker_profile_skill`, `worker_education`, …), never here. `field` names which
 * extracted fact moved; `correction_id` is the `profile_correction` row; `session_id`
 * is the pinned interview the correction anchors to. No free text, no values, no PII —
 * the same discipline as every `resume.*` sibling above.
 */
export const ResumeEditedPayload = z.object({
  worker_id: uuidSchema,
  profile_id: uuidSchema,
  correction_id: uuidSchema,
  session_id: uuidSchema,
  field: z.enum(["skills", "machines", "experience", "education", "certificates"]),
});

/**
 * A worker edited one of the résumé SAFE FIELDS (#1318; owner ruling 2026-09-27) — VERSION 2.
 *
 * WHY A NEW NAME AND NOT A WIDER v1. v1 (`ResumeEditedPayload` above) is the extracted-profile
 * CORRECTION event: `correction_id`/`session_id`/`profile_id` are REQUIRED because every v1 fact is
 * a `profile_correction` row anchored to a pinned interview. A safe-field edit (name, photo, the two
 * display prefs) has none of the three, so it could only ride v1 by relaxing shipped required
 * fields or widening a shipped enum — both mutate a shipped schema (CLAUDE.md §3), and the registry
 * allows one version per NAME. v1 stays exactly as it is and keeps its emitter
 * (`ExtractedCorrectionsService`); v2 is the `profile.viewed_v2` precedent: new name, v1 untouched.
 *
 * EMITTED ONLY FOR A REAL CHANGE ON A WORKER WHO ALREADY HAS A RÉSUMÉ — onboarding name capture and
 * a pre-résumé avatar are not résumé edits. One event per changed field.
 *
 * PII-FREE BY CONSTRUCTION: two opaque ids and a closed field enum. No value in either direction —
 * not the name, not the photo's storage key, not even the resulting boolean of a pref — and
 * `.strict()`, so a value cannot be smuggled in beside them without a version bump.
 */
export const ResumeEditedV2Payload = z
  .object({
    worker_id: uuidSchema,
    /** The worker's LATEST résumé at the time of the edit — the one the edit re-renders. */
    resume_id: uuidSchema,
    field: z.enum(["name", "photo", "show_photo", "night_shift_ready"]),
  })
  .strict();
export type ResumeEditedV2Payload = z.infer<typeof ResumeEditedV2Payload>;

/**
 * A worker CHANGED their résumé skin (#1801; owner ruling 2026-09-28, "Plumbing, Neela only").
 *
 * PER-WORKER PREFERENCE, so the subject is the worker and there is NO `resume_id`: the skin applies
 * to every future and re-rendered `bb_trade` sheet of theirs, not to one generated row.
 *
 * EMITTED ONLY FOR A PERSISTED REAL CHANGE — never for a preview tap, never for re-selecting the
 * skin already held — and in the SAME transaction as the `worker_resume_skin` write, so the event
 * and the preference cannot disagree.
 *
 * `previous_skin` is NULL for the worker's first explicit choice (they had no row, and were printing
 * in the house default). The skin enum is the closed `RESUME_SKINS` vocabulary — `neela` alone
 * today. BECAUSE A SHIPPED PAYLOAD IS FROZEN, a new skin reaching this enum is a new event
 * version, not an edit to this one.
 *
 * PII-FREE BY CONSTRUCTION: an opaque id and two closed enums, `.strict()`. No template id.
 */
export const ResumeSkinChangedPayload = z
  .object({
    worker_id: uuidSchema,
    skin: z.enum(RESUME_SKINS),
    previous_skin: z.enum(RESUME_SKINS).nullable(),
  })
  .strict();
export type ResumeSkinChangedPayload = z.infer<typeof ResumeSkinChangedPayload>;

// ---------------------------------------------------------------------------
// interview_kit.* (per-trade preparation kit — deterministic, render-once)
//
// PII-FREE BY CONSTRUCTION: kits are per-TRADE, not per-worker. Payloads carry a
// trade slug, the content version, and the deterministic kit id only — never a
// name, phone or any free text.
//
// ⚠ ONE EXCEPTION, ADDED DELIBERATELY: `interview_kit.downloaded.worker_id`. It is the
// same opaque internal UUID every other event's `subject_id`/`actor_id` already carries
// — not identity PII — and it exists because step 7 of the admin worker-journey funnel
// ("did this worker take the interview kit?") had NO signal at all otherwise. The route
// stays PUBLIC and unauthenticated; the id is attached only when a valid worker session
// token happens to be present, so it is ATTRIBUTION, never an auth requirement.
// ---------------------------------------------------------------------------
/** Trade slug, e.g. "cnc_operator". Lowercase letters/digits/underscores only. */
const tradeKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_]+$/, "trade_key must be a lowercase slug ([a-z0-9_])");
/** Deterministic kit id `{tradeKey}:v{contentVersion}` — the render-once identity. */
const kitIdSchema = z.string().min(1).max(96);
const contentVersionSchema = z.number().int().positive().default(1);

/** A per-trade kit PDF was rendered for the first time (and stored privately). */
export const InterviewKitRenderCompletedPayload = z.object({
  trade_key: tradeKeySchema,
  content_version: contentVersionSchema,
  kit_id: kitIdSchema,
});

/** A per-trade kit render attempt failed. `reason` is a short, PII-free code/phrase. */
export const InterviewKitRenderFailedPayload = z.object({
  trade_key: tradeKeySchema,
  content_version: contentVersionSchema,
  reason: z.string().min(1).max(256),
});

/** A kit was served/downloaded. `cache_hit` distinguishes a reuse from a first render. */
export const InterviewKitDownloadedPayload = z.object({
  trade_key: tradeKeySchema,
  content_version: contentVersionSchema,
  kit_id: kitIdSchema,
  source: z.enum(["worker_app", "web", "ops", "other"]).default("worker_app"),
  cache_hit: z.boolean().default(true),
  /**
   * OPTIONAL attribution — who downloaded it, when we can tell (admin journey step 7).
   *
   * ADDITIVE WIDEN, NO VERSION BUMP (stays v1), following the `ai.cost_recorded` precedent
   * (commit 26ad1598): `.nullable().default(null)` means every historical row and every
   * existing consumer is unaffected, and the default preserves the old implicit reading —
   * "we do not know who this was" — rather than inventing one.
   *
   * NULL IS THE NORMAL CASE AND MUST STAY THAT WAY. `GET /interview-kit/:tradeKey/download`
   * is deliberately unauthenticated (the content is per-trade and PII-free), so an anonymous
   * download is legitimate and emits exactly what it emits today. The id is filled in only
   * when a VALID worker session token happened to ride along. Anything that starts REQUIRING
   * this field has turned a public route into a private one.
   *
   * A zero count for a worker therefore means "no attributed download since this shipped",
   * never "this worker never took a kit" — the admin funnel surfaces that caveat explicitly.
   */
  worker_id: uuidSchema.nullable().default(null),
});

// ---------------------------------------------------------------------------
// ai.* (privacy + LLM lifecycle)
// ---------------------------------------------------------------------------
const requestId = z.string().min(1).max(128);

export const AiPseudonymizationStartedPayload = z.object({
  request_id: requestId,
  ai_job_id: uuidSchema.nullable().default(null),
  input_length: z.number().int().nonnegative().default(0),
});

export const AiPseudonymizationCompletedPayload = z.object({
  request_id: requestId,
  replaced_entities: z.number().int().nonnegative().default(0),
  blocked: z.boolean().default(false),
});

export const AiPseudonymizationFailedPayload = z.object({
  request_id: requestId,
  reason: z.string().min(1).max(256),
  /** A failed pseudonymization MUST result in a blocked LLM path (fail closed). */
  blocked: z.literal(true),
});

export const AiLlmCallRequestedPayload = z.object({
  request_id: requestId,
  model: z.string().min(1).max(128),
  purpose: z.enum(["profiling_respond", "profile_extract", "resume_generate"]),
});

export const AiLlmCallCompletedPayload = z.object({
  request_id: requestId,
  model: z.string().min(1).max(128),
  latency_ms: z.number().int().nonnegative().nullable().default(null),
  tokens_in: z.number().int().nonnegative().nullable().default(null),
  tokens_out: z.number().int().nonnegative().nullable().default(null),
});

export const AiLlmCallFailedPayload = z.object({
  request_id: requestId,
  model: z.string().min(1).max(128).nullable().default(null),
  error: z.string().min(1).max(512),
});

/**
 * AI task the spend belongs to — the FULL set the ai-service actually charges against, not the
 * subset `model_config.TaskType` happens to route.
 *
 * IT USED TO BE THREE, AND THAT WAS A CEILING ON WHAT COULD BE LEDGERED AT ALL. `ai.cost_recorded`
 * validates against this enum, and its one emitter swallows validation errors so the observability
 * event can never fail an extraction — so a task type missing from this list did not produce a
 * loud rejection, it produced NOTHING. `profile_parse` is the sharpest case: the Phase 8 cutover
 * deleted every per-turn model call and replaced them with that single parse, moving all of the
 * interview's model spend to a task this enum could not name.
 *
 * WIDENING AN ENUM IS BACKWARD COMPATIBLE IN THIS DIRECTION and only this one: every payload that
 * validated before still validates, and a reader switching on the old three sees no new value for
 * events it already understood. Removing one would break consumers (§3).
 *
 * Pinned to the ai-service's own task-type constants — `STT_TASK_TYPE`, `TTS_TASK_TYPE`,
 * `EMBEDDING_TASK_TYPE`, `PARSE_TASK_TYPE`, `model_config.TaskType` — by
 * `tests/test_task_type_ledger_parity.py`, which reads this enum out of this file so a new
 * provider surface cannot arrive unledgered a second time.
 */
const aiTaskType = z.enum([
  // Routed by `model_config.TaskType`.
  "profiling_chat_turn",
  "profile_extraction",
  "resume_generation",
  // Routed, but never in this enum until now — the interview's ONE LLM call.
  "profile_parse",
  "domain_match",
  // THE WORK-HISTORY REWRITE (#1350). Routed in `model_config._ROUTE_SHAPES` and charged like
  // any other call — once per employment stint for every worker who files a history, and once
  // more for a fresher's training description — and it was unnameable here, so every rupee of
  // it produced no `ai.cost_recorded` at all. Exactly the `profile_parse` failure this enum's
  // own comment describes, on the next route to arrive.
  "work_history_polish",
  // THE RESUME IMPORT PARSE (ADR-0041 RI-3). Routed in `model_config._ROUTE_SHAPES` and
  // charged once per uploaded document. Added in the SAME change that routes it, which is
  // the lesson the two entries above were each written to record after the fact.
  "resume_parse",
  // THE RESUME PROFILE SUMMARY (RI-summary, backend-only slice). Routed in
  // `model_config._ROUTE_SHAPES` as `resume_profile_summary` and charged once per
  // uploaded document, beside the parse — a second read of the same file for one
  // Hinglish line. Added in the SAME change that routes it, per the lesson above.
  "resume_profile_summary",
  // THE RESUME OPTION MAPPING (RI-autofill, owner override B). Routed in
  // `model_config._ROUTE_SHAPES` as `resume_option_map` and charged once per
  // form-routed document — a third read of the same file, this time against the
  // pack's closed options. Added in the SAME change that routes it.
  "resume_option_map",
  // THE COMPANION ROUTER (ADR-0046 Phase 1). Both routed in
  // `model_config._ROUTE_SHAPES` and charged per call: `companion_classify` once per
  // free-text message the v1 resolver missed, `companion_edit_parse` once more only
  // when that message classified as an edit. Added in the SAME change that routes
  // them, per the lesson the entries above record twice over.
  "companion_classify",
  "companion_edit_parse",
  // ADR-0046 PHASE 3 — the career answer. Routed in `model_config._ROUTE_SHAPES`
  // (`companion_career_answer`, Claude primary) and charged per answer, so it is nameable
  // here in the SAME change that routes it — the lesson the entries above record.
  "companion_career_answer",
  // ADR-0051 (#2027) — THE PROFILING-STAGE FREE CHAT. Both routed in
  // `model_config._ROUTE_SHAPES` and charged per call: `profiling_free_classify` once per
  // free-text message the deterministic checks did not settle (free mode and résumé mode),
  // `profiling_free_reply` once per casual or career answer. Added in the SAME change that
  // routes them, per the lesson the entries above record.
  "profiling_free_classify",
  "profiling_free_reply",
  // ADR-0051 RELEASE 2 — the rolling free-chat summary, routed in `model_config._ROUTE_SHAPES`
  // and charged once per fold (turns aging out of the reply's window). Added in the SAME change
  // that routes it.
  "profiling_free_summary",
  // ADR-0054 (#2127) — LIVE NEWS: one Claude call with the server-side web search tool, routed in
  // `model_config._ROUTE_SHAPES` and charged per call (tokens plus each search). Added in the SAME
  // change that names its contract.
  "profiling_free_news",
  // ADR-0057 (#2309) — THE PROFILING TURN'S UNDERSTANDING, routed in `model_config._ROUTE_SHAPES`
  // and charged once per typed profiling-chat message while `CHAT_TURN_UNDERSTANDING_ENABLED` is
  // armed. Added in the SAME change that routes it; its API caller lands in #2311.
  "profiling_turn_understand",
  // Provider calls with their own fail-closed allowlist keys, outside the LLM router.
  "stt_transcription",
  "tts_synthesis",
  "skill_embedding",
  // THE PAYER JOB-POSTING CHAT TURN, WHICH IS NOT `profiling_chat_turn` (#745).
  //
  // Two different chats, two different surfaces: `profiling_chat_turn` is the WORKER
  // profiling loop (`/profiling/respond`, routed in `model_config`), and this is the payer
  // job-posting composer (`/job-posting-chat/respond`). The payer route makes zero LLM
  // calls today; when its rephrase seam is armed the ai-service will register
  // `job_posting_chat_turn` in `model_config.TaskType` and stamp it on the metadata, so
  // the emitter in `JobPostingChatService` must already be using THAT name. Labelling it
  // `profiling_chat_turn` would have filed payer spend under the worker chat and needed a
  // second, invisible fix in apps/api on the day the seam went live — the kind of
  // follow-up that produced this defect class in the first place.
  "job_posting_chat_turn",
  // THE EMPLOYER VOICE-TOGGLE DESCRIPTION DRAFT. Routed in `model_config._ROUTE_SHAPES`
  // as `job_description_draft` and charged once per draft, beside the work-history
  // polish it mirrors. Added in the SAME change that routes it, per the lesson above.
  "job_description_draft",
]);

/**
 * The task-type vocabulary as runtime data (not just a type). `aiTaskType` itself stays
 * module-private; this is the list `AiAlertsService` uses to refuse an unclassifiable
 * stored task label BEFORE it reaches the alert-verdict payloads (which close over the
 * same enum) — a row that cannot name its task must not poison its task's evaluation.
 */
export const AI_TASK_TYPES: readonly string[] = aiTaskType.options;

/** Async AI job type. Mirrors `AI_JOB_TYPES` in @badabhai/types. */
const aiJobType = z.enum([
  "pseudonymization",
  "transcription",
  "profile_extraction",
  "resume_generation",
]);

/**
 * Cost + token accounting for one AI call (mirrors the AI service's
 * AICallMetadata). This is the cost/spend spine — guardrail flags travel with
 * it. PII-free by construction: ids, model name, token counts, INR estimate.
 */
export const AiCostRecordedPayload = z.object({
  ai_call_id: uuidSchema,
  request_id: requestId.nullable().default(null),
  ai_job_id: uuidSchema.nullable().default(null),
  // ── ATTRIBUTION (Phase 4) — additive widen, same shape/discipline as BL-23 below ──
  //
  // WHY THE `ai_job_id` JOIN WAS NOT ENOUGH. "What did this worker's profile cost?" was
  // answerable for exactly ONE task type: `profile_extraction`, whose `ai_jobs.input_ref`
  // carries `worker_id`/`session_id`. The DOMINANT profiling cost driver — the per-turn
  // interview call (`profiling_chat_turn`) — is emitted with `ai_job_id: null` BY DESIGN (an
  // interview turn is synchronous; there is no async job row to join through), and so are
  // `resume_generation`, `skill_embedding` and `job_posting_chat_turn`. Those four surfaces
  // had NO path back to a subject at all, so the single most-asked cost question read as
  // "₹0" rather than "not attributed" — the same silence-as-answer failure this event was
  // created to end.
  //
  // NULLABLE, AND THE NULL IS MEANINGFUL: payer-side spend (`skill_embedding` on a posting
  // write, `job_posting_chat_turn`) genuinely has no worker, and inventing one would be
  // worse than a null. A cost row is still valid with neither field, so every historical
  // row stays valid and no consumer breaks.
  //
  // §2 PRIVACY: both are OPAQUE INTERNAL UUIDs — the same identifier `subject_id` already
  // carries on dozens of events and the same one `ai_jobs.input_ref` already stores. No
  // name, phone, prompt, completion or transcript is added here, and none ever may be.
  worker_id: uuidSchema.nullable().default(null),
  session_id: uuidSchema.nullable().default(null),
  task_type: aiTaskType,
  model: z.string().min(1).max(128),
  provider: z.string().min(1).max(64),
  real_call: z.boolean().default(false),
  tokens_in: z.number().int().nonnegative().default(0),
  tokens_out: z.number().int().nonnegative().default(0),
  estimated_cost_inr: z.number().nonnegative().default(0),
  latency_ms: z.number().int().nonnegative().default(0),
  cost_alert: z.boolean().default(false),
  above_target: z.boolean().default(false),
  // BL-23: additive widen (docs/audit/22_REMEDIATION_BACKLOG.md) — mirrors
  // AICallMetadataSchema's own success/error_code/failure_reason (packages/
  // ai-contracts/src/common.ts) so a "spent ₹X successfully" row is distinguishable
  // from "spent ₹X and the call still failed". PII-free by construction: router.py's
  // own invariant is that error_code/failure_reason are EITHER a closed-set
  // LlmTransportError.reason_code OR a bare exception type name — never a raw
  // exception body, which might echo pseudonymized content.
  success: z.boolean().default(true),
  error_code: z.string().nullable().default(null),
  failure_reason: z.string().nullable().default(null),
  // ── TOKEN-AUDIT FIXES A3 / A-8 — additive widen, the same shape and discipline as BL-23 ──
  //
  // THE CACHE BUCKETS (A3). Every provider now reports prompt-cache tokens APART from
  // `tokens_in`, and `estimated_cost_inr` already prices them at their own multipliers (a cached
  // read bills a tenth of the input rate). Without them a cached call reads as cheap with no way
  // to see why, and "is caching working" has no answer.
  //
  // THE DISPATCH (A-8). How many provider attempts the call made and which models reached the
  // network, in order — so a fallback (more than one model) and a retry are countable from the
  // cost spine, not only from Langfuse.
  //
  // NULLABLE, AND THE NULL IS MEANINGFUL: every row written before this change validates
  // unchanged, and a null reads "not recorded", never "zero". Counts and model ids only (§2).
  cache_write_tokens: z.number().int().nonnegative().nullable().default(null),
  cache_read_tokens: z.number().int().nonnegative().nullable().default(null),
  attempt_count: z.number().int().nonnegative().nullable().default(null),
  candidates_tried: z.array(z.string().min(1).max(128)).max(8).nullable().default(null),
});
/** The task a cost record can be attributed to — see {@link aiTaskType}. */
export type AiCostTaskType = z.infer<typeof aiTaskType>;

/**
 * B2 (#2555) — `ai.cost_recorded` version 2: v1's shape plus the spend-time test-account flag
 * stamped WHEN THE MONEY IS SPENT.
 *
 * WHY A NEW NAME AND NOT AN OPTIONAL V1 FIELD. The flag changes what every reader
 * derives: a stamped `true`/`false` REPLACES the live-`workers` join, so a worker
 * deleted after spending keeps its true bucket instead of sliding into
 * `deleted_or_unattributed`. A silent v1 widen would let a stale reader keep joining
 * and mis-split without knowing the ground moved. A new name forces every reader to
 * opt in explicitly — and every reader did, in the same change.
 *
 * `is_test_account` is NULLABLE, and the null is meaningful: payer-side calls have no
 * worker to stamp (same rule as `worker_id` above), and a lookup failure records
 * unknown rather than failing the cost event. Readers coalesce null to the live join,
 * so a null v2 row degrades to exactly the v1 reading — never a guess.
 *
 * §2 PRIVACY: one boolean. No name, phone, prompt, completion or transcript is added
 * here, and none ever may be.
 */
export const AiCostRecordedV2Payload = AiCostRecordedPayload.extend({
  is_test_account: z.boolean().nullable().default(null),
});
export type AiCostRecordedV2 = z.infer<typeof AiCostRecordedV2Payload>;

/**
 * Spend-cap / circuit-breaker block codes — the terminal `error_code` values the
 * AI gateway returns when it REFUSES a real provider call (TD27). Mirrors the
 * block reasons set in apps/ai-service. Enum-only (no free text) → no PII.
 */
export const AI_SPEND_CAP_REASONS = [
  "daily_cap_exceeded",
  "cumulative_cap_exceeded",
  "user_daily_cap_exceeded",
  "kill_switch_engaged",
  "retry_budget_exhausted",
  "cost_ceiling_exceeded",
] as const;
export const AiSpendCapReason = z.enum(AI_SPEND_CAP_REASONS);
export type AiSpendCapReason = z.infer<typeof AiSpendCapReason>;

/**
 * The AI gateway BLOCKED a real provider call because a spend cap / circuit
 * breaker tripped (TD27). Emitted in addition to `ai.cost_recorded` (which is
 * left UNCHANGED) so ops can alert on caps without parsing cost rows. PII-free by
 * construction: ids, model/provider names, the block reason enum, and flags only
 * — never prompts, completions, transcripts, names, or phone numbers.
 */
export const AiSpendCapExceededPayload = z.object({
  ai_call_id: uuidSchema,
  request_id: requestId.nullable().default(null),
  ai_job_id: uuidSchema.nullable().default(null),
  task_type: aiTaskType,
  model: z.string().min(1).max(128),
  provider: z.string().min(1).max(64),
  reason: AiSpendCapReason,
  real_call: z.boolean().default(false),
});

/**
 * An async AI job (an `ai_jobs` row) completed successfully — lets the BullMQ
 * extraction/transcription path keep its lifecycle in the event spine.
 * (Failures use the domain-specific `*_failed` events.)
 */
export const AiJobCompletedPayload = z.object({
  ai_job_id: uuidSchema,
  job_type: aiJobType,
  worker_id: uuidSchema.nullable().default(null),
  /** The entity the job produced (e.g. profile_id / resume_id), if any. */
  result_id: uuidSchema.nullable().default(null),
  latency_ms: z.number().int().nonnegative().nullable().default(null),
});

// ---------------------------------------------------------------------------
// feed.* / application.* — Reach foundation behavioural record (ADR-0005, TD8).
//
// The worker-side signals the matching/LEARN layer reads: which jobs a worker was
// SHOWN (and at what rank/score), which they APPLY to, and which they SKIP. Defined
// now; emitted when the Phase-2 feed surface ships. PII-free: worker_id + an opaque
// job_id + ranking signals only — never employer name, pay, or worker contact.
// ---------------------------------------------------------------------------

/** A job was surfaced to a worker in their feed (one impression). */
export const FeedShownPayload = z.object({
  worker_id: uuidSchema,
  job_id: uuidSchema,
  /** 1-based position in the worker's feed. */
  rank: z.number().int().positive(),
  /** Relevance score the engine assigned (0..1). */
  score: z.number().min(0).max(1).default(0),
  /** Whether it wore the "hot" tag for this worker. */
  hot: z.boolean().default(false),
});

/**
 * A worker ran a job search (#822).
 *
 * THE QUERY TEXT IS NEVER CARRIED, and that is not caution — it is the only safe rule
 * available here. `q` is unbounded worker free text typed into a search box, so it can hold a
 * phone number, a name, or an employer, and this row lands in the events spine that CLAUDE.md
 * §2 forbids raw PII from reaching. Hashing it was rejected too: a hash of a short search term
 * is trivially reversible by dictionary, so it would be PII wearing a disguise.
 *
 * WHAT IS RECORDED INSTEAD is the SHAPE of the search — which filters were used, how long the
 * term was, how many results came back. That answers the questions this event exists for
 * ("are workers searching and finding nothing?", "is the state filter used at all?") without
 * ever storing what anyone typed.
 */
export const JobSearchPerformedPayload = z.object({
  worker_id: uuidSchema,
  /** Whether a free-text term was supplied at all — never the term itself. */
  has_query: z.boolean().default(false),
  /** Length of the trimmed term, as a coarse volume signal. Zero when absent. */
  query_length: z.number().int().nonnegative().default(0),
  /** Which location filters were engaged. Booleans only — never the values. */
  city_filtered: z.boolean().default(false),
  state_filtered: z.boolean().default(false),
  /** How many rows this page returned, and where the worker was in the list. */
  result_count: z.number().int().nonnegative().default(0),
  page: z.number().int().positive().default(1),
  limit: z.number().int().positive().default(20),
  /**
   * #1240 — did the empty role/skill box fall back to the worker's PROFILE? Booleans only,
   * never which skills, so this stays as PII-free as the rest of the payload.
   *
   * ADDITIVE, NOT A VERSION BUMP, and the `.default(false)` is what earns that: every row
   * already in `events` parses unchanged and reads `false`, which is also the TRUE statement
   * about them — none of them could have used a fallback that did not exist yet. A field
   * whose default silently mislabelled historical rows would need a new event version instead.
   *
   * It is NOT redundant with `has_query`. `has_query=false` now covers two different
   * populations — profiled workers who got a narrowed list, and unprofiled workers who still
   * got every open posting — and separating them is the entire measurement this feature needs.
   */
  used_profile_fallback: z.boolean().default(false),
});

/** A worker applied to a job (a tap or a voice note). */
export const ApplicationSubmittedPayload = z.object({
  worker_id: uuidSchema,
  job_id: uuidSchema,
  /** The feed position it was applied from, if known. */
  rank: z.number().int().positive().nullable().default(null),
  source_surface: z.enum(["feed", "search", "share", "other"]).default("feed"),
});

/** A worker skipped/dismissed a job shown in their feed. */
export const ApplicationSkippedPayload = z.object({
  worker_id: uuidSchema,
  job_id: uuidSchema,
  /** Coarse, non-PII reason (no free text). */
  reason: z.enum(["not_interested", "too_far", "low_pay", "wrong_trade", "other"]).default("other"),
});

// ---------------------------------------------------------------------------
// job_posting.* — ops-created, vacancy-banded, stored-only job postings (ADR-0012).
//
// PII-FREE BY CONSTRUCTION: these record the FACT of a posting's lifecycle, never
// its values. The org label, role title, location label, and description live ONLY
// on the job_postings row and NEVER appear in a payload. Fields here are ids,
// enums (vacancy band / status), booleans, and field-KEY arrays only — exactly the
// "record the fact, not the value" convention used by the events above.
//
// VACANCY_BANDS / JOB_POSTING_STATUSES are the single source of truth in
// @badabhai/types (mirrored by the job_postings table) — reused, never re-declared.
// ---------------------------------------------------------------------------
const vacancyBand = z.enum(VACANCY_BANDS);
const jobPostingStatus = z.enum(JOB_POSTING_STATUSES);
const jobPostingVerificationStatus = z.enum(JOB_POSTING_VERIFICATION_STATUSES);

// The only field KEYS an update may report as changed. Pinned as an enum (not a
// free `z.string()`) so the registry STRUCTURALLY guarantees changed_fields can
// never carry a free-text value — defense-in-depth on the §2.2 PII boundary.
const JOB_POSTING_CHANGED_FIELDS = [
  "org_label",
  "role_title",
  "location_label",
  "description",
  "vacancy_band",
  "status",
  // ADR-0030 / TAX-6 (ADDITIVE enum member): the posting's skill inputs changed
  // (names only — the PHRASES/ids never enter the payload).
  "skills",
  // ADR-0036 (ADDITIVE enum members, same precedent as "skills" above). Widening the
  // KEY enum is backward-compatible: every shipped payload still validates, and the
  // payload still carries only which field changed, never its value. `match_skills`
  // covers the `mskill_*` selection AND its unticks — they are one editorial act on
  // the form, and splitting them would let a reader infer the untick list's presence.
  // `pay_band` is one key for pay_min+pay_max for the same reason.
  "match_skills",
  "city",
  "pay_band",
  "shift",
  "needed_by",
  // #1646/#1648 (ADDITIVE enum members, same precedent as "skills" and the ADR-0036 block
  // above). Widening the KEY enum is backward-compatible in the only sense that matters
  // here: every payload ever emitted still validates, no reader is told a key it has seen
  // before means something new, and the payload still carries only WHICH field changed.
  // These are the worker-visible card fields the create/update routes gained.
  //
  // `experience` is ONE key for min_experience_years + max_experience_years, exactly as
  // `pay_band` is one key for pay_min + pay_max: the window is a single editorial act, and
  // splitting it would let a reader infer which END of the range a payer moved.
  "area",
  "experience",
  "pay_type",
  "benefits",
  "requirements",
  // Migration 0131 (ADDITIVE enum member, same precedent as "skills", the ADR-0036 block and
  // #1646/#1648 above). The payer set, changed or cleared the posting's ROLE — one of the 63
  // declared kinds. The KEY only: which role moved to is not on this event, exactly as the
  // other card fields report their key and never their value. Display / classification only
  // (ADR-0036 addendum 2026-09-29), so a reader must not treat it as a match change —
  // `match_skills` above is the only key that says the reach inputs moved.
  "role_kind",
  // Migration 0141 (ADDITIVE enum member, same precedent). The trade-specific posting form
  // moved: the display-only rung and/or the poster's chip answers. KEYS ONLY — the answer
  // map never enters the payload; the derived `match_skills` key still reports reach.
  "trade_fields",
  // #2566 (ADDITIVE enum members, same precedent). An admin hid/unhid the posting, or moved
  // its ops trust review. KEYS ONLY: who hid it, when and why live on the row + audit_logs,
  // never on the spine.
  "hidden",
  "verification_status",
  // ADR-0071 / migration 0201 (ADDITIVE enum members, same precedent). `employment_type` is the
  // kind of job. `interview` is ONE key for the admin-set interview mode, address and time: one
  // editorial act, and the address text never enters a payload (the `pay_band` precedent).
  "employment_type",
  "interview",
] as const;

/**
 * An ops user created a job posting. Carries the opaque posting id, the creator's
 * id, the (banded) vacancy, the created status, and booleans for whether optional
 * location/description were provided — NO free text (org_label/role_title/
 * location_label/description never appear).
 */
export const JobPostingCreatedPayload = z.object({
  job_posting_id: uuidSchema,
  vacancy_band: vacancyBand,
  status: jobPostingStatus,
  created_by: uuidSchema,
  has_location: z.boolean(),
  has_description: z.boolean(),
  /**
   * The role the poster picked (migration 0131) — one of the 63 DECLARED kinds in
   * {@link TRADE_FORM_KINDS_ALL}, or null for "no role picked" (every chat-published posting,
   * every posting created before the column existed).
   *
   * ADDITIVE AND DEFAULTED, so `job_posting.created` stays v1: an emitter that predates the
   * field still validates and reads as null, and no consumer is told a key it has seen before
   * now means something new. A closed enum of occupation slugs — PII-free on the same footing
   * as `vacancy_band` — and DISPLAY / CLASSIFICATION ONLY (ADR-0036 addendum 2026-09-29): never
   * a match or rank input.
   */
  role_kind: z.enum(TRADE_FORM_KINDS_ALL).nullable().default(null),
});
export type JobPostingCreatedPayload = z.infer<typeof JobPostingCreatedPayload>;

/**
 * An ops user updated a job posting. `changed_fields` is the list of field KEYS
 * that changed (e.g. "role_title", "vacancy_band") — KEYS ONLY, never the values
 * (so no org/role/location/description text ever leaks). `vacancy_band` is the
 * post-update band if it changed, else null.
 */
export const JobPostingUpdatedPayload = z.object({
  job_posting_id: uuidSchema,
  changed_fields: z
    .array(z.enum(JOB_POSTING_CHANGED_FIELDS))
    .max(JOB_POSTING_CHANGED_FIELDS.length),
  status: jobPostingStatus,
  vacancy_band: vacancyBand.nullable(),
});
export type JobPostingUpdatedPayload = z.infer<typeof JobPostingUpdatedPayload>;

/**
 * An ops user closed a job posting. Records the transition only: the previous
 * (open/draft) status and the terminal "closed" status. PII-free (id + enums).
 */
export const JobPostingClosedPayload = z.object({
  job_posting_id: uuidSchema,
  previous_status: z.enum(["draft", "open"]),
  status: z.literal("closed"),
});
export type JobPostingClosedPayload = z.infer<typeof JobPostingClosedPayload>;

/**
 * A payer PAUSED a live (open) job posting (B1). Records the transition only — PII-free
 * (id + enums). A paused posting is excluded from any open-filtered feed until resumed.
 */
export const JobPostingPausedPayload = z.object({
  job_posting_id: uuidSchema,
  previous_status: z.literal("open"),
  status: z.literal("paused"),
});
export type JobPostingPausedPayload = z.infer<typeof JobPostingPausedPayload>;

/** A payer RESUMED a paused job posting back to open (B1). PII-free (id + enums). */
export const JobPostingResumedPayload = z.object({
  job_posting_id: uuidSchema,
  previous_status: z.literal("paused"),
  status: z.literal("open"),
});
export type JobPostingResumedPayload = z.infer<typeof JobPostingResumedPayload>;

// ---------------------------------------------------------------------------
// job_posting_chat.* — the AI job-posting chat (ADR-0035).
//
// PII-FREE BY CONSTRUCTION, and `.strict()` makes it STRUCTURAL rather than a
// convention: every schema below rejects ANY key it does not name, so a future
// caller cannot smuggle the payer's typed message, a draft field value, or the
// payer's organisation name onto the audit spine. What may appear here is opaque
// ids, the message-type enum — nothing else.
//
// The organisation name deserves its own sentence because it is the one value a
// reviewer might expect to find: the chat NEVER asks for it and the AI service
// never receives it. It is decrypted server-side from `payers.orgNameEnc` and
// stamped onto the create call at publish time (ADR-0035 §Decision 3, the
// AI-PERSONA-2 post-hoc pattern), so it exists on no message, no draft, no
// conversation state, and no payload here.
//
// PUBLISH IS DELIBERATELY ABSENT from this family. It reuses the already-shipped
// `job_posting.created`, emitted by `JobPostingsService.createForPayer` — this
// slice adds no second writer of that event (ADR-0035 §Decision 6).
// ---------------------------------------------------------------------------

/** A payer opened a new AI job-posting chat. Two opaque ids, nothing else. */
export const JobPostingChatSessionStartedPayload = z
  .object({
    session_id: uuidSchema,
    payer_id: uuidSchema,
  })
  .strict();
export type JobPostingChatSessionStartedPayload = z.infer<
  typeof JobPostingChatSessionStartedPayload
>;

/**
 * A message was stored on an AI job-posting chat.
 *
 * ONE event name covers BOTH directions (ADR-0035 §Decision 6 freezes three events
 * for this domain, not four); the ACTOR is what distinguishes them — `payer` for a
 * payer turn, `ai_service` for the engine's reply — exactly the discrimination the
 * worker chat gets from having two names. The direction is therefore never a payload
 * field, and `body_text` never appears in ANY form (raw, hashed, or truncated).
 */
export const JobPostingChatMessageSentPayload = z
  .object({
    session_id: uuidSchema,
    payer_id: uuidSchema,
    message_id: uuidSchema,
    message_type: messageType,
  })
  .strict();
export type JobPostingChatMessageSentPayload = z.infer<typeof JobPostingChatMessageSentPayload>;

/**
 * The deterministic interview engine reported the draft complete — emitted ONCE per
 * session, on the flip. Records the FACT only: which fields were filled, and with
 * what, is never here. Readiness is advisory — the publish step still re-validates
 * the draft against `PayerCreateJobPostingSchema` (invariant #4: the engine assists,
 * it does not decide that a posting may be created).
 */
export const JobPostingChatDraftReadyPayload = z
  .object({
    session_id: uuidSchema,
    payer_id: uuidSchema,
  })
  .strict();
export type JobPostingChatDraftReadyPayload = z.infer<typeof JobPostingChatDraftReadyPayload>;

/**
 * An OPS user set a job posting's TRUST review — the worker-visible "Verified job"
 * badge. Records the transition only: the new [verification_status] and the
 * [previous_status] it moved from. PII-free (id + enums). The lifecycle `status`
 * (draft/open/…) is unaffected and NOT carried here.
 */
export const JobPostingVerificationUpdatedPayload = z.object({
  job_posting_id: uuidSchema,
  verification_status: jobPostingVerificationStatus,
  previous_status: jobPostingVerificationStatus,
});
export type JobPostingVerificationUpdatedPayload = z.infer<
  typeof JobPostingVerificationUpdatedPayload
>;

// ---------------------------------------------------------------------------
// #2566 — ADMIN posting control. Four value-free events, one per admin act that
// changes what workers can see or what the platform claims about a posting.
//
// WHY NEW NAMES RATHER THAN WIDENING `job_posting.closed` / `job_posting.updated`:
// `JobPostingClosedPayload.previous_status` admits only draft | open, so an admin
// closing a PAUSED or SUSPENDED posting cannot validate against it, and changing
// that schema would silently re-interpret rows already on the spine. `hidden` is a
// state SEPARATE from status (owner ruling) and has no existing event at all.
// Every payload below carries opaque ids and closed enums only: the admin actor is
// on the envelope, the reason lives on the SoR row and `audit_logs`.
// ---------------------------------------------------------------------------

/** An ADMIN closed a posting from ANY non-closed state (final; no reopen). */
export const JobPostingAdminClosedPayload = z
  .object({
    job_posting_id: uuidSchema,
    previous_status: jobPostingStatus,
    status: z.literal("closed"),
  })
  .strict();
export type JobPostingAdminClosedPayload = z.infer<typeof JobPostingAdminClosedPayload>;

/** An ADMIN hid a posting from every worker feed/search (status untouched). */
export const JobPostingHiddenPayload = z.object({ job_posting_id: uuidSchema }).strict();
export type JobPostingHiddenPayload = z.infer<typeof JobPostingHiddenPayload>;

/** An ADMIN restored a hidden posting to the worker feed/search. */
export const JobPostingUnhiddenPayload = z.object({ job_posting_id: uuidSchema }).strict();
export type JobPostingUnhiddenPayload = z.infer<typeof JobPostingUnhiddenPayload>;

// unlock.* / contact.* / payment.* — Contact Unlock + Reveal (ADR-0010, Stream A).
//
// The single highest-risk PII path in the product — and therefore the family with
// the STRICTEST privacy contract: every payload below carries IDS + ENUMS + COUNTS
// ONLY. The revealed phone / proxy number / relay destination / routing token NEVER
// appears in ANY payload, ever (CLAUDE.md invariant 2; ADR-0010 §6.2; threat-model
// T1/F-5). The only identity reference is `worker_id`/`payer_id` — opaque UUIDs.
// `payer_id` is the "faceless-rails" opaque payer ref (employer OR agent), NEVER an
// employer name. `contact.revealed.channel` is the channel KIND only — never the
// destination. Every reason is an ENUM (no free text), exactly like
// `application.skipped.reason`. Alpha is mock credits → `payment.*.real_call` is the
// honest `false` (mirrors `AiCostRecordedPayload.real_call`).
// ---------------------------------------------------------------------------

/**
 * INTERNAL-ONLY deny reason (ADR-0010 §D4/§6.2 no-oracle rule). It is recorded on
 * the `unlock.denied` audit event for ops, but it is NEVER echoed to the payer (the
 * payer only ever sees a byte-identical neutral response — F-3). Enum-only → no PII.
 */
export const UNLOCK_DENY_REASONS = [
  "no_consent",
  "capped",
  "payment_required",
  "unknown_worker",
] as const;
export const UnlockDenyReasonEnum = z.enum(UNLOCK_DENY_REASONS);
export type UnlockDenyReasonEnum = z.infer<typeof UnlockDenyReasonEnum>;

/** Which worker-protection cap was exceeded (ADR-0010 §D4). Enum-only → no PII. */
export const UNLOCK_CAP_KINDS = ["daily_reveals", "weekly_payers", "attempts_per_unlock"] as const;
export const UnlockCapKind = z.enum(UNLOCK_CAP_KINDS);
export type UnlockCapKind = z.infer<typeof UnlockCapKind>;

/** The window the exceeded cap is measured over (ADR-0010 §D4). Enum-only → no PII. */
export const UNLOCK_CAP_WINDOWS = ["day", "week", "unlock"] as const;
export const UnlockCapWindow = z.enum(UNLOCK_CAP_WINDOWS);
export type UnlockCapWindow = z.infer<typeof UnlockCapWindow>;

/**
 * The routed-channel KIND (ADR-0010 §D2). Alpha ships `in_app_relay` only (discloses
 * NO number). `proxy_number` is the production human-gated channel. KIND ONLY — the
 * number / handle / destination NEVER travels in `contact.revealed` (F-5).
 */
export const UNLOCK_ROUTING_CHANNELS = ["in_app_relay", "proxy_number"] as const;
export const UnlockRoutingChannel = z.enum(UNLOCK_ROUTING_CHANNELS);
export type UnlockRoutingChannel = z.infer<typeof UnlockRoutingChannel>;

/** Why a mock payment/credit step failed (ADR-0010 §6.2). Enum-only → no PII. */
export const PAYMENT_FAILURE_REASONS = ["insufficient_credits", "gateway_error"] as const;
export const PaymentFailureReason = z.enum(PAYMENT_FAILURE_REASONS);
export type PaymentFailureReason = z.infer<typeof PaymentFailureReason>;

/** A payer requested to unlock a worker's routed contact (logged at entry). */
export const UnlockRequestedPayload = z.object({
  unlock_id: uuidSchema,
  payer_id: uuidSchema,
  worker_id: uuidSchema,
  job_id: uuidSchema.nullable().default(null),
});

/** An unlock was granted — ids + the access-window expiry ONLY. */
export const UnlockGrantedPayload = z.object({
  unlock_id: uuidSchema,
  payer_id: uuidSchema,
  worker_id: uuidSchema,
  job_id: uuidSchema.nullable().default(null),
  expires_at: isoDateTimeSchema,
});

/**
 * An unlock attempt was denied — INTERNAL AUDIT ONLY. `reason` is the internal deny
 * enum (NEVER echoed to the payer; F-3). Ids + enum only.
 */
export const UnlockDeniedPayload = z.object({
  unlock_id: uuidSchema.nullable().default(null),
  payer_id: uuidSchema,
  worker_id: uuidSchema,
  job_id: uuidSchema.nullable().default(null),
  reason: UnlockDenyReasonEnum,
});

/** A worker-protection cap was exceeded — ids + which cap/window only. */
export const UnlockCapExceededPayload = z.object({
  payer_id: uuidSchema,
  worker_id: uuidSchema,
  cap: UnlockCapKind,
  window: UnlockCapWindow.default("day"),
});

/**
 * #2750 item 6 (brief 4C.8, B4C-17, B4C-18) — which credit-rules opening limit refused a NEW open:
 * `worker_weekly_opens` (the worker was opened `max` times in the rolling 7 days, across all
 * companies) or `agency_daily_opens` (this agency account opened `max` contacts this IST day).
 */
export const UNLOCK_LIMIT_KINDS = ["worker_weekly_opens", "agency_daily_opens"] as const;

/**
 * #2750 item 6 — an open refused by a credit-rules limit, for a company under the credit rules.
 * A NEW name beside `unlock.cap_exceeded` (whose cap enum stays as shipped, invariant #8): those
 * are the env caps every company outside the pilot keeps.
 *
 * FACELESS: the tenant key, the worker (null for the agency limit, which is decided before the
 * worker is read), the closed limit kind and the limit in force. Nothing else.
 */
export const UnlockLimitReachedPayload = z
  .object({
    payer_id: uuidSchema,
    worker_id: uuidSchema.nullable(),
    limit: z.enum(UNLOCK_LIMIT_KINDS),
    /** The limit in force (`workerWeeklyOpenLimit` / `agencyDailyOpenLimit` at the time). */
    max: z.number().int().positive(),
  })
  .strict()
  .refine((p) => (p.limit === "agency_daily_opens") === (p.worker_id === null), {
    message: "worker_id is null exactly for the agency limit",
    path: ["worker_id"],
  });
export type UnlockLimitReachedPayload = z.infer<typeof UnlockLimitReachedPayload>;

/**
 * DV-04 — a NEW open refused because this company (the tenant key) already opened `max` new
 * contacts this IST calendar day (`PAYER_DAILY_OPEN_MAX`). Every company, employer or agency, pilot
 * or not. A NEW name beside `unlock.limit_reached`, whose closed limit enum stays as shipped
 * (invariant #8). Decided from the company's own count before the worker is read, so it names none.
 *
 * FACELESS: the tenant key and the limit in force. Nothing else.
 */
export const UnlockCompanyDailyLimitReachedPayload = z
  .object({
    payer_id: uuidSchema,
    /** The limit in force (`PAYER_DAILY_OPEN_MAX` at the time). */
    max: z.number().int().positive(),
  })
  .strict();
export type UnlockCompanyDailyLimitReachedPayload = z.infer<
  typeof UnlockCompanyDailyLimitReachedPayload
>;

/**
 * A routed contact was revealed — channel KIND + counts ONLY. The number / handle /
 * relay destination / routing token NEVER appears here (F-5, non-tradeable #2).
 */
export const ContactRevealedPayload = z.object({
  unlock_id: uuidSchema,
  payer_id: uuidSchema,
  worker_id: uuidSchema,
  channel: UnlockRoutingChannel.default("in_app_relay"),
  reveal_count: z.number().int().nonnegative().default(0),
});

/**
 * #2747 item 5 (ADR-0064 §3.3) — a company read the contact a credit opened: the full name and
 * phone number shown on screen (`GET /payer/unlocks/:unlockId/contact`). A different act from a
 * relay reveal, so its own event; `contact.revealed` keeps its payload. Ids only — never the name,
 * the number or anything derived from them. The acting login is on the envelope; `payer_id` is the
 * tenant that holds the unlock (ADR-0053 §7).
 */
export const ContactViewedPayload = z
  .object({
    unlock_id: uuidSchema,
    payer_id: uuidSchema,
    worker_id: uuidSchema,
  })
  .strict();

/**
 * #2747 item 6 (ADR-0064 §3.4) — a contact the company already held was re-opened while the
 * brief's rules apply to the worker: its stored dates moved to "for good" and no credit was spent
 * (so this is NOT a grant, and revenue reads `unlock.granted` only). Ids only.
 */
export const UnlockReopenedPayload = z
  .object({
    unlock_id: uuidSchema,
    payer_id: uuidSchema,
    worker_id: uuidSchema,
  })
  .strict();

/**
 * #2753 item 10 — what became of an opened contact: the company's follow-up answer (`hired`,
 * `not_hired`, `still_talking`) or the desk's `not_reached` (#2750), stored on
 * `unlock_outcomes` (one row per unlock; a later answer replaces it). ONE PER REAL CHANGE, in the
 * same transaction as the row: the first answer, or a different outcome or answerer. A repeat
 * writes no event, so the sequence of these events IS the answer history the row does not keep.
 * IDS AND CLOSED VALUES ONLY; whoever answered rides the envelope (a payer login or an admin).
 */
export const UnlockOutcomeRecordedPayload = z
  .object({
    unlock_id: uuidSchema,
    worker_id: uuidSchema,
    outcome: z.enum(UNLOCK_OUTCOMES),
    answered_by: z.enum(UNLOCK_OUTCOME_ANSWERERS),
  })
  .strict();

/** A (mock) credit hold was authorized. `real_call:false` in alpha (mock honesty). */
export const PaymentAuthorizedPayload = z.object({
  unlock_id: uuidSchema.nullable().default(null),
  payer_id: uuidSchema,
  pack_code: z.string().min(1).max(64).nullable().default(null),
  amount_inr: z.number().int().nonnegative().nullable().default(null),
  amount_credits: z.number().int().nonnegative().default(0),
  real_call: z.boolean().default(false),
});

/** A (mock) credit movement was captured (ledger debit / pack purchase). */
export const PaymentCapturedPayload = z.object({
  unlock_id: uuidSchema.nullable().default(null),
  payer_id: uuidSchema,
  pack_code: z.string().min(1).max(64).nullable().default(null),
  amount_inr: z.number().int().nonnegative().nullable().default(null),
  amount_credits: z.number().int().nonnegative().default(0),
  real_call: z.boolean().default(false),
});

/** A (mock) payment/credit step failed — ids + enum reason only. */
export const PaymentFailedPayload = z.object({
  unlock_id: uuidSchema.nullable().default(null),
  payer_id: uuidSchema,
  reason: PaymentFailureReason,
  real_call: z.boolean().default(false),
});

/**
 * #2749 hardening 5 — a verified Razorpay capture whose amount is NOT the order total: NOTHING was
 * granted and the order moved to `held` (from `created` or `failed`, never from `paid`), where no
 * webhook replay or browser verify can settle it. Ops resolve it (a refund in the Razorpay
 * dashboard until BB-D-05). ONE PER ORDER (idempotency key `payment.held:order:<order id>`),
 * emitted by whichever delivery moved the order.
 *
 * ALSO A LATE MISMATCH: the same kind of capture reported for an order ALREADY `paid` (the browser
 * verify settled it first) changes nothing — the grant stands — but is recorded here with
 * `order_status: "paid"`, under the same per-order key. `order_status: "held"` is the hold itself.
 *
 * A NEW EVENT, NOT A `payment.failed` REASON: the money WAS captured, so readers that treat
 * `payment.failed` as "no money moved" must never see this; and `payment.failed` v1 carries no
 * amounts. FACELESS: opaque ids, a pack code, integer paise and a closed reason. No provider payment
 * id, no buyer contact, no secret.
 */
export const PaymentHeldPayload = z
  .object({
    /** Our order row (`payment_orders.id`). */
    payment_order_id: uuidSchema,
    /** The wallet the order was stamped with (the tenant key, ADR-0053). */
    payer_id: uuidSchema,
    pack_code: z.string().min(1).max(64).nullable(),
    /** What the order expected: `total_paise`, or `amount_inr` × 100 on a pre-0176 row. */
    expected_paise: z.number().int().positive(),
    /** What the provider reported as captured, in paise; null when the capture carried none. */
    captured_paise: z.number().int().nonnegative().nullable(),
    reason: z.enum(PAYMENT_HOLD_REASONS),
    /**
     * The order's status after this capture: `held` = this capture held it (nothing granted);
     * `paid` = it was already paid, so nothing changed and the grant stands (ops reconcile).
     */
    order_status: z.enum(PAYMENT_HELD_ORDER_STATUSES),
    /** Always true: only the real Razorpay path can hold an order. */
    real_call: z.boolean(),
  })
  .strict();
export type PaymentHeldPayload = z.infer<typeof PaymentHeldPayload>;

/**
 * #2750 item 10 — a super admin refunded a real paid pack, in the SAME transaction as the refund row,
 * the `pack_refund` ledger lines that took its credits back and the audit row (idempotency key
 * `payment.refund_requested:<refund id>`: one per refund, and an order is refunded once). Razorpay is
 * called after this commits; `payment.refund_status_changed` follows it. The actor is the admin.
 * FACELESS: opaque ids, a closed rule, integer paise and credits. No provider id, no reason text.
 */
export const PaymentRefundRequestedPayload = z
  .object({
    refund_id: uuidSchema,
    payment_order_id: uuidSchema,
    /** The wallet the order was stamped with (the tenant key, ADR-0053). */
    payer_id: uuidSchema,
    rule: z.enum(PAYMENT_REFUND_RULES),
    /** The whole order total, GST included: refunds are always full. */
    amount_paise: z.number().int().positive(),
    /** The credits taken back: the unused pack and any credits that came back with it. */
    credits_removed: z.number().int().nonnegative(),
  })
  .strict();
export type PaymentRefundRequestedPayload = z.infer<typeof PaymentRefundRequestedPayload>;

/**
 * #2750 item 10 — a refund moved with Razorpay: accepted and processing (`pending`), the money sent
 * back (`processed`), or `failed` (the call errored, or Razorpay failed it; the credits stay
 * removed and an admin retries). One per refund and status (idempotency key
 * `payment.refund_status_changed:<refund id>:<status>`; a failure retried and failed again is
 * recorded once per attempt with the attempt's key suffix). `failure_code` is set exactly when
 * failed. FACELESS: ids and closed codes.
 */
export const PaymentRefundStatusChangedPayload = z
  .object({
    refund_id: uuidSchema,
    payment_order_id: uuidSchema,
    payer_id: uuidSchema,
    status: z.enum(PAYMENT_REFUND_STATUSES).exclude(["requested"]),
    failure_code: z.enum(PAYMENT_REFUND_FAILURES).nullable(),
  })
  .strict()
  .refine((p) => (p.status === "failed") === (p.failure_code !== null), {
    message: "failure_code is set exactly when the refund failed",
    path: ["failure_code"],
  });
export type PaymentRefundStatusChangedPayload = z.infer<typeof PaymentRefundStatusChangedPayload>;

/**
 * #2749 part 4 — a captured real payment got NO invoice. The credits were granted in the same
 * settle (money taken is never refused); the invoice write ran in a savepoint that rolled back.
 * Written on the settle's transaction, one per order (idempotency key
 * `payment.invoice_not_issued:order:<order id>`). `reason` is closed: `seller_not_configured` (no
 * active seller row), `seller_config_invalid` (its GSTIN fails the check character),
 * `price_line_missing` (an order from before the paise columns), `test_mode` (a Razorpay test key:
 * no money moved) or `issue_failed` (anything else; the api logs the error class at ERROR).
 * FACELESS: ids and a code.
 */
export const PaymentInvoiceNotIssuedPayload = z
  .object({
    payment_order_id: uuidSchema,
    /** The wallet the order was stamped with (the tenant key, ADR-0053). */
    payer_id: uuidSchema,
    reason: z.enum(INVOICE_NOT_ISSUED_REASONS),
  })
  .strict();
export type PaymentInvoiceNotIssuedPayload = z.infer<typeof PaymentInvoiceNotIssuedPayload>;

/**
 * #2749 part 4 — a GST invoice was issued for a captured real payment, in the settle's transaction
 * (one per order, idempotency key `invoice.issued:order:<order id>`). FACELESS: ids, the financial
 * year (`2026-27`), the closed supply type, the total in paise and the test flag. Never the
 * invoice number, a GSTIN, a name or an address.
 */
export const InvoiceIssuedPayload = z
  .object({
    invoice_id: uuidSchema,
    payment_order_id: uuidSchema,
    payer_id: uuidSchema,
    financial_year: z.string().regex(/^[0-9]{4}-[0-9]{2}$/),
    supply_type: z.enum(INVOICE_SUPPLY_TYPES),
    total_paise: z.number().int().nonnegative(),
    /** Copied from `payers.is_test_account` of the wallet at settle time. */
    is_test: z.boolean(),
  })
  .strict();
export type InvoiceIssuedPayload = z.infer<typeof InvoiceIssuedPayload>;

/**
 * #2749 part 4 — a GST credit note was issued for a refund, in the refund's own transaction (the
 * one that removed the credits and wrote the `payment_refunds` row; one per refund, idempotency
 * key `credit_note.issued:<refund id>`). FACELESS: ids, the financial year and the total in paise.
 */
export const CreditNoteIssuedPayload = z
  .object({
    credit_note_id: uuidSchema,
    invoice_id: uuidSchema,
    payment_refund_id: uuidSchema,
    payer_id: uuidSchema,
    financial_year: z.string().regex(/^[0-9]{4}-[0-9]{2}$/),
    total_paise: z.number().int().nonnegative(),
  })
  .strict();
export type CreditNoteIssuedPayload = z.infer<typeof CreditNoteIssuedPayload>;

/**
 * #3223 — a payment receipt was issued for a captured real payment charged at 0% GST (the seller
 * is not GST-registered), in the settle's transaction (one per order, idempotency key
 * `receipt.issued:order:<order id>`). FACELESS: ids, the financial year (`2026-27`), the total in
 * paise and the test flag. Never the receipt number, a name or an address.
 */
export const ReceiptIssuedPayload = z
  .object({
    receipt_id: uuidSchema,
    payment_order_id: uuidSchema,
    payer_id: uuidSchema,
    financial_year: z.string().regex(/^[0-9]{4}-[0-9]{2}$/),
    total_paise: z.number().int().positive(),
    /** Copied from `payers.is_test_account` of the wallet at settle time. */
    is_test: z.boolean(),
  })
  .strict();
export type ReceiptIssuedPayload = z.infer<typeof ReceiptIssuedPayload>;

/**
 * #3223 — a captured real payment charged at 0% GST got no payment receipt (the credits were
 * granted anyway), on the settle's transaction (one per order, idempotency key
 * `payment.receipt_not_issued:order:<order id>`). `reason` is closed: `seller_not_configured` (no
 * active `seller_receipt_config` row), `test_mode` (a Razorpay test key: no money moved) or
 * `issue_failed` (anything else; the api logs the error class at ERROR). FACELESS: ids and a code.
 */
export const PaymentReceiptNotIssuedPayload = z
  .object({
    payment_order_id: uuidSchema,
    /** The wallet the order was stamped with (the tenant key, ADR-0053). */
    payer_id: uuidSchema,
    reason: z.enum(RECEIPT_NOT_ISSUED_REASONS),
  })
  .strict();
export type PaymentReceiptNotIssuedPayload = z.infer<typeof PaymentReceiptNotIssuedPayload>;

/**
 * #3227 — an online interview (Google Meet) was set, or moved, for a Campus student's application,
 * in the transaction that wrote it. FACELESS: ids, who set it, the time and two booleans. Never the
 * Meet link or an email.
 */
export const OnlineInterviewScheduledPayload = z
  .object({
    online_interview_id: uuidSchema,
    application_id: uuidSchema,
    job_posting_id: uuidSchema,
    /** The posting's owner (the tenant key, ADR-0053). */
    payer_id: uuidSchema,
    worker_id: uuidSchema,
    scheduled_by: z.enum(ONLINE_INTERVIEW_SCHEDULERS),
    interview_at: isoDateTimeSchema,
    /** True when an interview already existed for the application (a reschedule). */
    is_reschedule: z.boolean(),
    /** False when Google could not create the Meet space (the interview stands without a link). */
    has_meet_link: z.boolean(),
  })
  .strict();
export type OnlineInterviewScheduledPayload = z.infer<typeof OnlineInterviewScheduledPayload>;

/** #3227 — an online interview was called off. FACELESS: ids and who did it. */
export const OnlineInterviewCancelledPayload = z
  .object({
    online_interview_id: uuidSchema,
    application_id: uuidSchema,
    payer_id: uuidSchema,
    worker_id: uuidSchema,
    cancelled_by: z.enum(ONLINE_INTERVIEW_SCHEDULERS),
  })
  .strict();
export type OnlineInterviewCancelledPayload = z.infer<typeof OnlineInterviewCancelledPayload>;

/**
 * #3227 — the recording sweep found the interview's Meet recording in the organizer's Drive. Once
 * per interview. FACELESS: ids only; never the recording link.
 */
export const OnlineInterviewRecordingReadyPayload = z
  .object({
    online_interview_id: uuidSchema,
    application_id: uuidSchema,
    payer_id: uuidSchema,
  })
  .strict();
export type OnlineInterviewRecordingReadyPayload = z.infer<
  typeof OnlineInterviewRecordingReadyPayload
>;

/**
 * #3227 — BadaBhai stored (or replaced) a Campus student's email for online interviews (ADR-0073).
 * FACELESS: the worker and where it came from; never the address.
 */
export const WorkerInstituteEmailRecordedPayload = z
  .object({
    worker_id: uuidSchema,
    source: z.enum(STUDENT_EMAIL_SOURCES),
  })
  .strict();
export type WorkerInstituteEmailRecordedPayload = z.infer<
  typeof WorkerInstituteEmailRecordedPayload
>;

/**
 * #2749 part 4 — a company saved its billing details (`PUT /payer/billing-details`), in the
 * transaction that wrote them (one per save). The actor is the login that saved; `payer_id` is the
 * tenant key the details belong to. KEYS ONLY beyond the state: whether a GSTIN is on file, never
 * the GSTIN, the legal name or the address.
 */
export const PayerBillingDetailsUpdatedPayload = z
  .object({
    payer_id: uuidSchema,
    /** The place of supply the company saved: a two-digit GST state code. */
    state_code: z.string().regex(/^[0-9]{2}$/),
    has_gstin: z.boolean(),
  })
  .strict();
export type PayerBillingDetailsUpdatedPayload = z.infer<typeof PayerBillingDetailsUpdatedPayload>;

// ---------------------------------------------------------------------------
// Monetization + Pricing Engine (ADR-0013) — PII-FREE: ids + CODES + enums +
// integer ₹ amounts + counts ONLY. Never a payer name, a worker identity beyond
// the opaque `worker_id`/`payer_id` uuid, resume bytes, a download link, or
// old/new catalog VALUES (changed events carry field KEYS only).
// ---------------------------------------------------------------------------

/** Paid posting tier (catalog-resolved). */
const PostingTierEnum = z.enum(["standard", "pro"]);
/**
 * Booster tier. ADDITIVE ENUM WIDENING (ADR-0036 §7, same discipline as
 * `PostingPlanStatus` gaining 'paused'): the three new tiers are appended and
 * `all_candidates` STAYS — every shipped `job_posting.boosted` payload still
 * validates, which is what makes this backward-compatible rather than a mutation.
 * `all_candidates` is retired from the OFFERED catalog, not from history.
 */
const BoostTierEnum = z.enum(["all_candidates", "boost_7", "boost_15", "boost_30"]);
/** Which catalog entity a `pricing.changed` event is about. */
const PricingChangeTypeEnum = z.enum(["plan", "discount", "coupon"]);
/** Stable catalog product/tier/coupon code (lowercase machine code). */
const catalogCode = z.string().min(1).max(64);

/**
 * A payer bought a paid job-posting plan (ADR-0013 Decision B). Price/quota/window
 * are STAMPED from the pricing catalog at purchase (the row is the receipt). `real_call`
 * is the mock-honesty flag (false until a real gateway ships, human-gated).
 */
export const JobPostingPurchasedPayload = z.object({
  plan_id: uuidSchema,
  job_posting_id: uuidSchema,
  payer_id: uuidSchema,
  tier: PostingTierEnum,
  applicant_visibility_quota: z.number().int().positive(),
  validity_days: z.number().int().positive(),
  price_inr: z.number().int().nonnegative(),
  discount_inr: z.number().int().nonnegative().default(0),
  coupon_applied: z.boolean().default(false),
  real_call: z.boolean().default(false),
});

/** A payer bought a booster for a posting (ADR-0013 Decision B). Ids + amounts only. */
export const JobPostingBoostedPayload = z.object({
  boost_id: uuidSchema,
  job_posting_id: uuidSchema,
  payer_id: uuidSchema,
  tier: BoostTierEnum.default("all_candidates"),
  boost_days: z.number().int().positive(),
  price_inr: z.number().int().nonnegative(),
  real_call: z.boolean().default(false),
});

/**
 * A payer viewed an applicant against a posting plan's visibility quota (ADR-0013 B.3).
 * A quota-consuming FACELESS view — `worker_id` is the opaque candidate ref; NO name /
 * contact / resume appears here. PII disclosure (name/resume) is a separate event.
 */
export const ApplicantViewedPayload = z.object({
  plan_id: uuidSchema,
  job_posting_id: uuidSchema,
  payer_id: uuidSchema,
  worker_id: uuidSchema,
  viewed_count: z.number().int().nonnegative(),
  quota: z.number().int().positive(),
});

/**
 * A worker's resume was disclosed to a payer (ADR-0013 Decision C). Resume download is
 * FREE (no price) but is still a PII DISCLOSURE riding the ADR-0010 consent+caps spine —
 * this records ONLY THE FACT. The resume bytes, the worker's name, and the download link
 * NEVER appear here (`resume_ref` is an opaque pointer to `generated_resumes`).
 */
export const ResumeDisclosedPayload = z.object({
  disclosure_id: uuidSchema,
  payer_id: uuidSchema,
  worker_id: uuidSchema,
  job_posting_id: uuidSchema.nullable().default(null),
  resume_ref: uuidSchema.nullable().default(null),
});

/**
 * A coupon was redeemed at purchase (ADR-0013 Decision D). Code + amount + opaque payer
 * only — no coupon-holder identity beyond `payer_id`.
 */
export const CouponRedeemedPayload = z.object({
  coupon_code: catalogCode,
  payer_id: uuidSchema,
  product: catalogCode,
  tier: catalogCode,
  discount_inr: z.number().int().nonnegative(),
});

/**
 * Ops edited the pricing catalog (ADR-0013 Decision D, the config builder audit). Field
 * KEYS only — NEVER the old/new VALUES (mirrors `job_posting.updated`). `changed_by` is
 * the opaque ops actor.
 */
export const PricingChangedPayload = z.object({
  change_type: PricingChangeTypeEnum,
  entity_code: catalogCode,
  changed_fields: z.array(z.string().min(1).max(64)),
  changed_by: uuidSchema,
});

// ---------------------------------------------------------------------------
// Per-payer hiring capacity (ADR-0016) — PII-FREE & FACELESS: opaque `payer_id`,
// tier CODE, integer counts + ₹ ONLY. `real_call:false` in alpha (mock payments).
// `posting_plan.paused/resumed` carry ONLY ids + an enum reason — no quota/price/PII.
// ---------------------------------------------------------------------------

/** Why a posting plan was paused (ADR-0016 D3) — enum only, no free text. */
const PostingPlanPauseReasonEnum = z.enum(["capacity_exceeded"]);
/** Why a posting plan was resumed (ADR-0016) — enum only, no free text. */
const PostingPlanResumeReasonEnum = z.enum(["capacity_restored"]);

/**
 * A payer bought (or upgraded) their concurrent-active-vacancy ALLOWANCE (ADR-0016).
 * `max_active_vacancies` is the allowance the purchase set; `tier` is the catalog code.
 * FACELESS: `payer_id` is the only identity ref (opaque, no FK). `real_call` is the
 * mock-honesty flag (false until a real gateway ships, human-gated).
 */
export const CapacityPurchasedPayload = z.object({
  payer_id: uuidSchema,
  tier: catalogCode,
  max_active_vacancies: z.number().int().nonnegative(),
  price_inr: z.number().int().nonnegative(),
  real_call: z.boolean().default(false),
});

/**
 * A posting plan was PAUSED because its payer was over capacity (ADR-0016 D3). A paused
 * plan is NOT an active vacancy and does NOT serve. Ids + enum reason ONLY (no PII).
 */
export const PostingPlanPausedPayload = z.object({
  plan_id: uuidSchema,
  job_posting_id: uuidSchema,
  payer_id: uuidSchema,
  reason: PostingPlanPauseReasonEnum,
});

/**
 * A previously-paused posting plan was RESUMED to active because capacity freed up
 * (ADR-0016 — e.g. after a capacity upgrade). Ids + enum reason ONLY (no PII).
 */
export const PostingPlanResumedPayload = z.object({
  plan_id: uuidSchema,
  job_posting_id: uuidSchema,
  payer_id: uuidSchema,
  reason: PostingPlanResumeReasonEnum,
});

/**
 * A payer topped up a posting plan's applicant-visibility quota (B2) — a paid "view more →
 * pay more" refill resolved through the ONE pricing engine (ADR-0013). `quota_added` is the
 * catalog `additionalVisibilityQuota` granted; `quota_topup_total` is the plan's running
 * top-up total AFTER this purchase (the original `applicant_visibility_quota` receipt stays
 * immutable). FACELESS: opaque `payer_id`, tier CODE, integer ₹ + counts ONLY (no PII).
 * `real_call` is the mock-honesty flag (false until a real gateway ships, human-gated).
 */
export const PostingPlanQuotaToppedPayload = z.object({
  plan_id: uuidSchema,
  job_posting_id: uuidSchema,
  payer_id: uuidSchema,
  tier: catalogCode,
  quota_added: z.number().int().positive(),
  quota_topup_total: z.number().int().nonnegative(),
  price_inr: z.number().int().nonnegative(),
  discount_inr: z.number().int().nonnegative().default(0),
  coupon_applied: z.boolean().default(false),
  real_call: z.boolean().default(false),
});

// ---------------------------------------------------------------------------
// WhatsApp invite funnel + re-engagement (ADR-0020). PII-FREE: ids + enums +
// the template id ONLY. The phone, the message body, and template VARIABLES
// NEVER appear in a payload — the phone touches the WhatsApp provider only, at
// send time (the SmsProvider rule). Mock provider in alpha (real_call:false).
// ---------------------------------------------------------------------------

/** The channel a message/invite is delivered over. Extensible; whatsapp in v1. */
export const MessageChannelEnum = z.enum(["whatsapp"]);

/**
 * Why a send was suppressed BEFORE reaching the provider (no-PII, internal audit).
 * "pending_deletion" is an ADDITIVE ADR-0031 extension (payer-surface freeze: a worker
 * inside the deletion grace window gets no sends) — every previously-valid payload
 * stays valid, same event, same v1 (consumers: ops console only).
 */
export const MessagingSuppressReasonEnum = z.enum([
  "no_consent",
  "unknown_worker",
  "pending_deletion",
]);

/** Why a send FAILED at/after the provider (no-PII). */
export const MessagingFailReasonEnum = z.enum(["provider_error", "real_send_blocked"]);

/** An inviter created a referral deep-link. inviter is an opaque worker id. */
export const InviteCreatedPayload = z.object({
  invite_id: uuidSchema,
  inviter_worker_id: uuidSchema,
  channel: MessageChannelEnum,
  campaign: z.string().min(1).max(64).optional(),
});

/** A referral deep-link was opened (attribution; PII-free — code resolved to ids). */
export const InviteClickedPayload = z.object({
  invite_id: uuidSchema,
  channel: MessageChannelEnum,
});

/** An invited person became a worker — the attribution link (both ids opaque). */
export const InviteAcceptedPayload = z.object({
  invite_id: uuidSchema,
  inviter_worker_id: uuidSchema,
  invited_worker_id: uuidSchema,
});

/**
 * WHICH transport carried the referral payload across the Play Store round-trip (blocker
 * B4). Firebase Dynamic Links died 2025-08-25; the replacement chain is a self-hosted
 * `/i/<code>` resolver + Play Install Referrer, and this enum is how we measure which leg
 * of that chain actually delivered the attribution:
 *   - "app_link"         the app was already installed and intercepted the verified
 *                        Android App Link (`https://app.badabhai.in/i/<code>`).
 *   - "install_referrer" a fresh install: the code came back via the Play Install
 *                        Referrer (`referrer=bb_code=<code>`) on first run.
 *   - "custom_scheme"    a `badabhai://` deep link (the legacy/fallback leg).
 *   - "unknown"          the client did not (or could not) say — the safe DEFAULT, and
 *                        what every pre-B4 client sends, since `source` is OPTIONAL on the
 *                        wire (invariant #8: old clients keep working unchanged).
 * A CLOSED enum, never free text — so no client-supplied string can ride onto the spine.
 */
export const INVITE_INSTALL_SOURCES = [
  "app_link",
  "install_referrer",
  "custom_scheme",
  "unknown",
] as const;
export const InviteInstallSource = z.enum(INVITE_INSTALL_SOURCES);
export type InviteInstallSource = z.infer<typeof InviteInstallSource>;

/**
 * The install was ACTUALLY ATTRIBUTED — the moment the referral chain closed (blocker B4 /
 * §X.6, previously NOT FOUND on the spine). Emitted at the same instant as the matching
 * `invite.accepted` / `agency_invite.accepted`, and only ever on a SUCCESSFUL attribution,
 * but it answers a different question: *how* the payload survived the Play Store round-trip
 * (`source`). Without it, a broken App Link / Install Referrer leg is invisible — the
 * funnel just silently loses agents.
 *
 * ONE event covers BOTH funnels (worker→worker `invites` and agency→worker `agency_invites`),
 * discriminated by `invite_kind`; the subject carries the matching subject_type, so the two
 * are never conflated on the spine.
 *
 * PII-FREE by construction: the opaque ROW id (`invite_id`) — NEVER the shareable `code`,
 * which `invite.clicked`/`agency_invite.created` also deliberately omit (it is a bearer
 * token: anyone holding it can claim the referral) — plus two closed enums. No phone, no
 * name, no worker id (the attribution join already lives on `*.accepted`). `.strict()` is
 * the structural backstop against smuggling a code/phone alongside.
 */
export const InviteInstallPayload = z
  .object({
    /** The opaque `invites.id` / `agency_invites.id` — never the shareable code. */
    invite_id: uuidSchema,
    invite_kind: z.enum(["worker", "agency"]),
    source: InviteInstallSource,
  })
  .strict();
export type InviteInstallPayload = z.infer<typeof InviteInstallPayload>;

/** A re-engagement/invite message was REQUESTED (consent already checked upstream). */
export const MessagingRequestedPayload = z.object({
  message_id: uuidSchema,
  worker_id: uuidSchema,
  template: z.string().min(1).max(64), // a pre-approved template ID, NOT the body
  channel: MessageChannelEnum,
  real_call: z.boolean().default(false),
});

/** The provider accepted the message (mock in alpha). PII-free. */
export const MessagingSentPayload = z.object({
  message_id: uuidSchema,
  worker_id: uuidSchema,
  template: z.string().min(1).max(64),
  channel: MessageChannelEnum,
  real_call: z.boolean().default(false),
});

/** A send was SUPPRESSED before the provider (e.g. no whatsapp_messaging consent). */
export const MessagingSuppressedPayload = z.object({
  worker_id: uuidSchema,
  template: z.string().min(1).max(64),
  reason: MessagingSuppressReasonEnum,
});

/** A send FAILED at/after the provider. PII-free. */
export const MessagingFailedPayload = z.object({
  message_id: uuidSchema,
  worker_id: uuidSchema,
  template: z.string().min(1).max(64),
  channel: MessageChannelEnum,
  reason: MessagingFailReasonEnum,
  real_call: z.boolean().default(false),
});

// ---------------------------------------------------------------------------
// PACE supply-widening (ADR-0021) — the deterministic "release waves" slice of
// ADR-0011's PACE triad. PII-FREE & FACELESS: an opaque job_id + the widen-stage
// enum + supply COUNTS + elapsed hours ONLY. A worker, employer, location, or any
// PII NEVER appears. No LLM decides anything on this path (invariant 4) — the widen
// decision is a pure config-driven rule. All v1 (version-never-mutate).
// ---------------------------------------------------------------------------

/** Which supply-widening lever a wave applied. `area` raises the travel band;
 * `adjacent_trade` adds related-trade matches at the lower secondary weight (gated
 * on a ratified adjacency map — see ADR-0021). Enum-only → no free text. */
const PaceWidenStageEnum = z.enum(["area", "adjacent_trade"]);

/** A PACE wave widened a job's good-fit supply one step. `supply_count` is the count
 * of above-floor (on-trade) good-fit candidates AT widen time; `elapsed_hours` is
 * hours since the job's PACE run began. Faceless: opaque job_id + enum + counts only. */
export const PaceWaveWidenedPayload = z.object({
  job_id: uuidSchema,
  stage: PaceWidenStageEnum,
  supply_count: z.number().int().nonnegative(),
  elapsed_hours: z.number().nonnegative(),
});

/** Supply stayed thin past the configured window → an ops alert was raised for human
 * intervention. Faceless: opaque job_id + the thin supply count + elapsed hours only. */
export const PaceOpsAlertRaisedPayload = z.object({
  job_id: uuidSchema,
  supply_count: z.number().int().nonnegative(),
  elapsed_hours: z.number().nonnegative(),
});
// payer.* — Self-serve payer account auth (ADR-0019 Decision B; closes R16/LC-1/TD33).
//
// The payer is the THIRD principal (worker / payer / ops). These events record the
// payer auth lifecycle (signup → login-requested → session-started) for the audit
// spine — the payer analogue of `worker.created` / `worker.otp_requested` /
// `worker.otp_verified`.
//
// FACELESS / PII-FREE (CLAUDE.md invariant #2 + the ADR-0019 B-R2 extension): the
// payer's email, phone, and org/display name are a NEW PII class that lives ONLY in
// the `payers` table (encrypted at rest, keyed-hash lookup). They MUST NEVER appear
// here. The ONLY identity reference is the opaque `payer_id` (== `payers.id`); the
// rest is the role enum, the login-method enum, and booleans. No email hash either —
// the spine carries the resolved account id, not a contactable token.
// ---------------------------------------------------------------------------

/** The payer's account role (mirrors `db.PayerRole`). Enum-only → no PII. */
export const PayerRoleEnum = z.enum(["employer", "agent"]);
export type PayerRoleEnum = z.infer<typeof PayerRoleEnum>;

/**
 * The login mechanism a payer authenticated through (ADR-0019 B-R1). `email_otp` is
 * the alpha mock default; `whatsapp` rides the ADR-0020 mock provider; `supabase` is
 * the config-gated adapter (inert without keys). Enum-only → no PII.
 *
 * `password` (#2497) is the payer-chosen password verified server-side (scrypt +
 * pepper, same KDF discipline as the worker PIN). It rides `payer.session_started`
 * exactly like the OTP methods — there is no separate login event per mechanism.
 */
export const PayerLoginMethodEnum = z.enum(["email_otp", "whatsapp", "supabase", "password"]);
export type PayerLoginMethodEnum = z.infer<typeof PayerLoginMethodEnum>;

/**
 * A new payer account was created (signup). `payer_id` is the opaque account id; the
 * email/phone/org-name that came with the signup are NOT here (they live encrypted in
 * `payers`). Role + method enums only.
 */
export const PayerCreatedPayload = z.object({
  payer_id: uuidSchema,
  role: PayerRoleEnum,
  method: PayerLoginMethodEnum,
});
export type PayerCreatedPayload = z.infer<typeof PayerCreatedPayload>;

/**
 * The payer lifecycle statuses, as they appear on the spine (ADR-0037).
 *
 * A CLOSED enum, and admissible under invariant #2: a lifecycle status is a bounded
 * system value, not PII — unlike the payer's email/org-name/phone, which stay encrypted
 * in `payers` and never reach an event. Mirrors `PayerStatus` in packages/db.
 */
// #2564 — `archived` is an ADDITIVE member (the `skills` / `trade_fields` precedent): every
// payload already on the spine still validates, and no reader is told a value it has seen
// before means something new. `payer.archived` / `payer.restored` are the transitions into and
// out of it; the existing lifecycle events can now name it as a previous/new status too.
export const PayerStatusEnum = z.enum(["pending", "active", "suspended", "archived"]);
export type PayerStatusEnum = z.infer<typeof PayerStatusEnum>;

/**
 * A payer lifecycle transition (ADR-0037) — `payer.activated` / `payer.suspended` /
 * `payer.reinstated`.
 *
 * Carries BOTH ends of the transition, which is the point: "audit every state transition"
 * is unmet by an event that records only that something happened. `previous_status` is
 * what makes a reinstate auditable (it says what the payer was restored TO) and what makes
 * a suspend-from-`pending` distinguishable from a suspend-from-`active` after the fact.
 *
 * FACELESS: the opaque `payer_id` plus two closed enum values. Deliberately NO reason,
 * NO actor detail beyond the envelope's own actor, and NO admin email — the admin action
 * itself is separately recorded by the value-free `admin.action_performed`, and the reason
 * lives on the system-of-record, not the spine.
 */
export const PayerLifecycleTransitionPayload = z
  .object({
    payer_id: uuidSchema,
    previous_status: PayerStatusEnum,
    new_status: PayerStatusEnum,
  })
  // `.strict()` is the STRUCTURAL backstop for the value-free rule, mirroring
  // `AdminActionPerformedPayload`. Without it an extra key is silently STRIPPED rather
  // than rejected, so a caller that started attaching a free-text `reason` (the obvious
  // way a name/email/phone reaches the spine) would look like it was working. Strict
  // makes that a validation failure at the boundary instead of a silent PII channel.
  .strict();
export type PayerLifecycleTransitionPayload = z.infer<typeof PayerLifecycleTransitionPayload>;

/**
 * The INVENTORY side of a payer suspension (ADR-0037 Decision 1) —
 * `payer.inventory_suspended` / `payer.inventory_reinstated`.
 *
 * A payer suspension freezes two independent things: their SESSION (recorded by
 * `payer.suspended` above) and their live JOB INVENTORY (recorded here). They are
 * separate events because they can diverge — a suspension with nothing published moves
 * zero rows — and because "why did this job vanish from the feed?" is a question the
 * session event cannot answer.
 *
 * COUNTS, NOT IDS. The affected postings can number in the hundreds and a per-posting
 * event would flood the spine on a single admin click; the per-row truth already lives on
 * `job_postings.status` / `previous_status` (the system of record), which is where an
 * investigator reads it from. The counts are what make the cascade auditable at a glance:
 * a reinstate whose counts do not match its suspend is the signal that something moved in
 * between.
 *
 * TWO COUNTS, NOT ONE. `job_postings` is the Matching-V1 served entity and `jobs` is the
 * legacy entity that still backs the worker feed and the agency surface (TD37 — both are
 * live). Summing them would hide which surface was actually affected.
 *
 * FACELESS: an opaque `payer_id` plus two non-negative integers. No titles, no org label,
 * no posting ids.
 */
export const PayerInventoryTransitionPayload = z
  .object({
    payer_id: uuidSchema,
    /** `job_postings` rows moved by this cascade (the Matching-V1 served entity). */
    postings_affected: z.number().int().min(0),
    /** `jobs` rows moved by this cascade (the legacy entity still serving the feed). */
    jobs_affected: z.number().int().min(0),
  })
  // `.strict()` for the same reason as the transition payload above: an extra key is the
  // obvious way a role title or org label would reach the spine. Reject, never strip.
  .strict();
export type PayerInventoryTransitionPayload = z.infer<typeof PayerInventoryTransitionPayload>;

/**
 * A login code was RESERVED but deliberately NOT DELIVERED (ADR-0037 Decision 5) —
 * `payer.otp_suppressed`.
 *
 * This is the security/audit record for a login attempt on a suspended account. It is the
 * ONLY place that attempt is visible: the HTTP response is deliberately identical to a
 * normal one (no enumeration), and no `payer.login_requested` is emitted, because no login
 * code was actually sent — counting it as one would overstate the login funnel and hide
 * repeated probing of a banned account behind ordinary traffic.
 *
 * `reason` is a CLOSED enum, never free text. A free-text reason on an auth event is
 * exactly how an operator note naming a person reaches the spine.
 */
export const PayerOtpSuppressedPayload = z
  .object({
    payer_id: uuidSchema,
    // #2564 — `account_archived` (ADDITIVE member): an archived company asked for a code. The
    // same neutral response the suspended case gets; the reason only tells the two apart here.
    reason: z.enum(["account_suspended", "account_archived"]),
  })
  .strict();
export type PayerOtpSuppressedPayload = z.infer<typeof PayerOtpSuppressedPayload>;

/**
 * A real payment was captured and credited for a SUSPENDED payer (ADR-0037 Decision 6) —
 * `payer.suspended_payment_captured`. An OPS ALERT for Finance/Admin review, not a rejection.
 *
 * The money was already taken by Razorpay before this webhook arrived, and the codebase has
 * NO refund path. Refusing to credit it would leave the platform holding funds with no
 * ledger entry against them — a worse outcome than crediting an account that cannot spend
 * (every spending route is behind `PayerAuthGuard`, which requires `active`). So the credit
 * is applied as designed and a human is told.
 *
 * Carries the ORDER id, not the amount: the amount already lives on `payment.captured` and
 * on the `credit_ledger` row keyed to the same order, so repeating it here would create a
 * second place for the money to be stated — and to disagree.
 */
export const PayerSuspendedPaymentCapturedPayload = z
  .object({
    payer_id: uuidSchema,
    /** The internal `payment_orders` row id — the join key to the amount + pack. */
    order_id: uuidSchema,
  })
  .strict();
export type PayerSuspendedPaymentCapturedPayload = z.infer<
  typeof PayerSuspendedPaymentCapturedPayload
>;

/**
 * A login code was issued for an EXISTING payer account (the no-account branch emits
 * nothing — the HTTP response is identical either way, so this asymmetry is not a
 * caller-observable enumeration oracle; XB-H). Resolved `payer_id` + method only —
 * never the email/phone the request carried.
 */
export const PayerLoginRequestedPayload = z.object({
  payer_id: uuidSchema,
  method: PayerLoginMethodEnum,
});
export type PayerLoginRequestedPayload = z.infer<typeof PayerLoginRequestedPayload>;

/**
 * A payer session was minted (successful login-verify). `is_new_payer` echoes whether
 * the account was created in the same flow. ids + enums + boolean only.
 */
export const PayerSessionStartedPayload = z.object({
  payer_id: uuidSchema,
  method: PayerLoginMethodEnum,
  is_new_payer: z.boolean().default(false),
});
export type PayerSessionStartedPayload = z.infer<typeof PayerSessionStartedPayload>;

/**
 * #2754 item 1 — the login methods of the v2 login events: every v1 method plus `sms_otp`, a
 * one-time code sent by SMS to a company's phone. A NEW enum rather than a wider v1 one: v1
 * payloads keep their closed set, and only an SMS sign-in emits a v2 event (every other method
 * stays on v1), so a reader of the login funnel unions the two names.
 */
export const PayerLoginMethodV2Enum = z.enum([...PayerLoginMethodEnum.options, "sms_otp"]);
export type PayerLoginMethodV2Enum = z.infer<typeof PayerLoginMethodV2Enum>;

/** `payer.login_requested` for an SMS code (#2754): the same facts, the v2 method set. */
export const PayerLoginRequestedV2Payload = z
  .object({ payer_id: uuidSchema, method: PayerLoginMethodV2Enum })
  .strict();
export type PayerLoginRequestedV2Payload = z.infer<typeof PayerLoginRequestedV2Payload>;

/** `payer.session_started` for an SMS code (#2754): the same facts, the v2 method set. */
export const PayerSessionStartedV2Payload = z
  .object({
    payer_id: uuidSchema,
    method: PayerLoginMethodV2Enum,
    is_new_payer: z.boolean().default(false),
  })
  .strict();
export type PayerSessionStartedV2Payload = z.infer<typeof PayerSessionStartedV2Payload>;

/**
 * #2754 item 3 — how a company proved the phone on its account. Mirrors
 * `PAYER_PHONE_PROOF_METHODS` (packages/db, the `payer_phone_proofs_method_chk` CHECK): `sms_code`
 * = the signed-in company entered a code sent to the phone; `campus_import` = an imported Campus
 * company's sign-in phone, which Campus verified by its own OTP. A new value is a new version.
 */
export const PayerPhoneProofMethodEnum = z.enum(["sms_code", "campus_import"]);
export type PayerPhoneProofMethodEnum = z.infer<typeof PayerPhoneProofMethodEnum>;

/**
 * `payer.phone_proven` (#2754 item 3) — a company proved the phone on its account, so that phone
 * now signs it in by SMS code (while `PAYER_SMS_OTP_ENABLED` is on). FACELESS: the opaque payer id
 * and the closed method only — never the number, its hash or the code. Emitted in the transaction
 * that writes the proof.
 */
export const PayerPhoneProvenPayload = z
  .object({ payer_id: uuidSchema, method: PayerPhoneProofMethodEnum })
  .strict();
export type PayerPhoneProvenPayload = z.infer<typeof PayerPhoneProvenPayload>;

/**
 * A payer session was minted through the TEST-LOGIN seam rather than a real OTP verification
 * (Phase 2.1). It is a SEPARATE event, not a flag on `payer.session_started`, so a synthetic
 * session can never be mistaken for a real one when reading the spine — the audit trail has to
 * be able to answer "did a human actually prove mailbox control here?" without inspecting a
 * boolean. FACELESS: the opaque payer id and the created-or-existing bit only; the synthetic
 * email itself never reaches the spine.
 */
export const PayerTestLoginPayload = z.object({
  payer_id: uuidSchema,
  is_new_payer: z.boolean().default(false),
});
export type PayerTestLoginPayload = z.infer<typeof PayerTestLoginPayload>;

/**
 * A payer set their OWN password (#2563) — the self-service path, whether from Settings or
 * during the forced change on first sign-in. FACELESS and value-free: the opaque payer id
 * only. The password, its hash, the pepper version and the temporary password never reach
 * the spine; the row in `payers` is the system of record for the credential itself.
 *
 * Admin-issued temporary passwords and admin revocations do NOT emit this event: they are
 * recorded by `admin.action_performed` with their own action codes, so the spine can tell
 * "the payer changed it" from "an admin changed it" without a payload flag.
 */
export const PayerPasswordSetPayload = z
  .object({
    payer_id: uuidSchema,
  })
  .strict();
export type PayerPasswordSetPayload = z.infer<typeof PayerPasswordSetPayload>;

/** A member's role within a payer org (ADR-0027 / B5). Enum-only → no PII. */
export const OrgRoleEnum = z.enum(["owner", "recruiter"]);
export type OrgRoleEnum = z.infer<typeof OrgRoleEnum>;

/**
 * A teammate was INVITED to a payer org (ADR-0027 / B5). `member_id` is the opaque
 * `payer_members` row id; `invited_by` is the acting owner. The invitee's EMAIL is NOT here
 * (it lives encrypted in `payer_members`), nor is the invite token (a bearer secret — only its
 * hash is stored). ids + the org_role enum ONLY.
 */
export const PayerMemberInvitedPayload = z.object({
  member_id: uuidSchema,
  org_id: uuidSchema,
  org_role: OrgRoleEnum,
  invited_by: uuidSchema,
});
export type PayerMemberInvitedPayload = z.infer<typeof PayerMemberInvitedPayload>;

/**
 * A teammate ACCEPTED an org invite (ADR-0027 / B5.4) — the invited row went `active` and was
 * bound to `member_payer_id` (the accepting payer). ids ONLY — no email/PII, no invite token
 * (the bearer secret is consumed on accept, never emitted).
 */
export const PayerMemberAcceptedPayload = z.object({
  member_id: uuidSchema,
  org_id: uuidSchema,
  member_payer_id: uuidSchema,
});
export type PayerMemberAcceptedPayload = z.infer<typeof PayerMemberAcceptedPayload>;

/**
 * A teammate was REMOVED from a payer org (ADR-0027 / B5) — soft-deleted (status='removed').
 * `removed_by` is the acting owner. ids ONLY (no email/PII).
 */
export const PayerMemberRemovedPayload = z.object({
  member_id: uuidSchema,
  org_id: uuidSchema,
  removed_by: uuidSchema,
});
export type PayerMemberRemovedPayload = z.infer<typeof PayerMemberRemovedPayload>;

/**
 * The field KEYS a payer may self-edit on `PATCH /payer/me` (PROF-3). Pinned as an
 * enum (not a free `z.string()`) so the registry STRUCTURALLY guarantees
 * `changed_fields` can only ever carry KEYS — never the new org-name / phone VALUES
 * (defense-in-depth on the B-R2 PII boundary; CLAUDE.md invariant #2).
 */
const PAYER_ACCOUNT_CHANGED_FIELDS = ["org_name", "phone"] as const;

/**
 * A payer edited their OWN account display name and/or contact phone (PROF-3,
 * `PATCH /payer/me`). FACELESS by construction: the only fact recorded is WHICH field
 * KEYS changed — NEVER the new org-name or phone VALUES (those are the B-R2 contact PII,
 * stored ONLY in `payers`, encrypted). `changed_fields` is a non-empty subset of
 * {org_name, phone} (an empty patch is rejected at the boundary, so a recorded update
 * always changed at least one field). Email/role/status are immutable here, so they can
 * never appear. Mirrors the `job.updated` / `job_posting.updated` keys-only precedent.
 */
export const PayerAccountUpdatedPayload = z.object({
  payer_id: uuidSchema,
  changed_fields: z.array(z.enum(PAYER_ACCOUNT_CHANGED_FIELDS)).min(1),
});
export type PayerAccountUpdatedPayload = z.infer<typeof PayerAccountUpdatedPayload>;

/**
 * #2564 — the company-record field KEYS an ADMIN may edit (`PATCH /admin/companies/:id`).
 * KEYS ONLY, exactly like `payer.account_updated`: the GSTIN, address, phone, email, contact
 * person and name VALUES are B2B PII and live encrypted on the row; the reason text lives on
 * `audit_logs`. Exported so the API's edit contract is derived from this list, not re-typed.
 */
export const COMPANY_CHANGED_FIELDS = [
  "org_name",
  "gst_number",
  "address",
  "website",
  "phone",
  "email",
  "contact_person",
  "verification_status",
  "industry",
  "company_size",
  "hiring_locations",
  "hq_city",
  "hq_state",
  "agency_type",
  "operating_cities",
  "recruiter_count",
] as const;
export type CompanyChangedField = (typeof COMPANY_CHANGED_FIELDS)[number];

/**
 * #2564 — an ADMIN edited a company record. A NEW event rather than a widened
 * `payer.account_updated`: that one is the payer's own self-edit of two keys, and a reader of it
 * must keep being able to say "the payer changed this". Subject = the org's ROOT payer; the admin
 * is the envelope actor. `.strict()` so no value can ride along.
 */
export const PayerCompanyUpdatedPayload = z
  .object({
    payer_id: uuidSchema,
    changed_fields: z
      .array(z.enum(COMPANY_CHANGED_FIELDS))
      .min(1)
      .max(COMPANY_CHANGED_FIELDS.length),
  })
  .strict();
export type PayerCompanyUpdatedPayload = z.infer<typeof PayerCompanyUpdatedPayload>;

/**
 * Self-serve company registration — the payer completed their OWN company profile
 * (`POST /payer/company-profile`, job-portal parity). The payer is the envelope actor
 * and the subject is their own root id (unlike `payer.company_updated`, which is an
 * ADMIN's edit of a company record and keeps that meaning). KEYS ONLY, never a value:
 * the GSTIN, address, phone, email, contact person and HQ values are B2B PII and live
 * encrypted on the row. The `terms_accepted` gate is proven by this event's existence
 * (the route refuses `false`/absent, so a completed profile implies accepted terms).
 */
export const PayerCompanyProfileCompletedPayload = z
  .object({
    payer_id: uuidSchema,
    changed_fields: z
      .array(z.enum(COMPANY_CHANGED_FIELDS))
      .min(1)
      .max(COMPANY_CHANGED_FIELDS.length),
  })
  .strict();
export type PayerCompanyProfileCompletedPayload = z.infer<
  typeof PayerCompanyProfileCompletedPayload
>;

/**
 * #3272 (owner ruling 17 Dec 2026) — the fields a later Campus import batch may refresh on an
 * account the move CREATED: name, contact person, city (the employer's `hiring_locations` or the
 * agency's `operating_cities`) and GSTIN. Never the sign-in phone or e-mail.
 */
export const CAMPUS_REFRESHED_FIELDS = [
  "org_name",
  "contact_person",
  "hiring_locations",
  "operating_cities",
  "gst_number",
] as const satisfies readonly CompanyChangedField[];

/**
 * #3272 — a later Campus import batch refreshed a moved company's details from Campus, each field
 * only because nobody had changed it on BadaBhai since the company was imported. Subject = the
 * company's payer id; the actor is `system` (the import CLI). `batch_id` is the import batch
 * (`company_import_batches.id`). KEYS ONLY, never a value. `.strict()` so none can ride along.
 */
export const PayerCampusDetailsRefreshedPayload = z
  .object({
    payer_id: uuidSchema,
    batch_id: uuidSchema,
    changed_fields: z
      .array(z.enum(CAMPUS_REFRESHED_FIELDS))
      .min(1)
      .max(CAMPUS_REFRESHED_FIELDS.length),
  })
  .strict();
export type PayerCampusDetailsRefreshedPayload = z.infer<typeof PayerCampusDetailsRefreshedPayload>;

/**
 * #3121 — a company accepted BadaBhai's Terms of Service and Privacy Policy. Emitted by the
 * registration route (`source: "registration"`, in the same transaction as the profile write)
 * and by the reminder for a company moved from Campus or registered before the terms were
 * recorded (`source: "reminder"`, `POST /payer/company-profile/terms`), which is never a block.
 * Subject = the accepting company's payer id; the payer is the envelope actor. One per company
 * (idempotency key on the payer id). No PII.
 */
export const PAYER_TERMS_ACCEPTED_SOURCES = ["registration", "reminder"] as const;
export const PayerTermsAcceptedPayload = z
  .object({
    payer_id: uuidSchema,
    source: z.enum(PAYER_TERMS_ACCEPTED_SOURCES),
  })
  .strict();
export type PayerTermsAcceptedPayload = z.infer<typeof PayerTermsAcceptedPayload>;

/**
 * A payer deleted their OWN account via the QA-only immediate seam
 * (`POST /payer/me/delete/immediate`, the payer mirror of worker.account_deleted).
 * PII-FREE: the now-erased payer's opaque id + counts/flags only — sessions revoked
 * and whether their solo org row was removed. Org name, email, phone, and member
 * emails NEVER appear here (B-R2). Billing rails (`credit_ledger`, `payment_orders`,
 * plans) are PII-free and intentionally SURVIVE the erasure (B2), so they are not
 * counted here. `.strict()` backstop like every payer event.
 */
export const PayerAccountDeletedPayload = z
  .object({
    payer_id: uuidSchema,
    sessions_revoked: z.number().int().nonnegative(),
    solo_org_deleted: z.boolean(),
  })
  .strict();
export type PayerAccountDeletedPayload = z.infer<typeof PayerAccountDeletedPayload>;

/**
 * #3180 (P-09) - a payer requested their own account deletion and it is scheduled for the
 * grace-window due time (`payers.deletion_scheduled_at`). PII-FREE: opaque payer id + due
 * ISO instant only. `.strict()` backstop like every payer event.
 */
export const PayerDeletionScheduledPayload = z
  .object({
    payer_id: uuidSchema,
    scheduled_for: z.string().datetime(),
  })
  .strict();
export type PayerDeletionScheduledPayload = z.infer<typeof PayerDeletionScheduledPayload>;

/**
 * #3180 (P-09) - a payer cancelled their pending deletion during the grace window.
 * PII-FREE: opaque payer id only. `.strict()`.
 */
export const PayerDeletionCancelledPayload = z
  .object({
    payer_id: uuidSchema,
  })
  .strict();
export type PayerDeletionCancelledPayload = z.infer<typeof PayerDeletionCancelledPayload>;

// ---------------------------------------------------------------------------
// job.* — the `jobs` ENTITY lifecycle (ADR-0022 Agency Supply Portal demand slice).
//
// DISTINCT from `job_posting.*` (ADR-0012, the ops vacancy register, a DIFFERENT
// entity/table). These events record create/update/close on the faceless `jobs` row
// (the Reach-facing demand entity, `jobs.payer_id` = the owning payer). The PAYER is
// the actor; `subject` is the `job` entity.
//
// FACELESS / PII-FREE by construction: opaque ids (`job_id`, `payer_id`) + COARSE
// non-PII bands ONLY (trade slug, city label, integer ₹ pay bands, year counts) — the
// EXACT, already-non-PII subset of the `jobs` columns. NEVER an employer name, an
// address, a worker identity, or any free text beyond the coarse city label. `payer_id`
// is the opaque faceless-rails owner ref (employer OR agent), NEVER resolved to identity
// in any event/log. All v1 (version-never-mutate).
// ---------------------------------------------------------------------------

/**
 * `jobs` lifecycle status (mirrors db.JobStatus). Enum → no PII.
 *
 * WIDENED, not changed (ADR-0037): `suspended` joins the existing two. Every payload that
 * validated before still validates — this only admits a value the producers could not
 * previously emit — so `job.*` stays v1 (invariant #8 forbids MUTATING a shipped payload,
 * not extending an enum in the accepting direction).
 *
 * Keeping the mirror exact is the point: this enum's job is to be db.JobStatus, and a
 * mirror that silently omits a value the column can hold would make a legitimate emit fail
 * validation at runtime rather than at compile time.
 */
export const JobStatusEnum = z.enum(["open", "closed", "suspended", "paused"]);
export type JobStatusEnum = z.infer<typeof JobStatusEnum>;

/** Coarse city label (e.g. "Pune") — NOT an address. Short, non-PII bound. */
const cityLabelSchema = z.string().min(1).max(120);

/**
 * A `jobs` row was created (demand posted). Carries the opaque job + owning payer ids,
 * the (open) status, and the COARSE bands the row already holds (trade slug + city) —
 * never an employer name or any free text. Pay/experience bands are optional bands.
 */
export const JobCreatedPayload = z.object({
  job_id: uuidSchema,
  payer_id: uuidSchema,
  status: JobStatusEnum,
  trade_key: tradeKeySchema,
  city: cityLabelSchema,
  pay_min: z.number().int().nonnegative().nullable().default(null),
  pay_max: z.number().int().nonnegative().nullable().default(null),
  min_experience_years: z.number().int().nonnegative().nullable().default(null),
  max_experience_years: z.number().int().nonnegative().nullable().default(null),
  /**
   * The role the poster picked (migration 0131), or null. The twin of
   * `job_posting.created.role_kind` — see there. ADDITIVE and defaulted exactly like the bands
   * above, so `job.created` stays v1. Distinct from `trade_key`, which stays the agency job's
   * matching classifier; this is the 63-kind display role and never a match input.
   */
  role_kind: z.enum(TRADE_FORM_KINDS_ALL).nullable().default(null),
});
export type JobCreatedPayload = z.infer<typeof JobCreatedPayload>;

/** The KEYS of the `jobs` fields an update may touch — KEYS ONLY (never the values). */
export const JOB_CHANGED_FIELDS = [
  "trade_key",
  "title",
  "city",
  "area",
  "pay_min",
  "pay_max",
  "min_experience_years",
  "max_experience_years",
  "needed_by",
  "status",
  // ADR-0024 final addendum (2026-07-16) — ADDITIVE enum members (the TAX-6
  // "skills" precedent above: widening the key enum is backward-compatible, no
  // version bump): the four worker-visible content columns joined `jobs`. KEYS
  // only — the screened free text (description / benefits / requirements items)
  // NEVER enters a payload.
  // Migration 0141 — the trade-specific posting form moved (rung and/or chip answers).
  // Same KEYS-ONLY rule: the answer map never enters a payload.
  "trade_fields",
  "description",
  "shift",
  "benefits",
  "requirements",
  // #1648 — ADDITIVE, same precedent. The agency job gained a pay-type claim; the KEY says
  // the poster changed what the band MEANS, never what it says.
  "pay_type",
  // Migration 0131 — ADDITIVE, same precedent. The agency job's display ROLE (one of the 63
  // declared kinds) was set, changed or cleared. KEY only. Not `trade_key`: that key above is
  // still the one that says the job's matching classifier moved.
  "role_kind",
  // ADR-0050 §9 (the §4.1 migration) — ADDITIVE, same precedent. The agency job's explicit
  // `match_skill_ids` were set, changed or cleared (by the agency or by ops). KEY only, never
  // the ids — the same key `job_posting.updated` already carries for a posting.
  "match_skills",
  // #2566 (ADDITIVE, same precedent). An ADMIN hid/unhid the agency job, or moved its ops
  // trust review. KEYS ONLY: who/when/why live on the row + audit_logs.
  "hidden",
  "verification_status",
] as const;

/**
 * A `jobs` row was updated. `changed_fields` is the list of field KEYS that changed —
 * KEYS ONLY, never the values (so no free text ever leaks). `status` is the post-update
 * status. Used for both edits and the pause==close transition (ADR-0022 Phase-1).
 */
export const JobUpdatedPayload = z.object({
  job_id: uuidSchema,
  payer_id: uuidSchema,
  status: JobStatusEnum,
  changed_fields: z.array(z.enum(JOB_CHANGED_FIELDS)).max(JOB_CHANGED_FIELDS.length),
});
export type JobUpdatedPayload = z.infer<typeof JobUpdatedPayload>;

/**
 * A `jobs` row was closed (terminal). Records the transition: the previous status and
 * the terminal "closed" status. PII-free (ids + enums only).
 */
export const JobClosedPayload = z.object({
  job_id: uuidSchema,
  payer_id: uuidSchema,
  previous_status: JobStatusEnum,
  status: z.literal("closed"),
});
export type JobClosedPayload = z.infer<typeof JobClosedPayload>;

// ---------------------------------------------------------------------------
// #2566 — ADMIN agency-job control. The `jobs` twins of the posting events above.
// Same rules: opaque ids + closed enums only, reason on the SoR row + audit_logs.
// ---------------------------------------------------------------------------

/** An ADMIN moved an agency job's ops trust review. */
export const JobVerificationUpdatedPayload = z
  .object({
    job_id: uuidSchema,
    verification_status: jobPostingVerificationStatus,
    previous_status: jobPostingVerificationStatus,
  })
  .strict();
export type JobVerificationUpdatedPayload = z.infer<typeof JobVerificationUpdatedPayload>;

/** An ADMIN hid an agency job from every worker feed/search (status untouched). */
export const JobHiddenPayload = z.object({ job_id: uuidSchema }).strict();
export type JobHiddenPayload = z.infer<typeof JobHiddenPayload>;

/** An ADMIN restored a hidden agency job to the worker feed/search. */
export const JobUnhiddenPayload = z.object({ job_id: uuidSchema }).strict();
export type JobUnhiddenPayload = z.infer<typeof JobUnhiddenPayload>;

// ---------------------------------------------------------------------------
// Worker-facing notification events (TD64). These are per-worker events emitted at
// trigger points throughout the platform and consumed by the worker's notification
// feed (GET /workers/me/notifications). PII-FREE: opaque worker_id + coarse non-PII
// bands only (trade slug, city label). Copy is server-rendered from static
// allowlist — the event payload is NEVER passed through.
// ---------------------------------------------------------------------------

/** Per-worker notification: a kit for the worker's confirmed trade is ready. */
export const InterviewKitReadyForWorkerPayload = z.object({
  worker_id: uuidSchema,
  trade_key: tradeKeySchema,
  content_version: contentVersionSchema,
  kit_id: kitIdSchema,
}); // .strict() intentionally omitted — the test introspects payload.shape

/** Per-worker notification: a new job matching the worker's trade/city was posted. */
export const NewJobAvailablePayload = z.object({
  worker_id: uuidSchema,
  job_id: uuidSchema,
  trade_key: tradeKeySchema,
  city: cityLabelSchema,
});

/** Per-worker notification: a payer viewed the worker's profile. */
export const ProfileViewedPayload = z.object({
  worker_id: uuidSchema,
  viewer_payer_id: uuidSchema,
  job_id: uuidSchema,
});

/**
 * Per-worker notification: a payer viewed the worker's profile — VERSION 2 (E0 C-1, owner
 * ruling 2026-09-21, route ii-v2).
 *
 * WHY A NEW NAME AND NOT A RELAXED v1. The unlock path is the only intended emitter, and
 * `unlocks.job_id` is NULLABLE ("optional job context", packages/db/src/schema/payer.ts)
 * while v1's `job_id` is REQUIRED — so an unlock found by search with no posting attached
 * could never satisfy v1. Relaxing v1 in place would mutate a shipped event schema
 * (CLAUDE.md §3), and the registry permits exactly one version per NAME (validate.ts), so
 * a bump would invalidate every shipped consumer the moment it deployed. v2 follows the
 * only real precedent in this package (`feed.shown_v2`, `skill.phrase_unresolved_v2`):
 * new name, v1 untouched as history.
 *
 * `job_id` IS OMITTED, NEVER NULL, when the unlock carries no posting — an absent key and
 * an explicit null are different facts on the wire. PII-FREE: three opaque ids; no name,
 * no phone, no employer identity.
 */
export const ProfileViewedV2Payload = z.object({
  worker_id: uuidSchema,
  viewer_payer_id: uuidSchema,
  job_id: uuidSchema.optional(),
});
export type ProfileViewedV2Payload = z.infer<typeof ProfileViewedV2Payload>;

// ---------------------------------------------------------------------------
// relay.* — the payer↔worker in-app relay (E0, docs/agent/phases/E0_BUILD.md).
//
// FACELESS BY CONSTRUCTION: opaque unlock/message ids, a closed direction/reader
// vocabulary and counts ONLY. The message BODY never rides the spine — the words live in
// `relay_messages` and are read by the two parties alone. No phone, no name, no employer
// identity, in any payload here, ever.
// ---------------------------------------------------------------------------

/** A relay message was accepted, in either direction (E0 item 4). */
export const RelayMessageSentPayload = z.object({
  unlock_id: uuidSchema,
  message_id: uuidSchema,
  direction: z.enum(["payer_to_worker", "worker_to_payer"]),
});

/**
 * An INBOUND relay message (payer→worker) — the worker-facing signal the Alerts feed
 * allowlists (E0 item 5). Emitted ONLY for the payer→worker leg: emitting it for the
 * worker's own reply would tell the worker "someone messaged you" about themselves.
 */
export const RelayMessageReceivedPayload = z.object({
  worker_id: uuidSchema,
  unlock_id: uuidSchema,
  message_id: uuidSchema,
});

/** The worker marked a thread read. AUDIT ONLY — read receipts are out of scope in E0. */
export const RelayMessageReadPayload = z.object({
  unlock_id: uuidSchema,
  reader: z.literal("worker"),
  count: z.number().int().nonnegative(),
});

// ---------------------------------------------------------------------------
// agency_invite.* — AGENCY supply-attribution funnel (ADR-0022). FACELESS, ids/enums.
//
// The SIBLING of `invite.*` (the worker→worker funnel) on the PAYER axis: here the
// inviter is an agency (a `payers` row, role='agent'). DISTINCT domain — the inviter is
// a different principal on a different identity axis (payer, not worker).
//
// PII-FREE by construction: opaque `agency_invite_id`, opaque `inviter_payer_id`, the
// channel enum, and an OPTIONAL non-PII campaign tag (a stable code, never free-form
// PII). NO phone, NO name, NO email, NO message body EVER. `agency_invite.accepted`
// adds the opaque `invited_worker_id` — emitted ONLY after `consent.accepted` (DPDP gate,
// invariant #6). All v1.
// ---------------------------------------------------------------------------

/**
 * ORGANIC vs PAID. Selects which match window a click is judged under (7d vs 24h by
 * default, both config). Snapshotted onto the click so a later re-tag of the link cannot
 * retroactively re-judge a click that already happened.
 *
 * DECLARED HERE, above its first use, because TWO payload families now share it: the
 * agency invite funnel (`agency_invite.created`, immediately below) and the B4 referral
 * link/click payloads further down. One declaration, so the two code spaces cannot drift
 * into different notions of "medium" — the same reason the DB gives `agency_invites` and
 * `referral_links` a byte-identical CHECK.
 */
export const ReferralLinkMediumEnum = z.enum(["organic", "paid"]);

/**
 * An agency minted a referral deep-link (`/i/<code>`). `inviter_payer_id` is the opaque
 * owning agency; the opaque `code` itself is NOT carried (it is a shareable secret).
 * Optional non-PII campaign tag only.
 *
 * W1 ADDED `medium` AND `payload_keys` — both ADDITIVE and OPTIONAL, so this stays v1 and
 * every existing consumer keeps parsing unchanged (invariant #8; the schema was never
 * `.strict()`, and is deliberately left non-strict here for that same backward tolerance).
 *
 * `medium` is a closed enum — it is the match-window discriminator, so a funnel query has
 * to be able to segment on it or the window arithmetic is unauditable after the fact.
 *
 * `payload_keys` CARRIES KEY NAMES, NEVER VALUES. The values (role/city slugs) live on
 * `agency_invites.payload` and stop there.
 *
 * THE ASYMMETRY WITH `campaign` IS DELIBERATE, not an oversight: `campaign` is a single
 * scalar with a long ADR-0020 precedent and a screen that has been tightened twice, whereas
 * the context object is a NEW, WIDER, agency-writable jsonb surface. A wider surface starts
 * closed on the audit spine and is widened on evidence — emitting the key names is enough
 * to answer "is anyone actually using this, and with what fields?", which is the only
 * question the spine needs to answer before the values are ever considered. Promoting
 * values to the payload later is an additive change; retracting them from a permanent audit
 * record is not.
 */
export const AgencyInviteCreatedPayload = z.object({
  agency_invite_id: uuidSchema,
  inviter_payer_id: uuidSchema,
  channel: MessageChannelEnum,
  campaign: z.string().min(1).max(64).optional(),
  medium: ReferralLinkMediumEnum.optional(),
  // Sorted, deduped key names of the stored deep-link context. Bounded by the closed DTO
  // shape (`InviteContextSchema` admits two keys), with headroom left for a reviewed
  // widening. Omitted entirely when no context was supplied — an empty array and "no
  // context" would otherwise be indistinguishable.
  payload_keys: z.array(z.string().min(1).max(32)).max(8).optional(),
});
export type AgencyInviteCreatedPayload = z.infer<typeof AgencyInviteCreatedPayload>;

/**
 * An agency referral deep-link was OPENED (TD113). The payer-axis sibling of
 * `invite.clicked` — the agency funnel shipped `created`/`accepted` but no `clicked`, so
 * the middle of the funnel had no event at all even though the agency's own stage COUNTS
 * already tracked it. Adding it (rather than reusing `invite.clicked`) keeps the two
 * funnels distinguishable on the spine: the inviter is a PAYER here, not a worker.
 *
 * Emitted from the PUBLIC click path — the invited worker is the only party who can
 * actually click, so this is NOT owner-scoped and is NEUTRAL on an unknown code (an
 * unknown code emits nothing at all, which is what keeps the endpoint from being an
 * existence oracle).
 *
 * PII-FREE: the opaque row id + the opaque owning agency + the channel enum. NEVER the
 * shareable `code` (a bearer token), never a worker handle — a click happens BEFORE the
 * DPDP consent gate, so no worker identity may be recorded here (invariant #6);
 * `agency_invite.accepted` is the only agency event that carries a worker id. `.strict()`.
 */
export const AgencyInviteClickedPayload = z
  .object({
    agency_invite_id: uuidSchema,
    inviter_payer_id: uuidSchema,
    channel: MessageChannelEnum,
  })
  .strict();
export type AgencyInviteClickedPayload = z.infer<typeof AgencyInviteClickedPayload>;

/**
 * An invited person became a worker AND has an ACTIVE consent (invariant #6) — the
 * attribution link. Both ids opaque. This is the ONLY agency_invite event that carries a
 * worker handle, and it is emitted EXCLUSIVELY from the consent-gated internal seam (never
 * an agency-supplied worker id).
 */
export const AgencyInviteAcceptedPayload = z.object({
  agency_invite_id: uuidSchema,
  inviter_payer_id: uuidSchema,
  invited_worker_id: uuidSchema,
});
export type AgencyInviteAcceptedPayload = z.infer<typeof AgencyInviteAcceptedPayload>;

// ---------------------------------------------------------------------------
// agency_kyc.* — AGENCY financial-KYC lifecycle (ADR-0022 module 1, Amendment 2).
//
// FINANCIAL-PII-FREE ON THE SPINE (CLAUDE.md invariant #2): the PAN / bank account / IFSC /
// account-holder-name live encrypted ONLY in `agency_kyc` (ADR-0004 discipline) and MUST
// NEVER appear here. The ONLY tokens are the opaque agency `payer_id`, the `status` enum,
// and (for ops actions) the opaque `verified_by` admin id + a reject-reason CODE. `.strict()`
// STRUCTURALLY rejects any extra (potentially PII-shaped) key at validation time.
// ---------------------------------------------------------------------------
/** Bounded reject-reason CODES (never a free-form note that could carry PII). */
export const AgencyKycRejectReason = z.enum([
  "invalid_pan",
  "invalid_bank",
  "name_mismatch",
  "duplicate",
  "other",
]);
export type AgencyKycRejectReason = z.infer<typeof AgencyKycRejectReason>;

export const AgencyKycSubmittedPayload = z
  .object({
    payer_id: uuidSchema,
    status: z.literal("pending"),
  })
  .strict();
export type AgencyKycSubmittedPayload = z.infer<typeof AgencyKycSubmittedPayload>;

// verify/reject are ops actions (the shared-secret `ops` principal — apps/web ops console via
// InternalServiceGuard); WHO acted is the envelope `actor` (actor_type: "ops"), so the payload
// carries no per-person id (there is none on the ops path today). payer_id + reason CODE only.
export const AgencyKycVerifiedPayload = z
  .object({
    payer_id: uuidSchema,
  })
  .strict();
export type AgencyKycVerifiedPayload = z.infer<typeof AgencyKycVerifiedPayload>;

export const AgencyKycRejectedPayload = z
  .object({
    payer_id: uuidSchema,
    reason: AgencyKycRejectReason,
  })
  .strict();
export type AgencyKycRejectedPayload = z.infer<typeof AgencyKycRejectedPayload>;

// ---------------------------------------------------------------------------
// agency_payout.* — AGENCY commission payout lifecycle (ADR-0022 modules 3+7, Amendment 2).
//
// PII-FREE: ₹ amounts (whole rupees, integer — never paise) + opaque ids + a reason CODE
// only. MOCK — `agency_payout.paid` is INERT (no real disbursement; real outbound money is
// the §7 launch gate). `.strict()` rejects any extra key.
// ---------------------------------------------------------------------------
export const AgencyPayoutAccruedPayload = z
  .object({
    agency_payer_id: uuidSchema,
    unlock_id: uuidSchema, // the granted unlock (the revenue event) this accrues on
    amount_inr: z.number().int().nonnegative(),
    basis_inr: z.number().int().nonnegative(),
    rate_bps: z.number().int().nonnegative(),
  })
  .strict();
export type AgencyPayoutAccruedPayload = z.infer<typeof AgencyPayoutAccruedPayload>;

export const AgencyPayoutRequestedPayload = z
  .object({
    agency_payer_id: uuidSchema,
    payout_request_id: uuidSchema,
    amount_inr: z.number().int().nonnegative(),
    accrual_count: z.number().int().nonnegative(),
  })
  .strict();
export type AgencyPayoutRequestedPayload = z.infer<typeof AgencyPayoutRequestedPayload>;

/** Why a payout request was refused at the gate (a CODE — no PII, no free text). */
export const AgencyPayoutBlockedReason = z.enum([
  "kyc_not_verified",
  "below_threshold",
  "disabled",
]);
export type AgencyPayoutBlockedReason = z.infer<typeof AgencyPayoutBlockedReason>;

export const AgencyPayoutBlockedPayload = z
  .object({
    agency_payer_id: uuidSchema,
    reason: AgencyPayoutBlockedReason,
    amount_inr: z.number().int().nonnegative(), // pending ₹ at block time (audit)
  })
  .strict();
export type AgencyPayoutBlockedPayload = z.infer<typeof AgencyPayoutBlockedPayload>;

export const AgencyPayoutPaidPayload = z
  .object({
    agency_payer_id: uuidSchema,
    payout_request_id: uuidSchema,
    amount_inr: z.number().int().nonnegative(),
  })
  .strict();
export type AgencyPayoutPaidPayload = z.infer<typeof AgencyPayoutPaidPayload>;

// ---------------------------------------------------------------------------
// admin.* — the Admin Ops Portal, the 4th privileged principal (ADR-0025).
//
// FACELESS / PII-FREE by construction (CLAUDE.md invariant #2). The admin's OWN login
// email lives encrypted ONLY in `admin_users` — it MUST NEVER appear here. The ONLY
// identity reference is the opaque `admin_id` (== `admin_users.id`). These payloads carry
// ids + enums + CODES only — never a value, a changed value, the revealed PII, the admin's
// email, or a free-text reason note. `.strict()` on every schema STRUCTURALLY rejects any
// extra (potentially PII-shaped) key at validation time, so a careless caller cannot smuggle
// a value into the spine.
//
// `admin.session_started` / `admin.session_revoked` ride the `admin_session` subject;
// `admin.action_performed` / `admin.pii_viewed` (registered now for ADMIN-3, NOT emitted in
// ADMIN-1) carry a `target_type`/`target_id` of the entity acted on. All v1
// (version-never-mutate — a future incompatible change bumps the version, never mutates).
// ---------------------------------------------------------------------------

/** The admin's RBAC role (mirrors `db.AdminRole`). Enum-only → no PII. */
export const AdminRoleEnum = z.enum(["super_admin", "ops_admin", "support", "analyst"]);
export type AdminRoleEnum = z.infer<typeof AdminRoleEnum>;

/**
 * An admin session was minted (a successful login that passed OTP + the MFA gate). The
 * opaque `admin_id` + the role enum ONLY — never the admin's email or any value. `.strict()`
 * so no extra key can ride along.
 */
export const AdminSessionStartedPayload = z
  .object({
    admin_id: uuidSchema,
    role: AdminRoleEnum,
  })
  .strict();
export type AdminSessionStartedPayload = z.infer<typeof AdminSessionStartedPayload>;

/**
 * An admin session was revoked (logout). The opaque `admin_id` ONLY (no reason value, no
 * PII). `.strict()` rejects any extra key.
 */
export const AdminSessionRevokedPayload = z
  .object({
    admin_id: uuidSchema,
  })
  .strict();
export type AdminSessionRevokedPayload = z.infer<typeof AdminSessionRevokedPayload>;

/**
 * A governed admin mutation was performed (ADR-0025 Decision 5/6 — registered now for
 * ADMIN-3; NOT emitted in ADMIN-1). The WHAT is an opaque `action_code` (e.g. a
 * `suspend_payer` code), NEVER the old/new VALUES — exactly the "record the fact, not the
 * value" rule the `pricing.*` keys-only events use. `target_type`/`target_id` identify the
 * entity acted on (opaque). `.strict()` so no value can be smuggled in.
 */
export const AdminActionPerformedPayload = z
  .object({
    admin_id: uuidSchema,
    action_code: z.string().min(1).max(64),
    target_type: z.string().min(1).max(64),
    target_id: uuidSchema,
  })
  .strict();
export type AdminActionPerformedPayload = z.infer<typeof AdminActionPerformedPayload>;

/**
 * A reason-gated PII reveal happened (ADR-0025 Decision 4/6 — registered now for ADMIN-3;
 * NOT emitted in ADMIN-1). The audit FACT: which admin viewed which subject's contact and
 * under which `reason_code` (a closed code, never the free-text note, NEVER the revealed
 * value). The revealed phone/name exists ONLY in the HTTP response to the authenticated
 * admin — never in this payload, a log, `ai_jobs`, or `audit_logs`. `.strict()` is the
 * structural backstop against smuggling the value into the spine.
 */
export const AdminPiiViewedPayload = z
  .object({
    admin_id: uuidSchema,
    subject_id: uuidSchema,
    reason_code: z.string().min(1).max(64),
  })
  .strict();
export type AdminPiiViewedPayload = z.infer<typeof AdminPiiViewedPayload>;

/**
 * WHICH of the two worker-journey reads an admin performed (ADR-0025 Phase 6). A closed enum
 * so the audit distinguishes "opened the funnel" from "opened one interview session" without
 * a free-text label.
 */
export const ADMIN_JOURNEY_VIEWS = ["journey_summary", "chat_session"] as const;
export const AdminJourneyView = z.enum(ADMIN_JOURNEY_VIEWS);
export type AdminJourneyView = z.infer<typeof AdminJourneyView>;

/**
 * An admin READ one worker's journey (ADR-0025 Phase 6) — the funnel summary or one interview
 * session in depth.
 *
 * ⚠ WHY A READ IS AUDITED AT ALL, WHEN THE OTHER `read_entities` READS ARE NOT. The journey
 * sits on the same capability and returns the same DATA CLASS as the entity detail (opaque
 * ids, enums, timestamps, counts, question keys — no PII), but at materially higher
 * GRANULARITY and it is BEHAVIOURAL rather than a state snapshot: login times and counts,
 * per-question outcomes across the whole pack corpus, where the interview stalled and under
 * how much ask pressure, the voice re-record chain, per-session AI spend, idle seconds. That
 * is a profile of a person's attempt to use the product, and the ruling is that looking at it
 * must leave a trail naming who looked and at whom — the same reason `admin.pii_viewed`
 * exists, at a lower stake.
 *
 * PII-FREE BY CONSTRUCTION, and narrower than `admin.pii_viewed`: the opaque `admin_id`, the
 * opaque `subject_id` (the WORKER whose journey was read — resolved server-side, never from a
 * request body), a view ENUM, and the opaque `chat_session_id` when one session was opened.
 * NEVER a question key, a status, a count, a reason note, or any free text — WHICH question a
 * worker stalled on is a fact about that worker and belongs in the response, not on the spine.
 * `.strict()` is the structural backstop.
 */
export const AdminWorkerJourneyViewedPayload = z
  .object({
    admin_id: uuidSchema,
    subject_id: uuidSchema,
    view: AdminJourneyView,
    /** The session opened, for `view: "chat_session"`. Null for the funnel summary. */
    chat_session_id: uuidSchema.nullable().default(null),
  })
  .strict();
export type AdminWorkerJourneyViewedPayload = z.infer<typeof AdminWorkerJourneyViewedPayload>;

/**
 * An admin READ a page of worker FEEDBACK — the worker's own free text (#997 follow-up).
 *
 * ⚠ WHY THIS EXISTS. `admin.worker_journey_viewed` audits reading a worker's step COUNTS.
 * Reading their actual WORDS emitted nothing, which made `FeedbackService`'s own comment —
 * the words are "one authenticated admin screen away, behind an audited surface" — false. This
 * is the event that makes it true. `GET /admin/feedback` sits on `read_entities`, the floor all
 * four roles hold, and it is the ONE admin read that projects worker-authored prose; broad
 * access is exactly why the trail has to exist, the same argument the journey read settled.
 *
 * ── THE SUBJECT IS THE ADMIN SESSION, NOT THE WORKER, AND THAT IS THE DESIGN QUESTION ────
 * ADR-0025 Decision 6 says an admin event's subject is "the target entity", and both
 * `admin.pii_viewed` and `admin.worker_journey_viewed` follow it with `worker`. Neither applies
 * here, because on those routes the worker id is a PATH PARAMETER — structurally guaranteed.
 * This route's `workerId` is an OPTIONAL FILTER, so the same call is sometimes about one worker
 * and sometimes about a page spanning many.
 *
 * A per-request subject_type would be worse than a uniform one, not more precise. Filing the
 * filtered reads under `subject_type=worker` makes the obvious spine query — "who has read
 * worker W's feedback?" — look COMPLETE when it is structurally incapable of being so: every
 * UNFILTERED page that happened to contain W's message would be missing from the answer, and
 * the reader would conclude nobody had read it. A trail that is silently partial on the very
 * axis people query it on is worse than one that is honestly about the reading ACT.
 *
 * So: `admin_session` + the admin's id, the `admin.pii_reveal_cap_exceeded` precedent (which
 * uses it for the same reason — its payload deliberately carries no worker subject). The
 * questions this event CAN answer completely — "what did this admin read, with what filters,
 * and how much came back" — are answered off `actor_id` and `event_name`.
 *
 * PII-FREE BY CONSTRUCTION AND NARROWER THAN THE ROW IT AUDITS: an opaque admin id, the two
 * filters as they were applied, and a count. NEVER the message text, never an excerpt, never a
 * hash of one, and deliberately NOT A LENGTH either — `feedback.submitted` carries a length
 * because it is the shape of ONE submission the worker chose to make, whereas a length here
 * would be a fact about what an admin was shown, adding nothing to "how many" but starting the
 * spine down the road of describing content. `.strict()` is the structural backstop.
 */
export const AdminFeedbackViewedPayload = z
  .object({
    admin_id: uuidSchema,
    /** The `workerId` filter, when one was applied. Null means the page was unfiltered. */
    worker_id: uuidSchema.nullable().default(null),
    /** The `category` filter, when one was applied. Null means all categories. */
    category: z.enum(WORKER_FEEDBACK_CATEGORIES).nullable().default(null),
    /**
     * How many rows the admin was actually shown — the page as RETURNED, never the `limit + 1`
     * the repository over-fetches to detect a next page. Auditing the peeked row would claim
     * the admin saw one message more than they did, on every page but the last.
     */
    result_count: z.number().int().nonnegative(),
  })
  .strict();
export type AdminFeedbackViewedPayload = z.infer<typeof AdminFeedbackViewedPayload>;

/** Which per-admin reveal cap was breached (ADR-0025 ADMIN-3b must-fix #8). Enum-only → no PII. */
export const ADMIN_PII_REVEAL_CAP_WINDOWS = ["hour", "day"] as const;
export const AdminPiiRevealCapWindow = z.enum(ADMIN_PII_REVEAL_CAP_WINDOWS);
export type AdminPiiRevealCapWindow = z.infer<typeof AdminPiiRevealCapWindow>;

/**
 * A per-admin worker-PII reveal cap was EXCEEDED (ADR-0025 ADMIN-3b must-fix #8) — the
 * PII-free BREACH/ALERT recorded when an admin tries to reveal past their hour/day cap (an
 * over-cap request reveals NOTHING). Ops can alert on this without parsing any per-subject
 * data. AGGREGATE / PII-FREE BY CONSTRUCTION: the opaque `admin_id` whose velocity tripped
 * the cap + which `window` (hour|day) ONLY — NEVER a worker/subject id, the revealed value,
 * the reason note, or any phone. `.strict()` is the structural backstop against smuggling a
 * value onto the spine.
 */
export const AdminPiiRevealCapExceededPayload = z
  .object({
    admin_id: uuidSchema,
    window: AdminPiiRevealCapWindow,
  })
  .strict();
export type AdminPiiRevealCapExceededPayload = z.infer<typeof AdminPiiRevealCapExceededPayload>;

/**
 * WHICH admin console surface a name disclosure happened on (ADR-0025 Decision 4, REVERSED
 * 2026-08-18). A closed enum, and deliberately a SURFACE rather than an entity type: it names
 * the screen the operator was on, which is what an auditor reviewing "what was this account
 * doing" needs, and it stays a fixed vocabulary as the projections behind those screens change.
 *
 *   workers — `GET /admin/workers` + `/admin/workers/:id` → `workers.full_name`
 *   payers  — `GET /admin/payers`  + `/admin/payers/:id`  → `payers.org_name_enc` (the portal's
 *             Companies AND Agencies tabs; ONE table, one surface, one projection)
 *   admins  — `GET /admin/admins`                         → `admin_users.name_enc`
 *   payer_logins — `GET /admin/accounts`                   → `payers.email_enc`, else
 *             `payers.phone_enc` (the login ID on the User accounts screen, #2563). A separate
 *             surface because a login ID is a different field from the organisation's display
 *             name, and an auditor reading "which screen disclosed it" should not have to infer
 *             that from the entity type.
 *   candidates — `POST /admin/candidates/search`             → `workers.full_name`
 *             (the Candidates data-bank screen, #2559/B5). A separate surface because it
 *             carries its own name-view budget (ADR-0062 §3.7), and an auditor must see
 *             which budget a disclosure charged.
 */
// #2564 — `company_profiles` (ADDITIVE member): the company record's contact PII (GSTIN, address,
// company phone/email, contact person) on GET /admin/companies/:id. `result_count` counts the
// non-empty FIELDS disclosed for the one company, never their values.
// #2755 item 9 — `launch_test_factories` (ADDITIVE member): launch test A's factory names on
// GET /admin/launch-tests/cohort → `launch_test_cohort.factory_name_enc`. A separate surface because
// a launch-test factory is not (yet) a BadaBhai company: its name is the desk's record, not a
// `payers` row's. The factory's phone is never disclosed on any surface.
export const ADMIN_IDENTITY_SURFACES = [
  "workers",
  "payers",
  "admins",
  "payer_logins",
  "candidates",
  "company_profiles",
  "launch_test_factories",
] as const;
export const AdminIdentitySurface = z.enum(ADMIN_IDENTITY_SURFACES);
export type AdminIdentitySurface = z.infer<typeof AdminIdentitySurface>;

/**
 * An admin was shown NAMES on an entity screen (ADR-0025 Decision 4, REVERSED 2026-08-18 — the
 * console was unusable when every row was an opaque uuid).
 *
 * ── WHY THIS IS AUDITED AT RESPONSE GRANULARITY, NOT PER SUBJECT ─────────────────────────
 * The obvious design — one event per name — is wrong twice over. It is write amplification (a
 * 50-row page becomes 50 spine inserts on every scroll), and, far worse, it would turn the
 * append-only spine into a QUERYABLE INDEX of "which workers has anyone ever looked at". That
 * index does not exist today and creating it would be a NEW inference surface built out of the
 * very control meant to constrain one: an attacker (or a curious insider) with spine read
 * access would learn who the platform's operators find interesting, which is a fact about those
 * workers that no one ever decided to record. One event per RESPONSE keeps the audit answering
 * "what did this admin do, how much did they see" — which is the question the trail is for —
 * without answering "who has been looked at", which it was never meant to answer.
 *
 * ── THE SUBJECT IS THE ADMIN SESSION, UNIFORMLY ──────────────────────────────────────────
 * The `admin.feedback_viewed` precedent (see its header) applies verbatim and for the same
 * reason: a LIST read spans many subjects, so filing the DETAIL reads under `worker`/`payer`
 * would make the obvious spine query — "who has read worker W's name?" — look COMPLETE when it
 * is structurally incapable of being so (every list page containing W would be missing from the
 * answer). A uniformly honest subject beats a per-request one that is precise on half the calls
 * and silently partial on the other half. `subject_id` in the PAYLOAD carries the single entity
 * on a detail read and is null on a list read, so the distinction survives without pretending
 * the worker axis is queryable.
 *
 * ── PII-FREE BY CONSTRUCTION ─────────────────────────────────────────────────────────────
 * The opaque `admin_id`, a surface enum, an opaque `subject_id` (or null), and a count. NEVER a
 * name, an initial, a masked form, or a hash of one — the whole point of the event is that the
 * NAME stays in the HTTP response to the one authenticated admin and nowhere else. `.strict()`
 * is the structural backstop.
 *
 * `result_count` is how many names were ACTUALLY disclosed — rows whose stored name was
 * non-null, counted from the CIPHERTEXT before anything is decrypted. Not the page size: a page
 * of fifty workers who have never given us a name is zero disclosures, and counting it as fifty
 * would make the trail (and the egress cap it feeds) describe reading that never happened.
 */
export const AdminIdentityViewedPayload = z
  .object({
    admin_id: uuidSchema,
    surface: AdminIdentitySurface,
    /** The single entity on a DETAIL read. Null on a list read (which spans many). */
    subject_id: uuidSchema.nullable().default(null),
    result_count: z.number().int().nonnegative(),
  })
  .strict();
export type AdminIdentityViewedPayload = z.infer<typeof AdminIdentityViewedPayload>;

/**
 * A per-admin NAME-egress cap was EXCEEDED — the identity sibling of
 * {@link AdminPiiRevealCapExceededPayload}, and PII-free for the same reasons.
 *
 * It exists because a LIST of names is a bulk disclosure that the single-subject reveal cap
 * cannot see: one `?limit=100` page would hand over ten times the entire hourly reveal budget
 * in a single request, so without its own budget the reveal cap is bypassed simply by paging a
 * list. An over-cap read discloses NO names (the faceless projection is still served — the
 * identity cap must not take out the `read_entities` floor it sits beside).
 *
 * AGGREGATE / PII-FREE: the opaque `admin_id` whose velocity tripped the cap + which `window`.
 * Deliberately NOT the surface: a breach alert is about an ACCOUNT's velocity, and naming the
 * screen would let the alert stream be read as a coarse browsing history. `.strict()` backstops.
 * The window enum is shared with the reveal breach — one vocabulary for both egress caps.
 */
export const AdminIdentityCapExceededPayload = z
  .object({
    admin_id: uuidSchema,
    window: AdminPiiRevealCapWindow,
  })
  .strict();
export type AdminIdentityCapExceededPayload = z.infer<typeof AdminIdentityCapExceededPayload>;

/**
 * A name-or-phone LOOKUP matched on the Candidates data-bank screen (ADR-0062
 * §3.6/§3.9, #2559/B5) — `POST /admin/candidates/search` with a `q` term.
 *
 * EMITTED AFTER THE MATCH AND BEFORE ANY RESULT LEAVES THE SERVER, awaited and
 * fail-closed: a failed emit returns nothing (not even faceless rows). It never
 * carries the term, a hash of it, or matched ids — the trail answers "which
 * admin searched how much", never "who did they search for". The subject is the
 * admin session (like `admin.identity_viewed`): a lookup spans many subjects.
 * `.strict()` backstop.
 */
export const AdminIdentitySearchedPayload = z
  .object({
    admin_id: uuidSchema,
    search_kind: z.enum(["name", "phone"]),
    match_count: z.number().int().nonnegative(),
  })
  .strict();
export type AdminIdentitySearchedPayload = z.infer<typeof AdminIdentitySearchedPayload>;

/**
 * The Candidates per-admin SEARCH cap was exceeded (ADR-0062 §3.6, #2559/B5) —
 * `ADMIN_CANDIDATES_SEARCH_MAX_PER_HOUR/DAY`, fail-closed. PII-free: the opaque
 * `admin_id` + which `window`. No term, no result, no count — a breach alert is
 * about an account's velocity, not what it was looking for. `.strict()` backstop.
 */
export const AdminCandidatesSearchCapExceededPayload = z
  .object({
    admin_id: uuidSchema,
    window: AdminPiiRevealCapWindow,
  })
  .strict();
export type AdminCandidatesSearchCapExceededPayload = z.infer<
  typeof AdminCandidatesSearchCapExceededPayload
>;

/**
 * A daily Candidates name budget reached 50% for one admin (ADR-0062 §3.7,
 * #2559/B5) — the early warning before the cap starts refusing. PII-free:
 * the opaque `admin_id`, the `day` window, and the threshold percent that
 * fired. `.strict()` backstop.
 */
export const AdminCandidatesNameBudgetAlertPayload = z
  .object({
    admin_id: uuidSchema,
    window: z.enum(["day"]),
    threshold_percent: z.number().int().min(1).max(100),
  })
  .strict();
export type AdminCandidatesNameBudgetAlertPayload = z.infer<
  typeof AdminCandidatesNameBudgetAlertPayload
>;

/**
 * An admin OPENED one candidate's full-detail record (ADR-0062 §3.9, #2560) —
 * `GET /admin/candidates/:id`: every field employers and the résumé read, where each came from,
 * the résumé versions and the account state.
 *
 * WHY A READ IS AUDITED. It is the largest single-worker read on the admin surface — the whole
 * profile in one response, on `read_candidates`, which all four roles hold. Broad access is
 * exactly why looking must leave a trail naming who looked and at whom: the
 * `admin.worker_journey_viewed` argument, at a higher granularity.
 *
 * EMITTED AFTER THE 404 CHECK AND BEFORE ANY DATA IS READ OR A NAME IS DECRYPTED, awaited and
 * fail-closed: an unknown id leaves no row (no enumeration oracle) and a failed emit returns
 * nothing. The NAME on the same response is audited separately by `admin.identity_viewed`, whose
 * budget and capability it rides; this event records the view, not the disclosure.
 *
 * SUBJECT IS THE WORKER (the path parameter, structurally one worker), the journey precedent.
 *
 * PII-FREE BY CONSTRUCTION: the opaque admin id and the opaque worker id ONLY — never a field
 * value, a field key, a source, a name or a phone. WHICH fields were shown is the same for every
 * view and belongs in the response contract, not on the spine. `.strict()` is the backstop.
 */
export const AdminCandidateViewedPayload = z
  .object({
    admin_id: uuidSchema,
    worker_id: uuidSchema,
  })
  .strict();
export type AdminCandidateViewedPayload = z.infer<typeof AdminCandidateViewedPayload>;

/**
 * The CLOSED SET of failure codes an `ai_call_traces` row may carry (migration 0083).
 *
 * ── WHY A CLOSED SET, AND NOT "the provider's error_code, bounded to 64 chars" ────────────
 * `AICallMetadata.error_code` is produced OUTSIDE this codebase. Its stated invariant is
 * "either a closed-set transport reason code or a bare exception type name" — a claim about
 * today's `router.py`, not a property this repository can enforce, and provider SDKs routinely
 * echo the request back inside an exception message. On any other table that would be a bad log
 * line. On THIS one it would be a prompt fragment in an UNENCRYPTED column, sitting beside the
 * two the whole schema encrypts and CHECKs — the leak going around the lock rather than through
 * it. The column's 64-char CHECK bounds the damage; it does not prevent it.
 *
 * So the recorder maps whatever arrives against this ALLOW-LIST and returns one of ITS OWN
 * constants otherwise (`provider_error` / `unknown_error`). That is the difference between a
 * charset rule ("this looks code-shaped") and a membership rule ("this IS one of ours"), and it
 * is the only form that can be reasoned about: every value this column can hold is a literal in
 * this file.
 *
 * The six spend-cap reasons are SPREAD from {@link AI_SPEND_CAP_REASONS} rather than retyped, so
 * a code added there cannot become an unrecognised one here.
 */
export const AI_TRACE_ERROR_CODES = [
  // Deliberate refusals — the gateway declined to make a real call (TD27).
  ...AI_SPEND_CAP_REASONS,
  // Per-surface terminal codes the ai-service returns today.
  "stt_budget_blocked",
  "stt_call_failed",
  "stt_service_unreachable",
  "translate_call_failed",
  "extract_deadline_exceeded",
  // The two the MAPPER itself produces, and the reason this set can be closed at all.
  // `provider_error`: the call failed and reported something this list does not recognise —
  // the signal kept is "it failed on the far side", which is what a triage query needs; the
  // unrecognised string itself is DROPPED rather than stored.
  "provider_error",
  // `unknown_error`: the call failed and reported no code at all.
  "unknown_error",
] as const;
export const AiTraceErrorCode = z.enum(AI_TRACE_ERROR_CODES);
export type AiTraceErrorCode = z.infer<typeof AiTraceErrorCode>;

/**
 * An admin DECRYPTED one AI call trace — the prompt and the completion (migration 0083).
 *
 * ── THE MOST PRIVILEGED READ ON THE ADMIN SURFACE, AND THE AUDIT IS PART OF THE GATE ─────
 * `admin.identity_viewed` records that a NAME was shown. This records that a whole PROMPT and
 * COMPLETION were shown — text the ai-service pseudonymizes best-effort and R32 measured its
 * name gazetteer dead on. It is emitted and AWAITED **before** any plaintext is computed, and a
 * failed emit propagates: no audit row, no text. That ordering is `AdminPiiRevealService`'s
 * audit-before-decrypt, applied to a bigger disclosure.
 *
 * ── SUBJECT: THE ADMIN SESSION, LIKE ITS TWO SIBLINGS ────────────────────────────────────
 * Not the worker whose words were read, and the reasoning is `admin.feedback_viewed`'s verbatim:
 * a subject axis is worth having only if the spine query over it is COMPLETE. It would not be —
 * `GET /admin/ai-traces` lists across every worker, so filing the detail reads under `worker`
 * would make "who has read worker W's prompts?" look answerable while silently omitting every
 * list page that showed W's row. The worker is in the PAYLOAD instead, where it is honest about
 * being one read rather than an index.
 *
 * ── PII-FREE BY CONSTRUCTION, AND ONE FIELD HERE IS LOAD-BEARING ─────────────────────────
 * An opaque admin id, the opaque trace id, the opaque worker id, the task-type label, and TWO
 * LENGTHS. The lengths are the whole §2 discipline of this table restated on the spine: what
 * ships is `prompt_chars` / `response_chars`, a COUNT of characters, never the characters —
 * exactly as `feedback.submitted` carries `message_length` and never the message. `.strict()` is
 * the structural backstop against a `prompt` field arriving here later and looking ordinary.
 */
export const AdminAiTraceViewedPayload = z
  .object({
    admin_id: uuidSchema,
    /** The `ai_call_traces` row that was decrypted. Opaque; the detail read is single-subject. */
    trace_id: uuidSchema,
    /**
     * WHOSE call it was. Present because this read IS single-subject (unlike the feedback list),
     * so naming the worker costs nothing in completeness and is what makes "did anyone read this
     * worker's interview?" answerable at all during a DSAR or an incident.
     */
    worker_id: uuidSchema,
    /** `aiTaskType` as text — which surface's call was read. A label, never a value. */
    task_type: aiTaskType,
    /**
     * How much text was disclosed, as LENGTHS. Nullable because the columns are: a trace may
     * carry a prompt and no completion (a failed call), and 0 would be a different claim.
     */
    prompt_chars: z.number().int().nonnegative().nullable().default(null),
    response_chars: z.number().int().nonnegative().nullable().default(null),
  })
  .strict();
export type AdminAiTraceViewedPayload = z.infer<typeof AdminAiTraceViewedPayload>;

/**
 * The CLOSED set of platform operational/provider kill-switches an admin may request a
 * safe-direction PAUSE for (ADR-0025 ADMIN-3c, OQ-6). A switch KEY enum — never free text,
 * never a secret/value. Each names an EXISTING env/config-governed switch (the pause is
 * actioned out-of-band via env/deploy; this event records only the audited INTENT — §2 #5).
 */
export const ADMIN_KILL_SWITCH_KEYS = [
  "ai_real_calls", // AI_ENABLE_REAL_CALLS / ai-service real LLM calls
  "real_payments", // PAYMENTS_ENABLE_REAL (mock in alpha)
  "real_messaging", // MESSAGING_ENABLE_REAL — WhatsApp (mock in alpha)
  "worker_otp_sms", // OTP_GLOBAL_MAX_SENDS_PER_DAY → 0 = paused (worker SMS)
  "payer_otp_email", // PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY → 0 = paused (payer email)
  "resume_render", // RESUME_RENDER_ENABLED (WeasyPrint resume + interview-kit)
  "admin_pii_reveal", // ADMIN_PII_REVEAL_ENABLED (ADMIN-3b)
] as const;
export const AdminKillSwitchKey = z.enum(ADMIN_KILL_SWITCH_KEYS);
export type AdminKillSwitchKey = z.infer<typeof AdminKillSwitchKey>;

/**
 * Why an admin requested a safe-direction kill-switch PAUSE (ADR-0025 ADMIN-3c). A CLOSED
 * reason CODE — never free text — so the audited intent carries no PII / no value.
 */
export const ADMIN_KILL_SWITCH_PAUSE_REASONS = [
  "incident_response",
  "cost_spike",
  "abuse_mitigation",
  "maintenance",
] as const;
export const AdminKillSwitchPauseReason = z.enum(ADMIN_KILL_SWITCH_PAUSE_REASONS);
export type AdminKillSwitchPauseReason = z.infer<typeof AdminKillSwitchPauseReason>;

/**
 * A safe-direction kill-switch PAUSE was REQUESTED (ADR-0025 ADMIN-3c, OQ-6) — the audited
 * INTENT to pause a provider/operation. It NEVER enables anything (enabling a real provider
 * stays env/deploy-gated, §2 #5 — there is no enable event/route). PII-FREE & VALUE-FREE by
 * construction: the opaque `admin_id` + a switch KEY enum + a reason CODE ONLY — no secret,
 * no provider key, no toggle value. `.strict()` is the structural backstop against smuggling
 * a value onto the spine. Subject = the `kill_switch` subject (subject_id null).
 */
export const AdminKillSwitchPauseRequestedPayload = z
  .object({
    admin_id: uuidSchema,
    switch_key: AdminKillSwitchKey,
    reason_code: AdminKillSwitchPauseReason,
  })
  .strict();
export type AdminKillSwitchPauseRequestedPayload = z.infer<
  typeof AdminKillSwitchPauseRequestedPayload
>;

/**
 * A skill phrase missed the canonicalization confidence floor and was recorded to the
 * `unresolved_phrase` growth queue (ADR-0030 / FORK-B-1 seam A). PII-FREE BY CONSTRUCTION:
 * the phrase itself (already pseudonymized, SG-1) is NOT carried — only its sha256 hex
 * `phrase_hash` (correlate-able, never reversible), the skill domain, the language tag,
 * and the row's occurrence `count` after the upsert. `.strict()` blocks smuggling the text.
 */
export const SkillPhraseUnresolvedPayload = z
  .object({
    phrase_hash: z.string().regex(/^[0-9a-f]{64}$/),
    domain_id: z.string().min(1),
    lang: z.string().min(2).max(8),
    count: z.number().int().positive(),
  })
  .strict();
export type SkillPhraseUnresolvedPayload = z.infer<typeof SkillPhraseUnresolvedPayload>;

/**
 * `skill.phrase_unresolved` VERSION 2 (S3-C / D-6) — the canonical-scope counterpart.
 *
 * WHY A SECOND PAYLOAD RATHER THAN A FIELD ON v1, which is the obvious cheaper move and is
 * what the original D-6 note proposed ("an ADDITIVE optional field — additive is not a
 * mutation"). That reasoning does not survive contact with v1's actual shape: `domain_id`
 * is `z.string().min(1)`, REQUIRED. A canonical-scoped miss has no legacy slug to put
 * there, so making the path work through v1 needs `domain_id` RELAXED to nullable — and
 * relaxing a required field is exactly the mutation CLAUDE.md §3 forbids, because every
 * shipped consumer that reads `payload.domain_id` without a null check breaks on the first
 * such event. Adding an optional field alongside a still-required `domain_id` would not
 * unblock anything.
 *
 * The repo has already answered this twice, the same way both times:
 *   - `feed.shown_v2` — "a SECOND registry entry, not a mutation of `feed.shown`", because
 *     `validateEvent` allows exactly one version per NAME and a bump in place invalidates
 *     every shipped emitter the moment it deploys;
 *   - `OccupationPhraseUnresolvedPayload` — a separate payload precisely because "the skill
 *     payload's `min(1)` on that field" did not fit.
 * v1 stays below, byte-for-byte, and keeps emitting for legacy-scoped misses (invariant #8:
 * the registry is history, not current state).
 *
 * EXACTLY ONE SCOPE IS CARRIED, mirroring the table's `unresolved_phrase_one_domain_chk`.
 * The refine makes the illegal both-set / neither-set event unconstructible rather than
 * merely discouraged — an event that cannot say which vocabulary failed is not worth
 * emitting, and the growth loop would have to guess.
 *
 * PII-FREE BY CONSTRUCTION, unchanged from v1: sha256 hex of the already-pseudonymized
 * phrase, never the text. `.strict()` blocks smuggling it back in.
 */
export const SkillPhraseUnresolvedV2Payload = z
  .object({
    phrase_hash: z.string().regex(/^[0-9a-f]{64}$/),
    /** Legacy skill-domain slug (Path B). Null when the miss was canonical-scoped. */
    domain_id: z.string().min(1).max(64).nullable().default(null),
    /** Canonical `jd_*` domain (Path A). Null when the miss was legacy-scoped. */
    job_domain_id: z.string().min(1).max(64).nullable().default(null),
    lang: z.string().min(2).max(8),
    count: z.number().int().positive(),
  })
  .strict()
  .refine((v) => (v.domain_id === null) !== (v.job_domain_id === null), {
    message: "exactly one of domain_id (legacy slug) or job_domain_id (canonical jd_*)",
  });
export type SkillPhraseUnresolvedV2Payload = z.infer<typeof SkillPhraseUnresolvedV2Payload>;

// ---------------------------------------------------------------------------
// referral.* — the WORKER-referral activation bonus (blocker B4 / §X.6).
//
// The single most valuable referral fraud control in the plan: the ₹20 is accrued ONLY
// when a referred worker completes a profile AND is unlocked by a paying party. Both legs
// are things a fraudster cannot manufacture for free, which kills the referral-farm
// economics before they start — so the ACCRUAL is the event worth recording, and there is
// deliberately no event on click / install / upload (those prove nothing).
//
// MOCK LEDGER, NO DISBURSEMENT: nothing pays out in this release (mirrors `agency_payout.*`
// and the ADR-0022 posture — real outbound money is the §7 launch gate). There is
// deliberately NO `referral.bonus_paid` event: an event name is a promise, and adding one
// before a ratified payout rail would imply a capability that does not exist.
//
// PII-FREE: opaque accrual/worker ids + a whole-rupee integer ONLY. The fraud checks read
// `workers.phone_hash`, and that hash NEVER appears here (or in any log) — a hash tied to
// two worker ids in one payload would be a re-identification join. The disqualify REASON is
// likewise not carried: nothing is emitted at all when a bonus is refused.
// ---------------------------------------------------------------------------

/**
 * A referred worker QUALIFIED and the ₹20 activation bonus was accrued to their inviter.
 * Emitted EXACTLY ONCE per referred worker, ever — enforced by the UNIQUE constraint on
 * `referral_bonus_accruals.invited_worker_id` (the row is the idempotency key; no row
 * written ⇒ no event), not by a best-effort check.
 *
 * `amount_inr` is WHOLE RUPEES (integer — never paise, matching `agency_payout.*`).
 * `.strict()` rejects any extra key, so a phone_hash / reason string / name can never ride
 * along.
 */
export const ReferralBonusAccruedPayload = z
  .object({
    /** The opaque `referral_bonus_accruals.id` (also the event subject). */
    accrual_id: uuidSchema,
    /** The worker who is OWED the bonus (opaque). */
    inviter_worker_id: uuidSchema,
    /** The referred worker who QUALIFIED (opaque). */
    invited_worker_id: uuidSchema,
    amount_inr: z.number().int().positive(),
  })
  .strict();
export type ReferralBonusAccruedPayload = z.infer<typeof ReferralBonusAccruedPayload>;

// ---------------------------------------------------------------------------
// B4 ATTRIBUTION — the `referral_links` resolver primitive.
//
// THE `code` NEVER APPEARS IN ANY OF THESE PAYLOADS. It is a BEARER TOKEN: anyone
// holding it can claim the referral, and the events table is read by the ops console.
// Every payload carries the opaque `referral_link_id` row id instead — exactly the rule
// `invite.clicked` and `InviteInstallPayload` already follow. `.strict()` on all three is
// the structural backstop that stops a code/phone/IP being smuggled alongside.
//
// PII-FREE otherwise by construction: opaque uuids, closed enums, integer hours. The
// click's `click_hash` (a keyed HMAC over ip+UA) is deliberately ALSO absent — it is a
// storage-side de-duplication key, not something the audit spine needs.
// ---------------------------------------------------------------------------

/**
 * The link's owner axis — which commission channel (if any) a click belongs to. The closed set is
 * `REFERRAL_LINK_KINDS` in @badabhai/types (the `referral_links_kind_chk` vocabulary).
 *
 * WIDENED AT v1 by #1800 with `resume_qr` — the worker's own résumé QR, never commissioned. An
 * additive enum widening is the accepted v1 precedent (JobStatusEnum, BoostTierEnum): every payload
 * that validated before still validates.
 */
export const ReferralLinkKindEnum = z.enum(REFERRAL_LINK_KINDS);

// `ReferralLinkMediumEnum` (organic | paid) is declared ABOVE, next to
// `AgencyInviteCreatedPayload` — the agency funnel needs it earlier in the file and both
// families must share one declaration. It is used unchanged by the three payloads below.

/** Coarse device class of a click. Diagnostics only — deliberately not a fingerprint. */
export const ReferralClickPlatformEnum = z.enum(["android", "desktop", "other"]);

/** A shareable referral link was minted (agent code, worker share, campaign URL, or QR). */
export const ReferralLinkCreatedPayload = z
  .object({
    /** The opaque `referral_links.id` (also the event subject). NEVER the code. */
    referral_link_id: uuidSchema,
    kind: ReferralLinkKindEnum,
    medium: ReferralLinkMediumEnum,
    /** Stable non-PII campaign tag, when this is a campaign link. */
    campaign_id: z.string().min(1).max(64).optional(),
  })
  .strict();
export type ReferralLinkCreatedPayload = z.infer<typeof ReferralLinkCreatedPayload>;

/**
 * A referral link was RESOLVED by `GET /r/:code` — one row in the click log.
 *
 * Emitted for a link that resolved to a `referral_links` row only; a legacy
 * `invites`/`agency_invites` code keeps emitting its own `invite.clicked` /
 * `agency_invite.clicked` (no double-count on the spine).
 */
export const ReferralLinkClickedPayload = z
  .object({
    referral_link_id: uuidSchema,
    medium: ReferralLinkMediumEnum,
    platform: ReferralClickPlatformEnum,
  })
  .strict();
export type ReferralLinkClickedPayload = z.infer<typeof ReferralLinkClickedPayload>;

/**
 * A click WON a worker's first-touch claim — the moment attribution actually closes.
 *
 * Answers the question the funnel could not answer before: not just "was this worker
 * attributed" (`invite.accepted` already says that) but "which click earned it, how old
 * was that click, and which window admitted it". `age_hours` + `window_hours` together
 * make a mis-tuned window visible in the data instead of silently dropping referrals.
 *
 * Emitted at most ONCE per worker, ever — enforced by the partial unique index on
 * `referral_clicks.claimed_by_worker_id`, not by this emitter.
 */
export const ReferralInstallClaimedPayload = z
  .object({
    referral_link_id: uuidSchema.nullable(),
    /** The worker who claimed (opaque). */
    worker_id: uuidSchema,
    medium: ReferralLinkMediumEnum,
    /** Which leg of the post-Dynamic-Links chain delivered the code. */
    source: InviteInstallSource,
    /** How old the winning click was at claim time (whole hours, floored). */
    age_hours: z.number().int().nonnegative(),
    /** The window that admitted it — the config value in force at claim time. */
    window_hours: z.number().int().positive(),
  })
  .strict();
export type ReferralInstallClaimedPayload = z.infer<typeof ReferralInstallClaimedPayload>;

/**
 * `profile.qr_scanned` (#1800, owner ruling 2026-09-28 "Count + attribute worker signups") — the
 * QR printed on a worker's OWN résumé was scanned and resolved through `GET /r/:code`.
 *
 * Emitted by the resolver INSTEAD OF `referral.link_clicked` for a `resume_qr` link, so one tap is
 * one event on the spine. Behind the same bot filter, per-IP cap and 10-minute hashed-visitor
 * dedupe as every other click, and never for a DEAD link (owner erased).
 *
 * `worker_id` IS THE RÉSUMÉ'S OWNER — the worker whose sheet was scanned — never the scanner, who
 * is anonymous. The payload carries the opaque link row id and never the `code` (a bearer token),
 * the IP, the User-Agent, the URL, or anything about the scanner. `.strict()` is the backstop.
 */
export const ProfileQrScannedPayload = z
  .object({
    /** The résumé owner (opaque). Never the scanner. */
    worker_id: uuidSchema,
    /** The opaque `referral_links.id` of the owner's `resume_qr` link. NEVER the code. */
    referral_link_id: uuidSchema,
    /** Coarse device class of the scan — the same enum `referral.link_clicked` carries. */
    platform: ReferralClickPlatformEnum,
  })
  .strict();
export type ProfileQrScannedPayload = z.infer<typeof ProfileQrScannedPayload>;

// ---------------------------------------------------------------------------
// Matching V1 (ADR-0036, spec docs/specs/matching-algorithm-v1.md).
//
// PII-FREE BY CONSTRUCTION, and narrower than that: these payloads carry opaque
// worker/posting/payer uuids, CLOSED-VOCABULARY `mskill_*` ids, integer counts and
// small enums. There is no employer name, no worker identity beyond the uuid, no pay
// figure, and no free text anywhere. Every one is `.strict()`, so a future field
// cannot be smuggled in without a review.
//
// INVARIANT #4: nothing here is a model output. `match_tier` is set membership, the
// counts are SQL aggregates, and the ordering these events describe is the fixed
// lexicographic rank key in `@badabhai/match-engine`. No LLM produces or reads them.
// ---------------------------------------------------------------------------

/** A closed-set Matching V1 skill id (`mskill_*`). Never free text. */
const matchSkillIdSchema = z.string().regex(/^mskill_[a-z0-9_]+$/);

/**
 * MOMENT ①/② — a worker's matchable supply was re-derived from his latest profile and
 * his rows in `job_reach` were reconciled against every live posting.
 *
 * COUNTS ONLY, NEVER THE SKILL LIST. The vocabulary is public, but a per-worker skill
 * array on the audit spine is a supply profile with no reader — and `worker_skill` is
 * already the queryable source of truth for it (put the FACT on the spine, not the
 * data). `skill_count: 0` is a legitimate and useful record: it is exactly the E17
 * "one-tag worker" / `avg_skill_tags_per_worker` signal.
 */
export const WorkerMatchSkillsRebuiltPayload = z
  .object({
    worker_id: uuidSchema,
    /** How many `derived_coarse` rows the rebuild produced (0 is legitimate). */
    skill_count: z.number().int().nonnegative(),
    /** How many industries he now has tenure in. */
    industry_count: z.number().int().nonnegative(),
    /** How many open/paused postings can reach him after reconciliation. */
    reached_postings: z.number().int().nonnegative(),
  })
  .strict();
export type WorkerMatchSkillsRebuiltPayload = z.infer<typeof WorkerMatchSkillsRebuiltPayload>;

/**
 * MOMENT ③ — a posting's reach set was materialized into `job_reach` (on publish, on
 * unpause, on an edit, or on an ops widen). The audit record of "who could this posting
 * reach, and how wide was the net when we decided that".
 *
 * `reach_skill_count >= match_skill_count` always (reach ⊇ posted, spec Part 2). The two
 * tier counts let an analyst reconstruct the E12/E18 picture later without re-running the
 * materializer against a `job_reach` table that has since moved.
 */
export const JobPostingReachMaterializedPayload = z
  .object({
    job_posting_id: uuidSchema,
    /** Skills the company actually typed (TIER 1 is membership of these). */
    match_skill_count: z.number().int().nonnegative(),
    /** Posted ∪ curated related ⊖ the company's honoured unticks. */
    reach_skill_count: z.number().int().nonnegative(),
    /** Related skills the company unticked and we honoured (Policy 10 audit trail). */
    unticked_count: z.number().int().nonnegative(),
    /** Workers reached, total and by tier. `reach_total = reach_tier1 + reach_tier2`. */
    reach_total: z.number().int().nonnegative(),
    reach_tier1: z.number().int().nonnegative(),
    reach_tier2: z.number().int().nonnegative(),
    /** Which write produced this set. */
    trigger: z.enum(["publish", "unpause", "ops_widen", "edit"]),
  })
  .strict();
export type JobPostingReachMaterializedPayload = z.infer<typeof JobPostingReachMaterializedPayload>;

/**
 * E12/E13 OPS ALERT — a posting went live into a void, or into a void of the trade it
 * actually asked for.
 *
 *   `zero_reach`     total reach is 0. "Never take money for a posting into a void"
 *                    (E13). The form warns before payment; this is the server-side
 *                    re-check at publish, so a client that skipped the preview cannot
 *                    make the alert disappear.
 *   `no_tier1_reach` nobody holds a POSTED skill; every reachable worker got there via a
 *                    related one (E12 — reach falls to the related skills). The posting
 *                    works, but ops should know the exact trade is unsupplied.
 *
 * IDS AND COUNTS ONLY — no org label, no role title, no worker. Deliberately NOT a PACE
 * event: PACE auto-WIDENS, which V1 forbids (a company's approved reach set is frozen;
 * only an audited ops action may widen it — Policy 27).
 */
export const JobPostingReachAlertPayload = z
  .object({
    job_posting_id: uuidSchema,
    reason: z.enum(["zero_reach", "no_tier1_reach"]),
    reach_total: z.number().int().nonnegative(),
    reach_tier1: z.number().int().nonnegative(),
    /** How many skills were in the net when it came up short. */
    reach_skill_count: z.number().int().nonnegative(),
  })
  .strict();
export type JobPostingReachAlertPayload = z.infer<typeof JobPostingReachAlertPayload>;

/**
 * #2635 — matching runs only for the posting trades. The server SCOPED a posting-trade job's
 * requested match skills to that trade: it kept the trade's own skill plus every requested id
 * the trade owns, and DROPPED the rest (a Welder job asking for CNC grinding, a Grinding job
 * asking for delivery riders). Emitted ONLY when something was dropped, on the write that
 * dropped it — so the audit trail records every time the server overrode a company's ask.
 *
 * IDS ONLY — closed-vocabulary `mskill_*` ids and the role slug; no org label, no title.
 */
export const JobPostingMatchSkillsScopedPayload = z
  .object({
    job_posting_id: uuidSchema,
    /** The posting's trade — always a posting trade (a posting on none is never scoped). */
    role_kind: z.enum(TRADE_FORM_KINDS_ALL),
    /** Which write did the scoping. */
    trigger: z.enum(["create", "publish", "edit", "unpause"]),
    /** The match set that was stored. Always includes the trade's own skill. */
    kept_skill_ids: z.array(matchSkillIdSchema).min(1),
    /** The requested ids the trade does not own. Never empty — no drop, no event. */
    dropped_skill_ids: z.array(matchSkillIdSchema).min(1),
  })
  .strict();
export type JobPostingMatchSkillsScopedPayload = z.infer<typeof JobPostingMatchSkillsScopedPayload>;

/** #2746 — who sees a posting (`job_postings.audience`, migration 0162). */
const JOB_POSTING_AUDIENCE_VALUES = ["badabhai_workers", "rvm_students", "both"] as const;

/**
 * #2746 — a company set or changed WHO SEES a posting: its audience and its RVM branch / course
 * targeting. Emitted in the posting write's transaction, once per write that sets a non-default
 * audience on create or changes the audience or targeting on edit. A plain content edit is
 * `job_posting.updated`; this event never carries content.
 *
 * `review_state` is the RVM review after the write (`job_posting_institute_reviews`): `pending` for
 * a new or changed RVM audience, `null` when the audience has no RVM part (the row, if any, is kept
 * for Campus's feed but reviews nothing).
 *
 * IDS AND ENUMS ONLY: RVM location ids (integers) and Scheduler course ids (reference ids Campus
 * set as targeting options), no labels, no free text, no company or student data.
 */
export const JobPostingAudienceSetPayload = z
  .object({
    job_posting_id: uuidSchema,
    audience: z.enum(JOB_POSTING_AUDIENCE_VALUES),
    /** `null` on create (the posting had no audience before this write). */
    previous_audience: z.enum(JOB_POSTING_AUDIENCE_VALUES).nullable(),
    /** The targeting after the write; `[]` = every branch / every course. */
    branch_ids: z.array(z.number().int().positive()).max(50),
    course_ids: z.array(z.string().min(1).max(64)).max(100),
    review_state: z.enum(["pending", "approved", "rejected"]).nullable(),
  })
  .strict();
export type JobPostingAudienceSetPayload = z.infer<typeof JobPostingAudienceSetPayload>;

/**
 * #2751 items 1 to 3 (brief 4B.7) — a company published a job with one of the two posting buttons:
 * `free` ("Post free") or `free_plus_pack` ("Post free + Starter"), on `web` or the `app`. Emitted
 * ONCE PER POSTING, in the transaction that wrote its `job_posting_choices` row (keyed on the
 * posting), so the numbers screen can count the share per button. The job is live either way;
 * whether a paid tap then bought a pack is on `payment_orders.origin_job_posting_id`.
 *
 * IDS AND ENUMS ONLY: no label, no price, no company data.
 */
export const JobPostingPostingChoiceRecordedPayload = z
  .object({
    job_posting_id: uuidSchema,
    choice: z.enum(POSTING_CHOICES),
    surface: z.enum(POSTING_SURFACES),
  })
  .strict();
export type JobPostingPostingChoiceRecordedPayload = z.infer<
  typeof JobPostingPostingChoiceRecordedPayload
>;

/** #2746 PR 5 — the RVM review's institute (`job_posting_institute_reviews.institute_code`). */
const RVM_REVIEW_INSTITUTE_VALUES = ["rvm"] as const;

/**
 * A Campus staff reference as `jpir_reviewer_ref_chk` stores it: the 8-4-4-4-12 hex LAYOUT, any
 * version. Not `uuidSchema`, which checks RFC version bits and would refuse a staff id Campus
 * mints in another layout-valid form, failing the decision AFTER the row was written.
 */
const StaffRefLayout = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/**
 * #2746 PR 5 — the placement team (BadaBhai Campus, `PUT job-postings/:id/review`) DECIDED the RVM
 * part of a posting: approved or rejected, for the content whose hash it stores. Emitted in the
 * decision's transaction, once per decision that changed the review row; a replay of the same
 * decision (same `decided_at`) changes nothing and emits nothing, and an older or conflicting one
 * is refused (`DECISION_SUPERSEDED`) and emits nothing.
 *
 * THE HISTORY OF A REVIEW. A company edit returns the row to `pending` and clears every decision
 * column (`jpir_decision_chk`), so these events are where earlier decisions live.
 *
 *   - `previous_state`: the review as a reader saw it just before (the live-hash rule: a decision on
 *     older content reads `pending`). A posting with no review row gets a `pending` one in the
 *     decision's transaction, so a first decision reports `pending`.
 *   - `decided_at`: when the reviewer decided, by Campus's clock (stored as `reviewed_at`); the
 *     envelope's `occurred_at` is when BadaBhai recorded it.
 *   - `branch_ids` / `course_ids`: the NARROWING the decision stored, which replaces the posting's
 *     own targeting for RVM students; `null` = not narrowed. Never empty (`jpir_narrowing_chk`).
 *   - `content_hash`: `postingReviewContentHash` of the content decided on, so a reader can tell
 *     which version of the posting a decision was for.
 *   - `has_reason`: whether the decision carries the placement team's note. The NOTE ITSELF never
 *     rides the spine: it is free text written for the company and lives on the review row only.
 *
 * IDS AND ENUMS ONLY: RVM location ids, Scheduler course ids, a staff reference (an opaque Campus
 * uuid, never resolved here), a digest. No label, no company or student data, no free text.
 */
export const JobPostingRvmReviewedPayload = z
  .object({
    job_posting_id: uuidSchema,
    institute_code: z.enum(RVM_REVIEW_INSTITUTE_VALUES),
    state: z.enum(["approved", "rejected"]),
    previous_state: z.enum(["pending", "approved", "rejected"]),
    reviewer_ref: StaffRefLayout,
    decided_at: isoDateTimeSchema,
    branch_ids: z.array(z.number().int().positive()).min(1).max(50).nullable(),
    course_ids: z.array(z.string().min(1).max(64)).min(1).max(100).nullable(),
    has_reason: z.boolean(),
    content_hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type JobPostingRvmReviewedPayload = z.infer<typeof JobPostingRvmReviewedPayload>;

/** One kind's counts in a targeting-options replacement. */
const TargetingOptionCounts = z
  .object({
    /** Options in the list Campus sent: every active option of the kind afterwards. */
    listed: z.number().int().min(0),
    /** New refs. */
    added: z.number().int().min(0),
    /** Known refs whose label or order changed, or that came back after being inactive. */
    updated: z.number().int().min(0),
    /** Refs that left the list: now inactive, never deleted (postings keep them). */
    deactivated: z.number().int().min(0),
  })
  .strict();

/**
 * #2746 PR 5 — BadaBhai Campus REPLACED the list of RVM branches and courses a company may target
 * (`PUT targeting-options`, `rvm_targeting_options`). Emitted in the write's transaction, only when
 * something changed. COUNTS ONLY: no ref and no label (labels are reference data, but the spine
 * needs only how much moved; the rows say what). `as_of` is when Campus read the list, by its
 * clock: the list applied is the newest by it.
 */
export const JobPostingRvmTargetingOptionsSetPayload = z
  .object({
    institute_code: z.enum(RVM_REVIEW_INSTITUTE_VALUES),
    as_of: isoDateTimeSchema,
    branches: TargetingOptionCounts,
    courses: TargetingOptionCounts,
  })
  .strict();
export type JobPostingRvmTargetingOptionsSetPayload = z.infer<
  typeof JobPostingRvmTargetingOptionsSetPayload
>;

/**
 * POLICY 27 — "Ops may widen a reach set, never narrow one. Expiring, audited, evented."
 * This is the EVENTED half; the audited half is the ops actor on the envelope.
 *
 * The payload names the skills ADDED (closed-vocabulary ids, so a reviewer can read the
 * decision) plus the before/after reach counts, which is what makes "did widening this
 * actually help?" answerable later. Narrowing is structurally impossible on this path —
 * the service appends and re-materializes; it never removes an id.
 */
export const JobPostingReachWidenedPayload = z
  .object({
    job_posting_id: uuidSchema,
    /** The `mskill_*` ids appended to `reach_skill_ids`. Never a posted skill. */
    added_skill_ids: z.array(matchSkillIdSchema).min(1),
    reach_before: z.number().int().nonnegative(),
    reach_after: z.number().int().nonnegative(),
  })
  .strict();
export type JobPostingReachWidenedPayload = z.infer<typeof JobPostingReachWidenedPayload>;

/**
 * POLICY 27 — the EXPIRING leg, closing TD127. When an ops reach-widen reaches
 * `match_config.widen_expiry_hours`, the expiry sweep retracts exactly the widened ids
 * that are not otherwise protected (never a POSTED skill, never a skill still held by a
 * live widen row) and re-materializes the posting from its base set.
 *
 * The payload is the narrowing MIRROR of `reach_widened`: which `mskill_*` ids left the
 * reach set and the before/after counts, so "the widen expired and here is what it did"
 * is auditable without re-running anything. Emitted by the sweep with actor_type
 * "system" — no human decided this retraction, time did. IDS AND COUNTS ONLY.
 */
export const JobPostingReachWidenExpiredPayload = z
  .object({
    job_posting_id: uuidSchema,
    /** The `mskill_*` ids REMOVED from `reach_skill_ids`. Never includes a posted skill. */
    expired_skill_ids: z.array(matchSkillIdSchema).min(1),
    reach_before: z.number().int().nonnegative(),
    reach_after: z.number().int().nonnegative(),
  })
  .strict();
export type JobPostingReachWidenExpiredPayload = z.infer<typeof JobPostingReachWidenExpiredPayload>;

/**
 * A boost purchase was REFUSED because the posting's matched supply is below
 * `match_config.boost_supply_floor` (ADR-0036 §7). Selling a ₹999 boost into a trade
 * with four workers costs the ₹999 AND the renewal behind it, so the refusal is a
 * product fact worth recording, not just a 4xx.
 *
 * PII-free & faceless: opaque payer/posting ids, the tier CODE, two integers.
 */
export const JobPostingBoostRefusedPayload = z
  .object({
    job_posting_id: uuidSchema,
    payer_id: uuidSchema,
    tier: z.string().min(1),
    reason: z.literal("supply_below_floor"),
    reach_total: z.number().int().nonnegative(),
    supply_floor: z.number().int().nonnegative(),
  })
  .strict();
export type JobPostingBoostRefusedPayload = z.infer<typeof JobPostingBoostRefusedPayload>;

/**
 * A payer's unlock-credit balance hit EXACTLY ZERO on a debit.
 *
 * This is the signal the whole conversion engine fires on, so it is exact rather than
 * approximate: it is emitted from the debit path using the balance the debit RETURNED
 * (never a re-read, which would race a concurrent debit), and only on the `>0 → 0`
 * transition. The emit carries an idempotency key derived from the debiting unlock, so
 * an at-least-once retry of the same debit records it once.
 *
 * FACELESS: the opaque `payer_id` only. No email, no org name, no worker.
 */
export const PayerCreditsExhaustedPayload = z
  .object({
    payer_id: uuidSchema,
    /** The debit that took the balance to zero (opaque `unlocks.id`), when known. */
    unlock_id: uuidSchema.nullable().default(null),
    /** The free-tier grant this payer started with — the quota that just ran out. */
    free_tier_credits: z.number().int().nonnegative(),
  })
  .strict();
export type PayerCreditsExhaustedPayload = z.infer<typeof PayerCreditsExhaustedPayload>;

/**
 * #2749 — a credit lot passed its `expires_at` and its unspent credits left the wallet.
 *
 * ONE EVENT PER LOT, EVER: written in the SAME transaction as the lot's one `expired` ledger line
 * (idempotency key `payer.credits_expired:<lot id>`, the same identity as the ledger line's
 * `credit_lot_expired:<lot id>`), so the two commit or roll back together, by whichever closed it
 * first — a contact open that spent a credit and found the lot past its date (`trigger: spend`)
 * or the `credit-lot-expiry` sweep (`trigger: sweep`).
 *
 * FACELESS: the wallet key (`payer_id`, the tenant key — the same key `payer.credits_exhausted`
 * carries), the opaque lot id, integers, two closed codes and a date. No pack price, no payment
 * reference, no name.
 */
export const PayerCreditsExpiredPayload = z
  .object({
    /** The wallet the credits left (the tenant key, ADR-0053). */
    payer_id: uuidSchema,
    /** The expired lot (opaque `credit_lots.id`). */
    lot_id: uuidSchema,
    /** The lot's credits that were still unspent and are now gone (the ledger line's −delta). */
    credits: z.number().int().positive(),
    /** Where the lot came from (`CREDIT_LOT_SOURCES`). */
    source: z.enum(CREDIT_LOT_SOURCES),
    /** The lot's expiry date (ISO 8601). */
    expires_at: isoDateTimeSchema,
    /** What closed it (`CREDIT_LOT_EXPIRY_TRIGGERS`). */
    trigger: z.enum(CREDIT_LOT_EXPIRY_TRIGGERS),
  })
  .strict();
export type PayerCreditsExpiredPayload = z.infer<typeof PayerCreditsExpiredPayload>;

/**
 * #2774 — the nightly credit balance audit found wallets that break the wallet invariant
 * (`credit-wallet.ts`): `payer_credits.balance` = Σ `credit_ledger.delta` = Σ
 * `credit_lots.credits_remaining`, and no wallet key holding ledger lines or lots without a
 * balance row.
 *
 * ONE EVENT PER FAILING RUN, never one per wallet: it is an alert ("the books do not add up
 * tonight"), counted on the admin dashboard's breach counter. A clean run emits nothing.
 *
 * COUNTS ONLY: how many wallets were read and how many fall in each class, plus the net gaps in
 * credits. The wallet ids go to the server log for whoever repairs them, never onto the spine.
 * Actor `system`; subject the aggregate `payer` with a null id (no single wallet breached). v1.
 */
export const PayerCreditBalanceAuditFailedPayload = z
  .object({
    /** Wallet keys the run read (balance rows, plus keys found only on the ledger or lots). */
    wallets_checked: z.number().int().nonnegative(),
    /** Wallets whose balance differs from the sum of their ledger lines. */
    ledger_mismatches: z.number().int().nonnegative(),
    /** Wallets whose balance differs from the sum of their lots' remaining credits. */
    lot_mismatches: z.number().int().nonnegative(),
    /** Wallet keys holding ledger lines or lots but no `payer_credits` row. */
    orphan_wallets: z.number().int().nonnegative(),
    /** Σ (balance − ledger sum) over the ledger mismatches, in credits (signed). */
    ledger_gap_credits: z.number().int(),
    /** Σ (balance − lots sum) over the lot mismatches, in credits (signed). */
    lot_gap_credits: z.number().int(),
  })
  .strict()
  .refine((p) => p.ledger_mismatches + p.lot_mismatches + p.orphan_wallets > 0, {
    message: "an audit failure names at least one mismatch",
  });
export type PayerCreditBalanceAuditFailedPayload = z.infer<
  typeof PayerCreditBalanceAuditFailedPayload
>;

/**
 * #2773 — the nightly Razorpay reconciliation found captured payments and paid orders that
 * disagree, over the window it read (the last 48 hours).
 *
 * ONE EVENT PER FAILING DAY, never one per payment: it is an alert ("Razorpay and our books
 * disagree tonight"), counted on the admin dashboard's breach counter. A clean run emits nothing.
 *
 * COUNTS ONLY: how many payments and orders were compared and how many fall in each class. The
 * order and payment ids go to the server log for whoever repairs them, never onto the spine.
 * Actor `system`; subject the aggregate `payer` with a null id (no single company). v1.
 */
export const PaymentReconciliationFailedPayload = z
  .object({
    /** How far back the run read, in hours. */
    window_hours: z.number().int().positive(),
    /** Payments Razorpay captured in the window. */
    payments_checked: z.number().int().nonnegative(),
    /** Our `paid` orders created in the window. */
    orders_checked: z.number().int().nonnegative(),
    /** Captured at Razorpay, but our order is not paid on that payment (the company got nothing). */
    captured_not_paid: z.number().int().nonnegative(),
    /** Our order is paid, but Razorpay holds no captured payment for it (and no refund of ours). */
    paid_not_captured: z.number().int().nonnegative(),
    /** Paid on the payment, but the captured amount or currency is not the order's. */
    amount_mismatches: z.number().int().nonnegative(),
    /** Captured on a Razorpay order we hold no `payment_orders` row for. */
    captured_unknown_order: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (p) =>
      p.captured_not_paid + p.paid_not_captured + p.amount_mismatches + p.captured_unknown_order >
      0,
    { message: "a reconciliation failure names at least one finding" },
  );
export type PaymentReconciliationFailedPayload = z.infer<typeof PaymentReconciliationFailedPayload>;

/**
 * #2890 — the daily flow check's checks that can BREACH, in the order the admin read shows them.
 * The informational counts (jobs posted, applications received, Campus applications) have no
 * threshold and never breach.
 *  - `rvm_review_overdue`: open, visible RVM-audience jobs whose placement-team review has been
 *    pending longer than `review_wait_hours` (#2769).
 *  - `live_zero_reach`: open jobs a BadaBhai worker may see, published longer than
 *    `zero_reach_grace_hours` ago, with no reach row.
 *  - `campus_unlinked`: live Campus applications whose BadaBhai application row is gone (#2782,
 *    BadaBhai's half).
 *  - `applications_untouched`: applications that crossed `untouched_hours` in the last day with no
 *    company stage move and no contact open.
 *  - `campus_outbox_undelivered`, `campus_ids_missing`: what Campus last reported about its outbox
 *    and about its application ids that never reached BadaBhai (#2782, Campus's half).
 *  - `campus_report_missing`: the Campus link is on, one of the two Campus counts can alert, and
 *    Campus sent no report within `campus_report_max_age_hours`, so those counts are unknown.
 */
export const FLOW_CHECK_NAMES = [
  "rvm_review_overdue",
  "live_zero_reach",
  "campus_unlinked",
  "applications_untouched",
  "campus_outbox_undelivered",
  "campus_ids_missing",
  "campus_report_missing",
] as const;
export type FlowCheckName = (typeof FLOW_CHECK_NAMES)[number];

const flowCount = z.number().int().nonnegative();

/**
 * The counts one daily flow check read, shared by `flow_check.day_recorded` and
 * `flow_check.breached`. COUNTS, CLOSED NAMES, ONE DAY AND ONE TIME ONLY: no posting, application,
 * worker or company id ever rides here (the ids go to the server log for whoever investigates).
 */
const FlowCheckCountsShape = {
  /** The IST calendar day the run belongs to (`YYYY-MM-DD`). One record per day. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The window the per-day counts cover, ending at the run. */
  window_hours: z.number().int().positive().max(168),
  /** Jobs published in the window. */
  jobs_posted: flowCount,
  /** Applications (worker app and Campus) to job postings in the window. */
  applications_received: flowCount,
  /** Of those, applications that came from Campus. */
  campus_applications: flowCount,
  rvm_review_overdue: flowCount,
  live_zero_reach: flowCount,
  campus_unlinked: flowCount,
  applications_untouched: flowCount,
  /** Null when no Campus report was in time, or the Campus link is off. */
  campus_outbox_undelivered: flowCount.nullable(),
  /** Null when no Campus report was in time, or the Campus link is off. */
  campus_ids_missing: flowCount.nullable(),
  /** When Campus ran the check it reported (Campus's clock); null as above. */
  campus_reported_at: isoDateTimeSchema.nullable(),
  /** The thresholds the run used, by key; null = that maximum is off. */
  thresholds: z.record(
    z.string().regex(/^[a-z_]{1,40}$/),
    z.number().int().nonnegative().nullable(),
  ),
  /** The checks that breached, in {@link FLOW_CHECK_NAMES} order, each once. */
  breached: z
    .array(z.enum(FLOW_CHECK_NAMES))
    .max(FLOW_CHECK_NAMES.length)
    .refine((names) => new Set(names).size === names.length, { message: "a check is named twice" }),
};

/**
 * #2890 — one day of the flow check, recorded whether or not anything breached: the source of the
 * admin's 14-day read (`GET /admin/flow-check`). ONE PER IST DAY (keyed on `day`), however many
 * ticks or replicas run. Actor `system`; subject the aggregate `job_posting` with a null id (no
 * single posting is meant). v1.
 */
export const FlowCheckDayRecordedPayload = z.object(FlowCheckCountsShape).strict();
export type FlowCheckDayRecordedPayload = z.infer<typeof FlowCheckDayRecordedPayload>;

/**
 * #2890 — the day's flow check found at least one count past its threshold. ONE PER IST DAY, an
 * alert counted on the admin dashboard's breach counter (`AdminEventsService.BREACH_EVENTS`). The
 * same counts as the day's record, so the alert reads on its own. v1.
 */
export const FlowCheckBreachedPayload = z
  .object(FlowCheckCountsShape)
  .strict()
  .refine((p) => p.breached.length > 0, { message: "a breach names at least one check" });
export type FlowCheckBreachedPayload = z.infer<typeof FlowCheckBreachedPayload>;

/**
 * #2890 — Campus reported its nightly applications check (`PUT applications-check`, Campus #155
 * item 13): what only Campus can see. BadaBhai cannot read Campus's outbox or its application
 * table, so the flow check reads the latest of these. COUNTS, A FLAG AND CAMPUS'S TIME ONLY: the
 * findings themselves (Campus and BadaBhai ids) stay in Campus's own run record. Actor `system`
 * (the Campus service credential, as every Campus write); subject the aggregate `job_posting`. v1.
 */
export const FlowCheckCampusReportReceivedPayload = z
  .object({
    /** When Campus's check ran, Campus's clock. */
    checked_at: isoDateTimeSchema,
    /** `badabhai.apply` / `badabhai.withdraw` outbox rows not delivered an hour or more after they were made. */
    outbox_undelivered: flowCount,
    /** Campus holds BadaBhai's application id, but BadaBhai's feed has no such application. */
    missing_on_badabhai: flowCount,
    /** Neither on BadaBhai nor refused, past Campus's retry window. */
    not_sent: flowCount,
    /** Was Campus's outbox dispatcher switched on when it checked? */
    dispatcher_on: z.boolean(),
  })
  .strict();
export type FlowCheckCampusReportReceivedPayload = z.infer<
  typeof FlowCheckCampusReportReceivedPayload
>;

/**
 * #2967 — the daily synthetic run's steps, in the order it walks them. `setup` makes the run's own
 * company, worker and credits; the rest are the flow of #2890: the company posts and publishes, an
 * admin opens the job to RVM students too, reach is built, Campus's feed lists it approved, a worker
 * applies in the app, an RVM student applies from Campus, the company lists its applicants and opens
 * the student's contact.
 */
export const FLOW_SYNTHETIC_STEPS = [
  "setup",
  "posted",
  "published",
  "rvm_audience",
  "reached",
  "campus_listed",
  "worker_applied",
  "campus_applied",
  "applicants_listed",
  "contact_opened",
] as const;
export type FlowSyntheticStep = (typeof FLOW_SYNTHETIC_STEPS)[number];

/**
 * Why a step failed, as a closed code (the message goes to the server log only).
 *  - `no_campus_trade`: no trade on the Campus trade list is a postable trade, so no job can go to
 *    Campus (`rvm_audience`).
 *  - `refused`: the step answered, but not what the flow needs (an audience refused, a neutral
 *    unlock answer, an applicant missing from the list).
 *  - `not_found` / `conflict` / `invalid` / `unavailable`: the step threw the HTTP error of that kind
 *    (404, 409, 400, 503).
 *  - `timeout`: a statement or lock timed out inside the run's transaction.
 *  - `error`: anything else thrown.
 */
export const FLOW_SYNTHETIC_FAILURES = [
  "no_campus_trade",
  "refused",
  "not_found",
  "conflict",
  "invalid",
  "unavailable",
  "timeout",
  "error",
] as const;
export type FlowSyntheticFailure = (typeof FLOW_SYNTHETIC_FAILURES)[number];

const FlowSyntheticRunShape = {
  /** The IST calendar day the run belongs to (`YYYY-MM-DD`). */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The daily tick, or an operator's run-now. */
  trigger: z.enum(["schedule", "ops"]),
  passed: z.boolean(),
  /** How many steps passed before the first failure (all of them on a pass). */
  steps_passed: z.number().int().min(0).max(FLOW_SYNTHETIC_STEPS.length),
  failed_step: z.enum(FLOW_SYNTHETIC_STEPS).nullable(),
  failure: z.enum(FLOW_SYNTHETIC_FAILURES).nullable(),
  /** The whole run, transaction included. */
  duration_ms: z.number().int().nonnegative(),
};

const consistentRun = (p: {
  passed: boolean;
  steps_passed: number;
  failed_step: FlowSyntheticStep | null;
  failure: FlowSyntheticFailure | null;
}) =>
  p.passed
    ? p.failed_step === null && p.failure === null && p.steps_passed === FLOW_SYNTHETIC_STEPS.length
    : p.failed_step !== null &&
      p.failure !== null &&
      FLOW_SYNTHETIC_STEPS.indexOf(p.failed_step) === p.steps_passed;

/**
 * #2967 — one synthetic run, passed or failed: the source of the admin read's synthetic rows. One
 * per run (a run-now adds one). COUNTS, CLOSED CODES AND A DAY ONLY: nothing the run made survives
 * it, so no id would mean anything. Actor `system`; subject the aggregate `job_posting`. v1.
 */
export const FlowCheckSyntheticRunRecordedPayload = z
  .object(FlowSyntheticRunShape)
  .strict()
  .refine(consistentRun, { message: "passed, steps_passed and the failure must agree" });
export type FlowCheckSyntheticRunRecordedPayload = z.infer<
  typeof FlowCheckSyntheticRunRecordedPayload
>;

/**
 * #2967 — the synthetic run failed a step: ONE PER IST DAY, an alert on the admin dashboard's breach
 * counter (`AdminEventsService.BREACH_EVENTS`). The same fields as the run's record. v1.
 */
export const FlowCheckSyntheticRunFailedPayload = z
  .object(FlowSyntheticRunShape)
  .strict()
  .refine((p) => !p.passed && consistentRun(p), { message: "a failure names its step and code" });
export type FlowCheckSyntheticRunFailedPayload = z.infer<typeof FlowCheckSyntheticRunFailedPayload>;

/** #2750 item 4 — what made a company's welcome credits due (`payer.welcome_credits_granted`). */
export const WELCOME_CREDITS_TRIGGERS = [
  /** An admin or ops approval of a posting (or an agency job) made the company eligible. */
  "posting_approved",
  /** An admin edit of the company record (approval, GSTIN) made it eligible. */
  "company_updated",
  /** The Campus company move (#2754) brought an already-eligible company across. */
  "company_import",
] as const;

/**
 * #2750 item 4 (brief 4C.6, B2-20, B4C-11) — a verified company received its welcome credits, ONCE
 * per company, ever: written in the SAME transaction as the `welcome` lot and its ledger line
 * (idempotency key `payer.welcome_credits_granted:<payer id>`, the ledger line's own key
 * `welcome_credits:<payer id>`), so the two commit or roll back together.
 *
 * FACELESS: the wallet key (the tenant key), the opaque lot id, a positive count, the lot's expiry
 * and the closed trigger. No company name, no GSTIN, no phone.
 */
export const PayerWelcomeCreditsGrantedPayload = z
  .object({
    /** The wallet credited (the tenant key, ADR-0053). */
    payer_id: uuidSchema,
    /** The `welcome` lot (opaque `credit_lots.id`). */
    lot_id: uuidSchema,
    /** Credits granted (`welcomeCredits` in the credit rules at the time). */
    credits: z.number().int().positive(),
    /** When the lot expires (ISO 8601): `welcomeValidityDays` after the grant. */
    expires_at: isoDateTimeSchema,
    trigger: z.enum(WELCOME_CREDITS_TRIGGERS),
  })
  .strict();
export type PayerWelcomeCreditsGrantedPayload = z.infer<typeof PayerWelcomeCreditsGrantedPayload>;

/** #2750 item 5 — who a placement-team waiver frees: one company's RVM applicants, or one job's. */
export const RVM_WAIVER_SCOPES = ["company", "job"] as const;
/** #2750 item 5 — where a waiver was set or cleared: Campus's placement team, or a BadaBhai admin. */
export const RVM_WAIVER_SOURCES = ["campus", "admin"] as const;

/**
 * #2750 item 5 (brief 4C.7, B6-05) — the placement team's waiver of the contact cost was SET
 * (`payer.rvm_waiver_set`) or CLEARED (`payer.rvm_waiver_cleared`): written in the SAME transaction
 * as the `rvm_applicant_waivers` row change (idempotency key `<event name>:<waiver id>`, so each
 * happens once per waiver).
 *
 * FACELESS: the company's tenant key, the opaque waiver and posting ids and closed codes. No staff
 * name (stored encrypted on the row) and no reason text (the staff member's own words stay on the
 * row and on `audit_logs`).
 */
export const PayerRvmWaiverChangedPayload = z
  .object({
    /** The waiver (opaque `rvm_applicant_waivers.id`). */
    waiver_id: uuidSchema,
    /** The company whose RVM applicants it frees (the tenant key, ADR-0053). */
    payer_id: uuidSchema,
    scope: z.enum(RVM_WAIVER_SCOPES),
    /** The job a `job` waiver frees; null for a `company` waiver. */
    job_posting_id: uuidSchema.nullable(),
    /** Where THIS change was made (a waiver set from Campus may be cleared by an admin). */
    source: z.enum(RVM_WAIVER_SOURCES),
  })
  .strict()
  .refine((p) => (p.scope === "job") === (p.job_posting_id !== null), {
    message: "job_posting_id is set exactly for a job waiver",
    path: ["job_posting_id"],
  });
export type PayerRvmWaiverChangedPayload = z.infer<typeof PayerRvmWaiverChangedPayload>;

/** #2750 item 7 — how a couldn't-reach case closed. */
export const CONTACT_REACH_OUTCOMES = [
  "reached_interested",
  "reached_declined",
  "not_reached",
] as const;
/** #2750 item 7 — who closed it: a desk staff member, or the deadline (nobody closed it in time). */
export const CONTACT_REACH_RESOLVERS = ["desk", "deadline"] as const;

/**
 * #2750 item 7 (brief 4C.9, B7-13) — a company reported it could not reach a worker it opened: a
 * desk case is open until `deadline_at`. Written in the SAME transaction as the
 * `contact_reach_cases` row (idempotency key `payer.contact_reach_reported:<case id>`).
 *
 * FACELESS: ids and a time. No name, no phone.
 */
export const PayerContactReachReportedPayload = z
  .object({
    case_id: uuidSchema,
    unlock_id: uuidSchema,
    /** The company's tenant key (ADR-0053): the wallet any return goes to. */
    payer_id: uuidSchema,
    deadline_at: isoDateTimeSchema,
  })
  .strict();
export type PayerContactReachReportedPayload = z.infer<typeof PayerContactReachReportedPayload>;

/**
 * #2750 item 7 — a couldn't-reach case closed, by the desk or at its deadline, in the SAME
 * transaction as the case row and any `returned` credits (idempotency key
 * `payer.contact_reach_resolved:<case id>`: a case closes once). `credits_returned` is 0 unless
 * the worker was not reached (and 0 for a free open).
 */
export const PayerContactReachResolvedPayload = z
  .object({
    case_id: uuidSchema,
    unlock_id: uuidSchema,
    payer_id: uuidSchema,
    status: z.enum(CONTACT_REACH_OUTCOMES),
    credits_returned: z.number().int().min(0),
    resolved_by: z.enum(CONTACT_REACH_RESOLVERS),
  })
  .strict()
  .refine((p) => p.status === "not_reached" || p.credits_returned === 0, {
    message: "credits come back only when the worker was not reached",
    path: ["credits_returned"],
  })
  .refine((p) => p.resolved_by === "desk" || p.status === "not_reached", {
    message: "a case closed at its deadline is not reached",
    path: ["status"],
  });
export type PayerContactReachResolvedPayload = z.infer<typeof PayerContactReachResolvedPayload>;

/**
 * #2750 item 9 — a real paid pack brought back credits that expired unused on the company's
 * earlier real paid packs, in the SAME transaction as the settle, the `returned` lots and their
 * `pack_return` lines (idempotency key `payer.pack_credits_returned:order:<order id>`: one per
 * order). Emitted only when credits came back. `lots` names each old lot and the lot its credits
 * went into; `expires_at` is the new pack's (null = never expires). Ids, integers and a date.
 */
export const PayerPackCreditsReturnedPayload = z
  .object({
    payer_id: uuidSchema,
    payment_order_id: uuidSchema,
    credits: z.number().int().min(1),
    lots: z
      .array(
        z
          .object({
            from_lot_id: uuidSchema,
            lot_id: uuidSchema,
            credits: z.number().int().min(1),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    expires_at: isoDateTimeSchema.nullable(),
  })
  .strict()
  .refine((p) => p.lots.reduce((sum, l) => sum + l.credits, 0) === p.credits, {
    message: "credits is the sum of the lots' credits",
    path: ["credits"],
  });
export type PayerPackCreditsReturnedPayload = z.infer<typeof PayerPackCreditsReturnedPayload>;

/**
 * MOMENT ④ — `feed.shown`, VERSION 2 (ADR-0036 "feed.shown gets a v2 payload").
 *
 * WHY A NEW NAME AND NOT A VERSION BUMP IN PLACE. Invariant #8 forbids mutating a
 * shipped payload, and `validateEvent` enforces EXACTLY ONE version per event name — so
 * bumping `feed.shown` to 2 would invalidate every already-shipped emitter (the legacy
 * `/feed`, the ops `/reach/*` views, `/payer/reach/*`) the moment it deployed, including
 * on a database where `MATCH_V1_ENABLED` is still false. A SECOND registry entry keeps
 * the shipped v1 shape alive, unmodified, as history — exactly what the ADR asks for —
 * and lets both regimes coexist across the cutover boundary (the offline LEARN corpus
 * will contain both). The registry `version: 2` records which payload GENERATION this is.
 *
 * WHAT CHANGED. `score` and `hot` are GONE: V1 has no score at the visibility layer at
 * all (spec Part 2 — "Nothing is hidden by score. There is no score at this layer"), and
 * `hot` was a weighted-engine concept ADR-0036 retires. `match_tier` and `boosted`
 * replace them — the two facts that explain why this card is here and why it is where it
 * is. `job_posting_id` (not `job_id`) names the served entity honestly.
 */
export const FeedShownV2Payload = z
  .object({
    worker_id: uuidSchema,
    /** The SERVED entity — `job_postings.id`, never the legacy `jobs.id`. */
    job_posting_id: uuidSchema,
    /** 1-based position in the worker's feed, AFTER the max-2-per-company interleave. */
    rank: z.number().int().positive(),
    /** 1 = holds a posted skill · 2 = reached through a curated related skill (E18). */
    match_tier: z.union([z.literal(1), z.literal(2)]),
    /** Whether an active boost lifted this card. Boost NEVER adds a card (Policy 13). */
    boosted: z.boolean().default(false),
    /** The skill that earned the match — a closed-set id, the E18 badge's source. */
    matched_skill_id: matchSkillIdSchema,
  })
  .strict();
export type FeedShownV2Payload = z.infer<typeof FeedShownV2Payload>;

// ---------------------------------------------------------------------------
// occupation.* — the OIE growth loop (Phase 8).

/**
 * A worker's trade phrase failed to reach the occupation catalogue and was recorded to the
 * `unresolved_phrase` growth queue with `scope='occupation'` (migration 0070).
 *
 * PII-FREE BY CONSTRUCTION, mirroring `skill.phrase_unresolved` exactly rather than
 * inventing a second shape: the phrase (already pseudonymized, SG-1) is NOT carried — only
 * its sha256 hex, the language tag and the post-upsert occurrence count. `.strict()` blocks
 * smuggling the text back in.
 *
 * NO `domain_id`. An occupation miss is not scoped to a skill domain, and the skill payload's
 * `min(1)` on that field is precisely why this is a separate payload rather than a reuse.
 *
 * THE COUNT IS THE POINT. The growth loop reads `count >= N` to promote a phrase to an
 * `rvm` alias, after which the next worker who says it hits L0 for free. This event is how
 * that threshold becomes observable without anyone reading the queue table.
 */
export const OccupationPhraseUnresolvedPayload = z
  .object({
    phrase_hash: z.string().regex(/^[0-9a-f]{64}$/),
    lang: z.string().min(2).max(8),
    count: z.number().int().positive(),
  })
  .strict();
export type OccupationPhraseUnresolvedPayload = z.infer<typeof OccupationPhraseUnresolvedPayload>;

// ---------------------------------------------------------------------------
// profile.* — the OIE cutover (Phase 8).

/** Which rung of the retrieval ladder placed the worker. Mirrors `OCCUPATION_MATCH_LAYERS`. */
const occupationMatchLayer = z.enum(["l0_exact", "l1_skeleton", "l2_trigram", "l3_vector"]);

/**
 * The interview PINNED an occupation — the moment the conversation stops being generic and
 * becomes this worker's trade.
 *
 * WHY THIS IS AN EVENT AND NOT JUST A COLUMN. `worker_profiles` records where a worker ENDED
 * UP; this records how they got there, at the moment it happened, including the layer and the
 * score. The plan's acceptance gate is a DISTRIBUTION — L0+L1 ≥ 45%, L2 ≥ 30%, L3 ≤ 25% — and
 * a distribution over a mutable column is not measurable after the fact, because a re-pin
 * overwrites the only evidence of the first pin.
 *
 * PII-FREE: catalogue ids, a pack pointer, a status, a layer and a score. The worker's own
 * words are NEVER here — `phrase_hash` on `occupation.phrase_unresolved` is where an
 * utterance goes, and only as a hash. `.strict()` keeps a future field from smuggling text in.
 */
export const ProfileOccupationIdentifiedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema.nullable().default(null),
    job_domain_id: z.string().min(1).max(64),
    family_id: z.string().min(1).max(64).nullable().default(null),
    /**
     * ALWAYS NULL FROM THE INTERVIEW, and that is structural rather than a gap to fill.
     *
     * Identification and pack selection are two different questions answered at two different
     * moments: this event fires the instant retrieval places the worker, and the pack is chosen
     * one step later by a fallback chain that walks the family tree and can legitimately end at
     * the universal pack — the NORMAL state while Phase 6 authors families incrementally. A pack
     * pointer here would therefore be either a guess or a lie about ordering.
     *
     * `profile.pack_pinned` is the event that answers "which questions did this worker get",
     * emitted where and when that becomes true. These fields stay on the payload because
     * removing a field from a v1 event breaks every consumer that reads it (§3 backward
     * compatibility); they are reserved for a future caller that pins and identifies together.
     */
    pack_id: z.string().min(1).max(64).nullable().default(null),
    pack_version: z.number().int().positive().nullable().default(null),
    match_status: z.enum(["matched_auto", "matched_lexical", "matched_worker_confirmed"]),
    match_layer: occupationMatchLayer.nullable().default(null),
    /** The calibrated confidence, not the raw layer score — see `occupation-calibration.ts`. */
    match_score: z.number().min(0).max(1).nullable().default(null),
    /** Pinned per conversation, so a mid-interview catalogue refresh is auditable. */
    catalog_version: z.string().min(1).max(64),
    /** How many candidates the ladder was choosing between. 1 means it was never a choice. */
    candidate_count: z.number().int().nonnegative().default(0),
  })
  .strict();
export type ProfileOccupationIdentifiedPayload = z.infer<typeof ProfileOccupationIdentifiedPayload>;

/**
 * The interview PINNED A QUESTION PACK — the moment the set of questions this worker will be
 * asked stops being negotiable.
 *
 * WHY THIS IS SEPARATE FROM `profile.occupation_identified`. That event says which TRADE the
 * ladder placed the worker in. This says which INTERVIEW they got, and the two are not the same
 * fact: a trade resolves through the catalogue, a pack resolves through a family-binding
 * fallback chain that can end at a parent family or at no pack at all. A welder whose family has
 * no authored pack yet is identified and never pinned — so joining the two into one event would
 * force a null that means "not yet" to sit in the same column as a null that means "never".
 *
 * WHAT IT IS FOR. Reproducibility. `pack_id` + `pack_version` is the only thing that makes a
 * finished profile explicable a year later: pack contents are immutable per version, so this
 * pair reconstructs the exact wording of every question behind every stored answer. The matching
 * `chat_sessions.pack_id` column is the durable half; this is the audit half, and it is emitted
 * ONLY when the durable write won, so the event never claims a pin Postgres does not hold.
 *
 * PII-FREE: catalogue ids and a pack pointer. `.strict()` keeps a future field from smuggling
 * the worker's words in beside them.
 */
export const ProfilePackPinnedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    pack_id: z.string().min(1).max(64),
    pack_version: z.number().int().positive(),
    /** The occupation whose family selected this pack. Never null — no occupation, no pin. */
    job_domain_id: z.string().min(1).max(64),
    /**
     * The catalogue snapshot the pin was made against, PROJECTED — see `catalogVersionForEvent`.
     * The raw signature is ~75 characters and does not fit 64, which is how the unresolved
     * payload once turned every unplaced worker's turn into a 500.
     */
    catalog_version: z.string().min(1).max(64),
  })
  .strict();
export type ProfilePackPinnedPayload = z.infer<typeof ProfilePackPinnedPayload>;

/**
 * The interview could NOT pin an occupation and fell back to the universal pack.
 *
 * A NORMAL OUTCOME, NOT AN ERROR, and that is why it is emitted at all. The universal pack
 * still produces a real profile, so this failure is invisible from the worker's side and
 * would be invisible from ops' side too — which is exactly how a catalogue silently stops
 * covering a growing trade. `reason` separates the three cases that need different responses:
 * a coverage gap (author aliases), a genuine ambiguity the worker would not resolve
 * (rewrite the chips), and a degraded seam (page someone).
 */
export const ProfileOccupationUnresolvedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema.nullable().default(null),
    /**
     * `below_floor`        nothing in the catalogue came close enough to offer.
     * `ambiguous`          chips were shown and the worker took the "kuch aur" escape.
     * `declined`           the worker never named a trade at all.
     * `degraded`           retrieval itself failed — index cold, database down, embed blocked.
     */
    reason: z.enum(["below_floor", "ambiguous", "declined", "degraded"]),
    /** Best calibrated confidence seen, so a floor can be re-tuned against real misses. */
    best_score: z.number().min(0).max(1).nullable().default(null),
    /** The deepest layer reached before giving up. Null when retrieval never ran. */
    deepest_layer: occupationMatchLayer.nullable().default(null),
    catalog_version: z.string().min(1).max(64),
  })
  .strict();
export type ProfileOccupationUnresolvedPayload = z.infer<typeof ProfileOccupationUnresolvedPayload>;

/**
 * The parse LLM returned a value that CONTRADICTED the deterministic answer map, and the
 * deterministic value won.
 *
 * THIS EVENT IS THE PROOF THAT GATE 4 IS LOAD-BEARING. The gate makes the model structurally
 * incapable of overriding the record — it can only reformat. But a gate that silently
 * discards is a gate nobody can tell is working, or catch degrading: a disagreement rate that
 * climbs from 0.3% to 12% is a prompt regression, a lexicon regression, or a model swap, and
 * every one of those is worth knowing about before a quarter of profiles are being quietly
 * corrected.
 *
 * FIELD IDS AND COUNTS ONLY — NEVER VALUES, on either side. Both the model's answer and the
 * worker's are worker data; the whole point of recording a disagreement is that something
 * about a specific worker's specific answer was wrong, which makes the values the single most
 * tempting and most forbidden thing to attach. `.strict()` plus the slug regex means a
 * `*_value` field cannot be added later without the schema rejecting it.
 */
export const ProfileParseDisagreementPayload = z
  .object({
    worker_id: uuidSchema,
    ai_job_id: uuidSchema.nullable().default(null),
    /** RFS field ids, the same `^[a-z_]+$` closed vocabulary the pack validator enforces. */
    field_ids: z
      .array(
        z
          .string()
          .regex(/^[a-z_]+$/)
          .max(40),
      )
      .max(64)
      .default([]),
    disagreement_count: z.number().int().nonnegative().default(0),
    /** Fields the model got right, so the rate has a denominator without a second query. */
    agreement_count: z.number().int().nonnegative().default(0),
  })
  .strict();
export type ProfileParseDisagreementPayload = z.infer<typeof ProfileParseDisagreementPayload>;

// ---------------------------------------------------------------------------
// profile.* (continued) — the interview's own telemetry (OIE Phase 9).

/**
 * Per-turn orchestrator latency as a HISTOGRAM, not a list and not per-turn events.
 *
 * The plan's gate is "p95 deterministic turn ≤ 400 ms". The obvious way to compute a percentile —
 * one event per turn — is the plan's OWN risk #9: ~12 turns × 1M conversations is 12M rows whose
 * only reader is a dashboard. Buckets give the same percentile from one event per interview, at a
 * cost that does not grow with interview length. 400 is a bucket EDGE because it is the gate.
 */
const turnLatencyHistogram = z
  .object({
    le_100: z.number().int().nonnegative().default(0),
    le_200: z.number().int().nonnegative().default(0),
    le_400: z.number().int().nonnegative().default(0),
    le_800: z.number().int().nonnegative().default(0),
    gt_800: z.number().int().nonnegative().default(0),
    /** The slowest single turn. The tail the buckets round away and a mean would hide. */
    max_ms: z.number().int().nonnegative().default(0),
  })
  .strict();

/**
 * One interview finished — how long it took, how many questions it cost, and how it ended.
 *
 * WHY THIS IS NOT `profile.extraction_ready`. That event is a downstream TRIGGER: it says a
 * profile can now be built, and its payload is shaped for that job. This one is the interview's
 * own record, and the two answer different questions — "is there work to do" versus "is the
 * engine healthy". Extending the older payload was not an option in any case: event schemas are
 * versioned and never mutated, and a consumer reading `extraction_ready` today must keep working.
 *
 * THIS IS THE ONLY SOURCE FOR THREE OF PHASE 9'S ACCEPTANCE CRITERIA. p95 turn latency, interview
 * completion rate, and the ask-count distribution are all unanswerable from `worker_profiles`,
 * which records where a worker ENDED UP and overwrites the evidence of how they got there.
 *
 * PII-FREE: counts, enums, ids and integers. No question text, no answer text, no utterance. The
 * `.strict()` is what stops a well-meaning future change from adding `first_message` here.
 */
export const ProfileInterviewCompletedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema.nullable().default(null),
    /** Turns include clarifies, re-serves and hardship acknowledgements; asks do not. */
    turn_count: z.number().int().nonnegative().default(0),
    ask_count: z.number().int().nonnegative().default(0),
    /** Why the engine stopped. The `CompletionReason` vocabulary, as a free slug for forward
     * compatibility with reasons a later phase adds — this is observability, not a gate. */
    completion_reason: z
      .string()
      .min(1)
      .max(40)
      .regex(/^[a-z_]+$/)
      .nullable()
      .default(null),
    /** False means the interview ran the universal pack — the fallback, not a failure. */
    occupation_pinned: z.boolean().default(false),
    match_layer: occupationMatchLayer.nullable().default(null),
    pack_id: z.string().min(1).max(64).nullable().default(null),
    pack_version: z.number().int().positive().nullable().default(null),
    /** The answer map's shape. `declined` is a COMPLETE answer ("nahi pata"), never a gap —
     * separating the three is what makes a rising decline rate visible as a question-quality
     * problem rather than disappearing into "unanswered". */
    answered_count: z.number().int().nonnegative().default(0),
    declined_count: z.number().int().nonnegative().default(0),
    unanswered_count: z.number().int().nonnegative().default(0),
    turn_latency_ms: turnLatencyHistogram,
  })
  .strict();
export type ProfileInterviewCompletedPayload = z.infer<typeof ProfileInterviewCompletedPayload>;

/**
 * How many parsed fields each of the six "never invent" gates threw away.
 *
 * WHY THE COUNTS NEED TO BE AN EVENT AND NOT A LOG LINE. Every gate already does its job — a
 * rejected field never reaches a profile. But the RATE is the signal: `provenance` climbing means
 * the model started inventing spans, `role` climbing means it started reading our own question
 * text back to us, `pii` climbing means the pseudonymizer and the parser disagree about what a
 * name is. A log line answers "did this job reject anything"; only a queryable event answers "is
 * this getting worse", and by the time a human greps logs for it the regression has shipped.
 *
 * SEPARATE FROM `profile.parse_disagreement`, which is gate 4 alone and carries the field ids
 * because a disagreement is about a specific field the deterministic map already owns. This is
 * the whole wall, and deliberately carries NO field ids: a value that failed `provenance` or
 * `pii` is by definition not vouched for, so even naming the field it claimed to fill says more
 * about unverified model output than it should.
 */
export const ProfileParseGatesRejectedPayload = z
  .object({
    worker_id: uuidSchema,
    ai_job_id: uuidSchema.nullable().default(null),
    /** Total fields rejected across all gates. */
    rejected_count: z.number().int().nonnegative().default(0),
    /** Fields that survived every gate — the denominator, without a second query. */
    accepted_count: z.number().int().nonnegative().default(0),
    /** Per-gate counts. Keys mirror `GATE_IDS`; a gate that rejected nothing reports 0, so a
     * missing key means a version skew rather than a quiet zero. */
    by_gate: z
      .object({
        provenance: z.number().int().nonnegative().default(0),
        role: z.number().int().nonnegative().default(0),
        type_range: z.number().int().nonnegative().default(0),
        agreement: z.number().int().nonnegative().default(0),
        vocabulary: z.number().int().nonnegative().default(0),
        pii: z.number().int().nonnegative().default(0),
      })
      .strict(),
  })
  .strict();
export type ProfileParseGatesRejectedPayload = z.infer<typeof ProfileParseGatesRejectedPayload>;

/**
 * A worker changed a settled answer from the review screen.
 *
 * WHY THIS EVENT EXISTS AT ALL. The correction path writes to a question the engine has already
 * moved past, deliberately outside the turn loop — so it is the one write in the interview with no
 * `chat_messages` row behind it and no turn to reconstruct it from. Without this event a value
 * would change in `worker_pack_answer` with nothing anywhere saying who changed it or when.
 *
 * It is also the honest measure of how often capture is WRONG. A correction rate climbing on one
 * `question_key` is the cheapest signal available that a question is badly worded or that STT is
 * mishearing it, and it cannot be recovered from the profile, which records the destination.
 *
 * PII-FREE, and this one needs saying because a correction is by nature about a value: the payload
 * carries the question key and the AFFORDANCE, never the old value, the new value, or the
 * utterance. `.strict()` stops a later field smuggling one in beside them.
 */
export const ProfileAnswerCorrectedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    /** Pack question keys are `^[a-z_]+$` by validator construction. */
    question_key: z
      .string()
      .min(1)
      .max(40)
      .regex(/^[a-z_]+$/),
    pack_id: z.string().min(1).max(64),
    pack_version: z.number().int().positive(),
    /** How the worker supplied it — the review screen offers chips, then mic, then typing. */
    method: z.enum(["chips", "boolean", "text", "spoken"]),
    /**
     * Whether a profile row already existed when this landed. The correction is durable either
     * way; this is what says whether the built profile is now stale, and it is the field that
     * makes the rebuild question measurable instead of theoretical.
     */
    profile_already_built: z.boolean(),
    /** Corrections this session has taken, including this one. Bounded by the service. */
    correction_count: z.number().int().positive(),
  })
  .strict();
export type ProfileAnswerCorrectedPayload = z.infer<typeof ProfileAnswerCorrectedPayload>;

/**
 * The LLM-led opening (Phase A) HANDED THE INTERVIEW BACK to the deterministic engine.
 *
 * WHY THIS NEEDS AN EVENT AT ALL. The fallback is designed to be invisible to the worker — the
 * next question simply comes from a pack instead of a model, and the conversation continues to a
 * finished profile. That is the right behaviour and it is also the problem: an ai-service that is
 * down, rate-limited or slow degrades every interview to the authored questions while every
 * user-visible signal stays green. Nothing else in the system reports it. `pack_id` would not
 * move, `ai.cost_recorded` simply stops appearing, and the profiles that come out are thinner in
 * a way no single row shows. This is the one place the switch is observable.
 *
 * ONCE PER SESSION. The flag is sticky, so a fallback is a one-way door and a second event for
 * the same interview would be a lie about how often the model failed.
 *
 * PII-FREE: two ids, a closed-set reason, the stage it died at, and a count. `.strict()` stops a
 * later field arriving with the worker's words — the transcript is precisely what was in flight
 * when this fired, and it must not follow the failure into the audit log.
 */
export const ProfileLlmInterviewFallbackPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    /**
     * WHY the model stopped leading. `unavailable` is every transport failure collapsed — down,
     * 429, deadline, schema reject, an empty reply, or the mock posture — because the API cannot
     * tell them apart from the null it receives, and a reason code that guesses is worse than one
     * that admits the boundary. Kept as a closed set so a later cause is a deliberate addition.
     */
    reason: z.enum(["unavailable"]),
    /** How far Phase A had got: `domain` means it never produced a single question. */
    stage: z.enum(["domain", "role", "skills", "experience", "done"]),
    /** Questions the model had asked before it went away. Zero is the loudest value here. */
    asks: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileLlmInterviewFallbackPayload = z.infer<typeof ProfileLlmInterviewFallbackPayload>;

/**
 * THE INTERVIEW HANDED OVER TO A TRADE FORM — Phase A recognised the trade and stopped.
 *
 * WHY IT IS NOT JUST A COMPLETION REASON. `profile.interview_completed` already carries
 * `completion_reason: "form_handoff"`, and that answers "how did this interview end". It cannot
 * answer the two questions the handover is actually judged on: WHICH form a worker was sent to,
 * and how many turns the model needed to get there. The second is the cost of the feature — a
 * handover on turn one is the design working, and a handover on turn nine is Phase A failing to
 * recognise a trade it is supposed to recognise on the first answer. Nothing else records it.
 *
 * ONCE PER SESSION. `formKind` is set once and never cleared, so a second event for the same
 * interview would be a lie about how often the handover fired.
 *
 * PII-FREE: two ids, one closed-set form kind, and two counts. NO LABELS — `domain_label` and
 * `role_label` are the model's free text about a specific worker and are precisely what must not
 * follow a routing decision into the audit log. `.strict()` is what stops a later field adding
 * them back.
 */
export const ProfileFormModeEnteredPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    /**
     * Which form. A closed set — see {@link TRADE_FORM_KINDS_ALL} in `@badabhai/types`, which is
     * where the list lives so that this enum and the API's role registry cannot disagree.
     *
     * WIDENED FROM `["cnc_turner"]`, AND THAT IS AN EXTENSION RATHER THAN A MUTATION (§2.8): every
     * payload valid against the one-value enum is still valid, so the event stays v1. The one-value
     * enum was a live landmine — `recordFormHandoff` passes a `TradeFormKind`, so the day a second
     * role's `formEnabled` flips, the TypeScript type widens, this does not, `emit` throws, the
     * orchestrator swallows it by design, and the handover goes invisible for the trade just
     * launched.
     */
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    /** Turns Phase A spent before it recognised the trade. One is the design; nine is a defect. */
    llm_led_turns: z.number().int().nonnegative(),
    /** Questions the model asked before handing over. */
    asks: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileFormModeEnteredPayload = z.infer<typeof ProfileFormModeEnteredPayload>;

/**
 * THE TRADE-FORM OFFER WENT ON SCREEN — the eligibility half of the handover funnel
 * (Task 1 recall path; owner ruling 2026-09-16).
 *
 * WHY THIS IS NOT `form_mode_entered`. That event says a worker was SENT to a form, and
 * it still says exactly that — the offer ruling did not change it. This one says the
 * router RECOGNISED a form-enabled trade and the worker was ASKED whether to take it.
 * Without it the decline rate the ruling exists to produce is uncomputable: offered minus
 * entered (accepted) minus declined = workers who abandoned mid-offer.
 *
 * PII-FREE: two ids, one closed-set form kind, two counts. NO LABELS. `.strict()`.
 */
export const ProfileFormOfferedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    /** Which form — see {@link TRADE_FORM_KINDS_ALL} in `@badabhai/types`. */
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    /** Turns Phase A spent before it recognised the trade. One is the design; nine is a defect. */
    llm_led_turns: z.number().int().nonnegative(),
    /** Questions the model asked before the offer. */
    asks: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileFormOfferedPayload = z.infer<typeof ProfileFormOfferedPayload>;

/**
 * THE WORKER DECLINED THE TRADE-FORM OFFER (Task 1 recall path; owner ruling 2026-09-16).
 *
 * `reply` IS TWO-VALUED ON PURPOSE AND THE SPLIT IS THE MEASUREMENT. `declined` is an
 * explicit no. `unclear` is a reply the binary reader could not read — treated exactly
 * like a decline at the interview level (settled, never re-served) but counted apart, so
 * a growing `unclear` share reads as the parser needing teaching rather than as workers
 * changing their minds.
 *
 * PII-FREE: two ids, one closed-set form kind, one closed-set reply. `.strict()`.
 */
export const ProfileFormOfferDeclinedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    /** Which form — see {@link TRADE_FORM_KINDS_ALL} in `@badabhai/types`. */
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    reply: z.enum(["declined", "unclear"]),
  })
  .strict();
export type ProfileFormOfferDeclinedPayload = z.infer<typeof ProfileFormOfferDeclinedPayload>;

/**
 * THE WORKER WAS OFFERED THE OPTIONAL DEPTH (Middle-Way C2 stop rule, P3b).
 *
 * The 8 required slots settled with optional questions still unasked, and the
 * worker was asked whether to spend 2 more minutes. PII-FREE: two ids, one
 * pack id. `.strict()`.
 */
export const ProfileOptionalOfferedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    /** Which trade pack the offer was made on. */
    pack_id: z.string(),
  })
  .strict();
export type ProfileOptionalOfferedPayload = z.infer<typeof ProfileOptionalOfferedPayload>;

/**
 * THE WORKER DECLINED THE OPTIONAL DEPTH (Middle-Way C2 stop rule, P3b).
 *
 * `unclear` is counted apart for the form offer's reason: treated exactly like
 * a decline at the interview level (settled, never re-served; the interview
 * closes), but a growing `unclear` share reads as the parser needing teaching.
 * PII-FREE: two ids, one closed-set reply. `.strict()`.
 */
export const ProfileOptionalOfferDeclinedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    reply: z.enum(["declined", "unclear"]),
  })
  .strict();
export type ProfileOptionalOfferDeclinedPayload = z.infer<
  typeof ProfileOptionalOfferDeclinedPayload
>;

/**
 * A WORKER FINISHED A TRADE FORM — every question they are still asked now has an answer.
 *
 * ═══ WHY THE HANDOVER EVENT IS NOT ENOUGH ═══
 *
 * `profile.form_mode_entered` says a worker was SENT to a form. Nothing said whether they ever
 * came out of one. `POST /profiling/form/answer` emitted nothing at all, so the only measurable
 * fact about the entire form-first funnel was its first step — and the platform is about to have
 * twenty-one of these funnels. Abandonment at question fourteen of a badly ordered pack and
 * completion in one sitting produce identical telemetry today.
 *
 * ═══ `answered` AND `total` ARE BOTH CARRIED, AND `total` IS THE VISIBLE COUNT ═══
 *
 * Not the pack's item count. A senior turner is never asked the three fresher questions, so a
 * denominator of "every item in the pack" is one they can never reach — they would finish at
 * 15/18 and the funnel would record a completion that looks like an abandonment. This is the same
 * number the client's progress rail shows, which is what makes the event answer the question a
 * human would ask of it.
 *
 * ═══ ONCE PER WORKER PER PACK ═══
 *
 * Keyed on `(worker_id, pack_id)` at the emit site. A worker who reopens a finished form and
 * corrects one answer has not completed it a second time, and counting that as a second
 * completion would inflate the only number this event exists to produce.
 *
 * PII-FREE: one id, one pack key, one closed-set form kind, two counts. No labels, no answers —
 * the identical discipline `profile.form_mode_entered` keeps, and `.strict()` is what stops a
 * later field adding them back.
 */
export const ProfileFormCompletedPayload = z
  .object({
    worker_id: uuidSchema,
    /** Which form — see {@link TRADE_FORM_KINDS_ALL} in `@badabhai/types`. */
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    /** The pack behind it, e.g. `qp_cnc_turning`. A slug, never a label. */
    pack_id: z.string().min(1).max(64),
    /** Pinned, so a completion against v1 is never counted against v2's funnel. */
    pack_version: z.number().int().positive(),
    /** How many of this worker's VISIBLE questions are settled. Equals `total` on completion. */
    answered: z.number().int().nonnegative(),
    /** How many this worker is still asked — never the pack's item count. */
    total: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileFormCompletedPayload = z.infer<typeof ProfileFormCompletedPayload>;

/**
 * #2409 — a worker's typed "Koi aur — khud likhein" answer was reviewed against his trade and the
 * field it was typed in, and the review SETTLED: some names may print on his own résumé
 * (`accepted`), or none may (`rejected`). A degrade (mock posture, deadline) is not a decision
 * and emits nothing.
 *
 * NO TEXT, NO NAMES. Ids, the question key, a closed outcome and a count — enough to answer "how
 * often does a typed answer print, and on which questions" without carrying what he typed.
 */
export const ProfileOtherAnswerReviewedPayload = z
  .object({
    worker_id: uuidSchema,
    /** The pack behind the question, e.g. `qp_cnc_turning`. A slug, never a label. */
    pack_id: z.string().min(1).max(64),
    pack_version: z.number().int().positive(),
    /** The question the answer was typed under, e.g. `turning_machine`. */
    question_key: z.string().min(1).max(80),
    /**
     * `accepted`: the review let at least one name through. Not "printed": the résumé's own tier
     * scope and row budget still decide what reaches the page.
     */
    outcome: z.enum(["accepted", "rejected"]),
    /** How many names the review let through: 1–5 when accepted, 0 when rejected. */
    item_count: z.number().int().min(0).max(5),
  })
  .strict();
export type ProfileOtherAnswerReviewedPayload = z.infer<typeof ProfileOtherAnswerReviewedPayload>;

/**
 * ══ TIERED PROFILING (migration 0126) ═════════════════════════════════════════════════════════
 *
 * FOUR EVENTS, ONE FUNNEL: the Easy / Medium / Hard screen was shown, a tier was chosen, the form
 * was finished at that tier (with how long it took and how many questions it asked), and a
 * finished worker came back to add detail. The completion durations are what replace the tier
 * screen's computed time estimates with observed ones.
 *
 * NEW EVENTS, NOT FIELDS ON `profile.form_completed`. That payload is `.strict()` and v1; adding
 * a tier to it would mutate a shipped schema. It keeps firing exactly as before, once per
 * (worker, pack), beside these.
 *
 * PII-FREE throughout: ids, closed-set kinds and tiers, counts and a duration. `.strict()` is
 * what stops a later field adding an answer or a label.
 */

/** The tier screen was served — for a first choice (`select`) or an "add more detail" (`upgrade`). */
export const ProfileTierScreenShownPayload = z
  .object({
    worker_id: uuidSchema,
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    context: z.enum(["select", "upgrade"]),
    /** The worker's tier when the screen was shown; null on a first choice. */
    current_tier: z.enum(PROFILING_TIERS).nullable(),
  })
  .strict();
export type ProfileTierScreenShownPayload = z.infer<typeof ProfileTierScreenShownPayload>;

/** A worker chose his FIRST tier on the tier screen. */
export const ProfileTierSelectedPayload = z
  .object({
    worker_id: uuidSchema,
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    pack_id: z.string().min(1).max(64),
    tier: z.enum(PROFILING_TIERS),
  })
  .strict();
export type ProfileTierSelectedPayload = z.infer<typeof ProfileTierSelectedPayload>;

/** A worker raised his tier ("add more detail"). Never lowered — the API refuses a downgrade. */
export const ProfileTierUpgradedPayload = z
  .object({
    worker_id: uuidSchema,
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    pack_id: z.string().min(1).max(64),
    from_tier: z.enum(PROFILING_TIERS),
    to_tier: z.enum(PROFILING_TIERS),
  })
  .strict();
export type ProfileTierUpgradedPayload = z.infer<typeof ProfileTierUpgradedPayload>;

/**
 * The form was finished at a tier — every question that tier asks this worker is settled.
 *
 * ONCE PER (worker, pack, tier): an upgraded worker who finishes the deeper tier completes a
 * second, distinct funnel. `duration_ms` runs from the moment the current tier was chosen; null
 * when that moment is unknown (a pre-tier backfilled worker). `question_count` is the tier's
 * VISIBLE question count for this worker, the same denominator the progress rail shows.
 */
export const ProfileTierCompletedPayload = z
  .object({
    worker_id: uuidSchema,
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    pack_id: z.string().min(1).max(64),
    pack_version: z.number().int().positive(),
    tier: z.enum(PROFILING_TIERS),
    duration_ms: z.number().int().nonnegative().nullable(),
    question_count: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileTierCompletedPayload = z.infer<typeof ProfileTierCompletedPayload>;

/**
 * ══ RÉSUMÉ IMPORT (ADR-0041) ═══════════════════════════════════════════════════════════════
 *
 * FOUR EVENTS, AND THE HARDEST RULE ON THEM IS WHAT THEY MAY NOT CARRY. The subject here is a
 * document holding a worker's name, address, email, every employer he has worked for and his
 * past salaries — and under ruling D6 we keep it permanently. So: no filename, no storage key,
 * no extracted value, no label, no model text. Ids, closed-set enums and counts only, and
 * `.strict()` on every one so a later field cannot quietly add them back.
 *
 * Note especially that `mime` is a CLOSED ENUM and not a free string. A client-supplied
 * content-type echoed onto the spine would be untrusted text in analytics; the value here is the
 * one read back from Storage object-info and narrowed to the four types D3 accepts.
 */

/**
 * A worker uploaded a résumé and we registered it. The bytes are stored; nothing is parsed yet.
 *
 * SEPARATE FROM `profile.resume_parsed` ON PURPOSE. Registration and extraction fail for
 * completely different reasons — a failed upload is a network or a bucket problem, a failed
 * parse is a document problem — and one event covering both would make "how many workers got
 * their file to us" unanswerable, which is the first number worth knowing about this feature.
 */
export const ProfileResumeImportedPayload = z
  .object({
    worker_id: uuidSchema,
    import_id: uuidSchema,
    /** Read back from Storage object-info at confirm — never the client's claim. */
    mime: z.enum(RESUME_UPLOAD_MIME_TYPES),
    /** Size in bytes. A magnitude, not content — it says nothing about who the worker is. */
    byte_size: z.number().int().positive(),
  })
  .strict();
export type ProfileResumeImportedPayload = z.infer<typeof ProfileResumeImportedPayload>;

/**
 * A résumé was read, and the worker was routed off the back of it.
 *
 * `route` and `form_kind` are here because the routing decision is otherwise unreproducible: it
 * is deterministic on inputs (the model's two labels, the pinned occupation) that are never
 * stored. Most declared roles have no form at all, so "how often did an import actually
 * reach one" is a real question about whether the feature earns its keep.
 *
 * `fields_extracted` vs `suggestions_offered` is deliberately two numbers. They differ by
 * everything the gates threw away, and a widening gap is the earliest signal that the prompt has
 * drifted — one number would hide exactly that.
 *
 * `degraded_posture` IS WHAT MAKES THOSE TWO NUMBERS READABLE (#1656). Without it, a
 * `fields_extracted: 0` on this event means BOTH "we read the worker's document and it said
 * nothing" and "no model call ever happened, because a spend cap, a provider cooldown, a cost
 * ceiling or the kill switch sent the router to the deterministic mock". Those are opposite
 * facts — one is a parser problem, the other is an ops posture with no parser involvement at
 * all — and averaging them makes the number RI-7 exists to move wrong in the direction that
 * flatters us. A log line cannot be aggregated into a funnel, so it is recorded here.
 */
export const ProfileResumeParsedPayload = z
  .object({
    worker_id: uuidSchema,
    import_id: uuidSchema,
    extraction_method: z.enum(RESUME_EXTRACTION_METHODS),
    route: z.enum(RESUME_IMPORT_ROUTES),
    /** Present only on the `form` route — see the table's `wri_form_kind_chk`. */
    form_kind: z.enum(TRADE_FORM_KINDS_ALL).nullable(),
    /** How many typed fields the model returned and the gates let through. */
    fields_extracted: z.number().int().nonnegative(),
    /** How many of those actually mapped onto a question this worker will be shown. */
    suggestions_offered: z.number().int().nonnegative(),
    /**
     * #1656 — the reason no real model call stood behind this parse, or `null` when one did.
     *
     * NULLABLE **AND** OPTIONAL, AND THE TWO SAY DIFFERENT THINGS. This payload is `.strict()`,
     * so the distinction is the whole reason both modifiers are here:
     *
     *   ABSENT  — emitted before #1656 shipped. Nobody looked, and nothing may be concluded.
     *             `.optional()` is what keeps those events valid when anything re-reads the
     *             spine (invariant #8 / CLAUDE.md §3: never break a shipped consumer). The
     *             `training_count` field above settled this exact question the same way.
     *   `null`  — we looked and the parse was NOT degraded. A recorded fact, and the vacuity
     *             guard for every query written against this field: the emit site always
     *             writes the key, so "healthy" is asserted rather than inferred from silence.
     *
     * Collapsing those into one absent-key state would recreate the conflation the field
     * exists to end — the same argument `worker_resume_import.fields_extracted` makes when it
     * insists NULL is not zero.
     *
     * A CLOSED SET, NEVER FREE TEXT, and ONE value rather than an array: the far side's two
     * codes are mutually exclusive by construction (`if not meta.real_call: ... elif not
     * meta.success: ...` around a single call). See {@link RESUME_DEGRADED_POSTURES}.
     *
     * NOT A FAILURE. A degraded posture still settles `parsed` and still routes (ruling D9);
     * `profile.resume_parse_failed` is where failures are counted, and it is not this.
     */
    degraded_posture: z.enum(RESUME_DEGRADED_POSTURES).nullable().optional(),
  })
  .strict();
export type ProfileResumeParsedPayload = z.infer<typeof ProfileResumeParsedPayload>;

/**
 * We could not read the document, and the worker was told so and sent on (ruling D9).
 *
 * THIS IS THE FEATURE'S QUALITY METRIC, not an error log. Ruling D3 accepts photographs of
 * printed sheets, so a meaningful share of these will be `ocr_below_floor` and that is the
 * number RI-7 exists to move. `extraction_method` is nullable because the commonest failures
 * happen BEFORE a method is chosen — an encrypted PDF never gets that far.
 */
export const ProfileResumeParseFailedPayload = z
  .object({
    worker_id: uuidSchema,
    import_id: uuidSchema,
    /** A closed reason. The model's own account of its failure is discarded unread. */
    reason: z.enum(RESUME_IMPORT_FAILURES),
    extraction_method: z.enum(RESUME_EXTRACTION_METHODS).nullable(),
  })
  .strict();
export type ProfileResumeParseFailedPayload = z.infer<typeof ProfileResumeParseFailedPayload>;

/**
 * The worker looked at what we read out of his résumé and CONFIRMED some of it.
 *
 * THE ONE EVENT THAT MEASURES RULING D2. Everything above counts what the machine did; this
 * counts what the worker agreed with, and the two are not the same fact. `offered` minus
 * `accepted` is the parser's error rate as judged by the only person qualified to judge it.
 *
 * It is also the guard against the failure D2 was written to prevent. Capability chips arrive
 * UNTICKED and a tick is the worker's own claim, so if acceptance ever ran near 100% that would
 * not be a triumph — it would be evidence that workers are tapping past the screen, and that the
 * suggestions have quietly become pre-ticked in effect if not in code.
 */
export const ProfileResumePrefillAppliedPayload = z
  .object({
    worker_id: uuidSchema,
    import_id: uuidSchema,
    /** Where he confirmed them — the trade form, or the chat's batch-confirm turn. */
    surface: z.enum(RESUME_IMPORT_ROUTES),
    /** How many suggestions he was shown. */
    offered: z.number().int().nonnegative(),
    /** How many he actually accepted. Never assumed equal to `offered`. */
    accepted: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileResumePrefillAppliedPayload = z.infer<typeof ProfileResumePrefillAppliedPayload>;

/**
 * The worker answered the "is this you?" turn over his résumé's Hinglish line.
 *
 * THE IDENTITY TWIN OF `profile.resume_prefill_applied`. That event counts what the
 * worker agreed with fact by fact; this counts whether he recognised the profile as
 * his at all — and the two are not the same funnel step. A "no" here retires the
 * import from the chat (the old batch-confirm is suppressed with it), so without
 * this event "how often does the summary misfire" would be unanswerable, which is
 * the one number the Hinglish line exists to move.
 *
 * Ids and a closed answer only — never the Hinglish line itself, which is
 * worker-derived free text and has no business on the spine.
 */
export const ProfileResumeIdentityAnsweredPayload = z
  .object({
    worker_id: uuidSchema,
    import_id: uuidSchema,
    /** His answer. `no` covers an explicit denial AND an unreadable reply (fail-closed). */
    answer: z.enum(["yes", "no"]),
  })
  .strict();
export type ProfileResumeIdentityAnsweredPayload = z.infer<
  typeof ProfileResumeIdentityAnsweredPayload
>;

/**
 * The worker answered "Aapki nayi jaankari se resume update kar doon?" at the end of an
 * interview (ADR-0043, ruling R3).
 *
 * THE ONLY RECORD OF THE CONSENT TO REGENERATE. A "yes" is what lets the system confirm the
 * profile this interview produces and generate a new résumé from it without the worker passing
 * through the preview screen, so the decision has to be on the spine rather than inferred from
 * the résumé that follows it: `resume.generated` says a résumé exists, not that the worker asked
 * for it. `offered` minus `yes` is also the one number that says whether the question is worth
 * asking.
 *
 * Ids and a closed answer only. `no` covers an explicit "Abhi nahi" AND an unreadable reply AND
 * a session that went idle on the question — fail-closed, because a regenerate is paid AI work
 * done in the worker's name.
 */
export const ProfileResumeUpdateAnsweredPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    answer: z.enum(["yes", "no"]),
  })
  .strict();
export type ProfileResumeUpdateAnsweredPayload = z.infer<typeof ProfileResumeUpdateAnsweredPayload>;

/**
 * ADR-0043 launch gate — ops queued a FAIL-CLOSED re-render of one résumé PDF that was rendered
 * BEFORE the worker's latest erasure (photo removed, photo hidden, WhatsApp number cleared), so it
 * may still carry what they erased. Before résumé history an erasure re-rendered only the current
 * PDF; the older ones became downloadable when the history list shipped. One event per résumé the
 * backfill enqueues: the audit record that the erasure reached that document.
 *
 * Ids only — never the photo, the number, or anything read off the PDF.
 */
export const ResumeErasureBackfillEnqueuedPayload = z
  .object({
    worker_id: uuidSchema,
    resume_id: uuidSchema,
  })
  .strict();
export type ResumeErasureBackfillEnqueuedPayload = z.infer<
  typeof ResumeErasureBackfillEnqueuedPayload
>;

/**
 * The identity "haan" applied the staged option mappings as form answers.
 *
 * THE ONE EVENT THAT MEASURES OWNER OVERRIDE B. Everything above counts what the
 * machine staged; this counts what the override wrote — and `applied` minus
 * `mapped` is the gap between "the document supported" and "the form accepted",
 * as judged by packs, gates and already-stored answers. A rising gap is the
 * earliest signal the mapping prompt has drifted or a pack has moved its options.
 *
 * COUNTS AND SLUGS ONLY. Never an answer, never a label: the answers are what a
 * model matched about a specific worker, and they have no business on the spine.
 */
export const ProfileResumeAutofillAppliedPayload = z
  .object({
    worker_id: uuidSchema,
    import_id: uuidSchema,
    /** The form whose questions were filled. Closed enabled kinds only. */
    form_kind: z.enum(TRADE_FORM_KINDS_ALL),
    /** How many mappings the import staged. */
    mapped: z.number().int().nonnegative(),
    /** How many became stored answers. Never assumed equal to `mapped`. */
    applied: z.number().int().nonnegative(),
    /** How many were skipped because the worker had already answered. D7, counted. */
    skipped_answered: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileResumeAutofillAppliedPayload = z.infer<
  typeof ProfileResumeAutofillAppliedPayload
>;

/**
 * ONE PHYSICAL SUBMISSION ARRIVED TWICE and the second copy was served from the reply cache
 * instead of being taken as a new answer (#931).
 *
 * WHY THIS NEEDS AN EVENT RATHER THAN THE LOG LINE IT REPLACES. A duplicate is structurally
 * invisible everywhere else: the orchestrator returns before the engine is consulted, so there is
 * no `chat_messages` row, no `chat.message_received`, and no counter anywhere that moves. The only
 * evidence today is one `retry storm absorbed` warn — and it fires on ONE of the three branches
 * that absorb a duplicate, into stdout, in a repo with no log shipping, retention or search. A log
 * line answers "did this session duplicate"; only a queryable event answers "is this getting
 * worse", which is the question a client-side retry defect is diagnosed by.
 *
 * IT IS ALSO THE ROLLOUT GATE for retiring the four reply-cache clocks (#931 step 4, deliberately
 * NOT done here). `absorbed_as` says which rule served each duplicate: `client_id` means the
 * client's own per-submission id decided it and no clock was consulted; `budget`, `storm` and
 * `stale` mean the server was still inferring intent from elapsed time because one of the two
 * sides carried no id. The clocks may only be retired once the last three go to zero in the field,
 * and `inbound_had_id` is what says whether that is because the app rolled out or because nothing
 * duplicated.
 *
 * BOUNDED BY THE IDEMPOTENCY KEY, not by sampling. The emitter keys on the submission id (or, with
 * no id, the rev the duplicate was read at), so a client posting one submission fifty times
 * collapses to ONE row — the volume ceiling is per duplicated SUBMISSION, not per POST.
 *
 * PII-FREE BY CONSTRUCTION, not by trust: two uuids, a pack-authored `^[a-z_]+$` key, two closed
 * enums and two bounded ints. Never the worker's words, never the reply, never the option labels —
 * the utterance lives in the transcript, which is the one place it belongs (§2). The submission id
 * itself is deliberately NOT a field: it is client-supplied, it is already persisted verbatim in
 * `events.idempotency_key`, and a payload field would be a second, unvalidated copy in the audit
 * spine. `.strict()` stops a later field arriving with the text beside them.
 */
export const ProfileSubmissionDuplicatedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    /**
     * The question that was on screen when the duplicate landed, or null when nothing was.
     *
     * Pack question keys are `^[a-z_]+$` by validator construction — the same field the warn log
     * this event supersedes already printed. A duplicate rate concentrating on one key is the
     * cheapest available signal that a question's affordance is making workers tap twice.
     */
    question_key: z
      .string()
      .min(1)
      .max(40)
      .regex(/^[a-z_]+$/)
      .nullable(),
    /**
     * WHICH RULE absorbed it — the one field step 4 is gated on.
     *
     * `client_id`: the inbound and the stamp carried the SAME client submission id. Certain, and
     * no clock was consulted.
     * `budget`: matched by hash inside the fresh window, served from the replay budget (a write).
     * `storm`: matched by hash with the budget already spent, inside the retry-storm floor.
     * `stale`: matched by hash out past the fresh window but inside the stale one (#869).
     */
    absorbed_as: z.enum(["client_id", "budget", "storm", "stale"]),
    /**
     * Whether the INBOUND carried a submission id at all — the unbiased rollout signal.
     *
     * Distinct from `absorbed_as === "client_id"`, and that difference is the point: a build that
     * sends an id still falls to a clock branch when the STAMP predates it (the deploy straddle,
     * and the chat/voice-form mix). Counting `absorbed_as` alone would read that as "the app has
     * not rolled out" forever after it has.
     */
    inbound_had_id: z.boolean(),
    /** How many times this stamp had already been replayed before this duplicate. */
    replays: z.number().int().nonnegative(),
    /** Milliseconds between the reply being stamped and this duplicate arriving. */
    elapsed_ms: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileSubmissionDuplicatedPayload = z.infer<typeof ProfileSubmissionDuplicatedPayload>;

// ---------------------------------------------------------------------------
// feedback.* — the worker addressing the platform in their own words (#997).
// ---------------------------------------------------------------------------

/**
 * A worker submitted free-text feedback from the app-wide Feedback button (#997).
 *
 * THE MESSAGE TEXT IS NEVER CARRIED, and this is the same ruling `job.search_performed` made
 * about the search term, for the same reason and with less room for argument: `message` is
 * unbounded worker free text, the worker is explicitly invited to say anything, and their own
 * name, phone number or employer is a LIKELY rather than an unlucky occurrence. The events
 * table is exactly where §2 forbids raw PII from landing. Hashing was rejected for the search
 * term because a short term is dictionary-reversible; here it is rejected for a simpler
 * reason — a hash of a paragraph answers no question anyone has.
 *
 * WHAT IS RECORDED INSTEAD is the SHAPE of the submission: which tag (if any), how long the
 * message was, which app build it came from, and the row id that lets an operator jump from
 * the spine to the admin screen where the words legitimately live. That answers the questions
 * this event exists for — "is feedback volume rising after that release?", "is one build
 * generating all the problem reports?" — without the spine ever holding what anyone wrote.
 *
 * `.strict()` is load-bearing here more than anywhere: a later field carrying the text is the
 * one mistake that would look exactly like a helpful improvement.
 *
 * ── `screen_context` — ADDED LATER, ADDITIVE, STILL v1 ───────────────────────────────────
 * The `AgencyInviteCreatedPayload` precedent (W1 added `medium` and `payload_keys`) is what says
 * a widening like this stays `version: 1`, and the registry entry does (invariant #8).
 * `.nullable().default(null)` is the shape — `chat_session_id` on
 * `AdminWorkerJourneyViewedPayload` uses the same one — so rows written before the widening
 * re-validate as `null` rather than as absent, and a consumer never has to tell "we did not know
 * the screen" from "this event predates the field".
 *
 * ⚠ WHERE THE PRECEDENT STOPS, because half of it does not transfer. `AgencyInviteCreatedPayload`
 * is a PLAIN `z.object`, so an optional addition there is compatible in BOTH directions: an old
 * consumer strips the unknown key. THIS payload is `.strict()`, so a consumer pinned to the
 * pre-widening schema REJECTS the whole event rather than ignoring the new field. Forward
 * compatibility here rests on there being no read-side parser today (`validateEvent` has no
 * consumer outside the emit path) — a fact, not a property of the shape, and the first replay or
 * projection written against a pinned schema must be given the widened one.
 *
 * WHY A SCREEN LABEL IS ALLOWED ON THE SPINE AT ALL, when the message is not. The value is one
 * of the 28 constants in `WORKER_APP_SCREEN_TEMPLATES` and can be nothing else, so it is a label
 * about WHICH SCREEN rather than a link to one job, one application or one worker — and it
 * carries no byte any caller chose. A concrete path would be an identifier and is refused.
 */
export const FeedbackSubmittedPayload = z
  .object({
    worker_id: uuidSchema,
    /** The `worker_feedback` row. An opaque uuid — the join from the spine to the words. */
    feedback_id: uuidSchema,
    /** The worker's optional tag. Null means they did not tag it — never coerced to "other". */
    category: z.enum(WORKER_FEEDBACK_CATEGORIES).nullable(),
    /** Characters in the trimmed message, as a coarse volume/effort signal. Never the text. */
    message_length: z.number().int().nonnegative(),
    /** `x-app-build` (#966): a commit SHA / build number, or null when absent or malformed. */
    app_build: z.string().min(1).max(WORKER_FEEDBACK_APP_BUILD_MAX).nullable(),
    /**
     * WHICH SCREEN of the worker app the feedback was about — one of `WORKER_APP_SCREEN_TEMPLATES`
     * — or null when the client sent nothing or sent something that matched no screen.
     *
     * MEMBERSHIP OF A CLOSED SET, WHICH IS STRUCTURAL IN THE WAY THE PREVIOUS REGEX WAS NOT.
     * This field used to be a bound plus a charset plus a denylist of id shapes, and the comment
     * here called that "structural" when it was not: a bound and a charset let a hostile client
     * put 128 characters of its choosing on the audit spine, and no structural rule can tell an
     * opaque token from a route word (`/u/dGVzdEBleGFtcGxlLmNvbQ` is base64url of an email
     * address and passed). `z.enum` over the app's own route table admits 28 values and nothing
     * else, so the strongest claim is now also the true one: NOTHING a caller composes can land
     * here.
     *
     * IT IS THE SPINE'S OWN REFUSAL, not belt-and-braces over the resolver. `resolveScreenTemplate`
     * cannot produce a non-member — the type system stops it — so this arm exists entirely for a
     * SECOND emitter added later without one, which must fail HERE rather than write an
     * identifier onto the audit trail. Failing closed is right for that caller and costs the
     * request-path caller nothing, because the request path cannot reach it.
     *
     * The bound and the charset are GONE rather than kept alongside: every member is 25
     * characters or fewer of `[a-z/:-]`, so re-asserting either would be a second mechanism
     * guarding a property this one already makes impossible to violate.
     */
    screen_context: z.enum(WORKER_APP_SCREEN_TEMPLATES).nullable().default(null),
    /**
     * HOW MANY IMAGES the worker attached (#1191) — 0 through {@link WORKER_FEEDBACK_ATTACHMENTS_MAX}.
     *
     * A COUNT, AND THE COUNT IS THE WHOLE OF IT. Not the object keys, not a signed url, not a
     * byte total, not a mime type — and that is the same ruling `message_length` records one
     * field above, applied to the other thing this row now holds. An attachment is a photograph
     * a worker took of what is in front of them (a payslip, a gate pass, a supervisor), so the
     * BYTES are personal data; the KEY is a live pointer at them, which is worse on a spine than
     * the bytes would be useless, because a key on the audit trail is a durable handle to a
     * private object that outlives every signed url minted for it. The paths stay in
     * `worker_feedback.attachment_paths`, behind the one audited admin surface.
     *
     * WHAT A COUNT IS FOR, since a field with no consumer should not be on the spine at all: it
     * answers "did the attach flow actually reach production?" and "are problem reports arriving
     * with evidence?" — the two questions #1191 exists to make answerable — and it answers them
     * without the spine holding anything a reader could dereference. It is also the only way to
     * see the shipped client's honest degradation: while the bucket is unset the mint 503s, the
     * app drops the image and submits the text anyway, so a run of `attachment_count: 0` from a
     * build that supports images is the signal that the bucket is still dormant.
     *
     * `.default(0)` FOR THE SAME REASON `screen_context` DEFAULTS TO NULL: every event written
     * before this widening re-validates as "no attachments" rather than as a missing key, so no
     * consumer ever has to tell "none were attached" from "this event predates the field". Still
     * v1 and additive — the `AgencyInviteCreatedPayload` precedent, with the same caveat the
     * `screen_context` note records about `.strict()` and a pinned read-side parser.
     *
     * ⚠ THE BOUND IS `nonnegative()` AND NOT `.max(WORKER_FEEDBACK_ATTACHMENTS_MAX)`, deliberately.
     * The cap is a PRODUCT rule enforced at the DTO, where exceeding it is a 400 and the worker
     * is told; here it would be a spine refusal, and a spine refusal on this event fails the
     * transaction that carries the worker's typed message. Raising the cap must never require
     * this file to be edited first.
     */
    attachment_count: z.number().int().nonnegative().default(0),
  })
  .strict();
export type FeedbackSubmittedPayload = z.infer<typeof FeedbackSubmittedPayload>;

// ---------------------------------------------------------------------------
// chat.companion_turn_served (ADR-0044)
// ---------------------------------------------------------------------------
/**
 * The post-completion Bada Bhai companion served one turn: the "ab tak kya hua" recap when the
 * tab opened, or the answer to a message. The funnel record for the feature — how often a
 * worker with a finished profile comes back to the chat, what they ask for, and what the recap
 * told them (how many jobs they had applied to, how many new jobs matched, which nudge line).
 *
 * COUNTS AND CLOSED SETS ONLY — NEVER WHAT WAS SAID. No reply text, no job id, no job title, no
 * trade label, no city, and nothing the worker typed: the companion's copy is reviewed constants
 * filled with integers, and the worker's words are classified into `intent` and discarded.
 *
 * NO JOB IDS, DELIBERATELY. A job the recap names is not an impression — `feed.shown(_v2)` is the
 * impression spine and ADR-0024 keeps chat renders off it — so the only job fact here is a count.
 *
 * NULLABLE COUNTS: a turn that did not need a fact (the résumé menu served verbatim, the
 * guarantee line) does not read it, and a read that failed is left out rather than recorded as
 * a false zero. `jobs_scope` says which: null = not read on this turn, `unavailable` = the read
 * failed, `no_skills` = nothing could be claimed as "for your profile". `new_jobs_count` is set
 * exactly when `jobs_scope` is `profile` (0 is a real, successful zero) — ONE encoding, enforced
 * by the refine below, so a reader can never mistake "no claim" for "no jobs".
 *
 * `day` is the UTC day bucket the tab-open dedupe key is built from (`WorkerActivePayload`
 * precedent) — never a timestamp finer than the envelope's own `occurred_at`.
 */
export const ChatCompanionTurnServedPayload = z
  .object({
    worker_id: uuidSchema,
    trigger: z.enum(COMPANION_TRIGGERS),
    intent: z.enum(COMPANION_INTENTS),
    applied_count: z.number().int().nonnegative().nullable(),
    new_jobs_count: z.number().int().nonnegative().nullable(),
    jobs_scope: z.enum(COMPANION_JOBS_SCOPES).nullable(),
    job_chips_count: z.number().int().nonnegative(),
    resume_source: resumeSource.nullable(),
    nudge: z.enum(COMPANION_NUDGES).nullable(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "day must be a UTC day bucket YYYY-MM-DD"),
  })
  .strict()
  .refine((v) => (v.jobs_scope === "profile") === (v.new_jobs_count !== null), {
    message:
      "new_jobs_count is set iff jobs_scope is 'profile' — null scope (not read), 'unavailable' " +
      "(read failed) and 'no_skills' (no claim) carry no count",
  });
export type ChatCompanionTurnServedPayload = z.infer<typeof ChatCompanionTurnServedPayload>;

// ---------------------------------------------------------------------------
// chat.companion_turn_served_v2 + chat.companion_edit_* (ADR-0046, Phase 1)
// ---------------------------------------------------------------------------
/**
 * A V2 COMPANION TURN (ADR-0046) — the v1 recap shape plus the router's own facts.
 *
 * WHY A NEW NAME AND NOT A MUTATION. `validateEvent` allows exactly one version per NAME, so
 * the alternative to `_v2` would be editing the shipped v1 payload in place, which invariant #8
 * forbids: an installed consumer reading v1 must keep parsing it. This is the
 * `feed.shown_v2` / `profile.viewed_v2` / `resume.edited_v2` pattern — same family, new
 * registry key, `version: 2`.
 *
 * WHAT IS ADDED, AND WHY THE SPINE NEEDS IT. `intent_source` says what chose the intent — a
 * deterministic task-chip tap (`v1_deterministic`), the abuse lexicon, the classifier, the
 * cool-down guard or the fail-closed path; `v2_intent` is the intent the turn was routed on (the
 * chip's, the lexicon's `faltu`, or the classifier's — recorded even below the confidence floor),
 * null on the guard and fail-closed paths; `confidence_bucket` is the coarse bucket, null unless
 * the classifier answered; `outcome` says what was actually delivered (served, a proposed card,
 * the phase-off line, clarify, …). A v1 resolver HIT is not a v2 turn and never lands here: it
 * keeps emitting v1's `chat.companion_turn_served`. `intent` keeps the v1 vocabulary and is
 * always `fallback` on this event ("no named v1 intent answered"). NOTHING HERE NAMES A WORKER'S
 * WORDS: the message text is classified and dropped, and every added field is an id, a count or
 * a closed enum.
 *
 * EVERY V1 FIELD IS RESTATED rather than shared: the v1 schema is a ZodEffects (its refine), so
 * `.extend` cannot reach it, and restating is what makes "v1 is untouched" a fact about the
 * source rather than a claim about it. The `new_jobs_count` ↔ `jobs_scope` refine is repeated
 * verbatim, so a reader cannot mistake "no claim" for "no jobs" on v2 either.
 */
export const ChatCompanionTurnServedV2Payload = z
  .object({
    worker_id: uuidSchema,
    trigger: z.enum(COMPANION_TRIGGERS),
    intent: z.enum(COMPANION_INTENTS),
    applied_count: z.number().int().nonnegative().nullable(),
    new_jobs_count: z.number().int().nonnegative().nullable(),
    jobs_scope: z.enum(COMPANION_JOBS_SCOPES).nullable(),
    job_chips_count: z.number().int().nonnegative(),
    resume_source: resumeSource.nullable(),
    nudge: z.enum(COMPANION_NUDGES).nullable(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "day must be a UTC day bucket YYYY-MM-DD"),
    /** Who chose the intent: a task-chip tap (`v1_deterministic`), the abuse lexicon, the classifier, a guard, fallback. */
    intent_source: z.enum(COMPANION_V2_INTENT_SOURCES),
    /** The intent the turn was routed on (chip / lexicon / classifier); null on the guard and fail-closed paths. */
    v2_intent: z.enum(COMPANION_V2_INTENTS).nullable(),
    /** Coarse confidence bucket; null unless the classifier answered. Never the raw score. */
    confidence_bucket: z.enum(COMPANION_V2_CONFIDENCE_BUCKETS).nullable(),
    /** What was delivered — a proposed card, the phase-off line, clarify, … (contracts §1). */
    outcome: z.enum(COMPANION_V2_OUTCOMES),
  })
  .strict()
  .refine((v) => (v.jobs_scope === "profile") === (v.new_jobs_count !== null), {
    message:
      "new_jobs_count is set iff jobs_scope is 'profile' — null scope (not read), 'unavailable' " +
      "(read failed) and 'no_skills' (no claim) carry no count",
  });
export type ChatCompanionTurnServedV2Payload = z.infer<typeof ChatCompanionTurnServedV2Payload>;

/**
 * THE COMPANION PROPOSED AN EDIT CARD (ADR-0046 O4/O5). Emitted when the card is stored in Redis
 * and served; `row_count`/`sections`/`dropped_count`/`unsupported` are the card's own shape,
 * never its values.
 *
 * `proposal_id` is the opaque id the worker's confirm/cancel routes address; it is a uuid the
 * API minted, never a DB row id and never derivable from the worker's text. `dropped_count` is
 * how many parsed rows failed deterministic validation (catalogue, op, ref, DTO, placeholder
 * token, skill floor, no-op); `unsupported` names only the CLOSED reasons (identity / contact /
 * other) — the asked-for values themselves never leave the request.
 *
 * NO VALUE BOUND ON `row_count`/`sections`, deliberately: `CHAT_COMPANION_V2_EDIT_MAX_ROWS` is a
 * product knob, and a spine refusal on this event must never be the thing that fails a turn whose
 * worker did nothing wrong. The bounds that matter are the `.min(1)` floors — a card exists only
 * when at least one row survived.
 */
export const ChatCompanionEditProposedPayload = z
  .object({
    proposal_id: uuidSchema,
    row_count: z.number().int().positive(),
    sections: z.array(z.enum(COMPANION_V2_EDIT_SECTIONS)).min(1),
    dropped_count: z.number().int().nonnegative(),
    unsupported: z.array(z.enum(COMPANION_V2_UNSUPPORTED_EDIT_TARGETS)),
  })
  .strict();
export type ChatCompanionEditProposedPayload = z.infer<typeof ChatCompanionEditProposedPayload>;

/**
 * THE WORKER TAPPED HAAN AND THE SELECTED ROWS APPLIED (ADR-0046 O4/O6).
 *
 * `applied_count` is POSITIVE: the route requires 1..3 ticked row ids, the card is applied in
 * ONE transaction or not at all, and a failure rolls back and serves the fallback line instead
 * of this event — so an emitted confirmed event always describes at least one written row.
 * `resume_regen` says how the post-apply regeneration ended: `queued`, refused by the daily cap
 * (`capped`), or `failed` — the last two still leave the edits written.
 */
export const ChatCompanionEditConfirmedPayload = z
  .object({
    proposal_id: uuidSchema,
    applied_count: z.number().int().positive(),
    sections: z.array(z.enum(COMPANION_V2_EDIT_SECTIONS)).min(1),
    resume_regen: z.enum(["queued", "capped", "failed"]),
  })
  .strict();
export type ChatCompanionEditConfirmedPayload = z.infer<typeof ChatCompanionEditConfirmedPayload>;

/**
 * THE CARD WAS DISMISSED WITHOUT WRITING (ADR-0046 O4). `worker` is the Nahi tap, `expired` is
 * the TTL passing, `stale` is the profile having changed under the card (the confirm route then
 * deletes the proposal and answers 409 {reason:"stale"}). Nothing was written in any of them.
 */
export const ChatCompanionEditCancelledPayload = z
  .object({
    proposal_id: uuidSchema,
    reason: z.enum(["worker", "expired", "stale"]),
  })
  .strict();
export type ChatCompanionEditCancelledPayload = z.infer<typeof ChatCompanionEditCancelledPayload>;

/**
 * A FALTU STRIKE WAS COUNTED (ADR-0046 P2, O11) — a count and whether THIS strike started the
 * cool-down. Emitted by the faltu handler once per counted strike, whether the intent came from
 * the abuse lexicon or the classifier.
 *
 * `strike_count` IS POSITIVE, AND THE FLOOR IS THE POINT: a Redis refusal counts NO strike (the
 * store fails open so a worker is never silenced by an outage), and that path emits nothing
 * rather than a fabricated zero — the same rule the cost recorder applies to absent metadata.
 *
 * THE MESSAGE IS NEVER NAMED, ECHOED OR SUMMARISED. The payload is one integer and one boolean;
 * the worker is the envelope's subject; `.strict()` keeps it that way. `cooldown_started` is
 * `false` when the counter crossed the threshold but the cool-down flag itself could not be
 * written — the two facts are independent, and reporting them as one would be a lie about the
 * other.
 */
export const ChatCompanionFaltuStrikePayload = z
  .object({
    strike_count: z.number().int().positive(),
    cooldown_started: z.boolean(),
  })
  .strict();
export type ChatCompanionFaltuStrikePayload = z.infer<typeof ChatCompanionFaltuStrikePayload>;

/**
 * A CAREER ANSWER WAS SERVED (ADR-0046 P3) — how it ended, and nothing the model wrote.
 *
 * `outcome` is the disposition: `answered` (the model's lines passed the API's deterministic
 * validator and were served), `refused` (the model chose one of the closed O10 topics and the
 * worker read the REVIEWED copy), `fallback` (unreachable, schema miss, or a validator
 * rejection — the worker read the fail-closed line). `refusal_topic` is set only for `refused`.
 * `turns_in_memory` is how much conversation the answer saw (0..6, O13) — a depth, not content.
 *
 * NEVER THE ANSWER, THE QUESTION OR THE WORKER'S WORDS. The model's lines reach a worker and a
 * trace, never this spine; `.strict()` keeps it that way.
 */
export const ChatCompanionCareerAnsweredPayload = z
  .object({
    outcome: z.enum(["answered", "refused", "fallback"]),
    refusal_topic: z.enum(COMPANION_V2_CAREER_REFUSAL_TOPICS).nullable(),
    turns_in_memory: z.number().int().min(0).max(6),
  })
  .strict();
export type ChatCompanionCareerAnsweredPayload = z.infer<typeof ChatCompanionCareerAnsweredPayload>;

// ── TD150 / WP8 — the versioned companions of the above, plus the rollback event ─────────────
//
// WHY EVERY CHANGE IS A NEW VERSION, NEVER A WIDENED ONE. `validateEvent` allows one version per
// NAME, so a changed payload is a new registry key (the house `_v2`/`_v3` pattern). v1 stays
// registered with its definition and its old emitter compatibility; consumers migrate at leisure.
// All payloads remain `.strict()`, counters/enums/ids only, and carry no worker text.

/**
 * THE V3 TURN (TD150). The v2 fields, with `intent_source` widened by `chip`: an exact
 * task-chip tap is its own value, and `v1_deterministic` means the other deterministic
 * pre-classifier routes (WP6's pending intent and edit pre-check). A NEW NAME
 * (`chat.companion_turn_served_v3`), so v2's five-value enum stays exactly as shipped.
 */
export const ChatCompanionTurnServedV3Payload = z
  .object({
    worker_id: uuidSchema,
    trigger: z.enum(COMPANION_TRIGGERS),
    intent: z.enum(COMPANION_INTENTS),
    applied_count: z.number().int().nonnegative().nullable(),
    new_jobs_count: z.number().int().nonnegative().nullable(),
    jobs_scope: z.enum(COMPANION_JOBS_SCOPES).nullable(),
    job_chips_count: z.number().int().nonnegative(),
    resume_source: resumeSource.nullable(),
    nudge: z.enum(COMPANION_NUDGES).nullable(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "day must be a UTC day bucket YYYY-MM-DD"),
    /** Who chose the intent: an exact chip tap (`chip`), the other deterministic routes, lexicon, classifier, guard, fallback. */
    intent_source: z.enum(COMPANION_V2_INTENT_SOURCES_V3),
    /** The intent the turn was routed on (chip / pending / pre-check / lexicon / classifier); null on the guard and fail-closed paths. */
    v2_intent: z.enum(COMPANION_V2_INTENTS).nullable(),
    /** Coarse confidence bucket; null unless the classifier answered. Never the raw score. */
    confidence_bucket: z.enum(COMPANION_V2_CONFIDENCE_BUCKETS).nullable(),
    /** What was delivered — a proposed card, the phase-off line, clarify, … (contracts §1). */
    outcome: z.enum(COMPANION_V2_OUTCOMES),
  })
  .strict()
  .refine((v) => (v.jobs_scope === "profile") === (v.new_jobs_count !== null), {
    message:
      "new_jobs_count is set iff jobs_scope is 'profile' — null scope (not read), 'unavailable' " +
      "(read failed) and 'no_skills' (no claim) carry no count",
  });
export type ChatCompanionTurnServedV3Payload = z.infer<typeof ChatCompanionTurnServedV3Payload>;

/**
 * THE CARD WAS DISMISSED WITHOUT WRITING, v2 (TD150). The v1 reasons renamed into one closed
 * vocabulary, plus the one v1 could not express: `superseded` — a new proposal replaced the
 * worker's older open card (v1 had no reason for it, so the funnel's
 * proposed − confirmed − cancelled had a remainder). `worker` becomes `worker_declined`;
 * `expired` and `stale` keep their names.
 */
export const ChatCompanionEditCancelledV2Payload = z
  .object({
    proposal_id: uuidSchema,
    reason: z.enum(["worker_declined", "expired", "stale", "superseded"]),
  })
  .strict();
export type ChatCompanionEditCancelledV2Payload = z.infer<
  typeof ChatCompanionEditCancelledV2Payload
>;

/**
 * THE WORKER TAPPED HAAN AND THE SELECTED ROWS APPLIED, v2 (TD150). v1's fields, with the
 * consent case named honestly: `resume_regen` gains `skipped_no_consent` — the edits ARE written
 * but no regeneration was asked for, because the worker's consent does not name
 * `resume_generation`. v1 recorded this as `failed`, which made a deliberate skip look like a
 * defect.
 */
export const ChatCompanionEditConfirmedV2Payload = z
  .object({
    proposal_id: uuidSchema,
    applied_count: z.number().int().positive(),
    sections: z.array(z.enum(COMPANION_V2_EDIT_SECTIONS)).min(1),
    resume_regen: z.enum(["queued", "capped", "failed", "skipped_no_consent"]),
  })
  .strict();
export type ChatCompanionEditConfirmedV2Payload = z.infer<
  typeof ChatCompanionEditConfirmedV2Payload
>;

/**
 * A CONFIRM ROLLED BACK BEFORE ANYTHING WAS COMMITTED (TD150) — the writer transaction threw and
 * every staged write was undone; the card is still stored and served again, so the worker may tap
 * Haan once more. New in v1: v1 recorded only the turn event's `fallback` outcome and had no
 * dedicated event, so a rollback was invisible in the edit funnel.
 */
export const ChatCompanionEditRolledBackPayload = z
  .object({
    proposal_id: uuidSchema,
    row_count: z.number().int().positive(),
    sections: z.array(z.enum(COMPANION_V2_EDIT_SECTIONS)).min(1),
    reason: z.enum(["apply_failed"]),
  })
  .strict();
export type ChatCompanionEditRolledBackPayload = z.infer<typeof ChatCompanionEditRolledBackPayload>;

/**
 * A FALTU STRIKE WAS COUNTED, v2 (TD150) — v1's count and boolean, plus the idempotency key the
 * strike belongs to when the client sent one. Nullable because an older client sends none; the
 * replay cache already makes a RETRY one strike, and this key is what lets a duplicate that
 * arrives WHILE the first request still runs be recognised (the WP8 in-flight claim).
 */
export const ChatCompanionFaltuStrikeV2Payload = z
  .object({
    strike_count: z.number().int().positive(),
    cooldown_started: z.boolean(),
    submission_id: uuidSchema.nullable(),
  })
  .strict();
export type ChatCompanionFaltuStrikeV2Payload = z.infer<typeof ChatCompanionFaltuStrikeV2Payload>;

/**
 * A CAREER ANSWER WAS SERVED, v2 (TD150) — v1's disposition plus the submission id when the
 * client sent one (same contract as the faltu v2 above).
 */
export const ChatCompanionCareerAnsweredV2Payload = z
  .object({
    outcome: z.enum(["answered", "refused", "fallback"]),
    refusal_topic: z.enum(COMPANION_V2_CAREER_REFUSAL_TOPICS).nullable(),
    turns_in_memory: z.number().int().min(0).max(6),
    submission_id: uuidSchema.nullable(),
  })
  .strict();
export type ChatCompanionCareerAnsweredV2Payload = z.infer<
  typeof ChatCompanionCareerAnsweredV2Payload
>;

/**
 * THE V4 TURN (ADR-0055, #2275) — the Bada Bhai chat runs the profiling free chat's brain. The v3
 * fields, with `v2_intent` and `outcome` drawn from the WIDER v3 sets (`COMPANION_V3_INTENTS` adds
 * `download_resume`, `resume_menu`, `casual`, `off_limits`, `distress`; `COMPANION_V3_OUTCOMES`
 * adds `answered`, a model-written reply that passed the gate), plus what the brain decided:
 *
 *   - `free_category` — the free-chat classifier's category, recorded even below the floor; null
 *     unless that classifier answered (the v2 classifier, a chip, a guard, the word lists and the
 *     fail-closed path leave it null);
 *   - `resume_action` — on a `resume` category, what the message wanted (edit / new / download);
 *   - `refusal_topic` — the free-chat reply's (or the news model's) refusal topic, on `refused`;
 *   - `reply_language` — the language a model reply was ASKED for (null when none was asked);
 *   - `news_outcome` / `news_source_count` — on a turn that ran a live-news request (ADR-0054),
 *     what it ended in and how many "read more" tiles were served. The companion has no chat
 *     session, so `chat.free_chat_news_served` (whose session id is required) is never emitted
 *     for it: the news facts ride this event instead.
 *
 * A NEW NAME, so v3's shape stays exactly as shipped. Every v2 turn on BOTH paths (the brain, and
 * the v2 classifier under `CHAT_FREE_CHAT_DISABLED`) emits this from ADR-0055 on; v2 and v3 stay
 * registered and stop being emitted. Ids, counts and closed enums only — never the worker's words
 * or the model's — and `.strict()`, so a stray text field is rejected, not passed through.
 */
export const ChatCompanionTurnServedV4Payload = z
  .object({
    worker_id: uuidSchema,
    trigger: z.enum(COMPANION_TRIGGERS),
    intent: z.enum(COMPANION_INTENTS),
    applied_count: z.number().int().nonnegative().nullable(),
    new_jobs_count: z.number().int().nonnegative().nullable(),
    jobs_scope: z.enum(COMPANION_JOBS_SCOPES).nullable(),
    job_chips_count: z.number().int().nonnegative(),
    resume_source: resumeSource.nullable(),
    nudge: z.enum(COMPANION_NUDGES).nullable(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "day must be a UTC day bucket YYYY-MM-DD"),
    /** Who chose the intent: a chip tap, the other deterministic routes, a word list, a classifier, a guard, fallback. */
    intent_source: z.enum(COMPANION_V2_INTENT_SOURCES_V3),
    /** The intent the turn was routed on; null on the guard and fail-closed paths. */
    v2_intent: z.enum(COMPANION_V3_INTENTS).nullable(),
    /** Coarse confidence bucket; null unless a classifier answered. Never the raw score. */
    confidence_bucket: z.enum(COMPANION_V2_CONFIDENCE_BUCKETS).nullable(),
    /** What was delivered — a model answer, a proposed card, a fixed line, clarify, … */
    outcome: z.enum(COMPANION_V3_OUTCOMES),
    /** The free-chat classifier's category (ADR-0055); null unless that classifier answered. */
    free_category: z.enum(FREE_CHAT_CATEGORIES).nullable(),
    /** On a `resume` category, what the message wanted; null otherwise. */
    resume_action: z.enum(FREE_CHAT_RESUME_ACTIONS).nullable(),
    /** The free-chat refusal topic, set only on a `refused` turn. */
    refusal_topic: z.enum(FREE_CHAT_REFUSAL_TOPICS).nullable(),
    /** The language a model reply was asked to be written in; null when none was asked. */
    reply_language: z.enum(FREE_CHAT_REPLY_LANGUAGES).nullable(),
    /** What a live-news request ended in; null on a turn that ran none. */
    news_outcome: z.enum(FREE_CHAT_NEWS_OUTCOMES).nullable(),
    /** "Read more" tiles served — 1-3 on an answered news turn, 0 otherwise. */
    news_source_count: z.number().int().min(0).max(3),
  })
  .strict()
  .refine((v) => (v.jobs_scope === "profile") === (v.new_jobs_count !== null), {
    message:
      "new_jobs_count is set iff jobs_scope is 'profile' — null scope (not read), 'unavailable' " +
      "(read failed) and 'no_skills' (no claim) carry no count",
  })
  .refine((v) => v.free_category === null || v.confidence_bucket !== null, {
    message: "free_category is set only when the classifier answered (a confidence bucket)",
  })
  .refine((v) => v.resume_action === null || v.free_category === "resume", {
    message: "resume_action is set only on a 'resume' category",
  })
  .refine((v) => v.refusal_topic === null || v.outcome === "refused", {
    message: "refusal_topic is set only on a 'refused' turn",
  })
  .refine((v) => v.news_source_count > 0 === (v.news_outcome === "answered"), {
    message: "tiles are served exactly when the news request was 'answered'",
  })
  .refine((v) => v.news_outcome === null || v.reply_language !== null, {
    message: "a news request is always asked in the reply's language",
  });
export type ChatCompanionTurnServedV4Payload = z.infer<typeof ChatCompanionTurnServedV4Payload>;

// ── THE GENERAL ROAD (ADR-0045) ──────────────────────────────────────────────────────────────
//
// A chat worker whose role is OUTSIDE the 21 predefined roles runs role → skills and closes with a
// card to the offline general form. Five events make that funnel measurable end to end: which lane
// a session took, each answer at the skills gate, the handover, each of the form's own two
// questions, and the form's completion. PII-FREE BY CONSTRUCTION: ids, closed sets from
// `@badabhai/types` and counts — never a role label, a skill, the brief or anything else typed.
// `.strict()` on every one, so a later field cannot add a label back.

/**
 * THE LANE A CHAT SESSION SETTLED INTO once its role was known — once per armed session.
 *
 * `lane: skills` is the general road; `classic` is today's interview. `reason` is why, so a
 * mis-pin that keeps an outside worker on the classic lane shows up as a share of
 * `declared_role` rather than hiding inside it.
 */
export const ProfileProfilingLaneDecidedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    lane: z.enum(PROFILING_LANES),
    reason: z.enum(PROFILING_LANE_REASONS),
    /** Model-led turns Phase A spent before the lane was decided. */
    llm_led_turns: z.number().int().nonnegative(),
    /** Questions the model had asked by then. */
    asks: z.number().int().nonnegative(),
  })
  .strict()
  // THE LANE FOLLOWS FROM THE REASON. Only "outside the 21" puts a session on the skills lane;
  // every other reason is a classic outcome. Refused rather than recorded when they disagree.
  .refine((v) => (v.lane === "skills") === (v.reason === "outside_declared_roles"), {
    message: "lane 'skills' goes with reason 'outside_declared_roles' and nothing else",
  });
export type ProfileProfilingLaneDecidedPayload = z.infer<typeof ProfileProfilingLaneDecidedPayload>;

/**
 * ONE ANSWER AT THE SKILLS GATE ("Kya aur koi skill jodni hai?") — once per round.
 *
 * `reply` keeps `unclear` apart from `done` although both close the stage, so a rising share of
 * unreadable replies reads as the parser needing teaching rather than as workers finishing.
 */
export const ProfileSkillsGateAnsweredPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    /** Which time the gate was answered in this session, from 1. */
    round: z.number().int().min(1),
    reply: z.enum(SKILLS_GATE_REPLIES),
    /** Certified skills held when the gate was answered. */
    skills_count: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileSkillsGateAnsweredPayload = z.infer<typeof ProfileSkillsGateAnsweredPayload>;

/**
 * THE CHAT HANDED THE WORKER TO THE GENERAL FORM — once per session.
 *
 * NOT `profile.form_mode_entered`: that event's `form_kind` is the closed set of trade forms, and
 * widening it with a "general" member would leak into every reader of that set.
 */
export const ProfileGeneralFormModeEnteredPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    outcome: z.enum(SKILLS_STAGE_OUTCOMES),
    skills_count: z.number().int().nonnegative(),
    /** Questions the skills stage asked. */
    skills_asks: z.number().int().nonnegative(),
    /** Times the gate was served. */
    gate_rounds: z.number().int().nonnegative(),
    llm_led_turns: z.number().int().nonnegative(),
    /** Model-suggested skills the certifier refused — a count, never the phrases. */
    rejected_count: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileGeneralFormModeEnteredPayload = z.infer<
  typeof ProfileGeneralFormModeEnteredPayload
>;

/**
 * ONE OF THE GENERAL FORM'S OWN QUESTIONS WAS ANSWERED — per write.
 *
 * The form's other screens are the existing pages, which already emit their own events
 * (`worker.preferences_recorded`, `worker.employment_recorded`, `worker.qualifications_recorded`).
 * `chars` is the brief's LENGTH only — the text never leaves the worker's own row.
 */
export const ProfileGeneralFormAnsweredPayload = z
  .object({
    worker_id: uuidSchema,
    /** The handover session the form belongs to; null if it could not be read. */
    session_id: uuidSchema.nullable(),
    question_key: z.enum(GENERAL_FORM_QUESTION_KEYS),
    status: z.enum(GENERAL_FORM_ANSWER_STATUSES),
    /**
     * The yes/no to "Kya pehle kaam kiya hai?" — recorded HERE so a worker who leaves before the
     * brief still has it on the audit trail. Null for the brief.
     */
    value: z.enum(WORK_HISTORY_ANSWERS).nullable(),
    /** The brief's length when answered; null for every other answer. */
    chars: z
      .number()
      .int()
      .min(GENERAL_FORM_BRIEF_MIN_CHARS)
      .max(GENERAL_FORM_BRIEF_MAX_CHARS)
      .nullable(),
  })
  .strict()
  .refine(
    (v) => (v.chars !== null) === (v.question_key === "profile_brief" && v.status === "answered"),
    { message: "chars is set iff an answered profile_brief" },
  )
  .refine((v) => (v.value !== null) === (v.question_key === "has_work_history"), {
    message: "value is set iff has_work_history",
  });
export type ProfileGeneralFormAnsweredPayload = z.infer<typeof ProfileGeneralFormAnsweredPayload>;

/**
 * THE WORKER FINISHED THE GENERAL FORM — once per (worker, handover session).
 *
 * "Finished" is the brief settled (answered or declined): it is the form's last question. The
 * counts say what the résumé will actually carry, so an empty work history reads as one here
 * rather than as a missing section discovered on the PDF.
 */
export const ProfileGeneralFormCompletedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema.nullable(),
    brief: z.enum(GENERAL_FORM_ANSWER_STATUSES),
    has_work_history: z.enum(WORK_HISTORY_STATES),
    employments: z.number().int().nonnegative(),
    /** Employments carrying a start month — the ones the experience total can count. */
    employments_dated: z.number().int().nonnegative(),
    educations: z.number().int().nonnegative(),
    certificates: z.number().int().nonnegative(),
    trainings: z.number().int().nonnegative(),
    /** Availability & Terms keys stored for the worker. */
    terms_keys: z.number().int().nonnegative(),
  })
  .strict()
  .refine((v) => v.employments_dated <= v.employments, {
    message: "employments_dated cannot exceed employments",
  });
export type ProfileGeneralFormCompletedPayload = z.infer<typeof ProfileGeneralFormCompletedPayload>;

/**
 * E4 — the worker changed the VISIBILITY of his own supply: he set `wants` on one skill, or
 * turned every skill off in one call.
 *
 * `wants` is half of ADR-0036's visibility rule ("SHOW job TO worker IFF … AND
 * worker.wants[matched skill]"), so a change to it changes which postings can reach him — a
 * business action, and this is its audit record. The flip and the `job_reach` reconcile commit
 * in the same transaction at the write site; this event is emitted after it commits.
 *
 * `skill_id: null` IS THE CLEAR-ALL, not a missing value: the worker declined every
 * `worker_skill` row he held in one call (the E4 exit affordance). A non-null id is the
 * single-skill toggle, and `wants: true` is a row turned back on.
 *
 * PII-FREE BY CONSTRUCTION: an opaque worker uuid, a closed-vocabulary `mskill_*` id (or
 * null) and a boolean. No name, no phone, no free text — and deliberately NO count of who
 * could see him (`reached_postings` is absent): the spine needs to know what he chose, not
 * how wide the audience was. Strict, so nothing else can ride along.
 */
export const WorkerMatchSkillWantsSetPayload = z
  .object({
    worker_id: uuidSchema,
    /** The toggled skill, or null when this call cleared EVERY skill the worker held. */
    skill_id: matchSkillIdSchema.nullable(),
    /** The resulting state: false = declined/hidden, true = wanted again. */
    wants: z.boolean(),
  })
  .strict();
export type WorkerMatchSkillWantsSetPayload = z.infer<typeof WorkerMatchSkillWantsSetPayload>;

/**
 * ADR-0048 (#1858) — the four identity questions the onboarding chat asks a worker whose record
 * has a gap, in the order it asks them. A CLOSED set: the API's intake state machine is typed off
 * this tuple, so a fifth step cannot be served without widening the event first.
 */
export const IDENTITY_INTAKE_STEPS = ["first_name", "last_name", "state", "city"] as const;
export type IdentityIntakeStep = (typeof IDENTITY_INTAKE_STEPS)[number];

/** How one intake step settled: the worker answered it, or it was given up after two asks (D1). */
export const IDENTITY_INTAKE_OUTCOMES = ["answered", "skipped"] as const;
export type IdentityIntakeOutcome = (typeof IDENTITY_INTAKE_OUTCOMES)[number];

/**
 * ADR-0048 — one identity-intake step settled in the onboarding chat.
 *
 * THE PROVENANCE `worker.name_recorded` CANNOT CARRY. That event is `{ worker_id }` at v1 and says
 * only that a name landed; it cannot say the chat asked for it, which step, or that a worker was
 * asked twice and gave nothing. Widening it would mutate a shipped schema, so the funnel gets its
 * own event and the two state-change events are reused unchanged.
 *
 * IDS AND CLOSED ENUMS ONLY — never the name, the state or the city, and no free text of any kind.
 * `recognized` is the gazetteer verdict on a location answer (did the city resolve to a canonical
 * hub?) — the number that says how often the app's pickers are bypassed — and is null for a name
 * step and for any skipped step, where there is no value to judge.
 */
export const ProfileIdentityIntakeAnsweredPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    step: z.enum(IDENTITY_INTAKE_STEPS),
    outcome: z.enum(IDENTITY_INTAKE_OUTCOMES),
    recognized: z.boolean().nullable(),
  })
  .strict()
  .refine(
    (v) =>
      (v.recognized !== null) ===
      (v.outcome === "answered" && (v.step === "state" || v.step === "city")),
    { message: "recognized is set iff an answered state or city step" },
  );
export type ProfileIdentityIntakeAnsweredPayload = z.infer<
  typeof ProfileIdentityIntakeAnsweredPayload
>;

// ── ADR-0051 (#2027) — the profiling-stage free chat ─────────────────────────────────────────

/**
 * ONE FREE-CHAT TURN WAS SERVED in the profiling chat — what decided it and what it delivered.
 *
 * Emitted only for the turns the free chat answers itself: the greeting, the opener after
 * entering résumé mode, a free-mode reply, a résumé-mode deflection or clarify. A résumé-mode
 * message that passes through to the interview emits nothing here (the interview's own events
 * cover it).
 *
 * `mode` is the mode the turn was SERVED in (after any change on this turn). `category` is the
 * routed category (null for the greeting, the cool-down and an unavailable classifier).
 * `confidence_bucket` is set only when the classifier decided. `refusal_topic` only for
 * `refused`. `strike_count` only for a trash strike or the strike that started a cool-down.
 * `nudge` is true when the every-third-casual-reply résumé nudge line was added.
 *
 * NEVER THE WORKER'S WORDS OR THE MODEL'S. Ids, counts and closed enums only; `.strict()` keeps
 * it that way.
 */
export const ChatFreeChatTurnServedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    mode: z.enum(FREE_CHAT_MODES),
    category: z.enum(FREE_CHAT_CATEGORIES).nullable(),
    decided_by: z.enum(FREE_CHAT_DECIDED_BY),
    confidence_bucket: z.enum(COMPANION_V2_CONFIDENCE_BUCKETS).nullable(),
    outcome: z.enum(FREE_CHAT_OUTCOMES),
    refusal_topic: z.enum(FREE_CHAT_REFUSAL_TOPICS).nullable(),
    strike_count: z.number().int().positive().nullable(),
    cooldown_started: z.boolean(),
    nudge: z.boolean(),
    submission_id: uuidSchema.nullable(),
  })
  .strict()
  .refine((v) => (v.refusal_topic !== null) === (v.outcome === "refused"), {
    message: "refusal_topic is set iff outcome is 'refused'",
  })
  .refine((v) => v.confidence_bucket === null || v.decided_by === "classifier", {
    message: "confidence_bucket is set only when the classifier decided",
  })
  .refine((v) => !v.cooldown_started || v.strike_count !== null, {
    message: "a cool-down is started only by a counted strike",
  });
export type ChatFreeChatTurnServedPayload = z.infer<typeof ChatFreeChatTurnServedPayload>;

/**
 * A PROFILING SESSION CHANGED FREE-CHAT MODE (ADR-0051). `from` is null when a session with no
 * mode yet is stamped (an older client, a session in flight at deploy, a résumé-import opening).
 * Entering `resume` is the lock; it is released only when the session ends.
 */
export const ChatFreeChatModeChangedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    from: z.enum(FREE_CHAT_MODES).nullable(),
    to: z.enum(FREE_CHAT_MODES),
    trigger: z.enum(FREE_CHAT_MODE_TRIGGERS),
  })
  .strict()
  .refine((v) => v.from !== v.to, { message: "a mode change changes the mode" });
export type ChatFreeChatModeChangedPayload = z.infer<typeof ChatFreeChatModeChangedPayload>;

// ---------------------------------------------------------------------------
// ADR-0050 §9 — the agency-job V1 twin sync (#1957). NEW EVENT, v1. No existing schema is
// mutated: `job_posting.created` / `.updated` / `.closed` / `.paused` are deliberately NOT
// reused for twins — consumers read them as COMPANY-posting lifecycle (admin dashboard, posting
// counts), and `JobPostingClosedPayload.previous_status` admits only draft | open, so a twin
// closing from `paused` or `suspended` would not validate.
// ---------------------------------------------------------------------------

/** What one sync did to a twin. `refused` = the twin was driven to `paused` and cannot serve. */
export const AGENCY_TWIN_SYNC_OPERATIONS = [
  "created",
  "updated",
  "status_changed",
  "refused",
] as const;

/**
 * Why a twin may not serve (ADR-0050 §4.2 step 5, §7). `kill_switch` is the disarmed sync's one
 * action (AGENCY_TWIN_SYNC_ENABLED off). The other three fail closed on the source row.
 */
export const AGENCY_TWIN_REFUSED_REASONS = [
  "no_match_skills",
  "unknown_match_skill",
  "text_screen_failed",
  "kill_switch",
] as const;

/**
 * A system-owned agency-job TWIN changed, or was refused (ADR-0050 §9). Emitted once per sync
 * that WRITES a twin — an unchanged source writes nothing and emits nothing — inside the same
 * transaction as the write. `actor_type: system`, `subject_type: job_posting`, subject = twin id.
 *
 * IDS AND ENUMS ONLY (ADR-0050 §8): no free text, no `org_label`, no agency id — the agency's
 * `payer_id` is read by the V1 feed as an opaque interleave key and never enters a payload.
 * `changed_fields` reuses the posting's closed KEY enum, so it can never carry a value.
 * `refused_reason` is non-null exactly when `operation` is `refused`.
 */
export const JobPostingTwinSyncedPayload = z
  .object({
    job_posting_id: uuidSchema,
    source_job_id: uuidSchema,
    operation: z.enum(AGENCY_TWIN_SYNC_OPERATIONS),
    status: jobPostingStatus,
    changed_fields: z
      .array(z.enum(JOB_POSTING_CHANGED_FIELDS))
      .max(JOB_POSTING_CHANGED_FIELDS.length),
    refused_reason: z.enum(AGENCY_TWIN_REFUSED_REASONS).nullable(),
  })
  .strict()
  .refine((v) => (v.operation === "refused") === (v.refused_reason !== null), {
    message: "refused_reason is set exactly when operation is 'refused'",
  })
  .refine((v) => v.operation !== "refused" || v.status === "paused", {
    message: "a refused twin is paused",
  });
export type JobPostingTwinSyncedPayload = z.infer<typeof JobPostingTwinSyncedPayload>;

/**
 * ADR-0051 RELEASE 2 — ONE ROLLING-SUMMARY FOLD ENDED. Free-chat turns aged out of the reply's
 * recent-turn window were sent to the summarizer; `outcome` says whether a new summary was stored
 * (`updated`), the model's was refused by the API's validation (`rejected`, previous kept) or the
 * call produced none (`unavailable`, previous kept). `folded_lines` is how many transcript lines
 * the fold covered; `summary_chars` the stored summary's length, set only for `updated`.
 *
 * NEVER THE SUMMARY OR ANY TURN. Counts and a closed enum only; `.strict()` keeps it that way.
 */
export const ChatFreeChatSummaryUpdatedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    outcome: z.enum(FREE_CHAT_SUMMARY_OUTCOMES),
    folded_lines: z.number().int().nonnegative(),
    summary_chars: z.number().int().positive().nullable(),
  })
  .strict()
  .refine((v) => (v.summary_chars !== null) === (v.outcome === "updated"), {
    message: "summary_chars is set iff outcome is 'updated'",
  });
export type ChatFreeChatSummaryUpdatedPayload = z.infer<typeof ChatFreeChatSummaryUpdatedPayload>;

/**
 * #2297 (ADR-0056) — ONE ROLLING-SUMMARY FOLD OF THE BADA BHAI CHAT ENDED. Stored lines that aged
 * out of the reply's recent-turn window were sent to the summarizer (the same task and validation
 * as `chat.free_chat_summary_updated`): `outcome` says whether a new summary was stored
 * (`updated`), the model's was refused by the API's validation (`rejected`, previous kept) or
 * the call produced none (`unavailable`, previous kept). `folded_messages` is how many stored
 * lines the fold covered; `summary_chars` the stored summary's length, set only for `updated`.
 *
 * The companion has no chat session, so the worker is the subject and no session id rides it.
 * NEVER THE SUMMARY OR ANY LINE. Counts and a closed enum only; `.strict()` keeps it that way.
 */
export const ChatCompanionSummaryUpdatedPayload = z
  .object({
    worker_id: uuidSchema,
    outcome: z.enum(FREE_CHAT_SUMMARY_OUTCOMES),
    folded_messages: z.number().int().positive(),
    summary_chars: z.number().int().positive().nullable(),
  })
  .strict()
  .refine((v) => (v.summary_chars !== null) === (v.outcome === "updated"), {
    message: "summary_chars is set iff outcome is 'updated'",
  });
export type ChatCompanionSummaryUpdatedPayload = z.infer<typeof ChatCompanionSummaryUpdatedPayload>;

/**
 * ADR-0054 (#2127) — ONE LIVE-NEWS REQUEST ENDED. A casual or career reply refused on `news`, and
 * the free chat tried the searched answer instead. `outcome` is what the worker got: a summary
 * with "read more" tiles (`answered`), or a fixed line because the search found nothing
 * (`no_results`), the news model declined (`refused`), the API's validation threw the answer away
 * (`rejected`), no real answer came back (`unavailable`) or the daily cap was spent (`capped`).
 *
 * `kind` is set exactly for `answered`; `source_count` is the number of tiles served (1-3 for
 * `answered`, 0 otherwise); `search_count` is how many charged searches ran (null when no call was
 * made: `capped`); `daily_count` is the worker's paid news attempts today, counting this one when it
 * was paid (ADR-0054 R5 as revised; null when the cap store could not be read or the question was
 * never searched).
 *
 * NEVER THE QUESTION, THE ANSWER, A URL OR A TITLE. Counts and closed enums only; `.strict()`.
 */
export const ChatFreeChatNewsServedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    outcome: z.enum(FREE_CHAT_NEWS_OUTCOMES),
    kind: z.enum(FREE_CHAT_NEWS_KINDS).nullable(),
    search_count: z.number().int().min(0).max(3).nullable(),
    source_count: z.number().int().min(0).max(3),
    daily_count: z.number().int().nonnegative().nullable(),
    submission_id: uuidSchema.nullable(),
  })
  .strict()
  .refine((v) => (v.kind !== null) === (v.outcome === "answered"), {
    message: "kind is set exactly when outcome is 'answered'",
  })
  .refine((v) => v.source_count > 0 === (v.outcome === "answered"), {
    message: "tiles are served exactly when outcome is 'answered'",
  })
  .refine((v) => v.outcome !== "capped" || v.search_count === null, {
    message: "a capped request made no search",
  });
export type ChatFreeChatNewsServedPayload = z.infer<typeof ChatFreeChatNewsServedPayload>;

/**
 * OWNER RULING 2026-10-07 — A PAYER MOVED AN APPLICANT ON A POSTING'S PIPELINE BOARD (payer-web's
 * New / Shortlist / Passed), saved server-side in `payer_applicant_stages` (migration 0134).
 *
 * EMITTED ONLY FOR A PERSISTED REAL CHANGE, in the SAME transaction as the write, so the spine and
 * the board cannot disagree. Re-sending the stage already held (a retry, a double tap) writes
 * nothing and emits nothing — hence the refine: `stage` never equals `previous_stage`.
 * `previous_stage` is never null: an applicant nobody has moved is `new`.
 *
 * THE ACTOR IS THE SESSION PAYER (`actor_type: payer`, `actor_id` = the payer who moved the row),
 * the SUBJECT is the worker. No `payer_id` in the payload: the actor carries it, and ACCESS is
 * posting ownership, decided by the API — not a payer recorded here.
 *
 * IDS AND CLOSED ENUMS ONLY, `.strict()`: the posting kind (which table `posting_id` names) and
 * id, the worker id, two stages. Never a posting title, a note or anything a payer typed. BECAUSE
 * A SHIPPED PAYLOAD IS FROZEN, a new stage or posting kind is a new event version: both stages are
 * pinned to `APPLICANT_STAGES_V1`, and a move to or from `selected` / `hired` (#2747) is
 * `payer.applicant_stage_changed_v2`.
 */
export const PayerApplicantStageChangedPayload = z
  .object({
    posting_kind: z.enum(APPLICANT_POSTING_KINDS),
    posting_id: uuidSchema,
    worker_id: uuidSchema,
    stage: z.enum(APPLICANT_STAGES_V1),
    previous_stage: z.enum(APPLICANT_STAGES_V1),
  })
  .strict()
  .refine((v) => v.stage !== v.previous_stage, {
    message: "a stage change must change the stage (an unchanged stage emits nothing)",
  });
export type PayerApplicantStageChangedPayload = z.infer<typeof PayerApplicantStageChangedPayload>;

/**
 * #2747 item 7 (brief 4B.8) — `payer.applicant_stage_changed` VERSION 2: the same move, on the
 * board widened with the outcome stages `selected` and `hired`.
 *
 * WHICH VERSION A MOVE IS: v2 exactly when either stage is an outcome stage; a move between two
 * of the first three stages stays v1, byte for byte. So the two never report the same move, and
 * a reader of every stage change reads both names. Hence the second refine.
 *
 * Emitted, like v1, only for a persisted real change, in the same transaction as the write. The
 * same fields as v1 and the same rules: ids and closed enums only, `.strict()`, never a note.
 */
export const PayerApplicantStageChangedV2Payload = z
  .object({
    posting_kind: z.enum(APPLICANT_POSTING_KINDS),
    posting_id: uuidSchema,
    worker_id: uuidSchema,
    stage: z.enum(APPLICANT_STAGES),
    previous_stage: z.enum(APPLICANT_STAGES),
  })
  .strict()
  .refine((v) => v.stage !== v.previous_stage, {
    message: "a stage change must change the stage (an unchanged stage emits nothing)",
  })
  .refine(
    (v) =>
      (APPLICANT_OUTCOME_STAGES as readonly string[]).includes(v.stage) ||
      (APPLICANT_OUTCOME_STAGES as readonly string[]).includes(v.previous_stage),
    {
      message: "a move between the board's first three stages is payer.applicant_stage_changed v1",
    },
  );
export type PayerApplicantStageChangedV2Payload = z.infer<
  typeof PayerApplicantStageChangedV2Payload
>;

/**
 * ADR-0051 §11 (#2181, R41) — A WORKER ANSWERED "Kya aage ki saari baat {Language} mein karein?"
 * AND THE FREE CHAT'S HELD REPLY LANGUAGE CHANGED. After an explicit request ("marathi mai jawab
 * do", "reply in Tamil"), the worker either chose to keep that language for the whole chat, across
 * returns, until another request (`accepted`), or declined and went back to having each reply
 * follow the language of their own message (`declined`).
 *
 * `from` / `to` are the held language before and after; null means none is held, so each reply
 * follows the message (R40). An answer that changes nothing (accepting the language already held,
 * declining with none held) is not a change and emits nothing — hence the refine.
 *
 * NEVER THE WORKER'S WORDS. Ids and closed enums only; `.strict()` keeps it that way.
 */
export const ChatFreeChatLanguageChangedPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    from: z.enum(FREE_CHAT_REPLY_LANGUAGES).nullable(),
    to: z.enum(FREE_CHAT_REPLY_LANGUAGES).nullable(),
    trigger: z.enum(FREE_CHAT_LANGUAGE_TRIGGERS),
  })
  .strict()
  .refine((v) => v.from !== v.to, { message: "a language change changes the held language" })
  // R41: "Haan" keeps a language, so `accepted` always lands on one; "Nahi" returns to following each
  // message, so `declined` always lands on null.
  .refine((v) => (v.trigger === "accepted") === (v.to !== null), {
    message: "accepted sets a language (to non-null); declined clears it (to null)",
  });
export type ChatFreeChatLanguageChangedPayload = z.infer<typeof ChatFreeChatLanguageChangedPayload>;

// ── ADR-0057 (#2311) — the profiling turn, understood ─────────────────────────────────────────

/**
 * ONE TYPED PROFILING-CHAT MESSAGE WAS UNDERSTOOD — what `profiling_turn_understand` read it as and
 * what the API did with it. Emitted once per turn that got a REAL verdict, after the turn's write
 * wins; an unavailable call (mock, blocked, timeout, off-contract) emits nothing here — its spend
 * is on `ai.cost_recorded` and the turn ran exactly as today.
 *
 * `fills_proposed` is what the model offered after the ai-service's containment; `fills_applied`
 * is what the API wrote (empty fields only, ADR-0057 R4) and `fill_keys` names them — closed
 * catalogue keys, never values. `edits_proposed` counts changes asked of filled fields (the
 * Haan/Nahi gate is #2312). `bridge_served` and `pointer_served` say which lead-in lines the
 * worker read.
 *
 * NEVER THE WORKER'S WORDS OR THE MODEL'S. Ids, counts, closed enums and catalogue keys only;
 * `.strict()` keeps it that way.
 */
export const ProfilingTurnUnderstoodPayload = z
  .object({
    worker_id: uuidSchema,
    session_id: uuidSchema,
    intent: z.enum(PROFILING_TURN_INTENTS),
    confidence_bucket: z.enum(COMPANION_V2_CONFIDENCE_BUCKETS),
    fills_proposed: z.number().int().min(0).max(20),
    fills_applied: z.number().int().min(0).max(20),
    fill_keys: z.array(z.string().min(1).max(64)).max(20),
    edits_proposed: z.number().int().min(0).max(10),
    page_owned_mentions: z.number().int().min(0).max(16),
    bridge_served: z.boolean(),
    pointer_served: z.boolean(),
    submission_id: uuidSchema.nullable(),
  })
  .strict()
  .refine((v) => v.fills_applied <= v.fills_proposed, {
    message: "the API cannot apply more fills than the model proposed",
  })
  .refine((v) => v.fill_keys.length === v.fills_applied, {
    message: "fill_keys names exactly the applied fills",
  })
  .refine((v) => !v.pointer_served || v.page_owned_mentions > 0, {
    message: "the Profile-page pointer is served only for a page-owned mention",
  });
export type ProfilingTurnUnderstoodPayload = z.infer<typeof ProfilingTurnUnderstoodPayload>;

// ── ADR-0057 (#2312) — the Haan/Nahi gate on a filled field ───────────────────────────────────

/**
 * The fields every edit-gate event carries: whose interview, which proposal, which field, and
 * whether it was a change or a removal. ONE EVENT PER ROW of a proposal, so a count of
 * `field_key` is a count of fields, never of cards.
 *
 * `field_key` is a CLOSED catalogue key — a pack `question_key`, or `skills` / `experience` for
 * the two draft lists, or `role` for the trade — never a value. NEVER THE WORKER'S WORDS, THE OLD
 * VALUE OR THE NEW ONE (ADR-0057 §6): `.strict()` keeps it that way.
 */
const profilingFieldEditShape = {
  worker_id: uuidSchema,
  session_id: uuidSchema,
  proposal_id: uuidSchema,
  field_key: z.string().min(1).max(64),
  op: z.enum(PROFILING_EDIT_OPS),
  submission_id: uuidSchema.nullable(),
};

/** A change to a filled field was put to the worker as a Haan/Nahi confirmation. */
export const ProfilingFieldEditProposedPayload = z.object(profilingFieldEditShape).strict();
export type ProfilingFieldEditProposedPayload = z.infer<typeof ProfilingFieldEditProposedPayload>;

/** The worker said Haan, and the change was written. */
export const ProfilingFieldEditConfirmedPayload = z.object(profilingFieldEditShape).strict();
export type ProfilingFieldEditConfirmedPayload = z.infer<typeof ProfilingFieldEditConfirmedPayload>;

/**
 * The change was NOT written, and why: Nahi (`declined`), a typed message instead
 * (`lapsed`), the field moved beneath it (`stale`), or a change the chat does not make — the
 * trade — answered with the Profile-page pointer (`profile_page`, never put to the worker).
 */
export const ProfilingFieldEditCancelledPayload = z
  .object({ ...profilingFieldEditShape, reason: z.enum(PROFILING_EDIT_CANCEL_REASONS) })
  .strict();
export type ProfilingFieldEditCancelledPayload = z.infer<typeof ProfilingFieldEditCancelledPayload>;

/**
 * OWNER RULINGS 2026-11-03 (ADR-0040, phase E2) — A PAYER RAN ONE PAGE OF THE ALL-CANDIDATES
 * SEARCH (`POST /payer/candidates/search`): the payer-web "Candidates" tab and the payer app's Find
 * tab, company and agency alike. The durable read trail the payer applicant reads never had (they
 * are rate-limited but not audited); search volume and "searched and found nothing" are the
 * demand-side twin of the worker's `job.search_performed`.
 *
 * THE SHAPE OF THE SEARCH, NEVER WHO WAS SHOWN. No worker id — a page of masked candidates is not
 * a disclosure (identity costs an unlock, which is its own event) and not a feed impression (E2_BUILD:
 * never a reused `feed.shown`, which would pollute the LEARN corpus). No city, the same rule
 * `job.search_performed` follows for location values: which filters were engaged is recorded as
 * booleans. `skill_ids` ARE recorded: a closed `mskill_*` vocabulary, never free text, and the one
 * fact this event exists for ("which roles do payers look for?").
 *
 * Actor and subject are the acting payer login. `.strict()` keeps a later "helpful" field from
 * carrying a worker id or a value.
 */
export const PayerCandidateSearchPerformedPayload = z
  .object({
    skill_ids: z.array(z.string().regex(/^mskill_[a-z0-9_]+$/, "not a match skill id")).max(10),
    experience_filtered: z.boolean(),
    industry_filtered: z.boolean(),
    industry_experience_filtered: z.boolean(),
    city_filtered: z.boolean(),
    strict: z.boolean(),
    /** True for the first page of a search (no cursor) — the "searches" count, not page views. */
    first_page: z.boolean(),
    /** Rows on this page, and the three ADR-0040 counts the response carried. */
    result_count: z.number().int().nonnegative(),
    matched: z.number().int().nonnegative(),
    unrecorded: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
  })
  .strict();
export type PayerCandidateSearchPerformedPayload = z.infer<
  typeof PayerCandidateSearchPerformedPayload
>;

/**
 * #2838 (ADR-0064 §4) — the search-volume alert. A company's all-candidates search has shown
 * pre-pay facts (first name, trade, area, salary) for `distinct_workers` different workers today
 * (IST), reaching half of `cap` (`level: "half"`) or all of it (`level: "cap"`); past the cap the
 * facts read "not given". `pages` is the company's facts-on search pages today. Emitted at most
 * once per company per day per level. PII-FREE: the company's anchor id (`payer_id`, the tenant
 * key), the day and counts; never a worker id or a filter value.
 */
export const PayerCandidateSearchVolumeAlertPayload = z
  .object({
    payer_id: uuidSchema,
    level: z.enum(["half", "cap"]),
    day: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
    cap: z.number().int().positive(),
    distinct_workers: z.number().int().nonnegative(),
    pages: z.number().int().nonnegative(),
  })
  .strict();
export type PayerCandidateSearchVolumeAlertPayload = z.infer<
  typeof PayerCandidateSearchVolumeAlertPayload
>;

/**
 * [B13] (#2567) — one AI task's fallback share crossed its threshold over the window.
 *
 * WHY A NEW NAME AND NOT A FLAG ON `ai.cost_recorded`. A cost row is a per-call fact;
 * this is an aggregate verdict ("profiling_chat_turn ran 80% mocked over the last 24h").
 * Counting it out of cost rows at read time answers "what happened" but leaves nothing
 * for an alert feed to pivot on, nothing to clear, and nothing to email about. The
 * `pace.ops_alert_raised` and `job_posting.reach_alert` precedents carry the same shape
 * (opaque ids + closed labels + counts) for the same reason.
 *
 * PII-FREE BY CONSTRUCTION: the task label, the window, integer counts and two 0..1
 * shares. No model name, no prompt, no worker, no reason text — the "why" is a count,
 * which is exactly what keeps this emailable.
 *
 * FALLBACK MEANS `real_call=false` ON `ai.cost_recorded` (see AiCostRecordedPayload):
 * the mock posture, a tripped spend cap, an unreachable ai-service. A total transport
 * failure that never reaches the recorder emits no cost row at all (the 16_OBSERVABILITY
 * gap), so this share UNDERSTATES fallback while that gap is open — a 0 here still
 * means "no RECORDED call fell back", never "every call went real".
 *
 * Actor is `system` (an automated evaluation, never an admin write — so the
 * reason-gated admin-write rule does not apply); subject is the aggregate `ai_job`
 * with a null id (no single job breached — the TASK did). v1.
 */
export const AiFallbackAlertRaisedPayload = z.object({
  task_type: aiTaskType,
  window_hours: z.number().int().positive(),
  total_calls: z.number().int().nonnegative(),
  fallback_calls: z.number().int().nonnegative(),
  fallback_share: z.number().min(0).max(1),
  threshold_share: z.number().min(0).max(1),
  min_calls: z.number().int().nonnegative(),
});
export type AiFallbackAlertRaisedPayload = z.infer<typeof AiFallbackAlertRaisedPayload>;

/**
 * [B13] (#2567) — the task named by an earlier `ai.fallback_alert_raised` recovered.
 *
 * Emitted when the same window that breached no longer does (share below the threshold,
 * or volume below the minimum). Carries the same shape as the raise so a consumer can
 * close the loop without re-querying. Same actor/subject/PII posture as the raise. v1.
 */
export const AiFallbackAlertClearedPayload = z.object({
  task_type: aiTaskType,
  window_hours: z.number().int().positive(),
  total_calls: z.number().int().nonnegative(),
  fallback_calls: z.number().int().nonnegative(),
  fallback_share: z.number().min(0).max(1),
  threshold_share: z.number().min(0).max(1),
  min_calls: z.number().int().nonnegative(),
});
export type AiFallbackAlertClearedPayload = z.infer<typeof AiFallbackAlertClearedPayload>;

// ---------------------------------------------------------------------------
// #2561 (B7) — ADMIN PROFILE CORRECTIONS. ADR-0062 §3.1/§3.9. Three value-free
// events; the corrected/previous VALUES live only in the encrypted envelope on
// `worker_admin_override`, and the written reason only on `audit_logs`.
// ---------------------------------------------------------------------------

/**
 * The CLOSED fact-key vocabulary (ADR-0062 §4). The same list is the table CHECK and the
 * API's `fact_key` enum; a key outside it cannot be stored, corrected or evented. `*`-marked
 * entries in the ADR are store names, not registry facts, and are included here verbatim.
 */
export const ADMIN_CORRECTION_FACT_KEYS = [
  "current_city",
  "preferred_locations",
  "trade",
  "role",
  "secondary_roles",
  "skills",
  "experience",
  "work_history",
  "education",
  "certifications",
  "training",
  "languages",
  "salary_expected",
  "salary_period",
  "availability",
  "shift",
  "relocation",
  "accommodation",
  "job_type",
  "work_types",
  "commute_max_km",
  "willing_to_travel",
  "documents_ready",
] as const;
export const AdminCorrectionFactKey = z.enum(ADMIN_CORRECTION_FACT_KEYS);
export type AdminCorrectionFactKey = z.infer<typeof AdminCorrectionFactKey>;

/** An admin corrected one fact. IDs + the closed fact key only; `.strict()`. */
export const AdminCandidateFieldCorrectedPayload = z
  .object({
    admin_id: uuidSchema,
    worker_id: uuidSchema,
    fact_key: AdminCorrectionFactKey,
    override_id: uuidSchema,
  })
  .strict();
export type AdminCandidateFieldCorrectedPayload = z.infer<
  typeof AdminCandidateFieldCorrectedPayload
>;

/** An admin reverted the live correction of one fact. */
export const AdminCandidateFieldRevertedPayload = z
  .object({
    admin_id: uuidSchema,
    worker_id: uuidSchema,
    fact_key: AdminCorrectionFactKey,
    override_id: uuidSchema,
  })
  .strict();
export type AdminCandidateFieldRevertedPayload = z.infer<typeof AdminCandidateFieldRevertedPayload>;

/** The worker's own explicit edit superseded an admin correction (owner ruling A1). */
export const WorkerAdminCorrectionSupersededPayload = z
  .object({
    worker_id: uuidSchema,
    fact_key: AdminCorrectionFactKey,
    override_id: uuidSchema,
  })
  .strict();
export type WorkerAdminCorrectionSupersededPayload = z.infer<
  typeof WorkerAdminCorrectionSupersededPayload
>;

// ---------------------------------------------------------------------------
// #2752 — the Campus link: a worker linked as an institute's student. IDS ONLY: never his
// name, phone, phone hash, student reference, course or branch. `worker_created` says whether
// the link created his BadaBhai row (no sign-in yet, status `pending`) or found one he made
// himself. `worker.created` is NOT emitted for a link-created row; it fires once, at his first
// worker-app sign-in.
// ---------------------------------------------------------------------------
export const InstituteCodeEnum = z.enum(["rvm"]);

export const WorkerInstituteLinkedPayload = z
  .object({
    worker_id: uuidSchema,
    institute_code: InstituteCodeEnum,
    worker_created: z.boolean(),
  })
  .strict();
export type WorkerInstituteLinkedPayload = z.infer<typeof WorkerInstituteLinkedPayload>;

// #2752 part C — the link ended: the institute told BadaBhai his consent is withdrawn or he asked
// to be deleted (`campus_request`), or a company's open re-read his consent and the institute no
// longer answered for him (`consent_not_confirmed`). IDS ONLY, like the linked event.
// `worker_deleted` says whether the link-created row (never used as a BadaBhai account) was
// erased with it, which only `campus_request` does; otherwise the row stays and only the copied
// facts go.
export const InstituteUnlinkReasonEnum = z.enum(["campus_request", "consent_not_confirmed"]);

export const WorkerInstituteUnlinkedPayload = z
  .object({
    worker_id: uuidSchema,
    institute_code: InstituteCodeEnum,
    reason: InstituteUnlinkReasonEnum,
    worker_deleted: z.boolean(),
  })
  .strict();
export type WorkerInstituteUnlinkedPayload = z.infer<typeof WorkerInstituteUnlinkedPayload>;

// #2752 item 10 — a named-company search grant: a company may find (and open) an institute
// student in its own search after BadaBhai read his own yes from the institute. IDS ONLY: never
// his name, phone, student reference, course, the consent ref or the Campus grant ref. One
// payload for both facts (granted, revoked); each is its own event name.
export const WorkerInstituteSearchGrantPayload = z
  .object({
    grant_id: uuidSchema,
    worker_id: uuidSchema,
    payer_id: uuidSchema,
    institute_code: InstituteCodeEnum,
  })
  .strict();
export type WorkerInstituteSearchGrantPayload = z.infer<typeof WorkerInstituteSearchGrantPayload>;

// #2752 part E — a student applied to a posting through Campus, or withdrew. IDS ONLY: never his
// name, phone, student reference or the Campus application id. `application_id` is the
// `applications` row the company sees (gone after a withdrawal, but its id is kept here);
// `institute_application_id` is the Campus record that outlives it. The apply also emits the
// existing `application.submitted` (source_surface `other`), so application counts include it.
export const WorkerInstituteApplicationPayload = z
  .object({
    institute_application_id: uuidSchema,
    application_id: uuidSchema,
    worker_id: uuidSchema,
    job_posting_id: uuidSchema,
    institute_code: InstituteCodeEnum,
  })
  .strict();
export type WorkerInstituteApplicationPayload = z.infer<typeof WorkerInstituteApplicationPayload>;

// #2752 item 5 — the placement team created a company on BadaBhai from Campus (status `pending`;
// its owner activates it by signing in with a code). Ids only: never its name or phone, and not
// the Campus staff reference (that is in `audit_logs`).
export const PayerInstituteCompanyCreatedPayload = z
  .object({
    payer_id: uuidSchema,
    institute_code: InstituteCodeEnum,
  })
  .strict();
export type PayerInstituteCompanyCreatedPayload = z.infer<
  typeof PayerInstituteCompanyCreatedPayload
>;

// ---------------------------------------------------------------------------
// #2746 — CAMPUS-DRIVE REQUESTS (`campus_drive_requests`). A company asks RVM's placement team for
// a campus drive; the team decides in BadaBhai Campus, which pulls the requests and posts each
// decision back; the company may cancel while the request is open. Each event is written in the
// same transaction as the row it describes.
//
// IDS, ENUMS AND DATES ONLY. The contact person's name and phone (encrypted on the row), the
// company's roles note and the placement team's reason are free text or personal data and never
// ride the spine: `has_roles_note` / `has_reason` say only whether one exists. `payer_id` is the
// company's tenant key (`PayerTenantScopeService`), `decided_by_ref` an opaque Campus staff uuid
// never resolved here, `campus_drive_ref` Campus's own id for its drive record.
// ---------------------------------------------------------------------------

/** A calendar date as Postgres `date` renders it (`YYYY-MM-DD`). */
const CampusDriveDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * A Campus staff reference as `cdr_refs_chk` stores it: the 8-4-4-4-12 hex LAYOUT, lower-cased by
 * the api, any version. Not `uuidSchema`, which checks RFC version bits and would refuse a staff id
 * Campus mints in another layout-valid form AFTER the row was written.
 */
const CampusDriveStaffRefSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/** Campus's drive id, in the charset `cdr_refs_chk` allows: it cannot hold a name or an email. */
const CampusDriveRefSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);

/** The states a request can be decided or cancelled FROM (`requested`, `scheduled`). */
const CampusDriveOpenStatusEnum = z.enum(["requested", "scheduled"]);

/**
 * #2746 — a company asked for a campus drive (`POST /payer/campus-drive-requests`). Emitted once
 * per row, in the create's transaction; a replay under the same `Idempotency-Key` writes no row and
 * emits nothing. `branch_ids` are RVM location ids (`[]` = any branch); `is_test` is the company's
 * `payers.is_test_account` as copied onto the row.
 */
export const CampusDriveRequestedPayload = z
  .object({
    campus_drive_request_id: uuidSchema,
    payer_id: uuidSchema,
    job_posting_id: uuidSchema.nullable(),
    branch_ids: z.array(z.number().int().positive()).max(50),
    preferred_from: CampusDriveDateSchema,
    preferred_to: CampusDriveDateSchema,
    openings: z.number().int().min(1).max(1000),
    has_roles_note: z.boolean(),
    is_test: z.boolean(),
  })
  .strict();
export type CampusDriveRequestedPayload = z.infer<typeof CampusDriveRequestedPayload>;

/**
 * #2746 — RVM's placement team decided a request (`POST drive-requests/:id/decision`, BadaBhai
 * Campus). Emitted once per decision that changed the row; a replay of the decision the row holds
 * changes nothing and emits nothing. `decided_at` is Campus's clock (the ordering key);
 * `scheduled_on` and `campus_drive_ref` are the drive's date and Campus's id for it after the
 * decision (both `null` on a decline, kept on a completion). A reschedule is `scheduled` from
 * `scheduled`.
 */
export const CampusDriveDecidedPayload = z
  .object({
    campus_drive_request_id: uuidSchema,
    payer_id: uuidSchema,
    decision: z.enum(["scheduled", "declined", "completed"]),
    previous_status: CampusDriveOpenStatusEnum,
    decided_by_ref: CampusDriveStaffRefSchema,
    decided_at: isoDateTimeSchema,
    scheduled_on: CampusDriveDateSchema.nullable(),
    campus_drive_ref: CampusDriveRefSchema.nullable(),
    has_reason: z.boolean(),
  })
  .strict();
export type CampusDriveDecidedPayload = z.infer<typeof CampusDriveDecidedPayload>;

/**
 * #2746 — the company cancelled its request (`POST /payer/campus-drive-requests/:id/cancel`), from
 * `requested` or `scheduled`. A repeat cancel changes nothing and emits nothing. Cancelling a
 * scheduled drive does not touch Campus's drive record: Campus reads the cancellation in its feed.
 */
export const CampusDriveCancelledPayload = z
  .object({
    campus_drive_request_id: uuidSchema,
    payer_id: uuidSchema,
    previous_status: CampusDriveOpenStatusEnum,
  })
  .strict();
export type CampusDriveCancelledPayload = z.infer<typeof CampusDriveCancelledPayload>;

/**
 * #2991 — an admin erased the contact person (name and phone) on one request, at the contact
 * person's own DPDP request (`POST /admin/campus-drive-requests/:id/erase-contact`). IDS ONLY: never
 * the erased name or phone, never the admin's reason (that is on the `audit_logs` row). Emitted once,
 * in the erasure's transaction; a repeat on an erased contact changes nothing and emits nothing.
 * Campus learns of it from its feed (`contact: null`), not from this event.
 */
export const CampusDriveContactErasedPayload = z
  .object({
    campus_drive_request_id: uuidSchema,
    payer_id: uuidSchema,
  })
  .strict();
export type CampusDriveContactErasedPayload = z.infer<typeof CampusDriveContactErasedPayload>;

// ---------------------------------------------------------------------------
// #2819 — DISPLAY PREFERENCES (`display_prefs`, migration 0165). One login chose a theme through
// its realm's `PATCH …/me/display-prefs`, while `THEME_ROLLOUT` was open for it. Written in the
// same transaction as the row.
//
// IDS AND ENUMS ONLY. `subject_id` is the login the realm's auth guard attached: `workers.id`,
// `payers.id` (the person, never the tenant key) or `admin_users.id`, per `subject_kind`.
// ---------------------------------------------------------------------------

const DisplayThemeEnum = z.enum(DISPLAY_THEMES);

/**
 * #2819 — a login's theme changed. ONE PER REAL CHANGE: `from` is the theme in force before (a
 * login with no stored row was on `light`), `to` the one now stored, and they always differ — the
 * same theme again writes nothing and emits nothing.
 */
export const DisplayPrefsChangedPayload = z
  .object({
    subject_kind: z.enum(DISPLAY_PREFS_SUBJECT_KINDS),
    subject_id: uuidSchema,
    from: DisplayThemeEnum,
    to: DisplayThemeEnum,
  })
  .strict()
  .refine((v) => v.from !== v.to, { message: "from and to must differ: a repeat emits nothing" });
export type DisplayPrefsChangedPayload = z.infer<typeof DisplayPrefsChangedPayload>;

// ---------------------------------------------------------------------------
// #2753 item 6 — LEAVE COMPANY SEARCH (`worker_search_exits`, migration 0169). A worker turned
// "companies can find me" off or back on, while `SEARCH_EXIT_ENABLED` was on. Written in the same
// transaction as the row.
//
// IDS AND CLOSED VALUES ONLY. His consent is not part of this event and is never changed by it:
// leaving search keeps every consent row as it was.
// ---------------------------------------------------------------------------

/**
 * Which surface made the change: `worker` (his own switch, `PUT /workers/me/search-visibility`) or
 * `monthly_check` (a later part: his "not now" on the monthly check). The same values as the
 * `worker_search_exits_via_chk` CHECK. A new value is a new event version.
 */
export const SEARCH_VISIBILITY_VIAS = ["worker", "monthly_check"] as const;
export type SearchVisibilityVia = (typeof SEARCH_VISIBILITY_VIAS)[number];

/**
 * #2753 item 6 — the worker left company search (`visible: false`) or came back to it
 * (`visible: true`). ONE PER REAL CHANGE: leaving again while out, or coming back while in, writes
 * nothing and emits nothing. The actor and the subject are the worker himself.
 */
export const WorkerSearchVisibilityChangedPayload = z
  .object({
    worker_id: uuidSchema,
    visible: z.boolean(),
    via: z.enum(SEARCH_VISIBILITY_VIAS),
  })
  .strict();
export type WorkerSearchVisibilityChangedPayload = z.infer<
  typeof WorkerSearchVisibilityChangedPayload
>;

// ---------------------------------------------------------------------------
// #2753 item 5 — THE MONTHLY "STILL LOOKING?" CHECK (`still_looking_checks`, migration 0173),
// while `STILL_LOOKING_CHECK_ENABLED` is on. The sweep opens a check (`prompted`) and the worker
// answers it with one tap (`answered`). Each event is written in the same transaction as its row.
//
// IDS AND CLOSED VALUES ONLY: the worker, the check and (answered) the closed answer. No name,
// phone, device, availability or company ever rides along.
// ---------------------------------------------------------------------------

/**
 * The worker's three answers: `yes` (still looking), `not_now` (not looking now) and `hired` (he
 * found work). The same values as the `still_looking_checks_answer_chk` CHECK. A new value is a
 * new event version.
 */
export const STILL_LOOKING_CHECK_ANSWERS = ["yes", "not_now", "hired"] as const;
export type StillLookingCheckAnswer = (typeof STILL_LOOKING_CHECK_ANSWERS)[number];

/**
 * #2753 item 5 — the sweep asked a worker "still looking?": one open check per worker, at most once
 * every STILL_LOOKING_EVERY_DAYS. ONE PER CHECK OPENED (the open-check unique index is the
 * guard, so two sweeps racing emit one). The actor is the system; the subject is the worker. Its
 * Alerts entry and (with STILL_LOOKING_PUSH_ENABLED) its push copy are the static template.
 */
export const WorkerStillLookingPromptedPayload = z
  .object({
    worker_id: uuidSchema,
    check_id: uuidSchema,
  })
  .strict();
export type WorkerStillLookingPromptedPayload = z.infer<typeof WorkerStillLookingPromptedPayload>;

/**
 * #2753 item 5 — the worker answered the check (an open one, or one opened by his answer from
 * Settings). ONE PER ANSWER STORED: repeating the answer he already gave writes nothing and emits
 * nothing. A `hired` is his own report (owner question 2 default); no hire record is confirmed by
 * it. The actor and the subject are the worker himself.
 */
export const WorkerStillLookingAnsweredPayload = z
  .object({
    worker_id: uuidSchema,
    check_id: uuidSchema,
    answer: z.enum(STILL_LOOKING_CHECK_ANSWERS),
  })
  .strict();
export type WorkerStillLookingAnsweredPayload = z.infer<typeof WorkerStillLookingAnsweredPayload>;

// #2753 item 9 — HIRE RECORDS (`hires`). One record per company, worker and posting, moved by the
// company's board (a move into or out of `hired`), the company's follow-up answer, the worker's own
// answer and the worker desk. Written in the same transaction as the row, while
// `HIRE_RECORDS_ENABLED` is on.
//
// IDS AND CLOSED VALUES ONLY: the record, the worker, the posting, the status it now holds and the
// source that moved it. Never a name, a phone, a title or a note, and never the company's tenant
// key (whoever acted rides the envelope).
// ---------------------------------------------------------------------------

/** The sources that confirm a hire: each one leaves the record `confirmed`. */
const HIRE_CONFIRMING_SOURCES: readonly string[] = [
  "company_mark",
  "company_answer",
  "desk_confirm",
];
/** The sources that take a hire back: each one leaves the record `rejected`. */
const HIRE_TAKE_BACK_SOURCES: readonly string[] = ["company_unmark", "desk_reject"];

/**
 * #2753 item 9 — a hire record changed. ONE PER REAL CHANGE: the record was created, its status
 * moved, or a source said "hired" for the first time. A repeat of a source already recorded writes
 * nothing and emits nothing.
 *
 * THE STATUS FOLLOWS THE SOURCE: a company mark, a company answer or a desk confirmation leaves it
 * `confirmed`; an undone mark or a desk rejection leaves it `rejected`; the worker's own answer
 * leaves it `reported`, or `confirmed` when it already was (owner question 2 default).
 */
export const HireRecordedPayload = z
  .object({
    hire_id: uuidSchema,
    worker_id: uuidSchema,
    posting_kind: z.enum(APPLICANT_POSTING_KINDS),
    posting_id: uuidSchema,
    status: z.enum(HIRE_STATUSES),
    source: z.enum(HIRE_RECORD_SOURCES),
  })
  .strict()
  .refine(
    (v) =>
      HIRE_CONFIRMING_SOURCES.includes(v.source)
        ? v.status === "confirmed"
        : HIRE_TAKE_BACK_SOURCES.includes(v.source)
          ? v.status === "rejected"
          : v.status !== "rejected",
    { message: "the status must be the one its source leaves the record in" },
  );
export type HireRecordedPayload = z.infer<typeof HireRecordedPayload>;

// ---------------------------------------------------------------------------
// #2753 item 11 — THE PAY-ON-JOINING PILOT'S HIRE RECORD (`pay_on_joining_hires`, migration 0171).
// An admin records each hire of the pilot by hand: the factory, the job, the worker, the partner,
// the joining date, the 30-day check, the fee and the invoice and payment dates. Nothing on it is
// automated: no invoice is raised, no money moves, no factory is chosen by code.
//
// IDS, PAISE INTEGERS AND CLOSED VALUES ONLY. The admin's `note` never rides the spine (only its
// KEY in `changed_fields`), and the record holds no name, phone or company name to leak. Dates stay
// on the row: the spine carries where the money STANDS (`payment_state`), not when.
// ---------------------------------------------------------------------------

/**
 * The fields an admin writes on a hire record, by KEY. `partner_share_percent` and
 * `partner_share_paise` are not among them: the server copies the one from the setting and
 * computes the other, so no client ever sends either.
 */
export const POJ_HIRE_FIELDS = [
  "factory_payer_id",
  "job_posting_id",
  "worker_id",
  "partner_payer_id",
  "joined_on",
  "stay_checked_on",
  "stayed_30_days",
  "fee_paise",
  "invoiced_on",
  "factory_paid_on",
  "partner_paid_on",
  "note",
] as const;
export type PojHireField = (typeof POJ_HIRE_FIELDS)[number];

/**
 * Where a hire's money stands, DERIVED from the recorded dates (never set directly):
 *   - `awaiting_factory` — the factory has not paid (`factory_paid_on` is empty);
 *   - `partner_due`      — the factory paid, a partner is owed a share above zero, and has not
 *                          been paid (the partner is paid when the factory pays);
 *   - `settled`          — the factory paid and no partner is owed anything more.
 */
export const POJ_PAYMENT_STATES = ["awaiting_factory", "partner_due", "settled"] as const;
export type PojPaymentState = (typeof POJ_PAYMENT_STATES)[number];

/** Which write recorded the hire: the first (`created`) or a later edit (`updated`). */
export const POJ_RECORD_CHANGES = ["created", "updated"] as const;
export type PojRecordChange = (typeof POJ_RECORD_CHANGES)[number];

/** An amount in integer paise: whole, never negative, never past a safe JavaScript integer. */
const PaiseSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * #2753 item 11 — an admin created or edited a pay-on-joining hire record. Emitted in the SAME
 * transaction as the row and its `audit_logs` row, once per real change (an edit that changes
 * nothing writes and emits nothing).
 *
 * `changed_fields` names the KEYS the write set (every key the admin supplied on `created`, the
 * keys whose value moved on `updated`), never a value. The record's ids, money and state ride
 * along as they stand AFTER the write, so a reader of the spine can total the pilot without the
 * table. The share is pinned to the server's arithmetic: floor(fee * percent / 100), in integers.
 */
export const PayOnJoiningRecordedPayload = z
  .object({
    hire_id: uuidSchema,
    change: z.enum(POJ_RECORD_CHANGES),
    changed_fields: z.array(z.enum(POJ_HIRE_FIELDS)).min(1).max(POJ_HIRE_FIELDS.length),
    factory_payer_id: uuidSchema,
    partner_payer_id: uuidSchema.nullable(),
    job_posting_id: uuidSchema.nullable(),
    worker_id: uuidSchema,
    fee_paise: PaiseSchema,
    partner_share_percent: z.number().int().min(0).max(100),
    partner_share_paise: PaiseSchema,
    stayed_30_days: z.boolean().nullable(),
    payment_state: z.enum(POJ_PAYMENT_STATES),
  })
  .strict()
  .refine((v) => new Set(v.changed_fields).size === v.changed_fields.length, {
    message: "changed_fields must not repeat a key",
  })
  .refine(
    (v) =>
      BigInt(v.partner_share_paise) ===
      (BigInt(v.fee_paise) * BigInt(v.partner_share_percent)) / 100n,
    { message: "partner_share_paise must be floor(fee_paise * partner_share_percent / 100)" },
  );
export type PayOnJoiningRecordedPayload = z.infer<typeof PayOnJoiningRecordedPayload>;

// ---------------------------------------------------------------------------
// #2755 item 2 — A TEST COMPANY, MARKED OR UNMARKED. `payers.is_test_account` (migration 0162) is
// the one company test marker: every company figure of the numbers screen leaves a marked company
// out, and the rows it creates copy the mark. Set by `PUT /admin/numbers/test-accounts/:payerId`
// (an admin) or by the `mark-synthetic-test-payers` backfill (no admin: `admin_id` null), cleared
// by `DELETE` on the same path. One event per REAL change: a re-mark or a second unmark writes
// nothing and emits nothing.
//
// IDS AND ONE CLOSED CODE ONLY, strict. The reason is a code, never text; no email, name or phone
// of the company ever rides along (the backfill reads the sign-in email in process and keeps it
// there).
// ---------------------------------------------------------------------------

/** Why a company is a test company. */
export const PAYER_TEST_ACCOUNT_REASONS = [
  // Its sign-in email is in the reserved synthetic domain (`isSyntheticPayerEmail`).
  "synthetic_sign_in",
  // A company the team runs for itself.
  "staff",
  // A rehearsal account of the company move (#2754).
  "rehearsal",
  // A pilot test account (#2754, the launch tests).
  "pilot_test",
] as const;
export const PayerTestAccountReason = z.enum(PAYER_TEST_ACCOUNT_REASONS);
export type PayerTestAccountReason = z.infer<typeof PayerTestAccountReason>;

export const AdminPayerTestAccountMarkedPayload = z
  .object({
    payer_id: uuidSchema,
    reason: PayerTestAccountReason,
    /** The admin who marked it; null when the backfill marked it. */
    admin_id: uuidSchema.nullable(),
  })
  .strict();
export type AdminPayerTestAccountMarkedPayload = z.infer<typeof AdminPayerTestAccountMarkedPayload>;

export const AdminPayerTestAccountUnmarkedPayload = z
  .object({
    payer_id: uuidSchema,
    admin_id: uuidSchema,
  })
  .strict();
export type AdminPayerTestAccountUnmarkedPayload = z.infer<
  typeof AdminPayerTestAccountUnmarkedPayload
>;

// ---------------------------------------------------------------------------
// #2755 item 8 — A CALL TO A COMPANY WHOSE CREDITS RAN OUT, LOGGED. The telecaller works the call
// list (`GET /admin/numbers/out-of-credits`) and records each call with
// `POST /admin/numbers/out-of-credits/:payerId/calls`; one `credit_call_log` row and this event are
// written in the same transaction, once per call (a retried POST carries the same Idempotency-Key,
// from which the row id is derived, and emits nothing again).
//
// IDS AND ONE CLOSED CODE ONLY, strict. The result is one of `CREDIT_CALL_RESULTS` (@badabhai/types),
// never text; no name, phone or note of the company ever rides along.
// ---------------------------------------------------------------------------

/** What a call came to (`CREDIT_CALL_RESULTS`). */
export const CreditCallResultSchema = z.enum(CREDIT_CALL_RESULTS);

export const AdminCreditCallLoggedPayload = z
  .object({
    /** The company called (its wallet key). */
    payer_id: uuidSchema,
    /** The `credit_call_log` row. */
    call_id: uuidSchema,
    /** The admin who logged the call. */
    admin_id: uuidSchema,
    result: CreditCallResultSchema,
  })
  .strict();
export type AdminCreditCallLoggedPayload = z.infer<typeof AdminCreditCallLoggedPayload>;

// ---------------------------------------------------------------------------
// #2755 item 9 — LAUNCH TEST A: a factory recorded by the desk, or its record changed
// (`POST` / `PATCH /admin/launch-tests/cohort`). The desk sends five worker profiles and a payment
// link to each factory by hand and records what it did and what the factory did back; nothing on
// the server sends, links or charges.
//
// IDS, COUNTS AND CLOSED CODES ONLY, strict. Never the factory's name or phone (both are ciphertext
// on the row), never the payment link's text, never a worker id (the shares are on the row, where
// a worker's erasure removes them; the spine is append-only).
// ---------------------------------------------------------------------------

/** The parts of a factory's record a change can touch (`admin.launch_test_factory_updated`). */
export const LAUNCH_TEST_FACTORY_FIELDS = [
  // The payment link's ref and its creation time.
  "payment_link",
  // The result, and when it paid.
  "result",
  // The factory's BadaBhai account.
  "payer",
  // The real paid order it paid with.
  "payment_order",
] as const;
export const LaunchTestFactoryField = z.enum(LAUNCH_TEST_FACTORY_FIELDS);
export type LaunchTestFactoryField = z.infer<typeof LaunchTestFactoryField>;

/** A factory recorded, with the profiles sent to it. */
export const AdminLaunchTestFactoryRecordedPayload = z
  .object({
    cohort_id: uuidSchema,
    /** The admin who recorded it (and sent the profiles). */
    admin_id: uuidSchema,
    /** How many worker profiles were sent: 1 to 5. */
    share_count: z.number().int().min(1).max(5),
    /** Whether a phone was recorded (the number itself never rides the spine). */
    has_phone: z.boolean(),
    /** The factory's BadaBhai account, when it has one. */
    payer_id: uuidSchema.nullable(),
  })
  .strict();
export type AdminLaunchTestFactoryRecordedPayload = z.infer<
  typeof AdminLaunchTestFactoryRecordedPayload
>;

/** A factory's record changed: which parts, and where they stand now. One per real change. */
export const AdminLaunchTestFactoryUpdatedPayload = z
  .object({
    cohort_id: uuidSchema,
    admin_id: uuidSchema,
    /** The parts that changed, each once. */
    changed: z
      .array(LaunchTestFactoryField)
      .min(1)
      .max(LAUNCH_TEST_FACTORY_FIELDS.length)
      .refine((fields) => new Set(fields).size === fields.length, {
        message: "each changed field is listed once",
      }),
    /** The result after the change. */
    result: z.enum(LAUNCH_TEST_RESULTS),
    payer_id: uuidSchema.nullable(),
    payment_order_id: uuidSchema.nullable(),
  })
  .strict();
export type AdminLaunchTestFactoryUpdatedPayload = z.infer<
  typeof AdminLaunchTestFactoryUpdatedPayload
>;

/**
 * #2887 — an admin turned ONE moved student's visibility on or off (`PUT
 * /admin/students/:workerId/visibility`). Written in the same transaction as the
 * `student_visibility` row change. On: he is an ordinary BadaBhai worker (matched, searchable);
 * off: out of matching and kept from companies by #2752's rules.
 *
 * FACELESS: the worker id and the new state. The admin is the event's actor; the reason lives on
 * the `audit_logs` row of the same transaction.
 */
export const AdminStudentVisibilityChangedPayload = z
  .object({
    worker_id: uuidSchema,
    visible: z.boolean(),
  })
  .strict();
export type AdminStudentVisibilityChangedPayload = z.infer<
  typeof AdminStudentVisibilityChangedPayload
>;

/** #2887 — how a bulk visibility change chose its students. */
export const STUDENT_VISIBILITY_SELECTORS = ["batch", "branch", "course"] as const;

/**
 * #2887 — an admin turned visibility on or off for MANY moved students at once (`POST
 * /admin/students/visibility`): one import run, one branch or one course. One event per call, in
 * the same transaction as the row changes.
 *
 * FACELESS: the selector kind, the import run's id (for `batch`, else null), the new state and how
 * many students changed. The branch or course name itself lives on the `audit_logs` row.
 */
export const AdminStudentVisibilityBulkChangedPayload = z
  .object({
    selector: z.enum(STUDENT_VISIBILITY_SELECTORS),
    batch_id: uuidSchema.nullable(),
    visible: z.boolean(),
    changed: z.number().int().min(0),
  })
  .strict()
  .refine((p) => (p.selector === "batch") === (p.batch_id !== null), {
    message: "batch_id is set exactly for the batch selector",
    path: ["batch_id"],
  });
export type AdminStudentVisibilityBulkChangedPayload = z.infer<
  typeof AdminStudentVisibilityBulkChangedPayload
>;

// ---------------------------------------------------------------------------
// MANAGED HIRING (#2751 items 4 to 13; brief section 2 and 4B.9). A company's prepaid order for one
// job: the desk finds workers who confirm by phone that they are interested. IDS, CLOSED CODES,
// INTEGERS AND TIMES ONLY: no company or worker detail, no price label, and never the staff note.
// Every state change is emitted in the transaction that made it, keyed on the order (and worker).
// ---------------------------------------------------------------------------

/** A company started a Managed Hiring checkout for one job (the order is `created`, unpaid). */
export const ManagedHiringOrderCreatedPayload = z
  .object({
    order_id: uuidSchema,
    payer_id: uuidSchema,
    job_posting_id: uuidSchema,
    payment_order_id: uuidSchema,
    tier: z.enum(MANAGED_HIRING_TIERS),
    /** The list price before GST, whole rupees. */
    price_inr: z.number().int().positive(),
    /** What the checkout charges, GST included, in paise. */
    total_paise: z.number().int().positive(),
  })
  .strict();
export type ManagedHiringOrderCreatedPayload = z.infer<typeof ManagedHiringOrderCreatedPayload>;

/** The order's payment was captured: the order is `active` and its clock stamped. */
export const ManagedHiringOrderActivatedPayload = z
  .object({
    order_id: uuidSchema,
    payer_id: uuidSchema,
    job_posting_id: uuidSchema,
    payment_order_id: uuidSchema,
    target_count: z.number().int().positive(),
    started_at: isoDateTimeSchema,
    due_at: isoDateTimeSchema,
    extended_until: isoDateTimeSchema,
  })
  .strict();
export type ManagedHiringOrderActivatedPayload = z.infer<typeof ManagedHiringOrderActivatedPayload>;

/** At the deadline fewer than the target had confirmed: the order is extended at no charge. */
export const ManagedHiringOrderExtendedPayload = z
  .object({
    order_id: uuidSchema,
    payer_id: uuidSchema,
    job_posting_id: uuidSchema,
    confirmed_count: z.number().int().min(0),
    target_count: z.number().int().positive(),
    extended_until: isoDateTimeSchema,
  })
  .strict();
export type ManagedHiringOrderExtendedPayload = z.infer<typeof ManagedHiringOrderExtendedPayload>;

/** Where the order met its target: at the deadline, or during the free extension. */
export const MANAGED_HIRING_MET_AT = ["deadline", "extension"] as const;

/** The order met its target (`confirmed_count` ≥ `target_count`). Not a hire. */
export const ManagedHiringOrderMetPayload = z
  .object({
    order_id: uuidSchema,
    payer_id: uuidSchema,
    job_posting_id: uuidSchema,
    confirmed_count: z.number().int().min(0),
    target_count: z.number().int().positive(),
    met_at: z.enum(MANAGED_HIRING_MET_AT),
  })
  .strict()
  .refine((p) => p.confirmed_count >= p.target_count, {
    message: "a met order has confirmed at least its target",
    path: ["confirmed_count"],
  });
export type ManagedHiringOrderMetPayload = z.infer<typeof ManagedHiringOrderMetPayload>;

/**
 * The free extension ended below target: the order is closed as not met. AN ADMIN ALERT (the
 * dashboard's breach counter); no automatic refund (owner, 2026-11-18, #2931).
 */
export const ManagedHiringOrderClosedUnmetPayload = z
  .object({
    order_id: uuidSchema,
    payer_id: uuidSchema,
    job_posting_id: uuidSchema,
    confirmed_count: z.number().int().min(0),
    target_count: z.number().int().positive(),
  })
  .strict()
  .refine((p) => p.confirmed_count < p.target_count, {
    message: "an unmet order confirmed fewer than its target",
    path: ["confirmed_count"],
  });
export type ManagedHiringOrderClosedUnmetPayload = z.infer<
  typeof ManagedHiringOrderClosedUnmetPayload
>;

/** Staff added a phone-confirmed worker to an order's tracker. Never the staff note. */
export const ManagedHiringInterestAddedPayload = z
  .object({
    order_id: uuidSchema,
    payer_id: uuidSchema,
    worker_id: uuidSchema,
    /** The tracker's count after the change. */
    confirmed_count: z.number().int().min(1),
  })
  .strict();
export type ManagedHiringInterestAddedPayload = z.infer<typeof ManagedHiringInterestAddedPayload>;

/** Staff removed a worker from an order's tracker. The reason lives on the audit row. */
export const ManagedHiringInterestRemovedPayload = z
  .object({
    order_id: uuidSchema,
    payer_id: uuidSchema,
    worker_id: uuidSchema,
    confirmed_count: z.number().int().min(0),
  })
  .strict();
export type ManagedHiringInterestRemovedPayload = z.infer<
  typeof ManagedHiringInterestRemovedPayload
>;

/**
 * A job above the largest tier (no checkout) asked for a call. AN ADMIN ALERT (the dashboard's
 * breach counter) and a row in the admin callback queue. Once per job.
 */
export const ManagedHiringCallbackRequestedPayload = z
  .object({
    request_id: uuidSchema,
    payer_id: uuidSchema,
    job_posting_id: uuidSchema,
    vacancy_band: z.enum(VACANCY_BANDS),
    reason: z.enum(MANAGED_HIRING_CALLBACK_REASONS),
  })
  .strict();
export type ManagedHiringCallbackRequestedPayload = z.infer<
  typeof ManagedHiringCallbackRequestedPayload
>;

/**
 * #2787 (parent #2754) — a company moved from BadaBhai Campus was sent its first sign-in message on
 * one channel. Once per company per channel, ever (the import's send log is unique on both).
 * PII-FREE: the company's id, the channel, the import batch and whether the message told the
 * company to sign in by SMS code (a proven phone) or by email code. Never the address, the number or
 * the text.
 */
export const PayerMoveNoticeSentPayload = z
  .object({
    payer_id: uuidSchema,
    batch_id: uuidSchema,
    channel: z.enum(["email", "sms"]),
    sign_in_by: z.enum(["sms_code", "email_code"]),
  })
  .strict();
export type PayerMoveNoticeSentPayload = z.infer<typeof PayerMoveNoticeSentPayload>;

/**
 * #3002 — an admin switched one trade's release flags. The change's durable record: which trade
 * (`role_kind`, a `TradeFormKindName` — the same 63-kind shape the migration CHECKs, not a closed
 * enum here so a new kind never needs a payload version bump), the two flags AFTER the write, and
 * the admin who made it. A kind with no row reads as off, so turning a trade off is a row that
 * says false, never a deletion — and this event fires exactly then, one per REAL change.
 *
 * FACELESS: the role kind is trade policy (the same class as `campus_trades_set`'s closed set),
 * the flags are booleans, the admin id opaque. No reason text is recorded — the flags and the
 * admin are the complete record (there is no `audit_logs` row: its `entity_id` is uuid-only and
 * a trade is a slug, not a row id).
 */
export const TradeReleaseChangedPayload = z
  .object({
    /** The trade switched (`role_kind` value, `TradeFormKindName` shape). */
    role_kind: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_]{0,63}$/),
    /** After the write: may companies post this trade (#3005, #3006 read this). */
    posting_enabled: z.boolean(),
    /** After the write: is this trade's form live in the hand-over (#3014 reads this). */
    form_enabled: z.boolean(),
    /** The admin who switched it (`admin_users.id`). */
    updated_by_admin_id: uuidSchema,
  })
  .strict();
export type TradeReleaseChangedPayload = z.infer<typeof TradeReleaseChangedPayload>;

/**
 * #3048 — an admin changed one app and platform's release policy (`app_release_policy`): the
 * minimum supported build (a build below it gets 426 on every mutating route and the apps'
 * "Update required" page), the latest build (below it: a dismissible notice), the store link or
 * the copy key. The change's durable record: which app and platform, the OLD and NEW value of
 * both builds, the link and key after the write, and the admin who made it. One event per REAL
 * change.
 *
 * FACELESS: the app and platform are closed values, the builds integers, the store link a public
 * URL the owner typed, the admin id opaque. No reason text is recorded.
 */
const appBuildNumberSchema = z.number().int().min(0).max(2_147_483_647);
export const AppVersionPolicyChangedPayload = z
  .object({
    /** Which app: the worker app or the company (payer) app. */
    app: z.enum(["worker", "payer"]),
    /** Which platform's build line. */
    platform: z.enum(["android", "ios"]),
    /** The minimum supported build before the write. */
    old_min_supported_build: appBuildNumberSchema,
    /** The minimum supported build after the write (a build below it gets 426 on writes). */
    new_min_supported_build: appBuildNumberSchema,
    /** The latest build before the write. */
    old_latest_build: appBuildNumberSchema,
    /** The latest build after the write. */
    new_latest_build: appBuildNumberSchema,
    /** Where the update button goes, after the write (null: not set). */
    store_url: z
      .string()
      .max(512)
      .regex(/^https:\/\/\S+$/)
      .nullable(),
    /** The copy key the apps map to text, after the write. */
    message_key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    /** The admin who changed it (`admin_users.id`). */
    updated_by_admin_id: uuidSchema,
  })
  .strict();
export type AppVersionPolicyChangedPayload = z.infer<typeof AppVersionPolicyChangedPayload>;

/**
 * #3285 (owner rulings 17 Dec 2026) — the ways a job is put in front of workers or students that
 * the company-approval gate refuses while the company is not approved: the company's own publish
 * (draft → open, the payer PATCH), an admin's "Publish now" of a staff draft (#3266), the company's
 * resume (paused → open), an admin's resume, an agency job's create (it opens at once) and resume,
 * a Managed Hiring order (it sells reach on a live job), and the internal ops route's publish of a
 * company's draft (`PATCH /job-postings/:id`). Closed: a new way is a new version.
 */
export const COMPANY_APPROVAL_REFUSED_ACTIONS = [
  "company_publish",
  "staff_publish",
  "company_resume",
  "admin_resume",
  "agency_job_create",
  "agency_job_resume",
  "managed_hiring_order",
  "ops_publish",
] as const;
export type CompanyApprovalRefusedAction = (typeof COMPANY_APPROVAL_REFUSED_ACTIONS)[number];

/**
 * #3285 — a publish refused because the company is not approved by an admin
 * (`employer_profiles` / `agency_profiles.verification_status` is not `verified`; a company with no
 * profile row reads as `pending`). Emitted only while `COMPANY_APPROVAL_GATE_ENABLED` is on, and
 * before any write: nothing changed. The actor is whoever tried (the company login, or the admin).
 *
 * FACELESS: the company key, which kind of company, its approval state, what was tried and the job
 * it was tried on (null for an agency job's create, which has no id yet). Never a name or a value.
 */
export const PayerPublishRefusedUnapprovedPayload = z
  .object({
    payer_id: uuidSchema,
    company_kind: z.enum(["employer", "agency"]),
    verification_status: z.enum(["pending", "rejected", "suspended"]),
    action: z.enum(COMPANY_APPROVAL_REFUSED_ACTIONS),
    /** `job_posting` for a company posting, `job` for an agency job. */
    target_type: z.enum(["job_posting", "job"]),
    target_id: uuidSchema.nullable(),
  })
  .strict();
export type PayerPublishRefusedUnapprovedPayload = z.infer<
  typeof PayerPublishRefusedUnapprovedPayload
>;
