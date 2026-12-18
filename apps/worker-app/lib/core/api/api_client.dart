import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart' show debugPrint, kDebugMode;
import 'package:http/http.dart' as http;

import '../../features/job_search/domain/job_search_item.dart';
import '../../features/swipe/domain/job_detail.dart';
import '../auth/account_deleted_signal.dart';
import '../auth/worker_suspended_signal.dart';
import '../config/app_config.dart' show resolveApiBaseUrl;
import '../config/build_info.dart';
import '../update/app_update.dart';
import 'api_models.dart';

// Re-export the response models so screens that import this file get them too.
export 'api_models.dart';

/// Current DPDP consent version. Mirrors `CURRENT_CONSENT_VERSION` in
/// packages/types — keep these in sync when the consent copy changes.
///
/// 2026-08-28: bumped alongside the voice consent notice copy landing in
/// `consent_screen.dart` (#1270, approved in #1269) — the version bump and
/// the words it certifies move together, never separately.
///
/// 2026-11-04: bumped alongside the employer-sharing notice
/// (`docs/product/employer-sharing-consent-notice.md`, approved 2026-11-04) —
/// the server rejects the employer purposes paired with any other version.
const String kConsentVersion = '2026-11-19';

/// Hard ceiling on any single HTTP request.
///
/// `package:http` has NO default timeout, so a stalled connection hangs the
/// future FOREVER — the screen spins with no error and no retry. Our workers are
/// on 2G/3G where a dead-but-open socket is routine, so an explicit bound is
/// mandatory. A [TimeoutException] maps to a NetworkFailure via `mapError`, so
/// the UI shows an honest "couldn't reach the server" with a Try-again instead
/// of an infinite spinner. 15s is generous for a slow link yet bounded.
const Duration kRequestTimeout = Duration(seconds: 15);

/// How long `POST /chat/message` may take (#2160, ADR-0054 §6 R7).
///
/// A LIVE-NEWS TURN RUNS THREE SERVER CALLS — the classifier, then the reply,
/// then the web-search answer — so it takes roughly 8-15 s in the normal case
/// and the server's own timeouts allow up to about 37 s. At the app-wide 15 s
/// the client gave up mid-answer and re-sent the same `submission_id`: the
/// backend deduped it, so nothing was paid for twice, but the worker was shown
/// an error instead of the news they asked for.
///
/// 45 s, the floor the issue asks for: comfortably past the server's own
/// ceiling, so a turn the server WILL answer is never abandoned by the client.
/// ONLY this one route — every other request keeps [kRequestTimeout], because
/// nothing else in the chat fans out to three calls.
///
/// The typing indicator is driven by `sending`, which stays true for the whole
/// await, so the wait reads as "thinking" rather than as a frozen screen.
const Duration kChatMessageTimeout = Duration(seconds: 45);

/// Default number of polls' worth of BUDGET for an async AI job (#378).
///
/// Kept at 40 because it defines the total wait together with
/// [kAiJobPollInterval] (40 x 350ms = 14s) — it is no longer the number of
/// requests actually made. See [buildAiJobPollSchedule].
const int kAiJobPollMaxAttempts = 40;

/// Base gap between AI-job polls — also the FIRST gap. See
/// [buildAiJobPollSchedule].
const Duration kAiJobPollInterval = Duration(milliseconds: 350);

/// Poll BUDGET for a PROFILE EXTRACTION job — the same class of bug TD59 fixed
/// for transcription, on the route it was never applied to.
///
/// THE SERVER'S STRUCTURAL CEILING IS ~50s OF AI ALONE. One extraction job makes
/// TWO sequential provider calls, and the API allows each of them 25s
/// (`PROFILE_JOB_TIMEOUT_MS` in `apps/api/src/ai/ai.service.ts`):
///
///   1. `/profile/parse`     — types the deterministic answer map
///   2. `/profiling/extract` — Phase C, reads the conversation for
///                             `experiences[]` ("A SECOND CALL, AND
///                             DELIBERATELY SO"), when the LLM interview is on
///
/// On top of that sit BullMQ queue pickup, the provenance gates, the projector
/// and the profile write. So the old default — [kAiJobPollMaxAttempts] x
/// [kAiJobPollInterval] = **14s** — did not merely risk the failure, it
/// GUARANTEED it on the real path: the worker was told "Profile taiyaar nahi ho
/// payi. Zyada time lag raha hai." while the server was still working, then
/// completed, billed and stored the profile they had just been told they did not
/// have. Verified on a real device against the live backend.
///
/// The API comment that set 25s reasoned "safe to be this long because NOBODY IS
/// WAITING: the only caller is the BullMQ extraction job, minutes after the
/// interview closed." This screen is what was waiting. Both halves are corrected
/// together, because that assumption is what would re-break this later.
///
/// 90s EXCEEDS THE CEILING WITH MARGIN, the same shape as
/// [kVoiceTranscriptWaitBudget]'s 150s over its own ~140s ceiling. It is a
/// ceiling to STOP the bug, not a tuned value — the real number should come from
/// measured staging p50/p95, and the better fix is to stop BLOCKING on the job
/// at all (show "profile ban rahi hai" and resolve when it lands), which removes
/// the latency dependency instead of lengthening the wait.
const Duration kProfileExtractWaitBudget = Duration(seconds: 90);

/// [kProfileExtractWaitBudget] expressed as poll attempts for
/// [ApiClient.awaitProfileId] (total budget is `attempts x`
/// [kAiJobPollInterval]). [buildAiJobPollSchedule]'s exponential backoff keeps
/// the request COUNT modest across the longer wait — this buys time, not traffic.
const int kProfileExtractPollMaxAttempts =
    90 * 1000 ~/ 350; // kProfileExtractWaitBudget / kAiJobPollInterval ~= 257

/// Poll BUDGET for a VOICE TRANSCRIPTION job (#635 / TD59) — deliberately far
/// larger than the extraction default of [kAiJobPollMaxAttempts] x
/// [kAiJobPollInterval] (14s).
///
/// TD59: the server's STRUCTURAL ceiling for even a SHORT answer is ~140s
/// (storage 20s fetch + Sarvam 60s + translate 60s). A 14s client budget
/// therefore guarantees the exact failure — the client gives up and tells the
/// worker to retry WHILE the server completes, bills and stores the transcript.
/// The transcription budget must EXCEED the server ceiling; 150s covers it with
/// margin, and [buildAiJobPollSchedule]'s exponential backoff keeps the request
/// COUNT modest across the longer wait.
///
/// This is a ceiling to STOP the bug, not a tuned value: the final number should
/// come from measured staging p50/p95. TD59's own preferred prescription is the
/// server-side merge (backend B5), which removes the latency dependency entirely
/// rather than merely lengthening the budget — consume it here once it lands.
const Duration kVoiceTranscriptWaitBudget = Duration(seconds: 150);

/// [kVoiceTranscriptWaitBudget] expressed as poll attempts for
/// [ApiClient.awaitAiJob] (total budget is `attempts x` [kAiJobPollInterval]).
const int kVoiceTranscriptPollMaxAttempts =
    150 * 1000 ~/ 350; // kVoiceTranscriptWaitBudget / kAiJobPollInterval ~= 428

/// Builds the delay schedule for [ApiClient.awaitProfileId] /
/// [ApiClient.awaitAiJob] — one delay per poll, in order (#378).
///
/// The old cadence was a FLAT [pollInterval] repeated [maxAttempts] times:
/// 350ms x 40 = ~3 requests/second sustained for 14s. The *wait* is not the
/// problem — an LLM extraction genuinely takes seconds and the profiling /
/// voice UX is tuned to that budget (see #282) — the *request count* is: up to
/// 40 round-trips per extraction on a metered prepaid connection, holding the
/// cellular radio in its high-power state, with every device on the network
/// hitting `/ai-jobs` in lockstep at the same fixed rate.
///
/// So: same total budget, spent differently. Gaps grow 350ms -> 700ms -> 1.4s
/// -> 2.8s (capped at 8x the base, so a slow job still gets checked a few times
/// a minute), each carries +/-25% jitter so a herd of devices de-syncs, and the
/// tail gap is clamped so the delays sum to EXACTLY
/// `pollInterval * maxAttempts`. Net effect: ~8 requests instead of 40 across
/// the SAME 14s — the wait is never shortened, only the polling is.
///
/// The first poll still fires immediately (no initial delay): a job that is
/// already terminal — a fast/cached transcription, or a re-await after the
/// screen rebuilt — must not be made artificially slower.
List<Duration> buildAiJobPollSchedule({
  int maxAttempts = kAiJobPollMaxAttempts,
  Duration pollInterval = kAiJobPollInterval,
  math.Random? random,
}) {
  final int base = pollInterval.inMicroseconds;
  final int budget = base * maxAttempts;
  if (base <= 0 || budget <= 0) return const <Duration>[];

  final math.Random rnd = random ?? math.Random();
  final int cap = base * 8;
  final List<Duration> delays = <Duration>[];
  int spent = 0;
  int next = base;

  while (spent < budget) {
    // Jitter in [0.75, 1.25). Applied to the UNJITTERED curve so drift can't
    // compound across attempts.
    final int jittered = math.max(1, (next * (0.75 + rnd.nextDouble() * 0.5)).round());
    // Clamp the tail: overrunning would extend the timeout past what callers
    // budgeted, and stopping short would shorten the wait — both are wrong.
    final int delay = spent + jittered >= budget ? budget - spent : jittered;
    delays.add(Duration(microseconds: delay));
    spent += delay;
    next = math.min(next * 2, cap);
  }
  return delays;
}

/// The CLOSED set of `resume.shared` channels — MUST match the server's
/// `ShareResumeSchema` enum EXACTLY (`channel` in apps/api/src/resume/resume.dto.ts):
/// `whatsapp` | `link` | `download` | `other`.
///
/// A drift here would post a channel the server's zod schema rejects (400), so
/// a test pins this set to the published contract rather than trusting it stays
/// in step by hand. PII-FREE BY CONSTRUCTION: a channel is a fixed enum token,
/// never a link, phone, or name — which is exactly why `resume.shared` can
/// carry it (CLAUDE.md §3 Privacy First).
const Set<String> kResumeShareChannels = <String>{
  'whatsapp',
  'link',
  'download',
  'other',
};

/// HTTP client for the NestJS API (see apps/api).
///
/// Base URL is supplied at build time:
///   flutter run --dart-define=API_BASE_URL=http://10.0.2.2:3001
/// (10.0.2.2 is the Android emulator's alias for the host machine.)
///
/// PRIVACY: the worker's raw answers are sent to the API, which stores PII only
/// in the `workers` table and pseudonymizes before any LLM call. This client
/// never talks to an LLM directly.
class ApiClient {
  ApiClient({
    String? baseUrl,
    http.Client? client,
    this.onSessionTokenRefreshed,
    this.onUnauthorized,
    this.onAccountDeleted,
    this.onWorkerSuspended,
    this.currentAuthToken,
  })  : baseUrl = baseUrl ?? resolveApiBaseUrl(),
        _client = client ?? http.Client();

  final String baseUrl;
  final http.Client _client;

  /// Optional callback invoked when a worker-authenticated response hands back a
  /// fresh rolling token in the `x-session-token` header (see WorkerAuthGuard).
  /// Lets the caller (e.g. a screen) update the stored session token so the
  /// session stays alive without a separate refresh call. Never logs the token.
  final void Function(String freshToken)? onSessionTokenRefreshed;

  /// Invoked ONCE when a worker-scoped call comes back 401 (#351).
  ///
  /// Every worker-scoped product call (feed, chat, resume, profile, voice,
  /// notifications, applications) goes through THIS client using
  /// SessionRepository.sessionToken as its bearer — not through AuthedClient's
  /// refresh interceptor. Without this hook a 401 was simply mapped to
  /// UnauthorizedFailure: nothing refreshed with the perfectly good persisted
  /// refresh token, and nothing fired ReauthSignal, so AuthSessionManager stayed
  /// `authenticated` and the router actively BOUNCED the worker away from
  /// /login. Every tab showed "Please log in again" forever with no way out.
  ///
  /// Return true when auth was renewed and the request deserves one retry.
  /// Returning false (or an unrecoverable refresh, which flips the manager to
  /// loggedOut and frees the router) leaves the original 401 to surface.
  final Future<bool> Function()? onUnauthorized;

  /// Invoked ONCE when any response carries the RESERVED account-deleted
  /// contract: HTTP 410 Gone with body `{ "code": "WORKER_ACCOUNT_DELETED" }`
  /// (a valid worker token whose row no longer exists server-side).
  ///
  /// 410 is reserved EXCLUSIVELY for this, and the predicate is deliberately
  /// BOTH the status AND the code — a bare 410 or any other `code` must never
  /// trigger it, because a false destructive logout is unacceptable. The seam
  /// still throws the [ApiException] afterward so the in-flight call fails
  /// cleanly; this hook only lets the app root wipe + return to phone login.
  final void Function()? onAccountDeleted;

  /// Invoked ONCE when any worker-scoped response carries the suspended-account
  /// contract: HTTP 403 `WORKER_ACCOUNT_SUSPENDED` (backend #2562/#2679). This is
  /// the generic-request half of the app-level destination; the /auth/* half is
  /// [AuthedClient.onWorkerSuspended]. The optional restricted token rides along
  /// for the account-delete/consent-withdraw exits only.
  final void Function(WorkerSuspension suspension)? onWorkerSuspended;

  /// Reads the CURRENT bearer, after [onUnauthorized] renewed it. Callers pass
  /// their token by value, so the retry would otherwise re-send the same dead
  /// one and 401 again.
  final String? Function()? currentAuthToken;

  /// Accepts consent for the SESSION worker. Worker-scoped — requires
  /// [authToken]; the subject is taken from the token by `WorkerAuthGuard`,
  /// never from the body.
  ///
  /// There is deliberately no `workerId` parameter. Consent is the DPDP gate
  /// (invariant #6), and while this route was unauthenticated with a body
  /// `worker_id` it could be forged for any worker by anyone. Removing the
  /// parameter makes that unexpressible from the client, rather than merely
  /// discouraged.
  Future<void> acceptConsent({
    required String authToken,
    required List<String> purposes,
    required bool age18Plus,
    String consentVersion = kConsentVersion,
  }) async {
    await _post(
      '/consent/accept',
      <String, dynamic>{
        'consent_version': consentVersion,
        'purposes': purposes,
        // Sign-up age gate (owner ruling 2026-11-04): a real JSON boolean,
        // never the string "true"/"false". The server treats `false` as a
        // terminal answer (403 AGE_BELOW_MINIMUM, no consent row).
        'age_18_plus': age18Plus,
      },
      authToken: authToken,
    );
  }

  /// Withdraws DPDP consent for the SESSION worker (POST /consent/withdraw —
  /// WorkerAuthGuard, no body, 200 `{ ok: true }`). Mirrors [acceptConsent]: the
  /// subject is taken from the bearer, never the body, so there is no id to send.
  ///
  /// SIDE EFFECT the caller MUST honour (confirmed in consent.service.ts): the
  /// server stamps `revokedAt` on the worker's latest consent row AND revokes
  /// EVERY active session (`sessions.revokeAll`), the current device included.
  /// The 200 returns before that token dies, but the next authed call will 401 —
  /// so the client hard-logs-out after a success and the worker must re-login and
  /// re-consent (next login returns `consent_accepted:false`, driving the gate).
  Future<void> withdrawConsent({required String authToken}) async {
    await _post(
      '/consent/withdraw',
      const <String, dynamic>{},
      authToken: authToken,
    );
  }

  /// The caller's LATEST consent row (GET /consent/me — WorkerAuthGuard, #1637).
  ///
  /// Worker-scoped: the worker is the session's, never a param. Purposes come
  /// back verbatim; `[]` when there is no row. This is the server truth the
  /// stop-employer-contact switch renders from — never optimistic local state.
  Future<ConsentStateDto> getConsentState({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/consent/me', authToken: authToken);
    return ConsentStateDto.fromJson(json);
  }

  /// The PER-PURPOSE exit from employer contact (POST
  /// /consent/employer-contact/withdraw — WorkerAuthGuard, E0 C-2).
  ///
  /// NOT `withdrawConsent` above: this keeps profiling / resume / voice and does
  /// NOT revoke sessions. The narrowed purposes are derived SERVER-SIDE; the
  /// request carries no body. Idempotent: a row already omitting both purposes
  /// returns `{ok:true, consent_id:null, withdrawn:[]}` and writes nothing.
  Future<EmployerContactWithdrawDto> withdrawEmployerContact({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/consent/employer-contact/withdraw',
      const <String, dynamic>{},
      authToken: authToken,
    );
    return EmployerContactWithdrawDto.fromJson(json);
  }

  /// The way back IN to employer contact (POST
  /// /consent/employer-contact/grant — WorkerAuthGuard).
  ///
  /// [consentVersion] is the version of the notice the app just SHOWED; the
  /// server rejects (400) anything but its current one. No purpose list is
  /// sent — the server derives it (latest row plus `employer_sharing` and
  /// `employer_messaging`). Idempotent: a row already carrying both returns
  /// `{ok:true, consent_id:null, granted:[]}` and writes nothing. 404 when the
  /// worker has no live consent row.
  Future<EmployerContactGrantDto> grantEmployerContact({
    required String authToken,
    String consentVersion = kConsentVersion,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/consent/employer-contact/grant',
      <String, dynamic>{'consent_version': consentVersion},
      authToken: authToken,
    );
    return EmployerContactGrantDto.fromJson(json);
  }

  /// The notice version and published notice link (GET /consent/notice —
  /// WorkerAuthGuard only, #2753 item 13).
  ///
  /// Worker-authed but NOT consent-gated: the consent screen itself reads it
  /// before the worker has consented. The app compares [kConsentVersion] with
  /// `version` instead of hard-coding the version it certifies, and renders the
  /// privacy link only when `notice_url` is non-null. No switch: the server
  /// answers the same shape either way.
  Future<ConsentNoticeDto> getConsentNotice({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/consent/notice', authToken: authToken);
    return ConsentNoticeDto.fromJson(json);
  }

  /// Whether companies can find the worker in search (GET
  /// /workers/me/search-visibility — #2753 item 6).
  ///
  /// `404` means `SEARCH_EXIT_ENABLED` is off: the control is hidden, never
  /// rendered as a broken switch. A `503` (the table behind the route is
  /// missing) is retryable and surfaces as a failure, not as a hidden control.
  Future<SearchVisibilityDto> getSearchVisibility({
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/search-visibility', authToken: authToken);
    return SearchVisibilityDto.fromJson(json);
  }

  /// Sets the search-visibility switch (PUT /workers/me/search-visibility).
  /// [visible] is the RESULTING state, not a toggle, so a repeat is harmless.
  /// The reply is the same shape as the GET, so no second read is needed.
  Future<SearchVisibilityDto> setSearchVisibility({
    required String authToken,
    required bool visible,
  }) async {
    final Map<String, dynamic> json = await _put(
      '/workers/me/search-visibility',
      <String, dynamic>{'visible': visible},
      authToken: authToken,
    );
    return SearchVisibilityDto.fromJson(json);
  }

  /// The monthly "still looking?" check (GET /workers/me/still-looking —
  /// #2753 item 5).
  ///
  /// `404` means `STILL_LOOKING_CHECK_ENABLED` is off: the caller renders no
  /// card and no banner, never a broken control. A `503` (the table behind the
  /// route is missing) is retryable.
  Future<StillLookingDto> getStillLooking({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/still-looking', authToken: authToken);
    return StillLookingDto.fromJson(json);
  }

  /// Answers the open monthly check, or opens and answers one from Settings
  /// (POST /workers/me/still-looking — #2753 item 5). [answer] is the strict
  /// wire value `yes` | `not_now` | `hired`; the reply is the GET shape, so no
  /// second read is needed. A repeat writes nothing and answers the same body.
  Future<StillLookingDto> answerStillLooking({
    required String authToken,
    required String answer,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/workers/me/still-looking',
      <String, dynamic>{'answer': answer},
      authToken: authToken,
    );
    return StillLookingDto.fromJson(json);
  }

  /// The helper's display name for the pre-code screen (GET /referrals/helper —
  /// UNAUTHENTICATED, #2753 item 12). Sends NO token: the screen comes before
  /// the OTP.
  ///
  /// `404` is the switch off (`REFERRAL_HELPER_NAME_ENABLED`) and reads as
  /// `null`; a `display_name: null` also reads as `null`. Either way the screen
  /// shows nothing. Never logs the code or the name.
  Future<String?> lookupReferralHelperName({required String code}) async {
    try {
      final Map<String, dynamic> json = await _get(
        Uri(path: '/referrals/helper', queryParameters: <String, String>{
          'code': code,
        }).toString(),
      );
      return ReferralHelperDto.fromJson(json).displayName;
    } on ApiException catch (e) {
      if (e.statusCode == 404) return null;
      rethrow;
    }
  }

  /// The worker's match skills and their on/off state (GET
  /// /workers/me/match-skills — WorkerAuthGuard + ConsentGuard, E4 #1828).
  ///
  /// Worker-scoped: the worker is the session's, never a param. Rows with
  /// `wants: false` come back on purpose, so a switched-off skill stays
  /// findable and can be turned back on.
  Future<List<MatchSkillDto>> getMatchSkills({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/match-skills', authToken: authToken);
    final Object? rows = json['skills'];
    if (rows is! List<dynamic>) {
      throw ApiException(502, 'match-skills: missing skills list');
    }
    return rows
        .map(MatchSkillDto.tryParse)
        .whereType<MatchSkillDto>()
        .toList(growable: false);
  }

  /// Turns ONE match skill on or off (PUT
  /// /workers/me/match-skills/:skillId/wants — E4 #1828). [wants] is the
  /// RESULTING state, not a toggle, so a retried call is harmless. Returns the
  /// state the server now holds. `400` = id outside the closed vocabulary;
  /// `404` = a valid id this worker does not hold.
  Future<MatchSkillDto> setMatchSkillWants({
    required String skillId,
    required bool wants,
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _put(
      '/workers/me/match-skills/${Uri.encodeComponent(skillId)}/wants',
      <String, dynamic>{'wants': wants},
      authToken: authToken,
    );
    final Object? echoed = json['skill_id'];
    final Object? held = json['wants'];
    if (echoed is! String || held is! bool) {
      throw ApiException(502, 'match-skills: malformed wants response');
    }
    return MatchSkillDto(skillId: echoed, label: '', wants: held);
  }

  /// Turns EVERY match skill off in one call (POST
  /// /workers/me/match-skills/clear-all — E4 #1828).
  ///
  /// Returns the server's `cleared` as sent. It is NOT a count of switches
  /// this call turned off: the server re-stamps every row the worker holds and
  /// counts them all — rows already off, and rows the list never shows — so a
  /// repeat call answers N, not the `0` its docs promise (#1850). Callers that
  /// need "how many did this turn off" derive it from the list.
  Future<int> clearAllMatchSkills({required String authToken}) async {
    final Map<String, dynamic> json = await _post(
      '/workers/me/match-skills/clear-all',
      const <String, dynamic>{},
      authToken: authToken,
    );
    final Object? cleared = json['cleared'];
    if (cleared is! num) {
      throw ApiException(502, 'match-skills: malformed clear-all response');
    }
    return cleared.toInt();
  }

  /// Starts a chat session. Worker-scoped — requires [authToken]; the worker is
  /// taken from the token (WorkerAuthGuard + ConsentGuard), never from the body.
  ///
  /// Returns the session id plus [ChatSessionStart.openingText] when the API
  /// serves the one-shot opener. The opener is RENDERED ONLY — it is never posted
  /// back as a chat message, so it never enters the stored transcript that
  /// extraction reads.
  /// #1768 — [redo] says THIS POST is the worker tapping "Chat se resume
  /// banayein", not a fallback.
  ///
  /// The two callers were indistinguishable on the wire, and since #1744/#1760
  /// the server needs to tell them apart: on a redo it CLOSES an early-finish
  /// leftover (a live session that has already become the worker's confirmed
  /// profile) before minting the new one. Without the signal it reattaches, so
  /// the redo runs inside the leftover — its answers never become the profile,
  /// and the companion shows the recap during its first answers (TD143).
  ///
  /// A fallback must never carry it: `ensureSession`'s POST happens when the
  /// latest-session read failed, and the worker may still be answering that
  /// session. Closing it on a failed GET would destroy an interview in progress.
  /// An older server ignores the extra key.
  Future<ChatSessionStart> startSession({
    required String authToken,
    bool redo = false,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/chat/session',
      // `confirm_first: true` (ADR-0042 D8, #1523): a new build can render the
      // résumé-confirm as the session's first turn. The server writes NO confirm
      // for a client that does not ask, so an old build (no flag) is unchanged.
      <String, dynamic>{
        'confirm_first': true,
        if (redo) 'redo': true,
      },
      authToken: authToken,
    );
    return ChatSessionStart.fromJson(json);
  }

  /// The worker's LATEST chat session id, or null if they have none (GET
  /// /chat/session/latest). Worker-scoped: the worker is taken from [authToken],
  /// never a param. Lets the app re-attach to the signup profiling session after a
  /// cold restart — the session id is in-memory only, so without this the "Bada
  /// Bhai" tab would start a fresh empty thread and orphan the earlier Q&A. The
  /// response is `{ session_id: <uuid> | null }`.
  Future<String?> latestChatSessionId({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/chat/session/latest', authToken: authToken);
    final Object? id = json['session_id'];
    return id is String && id.isNotEmpty ? id : null;
  }

  /// ADR-0044 / #1750 — how long the Bada Bhai tab waits for
  /// `GET /chat/companion`.
  ///
  /// THE SAME BUDGET AS THE THING IT GATES. It was 5 s, on the reasoning that
  /// the answer "only decides which chat to open" — but giving up early did not
  /// cost a fast decision, it cost the feature: the fallback minted an empty
  /// interview session, and the server's policy then answered `interview` for
  /// six or seven hours. A read that is allowed less time than the session mint
  /// it triggers is the wrong way round, so it now gets [kRequestTimeout] and
  /// the repository retries once, exactly as the latest-session read does.
  static const Duration kCompanionOpenTimeout = kRequestTimeout;

  /// `GET /chat/companion` (ADR-0044) — the post-completion companion's mode and,
  /// for a companion worker, its opening recap. Worker-scoped: the worker is the
  /// bearer's. Throws [ApiException] on non-2xx like every call (a 404 from a
  /// server that predates the route included); the repository turns any failure
  /// into "run today's chat".
  Future<CompanionOpen> getChatCompanion({required String authToken}) async {
    final Map<String, dynamic> json = await _get(
      '/chat/companion',
      authToken: authToken,
      timeout: kCompanionOpenTimeout,
    );
    return CompanionOpen.fromJson(json);
  }

  /// `POST /chat/companion/message` (ADR-0044) — one companion answer, in the
  /// chat reply's own shape. A 409 means the worker is not (or no longer) in
  /// companion mode; the repository turns it into "send this down today's chat".
  /// [submissionId] rides only when non-null, exactly as on [sendMessage].
  Future<ChatReply> sendCompanionMessage({
    required String authToken,
    required String text,
    String? submissionId,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/chat/companion/message',
      <String, dynamic>{
        'text': text,
        if (submissionId != null) 'submission_id': submissionId,
      },
      authToken: authToken,
    );
    return ChatReply.fromJson(json);
  }

  /// `POST /chat/companion/edits/:proposalId/confirm` (ADR-0046 §5.2) — the
  /// worker ticked rows on the edit card and tapped Haan.
  ///
  /// [rowIds] are the ticked rows' server-minted `row_id`s (1..3); the VALUES
  /// never cross the wire. The 200 body is a companion turn. Throws
  /// [ApiException] on non-2xx like every call; the repository maps 404, the
  /// 409 `{reason:"stale", turn}`, and the 409 `{mode:"interview"}`.
  Future<ChatReply> confirmCompanionEdit({
    required String authToken,
    required String proposalId,
    required List<String> rowIds,
    String? submissionId,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/chat/companion/edits/$proposalId/confirm',
      <String, dynamic>{
        'row_ids': rowIds,
        if (submissionId != null) 'submission_id': submissionId,
      },
      authToken: authToken,
    );
    return ChatReply.fromJson(json);
  }

  /// `POST /chat/companion/edits/:proposalId/cancel` (ADR-0046 §5.2) — the
  /// worker tapped Nahi on the edit card. The 200 body is a companion turn;
  /// a 404 means the proposal is already gone.
  Future<ChatReply> cancelCompanionEdit({
    required String authToken,
    required String proposalId,
    String? submissionId,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/chat/companion/edits/$proposalId/cancel',
      <String, dynamic>{
        if (submissionId != null) 'submission_id': submissionId,
      },
      authToken: authToken,
    );
    return ChatReply.fromJson(json);
  }

  /// Posts a worker message. Worker-scoped — requires [authToken]; the worker is
  /// taken from the token, never from the body.
  ///
  /// [submissionId] (#870) is the per-submission id minted by the caller once per
  /// physical send and re-sent verbatim on a retry. ADDITIVE and backward-
  /// compatible: the body stays `{session_id, text}` and the key is added ONLY
  /// when non-null, so an older server (which strips unknown keys) is unaffected.
  ///
  /// [answerSource] is the `answer_source` wire value (`dialog`), added ONLY
  /// when non-null — the location card's Theek hai. Absent reads as `typed`
  /// server-side, so every other send is byte-identical to before.
  Future<ChatReply> sendMessage({
    required String sessionId,
    required String authToken,
    required String text,
    String? submissionId,
    String? answerSource,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/chat/message',
      <String, dynamic>{
        'session_id': sessionId,
        'text': text,
        if (submissionId != null) 'submission_id': submissionId,
        if (answerSource != null) 'answer_source': answerSource,
      },
      authToken: authToken,
      // #2160 — a live-news turn legitimately outruns the app-wide 15 s. See
      // [kChatMessageTimeout].
      timeout: kChatMessageTimeout,
    );
    return ChatReply.fromJson(json);
  }

  /// Fetches the persisted chat transcript, oldest-first (#502 transcript
  /// hydration — GET /chat/sessions/:sessionId/messages). Worker-scoped: requires
  /// [authToken]; the server proves the session belongs to the token's worker
  /// (a 404 for not-found OR not-owner — no existence oracle). Used to REDRAW a
  /// conversation whose in-memory transcript was lost (a >5min background re-lock
  /// rebuilds [ChatBloc] with only its opener). The response is
  /// `{ messages: [{direction, body_text, created_at}] }` in chronological order
  /// — do NOT re-sort; the server already guarantees it.
  Future<List<SessionMessage>> listSessionMessages({
    required String sessionId,
    required String authToken,
  }) async =>
      (await listSessionTranscript(sessionId: sessionId, authToken: authToken))
          .messages;

  /// #2258 — the same read as [listSessionMessages], plus the server's
  /// `session_ended_at`, so a cold reopen can draw the "End of conversation"
  /// marker the live close draws.
  Future<SessionTranscript> listSessionTranscript({
    required String sessionId,
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _get(
      '/chat/sessions/$sessionId/messages',
      authToken: authToken,
    );
    return SessionTranscript.fromJson(json);
  }

  /// Extracts the worker's profile from their chat answers.
  ///
  /// Extraction runs as a background job on the API. This method enqueues the
  /// job (POST /profile/extract -> 202) and then polls
  /// GET /workers/me/ai-jobs/{id} until
  /// the job completes, returning the resulting `profile_id`. Callers can treat
  /// this as a single awaitable that yields a usable profile id.
  ///
  /// Throws [ApiException] if the job fails, or [ProfileExtractionTimeout] if it
  /// does not finish within the bounded poll budget.
  Future<String> extractProfile({
    required String authToken,
    String? sessionId,
  }) async {
    final EnqueueResult enqueued = await enqueueProfileExtraction(
      authToken: authToken,
      sessionId: sessionId,
    );
    return awaitProfileId(enqueued.aiJobId, authToken: authToken);
  }

  /// Enqueues a profile-extraction job. Returns the job id to poll. Worker-scoped
  /// — requires [authToken]; the worker is taken from the token, not the body.
  Future<EnqueueResult> enqueueProfileExtraction({
    required String authToken,
    String? sessionId,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/profile/extract',
      <String, dynamic>{
        if (sessionId != null) 'session_id': sessionId,
      },
      authToken: authToken,
    );
    return EnqueueResult.fromJson(json);
  }

  /// Fetches the current state of an async AI job — `GET /workers/me/ai-jobs/{id}`.
  ///
  /// Worker-scoped and AUTHENTICATED. This used to call the ops route
  /// `GET /ai-jobs/{id}` with no credential at all; once that route was put behind
  /// InternalServiceGuard every poll 401'd, which broke profile extraction and voice
  /// transcription in any real build (mocks hid it). The worker route enforces
  /// ownership server-side, so a job belonging to someone else answers 404 — the
  /// same answer as a job that does not exist.
  Future<AiJob> getAiJob(String aiJobId, {required String authToken}) async {
    final Map<String, dynamic> json = await _get(
      '/workers/me/ai-jobs/$aiJobId',
      authToken: authToken,
    );
    return AiJob.fromJson(json);
  }

  /// Polls [getAiJob] until the job completes and yields a `profile_id`.
  ///
  /// Bounded poll over a total budget of `maxAttempts * pollInterval`
  /// ([kProfileExtractWaitBudget], 90s by default), spent on a jittered
  /// exponential-backoff schedule rather than a flat 350ms drumbeat (#378 —
  /// same wait, far fewer requests; see [buildAiJobPollSchedule]). Throws
  /// [ApiException] if the job fails, or [ProfileExtractionTimeout] if the
  /// budget is exhausted while still queued/running.
  ///
  /// THE DEFAULT IS NOT [kAiJobPollMaxAttempts], and that is the fix rather than
  /// a preference: 14s is under a THIRD of the server's ~50s structural ceiling
  /// for this job, so it timed out on the real path every time. See
  /// [kProfileExtractWaitBudget] for the arithmetic.
  Future<String> awaitProfileId(
    String aiJobId, {
    required String authToken,
    int maxAttempts = kProfileExtractPollMaxAttempts,
    Duration pollInterval = kAiJobPollInterval,
  }) async {
    final List<Duration> schedule = buildAiJobPollSchedule(
      maxAttempts: maxAttempts,
      pollInterval: pollInterval,
    );
    for (int attempt = 0; attempt < schedule.length; attempt++) {
      final AiJob job = await getAiJob(aiJobId, authToken: authToken);
      if (job.isCompleted) {
        final String? profileId = job.profileId;
        if (profileId == null || profileId.isEmpty) {
          throw ApiException(502, 'profile job completed without a profile id');
        }
        return profileId;
      }
      if (job.isFailed) {
        // The server no longer sends the raw failure reason (it can carry
        // infrastructure detail). This message was the fallback anyway: the UI
        // maps on status code, never on the text.
        throw ApiException(502, 'profile extraction failed');
      }
      await Future<void>.delayed(schedule[attempt]);
    }
    throw ProfileExtractionTimeout(aiJobId);
  }

  /// Confirms a profile. Worker-scoped — requires [authToken]; the worker is
  /// taken from the token, never from the body.
  ///
  /// Returns the server's post-confirm destination (`next`): `"trade_form"` for
  /// a form-sourced profile, `"chat_complete"` for a chat-sourced one — straight
  /// to résumé building, never the trade form — or null on an older server /
  /// a pre-migration row, where the caller keeps today's `GET /profiling/form`
  /// probe. Additive: an absent key parses to null.
  Future<String?> confirmProfile({
    required String authToken,
    required String profileId,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/profile/confirm',
      <String, dynamic>{
        'profile_id': profileId,
      },
      authToken: authToken,
    );
    return json['next'] is String ? json['next'] as String : null;
  }

  /// POST /profile/corrections (#1595 — the client half of #1593): correct
  /// extracted fields on the worker's own profile, anchored to the pinned
  /// interview session.
  ///
  /// [corrections] carries 1–5 entries with unique fields (validated
  /// server-side; the cubit validates first so a worker never waits on a
  /// 400 for a client bug). Returns counts only — the caller re-reads the
  /// existing GETs to show updated values.
  ///
  /// Throws [ApiException]: 404 when the worker owns neither the profile
  /// nor the session (no oracle — same null for both); 409 carrying a
  /// stable reason code — `unpinned_road_deferred` (session has no durable
  /// pack pin: in-progress, abandoned, form-road — surface, do not retry)
  /// or `correction_cap_reached` (lifetime budget spent — disable the
  /// affordance). See [correctionRejectedOf].
  Future<CorrectionsApplied> postProfileCorrections({
    required String authToken,
    required String profileId,
    required String sessionId,
    required List<ExtractedCorrection> corrections,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/profile/corrections',
      <String, dynamic>{
        'profile_id': profileId,
        'session_id': sessionId,
        'corrections': corrections.map((c) => c.toJson()).toList(),
      },
      authToken: authToken,
    );
    return CorrectionsApplied.fromJson(json);
  }

  /// Records the worker's real name (PATCH /workers/me/name). Worker-scoped —
  /// requires [authToken] (WorkerAuthGuard + ConsentGuard); the worker is taken
  /// from the token, never from the body. The name is PII: it is sent once over
  /// TLS, encrypted at rest by the API, and NEVER returned or logged. The
  /// response is only `{ ok: true }`, so nothing is parsed back.
  Future<void> updateName({
    required String fullName,
    required String authToken,
    String? city,
    String? state,
  }) async {
    await _patch(
      '/workers/me/name',
      <String, dynamic>{
        'full_name': fullName,
        // city/state persist for real (#1428) to `workers.current_city` /
        // `current_state` — see NameRepository's doc. Both stay off the body
        // when null, so a plain name-only submit (the resume-edit screen's
        // rename) is byte-identical to before.
        if (city != null) 'city': city,
        if (state != null) 'state': state,
      },
      authToken: authToken,
    );
  }

  /// POST /workers/me/actions/batch (#707) — record worker engagement action
  /// signals on the event spine (WorkerAuthGuard + ConsentGuard). The acting
  /// worker comes from [authToken]; the body carries NO worker_id (the schema is
  /// strict). [actions] is a list of `{action_type, source_surface, context}` —
  /// `context` is ids/enums/counts only, never worker text (a fail-closed PII
  /// guard rejects it server-side). Best-effort telemetry: the caller swallows
  /// failures and never retries on a critical path.
  Future<void> recordWorkerActions({
    required String authToken,
    required List<Map<String, dynamic>> actions,
  }) async {
    await _post(
      '/workers/me/actions/batch',
      <String, dynamic>{'actions': actions},
      authToken: authToken,
    );
  }

  /// POST /workers/me/feedback — the worker's free-text app feedback for the
  /// admin console. Worker-scoped (WorkerAuthGuard + ConsentGuard); the worker
  /// comes from [authToken], never the body. [category] is an OPTIONAL coarse tag
  /// (a fixed enum wire token) and [message] is the worker's own words. The
  /// response is only `{ ok: true }`, so nothing is parsed back.
  ///
  /// [screen] is the ROUTE PATTERN the worker was on when they tapped Feedback
  /// (`/jobs/:id/apply`), already normalized by [normalizeScreenContext] — never a
  /// concrete path, so it carries no identifier. OPTIONAL on the wire: the key is
  /// omitted when it is null, which is what every already-released build sends.
  ///
  /// [attachmentPaths] are the server-owned storage keys of up to 3 images the
  /// worker attached (`feedback-attachments/<workerId>/<uuid>.jpg`), each minted
  /// by [mintFeedbackAttachmentUploadUrl] and PUT to storage BEFORE this call. It
  /// is OMITTED from the body when null OR empty, so a submission with no image is
  /// byte-identical to what every already-released build sends (and the retry-
  /// without-`screen` path below is unaffected). The server re-validates each path
  /// against the minted-key regex — the client never asserts ownership.
  ///
  /// BACKEND: the endpoint is owned by the API/admin team (raised separately) —
  /// this is the client half of the contract.
  Future<void> submitFeedback({
    required String authToken,
    required String message,
    String? category,
    String? screen,
    List<String>? attachmentPaths,
  }) async {
    await _post(
      '/workers/me/feedback',
      <String, dynamic>{
        'message': message,
        if (category != null) 'category': category,
        if (screen != null) 'screen': screen,
        if (attachmentPaths != null && attachmentPaths.isNotEmpty)
          'attachment_paths': attachmentPaths,
      },
      authToken: authToken,
    );
  }

  /// POST /workers/me/feedback/attachment/upload-url — mints a signed slot for ONE
  /// feedback image (up to 3 per submission). Worker from [authToken]; the body is
  /// EMPTY — the SERVER chooses the object key
  /// (`feedback-attachments/<workerId>/<uuid>.jpg`). The bytes are then PUT to
  /// `upload_url` (RealFeedbackAttachmentUploader) and the returned `storage_path`
  /// rides back on [submitFeedback]'s `attachment_paths`.
  ///
  /// A 503 means feedback attachments are dormant server-side (bucket unset); a
  /// 404 that this endpoint is not deployed on that build. The caller treats both
  /// as "drop this image" — the worker's TEXT feedback still sends. Reuses
  /// [PhotoUploadTicket] (identical wire shape: `storage_path` / `upload_url` /
  /// `expires_in`). PRIVACY: the returned url is SIGNED — never log it.
  Future<PhotoUploadTicket> mintFeedbackAttachmentUploadUrl({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/workers/me/feedback/attachment/upload-url',
      <String, dynamic>{},
      authToken: authToken,
    );
    return PhotoUploadTicket.fromJson(json);
  }

  /// GET /workers/me/resume-fields — the worker-editable "safe fields" (their OWN
  /// name spelling + display prefs) for the edit screen. Worker-scoped
  /// (WorkerAuthGuard + ConsentGuard); the worker is taken from [authToken], never
  /// the body. `full_name` is a self-read of the owner's own name (never logged).
  Future<ResumeFieldsDto> getResumeFields({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/resume-fields', authToken: authToken);
    return ResumeFieldsDto.fromJson(json);
  }

  /// PATCH /workers/me/resume-prefs — persist the resume display prefs. Sends both
  /// flags (the backend requires at least one). Worker from [authToken]; the
  /// response is only `{ ok: true }`, so nothing is parsed back.
  Future<void> updateResumePrefs({
    required bool showPhoto,
    required bool nightShiftReady,
    required String authToken,
  }) async {
    await _patch(
      '/workers/me/resume-prefs',
      <String, dynamic>{
        'show_photo': showPhoto,
        'night_shift_ready': nightShiftReady,
      },
      authToken: authToken,
    );
  }

  /// GET /workers/me/work-preferences/options (#1296) — the chip vocabulary for
  /// the post-interview finishing form. Each field is a `{ slug: "English label" }`
  /// map; the English labels are what print on the résumé, so the client renders
  /// chips from THIS rather than a hard-coded list that would drift from the
  /// server enum. Worker from [authToken].
  Future<WorkPrefOptionsDto> getWorkPreferenceOptions({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _get(
      '/workers/me/work-preferences/options',
      authToken: authToken,
    );
    return WorkPrefOptionsDto.fromJson(json);
  }

  /// GET /workers/me/work-preferences (#1504) — the caller's STORED answers,
  /// in the PUT's own field names. Used by the profile/resume display to read
  /// the chat-captured `languages` / `work_types` (with the legacy `job_type`
  /// fallback). `null` = no row, `[]` = a stored "none of these". Worker from
  /// [authToken].
  Future<WorkPreferencesDto> getWorkPreferences({
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/work-preferences', authToken: authToken);
    return WorkPreferencesDto.fromJson(json);
  }

  /// GET /workers/me/employment (#1504, wired by #1710) — the worker's STORED
  /// work history, in the PUT's own entry shapes.
  ///
  /// THE PUT REPLACES THE WHOLE LIST, so every page that writes it must read
  /// this first. `MyEmploymentDto.expectedExistingCount` is what that PUT then
  /// sends back as `expected_existing_count`.
  ///
  /// PRIVACY: employer names and work descriptions are free text — never log
  /// the parsed result.
  Future<MyEmploymentDto> getMyEmployment({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/employment', authToken: authToken);
    return MyEmploymentDto.fromJson(json);
  }

  /// PUT /workers/me/employment (#1296) — REPLACES the worker's whole work-history
  /// list (sending `[]` clears it). [employments] are the already-wire-shaped
  /// entry maps (the repository builds them from typed models, so this stays
  /// HTTP-only). Worker from [authToken]; the response `{ ok, employer_count }`
  /// echoes no employer name, so nothing is parsed back.
  ///
  /// [expectedExistingCount] (#1504, sent since #1710) is the number of stored
  /// rows the caller PREFILLED FROM — `employments.length + unreadable_count`
  /// of the [getMyEmployment] read. It does two things at once:
  ///
  ///  1. OPTIMISTIC CONCURRENCY. The server compares it with the rows the
  ///     replace transaction actually reads and answers **409** when they
  ///     differ ("work history changed since it was loaded; reload and
  ///     retry"), before the delete — so a save built on a stale prefill
  ///     never lands. The caller must reload and rebuild, never re-send.
  ///  2. IT IS THE NEW-BUILD SIGNAL. Its ABSENCE tells the server this is an
  ///     old client, whose `[]` is a tap-through rather than a deliberate
  ///     clear, so an empty list is preserved instead of clearing. With it,
  ///     `[]` clears, as the endpoint always meant.
  ///
  /// Null therefore means "I did not read the stored list" and must be used
  /// only where that is true.
  Future<void> updateEmployment({
    required List<Map<String, dynamic>> employments,
    required String authToken,
    int? expectedExistingCount,
  }) async {
    await _put(
      '/workers/me/employment',
      <String, dynamic>{
        'employments': employments,
        if (expectedExistingCount != null)
          'expected_existing_count': expectedExistingCount,
      },
      authToken: authToken,
    );
  }

  /// PUT /workers/me/employment/:employmentId/description-source (#1353/#1354) —
  /// records which text should print for ONE work-history entry: `own_words`
  /// keeps what the worker typed, `polished` (re-)selects the model's rewrite.
  /// Reversible in both directions, no penalty either way. Worker-scoped
  /// (WorkerAuthGuard): ownership is proved INSIDE the update (it joins back to
  /// `worker_employment` on the session's worker id), so [employmentId] not
  /// belonging to this worker — or not existing at all — is a 404, surfaced as
  /// [ApiException] like any other failure, never a silent no-op. The response
  /// is `{ ok, stints_updated }`; nothing is parsed back — the caller re-fetches
  /// [getResumeDocument] to see the choice reflected, matching this app's usual
  /// write-then-reload convention.
  Future<void> setEmploymentDescriptionSource({
    required String employmentId,
    required bool ownWords,
    required String authToken,
  }) async {
    await _put(
      '/workers/me/employment/$employmentId/description-source',
      <String, dynamic>{'source': ownWords ? 'own_words' : 'polished'},
      authToken: authToken,
    );
  }

  /// PUT /workers/me/answers/:attributeKey/text-source (#1492, migration 0103) —
  /// the same choice as [setEmploymentDescriptionSource], for a free-text ANSWER
  /// rather than a work-history entry. The fresher's `iti_project_work` sentence
  /// is the case it exists for: he has no employments, so the #1354 affordance
  /// had nothing to hang on, and he could see his training sentence rewritten
  /// without being able to refuse it.
  ///
  /// THE BODY IS BYTE-IDENTICAL to the employment route's, deliberately — one
  /// shape to learn, not two. `own_words` is the refusal; `polished` puts the
  /// rewrite back.
  ///
  /// [attributeKey] comes from the document's `own_words_key`, never a hardcoded
  /// string: the server allow-lists which answers may be re-sourced, and a key
  /// it rejects is a 400. A key that is not this worker's, or does not exist, is
  /// a 404 — the same no-existence-oracle contract, surfaced as [ApiException]
  /// rather than a silent no-op.
  ///
  /// The write ENQUEUES a résumé re-render server-side; nothing is parsed back.
  /// The caller re-fetches [getResumeDocument], this app's usual
  /// write-then-reload convention.
  Future<void> setAnswerTextSource({
    required String attributeKey,
    required bool ownWords,
    required String authToken,
  }) async {
    await _put(
      '/workers/me/answers/$attributeKey/text-source',
      <String, dynamic>{'source': ownWords ? 'own_words' : 'polished'},
      authToken: authToken,
    );
  }

  /// PUT /workers/me/work-preferences (#1296) — the closed-set finishing pages.
  /// [fields] is the already-built body: an ABSENT key leaves the stored value
  /// alone, an empty list clears that row ("none of these"), and a `null` scalar
  /// un-ticks it — the repository owns that three-state shaping. A city the
  /// gazetteer cannot resolve is a 400 naming the value, surfaced as an
  /// [ApiException] the caller shows rather than swallows. Worker from [authToken].
  Future<void> updateWorkPreferences({
    required Map<String, dynamic> fields,
    required String authToken,
  }) async {
    await _put(
      '/workers/me/work-preferences',
      fields,
      authToken: authToken,
    );
  }

  /// GET /workers/me/qualifications/options (#1384/#1385, migration 0098) —
  /// the slug→label vocabulary for the `qualifications` marker's education
  /// chips. Same contract shape as [getWorkPreferenceOptions] and for the
  /// same reason: render chips from THIS, never a hard-coded copy. Worker
  /// from [authToken].
  Future<QualificationOptionsDto> getQualificationOptions({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _get(
      '/workers/me/qualifications/options',
      authToken: authToken,
    );
    return QualificationOptionsDto.fromJson(json);
  }

  /// GET /workers/me/skills/options (#1596) — the canonical skill catalogue
  /// (`{skills: [{skill_id, label}]}`, taxonomy order) a [SkillsCorrection]
  /// picks its ids from. Static vocabulary, no worker data; worker + consent
  /// guarded like its write route. Worker from [authToken].
  Future<List<CatalogueOptionDto>> getSkillOptions({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _get(
      '/workers/me/skills/options',
      authToken: authToken,
    );
    return CatalogueOptionDto.listFromJson(json['skills'], idKey: 'skill_id');
  }

  /// GET /workers/me/machines/options (#1596) — the canonical machine
  /// catalogue (`{machines: [{machine_id, label}]}`, taxonomy order) a
  /// [MachinesCorrection] picks its ids from. Same posture as
  /// [getSkillOptions].
  Future<List<CatalogueOptionDto>> getMachineOptions({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _get(
      '/workers/me/machines/options',
      authToken: authToken,
    );
    return CatalogueOptionDto.listFromJson(
      json['machines'],
      idKey: 'machine_id',
    );
  }

  /// PUT /workers/me/qualifications (#1384/#1385, migration 0098) — the
  /// worker's own certificates + education rows. [fields] is the already
  /// TRI-STATE-shaped body the repository builds
  /// (`TradeFormQualifications.toJson`): a key OMITTED leaves the stored rows
  /// for that half alone, `[]` clears them ("I have none" — a real answer),
  /// and a populated list REPLACES them in the given order (stored as
  /// `sort_order`, never re-sorted). Sending neither key is a deliberate 400
  /// the server names explicitly — see `worker-qualifications.dto.ts`.
  /// Worker from [authToken]; the response carries only counts, so nothing is
  /// parsed back.
  Future<void> updateQualifications({
    required Map<String, dynamic> fields,
    required String authToken,
  }) async {
    await _put(
      '/workers/me/qualifications',
      fields,
      authToken: authToken,
    );
  }

  /// GET /workers/me/whatsapp (Layer A (a), ADR-0042 D9) — the worker's OWN
  /// optional WhatsApp number. Worker-scoped; the value is PII and never
  /// logged/evented. `whatsapp: null` + `has_whatsapp: true` means stored but
  /// unreadable (a retired key / tampered row) — the UI must never offer to
  /// "replace" a number that merely failed to read.
  Future<MyWhatsappDto> getMyWhatsapp({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/whatsapp', authToken: authToken);
    return MyWhatsappDto.fromJson(json);
  }

  /// PUT /workers/me/whatsapp (Layer A (a)) — set, replace or clear the number.
  /// [whatsapp] is E.164 (`+919876543210`) or null to CLEAR; the server never
  /// guesses a country code (a guessed prefix stores a wrong number on a
  /// résumé). The response carries no value back.
  Future<void> setMyWhatsapp({
    required String? whatsapp,
    required String authToken,
  }) async {
    await _put(
      '/workers/me/whatsapp',
      <String, dynamic>{'whatsapp': whatsapp},
      authToken: authToken,
    );
  }

  /// GET /workers/me/languages (Layer A (b), migration 0110) — the worker's
  /// stored rows in the PUT's own shape. `partial` warns the client not to
  /// re-send the list unedited (a withheld row would be erased).
  Future<MyLanguagesDto> getMyLanguages({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/languages', authToken: authToken);
    return MyLanguagesDto.fromJson(json);
  }

  /// PUT /workers/me/languages (Layer A (b)) — REPLACES the whole list (`[]`
  /// clears). Each entry names a closed slug and must tick at least one ability.
  Future<void> setMyLanguages({
    required List<LanguageAbilityDto> languages,
    required String authToken,
  }) async {
    await _put(
      '/workers/me/languages',
      <String, dynamic>{
        'languages':
            languages.map((LanguageAbilityDto l) => l.toJson()).toList(),
      },
      authToken: authToken,
    );
  }

  /// GET /workers/me/occupations (Layer A (f), migration 0114) — the worker's
  /// secondary occupations, labelled for display. `label` is read-only and must
  /// NOT be echoed back.
  Future<MyOccupationsDto> getMyOccupations({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/occupations', authToken: authToken);
    return MyOccupationsDto.fromJson(json);
  }

  /// PUT /workers/me/occupations (Layer A (f)) — REPLACES the whole list
  /// (`[]` clears; ≤4). Sends `role_id` only — the PUT schema is `.strict()`
  /// precisely so a client-typed label can never reach the database.
  Future<void> setMyOccupations({
    required List<String> roleIds,
    required String authToken,
  }) async {
    await _put(
      '/workers/me/occupations',
      <String, dynamic>{
        'occupations': roleIds
            .map((String id) => <String, dynamic>{'role_id': id})
            .toList(),
      },
      authToken: authToken,
    );
  }

  /// GET /workers/me/qualifications (#1504) — the worker's stored certificates,
  /// educations and (Layer A (d)) trainings, in the PUT's own shapes. `partial`
  /// names the list(s) that lost a withheld row.
  ///
  /// PRIVACY: `licence_number`/`licence_expiry` are worker-self only and must
  /// never be logged.
  Future<MyQualificationsDto> getMyQualifications({
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/qualifications', authToken: authToken);
    return MyQualificationsDto.fromJson(json);
  }

  /// POST /workers/me/portfolio/upload-url (Layer A (e), migration 0113) —
  /// mints a signed slot for ONE portfolio photo/video. The server chooses the
  /// object key (`portfolio/<workerId>/<uuid>.<ext>`); the bytes are PUT to
  /// `upload_url` and the returned `storage_key` rides back on
  /// [setMyPortfolio]. A 503 means the media bucket is not configured
  /// (infra blocker) — callers keep only the `link` kind working.
  /// PRIVACY: the returned url is SIGNED — never log it.
  Future<PortfolioUploadTicket> requestPortfolioUploadUrl({
    required String kind,
    required String contentType,
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/workers/me/portfolio/upload-url',
      <String, dynamic>{'kind': kind, 'content_type': contentType},
      authToken: authToken,
    );
    return PortfolioUploadTicket.fromJson(json);
  }

  /// GET /workers/me/portfolio (Layer A (e)) — the worker's samples; media
  /// arrives as short-lived signed URLs. PRIVACY: signed URLs are credentials —
  /// never log or persist them.
  Future<MyPortfolioDto> getMyPortfolio({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/portfolio', authToken: authToken);
    return MyPortfolioDto.fromJson(json);
  }

  /// PUT /workers/me/portfolio (Layer A (e)) — REPLACES the whole list. A
  /// `storage_key` not minted for this worker 404s; a `link` carries an http(s)
  /// url. Captions are free text and server-screened for PII.
  Future<void> setMyPortfolio({
    required List<PortfolioItemDto> items,
    required String authToken,
  }) async {
    await _put(
      '/workers/me/portfolio',
      <String, dynamic>{
        'items': items.map((PortfolioItemDto i) => i.toJson()).toList(),
      },
      authToken: authToken,
    );
  }

  /// POST /workers/me/photo/upload-url (ADR-0032) — mints a signed slot for the
  /// profile-photo bytes. Worker from [authToken]; the body is empty JSON — the
  /// SERVER chooses the object key. The bytes are then PUT to `upload_url`
  /// (RealPhotoUploader) and the returned `storage_path` is registered via
  /// [confirmPhoto]. A 503 means photos are not enabled server-side.
  /// PRIVACY: the returned url is SIGNED — never log it.
  Future<PhotoUploadTicket> requestPhotoUploadUrl({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/workers/me/photo/upload-url',
      <String, dynamic>{},
      authToken: authToken,
    );
    return PhotoUploadTicket.fromJson(json);
  }

  /// POST /workers/me/photo (ADR-0032) — confirms the uploaded photo: the server
  /// re-verifies the minted path belongs to this worker and validates the object
  /// (JPEG/PNG ≤ 2MB) before persisting the pointer. Worker from [authToken].
  Future<void> confirmPhoto({
    required String storagePath,
    required String authToken,
  }) async {
    await _post(
      '/workers/me/photo',
      <String, dynamic>{'storage_path': storagePath},
      authToken: authToken,
    );
  }

  /// GET /workers/me/photo-url (ADR-0032) — a short-lived signed READ url for the
  /// worker's OWN photo. 404 when no photo (callers map that to "none", not an
  /// error); 503 while photos are disabled. PRIVACY: the url is SIGNED — fetch on
  /// view, hold in memory only, never log or persist it.
  Future<String> getMyPhotoUrl({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/photo-url', authToken: authToken);
    return json['url'] as String? ?? '';
  }

  /// DELETE /workers/me/photo (ADR-0032) — removes the worker's photo (pointer +
  /// object). Idempotent server-side; worker from [authToken].
  Future<void> deleteMyPhoto({required String authToken}) async {
    await _delete('/workers/me/photo', authToken: authToken);
  }

  /// GET /workers/me/profile — worker-self view of the current profile + latest
  /// generated resume. Used to restore `profileId` (and reuse an existing resume)
  /// after a login that skipped in-session profiling.
  Future<WorkerProfileBundle> getWorkerProfile({
    required String workerId,
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/profile', authToken: authToken);
    return WorkerProfileBundle.fromJson(json);
  }

  /// POST /resume/generate — worker-scoped (TD70 item 5): requires [authToken]
  /// (WorkerAuthGuard); the server derives the worker from the token. The body
  /// worker_id is legacy back-compat and MUST match the session worker (else 404).
  Future<ResumeResult> generateResume({
    required String workerId,
    required String profileId,
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/resume/generate',
      <String, dynamic>{
        'worker_id': workerId,
        'profile_id': profileId,
      },
      authToken: authToken,
    );
    return ResumeResult.fromJson(json);
  }

  /// GET /resume/document (#1343) — the worker's OWN latest resume as
  /// STRUCTURED DATA: the SAME projection the PDF template renders from, so
  /// the resume tab stops re-parsing `resume_text` for `Label: value` lines.
  ///
  /// Worker-scoped: requires [authToken] (WorkerAuthGuard + ConsentGuard on
  /// the server). NO resume id in the path — unlike [downloadResume] /
  /// [shareResume], the server derives BOTH the worker AND which resume from
  /// the session token alone, so there is nothing here to enumerate.
  ///
  /// `document: null` in a successful response is an ORDINARY, non-error
  /// answer (every resume rendered before this column shipped has none, and
  /// one still pending its first render has none either) — [ResumeDocumentResponse]
  /// carries it through as null rather than throwing, and the CALLER must fall
  /// back to the existing `resume_text` rendering on it. A 404 ("no resume row
  /// at all yet") is left to throw as [ApiException] like any other failure.
  Future<ResumeDocumentResponse> getResumeDocument({
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/resume/document', authToken: authToken);
    return ResumeDocumentResponse.fromJson(json);
  }

  /// The worker's resume HISTORY — the newest few, newest first, each labelled
  /// with the flow that produced it (GET /resume/history, ADR-0043 / #1687).
  /// WorkerAuthGuard + ConsentGuard: the worker is the token's, and there is no
  /// id in the path. The server sends `Cache-Control: no-store` because the app
  /// POLLS this route while an accepted update is in flight (#1688).
  ///
  /// The body also carries `pending_update`, which is how the app knows an
  /// update the worker accepted in chat is still on its way.
  ///
  /// CALLERS MUST TOLERATE ITS ABSENCE, and not only as a 404. On a server
  /// built before ADR-0043 this literal path falls through to `@Get(":id")`,
  /// which is behind `InternalServiceGuard` — so an old server answers **401**,
  /// not 404. `ResumeRepositoryImpl.loadResumeHistory` is where that is
  /// absorbed; see its docblock. PRIVACY: rows carry ids only, never a signed
  /// url — a card mints its own at tap time through [downloadResume].
  Future<ResumeHistory> getResumeHistory({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/resume/history', authToken: authToken);
    return ResumeHistory.fromJson(json);
  }

  /// RÉSUMÉ SKINS (#1808, server #1801) — `GET /resume/skin`.
  ///
  /// Worker-scoped (WorkerAuthGuard + ConsentGuard). The server answers
  /// `{enabled, skin, skins}`; with `RESUME_SKINS_ENABLED` off it answers
  /// `enabled: false` and the app shows no picker, which is why this is safe to
  /// ship before the flag is ever turned on.
  Future<ResumeSkinState> getResumeSkin({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/resume/skin', authToken: authToken);
    return ResumeSkinState.fromJson(json);
  }

  /// `PUT /resume/skin` (#1808) — records the worker's choice.
  ///
  /// The server re-renders the latest résumé only when the printed skin really
  /// changes, and says which happened in `change`. A repeated or double-tapped
  /// SAME choice is a 200 `"unchanged"`, never an error; a 404 means the flag is
  /// off and a 409 means a concurrent different first choice won, so the caller
  /// re-fetches rather than guessing.
  Future<ResumeSkinChange> putResumeSkin({
    required String skin,
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _put(
      '/resume/skin',
      <String, dynamic>{'skin': skin},
      authToken: authToken,
    );
    return ResumeSkinChange.fromJson(json);
  }

  /// Fetches a short-lived SIGNED url to the worker's own resume PDF
  /// (GET /resume/:id/download — ADR-0009 Stream C / G1c). Worker-scoped:
  /// requires [authToken] (WorkerAuthGuard); the server derives the worker from
  /// the token and emits `resume.downloaded`. PRIVACY: the returned url embeds a
  /// token and must NEVER be logged.
  Future<ResumeDownload> downloadResume({
    required String resumeId,
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/resume/$resumeId/download', authToken: authToken);
    return ResumeDownload.fromJson(json);
  }

  /// Reports that the worker shared their resume (POST /resume/:id/share —
  /// WorkerAuthGuard; the server derives the worker from the token and emits
  /// `resume.shared`, so the metric stops reading zero-by-construction, #1317).
  /// Worker-scoped: requires [authToken].
  ///
  /// [channel] is one of the CLOSED [kResumeShareChannels] enum
  /// (whatsapp | link | download | other) — NEVER a link or any PII; the server
  /// re-validates it against the same closed set (`ShareResumeSchema`) and a
  /// value outside it is a 400. Best-effort telemetry: the caller fires this
  /// AFTER a successful native share and swallows any failure, so a lost report
  /// never costs the worker their share. The response is `{ ok }`, so nothing is
  /// parsed back.
  Future<void> shareResume({
    required String resumeId,
    required String channel,
    required String authToken,
  }) async {
    await _post(
      '/resume/$resumeId/share',
      <String, dynamic>{'channel': channel},
      authToken: authToken,
    );
  }

  /// Fetches a short-lived SIGNED url to a trade's interview-kit PDF
  /// (GET /interview-kit/:tradeKey/download). PUBLIC route — the content is
  /// per-trade and PII-free, so NO auth token is sent. [tradeKey] is a lowercase
  /// slug. PRIVACY: the returned url embeds a token and must NEVER be logged.
  Future<InterviewKitDownload> downloadInterviewKit(String tradeKey) async {
    final Map<String, dynamic> json =
        await _get('/interview-kit/$tradeKey/download?source=worker_app');
    return InterviewKitDownload.fromJson(json);
  }

  /// Lists the wired interview kits (GET /interview-kits). PUBLIC route — content
  /// is per-trade and PII-free, so NO auth token is sent (per-IP rate-limited
  /// server-side; a 429 surfaces as RateLimitedFailure via mapError). Response is
  /// `{ kits: [{trade_key, display_name}] }`; an empty list is a valid "no kits".
  Future<List<InterviewKitListItem>> getInterviewKits() async {
    final Map<String, dynamic> json = await _get('/interview-kits');
    final List<dynamic> kits = json['kits'] as List<dynamic>? ?? <dynamic>[];
    return kits
        .whereType<Map<String, dynamic>>()
        .map(InterviewKitListItem.fromJson)
        .toList();
  }

  /// Fetches the full static kit for one trade (GET /interview-kits/:tradeKey).
  /// PUBLIC + PII-free; NO auth token. [tradeKey] is a lowercase slug. A 404
  /// (unknown trade) / 429 (rate cap) surfaces as a typed [Failure] via mapError.
  Future<InterviewKitContentDto> getInterviewKit(String tradeKey) async {
    final Map<String, dynamic> json = await _get('/interview-kits/$tradeKey');
    return InterviewKitContentDto.fromJson(json);
  }

  /// Fetches the worker's own profile-summary card
  /// (GET /workers/me/profile-summary — WorkerAuthGuard + ConsentGuard).
  /// Worker-scoped: the worker is derived from [authToken], never a param (a 401
  /// means re-login, a 403 means consent is required). The response is PII-FREE
  /// by contract — there is NO name (an open §2 escalation, omitted server-side)
  /// and never a phone; `city` is the only sensitive field and must NEVER be
  /// logged. `strength` is an integer signal count, not a fraction.
  Future<ProfileSummaryDto> getProfileSummary({
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/profile-summary', authToken: authToken);
    return ProfileSummaryDto.fromJson(json);
  }

  /// Logs the worker out — best-effort token revocation. Worker-scoped: sends
  /// the bearer [authToken]; the API returns 204 (no body). The caller should
  /// clear local session state regardless of the outcome (offline-safe).
  Future<void> logout({required String authToken}) async {
    await _post('/auth/logout', <String, dynamic>{}, authToken: authToken);
  }

  /// Fetches the alpha swipe-to-apply feed (ADR-0009): up to [limit] open jobs
  /// in deterministic seed order. Worker-scoped — requires [authToken] (the
  /// session token from OTP verify); the API guards this with WorkerAuthGuard +
  /// ConsentGuard, so a 401 means re-login and a 403 means consent is required.
  ///
  /// Returns PII-free coarse job fields only (no employer, no pay).
  ///
  /// [limit] defaults to 50 (the backend's cap) so the LIBERAL alpha feed shows
  /// every open job while volume is small — the feed applies no location/trade
  /// filter server-side, so nothing is dropped between here and the deck.
  ///
  /// [shift] ('day' | 'night' | 'rotational') and [payMin] (a ₹/month floor) are
  /// OPTIONAL server-side narrowing params (the ADR-0024 addendum put shift + pay
  /// on the `/feed` wire). Each is appended only when non-null, so the call is
  /// backward-compatible — the feed works with neither set.
  ///
  /// [cursor] is the previous page's [FeedPage.nextCursor] (#1961 / #2068,
  /// ADR-0052), passed back UNTOUCHED. Omitted when null — and "omitted" is the
  /// first page, byte-identical to the pre-cursor call. The whole scroll must
  /// keep the SAME filters: a cursor is a keyset position in ONE order, so
  /// pairing it with different narrowing params is meaningless (the caller drops
  /// the cursor on a filter change — see `SwipeBloc`).
  ///
  /// A cursor the server did not mint — or one minted for a different feed order
  /// after a flag flip — is a 400 with `issues[0].path == "cursor"`; the caller
  /// falls back to page 1 (see `SwipeRepositoryImpl.getFeed`).
  Future<FeedPage> getFeed({
    required String authToken,
    int limit = 50,
    String? tradeKey,
    String? city,
    String? shift,
    int? payMin,
    String? cursor,
  }) async {
    final Map<String, String> queryParams = <String, String>{'limit': limit.toString()};
    if (tradeKey != null) queryParams['trade_key'] = tradeKey;
    if (city != null) queryParams['city'] = city;
    if (shift != null) queryParams['shift'] = shift;
    if (payMin != null) queryParams['pay_min'] = payMin.toString();
    // Byte-for-byte: the value goes on the wire exactly as the server minted it.
    // base64url is all unreserved characters, so `Uri` percent-encodes nothing
    // here — and anything it did encode the server decodes back identically.
    if (cursor != null && cursor.isNotEmpty) queryParams['cursor'] = cursor;

    final Uri uri = Uri(path: '/feed', queryParameters: queryParams);

    final Map<String, dynamic> json =
        await _get(uri.toString(), authToken: authToken);
    return FeedPage.fromJson(json);
  }

  /// Searches OPEN jobs by title/skill + location — the Indeed-style
  /// `GET /jobs/search` (worker types "CNC operator" + "Kota, Rajasthan").
  /// Worker-scoped: requires [authToken]; the API guards this with
  /// WorkerAuthGuard + ConsentGuard (a 401 means re-login, a 403 means consent),
  /// and the worker is derived from the bearer, never a param.
  ///
  /// Ranking is deterministic BACKEND-SIDE — the client never ranks. The
  /// response is PII-free by contract: coarse title/place, pay band, year-count
  /// experience window and coarse shift only, NEVER an employer name (same rule
  /// as `/feed`).
  ///
  /// Each of [q] / [city] / [state] is appended ONLY when non-empty, so the call
  /// mirrors how [getFeed] builds its Uri: an empty dimension is simply not sent.
  /// [limit] (server caps at 50) and [page] (1-based) are always sent. Returns
  /// one [JobSearchPage] — the items plus the `page`/`limit`/`has_more` envelope
  /// the caller pages on.
  Future<JobSearchPage> searchJobs({
    required String authToken,
    String? q,
    String? city,
    String? state,
    int limit = 20,
    int page = 1,
  }) async {
    final Map<String, String> queryParams = <String, String>{
      'limit': limit.toString(),
      'page': page.toString(),
    };
    if (q != null && q.isNotEmpty) queryParams['q'] = q;
    if (city != null && city.isNotEmpty) queryParams['city'] = city;
    if (state != null && state.isNotEmpty) queryParams['state'] = state;

    final Uri uri = Uri(path: '/jobs/search', queryParameters: queryParams);

    final Map<String, dynamic> json =
        await _get(uri.toString(), authToken: authToken);
    return JobSearchPage.fromJson(json);
  }

  /// #3120 — Campus-only jobs as GREYED cards (`GET /rvm-campus-jobs`). Worker-scoped
  /// (`WorkerAuthGuard + ConsentGuard`). The response says whether the caller is an RVM
  /// student; the cards carry the right button ("Take our course" or "Apply on Campus").
  Future<RvmCampusJobsPage> getRvmCampusJobs({
    required String authToken,
    String? city,
    int limit = 20,
  }) async {
    final Map<String, String> queryParams = <String, String>{
      'limit': limit.toString(),
    };
    if (city != null && city.isNotEmpty) queryParams['city'] = city;
    final Uri uri = Uri(path: '/rvm-campus-jobs', queryParameters: queryParams);
    final Map<String, dynamic> json =
        await _get(uri.toString(), authToken: authToken);
    return RvmCampusJobsPage.fromJson(json);
  }

  /// #3126 — the student-move consent state (`GET /student-move/consent`). A 404 means the feature
  /// is off; callers treat it as "nothing to show", never an error.
  ///
  /// #3127 — an outside Campus candidate's move reads its own text with `?for=campus_candidate`.
  /// The RVM student's request carries no query, exactly as before.
  Future<StudentMoveConsentState> studentMoveConsent({
    required String authToken,
    StudentMoveKind kind = StudentMoveKind.rvmStudent,
  }) async {
    final Uri uri = Uri(
      path: '/student-move/consent',
      queryParameters: kind == StudentMoveKind.rvmStudent
          ? null
          : <String, String>{'for': kind.wire},
    );
    final Map<String, dynamic> json =
        await _get(uri.toString(), authToken: authToken);
    return StudentMoveConsentState.fromJson(json);
  }

  /// #3126 — Agree to the student move. Only the current text version is accepted; "Not now"
  /// writes nothing and never calls this.
  Future<void> acceptStudentMoveConsent({
    required String authToken,
    required String textVersion,
  }) async {
    await _post(
      '/student-move/consent',
      <String, dynamic>{'text_version': textVersion},
      authToken: authToken,
    );
  }

  /// Fetches the FULL worker-visible posting for one job (GET /jobs/:jobId —
  /// the ADR-0024 addendum, 2026-07-16). Worker-scoped — requires [authToken]
  /// (WorkerAuthGuard + ConsentGuard: a 401 means re-login, a 403 means consent
  /// is required); a 404 is the neutral "Job not found" for unknown/closed jobs.
  ///
  /// PII-free by contract: title, place, pay band, experience window,
  /// needed-by, shift, description, requirements and benefits — NEVER an
  /// employer/payer field of any kind (employer names are PII, CLAUDE.md §2).
  /// [JobDetail.fromJson] parses NAMED keys only, so a contract-violating
  /// employer-shaped key in the body is ignored, never surfaced.
  Future<JobDetail> jobDetail(String jobId, {required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/jobs/$jobId', authToken: authToken);
    return JobDetail.fromJson(json);
  }

  /// Fetches the worker's own applied/skipped jobs for the "Applied jobs" screen
  /// (GET /workers/me/applications — WorkerAuthGuard + ConsentGuard). Worker-scoped
  /// — the worker is derived from [authToken] (never a param), like [getFeed]. The
  /// response is an OBJECT `{worker_id, applications:[...]}`, NOT a bare array;
  /// the list mixes applied + skipped, and the repository filters to
  /// `action == 'applied'`. Coarse, PII-free fields only.
  Future<List<AppliedJob>> getMyApplications({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/applications', authToken: authToken);
    final List<dynamic> apps =
        json['applications'] as List<dynamic>? ?? <dynamic>[];
    return apps
        .whereType<Map<String, dynamic>>()
        .map(AppliedJob.fromJson)
        .toList();
  }

  /// #3294 — the signed-in worker's own application's online interview
  /// (GET /worker/applications/:applicationId/online-interview — WorkerAuthGuard
  /// + ConsentGuard). Worker-scoped: the worker is the session, never a param.
  ///
  /// A `404` is the neutral "switch off / not this worker's application" answer
  /// and reads as [OnlineInterviewRead.hidden] so the screen shows nothing;
  /// `{ interview: null }` (no interview scheduled yet) reads as
  /// [OnlineInterviewRead.none]. Any other non-2xx throws [ApiException],
  /// which the repository maps to a [Failure].
  ///
  /// The response carries the Meet and recording links (`no-store`); this
  /// method never caches it and never logs it.
  Future<OnlineInterviewRead> getApplicationOnlineInterview({
    required String authToken,
    required String applicationId,
  }) async {
    try {
      final Map<String, dynamic> json = await _get(
        '/worker/applications/${Uri.encodeComponent(applicationId)}/online-interview',
        authToken: authToken,
      );
      final Object? row = json['interview'];
      if (row is! Map<String, dynamic>) {
        return const OnlineInterviewRead.none();
      }
      return OnlineInterviewRead.found(WorkerOnlineInterview.fromJson(row));
    } on ApiException catch (e) {
      if (e.statusCode == 404) return const OnlineInterviewRead.hidden();
      rethrow;
    }
  }

  /// Fetches the worker's Alerts feed (GET /workers/me/notifications —
  /// WorkerAuthGuard + ConsentGuard). Worker-scoped: the worker is derived from
  /// [authToken], never a param. The response is an OBJECT `{notifications:[...]}`.
  /// Rows are faceless + PII-free by contract (server-rendered copy — never an
  /// employer, pay, name, or phone).
  Future<List<WorkerNotification>> getMyNotifications({
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/notifications', authToken: authToken);
    final List<dynamic> rows =
        json['notifications'] as List<dynamic>? ?? <dynamic>[];
    return rows
        .whereType<Map<String, dynamic>>()
        .map(WorkerNotification.fromJson)
        .toList();
  }

  /// Marks the worker's Alerts read up to now (POST /workers/me/notifications/read —
  /// WorkerAuthGuard + ConsentGuard). Worker-scoped: the worker is derived from
  /// [authToken], never a body. Sets the SERVER-SIDE read watermark so read-state
  /// is CROSS-DEVICE (a later `getMyNotifications` returns `read: true` for these
  /// on any device). Empty body; the response is ignored. Callers invoke this
  /// FAIL-SOFT — an older API without the route simply keeps local-only read state.
  Future<void> markNotificationsRead({required String authToken}) async {
    await _post('/workers/me/notifications/read', <String, dynamic>{},
        authToken: authToken);
  }

  // ---- E0 in-app relay (FE #1628) ------------------------------------------

  /// The worker's own relay threads (GET /workers/me/relay-threads —
  /// WorkerAuthGuard + ConsentGuard). Faceless: an opaque `unlock_id` plus a
  /// time and an unread count, never a payer identity. Newest activity first.
  Future<List<RelayThreadDto>> getRelayThreads({
    required String authToken,
  }) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/relay-threads', authToken: authToken);
    final List<dynamic> rows = json['threads'] as List<dynamic>? ?? <dynamic>[];
    return rows
        .whereType<Map<String, dynamic>>()
        .map(RelayThreadDto.fromJson)
        .where((RelayThreadDto t) => t.unlockId.isNotEmpty)
        .toList();
  }

  /// One thread's messages, oldest-first (GET /workers/me/relay-threads/:unlockId).
  ///
  /// Returns `null` when the server serves its ONE neutral body
  /// (`{status:"unavailable"}`): expired, foreign, or consent withdrawn are
  /// deliberately indistinguishable, so the caller states the thread is closed
  /// without guessing a reason.
  Future<List<RelayMessageDto>?> getRelayThread({
    required String authToken,
    required String unlockId,
  }) async {
    final Map<String, dynamic> json = await _get(
      '/workers/me/relay-threads/$unlockId',
      authToken: authToken,
    );
    if (json['status'] == 'unavailable') return null;
    final List<dynamic> rows = json['messages'] as List<dynamic>? ?? <dynamic>[];
    return rows
        .whereType<Map<String, dynamic>>()
        .map(RelayMessageDto.fromJson)
        .where((RelayMessageDto m) => m.messageId.isNotEmpty)
        .toList();
  }

  /// The worker replies with free text (POST …/:unlockId/reply — §B: the
  /// worker's reply opens the thread to free text both ways).
  ///
  /// Returns `false` on the neutral body (the thread closed under the caller —
  /// consent withdrawn), never an exception: a closed thread is an honest
  /// non-success, not a transport failure.
  Future<bool> sendRelayReply({
    required String authToken,
    required String unlockId,
    required String text,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/workers/me/relay-threads/$unlockId/reply',
      <String, dynamic>{'text': text},
      authToken: authToken,
    );
    return json['status'] != 'unavailable';
  }

  /// Marks the thread's inbound messages read (POST …/:unlockId/read) — an
  /// AUDIT-only write; there is no payer-visible receipt. Best-effort callers.
  Future<void> markRelayThreadRead({
    required String authToken,
    required String unlockId,
  }) async {
    await _post(
      '/workers/me/relay-threads/$unlockId/read',
      <String, dynamic>{},
      authToken: authToken,
    );
  }

  /// The worker's display preference (GET /workers/me/display-prefs —
  /// WorkerAuthGuard, NO ConsentGuard, so the splash and sign-in screens can
  /// read it before consent). Returns the raw reply
  /// `{ theme: light|dark|system, theme_open: bool }`; a 404 / older server is
  /// handled by the repository as "closed, light".
  Future<Map<String, dynamic>> getDisplayPrefs({
    required String authToken,
  }) async {
    return _get('/workers/me/display-prefs', authToken: authToken);
  }

  /// Saves the worker's display preference (PATCH /workers/me/display-prefs).
  /// [theme] is one of `light`, `dark`, `system`.
  Future<Map<String, dynamic>> updateDisplayPrefs({
    required String theme,
    required String authToken,
  }) async {
    return _patch(
      '/workers/me/display-prefs',
      <String, dynamic>{'theme': theme},
      authToken: authToken,
    );
  }

  /// The worker's master Notifications on/off preference (GET
  /// /workers/me/notification-prefs — WorkerAuthGuard). Worker-scoped: the worker
  /// is derived from [authToken]. `{ notifications_enabled: bool }`. ABSENT/older
  /// API → defaults ON (true), so the client keeps its local value — fail-soft.
  Future<bool> getNotificationPrefs({required String authToken}) async {
    final Map<String, dynamic> json =
        await _get('/workers/me/notification-prefs', authToken: authToken);
    return json['notifications_enabled'] as bool? ?? true;
  }

  /// Sets the master Notifications on/off preference (PATCH
  /// /workers/me/notification-prefs — WorkerAuthGuard). Worker-scoped. When OFF,
  /// the backend skips every push fan-out to this worker (the gate lives in the
  /// send path, `PushService.deliver`, not here) — EXCEPT security alerts, which
  /// always send. The only two push templates today are the account-takeover
  /// tripwires (`worker.device_registered` — SIM-swap login; `worker.logged_out_all`),
  /// and a convenience toggle must not be able to disarm the alarm that reports
  /// its own misuse (an attacker on a stolen session could otherwise silence it).
  /// Callers invoke this best-effort.
  Future<void> updateNotificationPrefs({
    required bool enabled,
    required String authToken,
  }) async {
    await _patch(
      '/workers/me/notification-prefs',
      <String, dynamic>{'notifications_enabled': enabled},
      authToken: authToken,
    );
  }

  /// Mints a signed upload slot for a voice clip (POST /voice/upload-url —
  /// A2-storage, WorkerAuthGuard + ConsentGuard). Worker-scoped: requires
  /// [authToken]; the body is empty JSON — the server derives the worker from
  /// the token and returns `{storage_path, upload_url, expires_in}`. The clip
  /// bytes are then PUT to `upload_url` (see RealVoiceStorageUploader) and the
  /// returned `storage_path` is registered via [uploadVoiceNote].
  ///
  /// A 503 means voice uploads are not enabled server-side — the caller maps it
  /// to the honest [VoiceUnavailableFailure] copy. PRIVACY: the returned url is
  /// SIGNED — never log it.
  Future<VoiceUploadTicket> requestVoiceUploadUrl({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/voice/upload-url',
      <String, dynamic>{},
      authToken: authToken,
    );
    return VoiceUploadTicket.fromJson(json);
  }

  // ---- Voice-form profiling (#699) — worker-authed + consent-gated, exactly
  // like /chat/*. The worker is taken from the token; no id is ever in a body.
  // These return the raw JSON so the parsing lives in HttpVoiceFormGateway (which
  // owns the voice_form domain shapes; ApiClient must not depend on them). A
  // missing/foreign session is a 404, a stale answer a 409 — both surface as
  // ApiException for the gateway to handle. ---------------------------------

  /// POST /profiling/session — reattach to a live interview or open one. Empty
  /// body (the server rejects any field). Returns `{session_id, step}`.
  Future<Map<String, dynamic>> profilingStart({required String authToken}) =>
      _post('/profiling/session', const <String, dynamic>{},
          authToken: authToken);

  /// POST /profiling/answer — submit ONE answer. [body] is
  /// `{session_id, question_key, answer}`; option KEYS only, never labels.
  /// Returns `{step}`.
  ///
  /// A SPOKEN answer is transcribed by the server IN-REQUEST (storage fetch +
  /// Sarvam STT + translate) before the next question is chosen, so this one
  /// route can legitimately take up to the ~140s STT ceiling. The default 15s
  /// [kRequestTimeout] would abort it while the answer is being saved — a lost-
  /// answer / double-submit. Reuse [kVoiceTranscriptWaitBudget] (150s, the
  /// SAME server-ceiling constant TD59 sized for transcription) so the client
  /// waits out the transcription instead of racing it.
  Future<Map<String, dynamic>> profilingAnswer({
    required String authToken,
    required Map<String, dynamic> body,
  }) =>
      _post('/profiling/answer', body,
          authToken: authToken, timeout: kVoiceTranscriptWaitBudget);

  /// POST /profiling/correct — a targeted correction of an already-SETTLED answer
  /// (#700). [body] is `{session_id, question_key, answer}`, the same four-member
  /// answer union as `/answer` (option KEYS / voice_note_id, never labels/bytes).
  /// Returns `{session_id, question_key, row, correction_count,
  /// profile_rebuild_required}`. A 409 means the question is still on screen (only
  /// a settled answer is correctable); a 422 means the words parsed to no value.
  ///
  /// Uses the long [kVoiceTranscriptWaitBudget] like `/answer`: a SPOKEN
  /// correction is transcribed in-request, so 15s would abort it mid-STT.
  Future<Map<String, dynamic>> profilingCorrect({
    required String authToken,
    required Map<String, dynamic> body,
  }) =>
      _post('/profiling/correct', body,
          authToken: authToken, timeout: kVoiceTranscriptWaitBudget);

  /// POST /profiling/finalize — commit the reviewed session. Idempotent. Returns
  /// `{session_id, committed}`.
  Future<Map<String, dynamic>> profilingFinalize({
    required String authToken,
    required String sessionId,
  }) =>
      _post('/profiling/finalize', <String, dynamic>{'session_id': sessionId},
          authToken: authToken);

  /// GET /profiling/session/:id — the review rows (and completeness) for the
  /// review screen. Returns `{session_id, complete, rows}`.
  Future<Map<String, dynamic>> profilingSession({
    required String authToken,
    required String sessionId,
  }) =>
      _get('/profiling/session/$sessionId', authToken: authToken);

  /// GET /profiling/session/:id — the settled-vs-missing `fill` block for
  /// net-new-only surfaces (#1575, fill-gap Phase 3). Same route as
  /// [profilingSession]; only the `fill` block is parsed. A missing block (an
  /// older server) parses to an empty view — the caller shows the full list.
  Future<SessionFillDto> getSessionFill({
    required String authToken,
    required String sessionId,
  }) async {
    final Map<String, dynamic> json =
        await _get('/profiling/session/$sessionId', authToken: authToken);
    return SessionFillDto.fromJson(json);
  }

  // ---- The trade form (#1341) — sectioned, resumable, worker-scoped (NOT
  // session-scoped: there is no session id on this surface, unlike every
  // route above). Raw JSON returned, same as the profiling routes above: the
  // response is a nested tree of sections/screens/questions that is the
  // trade_form FEATURE'S shape, and this core file must not depend on it —
  // parsing lives in TradeFormRepositoryImpl, mirroring HttpVoiceFormGateway.
  // ---------------------------------------------------------------------

  /// GET /profiling/form — the WHOLE form, every already-given answer filled
  /// in. A 404 (this worker was never handed a form) surfaces as an
  /// [ApiException] for the caller to distinguish from an empty form.
  ///
  /// [view] is `'upgrade'` ONLY after a tier upgrade (#1698): the server then
  /// serves just the questions the worker has not answered yet, plus the pages
  /// that gained fields. Omitted (the default) is today's full form, byte for
  /// byte — and the parameter is left off the url entirely rather than sent as
  /// `view=full`, so a server built before tiers sees exactly the request it
  /// has always seen.
  Future<Map<String, dynamic>> getTradeForm({
    required String authToken,
    String? view,
  }) => _get(
    view == null || view.isEmpty ? '/profiling/form' : '/profiling/form?view=$view',
    authToken: authToken,
  );

  /// GET /profiling/general-form — THE GENERAL ROAD'S FORM (ADR-0045 §3.3).
  ///
  /// The offline form a worker outside the 21 predefined roles fills after the
  /// chat's skills gate. Same envelope as [getTradeForm] — `sections[].screens[]`
  /// walked in order, each screen drawn by its `type` — so it parses through the
  /// very same code; what differs is the instructions the marker screens carry
  /// (`fields`, `require_start_ym`, `lists`, `education_options`) and the two
  /// questions the form owns itself.
  ///
  /// `session_id` IS RE-READ FROM EVERY RESPONSE and never cached: it is the
  /// handover chat session, the mic needs it, the finish extracts against it,
  /// and a chat redo that hands over again changes it.
  ///
  /// A 404 means this worker was never handed the general form, which with the
  /// road's flag off is every worker. It surfaces as an [ApiException] for the
  /// repository to read as "nothing to fill" — an honest empty state, not an
  /// error screen.
  Future<Map<String, dynamic>> getGeneralForm({required String authToken}) =>
      _get('/profiling/general-form', authToken: authToken);

  /// POST /profiling/general-form/answer — the general form's OWN two questions
  /// (`has_work_history`, `profile_brief`), ADR-0045 §3.4.
  ///
  /// [body] is `{question_key, answer}` in the same shape
  /// `TradeFormAnswer.toJson()` already produces — except that this route does
  /// not accept `chips`. The reply is
  /// `{question_key, status, complete, schema_stale}` with NO `answered`/`total`
  /// counters, so progress is the client's step index.
  ///
  /// Two flags drive the walk: `schema_stale` (a `has_work_history` write just
  /// showed or hid the employment screen — re-GET and rebuild) and `complete`
  /// (the brief was saved — run the finish).
  Future<Map<String, dynamic>> submitGeneralFormAnswer({
    required String authToken,
    required Map<String, dynamic> body,
  }) => _post('/profiling/general-form/answer', body, authToken: authToken);

  /// GET /profiling/form/tiers — may this worker choose how long profiling
  /// takes, and what do the three tiers cost them (#1698, ADR tiered
  /// profiling)? Worker auth + consent.
  ///
  /// `{enabled, kind, needs_choice, current_tier, upgradable_to, tiers[]}`.
  /// `enabled: false` is the ordinary answer while `PROFILING_TIERS_ENABLED`
  /// is off AND for any pack not yet re-seeded — both mean the same thing to
  /// the app: no tier screen, open the full form exactly as today.
  ///
  /// A 404 means this worker was never handed a form. Left to throw as an
  /// [ApiException], like [getTradeForm]; the repository decides what it
  /// means, and for this route it means the same as `enabled: false`.
  Future<Map<String, dynamic>> getProfilingTiers({required String authToken}) =>
      _get('/profiling/form/tiers', authToken: authToken);

  /// POST /profiling/form/tier — the worker tapped a tier card (#1698).
  ///
  /// `{tier}` in, `{tier, previous_tier, change}` out, where `change` is
  /// `selected` | `upgraded` | `unchanged`. Idempotent: the same tier again is
  /// a 200 with `unchanged`, so a retried tap on a flaky link is harmless.
  ///
  /// A LOWER tier than the one held is a **409** — tiers are only ever raised,
  /// and the app must never offer a downgrade in the first place.
  Future<Map<String, dynamic>> chooseProfilingTier({
    required String authToken,
    required String tier,
  }) => _post(
    '/profiling/form/tier',
    <String, dynamic>{'tier': tier},
    authToken: authToken,
  );

  /// POST /profiling/form/answer — save ONE answer. [body] is
  /// `{question_key, answer}`; option KEYS only, never labels. Returns
  /// `{question_key, status, answered, total}`. Idempotent per question (the
  /// server upserts on the worker/pack/question unique index), so a client
  /// retry on a flaky link corrects rather than duplicates.
  Future<Map<String, dynamic>> submitTradeFormAnswer({
    required String authToken,
    required Map<String, dynamic> body,
  }) =>
      _post('/profiling/form/answer', body, authToken: authToken);

  // ---- Résumé import (#1499 / ADR-0041 RI-1..RI-4) ------------------------
  // Worker-authed + consent-gated (`profiling` purpose — the SAME consent the
  // chat already holds, so no new permission is asked for).
  //
  // NOTHING HERE IS LIVE UNTIL `RESUME_UPLOADS_BUCKET` IS SET SERVER-SIDE, and
  // it defaults to empty on every box today. Both write routes answer 503 while
  // it is unset, which is the state the caller must handle FIRST rather than
  // last: the honest degrade is "upload not available, continue in Hinglish",
  // never a dead end (ruling D9).

  /// POST /profiling/resume-import/upload-url — mint a signed slot for ONE
  /// résumé document. [mime] is a DECLARATION that picks the object key's
  /// extension and nothing else (the server re-reads the real content type
  /// from Storage at confirm time and refuses a mismatch); it must be one of
  /// the four types ruling D3 accepts, and the server 400s anything else.
  ///
  /// PRIVACY: the returned `upload_url` is a BEARER CREDENTIAL — PUT to it and
  /// drop it. Never logged, never persisted, never on an event.
  ///
  /// A 503 means résumé uploads are not enabled server-side — the caller maps
  /// it to the honest "upload door is closed" state BEFORE any bytes leave the
  /// device.
  Future<SignedUploadTicket> createResumeUploadUrl({
    required String mime,
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/profiling/resume-import/upload-url',
      <String, dynamic>{'mime': mime},
      authToken: authToken,
    );
    return SignedUploadTicket.fromJson(json);
  }

  /// POST /profiling/resume-import — register the object just PUT. [storagePath]
  /// is the mint's `storage_path`, UNCHANGED: the server tests it against the
  /// full shape it minted for this worker and 400s anything else, so there is
  /// nothing to gain by touching it.
  ///
  /// IDEMPOTENT ON THE KEY — a retry after a lost response returns the original
  /// row rather than failing, which is exactly what a worker on a weak uplink
  /// needs. So a caller may safely re-confirm.
  ///
  /// Deliberately carries no `mime` and no byte size: the server measures the
  /// object itself, because a client that states its own size can defeat the
  /// size cap by lying.
  Future<ResumeImportDto> confirmResumeImport({
    required String storagePath,
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/profiling/resume-import',
      <String, dynamic>{'storage_path': storagePath},
      authToken: authToken,
    );
    return ResumeImportDto.fromJson(json);
  }

  /// GET /profiling/resume-import/:importId — poll one import. `status` walks
  /// `uploaded` → `parsing` → `parsed` | `failed`, and `route` is NULL until a
  /// parse has actually run.
  ///
  /// A 404 covers BOTH not-found and not-yours, on purpose (no existence oracle
  /// for another worker's imports) — so the caller must treat it as "this
  /// import is unreachable", never as "wait and retry".
  Future<ResumeImportDto> getResumeImport({
    required String importId,
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _get(
      '/profiling/resume-import/$importId',
      authToken: authToken,
    );
    return ResumeImportDto.fromJson(json);
  }

  /// Fetches a registered voice note + its transcript once STT has landed
  /// (GET /voice/:voiceNoteId — WorkerAuthGuard). Worker-scoped: requires
  /// [authToken]; the server checks the note belongs to the token's worker.
  /// `transcript_text`/`transcript_english` are null while transcription is
  /// still pending. PRIVACY: the transcript is worker content — never log it.
  Future<VoiceNoteDetail> fetchVoiceNote({
    required String authToken,
    required String voiceNoteId,
  }) async {
    final Map<String, dynamic> json =
        await _get('/voice/$voiceNoteId', authToken: authToken);
    return VoiceNoteDetail.fromJson(json);
  }

  /// Registers an already-stored voice clip (POST /voice/upload — A2a,
  /// WorkerAuthGuard + ConsentGuard). Worker-scoped: requires [authToken]. The
  /// server derives the worker from the token; the body carries only the
  /// [sessionId], the server-side [storagePath] (≤512 chars, must be the exact
  /// path minted by [requestVoiceUploadUrl] — the API rejects paths outside
  /// `voice-notes/<workerId>/`), and [durationSeconds] (>0, ≤120). PII-FREE —
  /// no audio bytes, no transcript.
  Future<VoiceUploadResult> uploadVoiceNote({
    required String authToken,
    required String sessionId,
    required String storagePath,
    required int durationSeconds,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/voice/upload',
      <String, dynamic>{
        'session_id': sessionId,
        'storage_path': storagePath,
        'duration_seconds': durationSeconds,
      },
      authToken: authToken,
    );
    return VoiceUploadResult.fromJson(json);
  }

  /// Enqueues an STT job for a registered voice note (POST /voice/transcribe —
  /// A2b, same guard). Worker-scoped: requires [authToken]. Poll [getAiJob] on
  /// the returned `ai_job_id` until it is terminal.
  Future<TranscribeResult> transcribeVoiceNote({
    required String authToken,
    required String voiceNoteId,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/voice/transcribe',
      <String, dynamic>{'voice_note_id': voiceNoteId},
      authToken: authToken,
    );
    return TranscribeResult.fromJson(json);
  }

  /// Polls [getAiJob] until the job reaches a terminal state (completed OR
  /// failed) and returns it. Bounded by the same `maxAttempts * pollInterval`
  /// budget as [awaitProfileId], spent on the jittered backoff schedule from
  /// [buildAiJobPollSchedule] (#378 — transcription waits are the other hot
  /// polling path). Throws [ProfileExtractionTimeout] (reused as a generic
  /// AI-job timeout) if the budget is exhausted while still queued/running.
  Future<AiJob> awaitAiJob(
    String aiJobId, {
    required String authToken,
    int maxAttempts = kAiJobPollMaxAttempts,
    Duration pollInterval = kAiJobPollInterval,
  }) async {
    final List<Duration> schedule = buildAiJobPollSchedule(
      maxAttempts: maxAttempts,
      pollInterval: pollInterval,
    );
    for (int attempt = 0; attempt < schedule.length; attempt++) {
      final AiJob job = await getAiJob(aiJobId, authToken: authToken);
      if (job.isTerminal) return job;
      await Future<void>.delayed(schedule[attempt]);
    }
    throw ProfileExtractionTimeout(aiJobId);
  }

  /// Creates a worker referral invite (POST /invites — A3, WorkerAuthGuard only,
  /// NO consent gate). Worker-scoped: requires [authToken]. An empty body is
  /// valid; [campaign] (1–64 chars) is optional. Returns the invite id + code +
  /// server-relative link. PII-FREE.
  Future<InviteResult> createInvite({
    required String authToken,
    String? campaign,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/invites',
      <String, dynamic>{
        if (campaign != null && campaign.isNotEmpty) 'campaign': campaign,
      },
      authToken: authToken,
    );
    return InviteResult.fromJson(json);
  }

  /// Attributes a referral to the CURRENT worker (POST /referrals/attribute).
  /// Worker-scoped — requires [authToken] (WorkerAuthGuard); the invited worker
  /// is taken from the SESSION token, NEVER the body. [code] is the opaque
  /// 12-lowercase-hex referral code from a shared `/i/<code>` deep link
  /// (worker→worker ADR-0020 + agency ADR-0022 invites share this same shape).
  ///
  /// Call this ONLY AFTER consent has been accepted — the endpoint is
  /// consent-gated + idempotent server-side, and it is a best-effort side-signal
  /// that must never block onboarding. The response is NEUTRAL by contract
  /// (`{ ok: true }` regardless of outcome — NO-ORACLE: it never reveals whether
  /// the code matched or attribution happened), so the body is ignored here.
  /// PII-FREE: the code is opaque and carries no worker identity, and is never
  /// logged.
  ///
  /// [source] is an OPTIONAL, observability-only install-source leg from the
  /// closed enum `app_link` | `install_referrer` | `custom_scheme` | `unknown`:
  /// which surface delivered the code (an https App Link, Play's install
  /// referrer, or the `badabhai://` custom scheme). It is sent only when non-null
  /// — the server treats a missing value as `unknown` — so the call stays
  /// backward-compatible. Like the code it is opaque + PII-free and never logged.
  Future<void> attributeReferral({
    required String authToken,
    required String code,
    String? source,
  }) async {
    await _post(
      '/referrals/attribute',
      <String, dynamic>{
        'code': code,
        if (source != null) 'source': source,
      },
      authToken: authToken,
    );
  }

  /// Starts the DPDP account-delete flow (POST /auth/account/delete/request —
  /// A4, WorkerAuthGuard). Worker-scoped: requires [authToken]; no body. Returns
  /// `{success, resend_in_seconds}` (the OTP cooldown).
  Future<AccountDeleteRequestResult> requestAccountDelete({
    required String authToken,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/auth/account/delete/request',
      <String, dynamic>{},
      authToken: authToken,
    );
    return AccountDeleteRequestResult.fromJson(json);
  }

  /// Confirms the account delete with the OTP (POST /auth/account/delete/confirm
  /// — A4 + ADR-0031, WorkerAuthGuard). Worker-scoped: requires [authToken]. The
  /// API returns 200 `{success, scheduled_for}` (was 204): the delete is only
  /// SCHEDULED — the 7-day grace starts and the session stays valid so the
  /// worker can cancel. FAIL-CLOSED: a 401 (bad OTP) / 429 (rate) / 503 surfaces
  /// as an [ApiException] the caller maps to honest copy.
  Future<AccountDeleteConfirmResult> confirmAccountDelete({
    required String authToken,
    required String otp,
  }) async {
    final Map<String, dynamic> json = await _post(
      '/auth/account/delete/confirm',
      <String, dynamic>{'otp': otp},
      authToken: authToken,
    );
    return AccountDeleteConfirmResult.fromJson(json);
  }

  /// Cancels a pending account deletion (POST /auth/account/delete/cancel —
  /// ADR-0031, WorkerAuthGuard). Worker-scoped: requires [authToken]; the body
  /// is empty — the worker is taken from the token, never the body. Idempotent
  /// server-side: cancelling with nothing pending is a 200 no-op.
  Future<void> cancelAccountDelete({required String authToken}) async {
    await _post(
      '/auth/account/delete/cancel',
      <String, dynamic>{},
      authToken: authToken,
    );
  }

  /// TEST-ONLY: immediately delete the signed-in worker's own account
  /// (POST /auth/account/delete/immediate — worker-scoped, no body, no grace).
  /// Exists purely so QA can trigger the account-deletion flow without a DBA;
  /// it is reachable only from the [kEnableTestDelete] Profile button.
  ///
  /// Contract: any 2xx = SUCCESS (the account is gone). A non-2xx throws
  /// [ApiException] (as [_post] already does), so 404 — the endpoint being
  /// DISABLED on that server — surfaces as `ApiException(404)`, distinct from
  /// other failures the caller may want to word differently.
  Future<void> deleteAccountImmediatelyForTest({
    required String authToken,
  }) async {
    await _post(
      '/auth/account/delete/immediate',
      <String, dynamic>{},
      authToken: authToken,
    );
  }

  /// Records an APPLY decision on [jobId] (idempotent server-side). Worker-scoped
  /// — requires [authToken]. [rank] is the 1-based feed position the apply was
  /// taken from (nullable); [sourceSurface] mirrors the API enum and defaults to
  /// "feed".
  Future<ApplyResult> applyToJob(
    String jobId, {
    required String authToken,
    int? rank,
    String sourceSurface = 'feed',
  }) async {
    final Map<String, dynamic> json = await _post(
      '/applications/$jobId/apply',
      <String, dynamic>{
        'rank': rank,
        'source_surface': sourceSurface,
      },
      authToken: authToken,
    );
    return ApplyResult.fromJson(json);
  }

  /// Records a SKIP decision on [jobId] (idempotent server-side). Worker-scoped
  /// — requires [authToken]. [reason] is a coarse, non-PII enum
  /// ("not_interested" | "too_far" | "low_pay" | "wrong_trade" | "other") and
  /// defaults to "other".
  Future<SkipResult> skipJob(
    String jobId, {
    required String authToken,
    String reason = 'other',
  }) async {
    final Map<String, dynamic> json = await _post(
      '/applications/$jobId/skip',
      <String, dynamic>{'reason': reason},
      authToken: authToken,
    );
    return SkipResult.fromJson(json);
  }

  /// Closes the underlying HTTP client. Call when the client is no longer used.
  void dispose() => _client.close();

  /// POST JSON and return the decoded object. Throws [ApiException] on non-2xx.
  ///
  /// When [authToken] is supplied it is sent as `Authorization: Bearer <token>`
  /// (required by worker-scoped routes). A null in [body] is encoded as JSON null,
  /// which the API accepts for nullable fields (e.g. `rank`).
  ///
  /// [timeout] overrides the per-request ceiling for the rare route whose server
  /// work legitimately outruns [kRequestTimeout] (e.g. `/profiling/answer`, which
  /// transcribes a spoken answer IN-REQUEST). Defaults to [kRequestTimeout] so
  /// every other endpoint is unchanged.
  Future<Map<String, dynamic>> _post(
    String path,
    Map<String, dynamic> body, {
    String? authToken,
    Duration timeout = kRequestTimeout,
  }) {
    final Uri uri = Uri.parse('$baseUrl$path');
    final String encoded = jsonEncode(body);
    return _send(
      (String? token) => _client.post(
        uri,
        headers: _headers(contentType: true, authToken: token),
        body: encoded,
      ),
      authToken,
      timeout: timeout,
    );
  }

  /// Issues [request], and on a 401 for a worker-scoped call gives auth ONE
  /// chance to renew before retrying with the fresh bearer (#351).
  ///
  /// Bounded to a single retry — [onUnauthorized] renews at most once per call,
  /// so a genuinely dead session surfaces its 401 instead of looping. Only fires
  /// when the caller actually sent a bearer: an unauthenticated 401 is a real
  /// answer, not a stale token.
  ///
  /// [timeout] bounds each attempt (original and the post-renew retry alike).
  /// Defaults to [kRequestTimeout]; a long-running route passes its own budget.
  Future<Map<String, dynamic>> _send(
    Future<http.Response> Function(String? authToken) request,
    String? authToken, {
    Duration timeout = kRequestTimeout,
  }) async {
    http.Response res = await request(authToken).timeout(timeout);

    final Future<bool> Function()? renew = onUnauthorized;
    // Conditions inlined so `authToken` promotes to non-null for the retry.
    if (res.statusCode == 401 &&
        renew != null &&
        authToken != null &&
        authToken.isNotEmpty) {
      final bool renewed = await renew();
      if (renewed) {
        // Re-read the bearer: the caller's copy is the one that just 401'd.
        final String fresh = currentAuthToken?.call() ?? authToken;
        res = await request(fresh).timeout(timeout);
      }
    }
    return _decode(res);
  }

  /// PATCH JSON and return the decoded object. Throws [ApiException] on non-2xx.
  ///
  /// When [authToken] is supplied it is sent as `Authorization: Bearer <token>`
  /// (required by worker-scoped routes).
  Future<Map<String, dynamic>> _patch(
    String path,
    Map<String, dynamic> body, {
    String? authToken,
  }) {
    final Uri uri = Uri.parse('$baseUrl$path');
    final String encoded = jsonEncode(body);
    return _send(
      (String? token) => _client.patch(
        uri,
        headers: _headers(contentType: true, authToken: token),
        body: encoded,
      ),
      authToken,
    );
  }

  Future<Map<String, dynamic>> _put(
    String path,
    Map<String, dynamic> body, {
    String? authToken,
  }) {
    final Uri uri = Uri.parse('$baseUrl$path');
    final String encoded = jsonEncode(body);
    return _send(
      (String? token) => _client.put(
        uri,
        headers: _headers(contentType: true, authToken: token),
        body: encoded,
      ),
      authToken,
    );
  }

  Future<Map<String, dynamic>> _delete(String path, {String? authToken}) {
    final Uri uri = Uri.parse('$baseUrl$path');
    return _send(
      (String? token) => _client.delete(
        uri,
        headers: _headers(contentType: false, authToken: token),
      ),
      authToken,
    );
  }

  /// GET JSON and return the decoded object. Throws [ApiException] on non-2xx.
  ///
  /// When [authToken] is supplied it is sent as `Authorization: Bearer <token>`.
  ///
  /// [timeout] overrides the per-request ceiling, mirroring [_post]. Defaults to
  /// [kRequestTimeout] so every existing GET is unchanged.
  Future<Map<String, dynamic>> _get(
    String path, {
    String? authToken,
    Duration timeout = kRequestTimeout,
  }) {
    final Uri uri = Uri.parse('$baseUrl$path');
    return _send(
      (String? token) => _client.get(
        uri,
        headers: _headers(contentType: false, authToken: token),
      ),
      authToken,
      timeout: timeout,
    );
  }

  /// Builds request headers, adding the bearer token only when present.
  ///
  /// EVERY request carries `x-app-build` (#966) — a PII-free commit SHA / build
  /// number — so the server can attribute a request to a specific app build from
  /// its logs and a client-side bug can be tied to a build without asking the
  /// tester to dig. This is the single choke-point for outbound headers, so the
  /// stamp rides uniformly on every call.
  Map<String, String> _headers({required bool contentType, String? authToken}) {
    final Map<String, String> headers = <String, String>{
      'accept': 'application/json',
      'x-app-build': kAppBuild,
    }..addAll(AppRequestIdentity.headers());
    if (contentType) headers['content-type'] = 'application/json';
    if (authToken != null && authToken.isNotEmpty) {
      headers['authorization'] = 'Bearer $authToken';
    }
    return headers;
  }

  /// Shared response handling: surfaces a rolling refresh token, then decodes or
  /// throws [ApiException] on non-2xx.
  Map<String, dynamic> _decode(http.Response res) {
    final String? fresh = res.headers['x-session-token'];
    if (fresh != null && fresh.isNotEmpty) {
      onSessionTokenRefreshed?.call(fresh);
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      // Attach the decoded body so a typed error caller can read structured
      // detail (e.g. the profiling stale-answer 409's `stale_reason`, #806)
      // without a second round trip. Null when the body is not a JSON object.
      final Map<String, dynamic>? errorBody = _tryDecodeMap(res.body);
      // #3049 — a 426 from any route shows the update page, even if this app
      // ignored the start-up config call. Fired through the one decode seam.
      if (isAppUpdateRequiredResponse(res.statusCode, errorBody)) {
        AppUpdateSignal.instance.fire(appUpdateConfigFromBody(errorBody));
      }
      // The RESERVED account-deleted contract: a valid worker token whose row no
      // longer exists → 410 Gone + { code: WORKER_ACCOUNT_DELETED }. Fire the
      // hard-logout signal, then STILL throw below so this in-flight call fails
      // cleanly (never swallowed). Guarded on BOTH the status AND the code so a
      // bare 410 — or any other 410 — can never cause a false destructive logout.
      if (isWorkerAccountDeletedResponse(res.statusCode, errorBody)) {
        onAccountDeleted?.call();
      }
      // Suspended account (403 WORKER_ACCOUNT_SUSPENDED) on ANY worker-scoped
      // call — not just /auth/*: fire the same app-level signal so the worker
      // gets the one suspended screen instead of a tab-level "try again".
      final WorkerSuspension? suspension =
          parseWorkerSuspension(res.statusCode, errorBody);
      if (suspension != null) {
        onWorkerSuspended?.call(suspension);
      }
      // ── #1480 — THE ONE PLACE EVERY FAILED CALL PASSES THROUGH ────────────────
      //
      // On 2026-09-10 a worker got "Something went wrong. Please try again." on every
      // question of the CNC turner form. That string was ALL anyone had: the status code
      // existed on `ServerFailure.statusCode` and was never shown, and nothing anywhere
      // printed the response body. Diagnosing it cost a day and needed SSH to the box.
      //
      // `_decode` is the single choke-point for outbound failures — the same reasoning that
      // put the `x-app-build` stamp in `_headers` — so one line here covers every endpoint
      // instead of one per repository.
      //
      // DEBUG BUILDS ONLY, AND THAT IS NOT CAUTION, IT IS THE PII RULE. An error body can
      // carry a worker's own words back (a validation issue quotes the rejected value), and
      // `debugPrint` in a release build writes to logcat, which any app on the device can
      // read on older Androids. `kDebugMode` is compile-time, so the branch is tree-shaken
      // out of release entirely rather than merely skipped.
      if (kDebugMode) {
        debugPrint(
          '[api] ${res.request?.method ?? "?"} ${res.request?.url.path ?? "?"} '
          '-> ${res.statusCode} ${res.body}',
        );
      }
      throw ApiException(
        res.statusCode,
        _messageFrom(res.body),
        body: errorBody,
      );
    }
    if (res.body.isEmpty) return <String, dynamic>{};
    final dynamic decoded = jsonDecode(res.body);
    return decoded is Map<String, dynamic> ? decoded : <String, dynamic>{};
  }

  /// The server's REAL envelope (`AllExceptionsFilter`, every error response
  /// app-wide) is `{statusCode, error: {message, issues?}, requestId, path,
  /// timestamp}` — `message` sits under `error`, never at the top level. This
  /// used to check the top level only, so it never matched, and fell through
  /// to returning the WHOLE raw JSON body as the "message" — which a caller
  /// that shows `Failure.message` directly (e.g. a form's inline submit
  /// error) then rendered verbatim on screen as a wall of JSON.
  ///
  /// Prefers the FIRST validation issue's own message when present (Zod's
  /// `.refine()` messages in this codebase are already written to be
  /// worker-safe — e.g. "unrecognised city: Kota" — and are more actionable
  /// than the generic "Validation failed" wrapping them), falls back to
  /// `error.message`, then a legacy top-level `message` for any other shape,
  /// and NEVER falls back to the raw body — an unparseable/unexpected shape
  /// gets a safe, persona-neutral generic line instead.
  String _messageFrom(String body) {
    try {
      final dynamic decoded = jsonDecode(body);
      if (decoded is Map<String, dynamic>) {
        final dynamic error = decoded['error'];
        if (error is Map<String, dynamic>) {
          final dynamic issues = error['issues'];
          if (issues is List && issues.isNotEmpty) {
            final dynamic first = issues.first;
            if (first is Map<String, dynamic> && first['message'] is String) {
              return first['message'] as String;
            }
          }
          if (error['message'] is String) return error['message'] as String;
        } else if (error is String && error.isNotEmpty) {
          return error;
        }
        if (decoded['message'] is String) return decoded['message'] as String;
      }
    } catch (_) {
      // fall through to the generic line below
    }
    return 'Kuch gadbad ho gayi. Dobara koshish karein.';
  }

  /// Best-effort decode of a response body to a `Map<String,dynamic>`, or null
  /// when it is empty, not JSON, or not a JSON object. NEVER throws — a garbage
  /// error body must not become a second failure over the top of the first.
  Map<String, dynamic>? _tryDecodeMap(String body) {
    if (body.isEmpty) return null;
    try {
      final dynamic decoded = jsonDecode(body);
      return decoded is Map<String, dynamic> ? decoded : null;
    } catch (_) {
      return null;
    }
  }
}
