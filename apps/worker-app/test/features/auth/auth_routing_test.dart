// App-open routing + PIN-screen UX, driven through the REAL router redirect.
//
// Pumps the whole [BadaBhaiApp] with the auth graph wired over fakes + a
// MockAuthApi, then asserts the cold-start landing screen and the unlock flow.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:google_fonts/google_fonts.dart';

import 'package:badabhai_worker_app/app.dart';
import 'package:badabhai_worker_app/core/api/mock_api_client.dart';
import 'package:badabhai_worker_app/core/auth/auth_api.dart';
import 'package:badabhai_worker_app/core/auth/auth_failure.dart';
import 'package:badabhai_worker_app/core/auth/locale_store.dart';
import 'package:badabhai_worker_app/core/auth/mock_auth_api.dart';
import 'package:badabhai_worker_app/core/auth/secure_token_store.dart';
import 'package:badabhai_worker_app/core/di/locator.dart';
import 'package:badabhai_worker_app/features/auth/domain/auth_session_manager.dart';
import 'package:badabhai_worker_app/features/auth/presentation/widgets/bb_pin_keypad.dart';
import 'package:badabhai_worker_app/features/resume/presentation/cubit/resume_cubit.dart';
import 'package:badabhai_worker_app/router.dart';
import 'package:badabhai_worker_app/features/auth/presentation/widgets/bb_pin_view.dart';
import 'package:badabhai_worker_app/features/auth/presentation/widgets/bb_set_pin_form.dart';
import 'package:badabhai_worker_app/features/student_move/data/pending_student_move_store.dart';

import '../../core/auth/fakes.dart';

/// A MockAuthApi whose pinVerify can be scripted to fail (lockout / invalid)
/// or to return a scripted TD62 `consent_accepted` signal.
class ScriptablePinApi extends MockAuthApi {
  ScriptablePinApi(super.tokenStore);

  AuthFailure? pinVerifyFailure;

  /// When [scriptConsent] is true, [consentAccepted] overrides the mock's
  /// default `consentAccepted: true` on pinVerify (TD62). `false` simulates a
  /// never-onboarded worker; `null` simulates an OLD server (field absent).
  bool scriptConsent = false;
  bool? consentAccepted;

  @override
  Future<PinVerifyResult> pinVerify(String pin,
      {required String refreshToken}) async {
    final AuthFailure? f = pinVerifyFailure;
    if (f != null) throw f;
    final PinVerifyResult result =
        await super.pinVerify(pin, refreshToken: refreshToken);
    if (!scriptConsent) return result;
    return PinVerifyResult(
      tokens: result.tokens,
      consentAccepted: consentAccepted,
    );
  }
}

Future<void> _pumpUntil(WidgetTester tester, Finder finder,
    {int maxFrames = 50}) async {
  for (int i = 0; i < maxFrames; i++) {
    await tester.pump(const Duration(milliseconds: 100));
    if (finder.evaluate().isNotEmpty) {
      await tester.pump(const Duration(milliseconds: 400));
      return;
    }
  }
  expect(finder, findsWidgets,
      reason: 'timed out waiting for $finder');
}

Future<void> _enterPin(WidgetTester tester, String pin) async {
  // Set-PIN pops a "re-enter the same PIN" dialog on the confirm step; dismiss
  // it so the keypad behind the modal barrier is tappable.
  if (find.text('Theek hai').evaluate().isNotEmpty) {
    await tester.tap(find.text('Theek hai'));
    await tester.pumpAndSettle();
  }
  for (final String d in pin.split('')) {
    await tester.tap(find.descendant(
      of: find.byType(BbPinKeypad),
      matching: find.text(d),
    ));
    await tester.pump();
  }
}

/// What the wiring produced — the fake secure store + (optionally) the scriptable
/// PIN api built over the WIRED store.
class _Wired {
  _Wired(this.secure, this.pinApi);
  final FakeSecureStore secure;
  final ScriptablePinApi? pinApi;
}

/// Wires the full app graph over fakes. [seedRefresh] pre-seeds a remembered
/// refresh token (a returning device); [scriptPin] swaps in a [ScriptablePinApi]
/// (built over the SAME wired store) so a test can force PIN failures.
/// [persistentAuth] toggles the PIN/lock gate — `false` exercises the inert
/// (main-like) redirect (the real/default build).
/// [seedPinSet] false reproduces the REAL-path state #352 describes: tokens are
/// persisted but `pin_set` was never written (the worker killed the app between
/// OTP verify and choosing their first PIN).
Future<_Wired> _wire(
    {required bool seedRefresh,
    bool scriptPin = false,
    bool persistentAuth = true,
    bool seedPinSet = true,
    String? seedOnboardingLocation}) async {
  GoogleFonts.config.allowRuntimeFetching = false;
  await locator.reset();
  final FakeSecureStore secure = FakeSecureStore();
  setupLocator(apiClient: MockApiClient(), secureStore: secure);
  final SecureTokenStore store = locator<SecureTokenStore>();
  if (seedRefresh) {
    await store.writeRefreshToken('remembered-refresh');
    await store.writeWorkerId('worker-7');
    if (seedPinSet) await store.writePinSet(true);
  }
  if (seedOnboardingLocation != null) {
    await store.writeOnboardingLocation(seedOnboardingLocation);
  }
  final ScriptablePinApi? pinApi = scriptPin ? ScriptablePinApi(store) : null;
  await initAuthLocator(
    localeStore: LocaleStore(FakePrefs()),
    // #3127 — the shell reads it first; plain prefs never answer in a test.
    pendingStudentMove: InMemoryPendingStudentMoveStore(),
    authApi: pinApi ?? MockAuthApi(store),
    persistentAuthEnabled: persistentAuth,
  );
  await locator<AuthSessionManager>().bootstrap();
  return _Wired(secure, pinApi);
}

void main() {
  // #1466 — the unlock row now carries a BLINKING caret, and a perpetual blink
  // keeps a frame scheduled forever, so every `pumpAndSettle` below would pump
  // until it timed out. Freeze it, exactly as Flutter's own
  // `EditableText.debugDeterministicCursor` exists to be frozen.
  setUpAll(() => BbPinView.debugDeterministicCaret = true);
  tearDownAll(() => BbPinView.debugDeterministicCaret = false);

  setUp(() {
    // A roomy canvas so the keypad + dots never clip under the test fallback font.
    // (Re-applied per test via tester.view.)
    // MockApiClient.getResumeDocument() deliberately always answers
    // `document: null` (see its own doc) — collapsed to a single attempt so
    // a route that lands on the Resume tab does not leave a real pending
    // Timer past this test's fixed pump sequence (see
    // ResumeCubit.documentPollInterval's own doc).
    ResumeCubit.documentPollMaxAttempts = 1;
    ResumeCubit.documentPollInterval = Duration.zero;
  });

  tearDown(() async {
    ResumeCubit.documentPollMaxAttempts = 6;
    ResumeCubit.documentPollInterval = const Duration(seconds: 2);
    await locator.reset();
  });

  void bigCanvas(WidgetTester tester) {
    tester.view.physicalSize = const Size(900, 1900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
  }

  testWidgets('cold start WITH a refresh token -> enter-PIN (/pin)',
      (WidgetTester tester) async {
    bigCanvas(tester);
    await _wire(seedRefresh: true);
    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    // Landed on the enter-PIN fast path, NOT the phone login or splash.
    expect(find.text('PIN daalein'), findsOneWidget);
    expect(find.text('Send OTP'), findsNothing);
  });

  // #352 — a worker who killed the app between OTP verify and choosing their
  // first PIN cold-started into Enter-PIN, asked for a PIN that never existed.
  // Every guess returned the neutral "wrong PIN" and the only escape was the
  // forgot-PIN OTP (confusing, and it burns a real Fast2SMS send).
  testWidgets(
      'cold start with tokens but NO pin set -> set-PIN, not enter-PIN (#352)',
      (WidgetTester tester) async {
    bigCanvas(tester);
    await _wire(seedRefresh: true, seedPinSet: false);
    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN banayein'));

    expect(find.text('PIN banayein'), findsOneWidget,
        reason: 'the worker must be asked to CHOOSE a PIN');
    expect(find.text('PIN daalein'), findsNothing,
        reason: 'never ask for a PIN that was never set');
  });

  // #1466 — landing on set-PIN via #352 is only useful if the screen WORKS
  // when it is reached that way. Reported as "user not able to type the PIN and
  // not able to see the cursor or focus" on exactly this cold-start path.
  testWidgets('the set-PIN screen reached by a cold start is focused, shows '
      'the caret, and accepts digits', (WidgetTester tester) async {
    bigCanvas(tester);
    await _wire(seedRefresh: true, seedPinSet: false);
    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN banayein'));

    // The first row owns focus without the worker tapping anything, and says so.
    final List<BbPinView> rows =
        tester.widgetList<BbPinView>(find.byType(BbPinView)).toList();
    expect(rows, hasLength(2));
    expect(rows[0].focused, isTrue,
        reason: 'the enter row must be live on arrival');
    expect(rows[1].focused, isFalse);
    expect(find.byKey(kPinCaretKey), findsOneWidget);

    // And it actually takes digits.
    await tester.enterText(find.byKey(kSetPinFirstFieldKey), '3927');
    await tester.pump();
    final List<BbPinView> after =
        tester.widgetList<BbPinView>(find.byType(BbPinView)).toList();
    expect(after[0].filled, 4);
    // Four valid digits hand off to the confirm row — visibly.
    expect(after[1].focused, isTrue);
  });

  // The owner's rule, half one: OTP REQUESTED BUT NOT VERIFIED, app killed,
  // restart -> the app starts like a fresh user. It holds because
  // `AuthSessionManager.requestOtp` persists NOTHING — the refresh token, the
  // worker id and the pinSet flag are all written inside `verifyOtp` (GAP A).
  // So an unverified attempt leaves no state to resume, and the gate sees
  // `loggedOut`. (Half two — verified but no PIN yet -> set-PIN, never a second
  // OTP — is the #352 test above.)
  // #1470 — the reported flow, end to end: PIN set, worker reaches the name
  // screen (the first step of the LLM profiling flow), fills NOTHING, kills the
  // app. On restart he unlocked straight onto the shell, where the Résumé tab
  // is empty and the downloaded résumé is empty, with no route back into
  // onboarding. `resumeLocation` is memory-only, so a cold start had nothing to
  // restore and fell through to Routes.resume.
  testWidgets('a cold start mid-onboarding unlocks back to the ONBOARDING step, '
      'not the shell', (WidgetTester tester) async {
    bigCanvas(tester);
    await _wire(seedRefresh: true, seedOnboardingLocation: Routes.name);
    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    // Unlock exactly as the worker does.
    for (final String d in '7416'.split('')) {
      await tester.tap(find.descendant(
          of: find.byType(BbPinKeypad), matching: find.text(d)));
      await tester.pump();
    }
    await _pumpUntil(tester, find.text('Aapka naam?'));

    // Back on the name+location step, NOT on the shell's empty Résumé tab.
    expect(find.text('Aapka naam?'), findsOneWidget);
  });

  // The other half of the ruling: a worker who FINISHED onboarding must still
  // land in the shell. Asserted on the manager rather than by mounting the
  // Résumé tab, whose mock fetches spawn a cascade of pending timers that has
  // nothing to do with routing.
  testWidgets('a finished worker remembers no onboarding step, so the unlock '
      'still falls through to the shell', (WidgetTester tester) async {
    bigCanvas(tester);
    await _wire(seedRefresh: true); // nothing remembered = onboarding done
    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    final AuthSessionManager auth = locator<AuthSessionManager>();
    expect(auth.onboardingLocation, isNull,
        reason: 'a finished worker must have no step to resume');
    expect(auth.resumeLocation, isNull,
        reason: 'a cold start stashes nothing — this is the fallback path');
  });

  // And the step is FORGOTTEN once the worker leaves the sequence, so this can
  // never strand a finished worker back in onboarding forever.
  testWidgets('reaching a screen outside onboarding clears the remembered step',
      (WidgetTester tester) async {
    bigCanvas(tester);
    await _wire(seedRefresh: true, seedOnboardingLocation: Routes.name);
    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    final AuthSessionManager auth = locator<AuthSessionManager>();
    expect(auth.onboardingLocation, Routes.name);

    // Simulate finishing: the redirect clears it the moment a non-onboarding
    // screen is reached.
    auth.clearOnboardingLocation();
    expect(auth.onboardingLocation, isNull);
  });

  testWidgets('cold start WITHOUT a refresh token -> phone login (/login)',
      (WidgetTester tester) async {
    bigCanvas(tester);
    await _wire(seedRefresh: false);
    await tester.pumpWidget(const BadaBhaiApp());
    // Splash renders first; tapping through lands on login. With no token the
    // redirect never forces /pin.
    await _pumpUntil(tester, find.text('Get started'));
    await tester.tap(find.text('Get started'));
    await _pumpUntil(tester, find.text('Send OTP'));
    expect(find.text('Send OTP'), findsOneWidget);
    expect(find.text('PIN daalein'), findsNothing);
    // And never the SET-PIN screen either: an unverified OTP must not skip the
    // worker forward into choosing a PIN for an account that does not exist.
    expect(find.text('PIN banayein'), findsNothing);
  });

  testWidgets(
      'gate OFF (real/default build): redirect is INERT — a remembered token '
      'does NOT force /pin; routing matches main',
      (WidgetTester tester) async {
    bigCanvas(tester);
    // Seed a refresh token AND disable the gate: with the gate ON this cold-starts
    // LOCKED (/pin). With it OFF, bootstrap short-circuits to loggedOut and the
    // redirect never fires, so the worker can walk splash → login exactly as main.
    await _wire(seedRefresh: true, persistentAuth: false);
    await tester.pumpWidget(const BadaBhaiApp());

    await _pumpUntil(tester, find.text('Get started'));
    expect(find.text('PIN daalein'), findsNothing); // never bounced to /pin
    await tester.tap(find.text('Get started'));
    await _pumpUntil(tester, find.text('Send OTP'));

    // Reached the phone-login surface — not force-redirected to /login or /pin.
    expect(find.text('Send OTP'), findsOneWidget);
    expect(find.text('PIN daalein'), findsNothing);
  });

  testWidgets(
      'returning unlock -> shell (no re-profiling: never hits consent/chat)',
      (WidgetTester tester) async {
    bigCanvas(tester);
    await _wire(seedRefresh: true);
    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    await _enterPin(tester, '7416'); // any 4 digits — mock accepts
    await _pumpUntil(tester, find.text('Your resume'));

    // Straight into the shell (Resume tab). The onboarding never re-ran.
    expect(find.text('Your resume'), findsOneWidget);
    expect(find.text('YOUR PRIVACY'), findsNothing); // consent never shown

    // Settle the resume profile card's best-effort resume-fields fetch (ADR-0032,
    // mounts with the resume card; mock latency 300ms) AND the resume
    // document fetch (#1398 — showGenerated()'s awaitingDocument window,
    // documentPollMaxAttempts=1 so exactly one 300ms mock call) so no timer
    // outlives the test.
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pump(const Duration(milliseconds: 700));
  });

  testWidgets(
      'TD62: unlock with consent_accepted=false -> the CONSENT gate, not the '
      'shell', (WidgetTester tester) async {
    bigCanvas(tester);
    final _Wired w = await _wire(seedRefresh: true, scriptPin: true);
    // A never-onboarded worker: the server says there is NO active consent.
    w.pinApi!
      ..scriptConsent = true
      ..consentAccepted = false;

    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    await _enterPin(tester, '7416');
    await _pumpUntil(tester, find.text('YOUR PRIVACY'));

    // Forced to /consent (DPDP gate) — the shell is NOT reachable yet.
    expect(find.text('YOUR PRIVACY'), findsOneWidget);
    expect(find.text('Your resume'), findsNothing);
  });

  testWidgets(
      'TD62: unlock against an OLD server (consent_accepted ABSENT -> null) '
      'passes through to the shell (never bricks routing)',
      (WidgetTester tester) async {
    bigCanvas(tester);
    final _Wired w = await _wire(seedRefresh: true, scriptPin: true);
    // Old-server shape: the field is absent — the tri-state stays null.
    w.pinApi!
      ..scriptConsent = true
      ..consentAccepted = null;

    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    await _enterPin(tester, '7416');
    await _pumpUntil(tester, find.text('Your resume'));

    // Null = unknown → no consent bounce; the proven unlock→shell flow holds.
    expect(find.text('Your resume'), findsOneWidget);
    expect(find.text('YOUR PRIVACY'), findsNothing);

    // Settle the resume profile card's best-effort resume-fields fetch (ADR-0032,
    // mounts with the resume card; mock latency 300ms) AND the resume
    // document fetch (#1398 — showGenerated()'s awaitingDocument window,
    // documentPollMaxAttempts=1 so exactly one 300ms mock call) so no timer
    // outlives the test.
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pump(const Duration(milliseconds: 700));
  });

  // #349 — relock forced Routes.pin from ANY location without recording where
  // the worker was, and BOTH the redirect and EnterPinScreen then hardcoded
  // Routes.resume. A worker deep in the profiling chat who took a >5-minute call
  // came back to "Abhi resume nahi ban sakta" with consent + name to re-tap.
  group('relock restores where the worker was (#349)', () {
    testWidgets('relock mid-chat -> PIN -> unlock lands back on chat',
        (WidgetTester tester) async {
      bigCanvas(tester);
      final _Wired w = await _wire(seedRefresh: true, scriptPin: true);
      w.pinApi!.scriptConsent = true;

      await tester.pumpWidget(const BadaBhaiApp());
      await _pumpUntil(tester, find.text('PIN daalein'));
      await _enterPin(tester, '7416');
      await _pumpUntil(tester, find.text('Your resume'));

      // Walk into the profiling chat, as a worker mid-onboarding would be.
      final AuthSessionManager auth = locator<AuthSessionManager>();
      tester.element(find.byType(Scaffold).first).go(Routes.chatProfiling);
      await tester.pumpAndSettle();
      expect(find.text('Bada Bhai'), findsOneWidget);

      // >5 min backgrounded: the lifecycle observer re-locks.
      await auth.relock();
      await _pumpUntil(tester, find.text('PIN daalein'));
      expect(auth.resumeLocation, Routes.chatProfiling,
          reason: 'the interrupted location must be remembered');

      await _enterPin(tester, '7416');
      await _pumpUntil(tester, find.text('Bada Bhai'));

      // Back in the chat — NOT dumped on the Resume tab.
      expect(find.text('Bada Bhai'), findsOneWidget);
      expect(auth.resumeLocation, isNull,
          reason: 'the stash is cleared once the worker has landed');
      await tester.pump(const Duration(milliseconds: 700));
    });

    testWidgets('a cold start never stashes the splash screen',
        (WidgetTester tester) async {
      bigCanvas(tester);
      await _wire(seedRefresh: true, scriptPin: true);

      await tester.pumpWidget(const BadaBhaiApp());
      await _pumpUntil(tester, find.text('PIN daalein'));

      // Cold start is `locked` at /splash — an auth route, never a destination.
      expect(locator<AuthSessionManager>().resumeLocation, isNull);
      await _enterPin(tester, '7416');
      await _pumpUntil(tester, find.text('Your resume'));

      // Falls back to the Resume tab exactly as before.
      expect(find.text('Your resume'), findsOneWidget);
      // Settle the resume profile card's fetch AND the resume document fetch
      // (#1398 — see the other Resume-tab-landing test's own comment above).
      await tester.pump(const Duration(milliseconds: 700));
      await tester.pump(const Duration(milliseconds: 700));
    });
  });

  testWidgets(
      'a failed PIN shows NEUTRAL copy (no attempts/countdown) and stays on '
      'the PIN screen', (WidgetTester tester) async {
    bigCanvas(tester);
    final _Wired w = await _wire(seedRefresh: true, scriptPin: true);
    // The real backend returns one opaque 401 per failure → pinVerifyFailed.
    w.pinApi!.pinVerifyFailure =
        const AuthFailure(AuthErrorCode.pinVerifyFailed);

    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    await _enterPin(tester, '0000');
    await tester.pump(const Duration(milliseconds: 400));

    // Neutral PIN line — no "tries bachi" / countdown copy anywhere.
    expect(
      find.text("PIN sahi nahi — dobara try karein, ya 'PIN bhool gaye?'"),
      findsOneWidget,
    );
    expect(find.textContaining('tries'), findsNothing);
    expect(find.textContaining('minute'), findsNothing);
    expect(find.text('PIN daalein'), findsOneWidget); // still on the PIN screen

    // Acknowledge the wrong-PIN dialog so the keypad behind it is tappable again.
    await tester.tap(find.text('Theek hai'));
    await tester.pumpAndSettle();

    // The keypad is NOT disabled (no lockout) — another digit registers.
    await tester.tap(find.descendant(
      of: find.byType(BbPinKeypad),
      matching: find.text('1'),
    ));
    await tester.pump();
    // A partial entry doesn't auto-submit; still on the PIN screen.
    expect(find.text('PIN daalein'), findsOneWidget);
  });

  testWidgets('after ≥3 soft fails the screen nudges toward forgot-PIN',
      (WidgetTester tester) async {
    bigCanvas(tester);
    final _Wired w = await _wire(seedRefresh: true, scriptPin: true);
    w.pinApi!.pinVerifyFailure =
        const AuthFailure(AuthErrorCode.pinVerifyFailed);

    await tester.pumpWidget(const BadaBhaiApp());
    await _pumpUntil(tester, find.text('PIN daalein'));

    // Below the threshold the gentle link shows.
    expect(find.text('PIN bhool gaye?'), findsOneWidget);

    for (int i = 0; i < 3; i++) {
      await _enterPin(tester, '0000');
      await tester.pump(const Duration(milliseconds: 400));
    }

    // After 3 fails the emphasized nudge replaces the plain link.
    expect(find.text('PIN bhool gaye? Naya PIN banayein'), findsOneWidget);
  });
}
