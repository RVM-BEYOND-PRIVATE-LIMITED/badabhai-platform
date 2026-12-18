import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:mocktail/mocktail.dart';

import 'package:badabhai_worker_app/core/api/api_models.dart';
import 'package:badabhai_worker_app/core/di/locator.dart';
import 'package:badabhai_worker_app/core/error/failure.dart';
import 'package:badabhai_worker_app/core/theme/app_theme.dart';
import 'package:badabhai_worker_app/core/util/date_label.dart';
import 'package:badabhai_worker_app/features/applications/domain/applications_repository.dart';
import 'package:badabhai_worker_app/features/applications/presentation/applied_jobs_screen.dart';
import 'package:badabhai_worker_app/features/applications/presentation/cubit/applications_cubit.dart';
import 'package:badabhai_worker_app/features/applications/presentation/online_interview_screen.dart';
import 'package:badabhai_worker_app/features/applications/presentation/widgets/online_interview_card.dart';
import 'package:badabhai_worker_app/router.dart';

class MockApplicationsRepository extends Mock
    implements ApplicationsRepository {}

WorkerOnlineInterview _interview({
  String status = 'scheduled',
  String? meetingUrl = 'https://meet.google.com/abc-defg-hij',
  String? recordingStatus,
  String? recordingUrl,
}) => WorkerOnlineInterview(
  id: 'iv1',
  status: status,
  interviewAt: DateTime(2026, 12, 30, 15, 30),
  durationMinutes: 45,
  meetingUrl: meetingUrl,
  recordingStatus: recordingStatus,
  recordingUrl: recordingUrl,
);

AppliedJob _campusJob({String applicationId = 'app-1'}) => AppliedJob(
  applicationId: applicationId,
  jobId: 'job-1',
  tradeKey: 'vmc_operator',
  title: 'VMC Operator (Campus)',
  city: 'Pune',
  area: null,
  action: 'applied',
  reason: null,
  sourceSurface: 'other',
  rank: null,
  createdAt: DateTime(2026, 12, 1),
  updatedAt: DateTime(2026, 12, 1),
  via: 'campus',
);

Future<MockApplicationsRepository> _wire({
  OnlineInterviewRead? read,
  List<AppliedJob>? jobs,
  Object? error,
}) async {
  await locator.reset();
  final MockApplicationsRepository repo = MockApplicationsRepository();
  when(() => repo.onlineInterview(any())).thenAnswer((_) async {
    if (error != null) throw error;
    return read ?? const OnlineInterviewRead.hidden();
  });
  if (jobs != null) {
    when(() => repo.appliedJobs()).thenAnswer((_) async => jobs);
  }
  locator.registerLazySingleton<ApplicationsRepository>(() => repo);
  return repo;
}

Future<void> _pumpSection(
  WidgetTester tester, {
  OnlineInterviewLinkOpener? opener,
  VoidCallback? onOpenDetails,
}) async {
  GoogleFonts.config.allowRuntimeFetching = false;
  await tester.pumpWidget(
    MaterialApp(
      theme: AppTheme.light(),
      home: Scaffold(
        body: SingleChildScrollView(
          child: OnlineInterviewSection(
            applicationId: 'app-1',
            openLink: opener,
            onOpenDetails: onOpenDetails,
          ),
        ),
      ),
    ),
  );
  await tester.pump();
  await tester.pump();
}

Future<void> _pumpApplied(
  WidgetTester tester, {
  ApplicationLink? openLink,
}) async {
  GoogleFonts.config.allowRuntimeFetching = false;
  tester.view.physicalSize = const Size(900, 1900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final GoRouter router = GoRouter(
    initialLocation: Routes.appliedJobs,
    routes: <RouteBase>[
      GoRoute(
        path: Routes.appliedJobs,
        builder: (_, __) => AppliedJobsScreen(openLink: openLink),
        routes: <RouteBase>[
          GoRoute(
            path: 'interview/:applicationId',
            builder: (_, GoRouterState s) => OnlineInterviewScreen(
              applicationId: s.pathParameters['applicationId']!,
              openLink: openLink,
            ),
          ),
        ],
      ),
    ],
  );
  await tester.pumpWidget(
    MaterialApp.router(theme: AppTheme.light(), routerConfig: router),
  );
  await tester.pump();
  await tester.pump();
}

typedef ApplicationLink = OnlineInterviewLinkOpener;

void main() {
  tearDown(() async => locator.reset());

  group('WorkerOnlineInterview model', () {
    test('AppliedJob reads application_id and defaults it when absent', () {
      expect(
        AppliedJob.fromJson(<String, dynamic>{
          'application_id': 'app-42',
          'job_id': 'j1',
          'title': 'CNC',
        }).applicationId,
        'app-42',
      );
      expect(
        AppliedJob.fromJson(<String, dynamic>{'job_id': 'j1'}).applicationId,
        '',
      );
    });

    test('parses the worker view and not a scheduled_at or scheduled_by', () {
      final WorkerOnlineInterview iv =
          WorkerOnlineInterview.fromJson(<String, dynamic>{
            'id': 'iv1',
            'status': 'scheduled',
            'interview_at': '2026-12-30T15:30:00+05:30',
            'duration_minutes': 45,
            'meeting_url': 'https://meet.google.com/abc-defg-hij',
            'recording_status': 'available',
            'recording_url': 'https://drive.google.com/file/d/rec/view',
          });
      expect(iv.isScheduled, isTrue);
      expect(iv.interviewAt, isNotNull);
      expect(iv.durationMinutes, 45);
      expect(iv.hasRecording, isTrue);
    });

    test('recording link needs status available and a non-empty URL', () {
      expect(_interview(recordingStatus: 'available').hasRecording, isFalse);
      expect(
        _interview(
          recordingStatus: 'processing',
          recordingUrl: 'https://x.test/r',
        ).hasRecording,
        isFalse,
      );
      expect(
        _interview(
          recordingStatus: 'available',
          recordingUrl: 'https://x.test/r',
        ).hasRecording,
        isTrue,
      );
    });
  });

  group('OnlineInterviewSection', () {
    testWidgets(
      'scheduled: shows time, duration and both links; opens HTTPS URLs',
      (WidgetTester tester) async {
        await _wire(
          read: OnlineInterviewRead.found(
            _interview(
              recordingStatus: 'available',
              recordingUrl: 'https://drive.google.com/file/d/rec/view',
            ),
          ),
        );
        final List<Uri> opened = <Uri>[];
        await _pumpSection(
          tester,
          opener: (Uri uri) async {
            opened.add(uri);
            return true;
          },
        );

        expect(
          find.text(dateTimeLabel(DateTime(2026, 12, 30, 15, 30))),
          findsOneWidget,
        );
        expect(find.text('45 min'), findsOneWidget);
        expect(find.text('Join Google Meet'), findsOneWidget);
        expect(find.text('Recording dekhein'), findsOneWidget);

        await tester.tap(find.text('Join Google Meet'));
        await tester.pump();
        expect(opened, <Uri>[
          Uri.parse('https://meet.google.com/abc-defg-hij'),
        ]);

        await tester.tap(find.text('Recording dekhein'));
        await tester.pump();
        expect(
          opened.last,
          Uri.parse('https://drive.google.com/file/d/rec/view'),
        );
      },
    );

    testWidgets('scheduled with no Meet link has no Join button', (
      WidgetTester tester,
    ) async {
      await _wire(
        read: OnlineInterviewRead.found(_interview(meetingUrl: null)),
      );
      await _pumpSection(tester);
      expect(find.text('Online interview cancelled.'), findsNothing);
      expect(find.text('Join Google Meet'), findsNothing);
      expect(
        find.text(dateTimeLabel(DateTime(2026, 12, 30, 15, 30))),
        findsOneWidget,
      );
    });

    testWidgets(
      'cancelled: says cancelled and never shows Join even if a URL is present',
      (WidgetTester tester) async {
        await _wire(
          read: OnlineInterviewRead.found(_interview(status: 'cancelled')),
        );
        await _pumpSection(tester);
        expect(find.text('Online interview cancelled.'), findsOneWidget);
        expect(find.text('Join Google Meet'), findsNothing);
      },
    );

    testWidgets('404 hides the whole section', (WidgetTester tester) async {
      await _wire(read: const OnlineInterviewRead.hidden());
      await _pumpSection(tester);
      expect(find.textContaining('Online interview'), findsNothing);
      expect(find.text('Join Google Meet'), findsNothing);
    });

    testWidgets('200 interview null says none is scheduled yet', (
      WidgetTester tester,
    ) async {
      await _wire(read: const OnlineInterviewRead.none());
      await _pumpSection(tester);
      expect(
        find.text('Online interview abhi schedule nahi hui.'),
        findsOneWidget,
      );
      expect(find.text('Join Google Meet'), findsNothing);
    });

    testWidgets('non-404 failure offers Try again and refetches', (
      WidgetTester tester,
    ) async {
      final MockApplicationsRepository repo = await _wire(
        error: const NetworkFailure(),
      );
      await _pumpSection(tester);
      expect(
        find.text('Online interview details load nahi hui.'),
        findsOneWidget,
      );

      when(
        () => repo.onlineInterview('app-1'),
      ).thenAnswer((_) async => OnlineInterviewRead.found(_interview()));
      await tester.tap(find.text('Try again'));
      await tester.pump();
      await tester.pump();
      expect(
        find.text(dateTimeLabel(DateTime(2026, 12, 30, 15, 30))),
        findsOneWidget,
      );
    });

    testWidgets('does not cache: remounting fetches again', (
      WidgetTester tester,
    ) async {
      final MockApplicationsRepository repo = await _wire(
        read: OnlineInterviewRead.found(_interview()),
      );
      await _pumpSection(tester);
      expect(find.text('45 min'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      await _pumpSection(tester);
      verify(() => repo.onlineInterview('app-1')).called(2);
    });

    testWidgets('unsafe non-https link is treated as absent', (
      WidgetTester tester,
    ) async {
      await _wire(
        read: OnlineInterviewRead.found(
          _interview(meetingUrl: 'javascript:alert(1)'),
        ),
      );
      await _pumpSection(tester);
      expect(find.text('Join Google Meet'), findsNothing);
      expect(safeInterviewUrl('javascript:alert(1)'), isNull);
      expect(safeInterviewUrl(null), isNull);
      expect(
        safeInterviewUrl('https://meet.google.com/abc-defg-hij'),
        Uri.parse('https://meet.google.com/abc-defg-hij'),
      );
    });
  });

  group('Applied jobs + online interview route', () {
    testWidgets(
      'only a Campus application with an application id fetches the interview',
      (WidgetTester tester) async {
        final MockApplicationsRepository repo = await _wire(
          jobs: <AppliedJob>[
            _campusJob(),
            AppliedJob(
              jobId: 'app-row',
              tradeKey: 'welder',
              title: 'Welder',
              city: 'Pune',
              area: null,
              action: 'applied',
              reason: null,
              sourceSurface: 'feed',
              rank: 1,
              createdAt: DateTime(2026, 12, 1),
              updatedAt: DateTime(2026, 12, 1),
            ),
          ],
          read: OnlineInterviewRead.found(_interview()),
        );
        locator.registerFactory<ApplicationsCubit>(
          () => ApplicationsCubit(repo),
        );
        await _pumpApplied(tester);

        expect(find.text('45 min'), findsOneWidget);
        verify(() => repo.onlineInterview('app-1')).called(1);
        verifyNever(() => repo.onlineInterview(''));
      },
    );

    testWidgets('the chevron opens the full-screen online-interview route', (
      WidgetTester tester,
    ) async {
      final MockApplicationsRepository repo = await _wire(
        jobs: <AppliedJob>[_campusJob()],
        read: OnlineInterviewRead.found(_interview()),
      );
      locator.registerFactory<ApplicationsCubit>(() => ApplicationsCubit(repo));
      final List<Uri> opened = <Uri>[];
      await _pumpApplied(
        tester,
        openLink: (Uri u) async {
          opened.add(u);
          return true;
        },
      );

      await tester.tap(find.byTooltip('Open online interview'));
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      // The screen refetches (no cache) and renders the same interview.
      expect(find.text('45 min'), findsOneWidget);
      verify(() => repo.onlineInterview('app-1')).called(2);

      await tester.tap(find.text('Join Google Meet'));
      await tester.pump();
      expect(opened, <Uri>[Uri.parse('https://meet.google.com/abc-defg-hij')]);
    });
  });
}
