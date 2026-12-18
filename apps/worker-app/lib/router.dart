import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';

import 'core/api/api_models.dart' show StudentMoveKind;
import 'core/di/locator.dart';
import 'core/error/failure.dart';
import 'core/nav/tab_focus.dart';
import 'core/referral/pending_referral_store.dart';
import 'core/session/session_repository.dart';
import 'core/theme/onboarding_theme.dart';
import 'core/widgets/bb_bottom_nav.dart';
import 'features/auth/domain/auth_session_manager.dart';
import 'features/availability_prompt/domain/availability_prompt_gate.dart';
import 'features/availability_prompt/presentation/availability_prompt_sheet.dart';
import 'features/notifications/domain/notifications_repository.dart';
import 'features/profile_edit/domain/profile_edit_repository.dart';
import 'features/still_looking/domain/still_looking_prompt_gate.dart';
import 'features/still_looking/domain/still_looking_repository.dart';
import 'features/still_looking/presentation/cubit/still_looking_cubit.dart';
import 'features/still_looking/presentation/widgets/still_looking_banner.dart';
import 'features/still_looking/presentation/widgets/still_looking_sheet.dart';

import 'features/splash/presentation/splash_screen.dart';
import 'features/auth/presentation/phone_login_screen.dart';
import 'features/auth/presentation/otp_verify_screen.dart';
import 'features/auth/presentation/enter_pin_screen.dart';
import 'features/auth/presentation/set_pin_screen.dart';
import 'core/security/secure_screen.dart';
import 'features/auth/presentation/forgot_pin_screen.dart';
import 'features/auth/presentation/devices_screen.dart';
import 'features/suspended/presentation/suspended_account_screen.dart';
import 'features/consent/domain/employer_sharing_prompt_gate.dart';
import 'features/consent/presentation/consent_screen.dart';
import 'features/consent/presentation/employer_sharing_prompt_screen.dart';
import 'features/name/presentation/name_screen.dart';
import 'features/chat/presentation/chat_profiling_screen.dart';
import 'features/resume_import/domain/resume_upload_intent.dart';
import 'features/resume_import/presentation/resume_upload_screen.dart';
import 'features/voice/presentation/voice_note_screen.dart';
import 'features/kit/presentation/kit_detail_screen.dart';
import 'features/kit/presentation/kit_screen.dart';
import 'features/inbox/presentation/inbox_screen.dart';
import 'features/inbox/presentation/inbox_thread_screen.dart';
import 'features/notifications/presentation/notifications_screen.dart';
import 'features/profile/presentation/profile_preview_screen.dart';
import 'features/profile_edit/presentation/profile_edit_screen.dart';
import 'features/match_skills/presentation/match_skills_screen.dart';
import 'features/extracted_review/presentation/extracted_review_screen.dart';
import 'features/finishing/presentation/finishing_screen.dart';
import 'features/trade_form/domain/trade_form_args.dart';
import 'features/trade_form/presentation/tier_choice_screen.dart';
import 'features/trade_form/presentation/trade_form_screen.dart';
import 'features/feedback/presentation/feedback_screen.dart';
import 'features/invite/presentation/invite_screen.dart';
import 'features/job_search/presentation/job_search_screen.dart';
import 'features/applications/presentation/applied_jobs_screen.dart';
import 'features/applications/presentation/online_interview_screen.dart';
import 'features/profile_tab/presentation/profile_tab_screen.dart';
import 'features/settings/presentation/settings_screen.dart';
import 'features/resume/presentation/building_screen.dart';
import 'features/resume/presentation/resume_edit_screen.dart';
import 'features/resume/presentation/resume_history_screen.dart';
import 'features/resume/presentation/resume_preview_screen.dart';
import 'features/student_move/data/pending_student_move_store.dart';
import 'features/student_move/domain/student_move_notice_gate.dart';
import 'features/student_move/domain/student_move_repository.dart';
import 'features/student_move/presentation/student_move_consent_screen.dart';
import 'features/swipe/data/pending_job_link_store.dart';
import 'features/swipe/domain/job_detail.dart';
import 'features/swipe/presentation/campus_only_jobs_screen.dart';
import 'features/swipe/presentation/job_detail_screen.dart';
import 'features/swipe/presentation/swipe_jobs_screen.dart';

/// Route locations for the worker app (ADR-0023). Kept as string constants so
/// call-sites read `context.go(Routes.x)` and migrate mechanically from the old
/// `Navigator.pushNamed(Routes.x)`.
class Routes {
  Routes._();

  // --- Onboarding (linear, no bottom nav) ---
  static const String splash = '/';
  static const String phoneLogin = '/login';
  static const String otpVerify = '/otp';

  // --- Persistent auth (PASS 2) ---
  /// Enter-PIN unlock (the cold-start / re-lock fast path).
  static const String pin = '/pin';

  /// Set / reset PIN (new user or forgot-PIN).
  static const String setPin = '/pin/set';

  /// Forgot-PIN: re-verify OTP, then set a fresh PIN.
  static const String forgotPin = '/pin/forgot';

  /// My-devices list (reachable from Settings).
  static const String devices = '/profile/settings/devices';

  static const String consent = '/consent';

  /// #3126 — the RVM student's consent to move his Campus profile into
  /// BadaBhai. Full-screen, reached from the RVM nudge; it does not greet every
  /// worker (a non-student has nothing to move). #3127 — `?for=campus_candidate`
  /// opens it for an outside Campus candidate (see [studentMoveConsentLocation]).
  static const String studentMoveConsent = '/student-move-consent';

  /// The ONE app-level destination for a suspended account (#2687). Reached
  /// from every refusal point (phone-code verify, PIN unlock, token refresh,
  /// generic authenticated requests) and never left automatically into the
  /// consent or sign-in screens.
  static const String suspended = '/suspended';

  /// The employer-sharing notice prompt (2026-11-04) — opened once by the home
  /// shell for an existing worker, and pushed by the Settings switch to turn
  /// employer contact back ON. Full-screen; pops `true` when granted.
  static const String employerSharing = '/employer-sharing';
  static const String name =
      '/name'; // "Your name" step (after consent, before chat)

  /// The two-door résumé-upload step (#1499, ADR-0041 RI-6) — sits BETWEEN
  /// [name] and [chatProfiling], which is where [name] used to hand over
  /// directly. One of its two doors is that same handover, unchanged.
  static const String resumeUpload = '/resume-upload';

  /// Referral invite (A3) — pushed full-screen from Profile / Settings.
  static const String invite = '/invite';
  static const String chatProfiling = '/chat';
  static const String voiceNote = '/voice';

  /// The profiling *preview/confirm* (distinct from the Profile tab at /profile).
  static const String profilePreview = '/profiling';

  /// The post-interview finishing form (#1296) — closed-set work-history + prefs
  /// pages. Sits AFTER the profile confirm and BEFORE [building], so the rows it
  /// fills are present in the first résumé generate.
  static const String finishing = '/finishing';

  /// The trade form (#1341) — sectioned, resumable, driven by
  /// `GET /profiling/form`. A SEPARATE surface from [finishing] (not a
  /// replacement); no navigation is wired into it yet — #1340's handover
  /// card pushes here once it lands, and #1344 will retire [finishing]
  /// later. Reachable today only via `context.push(Routes.tradeForm)`.
  /// #1687 — every resume the worker has made, newest first, reached from the
  /// Profile tab. The Resume tab shows the same list as a SECTION under the
  /// current resume; this is the "show me everything I have made" screen.
  static const String resumeHistory = '/profile/resumes';

  static const String tradeForm = '/trade-form';

  /// #1698 — "Kitna time de sakte hain?": Easy / Medium / Hard, shown between
  /// the form handover and the first form question, and again (as "Aur detail
  /// add karein") when the worker upgrades from the Résumé tab.
  ///
  /// Only ever reached when `GET /profiling/form/tiers` said `needs_choice`
  /// with cards to draw. With `PROFILING_TIERS_ENABLED` off — which is every
  /// box today — nothing in the app navigates here.
  static const String tierChoice = '/trade-form/tier';
  static const String building = '/building';

  // --- Shell branch roots (persistent bottom nav) ---
  static const String jobs = '/jobs'; // Feed (Jobs tab)
  static const String resume =
      '/resume'; // Resume ready (Resume tab root + onboarding endpoint)

  /// Bada Bhai chat tab — reuses [ChatProfilingScreen] as the persistent
  /// assistant. A DISTINCT path from the onboarding chat route [chatProfiling]
  /// ('/chat'), which stays a top-level full-screen step so onboarding never
  /// shows the bottom nav.
  static const String badaBhai = '/bada-bhai';
  static const String profile = '/profile'; // Profile tab

  /// Notifications — NO longer a bottom-nav tab (kit 4-tab set). Pushed
  /// full-screen from a header bell ([BbAlertsAction]); the screen carries its
  /// own back affordance.
  static const String alerts = '/alerts';

  /// Relay inbox (E0, FE #1628) — the worker's threads with payers. Pushed
  /// full-screen from Profile; the screen carries its own back affordance.
  static const String inbox = '/inbox';

  /// One relay thread. The opaque `unlock_id` is the only identifier.
  static String inboxThreadOf(String unlockId) => '/inbox/$unlockId';

  // --- Shell sub-routes (append the id where noted) ---
  /// Indeed-style job search (title/skill + city, state) — pushed full-screen
  /// from the Jobs feed header (no bottom bar).
  static const String jobSearch = '/jobs/search';
  static const String jobDetail = '/jobs/detail'; // + '/<jobId>'  (no bar)

  /// #3120 — greyed Campus-only jobs, pushed full-screen from the Jobs header.
  static const String campusOnlyJobs = '/jobs/campus-only';
  static const String resumeEdit = '/resume/edit'; // (no bar)

  /// Extracted-profile review + correction surface (issue #1595, §8.4) —
  /// pushed full-screen from the Resume preview's actions; back → Resume.
  static const String extractedReview = '/resume/review'; // (no bar)

  /// Interview kit. Lives under the PROFILE branch (WA-3): the kit is entered
  /// from the Profile tab, so popping out of it must land back on Profile. It
  /// previously sat under /resume — entering from Profile silently switched the
  /// shell to the Resume branch, and backing out of the kit detail stranded the
  /// worker on the Resume tab.
  static const String kit = '/profile/kit'; // (keeps bar)
  static const String kitDetail =
      '/profile/kit/detail'; // + '/<tradeKey>' (no bar)
  static const String settings = '/profile/settings'; // (no bar)
  static const String appliedJobs =
      '/profile/applied'; // (no bar) — pushed from Profile, back → Profile

  /// #3294 — one Campus application's online interview (Google Meet), pushed
  /// from the applied-jobs interview card. The application's own id, never the
  /// job id.
  static const String appliedInterview = '/profile/applied/interview';
  static String appliedInterviewOf(String applicationId) =>
      '$appliedInterview/${Uri.encodeComponent(applicationId)}';

  /// Layer A profile edit (issue #1545) — pushed full-screen from Profile.
  static const String profileEdit = '/profile/edit'; // (no bar)

  /// E4 match-skill toggles + clear-all (#1828) — the worker's exit from being
  /// shown to employers. Pushed full-screen from Profile; back → Profile.
  static const String matchSkills = '/profile/match-skills'; // (no bar)

  /// App-wide feedback page — pushed FULL-SCREEN from the floating Feedback
  /// button that rides every non-auth screen (see [FeedbackFabOverlay]).
  static const String feedback = '/feedback'; // (no bar)
}

/// Root navigator — onboarding routes and every "no bar" full-screen route render
/// here (a `parentNavigatorKey: _rootNavKey` route covers the shell).
final GlobalKey<NavigatorState> _rootNavKey = GlobalKey<NavigatorState>(
  debugLabel: 'root',
);

/// The root navigator key, exposed so the app root ([BadaBhaiApp]) can present a
/// GLOBAL, route-independent overlay — the account-deleted hard-logout dialog —
/// over whatever screen is showing. Its `currentContext` sits UNDER the router's
/// Navigator (so it has Directionality / Localizations / an Overlay), which the
/// MaterialApp.router `builder` context does not — hence going through the router
/// key rather than a widget-tree context. Null before the first frame is drawn.
GlobalKey<NavigatorState> get rootNavigatorKey => _rootNavKey;
final GlobalKey<NavigatorState> _jobsNavKey = GlobalKey<NavigatorState>(
  debugLabel: 'jobs',
);
final GlobalKey<NavigatorState> _resumeNavKey = GlobalKey<NavigatorState>(
  debugLabel: 'resume',
);
final GlobalKey<NavigatorState> _chatNavKey = GlobalKey<NavigatorState>(
  debugLabel: 'chat',
);
final GlobalKey<NavigatorState> _profileNavKey = GlobalKey<NavigatorState>(
  debugLabel: 'profile',
);

/// Builds a router bound to the CURRENTLY-registered [AuthSessionManager] (its
/// `refreshListenable`). Built once per [BadaBhaiApp] instance in `initState`
/// (no longer a process-global final) so each app — and each test that re-wires
/// the locator — gets a redirect that reacts to the live auth status. Legacy
/// widget tests that don't wire auth get an inert redirect (null manager).
GoRouter buildAppRouter() => _buildRouter();

/// Routes the auth redirect treats as "auth surface" — reachable while NOT
/// authenticated (splash + the whole login/PIN journey). Everything else (the
/// shell + onboarding) requires [AuthStatus.authenticated].
/// The LINEAR onboarding sequence, in order: a worker inside it has not
/// finished registering. Killing the app here used to lose the place entirely
/// (#1470) — the in-memory resume stash dies with the process, so the unlock
/// fell through to the shell and dropped a half-registered worker onto an
/// empty Résumé tab with no route back into the flow. The redirect now
/// remembers the step durably while the worker is on one of these, and forgets
/// it the moment they reach a real screen outside the sequence.
const Set<String> _onboardingRoutes = <String>{
  Routes.consent,
  // ADR-0048 (#1864) — `Routes.name` is no longer a step of this sequence: the
  // chat's identity intake asks for the name, and consent now hands straight
  // to the chat profiling step (#2188; the chat asks for the resume itself).
  // The ROUTE stays declared below so a durable step saved by
  // an older build still resolves; it is simply never entered again.
  Routes.resumeUpload,
  Routes.chatProfiling,
  Routes.profilePreview,
  Routes.finishing,
  Routes.tradeForm,
  // #1698 — the tier chooser is a real onboarding STEP: a worker killed on it
  // must come back to it, not to an empty Résumé tab (#1470).
  Routes.tierChoice,
  Routes.building,
};

const Set<String> _authRoutes = <String>{
  Routes.splash,
  Routes.phoneLogin,
  Routes.otpVerify,
  Routes.pin,
  Routes.setPin,
  Routes.forgotPin,
};

/// Resolve the [AuthSessionManager] if the auth graph is wired (it is in the
/// real app + the e2e/auth tests). Returns null under the legacy widget tests
/// that pump [BadaBhaiApp] without `initAuthLocator` — in which case the
/// redirect is INERT and app-open routing behaves exactly as before.
AuthSessionManager? _maybeAuth() => locator.isRegistered<AuthSessionManager>()
    ? locator<AuthSessionManager>()
    : null;

/// The referral store if deep-link persistence is wired (real app + e2e; it
/// registers in `initAuthLocator`). Null under the plugin-free widget tests, so
/// the deep-link capture is simply INERT there — routing is otherwise unchanged.
PendingReferralStore? _maybeReferralStore() =>
    locator.isRegistered<PendingReferralStore>()
    ? locator<PendingReferralStore>()
    : null;

/// #3196 — the job-link store if deep-link persistence is wired. Null under the
/// plugin-free widget tests, so the capture is INERT there.
PendingJobLinkStore? _maybePendingJobLinkStore() =>
    locator.isRegistered<PendingJobLinkStore>()
        ? locator<PendingJobLinkStore>()
        : null;

/// #3196 — the posting id from a `/j/<id>` job link, tolerating BOTH URI shapes
/// the platform can deliver:
///  - custom scheme `badabhai://j/<id>`      → host `j`, one path segment
///  - App Link      `https://<host>/j/<id>`  → segments `['j', <id>]`
///
/// Returns null when the URI is not a job link. The UUID shape is checked by
/// [isWellFormedJobId] where the link is consumed, so a junk `/j/<x>` is
/// captured-then-dropped rather than mistaken for a real job.
String? jobIdFromUri(Uri uri) {
  final List<String> segs = uri.pathSegments
      .where((String s) => s.isNotEmpty)
      .toList();
  if (uri.host == 'j' && segs.length == 1) return segs.first;
  if (segs.length >= 2 && segs.first == 'j') return segs[1];
  return null;
}

/// #3196 — where the job detail for [jobId] lives. The route is NESTED under the
/// Jobs branch (`detail/:jobId`), so the full path is `/jobs/detail/<id>`. An
/// absolute path declared on the nested route would pass CI but 404 at runtime.
String jobDetailLocation(String jobId) => '${Routes.jobDetail}/$jobId';

/// Extracts the referral code from an incoming `/i/<code>` deep link, tolerating
/// BOTH URI shapes the platform can deliver:
///  - custom scheme  `badabhai://i/<code>`          → host `i`, one path segment
///  - App Link       `https://<domain>/i/<code>`    → segments `['i', <code>]`
///
/// Returns null when the URI is not a referral link. The 12-hex SHAPE is not
/// checked here — [PendingReferralStore.capture] is the single validator, and it
/// ignores anything that does not match, so a junk `/i/<x>` is captured-then-
/// dropped rather than mistaken for a real screen.
String? referralCodeFromUri(Uri uri) {
  // BBF-SEC-009: only a VERIFIED https App Link may carry referral attribution.
  // Any installed app can register the `badabhai://` custom scheme, so a code
  // arriving on it is never trusted (the link still opens the app, but the code
  // is dropped — see [_rootRedirect]).
  if (uri.scheme == 'badabhai') return null;
  final List<String> segs = uri.pathSegments
      .where((String s) => s.isNotEmpty)
      .toList();
  // Path form (App Link / an in-app go('/i/<code>')): `i` is the first segment.
  if (segs.length >= 2 && segs.first == 'i') return segs[1];
  return null;
}

/// The install-source leg a referral deep link arrived on, for attribution
/// observability (the `source` sent to `POST /referrals/attribute`): an `https`
/// App Link is [ReferralSource.appLink], the `badabhai://` custom scheme is
/// [ReferralSource.customScheme]. Anything else — notably an in-app
/// `go('/i/<code>')` whose URI has no scheme — returns null so the leg is OMITTED
/// and the server records it as `unknown`. PII-free: the scheme carries no
/// identity, only which surface delivered the opaque code.
String? referralSourceFromUri(Uri uri) {
  switch (uri.scheme) {
    case 'https':
      return ReferralSource.appLink;
    case 'badabhai':
      // BBF-SEC-009: a code on the unverified custom scheme is never captured,
      // so this leg is not used for attribution. Kept explicit for clarity.
      return null;
    default:
      return null;
  }
}

/// #3127 — the Campus nudge's link into the app ("Get more jobs on BadaBhai"),
/// in every shape it can reach the router:
///  - custom scheme  `badabhai://student-move/?for=campus_candidate` → host
///    `student-move`, no path segment (with or without the `/`)
///  - cold start     `/?for=campus_candidate` — the custom scheme WITHOUT the
///    `/`, when it launches a closed app: go_router rebuilds a platform URI
///    whose path is empty as `/` plus its query, dropping the host
///    (`GoRouter._effectiveInitialLocation`). Nothing in the app navigates to
///    `/` with a `for`, so the query alone names this link.
///  - path form      `/student-move?for=campus_candidate`            → one segment
///
/// It is a link, not a screen: [_rootRedirect] always sends it on, so it has no
/// route of its own. Its `for` mirrors the API's (read it with
/// [StudentMoveKind.fromQuery]).
bool isStudentMoveLink(Uri uri) {
  const String link = _kStudentMoveLinkHost;
  final List<String> segs =
      uri.pathSegments.where((String s) => s.isNotEmpty).toList();
  if (uri.host == link) return segs.isEmpty;
  if (uri.host.isEmpty && segs.isEmpty) {
    return uri.queryParameters.containsKey('for');
  }
  return segs.length == 1 && segs.first == link;
}

/// The custom-scheme host the Campus nudge's link uses (see [isStudentMoveLink]).
const String _kStudentMoveLinkHost = 'student-move';

/// Where the move consent screen for [kind] lives. (Interpolated rather than a
/// `Uri(...)` with a path argument: the API's screen-template contract counts
/// every path argument in this file as a declared route.)
String studentMoveConsentLocation(StudentMoveKind kind) =>
    '${Routes.studentMoveConsent}?for=${Uri.encodeQueryComponent(kind.wire)}';

/// The pending student-move store if it is wired (`initAuthLocator`). Null under
/// the plugin-free widget tests, where the link then only bounces to splash.
PendingStudentMoveStore? _maybePendingStudentMoveStore() =>
    locator.isRegistered<PendingStudentMoveStore>()
        ? locator<PendingStudentMoveStore>()
        : null;

/// #3127 — where the Campus nudge's link goes. The kind (no identity) is
/// remembered until the worker answers the screen, so an app kill or a re-lock
/// before he answers does not lose it. A worker already signed in, past
/// BadaBhai's own consent and out of onboarding goes straight to the move
/// consent screen. Anyone else goes through the usual splash → sign-in flow; the
/// home shell opens the screen once he is in (see
/// `_ShellScaffoldState._maybeOpenStudentMove`). A `for` the app does not know
/// opens nothing.
String _studentMoveLinkRedirect(Uri uri) {
  final StudentMoveKind? kind =
      StudentMoveKind.fromQuery(uri.queryParameters['for']);
  if (kind == null) return Routes.splash;
  final PendingStudentMoveStore? store = _maybePendingStudentMoveStore();
  if (store != null) unawaited(store.capture(kind));
  if (_signedInPastOnboarding()) return studentMoveConsentLocation(kind);
  return Routes.splash;
}

/// #3127 — the worker answered or closed the move consent screen: forget the
/// remembered kind so the shell does not ask again.
void _forgetPendingStudentMove() {
  final PendingStudentMoveStore? store = _maybePendingStudentMoveStore();
  if (store != null) unawaited(store.clear());
}

/// True when the auth gate would leave this worker on any shell screen: signed
/// in, not suspended, past BadaBhai's consent and not inside onboarding.
bool _signedInPastOnboarding() {
  final AuthSessionManager? auth = _maybeAuth();
  return auth != null &&
      auth.isReady &&
      auth.persistentAuthEnabled &&
      !auth.isSuspended &&
      auth.status == AuthStatus.authenticated &&
      auth.consentAccepted != false &&
      auth.onboardingLocation == null;
}

/// The router's single top-level redirect. Runs the deep-link referral capture
/// FIRST — before [_authRedirect] can bounce an unauthenticated worker to /login
/// and strand the code — then delegates everything else to the auth gate.
///
/// A `/i/<code>` deep link (the shared worker→worker ADR-0020 + agency ADR-0022
/// invite link) is captured best-effort and fire-and-forget: the opaque, PII-free
/// code is stored (persisted, shape-validated in the store), and the worker is
/// bounced to splash so they proceed through the usual login → consent flow, where
/// the code is consumed exactly once (post-consent attribution). Custom-scheme
/// links arrive with host `i` and the code as the only path segment, so the
/// declarative `/i/:code` route (which matches on PATH) never sees them — this is
/// why the capture lives here rather than only on that route.
String? _rootRedirect(BuildContext context, GoRouterState state) {
  final String? code = referralCodeFromUri(state.uri);
  if (code != null) {
    // Fire-and-forget; the store validates the shape and never throws. The
    // install-source leg (https app-link vs badabhai:// custom scheme) rides
    // along for attribution observability — omitted when undetermined.
    final PendingReferralStore? store = _maybeReferralStore();
    if (store != null) {
      unawaited(store.capture(code, source: referralSourceFromUri(state.uri)));
    }
    return Routes.splash;
  }
  // BBF-SEC-009: the UNVERIFIED custom scheme still opens the app, but it must
  // never carry referral attribution. Bounce to splash without capturing.
  if (state.uri.scheme == 'badabhai' && state.uri.host == 'i') {
    return Routes.splash;
  }
  // #3196 — a `/j/<id>` job link (Campus sends a student to
  // `https://payer.badabhai.ai/j/<posting id>`). Signed in past onboarding: go
  // straight to the job detail. Anyone else: remember the id and run the usual
  // sign-in/onboarding flow; the home shell opens the job afterwards. A
  // malformed id opens nothing (no dead deep link) and simply falls to splash.
  final String? jobId = jobIdFromUri(state.uri);
  if (jobId != null) {
    if (isWellFormedJobId(jobId)) {
      if (_signedInPastOnboarding()) return jobDetailLocation(jobId);
      final PendingJobLinkStore? store = _maybePendingJobLinkStore();
      if (store != null) unawaited(store.capture(jobId));
    }
    return Routes.splash;
  }
  if (isStudentMoveLink(state.uri)) return _studentMoveLinkRedirect(state.uri);
  // Any other path under the nudge's host is not a screen address: a web page
  // must not open an arbitrary screen through it.
  if (state.uri.host == _kStudentMoveLinkHost) return Routes.splash;
  return _authRedirect(context, state);
}

/// The location the worker is on as a path plus its query — never a scheme or
/// host. `matchedLocation` alone drops the query.
String _locationWithQuery(GoRouterState state) => state.uri.hasQuery
    ? '${state.matchedLocation}?${state.uri.query}'
    : state.matchedLocation;

/// The auth gate (PASS 2 §5). Driven by [AuthSessionManager]:
///  - `loggedOut`  → force to `/login` (unless already on an auth route),
///  - `locked`     → force to `/pin` (the enter-PIN fast path),
///  - `authenticated` → block the auth routes (bounce login/PIN into the shell);
///    onboarding + shell are otherwise allowed.
///
/// Returns null (no redirect) when auth isn't wired (legacy widget tests), while
/// [AuthSessionManager.bootstrap] hasn't resolved the cold-start state yet (the
/// worker simply waits on splash), or when persistent-auth is DISABLED (the gate
/// is inert — main's routing). Null otherwise means "stay put".
String? _authRedirect(BuildContext context, GoRouterState state) {
  final AuthSessionManager? auth = _maybeAuth();
  if (auth == null || !auth.isReady) return null;

  final String loc = state.matchedLocation;

  // SUSPENDED ACCOUNT (#2687) — checked FIRST, before any status/consent rule.
  // The manager has already cleared the session and is `loggedOut`, so without
  // this the redirect would send the worker to phone login (or consent) and the
  // app would look broken. Keep them on the one suspended screen; it is the only
  // reachable location until a successful sign-in clears the flag (e.g. after
  // the admin unsuspends the account and the app is reopened).
  if (auth.isSuspended) {
    return loc == Routes.suspended ? null : Routes.suspended;
  }

  // When persistent-auth is disabled (real/default build until the backend
  // /auth/* contract lands), the gate is INERT — routing matches `main` exactly
  // (splash→login→OTP→consent→onboarding→shell), with the API bearer
  // (SessionRepository.sessionToken) as the only auth gate, as before. This also
  // removes the /otp→/resume bounce that would otherwise fight the consent push.
  if (!auth.persistentAuthEnabled) return null;

  final bool onAuthRoute = _authRoutes.contains(loc);

  switch (auth.status) {
    case AuthStatus.loggedOut:
      // The pre-auth surface is reachable: splash → phone → OTP, plus the
      // forgot-PIN OTP flow. Everything else (shell + onboarding) is forced to
      // login. (Set-PIN is NOT reachable while loggedOut — a PIN can only be set
      // after an OTP verify, which flips the status to locked/authenticated.)
      if (loc == Routes.splash ||
          loc == Routes.phoneLogin ||
          loc == Routes.otpVerify ||
          loc == Routes.forgotPin) {
        return null;
      }
      return Routes.phoneLogin;
    case AuthStatus.locked:
      // Reachable while locked: enter-PIN, set-PIN (a brand-new user is "locked"
      // between OTP verify and choosing their first PIN), and the forgot-PIN OTP
      // flow. `otpVerify` is allowed too so the OTP→set-PIN hand-off isn't
      // bounced to enter-PIN by the redirect that fires on the status change.
      if (loc == Routes.pin ||
          loc == Routes.setPin ||
          loc == Routes.forgotPin ||
          loc == Routes.otpVerify) {
        return null;
      }
      // #349: remember where the worker actually was before the PIN takes over
      // the stack, so unlocking returns them there. `!onAuthRoute` keeps a cold
      // start (loc == /splash) from stashing the splash screen as a destination.
      // #3127 — with its query: the move consent screen's `for` says whose
      // consent it is, and the bare path would reopen it as the RVM student's
      // after the PIN (and record the wrong text on Agree).
      if (!onAuthRoute) auth.stashResumeLocation(_locationWithQuery(state));
      // #352: route by whether a PIN actually EXISTS on this device. A worker
      // who killed the app between OTP verify and choosing their first PIN used
      // to cold-start into Enter-PIN and be asked for a PIN that was never set —
      // every guess returned the neutral "wrong PIN", and the only way out was
      // the forgot-PIN OTP (confusing, and it burns a real SMS). Their tokens
      // are already persisted, so send them to set-PIN and let them finish.
      return auth.pinSet ? Routes.pin : Routes.setPin;
    case AuthStatus.authenticated:
      // TD62 — the client half of the DPDP consent gate (§6's server-side
      // ConsentGuard stays authoritative). TRI-STATE on purpose: only a
      // DEFINITIVE `false` from the server (consent_accepted on the OTP/PIN
      // verify response) forces the consent screen; `null` (unknown / an older
      // server without the field) passes through so an old API never bricks
      // routing. Consent is the FIRST onboarding step (consent → name → chat),
      // so /consent itself is the only surface allowed through the gate.
      if (auth.consentAccepted == false && loc != Routes.consent) {
        return Routes.consent;
      }
      // Authenticated workers must not sit on splash/login/pin — lift them into
      // the shell. #349: back to where the re-lock interrupted them when we know
      // it, else the Resume tab as before. PEEKED, not consumed — EnterPinScreen
      // resolves the same target, and a consuming read here would strand it on
      // the fallback.
      // #1470 — the onboarding step outranks the Résumé fallback. A worker who
      // never finished registering has nothing on the Résumé tab to come back
      // to; sending them there is the empty-tab dead end that was reported.
      // Order matters: `resumeLocation` (this process's re-lock) is more
      // specific than `onboardingLocation` (this device's last known step).
      if (onAuthRoute) {
        return auth.resumeLocation ?? auth.onboardingLocation ?? Routes.resume;
      }
      // Landed on a real screen — the stash has done its job.
      auth.clearResumeLocation();
      // An upload ENTRY on a tab pushes the same `/resume-upload` the
      // onboarding chat's prompt does, but the worker who taps it is not
      // registering. So it neither remembers a step nor forgets one: a pop
      // runs no redirect, so a remembered push would outlive the worker backing
      // out of it, and the next cold start would unlock onto the onboarding
      // doors instead of the shell.
      if (state.extra is ResumeUploadDirectIntent) return null;
      // Remember the onboarding step while the worker is inside the sequence,
      // and forget it the moment they are out of it (onboarding finished, or
      // they were never in it). Both calls are no-ops when nothing changed.
      if (_onboardingRoutes.contains(loc)) {
        auth.rememberOnboardingLocation(loc);
      } else {
        auth.clearOnboardingLocation();
      }
      return null;
  }
}

/// #380 / #3120 — `/jobs/detail/:jobId` is PATH-addressable, and `extra` is
/// in-memory only (go_router never serialises it). A deep link, a notification
/// tap, or state restoration therefore reaches the route with `extra == null`.
///
/// The old `s.extra! as JobDetail` red-screened; the first fix bounced to the
/// feed. That protected the WA-2 applied-CTA gate but made a job link impossible.
/// The route now builds a path-only detail that FETCHES `GET /jobs/:jobId`, and
/// [JobDetailScreen] resolves the worker's decision (applied/skipped) from the
/// applications read before drawing the Apply bar — so a link lands on the real
/// job without ever offering Apply to a job already applied to.
GoRouter _buildRouter() {
  return GoRouter(
    navigatorKey: _rootNavKey,
    initialLocation: Routes.splash,
    // Re-run the redirect whenever the auth status changes (login, unlock,
    // re-lock, reauth). Null when auth isn't wired (legacy widget tests).
    refreshListenable: _maybeAuth(),
    redirect: _rootRedirect,
    routes: <RouteBase>[
      // ---------------- Onboarding (no bottom nav) ----------------
      GoRoute(path: Routes.splash, builder: (_, __) => const SplashScreen()),
      // #2687 — the ONE suspended-account screen. Root-level (no shell, no back
      // arrow): every refusal point lands here, and the auth redirect refuses to
      // leave it while the manager says the account is suspended.
      GoRoute(
        path: Routes.suspended,
        builder: (_, __) => const SuspendedAccountScreen(),
      ),
      // Referral deep-link target (`/i/<code>`, ADR-0020/0022). Declarative
      // anchor for the App-Link / path form; the custom-scheme host form
      // (badabhai://i/<code>) is caught by [_rootRedirect], which runs first and
      // usually handles this form too. Either way: capture the opaque code, then
      // bounce to splash so the worker proceeds through login → consent, where
      // the code is consumed once. Redirect-only (no screen of its own).
      GoRoute(
        path: '/i/:code',
        redirect: (BuildContext context, GoRouterState state) {
          final PendingReferralStore? store = _maybeReferralStore();
          if (store != null) {
            unawaited(
              store.capture(
                state.pathParameters['code'],
                source: referralSourceFromUri(state.uri),
              ),
            );
          }
          return Routes.splash;
        },
      ),
      GoRoute(
        path: Routes.phoneLogin,
        builder: (_, __) => const PhoneLoginScreen(),
      ),
      GoRoute(
        path: Routes.otpVerify,
        // The submitted phone rides as typed `extra` (was ModalRoute arguments).
        //
        // #336 — `extra` now also carries the server's `resend_in_seconds`, so
        // the screen opens with the cooldown ALREADY running. It stays tolerant
        // of a bare String: a deep link or an older push that supplies only the
        // phone still works, and simply starts with the resend armed.
        builder: (_, GoRouterState s) {
          final Object? extra = s.extra;
          if (extra is OtpVerifyArgs) {
            return OtpVerifyScreen(
              phone: extra.phone,
              resendIn: extra.resendIn,
            );
          }
          return OtpVerifyScreen(phone: extra as String?);
        },
      ),
      // ---------------- Persistent auth (PASS 2) ----------------
      GoRoute(path: Routes.pin, builder: (_, __) => const EnterPinScreen()),
      GoRoute(
        path: Routes.setPin,
        // `extra == true` → reset mode (forgot-PIN), else new-user onboarding.
        builder: (_, GoRouterState s) => SetPinScreen(isReset: s.extra == true),
      ),
      GoRoute(
        path: Routes.forgotPin,
        builder: (_, __) => const SecureScreen(child: ForgotPinScreen()),
      ),
      GoRoute(
        path: Routes.consent,
        // Two arrivals, one screen. ONBOARDING (the default): consent is the
        // first step and continues into /name. RECOVERY: a screen the worker was
        // already using pushed consent to unblock itself and handed over a
        // [ConsentReturnIntent] — that one gets a back arrow and pops its
        // outcome instead of walking on into onboarding.
        builder: (_, GoRouterState state) =>
            ConsentScreen.fromExtra(state.extra),
      ),
      GoRoute(
        path: Routes.employerSharing,
        builder: (_, __) => const EmployerSharingPromptScreen(),
      ),
      // #3126 — the RVM student's own consent to the profile move. Full-screen,
      // no bottom bar, and never part of the onboarding sequence. #3127 — its
      // `for` names the kind of move, as on the API (absent: the RVM student's).
      GoRoute(
        path: Routes.studentMoveConsent,
        builder: (_, GoRouterState state) {
          final StudentMoveKind kind =
              StudentMoveKind.fromQuery(state.uri.queryParameters['for']) ??
                  StudentMoveKind.rvmStudent;
          // Keyed by kind: a second link of the other kind must load its own
          // text, not reuse this screen's state.
          return StudentMoveConsentScreen(
            key: ValueKey<StudentMoveKind>(kind),
            kind: kind,
            onLeave: _forgetPendingStudentMove,
          );
        },
      ),
      GoRoute(path: Routes.name, builder: (_, __) => const NameScreen()),
      GoRoute(
        path: Routes.resumeUpload,
        // `extra` says which road the worker took, and every marker fires
        // door 1 on entry instead of asking again:
        //  - [ResumeUploadAutoIntent] — the chat's résumé prompt (answers that
        //    prompt on return);
        //  - [ResumeUploadDirectIntent] — an upload entry on the Résumé tab,
        //    "Mere resume" or the Profile tab (ends on the Bada Bhai tab);
        //  - [ResumeUploadChatIntent] — the Bada Bhai tab's post-completion
        //    résumé menu (pops back to that chat so it re-reads the parsed
        //    résumé turn).
        // Only a deep link (no marker) still draws the doors exactly as before.
        builder: (_, GoRouterState state) => ResumeUploadScreen(
          autoUpload: state.extra is ResumeUploadAutoIntent,
          directUpload: state.extra is ResumeUploadDirectIntent,
          chatMenuUpload: state.extra is ResumeUploadChatIntent,
        ),
      ),
      GoRoute(
        path: Routes.chatProfiling,
        // `extra` is [Routes.chatFromResumeImport] when the worker arrived
        // straight from a résumé import that said nothing on the way (#1660) —
        // the chat then checks whether an identity turn was staged and, if none
        // was, says the one honest line. A deep link or a restored route
        // carries no extra and behaves exactly as before.
        builder: (BuildContext context, GoRouterState state) =>
            ChatProfilingScreen(
          fromResumeImport: state.extra == kChatFromResumeImport,
        ),
      ),
      GoRoute(
        path: Routes.voiceNote,
        // ADR-0046 F3 — `extra: true` opens the screen in COMPOSE mode: the
        // approved transcript is popped (as a String) instead of being sent to
        // a chat session, so the companion can land it in its composer. Every
        // existing caller passes no extra and keeps the send-and-merge flow.
        builder: (_, GoRouterState state) =>
            VoiceNoteScreen(composeOnly: state.extra == true),
      ),
      GoRoute(path: Routes.invite, builder: (_, __) => const InviteScreen()),
      // App-wide feedback page (CEO request) — pushed full-screen from the
      // floating Feedback button on every non-auth screen, and from the yellow
      // Feedback glyph in a tab header. Root navigator so the push from any tab
      // covers the shell; FeedbackScreen carries its own back affordance.
      GoRoute(
        path: Routes.feedback,
        // `extra` carries the route the worker was ON when they tapped the
        // floating button — the one thing an admin reading "button kaam nahi kar
        // raha" cannot otherwise recover. In-memory only (it survives neither a
        // deep link nor state restoration), which is exactly right for OPTIONAL
        // telemetry: absent, the feedback still sends.
        builder: (BuildContext context, GoRouterState state) => FeedbackScreen(
          fromRoute: state.extra is String ? state.extra as String : null,
        ),
      ),
      GoRoute(
        path: Routes.profilePreview,
        builder: (_, __) => const ProfilePreviewScreen(),
      ),
      GoRoute(
        path: Routes.finishing,
        builder: (_, __) => const FinishingScreen(),
      ),
      GoRoute(
        path: Routes.tradeForm,
        builder: (_, GoRouterState state) {
          // `extra` has carried a bare section-key STRING since #1566, and it
          // still may: the résumé-menu walk passes one. #1698 adds a typed
          // [TradeFormArgs] for the tier road, which can also carry the
          // upgrade view. Both shapes are read defensively, and anything else
          // is the plain full walk — exactly today's behaviour.
          final Object? extra = state.extra;
          final TradeFormArgs args = switch (extra) {
            TradeFormArgs() => extra,
            String() => TradeFormArgs(sectionKey: extra),
            _ => const TradeFormArgs(),
          };
          return TradeFormScreen(
            sectionKey: args.sectionKey,
            upgradeView: args.upgradeView,
            fromStart: args.fromStart,
            fresh: args.fresh,
          );
        },
      ),
      // #1698 — the tier chooser, between the form handover and the first
      // question. It is reached ONLY when the server said `needs_choice`, so a
      // worker on a box with tiers off never sees this route at all.
      GoRoute(
        path: Routes.tierChoice,
        builder: (_, GoRouterState state) {
          final Object? extra = state.extra;
          // No state to draw = nothing to choose from. Fail forward to the
          // form rather than render an empty chooser: this screen must never
          // be a dead end.
          if (extra is! TierChoiceArgs || extra.state.tiers.isEmpty) {
            return const TradeFormScreen();
          }
          return TierChoiceScreen(
            state: extra.state,
            entry: extra.entry,
            sectionKey: extra.sectionKey,
            fromStart: extra.fromStart,
            fresh: extra.fresh,
          );
        },
      ),
      GoRoute(
        path: Routes.building,
        builder: (_, GoRouterState state) =>
            BuildingScreen(force: state.extra == true),
      ),
      // Notifications / Alerts — pushed FULL-SCREEN from a header bell
      // ([BbAlertsAction]). It lost its bottom-nav tab in the kit's 4-tab set
      // (Jobs · Resume · Bada Bhai · Profile). Declared on the ROOT navigator so
      // `context.push(Routes.alerts)` from any tab covers the shell (no bottom
      // bar); NotificationsScreen supplies its own back affordance.
      GoRoute(
        path: Routes.alerts,
        builder: (_, __) => const NotificationsScreen(),
      ),

      // Relay inbox (E0, FE #1628) — the worker's threads with payers, pushed
      // full-screen from Profile. Root-scoped so the thread screen covers the
      // shell; both carry their own back affordance.
      GoRoute(
        path: Routes.inbox,
        builder: (_, __) => const InboxScreen(),
      ),
      GoRoute(
        path: '/inbox/:unlockId',
        builder: (_, GoRouterState state) => InboxThreadScreen(
          unlockId: state.pathParameters['unlockId'] ?? '',
        ),
      ),

      // ---------------- Shell (persistent 4-tab bottom nav) ----------------
      StatefulShellRoute.indexedStack(
        builder: (_, __, StatefulNavigationShell shell) =>
            _ShellScaffold(shell: shell),
        branches: <StatefulShellBranch>[
          // ---- Jobs ----
          StatefulShellBranch(
            navigatorKey: _jobsNavKey,
            routes: <RouteBase>[
              GoRoute(
                path: Routes.jobs,
                // TODO(stage-3): SwipeJobsScreen evolves into the rich Feed/deck.
                builder: (_, __) => const SwipeJobsScreen(),
                routes: <RouteBase>[
                  // Indeed-style title + city search, pushed from the feed
                  // header. Full-screen on the ROOT navigator (no bottom bar),
                  // like the job detail below it.
                  GoRoute(
                    path: 'search',
                    parentNavigatorKey: _rootNavKey,
                    builder: (_, __) => const JobSearchScreen(),
                  ),
                  // #3120 — the greyed Campus-only cards, full-screen on the
                  // ROOT navigator so the bottom bar does not show. The PATH is
                  // nested (`/jobs/campus-only`); an absolute path here would
                  // pass CI but 404 at runtime.
                  GoRoute(
                    path: 'campus-only',
                    parentNavigatorKey: _rootNavKey,
                    builder: (_, __) => const CampusOnlyJobsScreen(),
                  ),
                  GoRoute(
                    path: 'detail/:jobId',
                    parentNavigatorKey: _rootNavKey, // full-screen, no bar
                    // The REAL job rides as typed `extra` from the row that was
                    // tapped (feed / applied): it renders the header instantly
                    // and carries the worker's own applicationAction. The screen
                    // refetches the full posting from `GET /jobs/:jobId` over it.
                    //
                    // #380 / #3120 — when `extra` is absent (deep link,
                    // notification tap, restored route) a placeholder carrying
                    // ONLY the path id is built; the cubit fetches the real job
                    // and resolves the worker's decision, so the link lands on
                    // the job instead of bouncing to the feed. Nothing is
                    // synthesised: the placeholder has an empty title and shows
                    // a loader until the wire answers.
                    builder: (_, GoRouterState s) {
                      final JobDetail? detail = s.extra as JobDetail?;
                      if (detail != null) return JobDetailScreen(detail: detail);
                      final String jobId = s.pathParameters['jobId'] ?? '';
                      if (jobId.isEmpty) return const SwipeJobsScreen();
                      return JobDetailScreen(
                        detail: JobDetail(jobId: jobId, title: ''),
                        resolveDecision: true,
                      );
                    },
                  ),
                ],
              ),
            ],
          ),
          // ---- Resume ----
          StatefulShellBranch(
            navigatorKey: _resumeNavKey,
            routes: <RouteBase>[
              GoRoute(
                path: Routes.resume,
                builder: (_, GoRouterState s) =>
                    ResumePreviewScreen(initialResume: s.extra as String?),
                routes: <RouteBase>[
                  GoRoute(
                    path: 'edit',
                    parentNavigatorKey: _rootNavKey, // no bar
                    builder: (_, __) => const ResumeEditScreen(),
                  ),
                  // Extracted-profile review (#1595) — same no-bar posture
                  // as the safe-fields editor above; back → Resume preview.
                  GoRoute(
                    path: 'review',
                    parentNavigatorKey: _rootNavKey, // no bar
                    builder: (_, __) => const ExtractedReviewScreen(),
                  ),
                ],
              ),
            ],
          ),
          // ---- Bada Bhai (chat) ----
          // Reuses the existing profiling chat screen as the persistent
          // assistant tab. A DISTINCT branch path (Routes.badaBhai) so the
          // onboarding chat (Routes.chatProfiling — a top-level full-screen
          // step) is untouched: onboarding never shows the bottom nav.
          StatefulShellBranch(
            navigatorKey: _chatNavKey,
            routes: <RouteBase>[
              GoRoute(
                path: Routes.badaBhai,
                // ADR-0044 — the TAB, and only the tab, may open the
                // post-completion companion (behind its Remote Config lever).
                // The onboarding `/chat` route keeps the default.
                builder: (_, __) => const ChatProfilingScreen(assistantTab: true),
              ),
            ],
          ),
          // ---- Profile ----
          StatefulShellBranch(
            navigatorKey: _profileNavKey,
            routes: <RouteBase>[
              GoRoute(
                path: Routes.profile,
                builder: (_, __) => const ProfileTabScreen(),
                routes: <RouteBase>[
                  GoRoute(
                    path: 'settings',
                    parentNavigatorKey: _rootNavKey, // no bar
                    builder: (_, __) => const SettingsScreen(),
                    routes: <RouteBase>[
                      GoRoute(
                        path: 'devices',
                        parentNavigatorKey: _rootNavKey, // no bar
                        builder: (_, __) => const DevicesScreen(),
                      ),
                    ],
                  ),
                  // Applied jobs — pushed full-screen from Profile (back → Profile),
                  // consistent with how Settings hangs off the Profile branch.
                  GoRoute(
                    path: 'applied',
                    parentNavigatorKey: _rootNavKey, // no bar
                    builder: (_, __) => const AppliedJobsScreen(),
                    routes: <RouteBase>[
                      GoRoute(
                        path: 'interview/:applicationId',
                        parentNavigatorKey: _rootNavKey, // no bar
                        builder: (_, GoRouterState s) => OnlineInterviewScreen(
                          applicationId: s.pathParameters['applicationId']!,
                        ),
                      ),
                    ],
                  ),
                  // Layer A profile edit (issue #1545) — pushed full-screen from
                  // the Profile tab's shortcuts card; back → Profile.
                  GoRoute(
                    path: 'edit',
                    parentNavigatorKey: _rootNavKey, // no bar
                    builder: (_, __) => const ProfileEditScreen(),
                  ),
                  // E4 (#1828) — match-skill toggles; back → Profile.
                  GoRoute(
                    path: 'match-skills',
                    parentNavigatorKey: _rootNavKey, // no bar
                    builder: (_, __) => const MatchSkillsScreen(),
                  ),
                  // Interview kit — NESTED under the Profile branch (WA-3): it
                  // is entered from the Profile tab, so the kit list keeps the
                  // bar with Profile active and popping the detail lands back
                  // here, never on the Resume branch. (Declared on this branch
                  // rather than hacking a tab-index setter — deep links to
                  // /profile/kit/detail/:tradeKey build the correct stack.)
                  GoRoute(
                    path: 'kit',
                    builder: (_, __) => const KitScreen(),
                    routes: <RouteBase>[
                      GoRoute(
                        path: 'detail/:tradeKey',
                        parentNavigatorKey: _rootNavKey, // no bar
                        builder: (_, GoRouterState s) => KitDetailScreen(
                          tradeKey: s.pathParameters['tradeKey']!,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
              // #1687 — "Mere resume": every résumé the worker has made.
              //
              // INSIDE THE PROFILE BRANCH, so the bottom tab bar stays: this is a
              // place the worker moves around in (open one, come back, open
              // another), not a one-way full-screen task like Settings or the
              // résumé editor, which both set `parentNavigatorKey: _rootNavKey`
              // to drop the bar deliberately.
              //
              // A SIBLING of the `/profile` route above (this branch's own
              // `routes:` list), AFTER it, and with its ABSOLUTE constant:
              //  * AFTER, because the FIRST route in a branch is that branch's
              //    initial location — declared first, the Profile tab opened on
              //    the résumé list instead of the profile (caught by the mock-mode
              //    journey test).
              //  * ABSOLUTE rather than a relative `'resumes'` nested under
              //    `/profile`, because both render identically on this navigator
              //    while the absolute form leaves the route table describable by
              //    `Routes.resumeHistory` alone — which is what the server's
              //    screen-template contract consumes. A new relative literal would
              //    have changed a pinned set in `apps/api`'s contract test, a
              //    backend-owned file, for nothing the worker can see.
              //  * NEVER inside `/profile`'s `routes:` list with this absolute
              //    constant — a sub-route is matched against what is LEFT after
              //    its parent (`resumes`), which `/profile/resumes` never matches.
              //    go_router accepts that tree without an assert, so it only
              //    fails at runtime — "no routes for location: /profile/resumes"
              //    on every "Mere resume" tap. Pinned by
              //    test/router_resume_history_test.dart.
              GoRoute(
                path: Routes.resumeHistory,
                builder: (_, __) => const ResumeHistoryScreen(),
              ),
            ],
          ),
        ],
      ),
    ],
  );
}

/// The persistent shell: tab bodies + the kit 4-tab [BbBottomNav]
/// (Jobs · Resume · Bada Bhai · Profile). Alerts is no longer a tab — its
/// unread badge lives on the header bell ([BbAlertsAction]); the shell only
/// warms that shared [NotificationsRepository] count on open.
class _ShellScaffold extends StatefulWidget {
  const _ShellScaffold({required this.shell});

  final StatefulNavigationShell shell;

  @override
  State<_ShellScaffold> createState() => _ShellScaffoldState();
}

class _ShellScaffoldState extends State<_ShellScaffold>
    with WidgetsBindingObserver {
  TabFocus get _tabFocus => locator<TabFocus>();

  /// Foreground poll for the bell badge. FCM is delivered NATIVELY (no Dart
  /// `onMessage` seam), so an alert that lands WHILE the worker is looking at the
  /// app cannot push the count up on its own. A light 60s poll — only while the
  /// shell is mounted + foregrounded — keeps the badge honest for that case; the
  /// resume + cold-start + Alerts-open refreshes cover the rest.
  static const Duration _pollInterval = Duration(seconds: 60);
  Timer? _pollTimer;

  /// #2753 item 5 — one cubit for both the monthly card and the "not recently
  /// active" banner, so an answer updates both without a second read. Null on
  /// a partial test graph (no repository registered): then neither renders.
  StillLookingCubit? _stillLooking;

  @override
  void initState() {
    super.initState();
    _stillLooking = _createStillLooking();
    // Warm the alerts unread count on app open so the header bell badge
    // ([BbAlertsAction]) is populated before the worker opens Alerts.
    // Best-effort + fire-and-forget — refresh() never throws.
    WidgetsBinding.instance.addObserver(this);
    _refreshBadge();
    _startPoll();
    // HERE, not on any onboarding or auth route: the shell only mounts for a
    // signed-in worker past onboarding, so the prompt can never interrupt
    // consent -> chat profiling or the PIN screens.
    WidgetsBinding.instance.addPostFrameCallback(
      (_) => unawaited(_runEntryPrompts()),
    );
  }

  /// The shell's entry prompts, in order, at most ONE MODAL per entry: a prompt
  /// that opened suppresses the next modal, so two never stack on top of each
  /// other. The monthly check still READS here even when a modal won, because
  /// its "not recently active" banner is not modal and must stay honest.
  Future<void> _runEntryPrompts() async {
    // #3196 — a worker who came in through a `/j/<id>` job link came for that
    // job, so its detail opens first and no other modal joins it this entry.
    final bool jobLink = await _maybeOpenJobLink();
    // #3127 — a worker who came in through the Campus nudge came for its
    // consent screen, so it goes next and no other modal joins it this entry.
    final bool studentMove = jobLink ? false : await _maybeOpenStudentMove();
    final bool sharing =
        jobLink || studentMove ? false : await _maybePromptEmployerSharing();
    final bool availability =
        jobLink || studentMove || sharing ? false : await _maybePromptAvailability();
    await _maybeStillLooking(
      showCard: !jobLink && !studentMove && !sharing && !availability,
    );
    // #3126 — the linked-account notice is a non-modal SnackBar, so it never
    // competes with the modals above; it may announce while one is open.
    unawaited(_maybeStudentMoveLinkedNotice());
  }

  /// #3196 — opens the job a `/j/<id>` link named, once the worker is signed in
  /// past onboarding (he was signed out, locked or still onboarding when the
  /// link arrived). The id is forgotten as it opens, so a later entry does not
  /// reopen the job. Like the prompts below, only while the shell itself is on
  /// top; otherwise it stays remembered for the next entry. True when it opened.
  Future<bool> _maybeOpenJobLink() async {
    final PendingJobLinkStore? store = _maybePendingJobLinkStore();
    if (store == null) return false;
    final String? jobId = await store.peek();
    if (jobId == null || !mounted) return false;
    if (!isWellFormedJobId(jobId)) {
      unawaited(store.clear());
      return false;
    }
    if (ModalRoute.isCurrentOf(context) == false) return false;
    // Consume before navigating: the shell may rebuild, and this link is a
    // one-shot, not a screen that stays open until answered.
    await store.clear();
    if (!mounted) return false;
    unawaited(GoRouter.of(context).push<void>(jobDetailLocation(jobId)));
    return true;
  }

  /// #3127 — opens the move consent screen for a worker who opened the Campus
  /// nudge's link and has not answered it yet (he was signed out, locked or
  /// still onboarding, or the app was killed before he answered). Like the
  /// prompts below, only while the shell itself is on top; otherwise the kind
  /// stays remembered for the next entry. The kind is forgotten when the screen
  /// is popped (Agree, Not now, OK, Close or back); a re-lock or an app kill
  /// never pops it, so he is asked again. True when it opened.
  Future<bool> _maybeOpenStudentMove() async {
    final PendingStudentMoveStore? store = _maybePendingStudentMoveStore();
    if (store == null) return false;
    final StudentMoveKind? kind = await store.peek();
    if (kind == null || !mounted) return false;
    if (ModalRoute.isCurrentOf(context) == false) return false;
    unawaited(
      GoRouter.of(context)
          .push<bool>(studentMoveConsentLocation(kind))
          .then((_) => _forgetPendingStudentMove()),
    );
    return true;
  }

  /// #3126 — "Your Campus profile is now linked", once per launch per link.
  /// #3127 — no "RVM": an outside Campus candidate is linked the same way and
  /// is not an RVM student.
  ///
  /// The state route answers 404 while the student-move feature is off; that is
  /// silence, not an error. Any other failure is also ignored — a notice is not
  /// worth interrupting the worker for.
  Future<void> _maybeStudentMoveLinkedNotice() async {
    if (!locator.isRegistered<StudentMoveRepository>() ||
        !locator.isRegistered<StudentMoveNoticeGate>()) {
      return;
    }
    try {
      final state = await locator<StudentMoveRepository>().state();
      final DateTime? linkedAt = state.linkedAt;
      if (linkedAt == null) return;
      if (!locator<StudentMoveNoticeGate>().claim(linkedAt.toIso8601String())) {
        return;
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Your Campus profile is now linked'),
          duration: Duration(seconds: 4),
        ),
      );
    } on ServerFailure {
      // 404 = the feature is off; anything else is not worth a notice.
    } on Failure {
      // Silent: a notice must never make the app feel broken.
    }
  }

  /// The still-looking cubit over the app's own repositories, or null when a
  /// partial test graph has not registered them.
  StillLookingCubit? _createStillLooking() {
    if (!locator.isRegistered<StillLookingRepository>()) return null;
    return StillLookingCubit(
      repository: locator<StillLookingRepository>(),
      profileRepository: locator.isRegistered<ProfileEditRepository>()
          ? locator<ProfileEditRepository>()
          : null,
    );
  }

  /// #2753 item 5 — the monthly "still looking?" card, shown ONCE per entry
  /// while the server says a check is due. The read ALSO powers the banner, so
  /// it runs even when another prompt is on screen; only the card is suppressed
  /// then. A `404` (switch off) and a `503` both render nothing.
  Future<void> _maybeStillLooking({required bool showCard}) async {
    final StillLookingCubit? cubit = _stillLooking;
    if (cubit == null) return;
    await cubit.load();
    if (!mounted) return;
    if (!showCard || !cubit.state.due) return;
    if (ModalRoute.isCurrentOf(context) == false) return;
    // ONCE per launch per worker: the shell can remount inside one launch (a
    // root route), and an ignored card must not pop again on the way back.
    if (!locator.isRegistered<StillLookingPromptGate>()) return;
    final String? workerId = locator.isRegistered<SessionRepository>()
        ? locator<SessionRepository>().workerId
        : null;
    if (!locator<StillLookingPromptGate>().claim(workerId: workerId)) return;
    final bool answered = await showStillLookingSheet(context, cubit: cubit);
    if (!mounted || !answered) return;
    // The answer may have saved the availability re-ask and can move him in or
    // out of search; the Profile tab prints both.
    if (_tabFocus.value == TabIndex.profile) _tabFocus.refocus();
  }

  /// The one-time employer-sharing prompt for an existing worker (2026-11-04).
  /// The gate answers yes at most once per launch and fails quiet; the prompt
  /// opens only while the shell itself is on top, never over a screen the
  /// worker opened while the check was in flight. True when it opened.
  Future<bool> _maybePromptEmployerSharing() async {
    if (!locator.isRegistered<EmployerSharingPromptGate>()) return false;
    final bool due = await locator<EmployerSharingPromptGate>().claim();
    if (!due || !mounted) return false;
    if (ModalRoute.isCurrentOf(context) == false) return false;
    unawaited(GoRouter.of(context).push<bool>(Routes.employerSharing));
    return true;
  }

  /// #2748 item 1d — the ask for an EMPTY availability, behind a Remote Config
  /// switch (off by default). Same rules as the prompt above: the gate answers
  /// at most once per launch and fails quiet, and the sheet opens only while
  /// the shell itself is on top.
  ///
  /// A "not now" is remembered for this worker on this device, so it is asked
  /// once. A sheet that closed because the shell itself left the navigator (a
  /// logout, a deep link) was never answered, so that is not remembered.
  ///
  /// A save refreshes the Profile tab, which prints the availability, when it
  /// is the tab on screen; off screen it refetches on its way back into view.
  /// Returns true when the sheet OPENED (saved or dismissed), so the caller can
  /// keep a second modal prompt from stacking on it.
  Future<bool> _maybePromptAvailability() async {
    if (!locator.isRegistered<AvailabilityPromptGate>()) return false;
    final AvailabilityPromptGate gate = locator<AvailabilityPromptGate>();
    final AvailabilityPrompt? prompt = await gate.claim();
    if (prompt == null || !mounted) return false;
    if (ModalRoute.isCurrentOf(context) == false) return false;
    final bool saved =
        await showAvailabilityPromptSheet(context, prompt: prompt);
    if (!mounted) return true;
    if (saved) {
      if (_tabFocus.value == TabIndex.profile) _tabFocus.refocus();
      return true;
    }
    if (ModalRoute.of(context)?.isActive != true) return true;
    await gate.recordDismissal();
    return true;
  }

  @override
  void dispose() {
    _stopPoll();
    unawaited(_stillLooking?.close() ?? Future<void>.value());
    _stillLooking = null;
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _refreshBadge() {
    if (locator.isRegistered<NotificationsRepository>()) {
      locator<NotificationsRepository>().refresh();
    }
  }

  void _startPoll() {
    _pollTimer ??= Timer.periodic(_pollInterval, (_) => _refreshBadge());
  }

  void _stopPoll() {
    _pollTimer?.cancel();
    _pollTimer = null;
  }

  /// Keep the bell badge honest across the lifecycle. The initState warm only
  /// fires on the FIRST shell mount (cold start); without this, an alert that
  /// arrived while the app was backgrounded — including a pushed one the worker
  /// just tapped away from — would leave the badge STALE (too low) until the next
  /// cold open. On resume we re-warm immediately AND restart the foreground poll;
  /// on pause we stop the poll (no point polling a backgrounded app).
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.resumed:
        _refreshBadge();
        _startPoll();
        // The inactivity mark and a newly-due check are server facts; a worker
        // returning to the app after days deserves a fresh read. Silent: the
        // banner appears/clears, no prompt re-opens mid-session.
        unawaited(_stillLooking?.load() ?? Future<void>.value());
      case AppLifecycleState.paused:
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
      case AppLifecycleState.detached:
        _stopPoll();
    }
  }

  /// Publishes the visible tab so each root can refetch when it comes back into
  /// view (the IndexedStack keeps branches mounted, so nothing re-runs on its
  /// own).
  ///
  /// Set SYNCHRONOUSLY here, before `goBranch` builds the target branch: on a
  /// tab's FIRST visit its `create:` already loads, and if the focus signal
  /// landed after that build the root would immediately load a second time.
  /// Setting it first means the root mounts already-focused, and
  /// [TabFocusRefetch] fires on change only.
  void _onTabTapped(int index) {
    final bool reTapped = index == widget.shell.currentIndex;
    _tabFocus.value = index;
    // Re-tapping the active tab resets it to its branch root.
    widget.shell.goBranch(index, initialLocation: reTapped);
  }

  /// Safety net for branch changes that did NOT come from a tap — e.g. the
  /// post-unlock restore or any `context.go` into another branch's location.
  /// Post-framed because listeners must not fire during build; a no-op when the
  /// tap handler already set it.
  void _syncActiveTabAfterBuild() {
    final int index = widget.shell.currentIndex;
    if (_tabFocus.value == index) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _tabFocus.value = index;
    });
  }

  @override
  Widget build(BuildContext context) {
    _syncActiveTabAfterBuild();
    final StillLookingCubit? stillLooking = _stillLooking;
    final Widget shell = Scaffold(
      // The v3 canvas, stated here rather than inherited: every tab body paints
      // its own surface, and the one place the shell's own ground shows is the
      // frame between a branch swap.
      backgroundColor: OnboardingColors.canvasBg,
      body: widget.shell,
      // The kit nav carries no badge (Alerts moved to the header bell), so the
      // bar renders directly — no ValueListenableBuilder around it.
      //
      // #2748 item 5 — a mark, never a filter. The banner rides ABOVE the docked
      // nav (a stable slot), never above the tab body: reparenting the
      // StatefulNavigationShell under a Column/Expanded makes go_router's
      // GlobalKey move between parents, which Flutter refuses.
      bottomNavigationBar: stillLooking == null
          ? BbBottomNav(
              currentIndex: widget.shell.currentIndex,
              onTap: _onTabTapped,
            )
          : Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                const StillLookingInactiveBanner(),
                BbBottomNav(
                  currentIndex: widget.shell.currentIndex,
                  onTap: _onTabTapped,
                ),
              ],
            ),
    );
    if (stillLooking == null) return shell;
    return BlocProvider<StillLookingCubit>.value(
      value: stillLooking,
      child: shell,
    );
  }
}
