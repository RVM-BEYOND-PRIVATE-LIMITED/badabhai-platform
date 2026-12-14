import { z } from "zod";

/**
 * Event domains group event names by the part of the system they belong to.
 * The domain is always the prefix of an event name (e.g. `worker.created`).
 */
export const EVENT_DOMAINS = [
  "worker",
  "consent",
  "chat",
  "voice_note",
  "profile",
  "resume",
  // Per-trade interview preparation kit (TD24, Task 4). Deterministic, render-once,
  // PII-FREE (kits are per-trade, never per-worker).
  "interview_kit",
  "action",
  "ai",
  // Reach foundation (ADR-0005, TD8): the worker-side behavioural record the
  // matching/LEARN layer reads. Defined now; emitted when the Phase-2 feed surface
  // ships. PII-free (worker_id + opaque job_id + signals only).
  "feed",
  "application",
  // Ops-created job postings (ADR-0012): vacancy-banded, stored-only. Created/
  // updated/closed by ops; PII-FREE (ids/enums/booleans/key-arrays only — never
  // org/role/location/description free text).
  "job_posting",
  // Contact Unlock + Reveal (ADR-0010, Stream A) — the routed-disclosure monetization
  // spine. PII-FREE by construction: ids + enums + counts ONLY. The revealed contact /
  // proxy number / relay destination NEVER appears in any payload (CLAUDE.md invariant 2,
  // ADR-0010 §6.2 / Phase-0 F-5). `payment` is the MOCK credit ledger in alpha
  // (real_call:false on every event); a real gateway is a later human-gated stream.
  "unlock",
  "contact",
  "payment",
  // Config-driven Pricing Engine (ADR-0013) — catalog/coupon changes + redemptions.
  // PII-FREE: product/tier/coupon CODES + integer ₹ amounts + percentages ONLY; never
  // a payer name, a worker identity, or old/new VALUES (field KEYS only on changes).
  "pricing",
  // Per-payer hiring capacity (ADR-0016) — the payer's concurrent-active-vacancy
  // ALLOWANCE purchase. PII-FREE & faceless: opaque payer_id + tier CODE + integer
  // ₹/counts ONLY (`real_call:false` in alpha — mock payments). Distinct from
  // `pricing` (catalog edits) — this is the entitlement-GRANT money movement.
  "capacity",
  // Posting-plan LIFECYCLE transitions (ADR-0016 D3) — a plan moved paused↔active as
  // the payer's capacity is exceeded/restored. DISTINCT from `job_posting.*` (posting
  // content/purchase): this domain is the plan's serving-state machine. PII-FREE:
  // ids + an enum reason ONLY.
  "posting_plan",
  // WhatsApp invite funnel (ADR-0020) — referral deep-link create/click/accept +
  // PII-FREE attribution. ids/enums ONLY (opaque invite_id + worker ids); never a
  // phone, name, or the shared link's downstream PII.
  "invite",
  // Worker re-engagement messaging (ADR-0020) — the consent-gated send lifecycle
  // (requested/sent/suppressed/failed) over the WhatsApp provider. PII-FREE: the
  // phone/template-body NEVER appears; only ids + the template id + enums +
  // real_call. Mock provider in alpha (real_call:false).
  "messaging",
  // PACE supply-widening (ADR-0021) — deterministic supply-widening waves + ops
  // alert (the "release waves" slice of ADR-0011's PACE triad). PII-FREE & faceless:
  // opaque job_id + the widen-stage enum + supply COUNT + elapsed hours ONLY; never
  // a worker, employer, or location. No LLM on this path (invariant 4).
  "pace",
  // Self-serve payer account auth (ADR-0019 Decision B — closes R16/LC-1/TD33). The
  // payer signup/login/session lifecycle behind PayerAuthGuard. PII-FREE & FACELESS:
  // the payer's email/phone/org-name NEVER appears (those are the new B-R2 PII class,
  // stored ONLY in `payers`, encrypted) — only the opaque `payer_id` + role + the
  // login-method enum + booleans. Mirrors `worker.*` auth events for the payer principal.
  "payer",
  // The `jobs` ENTITY lifecycle (ADR-0022 Agency Supply Portal demand slice) — DISTINCT
  // from `job_posting` (ADR-0012, the ops vacancy register, a different entity). The
  // faceless demand row create/update/close, owned by `jobs.payer_id`. PII-FREE: opaque
  // ids + coarse non-PII bands (trade slug / city / pay / experience) ONLY; never an
  // employer name, address, or worker identity.
  "job",
  // AGENCY supply-attribution funnel (ADR-0022) — the payer-axis sibling of `invite.*`
  // (the worker→worker funnel). PII-FREE: opaque agency_invite_id + opaque payer/worker
  // ids + the channel enum + an optional non-PII campaign tag ONLY; never a phone, name,
  // email, or message body. `agency_invite.accepted` is emitted ONLY after consent (#6).
  "agency_invite",
  // AGENCY financial KYC lifecycle (ADR-0022 module 1, Amendment 2). FINANCIAL-PII-FREE on
  // the spine: the PAN/bank/IFSC/holder-name live encrypted ONLY in `agency_kyc` (ADR-0004);
  // the ONLY tokens here are the opaque agency `payer_id`, the `status` enum, an opaque
  // `verified_by` admin id, and a reject-reason CODE. Never a PAN/bank/name value.
  "agency_kyc",
  // AGENCY commission payout lifecycle (ADR-0022 modules 3+7, Amendment 2). PII-FREE: ₹
  // amounts (whole rupees) + opaque ids + a reason CODE only. MOCK — `paid` is inert (no real
  // disbursement; real outbound money is the §7 launch gate).
  "agency_payout",
  // Admin Ops Portal — the 4th privileged principal (ADR-0025). The admin auth/session
  // lifecycle + governed actions + reason-gated PII-reveal audit. PII-FREE & FACELESS by
  // construction: the admin's OWN email lives encrypted ONLY in `admin_users` (never in an
  // event); the ONLY identity token here is the opaque `admin_id` (== `admin_users.id`).
  // `admin.action_performed`/`admin.pii_viewed` carry an action/reason CODE + a target/
  // subject id — NEVER a changed value or the revealed PII (CLAUDE.md invariant #2).
  // `admin.worker_journey_viewed` (Phase 6) is the same posture for a READ: opaque
  // admin/worker/session ids + a view enum, never a question key or any free text.
  "admin",
  // Skill-canonicalization vocabulary (ADR-0030 / FORK-B-1) — the unresolved-phrase
  // growth queue. PII-FREE & hash-only: the phrase text (already pseudonymized at rest,
  // SG-1) NEVER rides the spine — only its sha256, the domain slug, lang, and a count.
  "skill",
  // AI job-posting chat (ADR-0035) — the payer-facing conversational front door onto the
  // EXISTING job-posting create path. A DISTINCT domain from `job_posting` (ADR-0012), for
  // the same reason ADR-0012 split itself from `job` (ADR-0009): a chat SESSION is a
  // different entity with its own lifecycle from the posting it may eventually produce, so
  // conflating them would either fire `job_posting.*` for a row that does not exist yet or
  // retrofit shipped `job_posting.*` payloads with chat fields they were never versioned for
  // (invariant #8). PUBLISH gets NO event here — it reuses the existing `job_posting.created`
  // emitted by `JobPostingsService.createForPayer`; this domain adds no second writer of it.
  // PII-FREE: opaque session/payer/message ids + the message-type enum ONLY — never the
  // payer's typed message, never a draft field VALUE, and never the payer's organisation
  // name (which this chat does not ask for and never sees — ADR-0035 §Decision 3).
  "job_posting_chat",
  // WORKER-REFERRAL activation bonus (blocker B4 / §X.6) — the MOCK ₹20 accrual ledger for
  // the worker→worker funnel. A DISTINCT domain from `invite` (the funnel STAGES) and from
  // `agency_payout` (the agency's commission on a different identity axis): this is money
  // owed to a WORKER for a qualified referral, and conflating it with either would make an
  // unpaid worker accrual indistinguishable from a funnel step or an agency commission on
  // the spine. PII-FREE: opaque worker/accrual ids + a whole-rupee integer ONLY — never a
  // phone, a phone_hash, or a name. MOCK: nothing disburses (real money is the §7 gate).
  "referral",
  // Occupation Intelligence Engine (Phase 8) — the deterministic retrieval ladder's growth
  // loop. A DISTINCT domain from `skill`, deliberately: that domain covers the ESCO/O*NET
  // skill vocabulary, this one covers the NCO-2015 OCCUPATION catalogue, and the follow-up
  // work differs — a skill miss becomes a `skill_alias`, an occupation miss becomes a
  // `job_domain_alias`. Sharing a domain would make the two queues indistinguishable to any
  // consumer reading the spine. PII-FREE: a sha256 of an already-pseudonymized phrase, a
  // language tag and a count — never the worker's words.
  "occupation",
  // #997 — worker-authored app feedback, on its way to the admin console. A DISTINCT domain
  // from `worker` (identity lifecycle: created/otp/name/photo) and from `action` (the
  // behavioural telemetry sink): this is a worker deliberately ADDRESSING the platform in
  // their own words, and it is the only domain whose system-of-record row is unbounded free
  // text. Keeping it separate means a consumer counting feedback volume never has to
  // subtract lifecycle noise. PII-FREE ON THE SPINE BY CONSTRUCTION: the payload carries a
  // category, a LENGTH and a build stamp — the words themselves live in `worker_feedback`
  // and never in an event.
  "feedback",
  // E0 — the in-app RELAY: a payer and a worker messaging over a granted unlock
  // (`docs/agent/phases/E0_BUILD.md`; docs/decisions/E0_RELAY_DECISION_2026-09.md). A
  // DISTINCT domain from `unlock` (the ENTITLEMENT lifecycle: requested/granted/denied/
  // revealed) and from `chat` (worker↔AI): a relay message is neither, and conflating
  // either would make a conversation indistinguishable from a grant or from the worker's
  // own AI interview. PII-FREE: opaque unlock/message ids + a direction enum + counts ONLY
  // — never the body, never a phone, never a name, never an employer identity.
  "relay",
  // #2746 — a company's request for a campus drive at RVM (`campus_drive_requests`): requested
  // by the company, decided by RVM's placement team in BadaBhai Campus, cancelled by the company.
  // A DISTINCT domain from `job_posting`: a drive request is its own row with its own lifecycle,
  // and its posting link is optional. IDS, ENUMS AND DATES ONLY: the contact person, the roles
  // note and the placement team's reason live on the row alone, never on the spine.
  "campus_drive",
  // #2819 — one login's display preference (`display_prefs`): a worker, a company or agency login,
  // or an admin chose a theme. A DISTINCT domain from `worker` / `payer` / `admin`: the same row
  // shape and the same event serve all three logins, and the subject kind rides the payload. IDS
  // AND ENUMS ONLY: an opaque id, the subject kind and the two themes.
  "display_prefs",
  // #2753 item 9 — one hire record per company, worker and posting (`hires`). A DISTINCT domain
  // from `payer` and `worker`: one record is moved by the company, the worker and the worker desk
  // alike, and the source rides the payload. IDS AND CLOSED VALUES ONLY.
  "hire",
  // #2753 item 11 — the pay-on-joining pilot's hire record (`pay_on_joining_hires`), written by
  // hand by an admin. A DISTINCT domain from `payer` / `admin`: the record is its own row with its
  // own lifecycle, and nothing on it is automated. IDS, PAISE INTEGERS AND CLOSED VALUES ONLY: the
  // admin's note never rides the spine, and no name, phone or company name exists to ride it.
  "pay_on_joining",
  // #2749 part 4 — a GST invoice (`invoices`) and a GST credit note (`credit_notes`). DISTINCT
  // domains from `payment`: each is its own tax record with its own gap-free number series, issued
  // in the settle's or the refund's transaction. IDS, THE FINANCIAL YEAR AND PAISE ONLY: no GSTIN,
  // name, address or number.
  "invoice",
  "credit_note",
  // #3223 — a payment receipt (`payment_receipts`), issued instead of a GST invoice while the
  // seller is not GST-registered. Its own domain: its own record with its own gap-free series.
  // IDS, THE FINANCIAL YEAR AND PAISE ONLY: no name, address or number.
  "receipt",
  // #3227 — an online interview (Google Meet) with a Campus student: scheduled, cancelled, and its
  // recording ready. Its own domain: its own row with its own lifecycle. IDS, CLOSED CODES AND TIMES
  // ONLY: never the Meet link, the recording link or an email.
  "online_interview",
  // #2751 items 4 to 13 - a company's prepaid Managed Hiring order for one job: its checkout, the
  // clock, the desk's phone-confirmed tracker, the extension and the end, and the callback request
  // a job above the largest tier gets. A DISTINCT domain from `payment` (the money rides
  // `payment.*`) and `payer`: the order is its own row with its own lifecycle. IDS, CLOSED CODES,
  // INTEGERS AND TIMES ONLY; the staff note never rides the spine.
  "managed_hiring",
  // #2890 — the daily flow check across BadaBhai and Campus: a day's counts, its breach alert, and
  // Campus's nightly report. A DISTINCT domain: no event here is about one posting, application or
  // company; each is an aggregate over the whole flow. COUNTS, CLOSED CHECK NAMES AND TIMES ONLY.
  "flow_check",
  // #3002 — one trade's release switch (which trades a company may post, which trade forms are
  // live). A DISTINCT domain from `admin` (the actor's identity and the audit row) and from
  // `job_posting` (the inventory the switch gates): the switch is its own row with its own
  // lifecycle. IDS AND CLOSED VALUES ONLY: the role kind, the two booleans, the admin id.
  "trade_release",
  // #3048 — the minimum supported app build per app and platform (who gets "Update required"). A
  // DISTINCT domain from `admin` (the actor) and from any worker or payer domain: the policy is
  // its own row with its own lifecycle. CLOSED VALUES, INTEGERS AND THE ADMIN ID ONLY.
  "app_version",
] as const;
export const EventDomain = z.enum(EVENT_DOMAINS);
export type EventDomain = z.infer<typeof EventDomain>;

/**
 * Who/what triggered the event.
 * - worker: a blue/grey-collar candidate using the worker app
 * - payer: an employer/staffing customer (Phase 2+)
 * - agent: a sourcing agent (Phase 2+)
 * - ops: internal BadaBhai operator
 * - system: automated background process
 * - ai_service: the FastAPI AI service
 * - admin: an authenticated Admin Ops Portal principal (ADR-0025, the 4th principal —
 *   DISTINCT from `ops`, which is the shared-secret service caller). The `actor_id` is
 *   the opaque `admin_users.id`; the admin's email/role-name VALUE never appears.
 */
export const ACTOR_TYPES = [
  "worker",
  "payer",
  "agent",
  "ops",
  "system",
  "ai_service",
  "admin",
] as const;
export const ActorType = z.enum(ACTOR_TYPES);
export type ActorType = z.infer<typeof ActorType>;

/** The primary entity an event is about. */
export const SUBJECT_TYPES = [
  "worker",
  "consent",
  "chat_session",
  "chat_message",
  "voice_note",
  "profile",
  "resume",
  // A per-trade interview kit. The subject_id is the deterministic kit id
  // (`{tradeKey}:v{contentVersion}`), NOT a worker — kits carry no PII.
  "interview_kit",
  "ai_job",
  // A job/opening the worker is shown / applies to / skips (Reach foundation). The
  // job entity itself is Phase-2; the id is an opaque reference here.
  "job",
  // An ops-created job posting (ADR-0012). The subject_id is the job_postings row
  // id — carries no PII (org/role/location/description never appear in events).
  "job_posting",
  // A routed-contact unlock grant (ADR-0010). The subject_id is the opaque unlock_id;
  // it carries NO PII (the only identity join is worker_id, inside the payload).
  "unlock",
  // A pricing catalog entity (ADR-0013) — a plan/discount/coupon row. The subject_id
  // is the opaque catalog row id; carries no PII (codes + amounts only).
  "pricing_plan",
  // A paid posting PLAN row (ADR-0016) — the subject of `posting_plan.paused/resumed`.
  // The subject_id is the opaque posting_plans row id; carries no PII (the job_posting
  // and payer ids live in the payload, both opaque/faceless).
  "posting_plan",
  // A referral invite (ADR-0020). The subject_id is the opaque invites row id; carries
  // no PII (inviter/invited worker ids live in the payload, both opaque).
  "invite",
  // A self-serve payer account (ADR-0019 Decision B). The subject_id is the opaque
  // `payers.id` (== the faceless `payer_id`); carries NO PII (the payer's email/phone/
  // org-name live ONLY in `payers`, encrypted — never in an event). The subject of the
  // `payer.*` auth lifecycle events.
  "payer",
  // An agency referral invite (ADR-0022). The subject_id is the opaque `agency_invites`
  // row id; carries NO PII (inviter payer + invited worker ids live in the payload, both
  // opaque). The subject of the `agency_invite.*` funnel events. (The `job` subject above
  // already serves the `job.*` lifecycle events — no new subject is needed for those.)
  "agency_invite",
  // An agency MOCK payout request (ADR-0022 Amendment 2). The subject_id is the opaque
  // `agency_payout_requests` row id; carries NO PII (₹ amount + agency payer id live in the
  // payload, both opaque/faceless). The subject of `agency_payout.requested`/`.paid`.
  // (`agency_kyc.*` uses the `payer` subject above — the agency's own account; `agency_payout
  // .accrued` uses the `unlock` subject — the revenue event; `.blocked` uses `payer`.)
  "agency_payout_request",
  // An admin session (ADR-0025). The subject_id is the opaque `admin_users.id` whose
  // session was started/revoked; carries NO PII (the admin's email lives encrypted in
  // `admin_users`, never in an event). The subject of `admin.session_started` /
  // `admin.session_revoked`. (`admin.action_performed` / `admin.pii_viewed` use the
  // TARGET entity's subject — e.g. `worker` for a reveal — not this one.)
  "admin_session",
  // A platform operational/provider kill-switch (ADR-0025 ADMIN-3c, OQ-6). The subject of
  // `admin.kill_switch_pause_requested` — an admin's audited INTENT to PAUSE (safe-direction
  // only; never enable). The switch is named by the closed `switch_key` enum IN the payload,
  // so the subject_id is null (a switch is not a uuid entity). Carries NO PII / NO value.
  "kill_switch",
  // An unresolved_phrase growth-queue row (ADR-0030/FORK-B-1). subject_id = the row uuid;
  // the phrase text (pseudonymized at rest) NEVER rides the spine — hash-only payload.
  "skill_phrase",
  // An unresolved_phrase row in the OCCUPATION scope (OIE Phase 8, migration 0070). Same
  // table as `skill_phrase`, deliberately DIFFERENT subject: the two queues are worked by
  // different people producing different artefacts (a `skill_alias` versus a
  // `job_domain_alias`), so a consumer filtering the spine must be able to tell them apart.
  // Hash-only payload, same as its sibling.
  "occupation_phrase",
  // An AI job-posting chat SESSION (ADR-0035). The subject_id is the opaque
  // `payer_job_posting_chat_sessions.id`. DISTINCT from `chat_session` (the worker
  // profiling conversation, a different principal AND a different table) — reusing that
  // subject would make a payer conversation indistinguishable from a worker one on the
  // audit spine. Carries NO PII (the payer id in the payload is opaque; the transcript
  // and the draft's field values never enter a payload).
  "payer_job_posting_chat_session",
  // One message row in an AI job-posting chat (ADR-0035). The subject_id is the opaque
  // `payer_job_posting_chat_messages.id`. `body_text` NEVER appears in a payload — only
  // the message id and its type enum. Sibling of `chat_message`, kept separate for the
  // same reason as the session subject above.
  "payer_job_posting_chat_message",
  // A worker-referral activation-bonus ACCRUAL row (blocker B4 / §X.6). The subject_id is the
  // opaque `referral_bonus_accruals.id`; it carries NO PII (the inviter/invited worker ids live
  // in the payload, both opaque). Deliberately NOT the `worker` subject: the subject of an
  // accrual is the LEDGER ROW, and using `worker` would make one worker's ledger entry
  // indistinguishable from their account events on the spine. MOCK — nothing disburses.
  "referral_bonus",
  // A shareable referral LINK — the B4 resolver primitive. The subject_id is the opaque
  // `referral_links.id`, NEVER the `code` (a bearer token: anyone holding it can claim the
  // referral, which is why `invite.clicked` omits its code too). The subject of
  // `referral.link_created` / `.link_clicked` / `.install_claimed`.
  //
  // DISTINCT from `invite` / `agency_invite` on purpose: those subjects are an INVITE (a
  // who-invited-whom relationship in one of two funnels), while this is the SHARING artifact
  // that sits in front of both and can also be a campaign or QR link owned by nobody.
  // Collapsing them would make a campaign click indistinguishable from a worker referral.
  "referral_link",
  // One DISCOVERED SKILL CANDIDATE awaiting (or carrying) a human review decision — migration
  // 0093. The subject_id is the opaque `skill_candidate.candidate_id`, deterministic in
  // (run_id, cluster_key). Carries NO PII: the only column on that table's family that can hold
  // worker-derived wording is `skill_candidate_source.original_text`, and it never enters a
  // payload (`admin.action_performed` is value-free — the decision, the reason and the proposed
  // label live on the SoR row alone).
  //
  // DELIBERATELY NOT `skill_phrase`: that subject is a phrase in the SHIPPED taxonomy, while a
  // candidate is a PROPOSAL about one — with its own lifecycle, its own reviewer, and its own
  // corpus fingerprint. Collapsing them would make "an admin approved a new skill" indistinguishable
  // from "the taxonomy already had one", which is the one distinction the whole review layer exists
  // to keep. And not `admin_session` either: pivoting the spine on the reviewer's session answers
  // "what did this admin do" but not "what happened to this candidate", and the second question is
  // the one a taxonomy decision has to survive being asked years later.
  "skill_candidate",
  // #2750 item 1 — one revision of the credit rules' settings (`credit_rules_config.id`). The
  // subject of the `admin.action_performed` an edit emits (`credit_rules_changed`). Carries NO PII
  // and no value: which keys moved, from what to what, and the admin's reason live on the
  // `audit_logs` row of the same transaction. Not `payer`: a revision applies to every company.
  "credit_rules_config",
  // #2751 items 4 to 13 - one Managed Hiring order (`managed_hiring_orders.id`), the subject of
  // every `managed_hiring.order_*` and `managed_hiring.interest_*` event. Carries NO PII: the
  // company, job, payment and worker ids ride the payload. (`managed_hiring.callback_requested` is
  // about the job, so its subject is `job_posting`.)
  "managed_hiring_order",
  // #3227 — an online interview (Google Meet) with a Campus student: its id.
  "online_interview",
] as const;
export const SubjectType = z.enum(SUBJECT_TYPES);
export type SubjectType = z.infer<typeof SubjectType>;

/** Deployment environment, carried in event metadata. */
export const ENVIRONMENTS = ["development", "test", "staging", "production"] as const;
export const Environment = z.enum(ENVIRONMENTS);
export type Environment = z.infer<typeof Environment>;
