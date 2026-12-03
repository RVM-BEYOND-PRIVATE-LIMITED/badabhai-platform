-- ===========================================================================
-- Supabase Storage buckets — OUT-OF-BAND provisioning (NOT a Drizzle migration)
-- ===========================================================================
-- WHY this is not in packages/db/migrations: the Drizzle migration chain also runs
-- against plain Postgres in CI/local (docker `postgres` / `pgvector`), which has NO
-- Supabase `storage` schema. A migration touching `storage.buckets` would break
-- `pnpm db:migrate` there. Storage is a Supabase-only concern, so it lives here and
-- is applied DIRECTLY to the Supabase project.
--
-- Idempotent: safe to re-run. It also RE-ASSERTS privacy if a bucket drifted public.
--
-- APPLY (Supabase project only):
--   psql "$SUPABASE_DB_URL" -f infra/supabase/storage-buckets.sql
--   # or paste into the Supabase dashboard SQL editor
-- See infra/supabase/storage-buckets.md for the full runbook + verification.
-- ===========================================================================

-- worker-resumes — rendered resume PDFs (TD5 / ADR-0007). The PDF bytes contain the
-- worker's REAL NAME, so the bucket MUST be PRIVATE: the only read path is a
-- short-TTL signed URL minted by the backend (service_role). Launch gate R13.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('worker-resumes', 'worker-resumes', false, 10485760, array['application/pdf'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- interview-kits — rendered per-trade interview-kit PDFs (Task 4). These contain NO
-- PII (kits are per-trade, never per-worker), but the bucket is still PRIVATE: the
-- only read path is a short-TTL signed URL minted by the backend. Object keys are
-- `interview-kits/{tradeKey}/v{contentVersion}/interview-kit.pdf` (render-once).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('interview-kits', 'interview-kits', false, 10485760, array['application/pdf'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- payer-invoices — GST invoice and credit-note PDFs (#2749 part 4). The PDF carries the
-- company's billing details, so PRIVATE: the only read path is a short-TTL signed URL
-- minted by the backend for the owning company. Keys are opaque
-- (`invoices/{financialYear}/{invoiceId}.pdf`, `credit-notes/{financialYear}/{id}.pdf`).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payer-invoices', 'payer-invoices', false, 10485760, array['application/pdf'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Access model: a PRIVATE bucket (public = false) has NO public/anon read path.
-- `storage.objects` is RLS-enabled by Supabase; we add NO permissive policy for the
-- anon/authenticated roles, so every direct read is denied (deny-by-default). The
-- backend reads/writes with the service_role key (which bypasses RLS) and hands
-- clients ONLY short-TTL signed URLs (RESUME_SIGNED_URL_TTL_SECONDS).
-- DO NOT add an anon/authenticated SELECT policy on storage.objects for this bucket.

-- worker-profile-photos — worker profile photos (ADR-0032). A face photo is a
-- HIGH-SENSITIVITY PII class: the bucket MUST be PRIVATE — the only write path is a
-- short-TTL signed UPLOAD url minted by the backend (server-chosen opaque key
-- `photos/{workerId}/{uuid}.jpg`), and the only read path is a short-TTL signed URL
-- for the worker's OWN photo. NEVER payer-readable (the faceless invariant).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('worker-profile-photos', 'worker-profile-photos', false, 2097152, array['image/jpeg', 'image/png'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- worker-voice-notes — raw recorded voice notes (ADR-0029, TD29 G2). Audio IS personal
-- data under CLAUDE.md §2: the worker is speaking, so a clip can contain their own name,
-- their employer's name, and a spoken phone number — the bucket MUST be PRIVATE. The only
-- write path is a short-TTL signed UPLOAD url minted by the backend over a SERVER-chosen
-- opaque key `voice-notes/{workerId}/{uuid}.m4a` (voice.service.ts `createUploadUrl`, which
-- re-validates that exact shape on register, so a worker cannot claim another's object);
-- the only read path is the ai-service fetching bytes with the service_role key to transcribe.
-- NEVER worker-readable, NEVER payer-readable, NEVER world-readable.
--
-- The NAME is load-bearing, not cosmetic — `worker-voice-notes` is the value documented in
-- .env.example for VOICE_NOTES_BUCKET AND the hard default baked into the ai-service
-- (apps/ai-service/app/config.py `voice_notes_bucket`). Two consumers, two defaults: if you
-- provision some OTHER name and set only the API's VOICE_NOTES_BUCKET, the API writes to your
-- bucket while the ai-service still reads `worker-voice-notes`, and every transcription fails
-- closed to an empty transcript. Keep the name, or set it in BOTH services.
--
-- R25 (issue #280) binds here: the DSAR/account-deletion sweep erases audio by iterating
-- `voice_notes.storage_path` against VOICE_NOTES_BUCKET (account-deletion.service.ts). Audio
-- that lands ANYWHERE ELSE survives a worker's deletion request — raw voice PII outliving a
-- DSAR is Critical, not cosmetic. TD58 (issue #281) is the other open edge: retention_policy
-- still defaults `retain_indefinitely` and storage_class `hot`, so once this bucket is armed
-- audio accumulates here forever with no TTL, no cold-tier lifecycle, and no orphan sweep for
-- objects uploaded but never registered. Provisioning the bucket does NOT pay TD58.
--
-- Size cap: clips are hard-capped at 120s by the recorder (record_package_voice_recorder.dart
-- `defaultMaxDuration`); AAC-LC mono at the package default 128kbps ≈ 1.9MB, so 5MiB is ~2.5x
-- headroom while still bounding an abusive PUT against a minted url.
-- MIME: the shipped client PUTs `audio/mp4` (voice_pipeline_impl.dart) — AAC-LC in an .m4a
-- container. The two m4a aliases are listed because some HTTP stacks substitute them for the
-- same bytes, and Supabase rejects the upload outright on a content-type miss (the victim is a
-- worker whose recorded note 400s at the PUT with nothing actionable on screen).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('worker-voice-notes', 'worker-voice-notes', false, 5242880,
        array['audio/mp4', 'audio/m4a', 'audio/x-m4a'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- worker-feedback-attachments — the images a worker attaches to a FEEDBACK submission
-- (#1191). Personal data in the same class as the message they arrive with: a worker
-- photographs what is in front of them, which is routinely a payslip, a gate pass, a
-- supervisor, or their own face — so the bucket MUST be PRIVATE. The only write path is a
-- short-TTL signed UPLOAD url minted by the backend over a SERVER-chosen opaque key
-- `feedback-attachments/{workerId}/{uuid}.jpg` (feedback.service.ts
-- `createAttachmentUploadUrl`, whose submit step re-validates that exact shape against the
-- SESSION worker, so one worker cannot claim another's object); the only read path is a
-- short-TTL signed GET minted per admin page view. NEVER payer-readable, NEVER world-readable.
--
-- A SEPARATE BUCKET FROM `worker-profile-photos`, DELIBERATELY. A face photo the worker chose
-- as their profile picture and a photograph of a broken screen are different sensitivity
-- classes that will want different retention and different mime rules; one bucket would fuse
-- those two decisions permanently. The account-deletion sweep records them as two legs for the
-- same reason.
--
-- ⚠ `allowed_mime_types` IS A SECURITY CONTROL HERE, NOT HYGIENE — this is the one bucket
-- whose objects are LINKED TO AND CLICKED by a human on an internal console. A signed upload
-- url cannot constrain what the client PUTs, and this feature deliberately has no confirm step
-- (a submit-time `getObjectInfo` would sit inside the transaction carrying the worker's typed
-- message). So THIS LIST is what stops a worker storing `text/html` that an admin's click
-- would then render on the storage origin. The admin surface asks for
-- `Content-Disposition: attachment` on the signed GET as a second layer; this is the first.
-- `image/jpeg` only: the shipped Flutter client re-encodes every pick to JPEG and the server's
-- minted key ends `.jpg`, so anything else is already refused one layer up.
--
-- Size cap: 5 MiB, matching FEEDBACK_ATTACHMENT_MAX_BYTES. THE BUCKET IS WHERE THAT CEILING IS
-- ENFORCED — Supabase refuses the PUT itself, before any of our code runs. The config value
-- exists so the number has one name in the repo, and is deliberately NOT read on the submit
-- path (see its own note in packages/config/src/server.ts).
--
-- DSAR: `AccountDeletionService` sweeps the `feedback-attachments/{workerId}/` prefix against
-- this bucket. The prefix sweep is load-bearing rather than belt-and-braces here, because with
-- no confirm step an object whose submission was never sent is referenced by NO row at all —
-- which is exactly why the key is worker-scoped instead of flat.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('worker-feedback-attachments', 'worker-feedback-attachments', false, 5242880,
        array['image/jpeg'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- worker-portfolio — the worker's work samples (ADR-0042 D9 / Layer A (e); migration 0113).
-- A portfolio item is either a media object the worker uploaded (a photo or a short clip of
-- their own work — routinely their face, their shop floor, or a customer's premises) or an
-- external link. The media bucket MUST be PRIVATE: the only write path is a short-TTL signed
-- UPLOAD url minted by the backend over a SERVER-chosen opaque key
-- `portfolio/{workerId}/{uuid}.{ext}` (worker-portfolio.service.ts `createUploadUrl`; the
-- PUT /workers/me/portfolio register step re-validates that exact shape against the SESSION
-- worker, so one worker cannot claim another's object) and the only read path is a short-TTL
-- signed GET for the worker's OWN media (`getForWorker`). NEVER payer-readable, NEVER
-- world-readable. LINKS need no bucket at all — they are URLs on the `worker_portfolio` row.
--
-- `allowed_mime_types` MIRRORS THE SERVER'S CLOSED CONTENT-TYPE MAP EXACTLY
-- (`EXTENSION_BY_CONTENT_TYPE` + `contentTypeMatchesKind` in worker-portfolio.service.ts):
-- photo = jpeg/png/webp, video = mp4/quicktime. It is a SECURITY control, same as the feedback
-- bucket's: the signed upload url cannot constrain what the client PUTs, and the register step
-- performs no per-object `getObjectInfo`, so THIS LIST is what stops a worker storing markup
-- (`text/html`) that a later surface would render on the storage origin. Adding a type to one
-- side without the other is drift — the service refuses an unmapped content type at mint, so
-- keep the two lists in step.
--
-- Size cap: 25 MiB (26214400). One ceiling for both kinds: a phone-shot photo is well under it
-- and a short proof-of-work clip fits comfortably. THE BUCKET IS WHERE THE CEILING IS ENFORCED
-- — Supabase refuses the PUT itself, before any of our code runs, and (as with feedback) no
-- confirm step measures the stored object afterwards.
--
-- DSAR: `AccountDeletionService` sweeps `portfolio/{workerId}/` against this bucket exactly as it
-- sweeps photos and feedback attachments (#1548). Arming `WORKER_PORTFOLIO_BUCKET` therefore arms
-- the upload path AND the prefix sweep in the same act — there is deliberately no window in which
-- media can exist while erasure is dormant.
--
-- NOTE: `supabase/config.toml` does not declare this bucket for the local stack — the same
-- known gap as the voice/photos/feedback buckets.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('worker-portfolio', 'worker-portfolio', false, 26214400,
        array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- company-logos — a company's logo (#3115, switch-over phase 2b, migration 0202). Data both apps
-- need lives on BadaBhai (owner, 3 Dec 2026): the logo is stored ONCE here and every reader (the
-- company's own page, the admin company page, the Campus job feed) gets a short-TTL signed GET.
-- PRIVATE like every bucket here: the only write path is a short-TTL signed UPLOAD url over a
-- SERVER-chosen key `company-logos/{payerId}/{uuid}.{ext}` (payer-logo.service.ts), and the
-- PUT /payer/company-profile/logo register step re-checks the key against the SESSION payer and
-- measures the stored object (`getObjectInfo`) before recording it.
--
-- `allowed_mime_types` MIRRORS `PAYER_LOGO_CONTENT_TYPES` (png/jpeg/webp) exactly, and the size cap
-- mirrors `PAYER_LOGO_MAX_BYTES` (1 MiB): the bucket refuses the PUT before our code runs.
--
-- DSAR: `PayerAccountDeletionService` sweeps `company-logos/{payerId}/` against this bucket, so
-- setting `COMPANY_LOGOS_BUCKET` arms the upload path and the erasure together.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('company-logos', 'company-logos', false, 1048576,
        array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- worker-resume-uploads — the resume a worker HANDS US (ADR-0041). This is the densest single
-- artefact of personal data anyone on this platform owns: name, address, email, every employer
-- they have worked for, dates, past salaries, and not rarely a PAN or Aadhaar number. PRIVATE
-- is not a posture here, it is the whole control.
--
-- NOT `worker-resumes`, AND THE NAMES ARE ONE CHARACTER APART ON PURPOSE-ADJACENT, SO READ THIS.
-- `worker-resumes` holds the PDFs BadaBhai GENERATES and serves to payers under the disclosure
-- spine. This bucket holds the INBOUND document, which is never rendered, never disclosed,
-- never printed on a sheet, and never reaches a payer surface by any route. Pointing either
-- feature at the other bucket would put an unmasked third-party document behind a payer-facing
-- signed URL, so the two are separated at the bucket rather than by a code path.
--
-- Write path: a short-TTL signed UPLOAD url minted by the backend over a SERVER-chosen opaque
-- key `resume-uploads/{workerId}/{uuid}.{pdf|docx|jpg|png}` (resume-import.service.ts
-- `createUploadUrl`), whose confirm step re-validates that exact shape against the SESSION
-- worker, so one worker cannot register another's object. Read path: the ai-service downloads
-- the object server-side to extract text. There is NO client read path at all -- a worker never
-- fetches his own uploaded file back, so no signed GET is ever minted for this bucket.
--
-- MIME: four types, because ruling D3 accepts what workers actually have. `application/pdf` and
-- the DOCX type cover a cybercafe export; `image/jpeg` and `image/png` cover a photograph of a
-- printed sheet, which for this user base is the common case rather than the fallback. The
-- allowlist is a SECURITY control and not hygiene: it is what stops a worker storing markup
-- that some later admin preview would render on the storage origin.
--
-- Size cap: 10 MiB, matching RESUME_UPLOAD_MAX_BYTES. THE BUCKET IS THE OUTER WALL -- Supabase
-- refuses the PUT before any of our code runs. Unlike the feedback bucket, the config value
-- here IS also read at confirm, against Storage object-info: the signed URL cannot constrain
-- what the client actually PUTs, so the object is measured after the fact and an out-of-policy
-- one is deleted rather than registered. Sized for a phone photo (4-8 MB is ordinary), not for
-- the text-layer PDF it will usually be.
--
-- DSAR, AND IT MATTERS MORE HERE THAN ANYWHERE ELSE ON THIS PAGE. Ruling D6 retains these
-- objects PERMANENTLY -- there is no expiry sweep and no post-parse delete. That makes
-- `AccountDeletionService`'s `resume-uploads/{workerId}/` prefix sweep the ONLY erasure path
-- this bucket has, which is precisely why the key is worker-scoped instead of flat. A key shape
-- that did not lead with the worker id would strand every resume ever uploaded.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('worker-resume-uploads', 'worker-resume-uploads', false, 10485760,
        array['application/pdf',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'image/jpeg',
              'image/png'])
on conflict (id) do update
  set public             = false,                       -- enforce PRIVATE even if it drifted
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- RETIRED: `worker-conversations` — DO NOT PROVISION.
--
-- ADR-0003 planned this bucket as an archival mirror of each finished interview. It was
-- WITHDRAWN on 2026-08-14 without ever being built: this insert was commented out for the
-- bucket's entire existence, and nothing ever wrote `chat_sessions.conversation_storage_path`.
--
-- `chat_messages` holds the complete verbatim transcript already, so provisioning this now
-- would create a SECOND copy of raw worker PII behind an object ACL that can drift — which
-- was precisely risk R10. R10 is Closed BY the retirement; un-commenting this would reopen it.
--
-- `CONVERSATIONS_BUCKET` still exists in server config and still names this bucket, because
-- `AccountDeletionService` sweeps `conversationWorkerPrefix(worker_id)` against it on erasure.
-- That sweep is defence in depth and is correct against a bucket that does not exist: the
-- Storage `list` 404s and the leg records `nothing_to_delete`.
--
-- Reviving archival needs a NEW ADR (see ADR-0003's Withdrawal section), not this comment.
