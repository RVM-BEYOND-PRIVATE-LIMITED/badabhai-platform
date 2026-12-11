// #3196 — Campus's job link (`https://payer.badabhai.ai/j/<posting id>`) opens
// the job detail in the worker app, after sign-in if needed. Driven through the
// REAL router: the parser, the root redirect and the home shell.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:google_fonts/google_fonts.dart';

import 'package:badabhai_worker_app/app.dart';
import 'package:badabhai_worker_app/core/api/mock_api_client.dart';
import 'package:badabhai_worker_app/core/auth/locale_store.dart';
import 'package:badabhai_worker_app/core/auth/mock_auth_api.dart';
import 'package:badabhai_worker_app/core/auth/secure_token_store.dart';
import 'package:badabhai_worker_app/core/di/locator.dart';
import 'package:badabhai_worker_app/features/auth/domain/auth_session_manager.dart';
import 'package:badabhai_worker_app/features/auth/presentation/widgets/bb_pin_keypad.dart';
import 'package:badabhai_worker_app/features/auth/presentation/widgets/bb_pin_view.dart';
import 'package:badabhai_worker_app/features/resume/presentation/cubit/resume_cubit.dart';
import 'package:badabhai_worker_app/features/resume/presentation/resume_preview_screen.dart';
import 'package:badabhai_worker_app/features/swipe/data/pending_job_link_store.dart';
import 'package:badabhai_worker_app/features/swipe/presentation/job_detail_screen.dart';
import 'package:badabhai_worker_app/core/theme/app_theme.dart';
import 'package:badabhai_worker_app/router.dart';

import 'core/auth/fakes.dart';

const String _jobId = '11111111-1111-4111-8111-111111111111';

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
  group('jobIdFromUri — both link shapes, nothing else', () {
    test('App Link path: /j/<id>', () {
      expect(
        jobIdFromUri(Uri.parse('https://payer.badabhai.ai/j/$_jobId')),
        _jobId,
      );
    });

    test('custom scheme: the host carries the j', () {
      expect(jobIdFromUri(Uri.parse('badabhai://j/$_jobId')), _jobId);
    });

    test('near-misses are not a job link', () {
      expect(jobIdFromUri(Uri.parse('/jobs/detail/$_jobId')), isNull);
      expect(jobIdFromUri(Uri.parse('https://payer.badabhai.ai/j')), isNull);
      expect(jobIdFromUri(Uri.parse('badabhai://i/abcdef012345')), isNull);
      expect(jobIdFromUri(Uri.parse('/')), isNull);
    });

    test('the detail location is nested under the Jobs branch', () {
      expect(jobDetailLocation(_jobId), '/jobs/detail/$_jobId');
    });
  });

  group('isWellFormedJobId', () {
    test('a UUID is a job; anything else is not', () {
      expect(isWellFormedJobId(_jobId), isTrue);
      for (final String bad in <String>[
        '',
        'mock-job-0001',
        '1',
        '${_jobId}x',
        '  ',
      ]) {
        expect(isWellFormedJobId(bad), isFalse, reason: bad);
      }
    });
  });

  group('the store', () {
    test('captures only a well-formed id and clears once', () async {
      final InMemoryPendingJobLinkStore store = InMemoryPendingJobLinkStore();
      await store.capture('not-a-job');
      expect(await store.peek(), isNull);

      await store.capture(_jobId);
      expect(await store.peek(), _jobId);
      await store.clear();
      expect(await store.peek(), isNull);
    });
  });

  group('the router with persistent auth', () {
    late InMemoryPendingJobLinkStore store;

    setUpAll(() => BbPinView.debugDeterministicCaret = true);
    tearDownAll(() => BbPinView.debugDeterministicCaret = false);

    setUp(() async {
      ResumeCubit.documentPollMaxAttempts = 1;
      ResumeCubit.documentPollInterval = Duration.zero;
      GoogleFonts.config.allowRuntimeFetching = false;
      await locator.reset();
      setupLocator(apiClient: MockApiClient(), secureStore: FakeSecureStore());
      final SecureTokenStore tokens = locator<SecureTokenStore>();
      await tokens.writeRefreshToken('remembered-refresh');
      await tokens.writeWorkerId('worker-7');
      await tokens.writePinSet(true);
      store = InMemoryPendingJobLinkStore();
      await initAuthLocator(
        localeStore: LocaleStore(FakePrefs()),
        authApi: MockAuthApi(tokens),
        pendingJobLink: store,
        persistentAuthEnabled: true,
      );
      await locator<AuthSessionManager>().bootstrap();
    });

    tearDown(() async {
      ResumeCubit.documentPollMaxAttempts = 6;
      ResumeCubit.documentPollInterval = const Duration(seconds: 2);
      await locator.reset();
    });

    testWidgets(
      'a link that arrives before sign-in opens the job after the PIN',
      (WidgetTester tester) async {
        _roomyView(tester);
        await tester.pumpWidget(const BadaBhaiApp());
        await _pumpUntil(tester, find.text('PIN daalein'));

        GoRouter.of(
          tester.element(find.text('PIN daalein')),
        ).go('badabhai://j/$_jobId');
        await _settleFrames(tester, 3);
        expect(
          find.text('PIN daalein'),
          findsOneWidget,
          reason: 'sign-in still comes first',
        );
        expect(await store.peek(), _jobId);

        await _enterPin(tester, '7416');
        await _pumpUntil(tester, find.byType(JobDetailScreen));
        expect(await store.peek(), isNull, reason: 'opened once: forgotten');
        await _settleFrames(tester);
      },
    );

    testWidgets('a signed-in worker goes straight to the job', (
      WidgetTester tester,
    ) async {
      _roomyView(tester);
      await tester.pumpWidget(const BadaBhaiApp());
      await _pumpUntil(tester, find.text('PIN daalein'));
      await _enterPin(tester, '7416');
      await _pumpUntil(tester, find.byType(ResumePreviewScreen));

      GoRouter.of(
        tester.element(find.byType(ResumePreviewScreen)),
      ).go('https://payer.badabhai.ai/j/$_jobId');
      await _pumpUntil(tester, find.byType(JobDetailScreen));
      expect(
        await store.peek(),
        isNull,
        reason: 'a signed-in arrival goes straight there',
      );
      await _settleFrames(tester);
    });

    testWidgets('a malformed id opens nothing and is not remembered', (
      WidgetTester tester,
    ) async {
      _roomyView(tester);
      await tester.pumpWidget(const BadaBhaiApp());
      await _pumpUntil(tester, find.text('PIN daalein'));

      GoRouter.of(
        tester.element(find.text('PIN daalein')),
      ).go('https://payer.badabhai.ai/j/not-a-job');
      await _settleFrames(tester, 3);

      expect(find.byType(JobDetailScreen), findsNothing);
      expect(await store.peek(), isNull);
    });
  });
}
