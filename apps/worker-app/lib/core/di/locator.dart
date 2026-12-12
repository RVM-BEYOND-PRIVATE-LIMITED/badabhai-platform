import 'dart:async';

import 'package:flutter/widgets.dart' show PaintingBinding;
import 'package:get_it/get_it.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api/api_client.dart';
import '../auth/auth_api.dart';
import '../auth/auth_factory.dart';
import '../auth/biometric_service.dart';
import '../auth/device_id.dart';
import '../auth/locale_store.dart';
import '../otp/sms_otp_autofill.dart';
import '../referral/pending_referral_store.dart';
import '../auth/account_deleted_signal.dart';
import '../auth/reauth_signal.dart';
import '../auth/worker_suspended_signal.dart';
import '../nav/job_feed_invalidation.dart';
import '../nav/tab_focus.dart';
import '../auth/secure_token_store.dart';
import '../config/app_config.dart';
import '../theme/theme_cubit.dart';
import '../consent/voice_consent.dart';
import '../session/chat_turn_resume_store.dart';
import '../session/resume_download_offer_store.dart';
import '../session/resume_redo_store.dart';
import '../session/resume_import_signal.dart';
import '../session/known_worker_facts_store.dart';
import '../session/session_repository.dart';
import '../push/push_token_service.dart';

import '../../features/applications/data/applications_repository_impl.dart';
import '../../features/applications/domain/applications_repository.dart';
import '../../features/applications/presentation/cubit/applications_cubit.dart';
import '../../features/availability_prompt/data/availability_prompt_store.dart';
import '../../features/availability_prompt/domain/availability_prompt_gate.dart';
import '../../features/availability_prompt/domain/availability_prompt_store.dart';
import '../../features/auth/domain/auth_session_manager.dart';
import '../../features/auth/presentation/cubit/devices_cubit.dart';
import '../../features/auth/presentation/cubit/enter_pin_cubit.dart';
import '../../features/auth/presentation/cubit/otp_verify_cubit.dart';
import '../../features/auth/presentation/cubit/phone_login_cubit.dart';
import '../../features/auth/presentation/cubit/set_pin_cubit.dart';
import '../../features/chat/data/chat_repository_impl.dart';
import '../../features/chat/domain/chat_repository.dart';
import '../../features/chat/presentation/bloc/chat_bloc.dart';
import '../../features/consent/data/consent_repository_impl.dart';
import '../../features/consent/data/employer_sharing_prompt_store.dart';
import '../../features/consent/domain/consent_repository.dart';
import '../../features/consent/domain/employer_sharing_prompt_gate.dart';
import '../../features/consent/domain/employer_sharing_prompt_store.dart';
import '../../features/consent/presentation/cubit/consent_cubit.dart';
import '../../features/consent/presentation/cubit/consent_withdraw_cubit.dart';
import '../../features/consent/presentation/cubit/employer_contact_cubit.dart';
import '../../features/consent/presentation/cubit/employer_sharing_prompt_cubit.dart';
import '../../features/match_skills/data/match_skills_repository_impl.dart';
import '../../features/match_skills/domain/match_skills_repository.dart';
import '../../features/match_skills/presentation/cubit/match_skills_cubit.dart';
import '../../features/invite/data/invite_repository_impl.dart';
import '../../features/invite/domain/invite_repository.dart';
import '../../features/invite/presentation/cubit/invite_cubit.dart';
import '../../features/job_search/data/job_search_repository_impl.dart';
import '../../features/job_search/domain/job_search_repository.dart';
import '../../features/job_search/presentation/cubit/job_search_cubit.dart';
import '../../features/settings/data/display_prefs_repository_impl.dart';
import '../../features/settings/data/notification_prefs_repository_impl.dart';
import '../../features/settings/data/search_visibility_repository_impl.dart';
import '../../features/settings/domain/display_prefs_repository.dart';
import '../../features/settings/domain/notification_prefs_repository.dart';
import '../../features/settings/domain/search_visibility_repository.dart';
import '../../features/settings/presentation/cubit/account_delete_cubit.dart';
import '../../features/settings/presentation/cubit/search_visibility_cubit.dart';
import '../../features/still_looking/data/still_looking_repository_impl.dart';
import '../../features/student_move/data/pending_student_move_store.dart';
import '../../features/swipe/data/pending_job_link_store.dart';
import '../../features/student_move/data/student_move_repository_impl.dart';
import '../../features/student_move/domain/student_move_notice_gate.dart';
import '../../features/student_move/domain/student_move_repository.dart';
import '../../features/still_looking/domain/still_looking_prompt_gate.dart';
import '../../features/still_looking/domain/still_looking_repository.dart';
import '../../features/voice/data/record_package_voice_recorder.dart';
import '../../features/voice/data/session_voice_recorder.dart';
import '../../features/voice/data/speech_dictation_impl.dart';
import '../../features/voice/data/speech_reader_impl.dart';
import '../../features/voice/data/voice_note_repository_impl.dart';
import '../../features/voice/data/voice_pipeline_impl.dart';
import '../../features/resume_import/data/file_picker_resume_document_picker.dart';
import '../../features/resume_import/data/resume_importer_impl.dart';
import '../../features/resume_import/domain/resume_document_picker.dart';
import '../../features/resume_import/domain/resume_importer.dart';
import '../../features/voice/domain/speech_dictation.dart';
import '../../features/voice/domain/speech_reader.dart';
import '../../features/voice/domain/voice_note_repository.dart';
import '../../features/voice/domain/voice_pipeline.dart';
import '../../features/voice/domain/voice_recorder.dart';
import '../../features/voice/presentation/cubit/voice_note_cubit.dart';
import '../../features/voice_form/data/http_voice_form_gateway.dart';
import '../../features/voice_form/data/silent_question_audio_player.dart';
import '../../features/voice_form/data/tts_asset_resolver.dart';
import '../../features/voice_form/data/voice_clip_queue.dart';
import '../../features/voice_form/data/voice_preflight_probe.dart';
import '../../features/voice_form/domain/question_audio_player.dart';
import '../../features/voice_form/domain/silence_endpointer.dart';
import '../../features/voice_form/domain/voice_form_gateway.dart';
import '../../features/voice_form/presentation/cubit/voice_form_cubit.dart';
import '../../features/feedback/data/feedback_attachment_uploader_impl.dart';
import '../../features/feedback/data/feedback_repository_impl.dart';
import '../../features/feedback/data/image_picker_feedback_image_picker.dart';
import '../../features/feedback/domain/feedback_attachment_uploader.dart';
import '../../features/feedback/domain/feedback_image_picker.dart';
import '../../features/feedback/domain/feedback_repository.dart';
import '../../features/finishing/data/finishing_repository_impl.dart';
import '../../features/finishing/domain/finishing_repository.dart';
import '../../features/finishing/presentation/cubit/finishing_cubit.dart';
import '../../features/trade_form/data/trade_form_marker_store.dart';
import '../../features/trade_form/data/trade_form_repository_impl.dart';
import '../../features/trade_form/domain/trade_form_repository.dart';
import '../../features/trade_form/presentation/cubit/trade_form_cubit.dart';
import '../../features/name/data/device_location_lookup.dart';
import '../../features/name/data/name_repository_impl.dart';
import '../../features/name/domain/location_lookup.dart';
import '../../features/name/domain/name_repository.dart';
import '../../features/name/presentation/cubit/name_cubit.dart';
import '../../features/profile/data/profile_repository_impl.dart';
import '../../features/profile/domain/profile_repository.dart';
import '../../features/profile/presentation/cubit/profile_cubit.dart';
import '../../features/profile_tab/data/profile_summary_repository_impl.dart';
import '../../features/profile_tab/domain/profile_summary_repository.dart';
import '../../features/profile_tab/presentation/cubit/profile_tab_cubit.dart';
import '../../features/profile_edit/data/profile_edit_repository_impl.dart';
import '../../features/profile_edit/domain/profile_edit_repository.dart';
import '../../features/profile_edit/presentation/cubit/profile_edit_cubit.dart';
import '../../features/extracted_review/data/extracted_review_repository_impl.dart';
import '../../features/extracted_review/domain/extracted_review_repository.dart';
import '../../features/extracted_review/presentation/cubit/extracted_review_cubit.dart';
import '../../features/inbox/data/inbox_repository_impl.dart';
import '../../features/inbox/domain/inbox_repository.dart';
import '../../features/inbox/presentation/cubit/inbox_cubit.dart';
import '../../features/inbox/presentation/cubit/inbox_thread_cubit.dart';
import '../../features/kit/data/interview_kit_repository_impl.dart';
import '../../features/kit/domain/interview_kit_repository.dart';
import '../../features/kit/presentation/cubit/kit_detail_cubit.dart';
import '../../features/kit/presentation/cubit/kit_list_cubit.dart';
import '../../features/notifications/data/notification_read_store.dart';
import '../../features/notifications/data/notifications_repository_impl.dart';
import '../../features/notifications/domain/notifications_repository.dart';
import '../../features/notifications/presentation/cubit/notifications_cubit.dart';
import '../../features/resume/data/photo_repository_impl.dart';
import '../../features/resume/data/resume_edit_repository_impl.dart';
import '../../features/resume/domain/photo_repository.dart';
import '../../features/resume/data/resume_repository_impl.dart';
import '../../features/resume/domain/resume_edit_repository.dart';
import '../../features/resume/domain/resume_repository.dart';
import '../../features/resume/presentation/cubit/resume_cubit.dart';
import '../../features/resume/presentation/cubit/resume_edit_cubit.dart';
import '../../features/swipe/data/job_feed_view_store.dart';
import '../../features/swipe/data/jobs_repository_impl.dart';
import '../../features/swipe/data/swipe_repository_impl.dart';
import '../../features/swipe/domain/jobs_repository.dart';
import '../../features/swipe/domain/swipe_repository.dart';
import '../../features/swipe/presentation/bloc/swipe_bloc.dart';

/// The composition root. `get_it` wires the dependency graph in exactly one
/// place; screens resolve their bloc/cubit through [locator], and BLoCs receive
/// their repository, which in turn receives the single [ApiClient] +
/// [SessionRepository].
final GetIt locator = GetIt.instance;

/// Registers the whole graph. Idempotent — calling it again (e.g. across tests)
/// is a no-op, so a test that needs the locator can call it freely.
///
/// [apiClient] is a **test-only** seam: pass a [MockApiClient] to force mock
/// mode for an end-to-end widget test without relying on the compile-time
/// `kUseMocks` dart-define (which is `false` under a plain `flutter test`). In
/// production [main] calls `setupLocator()` with no argument, so the live wiring
/// Renews auth after a 401 on the legacy worker-scoped path (#351).
///
/// Those calls (feed, chat, resume, profile, voice, notifications, applications)
/// carry `SessionRepository.sessionToken` and bypass AuthedClient's refresh
/// interceptor entirely, so a revoked or expired session used to dead-end the
/// worker: the 401 became UnauthorizedFailure, nothing refreshed, nothing fired
/// ReauthSignal, and AuthSessionManager stayed `authenticated` — which made the
/// router bounce every attempt to reach /login.
///
///  - refresh OK        → true; the caller retries once with the fresh bearer.
///  - unrecoverable     → AuthSessionManager wipes + flips to loggedOut (via
///                        _wipeAndLogOut / ReauthSignal), which FREES the router;
///                        false here so the original 401 still surfaces.
///  - transport failure → false; the session is untouched (a flaky link must not
///                        log the worker out).
///
/// Resolved lazily and defensively: the ApiClient singleton can be built before
/// `initAuthLocator` runs (and legacy widget tests never wire auth at all).
Future<bool> _renewAuthOnUnauthorized() async {
  if (!locator.isRegistered<AuthSessionManager>()) return false;
  final AuthSessionManager auth = locator<AuthSessionManager>();
  // With persistent-auth OFF there is no persisted refresh token to renew from,
  // and the router gate is inert (no lockout to fix) — leave that build exactly
  // as it is rather than wiping a session on a transient 401.
  if (!auth.persistentAuthEnabled) return false;
  // Renew ONLY for a worker who is currently unlocked. relock() deliberately
  // drops the bridged bearer (#368), so a request queued before the app paused
  // now 401s behind the PIN screen — and refresh() ends in
  // _setStatus(authenticated). Without this guard that lingering request would
  // silently re-authenticate and OPEN THE PIN GATE on its own. `locked` must
  // only ever be cleared by the PIN.
  if (auth.status != AuthStatus.authenticated) return false;
  try {
    await auth.refresh();
    return true;
  } catch (_) {
    return false;
  }
}

/// goes through [createApiClient] exactly as before.
void setupLocator({ApiClient? apiClient, SecureKeyValueStore? secureStore}) {
  // The override only applies to a FRESH graph. Guard against a silent no-op:
  // if the graph is already wired, the early-return below would drop the
  // override and leave the real network client in place (a footgun under
  // `flutter test`). Reset the locator before passing one.
  assert(
    (apiClient == null && secureStore == null) ||
        !locator.isRegistered<SessionRepository>(),
    'setupLocator(apiClient:/secureStore:) was ignored — the locator is already '
    'wired; call `await locator.reset()` before supplying a test override.',
  );
  if (locator.isRegistered<SessionRepository>()) return;

  // W-03: a release build must never ship the mock/test affordances. Checked
  // here (not only inside the resolver) because MOCK mode skips the resolver.
  assertReleaseConfigurationSafe();

  // --- Cross-cutting singletons ---------------------------------------------
  // Session first: the ApiClient's rolling-refresh callback closes over it.
  locator.registerLazySingleton<SessionRepository>(() => SessionRepository());

  // --- Persistent auth (PASS 1) ---------------------------------------------
  // The plugin-FREE singletons register here (synchronous, no platform call):
  // SecureTokenStore (the secure-storage plugin itself is lazy and only touched
  // on first read/write), DeviceIdProvider, and the ReauthSignal. The two
  // SharedPreferences-backed pieces (LocaleStore + AuthApi) register in the
  // ASYNC [initAuthLocator] below — kept out of the synchronous, plugin-free
  // [setupLocator] so existing widget tests (which never await it) don't trip
  // the SharedPreferences platform channel.
  // The real plugin throws under `flutter test`; an injected in-memory
  // [secureStore] lets the mock-mode e2e exercise persistence without it.
  locator.registerLazySingleton<SecureTokenStore>(
    () => SecureTokenStore(secureStore ?? FlutterSecureKeyValueStore()),
  );
  // #2451 — the OS biometric seam. Registration is plugin-free; the first
  // availability/authenticate call touches the platform channel. Tests that
  // need a deterministic answer register a fake over this one.
  locator.registerLazySingleton<BiometricService>(
    () => LocalAuthBiometricService(),
  );
  locator.registerLazySingleton<DeviceIdProvider>(
    () => DeviceIdProvider(locator<SecureTokenStore>()),
  );
  locator.registerLazySingleton<ReauthSignal>(() => ReauthSignal());
  // The account-DELETED signal (distinct from the recoverable ReauthSignal
  // above): fired when a call for a valid worker token comes back on the
  // reserved 410 { code: WORKER_ACCOUNT_DELETED } contract. The app root
  // subscribes and hard-logs-out on OK. App-scoped, one instance.
  locator.registerLazySingleton<AccountDeletedSignal>(
      () => AccountDeletedSignal());
  // Suspended-account signal: fired by BOTH HTTP seams on a 403
  // WORKER_ACCOUNT_SUSPENDED refusal. The app root subscribes and moves the
  // worker to the one suspended screen, carrying any restricted token for the
  // DPDP exits. App-scoped, one instance.
  locator.registerLazySingleton<WorkerSuspendedSignal>(
      () => WorkerSuspendedSignal());
  // "A résumé upload just completed" — read ONCE by the chat so it can answer
  // the résumé prompt the worker left open. App-scoped: the upload screen and
  // the chat are different routes with no shared ancestor.
  locator.registerLazySingleton<ResumeImportSignal>(() => ResumeImportSignal());

  // Which shell tab is visible. The IndexedStack keeps every visited branch
  // mounted, so a tab root's create:/initState runs once and never again — this
  // is the signal that lets each tab refetch when it comes back into view.
  locator.registerLazySingleton<TabFocus>(() => TabFocus());
  // Fired by the match-input writers (occupations, match-skill toggles) so the
  // Jobs feed refetches after a trade/skill edit.
  locator.registerLazySingleton<JobFeedInvalidation>(
    () => JobFeedInvalidation(),
  );

  // ONE ApiClient app-wide: MOCK vs REAL via the createApiClient factory
  // (kUseMocks), with the x-session-token rolling refresh wired to the session.
  // A test-supplied [apiClient] override wins (mock-mode e2e).
  locator.registerLazySingleton<ApiClient>(
    () =>
        apiClient ??
        createApiClient(
          onSessionTokenRefreshed: locator<SessionRepository>().setSessionToken,
          // #351: a 401 here gets ONE renew + retry; an unrecoverable refresh
          // flips the manager to loggedOut, which is what frees the router.
          onUnauthorized: _renewAuthOnUnauthorized,
          // A 410 { code: WORKER_ACCOUNT_DELETED } on any worker-scoped call →
          // the account-deleted hard-logout dialog (app root subscribes).
          onAccountDeleted: () => locator<AccountDeletedSignal>().fire(),
          onWorkerSuspended: (suspension) =>
              locator<WorkerSuspendedSignal>().fire(suspension),
          currentAuthToken: () => locator<SessionRepository>().sessionToken,
        ),
  );

  // --- Repositories (stateless singletons) ----------------------------------
  locator.registerLazySingleton<ConsentRepository>(
    () => ConsentRepositoryImpl(
      locator<ApiClient>(),
      locator<SessionRepository>(),
      // Referral attribution (fire-and-forget after consent). Guarded like the
      // notifications read store: the PendingReferralStore registers in the
      // async initAuthLocator, so under the plugin-free widget-test graph it is
      // absent and attribution is simply inert.
      locator.isRegistered<PendingReferralStore>()
          ? locator<PendingReferralStore>()
          : null,
    ),
  );
  // The one-time employer-sharing prompt's show decision (2026-11-04).
  // App-scoped: its once-per-launch memory must outlive the shell. Lazy, so the
  // persisted dismissal store (initAuthLocator) is resolved on first use; a
  // graph without it remembers dismissals in memory, and a graph without the
  // auth manager never prompts.
  locator.registerLazySingleton<EmployerSharingPromptGate>(
    () => EmployerSharingPromptGate(
      repository: locator<ConsentRepository>(),
      store: locator.isRegistered<EmployerSharingPromptStore>()
          ? locator<EmployerSharingPromptStore>()
          : InMemoryEmployerSharingPromptStore(),
      isSignedIn: _workerSignedIn,
      workerId: () => locator<SessionRepository>().workerId,
    ),
  );
  locator.registerLazySingleton<NameRepository>(
    () => NameRepositoryImpl(locator<ApiClient>(), locator<SessionRepository>()),
  );
  // On-device GPS/network -> city/state (no backend round-trip). Registered
  // unconditionally like the other real repos in this block — nothing here
  // needs the plugin graph until a widget actually calls resolveCurrent().
  locator.registerLazySingleton<LocationLookup>(() => DeviceLocationLookup());
  locator.registerLazySingleton<FeedbackRepository>(
    () => FeedbackRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  // Feedback image attachments: the mint rides the ApiClient (so MockApiClient
  // covers it in mock mode); ONLY the raw byte-PUT to the signed url needs its
  // own MOCK/REAL split — the same shape as the profile-photo uploader.
  locator.registerLazySingleton<FeedbackAttachmentUploader>(
    () => kUseMocks
        ? const MockFeedbackAttachmentUploader()
        : RealFeedbackAttachmentUploader(
            api: locator<ApiClient>(),
            session: locator<SessionRepository>(),
          ),
  );
  // The picker is a DEVICE capability (like the voice recorder / dictation), so
  // the real one is wired in BOTH modes — constructing it touches no platform
  // channel until first use. Widget tests override this with a fake.
  locator.registerLazySingleton<FeedbackImagePicker>(
    () => ImagePickerFeedbackImagePicker(),
  );
  locator.registerLazySingleton<ChatRepository>(
    () => ChatRepositoryImpl(locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<ProfileRepository>(
    () => ProfileRepositoryImpl(locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<ResumeRepository>(
    () => ResumeRepositoryImpl(locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<FinishingRepository>(
    () => FinishingRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<TradeFormRepository>(
    () => TradeFormRepositoryImpl(
      locator<ApiClient>(),
      locator<SessionRepository>(),
      knownFacts: _knownWorkerFactsOrNull(),
    ),
  );
  locator.registerLazySingleton<SwipeRepository>(
    () => SwipeRepositoryImpl(locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<JobsRepository>(
    () => JobsRepositoryImpl(locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<StudentMoveRepository>(
    () => StudentMoveRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<JobSearchRepository>(
    () => JobSearchRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<ResumeEditRepository>(
    () => ResumeEditRepositoryImpl(locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<NotificationPrefsRepository>(
    () => NotificationPrefsRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<DisplayPrefsRepository>(
    () => DisplayPrefsRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<SearchVisibilityRepository>(
    () => SearchVisibilityRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  // #2753 item 5 — the monthly "still looking?" check (read + answer). Server
  // truth only; the Profile tab reads `last_active_on` through the same
  // repository.
  locator.registerLazySingleton<StillLookingRepository>(
    () => StillLookingRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  // Once per launch per worker: the shell can remount inside one launch, and an
  // ignored monthly card must not pop again on every return to the tabs.
  locator.registerLazySingleton<StillLookingPromptGate>(
    () => StillLookingPromptGate(),
  );
  // #3126 — the linked-account notice is once per launch per link; the shell
  // can remount inside one launch, so it needs the same gate as above.
  locator.registerLazySingleton<StudentMoveNoticeGate>(
    () => StudentMoveNoticeGate(),
  );
  locator.registerLazySingleton<ThemeCubit>(
    () => ThemeCubit(locator<DisplayPrefsRepository>()),
  );
  // E4 (#1828) — stateless (caches nothing), so no logout teardown needed.
  locator.registerLazySingleton<MatchSkillsRepository>(
    () => MatchSkillsRepositoryImpl(
          locator<ApiClient>(),
          locator<SessionRepository>(),
          feedInvalidation: locator<JobFeedInvalidation>(),
        ),
  );
  // ADR-0032 profile photo: mint/confirm/read/delete ride the ApiClient (so the
  // MockApiClient covers them in mock mode); ONLY the raw byte-PUT to the signed
  // storage url needs its own MOCK/REAL split (the voice-uploader pattern) so
  // mock mode never touches the network.
  locator.registerLazySingleton<PhotoUploader>(
    () => kUseMocks ? const MockPhotoUploader() : RealPhotoUploader(),
  );
  locator.registerLazySingleton<PhotoRepository>(
    () => PhotoRepositoryImpl(
      locator<ApiClient>(),
      locator<SessionRepository>(),
      locator<PhotoUploader>(),
    ),
  );
  locator.registerLazySingleton<InterviewKitRepository>(
    () => InterviewKitRepositoryImpl(locator<ApiClient>()),
  );
  locator.registerLazySingleton<ProfileSummaryRepository>(
    () => ProfileSummaryRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  // Layer A profile surfaces (ADR-0042 D9, issue #1545).
  locator.registerLazySingleton<ProfileEditRepository>(
    () => ProfileEditRepositoryImpl(
          locator<ApiClient>(),
          locator<SessionRepository>(),
          feedInvalidation: locator<JobFeedInvalidation>(),
        ),
  );
  // #2748 item 1d — the home shell's ask for an EMPTY availability, through
  // the same work-preferences reads/write as the profile editor. App-scoped,
  // like the employer-sharing gate: its once-per-launch memory must outlive
  // the shell. Lazy, so the persisted "not now" store (initAuthLocator) is
  // resolved on first use; a graph without it remembers dismissals in memory,
  // and a graph without the auth manager never asks.
  locator.registerLazySingleton<AvailabilityPromptGate>(
    () => AvailabilityPromptGate(
      repository: locator<ProfileEditRepository>(),
      store: locator.isRegistered<AvailabilityPromptStore>()
          ? locator<AvailabilityPromptStore>()
          : InMemoryAvailabilityPromptStore(),
      isSignedIn: _workerSignedIn,
      workerId: () => locator<SessionRepository>().workerId,
    ),
  );
  // Extracted-profile review + correction surface (issue #1595, §8.4).
  locator.registerLazySingleton<ExtractedReviewRepository>(
    () => ExtractedReviewRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  // Single instance app-wide so the Alerts screen and the nav badge share the
  // same reactive unread count.
  locator.registerLazySingleton<NotificationsRepository>(
    () => NotificationsRepositoryImpl(
      locator<ApiClient>(),
      locator<SessionRepository>(),
      // #456 — persistence only if the async init actually registered a store.
      // Resolved HERE (inside the lazy factory), not at registration time, so
      // the lookup happens on first USE — by which point initAuthLocator has
      // run in the real app. Absent (widget tests) → session-only default.
      readStore: locator.isRegistered<NotificationReadStore>()
          ? locator<NotificationReadStore>()
          : null,
    ),
  );
  locator.registerLazySingleton<ApplicationsRepository>(
    () => ApplicationsRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  // E0 in-app relay (FE #1628). Session-scoped; no cross-screen reactive state,
  // so a lazy singleton is enough.
  locator.registerLazySingleton<InboxRepository>(
    () => InboxRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerLazySingleton<InviteRepository>(
    () => InviteRepositoryImpl(
        locator<ApiClient>(), locator<SessionRepository>()),
  );

  // --- Voice-note pipeline (A2) ---------------------------------------------
  // The recorder is a DEVICE capability, not backend-dependent — the real
  // `record`-package recorder is wired in BOTH modes (it lazily constructs the
  // plugin, so registering it here never touches a platform channel). Only the
  // two network legs stay MOCK/REAL-split: storage upload (signed-url mint +
  // PUT vs canned path) and transcript resolve (GET /voice/:id vs canned text).
  locator.registerLazySingleton<VoiceRecorder>(
      () => RecordPackageVoiceRecorder());
  // On-device speech-to-text for the chat composer's hold-to-talk (voice -> the
  // input field -> sent as an ordinary chat message). NO server, no /voice
  // endpoint - the device's own recogniser. Lazy: the plugin is constructed on
  // first use, never at DI-wiring time.
  locator.registerLazySingleton<SpeechDictation>(
      () => RealSpeechDictation());
  // On-device text-to-speech: reads bada bhai's chat questions aloud when the
  // worker taps the speaker icon on a bot bubble. Device TTS engine, no server.
  // Lazy: the plugin is constructed on first use, never at DI-wiring time.
  locator.registerLazySingleton<SpeechReader>(() => RealSpeechReader());
  // The voice-FORM session recorder (#625) — registered under its OWN type, so
  // the single-shot flow's shared [VoiceRecorder] singleton is never touched.
  // Lazy: constructing the plugin touches no platform channel until first use.
  locator.registerLazySingleton<SessionVoiceRecorder>(
      () => SessionVoiceRecorder());
  // Voice-form (#626/#627): the silence endpointer is a SHARED singleton so the
  // pre-flight calibrates the SAME instance the session later thresholds on, and
  // the upload-bucket probe rides the one ApiClient + SessionRepository.
  locator.registerLazySingleton<SilenceEndpointer>(() => SilenceEndpointer());
  locator.registerLazySingleton<VoicePreflightProbe>(
    () => VoicePreflightProbe(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  // #637 offline clip queue — a DI singleton so the logout purge
  // (_clearSessionScopedCaches) can wipe it: its prefs keys + on-disk audio are
  // NOT worker-bound and outlive the session (#692 H1).
  locator.registerLazySingleton<VoiceClipQueue>(() => VoiceClipQueue());
  // Read-aloud (#631): the ship-now default is SILENT — the session degrades to
  // text-only until the TTS corpus (ai-service A3) and an on-device audio-focus
  // prototype land. TTS is an enhancement, never a gate on answering.
  locator.registerLazySingleton<QuestionAudioPlayer>(
      () => const SilentQuestionAudioPlayer());
  locator.registerLazySingleton<TtsAssetResolver>(() => TtsAssetResolver());
  // #699 — the voice-form's real backend seam is now frozen (#697/#698). Bind the
  // HTTP gateway + a fresh VoiceFormCubit per screen (the interaction the cubit
  // was written against is exactly this contract). Dormant in production until
  // the #638 kill switch flips.
  locator.registerLazySingleton<VoiceFormGateway>(
    () => HttpVoiceFormGateway(
        locator<ApiClient>(), locator<SessionRepository>()),
  );
  locator.registerFactory<VoiceFormCubit>(
    () => VoiceFormCubit(
      gateway: locator<VoiceFormGateway>(),
      recorder: locator<SessionVoiceRecorder>(),
      endpointer: locator<SilenceEndpointer>(),
      tts: locator<QuestionAudioPlayer>(),
      // #717 — the cubit owns the upload: a spoken answer becomes a registered
      // `voice_note_id` here, and the gateway stays a pure wire adapter.
      registrar: locator<VoiceNoteRegistrar>(),
      session: locator<SessionRepository>(),
    ),
  );
  locator.registerLazySingleton<VoiceStorageUploader>(
    () => kUseMocks
        ? const MockVoiceStorageUploader()
        : RealVoiceStorageUploader(api: locator<ApiClient>()),
  );
  // Clip → registered `voice_note_id` (#717). Built ON the uploader above rather than
  // beside it, so the voice form and the chat voice-note flow share one upload leg and
  // mock mode keeps working through `MockVoiceStorageUploader` for free.
  locator.registerLazySingleton<VoiceNoteRegistrar>(
    () => RealVoiceNoteRegistrar(
      uploader: locator<VoiceStorageUploader>(),
      api: locator<ApiClient>(),
    ),
  );
  // #1499 / ADR-0041 RI-6 — the résumé-upload door between /name and /chat.
  //
  // TWO SEAMS, not one: the PICKER is a platform channel (mock mode must never
  // open a document picker) and the IMPORTER is the four-step network dance.
  // Splitting them is what lets a widget test drive a rejected pick without a
  // fake network, and a cubit test drive a dormant bucket without a fake picker.
  locator.registerLazySingleton<ResumeDocumentPicker>(
    () => kUseMocks
        ? MockResumeDocumentPicker()
        : const FilePickerResumeDocumentPicker(),
  );
  locator.registerLazySingleton<ResumeImporter>(
    () => kUseMocks
        ? MockResumeImporter()
        : ResumeImporterImpl(
            api: locator<ApiClient>(),
            session: locator<SessionRepository>(),
          ),
  );
  locator.registerLazySingleton<VoiceTranscriptResolver>(
    () => kUseMocks
        ? const MockVoiceTranscriptResolver()
        : RealVoiceTranscriptResolver(locator<ApiClient>()),
  );
  locator.registerLazySingleton<VoiceNoteRepository>(
    () => VoiceNoteRepositoryImpl(
      recorder: locator<VoiceRecorder>(),
      uploader: locator<VoiceStorageUploader>(),
      resolver: locator<VoiceTranscriptResolver>(),
      api: locator<ApiClient>(),
      chat: locator<ChatRepository>(),
      session: locator<SessionRepository>(),
    ),
  );

  // --- Blocs / Cubits (fresh instance per screen mount) ---------------------
  // Auth cubits resolve [AuthSessionManager] + [LocaleStore] LAZILY (the factory
  // closure runs on demand, after [initAuthLocator] has registered both). The
  // live flows route through the manager, not a repository.
  // OTP SMS auto-read. Singleton: the consent window is opened when the OTP is
  // REQUESTED (PhoneLoginCubit) and the code is consumed later on the OTP screen,
  // so both must share one instance.
  locator.registerLazySingleton<SmsOtpAutofill>(() => SmsOtpAutofill());
  locator.registerFactory<PhoneLoginCubit>(
    () => PhoneLoginCubit(
      locator<AuthSessionManager>(),
      locale: locator<LocaleStore>().read(),
      otpAutofill: locator<SmsOtpAutofill>(),
    ),
  );
  locator.registerFactory<OtpVerifyCubit>(
    () => OtpVerifyCubit(
      locator<AuthSessionManager>(),
      locale: locator<LocaleStore>().read(),
    ),
  );
  locator.registerFactory<SetPinCubit>(
    () => SetPinCubit(
      locator<AuthSessionManager>(),
      locale: locator<LocaleStore>().read(),
    ),
  );
  locator.registerFactory<EnterPinCubit>(
    () => EnterPinCubit(
      locator<AuthSessionManager>(),
      locale: locator<LocaleStore>().read(),
      // Read the preference at screen-mount time so a settings toggle takes
      // effect on the next re-lock/cold start (a fresh cubit is created).
      biometricEnabled: locator<AuthSessionManager>().biometricEnabled,
    ),
  );
  locator.registerFactory<DevicesCubit>(
    () => DevicesCubit(
      locator<AuthSessionManager>(),
      locale: locator<LocaleStore>().read(),
    ),
  );
  locator.registerFactory<ConsentCubit>(
    () => ConsentCubit(locator<ConsentRepository>()),
  );
  locator.registerFactory<ConsentWithdrawCubit>(
    () => ConsentWithdrawCubit(locator<ConsentRepository>()),
  );
  // E0 C-2 (#1630) — the per-purpose employer-contact exit (no logout).
  locator.registerFactory<EmployerContactCubit>(
    () => EmployerContactCubit(locator<ConsentRepository>()),
  );
  // The employer-sharing notice prompt (existing workers + Settings ON).
  locator.registerFactory<EmployerSharingPromptCubit>(
    () => EmployerSharingPromptCubit(
      locator<ConsentRepository>(),
      locator<EmployerSharingPromptGate>(),
    ),
  );
  // E4 (#1828) — the match-skill toggle screen.
  locator.registerFactory<MatchSkillsCubit>(
    () => MatchSkillsCubit(locator<MatchSkillsRepository>()),
  );
  locator.registerFactory<NameCubit>(
    () => NameCubit(
      locator<NameRepository>(),
      knownFacts: _knownWorkerFactsOrNull(),
    ),
  );
  locator.registerFactory<FinishingCubit>(
    () => FinishingCubit(
      locator<FinishingRepository>(),
      knownFacts: _knownWorkerFactsOrNull(),
    ),
  );
  locator.registerFactory<TradeFormCubit>(
    () => TradeFormCubit(
      locator<TradeFormRepository>(),
      // The persisted store registers in initAuthLocator (plugin-free sync
      // graph); a widget-test graph without it gets the cubit's in-memory one.
      markerStore: locator.isRegistered<TradeFormMarkerStore>()
          ? locator<TradeFormMarkerStore>()
          : null,
      knownFacts: _knownWorkerFactsOrNull(),
    ),
  );
  locator.registerFactory<ChatBloc>(
    () => ChatBloc(
      locator<ChatRepository>(),
      knownFacts: _knownWorkerFactsOrNull(),
      // #2030 ask 3 / OWNER ASK (2026-10-12) — the last served turn's chips
      // AND its pending question. Registers in initAuthLocator (plugin-free
      // sync graph); a widget-test graph without it keeps the chat's
      // session-only default, so a served turn is never remembered.
      turnResume: _chatTurnResumeOrNull(),
      // A re-do session's form opens blank and from step 1.
      resumeRedo: _resumeRedoOrNull(),
      // Owner ask (2026-10-14) — the Bada Bhai tab's "Resume download" tile.
      // A graph without it simply never offers the tile.
      resumeRepository: locator.isRegistered<ResumeRepository>()
          ? locator<ResumeRepository>()
          : null,
      // Owner ruling (2026-10-15) — which résumé the tile was last offered for,
      // so opening the chat offers it only for a new or changed résumé.
      resumeDownloadOffers: locator.isRegistered<ResumeDownloadOfferStore>()
          ? locator<ResumeDownloadOfferStore>()
          : null,
    ),
  );
  locator.registerFactory<ProfileCubit>(
    () => ProfileCubit(
        locator<ProfileRepository>(), locator<ProfileSummaryRepository>()),
  );
  locator.registerFactory<ResumeCubit>(
    () => ResumeCubit(
      locator<ResumeRepository>(),
      locator<ResumeEditRepository>(),
      locator<ProfileRepository>(),
      // #1763 — so the self-heal can tell a form handover from an interview the
      // worker is still answering.
      sessionRepository: locator<SessionRepository>(),
    ),
  );
  locator.registerFactory<SwipeBloc>(
    () => SwipeBloc(locator<SwipeRepository>()),
  );
  locator.registerFactory<JobSearchCubit>(
    () => JobSearchCubit(locator<JobSearchRepository>()),
  );
  // JobDetailCubit is constructed by JobDetailScreen with the light JobDetail
  // handed over from the tapped row (instant header render) plus the
  // JobsRepository/SwipeRepository singletons above — it has no registration
  // here because it takes per-instance data. It then fetches the FULL posting
  // from GET /jobs/:jobId (the ADR-0024 addendum, 2026-07-16).
  locator.registerFactory<ResumeEditCubit>(
    () => ResumeEditCubit(
        locator<ResumeEditRepository>(), locator<PhotoRepository>()),
  );
  locator.registerFactory<KitListCubit>(
    () => KitListCubit(locator<InterviewKitRepository>()),
  );
  locator.registerFactory<KitDetailCubit>(
    () => KitDetailCubit(locator<InterviewKitRepository>()),
  );
  locator.registerFactory<ProfileTabCubit>(
    () => ProfileTabCubit(
      locator<ProfileSummaryRepository>(),
      // #2753 item 5 — optional: a partial test graph simply never shows the
      // last-active row.
      stillLooking: locator.isRegistered<StillLookingRepository>()
          ? locator<StillLookingRepository>()
          : null,
    ),
  );
  locator.registerFactory<ProfileEditCubit>(
    () => ProfileEditCubit(locator<ProfileEditRepository>()),
  );
  locator.registerFactory<ExtractedReviewCubit>(
    () => ExtractedReviewCubit(locator<ExtractedReviewRepository>()),
  );
  locator.registerFactory<NotificationsCubit>(
    () => NotificationsCubit(locator<NotificationsRepository>()),
  );
  locator.registerFactory<ApplicationsCubit>(
    () => ApplicationsCubit(locator<ApplicationsRepository>()),
  );
  locator.registerFactory<InboxCubit>(
    () => InboxCubit(locator<InboxRepository>()),
  );
  locator.registerFactory<InboxThreadCubit>(
    () => InboxThreadCubit(locator<InboxRepository>()),
  );
  locator.registerFactory<InviteCubit>(
    () => InviteCubit(locator<InviteRepository>()),
  );
  locator.registerFactory<VoiceNoteCubit>(
    () => VoiceNoteCubit(locator<VoiceNoteRepository>()),
  );
  // Deps resolved lazily inside the cubit (locator-backed), so a plain factory
  // is enough; tests inject fakes directly.
  locator.registerFactory<AccountDeleteCubit>(
    () => AccountDeleteCubit(),
  );
  // #2753 item 6 — the lighter "leave company search" switch in Settings.
  locator.registerFactory<SearchVisibilityCubit>(
    () => SearchVisibilityCubit(locator<SearchVisibilityRepository>()),
  );
}

/// Registers the SharedPreferences-backed auth singletons ([LocaleStore] +
/// [AuthApi]) — the part of the auth graph that needs an async platform call.
///
/// Kept OUT of the synchronous, plugin-free [setupLocator] so existing widget
/// tests (which never await it) don't trip the SharedPreferences platform
/// channel. PASS 2's app bootstrap awaits this once before any authed request
/// (e.g. silent login), after [setupLocator]. Idempotent: a second call is a
/// no-op once [AuthApi] is registered.
///
/// In tests, pass an already-built [localeStore] (over an in-memory fake) to
/// avoid the real plugin entirely, and an [authApi] override (e.g. a
/// [MockAuthApi] over a fake secure store) to force the mock auth path for a
/// mock-mode e2e — mirroring the [setupLocator] `apiClient` seam (the
/// compile-time `kUseMocks` is false under a plain `flutter test`).
/// [persistentAuthEnabled] mirrors the [authApi]/[localeStore] test seam: the
/// compile-time [kPersistentAuth] const is false under a plain `flutter test`
/// (no dart-define), so a test that walks the full PIN flow (or the mock-mode
/// e2e) must force it ON the same way the mock api/store are forced.
Future<void> initAuthLocator({
  LocaleStore? localeStore,
  AuthApi? authApi,
  NotificationReadStore? readStore,
  JobFeedViewStore? jobFeedViewStore,
  PendingReferralStore? pendingReferral,
  PendingStudentMoveStore? pendingStudentMove,
  PendingJobLinkStore? pendingJobLink,
  TradeFormMarkerStore? tradeFormMarkerStore,
  KnownWorkerFactsStore? knownWorkerFactsStore,
  ChatTurnResumeStore? chatTurnResumeStore,
  EmployerSharingPromptStore? employerSharingPromptStore,
  bool persistentAuthEnabled = kPersistentAuth,
}) async {
  if (locator.isRegistered<AuthApi>()) return;

  final LocaleStore store = localeStore ??
      LocaleStore(
        SharedPrefsKeyValueStore(await SharedPreferences.getInstance()),
      );
  locator.registerSingleton<LocaleStore>(store);

  // #456 — Alerts read-state persistence registers HERE, not in setupLocator,
  // for the plugin-free-sync-graph reason documented above: the notifications
  // repository awaits this store before mapping a row, so a store that never
  // answers (which is exactly what the SharedPreferences channel does under
  // `flutter_test`) would hang the Alerts feed rather than merely losing the
  // read state. Widget tests never await this function, so they keep the
  // session-only default; the real app always comes through here.
  // A test-supplied [readStore] wins, exactly like [localeStore] above — the
  // mock-mode e2e awaits this function, so without the seam it would take the
  // real plugin and hang.
  if (!locator.isRegistered<NotificationReadStore>()) {
    locator.registerSingleton<NotificationReadStore>(
      readStore ?? const SharedPrefsNotificationReadStore(),
    );
  }

  // The Jobs tab's list-vs-deck view preference — same shape as the read store
  // above, registered here for the identical plugin-free-sync-graph reason. A
  // test-supplied [jobFeedViewStore] wins, mirroring [readStore]. This is a
  // device/UI preference, not worker data, so unlike the read store it is
  // never cleared on logout (same posture as [LocaleStore]).
  if (!locator.isRegistered<JobFeedViewStore>()) {
    locator.registerSingleton<JobFeedViewStore>(
      jobFeedViewStore ?? const SharedPrefsJobFeedViewStore(),
    );
  }

  // Referral-attribution deep-link store. Registered HERE (not in the plugin-free
  // setupLocator) for the same reason as the read store above: the default
  // resolves `shared_preferences` LAZILY per call, so registration never touches
  // the platform channel — and both its methods swallow a plugin error, so the
  // consent flow stays safe even in a widget test that never wires persistence.
  // A test-supplied [pendingReferral] wins (e.g. an InMemoryPendingReferralStore).
  if (!locator.isRegistered<PendingReferralStore>()) {
    locator.registerSingleton<PendingReferralStore>(
      pendingReferral ?? const SharedPrefsPendingReferralStore(),
    );
  }

  // #3127 — the Campus nudge's link, remembered through sign-in so the home
  // shell can open the move consent screen once. Same lazy-prefs registration
  // as the referral store above; the router and the shell do nothing when it is
  // absent. A test-supplied [pendingStudentMove] wins.
  if (!locator.isRegistered<PendingStudentMoveStore>()) {
    locator.registerSingleton<PendingStudentMoveStore>(
      pendingStudentMove ?? const SharedPrefsPendingStudentMoveStore(),
    );
  }

  // #3196 — a `/j/<id>` job link, remembered through sign-in so the home shell
  // opens the job once. Registered ONLY when the caller supplies it (`main.dart`
  // passes the real prefs-backed store; tests pass an in-memory one or nothing,
  // and the router/shell then do nothing). Unlike the referral store it is not
  // defaulted here: a shell entry awaits this read, and plain prefs never answer
  // under `flutter test`, which would stall every shell the suite pumps.
  if (pendingJobLink != null &&
      !locator.isRegistered<PendingJobLinkStore>()) {
    locator.registerSingleton<PendingJobLinkStore>(pendingJobLink);
  }

  // Trade-form marker completion (which marker pages the server already
  // accepted a save for). Registered HERE for the same lazy-prefs reason as the
  // referral store above; the TradeFormCubit factory falls back to an in-memory
  // store when it is absent. Types only, never values — cleared on logout.
  if (!locator.isRegistered<TradeFormMarkerStore>()) {
    locator.registerSingleton<TradeFormMarkerStore>(
      tradeFormMarkerStore ?? const SharedPrefsTradeFormMarkerStore(),
    );
  }

  // Facts the worker already gave (/name's city, chat closing answers), so a
  // later form does not ask them again. Same lazy-prefs registration; every
  // reader falls back to "nothing known" when it is absent. Fact names only,
  // never values — cleared on logout.
  if (!locator.isRegistered<KnownWorkerFactsStore>()) {
    locator.registerSingleton<KnownWorkerFactsStore>(
      knownWorkerFactsStore ?? const SharedPrefsKnownWorkerFactsStore(),
    );
  }

  // #2030 ask 3 — the last served chat turn's chips, so a cold start redraws
  // the greeting WITH its Haan / Baad mein rather than text alone. Same lazy
  // prefs registration; absent, the chat behaves exactly as before. Session-
  // scoped and cleared on logout.
  if (!locator.isRegistered<ChatTurnResumeStore>()) {
    locator.registerSingleton<ChatTurnResumeStore>(
      chatTurnResumeStore ?? const SharedPrefsChatTurnResumeStore(),
    );
  }

  // Which chat session is a résumé RE-DO ("Chat se resume banayein"), so its
  // form opens from the first question with nothing selected — across a cold
  // start too. Same lazy prefs registration; cleared on logout.
  if (!locator.isRegistered<ResumeRedoStore>()) {
    locator.registerSingleton<ResumeRedoStore>(
      const SharedPrefsResumeRedoStore(),
    );
  }

  // Which résumé version the Bada Bhai chat's "Resume download" tile was last
  // offered for (owner ruling, 2026-10-15), so a cold start does not offer the
  // same résumé again. Same lazy prefs registration; cleared on logout.
  if (!locator.isRegistered<ResumeDownloadOfferStore>()) {
    locator.registerSingleton<ResumeDownloadOfferStore>(
      const SharedPrefsResumeDownloadOfferStore(),
    );
  }

  // "Abhi nahi" on the employer-sharing prompt, per worker + notice version.
  // Same lazy prefs registration. NOT cleared on logout: the key is per worker,
  // so the next worker on a shared phone is still asked.
  if (!locator.isRegistered<EmployerSharingPromptStore>()) {
    locator.registerSingleton<EmployerSharingPromptStore>(
      employerSharingPromptStore ??
          const SharedPrefsEmployerSharingPromptStore(),
    );
  }

  // "Not now" on the availability prompt (#2748 item 1d), per worker. Same
  // lazy prefs registration and the same posture: NOT cleared on logout, as
  // the key is per worker and the next worker on a shared phone is still asked.
  if (!locator.isRegistered<AvailabilityPromptStore>()) {
    locator.registerSingleton<AvailabilityPromptStore>(
      const SharedPrefsAvailabilityPromptStore(),
    );
  }

  // MOCK vs REAL pick lives in createAuthApi (kUseMocks), mirroring
  // createApiClient. The full signing chain (device id, locale, refresh, reauth)
  // is wired here from the singletons registered in setupLocator. A test-supplied
  // [authApi] override wins (mock-mode e2e).
  locator.registerSingleton<AuthApi>(
    authApi ??
        createAuthApi(
          tokenStore: locator<SecureTokenStore>(),
          deviceId: locator<DeviceIdProvider>(),
          localeStore: locator<LocaleStore>(),
          reauthSignal: locator<ReauthSignal>(),
          // A 410 { code: WORKER_ACCOUNT_DELETED } on the auth/refresh path fires
          // the SAME signal the ApiClient seam does (registered in setupLocator).
          onAccountDeleted: () => locator<AccountDeletedSignal>().fire(),
          onWorkerSuspended: (suspension) =>
              locator<WorkerSuspendedSignal>().fire(suspension),
        ),
  );

  // The orchestration layer (PASS 2): the single source of "am I logged
  // in / locked", listenable by the router. It bridges fresh tokens into the
  // legacy SessionRepository so worker-scoped calls keep their bearer.
  // FCM push token bridge (ADR-0034). Registered BEFORE AuthSessionManager so
  // the manager can fire-and-forget registration on every auth success.
  locator.registerLazySingleton<PushTokenService>(
    () => PushTokenService(locator<AuthApi>()),
  );

  locator.registerSingleton<AuthSessionManager>(
    AuthSessionManager(
      authApi: locator<AuthApi>(),
      tokenStore: locator<SecureTokenStore>(),
      session: locator<SessionRepository>(),
      reauthSignal: locator<ReauthSignal>(),
      persistentAuthEnabled: persistentAuthEnabled,
      pushTokenService: locator<PushTokenService>(),
      biometricService: locator<BiometricService>(),
      onSessionCleared: _clearSessionScopedCaches,
    ),
  );
}

/// The persisted [KnownWorkerFactsStore] once [initAuthLocator] registered it,
/// else null — a widget-test graph without it asks every question, as before.
KnownWorkerFactsStore? _knownWorkerFactsOrNull() =>
    locator.isRegistered<KnownWorkerFactsStore>()
        ? locator<KnownWorkerFactsStore>()
        : null;

/// The persisted [ChatTurnResumeStore] once [initAuthLocator] registered it,
/// else null — a widget-test graph without it remembers no served turn, as
/// before #2030 ask 3. OWNER ASK (2026-10-12): without this the location
/// question a worker abandoned (closed the app) is never restored, so the chat
/// reopens on a live composer instead of the "Location bharein" button.
ChatTurnResumeStore? _chatTurnResumeOrNull() =>
    locator.isRegistered<ChatTurnResumeStore>()
        ? locator<ChatTurnResumeStore>()
        : null;

/// The persisted [ResumeRedoStore] once [initAuthLocator] registered it, else
/// null — a widget-test graph without it treats no session as a re-do.
ResumeRedoStore? _resumeRedoOrNull() =>
    locator.isRegistered<ResumeRedoStore>() ? locator<ResumeRedoStore>() : null;

/// "Signed in" for the employer-sharing prompt: an unlocked worker whose
/// consent was not definitively refused. False without the auth graph (legacy
/// widget tests), so those never reach `GET /consent/me` from the shell.
bool _workerSignedIn() {
  if (!locator.isRegistered<AuthSessionManager>()) return false;
  final AuthSessionManager auth = locator<AuthSessionManager>();
  return auth.status == AuthStatus.authenticated &&
      auth.consentAccepted != false;
}

/// Drop every user-scoped cache held by a DI SINGLETON on logout/reauth.
///
/// The app never restarts the isolate on logout (get_it singletons live for the
/// whole process), so without this the PREVIOUS worker's data — a signed photo
/// URL, the unread badge + read ids, a cached name, decoded photo bytes — would
/// survive into the NEXT worker's session (a cross-user PII leak). Wired into
/// [AuthSessionManager.onSessionCleared], which fires right after the session is
/// cleared on BOTH sign-out paths (_wipeAndLogOut + _onReauthRequired).
///
/// Each lookup is `isRegistered`-guarded so the synchronous, plugin-free
/// widget-test graph (which may not register every repo) is unaffected. Must
/// never throw — a teardown failure must not block sign-out.
void _clearSessionScopedCaches() {
  // One worker's voice-consent answer must never carry into the next worker's
  // session on a shared handset.
  VoiceConsent.instance.clear();
  if (locator.isRegistered<PhotoRepository>()) {
    locator<PhotoRepository>().onLogout();
  }
  if (locator.isRegistered<ResumeEditRepository>()) {
    locator<ResumeEditRepository>().onLogout();
  }
  if (locator.isRegistered<NotificationsRepository>()) {
    locator<NotificationsRepository>().onLogout();
  }
  if (locator.isRegistered<NotificationPrefsRepository>()) {
    locator<NotificationPrefsRepository>().onLogout();
  }
  if (locator.isRegistered<ThemeCubit>()) {
    locator<ThemeCubit>().onLogout();
  }
  // #692 H1 — purge the offline voice-clip queue: its prefs keys + on-disk audio
  // are not worker-bound, so on a shared handset the next worker's drain loop
  // would upload the previous worker's clips under their own session.
  if (locator.isRegistered<VoiceClipQueue>()) {
    unawaited(locator<VoiceClipQueue>().clearAll());
  }
  // Which trade-form marker pages were saved is per worker: on a shared phone
  // the next worker must see their own preferences/employment pages, not skip
  // them. The store swallows its own errors.
  if (locator.isRegistered<TradeFormMarkerStore>()) {
    unawaited(locator<TradeFormMarkerStore>().clearAll());
  }
  // Same for what the worker already told us: the next worker on a shared
  // phone must be asked their own city, cities, salary and shift.
  if (locator.isRegistered<KnownWorkerFactsStore>()) {
    unawaited(locator<KnownWorkerFactsStore>().clearAll());
  }
  // And the chat chips the previous worker was looking at: their session is
  // gone, so restoring its options onto the next worker's chat would draw
  // chips for a conversation that is not theirs.
  if (locator.isRegistered<ChatTurnResumeStore>()) {
    unawaited(locator<ChatTurnResumeStore>().clearAll());
  }
  // And the previous worker's re-do mark: a session id is theirs, never ours.
  if (locator.isRegistered<ResumeRedoStore>()) {
    unawaited(locator<ResumeRedoStore>().clear());
  }
  // And which of their résumés the chat tile was offered for: the next worker
  // on a shared phone is offered their own résumé on their first visit.
  if (locator.isRegistered<ResumeDownloadOfferStore>()) {
    unawaited(locator<ResumeDownloadOfferStore>().clear());
  }
  // And a résumé-import signal nobody consumed: the next worker on a shared
  // phone must not have a prompt answered on their behalf.
  if (locator.isRegistered<ResumeImportSignal>()) {
    locator<ResumeImportSignal>().clear();
  }
  // Evict the previous worker's DECODED photos from Flutter's global image cache,
  // so a re-login can never repaint them from memory even before a fresh fetch.
  PaintingBinding.instance.imageCache
    ..clear()
    ..clearLiveImages();
}
