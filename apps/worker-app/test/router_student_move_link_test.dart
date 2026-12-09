// #3127 — the Campus nudge ("Get more jobs on BadaBhai") opens the app at
// `badabhai://student-move?for=campus_candidate`. After sign-in the worker sees
// the move consent screen for an outside Campus candidate. Driven through the
// REAL router: the parser, the root redirect and the home shell.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:google_fonts/google_fonts.dart';

import 'package:badabhai_worker_app/app.dart';
import 'package:badabhai_worker_app/core/api/api_models.dart';
import 'package:badabhai_worker_app/core/api/mock_api_client.dart';
import 'package:badabhai_worker_app/core/auth/locale_store.dart';
import 'package:badabhai_worker_app/core/auth/mock_auth_api.dart';
import 'package:badabhai_worker_app/core/auth/secure_token_store.dart';
import 'package:badabhai_worker_app/core/di/locator.dart';
import 'package:badabhai_worker_app/features/auth/domain/auth_session_manager.dart';
import 'package:badabhai_worker_app/features/auth/presentation/widgets/bb_pin_keypad.dart';
import 'package:badabhai_worker_app/features/auth/presentation/widgets/bb_pin_view.dart';
import 'package:badabhai_worker_app/features/consent/presentation/consent_screen.dart';
import 'package:badabhai_worker_app/features/invite/presentation/invite_screen.dart';
import 'package:badabhai_worker_app/features/profile_tab/presentation/profile_tab_screen.dart';
import 'package:badabhai_worker_app/features/resume/presentation/cubit/resume_cubit.dart';
import 'package:badabhai_worker_app/features/resume/presentation/resume_preview_screen.dart';
import 'package:badabhai_worker_app/features/student_move/data/pending_student_move_store.dart';
import 'package:badabhai_worker_app/features/student_move/domain/student_move_repository.dart';
import 'package:badabhai_worker_app/features/student_move/presentation/student_move_consent_screen.dart';
import 'package:badabhai_worker_app/core/theme/app_theme.dart';
import 'package:badabhai_worker_app/router.dart';

import 'core/auth/fakes.dart';

/// Answers each kind with its own text, and records which kinds were read.
class _FakeStudentMoveRepository implements StudentMoveRepository {
  final List<StudentMoveKind> requested = <StudentMoveKind>[];
  final List<String> accepted = <String>[];

  /// When his Campus record was linked (drives the shell's linked notice).
  DateTime? linkedAt;

  @override
  Future<StudentMoveConsentState> state({
    StudentMoveKind kind = StudentMoveKind.rvmStudent,
  }) async {
    requested.add(kind);
    return StudentMoveConsentState(
      textVersion: kind == StudentMoveKind.campusCandidate
          ? 'campus_candidate_v1'
          : 'student_move_v1',
      consent: null,
      linkedAt: linkedAt,
    );
  }

  @override
  Future<void> accept(String textVersion) async => accepted.add(textVersion);
}

Future<void> _pumpUntil(
  WidgetTester tester,
  Finder finder, {
  int maxFrames = 50,
}) async {
  for (int i = 0; i < maxFrames; i++) {
    await tester.pump(const Duration(milliseconds: 100));
    if (finder.evaluate().isNotEmpty) {
      await tester.pump(const Duration(milliseconds: 400));
      return;
    }
  }
  expect(finder, findsWidgets, reason: 'timed out waiting for $finder');
}

Future<void> _settleFrames(WidgetTester tester, [int frames = 15]) async {
  for (int i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

Future<void> _enterPin(WidgetTester tester, String pin) async {
  for (final String d in pin.split('')) {
    await tester.tap(
      find.descendant(of: find.byType(BbPinKeypad), matching: find.text(d)),
    );
    await tester.pump();
  }
}

void _roomyView(WidgetTester tester) {
  tester.view.physicalSize = const Size(900, 1900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
}

void main() {
  group('isStudentMoveLink — both shapes, nothing else', () {
    test('custom scheme: the host carries the link', () {
      expect(
        isStudentMoveLink(
          Uri.parse('badabhai://student-move?for=campus_candidate'),
        ),
        isTrue,
      );
      expect(isStudentMoveLink(Uri.parse('badabhai://student-move')), isTrue);
      // go_router hands the host form over with an empty path made `/`.
      expect(
        isStudentMoveLink(
          Uri.parse('badabhai://student-move/?for=campus_candidate'),
        ),
        isTrue,
      );
    });

    test('cold start: go_router drops the host of an empty-path link', () {
      // `badabhai://student-move?for=x` launching a closed app reaches the
      // router as `/?for=x` (GoRouter._effectiveInitialLocation).
      expect(isStudentMoveLink(Uri.parse('/?for=campus_candidate')), isTrue);
      expect(isStudentMoveLink(Uri.parse('/?utm_source=sms')), isFalse);
    });

    test('path form: one segment', () {
      expect(
        isStudentMoveLink(Uri.parse('/student-move?for=campus_candidate')),
        isTrue,
      );
    });

    test('near-misses are not the link', () {
      expect(
        isStudentMoveLink(
          Uri.parse('/student-move-consent?for=campus_candidate'),
        ),
        isFalse,
        reason: 'the screen itself must never be captured again',
      );
      expect(isStudentMoveLink(Uri.parse('/student-move/x')), isFalse);
      expect(isStudentMoveLink(Uri.parse('badabhai://student-move/x')), isFalse);
      expect(isStudentMoveLink(Uri.parse('badabhai://i/abcdef012345')), isFalse);
      expect(isStudentMoveLink(Uri.parse('/jobs')), isFalse);
      expect(isStudentMoveLink(Uri.parse('/')), isFalse);
    });
  });

  group('StudentMoveKind.fromQuery mirrors the API', () {
    test('absent is the RVM student; each wire value is its kind', () {
      expect(StudentMoveKind.fromQuery(null), StudentMoveKind.rvmStudent);
      expect(
        StudentMoveKind.fromQuery('rvm_student'),
        StudentMoveKind.rvmStudent,
      );
      expect(
        StudentMoveKind.fromQuery('campus_candidate'),
        StudentMoveKind.campusCandidate,
      );
    });

    test('anything else names no kind', () {
      expect(StudentMoveKind.fromQuery(''), isNull);
      expect(StudentMoveKind.fromQuery('external'), isNull);
      expect(StudentMoveKind.fromQuery('CAMPUS_CANDIDATE'), isNull);
    });

    test('the screen location carries the kind', () {
      expect(
        studentMoveConsentLocation(StudentMoveKind.campusCandidate),
        '/student-move-consent?for=campus_candidate',
      );
    });
  });

  group('the router without the auth graph', () {
    late _FakeStudentMoveRepository repo;
    late InMemoryPendingStudentMoveStore store;

    setUp(() async {
      GoogleFonts.config.allowRuntimeFetching = false;
      await locator.reset();
      setupLocator(apiClient: MockApiClient());
      repo = _FakeStudentMoveRepository();
      await locator.unregister<StudentMoveRepository>();
      locator.registerLazySingleton<StudentMoveRepository>(() => repo);
      store = InMemoryPendingStudentMoveStore();
      locator.registerSingleton<PendingStudentMoveStore>(store);
    });
    tearDown(() async => locator.reset());

    Future<GoRouter> pumpApp(WidgetTester tester) async {
      _roomyView(tester);
      final GoRouter router = buildAppRouter();
      await tester.pumpWidget(
        MaterialApp.router(theme: AppTheme.light(), routerConfig: router),
      );
      await tester.pump();
      return router;
    }

    testWidgets('the link is remembered, and the shell opens it once', (
      WidgetTester tester,
    ) async {
      final GoRouter router = await pumpApp(tester);

      router.go('/student-move?for=campus_candidate');
      await _settleFrames(tester, 3);
      expect(await store.peek(), StudentMoveKind.campusCandidate);
      expect(find.byType(StudentMoveConsentScreen), findsNothing);

      router.go(Routes.profile);
      await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));
      expect(find.text('Campus profile move'), findsOneWidget);
      expect(repo.requested, contains(StudentMoveKind.campusCandidate));
      expect(await store.peek(), StudentMoveKind.campusCandidate,
          reason: 'remembered until he answers');

      await tester.tap(find.text('Not now'));
      await _pumpUntil(tester, find.byType(ProfileTabScreen));
      expect(find.byType(StudentMoveConsentScreen), findsNothing);
      expect(repo.accepted, isEmpty);
      expect(await store.peek(), isNull, reason: 'answered: forgotten');

      // Leave the shell and come back: nothing is left to open.
      router.go(Routes.invite);
      await _settleFrames(tester);
      router.go(Routes.profile);
      await _settleFrames(tester);
      expect(find.byType(StudentMoveConsentScreen), findsNothing);
    });

    testWidgets('a screen closed without an answer (app killed) asks again', (
      WidgetTester tester,
    ) async {
      final GoRouter router = await pumpApp(tester);
      router.go('/student-move?for=campus_candidate');
      await _settleFrames(tester, 3);
      router.go(Routes.profile);
      await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));

      // A go that replaces the stack never pops the screen, like a kill.
      router.go(Routes.invite);
      await _settleFrames(tester);
      expect(await store.peek(), StudentMoveKind.campusCandidate);

      router.go(Routes.profile);
      await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));
      expect(find.text('Campus profile move'), findsOneWidget);
    });

    testWidgets('back on the screen the shell opened forgets the kind', (
      WidgetTester tester,
    ) async {
      final GoRouter router = await pumpApp(tester);
      router.go('/student-move?for=campus_candidate');
      await _settleFrames(tester, 3);
      router.go(Routes.profile);
      await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));

      await tester.pageBack();
      await _pumpUntil(tester, find.byType(ProfileTabScreen));
      expect(await store.peek(), isNull);

      router.go(Routes.invite);
      await _settleFrames(tester);
      router.go(Routes.profile);
      await _settleFrames(tester);
      expect(find.byType(StudentMoveConsentScreen), findsNothing);
    });

    testWidgets('a second link of the other kind loads its own text', (
      WidgetTester tester,
    ) async {
      final GoRouter router = await pumpApp(tester);
      router.go('/student-move-consent?for=campus_candidate');
      await _pumpUntil(
        tester,
        find.text('Campus se BadaBhai mein aapki profile move karna'),
      );

      router.go('/student-move-consent?for=rvm_student');
      await _pumpUntil(
        tester,
        find.text('RVM Campus se BadaBhai mein aapki profile move karna'),
      );

      expect(find.text('Agree'), findsOneWidget);
      expect(repo.requested, <StudentMoveKind>[
        StudentMoveKind.campusCandidate,
        StudentMoveKind.rvmStudent,
      ]);
    });

    testWidgets('the linked notice does not call him an RVM student', (
      WidgetTester tester,
    ) async {
      repo.linkedAt = DateTime(2026, 12, 8);
      final GoRouter router = await pumpApp(tester);

      router.go(Routes.profile);
      await _pumpUntil(tester, find.text('Your Campus profile is now linked'));

      expect(find.textContaining('RVM'), findsNothing);
    });

    testWidgets('any other path under the link host opens no screen', (
      WidgetTester tester,
    ) async {
      final GoRouter router = await pumpApp(tester);

      router.go('badabhai://student-move/invite');
      await _settleFrames(tester, 3);

      expect(find.byType(InviteScreen), findsNothing);
      expect(await store.peek(), isNull);
    });

    testWidgets('with nothing remembered the shell opens nothing', (
      WidgetTester tester,
    ) async {
      final GoRouter router = await pumpApp(tester);

      router.go(Routes.profile);
      await _pumpUntil(tester, find.byType(ProfileTabScreen));
      await _settleFrames(tester);

      expect(find.byType(StudentMoveConsentScreen), findsNothing);
    });

    testWidgets('a kind the app does not know is not remembered', (
      WidgetTester tester,
    ) async {
      final GoRouter router = await pumpApp(tester);

      router.go('/student-move?for=external');
      await _settleFrames(tester, 3);

      expect(await store.peek(), isNull);
    });
  });

  group('the router with persistent auth', () {
    late _FakeStudentMoveRepository repo;
    late InMemoryPendingStudentMoveStore store;

    // The unlock row's caret blinks forever; freeze it (see auth_routing_test).
    setUpAll(() => BbPinView.debugDeterministicCaret = true);
    tearDownAll(() => BbPinView.debugDeterministicCaret = false);

    setUp(() async {
      // One document read and no retry timer, so the Résumé tab settles.
      ResumeCubit.documentPollMaxAttempts = 1;
      ResumeCubit.documentPollInterval = Duration.zero;
      GoogleFonts.config.allowRuntimeFetching = false;
      await locator.reset();
      setupLocator(apiClient: MockApiClient(), secureStore: FakeSecureStore());
      final SecureTokenStore tokens = locator<SecureTokenStore>();
      // A returning worker who finished onboarding: tokens and a PIN.
      await tokens.writeRefreshToken('remembered-refresh');
      await tokens.writeWorkerId('worker-7');
      await tokens.writePinSet(true);
      repo = _FakeStudentMoveRepository();
      await locator.unregister<StudentMoveRepository>();
      locator.registerLazySingleton<StudentMoveRepository>(() => repo);
      store = InMemoryPendingStudentMoveStore();
      await initAuthLocator(
        localeStore: LocaleStore(FakePrefs()),
        authApi: MockAuthApi(tokens),
        pendingStudentMove: store,
        persistentAuthEnabled: true,
      );
      await locator<AuthSessionManager>().bootstrap();
    });

    tearDown(() async {
      ResumeCubit.documentPollMaxAttempts = 6;
      ResumeCubit.documentPollInterval = const Duration(seconds: 2);
      await locator.reset();
    });

    testWidgets('a link that arrives before sign-in opens the screen after it', (
      WidgetTester tester,
    ) async {
      _roomyView(tester);
      await tester.pumpWidget(const BadaBhaiApp());
      await _pumpUntil(tester, find.text('PIN daalein'));

      GoRouter.of(
        tester.element(find.text('PIN daalein')),
      ).go('/student-move?for=campus_candidate');
      await _settleFrames(tester, 3);
      expect(find.text('PIN daalein'), findsOneWidget,
          reason: 'sign-in still comes first');
      expect(await store.peek(), StudentMoveKind.campusCandidate);

      await _enterPin(tester, '7416'); // any 4 digits — the mock accepts
      await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));

      expect(find.text('Campus profile move'), findsOneWidget);
      expect(repo.requested, contains(StudentMoveKind.campusCandidate));

      await tester.tap(find.text('Agree'));
      await _pumpUntil(tester, find.byType(ResumePreviewScreen));
      expect(repo.accepted, <String>['campus_candidate_v1']);
      expect(find.byType(StudentMoveConsentScreen), findsNothing);
      expect(await store.peek(), isNull, reason: 'answered: forgotten');
      await _settleFrames(tester);
    });

    for (final String link in <String>[
      'badabhai://student-move/?for=campus_candidate',
      'badabhai://student-move?for=campus_candidate',
    ]) {
      testWidgets('$link launching the closed app opens the screen after the '
          'PIN', (WidgetTester tester) async {
        tester.binding.platformDispatcher.defaultRouteNameTestValue = link;
        addTearDown(
          tester.binding.platformDispatcher.clearDefaultRouteNameTestValue,
        );
        _roomyView(tester);
        await tester.pumpWidget(const BadaBhaiApp());
        await _pumpUntil(tester, find.text('PIN daalein'));
        expect(await store.peek(), StudentMoveKind.campusCandidate);

        await _enterPin(tester, '7416');
        await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));

        expect(find.text('Campus profile move'), findsOneWidget);
        await tester.tap(find.text('Not now'));
        await _pumpUntil(tester, find.byType(ResumePreviewScreen));
        expect(await store.peek(), isNull);
        await _settleFrames(tester);
      });
    }

    testWidgets('a re-lock on the screen brings back the same kind after the '
        'PIN', (WidgetTester tester) async {
      _roomyView(tester);
      await tester.pumpWidget(const BadaBhaiApp());
      await _pumpUntil(tester, find.text('PIN daalein'));
      await _enterPin(tester, '7416');
      await _pumpUntil(tester, find.byType(ResumePreviewScreen));
      GoRouter.of(
        tester.element(find.byType(ResumePreviewScreen)),
      ).go('/student-move?for=campus_candidate');
      await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));

      await locator<AuthSessionManager>().relock();
      await _pumpUntil(tester, find.text('PIN daalein'));
      await _enterPin(tester, '7416');
      await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));

      expect(find.text('Campus profile move'), findsOneWidget);
      expect(find.text('RVM profile move'), findsNothing);
      await tester.tap(find.text('Agree'));
      await _settleFrames(tester);
      expect(repo.accepted, <String>['campus_candidate_v1']);
    });

    testWidgets('a signed-in worker goes straight to the screen', (
      WidgetTester tester,
    ) async {
      _roomyView(tester);
      await tester.pumpWidget(const BadaBhaiApp());
      await _pumpUntil(tester, find.text('PIN daalein'));
      await _enterPin(tester, '7416');
      await _pumpUntil(tester, find.byType(ResumePreviewScreen));

      GoRouter.of(
        tester.element(find.byType(ResumePreviewScreen)),
      ).go('/student-move?for=campus_candidate');
      await _pumpUntil(tester, find.byType(StudentMoveConsentScreen));

      expect(find.text('Campus profile move'), findsOneWidget);
      expect(await store.peek(), StudentMoveKind.campusCandidate,
          reason: 'remembered until he answers, in case the app is killed');

      await tester.tap(find.text('Not now'));
      await _settleFrames(tester);
      expect(find.byType(StudentMoveConsentScreen), findsNothing);
      expect(await store.peek(), isNull);
      await _settleFrames(tester);
    });

    testWidgets('a worker still onboarding keeps onboarding; the kind waits', (
      WidgetTester tester,
    ) async {
      _roomyView(tester);
      await tester.pumpWidget(const BadaBhaiApp());
      await _pumpUntil(tester, find.text('PIN daalein'));
      await _enterPin(tester, '7416');
      await _pumpUntil(tester, find.byType(ResumePreviewScreen));
      final GoRouter router = GoRouter.of(
        tester.element(find.byType(ResumePreviewScreen)),
      );
      // Back on an onboarding step: the redirect remembers it.
      router.go(Routes.consent);
      await _pumpUntil(tester, find.byType(ConsentScreen));
      expect(locator<AuthSessionManager>().onboardingLocation, Routes.consent);

      router.go('/student-move?for=campus_candidate');
      await _settleFrames(tester);

      expect(find.byType(ConsentScreen), findsOneWidget);
      expect(find.byType(StudentMoveConsentScreen), findsNothing);
      expect(await store.peek(), StudentMoveKind.campusCandidate);
    });
  });
}
