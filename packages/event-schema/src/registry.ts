import type { z } from "zod";
import type { EventDomain } from "./enums";
import * as p from "./payloads";

/**
 * The event registry is the single source of truth for every event the platform
 * may emit. Each entry pins the current schema `version` and the Zod `payload`
 * schema for that version.
 *
 * Versioning strategy (Phase 1): one current version per event name. When a
 * payload must change incompatibly, bump the version here and keep the old
 * schema available behind a versioned map (see `docs/decisions`). For now we
 * keep it intentionally simple.
 */
export interface EventDefinition<TPayload extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly version: number;
  readonly domain: EventDomain;
  readonly payload: TPayload;
}

export const EVENT_REGISTRY = {
  "worker.created": { version: 1, domain: "worker", payload: p.WorkerCreatedPayload },
  "worker.otp_requested": { version: 1, domain: "worker", payload: p.WorkerOtpRequestedPayload },
  "worker.otp_verified": { version: 1, domain: "worker", payload: p.WorkerOtpVerifiedPayload },
  // D-3 — a session minted via the GATED test-login seam (staging smoke / e2e only;
  // TEST_LOGIN_ENABLED, structurally impossible in production). Deliberately DISTINCT
  // from worker.otp_verified so a test mint is always distinguishable on the spine.
  "worker.test_login": { version: 1, domain: "worker", payload: p.WorkerTestLoginPayload },
  "worker.name_recorded": { version: 1, domain: "worker", payload: p.WorkerNameRecordedPayload },
  "worker.location_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerLocationRecordedPayload,
  },
  // ADR-0042 D9 / Layer A (a) — the optional WhatsApp number was set, replaced or cleared.
  // Payload is the resulting state only; the number itself never leaves the workers row.
  "worker.whatsapp_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerWhatsappRecordedPayload,
  },
  // ADR-0042 D9 / Layer A (b) — the worker's language rows were replaced. Counts only: the
  // languages themselves never reach the spine.
  "worker.languages_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerLanguagesRecordedPayload,
  },
  // ADR-0042 D9 / Layer A (e) — the worker's portfolio was replaced. Counts only: no captions,
  // no storage keys, no URLs.
  "worker.portfolio_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPortfolioRecordedPayload,
  },
  // ADR-0042 D9 / Layer A (f) - the worker's declared secondary occupations were replaced.
  // Counts only: no role ids.
  "worker.occupations_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerOccupationsRecordedPayload,
  },
  "worker.employment_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerEmploymentRecordedPayload,
  },
  // #1485 — the worker looked at a model's rewrite of one of his own free-text answers and said
  // which one prints. `own_words` is a refusal, and it is the ONLY mitigation the section-8
  // override in #1350 has on the fresher path: ADR-0039 records that no test can assert the absence
  // of a plausible-but-false sentence, so what is audited here is that he was able to say so.
  //
  // NOT more fields on `worker.employment_recorded`, which the #1354 route reuses for the same
  // decision about an employment. A fresher has no employment, and that payload counts them. v1.
  "worker.answer_text_source_set": {
    version: 1,
    domain: "worker",
    payload: p.WorkerAnswerTextSourceSetPayload,
  },
  "worker.preferences_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPreferencesRecordedPayload,
  },
  "worker.resume_prefs_updated": {
    version: 1,
    domain: "worker",
    payload: p.WorkerResumePrefsUpdatedPayload,
  },
  // #643 — the push-notification toggle. Emitted because the flag GATES the ADR-0034
  // fan-out (a material state change); the Alerts read watermark it ships alongside
  // emits nothing, being a read position rather than a business action (§1).
  "worker.notification_prefs_updated": {
    version: 1,
    domain: "worker",
    payload: p.WorkerNotificationPrefsUpdatedPayload,
  },
  // ADR-0032 — profile photo lifecycle. Payloads are worker_id ONLY (the photo is
  // PII at rest in Storage; keys/URLs never enter the event spine).
  "worker.photo_uploaded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPhotoUploadedPayload,
  },
  "worker.photo_removed": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPhotoRemovedPayload,
  },
  // ADR-0026 Phase 1 — opaque rotating-refresh-token reuse detection + logout-all.
  // PII-FREE: opaque worker/family ids + a count only (never the refresh token value
  // or its sha256, never a phone). Routine token rotation is NOT emitted (it is not a
  // material state change and would flood the events spine) — only the security-material
  // facts (a replayed used token, a full logout-all) are recorded. All v1.
  "worker.refresh_reuse_detected": {
    version: 1,
    domain: "worker",
    payload: p.WorkerRefreshReuseDetectedPayload,
  },
  "worker.logged_out_all": {
    version: 1,
    domain: "worker",
    payload: p.WorkerLoggedOutAllPayload,
  },
  // ADR-0026 Phase 2 — trusted-device binding. PII-FREE: opaque worker id + the device
  // ROW uuid ONLY (never the device_hash, the raw client device id, the push_token, or
  // platform/model/app_version). `device_registered` fires once per NEW device on a
  // fresh OTP login; `device_revoked` fires when a worker revokes a device. v1.
  "worker.device_registered": {
    version: 1,
    domain: "worker",
    payload: p.WorkerDeviceRegisteredPayload,
  },
  // ADR-0034 — worker push notifications. NOTE: these two must NEVER be added to
  // NOTIFICATION_TEMPLATES. A push emits an event; if that event were itself pushable
  // the fan-out would push -> emit -> push forever. A test pins the disjointness.
  "worker.push_sent": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPushSentPayload,
  },
  "worker.push_send_failed": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPushSendFailedPayload,
  },
  "worker.device_revoked": {
    version: 1,
    domain: "worker",
    payload: p.WorkerDeviceRevokedPayload,
  },
  // ADR-0026 Phase 3 — device-bound unlock PIN. PII-FREE: opaque worker id + the device
  // ROW uuid (the same handle the `device_*` events carry) + bounded ints/bools ONLY —
  // never the PIN, the pin_hash, the throttle state, the raw device fingerprint, or a
  // phone. `pin_set` fires on set/reset; `pin_verified`/`pin_verify_failed` on a verify;
  // `pin_locked` when a lockout cycle escalates (force_otp at the final cycle); `pin_reset`
  // on the OTP-gated reset. All v1.
  "worker.pin_set": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPinSetPayload,
  },
  "worker.pin_verified": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPinVerifiedPayload,
  },
  "worker.pin_verify_failed": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPinVerifyFailedPayload,
  },
  "worker.pin_locked": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPinLockedPayload,
  },
  "worker.pin_reset": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPinResetPayload,
  },
  // ADR-0026 Phase 5 — DPDP worker-initiated account deletion. PII-FREE: opaque worker id +
  // non-negative counts/flags ONLY (sessions/devices revoked, storage objects deleted/failed,
  // had_pin). Never a phone, phone_hash, name, device hash, resume key, or OTP code. Emitted
  // AFTER the hard-delete (the actor_id is opaque, no FK to the gone row), so it is the durable
  // record of the erasure. v1.
  "worker.account_deleted": {
    version: 1,
    domain: "worker",
    payload: p.WorkerAccountDeletedPayload,
  },
  // ADR-0031 — 7-day deletion grace window (amends ADR-0026 Phase 5 D1/D2/D4). Confirm now
  // SCHEDULES the erasure instead of executing it: this event records the schedule (opaque
  // worker_id + the due timestamp — no PII). worker.account_deleted above remains the FINAL
  // erasure record, emitted by the sweep once the grace elapses. First *_scheduled/_cancelled
  // pair in the registry (paired-verb precedent: job_posting.paused/resumed). v1.
  "worker.deletion_scheduled": {
    version: 1,
    domain: "worker",
    payload: p.WorkerDeletionScheduledPayload,
  },
  // ADR-0031 — the worker cancelled the pending deletion during grace (explicit action only —
  // login never auto-cancels). Opaque worker_id only. v1.
  "worker.deletion_cancelled": {
    version: 1,
    domain: "worker",
    payload: p.WorkerDeletionCancelledPayload,
  },
  // OTP-5 global daily SEND circuit-breaker breach (worker SMS path). AGGREGATE /
  // PII-free: channel/cap enums + integer limit + UTC-day string ONLY — no worker id,
  // phone, IP, or code. Emitted once per breach (the spend ceiling tripped).
  "worker.otp_send_cap_exceeded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerOtpSendCapExceededPayload,
  },
  // F4 (#168) — a REAL Fast2SMS send failed at the provider boundary (the only worker-OTP
  // send path). AGGREGATE / PII-free: provider literal + failure-kind enum ONLY — no phone,
  // no hash, no worker id, no code, no HTTP status, no free text. Ops watch: an elevated
  // rate = delivery degradation (see docs/observability-runbook.md §7).
  "worker.otp_send_failed": {
    version: 1,
    domain: "worker",
    payload: p.WorkerOtpSendFailedPayload,
  },

  "consent.accepted": { version: 1, domain: "consent", payload: p.ConsentAcceptedPayload },
  "consent.revoked": { version: 1, domain: "consent", payload: p.ConsentRevokedPayload },

  "chat.session_started": { version: 1, domain: "chat", payload: p.ChatSessionStartedPayload },
  "chat.message_received": { version: 1, domain: "chat", payload: p.ChatMessageReceivedPayload },
  "chat.message_sent": { version: 1, domain: "chat", payload: p.ChatMessageSentPayload },
  "chat.session_abandoned": {
    version: 1,
    domain: "chat",
    payload: p.ChatSessionAbandonedPayload,
  },

  "voice_note.uploaded": { version: 1, domain: "voice_note", payload: p.VoiceNoteUploadedPayload },
  "voice_note.transcription_requested": {
    version: 1,
    domain: "voice_note",
    payload: p.VoiceNoteTranscriptionRequestedPayload,
  },
  "voice_note.transcription_completed": {
    version: 1,
    domain: "voice_note",
    payload: p.VoiceNoteTranscriptionCompletedPayload,
  },
  "voice_note.transcription_failed": {
    version: 1,
    domain: "voice_note",
    payload: p.VoiceNoteTranscriptionFailedPayload,
  },

  "profile.extraction_requested": {
    version: 1,
    domain: "profile",
    payload: p.ProfileExtractionRequestedPayload,
  },
  "profile.extraction_completed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileExtractionCompletedPayload,
  },
  "profile.confirmed": { version: 1, domain: "profile", payload: p.ProfileConfirmedPayload },
  "profile.extraction_failed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileExtractionFailedPayload,
  },
  "profile.extraction_ready": {
    version: 1,
    domain: "profile",
    payload: p.ProfileExtractionReadyPayload,
  },

  "resume.generated": { version: 1, domain: "resume", payload: p.ResumeGeneratedPayload },
  "resume.downloaded": { version: 1, domain: "resume", payload: p.ResumeDownloadedPayload },
  "resume.regenerated": { version: 1, domain: "resume", payload: p.ResumeRegeneratedPayload },
  "resume.shared": { version: 1, domain: "resume", payload: p.ResumeSharedPayload },
  "resume.edited": { version: 1, domain: "resume", payload: p.ResumeEditedPayload },

  "interview_kit.render_completed": {
    version: 1,
    domain: "interview_kit",
    payload: p.InterviewKitRenderCompletedPayload,
  },
  "interview_kit.render_failed": {
    version: 1,
    domain: "interview_kit",
    payload: p.InterviewKitRenderFailedPayload,
  },
  "interview_kit.downloaded": {
    version: 1,
    domain: "interview_kit",
    payload: p.InterviewKitDownloadedPayload,
  },
  "interview_kit.ready_for_worker": {
    version: 1,
    domain: "interview_kit",
    payload: p.InterviewKitReadyForWorkerPayload,
  },

  "action.recorded": { version: 1, domain: "action", payload: p.ActionRecordedPayload },

  "ai.pseudonymization_started": {
    version: 1,
    domain: "ai",
    payload: p.AiPseudonymizationStartedPayload,
  },
  "ai.pseudonymization_completed": {
    version: 1,
    domain: "ai",
    payload: p.AiPseudonymizationCompletedPayload,
  },
  "ai.pseudonymization_failed": {
    version: 1,
    domain: "ai",
    payload: p.AiPseudonymizationFailedPayload,
  },
  "ai.llm_call_requested": { version: 1, domain: "ai", payload: p.AiLlmCallRequestedPayload },
  "ai.llm_call_completed": { version: 1, domain: "ai", payload: p.AiLlmCallCompletedPayload },
  "ai.llm_call_failed": { version: 1, domain: "ai", payload: p.AiLlmCallFailedPayload },
  "ai.cost_recorded": { version: 1, domain: "ai", payload: p.AiCostRecordedPayload },
  // B2 (#2555) — v1 plus the spend-time test-account flag. v1 rows stay valid and
  // stay read (every reader unions both names); only the recorder's output moves.
  "ai.cost_recorded_v2": { version: 2, domain: "ai", payload: p.AiCostRecordedV2Payload },
  "ai.spend_cap_exceeded": {
    version: 1,
    domain: "ai",
    payload: p.AiSpendCapExceededPayload,
  },
  "ai.job_completed": { version: 1, domain: "ai", payload: p.AiJobCompletedPayload },

  // Reach foundation (ADR-0005, TD8) — worker-side behavioural record for matching/
  // LEARN. Defined now; emitted when the Phase-2 feed surface ships. PII-free.
  "feed.shown": { version: 1, domain: "feed", payload: p.FeedShownPayload },
  // #822 — the discovery surface, distinct from the personalized feed above. Carries the
  // SHAPE of the search only; see the payload's note on why the query text never appears.
  "job.search_performed": {
    version: 1,
    domain: "feed",
    payload: p.JobSearchPerformedPayload,
  },
  "application.submitted": {
    version: 1,
    domain: "application",
    payload: p.ApplicationSubmittedPayload,
  },
  "application.skipped": {
    version: 1,
    domain: "application",
    payload: p.ApplicationSkippedPayload,
  },

  // Ops-created job postings (ADR-0012) — vacancy-banded, stored-only. PII-free:
  // ids/enums/booleans/field-key arrays only (org/role/location/description never
  // appear in a payload).
  "job_posting.created": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingCreatedPayload,
  },
  "job_posting.updated": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingUpdatedPayload,
  },
  "job_posting.closed": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingClosedPayload,
  },
  "job_posting.paused": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingPausedPayload,
  },
  "job_posting.resumed": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingResumedPayload,
  },
  // Ops trust review → the worker-visible "Verified job" badge. PII-free (id + enums). v1.
  "job_posting.verification_updated": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingVerificationUpdatedPayload,
  },

  // AI job-posting chat (ADR-0035) — the payer-facing conversational front door onto the
  // UNCHANGED job-posting create path. PII-FREE + `.strict()`: opaque session/payer/message
  // ids + the message-type enum only; never the payer's typed message, a draft field value,
  // or the payer's organisation name (never asked for — §Decision 3). `message_sent` covers
  // BOTH directions, discriminated by the ACTOR (payer vs ai_service). There is deliberately
  // NO publish event: publish reuses `job_posting.created` above, emitted by the existing
  // `createForPayer` — no second writer. All v1.
  "job_posting_chat.session_started": {
    version: 1,
    domain: "job_posting_chat",
    payload: p.JobPostingChatSessionStartedPayload,
  },
  "job_posting_chat.message_sent": {
    version: 1,
    domain: "job_posting_chat",
    payload: p.JobPostingChatMessageSentPayload,
  },
  "job_posting_chat.draft_ready": {
    version: 1,
    domain: "job_posting_chat",
    payload: p.JobPostingChatDraftReadyPayload,
  },
  // Contact Unlock + Reveal (ADR-0010, Stream A) — PII-FREE, ids/enums/counts only.
  // The revealed contact / proxy number / relay destination NEVER appears in any
  // payload (CLAUDE.md invariant 2; threat-model F-5). All v1.
  "unlock.requested": { version: 1, domain: "unlock", payload: p.UnlockRequestedPayload },
  "unlock.granted": { version: 1, domain: "unlock", payload: p.UnlockGrantedPayload },
  "unlock.denied": { version: 1, domain: "unlock", payload: p.UnlockDeniedPayload },
  "unlock.cap_exceeded": { version: 1, domain: "unlock", payload: p.UnlockCapExceededPayload },
  // #2750 item 6 — a credit-rules opening limit refused a new open (pilot companies). v1.
  "unlock.limit_reached": { version: 1, domain: "unlock", payload: p.UnlockLimitReachedPayload },
  // DV-04 — the company daily open limit refused a new open (every company). v1.
  "unlock.company_daily_limit_reached": {
    version: 1,
    domain: "unlock",
    payload: p.UnlockCompanyDailyLimitReachedPayload,
  },
  "contact.revealed": { version: 1, domain: "contact", payload: p.ContactRevealedPayload },
  "contact.viewed": { version: 1, domain: "contact", payload: p.ContactViewedPayload },
  "unlock.reopened": { version: 1, domain: "unlock", payload: p.UnlockReopenedPayload },
  // #2753 item 10 — the company follow-up answer (or the desk's not_reached) on an opened contact.
  // One per real change; ids + closed values only, strict. v1.
  "unlock.outcome_recorded": {
    version: 1,
    domain: "unlock",
    payload: p.UnlockOutcomeRecordedPayload,
  },
  "payment.authorized": { version: 1, domain: "payment", payload: p.PaymentAuthorizedPayload },
  "payment.captured": { version: 1, domain: "payment", payload: p.PaymentCapturedPayload },
  "payment.failed": { version: 1, domain: "payment", payload: p.PaymentFailedPayload },
  // #2749 hardening 5 — a capture whose amount is not the order total: nothing granted, the order
  // parked in `held` for ops. One per order; ids + paise + a closed reason, strict. v1.
  "payment.held": { version: 1, domain: "payment", payload: p.PaymentHeldPayload },
  // #2750 item 10 — an admin refund of a real paid pack, and its progress with Razorpay. v1.
  "payment.refund_requested": {
    version: 1,
    domain: "payment",
    payload: p.PaymentRefundRequestedPayload,
  },
  "payment.refund_status_changed": {
    version: 1,
    domain: "payment",
    payload: p.PaymentRefundStatusChangedPayload,
  },
  // #2749 part 4 — a captured real payment got no invoice (the credits were granted anyway), on the
  // settle's transaction, one per order. IDS AND A CLOSED REASON. v1.
  "payment.invoice_not_issued": {
    version: 1,
    domain: "payment",
    payload: p.PaymentInvoiceNotIssuedPayload,
  },
  // #2749 part 4 — a GST invoice issued in the settle's transaction (one per order), and a GST
  // credit note issued in the refund's transaction (one per refund). Each in its own new domain.
  // IDS, THE FINANCIAL YEAR AND PAISE; never a GSTIN, name or address. v1.
  "invoice.issued": {
    version: 1,
    domain: "invoice",
    payload: p.InvoiceIssuedPayload,
  },
  "credit_note.issued": {
    version: 1,
    domain: "credit_note",
    payload: p.CreditNoteIssuedPayload,
  },
  // #3223 — a payment receipt issued in the settle's transaction for a 0%-GST order (one per
  // order), and its miss. IDS, THE FINANCIAL YEAR AND PAISE; never a name, address or number. v1.
  "receipt.issued": {
    version: 1,
    domain: "receipt",
    payload: p.ReceiptIssuedPayload,
  },
  "payment.receipt_not_issued": {
    version: 1,
    domain: "payment",
    payload: p.PaymentReceiptNotIssuedPayload,
  },
  // #3227 — online interviews (Google Meet) with Campus students, and the student email they need.
  // IDS, CODES AND TIMES; never a Meet link, a recording link or an email. v1.
  "online_interview.scheduled": {
    version: 1,
    domain: "online_interview",
    payload: p.OnlineInterviewScheduledPayload,
  },
  "online_interview.cancelled": {
    version: 1,
    domain: "online_interview",
    payload: p.OnlineInterviewCancelledPayload,
  },
  "online_interview.recording_ready": {
    version: 1,
    domain: "online_interview",
    payload: p.OnlineInterviewRecordingReadyPayload,
  },
  "worker.institute_email_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerInstituteEmailRecordedPayload,
  },

  // Monetization + Pricing Engine (ADR-0013) — PII-FREE: ids + codes + enums + integer
  // ₹ amounts + counts only. `payment.*` above is reused for the money movement of every
  // paid product; these add the product-specific facts. Resume disclosure is FREE but
  // still recorded as a PII-disclosure FACT (no bytes/name/link). All v1.
  "job_posting.purchased": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingPurchasedPayload,
  },
  "job_posting.boosted": { version: 1, domain: "job_posting", payload: p.JobPostingBoostedPayload },
  "applicant.viewed": { version: 1, domain: "job_posting", payload: p.ApplicantViewedPayload },
  "resume.disclosed": { version: 1, domain: "resume", payload: p.ResumeDisclosedPayload },
  "coupon.redeemed": { version: 1, domain: "pricing", payload: p.CouponRedeemedPayload },
  "pricing.changed": { version: 1, domain: "pricing", payload: p.PricingChangedPayload },

  // Per-payer hiring capacity (ADR-0016) — PII-FREE & faceless (opaque payer_id, no FK).
  // `capacity.purchased` rides the payer-scoped `pricing_plan` subject (subject_id =
  // payer_id), matching the `coupon.redeemed` precedent. `posting_plan.paused/resumed`
  // are the plan serving-state machine (subject = the posting_plans row). All v1.
  "capacity.purchased": { version: 1, domain: "capacity", payload: p.CapacityPurchasedPayload },
  "posting_plan.paused": {
    version: 1,
    domain: "posting_plan",
    payload: p.PostingPlanPausedPayload,
  },
  "posting_plan.resumed": {
    version: 1,
    domain: "posting_plan",
    payload: p.PostingPlanResumedPayload,
  },
  // Quota top-up (B2): a paid applicant-visibility refill on an active plan (pricing engine).
  "posting_plan.quota_topped": {
    version: 1,
    domain: "posting_plan",
    payload: p.PostingPlanQuotaToppedPayload,
  },

  // WhatsApp invite funnel + re-engagement (ADR-0020). PII-FREE; mock provider in alpha.
  "invite.created": { version: 1, domain: "invite", payload: p.InviteCreatedPayload },
  "invite.clicked": { version: 1, domain: "invite", payload: p.InviteClickedPayload },
  "invite.accepted": { version: 1, domain: "invite", payload: p.InviteAcceptedPayload },
  // B4 — the install ACTUALLY attributed, plus WHICH leg of the post-Dynamic-Links chain
  // delivered it (app_link | install_referrer | custom_scheme | unknown). Emitted alongside
  // `*.accepted` on a SUCCESSFUL attribution only; ONE event serves both funnels
  // (`invite_kind` + the matching subject_type keep them distinguishable). PII-FREE: the
  // opaque ROW id — never the shareable code — plus two closed enums. v1.
  "invite.install": { version: 1, domain: "invite", payload: p.InviteInstallPayload },
  "messaging.requested": { version: 1, domain: "messaging", payload: p.MessagingRequestedPayload },
  "messaging.sent": { version: 1, domain: "messaging", payload: p.MessagingSentPayload },
  "messaging.suppressed": {
    version: 1,
    domain: "messaging",
    payload: p.MessagingSuppressedPayload,
  },
  "messaging.failed": { version: 1, domain: "messaging", payload: p.MessagingFailedPayload },

  // PACE supply-widening (ADR-0021) — deterministic widen waves + ops alert (the
  // "release waves" slice of ADR-0011's PACE triad). PII-FREE & faceless: opaque
  // job_id + widen-stage enum + supply counts + elapsed hours only; no LLM. v1.
  "pace.wave_widened": { version: 1, domain: "pace", payload: p.PaceWaveWidenedPayload },
  "pace.ops_alert_raised": { version: 1, domain: "pace", payload: p.PaceOpsAlertRaisedPayload },
  // Self-serve payer account auth (ADR-0019 Decision B — closes R16/LC-1/TD33). PII-FREE
  // & FACELESS: opaque payer_id + role/method enums + booleans ONLY (the payer's
  // email/phone/org-name live encrypted in `payers`, never in an event). The payer
  // analogue of the `worker.*` auth events. All v1.
  "payer.created": { version: 1, domain: "payer", payload: p.PayerCreatedPayload },
  "payer.login_requested": { version: 1, domain: "payer", payload: p.PayerLoginRequestedPayload },
  "payer.session_started": { version: 1, domain: "payer", payload: p.PayerSessionStartedPayload },
  // #2754 item 1 — a company signed in with an SMS code. v2 of the two login events above, with
  // `sms_otp` in the method set; every other method keeps emitting v1.
  "payer.login_requested_v2": {
    version: 2,
    domain: "payer",
    payload: p.PayerLoginRequestedV2Payload,
  },
  "payer.session_started_v2": {
    version: 2,
    domain: "payer",
    payload: p.PayerSessionStartedV2Payload,
  },
  // #2754 item 3 — a company proved the phone on its account (it now signs in by SMS code).
  // FACELESS: payer_id and the closed method only.
  "payer.phone_proven": { version: 1, domain: "payer", payload: p.PayerPhoneProvenPayload },
  // The test-login seam mints a session WITHOUT an OTP verification — a distinct event so a
  // synthetic session is never indistinguishable from a real login on the spine (Phase 2.1).
  "payer.test_login": { version: 1, domain: "payer", payload: p.PayerTestLoginPayload },
  // #2563 — the payer set their OWN password (Settings, or the forced change on first sign-in).
  // FACELESS: payer_id only. Admin issue/revoke are `admin.action_performed` codes instead.
  "payer.password_set": { version: 1, domain: "payer", payload: p.PayerPasswordSetPayload },
  // Payer LIFECYCLE transitions (ADR-0037): pending → active on first successful OTP
  // verification, and the admin suspend/reinstate pair. FACELESS: opaque payer_id + the
  // two closed status enums. These are additive and v1; `admin.action_performed` still
  // records the ADMIN's action separately (value-free), so an admin-driven transition
  // produces both — one says "an admin did a thing", this one says "the payer moved
  // from X to Y". All three share one payload shape.
  "payer.activated": { version: 1, domain: "payer", payload: p.PayerLifecycleTransitionPayload },
  "payer.suspended": { version: 1, domain: "payer", payload: p.PayerLifecycleTransitionPayload },
  "payer.reinstated": { version: 1, domain: "payer", payload: p.PayerLifecycleTransitionPayload },
  // The INVENTORY half of a suspension (ADR-0037 Decision 1). Emitted alongside — never
  // instead of — `payer.suspended`/`payer.reinstated`: the session freeze and the job
  // freeze are separate state changes on separate tables and either can move zero rows.
  // Counts only, so one admin click cannot emit hundreds of events. Both v1.
  "payer.inventory_suspended": {
    version: 1,
    domain: "payer",
    payload: p.PayerInventoryTransitionPayload,
  },
  "payer.inventory_reinstated": {
    version: 1,
    domain: "payer",
    payload: p.PayerInventoryTransitionPayload,
  },
  // ADR-0037 Decision 5 — a login code was reserved for a SUSPENDED account but not sent.
  // The only record of that attempt: the HTTP response stays neutral by design, and no
  // `payer.login_requested` is emitted because no code was actually delivered. v1.
  "payer.otp_suppressed": { version: 1, domain: "payer", payload: p.PayerOtpSuppressedPayload },
  // ADR-0037 Decision 6 — a captured payment was credited to a SUSPENDED payer. An ops
  // alert for Finance/Admin, NOT a rejection: the money is already taken and there is no
  // refund path, so the credit is applied and a human is told. The credits are unspendable
  // until reinstatement (PayerAuthGuard requires `active`). v1.
  "payer.suspended_payment_captured": {
    version: 1,
    domain: "payer",
    payload: p.PayerSuspendedPaymentCapturedPayload,
  },
  // A payer self-edited their own account on PATCH /payer/me (PROF-3). FACELESS:
  // opaque payer_id + the changed field KEYS (subset of {org_name, phone}) ONLY —
  // never the new org-name/phone VALUES (B-R2 PII lives encrypted in `payers`). v1.
  "payer.account_updated": {
    version: 1,
    domain: "payer",
    payload: p.PayerAccountUpdatedPayload,
  },
  // A payer erased their OWN account via the QA-only immediate seam
  // (`POST /payer/me/delete/immediate`). PII-free: opaque payer_id + counts/flags
  // only (see PayerAccountDeletedPayload). v1.
  "payer.account_deleted": {
    version: 1,
    domain: "payer",
    payload: p.PayerAccountDeletedPayload,
  },
  // #3180 (P-09) - payer self-serve deletion: scheduled (grace window starts) and cancelled
  // (during grace). PII-free: opaque payer id + due ISO instant only. v1.
  "payer.deletion_scheduled": {
    version: 1,
    domain: "payer",
    payload: p.PayerDeletionScheduledPayload,
  },
  "payer.deletion_cancelled": {
    version: 1,
    domain: "payer",
    payload: p.PayerDeletionCancelledPayload,
  },
  // Payer org membership lifecycle (ADR-0027 / B5). PII-FREE: opaque row/org/actor ids +
  // org_role enum only — the invitee email lives encrypted in `payer_members`, never here.
  "payer_member.invited": { version: 1, domain: "payer", payload: p.PayerMemberInvitedPayload },
  "payer_member.accepted": { version: 1, domain: "payer", payload: p.PayerMemberAcceptedPayload },
  "payer_member.removed": { version: 1, domain: "payer", payload: p.PayerMemberRemovedPayload },
  // OTP-5 global daily SEND circuit-breaker breach (payer email path). Same AGGREGATE /
  // PII-free shape as worker.otp_send_cap_exceeded (channel "payer_email") — no payer id,
  // email, IP, or code. Emitted once per breach; the HTTP response stays byte-identical
  // for a known vs unknown account (no enumeration oracle, XB-H).
  "payer.otp_send_cap_exceeded": {
    version: 1,
    domain: "payer",
    payload: p.PayerOtpSendCapExceededPayload,
  },
  // #2754 item 2 — the company sign-in SMS daily ceiling tripped. Same aggregate shape, no channel.
  "payer.sms_send_cap_exceeded": {
    version: 1,
    domain: "payer",
    payload: p.PayerSmsSendCapExceededPayload,
  },

  // The `jobs` ENTITY lifecycle (ADR-0022 Agency Supply Portal) — DISTINCT from
  // `job_posting.*` (ADR-0012, a different entity). PII-FREE: opaque ids + coarse
  // non-PII bands only; the PAYER is the actor, the `job` entity the subject. All v1.
  "job.created": { version: 1, domain: "job", payload: p.JobCreatedPayload },
  "job.updated": { version: 1, domain: "job", payload: p.JobUpdatedPayload },
  "job.closed": { version: 1, domain: "job", payload: p.JobClosedPayload },
  // Worker-facing notification events — per-worker feed, emitted at trigger points.
  "job.available": { version: 1, domain: "job", payload: p.NewJobAvailablePayload },

  "profile.viewed": { version: 1, domain: "profile", payload: p.ProfileViewedPayload },
  // E0 C-1 (owner ruling 2026-09-21, route ii-v2) — `profile.viewed` VERSION 2. The v1
  // entry above KEEPS its definition, unmodified, as history (invariant #8), exactly as
  // `feed.shown_v2` and `skill.phrase_unresolved_v2` do: `validateEvent` allows exactly
  // one version per NAME, so relaxing v1's REQUIRED `job_id` in place would invalidate
  // every shipped consumer that reads the field without a null check. v2's `job_id` is
  // OPTIONAL, which is what lets the unlock path — whose `unlocks.job_id` is nullable —
  // emit at all. Emitted from `UnlockService.requestUnlock` on a NEW grant only.
  "profile.viewed_v2": { version: 2, domain: "profile", payload: p.ProfileViewedV2Payload },
  // AGENCY supply-attribution funnel (ADR-0022) — the payer-axis sibling of `invite.*`.
  // PII-FREE: opaque ids + channel enum + optional non-PII campaign tag only.
  // `agency_invite.accepted` carries the invited worker id and is emitted ONLY after
  // consent (invariant #6), exclusively from the internal consent-gated seam. All v1.
  "agency_invite.created": {
    version: 1,
    domain: "agency_invite",
    payload: p.AgencyInviteCreatedPayload,
  },
  // TD113 — the agency funnel's MIDDLE stage finally has an event. Emitted from the PUBLIC
  // click path (the invited worker is the only party who can click); NEUTRAL on an unknown
  // code (nothing is emitted), so it is not an existence oracle. PII-FREE and worker-handle
  // FREE: a click precedes consent, so no worker identity may be recorded (invariant #6). v1.
  "agency_invite.clicked": {
    version: 1,
    domain: "agency_invite",
    payload: p.AgencyInviteClickedPayload,
  },
  "agency_invite.accepted": {
    version: 1,
    domain: "agency_invite",
    payload: p.AgencyInviteAcceptedPayload,
  },

  // AGENCY financial KYC (ADR-0022 module 1, Amendment 2). FINANCIAL-PII-FREE: opaque agency
  // payer_id + status enum + (ops) verified_by admin id + reject CODE. The PAN/bank/IFSC/name
  // live encrypted ONLY in `agency_kyc`, NEVER here. All v1.
  "agency_kyc.submitted": {
    version: 1,
    domain: "agency_kyc",
    payload: p.AgencyKycSubmittedPayload,
  },
  "agency_kyc.verified": { version: 1, domain: "agency_kyc", payload: p.AgencyKycVerifiedPayload },
  "agency_kyc.rejected": { version: 1, domain: "agency_kyc", payload: p.AgencyKycRejectedPayload },

  // AGENCY commission payout (ADR-0022 modules 3+7, Amendment 2). PII-FREE: ₹ + opaque ids +
  // reason CODE. MOCK — `agency_payout.paid` is inert (real money is the §7 gate). All v1.
  "agency_payout.accrued": {
    version: 1,
    domain: "agency_payout",
    payload: p.AgencyPayoutAccruedPayload,
  },
  "agency_payout.requested": {
    version: 1,
    domain: "agency_payout",
    payload: p.AgencyPayoutRequestedPayload,
  },
  "agency_payout.blocked": {
    version: 1,
    domain: "agency_payout",
    payload: p.AgencyPayoutBlockedPayload,
  },
  "agency_payout.paid": { version: 1, domain: "agency_payout", payload: p.AgencyPayoutPaidPayload },

  // Admin Ops Portal (ADR-0025) — the 4th privileged principal. PII-FREE & FACELESS:
  // opaque admin_id + role/action/reason CODES + opaque target ids ONLY (the admin email
  // lives encrypted in `admin_users`, never in an event). `session_started`/`session_revoked`
  // are emitted by ADMIN-1; `action_performed`/`pii_viewed` are registered now for ADMIN-3
  // (not emitted in ADMIN-1). All v1.
  "admin.session_started": {
    version: 1,
    domain: "admin",
    payload: p.AdminSessionStartedPayload,
  },
  "admin.session_revoked": {
    version: 1,
    domain: "admin",
    payload: p.AdminSessionRevokedPayload,
  },
  "admin.action_performed": {
    version: 1,
    domain: "admin",
    payload: p.AdminActionPerformedPayload,
  },
  "admin.pii_viewed": { version: 1, domain: "admin", payload: p.AdminPiiViewedPayload },
  // ADR-0025 Phase 6 — an admin READ one worker's journey (the 7-step funnel, or one
  // interview session in depth). Audited even though it is a `read_entities` read and returns
  // no PII: it is a BEHAVIOURAL profile at much higher granularity than the entity detail, so
  // looking at it must name who looked and at whom. PII-free: opaque admin/worker/session ids
  // + a view enum ONLY — never a question key, a status, a count, or any free text. v1.
  "admin.worker_journey_viewed": {
    version: 1,
    domain: "admin",
    payload: p.AdminWorkerJourneyViewedPayload,
  },
  // ADR-0025 Amendment 1 (#997 follow-up) — an admin READ a page of worker FEEDBACK, which is
  // the one admin read that projects worker-authored free text. The sibling of
  // `worker_journey_viewed`: that one audits reading a worker's step COUNTS, this one audits
  // reading their actual WORDS, which until now emitted nothing at all. Subject is the
  // `admin_session` rather than a worker — the route's worker filter is OPTIONAL, so a
  // worker-axis subject would make that axis look complete when it cannot be (the payload's own
  // note has the full argument). PII-free: opaque admin id + the two filters + a result count —
  // never message text, an excerpt, or a length. v1.
  "admin.feedback_viewed": {
    version: 1,
    domain: "admin",
    payload: p.AdminFeedbackViewedPayload,
  },
  // ADR-0025 ADMIN-3b (must-fix #8) — a per-admin worker-PII reveal cap was exceeded. The
  // PII-free BREACH event: opaque admin_id + which window (hour|day) ONLY — never a worker/
  // subject id, the revealed value, or the reason note. An over-cap request reveals nothing. v1.
  "admin.pii_reveal_cap_exceeded": {
    version: 1,
    domain: "admin",
    payload: p.AdminPiiRevealCapExceededPayload,
  },
  // ADR-0025 Decision 4, REVERSED 2026-08-18 — an admin was shown NAMES on an entity screen
  // (workers / payers / admins). Audited at RESPONSE granularity, never per subject: one event
  // per name would be write amplification AND would turn the spine into a queryable index of
  // "which workers has anyone looked at" — a new inference surface. PII-free: opaque admin id +
  // a surface enum + an opaque subject id (detail reads only) + how many names were actually
  // disclosed. The names themselves live ONLY in the HTTP response. v1.
  "admin.identity_viewed": {
    version: 1,
    domain: "admin",
    payload: p.AdminIdentityViewedPayload,
  },
  // The identity sibling of `admin.pii_reveal_cap_exceeded`: a per-admin NAME-egress cap was
  // exceeded, so the read served the FACELESS projection and disclosed nothing. Separate from
  // the reveal breach because the budgets are separate — a list of names is a bulk disclosure
  // the single-subject reveal cap cannot see. PII-free: opaque admin id + window ONLY. v1.
  "admin.identity_cap_exceeded": {
    version: 1,
    domain: "admin",
    payload: p.AdminIdentityCapExceededPayload,
  },
  // ADR-0062 §3.6/§3.9 (#2559/B5) — a name-or-phone lookup matched on the
  // Candidates screen. Emitted after the match and before any result leaves;
  // a failed emit returns nothing. Never the term, a hash of it, or ids. v1.
  "admin.identity_searched": {
    version: 1,
    domain: "admin",
    payload: p.AdminIdentitySearchedPayload,
  },
  // ADR-0062 §3.6 (#2559/B5) — the Candidates per-admin search cap tripped
  // (300/hr, 2000/day, fail-closed). PII-free: admin id + window only. v1.
  "admin.candidates_search_cap_exceeded": {
    version: 1,
    domain: "admin",
    payload: p.AdminCandidatesSearchCapExceededPayload,
  },
  // ADR-0062 §3.7 (#2559/B5) — a daily Candidates name budget hit 50% for one
  // admin. Early warning before the cap starts refusing. PII-free. v1.
  "admin.candidates_name_budget_alert": {
    version: 1,
    domain: "admin",
    payload: p.AdminCandidatesNameBudgetAlertPayload,
  },
  // Migration 0083 — an admin DECRYPTED one AI call trace: the prompt and the completion of a
  // single AI call. The sibling of `admin.identity_viewed`, one privilege level up — a name is a
  // field, this is everything a worker said on one turn. Emitted and AWAITED BEFORE the decrypt;
  // a failed emit propagates and no text is computed (fail-closed, `admin.pii_viewed`'s
  // ordering). Subject is the admin session, like both siblings, because the LIST beside this
  // read spans every worker and a worker-axis subject would look complete when it cannot be.
  // PII-free: opaque admin/trace/worker ids, a task-type label, and two LENGTHS — never the
  // text, which lives only in that one HTTP response. v1.
  "admin.ai_trace_viewed": {
    version: 1,
    domain: "admin",
    payload: p.AdminAiTraceViewedPayload,
  },
  // ADR-0025 ADMIN-3c (OQ-6) — an admin requested a SAFE-DIRECTION kill-switch PAUSE. The
  // audited INTENT only; it NEVER enables anything (enabling a real provider stays env/deploy-
  // gated, §2 #5). PII-free: opaque admin_id + a switch KEY enum + a reason CODE only. v1.
  "admin.kill_switch_pause_requested": {
    version: 1,
    domain: "admin",
    payload: p.AdminKillSwitchPauseRequestedPayload,
  },
  // ADR-0030 / FORK-B-1 (seam A): a below-floor skill phrase was recorded to the
  // unresolved_phrase growth queue. Hash-only (never the text — even pseudonymized),
  // domain + lang + post-upsert count. v1.
  "skill.phrase_unresolved": {
    version: 1,
    domain: "skill",
    payload: p.SkillPhraseUnresolvedPayload,
  },

  // TD92 — stealth token-claim audit event. A push token was claimed FROM another
  // worker's devices (steal on register / push-token update). PII-FREE: the LOSING
  // worker is the subject + the payload carries the opaque losing worker_id + count
  // of stale rows cleared. The ACTOR (the worker whose device claimed the token)
  // identifies the winning principal. The token NEVER appears in payload/logs.
  "worker.push_token_claimed": {
    version: 1,
    domain: "worker",
    payload: p.WorkerPushTokenClaimedPayload,
  },

  // §X.6 — the RETENTION signal. At most ONE per worker per UTC day (the producer keys the
  // events-table idempotency key on `worker.active:<worker_id>:<day>`), so this is a coarse
  // daily-active FACT, not a request log: no route, no session, no ip_hash, no user-agent,
  // no sub-day timestamp. PII-FREE: opaque worker id + a `YYYY-MM-DD` bucket. v1.
  "worker.active": { version: 1, domain: "worker", payload: p.WorkerActivePayload },

  // #2701 — a suspended worker received the 15-minute restricted DPDP token. PII-FREE: the
  // opaque worker id and the lifetime in seconds only. v1.
  "worker.restricted_session_issued": {
    version: 1,
    domain: "worker",
    payload: p.WorkerRestrictedSessionIssuedPayload,
  },

  // §X.6 — the ₹20 worker-referral ACTIVATION BONUS, accrued only when the referred worker
  // completed a profile AND was unlocked (the fraud rule). MOCK ledger, NO disbursement —
  // and deliberately NO `referral.bonus_paid` sibling, because an event name is a promise
  // and no payout rail exists (real outbound money is the §7 gate). Emitted exactly once per
  // referred worker, gated by the UNIQUE constraint on `invited_worker_id`. PII-FREE. v1.
  "referral.bonus_accrued": {
    version: 1,
    domain: "referral",
    payload: p.ReferralBonusAccruedPayload,
  },

  // B4 — the `referral_links` resolver primitive. All three carry the opaque
  // `referral_link_id`, NEVER the shareable `code` (a bearer token — same rule as
  // `invite.clicked`). `install_claimed` is the one that closes attribution, and it is
  // emitted at most once per worker (the partial unique index on
  // `referral_clicks.claimed_by_worker_id` is what enforces that, not the emitter). v1.
  "referral.link_created": {
    version: 1,
    domain: "referral",
    payload: p.ReferralLinkCreatedPayload,
  },
  "referral.link_clicked": {
    version: 1,
    domain: "referral",
    payload: p.ReferralLinkClickedPayload,
  },
  "referral.install_claimed": {
    version: 1,
    domain: "referral",
    payload: p.ReferralInstallClaimedPayload,
  },

  // ── Matching V1 (ADR-0036) ────────────────────────────────────────────────
  // All PII-FREE: opaque uuids, closed-set `mskill_*` ids, integer counts, small
  // enums. Invariant #4: none of these is a model output — `match_tier` is set
  // membership and the ordering they describe is the fixed lexicographic rank key.

  // MOMENT ①/② — a worker's matchable supply was re-derived and his `job_reach`
  // rows reconciled. Emitted even when the rebuild derives ZERO skills (that is the
  // E17 low-tag signal, and it is invisible if we only emit on success-with-rows). v1.
  "worker.match_skills_rebuilt": {
    version: 1,
    domain: "worker",
    payload: p.WorkerMatchSkillsRebuiltPayload,
  },
  // MOMENT ③ — a posting's reach set was materialized (publish / unpause / edit /
  // ops widen). Counts only, never the worker list. v1.
  "job_posting.reach_materialized": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingReachMaterializedPayload,
  },
  // E12/E13 — the posting reaches nobody, or reaches nobody who holds the POSTED
  // skill. The ops alert that replaces PACE's auto-widen (which V1 forbids). v1.
  "job_posting.reach_alert": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingReachAlertPayload,
  },
  // #2635 — the server dropped requested match skills a posting-trade job's trade does not own.
  // Emitted only when something was dropped. IDS ONLY. v1.
  "job_posting.match_skills_scoped": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingMatchSkillsScopedPayload,
  },
  // #2746 — a company set or changed who sees a posting (audience + RVM targeting), with the RVM
  // review state after the write. IDS AND ENUMS ONLY. v1.
  "job_posting.audience_set": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingAudienceSetPayload,
  },
  // #2751 items 1 to 3 — which posting button a company tapped, once per posting, in the
  // transaction that recorded it. IDS AND ENUMS ONLY. v1.
  "job_posting.posting_choice_recorded": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingPostingChoiceRecordedPayload,
  },
  // #2751 items 4 to 13 - MANAGED HIRING. IDS, CLOSED CODES, INTEGERS AND TIMES ONLY; never the
  // staff note. Each in the transaction that made the change, keyed on the order (and worker). v1.
  // a company started a checkout for one job (the order is unpaid).
  "managed_hiring.order_created": {
    version: 1,
    domain: "managed_hiring",
    payload: p.ManagedHiringOrderCreatedPayload,
  },
  // the payment was captured; the clock is stamped.
  "managed_hiring.order_activated": {
    version: 1,
    domain: "managed_hiring",
    payload: p.ManagedHiringOrderActivatedPayload,
  },
  // missed at the deadline; extended at no charge.
  "managed_hiring.order_extended": {
    version: 1,
    domain: "managed_hiring",
    payload: p.ManagedHiringOrderExtendedPayload,
  },
  // the target was met (at the deadline or in the extension). Not a hire.
  "managed_hiring.order_met": {
    version: 1,
    domain: "managed_hiring",
    payload: p.ManagedHiringOrderMetPayload,
  },
  // still below target when the extension ended; an ADMIN ALERT.
  "managed_hiring.order_closed_unmet": {
    version: 1,
    domain: "managed_hiring",
    payload: p.ManagedHiringOrderClosedUnmetPayload,
  },
  // staff added a phone-confirmed worker to the tracker.
  "managed_hiring.interest_added": {
    version: 1,
    domain: "managed_hiring",
    payload: p.ManagedHiringInterestAddedPayload,
  },
  // staff removed a worker from the tracker.
  "managed_hiring.interest_removed": {
    version: 1,
    domain: "managed_hiring",
    payload: p.ManagedHiringInterestRemovedPayload,
  },
  // a job above the largest tier asked for a call; an ADMIN ALERT.
  "managed_hiring.callback_requested": {
    version: 1,
    domain: "managed_hiring",
    payload: p.ManagedHiringCallbackRequestedPayload,
  },
  // #2746 PR 5 — the placement team (BadaBhai Campus) approved or rejected the RVM part of a
  // posting, for the content whose hash it stores. IDS AND ENUMS ONLY; never the reason text. v1.
  "job_posting.rvm_reviewed": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingRvmReviewedPayload,
  },
  // #2746 PR 5 — Campus replaced the RVM branches and courses a company may target. COUNTS ONLY. v1.
  "job_posting.rvm_targeting_options_set": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingRvmTargetingOptionsSetPayload,
  },
  // POLICY 27 — an ops human WIDENED a reach set. Narrowing is structurally
  // impossible on that path (the service appends, never removes). v1.
  "job_posting.reach_widened": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingReachWidenedPayload,
  },
  // ADR-0036 §7 — a boost purchase refused because matched supply is below
  // `match_config.boost_supply_floor`. v1.
  "job_posting.boost_refused": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingBoostRefusedPayload,
  },
  // The conversion signal: a payer's credit balance hit EXACTLY zero on a debit.
  // Emitted from the debit's RETURNING balance (never a re-read) and keyed on the
  // debiting unlock, so it is exact and idempotent rather than approximate. v1.
  "payer.credits_exhausted": {
    version: 1,
    domain: "payer",
    payload: p.PayerCreditsExhaustedPayload,
  },
  // #2749 — a credit lot's unspent credits expired: ONE per lot, ever, in the transaction that
  // writes its `expired` ledger line (a spend that found it due, or the expiry sweep). v1.
  "payer.credits_expired": {
    version: 1,
    domain: "payer",
    payload: p.PayerCreditsExpiredPayload,
  },
  // #2750 item 4 — a verified company's welcome credits: ONE per company, ever, in the transaction
  // that writes its `welcome` lot and ledger line. v1.
  "payer.welcome_credits_granted": {
    version: 1,
    domain: "payer",
    payload: p.PayerWelcomeCreditsGrantedPayload,
  },
  // #2750 item 5 — the placement team's waiver of the contact cost was set or cleared: ONE each per
  // waiver, in the transaction that writes the `rvm_applicant_waivers` change. v1.
  "payer.rvm_waiver_set": {
    version: 1,
    domain: "payer",
    payload: p.PayerRvmWaiverChangedPayload,
  },
  "payer.rvm_waiver_cleared": {
    version: 1,
    domain: "payer",
    payload: p.PayerRvmWaiverChangedPayload,
  },
  // #2750 item 7 — a couldn't-reach report opened a desk case, and the case closed: ONE each per
  // case, in the transaction that writes the case change (and any returned credits). v1.
  "payer.contact_reach_reported": {
    version: 1,
    domain: "payer",
    payload: p.PayerContactReachReportedPayload,
  },
  "payer.contact_reach_resolved": {
    version: 1,
    domain: "payer",
    payload: p.PayerContactReachResolvedPayload,
  },
  // #2750 item 9 — a real paid pack brought back credits expired on earlier paid packs: ONE per
  // order, in the settle's transaction. v1.
  "payer.pack_credits_returned": {
    version: 1,
    domain: "payer",
    payload: p.PayerPackCreditsReturnedPayload,
  },
  // #2749 part 4 — a company saved its billing details: the state and whether a GSTIN is on file,
  // never the values. v1.
  "payer.billing_details_updated": {
    version: 1,
    domain: "payer",
    payload: p.PayerBillingDetailsUpdatedPayload,
  },
  // MOMENT ④ — `feed.shown` VERSION 2. `feed.shown` above KEEPS its v1 entry,
  // unmodified, as history (invariant #8): `validateEvent` allows exactly one version
  // per NAME, so a bump in place would invalidate every shipped emitter the moment it
  // deployed — including on a database still running with MATCH_V1_ENABLED=false. The
  // registry `version: 2` records the payload GENERATION; `score`/`hot` are gone and
  // `match_tier`/`boosted`/`job_posting_id` replace them.
  "feed.shown_v2": {
    version: 2,
    domain: "feed",
    payload: p.FeedShownV2Payload,
  },

  // ── Occupation Intelligence Engine (Phase 8) ──────────────────────────────
  // APPENDED AT THE END, never inserted among the entries above: the registry is
  // append-only by protocol, because an edited entry is a mutated event schema and
  // consumers version off these definitions.
  //
  // A worker's trade phrase reached none of the four retrieval layers and was recorded
  // to the growth queue. PII-FREE: sha256 of the (already pseudonymized) phrase, the
  // language tag, and the post-upsert count — never the text. v1.
  "occupation.phrase_unresolved": {
    version: 1,
    domain: "occupation",
    payload: p.OccupationPhraseUnresolvedPayload,
  },

  // The interview pinned an occupation: which one, via which rung of the ladder, at what
  // calibrated confidence. The source of the plan's layer-distribution gate, which cannot
  // be computed from `worker_profiles` because a re-pin overwrites the first pin. v1.
  "profile.occupation_identified": {
    version: 1,
    domain: "profile",
    payload: p.ProfileOccupationIdentifiedPayload,
  },

  // Which QUESTIONS the worker got, as opposed to which trade they are in. Pack contents are
  // immutable per version, so this pair is what makes a finished profile explicable a year
  // later. Emitted only when the durable `chat_sessions` pin won the write. v1.
  "profile.pack_pinned": {
    version: 1,
    domain: "profile",
    payload: p.ProfilePackPinnedPayload,
  },

  // The interview could NOT pin one and fell back to the universal pack. A normal outcome
  // that is otherwise invisible from both sides of the conversation — which is how a
  // catalogue silently stops covering a growing trade. v1.
  "profile.occupation_unresolved": {
    version: 1,
    domain: "profile",
    payload: p.ProfileOccupationUnresolvedPayload,
  },

  // The parse LLM contradicted the deterministic answer map and lost. Field ids and counts
  // only, never values — on either side. This is how gate 4 stays observable. v1.
  "profile.parse_disagreement": {
    version: 1,
    domain: "profile",
    payload: p.ProfileParseDisagreementPayload,
  },

  // One interview finished: duration histogram, ask count, how it ended, which pack ran. The
  // only source for p95 turn latency and the completion rate — neither is recoverable from
  // `worker_profiles`, which records the destination and overwrites the journey.
  //
  // `profile.*` and not a new `profiling` domain, matching the three Phase 8 OIE events above:
  // one prefix for everything the interview records about a worker's profile, rather than a
  // domain minted for a single event. v1.
  "profile.interview_completed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileInterviewCompletedPayload,
  },

  // How much the six never-invent gates threw away, per gate. The gates always worked; the
  // RATE is what says the model started inventing spans or reading our questions back to us.
  // Counts only — no field ids, because a value that failed `provenance` or `pii` is not
  // vouched for and even the field it claimed to fill is unverified model output. v1.
  "profile.parse_gates_rejected": {
    version: 1,
    domain: "profile",
    payload: p.ProfileParseGatesRejectedPayload,
  },

  // A settled answer changed from the review screen. The one interview write with no
  // `chat_messages` row behind it — the correction path is deliberately outside the turn loop —
  // so without this event a stored value would change with nothing recording that it did. Also
  // the cheapest available signal that a question is badly worded or mis-heard. Keys and the
  // affordance only, never the value. v1.
  "profile.answer_corrected": {
    version: 1,
    domain: "profile",
    payload: p.ProfileAnswerCorrectedPayload,
  },

  // The LLM-led opening handed the interview back to the deterministic engine. Designed to be
  // invisible to the worker, which is exactly why it needs an event: a degraded ai-service
  // otherwise thins every profile with every user-visible signal still green. Once per
  // session — the fallback flag is sticky. v1.
  "profile.llm_interview_fallback": {
    version: 1,
    domain: "profile",
    payload: p.ProfileLlmInterviewFallbackPayload,
  },

  // Phase A recognised a trade that has its own form, so the interview STOPPED and the worker
  // was handed a form instead (`completion_reason: "form_handoff"` on the completion event).
  // Distinct from that reason because only this carries WHICH form and how many turns the model
  // needed to get there — a handover on turn one is the design working, on turn nine it is Phase
  // A failing to recognise a trade on the first answer. Once per session; `formKind` is sticky.
  // Two ids, one closed-set kind, two counts. No labels. v1.
  "profile.form_mode_entered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileFormModeEnteredPayload,
  },

  // THE OFFER, NOT THE GATE (Task 1 recall path; owner ruling 2026-09-16). The router
  // recognised a form-enabled trade and the worker was ASKED whether to take the form —
  // eligibility is code's, the choice is the worker's. `form_mode_entered` above still
  // counts accepts; offered minus entered minus declined is the abandonment the offer
  // ruling created the ability to measure. Two ids, one closed-set kind, two counts. v1.
  "profile.form_offered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileFormOfferedPayload,
  },

  // The worker declined the offer — explicitly (`declined`) or with a reply the binary
  // reader could not read (`unclear`; treated exactly like a decline at the interview
  // level, counted apart so the reader's miss rate stays visible rather than hiding in
  // the decline count). Ids and closed enums only. v1.
  "profile.form_offer_declined": {
    version: 1,
    domain: "profile",
    payload: p.ProfileFormOfferDeclinedPayload,
  },

  // THE OPTIONAL-DEPTH OFFER (Middle-Way C2 stop rule, P3b). The 8 required slots
  // settled with optional questions still unasked, and the worker was asked whether
  // to spend 2 more minutes. Offered minus declined (= accepted, which continues
  // the interview rather than emitting) is the take-up the offer ruling exists to
  // measure. v1.
  "profile.optional_offered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileOptionalOfferedPayload,
  },

  // The worker declined the optional depth — explicitly (`declined`) or with a reply
  // the binary reader could not read (`unclear`; interview-level decline, counted
  // apart as the reader's miss rate). The interview closes required_complete. v1.
  "profile.optional_offer_declined": {
    version: 1,
    domain: "profile",
    payload: p.ProfileOptionalOfferDeclinedPayload,
  },

  // One physical submission arrived twice and the second copy was served from the reply cache
  // (#931). Structurally invisible otherwise — a duplicate returns before the engine is consulted,
  // so it writes no `chat_messages` row and emits no `chat.message_received`; the only prior
  // evidence was one warn log on one of the three branches that absorb it. Also the rollout gate
  // for retiring the four reply-cache clocks: `absorbed_as: "client_id"` is a duplicate the
  // client's own submission id settled with no clock consulted. Keyed on the submission id, so a
  // retry storm collapses to one row. Ids, one pack key, two enums, two counts. v1.
  "profile.submission_duplicated": {
    version: 1,
    domain: "profile",
    payload: p.ProfileSubmissionDuplicatedPayload,
  },

  // S3-C / D-6 — `skill.phrase_unresolved` VERSION 2. The v1 entry above KEEPS its
  // definition, unmodified, as history (invariant #8), and keeps emitting for
  // legacy-scoped misses. Same reasoning as `feed.shown_v2`: `validateEvent` allows
  // exactly one version per NAME, so relaxing v1's REQUIRED `domain_id` in place — which
  // is what a canonical-scoped miss would need, having no legacy slug — would invalidate
  // every shipped consumer that reads the field without a null check. v2 carries exactly
  // one of `domain_id` (Path B) or `job_domain_id` (Path A), enforced by the payload's own
  // refine and mirrored by `unresolved_phrase_one_domain_chk` in the database.
  "skill.phrase_unresolved_v2": {
    version: 2,
    domain: "skill",
    payload: p.SkillPhraseUnresolvedV2Payload,
  },

  // #997 — a worker sent free-text feedback from the app-wide Feedback button. The
  // system-of-record row lives in `worker_feedback` and the WORDS stay there: this payload
  // carries the category, the message LENGTH and the app build, mirroring how
  // `job.search_performed` records the shape of a search and never the term. The row id is
  // carried so an operator can get from a spine trace to the admin screen without a text
  // search. Emitted inside the same transaction as the insert, so a feedback row without an
  // audit record cannot exist. WIDENED TWICE SINCE, both additive and both STILL v1:
  // `screen_context` (which screen the report is about, a member of the app's own route table)
  // and `attachment_count` (#1191 — HOW MANY images the worker attached, never the object keys
  // and never a url, the same count-not-content ruling `message_length` makes about the text).
  // v1.
  "feedback.submitted": {
    version: 1,
    domain: "feedback",
    payload: p.FeedbackSubmittedPayload,
  },

  // ── Policy 27 third leg (TD127 closure) ───────────────────────────────────
  // APPENDED AT THE END, never inserted among the entries above: the registry is
  // append-only by protocol, because an edited entry is a mutated event schema and
  // consumers version off these definitions.
  //
  // An OPS reach-widen aged past `match_config.widen_expiry_hours` and the expiry sweep
  // retracted exactly the widened skills nothing else protects, re-materializing the
  // posting from its base set. The narrowing mirror of `job_posting.reach_widened`, so
  // the full widen lifecycle ("who widened, what it did, when it ended") is one audit
  // trail. Actor is "system" — no human decided the retraction; time did. v1.
  "job_posting.reach_widen_expired": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingReachWidenExpiredPayload,
  },

  // APPENDED AT THE END, never inserted among the entries above — the registry is append-only by
  // protocol, because an edited entry is a mutated event schema and consumers version off these
  // definitions.

  // Migration 0098 — the worker recorded their certificates and education on the finishing form's
  // qualifications page. NOT more counts on `worker.preferences_recorded`: that payload counts
  // ATTRIBUTE KEYS and is bounded at sixteen — a deliberately loose ceiling, NOT the map's size:
  // `PREFERENCE_KEYS` holds twelve (counted 2026-09-05; this line claimed sixteen). While
  // these are rows in their own tables behind their own endpoint. Same shape as
  // `worker.employment_recorded`, for a table of the same kind. Two counts and one flag. No
  // credential names, no issuers, no institutes — an issuer can BE an employer, which is exactly
  // the disclosure the employment event withholds by carrying a count instead of a name. v1.
  "worker.qualifications_recorded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerQualificationsRecordedPayload,
  },

  // The other end of the form funnel. `profile.form_mode_entered` says a worker was SENT to a
  // form; nothing said whether they ever came out of one, because `POST /profiling/form/answer`
  // emitted nothing at all. Abandonment at question fourteen of a badly ordered pack and
  // completion in one sitting produce identical telemetry today — and the platform is about to
  // have twenty-one of these funnels.
  //
  // Once per (worker, pack): a worker who reopens a finished form to correct one answer has not
  // completed it twice. `total` is the VISIBLE question count, never the pack's item count — a
  // senior turner is not asked the three fresher questions and can never reach 18/18. Two counts,
  // one pack key, one closed-set kind. No labels, no answers. v1.
  "profile.form_completed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileFormCompletedPayload,
  },
  // #2409 — a typed "Koi aur — khud likhein" answer's review settled: accepted or rejected. Ids,
  // a closed outcome and a count; never the text. v1.
  "profile.other_answer_reviewed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileOtherAnswerReviewedPayload,
  },

  // ---- Résumé import (ADR-0041, phases RI-1 / RI-3 / RI-4) ----
  //
  // A FOUR-STEP FUNNEL, and it is four events rather than one because each step fails for its
  // own reasons and the gaps between them are the only diagnosis available. Upload fails on a
  // network or a bucket; the parse fails on the document; the prefill "fails" when a worker
  // reads a suggestion and declines it, which is not a failure at all. One merged event would
  // average those three into a number that answers nothing.
  //
  // Every payload is `.strict()` and carries ids, closed-set enums and counts ONLY. The subject
  // is the densest personal document on the platform and ruling D6 keeps it permanently, so no
  // filename, no storage key, no extracted value, no label and no model text reaches the spine.
  // v1 throughout.
  "profile.resume_imported": {
    version: 1,
    domain: "profile",
    payload: p.ProfileResumeImportedPayload,
  },
  // #1656 added `degraded_posture` and the version STAYS 1, deliberately. It is a nullable
  // OPTIONAL enum: every event already on the spine still validates against the new schema, and
  // every consumer that never names it is unaffected. That is the additive case invariant #8
  // permits; a version bump is for a shape a shipped reader could no longer read, and would
  // instead make `validateEvent` reject every stored v1 `profile.resume_parsed` outright.
  "profile.resume_parsed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileResumeParsedPayload,
  },
  "profile.resume_parse_failed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileResumeParseFailedPayload,
  },
  // The one that measures ruling D2: what the WORKER agreed with, as against what the machine
  // proposed. `offered` minus `accepted` is the parser's error rate judged by the only person
  // qualified to judge it — and an acceptance rate near 100% is a warning, not a triumph, since
  // it would mean workers are tapping past the screen and the suggestions have become
  // pre-ticked in effect if not in code.
  "profile.resume_prefill_applied": {
    version: 1,
    domain: "profile",
    payload: p.ProfileResumePrefillAppliedPayload,
  },
  // RI-autofill (owner override B): what the identity "haan" wrote from the staged
  // option mappings. `applied` minus `mapped` is the mapping-to-form gap.
  "profile.resume_autofill_applied": {
    version: 1,
    domain: "profile",
    payload: p.ProfileResumeAutofillAppliedPayload,
  },
  // RI-identity: whether the worker recognised the staged Hinglish line as his.
  // A "no" retires the import from the chat (batch-confirm suppressed with it).
  "profile.resume_identity_answered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileResumeIdentityAnsweredPayload,
  },

  // ── E0 — the in-app relay (docs/agent/phases/E0_BUILD.md) ────────────────────
  // APPENDED AT THE END, per the registry's append-only protocol. A message crossing
  // between a payer and a worker is a business action; each leg gets its event. All
  // three are PII-FREE: opaque ids + closed enums + counts, never the body.
  //
  // `relay.message_received` is a SEPARATE name from `relay.message_sent` on purpose:
  // the Alerts feed allowlists event NAMES, and a single name carrying both directions
  // would surface "someone messaged you" for the worker's own reply.
  "relay.message_sent": {
    version: 1,
    domain: "relay",
    payload: p.RelayMessageSentPayload,
  },
  "relay.message_received": {
    version: 1,
    domain: "relay",
    payload: p.RelayMessageReceivedPayload,
  },
  "relay.message_read": {
    version: 1,
    domain: "relay",
    payload: p.RelayMessageReadPayload,
  },
  // E0 C-2 — the per-purpose exit wrote a new consent row minus the two employer-contact
  // purposes. Distinct from `consent.revoked` (all-or-nothing, sessions revoked).
  "consent.purposes_withdrawn": {
    version: 1,
    domain: "consent",
    payload: p.ConsentPurposesWithdrawnPayload,
  },
  // ADR-0043 (ruling R3) — the worker's answer to "Resume update kar doon?" at the end of an
  // interview. APPENDED AT THE END, per the append-only protocol. The only record of the consent
  // that lets a returning worker's new profile be confirmed and regenerated without the preview.
  "profile.resume_update_answered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileResumeUpdateAnsweredPayload,
  },
  // ADR-0043 launch gate — the erasure backfill queued a fail-closed re-render of one résumé PDF
  // rendered before the worker's latest erasure. APPENDED AT THE END, per the append-only protocol.
  "resume.erasure_backfill_enqueued": {
    version: 1,
    domain: "resume",
    payload: p.ResumeErasureBackfillEnqueuedPayload,
  },

  // ── Tiered profiling (migration 0126) ───────────────────────────────────────
  // APPENDED AT THE END, never inserted among the entries above — the registry is append-only by
  // protocol. The Easy / Medium / Hard funnel: screen shown, tier chosen, form finished at a
  // tier (duration + question count, which feed the tier screen's time estimates), tier raised.
  // Ids, closed sets, counts and a duration only. v1.
  "profile.tier_screen_shown": {
    version: 1,
    domain: "profile",
    payload: p.ProfileTierScreenShownPayload,
  },
  "profile.tier_selected": {
    version: 1,
    domain: "profile",
    payload: p.ProfileTierSelectedPayload,
  },
  "profile.tier_upgraded": {
    version: 1,
    domain: "profile",
    payload: p.ProfileTierUpgradedPayload,
  },
  "profile.tier_completed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileTierCompletedPayload,
  },

  // ── Post-completion chat companion (ADR-0044) ───────────────────────────────
  // APPENDED AT THE END, per the append-only protocol. One served companion turn on the Bada
  // Bhai tab (the recap on open, or the answer to a message). Counts and closed sets only —
  // no text, no job ids, no labels. v1.
  "chat.companion_turn_served": {
    version: 1,
    domain: "chat",
    payload: p.ChatCompanionTurnServedPayload,
  },

  // ── THE GENERAL ROAD (ADR-0045) — roles outside the 21 predefined roles ──
  // Which lane a chat session settled into once its role was known. Once per armed session.
  // Ids, two closed sets, two counts. v1.
  "profile.profiling_lane_decided": {
    version: 1,
    domain: "profile",
    payload: p.ProfileProfilingLaneDecidedPayload,
  },
  // One answer at the skills gate ("Kya aur koi skill jodni hai?"). Once per round. v1.
  "profile.skills_gate_answered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileSkillsGateAnsweredPayload,
  },
  // The chat handed the worker to the offline general form. Once per session. NOT
  // form_mode_entered, whose form_kind is the closed set of trade forms. v1.
  "profile.general_form_mode_entered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileGeneralFormModeEnteredPayload,
  },
  // One of the general form's own two questions (the brief, "worked before?"). Per write;
  // the brief's LENGTH only, never its text. v1.
  "profile.general_form_answered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileGeneralFormAnsweredPayload,
  },
  // The general form finished (its last question, the brief, settled). Once per worker and
  // handover session. Counts of what the résumé will carry. v1.
  "profile.general_form_completed": {
    version: 1,
    domain: "profile",
    payload: p.ProfileGeneralFormCompletedPayload,
  },

  // #1318 (owner ruling 2026-09-27) — `resume.edited` VERSION 2: a worker edited a résumé SAFE
  // FIELD (name, photo, show_photo, night_shift_ready). The v1 entry keeps its definition,
  // unmodified, and its emitter (extracted-profile corrections); v1's required correction/session
  // ids cannot describe a safe-field edit. Emitted from `WorkersService` only on a REAL change by
  // the worker themself, only once a résumé exists, one per field. Ids + closed enum, strict. v2.
  "resume.edited_v2": { version: 2, domain: "resume", payload: p.ResumeEditedV2Payload },

  // #1801 (owner ruling 2026-09-28, "Plumbing, Neela only") — a worker CHANGED their résumé skin.
  // Moved here from #1318 so the payload ships with the vocabulary it names. Per-worker preference,
  // so subject = worker and no resume_id. Emitted by `ResumeSkinService` only on a persisted real
  // change, in the same transaction as the `worker_resume_skin` write. Id + closed enums, strict.
  "resume.skin_changed": { version: 1, domain: "resume", payload: p.ResumeSkinChangedPayload },

  // #1800 (owner ruling 2026-09-28, "Count + attribute worker signups") — the QR on a worker's own
  // résumé was scanned. Emitted by `GET /r/:code` for a `resume_qr` link INSTEAD OF
  // `referral.link_clicked` (one tap, one event), behind the resolver's bot filter, per-IP cap and
  // hashed-visitor dedupe. worker_id = the résumé OWNER, never the scanner; the link row id, never
  // the bearer code; a closed platform enum. Strict. v1.
  "profile.qr_scanned": { version: 1, domain: "profile", payload: p.ProfileQrScannedPayload },

  // ── ADR-0046 (companion v2, Phase 1) — appended at the tail, per the append-only protocol ──
  //
  // `chat.companion_turn_served` VERSION 2 — the router's own facts on the v1 recap shape
  // (intent_source / v2_intent / confidence_bucket / outcome). A NEW NAME, exactly as
  // `feed.shown_v2`, `profile.viewed_v2` and `resume.edited_v2` do: `validateEvent` allows one
  // version per name, so the v1 entry above keeps its definition and its emitter (the v1 path,
  // byte-for-byte when the v2 flag is off) while v2 turns emit this key. Counts and closed sets
  // only — never the worker's text. v2.
  "chat.companion_turn_served_v2": {
    version: 2,
    domain: "chat",
    payload: p.ChatCompanionTurnServedV2Payload,
  },
  // One edit card was stored and served (O4/O5). The card's shape only: opaque proposal id,
  // counts, closed section names and closed unsupported reasons. Never a before/after value.
  // Emitted by the edit service when the proposal is stored, once per proposal. v1.
  "chat.companion_edit_proposed": {
    version: 1,
    domain: "chat",
    payload: p.ChatCompanionEditProposedPayload,
  },
  // The worker tapped Haan and the selected rows applied in ONE transaction (O4/O6). Counts and
  // closed sections plus how the résumé regeneration ended. Never a written value. v1.
  "chat.companion_edit_confirmed": {
    version: 1,
    domain: "chat",
    payload: p.ChatCompanionEditConfirmedPayload,
  },
  // The card was dismissed without writing: Nahi (`worker`), TTL (`expired`), or a profile that
  // moved under the card (`stale`; the confirm route answers 409 and deletes the proposal). v1.
  "chat.companion_edit_cancelled": {
    version: 1,
    domain: "chat",
    payload: p.ChatCompanionEditCancelledPayload,
  },
  // ADR-0046 P2 (O11) — one faltu strike was counted, and whether it started the cool-down.
  // A count and a boolean; never the message that caused it. v1.
  "chat.companion_faltu_strike": {
    version: 1,
    domain: "chat",
    payload: p.ChatCompanionFaltuStrikePayload,
  },
  // ADR-0046 P3 — a career answer was served: answered / refused / fallback, the refusal topic
  // when there was one, and how many memory turns the answer saw. Never the answer's text. v1.
  "chat.companion_career_answered": {
    version: 1,
    domain: "chat",
    payload: p.ChatCompanionCareerAnsweredPayload,
  },

  // ── TD150 / WP8 — the versioned companions, appended at the tail (append-only protocol) ─────
  //
  // Each is a NEW NAME for a changed payload, exactly as `chat.companion_turn_served_v2` was in
  // Phase 1: v1 keeps its definition and its emitter compatibility, and a consumer migrates when
  // it can. Counts, closed enums and ids only; never worker text.

  // The turn, v3: `intent_source` gains `chip` (an exact task-chip tap); v1_deterministic means
  // only the other deterministic pre-classifier routes. v3.
  "chat.companion_turn_served_v3": {
    version: 3,
    domain: "chat",
    payload: p.ChatCompanionTurnServedV3Payload,
  },
  // The card was dismissed: worker_declined / expired / stale, plus `superseded` (a newer
  // proposal replaced an open card), which v1 could not express. v2.
  "chat.companion_edit_cancelled_v2": {
    version: 2,
    domain: "chat",
    payload: p.ChatCompanionEditCancelledV2Payload,
  },
  // Haan applied the rows; `resume_regen` gains `skipped_no_consent` (no resume_generation
  // consent — the edits are written, no regeneration is asked for). v2.
  "chat.companion_edit_confirmed_v2": {
    version: 2,
    domain: "chat",
    payload: p.ChatCompanionEditConfirmedV2Payload,
  },
  // A confirm rolled back before commit; nothing was written and the card is still served. v1.
  "chat.companion_edit_rolled_back": {
    version: 1,
    domain: "chat",
    payload: p.ChatCompanionEditRolledBackPayload,
  },
  // A faltu strike with the turn's submission id (nullable); the WP8 in-flight claim uses it to
  // make a concurrent duplicate one strike. v2.
  "chat.companion_faltu_strike_v2": {
    version: 2,
    domain: "chat",
    payload: p.ChatCompanionFaltuStrikeV2Payload,
  },
  // A career answer with the turn's submission id (nullable). v2.
  "chat.companion_career_answered_v2": {
    version: 2,
    domain: "chat",
    payload: p.ChatCompanionCareerAnsweredV2Payload,
  },

  // ── E4 — appended at the tail, per the append-only protocol ──────────────────────────────
  //
  // The worker changed the VISIBILITY of his own supply: one skill toggled, or every skill
  // cleared in one call (`skill_id: null`). `wants` is half of ADR-0036's visibility rule, so
  // a change to it is a business action. PII-FREE: an opaque worker uuid, a closed-vocabulary
  // `mskill_*` id (or null) and a boolean — never a name, never a count of who could see him. v1.
  "worker.match_skill_wants_set": {
    version: 1,
    domain: "worker",
    payload: p.WorkerMatchSkillWantsSetPayload,
  },

  // ── ADR-0048 (#1858) — appended at the tail, per the append-only protocol ────────────────
  //
  // One identity-intake step (first name, surname, state, city) settled in the onboarding chat:
  // answered, or skipped after two asks. The state changes themselves stay on the shipped
  // `worker.name_recorded` / `worker.location_recorded`; this carries the chat's provenance, which
  // those v1 payloads cannot. Ids + closed enums + one gazetteer boolean — never a value. v1.
  "profile.identity_intake_answered": {
    version: 1,
    domain: "profile",
    payload: p.ProfileIdentityIntakeAnsweredPayload,
  },

  // ── ADR-0051 (#2027) — appended at the tail, per the append-only protocol ────────────────
  //
  // The profiling-stage free chat. One served free-chat turn (greeting, opener, a free-mode
  // reply, a résumé-mode deflection or clarify) — what decided it and what it delivered — and one
  // mode change (greeting → free / résumé; résumé is the lock). Ids + closed enums + counts only;
  // never the worker's words or the model's. v1 each.
  "chat.free_chat_turn_served": {
    version: 1,
    domain: "chat",
    payload: p.ChatFreeChatTurnServedPayload,
  },
  "chat.free_chat_mode_changed": {
    version: 1,
    domain: "chat",
    payload: p.ChatFreeChatModeChangedPayload,
  },

  // ADR-0050 §9 (#1957) — the agency-job V1 twin sync wrote a twin, or refused to serve one.
  // A NEW event rather than a reuse of `job_posting.created/updated/closed/paused`: those are
  // company-posting lifecycle to their consumers, and `job_posting.closed` cannot express a twin
  // closing from paused/suspended. Actor "system". Appended at the tail per protocol. v1.
  "job_posting.twin_synced": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingTwinSyncedPayload,
  },

  // ADR-0051 RELEASE 2 (#2027) — one rolling free-chat summary fold: updated / rejected /
  // unavailable, how many lines it covered and the stored length. Never the summary. v1.
  "chat.free_chat_summary_updated": {
    version: 1,
    domain: "chat",
    payload: p.ChatFreeChatSummaryUpdatedPayload,
  },

  // #2297 (ADR-0056) — one rolling-summary fold of the Bada Bhai chat: updated / rejected /
  // unavailable, how many stored lines it covered and the stored length. Never the summary. v1.
  "chat.companion_summary_updated": {
    version: 1,
    domain: "chat",
    payload: p.ChatCompanionSummaryUpdatedPayload,
  },

  // ADR-0054 (#2127) — one live-news request in the free chat: answered with sources, or which
  // fixed line it fell back to. Counts and closed enums only; never the question or a URL. v1.
  "chat.free_chat_news_served": {
    version: 1,
    domain: "chat",
    payload: p.ChatFreeChatNewsServedPayload,
  },

  // OWNER RULING 2026-10-07 — the payer applicant pipeline board, saved server-side (migration
  // 0134). One persisted stage change (New / Shortlist / Passed) of one applicant on one posting:
  // actor the session payer, subject the worker; ids + closed enums only. A NEW event — no shipped
  // schema could carry a stage. Appended at the tail per protocol. v1.
  "payer.applicant_stage_changed": {
    version: 1,
    domain: "payer",
    payload: p.PayerApplicantStageChangedPayload,
  },

  // ADR-0051 §11 (#2181, R41) — the free chat's held reply language changed: after an explicit
  // language request, a worker chose to keep that language for the whole chat ("accepted"), or
  // declined and went back to following each message's own language ("declined"). `from` / `to`
  // are closed languages or null (follow the message). Ids + closed enums only; never the
  // worker's words. Appended at the tail per protocol. v1.
  "chat.free_chat_language_changed": {
    version: 1,
    domain: "chat",
    payload: p.ChatFreeChatLanguageChangedPayload,
  },

  // ADR-0055 (#2275) — `chat.companion_turn_served` VERSION 4: the Bada Bhai chat runs the free-chat
  // brain. The v3 fields with `v2_intent` / `outcome` drawn from the wider COMPANION_V3_* sets, plus
  // the brain's facts (free_category, resume_action, refusal_topic, reply_language, news_outcome,
  // news_source_count). A NEW NAME — v3 keeps its definition and stops being emitted. Every v2 turn
  // emits this now, on both paths. Ids, counts and closed enums only; never the worker's words. v4.
  "chat.companion_turn_served_v4": {
    version: 4,
    domain: "chat",
    payload: p.ChatCompanionTurnServedV4Payload,
  },

  // ADR-0057 (#2311) — one typed profiling-chat message, understood: the intent, what was filled,
  // which lead-in lines were served. Ids, counts, closed enums and catalogue keys only; never the
  // worker's words or the model's. Appended at the tail per the append-only protocol. v1.
  "profiling.turn_understood": {
    version: 1,
    domain: "profile",
    payload: p.ProfilingTurnUnderstoodPayload,
  },
  // ADR-0057 (#2312) — the Haan/Nahi gate on a filled field: a change put to the worker, written
  // after their Haan, or not written (and why). One event per row; catalogue keys and closed
  // enums only, never a value. Appended at the tail per the append-only protocol. v1.
  "profiling.field_edit_proposed": {
    version: 1,
    domain: "profile",
    payload: p.ProfilingFieldEditProposedPayload,
  },
  "profiling.field_edit_confirmed": {
    version: 1,
    domain: "profile",
    payload: p.ProfilingFieldEditConfirmedPayload,
  },
  "profiling.field_edit_cancelled": {
    version: 1,
    domain: "profile",
    payload: p.ProfilingFieldEditCancelledPayload,
  },

  // OWNER RULINGS 2026-11-03 (ADR-0040, phase E2) — one page of the payer's ALL-CANDIDATES search
  // (POST /payer/candidates/search): the SHAPE of the search (closed role ids, which filters were
  // engaged, strict, the three counts), never a worker id and never the city. A NEW event — not a
  // reused feed.shown (a search page is not a feed impression; E2_BUILD). Appended at the tail per
  // protocol. v1.
  "payer.candidate_search_performed": {
    version: 1,
    domain: "payer",
    payload: p.PayerCandidateSearchPerformedPayload,
  },

  // #2541 (CEO pack v1 A4 #9) — the worker's 18+ answer at sign-up (POST /consent/accept). A NEW
  // name: `consent.accepted` v1 is not mutated, and an under-18 answer writes no consent row at
  // all, so it could never ride that event. Appended at the tail per protocol. v1.
  "consent.age_declared": {
    version: 1,
    domain: "consent",
    payload: p.ConsentAgeDeclaredPayload,
  },
  // 2026-11-04 (E4 items 6-7) — an existing worker opted in to the approved employer-sharing
  // notice: a NEW consent row adding `employer_sharing` + `employer_messaging`. The mirror of
  // `consent.purposes_withdrawn`; distinct from `consent.accepted` (onboarding), so the funnel
  // never counts a re-grant as a new worker. Appended at the tail per protocol. v1.
  "consent.purposes_granted": {
    version: 1,
    domain: "consent",
    payload: p.ConsentPurposesGrantedPayload,
  },

  // ADR-0062 §3.9 (#2560) — an admin opened one candidate's full-detail record
  // (GET /admin/candidates/:id). Emitted after the 404 and BEFORE any data is read or a name is
  // decrypted, awaited and fail-closed, like `admin.worker_journey_viewed`. Subject is the worker.
  // PII-free: the opaque admin and worker ids ONLY. Appended at the tail per protocol. v1.
  "admin.candidate_viewed": {
    version: 1,
    domain: "admin",
    payload: p.AdminCandidateViewedPayload,
  },

  // [B13] (#2567) — an AI task's fallback share crossed its threshold over the window, and the
  // matching recovery. Appended at the tail per protocol (never inserted above — the registry
  // is append-only, because an edited entry is a mutated event schema). Both v1, domain `ai`.
  // Spend-cap breaches need NO new name: `ai.spend_cap_exceeded` already IS that alert.
  "ai.fallback_alert_raised": {
    version: 1,
    domain: "ai",
    payload: p.AiFallbackAlertRaisedPayload,
  },
  "ai.fallback_alert_cleared": {
    version: 1,
    domain: "ai",
    payload: p.AiFallbackAlertClearedPayload,
  },

  // [#2566] Admin posting control. Six value-free events, appended at the tail per protocol.
  // The admin is the ACTOR on the envelope; each payload carries opaque ids + closed enums.
  // `job_posting.closed` is NOT reused: its `previous_status` admits draft | open only, and an
  // admin may close a paused/suspended row. `hidden` is a state separate from status.
  "job_posting.admin_closed": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingAdminClosedPayload,
  },
  "job_posting.hidden": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingHiddenPayload,
  },
  "job_posting.unhidden": {
    version: 1,
    domain: "job_posting",
    payload: p.JobPostingUnhiddenPayload,
  },
  "job.verification_updated": {
    version: 1,
    domain: "job",
    payload: p.JobVerificationUpdatedPayload,
  },
  "job.hidden": {
    version: 1,
    domain: "job",
    payload: p.JobHiddenPayload,
  },
  "job.unhidden": {
    version: 1,
    domain: "job",
    payload: p.JobUnhiddenPayload,
  },

  // [#2564] Company records. Appended at the tail per protocol. `payer.archived` /
  // `payer.restored` reuse the ADR-0037 lifecycle shape (`previous_status` / `new_status`), one
  // per LOGIN the company archive moved (the root and every active team member). The admin edit
  // is its own keys-only event. All v1; the admin is the envelope actor; no value rides along.
  "payer.archived": {
    version: 1,
    domain: "payer",
    payload: p.PayerLifecycleTransitionPayload,
  },
  "payer.restored": {
    version: 1,
    domain: "payer",
    payload: p.PayerLifecycleTransitionPayload,
  },
  "payer.company_updated": {
    version: 1,
    domain: "payer",
    payload: p.PayerCompanyUpdatedPayload,
  },

  // [#2561] ADR-0062 admin profile corrections. Appended at the tail per protocol. The admin is
  // the envelope actor for corrected/reverted; the worker's own edit fires the superseded event.
  // IDs + the closed fact key only — never the value, the previous value or the reason text.
  "admin.candidate_field_corrected": {
    version: 1,
    domain: "admin",
    payload: p.AdminCandidateFieldCorrectedPayload,
  },
  "admin.candidate_field_reverted": {
    version: 1,
    domain: "admin",
    payload: p.AdminCandidateFieldRevertedPayload,
  },
  "worker.admin_correction_superseded": {
    version: 1,
    domain: "worker",
    payload: p.WorkerAdminCorrectionSupersededPayload,
  },
  // #2752 — a worker linked as an institute (Campus) student. Ids only; see the payload.
  "worker.institute_linked": {
    version: 1,
    domain: "worker",
    payload: p.WorkerInstituteLinkedPayload,
  },
  // #2752 part C — the institute link ended (consent withdrawn, deletion, or not confirmed on an
  // open). Ids only; see the payload.
  "worker.institute_unlinked": {
    version: 1,
    domain: "worker",
    payload: p.WorkerInstituteUnlinkedPayload,
  },
  // #2752 item 10 — a named-company search grant stored, and revoked. Ids only; see the payload.
  "worker.institute_search_granted": {
    version: 1,
    domain: "worker",
    payload: p.WorkerInstituteSearchGrantPayload,
  },
  "worker.institute_search_revoked": {
    version: 1,
    domain: "worker",
    payload: p.WorkerInstituteSearchGrantPayload,
  },
  // #2752 part E — a Campus application taken, and withdrawn. Ids only; see the payload.
  "worker.institute_applied": {
    version: 1,
    domain: "worker",
    payload: p.WorkerInstituteApplicationPayload,
  },
  "worker.institute_application_withdrawn": {
    version: 1,
    domain: "worker",
    payload: p.WorkerInstituteApplicationPayload,
  },
  // #2752 item 5 — a company created from Campus (pending until its owner signs in).
  "payer.institute_company_created": {
    version: 1,
    domain: "payer",
    payload: p.PayerInstituteCompanyCreatedPayload,
  },
  // #2746 — a company asked RVM's placement team for a campus drive. IDS, ENUMS AND DATES ONLY;
  // never the contact or the roles note. v1.
  "campus_drive.requested": {
    version: 1,
    domain: "campus_drive",
    payload: p.CampusDriveRequestedPayload,
  },
  // #2746 — the placement team (BadaBhai Campus) scheduled, declined or completed a drive request.
  // IDS, ENUMS AND DATES ONLY; never the reason text. v1.
  "campus_drive.decided": {
    version: 1,
    domain: "campus_drive",
    payload: p.CampusDriveDecidedPayload,
  },
  // #2746 — the company cancelled its drive request. IDS AND ENUMS ONLY. v1.
  "campus_drive.cancelled": {
    version: 1,
    domain: "campus_drive",
    payload: p.CampusDriveCancelledPayload,
  },
  // #2991 — an admin erased one request's contact person (DPDP, at the contact's own request).
  // IDS ONLY; never the erased name or phone, never the reason. v1.
  "campus_drive.contact_erased": {
    version: 1,
    domain: "campus_drive",
    payload: p.CampusDriveContactErasedPayload,
  },
  // #2819 — a worker, a company or agency login, or an admin changed their theme. IDS AND ENUMS
  // ONLY. v1.
  "display_prefs.changed": {
    version: 1,
    domain: "display_prefs",
    payload: p.DisplayPrefsChangedPayload,
  },
  // #2747 item 7 — `payer.applicant_stage_changed` VERSION 2: a move to or from the outcome stages
  // `selected` / `hired`. A NEW NAME, as `resume.edited_v2` is: the v1 entry keeps its definition,
  // pinned to the first three stages, and still reports every move between them. Ids + closed
  // enums only, strict. v2.
  "payer.applicant_stage_changed_v2": {
    version: 2,
    domain: "payer",
    payload: p.PayerApplicantStageChangedV2Payload,
  },
  // #2753 item 6 — a worker left company search or came back to it (`worker_search_exits`,
  // migration 0169). One per real change, in the row's transaction. His consent is untouched. IDS
  // AND CLOSED VALUES ONLY, strict. v1.
  "worker.search_visibility_changed": {
    version: 1,
    domain: "worker",
    payload: p.WorkerSearchVisibilityChangedPayload,
  },
  // #2753 item 5 — the monthly "still looking?" check (`still_looking_checks`, migration 0173):
  // the sweep opened one for a worker, and he answered it (yes / not_now / hired). One per row
  // written, in the row's transaction. IDS AND CLOSED VALUES ONLY, strict. v1.
  "worker.still_looking_prompted": {
    version: 1,
    domain: "worker",
    payload: p.WorkerStillLookingPromptedPayload,
  },
  "worker.still_looking_answered": {
    version: 1,
    domain: "worker",
    payload: p.WorkerStillLookingAnsweredPayload,
  },
  // #2753 item 9 — a hire record (one company, worker and posting) changed: created, a status
  // move, or a source saying "hired" for the first time. Ids + closed values only, strict. v1.
  "hire.recorded": {
    version: 1,
    domain: "hire",
    payload: p.HireRecordedPayload,
  },
  // #2753 item 11 — an admin created or edited a pay-on-joining hire record (the pilot). IDS, PAISE
  // INTEGERS AND CLOSED VALUES ONLY; the admin note never rides along. v1.
  "pay_on_joining.recorded": {
    version: 1,
    domain: "pay_on_joining",
    payload: p.PayOnJoiningRecordedPayload,
  },
  // #2755 item 2 — a company marked as a test company, or the mark removed (`payers.is_test_account`).
  // One per real change. IDS AND ONE CLOSED REASON CODE ONLY, strict. v1.
  "admin.payer_test_account_marked": {
    version: 1,
    domain: "admin",
    payload: p.AdminPayerTestAccountMarkedPayload,
  },
  "admin.payer_test_account_unmarked": {
    version: 1,
    domain: "admin",
    payload: p.AdminPayerTestAccountUnmarkedPayload,
  },
  // #2755 item 8 — a call to a company whose credits ran out, logged by an admin from the call list
  // (`credit_call_log`). IDS AND ONE CLOSED RESULT CODE ONLY, strict. v1.
  "admin.credit_call_logged": {
    version: 1,
    domain: "admin",
    payload: p.AdminCreditCallLoggedPayload,
  },
  // #2755 item 9 — launch test A: a factory recorded by the desk with the profiles sent to it, or
  // its record changed (link, result, account, paid order). IDS, COUNTS AND CLOSED CODES ONLY,
  // strict: never the factory's name or phone, the link's text or a worker id. v1.
  "admin.launch_test_factory_recorded": {
    version: 1,
    domain: "admin",
    payload: p.AdminLaunchTestFactoryRecordedPayload,
  },
  "admin.launch_test_factory_updated": {
    version: 1,
    domain: "admin",
    payload: p.AdminLaunchTestFactoryUpdatedPayload,
  },
  // #2887 — a moved student's visibility turned on or off by an admin: one student, or a bulk call
  // (one import run, branch or course). In the transaction that changes the rows. v1.
  "admin.student_visibility_changed": {
    version: 1,
    domain: "admin",
    payload: p.AdminStudentVisibilityChangedPayload,
  },
  "admin.student_visibility_bulk_changed": {
    version: 1,
    domain: "admin",
    payload: p.AdminStudentVisibilityBulkChangedPayload,
  },
  // #2838 (ADR-0064 §4) — a company's all-candidates search reached half, or all, of its daily cap
  // on distinct workers shown pre-pay facts. Once per company per IST day per level. PII-free: the
  // company's anchor id, the level, the day and three counts. Appended at the tail per protocol. v1.
  "payer.candidate_search_volume_alert": {
    version: 1,
    domain: "payer",
    payload: p.PayerCandidateSearchVolumeAlertPayload,
  },
  // #2774 — the nightly credit balance audit found wallets whose balance, ledger and lots
  // disagree. ONE per failing run (an alert, counts only). v1.
  "payer.credit_balance_audit_failed": {
    version: 1,
    domain: "payer",
    payload: p.PayerCreditBalanceAuditFailedPayload,
  },
  // #2773 — the nightly Razorpay reconciliation found captured payments and paid orders that
  // disagree. ONE per failing day (an alert, counts only). v1.
  "payment.reconciliation_failed": {
    version: 1,
    domain: "payment",
    payload: p.PaymentReconciliationFailedPayload,
  },
  // #2890 — the daily flow check: one record per IST day (the admin's 14-day read), one breach
  // alert per IST day (the breach counter), and Campus's nightly report of what only it can see.
  // Counts only. v1.
  "flow_check.day_recorded": {
    version: 1,
    domain: "flow_check",
    payload: p.FlowCheckDayRecordedPayload,
  },
  "flow_check.breached": {
    version: 1,
    domain: "flow_check",
    payload: p.FlowCheckBreachedPayload,
  },
  "flow_check.campus_report_received": {
    version: 1,
    domain: "flow_check",
    payload: p.FlowCheckCampusReportReceivedPayload,
  },
  // #2967 — the daily synthetic run: one record per run, one breach alert per IST day. Closed
  // codes only. v1.
  "flow_check.synthetic_run_recorded": {
    version: 1,
    domain: "flow_check",
    payload: p.FlowCheckSyntheticRunRecordedPayload,
  },
  "flow_check.synthetic_run_failed": {
    version: 1,
    domain: "flow_check",
    payload: p.FlowCheckSyntheticRunFailedPayload,
  },
  // #2787 (parent #2754) — a moved Campus company was sent its first sign-in message on one channel.
  // Once per company per channel, ever. PII-free: ids, the channel and how it was told to sign in. v1.
  "payer.move_notice_sent": {
    version: 1,
    domain: "payer",
    payload: p.PayerMoveNoticeSentPayload,
  },
  // #3002 — an admin switched one trade's release flags: which trade, the two booleans after the
  // write, and the admin who made it. One event per REAL change (a set that changes nothing
  // writes nothing and emits nothing). The role kind is trade policy, not PII. v1.
  "trade_release.changed": {
    version: 1,
    domain: "trade_release",
    payload: p.TradeReleaseChangedPayload,
  },
  // #3048 — an admin changed one app and platform's minimum / latest build, store link or copy key:
  // old and new values of both builds, the link and key after the write, and the admin. One event
  // per REAL change (a set that changes nothing writes nothing and emits nothing). No PII. v1.
  "app_version.policy_changed": {
    version: 1,
    domain: "app_version",
    payload: p.AppVersionPolicyChangedPayload,
  },
  // Self-serve company registration (job-portal parity) — the payer completed their own
  // company profile. The payer is the envelope actor (unlike `payer.company_updated`,
  // which stays the admin's edit). KEYS ONLY, never a value. v1.
  "payer.company_profile_completed": {
    version: 1,
    domain: "payer",
    payload: p.PayerCompanyProfileCompletedPayload,
  },
  // #3121 — a company accepted the Terms of Service and Privacy Policy (at registration, or from
  // the non-blocking reminder for a company moved from Campus). Payer is the actor. No PII. v1.
  "payer.terms_accepted": {
    version: 1,
    domain: "payer",
    payload: p.PayerTermsAcceptedPayload,
  },
  // #3272 — a later Campus import batch refreshed a moved company's details (name, contact person,
  // city, GSTIN), each only where nobody changed it on BadaBhai since the import. System actor.
  // KEYS ONLY, never a value. v1.
  "payer.campus_details_refreshed": {
    version: 1,
    domain: "payer",
    payload: p.PayerCampusDetailsRefreshedPayload,
  },
  // #3285 — a publish refused because the company is not approved by an admin (the
  // COMPANY_APPROVAL_GATE_ENABLED switch). Before any write. FACELESS: ids and enums only. v1.
  "payer.publish_refused_unapproved": {
    version: 1,
    domain: "payer",
    payload: p.PayerPublishRefusedUnapprovedPayload,
  },
} as const satisfies Record<string, EventDefinition>;

/** Union of all known event names. */
export type EventName = keyof typeof EVENT_REGISTRY;

/** Runtime list of all known event names. */
export const EVENT_NAMES = Object.keys(EVENT_REGISTRY) as EventName[];

/**
 * B2 (#2555) — every name that carries a cost record. v1 rows stay readable;
 * v2 rows carry the spend-time test flag. Every spine read over cost MUST use
 * this list (never one name), or spend recorded after the cutover goes quiet —
 * the exact silence-as-health failure the loud-alert feature exists to end.
 */
export const AI_COST_EVENT_NAMES = ["ai.cost_recorded", "ai.cost_recorded_v2"] as const;

/** Inferred (output) payload type for a given event name — after defaults applied. */
export type PayloadOf<N extends EventName> = z.infer<(typeof EVENT_REGISTRY)[N]["payload"]>;

/** Input payload type for a given event name — fields with defaults are optional. */
export type PayloadInputOf<N extends EventName> = z.input<(typeof EVENT_REGISTRY)[N]["payload"]>;

/** Type guard: is the given string a registered event name? */
export function isEventName(value: unknown): value is EventName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(EVENT_REGISTRY, value);
}

/** Look up the registry entry for an event name. */
export function getEventDefinition<N extends EventName>(name: N): (typeof EVENT_REGISTRY)[N] {
  return EVENT_REGISTRY[name];
}
