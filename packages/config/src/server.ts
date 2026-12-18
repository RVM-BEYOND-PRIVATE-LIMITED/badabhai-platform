import { isIP } from "node:net";
import { z } from "zod";
import {
  booleanFromString,
  featureRolloutMode,
  fractionFromString,
  sellerGstMode,
  portSchema,
  positiveIntFromString,
  uuidListFromString,
  nodeEnvSchema,
  isDevEnv,
  formatEnvError,
} from "./shared";
import { flowCheckThresholdsFromString } from "./flow-check";

/**
 * Server-side (secret-bearing) configuration.
 *
 * SECURITY: this schema includes the Supabase service-role key and LLM/STT
 * secrets. It must ONLY be loaded in backend services (NestJS API, FastAPI is
 * separate). NEVER import this from the web/worker frontends — use
 * `@badabhai/config/public` there.
 *
 * Most fields are optional with safe local defaults so the API can boot in dev
 * without every secret. Real AI calls are gated separately (see
 * `assertRealAiConfig`) so the system fails closed rather than half-configured.
 */
/**
 * Dev-only PII secrets. They keep local boot + tests working without real
 * secrets; production MUST override both (enforced by assertPiiCryptoConfig).
 */
export const DEV_PII_HASH_PEPPER = "dev-insecure-pii-pepper-change-me";
export const DEV_PII_ENCRYPTION_KEY = Buffer.alloc(32).toString("base64"); // 32 zero bytes

/**
 * Dev-only JWT signing secret. Keeps local boot + tests working without a real
 * secret; production MUST override it (enforced by assertAuthConfig).
 */
export const DEV_JWT_SECRET = "dev-insecure-jwt-secret-change-me";

/**
 * Dev-only PIN pepper (ADR-0026 Phase 3). DISTINCT from DEV_PII_HASH_PEPPER: the device-
 * unlock PIN is hashed (scrypt) with its OWN server pepper so the PIN KDF is cryptographically
 * independent of the phone/IP HMAC pepper. Keeps local boot + tests working; production MUST
 * override it (enforced by assertAuthConfig — fail-closed), exactly like PII_HASH_PEPPER.
 */
export const DEV_PIN_PEPPER = "dev-insecure-pin-pepper-change-me";

/**
 * Dev-only ADMIN session signing secret (ADR-0025 ADMIN-1). DISTINCT from DEV_JWT_SECRET:
 * the admin session is signed with its OWN secret so an admin token is cryptographically
 * unrelated to a worker/payer token (defense-in-depth behind the `typ:"admin"` audience
 * pin + the separate Redis namespace). Keeps local boot + tests working; production MUST
 * override it (enforced by assertAdminAuthConfig — fail-closed).
 */
export const DEV_ADMIN_JWT_SECRET = "dev-insecure-admin-jwt-secret-change-me";

/**
 * An optional secret where the EMPTY STRING means "not configured", exactly like an absent one.
 *
 * WHY THIS IS NOT PEDANTRY. `docker-compose*.yml` declares provider credentials as
 * `NAME: ${NAME:-}` pass-throughs so the owner can arm them from the box with no code change.
 * That form does not omit the variable when it is unset — it sets it to the EMPTY STRING. A bare
 * `z.string().url().optional()` accepts `undefined` and REJECTS `""`, so the moment a credential
 * is declared-but-unconfigured the whole config parse throws and the container will not boot.
 * The failure looks like a deploy break rather than what it is: an unset optional secret.
 *
 * Downstream this changes nothing. Every consumer already tests these with a falsy check
 * (`if (!config.SUPABASE_URL)`), so `""` and `undefined` were always the same answer to
 * "is this configured" — the schema was the only layer that disagreed, and it disagreed fatally.
 *
 * IT DOES NOT WEAKEN VALIDATION. Only the empty string is reclassified; a non-empty malformed
 * value is still rejected exactly as before, which is the half worth keeping.
 */
function optionalSecret<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess((v) => (v === "" ? undefined : v), schema.optional());
}

export const serverEnvSchema = z.object({
  NODE_ENV: nodeEnvSchema,

  // Core datastores
  DATABASE_URL: z.string().url().default("postgresql://badabhai:badabhai@localhost:5432/badabhai"),
  // postgres.js pool size. Was hardcoded to 10 in `createDbClient`, which is not a safe
  // constant when the target is a SHARED Supabase pooler: session mode caps TOTAL clients
  // (15 on the current plan) across every process pointed at it — every developer's API, and
  // the deployed services. One API instance claiming 10 is two-thirds of that budget.
  //
  // The failure this fixes is NOT "slow": postgres.js opens a new connection when its pool has
  // none free, and a refusal there REJECTS THE QUERY rather than waiting for one of its own
  // idle connections. So a write fails outright while the process holds perfectly usable idle
  // connections. Transactional writes are hit first and hardest, because `sql.begin` must hold
  // a connection for the whole transaction — which is why admin invite (create + event in one
  // transaction, required for atomicity) broke while single-statement reads kept working.
  //
  // Keep it at or below your fair share of the pooler's limit. Deliberately NOT defaulted
  // here: the sane value differs by environment (production owns its database and wants the
  // full pool; a developer shares one pooler with the whole team and wants a small slice), and
  // a single default cannot be right for both. {@link resolveDbPoolMax} applies that rule, so
  // an unset value is a supported state rather than something every developer must configure.
  DB_POOL_MAX: z.coerce.number().int().positive().max(100).optional(),
  REDIS_URL: z.string().url().default("redis://localhost:6379"),

  // Supabase (backend only). `optionalSecret`, NOT a bare `.optional()` — see its definition:
  // a container that declares these as pass-throughs sets them to "" when unconfigured, and ""
  // would otherwise fail `.url()` / `.min(1)` and take the whole process down at boot.
  SUPABASE_URL: optionalSecret(z.string().url()),
  SUPABASE_SERVICE_ROLE_KEY: optionalSecret(z.string().min(1)),
  // Private Storage bucket holding the full worker-conversation JSON artifact
  // (transcript + final state snapshot). Backend/service-role access ONLY — never
  // reachable by web/Flutter. Object keys carry opaque UUIDs only (no PII). See
  // ADR-0003. Reuses SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (Storage Mode A).
  CONVERSATIONS_BUCKET: z.string().min(1).default("worker-conversations"),
  // Private Storage bucket holding rendered resume PDFs (TD5). Backend/service-role
  // access ONLY — same Storage Mode A as CONVERSATIONS_BUCKET. Object keys are opaque
  // UUIDs (worker_id/resume_id) only; the worker's name lives INSIDE the PDF bytes,
  // never in the path. MUST be created PRIVATE out-of-band (anon denied); RLS only
  // covers Postgres tables, not Storage object ACLs.
  RESUMES_BUCKET: z.string().min(1).default("worker-resumes"),
  // ADR-0026 Phase 5 (security Finding 1) — private Storage bucket for raw worker AUDIO
  // (voice-note blobs). EMPTY DEFAULT is deliberate: voice upload is a Phase-1 placeholder —
  // the client supplies a `voice_notes.storage_path` (e.g. "worker/sess/v1.ogg") but there is
  // NO backend audio bucket today, so DSAR audio erasure is a WIRED-BUT-DORMANT seam. When a
  // real audio bucket lands, set this (or store audio under conversationWorkerPrefix) so
  // AccountDeletionService erases the audio blobs that hold raw PII (the transcript lives on
  // the row, erased by the cascade; the blob at storage_path must be erased here). Unset → skip.
  VOICE_NOTES_BUCKET: z.string().default(""),
  // ADR-0032 — private Storage bucket for worker profile PHOTOS (a face photo is a
  // high-sensitivity PII class). Same Storage Mode A (service-role, backend-only);
  // object keys are opaque `photos/{workerId}/{uuid}.jpg` (server-chosen, never
  // client-supplied). EMPTY DEFAULT is deliberate (voice pattern): while unset the
  // photo endpoints 503 fail-closed and the feature is inert. Setting it (the bucket
  // `worker-profile-photos` exists PRIVATE, provisioned out-of-band) simultaneously
  // arms the account-deletion erase leg — no gap where photos exist but erasure is
  // dormant. The photo is for the worker's OWN app + OWN resume PDF only — it must
  // NEVER reach the payer surface, the disclosure PDF, events, ai_jobs, or logs.
  WORKER_PHOTOS_BUCKET: z.string().default(""),
  /**
   * Layer A (e) — private Storage bucket for the worker's PORTFOLIO media (photos/videos).
   *
   * SAME DORMANCY CONTRACT as the photos bucket above: empty means the feature is dark and the
   * mint route answers 503. Same Storage Mode A (service-role, backend-only) and the same
   * server-chosen opaque key shape: `portfolio/{workerId}/{uuid}.{ext}`, never client-supplied.
   * External LINKS need no bucket at all — they are stored as URLs on `worker_portfolio`.
   */
  WORKER_PORTFOLIO_BUCKET: z.string().default(""),
  /**
   * #3115 (switch-over phase 2b) — private Storage bucket for COMPANY LOGOS (`company-logos`).
   * Same dormancy contract: empty = the logo routes answer 503 and nothing can be uploaded, so
   * nothing can be orphaned. Server-chosen keys `company-logos/{payerId}/{uuid}.{ext}`; readers get
   * short-lived signed links. Setting it arms the company deletion's logo sweep in the same act.
   */
  COMPANY_LOGOS_BUCKET: z.string().default(""),
  // #1191 — private Storage bucket for the images a worker attaches to a FEEDBACK
  // submission. Same Storage Mode A (service-role, backend-only) and the same
  // server-chosen opaque key shape as the photos bucket above:
  // `feedback-attachments/{workerId}/{uuid}.jpg`, never client-supplied.
  //
  // EMPTY DEFAULT IS DELIBERATE AND IS THE SHIPPED CONTRACT, not a placeholder: the
  // Flutter client is ALREADY RELEASED against this route and degrades honestly on a
  // 503 — it drops the image and still submits the worker's typed message. So while
  // this is unset the mint 503s fail-closed, the feature is inert, and nobody loses
  // feedback. Setting it (the bucket exists PRIVATE, provisioned out-of-band with its
  // own `file_size_limit` and `allowed_mime_types`) arms the whole path at once.
  //
  // ERASURE IS THE PREFIX SWEEP THE PHOTOS BUCKET ALREADY DOES: the key is worker-
  // scoped, so account deletion removes these with the same mechanism. A DIFFERENT
  // bucket from the photos one on purpose — a face photo and a screenshot of a broken
  // screen are different sensitivity classes and get different retention and different
  // mime allowlists; sharing one bucket would fuse those two decisions forever.
  WORKER_FEEDBACK_ATTACHMENTS_BUCKET: z.string().default(""),
  // ADR-0041 (RI-1) — private Storage bucket for a résumé a worker UPLOADS. Storage Mode A,
  // backend-only, server-chosen opaque key `resume-uploads/{workerId}/{uuid}.{pdf|docx|jpg|png}`.
  //
  // A DIFFERENT BUCKET FROM EVERY OTHER ONE, and deliberately so. This is the densest single
  // artefact of personal data a worker owns — name, address, email, employers, past salaries,
  // sometimes a PAN or Aadhaar — and under ruling D6 it is retained PERMANENTLY. Its mime
  // allowlist (pdf/docx/jpeg/png) and its size cap are therefore its own decisions, and sharing
  // a bucket with photos or feedback would fuse three different retention postures forever.
  //
  // EMPTY DEFAULT IS THE FEATURE'S OFF SWITCH, not a placeholder: while unset, the mint, the
  // confirm and the parse enqueue all 503 (dormancy covers every door — the #1245 lesson, where
  // only the mint checked the bucket and rows could still be registered for audio that had
  // nowhere to live). Setting it arms the account-deletion prefix sweep in the same act, so
  // there is no window where résumés exist and erasure is dormant.
  //
  // NOT the résumés BadaBhai generates — those live in `RESUMES_BUCKET` and are outbound. This
  // one is inbound and is never rendered, never served to a payer, and never printed on a sheet.
  RESUME_UPLOADS_BUCKET: z.string().default(""),
  // ADR-0041 (RI-1) — hard ceiling on an uploaded résumé, checked against Storage object-info at
  // confirm (the signed URL cannot constrain what the client actually PUTs). 10 MiB: a text-layer
  // PDF is tens of KB, but D3 accepts a PHOTO of a printed sheet, and a modern phone camera JPEG
  // is routinely 4-8 MB. Sized for that, not for the PDF. The bucket carries its own
  // `file_size_limit` as the outer wall; this is the inner one, and both are needed — the bucket
  // stops the bytes arriving, this stops a row being registered for an object that slipped past.
  RESUME_UPLOAD_MAX_BYTES: positiveIntFromString(10 * 1024 * 1024),
  // ── ADR-0041 §7: the stale-import sweep (#1665) ────────────────────────────────────────
  //
  // How long a `worker_resume_import` row may sit in `parsing` untouched before the sweep
  // settles it `failed` / `parse_deadline_exceeded`. It must be safely PAST the longest a
  // LEGITIMATE delivery can take, because sweeping early writes a failure over a live job.
  //
  // DERIVATION — CHECK THE ARITHMETIC, DO NOT TRUST IT.
  //
  //   One delivery of the parse job can make THREE AI calls back to back, each bounded by
  //   the api-side transport budget in `apps/api/src/ai/ai.service.ts` — which deliberately
  //   sits ABOVE the far side's own `resume_parse_deadline_seconds` (90 s), so the
  //   informative `parse_deadline_exceeded` stays reachable:
  //
  //     RESUME_PARSE_TIMEOUT_MS        100 s   POST /resume/parse         (RI-3)
  //     RESUME_SUMMARY_TIMEOUT_MS      100 s   POST /resume/summary       (RI-identity)
  //     RESUME_OPTION_MAP_TIMEOUT_MS   100 s   POST /resume/map-options   (RI-autofill)
  //                                    -----
  //                                    300 s   per delivery, worst case
  //
  //   BullMQ then multiplies the JOB. `resume-import-parse` does NOT override
  //   `QueueModule`'s `defaultJobOptions`, which are `attempts: 3` with
  //   `backoff: { type: "exponential", delay: 1000 }` — 3 deliveries, 1 s + 2 s of backoff
  //   between them — plus BullMQ's stalled-job reclaim (30 s check, maxStalledCount 1) for a
  //   delivery whose process died without failing the job:
  //
  //     3 x 300 s + 3 s + 30 s  =  933 s  ~= 15.6 min
  //
  //   That 3x is HEADROOM, not a prediction: a redelivery short-circuits at `already_settled`
  //   and makes no AI call, so today's realistic ceiling is nearer 300 s + 33 s. The paranoid
  //   number is the one this is sized against, because a future retry that legitimately
  //   re-enters the chain must not be swept mid-flight.
  //
  //   1800 s is that ceiling ROUNDED UP, a ~1.9x margin (a ~5.4x margin on the realistic one).
  //
  // ERRING LONG IS THE ONLY SAFE DIRECTION. Sweeping early settles `failed` over a job that
  // is still working AND emits the event that counts it — a failure that did not happen, in
  // the exact metric this sweep exists to correct. Erring late costs only how quickly the
  // funnel learns about a row NOBODY IS WAITING ON: the client's 90 s poll budget expired
  // long ago and the worker was already told something (ruling D9).
  //
  // IF ANY OF THE FOUR INPUTS MOVES, THIS MOVES WITH IT — a raised `attempts`, a fourth AI
  // call in the job, or a raised transport budget all raise the ceiling this sits above.
  RESUME_IMPORT_STALE_AFTER_SECONDS: z.coerce.number().int().positive().default(1_800),
  // Sweep cadence. MINUTES rather than the HOURS its ACCOUNT_DELETION / CHAT_ABANDONMENT
  // twins use, and the deviation is the threshold above: a cadence coarser than the threshold
  // it enforces makes the threshold a fiction (an hourly tick against a 30-minute threshold
  // means a stranded row waits up to 90 minutes to be counted). Fractional minutes allowed so
  // a test or staging run can tick fast.
  RESUME_IMPORT_SWEEP_INTERVAL_MINUTES: z.coerce.number().positive().default(15),
  // Private Storage bucket holding rendered per-trade interview-kit PDFs (TD24, Task 4).
  // Same Storage Mode A (service-role, backend-only). Object keys are
  // `interview-kits/{tradeKey}/{contentVersion}/interview-kit.pdf` — fully deterministic,
  // PII-FREE (no worker identity in the path or the kit; kits are per-TRADE, not per-worker).
  // MUST be created PRIVATE out-of-band (anon denied).
  INTERVIEW_KIT_BUCKET: z.string().min(1).default("interview-kits"),
  // #2749 part 4 — private Storage bucket holding rendered GST invoice and credit-note PDFs. Same
  // Storage Mode A (service-role, backend-only). Object keys are opaque:
  // `invoices/<financial year>/<invoice id>.pdf` and `credit-notes/<financial year>/<id>.pdf` (no
  // company name, number or GSTIN in the path). The PDF itself carries the buyer's billing
  // details. MUST be created PRIVATE out-of-band (anon denied) — the switch-on runbook's step.
  // The default needs no deploy bridge.
  INVOICES_BUCKET: z.string().min(1).default("payer-invoices"),
  // TTL (seconds) of the signed link `GET /payer/invoices/:id/download` and
  // `GET /payer/credit-notes/:id/download` return. Short: the link opens a tax document.
  INVOICE_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().max(3600).default(300),

  // Resume render worker (TD5).
  // Master kill-switch for the WeasyPrint render step (the requested WEASYPRINT_ENABLED
  // maps onto this — one switch governs BOTH resume and interview-kit rendering, since
  // they share the WeasyPrint core). When false the renderer degrades to null (no PDF),
  // so the system runs without the binary in local dev. Default OFF: enable via env in
  // staging/prod once the binary is present (Dockerfile installs it).
  RESUME_RENDER_ENABLED: booleanFromString,
  // WORK-HISTORY POLISH (#1350) — the model rephrasing a worker's job description into
  // professional English before it is printed.
  //
  // THIS IS THE SWITCH ON A SECTION-8 OVERRIDE, not a feature toggle. Section 8 says a printed
  // string may only be a closed vocabulary label, a worker-stated number, or the worker's own
  // words verbatim — "there is no fourth source" — and the fabrication gate enforced that
  // mechanically over every atom on the sheet. #1350 is the owner ruling that carves out this
  // one field. OFF returns the sheet to the rule: the worker's own words print, exactly as
  // they did before, with no model in the path.
  //
  // DEFAULT OFF, and it is a SECOND lock rather than the only one. The far side is already
  // fail-closed — `work_history_polish` goes real only when AI_REAL_CALL_TASKS names it — so
  // turning this on without arming that task changes nothing. Two locks because a reversal
  // that needs a deploy is not a reversal, and this is the field where being able to stop
  // quickly matters most: a fabrication is discovered at the machine trial, and it is the
  // employer who stops trusting BadaBhai, not the worker.
  WORK_HISTORY_POLISH_ENABLED: booleanFromString,
  // RI-AUTOFILL (owner override B, 2026-09-20, of ruling D2) — writing the model's
  // option mapping as the worker's form answers after his identity "haan".
  //
  // THIS IS THE KILL SWITCH ON A D2 OVERRIDE, not a feature toggle. D2 says a
  // suggestion becomes an answer only when the worker confirms it per fact; B lets
  // the one identity "haan" confirm a whole mapping at once. OFF returns the
  // pipeline to the rule: matches stage as today, the Haan hands over to the form,
  // and every answer on it is the worker's own tap.
  //
  // DEFAULT OFF, and it is a SECOND lock rather than the only one. The far side is
  // already fail-closed — `resume_option_map` goes real only when AI_REAL_CALL_TASKS
  // names it — so turning this on without arming that task applies nothing. Two locks
  // because a reversal that needs a deploy is not a reversal, and a bad mapping writes
  // records an employer will read: stopping quickly matters most here.
  RESUME_AUTOFILL_ENABLED: booleanFromString,
  // Audit fix F4 — skip the résumé option-map call while autofill is off. The mapping's only
  // reader is autofill, so with RESUME_AUTOFILL_ENABLED off the call is billed and its output
  // never applied. Turning this ON makes `ResumeOptionMapService` return no mappings without
  // calling the model whenever autofill is off; with autofill on it changes nothing.
  //
  // DEFAULT OFF = today's behaviour: the option map runs on every form-routed import.
  RESUME_OPTION_MAP_REQUIRES_AUTOFILL: booleanFromString,
  // ADR-0043 (ruling R3) — "Aapki nayi jaankari se resume update kar doon?" at the end of an
  // interview, for a worker who ALREADY has a résumé. A "Haan" confirms the profile that
  // interview produces and regenerates the résumé in the background, without the preview.
  //
  // DEFAULT OFF, and OFF IS EXACTLY THE PRE-0125 INTERVIEW: the engine closes on its own verdict,
  // the app shows the preview, and a returning worker's re-confirm keeps its one-per-worker skip.
  // Nothing about résumé HISTORY is behind this — every generation is recorded either way; the
  // switch only decides whether the chat asks.
  RESUME_CHAT_UPDATE_OFFER_ENABLED: booleanFromString,
  // How many résumés `GET /resume/history` returns, newest first (ruling R4: keep all, show 3).
  // A display window, never a retention rule — nothing is deleted when a fourth arrives.
  RESUME_HISTORY_VISIBLE_LIMIT: positiveIntFromString(3),
  // How long an accepted chat update may take — extraction, auto-confirm, generate — before
  // `GET /resume/history` reports it `failed` instead of `in_progress`. Covers the outcomes that
  // leave no durable failure row (a generate that hit the daily cap, a queue that never ran).
  // Sized above the extraction job's own retry envelope so a slow-but-healthy update is never
  // reported as failed while it is still working.
  RESUME_UPDATE_PENDING_TIMEOUT_SECONDS: positiveIntFromString(1_200),
  // ADR-0044 — the post-completion Bada Bhai COMPANION. Once a worker's profile is confirmed, the
  // chat tab opens on "ab tak kya hua" (how the résumé was made and what it says, how many jobs
  // they applied to, new jobs that match their skills, one nudge) instead of a silent transcript.
  // Deterministic reviewed copy, no LLM, never writes chat_sessions or chat_messages.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY: `GET /chat/companion` answers
  // `{mode:"interview"}` and the app runs the chat tab as it always has. PRODUCTION ON ONLY AFTER
  // ADR-0044 IS ACCEPTED (it carries the owner's persona scope ruling for the recap).
  CHAT_COMPANION_ENABLED: booleanFromString,
  // "New jobs" = matching postings published in the last N days (ADR-0044 R2: a fixed window, not a
  // per-worker "since last visit" watermark). Printed in the copy, so it is the number the worker reads.
  CHAT_COMPANION_NEW_JOBS_WINDOW_DAYS: positiveIntFromString(7),
  // The most matching postings the recap counts before it says "{cap} se zyada". Bounds the read.
  CHAT_COMPANION_NEW_JOBS_COUNT_CAP: positiveIntFromString(20),
  // How many new jobs ride a turn as tappable chips (the opening serves at most 2 of them, so the
  // whole chip row stays inside the persona's four-chip limit).
  CHAT_COMPANION_JOB_CHIPS: positiveIntFromString(3),

  // ── COMPANION V2 (ADR-0046) — the LLM task router on the same chat tab ─────────────────────
  //
  // EVERYTHING HERE DEFAULTS OFF, AND OFF IS v1 EXACTLY: `POST /chat/companion/message` answers
  // from the deterministic resolver with zero model calls and the v1 event, and neither new route
  // nor new wire field is reachable. The parent `CHAT_COMPANION_ENABLED` still decides whether the
  // companion surface exists at all. Turning any of these on in production additionally requires
  // ADR-0046's signature AND companion v1 live first (spec README "Prerequisites").
  CHAT_COMPANION_V2_ENABLED: booleanFromString,
  // P1 — the edit handler: propose card → Haan → deterministic writers → regenerate.
  CHAT_COMPANION_V2_EDIT_ENABLED: booleanFromString,
  // P2 — the new-résumé offer (form / chat / upload choices) and the faltu strike path.
  CHAT_COMPANION_V2_NEW_RESUME_ENABLED: booleanFromString,
  CHAT_COMPANION_V2_FALTU_ENABLED: booleanFromString,
  // P3 — career answers (Claude, Hinglish only, inside the fixed refusals O10).
  CHAT_COMPANION_V2_CAREER_ENABLED: booleanFromString,
  // ROUTE PRECEDENCE (TD146; provisional default 2026-10-05, owner sign-off pending) — v1's
  // keyword resolver answers edit/career phrasings before v2 can see them ("edit my resume",
  // "location Mumbai kar do", "welding ka kaam seekhna hai, kya karun"), and a task-chip tap is
  // not remembered. With this ON: a chip tap on `companion_task:edit_resume` / `:career_talk`
  // stores a pending intent (Redis, per worker, 10-minute TTL, one-shot) so the NEXT free-text
  // message skips the v1 resolver and the classifier and goes straight to that handler; and a
  // narrow reviewed edit pattern table routes an edit verb + field word to the edit handler
  // BEFORE v1. Every NAMED v1 intent (chips, résumé menu, jobs, applications, guarantee, status)
  // keeps its zero-model answer. Default false: off is today's behaviour byte-for-byte.
  CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED: booleanFromString,
  // Below this classifier confidence the turn is `unclear` — model failure, invalid output and a
  // blocked input land there too (fail closed, spec §2.1). A 0..1 fraction.
  CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE: fractionFromString(0.6),
  // The most edit rows one message may carry (O5: up to 3 changes, one card).
  CHAT_COMPANION_V2_EDIT_MAX_ROWS: positiveIntFromString(3),
  // How long an edit proposal stays confirmable in Redis (the card's lifetime, contracts §7).
  CHAT_COMPANION_V2_PROPOSAL_TTL_SECONDS: positiveIntFromString(600),
  // Faltu: strikes inside one UTC day before the 30-minute cool-down (O11).
  CHAT_COMPANION_V2_FALTU_STRIKES: positiveIntFromString(3),
  CHAT_COMPANION_V2_FALTU_COOLDOWN_MINUTES: positiveIntFromString(30),
  // Conversation memory: the last N pseudonymized turn pairs kept in Redis for this many seconds
  // (O13) — the worker's raw words instead while AI_RAW_PII_ENABLED is on. Never Postgres.
  CHAT_COMPANION_V2_MEMORY_TURNS: positiveIntFromString(6),
  CHAT_COMPANION_V2_MEMORY_TTL_SECONDS: positiveIntFromString(1800),
  // TIERED PROFILING (docs/profiling-tiers/tier-tagging.md) — the Easy / Medium / Hard choice on
  // the Chat path, the form's tier filter, the upgrade flow and the tier-aware résumé.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY. With it off the form serves every question
  // (Hard), the résumé prints every row with no tier label, the tier endpoints answer
  // `enabled: false`, and NOTHING reads `worker_profiling_tier` or `question_pack_item.min_tier`
  // — so migration 0126 is apply-before-FLAG-ON, not apply-before-deploy. Turn it on only after
  // 0126 is applied and `db:seed:packs --apply` has written the pack tags.
  PROFILING_TIERS_ENABLED: booleanFromString,
  // Token-audit fix F3 — on a TAPPED "Haan" to the trade-confirm gate, route to the trade-form
  // offer BEFORE calling the model. Today that turn calls the model and then discards its reply
  // in favour of the offer (4 of 4 audit runs: the reply added nothing to the draft). Only a
  // tapped (or bare) Haan qualifies; a typed "haan, 5 saal Maruti mein" still goes to the model,
  // which may record a job from it. When routing finds no form, the model is called as today.
  //
  // DEFAULT OFF = today's behaviour. Turning it on changes one thing a worker can notice: a worker
  // who then DECLINES the form returns to the AI-led chat, where today that Haan turn's model call
  // could have opened an experience gate, closed Phase A, or failed into the question engine.
  CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED: booleanFromString,
  // Token-audit fix Q10 (decision D9) — a TYPED tenure answer on the trade form resolves the
  // pack's experience gates. Today a worker who types "10 saal ho gaye" into "Koi aur — khud
  // likhein" on the tenure question has an opaque "other" answer that can never decide a tier
  // gate, so he is shown the fresher questions. ON reads the years out of his typed words at
  // READ time (never stored), with the chat's own experience reader, and only when the text names
  // exactly one figure within 0–60; the question stays on screen so he can change it.
  //
  // DEFAULT OFF = today's behaviour exactly: a typed tenure answer resolves no gate.
  FORM_TYPED_TENURE_DERIVE_ENABLED: booleanFromString,
  // #2753 item 2 — a trade form's experience band becomes `worker_skill.months_bucketed`. A form
  // worker has no profile row, so every skill he derives reads 0 months ("not recorded" to search)
  // although the form asked him a band. ON gives each skill a form derived that form's band years
  // (fresher 0, under one 0, 1–3 → 2, 3–5 → 4, 5–10 → 7, over 10 → 12) through the existing
  // bucketing, so 3–5 years reads 48 months. A typed tenure counts only with
  // FORM_TYPED_TENURE_DERIVE_ENABLED on too. FILL, NEVER OVERRIDE: a profile's own total_years
  // keeps exactly today's months. Read by BOTH writers of worker_skill — the live rebuild and
  // `db:backfill:worker-skills`, which reads this same name from its own environment.
  //
  // DEFAULT OFF = today's derivation byte for byte, and no extra query. It changes RANK INPUTS for
  // every existing form worker (search order, new application snapshots, tier promotion at
  // `tier_floor_months`), so switching it on waits for the owner's `engine_version` ruling
  // (ADR-0036) and is followed by `db:backfill:worker-skills --apply` then `db:materialize:reach`.
  FORM_TENURE_MONTHS_ENABLED: booleanFromString,
  // RÉSUMÉ SKINS (#1801, owner ruling 2026-09-28 "Plumbing, Neela only") — the per-worker colour
  // skin of the `bb_trade` sheet, chosen through GET/PUT /resume/skin.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY. With it off GET /resume/skin answers
  // `enabled: false`, PUT /resume/skin is a 404, every sheet renders from its template untouched,
  // and NOTHING reads or writes `worker_resume_skin` — so migration 0128 is apply-before-FLAG-ON,
  // not apply-before-deploy. Turn it on only after 0128 is applied.
  RESUME_SKINS_ENABLED: booleanFromString,
  // RÉSUMÉ QR SCAN (#1800, owner ruling 2026-09-28 "Count + attribute worker signups") — the
  // worker's own résumé QR encodes `https://badabhai.ai/r/<code>` with a per-worker, never-
  // commissioned `resume_qr` referral link, instead of the bare homepage.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S SHEET EXACTLY: the render worker mints nothing and the QR
  // encodes the homepage, byte-identical to before. The flag gates the MINT and the ENCODE only —
  // the `GET /r/:code` resolver and the attribution path handle an existing `resume_qr` row
  // unconditionally, so sheets printed while it was on keep counting if it is later turned off.
  // Needs migration 0129 applied AND the badabhai.ai `/r/*` redirect in place BEFORE it is turned
  // on; a mint that fails (0129 missing) falls back to the homepage QR and never costs the PDF.
  RESUME_QR_SCAN_ENABLED: booleanFromString,
  // Per-worker generations allowed per UTC day (paid-path abuse cap).
  RESUME_DAILY_CAP: z.coerce.number().int().positive().default(5),
  // Global generations allowed per UTC day — interim backstop until TD4 binds a
  // request to an authenticated worker (today a caller could rotate worker_id).
  RESUME_GLOBAL_DAILY_CAP: z.coerce.number().int().positive().default(5000),
  // TTL (seconds) for a freshly minted signed download URL.
  RESUME_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  // Per-IP download caps per ROLLING UTC hour (TD24 abuse backstop, complements the
  // per-worker/global day caps). The IP is HMAC-hashed before it touches Redis/logs.
  // Fail-closed: a Redis outage rejects (429) rather than uncapping.
  RESUME_RATE_LIMIT_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  INTERVIEW_KIT_RATE_LIMIT_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  // ADR-0032 photo upload-url mint cap (bb-security-review M-1): an unthrottled mint
  // would let a hostile worker fabricate unlimited ≤2MiB orphan objects (upload-but-
  // never-confirm) — a storage-cost + erasure-surface abuse. Same fail-closed idiom.
  PHOTO_RATE_LIMIT_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  // #1191 — the same cap on the FEEDBACK attachment mint, and it is per-IP rather than
  // per-worker for the same reason the photo one is: minting is what creates the orphan.
  // A worker can mint three slots, upload three objects and never submit, and those bytes
  // are then referenced by nothing — so the cost is bounded by how often a slot can be
  // minted, not by how often feedback can be filed. The per-WORKER minute/hour caps below
  // already bound the submissions themselves.
  //
  // `positiveIntFromString` RATHER THAN `z.coerce.number()…`, and the two are NOT
  // interchangeable here. These two are the only numeric knobs docker-compose.staging.yml
  // passes through, so they are the only ones that actually receive `""` — and `.default()`
  // does not fire for an empty string, it fires for `undefined`. Shipping them with the
  // ordinary coercion crash-looped the staging API on 2026-08-25. See the helper's own header.
  FEEDBACK_ATTACHMENT_RATE_LIMIT_PER_IP_PER_HOUR: positiveIntFromString(20),
  // #694 — actions a single AUTHENTICATED worker may record per rolling UTC hour, across
  // `POST /workers/me/actions` and its batch sibling. Counted in ACTIONS, not requests: the
  // batch route exists because the client buffers and flushes opportunistically, so capping
  // calls alone would let 100 calls x 100 items write 10,000 event rows against a cap of 100.
  //
  // 500 is deliberately generous against the real shape of a voice-form interview — ~12
  // questions, each able to produce a manual replay and a spoken answer, so ~24 actions plus
  // the ordinary app signals. It is an abuse backstop on writes into the audit spine, not a
  // product limit, and no honest client should ever see it. Same fail-closed idiom as the caps
  // above: a Redis outage rejects (429) rather than uncapping the events table.
  WORKER_ACTIONS_PER_HOUR: z.coerce.number().int().positive().default(500),
  /**
   * #997 — feedback submissions one AUTHENTICATED worker may send from the app-wide Feedback
   * button, per fixed UTC MINUTE and per fixed UTC HOUR. Both are applied, minute first.
   *
   * TWO BUCKETS BECAUSE THEY ANSWER DIFFERENT QUESTIONS, and one cannot express the other.
   * The minute cap is the product rule: a human typing a paragraph about a problem cannot
   * honestly exceed 3 in sixty seconds. The hour cap is the abuse backstop — a scripted client
   * pacing itself at exactly 3/min stays under the minute rule forever, so without it the write
   * path into an UNBOUNDED FREE-TEXT column is effectively uncapped. Expressing "3 per minute"
   * as an hourly number is not equivalent either: 180/hour permits all 180 inside ten seconds,
   * because `SubjectRateLimit` is a FIXED calendar bucket rather than a sliding window.
   *
   * Size both for 2x across their boundary (a caller may legitimately spend the full cap at
   * :59 and again at :00), and expect no honest client to ever see either. Same fail-closed
   * idiom as the caps above: a Redis outage rejects (429) rather than uncapping the write.
   */
  WORKER_FEEDBACK_PER_MINUTE: z.coerce.number().int().positive().default(3),
  WORKER_FEEDBACK_PER_HOUR: z.coerce.number().int().positive().default(20),
  /**
   * #1191 — the size ceiling for ONE feedback attachment, in bytes. 5 MiB.
   *
   * ⚠ DECLARED AND DELIBERATELY NOT READ ON THE REQUEST PATH. The obvious place to enforce it
   * is the submit call, via `StorageService.getObjectInfo` per path — and that is exactly where
   * it must NOT go: submit writes the row and emits `feedback.submitted` in ONE transaction, so
   * a storage blip during the check rolls back the worker's typed message over an image. Losing
   * a paragraph to a size probe on an attachment is the wrong failure direction, and it is the
   * same ruling migration 0081 made about a telemetry column that could abort the write.
   *
   * WHERE THE CEILING ACTUALLY BELONGS is the bucket's own `file_size_limit` (Supabase rejects
   * the PUT itself, before any of our code runs) — see infra/supabase/storage-buckets.sql. This
   * value exists so that number has ONE name in the repo, so an operator provisioning the bucket
   * and a future read-edge check cannot pick different ones, and so raising it is a config
   * change rather than an archaeology exercise.
   */
  FEEDBACK_ATTACHMENT_MAX_BYTES: positiveIntFromString(5 * 1024 * 1024),
  /**
   * PAY-SEC-07 — per-payer hourly cap on the AI job-posting chat. Each message is a PAID LLM
   * call, so this route is a direct spend surface: uncapped, one authenticated payer can bill
   * the platform without limit. Sized for a generous drafting session (a posting takes ~10-20
   * turns), not for a scripted loop. `SubjectRateLimit` is a fixed UTC-hour bucket, so size for
   * 2x across an hour boundary.
   */
  PAYER_JOB_POSTING_CHAT_PER_HOUR: z.coerce.number().int().positive().default(60),

  /**
   * PAYER test-login seam (Phase 2.1) — the payer analogue of TEST_LOGIN_ENABLED.
   *
   * WHY IT EXISTS: payer login is EMAIL OTP with no dev echo and no mock provider, so nothing
   * — not a developer, not CI — can complete a payer login without a mailbox. That single fact
   * blocks local E2E of the whole payer + agency surface and is why four e2e suites are hard
   * `describe.skip` (GAP-XC-07, GAP-LOCAL-01, PAY-SEC-09).
   *
   * It is NOT a dev-mode bypass: the seam is a server secret + an env gate + a reserved-domain
   * restriction, and `assertPayerAuthConfig` makes it structurally impossible to arm in
   * production. Default OFF.
   */
  PAYER_TEST_LOGIN_ENABLED: booleanFromString.default(false),
  PAYER_TEST_LOGIN_TOKEN: z.string().optional(),
  // Referral-attribution hook (ADR-0022 Amendment 1) per-IP cap / rolling UTC hour. The
  // worker-authed POST /referrals/attribute is a low-frequency onboarding side-signal; an
  // uncapped one lets an authed worker spam attribution reads (DB-load + a timing probe) —
  // bb-security-review LOW-MED. Same fail-closed idiom (Redis outage → 429, never uncapped).
  REFERRAL_ATTRIBUTE_MAX_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  // THE HELPER'S NAME BEFORE SIGN-IN (#2753 item 12, brief 9). On, the unauthenticated
  // `GET /referrals/helper?code=` answers `{ display_name }`: the agency's COMPANY name for a live
  // agency code, null for every other code (a worker referrer's, unknown, expired, malformed),
  // never a worker's name. It is capped per address with the attribute route's limiter and cap
  // above, in its own bucket.
  //
  // DEFAULT OFF, AND OFF IS A 404 THAT READS NOTHING. NEEDS THE OWNER'S OK BEFORE IT GOES ON: it
  // reverses the no-oracle rule of `POST /referrals/attribute` (a worker learns neither whether a
  // code is valid nor who invited him) and opens a code-to-name lookup to anyone. The screen's
  // copy waits for a lawyer's check. No migration.
  REFERRAL_HELPER_NAME_ENABLED: booleanFromString,
  // B4 — per-IP cap / rolling UTC hour on the PUBLIC `POST /invites/:code/click`. That URL
  // is about to be printed on QR codes at factory gates and handed to ~450 agents, which
  // makes it the most-scanned UNAUTHENTICATED endpoint we own; uncapped, it is a free
  // amplifier for burning DB time (each call is an indexed `invites` lookup plus, on a
  // miss, an `agency_invites` lookup, a status UPDATE and an events INSERT).
  //
  // The default was 600 while `TRUST_PROXY_HOP_COUNT=0`, when every legitimate scan shared
  // payer-web's single egress IP. #2542 armed the one-hop topology: payer-web now forwards the
  // visitor and the key is per visitor. 120/hour (2/minute) is still generous for a human
  // tapping a shared link, while bounding one address to a trivial amount of work. KEEP CGNAT
  // IN MIND: one public IPv4 can front a whole factory gate, and an over-cap click is shed
  // SILENTLY — the landing page still works, only the funnel statistic misses it.
  //
  // A BREACH IS NOT AN ERROR HERE: the handler sheds the work and returns the SAME neutral
  // body (see the controller), so over-capping degrades the funnel statistic, never a
  // worker's install page.
  REFERRAL_CLICK_MAX_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(120),
  // B4 MATCH WINDOWS — how long a recorded click stays eligible to attribute an install.
  // CONFIG, NOT LITERALS, because these are exactly the numbers that get tuned once real
  // funnel data exists; a literal would mean a code change + a deploy to move them.
  //
  // TWO windows, chosen by the LINK's `medium` (snapshotted onto each click, so a later
  // re-tag cannot re-judge a past click):
  //  - ORGANIC (default 168h = 7 days). A share forwarded on WhatsApp travels slowly —
  //    it sits in a group, gets forwarded again, and is tapped days later. A short window
  //    here silently discards real referrals, which is the failure mode that makes the
  //    commission channel unmeasurable in the first place.
  //  - PAID (default 24h). Ad networks bill on last-touch; a long window would let a
  //    stale paid click steal credit for an install an organic share actually produced.
  //
  // DISTINCT FROM `AGENCY_PAYOUT_WINDOW_DAYS` (90d) — that is the PAYOUT attribution
  // window (how long an attributed worker keeps earning an agency commission, ADR-0022
  // Amdt 2). This pair is the CLICK→INSTALL match window, a strictly earlier stage. They
  // are independent knobs and must not be collapsed.
  REFERRAL_MATCH_WINDOW_ORGANIC_HOURS: z.coerce.number().int().positive().default(168),
  REFERRAL_MATCH_WINDOW_PAID_HOURS: z.coerce.number().int().positive().default(24),
  // The origin the `/r/<code>` resolver 302s to — `<base>/i/<code>` (and `/i/<code>/desktop`),
  // i.e. the origin that SERVES payer-web's `/i/` landing page. It must equal the worker app's
  // App Link host (`android:host` in AndroidManifest.xml, `kInviteLinkBase`) and payer-web's
  // `shortLinkOrigin()`, which today are all the interim host `https://payer.52-66-102-53.sslip.io`
  // (#1138/#1144; the Lightsail IP is in the name, so it WILL move — #1319).
  //
  // ⚠ THE DEFAULT IS STALE. `https://app.badabhai.in` is NOT the host the manifest claims (that
  // moved to the sslip host in #1144) and it serves no `/i/` route, so a deployment that does not
  // set this variable 302s every `/r/` visitor to a dead page. docker-compose.staging.yml sets it
  // explicitly (#1800); the default is kept only so a bare local boot still validates. Pointing it
  // at a real short domain is a deploy action, NOT a code change. Must be an absolute https origin.
  // `mintLink()` also builds its returned `/r/` URL on this base (a URL no caller uses yet).
  REFERRAL_SHORT_LINK_BASE: z
    .string()
    .url()
    .refine((u) => u.startsWith("https://"), "must be an https origin")
    .default("https://app.badabhai.in"),
  // Interview-kit content version. Part of the render-once identity (tradeKey +
  // contentVersion). BUMP this whenever any kit copy changes so a fresh PDF is
  // rendered instead of serving the stale cached file. Never reuse an old value.
  INTERVIEW_KIT_CONTENT_VERSION: z.coerce.number().int().positive().default(1),
  // Internal SERVICE-to-service secret (NOT user auth) gating the ops/backend-only
  // resume routes that return PII or mint signed URLs (GET /resume/:id, /:id/download,
  // /:id/share, /:id/regenerate). Unset => those routes deny ALL callers (fail closed).
  // It does NOT establish a per-worker identity — that needs TD4/R1. Treat as a secret
  // (R8/TD10). The ops console reads resumes via /workers/:id/profile and is unaffected.
  INTERNAL_SERVICE_TOKEN: z.string().min(1).optional(),

  // SCOPED service secret for the FORK-B-1 skill-canonicalization seam ONLY
  // (POST /internal/skills/nearest-aliases + /unresolved — SkillsInternalGuard).
  // DELIBERATELY distinct from INTERNAL_SERVICE_TOKEN (least privilege): the
  // ai-service holds THIS token and can reach nothing but the two skills routes —
  // never the resume-PII or money routes. Unset => the skills routes deny ALL
  // callers (fail closed). Treat as a secret.
  // #858: `optionalSecret()`, NOT a bare `.optional()`. Compose declares this as a
  // `${SKILLS_INTERNAL_TOKEN:-}` pass-through so the box can arm the seam with no code
  // change, and that form sets the variable to the EMPTY STRING when unconfigured —
  // which `.min(1).optional()` REJECTS, taking the whole api down at boot. This was the
  // single blocker on wiring the FORK-B-1 seam (see the 14-secret note in
  // docker-compose.staging.yml). Only `""` is reclassified; a non-empty value is still
  // validated exactly as before, and `SkillsInternalGuard` still DENIES every request
  // while it is unset.
  SKILLS_INTERNAL_TOKEN: optionalSecret(z.string().min(1)),

  // THE CAMPUS LINK (#2752): BadaBhai Campus's service API under /internal/campus/v1,
  // behind `CampusServiceGuard`. Its OWN credential, never INTERNAL_SERVICE_TOKEN: that shared
  // secret opens 17 ops controllers that return personal data and mint signed URLs.
  //
  // CAMPUS_LINK_ENABLED, default off: every Campus route answers a neutral 404 and nothing else
  // runs, no audit row, no token check. `booleanFromString`, so compose uses `:-false`.
  CAMPUS_LINK_ENABLED: booleanFromString,
  // sha256 hex of each token Campus may present in `X-Service-Token`, comma-separated: one
  // normally, two while one is rotated. Hashes, not tokens, so a leaked env cannot call the API.
  // Empty = no caller can authenticate (fail closed). A malformed entry FAILS BOOT rather than
  // being dropped, because a silently dropped hash is a rotation that locks Campus out.
  CAMPUS_SERVICE_TOKEN_SHA256S: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter((h) => h.length > 0),
    )
    .pipe(z.array(z.string().regex(/^[0-9a-f]{64}$/, "must be 64 hex characters")).max(2)),
  // The addresses Campus may call from, comma-separated, matched against `req.ip` (so
  // TRUST_PROXY_HOP_COUNT must match the proxy in front of the api). Empty = every address is
  // refused (fail closed). A malformed entry fails boot.
  CAMPUS_SERVICE_ALLOWED_IPS: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((a) => a.trim())
        .filter((a) => a.length > 0),
    )
    .pipe(z.array(z.string().refine((a) => isIP(a) !== 0, "must be an IP address")).max(20)),
  // Calls per UTC minute for the one Campus caller, counted after the token check. Campus polls
  // two feeds and drains an outbox once a minute; 600 leaves room for a backlog without letting a
  // stolen token page through everything in seconds. Fail closed when Redis is down.
  CAMPUS_SERVICE_MAX_PER_MINUTE: positiveIntFromString(600),
  // RVM's Student API (Scheduler_Backend#162), which BadaBhai reads a linked student's six agreed
  // fields from, under his consent. Base URL of the Scheduler's student process and the token it
  // issued BadaBhai (sent in `X-Service-Token`). Unset = every read fails closed: no student is
  // linked. `optionalSecret`, because compose passes an unset variable as "".
  // https only (plain http is allowed for a loopback host, for local work): the reply carries a
  // student's name and phone, and the request carries the token.
  RVM_STUDENT_API_BASE_URL: optionalSecret(
    z
      .string()
      .url()
      .refine((raw) => {
        const url = new URL(raw);
        const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
        return url.protocol === "https:" || (url.protocol === "http:" && loopback);
      }, "must be https (plain http only for a loopback host)"),
  ),
  RVM_STUDENT_API_TOKEN: optionalSecret(z.string().min(16)),
  // A read slower than this counts as RVM being down: retryable, and nothing is created.
  RVM_STUDENT_API_TIMEOUT_MS: positiveIntFromString(5_000),
  // #3119 (switch-over phase 4) — where the greyed "for RVM Campus students only" card sends a
  // BadaBhai worker to take a course (owner, 3 Dec 2026: RVM's main website for now).
  RVM_COURSE_URL: z.string().url().default("https://rvmcad.org"),
  // #3119 — the Campus site an RVM student's "Apply on Campus" opens:
  // `<base>/jobs/badabhai/<posting id>`, which Campus redirects to its copy of the job.
  CAMPUS_JOBS_BASE_URL: z.string().url().default("https://jobs.rvmcad.org"),
  // #3119 item 5 — BadaBhai's OWN call to Campus: the company reads a student's own résumé on a
  // Campus-only job through Campus's 10-minute link
  // (`GET <CAMPUS_JOBS_BASE_URL>/api/v1/internal/badabhai/applications/:id/resume-link`,
  // RVMBeyond_jobportal#247). DEFAULT OFF: every disclosure is today's BadaBhai résumé and Campus
  // is never called. On: a disclosure for an application on a Campus-only job (audience
  // `rvm_students`) is the student's own résumé or "not available", never the BadaBhai résumé.
  // A production Variable (#3147). Needs CAMPUS_OUTBOUND_SERVICE_TOKEN.
  CAMPUS_RESUME_LINK_ENABLED: booleanFromString,
  // The token BadaBhai sends Campus in `X-Service-Token`. Campus stores only its sha256 hex, in
  // SERVICE_INBOUND_BADABHAI_TOKEN_SHA256 (two while rotating). A production SECRET. Unset (or
  // empty): every Campus call fails closed as "not available", nothing is sent.
  CAMPUS_OUTBOUND_SERVICE_TOKEN: optionalSecret(z.string().min(16)),
  // A Campus answer slower than this counts as Campus being down (retryable). Milliseconds.
  CAMPUS_OUTBOUND_TIMEOUT_MS: positiveIntFromString(5_000),

  // #3240 / ADR-0074 — Campus admin single sign-on (Campus is the identity owner).
  //  - CAMPUS_ADMIN_SSO_ENABLED: a production Variable, default OFF. Off → the sign-in and link
  //    routes answer 404, the status route says disabled, and every session born from a Campus
  //    sign-in is refused on its next request (a kill switch). The Campus admin-events receiver,
  //    the local-door refusals and the session checks run whatever it says.
  //  - CAMPUS_SSO_CLIENT_SECRET: a production SECRET sent in `X-Service-Token` on the token call.
  //    Campus stores only its sha256 hex (SERVICE_INBOUND_BADABHAI_SSO_TOKEN_SHA256). Its own
  //    credential, never CAMPUS_OUTBOUND_SERVICE_TOKEN. Unset → SSO counts as disabled.
  //  - CAMPUS_SSO_ISSUER: the expected `iss` and the base of the authorize, token and JWKS paths.
  //    https, or plain http on a loopback host only (a local Campus test stack).
  //  - ADMIN_SSO_SESSION_MAX_HOURS: the absolute life of a Campus-born admin session (owner R3).
  //  - ADMIN_SSO_MAX_PER_IP_PER_HOUR: the SSO routes' own per-address bucket. admin-web calls the
  //    API server-to-server from one address, so sharing the 20/h admin-auth bucket would 429 a
  //    morning of sign-ins. Brute force is not this cap's job: codes are Campus-issued, single use
  //    and 60 s; state and tickets are 256-bit and single use.
  CAMPUS_ADMIN_SSO_ENABLED: booleanFromString,
  CAMPUS_SSO_CLIENT_SECRET: optionalSecret(z.string().min(32)),
  CAMPUS_SSO_ISSUER: z
    .string()
    .url()
    .refine((raw) => {
      const url = new URL(raw);
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      return url.protocol === "https:" || (url.protocol === "http:" && loopback);
    }, "must be https (plain http only for a loopback host)")
    .refine((raw) => !raw.endsWith("/"), "must not end with /")
    .default("https://jobs.rvmcad.org"),
  CAMPUS_SSO_CLIENT_ID: z.string().min(1).max(64).default("badabhai-admin"),
  CAMPUS_SSO_REDIRECT_URI: z
    .string()
    .url()
    .refine((raw) => {
      const url = new URL(raw);
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      return url.protocol === "https:" || (url.protocol === "http:" && loopback);
    }, "must be https (plain http only for a loopback host)")
    .default("https://admin.badabhai.ai/auth/campus/callback"),
  ADMIN_SSO_SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(24).default(12),
  ADMIN_SSO_MAX_PER_IP_PER_HOUR: positiveIntFromString(120),

  // #3227 — online interviews (Google Meet) for Campus students, ported from the Campus job portal
  // (`lib/interviews/*`), on the SAME Google service account (owner ruling 2026-12-14).
  //  - ONLINE_INTERVIEWS_ROLLOUT: off / pilot / on, per company (`feature_pilot_payers`).
  //  - GOOGLE_CLIENT_EMAIL / GOOGLE_PRIVATE_KEY: the service account (domain-wide delegation);
  //    the key is a PEM, `\n`-escaped in one line or quoted, as on Campus. `optionalSecret`.
  //  - GOOGLE_WORKSPACE_ORGANIZER_EMAIL: the Workspace user the account acts as; every Meet space
  //    and calendar event belongs to it, and recordings land in its Drive.
  //  - GOOGLE_MEET_ACCESS_TYPE: TRUSTED (default, as on Campus), OPEN or RESTRICTED.
  //  - ONLINE_INTERVIEW_CALENDAR_SYNC: also put the interview on the student's and the company's
  //    Google Calendar (needs the `calendar.events` scope in the Workspace grant). Default off.
  ONLINE_INTERVIEWS_ROLLOUT: featureRolloutMode,
  GOOGLE_CLIENT_EMAIL: optionalSecret(z.string().email()),
  GOOGLE_PRIVATE_KEY: optionalSecret(z.string().min(1)),
  GOOGLE_WORKSPACE_ORGANIZER_EMAIL: optionalSecret(z.string().email()),
  GOOGLE_MEET_ACCESS_TYPE: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.enum(["OPEN", "TRUSTED", "RESTRICTED"]).default("TRUSTED"),
  ),
  ONLINE_INTERVIEW_CALENDAR_SYNC: booleanFromString,
  // How long a confirmed RVM consent stands before a company's open re-reads it (#2752 part C).
  // A linked student opens only while RVM still answers for him, so this bounds how long a
  // withdrawal RVM has not told Campus about can go unnoticed. Seconds.
  // At most a day, so a typo cannot switch the re-read off.
  RVM_CONSENT_RECHECK_SECONDS: positiveIntFromString(300).refine(
    (seconds) => seconds <= 86_400,
    "must be at most 86400 (a day)",
  ),

  // #2746 — ROLLOUT SWITCHES, one per feature: off (nobody) | pilot (the companies listed for
  // that feature in `feature_pilot_payers`) | on (everyone). Default off; empty reads as off.
  // Read ONLY by `FeatureRolloutService` (a static test pins that), so every caller asks one
  // question — "is this on for this company?" — and a pilot-list read error answers no.
  //   JOB_AUDIENCE_ROLLOUT — who-sees-this-job (BadaBhai workers / RVM students / both),
  //     branch and course targeting, and the placement team's review of RVM jobs.
  //   CAMPUS_DRIVE_REQUESTS_ROLLOUT — a company asks RVM for a campus drive.
  //   APPLICANT_FACTS_ROLLOUT (#2747) — the facts a company sees before paying: first name, trade
  //     line, expected salary, machines, area and last-active day on the applicant and search
  //     cards. Off, those keys are not sent (every row still carries its `source` label).
  //   CONTACT_RULES_ROLLOUT (#2747) — what a credit opens: the contact stays open for good (no
  //     14-day lapse, never charged twice), GET /payer/unlocks/:id/contact shows the full name and
  //     phone, and the résumé prints the full name. Off, the route answers 404 and the 14-day
  //     window applies; a contact opened while it was on stays open.
  //   THEME_ROLLOUT (#2820) — who may use a theme other than the app's default (Light), for
  //     every kind of login: a company by its tenant key in `feature_pilot_payers`, a worker or
  //     an admin by id in `feature_pilot_subjects` (migration 0164). Closed, the display
  //     preference answers `light` and saves nothing; a stored choice is kept, not honoured.
  //   OUTCOME_STAGES_ROLLOUT (#2747) — a company marks an applicant `selected` or `hired` on the
  //     board. Off, the stage route refuses both with the 400 it has always given an unknown
  //     stage; a stored one is still read back. Needs migration 0166 applied first.
  //   OUTBOUND_SIGNALS_ROLLOUT (#2747) — a selected or hired mark on an RVM student is sent to
  //     RVM once (POST /internal/campus/selection-events). Off for the company, the mark is saved
  //     and nothing is queued; off everywhere, the sender idles and queued rows wait. Needs
  //     migration 0167 and the RVM_STUDENT_API_* settings.
  //   CREDIT_CHECKOUT_ROLLOUT (#2749 item 10) — the new money rules apply to the company: the
  //     real checkout (POST /payer/credits/order, /verify) opens for it while PAYMENTS_ENABLE_REAL
  //     is live, its free mock packs (POST /payer/credits) close, and the ops grant
  //     (POST /payers/:payerId/credits) refuses it with a 409. Off, every route behaves as before
  //     the switch existed. Orders, lots and the webhook are never gated: an order created while it
  //     was on still settles after it goes back to off.
  //   CREDIT_RULES_ROLLOUT (#2750) — the brief's credit rules for a company: the settings in
  //     `credit_rules_config` (edited on PUT /admin/credit-rules) and, as later parts land, the
  //     cost per contact, welcome credits, waivers, limits and the couldn't-reach guarantee.
  //     Off everywhere, the admin settings routes answer 404 and nothing reads the table; off for
  //     a company, it keeps one credit per open and the env caps. Needs the credit_rules_config
  //     migration applied first.
  //   COMPANY_PROFILE_GATE_ROLLOUT (self-serve company registration) — the compulsory
  //     registration step: while on for a company without a company record, every portal
  //     route but the registration path itself (company-profile, me, logout, refresh,
  //     password/set, phone-proof, theme, QA delete) answers 403
  //     `company_profile_incomplete`. Off, the gate is open and registration stays optional.
  //     Pilot lists by tenant key like every other switch; needs no migration (no new table).
  // Off, the new payer fields are ignored and the new routes answer 404. Campus's own routes
  // additionally need CAMPUS_LINK_ENABLED. A switch gates CAPABILITIES only: stored state (the
  // worker-path audience filter, the RVM review gate) is honoured whatever it says, so switching
  // back to off can never expose an RVM-only job to BadaBhai workers.
  JOB_AUDIENCE_ROLLOUT: featureRolloutMode,
  CAMPUS_DRIVE_REQUESTS_ROLLOUT: featureRolloutMode,
  APPLICANT_FACTS_ROLLOUT: featureRolloutMode,
  CONTACT_RULES_ROLLOUT: featureRolloutMode,
  // #2768 (risk R85) — how many OPEN campus-drive requests (`requested` or `scheduled`) one
  // company may hold at once. A new request above it is 409 `drive_request_limit_reached`;
  // cancelled, declined and completed requests do not count. Owner ruling 15 Nov 2026: 3. Each
  // request already covers up to 50 branches, so 3 is three separate asks waiting on the
  // placement team. Empty reads as the default. Counted per tenant (the org under tenancy `on`).
  CAMPUS_DRIVE_MAX_OPEN_REQUESTS: positiveIntFromString(3),
  THEME_ROLLOUT: featureRolloutMode,
  OUTCOME_STAGES_ROLLOUT: featureRolloutMode,
  OUTBOUND_SIGNALS_ROLLOUT: featureRolloutMode,
  CREDIT_CHECKOUT_ROLLOUT: featureRolloutMode,
  CREDIT_RULES_ROLLOUT: featureRolloutMode,
  COMPANY_PROFILE_GATE_ROLLOUT: featureRolloutMode,
  // #2751 items 1-3 - the posting choice record: which of the two posting buttons a company
  // tapped (`job_posting_choices`), GET /payer/job-postings/posting-options and the checkout
  // hint on the publish answer. Off, posting-options answers 404 and the publish ignores
  // `posting_choice` / `surface`; the table is never named. Needs the job_posting_choices
  // migration applied first. The job goes live on publish whatever this says.
  POSTING_CHOICE_ROLLOUT: featureRolloutMode,
  // #2751 items 4-13 - Managed Hiring: the prepaid per-job order (quote, checkout, the tracker of
  // phone-confirmed workers, the working-day clock and its sweep, callback requests). Off for a
  // company, every /payer/managed-hiring route answers 404 and opening a tracked worker costs what
  // it always did; off everywhere, the admin routes answer 404 and the sweep idles. The checkout
  // also needs PAYMENTS_ENABLE_REAL: on the mock path it is not offered at all. An order already
  // paid still activates if the switch goes back to off (the settle path is never gated). Needs
  // the managed_hiring migration applied first.
  MANAGED_HIRING_ROLLOUT: featureRolloutMode,

  // PII protection (BACKEND ONLY). Pepper for the keyed HMAC of phone/IP; AES-256
  // key (base64 of 32 bytes) for encrypting phone_e164 at rest. The key NEVER
  // touches the database. Dev defaults keep local boot/tests working; production
  // MUST override both (assertPiiCryptoConfig fails closed otherwise).
  PII_HASH_PEPPER: z.string().min(16).default(DEV_PII_HASH_PEPPER),
  PII_ENCRYPTION_KEY: z
    .string()
    .default(DEV_PII_ENCRYPTION_KEY)
    .refine((v) => {
      try {
        return Buffer.from(v, "base64").length === 32;
      } catch {
        return false;
      }
    }, "PII_ENCRYPTION_KEY must be base64 of exactly 32 bytes"),

  // TD22-1 — staged PII key rotation (phase 1: token v2 + keyring + read-both;
  // NO data touched). OPT-IN pair — BOTH must be set together (both-or-neither,
  // enforced fail-closed at BOOT by assertPiiCryptoConfig, never at first decrypt):
  //   PII_ENCRYPTION_KEYS       — a JSON object mapping a key id ("kid") to a
  //                               base64-encoded 32-byte AES-256 key, e.g.
  //                               '{"k2026a":"<base64 of 32 bytes>"}'. A kid is
  //                               1-32 chars of [A-Za-z0-9_-] — DOT-FREE ("." is
  //                               the token delimiter).
  //   PII_ENCRYPTION_ACTIVE_KID — the kid new v2 tokens are WRITTEN under; must
  //                               be a key of the map.
  // When configured, encrypt emits `v2.<kid>.<iv>.<tag>.<ct>` under the active key
  // and decrypt reads BOTH v2 (kid lookup) and legacy v1 (PII_ENCRYPTION_KEY above,
  // retained as the v1 key). Unset (the default) → exactly today's single-key v1
  // behavior. An EMPTY STRING is a config ERROR, never "silently off" (TD67
  // lesson). Key material NEVER touches the database, logs, events, or errors.
  PII_ENCRYPTION_KEYS: z
    .string()
    .optional()
    .describe(
      'TD22-1 keyring: JSON object map of key id ("kid", 1-32 chars of [A-Za-z0-9_-], dot-free) -> base64-encoded 32-byte AES-256 key. Requires PII_ENCRYPTION_ACTIVE_KID; validated fail-closed at boot.',
    ),
  PII_ENCRYPTION_ACTIVE_KID: z
    .string()
    .optional()
    .describe(
      "TD22-1 keyring: the kid new v2 PII tokens are written under. Must be a key of PII_ENCRYPTION_KEYS; requires PII_ENCRYPTION_KEYS; validated fail-closed at boot.",
    ),

  // Worker auth: OTP login + rolling JWT session (BACKEND ONLY).
  // JWT_SECRET signs the worker session token. Dev default keeps local boot/tests
  // working; production MUST override it (assertAuthConfig fails closed otherwise).
  JWT_SECRET: z.string().min(16).default(DEV_JWT_SECRET),
  // Session lifetime (days). The token + Redis session key share this TTL; an
  // active client gets it refreshed (rolling/sliding) past the half-life.
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),

  // ADR-0026 Phase 1 — engagement-tiered rolling session + opaque rotating refresh
  // token. ALL Phase-1 keys are SERVER-ONLY. The refresh-token endpoints are ALWAYS
  // live (additive); only the tiered idle-TTL / 90d absolute-cap BEHAVIOR is gated.
  //
  // Master gate for the tiered-session BEHAVIOR change (ADR-0026 §Rollout 1). Default
  // OFF (booleanFromString → a falsey string stays OFF, fail-safe to no-behavior-change):
  //   false → the session idle TTL stays today's flat SESSION_TTL_DAYS and NO absolute
  //           cap is enforced (byte-identical to the pre-ADR-0026 rolling behavior).
  //   true  → the idle TTL becomes tier-based (session-tiers.ts) and the absolute cap
  //           (AUTH_SESSION_ABSOLUTE_MAX_DAYS) is enforced — past the cap only a fresh
  //           OTP resets the clock. Flip true in staging-first to activate tiers.
  AUTH_ROLLING_TIERS_ENABLED: booleanFromString,
  // Hard absolute lifetime (days) of a session from the OTP that minted it — only an
  // OTP resets this clock. Enforced ONLY when AUTH_ROLLING_TIERS_ENABLED (else inert).
  AUTH_SESSION_ABSOLUTE_MAX_DAYS: z.coerce.number().int().positive().default(90),
  // Trailing window (days) over which distinct active IST dates are counted to pick the
  // engagement tier. Active days older than this are pruned on every refresh.
  AUTH_TIER_WINDOW_DAYS: z.coerce.number().int().positive().default(60),
  // Opaque rotating-refresh-token lifetime (days). MUST be >= AUTH_SESSION_ABSOLUTE_MAX_DAYS
  // so the refresh record never expires out from under a session that is still inside its
  // absolute cap (else a worker inside the 90d window would lose silent refresh early).
  AUTH_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(90),

  // ADR-0026 Phase 3 — device-unlock PIN (BACKEND ONLY). The PIN is hashed with scrypt +
  // a per-PIN salt + this dedicated server pepper; the hash lives in worker_credentials and
  // NEVER enters events/ai_jobs/audit_logs/logs (§2). Dev default keeps local boot/tests
  // working; production MUST override PIN_PEPPER (assertAuthConfig fails closed otherwise).
  PIN_PEPPER: z.string().min(16).default(DEV_PIN_PEPPER),
  // PIN shape: exactly N digits (4 by default), and since #1462 that is the WHOLE policy —
  // the weak-PIN denylist was removed on the owner ruling that a worker picks his own PIN
  // (`1234`/`1111`/`0000` all accepted). There is deliberately no knob for it here.
  PIN_LENGTH: z.coerce.number().int().min(4).max(8).default(4),
  // Server-side throttle (durable in worker_credentials — survives a Redis flush): after
  // PIN_MAX_ATTEMPTS consecutive wrong PINs the account is locked for an EXPONENTIAL backoff
  // (PIN_LOCKOUT_BASE_SECONDS * 2^cycle); after PIN_MAX_LOCKOUT_CYCLES the PIN is invalidated
  // and a fresh OTP + PIN reset is forced (SIM-swap / brute-force defense, R25a).
  PIN_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  PIN_LOCKOUT_BASE_SECONDS: z.coerce.number().int().positive().default(60),
  PIN_MAX_LOCKOUT_CYCLES: z.coerce.number().int().positive().default(5),
  // Lifetime (seconds) of the short-lived pin-challenge token minted by OTP verify when the
  // SIM-swap gate trips (existing account + new device + a PIN is set) — the client must
  // complete /auth/pin/verify within this window or re-OTP.
  PIN_CHALLENGE_TTL_SECONDS: z.coerce.number().int().positive().default(600),

  // ADR-0026 Phase 5 — DPDP account-deletion re-registration cool-down (seconds). After a
  // worker hard-deletes their account, a Redis key keyed on the PII-free phone_hash blocks
  // immediate re-registration / OTP-spend churn for this window (default 7d). Fail-OPEN: a
  // Redis flush losing the key only re-opens normal registration (acceptable for an anti-abuse
  // cool-down — never for auth). nonnegative() so 0 disables the cool-down (no key set).
  ACCOUNT_DELETION_COOLDOWN_SECONDS: z.coerce.number().int().nonnegative().default(604800),

  // #2113 (owner ruling 2026-10-08; ADR-0026 D2 amendment) — the ERASED-CREDENTIAL tombstone
  // horizon, in seconds (default 7d, the same horizon as the cool-down above). On a COMPLETED
  // erasure (after the hard delete returns) AccountDeletionService writes
  // `refresh_erased:<sha256(refresh_token)>` = "1" for each live, unrotated, device-bound refresh
  // tip the worker held, so `POST /auth/pin/verify` can answer the reserved 410
  // WORKER_ACCOUNT_DELETED to a deleted worker's own app instead of a "wrong PIN" 401. Each key's
  // TTL is min(that token's natural remaining life, this value). The keys carry no worker id,
  // phone or device id.
  //   - 0 = KILL SWITCH: disables BOTH the write (erasure mints nothing) and the read (verifyPin
  //     consults nothing), so flipping it to 0 takes effect for keys already written too.
  //   - max(604800) = the 7-day ceiling the owner ruled ("Allow, 7-day max", 2026-10-08): the
  //     setting can only SHORTEN retention below the default, never lengthen it.
  //   - assertAuthConfig additionally refuses a value above AUTH_REFRESH_TTL_DAYS*86400: a
  //     tombstone must never be able to outlive the credential it stands in for.
  ACCOUNT_DELETION_TOKEN_TOMBSTONE_SECONDS: z.coerce
    .number()
    .int()
    .nonnegative()
    .max(604800)
    .default(604800),

  // D-3 — GATED test-login (worker session-mint) seam for staging smoke / e2e ONLY.
  // Worker login is REAL-ONLY (Fast2SMS), so no automated test can complete an OTP
  // round-trip; this pair arms POST /auth/test-login, which mints a REAL worker
  // session through the SAME AuthService seam the OTP verify path uses (no fork,
  // consent gates unchanged). Posture (all enforced by assertAuthConfig, fail-closed):
  //   - DEFAULT OFF. booleanFromString so a falsey string stays OFF (fail-safe to
  //     inert, like AI_ENABLE_REAL_CALLS). While OFF the route is a NEUTRAL 404.
  //   - Enabled REQUIRES a >=32-char TEST_LOGIN_TOKEN — enabled without one FAILS
  //     BOOT (TD67 lesson: a half-armed secret gate must be loud, never vacuous).
  //     The schema min(32) additionally makes an EMPTY/short token a PARSE error
  //     in every environment (an empty string is a config ERROR, never "off").
  //   - STRUCTURALLY IMPOSSIBLE in production: enabled with NODE_ENV=production —
  //     or any env that is not EXPLICITLY development/test/staging — fails boot.
  //   - Token set but not enabled → inert (fine; the route still 404s).
  // NOTE: this is NOT a resurrection of DEV_QUICK_LOGIN (dead by design) — there is
  // no client-side/dev-mode bypass; the seam is a server secret + env gate.
  TEST_LOGIN_ENABLED: booleanFromString,
  TEST_LOGIN_TOKEN: z.string().min(32).optional(),
  // GLOBAL daily mint ceiling for the test-login seam (security review L1). The
  // per-IP hour cap alone leaves a token holder able to rotate IPs for unlimited
  // mints; this is the IP-INDEPENDENT backstop (the OTP-5 breaker's role for the
  // SMS path). Generous enough for smoke + e2e; far below "unbounded".
  //   min(0) is DELIBERATE: 0 = PAUSED = the test-login kill-switch — the next mint
  //   is refused instantly (env-only, NO redeploy), without disarming the flag.
  TEST_LOGIN_MAX_PER_DAY: z.coerce.number().int().min(0).default(200),
  // ADR-0031 — the PRE-erasure grace window (days). Confirm schedules the hard-delete at
  // now() + this many days (workers.deletion_scheduled_at); the worker may cancel anytime
  // until the sweep erases. positive(): 0 would silently restore ADR-0026's immediate
  // erasure and break the app's disclosed "7 din" promise — an instant-delete regression
  // must be an explicit code change, not an env value. NOT the same knob as the
  // POST-erasure re-registration cool-down above.
  ACCOUNT_DELETION_GRACE_DAYS: z.coerce.number().int().positive().default(7),
  // #2541 (CEO pack v1 A4 #9) — the sign-up age gate. On, `POST /consent/accept` REQUIRES the
  // worker's 18+ answer (`age_18_plus`): a missing answer is a 400 and nothing is written. Off
  // (the default) keeps today's contract for app builds that do not send it yet. An explicit
  // under-18 answer is refused WHATEVER this says — the flag only decides whether a missing
  // answer still passes. Arm only once the worker-app release that sends the answer is live.
  SIGNUP_AGE_GATE_ENABLED: booleanFromString,
  // #2753 item 13 — where the full worker privacy notice is published. `GET /consent/notice`
  // serves it beside the notice version, so the worker app (#2748) links to it instead of
  // hard-coding it. Unset/empty (the default) serves `notice_url: null`: there is no published
  // link yet, and none is invented here. `optionalSecret`, because compose passes an unset
  // variable as "". https only: it opens in the worker's browser. A malformed value refuses boot
  // (the deploy preflight refuses it first).
  CONSENT_NOTICE_URL: optionalSecret(
    z
      .string()
      .url()
      .refine((raw) => new URL(raw).protocol === "https:", "must be an https URL"),
  ),
  // Cadence (hours) of the deletion sweep that erases overdue rows. The DB marker is
  // authoritative — a missed run only delays erasure until the next sweep. Fractional
  // hours allowed for tests/staging (cadence precedent: PACE_WAVE_INTERVAL_HOURS).
  ACCOUNT_DELETION_SWEEP_INTERVAL_HOURS: z.coerce.number().positive().default(1),
  // Token-audit fix A-14 — THE DELETION EVENT IN THE DELETE'S OWN TRANSACTION. Today the
  // `worker.account_deleted` event is written AFTER the hard delete commits, so a failed event
  // write leaves an erased worker with no record that he was erased. On, the event is written on
  // the delete's transaction (keyed once per worker): a failed write rolls the delete back, the
  // erasure throws, and the sweep retries it on its next tick, so the two can no longer diverge.
  // Only the run that actually deleted the row writes it; a concurrent run writes nothing.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY: delete, then emit. The trade when on: if
  // the events table cannot be written, erasures wait for it instead of completing unrecorded.
  ACCOUNT_DELETION_EVENT_IN_TX: booleanFromString,

  // QA-ONLY immediate hard-delete seam (TD — testing) — arms POST /auth/account/delete/immediate,
  // which hard-deletes the CALLING worker's row RIGHT NOW (no OTP, no 7-day grace), so QA can
  // reproduce the out-of-band `DELETE FROM workers` scenario the app's 410 WORKER_ACCOUNT_DELETED
  // path handles WITHOUT a DBA. Posture:
  //   - DEFAULT OFF. booleanFromString so a falsey string ("false"/"0"/"") stays OFF — fail-safe
  //     to inert, the same idiom as TEST_LOGIN_ENABLED / ADMIN_PII_REVEAL_ENABLED. While OFF the
  //     route answers a NEUTRAL 404 (behaves as if it does not exist).
  //   - It SKIPS the user-facing gates of the DPDP flow (step-up OTP + ADR-0031 grace) but NOT
  //     the erasure itself: the route calls the SAME `AccountDeletionService.execute` the sweep
  //     runs — sessions + refresh families revoked, every storage prefix swept, the row
  //     hard-deleted, worker.account_deleted emitted — opting out of ONLY the deleted_phone
  //     re-registration cool-down (#1306). (This bullet used to say the seam replicates a raw row
  //     delete with the session left intact; that stopped being true when the seam was routed
  //     through execute.) The worker's next PIN unlock still returns the reserved 410: execute
  //     writes the #2113 `refresh_erased:*` tombstones on this path too (owner ruling 2026-10-08).
  //   - ARMABLE IN EVERY ENVIRONMENT, PRODUCTION INCLUDED (owner decision, 2026-08-27). This
  //     bullet previously read "MUST ONLY EVER be enabled on a test/QA server, NEVER a real
  //     production tenant", backed by a boot refusal; both the sentence and the refusal are gone
  //     ON PURPOSE — see the long note in `assertAuthConfig` for the history and the accepted
  //     consequence. In one line: with this on, ANY authenticated worker can irreversibly delete
  //     their own account with no OTP and no grace, and the shipped gate is which APK carries the
  //     button — which is a client-side gate, not an authorization boundary.
  //   - DEVOPS, BEFORE WIRING THIS INTO COMPOSE: the argument that makes TEST_LOGIN_ENABLED safe
  //     to pass through docker-compose.staging.yml does NOT transfer. That flag needs a SECOND
  //     name (a >=32-char TEST_LOGIN_TOKEN) before it arms anything — "never arm vacuously" — so a
  //     box exporting only the boolean still gets a neutral 404. THIS flag has no second name: the
  //     boolean alone is the whole gate. The boot-refusal below is therefore the only second
  //     factor, and #872 (a stale MEMBER_INVITES_ENABLE_REAL=true sitting in the box env, inert
  //     until compose gave it a path in) is the precedent for why that matters.
  TEST_IMMEDIATE_DELETE_ENABLED: booleanFromString,

  /**
   * #1264 — THE SECOND NAME the comment above says this seam does not have.
   *
   * The worker ids permitted to call `POST /auth/account/delete/immediate`. Empty by default.
   *
   * WHY THIS EXISTS. The block above ends "THIS flag has no second name: the boolean alone is
   * the whole gate", and that is what forced #1187 to make the gate structural — refuse to boot
   * in production, full stop. The need that reopened it is real and narrow: developers want the
   * seam against the PRODUCTION backend, because that is where their own test accounts live.
   *
   * WHY HIDING THE BUTTON IS NOT AN ANSWER, and why this list is. `kEnableTestDelete` is
   * compiled out of the release APK, so a normal user never SEES the affordance — but the route
   * is ordinary HTTP and the flag is SERVER-WIDE. Anyone holding a worker token can call it with
   * curl. Arming the boolean alone on production therefore does not arm it "for developer
   * devices"; it arms irreversible, OTP-less self-deletion for EVERY worker on the platform, and
   * a single stolen token becomes permanent erasure of a real person's account. The step-up OTP
   * on the real DPDP flow is precisely what otherwise stands in that path.
   *
   * An allowlist changes the blast radius from "every authenticated worker" to "these ids", and
   * an enumerable blast radius is what makes the seam reviewable in production at all. It does
   * NOT change WHAT the seam does — still the caller's own account and everything attached to it
   * — only WHOSE request the server will accept.
   *
   * ENTIRELY OPTIONAL, AND EMPTY IS THE SHIPPED POSTURE (owner decision, 2026-08-27). Empty
   * means EVERY authenticated worker may use the seam, in every environment including production;
   * non-empty restricts it to those ids. Nothing anywhere requires this to be set — the boot
   * refusal that briefly did was removed in the same decision, and `assertAuthConfig` carries the
   * history. Set it only if you want the narrowing; the product does not depend on it.
   *
   * ROTATION: this is an allowlist, not a secret. It leaks nothing if read — a worker id is
   * already opaque — so it belongs in compose as a plain value, NOT in a secrets store.
   */
  TEST_IMMEDIATE_DELETE_WORKER_IDS: uuidListFromString,

  // PERF-3 — ai_jobs retention window (days). OWNER DECISION (2026-07-21): TERMINAL
  // (completed/failed) rows older than 90 days are pruned. DPDP rationale is DATA
  // MINIMISATION of operational metadata: ai_jobs rows are PII-free by construction
  // (§2 invariant 2 — refs, hashes and typed cost scalars only), so this is
  // retention/cost hygiene, NOT erasure. Age counts from `updated_at` (the terminal
  // transition — never earlier than created_at, so the conservative reading of
  // "older than 90 days"). The sweep NEVER touches queued/running rows and NEVER
  // prunes a row referenced by `worker_profiles.ai_job_id` (the TD14 tie): deleting
  // one would blind the #420 extraction dedupe and re-open real AI spend on every
  // profile-preview mount. positive(): 0 would mean "prune everything terminal
  // immediately" — that must be an explicit code change, not an env value.
  AI_JOBS_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  // Cadence (hours) of the retention sweep tick. The prune predicate over ai_jobs is
  // authoritative — a missed/duplicated tick only delays pruning until the next one
  // (cadence precedent: ACCOUNT_DELETION_SWEEP_INTERVAL_HOURS). Fractional hours
  // allowed for tests/staging catch-up.
  AI_JOBS_RETENTION_SWEEP_INTERVAL_HOURS: z.coerce.number().positive().default(24),
  // DRY-RUN gate (launch-gate pattern — INERT by default). While false the sweep only
  // LOGS the candidate count + age distribution and deletes NOTHING; flipping this to
  // true is the explicit act that arms real deletion. booleanFromString so a falsey
  // string stays OFF — fail-safe to dry-run, consistent with AI_ENABLE_REAL_CALLS /
  // CAPACITY_ENFORCEMENT_ENABLED.
  AI_JOBS_RETENTION_DELETE_ENABLED: booleanFromString,

  // ── Policy 27 third leg: the reach-widen EXPIRY sweep (TD127, migration 0090) ──
  // Cadence (hours) of the sweep tick. The predicate over `job_reach_widen`
  // (un-retracted + past expires_at) is authoritative — a missed/duplicated tick only
  // delays a retraction until the next one. Fractional hours allowed for tests.
  REACH_WIDEN_EXPIRY_SWEEP_INTERVAL_HOURS: z.coerce.number().positive().default(1),
  // DRY-RUN gate (launch-gate pattern — INERT by default). While false every tick only
  // LOGS the due-grant count and retracts NOTHING; flipping this to true is the
  // explicit act that arms real retractions. booleanFromString so a falsey/unset string
  // stays OFF — fail-safe to dry-run, exactly like AI_JOBS_RETENTION_DELETE_ENABLED.
  REACH_WIDEN_EXPIRY_ENABLED: booleanFromString,
  // Per-tick cap on postings processed — a backlog drains across ticks, never one
  // unbounded run (same posture as RETENTION_BATCH_LIMIT).
  REACH_WIDEN_EXPIRY_BATCH_LIMIT: z.coerce.number().int().positive().default(100),

  // ── #2749 item 4: the credit-lot EXPIRY sweep (migration 0174) ──
  // Cadence (minutes) of the tick that closes every open lot past its `expires_at` with one
  // `expired` ledger line (the spend path also expires a due lot before it spends). The predicate
  // over `credit_lots` is authoritative, so a missed/duplicated tick only delays an expiry until
  // the next one (or the wallet's next spend). Fractional minutes allowed for tests.
  //
  // NO enable / dry-run gate, deliberately: only a `pack` lot whose pack sets `validityDays` gets
  // an `expires_at` (#2749 PR 3; legacy lots get their date at the switch-over). The default packs
  // set 30 / 60 / 90 days; a lot from a pack that sets none never expires — the restriction lives
  // in the data.
  CREDIT_LOT_EXPIRY_SWEEP_INTERVAL_MINUTES: z.coerce.number().positive().default(15),
  // Per-tick cap on WALLETS processed (each in its own transaction) — a backlog drains across
  // ticks, never one unbounded run (same posture as REACH_WIDEN_EXPIRY_BATCH_LIMIT).
  CREDIT_LOT_EXPIRY_BATCH_LIMIT: z.coerce.number().int().positive().default(200),
  // THE NIGHTLY CREDIT BALANCE AUDIT (#2774). With it on, a daily READ-ONLY check compares every
  // wallet's `payer_credits.balance` with the sum of its `credit_ledger` deltas and the sum of its
  // lots' `credits_remaining` (the invariant `credit-wallet.ts` keeps), and counts wallet keys that
  // hold ledger lines or lots but no balance row. Any mismatch logs the wallet ids and emits ONE
  // `payer.credit_balance_audit_failed` (counts only), which the admin dashboard's breach counter
  // shows. It never writes a wallet: repair stays a deliberate, separate step.
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: the daily tick returns at once without a query.
  CREDIT_BALANCE_AUDIT_ENABLED: booleanFromString,
  // THE NIGHTLY RAZORPAY RECONCILIATION (#2773). With it on, a daily READ-ONLY job lists the
  // payments Razorpay created in the last 48 hours and compares them with `payment_orders`: a
  // captured payment whose order is not paid on it, a paid order with no captured payment (and no
  // refund of ours), and an amount that differs. Any finding logs the order and payment ids and
  // emits ONE `payment.reconciliation_failed` per day (counts only), which the admin dashboard's
  // breach counter shows. It never changes money. A `rzp_test_` key id skips the run.
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: the daily tick returns at once without a call or a query.
  RAZORPAY_RECONCILE_ENABLED: booleanFromString,
  // Play launch PL-K21 (P-44) — THE PAYMENT ALERT TO A PERSON. A comma-separated list of the
  // addresses told, by email, when (a) a capture of the wrong amount HOLDS an order (once per
  // order, with the ids and what to do) and (b) the nightly reconciliation above raises its daily
  // alert (once per day, the counts and up to 20 ids per kind). Ids, amounts and closed reasons
  // only: no buyer name, phone or address. Validated at send time (an entry without `@` is
  // skipped), never read from `admin_users`. Needs the REAL email pipeline (ADR-0038); a send that
  // fails is logged and never throws. EMPTY (the default) = no email: the events and the admin
  // dashboard's breach counter carry the signal as before.
  PAYMENT_ALERT_EMAIL_TO: z.string().default(""),
  // THE DAILY FLOW CHECK (#2890, with #2769 and #2782 folded in). With it on, a daily READ-ONLY
  // tick counts each step of the posting → reach → application flow across BadaBhai and Campus
  // (jobs posted, RVM reviews waiting too long, live jobs with zero reach, Campus applications,
  // Campus ids whose BadaBhai row is gone, untouched applications, and what Campus last reported
  // about its outbox), records ONE `flow_check.day_recorded` per IST day for the admin's 14-day
  // read, and emits ONE `flow_check.breached` (counts only) when a count passes its threshold,
  // which the admin dashboard's breach counter shows. It also opens Campus's
  // `PUT applications-check` route (still behind CAMPUS_LINK_ENABLED and the Campus credential).
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: the tick returns at once without a query, and
  // `GET /admin/flow-check` and Campus's report route are a neutral 404.
  FLOW_CHECK_ENABLED: booleanFromString,
  // The flow check's thresholds, `key=value` pairs (`./flow-check.ts`); empty = every default.
  FLOW_CHECK_THRESHOLDS: flowCheckThresholdsFromString,
  // END DATES ON THE PLACEMENT TEAM'S WAIVERS (#2778). With it on, a waiver may be set with an
  // `ends_on` day (the admin route and the Campus route); from the next day (India time) the waiver
  // no longer frees anyone, so the quote and the open both charge the normal contact cost again.
  // Nothing is deleted. The dates live in `rvm_waiver_end_dates`.
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: nothing names `rvm_waiver_end_dates`, a set that sends
  // `ends_on` is refused, and every waiver runs until it is cleared. APPLY THE
  // `rvm_waiver_end_dates` MIGRATION BEFORE TURNING IT ON (on without it: a dated set answers 503
  // and the reads ignore end dates, logged once). Turning it OFF again makes dated waivers
  // open-ended until cleared.
  RVM_WAIVER_END_DATES_ENABLED: booleanFromString,
  // THE DAILY SYNTHETIC RUN (#2967, #2890 item 4). With it on, once a day (04:30 IST) the api walks
  // the whole flow through its real services on accounts it makes for the run: a company posts and
  // publishes a job, an admin opens it to RVM students as well, reach is built, the Campus feed lists
  // it approved, a worker applies in the app, an RVM student applies from Campus, the company lists
  // its applicants and opens the student's contact. ALL OF IT RUNS IN ONE TRANSACTION THAT IS ALWAYS
  // ROLLED BACK: no row, event or credit stays, nobody sees the job, and RVM is never called (the
  // run's student is answered in-process). One `flow_check.synthetic_run_recorded` per run, and ONE
  // `flow_check.synthetic_run_failed` per IST day on a failure (the admin breach counter).
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: the tick returns at once, and the ops trigger
  // (`POST /flow-check/synthetic-run`, ops token) is a neutral 404.
  FLOW_SYNTHETIC_RUN_ENABLED: booleanFromString,

  // ── LEARN label producer (migration 0091): spine events → training labels ──
  // Cadence (hours) of the sweep tick. The cursor + UNIQUE impression key in the store
  // are authoritative — a missed/duplicated tick only delays labeling until the next
  // one. Fractional hours allowed for tests.
  LEARN_LABELS_SWEEP_INTERVAL_HOURS: z.coerce.number().positive().default(1),
  // DRY-RUN gate (launch-gate pattern — INERT by default). While false every tick only
  // LOGS the pending-event count and writes NOTHING; flipping this to true is the
  // explicit act that arms label production. booleanFromString so a falsey/unset string
  // stays OFF, consistent with the other launch gates.
  LEARN_LABELS_ENABLED: booleanFromString,
  // Per-tick cap on events processed — a backlog drains across ticks, never one
  // unbounded run.
  LEARN_LABELS_BATCH_LIMIT: z.coerce.number().int().positive().default(500),

  // ── Candidate read table (B4, #2557, migration 0156): spine events → rows ──
  // Poll cadence (minutes) for the events-cursor tick. The cursor + idempotent
  // upsert are authoritative — a missed/duplicated tick only delays projection.
  CANDIDATE_INDEX_POLL_INTERVAL_MINUTES: z.coerce.number().int().positive().default(5),
  // Full-rebuild cadence (hours). Re-projects every worker, so a missed event or a
  // resolver change converges without a manual repair.
  CANDIDATE_INDEX_REBUILD_INTERVAL_HOURS: z.coerce.number().positive().default(24),
  // Per-tick cap on workers projected — a backlog drains across ticks, never one
  // unbounded run.
  CANDIDATE_INDEX_BATCH_LIMIT: z.coerce.number().int().positive().default(500),
  // Dedicated name-token keyring (ADR-0062 §3.6): JSON object mapping key id →
  // 64-hex-char (32-byte) key, e.g. `{"2026-11-a":"<64 hex>"}`. NEVER
  // `PII_HASH_PEPPER` and never falls back to another secret. Empty/unset means
  // name search is UNAVAILABLE (fail closed): the projector stores empty token
  // sets with a NULL key id. Shape-validated where it is read, not here, so an
  // unset keyring is a valid configuration, not a boot error.
  ADMIN_NAME_TOKEN_KEYS: z.string().default(""),
  // The key id new rows are tokenised under. Must be a key of the keyring above
  // whenever the keyring is non-empty (checked where it is read, fail closed).
  ADMIN_NAME_TOKEN_ACTIVE_KID: z.string().default(""),

  // OTP shape + lifecycle. The code is generated with crypto.randomInt per digit,
  // stored ONLY as a keyed HMAC, single-use, and rate-limited per phone + per IP.
  OTP_LENGTH: z.coerce.number().int().min(4).max(8).default(6),
  OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().nonnegative().default(30),
  // PER-PHONE SEND CAP, ONE ROLLING UTC HOUR.
  //
  // ⚠ THIS KNOB IS NOT WORKER-ONLY, AND THAT IS WHY IT STAYS AT 5. `admin-otp.service.ts:201`
  // and `payer-otp.service.ts:212` read it for their own per-account hourly caps — two
  // authenticated staff/customer surfaces with a different threat model from an unauthenticated
  // worker's phone. It is now the ADMIN + PAYER number and nothing else: the worker path moved to
  // `WORKER_OTP_MAX_SENDS_PER_HOUR` below (#1421), which is what the withdrawn 2026-09-04 owner
  // ruling actually needed. Raising THIS one still loosens both portals, so it stays at 5.
  //
  // ITS DEFAULT IS DELIBERATELY UNCHANGED. A deployment that sets `OTP_MAX_SENDS_PER_HOUR`
  // today keeps the exact meaning it had before #1421 on the two surfaces that still read it —
  // the split is additive, never a re-pointing of an existing name (§10).
  OTP_MAX_SENDS_PER_HOUR: z.coerce.number().int().positive().default(5),
  // PER-PHONE SEND CAP FOR THE WORKER PATH ONLY, ONE ROLLING UTC HOUR (#1421).
  //
  // WHY IT IS A SECOND KNOB RATHER THAN A BIGGER SHARED ONE. `OTP_MAX_SENDS_PER_HOUR` above is
  // read by three services, so there was no way to give a worker more room inside an hour
  // without also loosening the admin portal and the payer portal. That sharing is what withdrew
  // the 2026-09-04 owner ruling of 10/hour; this knob is that ruling, landed on the one surface
  // it was meant for. `otp.service.ts` reads this and nothing else does.
  //
  // WHAT 10 BUYS, and why 5 was the wrong number for a worker. At the shipped 30s resend
  // cooldown, five sends is under three minutes of a failed onboarding — and PIN reset draws on
  // the SAME per-phone budget (`pin.service.ts` sends through `AuthService.requestOtp`, and the
  // counters are keyed on the phone hash with NO purpose segment). So a worker who fails to sign
  // in and then reaches for forgot-PIN spends one budget for both, and runs out at the worst
  // possible moment. The DAILY cap was raised to 30 for this reason; it helps across a day and
  // does nothing inside the hour a worker is actually stuck in.
  //
  // IT MUST STAY STRICTLY BELOW OTP_MAX_SENDS_PER_DAY, for the same reason the shared knob must,
  // and `config.test.ts` pins that too. Both counters INCR on every accepted send, so an hourly
  // limit at or above the daily one can never refuse a request the daily one would not also
  // refuse in the same UTC day — dead configuration that still reads like a live control.
  WORKER_OTP_MAX_SENDS_PER_HOUR: z.coerce.number().int().positive().default(10),
  // THE PRIMARY SENDER GATE on the unauthenticated worker OTP routes (#1035): how many sends
  // one HANDSET may ask for in a rolling UTC hour, keyed on the `X-Device-Id` the worker app
  // already puts on every request. A caller that sends no usable device id falls back to the
  // per-IP bucket AT THIS SAME NUMBER, so an older client sees exactly the pre-#1035 ceiling.
  //
  // WHY THE DEVICE AND NOT THE ADDRESS. `TRUST_PROXY_HOP_COUNT` defaults to 0 and the shipped
  // topology has no reverse proxy, so `req.ip` is the socket peer — i.e. the NAT egress
  // address. Indian mobile carriers run large-scale CGNAT, so a single public IP can front
  // thousands of Jio/Airtel subscribers, and a factory or office wifi fronts everyone
  // standing in it. Keyed that way, a handful of legitimate sign-ins locks out every other
  // worker behind the same NAT, the 429 they get is indistinguishable from the platform being
  // down, and — because the bucket is the NETWORK — changing your phone number does not reset
  // it. That is exactly how #1035 was reported.
  //
  // 200 IS A RUNAWAY-CLIENT BREAKER, NOT AN ATTACKER CONTROL — and the distinction is the
  // whole reason this number moved from 20 (#1306).
  //
  // `X-Device-Id` is an UNAUTHENTICATED header the caller picks: `senderOf` accepts any 8–256
  // character string, with no attestation and no signature behind it. Anyone willing to send a
  // fresh uuid per request is past this gate for free, which the #1035 note above already
  // conceded ("rotating device ids evades it"). What follows from that was not drawn out then:
  // a limiter an abuser steps over at zero cost is a limiter that, in practice, binds only
  // people who are NOT abusing — and at 20/hr the population it bound hardest was our own QA,
  // testing many numbers from one handset with a device id that persists across reinstalls.
  // That is #1306: the first send to a freshly-changed number 429ing, because the number was
  // never the key.
  //
  // SO ITS JOB IS THE ACCIDENT, NOT THE ADVERSARY: one handset — a retry loop in a bad build,
  // a stuck resend button, a wedged automation — must not bill us at Fast2SMS line rate before
  // a human notices. 200/hr is far above anything a person can produce by hand (a worker
  // signing in, mistyping and resending is two orders of magnitude below it) and far below
  // what an uncapped loop does in a minute. Deleting the call site instead of raising it would
  // have traded a QA outage for an unmetered billing incident, which is the worse of the two.
  //
  // SPEND IS BOUND BY THE GATES A CALLER CANNOT ROTATE PAST, and they are unchanged: what one
  // NUMBER may receive (WORKER_OTP_MAX_SENDS_PER_HOUR / OTP_MAX_SENDS_PER_DAY + the resend
  // cooldown — the worker path's own caps since #1421) and what the
  // PLATFORM may spend in a day (OTP_GLOBAL_MAX_SENDS_PER_DAY). Neither is keyed on the caller,
  // so neither moves when this one does.
  OTP_MAX_SENDS_PER_DEVICE_PER_HOUR: z.coerce.number().int().positive().default(200),
  // NO LONGER ON THE OTP PATH (#1306). This knob is now read by ONE call site — the D-3
  // `test_login_net` ceiling on POST /auth/test-login — and by nothing else. The OTP send route
  // and /auth/pin/reset/request stopped consulting it when the per-network ceiling was dropped
  // from the send path by owner ruling.
  //
  // WHY IT WENT. Everything the #1035 note below says about this bucket being a whole CGNAT
  // pool was true, and the conclusion drawn from it was too cautious. An address bucket cannot
  // tell two workers on one factory wifi apart, and an abuser rotates `X-Device-Id` past the
  // gate in front of it for free — so on a route where the caller is a handset behind carrier
  // NAT, this could bind honest traffic and essentially nothing else. It kept the shape of a
  // defence without the substance of one. The test-login seam is a different question: its
  // callers are CI and staging smoke from known networks, not workers, so an address bucket
  // there costs nobody a sign-in, and it is bounded above by TEST_LOGIN_MAX_PER_DAY anyway.
  //
  // THE NAME IS KEPT DELIBERATELY. Renaming it to something test-login-shaped would be tidier
  // and would break every environment that sets it (§10 — additive changes only, never a rename
  // without a migration). It stays as-is; this note is the pointer for the next reader who
  // greps it expecting to find the OTP path.
  //
  // -- The #1035 rationale, retained for the one call site that still applies it --
  //
  // THE CRUDE PER-NETWORK FLOOD CEILING ABOVE THAT SENDER GATE — no longer the limit a
  // legitimate worker can hit, and it must never become one again (#1035).
  //
  // WHY IT IS ITS OWN KNOB. The controller used to pass OTP_MAX_SENDS_PER_HOUR here, which
  // reads as a tidy reuse and is a category error: that number is a per-PHONE SMS budget
  // (5 is "how many texts may one number receive an hour", sized against paid Fast2SMS
  // spend), while this one is a per-NETWORK abuse backstop ("how many humans may sign in
  // from one egress IP"). They are different questions and only ever coincided at 5 by
  // accident — which made the WORKER path, the one used by the people this platform is
  // FOR, the tightest per-IP cap on the platform.
  //
  // WHY 1000 AND NOT SOMETHING TIGHTER. Whatever this number is, an attacker reaches it by
  // rotating device ids — fifty of them at the per-device cap — so a tighter value buys no
  // real defence while risking the outage above: this bucket can be an entire CGNAT pool, and
  // the moment it is the binding constraint, workers who merely share a carrier lock each
  // other out. Its only job is that one socket cannot trivially flood the send path. It is
  // DELIBERATELY no longer the same magnitude as PAYER_AUTH_MAX_PER_IP_PER_HOUR /
  // ADMIN_AUTH_MAX_PER_IP_PER_HOUR — those gate portal logins from office networks, not
  // handsets behind carrier NAT. If a real shared network ever hits this, raise it.
  //
  // THE PER-PHONE CAPS ARE WHAT BOUND SMS SPEND: WORKER_OTP_MAX_SENDS_PER_HOUR
  // (10/number/hour), OTP_MAX_SENDS_PER_DAY (30/number/day), the resend cooldown, and the
  // platform-wide OTP_GLOBAL_MAX_SENDS_PER_DAY breaker. Raising the per-IP cap widens how
  // many DISTINCT numbers may be tried from one network; it does not let any one number be
  // texted more, so the spend ceiling is untouched.
  OTP_MAX_SENDS_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(1000),
  // THE SAME TWO-TIER SHAPE ON /auth/otp/verify (#1132), and its OWN pair of knobs rather
  // than a reuse of the send caps above — that reuse reads tidy and is a category error, the
  // same one the per-IP knob above was split out to fix.
  //
  // WHY VERIFY NEEDS A LOOSER NUMBER THAN SEND. Sends and verifies are not one-to-one: each
  // send licenses up to OTP_MAX_ATTEMPTS (5) verify calls, so a handset INSIDE its send budget
  // can legitimately produce OTP_MAX_SENDS_PER_DEVICE_PER_HOUR x 5 verifies in the same hour.
  // That is where this default comes from — it is DERIVED from the two constants above, not
  // picked.
  //
  // 100 -> 1000 (#1306) BECAUSE THE DERIVATION MOVED, not because verify needed loosening. The
  // send cap went 20 -> 200, so the licensed verify volume went 100 -> 1000 with it. Leaving
  // this at 100 would have made VERIFY the new binding constraint at a tenth of the sends it is
  // supposed to service — turning a fixed send-side 429 into a verify-side one, which the
  // paragraph below explains is the WORSE of the two failures: a worker locked out of verify is
  // holding a valid code they cannot spend. A derived constant has to move when its inputs do.
  //
  // KEEP THE RATIO IF EITHER NUMBER CHANGES AGAIN: this is
  // OTP_MAX_SENDS_PER_DEVICE_PER_HOUR x OTP_MAX_ATTEMPTS. It is asserted as a ratio, not as a
  // literal, in auth.controller.test.ts.
  //
  // AND WHY THE HEADROOM ON TOP MATTERS. The verify caps run OUTSIDE `runOnce`, deliberately
  // (see auth.controller.ts): that is the only placement that stops an unauthenticated caller
  // minting idempotency reservations into a `noeviction` Redis ahead of every control. The
  // cost of that placement is that `AuthedClient` reuses ONE key across up to three transport
  // retries, so a single logical verify can spend up to THREE units here, where the send route
  // — capping inside the guarded work — spends one. A worker on a flaky link mistyping a code
  // must not exhaust this: being locked out of VERIFY is worse than being locked out of SEND,
  // because they are holding a valid code they cannot spend.
  //
  // THIS IS NOT THE BRUTE-FORCE CONTROL and must not be tightened as though it were. Guessing
  // one number stays bounded where it already was — `otp:attempts:<phoneHash>` + OTP_MAX_ATTEMPTS
  // inside OtpService.verify, which is per PHONE and untouched by this. This cap bounds VOLUME
  // from one handset, nothing else, and a verify costs no SMS and no provider call.
  OTP_MAX_VERIFY_PER_DEVICE_PER_HOUR: z.coerce.number().int().positive().default(1000),
  // The network backstop above that verify sender gate, at the same ~50x ratio the send pair
  // uses and for the same reason: this bucket can be an entire CGNAT pool, so the moment it
  // becomes the binding constraint, workers who merely share a carrier lock each other out
  // (#1035). Its only job is that one socket cannot trivially flood the verify path. An
  // attacker reaches any value here by rotating device ids, so a tighter number buys no real
  // defence while risking that outage. If a real shared network ever hits this, raise it.
  //
  // ⚠ UNREAD AS OF #1306 — NO call site consults this. The `otp_verify_net` ceiling was dropped
  // from POST /auth/otp/verify by the same owner ruling that dropped `otp_request_net` from the
  // send path, on the reasoning two lines above: an address bucket here is a carrier-CGNAT pool
  // that binds workers sharing a carrier, while an abuser rotates `X-Device-Id` past it at no
  // cost. Verify brute-force is bounded where it always was — `otp:attempts:<phoneHash>` +
  // OTP_MAX_ATTEMPTS, per PHONE, inside OtpService.verify — so nothing moved when this stopped
  // being read.
  //
  // DECLARED, NOT DELETED, and that is a §10 obligation rather than an oversight: dropping the
  // key from the schema makes any environment that sets it fail its parse, which is a breaking
  // change to a live config contract for zero benefit. It costs one unread line to keep. Delete
  // it only in a release that owns the migration, and only after confirming no deployment sets
  // it. If the verify path ever wants a network ceiling again, re-wire THIS knob rather than
  // minting a second one — a scope with two knobs is the category error the block above records.
  OTP_MAX_VERIFY_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(5000),
  // Per-phone DAILY send ceiling backstopping the hourly cap: an abuser pacing just
  // under WORKER_OTP_MAX_SENDS_PER_HOUR could still burn paid SMS all day against one number.
  // Trips the SAME neutral 429 as the hourly cap (no new oracle); fail-closed like every
  // OTP throttle. WORKER-ONLY — the admin and payer OTP services read OTP_MAX_SENDS_PER_HOUR
  // and have no daily cap of their own.
  //
  // Raised 10 -> 30 (owner ruling, 2026-09-04). 10 was the tight one in practice: a worker who
  // fails onboarding, retries, and then tries forgot-PIN spends one shared per-phone budget for
  // all of it, and 10 across a whole UTC day is inside what an honest bad day looks like. 30
  // gives three times that room while staying an order of magnitude under any abuse volume — and
  // the number that actually bounds platform spend is OTP_GLOBAL_MAX_SENDS_PER_DAY, not this.
  //
  // THIS WAS THE HALF OF THAT RULING THAT COULD SHIP AT THE TIME. The same ruling proposed
  // raising the hourly cap 5 -> 10 and that half was withdrawn, because OTP_MAX_SENDS_PER_HOUR is
  // shared with the admin and payer OTP services and could not be moved for workers alone. #1421
  // landed it properly: the worker hourly budget is now WORKER_OTP_MAX_SENDS_PER_HOUR (10).
  //
  // 30 > BOTH HOURLY CAPS BY CONSTRUCTION, not coincidence — WORKER_OTP_MAX_SENDS_PER_HOUR (10)
  // for the worker path this knob actually governs, and OTP_MAX_SENDS_PER_HOUR (5) for the two
  // portals. See the note on those knobs for why an equal pair silently kills the hourly cap.
  // `config.test.ts` pins both inequalities.
  OTP_MAX_SENDS_PER_DAY: z.coerce.number().int().positive().default(30),
  // GLOBAL daily send circuit-breaker for the worker SMS path (OTP-5 — the SPEND
  // ceiling). A backstop ABOVE the per-phone cooldown/cap: it bounds the TOTAL number of
  // REAL Fast2SMS sends platform-wide per UTC day, so a distributed abuser rotating
  // phones/devices still cannot run up the bill. Counts REAL sends ONLY (no-op in
  // mock/console mode → no spend, no effect). Fail-closed: a Redis error on the global
  // counter rejects rather than uncapping.
  //   min(0) is DELIBERATE: 0 = PAUSED = the worker-SMS KILL-SWITCH. Setting this to 0
  //   trips the breaker on the very next real send → instant halt of all real spend
  //   (and a PII-free worker.otp_send_cap_exceeded breach event), env-only, NO redeploy.
  //   This is the worker-SMS off-switch: worker OTP is REAL-ONLY (Fast2SMS), so there is
  //   no provider toggle to disable real sends — setting the cap to 0 is the lever.
  //
  // 2000 -> 10000 (#1306), because this stopped being a backstop and became THE backstop.
  //
  // THE BREAKER IS SHARED, WHICH MAKES ITS FLOOR A DoS SURFACE, not just a budget. Tripping it
  // does not throttle whoever tripped it — it 429s EVERY worker on the platform until UTC
  // midnight. While the per-device and per-network ceilings stood in front of it, reaching it
  // took effort. With the network ceiling gone and the device ceiling rotatable for free, a
  // single actor's path to "nobody can sign in until tomorrow" was ~2000 HTTP requests. A
  // ceiling low enough to be reached cheaply is a lever handed to the abuser, so the fix is to
  // put it out of casual reach while it still bounds the bill.
  //
  // WHY 10000 AND NOT HIGHER. It has to stay a real spend ceiling — this is paid Fast2SMS
  // traffic, and an unbounded fuse is not a fuse. 10000/day is comfortably above any organic
  // volume the platform currently produces (it is ~5x the previous ceiling, which was itself
  // never approached in normal operation) and comfortably below a bill anyone would discover
  // by accident. REVISIT IT AGAINST REAL VOLUME, not by feel: when organic daily sends
  // routinely exceed ~20% of this, the headroom that makes it safe is gone and the number
  // needs to move with the traffic.
  //
  // IT IS NOW AN OPS LEVER, which it previously was not: this knob is declared in
  // docker-compose.staging.yml as of #1306, so it can be changed on the box without a code
  // deploy. Before that it was unreachable from any deployment surface and every environment
  // silently ran this default — the reason the kill-switch documented above had never actually
  // been armable in production. See docs/otp-throttles-runbook.md.
  OTP_GLOBAL_MAX_SENDS_PER_DAY: z.coerce.number().int().min(0).default(10000),
  // SMS delivery is REAL-ONLY: "fast2sms" sends via the Fast2SMS DLT route (all Fast2SMS
  // specifics live in Fast2SmsProvider). There is NO console/dev provider — assertAuthConfig
  // requires the Fast2SMS credentials in EVERY environment, so the app fails CLOSED without
  // them. The literal keeps the env var for back-compat with one allowed value.
  SMS_PROVIDER: z.literal("fast2sms").default("fast2sms"),
  FAST2SMS_API_KEY: z.string().min(1).optional(),
  FAST2SMS_SENDER_ID: z.string().min(1).optional(),
  FAST2SMS_DLT_TEMPLATE_ID: z.string().min(1).optional(),
  FAST2SMS_ENTITY_ID: z.string().min(1).optional(),
  FAST2SMS_ROUTE: z.string().min(1).default("dlt"),

  // #2754 item 1 — a COMPANY signs in with an SMS code to the phone on its account, through the
  // same Fast2SMS DLT account as workers but its own approved template. Default off: a phone on
  // `POST /payer/login/request` then gets today's neutral answer and no message. On, a phone that
  // the company has PROVEN (#2754 item 3, `payer_phone_proofs`: one account per proven phone) gets a
  // code by SMS; an unproven phone gets the neutral answer; an email still goes by email. The proof
  // routes (`POST /payer/me/phone-proof`, `/verify`) exist only while it is on.
  // `assertPayerAuthConfig` refuses to boot it on without the company template id.
  PAYER_SMS_OTP_ENABLED: booleanFromString,
  // The DLT template id approved for the COMPANY sign-in message (#2754 item 2). Separate from
  // FAST2SMS_DLT_TEMPLATE_ID (the worker message): a DLT template is approved for its own text.
  // `optionalSecret`: compose passes it as `${…:-}`, and a blank value is unset, never a boot failure.
  FAST2SMS_PAYER_DLT_TEMPLATE_ID: optionalSecret(z.string().trim().min(1)),
  // The company SMS path's own platform-wide daily ceiling, the SMS twin of
  // PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY. Counted on the existence-independent reserve, so a known
  // and an unknown phone see the same 429. 0 = paused = the company-SMS kill-switch (a
  // payer.sms_send_cap_exceeded event, no redeploy). Per number, the payer OTP cooldown and
  // OTP_MAX_SENDS_PER_HOUR still apply first.
  PAYER_SMS_OTP_GLOBAL_MAX_SENDS_PER_DAY: z.coerce.number().int().min(0).default(500),

  // Self-serve PAYER auth (ADR-0019 Decision B — closes R16/LC-1/TD33). The payer is
  // the THIRD principal (worker/payer/ops). The session mechanism reuses JWT_SECRET +
  // SESSION_TTL_DAYS (PayerSessionService) and the login OTP reuses the OTP_* knobs
  // above (one set of OTP shape/lifecycle for both principals).
  //
  // PAYER_LOGIN_METHOD selects the login channel (ADR-0019 B-R1):
  //   "email_otp" — DEFAULT: a one-time code is emailed via the REAL provider
  //                 (EMAIL_PROVIDER below — ZeptoMail/SMTP; credentials required at boot).
  //   "whatsapp"  — rides the ADR-0020 WhatsApp MOCK provider (no real send in alpha);
  //                 the payer's phone is required on the account.
  //   "supabase"  — config-gated adapter (locked stack). INERT WITHOUT KEYS: selecting it
  //                 without SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY fails CLOSED at boot
  //                 (assertPayerAuthConfig). No real provider is enabled by default.
  PAYER_LOGIN_METHOD: z.enum(["email_otp", "whatsapp", "supabase"]).default("email_otp"),
  // XB-G (ADR-0019 external-disclosure addendum): a per-PAYER cap on the disclosure
  // (unlock) endpoint over a rolling UTC hour, enforced against the real PayerAuthGuard
  // identity. Complements the per-WORKER shared cap (XB-B, the payer-independent
  // backstop) and the per-IP cap. Fail-closed (a Redis outage rejects, never uncaps).
  PAYER_DISCLOSURE_MAX_PER_HOUR: z.coerce.number().int().positive().default(30),
  // Per-IP hourly cap on the UNAUTHENTICATED payer auth endpoints (signup / login
  // request / verify) — an account-farming + credential-stuffing backstop (XB-H / XT2).
  PAYER_AUTH_MAX_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  // #2497 — per-ACCOUNT password-attempt throttle for POST /payer/login/password (the
  // per-IP cap above is shared and coarse behind NAT). N failures inside the Redis TTL
  // window lock the ACCOUNT (not the IP) for PAYER_PASSWORD_LOCKOUT_SECONDS; a success
  // clears the counter. The locked-out response stays the neutral 401 (no lockout
  // oracle, XB-H). Fail-closed (a Redis error rejects). Defaults are safe to run
  // undeployed-env: no new secret, no box change.
  PAYER_PASSWORD_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  PAYER_PASSWORD_LOCKOUT_SECONDS: z.coerce.number().int().positive().default(900),
  // #2563 (owner ruling 2026-11-04) - how long an admin-issued TEMPORARY password stays
  // usable. After this many hours the password door treats it exactly like a wrong password
  // (neutral 401), so a credential dictated over the phone cannot become a permanent one.
  // The User accounts list shows `temporary_expired`. Default 168 = seven days.
  PAYER_TEMP_PASSWORD_TTL_HOURS: z.coerce.number().int().positive().default(168),
  // GLOBAL daily send circuit-breaker for the payer EMAIL-OTP path (OTP-5 — the SPEND
  // ceiling; the payer analogue of OTP_GLOBAL_MAX_SENDS_PER_DAY). Bounds the TOTAL number
  // of REAL payer email sends platform-wide per UTC day, ABOVE the per-account cooldown/
  // cap + per-IP cap, so a distributed abuser cannot run up the email bill. Counts REAL
  // sends. The payer email channel is REAL-ONLY (ZeptoMail/SMTP), so this always enforces.
  // Fail-closed: a Redis error on the global counter rejects rather than uncapping. On
  // breach the response stays BYTE-IDENTICAL for a known vs unknown account (no enumeration
  // oracle, XB-H) — the breaker is checked on the existence-INDEPENDENT reserve path and
  // degrades to the same neutral "code_sent"-shaped response.
  //   min(0) is DELIBERATE: 0 = PAUSED = the payer-email KILL-SWITCH. Setting this to 0
  //   trips the breaker on the next real send → instant halt + a PII-free
  //   payer.otp_send_cap_exceeded breach event, env-only, NO redeploy.
  PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY: z.coerce.number().int().min(0).default(2000),
  // Per-PAYER hourly cap on the self-serve REACH read (ADR-0019 R22 / PR2). The reach
  // view returns the full faceless ranked pool for a payer's OWNED job, so repeated
  // loads are the scrape / worker-de-anonymization surface (the reach analogue of XB-G).
  // Fail-closed (a Redis outage rejects). Higher than the disclosure cap — reach is an
  // information-only refreshable read, not a billable disclosure.
  PAYER_REACH_MAX_PER_HOUR: z.coerce.number().int().positive().default(60),
  // Per-PAYER hourly cap on the ALL-CANDIDATES search (`POST /payer/candidates/search`,
  // ADR-0040 / E2) — the scrape bound on a read that pages the WHOLE consented pool rather
  // than one owned posting's applicants. Its own bucket (scope "payer_candidate_search") on
  // the same PayerDisclosureRateLimit, so browsing candidates and reviewing a posting's
  // applicants never starve each other. One unit per page (a filter change or "Next page");
  // each page is at most 50 masked rows, so the default bounds a login to 6,000 masked rows an
  // hour — identity still costs a credit per worker. Fail-closed (a Redis outage rejects).
  PAYER_CANDIDATE_SEARCH_MAX_PER_HOUR: z.coerce.number().int().positive().default(120),
  // #3170 (Play launch PL-K20, P-17) — per-PAYER hourly cap on `GET /payer/credits/orders/:orderId`,
  // the read the website polls while a checkout finishes (every few seconds for a few minutes).
  // Its own bucket (scope "payer_order_status") on the same PayerDisclosureRateLimit, so following a
  // payment never starves the applicant reads. The default allows about ten followed checkouts an
  // hour. Fail-closed (a Redis outage rejects: the website then says the payment is processing).
  PAYER_ORDER_STATUS_MAX_PER_HOUR: z.coerce.number().int().positive().default(600),
  // Play launch PL-K24 (P-79) — per-PAYER hourly cap on STARTING a credit purchase: a real order
  // (`POST /payer/credits/order`) and a free pack (`POST /payer/credits`, while those are open), each
  // on its own bucket of the same PayerDisclosureRateLimit ("payer_credit_order", "payer_free_pack"),
  // charged after the route's own open/closed check. A buyer needs a handful an hour; the default
  // leaves room for retries. Fail-closed (a Redis outage rejects).
  PAYER_CREDIT_PURCHASE_MAX_PER_HOUR: z.coerce.number().int().positive().default(20),
  // DV-04 — per-COMPANY (tenant key) daily cap on NEW contact opens, per IST calendar day: every
  // company, employer or agency, pilot or not. Counted from the company's own `unlocks` rows before
  // the worker is read (no oracle) and re-checked under the company lock inside the open. Over it,
  // `daily_limit_reached` + `unlock.company_daily_limit_reached`. An agency under the credit rules
  // keeps its own `agencyDailyOpenLimit` when that is lower. Not bridged: runs on its default.
  PAYER_DAILY_OPEN_MAX: z.coerce.number().int().positive().default(40),
  // #2838 (ADR-0064 §4) — per-COMPANY daily cap on the DISTINCT workers the all-candidates search
  // shows pre-pay facts for (first name, trade, area, expected salary) while APPLICANT_FACTS_ROLLOUT
  // is on for it. Counted per tenant key per IST day in Redis; a worker already shown today costs
  // nothing again. Past the cap the rows stay and the facts read "not given". Search only — the
  // applicant lists are not capped. Fail-closed (a Redis outage shows no facts). Owner ruling
  // 19 Nov 2026: 300. `payer.candidate_search_volume_alert` fires at half and at the cap.
  APPLICANT_FACTS_SEARCH_DAILY_DISTINCT_CAP: z.coerce.number().int().positive().default(300),
  // Per-PAYER hourly cap on the Agency Supply Portal INVITE-MINT endpoint (ADR-0022
  // security condition — the invite analogue of XB-G). Minting an invite creates an
  // opaque attribution code; an uncapped account could mint unboundedly to spam/seed
  // the funnel, so this throttles a single agency's mint velocity. Reuses
  // PayerDisclosureRateLimit with scope "agency_invite_mint". Fail-closed (a Redis
  // outage rejects, never uncaps).
  AGENCY_INVITE_MINT_MAX_PER_HOUR: z.coerce.number().int().positive().default(60),
  // THE PAYER APPLICANT PIPELINE BOARD, SAVED SERVER-SIDE (owner ruling 2026-10-07) — payer-web's
  // New / Shortlist / Passed stages in `payer_applicant_stages` (migration 0134), set through
  // `PUT /payer/reach/jobs/:jobId/applicants/:workerId/stage`.
  //
  // DEFAULT ON SINCE #2737 (9 Nov 2026). Migration 0134 is applied in production, and the saved
  // board is what makes "rejected/selected never comes back" true across a reload: the stage route
  // writes, and the per-posting feed filters server-side. OFF REMAINS THE KILL SWITCH: with it off
  // the stage route is a 404, neither applicant feed carries `stage`, the inbox `?stage=` is the
  // 400 it has always been, and NOTHING reads or writes
  // `payer_applicant_stages`. An explicit blank (`VAR=`) reads as off; the deployed compose file
  // uses `${VAR:-true}`, so an absent/empty secret resolves to ON. `.default(true)` wraps
  // `booleanFromString` (never replaces it), so the deploy preflight still checks the exact
  // true/false/1/0/empty grammar. Do not point this at a database without 0134: on, both
  // applicant feeds 500.
  PAYER_APPLICANT_STAGES_ENABLED: booleanFromString.default(true),
  // Per-PAYER hourly cap on the stage WRITE route (the invite-mint analogue of XB-G). Every real
  // change writes a row and an event, so an uncapped account could flood the spine by toggling one
  // applicant back and forth. Its own bucket (scope "payer_applicant_stage") — never the
  // `payer_reach` read budget, so triaging a long list cannot lock a payer out of reading it.
  // Generous: a recruiter clears hundreds of applicants an hour. Fail-closed (Redis down rejects).
  PAYER_APPLICANT_STAGE_MAX_PER_HOUR: z.coerce.number().int().positive().default(600),
  // "LEVEL NEEDED" APPLICANT SORT (engine v1.1, CEO ruling 30 Oct 2026, ADR-0061). With it on, a
  // company posting in one of the 4 CNC trades (`LEVEL_SORT_TRADE_KINDS`) that names a rung lists
  // its applicants meets → level not confirmed → below INSIDE each trade group, and each row
  // carries `levelFit`. Nobody is hidden; "Any level" posts are unchanged either way.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S LIST EXACTLY: no extra query, the v1.0 ORDER BY, `levelFit`
  // null. The CEO turns it on ("my go-ahead after you ship", ruling Q4). Migration 0153 is
  // APPLY-BEFORE-DEPLOY regardless (the apply snapshot writes its columns with the flag off too:
  // history not captured is gone), so the flag gates the SORT only, never the capture.
  LEVEL_NEEDED_SORT_ENABLED: booleanFromString,
  // THE FOUR AVAILABILITY ANSWERS OF THE BRIEF (#2753 item 3): "can join now", "15 days",
  // "30 days", "working, open to a better offer". On, `GET /workers/me/work-preferences/options`
  // serves them as `availability_status` (keys join_now / in_15_days / in_30_days / working_open)
  // in place of today's four, and every client renders what it is served.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S OPTIONS EXACTLY. The flag never narrows a write: the worker
  // PUT, admin corrections and the chat edit layer accept BOTH sets either way (installed builds
  // keep sending the old keys), and every reader labels a stored key of either set in its own
  // words. No migration: the answer lives in the `availability` json attribute. Turn on with the
  // app release that renders the served chips.
  AVAILABILITY_ANSWERS_V2_ENABLED: booleanFromString,
  // LAST ACTIVE, ONE DEFINITION (#2753 items 4 and 7). With it on, every signed-in worker request
  // and every Campus application records the worker's IST day in `worker_activity` (migration
  // 0168), and the API's one last-active read is the later of that table's newest day and his
  // newest device sighting: the #2747 pre-pay fact `lastActiveOn`, the agency referred-workers
  // list, and `notRecentlyActive` on every applicant, inbox and company search row.
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: nothing reads or writes `worker_activity`, no row
  // carries `notRecentlyActive`, and `lastActiveOn` is the device sighting as before. That is what
  // makes 0168 apply-before-the-switch rather than apply-before-the-deploy. On without the table,
  // nothing answers 500: the writes are lost and the reads fall back to the device day (42P01,
  // one warning per process). The card's activity band, the search order and the `worker.active`
  // event never read this switch.
  WORKER_ACTIVITY_ENABLED: booleanFromString,
  // The "not recently active" mark (#2753 item 7, owner default): a worker whose last active day is
  // MORE than this many days before today (IST) is marked; day 90 is not, day 91 is. A mark only:
  // nobody is hidden or re-sorted (owner question 3). Read only while WORKER_ACTIVITY_ENABLED is on.
  NOT_RECENTLY_ACTIVE_DAYS: z.coerce.number().int().min(1).default(90),
  // LEAVE COMPANY SEARCH (#2753 item 6). With it on, a worker can turn "companies can find me" off
  // (`PUT /workers/me/search-visibility`): one `worker_search_exits` row takes him out of every
  // company's candidate search, and only a company he applied to (or one already holding an open
  // contact) can still open him. His consent is untouched.
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: the two worker routes are a plain 404, the search
  // statement is byte-identical, the unlock path reads nothing, and NOTHING reads or writes
  // `worker_search_exits`. Migration 0169 is APPLY-BEFORE-THE-SWITCH, but on before it nothing
  // 500s: search and the unlock gate fail open (everyone visible) and the worker routes answer 503.
  SEARCH_EXIT_ENABLED: booleanFromString,
  // HIRE RECORDS (#2753 item 9) — `hires`, one record per company, worker and posting. With it on,
  // a company's real move of an applicant INTO `hired` on its board confirms the record in the
  // stage transaction, a move OUT takes back a mark nothing else confirmed, and `GET /admin/hires`
  // lists the records. The company's follow-up answer and the worker's own answer write the same
  // row when they ship.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S API EXACTLY: nothing reads or writes `hires`, the stage move
  // is unchanged, and `GET /admin/hires` is a 404. Migration `hires` is APPLY-BEFORE-THE-SWITCH:
  // on without it, a move into or out of `hired` fails (42P01) and rolls back.
  HIRE_RECORDS_ENABLED: booleanFromString,
  // THE PAY-ON-JOINING PILOT'S RECORD (#2753 item 11): an admin records each hire of the pilot
  // (factory, job, worker, partner, joining date, 30-day check, fee, invoice and payment dates)
  // through `GET` / `POST /admin/pay-on-joining-hires` and `PATCH …/:id`. A RECORD ONLY: nothing
  // invoices, pays or picks a factory.
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: every route is a neutral 404 before any query, and
  // nothing reads or writes `pay_on_joining_hires`. Needs migration 0171 applied first.
  PAY_ON_JOINING_RECORDS_ENABLED: booleanFromString,
  // The partner's share of a pay-on-joining fee, in whole percent (0..100; BadaBhai keeps the
  // rest). Default 70 (the pilot's terms). COPIED onto each hire when it is created, so changing
  // it never rewrites a recorded hire; the share in paise is floor(fee * percent / 100). Empty
  // reads as the default, for the `${VAR:-70}` compose idiom; anything else outside 0..100 (or
  // not a whole number) fails boot, and the deploy preflight refuses it first.
  POJ_PARTNER_SHARE_PERCENT: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    // `.default()` on the INNER schema, for the reason written out on `positiveIntFromString`.
    z.coerce.number().int().min(0).max(100).default(70),
  ),
  // THE COMPANY FOLLOW-UP (#2753 item 10) — `unlock_outcomes`, one answer per opened contact. With
  // it on, `GET /payer/unlock-outcomes/due` lists the company's contacts opened at least
  // UNLOCK_FOLLOWUP_AFTER_DAYS ago with no answer (or a `still_talking` that old), and
  // `POST /payer/unlocks/:unlockId/outcome` stores `hired` / `not_hired` / `still_talking`. A
  // `hired` answer also confirms the hire record when HIRE_RECORDS_ENABLED is on and the unlock
  // names a posting.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S API EXACTLY: both routes are a 404 and nothing reads or writes
  // `unlock_outcomes`. Migration `unlock_outcomes` is APPLY-BEFORE-THE-SWITCH: on without it, the
  // due list and every answer fail (42P01) and nothing is written.
  UNLOCK_FOLLOWUP_ENABLED: booleanFromString,
  // How long after the grant an opened contact is due for the follow-up, and how long a
  // `still_talking` answer waits before it is due again. Whole days of 24 hours, at least 1 (owner
  // question 4 default: 7). Empty reads as the default.
  UNLOCK_FOLLOWUP_AFTER_DAYS: positiveIntFromString(7),
  // Per-PAYER hourly cap on the follow-up ANSWER route, the stage route's analogue: every real
  // change writes a row and an event. Its own bucket (scope "payer_unlock_outcome"), never the
  // disclosure budget, so answering a long due list cannot lock a company out of opening contacts.
  // Fail-closed (Redis down rejects).
  PAYER_UNLOCK_OUTCOME_MAX_PER_HOUR: z.coerce.number().int().positive().default(600),
  // THE MONTHLY "STILL LOOKING?" CHECK (#2753 item 5) — `still_looking_checks`. With it on, a
  // daily sweep opens one check for each active, consented worker whose last check is more than
  // STILL_LOOKING_EVERY_DAYS old (or who has none) and emits `worker.still_looking_prompted` (the
  // in-app card and the Alerts entry); `GET /workers/me/still-looking` says whether one is due and
  // `POST` stores yes / not_now / hired in one transaction. "not now" takes him out of company
  // search and "yes" brings him back, when SEARCH_EXIT_ENABLED is on.
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: both routes are a 404, the sweep reads nothing, and
  // nothing reads or writes `still_looking_checks`. Migration `still_looking_checks` is
  // APPLY-BEFORE-THE-SWITCH: on without it, both routes answer 503 and the sweep opens nothing.
  STILL_LOOKING_CHECK_ENABLED: booleanFromString,
  // The monthly prompt's PUSH (#2753 item 5). Pushes only while STILL_LOOKING_CHECK_ENABLED is on
  // as well; with this off the check still opens and the card and the Alerts entry still show,
  // but nothing buzzes a phone. DEFAULT OFF, and it must stay off until the owner widens the
  // ADR-0034 push ruling: it is a non-security push (it falls under PUSH_GLOBAL_MAX_SENDS_PER_DAY
  // and the worker's own notifications toggle; security pushes stay exempt from both).
  STILL_LOOKING_PUSH_ENABLED: booleanFromString,
  // How often a worker is asked, in whole days of 24 hours, counted from his last check (the later
  // of when it was opened and when he answered it). Default 30 ("check every 30 days"); at least 7,
  // so a typo cannot turn the monthly prompt into a daily one. Empty reads as the default.
  STILL_LOOKING_EVERY_DAYS: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    // `.default()` on the INNER schema, for the reason written out on `positiveIntFromString`.
    z.coerce.number().int().min(7).default(30),
  ),
  // THE NUMBERS SCREEN (#2755) — `/admin/numbers/*`: the definitions catalogue, the test-company
  // marks and the weekly figures (`GET /admin/numbers/weekly`, read from the `numbers_weekly`
  // snapshot a nightly sweep keeps), the call list in a later part. Readable only with the
  // `read_business_numbers` capability (super_admin, ops_admin).
  //
  // DEFAULT OFF, AND OFF IS TODAY EXACTLY: every `/admin/numbers/*` route is a neutral 404 before
  // any query, and the sweep returns at once. The company test marker is `payers.is_test_account`
  // (migration 0162); the snapshot needs the `numbers_weekly` migration, APPLY BEFORE THE SWITCH
  // (on without it, the weekly route answers 503 and the sweep logs and skips).
  ADMIN_NUMBERS_ENABLED: booleanFromString,
  // AN ADMIN DECIDES WHERE EACH JOB SHOWS (#2956, owner direction of 19 Nov 2026, #2959): Campus
  // only, both, or BadaBhai only, on any posting, with a reason and an audit row; the admin list
  // of jobs to decide; and Campus's review of a job an admin sent to Campus without the company's
  // `job_audience` pilot. Default OFF: every `/admin/postings/audience` route is a neutral 404 and
  // nothing names the two 0190 tables. APPLY 0190 BEFORE TURNING IT ON. It gates the admin write
  // only: the stored audience and the Campus hold are honoured whatever it says (R81).
  ADMIN_JOB_AUDIENCE_ENABLED: booleanFromString,
  // COMPANY APPROVAL GATES ITS JOBS (#3285, owner rulings of 17 Dec 2026). Default OFF: today
  // exactly. On: a company (employer or agency) whose admin approval
  // (`employer_profiles` / `agency_profiles.verification_status`) is not `verified` may sign in,
  // set up and write drafts, but every publish is refused (403, reason `company_not_approved`) and
  // emits `payer.publish_refused_unapproved`; and a `rejected` or `suspended` company's open jobs
  // are hidden from every worker and student read (never closed: approving again brings them back).
  // Campus posts are still accepted. No migration. A production Variable (#3147). RUN THE ONE-TIME
  // APPROVAL STEP BEFORE TURNING IT ON, or every company that posts today stops publishing.
  COMPANY_APPROVAL_GATE_ENABLED: booleanFromString,
  // How many whole days after a week ends (Sunday 23:59:59 India time) the nightly numbers sweep
  // FREEZES it (#2755 part B): from then on the sweep never recomputes that week, and only the
  // logged recompute tool (`recompute-numbers.cli.ts`) can change it. Default 3 (the issue's "a few
  // days after it ends"), at least 1. Empty reads as the default. Read only while
  // ADMIN_NUMBERS_ENABLED is on.
  NUMBERS_FREEZE_AFTER_DAYS: positiveIntFromString(3),
  // THE BULK STUDENT MOVE (#2887, ruling of 17 Nov 2026): RVM students imported into BadaBhai as
  // workers, out of matching and hidden from companies until an admin turns their visibility on.
  // On: #2752's company rules lift for visible moved students and hold for hidden ones, the
  // `/admin/students/*` routes answer to `manage_student_visibility`, and a worker's own edit marks
  // the field as his. DEFAULT OFF: every `/admin/students/*` route is a neutral 404 and the search,
  // open-gate and pre-pay statements are byte-identical to before. (`job_reach` is NOT switched:
  // reach depends on no switch, #2746 M2. It skips a hidden moved student whenever the
  // `student_visibility` table exists; before the migration, and with no student imported, nothing
  // changes.) APPLY THE `student_move` MIGRATION BEFORE THE SWITCH (on without it: the routes answer
  // 503 and the hot reads fall back to their off text).
  STUDENT_MOVE_ENABLED: booleanFromString,
  // #3125 — the student's own consent to the move (ADR-0067 amendment, 3 Dec 2026). On: the worker
  // routes `GET /student-move/consent`, `POST /student-move/consent` and
  // `POST /student-move/consent/withdraw` read and write `student_move_consents`. DEFAULT OFF: all
  // three are a neutral 404 and nothing names the table. The import CLI reads the table whenever it
  // exists, whatever this says (no consent row: the student is held, nothing moves). APPLY THE
  // `student_move_consents` MIGRATION BEFORE THE SWITCH (on without it: the routes answer 503).
  STUDENT_MOVE_CONSENT_ENABLED: booleanFromString,
  // #3127 — Campus candidates who are NOT RVM students move to BadaBhai after their own consent
  // (switch-over phase 8). On: the consent routes also serve and accept the outside-candidate text
  // (`GET /student-move/consent?for=campus_candidate`, `text_version: campus_candidate_v1`;
  // STUDENT_MOVE_CONSENT_ENABLED must be on as well). DEFAULT OFF: that text is a neutral 404, and
  // the import CLI (which reads the same name from its own shell) holds every external line
  // `candidate_move_off`. No migration: it uses `student_move_consents`.
  CAMPUS_CANDIDATE_MOVE_ENABLED: booleanFromString,

  // #3125 item 4 — a moved student's own Campus résumé becomes his résumé import (owner ruling,
  // 7 Dec 2026). Unset/empty resolves to off: the API's student-résumé sweep queues no parse, and
  // the import CLI (which reads the same name from its own shell) counts every résumé
  // `resume_switch_off`. Needs migration 0204 (`student_resume_imports`) applied first.
  STUDENT_RESUME_IMPORT_ENABLED: booleanFromString,

  // Admin Ops Portal auth (ADR-0025 ADMIN-1) — the 4th privileged principal (worker /
  // payer / ops-secret / admin). The admin session reuses the payer rolling/revocable
  // httpOnly-JWT mechanism, but with its OWN signing secret + Redis namespace + `typ:"admin"`
  // audience pin, so a worker/payer token can NEVER satisfy AdminAuthGuard and vice-versa.
  //
  // ADMIN_JWT_SECRET signs the admin session token. Dev default keeps local boot/tests
  // working; OUTSIDE an explicit development/test env it MUST be overridden AND must NOT
  // equal the worker/payer JWT_SECRET (a shared secret would defeat the principal
  // separation) — both enforced fail-closed by assertAdminAuthConfig.
  ADMIN_JWT_SECRET: z.string().min(16).default(DEV_ADMIN_JWT_SECRET),
  // The GLOBAL two-step switch. Owner AMENDMENT 1 (2026-11-03) made two-step OPTIONAL, PER
  // ADMIN: each admin turns it on/off for their own account (`admin_users.mfa_enabled`,
  // default off), so the meaning of this flag is now:
  //   true  (default) — HONOUR EACH ADMIN'S TOGGLE: an admin with mfa_enabled=true must pass a
  //                     TOTP step (or present a trusted device) before a session is minted;
  //                     an admin with it off gets a session straight from the first factor.
  //   false           — two-step OFF FOR EVERYONE: no TOTP step for any admin, whatever their
  //                     toggle says.
  // booleanFromString + a true default would coerce wrong, so this is its own coerced boolean
  // defaulting true.
  ADMIN_MFA_REQUIRED: z
    .union([z.boolean(), z.string()])
    .transform((v) =>
      typeof v === "boolean" ? v : !["false", "0", "no", "off", ""].includes(v.toLowerCase()),
    )
    .default(true),
  // TOTP issuer label shown in the authenticator app (the `issuer` in the otpauth URI).
  // Non-secret, but REQUIRED when ADMIN_MFA_REQUIRED is true (a half-set MFA config —
  // MFA required but no issuer — fails closed at boot via assertAdminAuthConfig).
  ADMIN_TOTP_ISSUER: z.string().min(1).default("BadaBhai Admin"),
  // Per-IP hourly cap on the UNAUTHENTICATED admin auth endpoints (login request / verify /
  // MFA / password / forgot / reset / invite accept). Fail-closed (a Redis outage rejects).
  //
  // WHY 20 (R73; was briefly 200 for the shared-bucket era). With TRUST_PROXY_HOP_COUNT=0 the
  // API never saw a visitor's address: admin-web calls it server-to-server and public traffic
  // arrived from nginx, so this "per-IP" bucket was ONE bucket for every admin sign-in. 200
  // existed only to stop a busy hour 429'ing honest admins. #2542 armed the one-hop topology:
  // direct `/admin/*` hits through nginx now get per-visitor buckets, and admin-web's own calls
  // share only its tunnel-only container bucket, i.e. the admins themselves. 20 still covers
  // every admin's sign-in (1–3 calls each) in an hour while bounding one visitor's request
  // volume. Brute force is not this cap's job: ADR-0060 locks each ACCOUNT after
  // ADMIN_PASSWORD_MAX_ATTEMPTS wrong passwords and, separately, wrong TOTP codes; email codes
  // keep their per-address cooldown and attempt cap.
  ADMIN_AUTH_MAX_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  // Admin password sign-in (migration 0144) — the per-ACCOUNT attempt throttle, the admin
  // analogue of PAYER_PASSWORD_MAX_ATTEMPTS / _LOCKOUT_SECONDS (the per-IP cap above is shared
  // and coarse behind NAT). N failed passwords inside the window lock that admin's password door
  // for ADMIN_PASSWORD_LOCKOUT_SECONDS; a success clears the counter. The locked-out answer on
  // the public route stays the neutral 401 (no lockout oracle). Fail-closed (Redis error → 503).
  // The SAME limits bound the authenticator-code attempts, each in its OWN per-admin counter:
  // the sign-in TOTP step (POST /admin/mfa/verify — cleared only by a correct code, never by a
  // correct password) and the signed-in two-step switch. Safe defaults, no secret, no box change.
  ADMIN_PASSWORD_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  ADMIN_PASSWORD_LOCKOUT_SECONDS: z.coerce.number().int().positive().default(900),
  // "Trust this device" on the admin two-step step: a browser that passed TOTP with the box
  // ticked skips TOTP for this many days. 0 = the feature is OFF (no device is ever issued and
  // none is ever honoured). The device record dies early on a password change/reset or a new
  // TOTP secret. min(0), not positive(): 0 is the documented off-switch.
  ADMIN_TRUSTED_DEVICE_DAYS: z.coerce.number().int().min(0).default(30),

  // Reason-gated worker-PII reveal (ADR-0025 ADMIN-3b, Decision 4) — the single most
  // sensitive route in the system (it decrypts a worker's phone). Master switch: DEFAULT
  // OFF so the route is INERT until its security review passes. booleanFromString so a
  // falsey string stays OFF (fail-safe to inert, like AI_ENABLE_REAL_CALLS). When OFF the
  // route returns a NEUTRAL 404 — indistinguishable from a non-existent route (no oracle
  // that the feature exists). Flip true ONLY after the ADMIN-3b security review (Control 1).
  ADMIN_PII_REVEAL_ENABLED: booleanFromString,
  // Per-ADMIN reveal caps (ADR-0025 ADMIN-3b must-fix #8) over a rolling UTC hour + UTC day.
  // A backstop on a single admin's reveal velocity (a reason-gated route must still be
  // RATE-bounded so a compromised/abusive admin cannot bulk-deanonymize). Counted per-admin
  // in Redis (namespace `admin_pii_reveal:*`); checked BEFORE the decrypt. Fail-closed: a
  // Redis error DENIES (never uncaps). An over-cap denial emits a PII-free breach event.
  ADMIN_PII_REVEAL_MAX_PER_HOUR: z.coerce.number().int().positive().default(10),
  ADMIN_PII_REVEAL_MAX_PER_DAY: z.coerce.number().int().positive().default(30),
  // Per-ADMIN NAME-egress caps (ADR-0025 Decision 4, reversed 2026-08-18) over the same FIXED
  // UTC hour + UTC day windows as the reveal cap above, counted in the SEPARATE
  // `admin_identity:*` Redis namespace by the same fail-closed AdminEgressCapService. The
  // windows are calendar-aligned, not sliding, so the hourly figure is burstable to ~2x across
  // an hour boundary; the daily cap is what bounds that — see
  // `AdminEgressCapService.utcHourStamp`. A SECOND budget rather than a share of the reveal's,
  // because these bound a DIFFERENT egress: the reveal hands over one worker's phone on a
  // reason-gated route, while an entity LIST hands over up to `limit` names in one request —
  // one `?limit=100` page would consume ten times the entire hourly reveal budget, so without
  // its own budget the reveal cap is bypassed simply by paging a list.
  //
  // The counters advance by the number of names ACTUALLY disclosed (never the page size), so
  // the defaults are sized in names, not requests: 300/hour ≈ six full 50-row pages of named
  // workers, 1000/day. An over-cap read still serves the FACELESS projection — the identity cap
  // must never take out the `read_entities` floor beside it — and emits a PII-free
  // `admin.identity_cap_exceeded`. Redis error ⇒ DENY (never uncaps).
  ADMIN_IDENTITY_MAX_PER_HOUR: z.coerce.number().int().positive().default(300),
  ADMIN_IDENTITY_MAX_PER_DAY: z.coerce.number().int().positive().default(1000),
  // Candidates NAME-egress budget (ADR-0062 §3.7, #2559/B5) — the SEPARATE budget
  // the Candidates data-bank screen spends, in its own `admin_candidates_identity:*`
  // Redis namespace (the AdminEgressCapService subclass pattern). Separate from the
  // entity budget above because a 100-row Candidates page would burn a third of the
  // whole hourly entity budget in one request. Sized in names actually disclosed:
  // 2000/hour ≈ twenty full 100-row pages, 10000/day. Over-cap reads still serve the
  // faceless projection and emit PII-free `admin.identity_cap_exceeded`.
  ADMIN_CANDIDATES_IDENTITY_MAX_PER_HOUR: z.coerce.number().int().positive().default(2000),
  ADMIN_CANDIDATES_IDENTITY_MAX_PER_DAY: z.coerce.number().int().positive().default(10000),
  // Candidates SEARCH cap (ADR-0062 §3.6, #2559/B5) — name/phone lookups per admin,
  // fail-closed, with its own PII-free breach event
  // (`admin.candidates_search_cap_exceeded`). Sized in SEARCHES, not matches: a
  // lookup costs one whether it matches nothing or a hundred rows.
  ADMIN_CANDIDATES_SEARCH_MAX_PER_HOUR: z.coerce.number().int().positive().default(300),
  ADMIN_CANDIDATES_SEARCH_MAX_PER_DAY: z.coerce.number().int().positive().default(2000),

  // AI CALL TRACE READ (migration 0083) — the whole `/admin/ai-traces` surface, list and
  // decrypt alike. Master switch, DEFAULT OFF, and `booleanFromString` so a falsey string stays
  // OFF (the same fail-safe-to-inert posture as ADMIN_PII_REVEAL_ENABLED and
  // AI_ENABLE_REAL_CALLS).
  //
  // OFF ⇒ a NEUTRAL 404 for EVERY authenticated admin role, on BOTH routes — indistinguishable
  // from a route that does not exist, so the feature's existence is not observable while it is
  // disabled. That is enforced by `AdminAiTraceFlagGuard`, which is listed AHEAD of
  // `AdminRolesGuard` in the controller's `@UseGuards`. The ordering is the control: as a check
  // inside the handler (where this started) the roles guard ran first and three of the four
  // roles got a 403 — a clean oracle saying the surface is real and merely closed.
  //
  // #2739 — BRIDGED, STILL OFF. `docker-compose.staging.yml` declares
  // `${ADMIN_AI_TRACE_READ_ENABLED:-false}` on the api and ci.yml bridges the GitHub `production`
  // secret of the same name (preflighted in `scripts/deploy/staging-deploy.sh`), so the secret is
  // the ONE arming path and a value left in the box's `.env` is overridden on every deploy. Until
  // then compose holds it at false: the tab stays a neutral 404. Arm it only with the owner's
  // sign-off. Bridging changes no capability: both routes stay `read_ai_traces` (super_admin),
  // and widening the list is still the open ruling in `admin-ai-traces.controller.ts`.
  ADMIN_AI_TRACE_READ_ENABLED: booleanFromString,
  // #2770 — the outbound signals' dead-letter view and replay in the admin console
  // (`GET /admin/outbound-signals`, `POST /admin/outbound-signals/:id/replay`). DEFAULT OFF: both
  // routes are a neutral 404 for every admin role, before any pipe or query. On: the list answers to
  // `read_entities` and the replay to `replay_outbound_signals` (super_admin, ops_admin). No
  // migration: it reads and resets `outbound_signals` (0167) and writes `audit_logs`. A production
  // Variable (#3147), bridged like ADMIN_AI_TRACE_READ_ENABLED.
  ADMIN_OUTBOUND_SIGNALS_ENABLED: booleanFromString,
  // Engine view (admin `/admin/match/engine/*`, investor demo) — owner ruling 2026-10-06: the
  // per-worker read serves DEMO WORKERS ONLY, fail-closed. A demo worker is one whose phone is in
  // the reserved demo block `+910000026xxx` (the S1 demo seed's personas) OR in this list — the
  // owner's demo handset. Comma-separated E.164 (`+91` + 10 digits), default EMPTY (block only).
  // Not a secret: it widens nothing beyond named demo handsets, and each must still match a
  // worker's peppered `phone_hash`. A malformed entry FAILS BOOT rather than being dropped.
  ADMIN_ENGINE_VIEW_ALLOW_PHONES: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((p) => p.trim())
        .filter((p) => p.length > 0),
    )
    .pipe(z.array(z.string().regex(/^\+91\d{10}$/, "must be +91 followed by 10 digits")).max(20)),
  // Per-ADMIN trace-decrypt caps, over the same FIXED UTC hour + UTC day windows as the two caps
  // above and on their OWN `admin_ai_trace:*` Redis namespace — a THIRD budget, not a share of
  // either existing one. The reveal budget bounds phone disclosures on an incident route; the
  // identity budget bounds names, and is sized in the hundreds because a page of fifty names is
  // one ordinary screen. Charging trace decrypts to either would mean one afternoon of debugging
  // an interview exhausts an incident-response budget, or — worse in the other direction —
  // that 300/hour of name headroom silently authorises 300 whole prompts.
  //
  // Sized in DISCLOSURES, and deliberately small: 20/hour and 60/day is a debugging session, not
  // a corpus. Reading traces is what an engineer does with ONE reported bad interview; anything
  // that looks like bulk export of what workers said is the thing this cap exists to stop, and
  // there is no list/range/batch decrypt route for it to hide behind (single `:id` only).
  // Fail-closed: a Redis error DENIES, never uncaps.
  //
  // ⚠ IF THESE ARE EVER DECLARED IN COMPOSE, THE FORM IS `${VAR:-20}` / `${VAR:-60}` AND NEVER
  // `${VAR:-}`. `z.coerce.number()` turns `""` into `0`, `.positive()` rejects it, and
  // `loadServerConfig` throws — i.e. every boot on that box dies, which is the BL-21 trap
  // `real-provider-boolean-flags-compose.guard.test.ts`'s `DEFERRED_STRING_SECRETS` block
  // exists to keep people out of. Pinned by `config.test.ts`, which asserts the `""` throw
  // rather than leaving it to be discovered on the box.
  ADMIN_AI_TRACE_MAX_PER_HOUR: z.coerce.number().int().positive().default(20),
  ADMIN_AI_TRACE_MAX_PER_DAY: z.coerce.number().int().positive().default(60),

  // Payer email-OTP delivery channel (ADR-0019; the email analogue of SMS_PROVIDER).
  // REAL-ONLY and RELEVANT when PAYER_LOGIN_METHOD="email_otp". There is NO "none"/mock
  // option — a real provider's credentials are REQUIRED at boot (assertPayerAuthConfig →
  // emailProviderBlockedReason fails CLOSED without them, never silently degrading). All
  // keys are SERVER-ONLY secrets — never NEXT_PUBLIC_*, never the public config.
  //   "zeptomail" — ZeptoMail HTTPS send API (requires the ZEPTOMAIL_* set below) [default].
  //   "smtp"      — generic SMTP relay (requires the SMTP_* set below).
  //   "auto"      — pick whichever set is fully configured (ZeptoMail preferred); a
  //                 reason is raised only when NEITHER set is satisfiable.
  EMAIL_PROVIDER: z.enum(["zeptomail", "smtp", "auto"]).default("zeptomail"),
  // ZeptoMail (HTTPS send API). The API_URL is a non-secret endpoint; the TOKEN +
  // MAIL_AGENT are secrets supplied only in staging-first. SANDBOX_MODE uses
  // booleanFromString (NOT z.coerce.boolean) so a falsey string stays OFF.
  //
  // #819 — all three are `optionalSecret()`, not a bare `.optional()`, because
  // docker-compose.staging.yml declares each as a `${VAR:-}` pass-through: unset
  // arrives as `""`, not `undefined`, and a bare `z.string().url().optional()` /
  // `z.string().min(1).optional()` REJECTS `""` — the whole config parse throws
  // before assertPayerAuthConfig (or any other boot guard) ever runs, so a box
  // with these merely unconfigured refuses to boot entirely rather than degrading
  // to "email sending unavailable". Same reasoning as SUPABASE_URL below.
  ZEPTOMAIL_API_URL: optionalSecret(z.string().url()),
  ZEPTOMAIL_API_TOKEN: optionalSecret(z.string().min(1)),
  ZEPTOMAIL_MAIL_AGENT: optionalSecret(z.string().min(1)),
  ZEPTOMAIL_SANDBOX_MODE: booleanFromString,
  // Generic SMTP relay (alternative to ZeptoMail). HOST/USER/PASS are secrets; PORT
  // reuses the shared portSchema. FROM is the envelope sender for the SMTP transport.
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: portSchema.optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  SMTP_FROM: z.string().min(1).optional(),
  // Shared From identity for the rendered email (both providers). EMAIL_FROM_ADDRESS is
  // a required cred for every REAL provider (the guard enforces it); NAME + REPLY_TO are
  // presentation-only.
  EMAIL_FROM_NAME: z.string().min(1).optional(),
  // #819 — same `optionalSecret()` reasoning as the ZEPTOMAIL_* block above: this is
  // ALSO a `${EMAIL_FROM_ADDRESS:-}` compose pass-through, so unset is `""`, and a
  // bare `.email().optional()` would reject it and crash boot instead of degrading.
  EMAIL_FROM_ADDRESS: optionalSecret(z.string().email()),
  EMAIL_REPLY_TO: z.string().email().optional(),

  // Payer org teammate INVITES — real accept-link email (ADR-0027 / B5.4). The invite
  // ACCEPT flow (single-use token verify → member activation) is ALWAYS live; only the
  // outbound real-email DELIVERY of the accept link is gated. MEMBER_INVITES_ENABLE_REAL
  // is the master gate (mirrors AI_ENABLE_REAL_CALLS / PAYMENTS_ENABLE_REAL /
  // MESSAGING_ENABLE_REAL) and DEFAULTS FALSE: the MOCK mailer (no send — the raw token /
  // accept link never leaves the process) is the alpha default. Flipping it true reuses the
  // REAL email provider (EMAIL_PROVIDER + its creds — ZeptoMail/SMTP, the SAME set the payer
  // OTP channel requires) AND requires MEMBER_INVITE_ACCEPT_URL; it is human-gated +
  // staging-first (CLAUDE.md §7). A real-enabled flag missing the email creds / accept URL
  // fails CLOSED at boot via assertMemberInvitesConfig. booleanFromString so a falsey string
  // stays OFF (fail-safe to mock), consistent with the other real-provider gates above.
  MEMBER_INVITES_ENABLE_REAL: booleanFromString,
  // Base URL of the payer-web invite-accept page (e.g. https://app.badabhai.in/team/accept).
  // The single-use raw token is appended as `?token=…` to build the accept link that goes
  // ONLY into the invite email body — never logged/evented (the bearer secret is stored only
  // as a keyed hash). REQUIRED when MEMBER_INVITES_ENABLE_REAL is true (the guard fails closed
  // without it); unused by the mock mailer. Server-only.
  // #3178 — `optionalSecret()` (empty = unset) so docker-compose.staging.yml can pass it through
  // as `${MEMBER_INVITE_ACCEPT_URL:-}` beside MEMBER_INVITES_ENABLE_REAL: an unset production
  // variable arrives as "", which a bare `.optional()` rejects (#858). A non-empty value must
  // still be a URL.
  MEMBER_INVITE_ACCEPT_URL: optionalSecret(z.string().url()),
  // Per-org cap on concurrently NON-removed members (active + invited). A backstop so a
  // single org cannot mint unbounded invites (the spam / email-enumeration surface).
  // Reaching it rejects further invites (409) until a seat frees up. Config-driven, tunable
  // without a migration.
  MEMBER_INVITE_MAX_PER_ORG: z.coerce.number().int().positive().default(25),
  // ADR-0053 (PAY-DB-01): the payer org tenancy switch.
  //   "off"    — DEFAULT. The tenant key is the authenticated login, which is how every payer
  //              read behaved before this ADR.
  //   "shadow" — serves exactly what "off" serves, and also runs the "on" resolution and logs
  //              what it would have decided (ids only). It proves the resolver on real data.
  //   "on"     — the tenant key is the acting org's anchor (`payer_orgs.root_payer_id`).
  // Its ONE reader is apps/api/src/payers/payer-tenant-scope.service.ts, and a static test
  // pins that. A preprocess turns "" into "unset": compose's `${VAR:-off}` already does, but
  // `${VAR-}` or a box-level `export VAR=` would hand a bare enum "" and it would refuse to
  // boot. Any other value still fails the parse. Arming it in production (secret + redeploy)
  // is owner decision O-8.
  PAYER_ORG_TENANCY_MODE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["off", "shadow", "on"]).default("off"),
  ),

  // ADMIN invites — the accept-link onboarding for a new admin (ADR-0025 OQ-2 finally wired).
  // The invite flow has ALWAYS created a `pending` admin row; until now nothing could turn it
  // into an `active` one, so an invited admin could never authenticate. These three knobs
  // carry the accept link that closes that gap.
  //
  // Base URL of the admin-web accept page (e.g. https://admin.badabhai.in/invite/accept). The
  // single-use RAW token is appended as `?token=…`. Deliberately NOT defaulted to a localhost
  // URL: a wrong base silently mints links that point at the wrong origin, and the invite
  // response echoes the link to the inviting super_admin anyway, so an unset base degrades to
  // a clearly-fake `mock://` link rather than a plausible-but-broken one.
  ADMIN_INVITE_ACCEPT_URL: z.string().url().optional(),
  // How long an accept link stays valid. Shorter than the payer org-invite TTL on purpose:
  // this link grants ADMIN access, so a forgotten invite sitting in a mailbox is a standing
  // privilege-escalation surface. Re-inviting the same address refreshes the token.
  ADMIN_INVITE_TTL_HOURS: z.coerce.number().int().positive().default(48),
  // Master gate for REAL delivery of the admin invite email, mirroring MEMBER_INVITES_ENABLE_REAL
  // and defaulting FALSE. With it off the MOCK mailer logs an email-hash prefix and sends
  // nothing — but the accept flow is still fully live, because the invite response returns the
  // link to the inviting super_admin to share out-of-band. booleanFromString so a falsey
  // string stays OFF (fail-safe to mock).
  ADMIN_INVITES_ENABLE_REAL: booleanFromString,

  // AI routing (direct providers — Gemini primary + Claude Haiku fallback; ADR-0008).
  // The AI service (Python) calls providers DIRECTLY over their own SDKs/REST; the
  // Node API does NOT make LLM calls (it forwards to the AI service), so these are
  // declarative/gating only. GEMINI_FLASH_API_KEY is the master gate for real calls
  // and mirrors the AI service's own credential name.
  GEMINI_FLASH_API_KEY: z.string().min(1).optional(),
  // OPTIONAL fallback-provider key — its presence only ADDS Claude Haiku to the AI
  // service's fallback chain; it is NEVER a master gate.
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  // DEPRECATED (TD28): the pre-ADR-0008 name for the real-call key. Still accepted as
  // a back-compat ALIAS for GEMINI_FLASH_API_KEY for one release — prefer the new name.
  LITELLM_API_KEY: z.string().min(1).optional(),
  AI_ENABLE_REAL_CALLS: booleanFromString,
  // RAW TEXT TO THE MODEL (owner decision 2026-09-30, ADR-0047) — the ONE switch that lifts
  // PROMPT-side PII masking. The SAME name is read by the ai-service (`ai_raw_pii_enabled`), where
  // most of the effect lives. Here it governs one api-side masker in front of a model: companion
  // v2 skips its `/pseudonymize` hop, so the classifier, the handlers and the Redis memory get the
  // worker's own words (memory stays TTL-bound by CHAT_COMPANION_V2_MEMORY_TTL_SECONDS, and is
  // never Postgres). Profile extraction's `redactKnownName` does NOT read it (ADR-0047 ruling G2):
  // the extraction model never needs the worker's own name, and one it reads it can echo onto the
  // employer copy, where the name shows as initials until an unlock.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY. `booleanFromString` so a falsey string stays
  // off. Armed only by the production-environment secret of the same name plus a redeploy; unset it
  // and redeploy to revert — no code change in either direction. The revert is exact for every
  // PROMPT from then on, but not for the Redis memory: raw turns stored while it was on stay until
  // they trim out or expire (CompanionMemoryStore says how, and how to purge them).
  //
  // WHAT HOLDS RAW TEXT WHILE IT IS ON: the companion memory above, and `ai_call_traces`
  // prompt/response when AI_CALL_TRACE_TEXT_ENABLED is also on (still encrypted, super-admin only,
  // and — traces being kept indefinitely by owner ruling — past any revert, until erasure).
  // WHAT IT NEVER TOUCHES: the output and storage walls (the certifiers, gate 6, and the
  // hard-identifier floor on model output, ADR-0047 ruling G1 — in the ai-service, and here on
  // companion v2's edit rows, whose confirmed values print on both résumé PDFs), the extraction
  // known-name redaction above, the at-rest masked copies (the occupation growth queue), PII
  // encryption at rest, the payer disclosure masking, and event payloads and log lines, which
  // carry ids, counts and closed enums exactly as before.
  AI_RAW_PII_ENABLED: booleanFromString,

  // Contact Unlock + Reveal payments (ADR-0010 §D5 / Phase-0 F-6). MOCK CREDITS in
  // alpha — there is NO real money movement. PAYMENTS_ENABLE_REAL is the master gate
  // (mirrors AI_ENABLE_REAL_CALLS) and DEFAULTS FALSE; flipping it true requires a
  // real gateway key AND is human-gated + staging-first (CLAUDE.md §7). A real-enabled
  // flag without the key fails CLOSED at boot via assertPaymentsConfig. In production it and
  // the three values below are the `production` environment secrets of the same names
  // (#2749 part 5b); unset, it resolves to false through compose's `${PAYMENTS_ENABLE_REAL:-false}`.
  PAYMENTS_ENABLE_REAL: booleanFromString,
  // THE THREE RAZORPAY VALUES ARE `optionalSecret()` (#2749 part 5b), NOT a bare `.optional()`.
  // docker-compose.staging.yml declares each as a `${NAME:-}` pass-through bridged from the
  // GitHub `production` environment secret of the same name, so an UNSET secret arrives as "".
  // A bare `.optional()` rejects "" and would stop the api booting on every deploy; here "" reads
  // as unset, exactly like an absent variable. A non-empty value is still held to `.min(1)`.
  // BLANK STILL NEVER ARMS ANYTHING (TD67): with PAYMENTS_ENABLE_REAL true, an empty or
  // whitespace-only value is "not set" to `assertPaymentsConfig`, which refuses to boot, and the
  // deploy preflight (scripts/deploy/staging-deploy.sh) refuses that combination before a
  // container moves. With PAYMENTS_ENABLE_REAL false the three are inert: nothing reads them
  // except through `getRazorpayCredentials`, which answers null.
  //
  // Razorpay KEY ID (`rzp_test_*` / `rzp_live_*`). PUBLIC BY DESIGN — it is handed to the
  // browser checkout in the order response; it is an identifier, not a credential. NEVER
  // committed; supplied only by the `production` environment secret, behind PAYMENTS_ENABLE_REAL.
  PAYMENTS_PROVIDER_KEY: optionalSecret(z.string().min(1)),
  // Razorpay KEY SECRET — the server-side half of the API credential. It signs the
  // server-to-server order call AND is the HMAC key for the browser-returned
  // `razorpay_signature` (checkout verify). It MUST NEVER leave the server: not in a
  // response body, not in a log line, not in an event payload, never a NEXT_PUBLIC_* var.
  PAYMENTS_PROVIDER_SECRET: optionalSecret(z.string().min(1)),
  // Razorpay WEBHOOK secret — a SEPARATE secret from the key secret (configured per-webhook
  // in the Razorpay dashboard) and the HMAC key for `x-razorpay-signature` over the RAW
  // webhook bytes. Deliberately distinct so rotating the webhook secret never invalidates
  // the API credential (and vice versa). Same never-leaves-the-server rule.
  RAZORPAY_WEBHOOK_SECRET: optionalSecret(z.string().min(1)),
  // #2749 item 11 (ADR-0065) — the paid products the brief drops: posting plans, boosts (the
  // retired `all_candidates` tier included), hiring capacity, quota top-ups, and with them every
  // offer and coupon. True takes them all off sale: they leave GET /payer/pricing/catalog and every
  // purchase route for them answers 404. Plans, boosts and capacity already bought stay readable
  // and run to their end date. Credit packs are unaffected. Default false (still on sale): ready to
  // retire, the owner switches it. It must be true no later than PAYMENTS_ENABLE_REAL (hardening 7):
  // these products have no real-payments path, so they would stay free once packs cost money.
  RETIRED_PRODUCTS_OFF_SALE: booleanFromString,
  // Play launch PL-K24 (P-01) — the free credit packs (`POST /payer/credits`, real payments off)
  // closed for every company: the route answers its neutral 404 and `GET /payer/credits` says
  // `checkout: "none"` where it said `"free"`, so the website shows no Buy button. Credits then come
  // from a real purchase or an admin grant. Default false here (the packs open, as in dev and the
  // tests); the PRODUCTION compose defaults it to TRUE (`${FREE_CREDIT_PACKS_OFF:-true}`), so a
  // company the team invites can never take credits through Buy without paying. The ops grant
  // (`POST /payers/:id/credits`) is not affected.
  FREE_CREDIT_PACKS_OFF: booleanFromString,
  // DV-04 — the sign-up credits (ADR-0036 §8, `match_config.free_unlock_credits`) closed for a
  // company that signs ITSELF up (`POST /payer/signup`): the account is created exactly as before,
  // with no credit grant. Credits then come from a real purchase, the welcome credits (an
  // admin-verified company with an approved posting) or an admin grant. A login an admin creates
  // (`AdminPayerLoginsService`) is not affected. Default false here (dev and the tests grant, as
  // before); the PRODUCTION compose defaults it to TRUE (`${SIGNUP_FREE_CREDITS_OFF:-true}`).
  SIGNUP_FREE_CREDITS_OFF: booleanFromString,
  // #3223 — whether BadaBhai, the seller, charges GST (owner ruling 2026-12-14). `registered`
  // (the default, and what an empty value means) = 18% GST on every price and a GST tax invoice
  // for every payment, exactly as before; `unregistered` = the list price with nothing added
  // (Starter ₹999) and a payment receipt (`RC/<FY>/0001`) instead of an invoice. One setting for
  // the whole platform: a seller either charges GST or does not. Read only through
  // `apps/api/src/pricing/seller-gst.ts`. A production Variable (`gh variable set SELLER_GST_MODE
  // --env production --body unregistered`); the deploy preflight refuses any other value.
  SELLER_GST_MODE: sellerGstMode,

  // Worker push notifications (ADR-0034 — FCM). SECURITY ALERTS ONLY in this phase
  // (new-device login + logged-out-everywhere); resume/profile/voice pushes are
  // deferred. PUSH_ENABLE_REAL is the master gate and DEFAULTS FALSE: with it off the
  // MOCK provider is bound and nothing leaves the process. Flipping it true requires
  // the service-account credential AND is human-gated + staging-first (CLAUDE.md §7);
  // a real-enabled flag without the credential fails CLOSED at boot via
  // assertPushConfig. booleanFromString so a falsey string stays OFF.
  //
  // DELIBERATELY SEPARATE from MESSAGING_ENABLE_REAL / WHATSAPP_* above: that is the
  // ADR-0020 WhatsApp invite funnel — a different provider, a different spend profile,
  // and a different kill-switch. One switch must never govern both channels.
  PUSH_ENABLE_REAL: booleanFromString,
  // Firebase service-account key, BASE64-ENCODED. Base64 is not decoration: the raw
  // key is multi-line JSON containing a PEM private key, and the CI deploy bridges
  // secrets to the box as shell env vars (ci.yml `envs:`), which mangles embedded
  // newlines/quotes. Encoding it keeps the secret a single opaque token end-to-end.
  // NEVER committed; supplied only in staging-first. The decoded credential and every
  // provider response body stay OUT of logs (a response body echoes the push token).
  FCM_SERVICE_ACCOUNT_B64: z.string().min(1).optional(),
  FCM_PROJECT_ID: z.string().min(1).optional(),
  // Global daily ceiling on REAL pushes AND the kill-switch.
  //   min(0) is DELIBERATE: 0 = PAUSED = halt every push (including security), env-only,
  //   NO redeploy — the OTP_GLOBAL_MAX_SENDS_PER_DAY lever, same semantics.
  // NOTE: `security`-type pushes are EXEMPT from the numeric ceiling (see PushService).
  // The OTP caps bound real MONEY (paid SMS); FCM is free, and under the ruled scope
  // every push is a security alert — so a numeric cap would silently drop the one
  // message class that must always arrive. A breach is emitted, never silently dropped.
  PUSH_GLOBAL_MAX_SENDS_PER_DAY: z.coerce.number().int().min(0).default(5000),
  // Per-IP hourly cap on PATCH /auth/devices/me/push-token. The client re-sends on every
  // FCM token rotation and on app start, so an unthrottled route is a cheap
  // write-amplification surface. Generous — a legit device sends this rarely.
  // Fail-closed (a Redis outage rejects) like every other IP cap.
  PUSH_TOKEN_UPDATES_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(30),

  // WhatsApp invite funnel + re-engagement (ADR-0020). MOCK provider in alpha — no
  // real message is sent and the worker's phone never leaves to Meta. MESSAGING_ENABLE_REAL
  // is the master gate (mirrors AI_ENABLE_REAL_CALLS / PAYMENTS_ENABLE_REAL) and DEFAULTS
  // FALSE; flipping it true requires the WhatsApp keys AND is human-gated + staging-first
  // (CLAUDE.md §7). A real-enabled flag without the keys fails CLOSED at boot via
  // assertMessagingConfig. booleanFromString so a falsey string stays OFF.
  MESSAGING_ENABLE_REAL: booleanFromString,
  // OPAQUE Meta WhatsApp Cloud API credentials. NEVER committed; supplied only in
  // staging-first behind MESSAGING_ENABLE_REAL. Unused in alpha (mock provider).
  WHATSAPP_API_KEY: z.string().min(1).optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),

  // Contact Unlock worker-protection caps (ADR-0010 §D4 — CONFIG-DRIVEN, not
  // hard-coded; tunable without a migration). The chokepoint reads these. Numbers are
  // the ADR's recommended alpha starting caps (OQ-F: a trust-and-safety call to tune).
  UNLOCK_MAX_REVEALS_PER_WORKER_PER_DAY: z.coerce.number().int().positive().default(5),
  UNLOCK_MAX_PAYERS_PER_WORKER_PER_WEEK: z.coerce.number().int().positive().default(10),
  UNLOCK_MAX_ATTEMPTS_PER_UNLOCK: z.coerce.number().int().positive().default(3),
  // R21 / LC-7: latency-normalisation target for neutral deny responses. Every
  // neutral-path return from requestUnlock / reveal pads to this many ms, so the
  // response timing does not leak the deny reason. Default 1000ms absorbs most
  // fast-DB-lookup variation without noticeably degrading UX. Set 0 to disable
  // padding entirely (acceptable while the caller is the trusted shared-secret alpha
  // holder; required before any per-payer surface ships — LC-7).
  UNLOCK_LATENCY_TARGET_MS: z.coerce.number().int().min(0).default(1000),

  // Per-payer hiring capacity (ADR-0016 D4 — CONFIG-DRIVEN, fail-closed). The default
  // concurrent-active-vacancy allowance for a payer with NO payer_capacity row. The
  // chokepoint reads this; NO number is hard-coded in the service logic. min(0) is
  // intentional (0 = a brand-new payer can hold ZERO active plans until they buy
  // capacity); the small default keeps alpha conservative without a migration to tune.
  CAPACITY_DEFAULT_MAX_ACTIVE_VACANCIES: z.coerce.number().int().min(0).default(1),
  // Master switch for capacity ENFORCEMENT (ADR-0016, posture B). Default OFF =
  // inert/shadow: the chokepoint still counts and computes the decision but never
  // pauses a plan — it records a PII-free "would-pause" log line + a wouldPause flag.
  // The cap is ADVISORY until PayerAuthGuard/LC-1 lands; flip true to enforce.
  // Uses booleanFromString (NOT z.coerce.boolean, whose "false"/"0" coerce to true)
  // so a falsey string stays OFF — fail-safe to inert, consistent with the other
  // boolean flags above (AI_ENABLE_REAL_CALLS / PAYMENTS_ENABLE_REAL).
  CAPACITY_ENFORCEMENT_ENABLED: booleanFromString,

  // One-shot composite opener (owner-approved 2026-07-22). OFF = today's behaviour,
  // byte-identical: `POST /chat/session` makes no outbound call, its response body
  // keeps exactly {session_id, status, started_at}, and the client renders its own
  // `kChatOpeningText`. ON, the session response carries `opening_text` — an
  // invitation to answer every topic in one message. Measured: a fluent worker then
  // answers 11 of 12 topics up front and wraps on turn 2 instead of 13.
  //
  // The flag lives HERE, not in the ai-service, because this is the seam that decides
  // what the worker sees. The ai-service `/profiling/opening` route is unconditional
  // and pure, so it has no dead branch; and only a flag on this side can make OFF
  // mean "no network hop on the chat-mount path" at all.
  //
  // booleanFromString (NOT z.coerce.boolean, whose "false"/"0" coerce to TRUE) so a
  // falsey string stays OFF — fail-safe to today's behaviour.
  CHAT_ONE_SHOT_OPENER_ENABLED: booleanFromString,

  // ── The Redis transcript buffer (generalized LLM-driven profiling) ──────────────
  // The interview no longer writes to Postgres per turn. Every message buffers under
  // `chat:transcript:<sessionId>` and the whole conversation flushes ONCE, in one
  // transaction, when the interview completes.
  //
  // TTL, and the blast radius it defines. Redis is the ONLY home of an in-flight
  // interview, so this is precisely how long a worker may leave a half-finished chat
  // and still come back to it. 24h is deliberately generous for the target user: a
  // shop-floor worker starts the chat in a break, the phone dies, they resume that
  // evening. It resets on EVERY turn, so it bounds idleness, never total length. A
  // lapsed buffer loses that interview's messages — accepted, and the reason the key
  // is re-set rather than left to age from creation.
  CHAT_TRANSCRIPT_TTL_SECONDS: z.coerce.number().int().positive().default(86_400),
  // ── The abandonment sweep ──────────────────────────────────────────────────────
  // How long a session may sit idle before the sweep closes it as `abandoned` and
  // PRESERVES whatever the buffer still holds.
  //
  // THE ONLY NUMBER THAT MATTERS HERE IS ITS DISTANCE BELOW THE TTL ABOVE. The sweep's
  // whole value is catching a dead interview while its Redis buffer is STILL ALIVE — that
  // is the difference between saving the verbatim transcript and saving only the periodic
  // `conversation_state` checkpoint. At 6h against a 24h TTL there are ~18h of cover, so a
  // session has to survive the sweep failing for three quarters of a day before anything
  // is lost. Raising this toward the TTL silently converts recoveries into losses.
  //
  // The floor is the worker, not the machine: 6h is long enough that a shop-floor break, a
  // shift, or a dead battery does not close an interview somebody meant to resume.
  CHAT_ABANDON_AFTER_SECONDS: z.coerce.number().int().positive().default(21_600),
  // Sweep cadence (cadence precedent: ACCOUNT_DELETION_SWEEP_INTERVAL_HOURS). Fractional
  // hours allowed so a test/staging run can tick fast.
  CHAT_ABANDON_SWEEP_INTERVAL_HOURS: z.coerce.number().positive().default(1),
  // The hard turn cap — the API side of it, and the AUTHORITATIVE one. The ai-service
  // has the same number in PROFILING_MAX_TURNS, but it holds no per-session state,
  // so it can only enforce what it is told: this is the count that actually fires,
  // sent as `force_complete` on the final turn. A model must never be able to extend
  // its own interview, which is why the budget lives on the side that owns the buffer.
  CHAT_MAX_TURNS: z.coerce.number().int().positive().max(200).default(30),
  // How many prior turns (worker+assistant pairs) travel to the model each turn.
  // Re-sending the transcript is O(n²) input cost; the window makes it O(n·window).
  // Kept BELOW CHAT_MAX_TURNS on purpose — the model gets recent context, never the
  // whole interview — and mirrored by PROFILING_HISTORY_MAX_TURNS, which clamps
  // again on the far side (defence in depth: neither side trusts the other's bound).
  CHAT_HISTORY_WINDOW_TURNS: z.coerce.number().int().nonnegative().max(200).default(20),

  // ── The deterministic profiling engine (OIE Phase 5) ───────────────────────────
  // Which locale's question packs the orchestrator resolves. Matches `question_pack.locale`'s
  // own default, and the partial unique index `question_pack_active_uq` is on (family, locale)
  // — so exactly one pack per family can be active per locale, and this picks which one an
  // interview runs. Config rather than a constant because adding a second locale must be a
  // deploy, not a code change.
  PROFILING_PACK_LOCALE: z.string().min(2).max(8).default("hi-IN"),

  // ── The LLM-led interview (Phase A) ────────────────────────────────────────────
  // The packs ask what was authored, and authoring cannot cover every trade: a worker who
  // said "cook hu" was offered [Pizza maker | यात्रा सेवा | khana | खाद्य प्रसंस्करण] and
  // fell through to the generic pack. With this ON, the model conducts domain -> role ->
  // skills -> experience and the engine keeps everything identical for every worker.
  //
  // booleanFromString (NOT z.coerce.boolean, whose "false"/"0" coerce to TRUE) so a falsey
  // string stays OFF — fail-safe to today's exact behaviour, like AI_ENABLE_REAL_CALLS.
  // DEFAULT OFF: turning it on puts a model in front of a worker and multiplies per-profile
  // cost, which is a decision to make per environment and measure, never to inherit.
  //
  // OFF DOES NOT DISABLE THE FALLBACK. The engine is the fallback and it is always live;
  // this only decides whether the model is asked first.
  CHAT_LLM_INTERVIEW_ENABLED: booleanFromString,
  // ADR-0045 — THE GENERAL ROAD, for workers whose role is OUTSIDE the 21 predefined roles.
  // On, such a worker's chat runs role → skills (the model asks only for skills, then a fixed
  // "Kya aur koi skill jodni hai?" gate) and closes with a card to the offline general form
  // (terms, work history, education, certificates, a brief in their own words). The 21 roles are
  // untouched either way. Needs CHAT_LLM_INTERVIEW_ENABLED too: the skills stage is model-led.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY. STAMPED PER SESSION when the chat starts,
  // so a flip reaches new sessions only and can never switch engines mid-interview.
  // PRODUCTION ON ONLY AFTER the app release that draws the card and the form has shipped (an
  // older app would dead-end at the handover) and the owner has signed ADR-0045.
  CHAT_GENERAL_ROAD_ENABLED: booleanFromString,
  // ADR-0057 (#2311) — THE PROFILING TURN, UNDERSTOOD. On, every typed profiling-chat message is
  // read by `profiling_turn_understand` against the session's whole schema: a value the worker
  // volunteers fills the empty field it belongs to, a filled question is never asked again, a
  // side message gets a short model line instead of a fixed deflection, and a Profile-page fact
  // gets a pointer. The model only proposes; code applies (CLAUDE.md §3). Any model failure runs
  // that turn exactly as today.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY. Read per turn. PRODUCTION ON ONLY AFTER the
  // eval PASS is recorded (ADR-0057 §6) and the box arms `profiling_turn_understand` (#2319).
  CHAT_TURN_UNDERSTANDING_ENABLED: booleanFromString,
  // Token-audit fix Q2 — OFF-TOPIC CHAT KEPT OUT OF THE EXTRACTION. On, a typed message the turn
  // understanding read as CHAT ONLY (intent `chat` above the confidence floor, with no fill, no
  // edit, no Profile-page mention and no "none" answer) whose turn wrote nothing is flagged
  // `chat_only` in the transcript, and the end-of-interview extraction leaves it out. "Gurgaon mein
  // koi company hai jo 38 de de?" then stops becoming a preferred city and a salary. A message
  // where the layer heard a Profile-page fact is still read (owner ruling #1505-2). The interview
  // model, the thread redraw and every other reader keep the line.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY: nothing is flagged and nothing is skipped.
  // Read at the turn (flagging) AND at the extraction (skipping), so turning it off restores the
  // full transcript for every later extraction. Needs CHAT_TURN_UNDERSTANDING_ENABLED to do anything.
  PROFILE_EXTRACT_SKIP_CHAT_TURNS_ENABLED: booleanFromString,
  // Token-audit fix Q2 — NO CITY FROM A CHAT-ONLY MESSAGE. On, the cross-question fill does not
  // write the worker's current city from a message the turn understanding read as chat only
  // ("bhai Pune mein kitna milta hai?"), so a city he asks about never becomes the city he lives
  // in. Over a pack question such a message already records nothing; this covers the AI-led
  // stretch, where the turn goes on. A message that STATES his city is a statement, never chat
  // only, and still fills it.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S BEHAVIOUR EXACTLY. Read per turn. Needs
  // CHAT_TURN_UNDERSTANDING_ENABLED to do anything.
  CHAT_SIDE_MESSAGE_CITY_GUARD_ENABLED: booleanFromString,
  // ADR-0048 (#1858) — THE IDENTITY INTAKE. On, a NEW chat session for a worker whose record is
  // missing a name, a state or a city opens by asking for exactly what is missing — first name,
  // surname, state, city — as deterministic chat turns written through `WorkersService`, before
  // the résumé "is this you?" turn and before the interview. A worker with no gap is never asked.
  //
  // DEFAULT OFF, AND OFF IS TODAY'S `startSession` / `postMessage` BYTE FOR BYTE. The app's `/name`
  // screen is what collects these today, so this must be ON by the release that unroutes it: on
  // with `/name` still routed asks only what `/name` left blank; off with `/name` gone captures
  // nobody's name at all. booleanFromString so a falsey string stays OFF.
  CHAT_IDENTITY_INTAKE_ENABLED: booleanFromString,
  // ADR-0051 (#2027) — THE PROFILING-STAGE FREE CHAT'S KILL SWITCH. The free chat is LIVE ON
  // MERGE (owner ruling 2026-10-06): a profiling session opens on a greeting ("Shuru karein?"),
  // résumé mode is today's interview (locked until the résumé is done) and free mode classifies
  // and answers every message per category. There is no default-off gate; this is the one lever.
  //
  // DEFAULT OFF = THE FEATURE IS ON. True (the GitHub `production` environment secret plus a
  // redeploy) sends every session straight to today's interview with no greeting and no
  // classifier call — the byte-for-byte pre-ADR-0051 chat. booleanFromString so a falsey string
  // keeps the feature on and anything outside the grammar fails the boot, never a silent flip.
  CHAT_FREE_CHAT_DISABLED: booleanFromString,

  // ── Agency payout ledger (ADR-0022 module 3+7, Amendment 2, owner-ratified 2026-07-23) ──
  // Master switch for the agency SUPPLY payout surface. Default OFF = inert: the payout
  // request/earnings routes return a neutral 404 and NO accrual is ever claimed into a
  // request. MOCK throughout (no real disbursement; PAYMENTS_ENABLE_REAL stays the separate
  // §7 gate for real outbound money). booleanFromString (NOT z.coerce.boolean) so a falsey
  // string stays OFF — fail-safe to inert, exactly like CAPACITY_ENFORCEMENT_ENABLED /
  // AI_ENABLE_REAL_CALLS. Flipping this ON is a launch decision that ALSO presupposes the
  // legal/DPDP sign-off on live KYC collection (ADR-0022 Appendix D#2).
  AGENCY_PAYOUTS_ENABLED: booleanFromString,
  // The owner-ratified commission economics (ADR-0022 Amendment 2). Kept as config (not
  // hard-coded) so the numbers live in ONE place and are stamped onto each accrual row.
  // ₹40 = the unlock revenue anchor; 2500 bps = 25%; 90-day first-touch attribution window;
  // ₹500 = the minimum requestable payout threshold.
  AGENCY_PAYOUT_UNLOCK_BASIS_INR: z.coerce.number().int().positive().default(40),
  AGENCY_PAYOUT_RATE_BPS: z.coerce.number().int().positive().max(10000).default(2500),
  AGENCY_PAYOUT_WINDOW_DAYS: z.coerce.number().int().positive().default(90),
  AGENCY_PAYOUT_MIN_THRESHOLD_INR: z.coerce.number().int().positive().default(500),

  // PACE supply-widening (ADR-0021 — CONFIG-DRIVEN, deterministic, no LLM). The widen
  // DECISION is a pure function of these rules; nothing is hard-coded in the service.
  // Master switch — default OFF (inert/additive): PACE only runs when explicitly
  // enabled. booleanFromString so a falsey string stays OFF (fail-safe to inert),
  // consistent with the other boolean gates above.
  PACE_ENABLED: booleanFromString,
  // A job with FEWER than this many above-floor (on-trade) good-fit candidates is
  // "thin supply" → PACE widens. The count uses the SAME floor the boost-integrity
  // guard locks; never hides/drops anyone.
  PACE_THIN_SUPPLY_MIN: z.coerce.number().int().positive().default(3),
  // Each AREA-widen wave raises the travel band by this many km, up to the ceiling.
  PACE_AREA_STEP_KM: z.coerce.number().positive().default(15),
  PACE_MAX_AREA_KM: z.coerce.number().positive().default(75),
  // Wave cadence within the 6–24h window: hours between successive widen waves, and
  // the elapsed-hours threshold after which thin supply raises an OPS ALERT.
  PACE_WAVE_INTERVAL_HOURS: z.coerce.number().positive().default(6),
  PACE_OPS_ALERT_AFTER_HOURS: z.coerce.number().positive().default(24),
  // ADJACENT-TRADE leg gate — default OFF and BLOCKED until a RATIFIED adjacency map
  // exists (ADR-0021; no ratified ADJACENT_ROLES map today). MUST stay false until a
  // ratified map is wired — flipping it true without one is a no-op (the map is empty).
  PACE_ADJACENCY_ENABLED: booleanFromString,

  // ── Matching V1 cutover gate (ADR-0036) ────────────────────────────────────
  // THE ONLY env var Matching V1 adds, and deliberately so. This is a DEPLOY
  // SWITCH, not a dial: it selects which SOURCE the worker feed / apply / payer
  // candidate list read from (legacy `jobs` + weighted engine vs `job_reach` +
  // `job_postings` + the lexicographic rank key). Everything TUNABLE — engine
  // version, month bucket, max skills per posting, the tier floor, the free-tier
  // grant, the boost supply floor — lives in the ops-editable `match_config`
  // table, read through MatchConfigService and validated by `parseMatchConfig`.
  // Adding a second matching env var here would put two sources of truth in play,
  // which is exactly what ADR-0036 §8 ("configuration, never code") forbids.
  //
  // Default OFF: on a database that has not run the 0052–0058 train + the D1–D6
  // data steps, `job_reach` is empty and a flipped-on feed would be empty. OFF is
  // therefore the only safe default, and it keeps every legacy path byte-identical.
  // booleanFromString (NOT z.coerce.boolean, whose "false"/"0" coerce to TRUE) so a
  // falsey string stays OFF — the same fail-safe posture as AI_ENABLE_REAL_CALLS /
  // CAPACITY_ENFORCEMENT_ENABLED / AGENCY_PAYOUTS_ENABLED.
  MATCH_V1_ENABLED: booleanFromString,
  // ── #1823 / ADR-0049 — company postings on the LEGACY feed (the interim union) ──
  // A LEGACY-PATH SUPPLY BRIDGE, NOT A MATCHING V1 KNOB. On while MATCH_V1_ENABLED is off,
  // `GET /feed` serves open, published `job_postings` beside the agency/seed `jobs` it serves
  // today (merged newest-first), and apply/skip accept an open posting id. IGNORED WHEN V1 IS
  // ON: `isFeedPostingsUnionEnabled` reads both flags, so under V1 this is structurally inert.
  //
  // WHY THIS IS NOT THE SECOND V1 SOURCE OF TRUTH the block above forbids (ADR-0049 S1). It
  // tunes nothing V1 reads and selects nothing V1 serves: V1's source stays MATCH_V1_ENABLED
  // alone, and every V1 number stays in `match_config`. This switch only widens what the
  // legacy path reads while V1 is off. It is DELETED by the ADR-0036 retirement change, with
  // the legacy path it bridges.
  //
  // Default OFF, and OFF is today's feed and apply/skip byte for byte. booleanFromString so a
  // falsey string stays OFF; scripts/deploy/staging-deploy.sh refuses any other value before a
  // container moves, because a value this parser throws on would stop the api booting.
  //
  // NOTHING IN CODE STOPS AN EARLY ARM — one secret plus a redeploy turns it on. Production
  // stays OFF until the ADR-0049 pre-arm checklist is done, which includes: the posting
  // free-text screen at parity with agency `jobs` (ADR-0024 — `role_title`, `description`,
  // `city` reach the most-viewed worker surface), and the payer-applicant and unlock legs of
  // tests/e2e/feed-postings-union.e2e.test.ts passing.
  FEED_POSTINGS_UNION_ENABLED: booleanFromString,
  // ── ADR-0050 — the agency-job V1 twin sync (#1957). THE KILL SWITCH. ──────────────────
  // A DEPLOY SWITCH, not match tuning (it sits beside MATCH_V1_ENABLED for that reason). Armed,
  // the sync derives one system-owned `job_postings` twin per agency `jobs` row (event poll +
  // periodic sweep). Disarmed, the sync does ONE thing only: it drives every non-closed twin to
  // `paused` in a bounded UPDATE and copies no field, so disarming removes agency inventory from
  // the V1 deck and a buggy sync stops writing content. Default OFF; booleanFromString so a
  // falsey string stays OFF, and scripts/deploy/staging-deploy.sh refuses any other value
  // before a container moves. Read ONLY through `isAgencyTwinSyncEnabled`.
  AGENCY_TWIN_SYNC_ENABLED: booleanFromString,

  // Model routing. Bare provider model ids (no provider prefix); the AI service
  // selects cheap vs capable per task. Cost guardrails are in INR per worker profile.
  DEFAULT_CHEAP_MODEL: z.string().min(1).default("gemini-2.5-flash-lite"),
  DEFAULT_CAPABLE_MODEL: z.string().min(1).default("gemini-2.5-flash"),
  AI_COST_ALERT_PROFILE_INR: z.coerce.number().nonnegative().default(6),
  AI_TARGET_PROFILE_COST_INR: z.coerce.number().nonnegative().default(4),
  // Hard per-call spend ceiling (INR): a real call whose worst-case cost exceeds
  // this is refused (falls back to mock).
  AI_MAX_CALL_COST_INR: z.coerce.number().positive().default(10),
  // [B13] (#2567) — the LOUD fallback/spend-cap alert thresholds. All three are read
  // together by `AiAlertsService`: a task is BREACHING when it has at least
  // AI_FALLBACK_ALERT_MIN_CALLS recorded `ai.cost_recorded` rows inside the trailing
  // AI_FALLBACK_ALERT_WINDOW_HOURS and its fallback share (`real_call=false` rows over
  // total rows) is at or above AI_FALLBACK_ALERT_SHARE. Raising the share without the
  // minimum would page on two mocked calls; raising the minimum without the share
  // would silence a real outage. Empty env values read as ABSENT (the shared
  // positiveInt/fraction helpers), so a `${VAR:-}` compose pass-through keeps the
  // default instead of crash-looping the boot (the 2026-08-25 staging lesson).
  AI_FALLBACK_ALERT_WINDOW_HOURS: positiveIntFromString(24),
  AI_FALLBACK_ALERT_MIN_CALLS: positiveIntFromString(10),
  AI_FALLBACK_ALERT_SHARE: fractionFromString(0.5),
  // [B13] (#2567) — optional email to super admins when a fallback alert raises (and
  // when a spend cap trips). OFF by default: alerting nobody is the fail-safe posture,
  // and the spine events + admin API carry the signal regardless. When ON, recipients
  // come from AI_ALERT_EMAIL_TO (comma-separated, validated at send time — never from
  // `admin_users`, so enabling email never widens a decrypt surface). Requires the
  // REAL email pipeline (ADR-0038); a send failure is logged and never throws.
  AI_ALERT_EMAIL_ENABLED: booleanFromString,
  AI_ALERT_EMAIL_TO: z.string().default(""),

  // Google Cloud / Gemini — Node-side declarations only (legacy). The AI service
  // calls Gemini directly via GEMINI_FLASH_API_KEY above; these are unused by the
  // Node API and kept optional for back-compat. (ADR-0008)
  GOOGLE_CLOUD_PROJECT: z.string().min(1).optional(),
  GOOGLE_CLOUD_LOCATION: z.string().min(1).optional(),
  GEMINI_API_KEY: z.string().min(1).optional(),

  // STT (Sarvam placeholder)
  SARVAM_API_KEY: z.string().min(1).optional(),

  // Observability (Langfuse placeholders)
  LANGFUSE_PUBLIC_KEY: z.string().min(1).optional(),
  LANGFUSE_SECRET_KEY: z.string().min(1).optional(),
  LANGFUSE_BASE_URL: z.string().url().default("https://cloud.langfuse.com"),

  // Service URLs / ports
  API_PORT: portSchema.default(3001),
  // TD25 — number of reverse-proxy hops in front of the API whose X-Forwarded-For is
  // trusted when deriving req.ip (feeds every per-IP rate cap). 0 (default) = disabled:
  // Express keeps the socket peer — the fail-safe posture when the edge topology is
  // unknown. Set to the REAL hop count at deploy; NEVER a blanket `true` (a spoofable
  // XFF header would let an abuser rotate their rate-limit identity at will) — see
  // docs/post-alpha-hardening-plan.md (Wave 1).
  TRUST_PROXY_HOP_COUNT: z.coerce.number().int().nonnegative().default(0),
  AI_SERVICE_URL: z.string().url().default("http://localhost:8000"),
  // TD67: the ONE service-level bearer for ai-service routes. When the ai-service
  // sets AI_INTERNAL_TOKEN, every route except /health requires this exact value in
  // `x-ai-internal-token`; unset (default) keeps today's internal-only open posture.
  // Scoped to the NestJS→ai-service direction — NOT the api's INTERNAL_SERVICE_TOKEN
  // and NOT SKILLS_INTERNAL_TOKEN (which guards the REVERSE direction). Set BOTH
  // sides together (staging service env, never a committed file).
  // #858, same reasoning: bridged to both containers as a `${AI_INTERNAL_TOKEN:-}`
  // pass-through, so `""` must mean "unset" rather than "fail the parse". The `.min(16)`
  // still applies to every non-empty value — a SHORT token is still a boot failure, which
  // is the half that matters: it is the api's side of a gate whose enforcing side refuses
  // to arm on a short secret.
  AI_INTERNAL_TOKEN: optionalSecret(z.string().min(16)),

  // Browser CORS allow-list for the API — comma-separated EXACT origins
  // (e.g. "https://ops.badabhai.in,https://app.badabhai.in"). Mirrors the
  // fail-closed/dev-default philosophy of the assert* guards (see
  // `resolveCorsOrigins`): IGNORED in an explicit development/test env (CORS
  // reflects the request origin so local ops-console/payer-web dev keeps
  // working); OUTSIDE dev only these origins are allowed and an EMPTY list denies
  // all cross-origin — never a "*" wildcard. Set it in staging/prod.
  CORS_ALLOWED_ORIGINS: z.string().default(""),
});

export type ServerConfig = z.infer<typeof serverEnvSchema>;

/**
 * Parse and validate server config. Throws with a readable message on failure
 * (intended to crash the process at boot rather than run mis-configured).
 */
export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const result = serverEnvSchema.safeParse(env);
  if (!result.success) {
    throw new Error(formatEnvError(result.error));
  }
  return result.data;
}

/**
 * Guard for the "real LLM calls" path. The system fails CLOSED: real calls are
 * only permitted when explicitly enabled AND the required credentials exist.
 * Returns the reason it is disabled, or null when real calls are allowed.
 */
export function realAiCallsBlockedReason(config: ServerConfig): string | null {
  if (!config.AI_ENABLE_REAL_CALLS) return "AI_ENABLE_REAL_CALLS is false";
  // GEMINI_FLASH_API_KEY is the master gate (mirrors the AI service). Accept the
  // deprecated LITELLM_API_KEY as a back-compat alias for one release (TD28, ADR-0008).
  if (!config.GEMINI_FLASH_API_KEY && !config.LITELLM_API_KEY) {
    return "GEMINI_FLASH_API_KEY is not set";
  }
  return null;
}

export function areRealAiCallsEnabled(config: ServerConfig): boolean {
  return realAiCallsBlockedReason(config) === null;
}

/**
 * Resolve the NestJS CorsOptions `origin` for the API from config — replaces a
 * bare `app.enableCors()` (which sets `Access-Control-Allow-Origin: *`). Mirrors
 * the fail-closed, dev-default philosophy of the assert* guards:
 *   - dev/test → `true` (reflect the request origin; local ops-console/payer-web
 *                dev keeps working without configuring origins).
 *   - non-dev  → the explicit CORS_ALLOWED_ORIGINS allow-list (exact origins). An
 *                EMPTY list returns `false` (deny ALL cross-origin) — fail closed.
 * Never returns the literal "*" wildcard.
 */
export function resolveCorsOrigins(
  config: ServerConfig,
  rawNodeEnv: string | undefined = process.env.NODE_ENV,
): true | false | string[] {
  if (isDevEnv(rawNodeEnv)) return true;
  const origins = config.CORS_ALLOWED_ORIGINS.split(",")
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  return origins.length > 0 ? origins : false;
}

/** True if either PII secret is still the insecure dev default (for a boot warning). */
export function isUsingDevPiiDefaults(config: ServerConfig): boolean {
  return (
    config.PII_HASH_PEPPER === DEV_PII_HASH_PEPPER ||
    config.PII_ENCRYPTION_KEY === DEV_PII_ENCRYPTION_KEY
  );
}

/**
 * TD22-1 — kid charset for the PII keyring. MUST stay in sync with
 * `PII_KID_PATTERN` in `packages/db/src/crypto.ts` (the token-format source of
 * truth; this package cannot depend on `@badabhai/db`, so the pattern is
 * deliberately duplicated). 1-32 chars of [A-Za-z0-9_-], dot-free — "." is the
 * token delimiter, so a dotted kid would silently corrupt token parsing.
 */
const PII_KID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/** TD22-1 — the parsed PII keyring (shape mirrors `PiiKeyring` in @badabhai/db). */
export interface PiiKeyringConfig {
  /** The kid new v2 tokens are written under. Guaranteed to be a key of `keys`. */
  activeKid: string;
  /** kid → base64-encoded 32-byte AES-256 key. */
  keys: Record<string, string>;
}

/** Parse PII_ENCRYPTION_KEYS as a JSON string→string object map (null on any shape error). */
function parsePiiKeysJson(raw: string): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    for (const value of Object.values(parsed)) {
      if (typeof value !== "string") return null;
    }
    return parsed as Record<string, string>;
  } catch {
    return null;
  }
}

/**
 * TD22-1 LOW-2 — count the TOP-LEVEL members of a raw JSON object string
 * (colons at nesting depth 1, outside strings; escape-aware). JSON.parse
 * silently keeps only the LAST value for a duplicated key, so a raw
 * `{"k1":"<keyA>","k1":"<keyB>"}` would boot clean and then fail only at READ
 * time (GCM auth failure on every row written under the shadowed keyA) —
 * violating the fail-at-boot contract. Comparing this raw count against
 * `Object.keys(parsed).length` exposes the duplicate at boot. Only called after
 * the raw string has parsed successfully as an object, so the scan is over
 * known-valid JSON.
 */
function countTopLevelJsonMembers(raw: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let count = 0;
  for (const ch of raw) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") depth -= 1;
    else if (ch === ":" && depth === 1) count += 1;
  }
  return count;
}

/**
 * TD22-1 — every problem with the PII keyring env pair, or [] when the keyring is
 * either fully valid or entirely unset. Rules (all fail STARTUP, never first
 * decrypt): both-or-neither; an EMPTY STRING is a config ERROR, never treated as
 * unset (TD67 lesson — a half-armed secret gate must be loud); the map must be a
 * JSON object with at least one entry and NO duplicated kid in the raw JSON
 * (JSON.parse last-wins would otherwise defer the failure to read time); every
 * kid must match the charset; every key must be base64 of exactly 32 bytes and
 * not all-zero (the keyring is opt-in, so there is no dev-default excuse in ANY
 * environment); the active kid must be a key of the map. §2 guardrail: no kid
 * value and no key material EVER appears in a problem string — messages name
 * only the env vars and the rule violated.
 */
export function piiKeyringConfigProblems(config: ServerConfig): string[] {
  const rawKeys = config.PII_ENCRYPTION_KEYS;
  const rawKid = config.PII_ENCRYPTION_ACTIVE_KID;
  if (rawKeys === undefined && rawKid === undefined) return [];

  const problems: string[] = [];
  if (rawKeys === "") {
    problems.push(
      "PII_ENCRYPTION_KEYS must not be an empty string (unset it to disable the keyring)",
    );
  }
  if (rawKid === "") {
    problems.push(
      "PII_ENCRYPTION_ACTIVE_KID must not be an empty string (unset it to disable the keyring)",
    );
  }
  if (rawKeys === undefined) {
    problems.push("PII_ENCRYPTION_ACTIVE_KID is set but PII_ENCRYPTION_KEYS is not set");
  }
  if (rawKid === undefined) {
    problems.push("PII_ENCRYPTION_KEYS is set but PII_ENCRYPTION_ACTIVE_KID is not set");
  }
  if (problems.length > 0) return problems;

  const keys = parsePiiKeysJson(rawKeys!);
  if (keys === null) {
    return ["PII_ENCRYPTION_KEYS must be a JSON object mapping key id -> base64 32-byte key"];
  }
  const kids = Object.keys(keys);
  if (kids.length === 0) {
    problems.push("PII_ENCRYPTION_KEYS must contain at least one key");
  }
  // LOW-2: JSON.parse keeps the LAST value for a repeated key — a duplicated kid
  // would boot clean and fail only at READ time on rows written under the
  // shadowed key. Compare the raw top-level member count to the parsed key
  // count so the duplicate fails at BOOT. Never echoes the kid (§2).
  if (countTopLevelJsonMembers(rawKeys!) !== kids.length) {
    problems.push("PII_ENCRYPTION_KEYS contains a duplicate key id");
  }
  if (kids.some((kid) => !PII_KID_PATTERN.test(kid))) {
    problems.push(
      "PII_ENCRYPTION_KEYS contains an invalid key id (must be 1-32 chars of A-Za-z0-9_-)",
    );
  }
  let sawWrongLengthKey = false;
  let sawAllZeroKey = false;
  for (const value of Object.values(keys)) {
    const decoded = Buffer.from(value, "base64");
    if (decoded.length !== 32) sawWrongLengthKey = true;
    else if (decoded.every((b) => b === 0)) sawAllZeroKey = true;
  }
  if (sawWrongLengthKey) {
    problems.push("PII_ENCRYPTION_KEYS contains a key that is not base64 of exactly 32 bytes");
  }
  if (sawAllZeroKey) {
    problems.push("PII_ENCRYPTION_KEYS contains an all-zero key");
  }
  if (!PII_KID_PATTERN.test(rawKid!)) {
    problems.push(
      "PII_ENCRYPTION_ACTIVE_KID is not a valid key id (must be 1-32 chars of A-Za-z0-9_-)",
    );
  } else if (!Object.prototype.hasOwnProperty.call(keys, rawKid!)) {
    problems.push("PII_ENCRYPTION_ACTIVE_KID is not a key id in PII_ENCRYPTION_KEYS");
  }
  return problems;
}

/**
 * TD22-1 — the parsed, validated PII keyring, or null when the operator has not
 * opted in (both env vars unset → exactly today's single-key v1 behavior).
 * THROWS on any half-set/invalid keyring (same problems assertPiiCryptoConfig
 * fails boot on) — defense-in-depth so a consumer constructed with a bad keyring
 * can never silently fall back to the legacy key.
 */
export function getPiiKeyring(config: ServerConfig): PiiKeyringConfig | null {
  if (config.PII_ENCRYPTION_KEYS === undefined && config.PII_ENCRYPTION_ACTIVE_KID === undefined) {
    return null;
  }
  const problems = piiKeyringConfigProblems(config);
  if (problems.length > 0) {
    throw new Error(`Invalid PII keyring config (TD22-1, fail closed): ${problems.join("; ")}`);
  }
  return {
    activeKid: config.PII_ENCRYPTION_ACTIVE_KID!,
    keys: parsePiiKeysJson(config.PII_ENCRYPTION_KEYS!)!,
  };
}

/**
 * Fail-closed guard for PII crypto. The dev defaults (a public pepper + an
 * all-zero AES key) are acceptable ONLY when NODE_ENV is EXPLICITLY "development"
 * or "test". Any other value — including UNSET, "staging", or "production" — must
 * supply real secrets, so a forgotten NODE_ENV in prod fails closed instead of
 * silently encrypting under a known-zero key. Call once at boot (main.ts).
 *
 * TD22-1: also validates the optional PII keyring pair (PII_ENCRYPTION_KEYS +
 * PII_ENCRYPTION_ACTIVE_KID) in EVERY environment — the keyring is opt-in with no
 * dev default, so if either var is set it must be fully valid (a structural
 * misconfiguration, like a half-set MFA config, fails boot even in dev).
 */
export function assertPiiCryptoConfig(
  config: ServerConfig,
  rawNodeEnv: string | undefined = process.env.NODE_ENV,
): void {
  const keyringProblems = piiKeyringConfigProblems(config);
  if (keyringProblems.length > 0) {
    throw new Error(
      `Invalid PII keyring config (TD22-1, fail closed): ${keyringProblems.join("; ")}`,
    );
  }
  if (isDevEnv(rawNodeEnv)) return;
  const insecure: string[] = [];
  if (config.PII_HASH_PEPPER === DEV_PII_HASH_PEPPER) insecure.push("PII_HASH_PEPPER");
  if (config.PII_ENCRYPTION_KEY === DEV_PII_ENCRYPTION_KEY) insecure.push("PII_ENCRYPTION_KEY");
  // Reject an all-zero AES key however it was supplied (not only the named default).
  try {
    const key = Buffer.from(config.PII_ENCRYPTION_KEY, "base64");
    if (key.length === 32 && key.every((b) => b === 0))
      insecure.push("PII_ENCRYPTION_KEY(all-zero)");
  } catch {
    /* length/format already validated by the schema .refine */
  }
  if (insecure.length > 0) {
    throw new Error(
      `Insecure PII secret(s) outside an explicit development/test environment: ${[
        ...new Set(insecure),
      ].join(", ")} must be overridden`,
    );
  }
}

/** True if JWT_SECRET is still the insecure dev default (for a boot warning). */
export function isUsingDevJwtDefault(config: ServerConfig): boolean {
  return config.JWT_SECRET === DEV_JWT_SECRET;
}

/**
 * A secret/identifier is CONFIGURED only when it is present AND non-blank.
 *
 * TD67 lesson, applied to money: an empty (or whitespace-only) env value must NEVER count
 * as "configured". `z.string().min(1)` already rejects `FOO=""` at parse time, so a blank
 * cannot reach here through `loadServerConfig` — this is the second, structural line of
 * defence for any `ServerConfig` built by other means (a test fixture, a partial object,
 * a future loader). A gate that arms vacuously on a blank secret is the bug this closes.
 */
function isConfigured(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Guard for the "real payments" path (ADR-0010 §D5 / Phase-0 F-6) — the direct
 * analogue of `realAiCallsBlockedReason`. The system fails CLOSED: real charges are
 * only permitted when explicitly enabled AND the FULL Razorpay credential set exists.
 * Returns the reason real payments are disabled, or null when they are allowed.
 *
 * ALL THREE are required, and each for a distinct reason — a partial set is a broken
 * money path, not a degraded one:
 *  - `PAYMENTS_PROVIDER_KEY`     the `rzp_*` key id (identifies the account; goes to the browser)
 *  - `PAYMENTS_PROVIDER_SECRET`  signs the order call + verifies the checkout signature
 *  - `RAZORPAY_WEBHOOK_SECRET`   verifies the webhook, which is the SOURCE OF TRUTH for capture
 *
 * Without the webhook secret every webhook would fail verification, so captures would only
 * ever land through the browser fallback — a payer on a dropped connection would pay and
 * never be credited. That is why "flag + key id" is NOT enough to call payments live.
 */
export function realPaymentsBlockedReason(config: ServerConfig): string | null {
  if (!config.PAYMENTS_ENABLE_REAL) return "PAYMENTS_ENABLE_REAL is false";
  for (const name of REQUIRED_PAYMENT_SECRETS) {
    if (!isConfigured(config[name])) return `${name} is not set`;
  }
  return null;
}

/**
 * The env var names real payments require, in the order they are reported. Names ONLY —
 * this list is what the boot error and the kill-switch `detail` echo, so a misconfiguration
 * is loud without ever printing a secret's value.
 */
const REQUIRED_PAYMENT_SECRETS = [
  "PAYMENTS_PROVIDER_KEY",
  "PAYMENTS_PROVIDER_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
] as const;

export function areRealPaymentsEnabled(config: ServerConfig): boolean {
  return realPaymentsBlockedReason(config) === null;
}

/** The resolved Razorpay credential set. Only ever produced when real payments are LIVE. */
export interface RazorpayCredentials {
  /** `rzp_*` key id — public by design (handed to the browser checkout). */
  keyId: string;
  /** API key secret — SERVER-ONLY. Signs orders + verifies the checkout signature. */
  keySecret: string;
  /** Webhook signing secret — SERVER-ONLY. Verifies `x-razorpay-signature`. */
  webhookSecret: string;
}

/**
 * The ONE accessor for the Razorpay credential set — fail-closed by construction.
 *
 * Returns `null` unless real payments are fully enabled, so a caller cannot half-read the
 * credentials (e.g. pick up a key id while the webhook secret is missing) and cannot reach
 * a raw config field by habit. Callers treat `null` as "no real gateway; use the mock path".
 */
export function getRazorpayCredentials(config: ServerConfig): RazorpayCredentials | null {
  if (!areRealPaymentsEnabled(config)) return null;
  return {
    keyId: (config.PAYMENTS_PROVIDER_KEY ?? "").trim(),
    keySecret: (config.PAYMENTS_PROVIDER_SECRET ?? "").trim(),
    webhookSecret: (config.RAZORPAY_WEBHOOK_SECRET ?? "").trim(),
  };
}

/**
 * Guard for the "real WhatsApp send" path (ADR-0020 Decision 1) — the direct
 * analogue of `realPaymentsBlockedReason`. Fails CLOSED: a real message is only
 * permitted when explicitly enabled AND the Meta WhatsApp credentials exist.
 * Returns the reason real sends are disabled, or null when allowed. In alpha this
 * always returns a reason (mock provider — the phone never leaves to a third party).
 */
export function realMessagingBlockedReason(config: ServerConfig): string | null {
  if (!config.MESSAGING_ENABLE_REAL) return "MESSAGING_ENABLE_REAL is false";
  if (!config.WHATSAPP_API_KEY) return "WHATSAPP_API_KEY is not set";
  if (!config.WHATSAPP_PHONE_NUMBER_ID) return "WHATSAPP_PHONE_NUMBER_ID is not set";
  return null;
}

export function areRealMessagesEnabled(config: ServerConfig): boolean {
  return realMessagingBlockedReason(config) === null;
}

/**
 * Guard for the "real org-invite email" path (ADR-0027 / B5.4) — the direct analogue of
 * `realMessagingBlockedReason`. Fails CLOSED: a real accept-link email is sent only when
 * explicitly enabled AND the email provider is fully configured (reuses EMAIL_PROVIDER +
 * its creds — the SAME set the payer OTP channel requires) AND a MEMBER_INVITE_ACCEPT_URL
 * base is set (so the link can be built). Returns the reason real sends are disabled, or
 * null when allowed. In alpha this always returns a reason (mock mailer — the raw token /
 * accept link never leaves the process).
 */
export function realMemberInvitesBlockedReason(config: ServerConfig): string | null {
  if (!config.MEMBER_INVITES_ENABLE_REAL) return "MEMBER_INVITES_ENABLE_REAL is false";
  const emailBlocked = emailProviderBlockedReason(config);
  if (emailBlocked) return emailBlocked;
  if (!config.MEMBER_INVITE_ACCEPT_URL) return "MEMBER_INVITE_ACCEPT_URL is not set";
  return null;
}

export function areRealMemberInvitesEnabled(config: ServerConfig): boolean {
  return realMemberInvitesBlockedReason(config) === null;
}

/** Pool size for a developer machine — a slice of a shared pooler, not the whole budget. */
export const DEV_DB_POOL_MAX = 3;
/** Pool size where the process owns its database connections. */
export const PROD_DB_POOL_MAX = 10;

/**
 * The postgres.js pool size to use: an explicit DB_POOL_MAX when set, else a default chosen by
 * environment.
 *
 * WHY THIS IS NOT ONE CONSTANT. Production owns its database and wants a full pool. A developer
 * points at the SHARED Supabase pooler, whose session-mode cap (15 on the current plan) is
 * global across every process aimed at it — every teammate's API plus the deployed services. A
 * single dev API claiming 10 takes two-thirds of that budget, and the rest of the team then
 * cannot open a connection at all.
 *
 * The failure mode this prevents is a hard error, not slowness: postgres.js opens a new
 * connection when its pool has none free, and a refusal there REJECTS THE QUERY instead of
 * waiting on one of its own idle connections. Holding a pool bigger than the slots actually
 * available therefore converts a busy pooler into failed writes. Transactional writes break
 * first, because `sql.begin` holds a connection for the whole transaction.
 */
export function resolveDbPoolMax(config: ServerConfig): number {
  if (config.DB_POOL_MAX !== undefined) return config.DB_POOL_MAX;
  return config.NODE_ENV === "production" ? PROD_DB_POOL_MAX : DEV_DB_POOL_MAX;
}

/**
 * Guard for the "real admin invite email" path — the direct analogue of
 * {@link realMemberInvitesBlockedReason}, and blocked for the same three reasons: the master
 * gate is off, the shared email provider is not configured, or there is no accept URL to put
 * in the link.
 *
 * Returning the REASON rather than a boolean is what makes a mock-mode surprise diagnosable:
 * "ADMIN_INVITES_ENABLE_REAL is false" and "EMAIL provider is not configured" are different
 * operator problems that a bare `false` would flatten into one mystery.
 *
 * Unlike the payer member-invite gate, a blocked reason here is NOT an onboarding outage: the
 * invite response returns the accept link to the inviting super_admin, so admins can still be
 * onboarded by sharing it out-of-band. This gate decides only whether an email is ALSO sent.
 */
export function realAdminInvitesBlockedReason(config: ServerConfig): string | null {
  if (!config.ADMIN_INVITES_ENABLE_REAL) return "ADMIN_INVITES_ENABLE_REAL is false";
  const emailBlocked = emailProviderBlockedReason(config);
  if (emailBlocked) return emailBlocked;
  if (!config.ADMIN_INVITE_ACCEPT_URL) return "ADMIN_INVITE_ACCEPT_URL is not set";
  return null;
}

export function areRealAdminInvitesEnabled(config: ServerConfig): boolean {
  return realAdminInvitesBlockedReason(config) === null;
}

/**
 * True when the WORKER OTP path uses the REAL (spend-incurring) SMS provider (OTP-5).
 * Worker OTP is REAL-ONLY (Fast2SMS), so this is always true — the global daily send
 * circuit-breaker (OTP_GLOBAL_MAX_SENDS_PER_DAY) therefore always enforces. Retained as
 * the explicit spend-signal seam the OTP service gates on.
 */
export function isRealOtpSmsActive(_config: ServerConfig): boolean {
  return true;
}

/**
 * True when the PAYER email-OTP path uses a REAL (spend-incurring) email provider (OTP-5).
 * The payer email channel is REAL-ONLY (ZeptoMail/SMTP — no "none"/mock), so this is always
 * true and the payer global daily send circuit-breaker (PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY)
 * always enforces. NOTE: relevant only when PAYER_LOGIN_METHOD="email_otp" (the email
 * channel is unused for whatsapp/supabase); the OTP service gates on this spend signal.
 */
export function isRealPayerEmailActive(_config: ServerConfig): boolean {
  return true;
}

/**
 * Guard for the per-payer capacity ENFORCEMENT path (ADR-0016, posture B) — the
 * direct analogue of `areRealPaymentsEnabled`. Default OFF (fail-safe = inert):
 * when false the chokepoint runs in SHADOW — it computes the over-cap decision but
 * never pauses, recording a PII-free would-pause log line instead. Flip true to
 * enforce. The cap is advisory until PayerAuthGuard/LC-1 (CLAUDE.md §8).
 */
export function isCapacityEnforcementEnabled(config: ServerConfig): boolean {
  return config.CAPACITY_ENFORCEMENT_ENABLED;
}

/**
 * Master gate for PACE supply-widening (ADR-0021). Default OFF (additive/inert): PACE
 * waves + ops alerts only run when explicitly enabled. The widen DECISION itself is a
 * pure config-driven rule (no LLM, invariant 4).
 */
export function isPaceEnabled(config: ServerConfig): boolean {
  return config.PACE_ENABLED;
}

/**
 * Gate for the PACE ADJACENT-TRADE widen leg (ADR-0021). Default OFF and BLOCKED on a
 * ratified adjacency map — there is NO ratified ADJACENT_ROLES map today, so the area
 * leg ships first and this stays false. Enabling it without a ratified map is a no-op
 * (the adjacency lookup returns no related roles).
 */
export function isPaceAdjacencyEnabled(config: ServerConfig): boolean {
  return config.PACE_ADJACENCY_ENABLED;
}

/**
 * The Matching V1 cutover gate (ADR-0036 §8). Default OFF: the worker feed, the apply
 * snapshot and the payer candidate list keep their legacy sources until the 0052–0058
 * migration train + the D1–D6 data steps have run against the target database.
 *
 * It is a DEPLOY SWITCH ONLY. Nothing tunable rides it — every number V1 reads comes
 * from the `match_config` row via `MatchConfigService`.
 */
export function isMatchV1Enabled(config: ServerConfig): boolean {
  return config.MATCH_V1_ENABLED;
}

/**
 * The interim union gate (#1823, ADR-0049): company `job_postings` on the LEGACY feed and its
 * apply/skip, beside agency/seed `jobs`. TRUE ONLY WHILE V1 IS OFF — with MATCH_V1_ENABLED on,
 * the feed already reads postings through `job_reach`, so this answers false whatever
 * FEED_POSTINGS_UNION_ENABLED says and can never fork V1's source.
 */
export function isFeedPostingsUnionEnabled(c: ServerConfig): boolean {
  return !c.MATCH_V1_ENABLED && c.FEED_POSTINGS_UNION_ENABLED;
}

/**
 * ADR-0050 §7 — the agency-twin sync's kill switch. The ONLY reader of
 * AGENCY_TWIN_SYNC_ENABLED. Independent of MATCH_V1_ENABLED: while V1 is off an armed sync
 * pre-stages every twin as `draft` (unserved), so arming before the flip changes nothing a
 * worker sees.
 */
export function isAgencyTwinSyncEnabled(c: ServerConfig): boolean {
  return c.AGENCY_TWIN_SYNC_ENABLED;
}

/**
 * Fail-closed boot guard for the payments config (ADR-0010 Phase-0 F-6; mirrors
 * `assertPiiCryptoConfig`). If real payments are ENABLED but the Razorpay credential set
 * is incomplete, a half-configured gateway must NOT run silently as mock — throw at boot
 * so the mis-configuration is loud. (Alpha default: PAYMENTS_ENABLE_REAL=false → no-op.)
 * Real payments are additionally a HUMAN-GATED, staging-first escalation (CLAUDE.md
 * §7) — this guard only enforces the config invariant, not the human approval.
 *
 * NO SECRET IN THE MESSAGE: the error lists the missing VAR NAMES only. A boot error is
 * the single most-copied string in an incident (logs, chat, tickets), so it must never be
 * able to carry a key. BLANK COUNTS AS MISSING (TD67): `FOO=""` fails here as loudly as an
 * unset var — an empty secret can never arm the gate.
 */
export function assertPaymentsConfig(config: ServerConfig): void {
  if (!config.PAYMENTS_ENABLE_REAL) return;
  const missing = REQUIRED_PAYMENT_SECRETS.filter((name) => !isConfigured(config[name]));
  if (missing.length > 0) {
    throw new Error(
      `PAYMENTS_ENABLE_REAL is true but ${missing.join(", ")} ${
        missing.length === 1 ? "is" : "are"
      } not set (empty counts as not set) — refusing to boot a half-configured real payments gateway (ADR-0010 F-6, fail closed)`,
    );
  }
}

/**
 * Fail-closed boot guard for the WhatsApp messaging config (ADR-0020; mirrors
 * `assertPaymentsConfig`). If real messaging is ENABLED but the Meta credentials
 * are not fully set, a half-configured provider must NOT run silently as mock —
 * throw at boot so the mis-configuration is loud. (Alpha default:
 * MESSAGING_ENABLE_REAL=false → no-op.) Real sends are additionally a HUMAN-GATED,
 * staging-first escalation (CLAUDE.md §7); this guard only enforces the config
 * invariant, not the human approval.
 */
/**
 * Reason REAL push sends cannot run, or null when they are allowed (ADR-0034 — the
 * direct analogue of `realMessagingBlockedReason`). Fails CLOSED: a real send needs the
 * flag AND a decodable service-account credential AND a project id.
 */
export function realPushBlockedReason(config: ServerConfig): string | null {
  if (!config.PUSH_ENABLE_REAL) return "PUSH_ENABLE_REAL is false";
  if (!config.FCM_SERVICE_ACCOUNT_B64) return "FCM_SERVICE_ACCOUNT_B64 is not set";
  if (!config.FCM_PROJECT_ID) return "FCM_PROJECT_ID is not set";
  return null;
}

export function areRealPushesEnabled(config: ServerConfig): boolean {
  return realPushBlockedReason(config) === null;
}

/**
 * Decode + validate the base64 Firebase service-account credential (ADR-0034), or null
 * when it is unset. THROWS on a malformed value so a mangled paste fails at BOOT rather
 * than at the first send — the whole reason the key is transported base64-encoded.
 *
 * §2: the returned material is a SECRET. It must never be logged, evented, or echoed in
 * an error — the messages below name only the env var and the rule violated.
 */
export function getFcmServiceAccount(
  config: ServerConfig,
): { clientEmail: string; privateKey: string } | null {
  const raw = config.FCM_SERVICE_ACCOUNT_B64;
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    throw new Error(
      "FCM_SERVICE_ACCOUNT_B64 must be base64 of the service-account JSON (decode/parse failed)",
    );
  }
  if (parsed === null || typeof parsed !== "object") {
    throw new Error("FCM_SERVICE_ACCOUNT_B64 must decode to a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  const clientEmail = obj.client_email;
  const privateKey = obj.private_key;
  if (typeof clientEmail !== "string" || clientEmail.length === 0) {
    throw new Error("FCM_SERVICE_ACCOUNT_B64 is missing client_email");
  }
  if (typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) {
    throw new Error("FCM_SERVICE_ACCOUNT_B64 is missing a usable private_key");
  }
  return { clientEmail, privateKey };
}

/**
 * Fail-closed boot guard for worker push (ADR-0034; mirrors `assertMessagingConfig`).
 * A half-configured real provider must NOT run silently as mock, and a mangled
 * base64 credential must not survive to the first send. Alpha default:
 * PUSH_ENABLE_REAL=false → no-op. Call once at boot (main.ts).
 */
export function assertPushConfig(config: ServerConfig): void {
  // Validate the credential shape whenever it is supplied, even with the gate OFF: a
  // half-armed secret must be loud (the TD67 lesson), not discovered when we flip on.
  const account = getFcmServiceAccount(config);
  if (!config.PUSH_ENABLE_REAL) return;
  const missing: string[] = [];
  if (!account) missing.push("FCM_SERVICE_ACCOUNT_B64");
  if (!config.FCM_PROJECT_ID) missing.push("FCM_PROJECT_ID");
  if (missing.length > 0) {
    throw new Error(
      `PUSH_ENABLE_REAL is true but ${missing.join(" + ")} ${
        missing.length > 1 ? "are" : "is"
      } not set — refusing to boot a half-configured real push provider (ADR-0034, fail closed)`,
    );
  }
}

export function assertMessagingConfig(config: ServerConfig): void {
  if (!config.MESSAGING_ENABLE_REAL) return;
  const missing: string[] = [];
  if (!config.WHATSAPP_API_KEY) missing.push("WHATSAPP_API_KEY");
  if (!config.WHATSAPP_PHONE_NUMBER_ID) missing.push("WHATSAPP_PHONE_NUMBER_ID");
  if (missing.length > 0) {
    throw new Error(
      `MESSAGING_ENABLE_REAL is true but ${missing.join(" + ")} ${
        missing.length > 1 ? "are" : "is"
      } not set — refusing to boot a half-configured real WhatsApp provider (ADR-0020, fail closed)`,
    );
  }
}

/**
 * Fail-closed boot guard for the payer org-invite email config (ADR-0027 / B5.4; mirrors
 * `assertMessagingConfig` / `assertPaymentsConfig`). If real invite email is ENABLED but the
 * email provider is half-configured or MEMBER_INVITE_ACCEPT_URL is unset, the path must NOT
 * run silently as mock (or send a link-less email) — throw at boot so the mis-configuration is
 * loud. (Alpha default: MEMBER_INVITES_ENABLE_REAL=false → no-op.) Real sends are additionally
 * a HUMAN-GATED, staging-first escalation (CLAUDE.md §7); this guard only enforces the config
 * invariant, not the human approval. Call once at boot (main.ts), after assertPayerAuthConfig.
 */
export function assertMemberInvitesConfig(config: ServerConfig): void {
  if (!config.MEMBER_INVITES_ENABLE_REAL) return;
  const reason = realMemberInvitesBlockedReason(config);
  if (reason) {
    throw new Error(
      `MEMBER_INVITES_ENABLE_REAL is true but ${reason} — refusing to boot a half-configured real invite-email path (ADR-0027 B5.4, fail closed)`,
    );
  }
}

/**
 * Fail-closed guard for worker-auth config. Worker OTP is REAL-ONLY (Fast2SMS), so the
 * Fast2SMS credentials are REQUIRED in EVERY environment — there is no console/dev
 * provider to fall back to, so the app fails CLOSED (refuses to boot) without them. The
 * JWT dev-default shortcut is acceptable ONLY in an explicit development/test env; any
 * other value (UNSET, "staging", "production") must override JWT_SECRET, since the dev
 * default would let anyone forge a session. Call once at boot (main.ts).
 */
export function assertAuthConfig(
  config: ServerConfig,
  rawNodeEnv: string | undefined = process.env.NODE_ENV,
): void {
  const problems: string[] = [];

  // Real SMS credentials are required in EVERY environment (real-only worker OTP — no
  // console fallback). A half-configured/absent provider fails at boot, never silently.
  const missing: string[] = [];
  if (!config.FAST2SMS_API_KEY) missing.push("FAST2SMS_API_KEY");
  if (!config.FAST2SMS_SENDER_ID) missing.push("FAST2SMS_SENDER_ID");
  if (!config.FAST2SMS_DLT_TEMPLATE_ID) missing.push("FAST2SMS_DLT_TEMPLATE_ID");
  if (missing.length > 0) {
    problems.push(`SMS_PROVIDER=fast2sms requires: ${missing.join(", ")}`);
  }

  // The dev JWT default is acceptable only in an explicit development/test environment.
  if (!isDevEnv(rawNodeEnv) && config.JWT_SECRET === DEV_JWT_SECRET) {
    problems.push("JWT_SECRET must be overridden (the dev default is public)");
  }

  // ADR-0026 Phase 3 — the PIN pepper is a secret on par with PII_HASH_PEPPER: a leak of
  // worker_credentials + the dev-public pepper would make the 10^4 PIN space brute-forceable.
  // The dev default is acceptable only in an explicit development/test environment.
  if (!isDevEnv(rawNodeEnv) && config.PIN_PEPPER === DEV_PIN_PEPPER) {
    problems.push("PIN_PEPPER must be overridden (the dev default is public)");
  }

  // D-3 — the gated test-login mint seam. Two invariants, both fail-STARTUP:
  //
  //  1. HARD STRUCTURAL PRODUCTION BLOCK: the seam mints a real worker session
  //     without an OTP, so in production it would be a login bypass — the flag must
  //     be IMPOSSIBLE to arm there. We allow it ONLY when the RAW NODE_ENV is
  //     EXPLICITLY development/test/staging: "production", an UNSET env, an empty
  //     string, or any typo ("prod", "Staging") all REFUSE TO BOOT, so a forgotten
  //     or fat-fingered NODE_ENV on a production box can never leave the seam armed
  //     (the same raw-env fail-closed philosophy as isDevEnv — never trust the
  //     parsed default).
  //  2. TD67 lesson: enabled without a real (>=32-char) TEST_LOGIN_TOKEN must FAIL
  //     BOOT, never arm vacuously — a gate whose secret is missing/empty/short is a
  //     structural misconfiguration, not "off". (The schema's min(32) already makes
  //     an empty/short SET token a parse error; this covers enabled-with-unset.)
  if (config.TEST_LOGIN_ENABLED) {
    const testLoginAllowedEnvs = ["development", "test", "staging"];
    if (!testLoginAllowedEnvs.includes(rawNodeEnv ?? "")) {
      problems.push(
        "TEST_LOGIN_ENABLED must be false in production (D-3): it is only permitted when NODE_ENV is explicitly development, test, or staging",
      );
    }
    if (!config.TEST_LOGIN_TOKEN || config.TEST_LOGIN_TOKEN.length < 32) {
      problems.push(
        "TEST_LOGIN_ENABLED is true but TEST_LOGIN_TOKEN is not set to a >=32-char secret — refusing to arm a half-configured test-login gate (TD67, fail closed)",
      );
    }
  }

  // ── THE IMMEDIATE HARD-DELETE SEAM: #1187 -> #1264 -> HERE. NO BOOT REFUSAL REMAINS. ──
  //
  // THIS IS A DELIBERATE OWNER REVERSAL, recorded so nobody mistakes it for erosion. There is no
  // `if` below because there is no longer anything to refuse: `TEST_IMMEDIATE_DELETE_ENABLED`
  // arms the seam in EVERY environment, production included.
  //
  // The history, because the two removed guards were both argued and both deliberate:
  //
  //   #1187  refused to boot when the flag was true and RAW NODE_ENV was not explicitly
  //          development/test/staging. Rationale: the boolean "left one env var between
  //          production and permanent data loss".
  //   #1264  replaced that with "production permitted, but only alongside a NON-EMPTY
  //          TEST_IMMEDIATE_DELETE_WORKER_IDS", making the blast radius enumerable.
  //   NOW    neither. Owner decision, 2026-08-27: the button deletes the account of WHOEVER
  //          taps it — worker or developer, no distinction — and the gate is which APK carries
  //          the button, not which account is asking.
  //
  // WHAT THAT MEANS IN PLAIN TERMS, so the next reader does not have to reconstruct it: with the
  // flag on in production, ANY authenticated worker can irreversibly destroy their own account
  // and everything attached to it, in one request, with NO step-up OTP and NO ADR-0031 grace.
  // The route is ordinary HTTP, so this is reachable with any valid worker token regardless of
  // which build it came from — a client-side button is not an authorization boundary and the
  // server cannot see which APK sent a request. The practical exposure is therefore account
  // TAKEOVER: a stolen or borrowed token becomes permanent erasure, where the step-up OTP on the
  // real DPDP flow would otherwise have stood in the way.
  //
  // That is understood and accepted. It is not a gap to be quietly re-closed by a later reader:
  // if you believe this should be gated again, RAISE IT WITH THE OWNER rather than adding a
  // refusal here — re-arming a guard the owner removed would silently break the shipped product.
  //
  // TEST_IMMEDIATE_DELETE_WORKER_IDS SURVIVES AS AN OPTIONAL NARROWING, not a requirement.
  // Empty (the default, and the shipped posture) means every authenticated worker. Non-empty
  // restricts the seam to those ids. Nothing forces it to be set, in any environment.

  // ADR-0026: the opaque refresh token's lifetime must be >= the session absolute cap, so
  // a refresh record never expires out from under a session still inside its 90d window
  // (which would force OTP early). Fail closed on a misconfiguration in EVERY environment.
  if (config.AUTH_REFRESH_TTL_DAYS < config.AUTH_SESSION_ABSOLUTE_MAX_DAYS) {
    problems.push(
      `AUTH_REFRESH_TTL_DAYS (${config.AUTH_REFRESH_TTL_DAYS}) must be >= AUTH_SESSION_ABSOLUTE_MAX_DAYS (${config.AUTH_SESSION_ABSOLUTE_MAX_DAYS})`,
    );
  }

  // #2113 — an erased-credential tombstone stands in for a refresh token that erasure DELETED; it
  // must never be configurable to outlive that token's own maximum life. (Per key the TTL is
  // already min(natural remaining life, horizon); this makes the horizon itself honest, so the
  // runbook's "at most N days" is a boot-time fact rather than a per-key computation.)
  const refreshTtlSeconds = config.AUTH_REFRESH_TTL_DAYS * 86400;
  if (config.ACCOUNT_DELETION_TOKEN_TOMBSTONE_SECONDS > refreshTtlSeconds) {
    problems.push(
      `ACCOUNT_DELETION_TOKEN_TOMBSTONE_SECONDS (${config.ACCOUNT_DELETION_TOKEN_TOMBSTONE_SECONDS}) must be <= AUTH_REFRESH_TTL_DAYS*86400 (${refreshTtlSeconds})`,
    );
  }

  if (problems.length > 0) {
    throw new Error(`Insecure/incomplete auth config: ${problems.join("; ")}`);
  }
}

/**
 * Reason the SELECTED payer login method cannot run, or null when it is satisfiable
 * (ADR-0019 Decision B — the analogue of `realAiCallsBlockedReason`). The `supabase`
 * adapter is the locked-stack identity provider but is **inert without keys**:
 * selecting it without the Supabase service credentials returns a reason (so boot can
 * fail closed) rather than silently running a half-configured external IdP. The mock
 * channels (`email_otp` / `whatsapp`) are always satisfiable (no real provider/spend).
 */
export function payerLoginMethodBlockedReason(config: ServerConfig): string | null {
  if (config.PAYER_LOGIN_METHOD === "supabase") {
    const missing: string[] = [];
    if (!config.SUPABASE_URL) missing.push("SUPABASE_URL");
    if (!config.SUPABASE_SERVICE_ROLE_KEY) missing.push("SUPABASE_SERVICE_ROLE_KEY");
    if (missing.length > 0) {
      return `PAYER_LOGIN_METHOD=supabase requires: ${missing.join(", ")}`;
    }
  }
  return null;
}

/**
 * Reason the SELECTED email-OTP provider cannot run, or null when it is satisfiable
 * (ADR-0019; mirrors `assertAuthConfig`'s fast2sms branch + `payerLoginMethodBlockedReason`).
 * A REAL provider that is missing its required creds returns a reason so boot can fail
 * CLOSED rather than silently degrading to the mock channel. The mock provider ("none")
 * is always satisfiable (no real send/spend). This helper is provider-only — the CALLER
 * (assertPayerAuthConfig) decides whether it is RELEVANT (it gates only when
 * PAYER_LOGIN_METHOD="email_otp"; the email channel is irrelevant for whatsapp/supabase).
 *   - "zeptomail" requires ZEPTOMAIL_API_TOKEN + ZEPTOMAIL_MAIL_AGENT + EMAIL_FROM_ADDRESS.
 *   - "smtp"      requires SMTP_HOST + SMTP_USER + SMTP_PASS + EMAIL_FROM_ADDRESS.
 *   - "auto"      requires EITHER the full ZeptoMail set OR the full SMTP set (each
 *                 including EMAIL_FROM_ADDRESS); a reason only when NEITHER is satisfiable.
 */
export function emailProviderBlockedReason(config: ServerConfig): string | null {
  const zeptoMissing: string[] = [];
  if (!config.ZEPTOMAIL_API_TOKEN) zeptoMissing.push("ZEPTOMAIL_API_TOKEN");
  if (!config.ZEPTOMAIL_MAIL_AGENT) zeptoMissing.push("ZEPTOMAIL_MAIL_AGENT");
  if (!config.EMAIL_FROM_ADDRESS) zeptoMissing.push("EMAIL_FROM_ADDRESS");

  const smtpMissing: string[] = [];
  if (!config.SMTP_HOST) smtpMissing.push("SMTP_HOST");
  if (!config.SMTP_USER) smtpMissing.push("SMTP_USER");
  if (!config.SMTP_PASS) smtpMissing.push("SMTP_PASS");
  if (!config.EMAIL_FROM_ADDRESS) smtpMissing.push("EMAIL_FROM_ADDRESS");

  switch (config.EMAIL_PROVIDER) {
    case "zeptomail":
      return zeptoMissing.length > 0
        ? `EMAIL_PROVIDER=zeptomail requires: ${zeptoMissing.join(", ")}`
        : null;
    case "smtp":
      return smtpMissing.length > 0
        ? `EMAIL_PROVIDER=smtp requires: ${smtpMissing.join(", ")}`
        : null;
    case "auto":
      if (zeptoMissing.length === 0 || smtpMissing.length === 0) return null;
      return "EMAIL_PROVIDER=auto requires a fully-configured ZeptoMail set (ZEPTOMAIL_API_TOKEN + ZEPTOMAIL_MAIL_AGENT + EMAIL_FROM_ADDRESS) OR SMTP set (SMTP_HOST + SMTP_USER + SMTP_PASS + EMAIL_FROM_ADDRESS) — neither is satisfiable";
  }
}

/**
 * Fail-closed boot guard for the self-serve payer auth surface (ADR-0019 Decision B;
 * mirrors `assertAuthConfig` / `assertPaymentsConfig`). Invariants:
 *   - the chosen login method must be runnable — the `supabase` adapter must NOT boot
 *     half-configured (inert-without-keys → throw, never silently degrade), AND
 *   - when PAYER_LOGIN_METHOD="email_otp", the REAL email provider's credentials are
 *     REQUIRED (real-only — no mock channel); a half-configured provider throws via
 *     emailProviderBlockedReason. The email channel is irrelevant — and therefore NOT
 *     gated — for whatsapp/supabase, AND
 *   - outside an explicit development/test environment JWT_SECRET must be overridden
 *     (the payer session is signed with the SAME JWT_SECRET as the worker session; the
 *     dev default would let anyone forge a payer session — XB-H secure-session).
 * Call once at boot (main.ts), after `assertAuthConfig`.
 */
export function assertPayerAuthConfig(
  config: ServerConfig,
  rawNodeEnv: string | undefined = process.env.NODE_ENV,
): void {
  const problems: string[] = [];

  const blocked = payerLoginMethodBlockedReason(config);
  if (blocked) problems.push(blocked);

  // The email-OTP channel is only relevant when it is the selected login method.
  if (config.PAYER_LOGIN_METHOD === "email_otp") {
    const emailBlocked = emailProviderBlockedReason(config);
    if (emailBlocked) problems.push(emailBlocked);
  }

  if (!isDevEnv(rawNodeEnv) && config.JWT_SECRET === DEV_JWT_SECRET) {
    problems.push("JWT_SECRET must be overridden (the payer session is signed with it)");
  }

  // #2754 — company SMS codes ride the worker's Fast2SMS account with their OWN approved
  // template. Armed without one, every company code would go out on the worker template (wrong
  // text, a DLT rejection) or not at all, so refuse to boot instead.
  //
  // #2754 item 3 lifted the production refusal that used to sit here: an SMS code now signs in
  // only the ONE account that PROVED the phone (`payer_phone_proofs`, unique per phone; a phone
  // change drops the proof), so an unproven, mistyped or planted number is never a credential.
  // Armed before that table is migrated, every SMS sign-in fails closed (no phone is proven).
  if (config.PAYER_SMS_OTP_ENABLED) {
    const missing = [
      ["FAST2SMS_API_KEY", config.FAST2SMS_API_KEY],
      ["FAST2SMS_SENDER_ID", config.FAST2SMS_SENDER_ID],
      ["FAST2SMS_PAYER_DLT_TEMPLATE_ID", config.FAST2SMS_PAYER_DLT_TEMPLATE_ID],
    ]
      .filter(([, value]) => !value)
      .map(([key]) => key);
    if (missing.length > 0) {
      problems.push(
        `PAYER_SMS_OTP_ENABLED is true but ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} ` +
          "not set — company sign-in codes need the Fast2SMS account and their own approved DLT template",
      );
    }
  }

  // PAYER test-login seam. Same two-part discipline as TEST_LOGIN_ENABLED (TD67):
  //  1. It may NEVER be armed outside development/test/staging — a login bypass in production
  //     is a total authentication failure, so this refuses to BOOT rather than refusing at the
  //     route (a route-level check can be lost in a refactor; a boot check cannot).
  //  2. Armed with no/short token is worse than disabled — it looks protected and is not.
  //     An empty-string secret must never arm the gate vacuously.
  if (config.PAYER_TEST_LOGIN_ENABLED) {
    const env = (rawNodeEnv ?? "").trim();
    if (env !== "development" && env !== "test" && env !== "staging") {
      problems.push(
        `PAYER_TEST_LOGIN_ENABLED is true but NODE_ENV is "${env || "unset"}" — the payer ` +
          "test-login seam may only be armed in development/test/staging (fail closed)",
      );
    }
    const token = config.PAYER_TEST_LOGIN_TOKEN ?? "";
    if (token.length < 32) {
      problems.push(
        "PAYER_TEST_LOGIN_ENABLED is true but PAYER_TEST_LOGIN_TOKEN is not set to a >=32-char " +
          "secret — refusing to arm a half-configured test-login gate (TD67, fail closed)",
      );
    }
  }

  if (problems.length > 0) {
    throw new Error(`Invalid payer-auth config (ADR-0019, fail closed): ${problems.join("; ")}`);
  }
}

/** True if ADMIN_JWT_SECRET is still the insecure dev default (for a boot warning). */
export function isUsingDevAdminJwtDefault(config: ServerConfig): boolean {
  return config.ADMIN_JWT_SECRET === DEV_ADMIN_JWT_SECRET;
}

/**
 * Fail-closed boot guard for the Admin Ops Portal auth surface (ADR-0025 ADMIN-1, must-fix
 * #2 — mirrors `assertPayerAuthConfig` with the SAME fail-closed test matrix). A
 * misconfigured env must NOT silently expose the 4th (highly-privileged) principal, so this
 * refuses to start when admin auth is half-configured. Invariants (all enforced OUTSIDE an
 * explicit development/test env; dev/test keeps the defaults for local boot):
 *   - ADMIN_JWT_SECRET must be overridden — the dev default is public, so it would let
 *     anyone forge an admin session (the most privileged token in the system).
 *   - ADMIN_JWT_SECRET must NOT equal the worker/payer JWT_SECRET — a shared secret would
 *     collapse the principal separation (an admin token must be cryptographically distinct).
 *   - when ADMIN_MFA_REQUIRED is true (the default — honour each admin's own two-step toggle,
 *     owner Amendment 1 2026-11-03), the TOTP config must be complete: a non-empty
 *     ADMIN_TOTP_ISSUER is required, because any admin may switch two-step on and be handed an
 *     authenticator QR. Toggle-honoured with no issuer is a HALF-SET MFA config → reject (never
 *     boot a half-configured second factor). false = two-step off for everyone.
 * Call once at boot (main.ts), after `assertPayerAuthConfig`.
 */
export function assertAdminAuthConfig(
  config: ServerConfig,
  rawNodeEnv: string | undefined = process.env.NODE_ENV,
): void {
  const problems: string[] = [];

  if (!isDevEnv(rawNodeEnv)) {
    if (config.ADMIN_JWT_SECRET === DEV_ADMIN_JWT_SECRET) {
      problems.push("ADMIN_JWT_SECRET must be overridden (the dev default is public)");
    }
    // The admin token MUST be cryptographically distinct from the worker/payer session token.
    if (config.ADMIN_JWT_SECRET === config.JWT_SECRET) {
      problems.push(
        "ADMIN_JWT_SECRET must differ from JWT_SECRET (a shared secret defeats principal separation)",
      );
    }
  }

  // A half-set MFA config (MFA required, but the TOTP issuer is missing) must fail closed —
  // even in development/test, since it is a structural mis-configuration, not a dev shortcut.
  if (config.ADMIN_MFA_REQUIRED && config.ADMIN_TOTP_ISSUER.trim().length === 0) {
    problems.push(
      "ADMIN_MFA_REQUIRED is true (honour each admin's two-step toggle) but ADMIN_TOTP_ISSUER is empty — refusing to boot a half-configured second factor",
    );
  }

  if (problems.length > 0) {
    throw new Error(`Invalid admin-auth config (ADR-0025, fail closed): ${problems.join("; ")}`);
  }
}
