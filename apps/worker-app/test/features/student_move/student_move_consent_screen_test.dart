import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'package:badabhai_worker_app/core/api/api_models.dart';
import 'package:badabhai_worker_app/core/theme/app_theme.dart';
import 'package:badabhai_worker_app/features/student_move/domain/student_move_repository.dart';
import 'package:badabhai_worker_app/features/student_move/presentation/student_move_consent_screen.dart';

class _FakeStudentMoveRepository implements StudentMoveRepository {
  _FakeStudentMoveRepository(StudentMoveConsentState state) : _state = state;

  final List<String> accepted = <String>[];

  StudentMoveConsentState _state;

  @override
  Future<StudentMoveConsentState> state() async => _state;

  @override
  Future<void> accept(String textVersion) async {
    accepted.add(textVersion);
    _state = StudentMoveConsentState(
      textVersion: textVersion,
      consent: StudentMoveConsent(
        textVersion: textVersion,
        acceptedAt: DateTime(2026, 12, 4),
      ),
      linkedAt: _state.linkedAt,
    );
  }
}

StudentMoveConsentState _pending() => const StudentMoveConsentState(
  textVersion: 'student_move_v1',
  consent: null,
  linkedAt: null,
);

Future<void> _pump(WidgetTester tester, _FakeStudentMoveRepository repo) async {
  tester.view.physicalSize = const Size(900, 1900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final GoRouter router = GoRouter(
    initialLocation: '/student-move-consent',
    routes: <RouteBase>[
      GoRoute(
        path: '/student-move-consent',
        builder: (_, __) => StudentMoveConsentScreen(repository: repo),
      ),
      GoRoute(
        path: '/jobs',
        builder: (_, __) => const Scaffold(body: Text('JOBS')),
      ),
    ],
  );
  await tester.pumpWidget(
    MaterialApp.router(theme: AppTheme.light(), routerConfig: router),
  );
  await tester.pump(); // resolve the state fetch
}

void main() {
  testWidgets(
    'the consent screen names what moves and offers Agree / Not now',
    (WidgetTester tester) async {
      await _pump(tester, _FakeStudentMoveRepository(_pending()));

      expect(
        find.textContaining('RVM Campus se BadaBhai mein'),
        findsOneWidget,
      );
      expect(find.text('Agree'), findsOneWidget);
      expect(find.text('Not now'), findsOneWidget);
      expect(find.textContaining('AI résumé'), findsOneWidget);
      expect(find.text('Text version: student_move_v1'), findsOneWidget);
    },
  );

  testWidgets('Agree writes the consent with the current text version', (
    WidgetTester tester,
  ) async {
    final _FakeStudentMoveRepository repo = _FakeStudentMoveRepository(
      _pending(),
    );
    await _pump(tester, repo);

    await tester.tap(find.text('Agree'));
    await tester.pumpAndSettle();

    expect(repo.accepted, <String>['student_move_v1']);
  });

  testWidgets('Not now writes nothing', (WidgetTester tester) async {
    final _FakeStudentMoveRepository repo = _FakeStudentMoveRepository(
      _pending(),
    );
    await _pump(tester, repo);

    await tester.tap(find.text('Not now'));
    await tester.pumpAndSettle();

    expect(repo.accepted, isEmpty);
  });

  testWidgets('an already-consented worker sees the recorded state', (
    WidgetTester tester,
  ) async {
    await _pump(
      tester,
      _FakeStudentMoveRepository(
        StudentMoveConsentState(
          textVersion: 'student_move_v1',
          consent: StudentMoveConsent(
            textVersion: 'student_move_v1',
            acceptedAt: DateTime(2026, 12, 4),
          ),
          linkedAt: DateTime(2026, 12, 5),
        ),
      ),
    );

    expect(find.text('Aapki consent darj hai'), findsOneWidget);
    expect(find.text('Agree'), findsNothing);
  });
}
