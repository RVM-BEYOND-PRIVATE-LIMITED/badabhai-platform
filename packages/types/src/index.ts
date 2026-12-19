/**
 * @badabhai/types — shared domain enums and types.
 *
 * Framework-agnostic and dependency-free on purpose: anything (Nest, Next,
 * Drizzle, tests) can import these without pulling in zod or other runtime deps.
 * Runtime validation lives in @badabhai/validators; event contracts live in
 * @badabhai/event-schema.
 */

// ---- Worker lifecycle ----
export const WORKER_STATUSES = ["pending", "active", "suspended"] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];

// ---- Profile lifecycle ----
export const PROFILE_STATUSES = ["draft", "extracting", "extracted", "confirmed"] as const;
export type ProfileStatus = (typeof PROFILE_STATUSES)[number];

// ---- Profile source (Task 1 flow separation) ----
// Which road produced the profile: the trade-form road (`form`, one of the
// form-enabled trades, entered via chat handover or résumé-route=form) or the
// LLM-chat road (`chat`, everything else). Written by deterministic code at
// extraction time from the channel record (session form_kind / import route) —
// never by the model — and read by navigation, profile screens and the resume
// renderer so the two roads stop sharing one flow.
export const PROFILE_SOURCES = ["form", "chat"] as const;
export type ProfileSource = (typeof PROFILE_SOURCES)[number];

// ---- Resume history (ADR-0043) ----
// Which flow a GENERATED RÉSUMÉ was made from, as the worker's history list labels it. A
// SEPARATE vocabulary from `ProfileSource`, not a widening of it: `resume_upload` is a fact
// about the session that produced the profile (the worker accepted facts from a CV he
// uploaded), not a third road — an imported CV still finishes through the form or the chat,
// and every reader of `worker_profiles.source` keeps its two values. Owner ruling R1
// (2026-09-24): an accepted import wins over the road.
export const RESUME_SOURCES = ["form", "chat", "resume_upload"] as const;
export type ResumeSource = (typeof RESUME_SOURCES)[number];

// What STARTED a résumé generation. Every AI generation is a history entry (ruling R2), and
// this is what tells the entries apart for the worker and for the funnel:
//   profile_confirmed     the system auto-generate on a confirmed profile
//   manual                the worker asked (POST /resume/generate)
//   chat_update_accepted  the worker said "Haan" to "Resume update kar doon?" in chat
//   ops_regenerate        an operator re-ran generation (internal route)
//   chat_edit             ADR-0046 O6 — the worker tapped Haan on a companion edit card
export const RESUME_GENERATION_TRIGGERS = [
  "profile_confirmed",
  "manual",
  "chat_update_accepted",
  "ops_regenerate",
  "chat_edit",
  // ADR-0062 §3.3 (#2561) — a new résumé version created by an ADMIN correction of a
  // snapshot field (skills, trade/role, total experience). Additive.
  "admin_edit",
] as const;
export type ResumeGenerationTrigger = (typeof RESUME_GENERATION_TRIGGERS)[number];

// ---- Post-completion chat companion (ADR-0044) ----
// The closed vocabularies the Bada Bhai tab's companion speaks in once a worker's profile is
// confirmed. They are shared by the API (which decides) and the event spine (which records), so
// the event payload can never carry a value the service does not know. IDS, NEVER TEXT: none of
// these names a job, a title, a trade label or anything the worker typed.
//
// WHAT STARTED a companion turn: the tab opening (`GET /chat/companion`) or a message.
export const COMPANION_TRIGGERS = ["open", "message"] as const;
export type CompanionTrigger = (typeof COMPANION_TRIGGERS)[number];
// WHAT A TURN ANSWERED. `digest` is the "ab tak kya hua" recap (the opening, a greeting);
// `resume_menu` is the existing post-completion résumé menu served verbatim; `guarantee` is the
// persona's fixed honest line; `fallback` is "neeche se chunein".
export const COMPANION_INTENTS = [
  "digest",
  "resume_menu",
  "jobs",
  "applied",
  "guarantee",
  "fallback",
] as const;
export type CompanionIntent = (typeof COMPANION_INTENTS)[number];
// THE ONE NUDGE LINE a recap may carry — picked by an ordered deterministic rule, never a model.
// No value means "no nudge line was served", which is why the event field is nullable instead
// of carrying a `none` member (one encoding, not two).
export const COMPANION_NUDGES = [
  "resume_pending",
  "apply_first",
  "apply_new",
  "complete_profile",
] as const;
export type CompanionNudge = (typeof COMPANION_NUDGES)[number];
// WHETHER "new jobs for your profile" could be said at all: `profile` the worker's wanted skills
// were matched; `no_skills` the worker has none, so no claim is made; `unavailable` the read
// failed and the line was left out.
export const COMPANION_JOBS_SCOPES = ["profile", "no_skills", "unavailable"] as const;
export type CompanionJobsScope = (typeof COMPANION_JOBS_SCOPES)[number];

// ---- Companion v2 — the LLM task router (ADR-0046) ----
// The closed sets the v2 turn pipeline classifies into, attributes its answers to, and reports as
// outcomes. Shared by the API (which decides), the AI-service contract mirror (which returns an
// intent) and the event spine (which records), so no layer can name a value another does not know.
// IDS, NEVER TEXT: none of these carries a word the worker typed.
//
// THE FIVE WORKER TASKS plus `unclear`. An intent whose phase flag is off is still CLASSIFIED —
// so the metrics show demand — and answered with the phase-off line (ADR-0046 §1).
export const COMPANION_V2_INTENTS = [
  "edit_resume", // P1
  "career_talk", // P3
  "jobs_talk", // deferred — always the fixed "abhi aana baaki hai" line (O2)
  "new_resume", // P2
  "faltu", // P2
  "unclear", // P1 — low confidence, invalid output, model failure
] as const;
export type CompanionV2Intent = (typeof COMPANION_V2_INTENTS)[number];

// WHAT CHOSE THE INTENT of a v2 turn (`chat.companion_turn_served_v2`). `v1_deterministic` is a
// deterministic, zero-model route taken BEFORE the classifier — in practice only a task-chip tap
// (exact label/key match, ADR-0046 P2). A v1 resolver HIT is not a v2 turn at all: it is served
// by v1 and records v1's own `chat.companion_turn_served`. `lexicon` is the Phase 2 abuse lexicon;
// `llm` is the classifier; `guard` is a deterministic pre-emption (the Phase 2 cool-down);
// `fallback` is the fail-closed path (gateway blocked or unreachable, classifier null/blocked).
export const COMPANION_V2_INTENT_SOURCES = [
  "v1_deterministic",
  "lexicon",
  "llm",
  "guard",
  "fallback",
] as const;
export type CompanionV2IntentSource = (typeof COMPANION_V2_INTENT_SOURCES)[number];

// THE V3 SOURCE SET (TD150, WP8): the v2 set plus `chip`. The old value conflated two routes —
// an exact task-chip tap and the other deterministic pre-classifier routes (WP6's pending intent
// and edit pre-check) — so a funnel read could not tell the chip from the rest. The new value is
// additive in a NEW event version; `chat.companion_turn_served_v2` keeps its five-value set
// untouched. `v1_deterministic` now means only the non-chip deterministic routes.
export const COMPANION_V2_INTENT_SOURCES_V3 = [
  "v1_deterministic",
  "chip",
  "lexicon",
  "llm",
  "guard",
  "fallback",
] as const;
export type CompanionV2IntentSourceV3 = (typeof COMPANION_V2_INTENT_SOURCES_V3)[number];

// WHAT THE TURN DELIVERED. `served` a normal answer; `proposed` an edit card awaiting Haan/Nahi;
// `phase_off` the intent's phase flag is off; `clarify` unclear; `cooldown` the Phase 2 strike
// cool-down; `refused` a Phase 3 career refusal; `fallback` the fail-closed line.
export const COMPANION_V2_OUTCOMES = [
  "served",
  "proposed",
  "phase_off",
  "clarify",
  "cooldown",
  "refused",
  "fallback",
] as const;
export type CompanionV2Outcome = (typeof COMPANION_V2_OUTCOMES)[number];

// WHY THE CAREER MODEL MAY REFUSE (ADR-0046 P3, O10). A closed set so the refusal COPY is reviewed
// text, never the model's wording: the AI contract carries one topic, the API maps it to the
// `V2_CAREER_REFUSE_<topic>` pair, and the event records it. The four O10 topics plus
// `unsafe_other` for anything the prompt wants to decline that they do not cover.
export const COMPANION_V2_CAREER_REFUSAL_TOPICS = [
  "salary_promise",
  "legal_medical_financial",
  "named_employer",
  "worker_rating",
  "unsafe_other",
] as const;
export type CompanionV2CareerRefusalTopic = (typeof COMPANION_V2_CAREER_REFUSAL_TOPICS)[number];

// THE SECTION A PROPOSED EDIT ROW BELONGS TO (contracts §3). Closed, and shared by the edit
// catalogue (which maps a section to its writer), the AI-service edit-parse contract (which may
// only name a member) and the event spine (`sections[]`). Identity and contact are ABSENT BY
// CONSTRUCTION (ADR-0046 O3): those requests can never become a row.
export const COMPANION_V2_EDIT_SECTIONS = [
  "employment",
  "skills",
  "languages",
  "qualifications",
  "occupations",
  "preferences",
] as const;
export type CompanionV2EditSection = (typeof COMPANION_V2_EDIT_SECTIONS)[number];

// WHAT A PROPOSED ROW MAY DO. `add` is offered only where ONE field defines the entry (skills,
// languages, occupations) — owner ruling 2026-09-29 — so a qualification is edit/delete-only in
// chat, and an employment is EDIT-only ("Never from chat", owner ruling 2026-10-01: a whole job
// is deleted only on the Profile screen); `edit`/`delete` address an existing snapshot row by
// `ref`.
export const COMPANION_V2_EDIT_OPS = ["add", "edit", "delete"] as const;
export type CompanionV2EditOp = (typeof COMPANION_V2_EDIT_OPS)[number];

// WHAT A WORKER ASKED FOR THAT THIS SURFACE CANNOT EDIT. `identity` and `contact` are steered to
// the settings/Profile screen; `other` is anything else the parser recognised as out of scope.
// The event carries these instead of the request text.
export const COMPANION_V2_UNSUPPORTED_EDIT_TARGETS = ["identity", "contact", "other"] as const;
export type CompanionV2UnsupportedEditTarget =
  (typeof COMPANION_V2_UNSUPPORTED_EDIT_TARGETS)[number];

// HOW CONFIDENT THE CLASSIFIER WAS, BUCKETED FOR THE SPINE — never the raw score, which would be
// a per-worker fingerprint of the model's behaviour rather than a metric anyone reads. `lt50` is
// below the default router threshold (0.6) and therefore the fail-closed `unclear` path.
export const COMPANION_V2_CONFIDENCE_BUCKETS = ["lt50", "50_70", "70_90", "gte90"] as const;
export type CompanionV2ConfidenceBucket = (typeof COMPANION_V2_CONFIDENCE_BUCKETS)[number];

// ---- Companion v3 — the Bada Bhai chat runs the free-chat brain (ADR-0055, #2275) ----
// The closed sets `chat.companion_turn_served_v4` records. NEW CONSTANTS, never a widened v2 set:
// `chat.companion_turn_served_v2`/`_v3` keep their vocabularies exactly as shipped.
//
// THE INTENT A TURN WAS ROUTED ON: the six v2 intents, plus what the free-chat brain routes to that
// v2 could not name — `download_resume` (a résumé message that wants the file), `resume_menu` (a
// résumé message whose action the classifier could not tell: the résumé menu asks), `casual` (a
// model reply to small talk), `off_limits` (the fixed deflect line) and `distress` (the helpline,
// from the word list or the classifier). `career_talk` is the brain's career reply too.
export const COMPANION_V3_INTENTS = [
  "edit_resume",
  "career_talk",
  "jobs_talk",
  "new_resume",
  "faltu",
  "unclear",
  "download_resume",
  "resume_menu",
  "casual",
  "off_limits",
  "distress",
] as const;
export type CompanionV3Intent = (typeof COMPANION_V3_INTENTS)[number];

// WHAT A V3 TURN DELIVERED: the seven v2 outcomes, plus `answered` — a MODEL-WRITTEN reply (a
// casual or career answer, or a live-news summary) that passed the API's deterministic gate. A
// fixed line the brain serves (jobs, off-limits, distress, the download lines) is `served`, as in v2.
export const COMPANION_V3_OUTCOMES = [
  "served",
  "proposed",
  "phase_off",
  "clarify",
  "cooldown",
  "refused",
  "fallback",
  "answered",
] as const;
export type CompanionV3Outcome = (typeof COMPANION_V3_OUTCOMES)[number];

// ---- The general road (ADR-0045) ----
// A chat worker whose role is OUTSIDE the 22 predefined roles runs role → skills and closes with
// a card to the offline general form. Shared by the API (which decides) and the event spine
// (which records), so an event can never carry a value the service does not know. IDS AND CLOSED
// SETS, NEVER TEXT: nothing here names a role, a skill or anything the worker typed.
//
// WHICH LANE a chat session settled into once its role was known. `skills` is the general road;
// `classic` is today's interview (every one of the 22 roles, and every fallback).
export const PROFILING_LANES = ["skills", "classic"] as const;
export type ProfilingLane = (typeof PROFILING_LANES)[number];
// WHY the lane was chosen.
//   outside_declared_roles  the role is known and is not one of the 22     → skills
//   declared_role           the role is one of the 22                      → classic
//   form_offered            the trade-form offer went on screen            → classic
//   model_unavailable       the model could not run the stretch            → classic
//   role_unresolved         Phase A ended without a role                   → classic
export const PROFILING_LANE_REASONS = [
  "outside_declared_roles",
  "declared_role",
  "form_offered",
  "model_unavailable",
  "role_unresolved",
] as const;
export type ProfilingLaneReason = (typeof PROFILING_LANE_REASONS)[number];
// THE WORKER'S ANSWER to "Kya aur koi skill jodni hai?". `add` a yes; `typed` the worker typed a
// skill instead of tapping; `done` a no; `unclear` no yes/no and no skill — treated as `done`, counted
// apart so the reader's miss rate stays visible.
export const SKILLS_GATE_REPLIES = ["add", "typed", "done", "unclear"] as const;
export type SkillsGateReply = (typeof SKILLS_GATE_REPLIES)[number];
// HOW the skills stage ended. `confirmed` the worker said no more at the gate; `no_skills` none
// could be certified; `capped` a question/skill/gate budget ran out; `unavailable` the model failed;
// `turn_cap` the session's hard turn cap closed it.
export const SKILLS_STAGE_OUTCOMES = [
  "confirmed",
  "no_skills",
  "capped",
  "unavailable",
  "turn_cap",
] as const;
export type SkillsStageOutcome = (typeof SKILLS_STAGE_OUTCOMES)[number];
// The general form's own two questions (everything else is a page with its own event).
export const GENERAL_FORM_QUESTION_KEYS = ["profile_brief", "has_work_history"] as const;
export type GeneralFormQuestionKey = (typeof GENERAL_FORM_QUESTION_KEYS)[number];
// How one of those questions was settled. `declined` is the brief skipped ("Chhod dein").
export const GENERAL_FORM_ANSWER_STATUSES = ["answered", "declined"] as const;
export type GeneralFormAnswerStatus = (typeof GENERAL_FORM_ANSWER_STATUSES)[number];
// The worker's answer to "Kya pehle kaam kiya hai?".
export const WORK_HISTORY_ANSWERS = ["yes", "no"] as const;
export type WorkHistoryAnswer = (typeof WORK_HISTORY_ANSWERS)[number];
// The same, at completion — `unanswered` when the form finished without it.
export const WORK_HISTORY_STATES = ["yes", "no", "unanswered"] as const;
export type WorkHistoryState = (typeof WORK_HISTORY_STATES)[number];
// The brief's length bounds, shared by the form's validator and the event that records its length,
// so raising the limit in one place cannot make the other throw.
export const GENERAL_FORM_BRIEF_MIN_CHARS = 1;
export const GENERAL_FORM_BRIEF_MAX_CHARS = 160;
// A chat turn carrying a system gate the client should lock the keyboard for. `skills` is the
// general road's "Kya aur koi skill jodni hai?". Additive: a new gate kind is a new member.
export const CHAT_GATE_KINDS = ["skills"] as const;
export type ChatGateKind = (typeof CHAT_GATE_KINDS)[number];

// ---- The profiling-stage free chat (ADR-0051, #2027) ----
// Before the profile is confirmed, the onboarding chat opens on a greeting ("Shuru karein?") and
// then runs in one of two modes: the résumé interview (locked until the résumé is done) or free
// chat, where every message is classified and answered per category. Shared by the API (which
// decides), the AI-service contract mirror (which classifies) and the event spine (which
// records). IDS AND CLOSED SETS, NEVER TEXT: nothing here carries a word the worker typed.
//
// WHICH MODE a profiling session is in. `greeting` the "Shuru karein?" offer is on screen;
// `free` free chat; `resume` today's interview (the lock).
export const FREE_CHAT_MODES = ["greeting", "free", "resume"] as const;
export type FreeChatMode = (typeof FREE_CHAT_MODES)[number];
// THE CATEGORIES a message is classified into. `resume` in résumé mode means "an answer to the
// interview"; in free mode it means "start my résumé". `unclear` is the classifier's own
// low-certainty answer (an unavailable classifier is recorded as `decided_by: fallback`).
export const FREE_CHAT_CATEGORIES = [
  "resume",
  "career",
  "jobs",
  "casual",
  "trash",
  "off_limits",
  "distress",
  "unclear",
] as const;
export type FreeChatCategory = (typeof FREE_CHAT_CATEGORIES)[number];
// THE CATEGORIES THE MODEL WRITES A REPLY FOR. Every other category is answered with reviewed,
// fixed copy (ADR-0051 §3).
export const FREE_CHAT_REPLY_CATEGORIES = ["casual", "career"] as const;
export type FreeChatReplyCategory = (typeof FREE_CHAT_REPLY_CATEGORIES)[number];
// WHY THE REPLY MODEL MAY REFUSE. A closed set so the refusal COPY is reviewed text, never the
// model's wording: the AI contract carries one topic, the API maps it to its fixed line.
export const FREE_CHAT_REFUSAL_TOPICS = [
  "legal_medical_financial",
  "news",
  "off_limits",
  "distress",
  "unsafe_other",
] as const;
export type FreeChatRefusalTopic = (typeof FREE_CHAT_REFUSAL_TOPICS)[number];
// WHAT DECIDED a served free-chat turn. `flow` the flow itself (the greeting); `chip` a chip
// label/key or a typed yes/no read deterministically; `lexicon` the abuse or distress word list;
// `classifier` the model's verdict; `fallback` the classifier was unavailable (mock, timeout,
// blocked, error); `guard` a deterministic pre-emption (the cool-down, the per-session cap).
export const FREE_CHAT_DECIDED_BY = [
  "flow",
  "chip",
  "lexicon",
  "classifier",
  "fallback",
  "guard",
] as const;
export type FreeChatDecidedBy = (typeof FREE_CHAT_DECIDED_BY)[number];
// WHAT A SERVED TURN DELIVERED. `greeting` the "Shuru karein?" offer; `opener` the first résumé
// question after entering résumé mode; `answered` a model reply that passed validation;
// `refused` a model refusal served as its topic's fixed line; `fallback` the fail-closed line;
// `fixed_line` a category answered with reviewed copy (jobs, off-limits, distress, "Baad mein");
// `clarify` the clarify line; `deflected` "Pehle resume…" in résumé mode; `strike` a trash
// warning; `cooldown` the cool-down line; `aside_cap` the per-session free-chat cap line.
export const FREE_CHAT_OUTCOMES = [
  "greeting",
  "opener",
  "answered",
  "refused",
  "fallback",
  "fixed_line",
  "clarify",
  "deflected",
  "strike",
  "cooldown",
  "aside_cap",
] as const;
export type FreeChatOutcome = (typeof FREE_CHAT_OUTCOMES)[number];
// WHY A SESSION CHANGED MODE. `chip` a tapped/typed chip (Haan, Baad mein, Resume banayein);
// `classifier` a message classified `resume`; `resume_import` the session opened on a résumé
// import turn; `locked_at_open` a worker already locked from an earlier session;
// `kill_switch` CHAT_FREE_CHAT_DISABLED sent the session straight to the interview;
// `first_turn` a session with no mode yet (an older client, an in-flight session) was stamped.
export const FREE_CHAT_MODE_TRIGGERS = [
  "chip",
  "classifier",
  "resume_import",
  "locked_at_open",
  "kill_switch",
  "first_turn",
] as const;
export type FreeChatModeTrigger = (typeof FREE_CHAT_MODE_TRIGGERS)[number];
// HOW A ROLLING SUMMARY UPDATE ENDED (ADR-0051 Release 2). `updated` a new summary was stored;
// `rejected` the model's summary failed the API's validation (an identifier, the length, a
// template token) and the previous one was kept; `unavailable` the call returned no summary
// (mock, timeout, blocked, error) and the previous one was kept.
export const FREE_CHAT_SUMMARY_OUTCOMES = ["updated", "rejected", "unavailable"] as const;
export type FreeChatSummaryOutcome = (typeof FREE_CHAT_SUMMARY_OUTCOMES)[number];
// #2297 — WHO SAID ONE STORED LINE OF THE BADA BHAI CHAT (`companion_messages.role`, migration
// 0135): the worker, or Bada Bhai. The same two words the companion's memory turns use.
export const COMPANION_MESSAGE_ROLES = ["worker", "bada_bhai"] as const;
export type CompanionMessageRole = (typeof COMPANION_MESSAGE_ROLES)[number];
// ADR-0054 (#2127) — LIVE NEWS IN THE FREE CHAT. What a news answer was about: `work` (jobs,
// factories, wages, skill schemes, safety rules) or `everyday` (weather, match scores, fuel
// prices). An everyday answer ends by steering the worker back toward their profile.
export const FREE_CHAT_NEWS_KINDS = ["work", "everyday"] as const;
export type FreeChatNewsKind = (typeof FREE_CHAT_NEWS_KINDS)[number];
// WHAT ONE NEWS REQUEST ENDED IN. `answered` a searched, validated summary with its sources;
// `no_results` the search found nothing usable; `refused` the news model declined on a closed
// topic; `rejected` the API's validation threw the answer away; `unavailable` no real answer
// (mock, timeout, error); `capped` the worker's daily news cap was already spent.
export const FREE_CHAT_NEWS_OUTCOMES = [
  "answered",
  "no_results",
  "refused",
  "rejected",
  "unavailable",
  "capped",
] as const;
export type FreeChatNewsOutcome = (typeof FREE_CHAT_NEWS_OUTCOMES)[number];
// THE SITES A NEWS SEARCH MAY READ FROM, AND THE ONLY HOSTS A "READ MORE" LINK MAY POINT AT.
// Owner-approved 2026-10-08 (ADR-0054 R4). A bare domain covers its subdomains (indiatimes.com
// covers Times of India, Economic Times, Navbharat Times, Maharashtra Times and Vijay Karnataka).
// One list for both the search's `allowed_domains` (ai-service, pinned equal by a parity test)
// and the API's link check, so a link can never point outside what was searched.
export const FREE_CHAT_NEWS_DOMAINS = [
  // Government
  "pib.gov.in",
  "labour.gov.in",
  "msde.gov.in",
  "skillindiadigital.gov.in",
  "ncs.gov.in",
  "dgt.gov.in",
  "epfindia.gov.in",
  // National and business
  "thehindu.com",
  "thehindubusinessline.com",
  "indianexpress.com",
  "indiatimes.com",
  "hindustantimes.com",
  "livemint.com",
  "business-standard.com",
  "financialexpress.com",
  "moneycontrol.com",
  "ndtv.com",
  "bbc.com",
  // Hindi
  "bhaskar.com",
  "jagran.com",
  "amarujala.com",
  "livehindustan.com",
  // Marathi
  "lokmat.com",
  "loksatta.com",
  "esakal.com",
  // Gujarati
  "divyabhaskar.co.in",
  "gujaratsamachar.com",
  "sandesh.com",
  // Kannada
  "prajavani.net",
  "kannadaprabha.com",
  // Telugu
  "eenadu.net",
  "sakshi.com",
  "andhrajyothy.com",
  // Tamil
  "dinamalar.com",
  "dailythanthi.com",
  "dinamani.com",
  "vikatan.com",
  // Everyday: weather, cricket, fuel prices
  "imd.gov.in",
  "espncricinfo.com",
  "cricbuzz.com",
  "iocl.com",
] as const;
export type FreeChatNewsDomain = (typeof FREE_CHAT_NEWS_DOMAINS)[number];
// ADR-0051 §11 (#2181) — THE LANGUAGE A FREE-CHAT REPLY IS WRITTEN IN (owner rulings R39–R41,
// 2026-10-08). CODE detects each worker message's language from word lists (Latin and the
// scripts) and the model follows (R39). Every reply mirrors the message (R40): English in, English
// out; Hindi or Hinglish in either script, `hinglish` (one member covers both); Marathi, Gujarati,
// Kannada, Telugu or Tamil, that language mixed with English; unsure, `hinglish`. Always Latin
// letters, and the fixed lines stay Hinglish (R27). An explicit request ("marathi mai jawab do")
// can hold one language for the whole chat (R41). The reply and news AI inputs' optional
// `reply_language` and the `chat.free_chat_language_changed` event read this one list.
export const FREE_CHAT_REPLY_LANGUAGES = [
  "english",
  "hinglish",
  "marathi",
  "gujarati",
  "kannada",
  "telugu",
  "tamil",
] as const;
export type FreeChatReplyLanguage = (typeof FREE_CHAT_REPLY_LANGUAGES)[number];
// HOW A WORKER ANSWERED THE R41 ASK "Kya aage ki saari baat {Language} mein karein?".
// `accepted` ("Haan, {Language} mein") the language now holds for the whole chat, across returns,
// until another request; `declined` ("Nahi") each reply follows the worker's message again.
export const FREE_CHAT_LANGUAGE_TRIGGERS = ["accepted", "declined"] as const;
export type FreeChatLanguageTrigger = (typeof FREE_CHAT_LANGUAGE_TRIGGERS)[number];
// ADR-0055 (#2275) — WHICH SCREEN a free-chat model call serves. `profiling` the onboarding chat
// (ADR-0051, before the profile is confirmed); `companion` the Bada Bhai chat after it, which now
// runs the same brain. The AI inputs default to `profiling`, so every existing caller is unchanged
// and its prompts stay byte-identical; `companion` swaps only the lines that assume no résumé yet.
export const FREE_CHAT_SURFACES = ["profiling", "companion"] as const;
export type FreeChatSurface = (typeof FREE_CHAT_SURFACES)[number];
// ADR-0055 — ON THE COMPANION SURFACE, WHAT A `resume` MESSAGE WANTS. The worker's résumé already
// exists, so "resume" splits three ways: `edit` change, add or remove something in it (the edit
// card); `new` make a fresh one (the redo menu); `download` get, send, share or print the file
// (the download chip). The classifier names it; null (profiling surface, unsure, or any other
// category) leaves the deterministic résumé menu to ask.
export const FREE_CHAT_RESUME_ACTIONS = ["edit", "new", "download"] as const;
export type FreeChatResumeAction = (typeof FREE_CHAT_RESUME_ACTIONS)[number];

// ---- The profiling turn's understanding (ADR-0057, #2309) ----
// What one typed profiling-chat message is doing, as `profiling_turn_understand` reads it against
// the session's schema. CLOSED: the API maps each to a deterministic handler (ADR-0057 §3.2), and
// the `profiling.turn_understood` event records it. Additive: a new intent is a new member.
//   answer    — answers the question on screen.
//   statement — tells something about the worker that fills fields, without answering the screen.
//   edit      — changes a value that is already filled (with the new value, or without it).
//   delete    — removes a value that is already filled.
//   progress  — asks how much of the interview is left.
//   chat      — anything else conversational.
//   unclear   — the model could not tell.
export const PROFILING_TURN_INTENTS = [
  "answer",
  "statement",
  "edit",
  "delete",
  "progress",
  "chat",
  "unclear",
] as const;
export type ProfilingTurnIntent = (typeof PROFILING_TURN_INTENTS)[number];
// Where a schema field stands in the live session — the answer map's three statuses plus `missing`
// (no record yet).
export const PROFILING_FIELD_STATUSES = ["answered", "declined", "unanswered", "missing"] as const;
export type ProfilingFieldStatus = (typeof PROFILING_FIELD_STATUSES)[number];
// The shape of a schema field's value, so the model writes one the API's parsers can read.
// `list` is a field with entries (skills, jobs), addressed by ref.
export const PROFILING_FIELD_KINDS = [
  "text",
  "number",
  "boolean",
  "single_select",
  "multi_select",
  "duration",
  "city",
  "list",
] as const;
export type ProfilingFieldKind = (typeof PROFILING_FIELD_KINDS)[number];
// What a proposed change does to an already-filled field. Filling an empty one is a `fill`, not an
// edit (ADR-0057 R4), so `add` is not here.
export const PROFILING_EDIT_OPS = ["edit", "delete"] as const;
export type ProfilingEditOp = (typeof PROFILING_EDIT_OPS)[number];
// Why a proposed change was not applied (ADR-0057 §3.4, #2312) — the `profiling.field_edit_cancelled`
// event records it. Additive: a new reason is a new member.
//   declined     — the worker said Nahi.
//   lapsed       — the worker typed something else while the proposal was on screen.
//   stale        — the field changed beneath the proposal before the Haan landed.
//   profile_page — a change the chat does not make (the trade or role); the worker is pointed to
//                  the Profile page instead.
export const PROFILING_EDIT_CANCEL_REASONS = [
  "declined",
  "lapsed",
  "stale",
  "profile_page",
] as const;
export type ProfilingEditCancelReason = (typeof PROFILING_EDIT_CANCEL_REASONS)[number];

// ---- Consent ----
export const CONSENT_PURPOSES = [
  "profiling",
  "resume_generation",
  "communication",
  // Lawful basis for the in-house model track. Captured from day one on purpose:
  // adding it later would require re-consenting every existing worker (plan J1).
  "model_training",
  // Phase-2 Contact Unlock + Reveal (ADR-0010 §D3). A SEPARATE, explicit DPDP
  // disclosure purpose: it gates whether a worker's routed contact may be disclosed
  // to a paying party. It is DISTINCT from `profiling` — a worker may have profiling
  // consent but NOT this, and is then undiscoverable for unlock (neutral "unavailable").
  // The fail-closed gate keys on this exact string. REQUESTED FROM THE WORKER APP since
  // 2026-11-04, when the owner approved its notice copy
  // (docs/product/employer-sharing-consent-notice.md) — only ever paired with a notice
  // version in EMPLOYER_CONTACT_NOTICE_VERSIONS below.
  "employer_sharing",
  // Phase-2 WhatsApp invite funnel + re-engagement (ADR-0020). A SEPARATE, explicit
  // DPDP basis for messaging a worker over WhatsApp — the worker's phone leaves to a
  // third party (Meta), so this is DISTINCT from transactional `communication` (OTP).
  // A worker may have `communication` but NOT this, and is then never messaged
  // (fail-closed `MessagingConsentService`; recorded as `messaging.suppressed`).
  // Production WhatsApp opt-in / DPDP copy remains a human/legal launch gate.
  "whatsapp_messaging",
  // B5 — the referring AGENT/agency may see this worker's ACTIVITY (ADR-0022 portal).
  // A SEPARATE, explicit DPDP basis, and the narrowest one here: it authorises an
  // ENGAGEMENT view only — profile completeness, how many jobs he applied to, how many
  // times he was unlocked, when he was last active. It never authorises a name, a
  // phone, WHICH job, or WHICH employer, and it is DISTINCT from `employer_sharing`
  // (that discloses routed CONTACT to a paying party; this discloses nothing
  // contactable to anyone).
  //
  // WHY IT IS ITS OWN PURPOSE. The agent who referred a worker is not the worker's
  // employer and has no disclosure relationship with him — he was invited, often by
  // someone he knows. "Somebody who sent you a link can watch what you do on the app"
  // is exactly the kind of thing a person would want to be asked about separately, so
  // it is asked separately. The projection FAILS CLOSED on consents that do not carry
  // this string, which is why a version bump accompanies it: workers who consented
  // under 2026-06-01 never saw this sentence and are therefore never included.
  "agent_activity_visibility",
  // V9 — the voice profiling form records the worker's ANSWERS AS AUDIO and sends them to a
  // third-party ASR processor (Sarvam). A SEPARATE, explicit DPDP basis, and the reason it is
  // not folded into `profiling` is the same reason `whatsapp_messaging` is not folded into
  // `communication`: consenting to be profiled is consenting to ANSWER QUESTIONS, not to be
  // RECORDED. A worker's voice is biometric-adjacent, the recording leaves the platform to a
  // processor the worker has no relationship with, and under the 2026-08-07 owner ruling the
  // clip is retained INDEFINITELY (`retain_indefinitely`) rather than deleted after processing.
  // Each of those three is a thing a person would expect to be asked about on its own.
  //
  // FAIL-CLOSED AT THE AUDIO CHOKEPOINT, not at the interview. The voice form's `POST /answer`
  // carries BOTH spoken and typed answers, so gating the interview would deny the typed form to
  // a worker who simply declined recording — the opposite of what declining should mean. The
  // gate therefore sits on `VoiceController`'s three PROCESSING routes (mint upload URL, register
  // upload, enqueue transcription), which is the only way a clip can come into existence.
  //
  // No client requests this purpose yet, so the routes are closed to every worker until the DPDP
  // notice copy ships and workers actually opt in — the same dormant posture `employer_sharing`,
  // `whatsapp_messaging` and `agent_activity_visibility` already hold.
  "voice_processing",
  // E0 — the IN-APP RELAY (ADR/owner ruling docs/decisions/E0_RELAY_DECISION_2026-09.md §A,
  // signed 2026-09-07). `employer_sharing` authorises DISCLOSING a worker's routed contact
  // to a paying party; it does NOT authorise MESSAGING him over the resulting channel. Those
  // are two things a person would expect to be asked about separately, so they are asked
  // separately.
  //
  // WHY IT IS MINTED NOW, BEFORE THE NOTICE COPY OR ANY CLIENT WANTS IT — this is the part a
  // later session will want to re-litigate. The enum's commonest rule for splitting a purpose
  // is EGRESS TO A THIRD PARTY (`whatsapp_messaging` because the phone reaches Meta,
  // `voice_processing` because the clip reaches a processor). The in-app relay has NO egress,
  // so on that rule alone it would not have earned a split — but `agent_activity_visibility`
  // already splits on a non-egress rationale, and the DEADLINE is what decided it: no worker
  // holds `employer_sharing` today and E4 already owes a full re-consent, so this purpose
  // costs one sentence in copy that does not yet exist if it lands now, and a SECOND
  // re-consent over an already-opted-in base if it lands later. That is the `model_training`
  // decision taken deliberately a second time.
  //
  // Dormant on arrival, and that is the house pattern rather than an exception: a purpose no
  // client requests fails closed for every worker, so the relay routes stayed shut until E4's
  // notice copy shipped. That copy was APPROVED 2026-11-04
  // (docs/product/employer-sharing-consent-notice.md); the worker app now requests this purpose
  // together with `employer_sharing`, always at a version in EMPLOYER_CONTACT_NOTICE_VERSIONS.
  "employer_messaging",
] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

/**
 * The consent NOTICE version a client presents.
 *
 * DELIBERATELY NOT BUMPED for B5's `agent_activity_visibility` purpose (2026-07-31).
 * A version identifies the NOTICE TEXT a worker was actually shown, and that text has
 * not changed: the worker app still renders the 2026-06-01 screen, and the real DPDP
 * notice copy is outstanding owner/legal work. Bumping the version while the app shows
 * the old words would record, on every consent row, a claim about what the worker read
 * that is simply false — which is worse than the gap it would paper over.
 *
 * What makes B5 safe is the PURPOSE, not the version: the agency projection fails
 * closed on consents that do not carry `agent_activity_visibility`, and no client
 * requests that purpose yet. So the projection is empty until the notice ships and
 * workers actually opt in — the same posture `employer_sharing` and
 * `whatsapp_messaging` already hold.
 *
 * Bump this when the NOTICE COPY changes, together with the client that renders it.
 *
 * 2026-11-04 — BUMPED, with the copy: the owner approved the employer-sharing notice
 * (docs/product/employer-sharing-consent-notice.md, E4 items 6-7) and the worker app renders it
 * on the consent screen and the one-time prompt in the same change.
 *
 * 2026-11-19 — BUMPED, with the #2842 copy: first name and expected salary before paying; full
 * name, phone and the résumé after an unlock; a contact opens for good (ADR-0064 §3.8).
 */
export const CURRENT_CONSENT_VERSION = "2026-11-19" as const;

/** The two purposes the employer-sharing notice asks for — granted and withdrawn together. */
export const EMPLOYER_CONTACT_PURPOSES = [
  "employer_sharing",
  "employer_messaging",
] as const satisfies readonly ConsentPurpose[];

/**
 * The notice versions whose screen SHOWED the employer-sharing copy. A consent row may carry
 * an {@link EMPLOYER_CONTACT_PURPOSES} member only at one of these versions: recording
 * `employer_sharing` against an older notice would claim a worker agreed to a sentence he was
 * never shown (E4_BUILD, "copy first, version bump with it, purpose requested last"), and
 * consent rows are append-only, so the mistake could not be undone. Append a version here when
 * the employer copy is re-approved; never remove one (old rows stay valid).
 */
export const EMPLOYER_CONTACT_NOTICE_VERSIONS: readonly string[] = [
  "2026-11-04",
  // 2026-11-19 — the #2747 notice: first name and expected salary before paying; full name,
  // phone and the résumé after an unlock; a contact opens for good (#2842, ADR-0064 §3.8).
  "2026-11-19",
];

/**
 * #2747 (ADR-0064 §3.8) — the employer-sharing notice versions whose copy DESCRIBES the brief's
 * rules: his first name and expected salary shown BEFORE a company pays; his full name and phone
 * number on screen AFTER it opens him; and a contact that stays open for good. The 2026-11-04 notice
 * says the opposite ("naam, phone number aur photo nahi dikhta"; "14 din tak"; "poora naam … nahi"),
 * so a BadaBhai worker whose latest consent is on it keeps exactly those rules, whatever a
 * company's pilot switches say.
 *
 * The 2026-11-19 version is the notice that describes these rules; it is appended here AND to
 * {@link EMPLOYER_CONTACT_NOTICE_VERSIONS} in the same change as the worker app's copy (the rule
 * above). Never remove one. An actively linked RVM student is decided by the institute rule instead
 * (#2752: RVM's own consent line, brief 9).
 */
export const BRIEF_CONTACT_NOTICE_VERSIONS: readonly string[] = ["2026-11-19"];

// ---- Chat ----
/**
 * `active` → running. `ended` → the worker finished the interview. `abandoned` → the interview did
 * NOT finish and the system closed it: the idle sweep, after the worker stopped answering, or
 * (#1744) a worker's explicit redo superseding an early-finish leftover that had already become the
 * worker's confirmed profile — the same close, and the same end-state, the sweep would write.
 *
 * WHY `abandoned` IS ITS OWN VALUE rather than `ended` + a reason in
 * `conversation_state`. "What share of workers finish the interview?" is a funnel
 * question the product asks constantly, and it has to be answerable by a column filter
 * over a plain index — not a JSONB probe. Conflating the two would also make every
 * completion metric silently count drop-offs as successes.
 *
 * ADDITIVE AND MIGRATION-FREE: `chat_sessions.status` is plain `text` with no CHECK, and
 * every existing reader either compares against `"active"` or treats anything else as
 * over (`ChatService.postMessage` → `session_over`). A pre-existing row can never hold
 * this value, so no backfill.
 */
export const CHAT_SESSION_STATUSES = ["active", "ended", "abandoned"] as const;
export type ChatSessionStatus = (typeof CHAT_SESSION_STATUSES)[number];

export const MESSAGE_DIRECTIONS = ["inbound", "outbound"] as const;
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number];

export const MESSAGE_TYPES = ["text", "voice", "system"] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

// ---- Voice notes ----
export const VOICE_RETENTION_POLICIES = ["retain_indefinitely", "delete_after_processing"] as const;
export type VoiceRetentionPolicy = (typeof VOICE_RETENTION_POLICIES)[number];

// Tiers for the indefinitely-retained voice/transcript corpus (plan J2):
// hot (active), archive (cheap cold object storage), physical (offline/archival).
export const STORAGE_CLASSES = ["hot", "archive", "physical"] as const;
export type StorageClass = (typeof STORAGE_CLASSES)[number];

/** Hard limit for Phase 1 voice notes (seconds). Mirrored in event-schema/validators. */
export const MAX_VOICE_NOTE_SECONDS = 120;

/**
 * Hard limit for ONE ANSWER in the voice profiling form (seconds).
 *
 * Deliberately far below `MAX_VOICE_NOTE_SECONDS`, and the gap is load-bearing rather than
 * conservative: at or under 30s the Sarvam adapter takes its single synchronous call and never
 * enters the chunked path, which removes the multi-minute latency ceiling, the multi-chunk cost
 * reservation, and the chunk-seam redaction gap in one stroke. Raising this past the chunker's
 * threshold silently changes all three.
 *
 * `MAX_VOICE_NOTE_SECONDS` is unchanged and stays the contract limit for chat voice notes.
 */
export const MAX_PROFILING_ANSWER_SECONDS = 30;

// ---- Voice profiling form (the sequential Q&A surface) ----

/**
 * What happened to one recorded answer clip, from the CLIENT's point of view.
 *
 * Separate from `transcript_status` on purpose. "The clip reached storage" and "the clip became
 * text" fail independently and for different reasons, and collapsing them is how a worker's
 * answer disappears while the row still reads `completed`.
 */
export const VOICE_CAPTURE_STATUSES = ["recorded", "uploaded", "failed", "abandoned"] as const;
export type VoiceCaptureStatus = (typeof VOICE_CAPTURE_STATUSES)[number];

/** What happened to one recorded answer clip on the TRANSCRIPTION leg. */
export const VOICE_TRANSCRIPT_STATUSES = [
  "pending",
  "queued",
  "succeeded",
  "failed",
  "skipped",
] as const;
export type VoiceTranscriptStatus = (typeof VOICE_TRANSCRIPT_STATUSES)[number];

/**
 * How a projected profile value was arrived at.
 *
 * ONE DEFINITION, because this set is written by the projector, stored on `worker_attributes`, and
 * read back by anyone auditing what a model contributed. Three copies of a provenance vocabulary is
 * three chances for "the LLM wrote this" to stop meaning the same thing in the three places it is
 * checked. `answer-map-projector.ts` re-exports this rather than restating it.
 */
export const PROFILE_VALUE_SOURCES = ["answer_map", "llm_parse"] as const;
export type ProfileValueSource = (typeof PROFILE_VALUE_SOURCES)[number];

/**
 * The storage shape of a `target_kind: "attribute"` answer.
 *
 * NOT the same axis as `answer_type`. Eight answer types collapse into four storage kinds, because
 * what a column needs to know is how to hold the value and how to compare it — a `single_select`
 * and a `city` are both one string to Postgres, and only `multi_select` genuinely needs a list.
 * Keeping the two vocabularies separate is what stops a new answer type from forcing a migration.
 */
export const ATTRIBUTE_VALUE_KINDS = ["boolean", "number", "text", "text_list", "json"] as const;
export type AttributeValueKind = (typeof ATTRIBUTE_VALUE_KINDS)[number];

// ---- AI jobs ----
export const AI_JOB_TYPES = [
  "pseudonymization",
  "transcription",
  "profile_extraction",
  "resume_generation",
] as const;
export type AiJobType = (typeof AI_JOB_TYPES)[number];

export const AI_JOB_STATUSES = ["queued", "running", "completed", "failed"] as const;
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];

// ---- Job postings (ADR-0012: ops-created, vacancy-banded, stored-only) ----
// Vacancy is captured as a BAND (text), deliberately not an integer count.
export const VACANCY_BANDS = ["1", "2-5", "6-10", "11-25", "25+"] as const;
export type VacancyBand = (typeof VACANCY_BANDS)[number];

/**
 * `suspended` (ADR-0037) is a SYSTEM state, not a poster state. Nothing a payer or an ops
 * user can send sets it: it is written only by the payer-suspension cascade and cleared
 * only by the reinstatement cascade. Every request DTO that accepts a status pins its own
 * literal set (`z.literal("open")` on PATCH, an explicit `z.enum([...])` on the list
 * filter) rather than deriving from this const, so widening here cannot widen an input.
 *
 * It sits between `paused` and `closed` in meaning — invisible like `closed`, reversible
 * like `paused` — and is deliberately NOT modelled as `closed`, which is terminal and would
 * make a suspension unrecoverable.
 */
export const JOB_POSTING_STATUSES = ["draft", "open", "paused", "suspended", "closed"] as const;
export type JobPostingStatus = (typeof JOB_POSTING_STATUSES)[number];

// Ops-set trust review of a posting (the "Verified job" badge the worker sees).
// `unverified` is the default until ops reviews; `rejected` is a reviewed-and-declined
// posting (kept distinct from `unverified` so re-review is deliberate, not implicit).
export const JOB_POSTING_VERIFICATION_STATUSES = ["unverified", "verified", "rejected"] as const;
export type JobPostingVerificationStatus = (typeof JOB_POSTING_VERIFICATION_STATUSES)[number];

// ---- Languages (initial supported set for blue/grey-collar India) ----
export const LANGUAGE_CODES = [
  "en",
  "hi",
  "bn",
  "te",
  "ta",
  "mr",
  "gu",
  "kn",
  "ml",
  "pa",
  "or",
  "as",
] as const;
export type LanguageCode = (typeof LANGUAGE_CODES)[number];

// ---- Worker app feedback (#997) ----

/**
 * The coarse, OPTIONAL tag a worker may put on their in-app feedback.
 *
 * It lives here rather than in any one consumer because THREE layers pin the same closed set
 * and a fourth private copy is exactly how they drift: the `worker_feedback_category_chk`
 * CHECK constraint (packages/db), the `feedback.submitted` payload (packages/event-schema),
 * and the request DTO (apps/api). The wire tokens are already SHIPPED in the worker app
 * (`FeedbackCategory.wire`) — they are frozen, and renaming one here would silently reject a
 * released client.
 */
export const WORKER_FEEDBACK_CATEGORIES = ["suggestion", "problem", "other"] as const;
export type WorkerFeedbackCategory = (typeof WORKER_FEEDBACK_CATEGORIES)[number];

/**
 * Server-side ceiling on one feedback message, in characters.
 *
 * The worker app deliberately imposes NO client cap ("never boxed in"), so this is the ONLY
 * bound that exists on worker-authored text. 4000 is generous for a complaint typed on a
 * phone and small enough that the endpoint cannot be used as free blob storage. Pinned at the
 * database too (`worker_feedback_message_len_chk`), because a DTO is the first line of
 * defence and not the last — a backfill or an ops script never passes through zod.
 */
export const WORKER_FEEDBACK_MESSAGE_MAX = 4000;

/**
 * Ceiling on the `x-app-build` header value (#966).
 *
 * By contract it is a commit SHA or a build number, but it arrives from an UNTRUSTED client,
 * so it is bounded and charset-restricted before it is stored or evented. It is telemetry:
 * a malformed stamp is discarded, never a reason to reject the worker's feedback.
 */
export const WORKER_FEEDBACK_APP_BUILD_MAX = 64;

/**
 * Ceiling on the SCREEN CONTEXT stored with a feedback row, in characters.
 *
 * ⚠ THIS IS NO LONGER THE OPERATIVE LIMIT, and reading it as one is the mistake this note
 * exists to prevent. The stored value is a member of {@link WORKER_APP_SCREEN_TEMPLATES} —
 * `resolveScreenTemplate` returns a constant from that table or `null`, never a value derived
 * from the caller's bytes — so the longest thing that can reach the column is the longest
 * template (`/profile/settings/devices`, 25 characters). 128 is now a DATABASE-LEVEL BACKSTOP
 * against a writer that bypasses the resolver entirely (a backfill, an ops script), and a cheap
 * pre-split DoS bound at the request edge (`raw.length > MAX * 10`).
 *
 * Pinned at the database too (`worker_feedback_screen_context_len_chk`), because SQL cannot
 * import and nothing else stops the constant and the CHECK drifting apart —
 * `worker-feedback-schema.test.ts` asserts the two are equal, exactly as it does for the other
 * two bounds. See the note on that CHECK in `schema/feedback.ts` for why the constraint stayed a
 * LENGTH bound rather than being tightened to pin membership.
 */
export const WORKER_FEEDBACK_SCREEN_MAX = 128;

/**
 * How many images a worker may attach to ONE feedback submission (#1191).
 *
 * THREE, and the number is the SHIPPED CLIENT'S — the Flutter picker stops offering the camera
 * at three, so this is the server restating a limit that already exists rather than inventing
 * one. It lives here because three layers pin it and a private copy in any of them is how they
 * drift: the request DTO's `.max()` (apps/api), the admin projection that mints one signed URL
 * per stored path (apps/api/src/admin), and the worker app's own picker.
 *
 * DELIBERATELY NOT PINNED AT THE DATABASE, unlike every other bound on this table (`message`,
 * `app_build`, `screen_context`). A jsonb CHECK counting array elements would make raising the
 * cap a MIGRATION that has to land before the code accepting a fourth image — and get that
 * order wrong and the INSERT is a 23514 inside the same transaction as the event, costing the
 * worker the paragraph they typed. Migration 0081's header already ruled that a column of this
 * kind must never be able to do that. The control that actually matters on this field is the
 * per-path ownership regex in `FeedbackService`, which is not a bound at all.
 */
export const WORKER_FEEDBACK_ATTACHMENTS_MAX = 3;

/**
 * Ceiling on ONE stored attachment path, in characters.
 *
 * A generous bound on a value the SERVER minted: the real key is
 * `feedback-attachments/<uuid>/<uuid>.jpg` — 78 characters, fixed — so nothing honest comes near
 * this. It exists because the path arrives BACK from the client on the submit call and is
 * untrusted at that moment: bounding it before the ownership regex runs is what keeps a megabyte
 * of caller-chosen bytes from being handed to a `RegExp.test` at all.
 */
export const WORKER_FEEDBACK_ATTACHMENT_PATH_MAX = 512;

/**
 * The object-key PREFIX every feedback attachment lives under in the private attachments bucket:
 * `feedback-attachments/<workerId>/<uuid>.jpg`.
 *
 * ONE CONSTANT BECAUSE TWO PLACES MUST AGREE OR THE FEATURE IS AN IDOR. The mint builds the key
 * from it and the submit route's ownership regex re-derives the same shape from it. Had those
 * two strings been written out twice and drifted, one direction is loud and harmless (every
 * honest submission 400s) and the other is silent and the whole control (the regex stops
 * anchoring on the prefix the mint actually uses). Kept beside the worker-scoped `photos/`
 * precedent it copies (ADR-0032).
 */
export const WORKER_FEEDBACK_ATTACHMENT_PREFIX = "feedback-attachments";

/**
 * The object-key PREFIX every uploaded résumé lives under in the private uploads bucket:
 * `resume-uploads/<workerId>/<uuid>.<pdf|docx|jpg|png>` (ADR-0041).
 *
 * ONE CONSTANT BECAUSE THREE PLACES MUST AGREE, and one of the three is an erasure. The mint
 * builds the key from it, the confirm route's ownership regex re-derives the same shape from
 * it, and `AccountDeletionService` sweeps the prefix built from it.
 *
 * The first two drifting apart is the IDOR the feedback constant above describes. The THIRD is
 * worse, and it is the reason this is a constant rather than three literals: a sweep prefix that
 * no longer matches the mint deletes nothing and reports a successful erasure. Ruling D6 retains
 * these objects permanently, so that sweep is the ONLY erasure path this feature has — a drifted
 * copy would not degrade DSAR coverage, it would end it, silently, while still logging success.
 */
export const WORKER_RESUME_UPLOAD_PREFIX = "resume-uploads";

/**
 * The object-key PREFIX every portfolio media object lives under in the private portfolio bucket:
 * `portfolio/<workerId>/<uuid>.<jpg|png|webp|mp4|mov>` (ADR-0042 D9 / Layer A (e), migration 0113).
 *
 * ONE CONSTANT BECAUSE THREE PLACES MUST AGREE, and one of the three is an erasure. The mint
 * (`WorkerPortfolioService.createUploadUrl`) builds the key from it, the register step's ownership
 * check (`portfolioKeyBelongsTo`) re-derives the same shape from it, and
 * `AccountDeletionService` sweeps the prefix built from it.
 *
 * The first two drifting apart is the IDOR the feedback constant above describes. The THIRD is
 * the reason this is a constant rather than three literals: a sweep prefix that no longer matches
 * the mint deletes nothing and reports a successful erasure. Until #1548 landed this sweep did not
 * exist at all, which is why the bucket was documented as do-not-arm until it did.
 */
export const WORKER_PORTFOLIO_PREFIX = "portfolio";

/**
 * EVERY SCREEN THE WORKER APP HAS. The closed set a `screen_context` may be drawn from.
 *
 * ── WHY A TABLE AND NOT A PATTERN ────────────────────────────────────────────────────────
 * `screen_context` arrives from an UNTRUSTED client and lands in three places CLAUDE.md §2
 * forbids personal data from reaching: the `feedback.submitted` event, the API log line, and the
 * admin screen. The previous design SANITIZED — it substituted id-SHAPED runs (uuids, long hex,
 * long digit runs) with `:id` and stored what was left. That is a DENYLIST, and a denylist over
 * attacker-chosen text cannot make a §2 guarantee. It was measured failing twice:
 *
 *     /jobs/id-6f2c04e0-4f89-41d3-9a0c-0305e82c3301/apply   passed verbatim (v1, whole-segment)
 *     /w/9876543210-ravi                                    passed verbatim (v1, whole-segment)
 *     /u/dGVzdEBleGFtcGxlLmNvbQ                             passed verbatim (v2 — base64url of
 *                                                           an email address; neither hex nor
 *                                                           digits, so no id shape sees it)
 *     /x/AKIAIOSFODNN7EXAMPLE                               passed verbatim (v2)
 *
 * An ALLOWLIST inverts the burden. The worker app's route table is FINITE and KNOWN, so the
 * server can match against it and return ITS OWN CONSTANT. What reaches the column, the event
 * and the log is then a literal from this array — no client-supplied byte can land in a §2 sink,
 * whatever the caller sent. That is a proof rather than a heuristic, and it is the whole reason
 * this array exists.
 *
 * ── WHERE IT COMES FROM ──────────────────────────────────────────────────────────────────
 * Re-derived from `apps/worker-app/lib/router.dart` — the `Routes` class constants plus the one
 * inline `GoRoute(path: '/i/:code')`. `screen-template-table.contract.test.ts` in apps/api reads
 * that Dart file and fails when the app declares a route this table does not resolve, so the
 * divergence this design's failure mode depends on (the app adds a screen, the server reports
 * `null` for it forever, nobody notices) reddens CI in the PR that causes it.
 *
 * ⚠ `:id` IS A WILDCARD POSITION, NOT A CLAIM ABOUT THE VALUE. It matches any single non-empty
 * segment, and only three routes have one: the referral code, the job id, and the interview-kit
 * trade key. The trade key is not an identifier and is still collapsed to `:id`, because the
 * point is not "hide the ids" — it is that NOTHING from the caller is echoed back.
 *
 * ⚠ ORDER IS IRRELEVANT AND MUST STAY SO. The three dynamic templates have disjoint literal
 * prefixes (`/i`, `/jobs/detail`, `/profile/kit/detail`), so at most one template can match any
 * input; `screen-context.test.ts` pins that no input resolves ambiguously.
 *
 * Frozen because it is a security boundary: a consumer that pushed onto it would widen the set
 * of values allowed onto the event spine at runtime.
 */
export const WORKER_APP_SCREEN_TEMPLATES = Object.freeze([
  // --- Onboarding and auth (top-level, no bottom nav) ---
  "/", // Routes.splash
  "/login", // Routes.phoneLogin
  "/otp", // Routes.otpVerify
  "/pin", // Routes.pin
  "/pin/set", // Routes.setPin
  "/pin/forgot", // Routes.forgotPin
  "/consent", // Routes.consent
  "/suspended", // Routes.suspended (#2687 — suspended account + DPDP exits)
  "/name", // Routes.name
  "/invite", // Routes.invite
  "/chat", // Routes.chatProfiling
  "/voice", // Routes.voiceNote
  "/profiling", // Routes.profilePreview
  "/building", // Routes.building
  // #1296's post-interview finishing form. Added here in R10 rather than with the screen,
  // because that PR touched only `apps/worker-app` and the CI path filter therefore never ran
  // the Node job that owns this contract — a green check on a suite that did not run. The first
  // build to merge main into an api-touching branch caught it.
  "/finishing", // Routes.finishing
  // The CNC-turner trade form (#1341). Added here rather than with the screen for EXACTLY the
  // reason recorded three lines up, which has now happened a second time: that PR touched only
  // `apps/worker-app`, the CI path filter skipped the Node job that owns this contract, and the
  // route landed on main with a green check on a suite that never ran. It was caught by the
  // first api-touching branch to merge main — the same way, one release later.
  // #1687 — the worker's own resume history, pushed from the Profile tab.
  "/profile/resumes", // Routes.resumeHistory
  "/trade-form", // Routes.tradeForm
  // #1698 — the tier chooser ("Kitna time de sakte hain?"), between the form
  // handover and the first form question. Listed here for the same reason the
  // comment above records: a worker-app-only PR does not run the Node job that
  // owns this contract, so a route added without its entry lands green and
  // breaks the first api-touching merge afterwards.
  "/trade-form/tier", // Routes.tierChoice
  "/alerts", // Routes.alerts
  // Relay inbox (E0, FE #1628) — the worker's threads list and one thread.
  "/inbox", // Routes.inbox
  "/inbox/:id", // GoRoute(path: '/inbox/:unlockId')
  "/feedback", // Routes.feedback
  // 2026-11-04 — the employer-sharing notice prompt: shown once to an existing worker on app
  // open, and pushed from the Settings switch's ON direction.
  "/employer-sharing", // Routes.employerSharing
  // #3126 — the RVM student's consent to move his Campus profile into BadaBhai, opened from the
  // Campus move invitation. Top-level, no bottom nav, and never part of onboarding.
  "/student-move-consent", // Routes.studentMoveConsent
  // The referral deep link. Declared inline in the route tree rather than as a `Routes`
  // constant, because nothing in the app navigates to it — the platform delivers it.
  "/i/:id", // GoRoute(path: '/i/:code')
  // --- Shell branches (persistent bottom nav) and their sub-routes ---
  "/jobs", // Routes.jobs
  "/jobs/search", // Routes.jobSearch
  // #3120 — the greyed Campus-only cards, pushed full-screen from the Jobs header.
  "/jobs/campus-only", // Routes.campusOnlyJobs
  "/jobs/detail/:id", // Routes.jobDetail + '/<jobId>'
  "/resume", // Routes.resume
  "/resume/edit", // Routes.resumeEdit
  // Extracted-profile review + correction surface (worker-app #1595, §8.4).
  "/resume/review", // Routes.extractedReview
  "/resume-upload", // Routes.resumeUpload
  "/bada-bhai", // Routes.badaBhai
  "/profile", // Routes.profile
  "/profile/applied", // Routes.appliedJobs
  // #3294 — one Campus application's online interview, pushed from the
  // applied-jobs interview card. The id is the application id, never a job id.
  "/profile/applied/interview/:id", // Routes.appliedInterview + '/<applicationId>'
  // Layer A profile surfaces (ADR-0042 D9, issue #1545) — the Profile-edit
  // screen pushed from the Profile tab.
  "/profile/edit", // Routes.profileEdit
  // E4 (worker-app #1828) — the worker's match-skill toggles + clear-all,
  // pushed full-screen from the Profile tab.
  "/profile/match-skills", // Routes.matchSkills
  "/profile/kit", // Routes.kit
  "/profile/kit/detail/:id", // Routes.kitDetail + '/<tradeKey>'
  "/profile/settings", // Routes.settings
  "/profile/settings/devices", // Routes.devices
  // The #1429 state→city demo picker USED TO SIT HERE. It was a preview standing in for a backend
  // dataset that has since shipped (#1437 state-tags the gazetteer and serves a state list), so the
  // real cascade now lives on the trade form's preferred-cities page and the Settings preview —
  // route, screen and this entry — is gone. Removing it here is not optional: the contract asserts
  // this list and `router.dart`'s route count are equal, so the two move together or CI reddens.
  //
  // THE BROKEN GATE THAT ENTRY RECORDED IS STILL BROKEN, and is kept here because it outlives the
  // route that surfaced it three times: this contract is owned by a Node job that is path-filtered
  // OFF the PRs most likely to violate it (worker-app-only changes), so the check is structurally
  // absent exactly when it is needed. Raised for the CI owner: the Node job should not be
  // path-filtered out when `apps/worker-app/lib/router.dart` changes.
] as const);

/** One screen of the worker app. The ONLY non-null shape `screen_context` can hold. */
export type WorkerAppScreenTemplate = (typeof WORKER_APP_SCREEN_TEMPLATES)[number];

/**
 * Membership as a lookup. Built once — the resolver runs on the request path of a worker's
 * feedback, and `Array.includes` over the table on every call would be a linear scan for the
 * common case (a static route, which is 25 of the 28).
 */
const WORKER_APP_SCREEN_TEMPLATE_SET: ReadonlySet<string> = new Set(WORKER_APP_SCREEN_TEMPLATES);

/**
 * Whether a value is one of the app's screens.
 *
 * A TYPE GUARD ON PURPOSE. It is what lets `FeedbackSubmittedPayload` narrow, and what makes
 * "this string came from the table" a fact the compiler carries rather than a comment.
 */
export function isWorkerAppScreenTemplate(value: unknown): value is WorkerAppScreenTemplate {
  return typeof value === "string" && WORKER_APP_SCREEN_TEMPLATE_SET.has(value);
}

/**
 * EVERY TRADE FORM THE PLATFORM DECLARES — the closed set behind `form_kind` on the spine.
 *
 * ═══ WHY IT LIVES HERE AND NOT WHERE THE AUTHORITY IS ═══
 *
 * The authority is `ROLE_FORM_DESCRIPTORS` in `apps/api/src/profiling/roles/` — one descriptor per
 * role, from which the router's routes, the offers, the résumé maps and the conflict vocabulary
 * are all derived. `packages/event-schema` cannot import from an app: the dependency runs the
 * other way and must keep doing so, because an event contract has to be readable by a consumer
 * that has never seen the API.
 *
 * So the SET sits in the one package both sides already depend on, exactly as
 * {@link WORKER_APP_SCREEN_TEMPLATES} does for the Flutter route table — `payloads.ts` builds its
 * `z.enum` from this, `role-registry.ts` asserts every declared role kind appears in it, and there
 * is one list rather than two that can disagree.
 *
 * ═══ IT COVERS DECLARED ROLES, NOT ENABLED ONES ═══
 *
 * A role is DECLARED before its form is enabled — it contributes veto vocabulary to the router
 * while its pack is still being authored. Listing only the enabled ones would mean this had to be
 * edited in the same commit that flips `formEnabled`, which is precisely the edit that gets
 * forgotten: the TypeScript type widens, the zod enum does not, `emit` throws,
 * `recordFormHandoff` swallows it, and the handover goes invisible for the trade just launched.
 *
 * ═══ WIDENING IS ADDITIVE. NARROWING IS NOT ═══
 *
 * Adding a value leaves every historical payload valid and every consumer switching on `form_kind`
 * working — it gains a case. REMOVING one is the breaking change, and needs a v2 payload beside
 * the v1 rather than an edit in place.
 *
 * Frozen for the same reason the screen table is: a consumer that pushed onto it would widen the
 * set of values allowed onto the event spine at runtime.
 */
export const TRADE_FORM_KINDS_ALL = Object.freeze([
  "cnc_turner", // qp_cnc_turning — the first form-first trade, enabled
  "vmc_milling", // qp_vmc_milling — declared; pack and résumé map already shipped
  "cnc_grinding", // declared
  "cam_programmer", // qp_cam_programming — enabled in Batch 1; a desk role in the `design` cluster
  "cad_draughtsman", // qp_cad_drafting — enabled in Batch 1; the fresher-first drawing-office role

  // ── BATCH 2 — metal fabrication, assembly & maintenance (declared; forms follow per cluster) ──
  "conventional_machinist", // qp_conventional_machining — `machining`; shares "lathe" with turning
  "tool_die_maker", // qp_tool_die_making — `machining`; the tool room, vetoed against mould making
  "welder", // qp_welding_trade — `fabrication`
  "sheet_metal_worker", // qp_sheet_metal_fab — `fabrication`
  "press_operator", // qp_press_operation — `fabrication`; die setting overlaps the tool room
  "painter_coating", // qp_powder_coating — `fabrication`
  "fitter", // qp_fitter — `maintenance`
  "maintenance_technician", // qp_maintenance_tech — `maintenance`
  "industrial_electrician", // qp_industrial_electrician — `maintenance`
  "assembly_line_worker", // qp_assembly_line — `production`
  "quality_inspector", // qp_quality_inspection — `production`

  // ── BATCH 3 — plastics & rubber (declared for their VOCABULARY, so Batch 2's vetoes are whole) ──
  "injection_moulding_operator", // qp_injection_moulding — `polymer`
  "mould_die_maker", // qp_mould_making — `polymer`; the cross-cluster rival of `tool_die_maker`
  "blow_moulding_operator", // qp_blow_moulding — `polymer`
  "rubber_moulding_operator", // qp_rubber_moulding — `polymer`
  "plastic_process_technician", // qp_plastic_process — `polymer`

  // ── TRACK A #4 — 3D CAD Designer (CEO Launch Plan Pack v1, sheet 4) ──
  "cad_designer_3d", // qp_cad_design_3d — `design`; formless, like the polymer batch

  // ── PHASE 2 #6 — PLC / Automation Technician (CEO Launch Plan Pack v1, sheet 14) ──
  "plc_automation_technician", // qp_plc_automation — `maintenance`; formless, like 3D

  // ── PHASE 2 #7 — EDM / Wire-cut Operator (CEO Launch Plan Pack v1, sheet 16) ──
  "edm_wirecut_operator", // qp_edm_wirecut — `machining`; formless, like PLC

  // ── PHASE 2 #8 — Heat-Treatment Technician (CEO Launch Plan Pack v1, sheet 17) ──
  "heat_treatment_technician", // qp_heat_treatment — `fabrication`; formless, like EDM

  // ── PHASE 2 #10 — Production Supervisor (CEO Launch Plan Pack v1, sheet 23) ──
  "production_supervisor", // qp_production_supervisor — `production`; formless, cross-trade

  // ── PHASE 2 #11 — Foundry / Forging Operator (CEO Launch Plan Pack v1, sheet 19) ──
  "foundry_forging_operator", // qp_foundry_forging — `fabrication`; formless, like heat treatment

  // ══ CEO PACK v2 — the 36 declared trades of the 60-trade catalogue (#2999) ══
  // Declared before their forms exist, the house pattern. The v1 kinds above keep
  // their keys; these append, so no stored row or event payload can lose its role.
  "gear_cutting_operator", // T18 — Wave 2
  "boring_machine_operator", // T19 — Wave 2
  "spm_finishing_operator", // T20 — Wave 2
  "cnc_router_operator", // T21 — Wave 1
  "fabricator", // T22 — Wave 2
  "tube_bending_operator", // T23 — Wave 2
  "foundry_operator", // T24 — Wave 1
  "die_casting_operator", // T25 — Wave 1
  "forging_operator", // T26 — Wave 1
  "plating_operator", // T28 — Wave 2
  "plastic_extrusion_operator", // T31 — Wave 2
  "cmm_operator", // T33 — Wave 1
  "ndt_technician", // T34 — Wave 2
  "calibration_technician", // T35 — Wave 2
  "material_lab_technician", // T36 — Wave 2
  "quality_engineer", // T37 — Wave 1
  "robot_operator_programmer", // T39 — Wave 2
  "instrumentation_technician", // T40 — Wave 2
  "hvac_rac_technician", // T41 — Wave 2
  "utility_operator", // T42 — Wave 2
  "maintenance_engineer", // T43 — Wave 1
  "service_engineer", // T44 — Wave 3
  "production_engineer", // T46 — Wave 1
  "process_engineer", // T47 — Wave 1
  "npd_engineer", // T48 — Wave 1
  "safety_officer", // T49 — Wave 3
  "project_site_engineer", // T50 — Wave 3
  "technical_sales_engineer", // T51 — Wave 3
  "ppc_engineer", // T52 — Wave 1
  "store_keeper", // T53 — Wave 3
  "purchase_engineer", // T54 — Wave 1
  "dispatch_logistics_executive", // T55 — Wave 3
  "forklift_operator", // T56 — Wave 2
  "crane_operator", // T57 — Wave 2
  "cae_analyst", // T59 — Wave 3
  "piping_designer", // T60 — Wave 3
  // Issue #3278 — civil/structural and architecture design trades.
  "civil_structural_designer", // T61 — Civil / Structural Designer
  "architectural_designer", // T62 — Architectural / Interior Designer
] as const);

export type TradeFormKindName = (typeof TRADE_FORM_KINDS_ALL)[number];

const TRADE_FORM_KIND_SET: ReadonlySet<string> = new Set(TRADE_FORM_KINDS_ALL);

/** Whether a value is one of the 63 DECLARED role kinds. A type guard, like the others here. */
export function isTradeFormKindName(value: unknown): value is TradeFormKindName {
  return typeof value === "string" && TRADE_FORM_KIND_SET.has(value);
}

// ---- Job-posting role (migration 0131) ----
//
// HERE FOR THE SAME REASON AS THE SETS BELOW: `packages/db` spells the 63 kinds into
// `job_postings_role_kind_chk` / `jobs_role_kind_chk`, `packages/event-schema` puts `role_kind` on
// `job.created` / `job_posting.created`, `apps/api` validates the posting routes by it, and the web
// clients render the picker and the preview from the labels below. Declared once so none can drift.
//
// DISPLAY / CLASSIFICATION ONLY (ADR-0036 addendum 2026-09-29). A posting's `role_kind` is what the
// payer picked from this list; it is NEVER a match or rank input — `match_skill_ids` stays the only
// thing a posting is matched on — and it appears on NO worker read in this phase (ADR-0024 addendum
// 2026-09-29, #1823).

/**
 * The nine role FAMILIES the picker groups the 63 kinds under — the same nine the API's
 * `ROLE_CLUSTERS` (`apps/api/src/profiling/roles/role-form-descriptor.ts`) veto within, in the same
 * order. The API's parity test asserts the two agree, so a tenth cluster turns it red until this
 * list learns it.
 */
export const JOB_ROLE_FAMILIES = Object.freeze([
  "machining",
  "design",
  "fabrication",
  "maintenance",
  "production",
  "polymer",
  "quality_lab",
  "engineering_desk",
  "supply_chain",
] as const);
export type JobRoleFamily = (typeof JOB_ROLE_FAMILIES)[number];

/** A family's heading in a grouped role picker. Plain English, PII-free, closed. */
export const JOB_ROLE_FAMILY_LABELS: Readonly<Record<JobRoleFamily, string>> = Object.freeze({
  machining: "Machining",
  design: "Design & Programming",
  fabrication: "Fabrication",
  maintenance: "Maintenance",
  production: "Production & Quality",
  polymer: "Plastics & Rubber",
  // CEO pack v2 — the three conflict scopes the desk and quality trades need (#2999).
  quality_lab: "Quality & Metrology",
  engineering_desk: "Engineering & Desk",
  supply_chain: "Supply Chain",
} satisfies Record<JobRoleFamily, string>);

/** How one role kind reads on a job posting, and which family it is grouped under. */
export interface JobRoleLabel {
  readonly label: string;
  readonly family: JobRoleFamily;
}

/**
 * THE ROLE A POSTING NAMES, as a person reads it — one entry per declared kind.
 *
 * `label` IS the role descriptor's `displayName` (the name the résumé sheet and the handover card
 * print), and `family` IS its `cluster`. They are COPIED here, not imported, because the
 * descriptors live in `apps/api` and a package cannot import from an app; the API's
 * `job-role-labels.parity.test.ts` asserts label === displayName and family === cluster for every
 * kind, so an edit to either side alone turns it red.
 *
 * EXHAUSTIVE AT COMPILE TIME: a `Record` over {@link TradeFormKindName}, so a 64th declared kind
 * does not type-check until it has a label here. Deliberately carries no `formEnabled`: whether a
 * worker-side FORM exists says nothing about whether an employer may post the role, and all 63 are
 * postable by owner ruling.
 */
export const JOB_ROLE_LABELS: Readonly<Record<TradeFormKindName, JobRoleLabel>> = Object.freeze({
  cnc_turner: { label: "CNC Turner", family: "machining" },
  vmc_milling: { label: "CNC Machining Centre Operator", family: "machining" },
  cnc_grinding: { label: "CNC Grinding Operator", family: "machining" },
  conventional_machinist: { label: "Conventional Machinist", family: "machining" },
  tool_die_maker: { label: "Tool & Die Maker", family: "machining" },
  cam_programmer: { label: "CAM Programmer", family: "design" },
  cad_draughtsman: { label: "CAD Designer / Draughtsman", family: "design" },
  welder: { label: "Welder", family: "fabrication" },
  sheet_metal_worker: { label: "Sheet Metal Worker", family: "fabrication" },
  // Phase 2 #3 (CEO Launch Plan Pack v1, sheet 18): display name is
  // "Press-shop Operator"; the key does not change.
  press_operator: { label: "Press-shop Operator", family: "fabrication" },
  // Phase 2 #4 (CEO Launch Plan Pack v1, sheet 20): plating joins the trade's
  // name; the key does not change.
  painter_coating: { label: "Painter / Powder Coating / Plating", family: "fabrication" },
  fitter: { label: "Fitter", family: "maintenance" },
  maintenance_technician: { label: "Maintenance Technician", family: "maintenance" },
  industrial_electrician: { label: "Industrial Electrician", family: "maintenance" },
  // Track B #6 (CEO Launch Plan Pack v1, sheet 11): display name is
  // "Assembly Technician"; the key does not change.
  assembly_line_worker: { label: "Assembly Technician", family: "production" },
  quality_inspector: { label: "Quality Inspector / QC", family: "production" },
  injection_moulding_operator: { label: "Injection Moulding Operator", family: "polymer" },
  mould_die_maker: { label: "Mould / Die Maker (Plastics)", family: "polymer" },
  blow_moulding_operator: { label: "Blow Moulding Operator", family: "polymer" },
  rubber_moulding_operator: { label: "Rubber Moulding Operator", family: "polymer" },
  plastic_process_technician: { label: "Plastic Process / Quality Technician", family: "polymer" },
  cad_designer_3d: { label: "3D CAD Designer", family: "design" },
  // Phase 2 #6 (CEO Launch Plan Pack v1, sheet 14).
  plc_automation_technician: { label: "PLC / Automation Technician", family: "maintenance" },
  // Phase 2 #7 (CEO Launch Plan Pack v1, sheet 16).
  edm_wirecut_operator: { label: "EDM / Wire-cut Operator", family: "machining" },
  // Phase 2 #8 (CEO Launch Plan Pack v1, sheet 17).
  heat_treatment_technician: { label: "Heat-Treatment Technician", family: "fabrication" },
  // Phase 2 #10 (CEO Launch Plan Pack v1, sheet 23).
  production_supervisor: { label: "Production Supervisor", family: "production" },
  // Phase 2 #11 (CEO Launch Plan Pack v1, sheet 19).
  foundry_forging_operator: { label: "Foundry / Forging Operator", family: "fabrication" },

  // ══ CEO pack v2 — the 36 declared trades (#2999) ═══════════════════════════
  // Labels are the sheet titles; the family is the conflict scope, not the department.
  gear_cutting_operator: { label: "Gear Cutting Operator", family: "machining" },
  boring_machine_operator: { label: "Boring Machine Operator (HBM)", family: "machining" },
  spm_finishing_operator: { label: "Honing / Broaching / SPM Operator", family: "machining" },
  cnc_router_operator: { label: "CNC Router / Engraving Operator (ArtCAM)", family: "machining" },
  fabricator: { label: "Fabricator / Structural Fitter", family: "fabrication" },
  tube_bending_operator: { label: "Tube Bending / Roll Forming Operator", family: "fabrication" },
  foundry_operator: { label: "Foundry / Casting Operator", family: "fabrication" },
  die_casting_operator: { label: "Die Casting Operator (PDC / GDC)", family: "fabrication" },
  forging_operator: { label: "Forging Operator", family: "fabrication" },
  plating_operator: { label: "Plating / Surface Treatment Operator", family: "fabrication" },
  plastic_extrusion_operator: { label: "Plastic Extrusion Operator", family: "polymer" },
  cmm_operator: { label: "CMM Operator / Programmer", family: "quality_lab" },
  ndt_technician: { label: "NDT Technician", family: "quality_lab" },
  calibration_technician: {
    label: "Calibration / Metrology Lab Technician",
    family: "quality_lab",
  },
  material_lab_technician: {
    label: "Material Testing / Met Lab Technician",
    family: "quality_lab",
  },
  quality_engineer: { label: "Quality Engineer (QA / QC / SQA)", family: "engineering_desk" },
  robot_operator_programmer: { label: "Robot Operator / Programmer", family: "maintenance" },
  instrumentation_technician: { label: "Instrumentation Technician", family: "maintenance" },
  hvac_rac_technician: { label: "Refrigeration & AC (HVAC) Technician", family: "maintenance" },
  utility_operator: {
    label: "Utility Operator (Boiler / Compressor / DG / ETP)",
    family: "maintenance",
  },
  maintenance_engineer: { label: "Maintenance Engineer", family: "engineering_desk" },
  service_engineer: {
    label: "Service Engineer (Field / Machine Service)",
    family: "engineering_desk",
  },
  production_engineer: { label: "Production Engineer", family: "engineering_desk" },
  process_engineer: { label: "Process / Manufacturing Engineer", family: "engineering_desk" },
  npd_engineer: { label: "NPD / Development Engineer", family: "engineering_desk" },
  safety_officer: { label: "Safety / EHS Officer", family: "engineering_desk" },
  project_site_engineer: {
    label: "Project / Site Engineer (Mechanical)",
    family: "engineering_desk",
  },
  technical_sales_engineer: {
    label: "Technical Sales / Application Engineer",
    family: "engineering_desk",
  },
  ppc_engineer: { label: "PPC / Production Planning Engineer", family: "engineering_desk" },
  store_keeper: { label: "Store Keeper / Stores Executive", family: "supply_chain" },
  purchase_engineer: {
    label: "Purchase / Vendor Development Engineer",
    family: "engineering_desk",
  },
  dispatch_logistics_executive: {
    label: "Dispatch / Logistics Executive",
    family: "supply_chain",
  },
  forklift_operator: { label: "Forklift / Reach Truck Operator", family: "supply_chain" },
  crane_operator: { label: "EOT Crane Operator / Rigger", family: "supply_chain" },
  cae_analyst: { label: "CAE / FEA Analyst", family: "engineering_desk" },
  piping_designer: { label: "Piping Designer / Draughtsman", family: "engineering_desk" },
  civil_structural_designer: { label: "Civil / Structural Designer", family: "design" },
  architectural_designer: { label: "Architectural / Interior Designer", family: "design" },
} satisfies Record<TradeFormKindName, JobRoleLabel>);

/**
 * The eleven DEPARTMENTS of CEO pack v2 section 2, in that order (#2999).
 *
 * A display grouping for the 63 kinds, coarser than the nine conflict families: Tool
 * Room and Assembly are their own departments, while the family list splits production
 * from maintenance and keeps a polymer scope the department list does not. The slug is
 * stable; the label is the pack's heading.
 */
export const JOB_ROLE_DEPARTMENTS = Object.freeze([
  { id: "machining", label: "Machining" },
  { id: "tool_room", label: "Tool Room" },
  { id: "sheet_metal_fabrication", label: "Sheet Metal & Fabrication" },
  { id: "casting_forging_surface", label: "Casting, Forging & Surface Treatment" },
  { id: "plastics_rubber", label: "Plastics & Rubber" },
  { id: "assembly", label: "Assembly" },
  { id: "quality_metrology", label: "Quality & Metrology" },
  { id: "maintenance_automation", label: "Maintenance & Automation" },
  { id: "production_engineering", label: "Production & Engineering" },
  { id: "planning_supply_chain", label: "Planning & Supply Chain" },
  { id: "design", label: "Design" },
] as const);

export type JobRoleDepartment = (typeof JOB_ROLE_DEPARTMENTS)[number]["id"];

/**
 * The department each declared kind belongs to, for all 63 kinds (#2999).
 *
 * The 60 catalogue trades take their sheet header's department. The three never-offered
 * kinds take the department of the trade their phrases now lead to: Mould / Die Maker
 * reads Tool Room (Tool & Die), Plastic Process Technician reads Plastics & Rubber
 * (Injection Moulding), and Foundry / Forging reads Casting, Forging & Surface Treatment.
 */
export const JOB_ROLE_DEPARTMENT_BY_KIND: Readonly<Record<TradeFormKindName, JobRoleDepartment>> =
  Object.freeze({
    cnc_turner: "machining",
    vmc_milling: "machining",
    cnc_grinding: "machining",
    cam_programmer: "machining",
    cad_draughtsman: "design",
    conventional_machinist: "machining",
    tool_die_maker: "tool_room",
    welder: "sheet_metal_fabrication",
    sheet_metal_worker: "sheet_metal_fabrication",
    press_operator: "sheet_metal_fabrication",
    painter_coating: "casting_forging_surface",
    fitter: "assembly",
    maintenance_technician: "maintenance_automation",
    industrial_electrician: "maintenance_automation",
    assembly_line_worker: "assembly",
    quality_inspector: "quality_metrology",
    injection_moulding_operator: "plastics_rubber",
    mould_die_maker: "tool_room",
    blow_moulding_operator: "plastics_rubber",
    rubber_moulding_operator: "plastics_rubber",
    plastic_process_technician: "plastics_rubber",
    cad_designer_3d: "design",
    plc_automation_technician: "maintenance_automation",
    edm_wirecut_operator: "machining",
    heat_treatment_technician: "casting_forging_surface",
    production_supervisor: "production_engineering",
    foundry_forging_operator: "casting_forging_surface",
    gear_cutting_operator: "machining",
    boring_machine_operator: "machining",
    spm_finishing_operator: "machining",
    cnc_router_operator: "machining",
    fabricator: "sheet_metal_fabrication",
    tube_bending_operator: "sheet_metal_fabrication",
    foundry_operator: "casting_forging_surface",
    die_casting_operator: "casting_forging_surface",
    forging_operator: "casting_forging_surface",
    plating_operator: "casting_forging_surface",
    plastic_extrusion_operator: "plastics_rubber",
    cmm_operator: "quality_metrology",
    ndt_technician: "quality_metrology",
    calibration_technician: "quality_metrology",
    material_lab_technician: "quality_metrology",
    quality_engineer: "quality_metrology",
    robot_operator_programmer: "maintenance_automation",
    instrumentation_technician: "maintenance_automation",
    hvac_rac_technician: "maintenance_automation",
    utility_operator: "maintenance_automation",
    maintenance_engineer: "maintenance_automation",
    service_engineer: "maintenance_automation",
    production_engineer: "production_engineering",
    process_engineer: "production_engineering",
    npd_engineer: "production_engineering",
    safety_officer: "production_engineering",
    project_site_engineer: "production_engineering",
    technical_sales_engineer: "production_engineering",
    ppc_engineer: "planning_supply_chain",
    store_keeper: "planning_supply_chain",
    purchase_engineer: "planning_supply_chain",
    dispatch_logistics_executive: "planning_supply_chain",
    forklift_operator: "planning_supply_chain",
    crane_operator: "planning_supply_chain",
    cae_analyst: "design",
    piping_designer: "design",
    civil_structural_designer: "design",
    architectural_designer: "design",
  });

/**
 * The display label for a stored `role_kind`, or `null` when it is not one of the 63.
 *
 * TAKES `unknown` ON PURPOSE: the value comes off a wire or a row, and a reader must not have to
 * narrow before asking. NEVER ECHOES ITS INPUT — an unknown or malformed value is `null`, so a
 * caller that renders the result can never put a raw, unvalidated string on a screen; showing the
 * raw id (admin only) is a separate, explicit decision at the call site. Membership is an own-key
 * test on the closed set, so `"toString"` / `"__proto__"` are unknown rather than inherited.
 */
export function jobRoleLabel(kind: unknown): string | null {
  return isTradeFormKindName(kind) ? JOB_ROLE_LABELS[kind].label : null;
}

// ---- Tiered profiling (migration 0126) ----
//
// HERE FOR THE SAME REASON AS THE SETS BELOW: `packages/db` writes these into CHECK constraints,
// `packages/event-schema` puts them on the spine, and `apps/api` filters questions and résumé
// rows by them. Declared once so the three cannot drift.

/**
 * How deep a worker chose to profile on the Chat path — lowest first.
 *
 * CUMULATIVE BY DEFINITION: Medium asks everything Easy asks and more, Hard asks everything.
 * Hard IS today's full profiling, which is why it is also the default below.
 */
export const PROFILING_TIERS = Object.freeze(["easy", "medium", "hard"] as const);
export type ProfilingTier = (typeof PROFILING_TIERS)[number];

/**
 * The tier of an UNTAGGED question and of a worker with NO recorded tier.
 *
 * Hard, so both fail safe to the behaviour that shipped before tiers existed: an untagged question
 * is still asked, and an existing profile still renders every row it rendered before.
 */
export const DEFAULT_PROFILING_TIER: ProfilingTier = "hard";

export function isProfilingTier(value: unknown): value is ProfilingTier {
  return typeof value === "string" && (PROFILING_TIERS as readonly string[]).includes(value);
}

/** 0 for Easy, 1 for Medium, 2 for Hard — the only ordering the tiers have. */
export function profilingTierRank(tier: ProfilingTier): number {
  return PROFILING_TIERS.indexOf(tier);
}

/**
 * Does a worker profiling at `workerTier` get a question tagged `itemMinTier`?
 *
 * `null`/`undefined` is an untagged question, which is Hard ({@link DEFAULT_PROFILING_TIER}).
 */
export function tierIncludes(
  workerTier: ProfilingTier,
  itemMinTier: ProfilingTier | null | undefined,
): boolean {
  return profilingTierRank(itemMinTier ?? DEFAULT_PROFILING_TIER) <= profilingTierRank(workerTier);
}

// ---- Résumé skins (#1801, migration 0128) ----
//
// HERE FOR THE SAME REASON AS THE TIERS ABOVE: `packages/db` spells this set into a CHECK
// constraint, `packages/event-schema` puts it on the spine (`resume.skin_changed`), and `apps/api`
// validates the select endpoint and picks the renderer's colour tokens by it. Declared once so the
// four cannot drift.

/**
 * The colour skins a worker may choose for the `bb_trade` sheet. A skin is a `:root` token block,
 * never markup and never a template id (`apps/api/src/resume/templates/README.md`, "Skins").
 *
 * ONLY NEELA, BY OWNER RULING (2026-09-28, "Plumbing, Neela only"). Saada, Kaagaz and Loha are
 * named by the design guideline but have no approved tokens, so they are NOT offered: a skin joins
 * this list only with its reviewed token block, a migration widening `wrs_skin_chk`, and — because
 * the event's `skin` enum is frozen once shipped — a new `resume.skin_changed` version.
 */
export const RESUME_SKINS = Object.freeze(["neela"] as const);
export type ResumeSkin = (typeof RESUME_SKINS)[number];

/**
 * The skin of a worker with NO recorded preference: the house style every `bb_trade` sheet has
 * printed in since it shipped, so a missing row renders exactly as before skins existed.
 */
export const DEFAULT_RESUME_SKIN: ResumeSkin = "neela";

export function isResumeSkin(value: unknown): value is ResumeSkin {
  return typeof value === "string" && (RESUME_SKINS as readonly string[]).includes(value);
}

// ---- Referral link kinds (B4 migration 0060; #1800 migration 0129) ----
//
// HERE FOR THE SAME REASON AS THE SKINS ABOVE: `packages/db` spells this set into
// `referral_links_kind_chk`, `packages/event-schema` puts it on the spine
// (`referral.link_created.kind`), and `apps/api` decides who may be paid by it. Declared once so
// the three cannot drift.

/**
 * Who owns a `referral_links` row — which funnel (if any) a click on it belongs to.
 *
 * `resume_qr` (#1800, owner ruling 2026-09-28 "Count + attribute worker signups"): the ONE
 * per-worker link the worker's own résumé QR encodes. It counts scans (`profile.qr_scanned`) and
 * takes part in first-touch install attribution, and it is NEVER commissioned — see
 * {@link isCommissionedLinkKind}.
 */
export const REFERRAL_LINK_KINDS = Object.freeze([
  "agent",
  "worker",
  "campaign",
  "resume_qr",
] as const);
export type ReferralLinkKind = (typeof REFERRAL_LINK_KINDS)[number];

/**
 * The kinds that can NEVER earn anyone money — no referral bonus, no agency commission, ever.
 *
 * `resume_qr` is here by owner ruling: a résumé is a free product, and a worker-kind link on it
 * would silently turn every printed sheet into a paid referral instrument. TODAY money reads only
 * `invites` (the worker bonus) and `agency_invites` (the agency commission), never
 * `referral_links`, so this list is the rule any future payout reading `referral_links` must
 * consult — and the attribution path already stops a `resume_qr` code before either paying seam.
 */
export const NON_COMMISSIONED_REFERRAL_LINK_KINDS = Object.freeze([
  "resume_qr",
] as const satisfies readonly ReferralLinkKind[]);
export type NonCommissionedLinkKind = (typeof NON_COMMISSIONED_REFERRAL_LINK_KINDS)[number];

/**
 * A link of this kind can never pay anyone — a TYPE GUARD, so the attribution path that stops on
 * it (before either paying seam) keeps the precise kind rather than re-spelling the string.
 */
export function isNonCommissionedLinkKind(kind: ReferralLinkKind): kind is NonCommissionedLinkKind {
  return (NON_COMMISSIONED_REFERRAL_LINK_KINDS as readonly ReferralLinkKind[]).includes(kind);
}

/** Whether an attribution through a link of this kind may ever pay anyone. */
export function isCommissionedLinkKind(kind: ReferralLinkKind): boolean {
  return !isNonCommissionedLinkKind(kind);
}

// ---- Payer applicant pipeline stages (owner ruling 2026-10-07; migration 0134) ----
//
// HERE FOR THE SAME REASON AS THE SKINS ABOVE: `packages/db` spells both sets into CHECK
// constraints on `payer_applicant_stages`, `packages/event-schema` puts them on the spine
// (`payer.applicant_stage_changed`), and `apps/api` validates the stage route and the inbox filter
// with them. Declared once so the four cannot drift.

/**
 * Which table an applicant's posting lives in — the two sources the payer applicant feeds serve
 * (`GET /payer/reach/jobs/:jobId/applicants`, `GET /payer/reach/applicants` `posting.kind`): an
 * agency's legacy `jobs` row, or a company `job_postings` row.
 */
export const APPLICANT_POSTING_KINDS = Object.freeze(["company_posting", "agency_job"] as const);
export type ApplicantPostingKind = (typeof APPLICANT_POSTING_KINDS)[number];

/**
 * The board's first three stages: New / Shortlist / Passed (owner ruling 2026-10-07, migration
 * 0134). FROZEN: `payer.applicant_stage_changed` v1 takes its enum from this list, and a shipped
 * payload never changes. A move between two of these stages is still reported as v1.
 */
export const APPLICANT_STAGES_V1 = Object.freeze(["new", "shortlist", "passed"] as const);
export type ApplicantStageV1 = (typeof APPLICANT_STAGES_V1)[number];

/**
 * #2747 item 7 (brief 4B.8): the outcome stages. A company marks an applicant selected, then
 * hired. Accepted on a write only while `OUTCOME_STAGES_ROLLOUT` is on for the company (and
 * migration 0166 widened the CHECK). A stored one is always read back as itself.
 */
export const APPLICANT_OUTCOME_STAGES = Object.freeze(["selected", "hired"] as const);
export type ApplicantOutcomeStage = (typeof APPLICANT_OUTCOME_STAGES)[number];

/**
 * Where an applicant sits on a posting's board: {@link APPLICANT_STAGES_V1}, then
 * {@link APPLICANT_OUTCOME_STAGES}.
 *
 * `new` IS THE DEFAULT: an applicant nobody has moved has no stored row and reads `new`. A row
 * moved back to New stores `new` explicitly (it records who moved it and when), so "no row" and
 * "`new`" mean the same thing to every reader. A stage is the payer's own triage — never a match,
 * rank or visibility input.
 */
export const APPLICANT_STAGES = Object.freeze([
  ...APPLICANT_STAGES_V1,
  ...APPLICANT_OUTCOME_STAGES,
] as const);
export type ApplicantStage = (typeof APPLICANT_STAGES)[number];

/** The stage of an applicant with no stored row. */
export const DEFAULT_APPLICANT_STAGE: ApplicantStage = "new";

export function isApplicantStage(value: unknown): value is ApplicantStage {
  return typeof value === "string" && (APPLICANT_STAGES as readonly string[]).includes(value);
}

/** One of the board's first three stages, the ones `payer.applicant_stage_changed` v1 carries. */
export function isApplicantStageV1(value: unknown): value is ApplicantStageV1 {
  return typeof value === "string" && (APPLICANT_STAGES_V1 as readonly string[]).includes(value);
}

/** `selected` or `hired`. */
export function isApplicantOutcomeStage(value: unknown): value is ApplicantOutcomeStage {
  return (
    typeof value === "string" && (APPLICANT_OUTCOME_STAGES as readonly string[]).includes(value)
  );
}

// ---- Hire records (#2753 item 9, migration `hires`) ----
//
// HERE FOR THE SAME REASON AS THE STAGES ABOVE: `packages/db` spells the statuses into a CHECK on
// `hires`, `packages/event-schema` puts both sets on the spine (`hire.recorded`), and `apps/api`
// writes and lists them. Declared once so the three cannot drift.

/**
 * Where one hire record (one company, worker and posting) stands.
 *  - `reported`: one side said so and nobody who can confirm it has agreed (today: the worker's
 *    own "hired" answer, owner question 2 default).
 *  - `confirmed`: the company marked or answered "hired", or the worker desk confirmed it. Only a
 *    confirmed hire counts toward the target.
 *  - `rejected`: the desk rejected it, or the company took back its only confirming mark.
 */
export const HIRE_STATUSES = Object.freeze(["reported", "confirmed", "rejected"] as const);
export type HireStatus = (typeof HIRE_STATUSES)[number];

/**
 * What moved a hire record: the `source` of `hire.recorded`. Four sources say "hired" and each
 * stamps its own column on the row (so "how it was confirmed" is readable); two take it back.
 *  - `company_mark`: the company moved the applicant INTO `hired` on its board;
 *  - `company_unmark`: the company moved him OUT of `hired` again (the undo rule);
 *  - `company_answer`: the company's follow-up answer was "hired";
 *  - `worker_answer`: the worker's own monthly-check answer was "hired";
 *  - `desk_confirm` / `desk_reject`: the worker desk confirmed or rejected it.
 */
export const HIRE_RECORD_SOURCES = Object.freeze([
  "company_mark",
  "company_unmark",
  "company_answer",
  "worker_answer",
  "desk_confirm",
  "desk_reject",
] as const);
export type HireRecordSource = (typeof HIRE_RECORD_SOURCES)[number];

// ---- Unlock outcomes: the company follow-up (#2753 item 10, migration `unlock_outcomes`) ----
//
// HERE FOR THE SAME REASON AS THE HIRE STATUSES ABOVE: `packages/db` spells both sets into CHECKs
// on `unlock_outcomes`, `packages/event-schema` puts them on the spine (`unlock.outcome_recorded`),
// and `apps/api` writes and lists them. Declared once so the three cannot drift.

/**
 * What became of one opened contact (one unlock). One answer per unlock; a later answer replaces
 * the earlier one (`still_talking` → `hired`), and the history is on the spine.
 *  - `hired`: the company hired him (it also confirms the hire record when the unlock names a
 *    posting and `HIRE_RECORDS_ENABLED` is on);
 *  - `not_hired`: they spoke and did not hire him;
 *  - `still_talking`: no decision yet; the contact is asked about again after the follow-up wait;
 *  - `not_reached`: the company could not reach him. Written by the desk (#2750), never by the
 *    company's own answer.
 */
export const UNLOCK_OUTCOMES = Object.freeze([
  "hired",
  "not_hired",
  "still_talking",
  "not_reached",
] as const);
export type UnlockOutcome = (typeof UNLOCK_OUTCOMES)[number];

/** The outcomes a company may give itself (`POST /payer/unlocks/:unlockId/outcome`). */
export const UNLOCK_COMPANY_OUTCOMES = Object.freeze([
  "hired",
  "not_hired",
  "still_talking",
] as const satisfies readonly UnlockOutcome[]);
export type UnlockCompanyOutcome = (typeof UNLOCK_COMPANY_OUTCOMES)[number];

/** Who gave the stored answer: the company itself, or the desk on its behalf (#2750). */
export const UNLOCK_OUTCOME_ANSWERERS = Object.freeze(["company", "desk"] as const);
export type UnlockOutcomeAnswerer = (typeof UNLOCK_OUTCOME_ANSWERERS)[number];

// ---- Launch test A: what each factory did with its payment link (#2755 item 9) ----
//
// HERE FOR THE SAME REASON AS THE SETS ABOVE: `packages/db` spells it into
// `launch_test_cohort_result_chk`, `packages/event-schema` puts it on the spine
// (`admin.launch_test_factory_updated`), and `apps/api` writes and lists it.

/**
 * The result the desk records for one factory of launch test A. `pending` until the desk knows;
 * `paid` (it paid the link: `paid_at` is set exactly then), `declined` (it said no) or
 * `no_response` (it never answered).
 */
export const LAUNCH_TEST_RESULTS = Object.freeze([
  "pending",
  "paid",
  "declined",
  "no_response",
] as const);
export type LaunchTestResult = (typeof LAUNCH_TEST_RESULTS)[number];

// ---- Credit lots: a company's balance, as expiring lots (#2749, migration 0174) ----
//
// HERE FOR THE SAME REASON AS THE SETS ABOVE: `packages/db` spells the sources into
// `credit_lots_source_chk` and writes them from its wallet helpers, and the api returns them on
// `GET /payer/credits`. Declared once so the CHECK, the writers and the readers cannot drift.

/**
 * Where a lot's credits came from (brief 4C.1). `pack` = a pack bought (mock or Razorpay);
 * `welcome` = the one-time welcome credits; `goodwill` = an ops grant; `returned` = credits given
 * back after a refund; `migrated` = moved from another wallet; `legacy` = what a wallet held before
 * lots existed (migration 0174's backfill), and the free-tier signup grant. A new value is a
 * migration widening `credit_lots_source_chk`.
 */
export const CREDIT_LOT_SOURCES = Object.freeze([
  "pack",
  "welcome",
  "goodwill",
  "returned",
  "migrated",
  "legacy",
] as const);
export type CreditLotSource = (typeof CREDIT_LOT_SOURCES)[number];

export function isCreditLotSource(value: unknown): value is CreditLotSource {
  return typeof value === "string" && (CREDIT_LOT_SOURCES as readonly string[]).includes(value);
}

/**
 * What closed an expired lot (`payer.credits_expired.trigger`): `spend` = a contact open found the
 * lot past its date before it spent, `sweep` = the `credit-lot-expiry` sweep. FROZEN: the event's
 * v1 enum is taken from this list, and a shipped payload never changes.
 */
export const CREDIT_LOT_EXPIRY_TRIGGERS = Object.freeze(["spend", "sweep"] as const);
export type CreditLotExpiryTrigger = (typeof CREDIT_LOT_EXPIRY_TRIGGERS)[number];

/**
 * One open lot on `GET /payer/credits` (`credits_remaining > 0`), in the order credits are spent:
 * the soonest `expires_at` first, a lot that never expires last. No lot id and no payment
 * reference: what a company can see is how many credits it holds and when they end.
 */
export interface PayerCreditLot {
  readonly source: CreditLotSource;
  readonly credits_remaining: number;
  readonly credits_granted: number;
  /** ISO 8601 instant the lot expires, or `null` when it never does. */
  readonly expires_at: string | null;
  /** The pack a `pack` lot came from; `null` for every other source. */
  readonly pack_code: string | null;
}

/**
 * How the caller's company can buy credits right now (#2749 item 10, ADR-0065), from the same
 * gates the purchase routes apply (`PAYMENTS_ENABLE_REAL` and `CREDIT_CHECKOUT_ROLLOUT` for the
 * company's tenant key):
 *  - `real` — Razorpay checkout: `POST /payer/credits/order` is open for it;
 *  - `free` — the mock packs: `POST /payer/credits` grants with no money taken;
 *  - `none` — neither route is open (a company outside the pilot while real payments are live,
 *    or a pilot list that could not be read).
 * A front end shows its buy button from this, never from its own copy of a payment switch.
 */
export const PAYER_CHECKOUT_MODES = Object.freeze(["real", "free", "none"] as const);
export type PayerCheckoutMode = (typeof PAYER_CHECKOUT_MODES)[number];

/**
 * The reply of `GET /payer/credits` (and the ops `GET /payers/:payerId/credits`). `payer_id`
 * echoes the caller, `balance` is the wallet the caller spends from (the org wallet under org
 * tenancy `on`, ADR-0053), and `balance` equals the sum of `lots[].credits_remaining`.
 * `checkout` (#2749, additive) is how that company can buy credits now ({@link PayerCheckoutMode}).
 */
export interface PayerCreditsResponse {
  readonly payer_id: string;
  readonly balance: number;
  readonly lots: readonly PayerCreditLot[];
  readonly checkout: PayerCheckoutMode;
}

// ---- The out-of-credits call log (#2755 item 8, the telecaller list) ----
//
// HERE FOR THE SAME REASON AS THE SETS ABOVE: `packages/db` spells the results into
// `credit_call_log_result_chk`, `packages/event-schema` puts one on the spine
// (`admin.credit_call_logged`), and the api parses the route body with them. Declared once so the
// CHECK, the event and the route cannot drift.

/**
 * What a call to a company whose credits ran out came to. CLOSED CODES ONLY, never free text:
 * `reached_will_buy` = reached, says it will buy; `reached_not_now` = reached, not now;
 * `reached_declined` = reached, does not want to buy; `no_answer` = nobody picked up;
 * `wrong_number` = the number is not the company's. FROZEN: the event's v1 enum is taken from this
 * list; a new value is a migration widening the CHECK and a new event version.
 */
export const CREDIT_CALL_RESULTS = Object.freeze([
  "reached_will_buy",
  "reached_not_now",
  "reached_declined",
  "no_answer",
  "wrong_number",
] as const);
export type CreditCallResult = (typeof CREDIT_CALL_RESULTS)[number];

// ---- Payment orders: checkout (#2749 item 9, migration 0176) ----
//
// HERE FOR THE SAME REASON AS THE LOT SOURCES ABOVE: `packages/db` spells these sets into CHECK
// constraints on `payment_orders`, the api writes and validates them, `packages/event-schema` puts
// the hold reasons on the spine (`payment.held`), and admin-web parses the statuses. Declared once
// so none of them can drift. A new value in any of them is a migration widening its CHECK.

/**
 * What a payment order sells. `credit_pack` (#2749) grants credits; `managed_hiring` (#2751 item 4,
 * migration 0189) starts a Managed Hiring order on its job and grants no credits (a pack code and a
 * positive credit grant are required only of a `credit_pack` order).
 */
export const PAYMENT_ORDER_PRODUCT_KINDS = Object.freeze([
  "credit_pack",
  "managed_hiring",
] as const);
export type PaymentOrderProductKind = (typeof PAYMENT_ORDER_PRODUCT_KINDS)[number];

/**
 * A payment order's lifecycle. `created` at intent → `paid` once a verified capture granted it, or
 * `failed` after a provider failure (a later capture may still settle a `failed` order: Razorpay
 * lets a buyer retry on the same order). `held` (#2749 hardening 5): the provider captured an
 * amount that is NOT the order's total, so nothing was granted and the order can never be settled
 * — ops resolve it (a refund in the Razorpay dashboard until BB-D-05).
 */
export const PAYMENT_ORDER_STATUSES = Object.freeze(["created", "paid", "failed", "held"] as const);
export type PaymentOrderStatus = (typeof PAYMENT_ORDER_STATUSES)[number];

export function isPaymentOrderStatus(value: unknown): value is PaymentOrderStatus {
  return typeof value === "string" && (PAYMENT_ORDER_STATUSES as readonly string[]).includes(value);
}

/**
 * The reply of `GET /payer/credits/orders/:orderId` (#3170): where one of the caller's company's
 * credit-pack checkouts stands, so the website can follow a payment after checkout closes.
 *  - `order_id` — the Razorpay order id the website asked about (echoed);
 *  - `status` — the order's {@link PaymentOrderStatus}, unmapped. For a reader: `created` = no
 *    captured payment yet (a payment the bank authorised but Razorpay has not captured stays
 *    `created`; it becomes `paid` when the capture is settled); `paid` = the credits were added;
 *    `failed` = the last attempt failed, but the buyer may still pay on the same order, so it is
 *    not final; `held` = a payment was captured but nothing was added, and the team will sort it
 *    out (final for the website). A refund does not change it (the order stays `paid`);
 *  - `credits` — the credits this order buys (stamped at order creation; added only when `paid`);
 *  - `balance` — the caller's company wallet balance now (as on `GET /payer/credits`).
 */
export interface PayerCreditOrderStatusResponse {
  readonly order_id: string;
  readonly status: PaymentOrderStatus;
  readonly credits: number;
  readonly balance: number;
}

/**
 * Where a purchase started (the button a company pressed; #2749 item 9, #2781's numbers screen).
 * `credits_page` = the Credits page itself; `unlock_prompt` = an "out of credits" prompt on a
 * contact open; `candidate_search` = the candidate search list; `posting_flow` = a job posting's
 * screens (its applicants, posting a job); `dashboard` = a dashboard tile; `other` = anything else.
 * Optional on the order: an older client sends none and the order stores null.
 */
export const PAYMENT_ORDER_ORIGINS = Object.freeze([
  "credits_page",
  "unlock_prompt",
  "candidate_search",
  "posting_flow",
  "dashboard",
  "other",
] as const);
export type PaymentOrderOrigin = (typeof PAYMENT_ORDER_ORIGINS)[number];

export function isPaymentOrderOrigin(value: unknown): value is PaymentOrderOrigin {
  return typeof value === "string" && (PAYMENT_ORDER_ORIGINS as readonly string[]).includes(value);
}

// ---- The posting choice (#2751 items 1 to 3, migration 0187) ----
//
// HERE FOR THE SAME REASON AS THE SETS ABOVE: `packages/db` spells them into the
// `job_posting_choices` CHECKs, `packages/event-schema` puts them on the spine
// (`job_posting.posting_choice_recorded`) and the api parses the publish body with them. FROZEN:
// the event's v1 enums are taken from these lists.

/**
 * Which of the two posting buttons a company tapped (brief 4B.7). `free` = "Post free";
 * `free_plus_pack` = "Post free + Starter". The job goes live either way; the choice is recorded,
 * not enforced.
 */
export const POSTING_CHOICES = Object.freeze(["free", "free_plus_pack"] as const);
export type PostingChoice = (typeof POSTING_CHOICES)[number];

/** The client the button was tapped on: payer-web or the payer app. */
export const POSTING_SURFACES = Object.freeze(["web", "app"] as const);
export type PostingSurface = (typeof POSTING_SURFACES)[number];

// ---- Managed Hiring (#2751 items 4 to 13, migration 0189) ----
//
// HERE FOR THE SAME REASON AS THE SETS ABOVE: `packages/db` spells them into the
// `managed_hiring_*` CHECKs, `packages/event-schema` puts them on the spine (`managed_hiring.*`) and
// the api answers with them. FROZEN: each event's v1 enum is taken from these lists.

/**
 * The two Managed Hiring tiers (brief section 2). `standard` = one job, up to 5 vacancies, fresher to
 * mid level; `large` = 6 to 10 vacancies, or a job that needs skilled workers (3+ years, or a rung
 * the trade sheet prices Higher). The prices live in the pricing catalogue, never here.
 */
export const MANAGED_HIRING_TIERS = Object.freeze(["standard", "large"] as const);
export type ManagedHiringTier = (typeof MANAGED_HIRING_TIERS)[number];

/**
 * A Managed Hiring order's lifecycle: `created` at checkout → `active` on payment capture (the clock
 * starts) → `met` (the target was reached by the deadline, or during the free extension), or
 * `extended` (missed at the deadline, extended free) → `met` or `closed_unmet` (still missed at the
 * extension's end; an admin is alerted, no automatic refund). `cancelled` is reserved for an order
 * an admin calls off; nothing writes it yet.
 */
export const MANAGED_HIRING_ORDER_STATUSES = Object.freeze([
  "created",
  "active",
  "met",
  "extended",
  "closed_unmet",
  "cancelled",
] as const);
export type ManagedHiringOrderStatus = (typeof MANAGED_HIRING_ORDER_STATUSES)[number];

/** The statuses of a PAID order: its tracker's workers cost the company no credits (B7-15). */
export const MANAGED_HIRING_PAID_STATUSES = Object.freeze([
  "active",
  "met",
  "extended",
  "closed_unmet",
] as const satisfies readonly ManagedHiringOrderStatus[]);

/** The statuses whose tracker staff may still change: the clock is running. */
export const MANAGED_HIRING_OPEN_STATUSES = Object.freeze([
  "active",
  "extended",
] as const satisfies readonly ManagedHiringOrderStatus[]);

/** Why a company's job got a callback request instead of a checkout. */
export const MANAGED_HIRING_CALLBACK_REASONS = Object.freeze(["above_largest_tier"] as const);
export type ManagedHiringCallbackReason = (typeof MANAGED_HIRING_CALLBACK_REASONS)[number];

// ---- Refunds of real paid packs (#2750 item 10, migration 0186) ----
//
// HERE FOR THE SAME REASON AS THE SETS ABOVE: `packages/db` spells them into the
// `payment_refunds` CHECKs, `packages/event-schema` puts them on the spine
// (`payment.refund_requested`, `payment.refund_status_changed`) and the api parses the admin
// route with them. FROZEN: each event's v1 enum is taken from these lists.

/**
 * The refund rule a refund was granted under (brief 4C.12): `unused` = the pack is unused, within
 * `refundUnusedWithinDays` of its purchase; `low_match` = unused, within `refundLowMatchWithinDays`,
 * and its job drew fewer than `refundLowMatchMinWorkers` applicants.
 */
export const PAYMENT_REFUND_RULES = Object.freeze(["unused", "low_match"] as const);
export type PaymentRefundRuleCode = (typeof PAYMENT_REFUND_RULES)[number];

/** Where a refund stands with Razorpay: `requested` → `pending` → `processed`, or `failed`. */
export const PAYMENT_REFUND_STATUSES = Object.freeze([
  "requested",
  "pending",
  "processed",
  "failed",
] as const);
export type PaymentRefundStatusCode = (typeof PAYMENT_REFUND_STATUSES)[number];

/** Why a refund failed: the provider call errored, or Razorpay reported the refund failed. */
export const PAYMENT_REFUND_FAILURES = Object.freeze([
  "provider_error",
  "provider_failed",
] as const);
export type PaymentRefundFailureCode = (typeof PAYMENT_REFUND_FAILURES)[number];

// ---- GST invoices and credit notes (#2749 part 4, migration 0188) ----
//
// HERE FOR THE SAME REASON AS THE SETS ABOVE: `packages/db` spells them into the `invoices`,
// `credit_notes` and `invoice_number_series` CHECKs, `packages/event-schema` puts them on the spine
// (`invoice.issued`, `payment.invoice_not_issued`) and the api returns them. FROZEN: each event's v1
// enum is taken from these lists.

/** Inside the seller's state (CGST + SGST) or across states (IGST). */
export const INVOICE_SUPPLY_TYPES = Object.freeze(["intra", "inter"] as const);
export type InvoiceSupplyType = (typeof INVOICE_SUPPLY_TYPES)[number];

/** The two gap-free number series, each restarting every 1 April (IST). */
export const INVOICE_NUMBER_SERIES = Object.freeze(["invoice", "credit_note"] as const);
export type InvoiceNumberSeries = (typeof INVOICE_NUMBER_SERIES)[number];

/**
 * Why a captured payment got no invoice (`payment.invoice_not_issued.reason`). The credits were
 * granted anyway: money taken is never refused. `seller_not_configured` = no active
 * `seller_tax_config` row; `seller_config_invalid` = the active row's GSTIN fails its check
 * character; `price_line_missing` = an order from before the paise columns (0176), whose GST was
 * never charged; `test_mode` = the api runs on a Razorpay TEST key (no money moved, so no invoice
 * and no number); `issue_failed` = anything else (logged at ERROR, no PII).
 */
export const INVOICE_NOT_ISSUED_REASONS = Object.freeze([
  "seller_not_configured",
  "seller_config_invalid",
  "price_line_missing",
  "test_mode",
  "issue_failed",
] as const);
export type InvoiceNotIssuedReason = (typeof INVOICE_NOT_ISSUED_REASONS)[number];

// ---- Selling before GST registration (#3223, migration 0206) ----
//
// HERE FOR THE SAME REASON: `packages/config` reads the mode, `packages/event-schema` puts the
// receipt reasons on the spine (`payment.receipt_not_issued`) and the api returns them. FROZEN:
// each event's v1 enum is taken from these lists.

/**
 * Whether BadaBhai, the seller, charges GST (`SELLER_GST_MODE`, owner ruling 2026-12-14):
 * `registered` = every price carries 18% GST and every payment gets a GST tax invoice (the #2749
 * behaviour); `unregistered` = the list price with no GST added and a payment receipt instead.
 */
export const SELLER_GST_MODES = Object.freeze(["registered", "unregistered"] as const);
export type SellerGstMode = (typeof SELLER_GST_MODES)[number];

/**
 * Why a captured 0%-GST payment got no payment receipt (`payment.receipt_not_issued.reason`). The
 * credits were granted anyway: money taken is never refused. `seller_not_configured` = no active
 * `seller_receipt_config` row; `test_mode` = the api runs on a Razorpay TEST key (no money moved,
 * so no receipt and no number); `issue_failed` = anything else (logged at ERROR, no PII).
 */
export const RECEIPT_NOT_ISSUED_REASONS = Object.freeze([
  "seller_not_configured",
  "test_mode",
  "issue_failed",
] as const);
export type ReceiptNotIssuedReason = (typeof RECEIPT_NOT_ISSUED_REASONS)[number];

// ---- Online interviews for Campus students (#3227, migration 0207) ----
//
// HERE FOR THE SAME REASON: `packages/db` spells them into the CHECKs, `packages/event-schema` puts
// them on the spine and the api returns them. FROZEN: each event's v1 enum is taken from these.

/** An online interview is live (`scheduled`) or called off (`cancelled`). */
export const ONLINE_INTERVIEW_STATUSES = Object.freeze(["scheduled", "cancelled"] as const);
export type OnlineInterviewStatus = (typeof ONLINE_INTERVIEW_STATUSES)[number];

/** Who set the interview: the company on its own applicant, or a BadaBhai admin for it. */
export const ONLINE_INTERVIEW_SCHEDULERS = Object.freeze(["company", "admin"] as const);
export type OnlineInterviewScheduler = (typeof ONLINE_INTERVIEW_SCHEDULERS)[number];

/**
 * Where the Meet recording stands (the Campus job portal's state machine, ported as is):
 * `not_started` → `live` (the meeting is on) → `ended` / `processing` (over, no file yet) →
 * `available` (the file is in the organizer's Drive), or `not_recorded` (nobody joined, or no file
 * came within a day), or `failed`.
 */
export const ONLINE_INTERVIEW_RECORDING_STATUSES = Object.freeze([
  "not_started",
  "live",
  "ended",
  "processing",
  "available",
  "not_recorded",
  "failed",
] as const);
export type OnlineInterviewRecordingStatus = (typeof ONLINE_INTERVIEW_RECORDING_STATUSES)[number];

/** Where a Campus student's email came from: his Campus application, or the student move file. */
export const STUDENT_EMAIL_SOURCES = Object.freeze(["campus_application", "student_import"] as const);
export type StudentEmailSource = (typeof STUDENT_EMAIL_SOURCES)[number];

/**
 * Why a captured payment was HELD instead of granted (`payment.held.reason`). `amount_mismatch` =
 * the captured paise are not the order's total; `amount_missing` = the capture carried no amount;
 * `currency_mismatch` = the capture was not in INR. FROZEN: the event's v1 enum is taken from this
 * list, and a shipped payload never changes.
 */
export const PAYMENT_HOLD_REASONS = Object.freeze([
  "amount_mismatch",
  "amount_missing",
  "currency_mismatch",
] as const);
export type PaymentHoldReason = (typeof PAYMENT_HOLD_REASONS)[number];

/**
 * The order's status after a mismatched capture (`payment.held.order_status`): `held` = the capture
 * held the order and granted nothing; `paid` = the order was already paid (the browser verify
 * settled it first), so nothing changed and the grant stands. FROZEN with the event's v1 enum.
 */
export const PAYMENT_HELD_ORDER_STATUSES = Object.freeze(["held", "paid"] as const);
export type PaymentHeldOrderStatus = (typeof PAYMENT_HELD_ORDER_STATUSES)[number];

// ---- Display preferences: the theme (#2819, migration 0165) ----
//
// HERE FOR THE SAME REASON AS THE SKINS ABOVE: `packages/db` spells both sets into CHECK
// constraints on `display_prefs`, `packages/event-schema` puts them on the spine
// (`display_prefs.changed`), `packages/validators` parses the route bodies and replies with them,
// and the apps (worker app, payer app, payer-web, admin-web) build their models from them. Declared
// once so none of them can drift.

/**
 * The theme a login may choose. `system` follows the phone's or the browser's setting, live.
 * A new value is a migration widening `display_prefs_theme_chk` AND a new `display_prefs.changed`
 * version, because the event's enums are frozen once shipped.
 */
export const DISPLAY_THEMES = Object.freeze(["light", "dark", "system"] as const);
export type DisplayTheme = (typeof DISPLAY_THEMES)[number];

/**
 * The theme of a login with no stored row, and the theme every route answers while the
 * `THEME_ROLLOUT` switch is closed for that login: what every app shows today.
 */
export const DEFAULT_DISPLAY_THEME: DisplayTheme = "light";

export function isDisplayTheme(value: unknown): value is DisplayTheme {
  return typeof value === "string" && (DISPLAY_THEMES as readonly string[]).includes(value);
}

/**
 * Whose preference a `display_prefs` row is: a worker (`workers.id`), a company or agency LOGIN
 * (`payers.id` — the person, never the tenant, so two teammates keep two themes) or an admin
 * (`admin_users.id`). Always the id the realm's auth guard attached, never one from a body.
 */
export const DISPLAY_PREFS_SUBJECT_KINDS = Object.freeze([
  "worker",
  "payer_user",
  "admin",
] as const);
export type DisplayPrefsSubjectKind = (typeof DISPLAY_PREFS_SUBJECT_KINDS)[number];

/**
 * The body of `PATCH workers/me/display-prefs`, `PATCH payer/me/display-prefs` and
 * `PATCH admin/me/display-prefs`. Exactly this key (`updateDisplayPrefsSchema` is strict): an id,
 * or anything else, is a 400.
 */
export interface UpdateDisplayPrefsRequest {
  readonly theme: DisplayTheme;
}

/**
 * The reply of all six routes (`GET` and `PATCH`, in the three realms).
 *
 * `theme_open: false` means the `THEME_ROLLOUT` switch is closed for this login (or the server
 * cannot read preferences yet): show no theme choice and use light. `theme` is then always
 * `light`, whatever is stored; a stored choice waits for the switch to open again.
 */
export interface DisplayPrefsResponse {
  readonly theme: DisplayTheme;
  readonly theme_open: boolean;
}

// ---- Résumé import (ADR-0041) ----
//
// THESE LIVE HERE RATHER THAN IN THE SCHEMA because two packages that cannot import each other
// need the same closed sets: `packages/db` writes them into CHECK constraints, and
// `packages/event-schema` puts them on the event spine as `z.enum(...)`. Declared twice, they
// would drift the first time one gained a value — and the symptom would be an event the registry
// refuses for a row the database happily stored.
//
// Frozen for the same reason `TRADE_FORM_KINDS_ALL` is: a consumer that pushed onto one of these
// would widen at runtime the set of values allowed onto the spine.

/**
 * Where an import is in its life.
 *
 * `failed` and `discarded` are kept apart deliberately. `failed` is OURS — we could not read the
 * document, and ruling D9 says we tell the worker so plainly and carry on. `discarded` is HIS — he
 * changed his mind or replaced the file. Collapsing them would make "how often does our parser let
 * a worker down" unanswerable, which is the one number RI-7 exists to move.
 */
export const RESUME_IMPORT_STATUSES = Object.freeze([
  "uploaded",
  "parsing",
  "parsed",
  "failed",
  "discarded",
] as const);
export type ResumeImportStatusName = (typeof RESUME_IMPORT_STATUSES)[number];

/**
 * How the text was recovered. Null until a parse has actually run.
 *
 * `ocr` is local Tesseract inside the ai-service container, never a cloud vision call — the
 * distinction is the whole reason ruling D3 could accept photographs without adding a
 * sub-processor or sending an unmaskable image across the AI boundary.
 */
export const RESUME_EXTRACTION_METHODS = Object.freeze(["pdf_text", "docx", "ocr"] as const);
export type ResumeExtractionMethodName = (typeof RESUME_EXTRACTION_METHODS)[number];

/**
 * Which surface the worker was sent to afterwards — the output of `routeToTradeForm()`.
 *
 * Not every declared role has a form (`formEnabled` in the API's role registry decides which;
 * 16 of the 21 on 2026-09-29, the five polymer roles still declared only), so "how often did an
 * import actually reach one" is a real question about whether this feature earns its keep, and it
 * is unanswerable unless the decision is recorded at the time it is made.
 */
export const RESUME_IMPORT_ROUTES = Object.freeze(["form", "chat"] as const);
export type ResumeImportRouteName = (typeof RESUME_IMPORT_ROUTES)[number];

/**
 * Why a parse produced nothing usable. A CLOSED list, and it never carries model text.
 *
 * The reason is both shown to the worker (D9) and counted on the event, so an open string here
 * would be an untrusted value on a screen AND a PII leak into analytics at once. Same discipline
 * as `PARSE_NOTES` in the ai-service: a fixed vocabulary, and whatever the model says about its
 * own failure is discarded unread.
 */
export const RESUME_IMPORT_FAILURES = Object.freeze([
  "no_text_layer",
  "ocr_below_floor",
  "unsupported_document",
  "encrypted_document",
  "empty_document",
  "parse_unavailable",
  "parse_deadline_exceeded",
  "parse_output_invalid",
] as const);
export type ResumeImportFailureName = (typeof RESUME_IMPORT_FAILURES)[number];

/**
 * #1656 — why a parse produced nothing WITHOUT the document being at fault.
 *
 * A DEGRADED POSTURE IS NOT A FAILURE, which is exactly why it needs its own vocabulary.
 * `RESUME_IMPORT_FAILURES` above says "we could not read this document"; every value here says
 * "we never really read it, and the document had nothing to do with that". The import still
 * settles `parsed` and the worker still routes (ruling D9) — a spend cap must not cost a man
 * his onboarding — so without a recorded code the two are one number on the event, and "how
 * often does our parser let a worker down" (RI-7's number) counts spend-capped no-ops as
 * successful parses.
 *
 * ORDER IS PRECEDENCE, and it is the only thing that makes ONE nullable value safe. The
 * far side appends these under `if not meta.real_call: ... elif not meta.success: ...`
 * (`apps/ai-service/app/resume_import/resume_parse.py`), which is a single `if/elif` around a
 * single `router.run`, so at most one can arrive today. Should a future far side ever send
 * both, the reader takes the FIRST member of this list that is present rather than the first
 * the wire happened to order — `llm_unavailable` is the INCIDENT an operator must see, and a
 * posture must never hide it.
 *
 * MIRRORS `RESUME_PARSE_NOTES` in the ai-service IN DISCIPLINE, not in content: the far side's
 * vocabulary also carries call-quality notes (`fields_rejected`, `extraction_truncated`, …)
 * which describe a call that DID happen and belong to RI-7's quality story, not to "was
 * anything even attempted". Anything outside this list is dropped rather than recorded.
 */
export const RESUME_DEGRADED_POSTURES = Object.freeze([
  /** An INCIDENT: a provider was reached and failed. Someone should look. */
  "llm_unavailable",
  /** A POSTURE: a spend cap, a cooldown, a cost ceiling or the kill switch sent the router to
   *  the deterministic mock, so no model call happened at all. Nothing is broken. */
  "mock_no_parse",
] as const);
export type ResumeDegradedPostureName = (typeof RESUME_DEGRADED_POSTURES)[number];

/**
 * The document types ruling D3 accepts, as MIME strings.
 *
 * FOUR, because this is what workers actually have. PDF and DOCX cover a cybercafe export; JPEG
 * and PNG cover a photograph of a printed sheet, which for this user base is the common case
 * rather than the fallback. The list is duplicated in `infra/supabase/storage-buckets.sql` as the
 * bucket's `allowed_mime_types` — deliberately, because that copy is the OUTER wall that refuses
 * the PUT before any of our code runs, and this one is the inner check against object-info.
 */
export const RESUME_UPLOAD_MIME_TYPES = Object.freeze([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/jpeg",
  "image/png",
] as const);
export type ResumeUploadMimeName = (typeof RESUME_UPLOAD_MIME_TYPES)[number];

// ---- Branded id helpers (lightweight; not enforced at runtime) ----
export type Uuid = string;
export type Iso8601 = string;
