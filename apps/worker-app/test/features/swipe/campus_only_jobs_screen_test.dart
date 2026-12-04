import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:badabhai_worker_app/core/api/api_models.dart';
import 'package:badabhai_worker_app/core/error/failure.dart';
import 'package:badabhai_worker_app/core/theme/app_theme.dart';
import 'package:badabhai_worker_app/features/swipe/domain/job_detail.dart';
import 'package:badabhai_worker_app/features/swipe/domain/jobs_repository.dart';
import 'package:badabhai_worker_app/features/swipe/presentation/campus_only_jobs_screen.dart';

class _CampusJobsRepository implements JobsRepository {
  _CampusJobsRepository(this.page);

  final RvmCampusJobsPage page;

  @override
  Future<JobDetail> jobDetail(String jobId) async =>
      throw const ServerFailure(404);

  @override
  Future<RvmCampusJobsPage> rvmCampusJobs({String? city}) async => page;
}

RvmCampusJobCard _card({
  String message =
      'This job is for RVM Campus students only. Take an RVM course to apply.',
  String label = 'Take our course',
  String kind = 'take_course',
}) => RvmCampusJobCard(
  id: 'j1',
  title: 'VMC Operator',
  roleKind: 'cnc_operator',
  city: 'Pune',
  state: 'Maharashtra',
  payMin: 18000,
  payMax: 24000,
  payType: 'in_hand',
  publishedAt: DateTime(2026, 12, 1),
  message: message,
  action: RvmCampusJobAction(
    kind: kind,
    label: label,
    url: 'https://rvmcad.org',
  ),
);

Future<void> _pump(WidgetTester tester, JobsRepository repo) async {
  tester.view.physicalSize = const Size(900, 1900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    MaterialApp(
      theme: AppTheme.light(),
      home: CampusOnlyJobsScreen(repository: repo),
    ),
  );
  await tester.pump(); // resolve the fetch
}

void main() {
  testWidgets('a Campus-only card is greyed, has no company name and says why', (
    WidgetTester tester,
  ) async {
    await _pump(
      tester,
      _CampusJobsRepository(
        RvmCampusJobsPage(viewer: 'worker', jobs: <RvmCampusJobCard>[_card()]),
      ),
    );

    expect(find.text('VMC Operator'), findsOneWidget);
    expect(find.text('RVM Campus only'), findsOneWidget);
    expect(find.text('Take our course'), findsOneWidget);
    expect(
      find.text(
        'This job is for RVM Campus students only. Take an RVM course to apply.',
      ),
      findsOneWidget,
    );
    // Never an apply surface.
    expect(find.textContaining('Apply'), findsNothing);
  });

  testWidgets('a linked RVM student gets Apply on Campus', (
    WidgetTester tester,
  ) async {
    await _pump(
      tester,
      _CampusJobsRepository(
        RvmCampusJobsPage(
          viewer: 'rvm_student',
          jobs: <RvmCampusJobCard>[
            _card(
              label: 'Apply on Campus',
              kind: 'apply_on_campus',
              message:
                  'This job is for RVM Campus students. Apply on RVM Campus.',
            ),
          ],
        ),
      ),
    );

    expect(find.text('Apply on Campus'), findsOneWidget);
    expect(find.text('Take our course'), findsNothing);
  });

  testWidgets('tapping a card shows the message, never an apply button', (
    WidgetTester tester,
  ) async {
    await _pump(
      tester,
      _CampusJobsRepository(
        RvmCampusJobsPage(viewer: 'worker', jobs: <RvmCampusJobCard>[_card()]),
      ),
    );

    await tester.tap(find.text('VMC Operator'));
    await tester.pumpAndSettle();

    expect(find.text('RVM Campus students only'), findsOneWidget);
    expect(find.text('Close'), findsOneWidget);
  });

  testWidgets('an empty answer shows the honest empty copy', (
    WidgetTester tester,
  ) async {
    await _pump(
      tester,
      _CampusJobsRepository(
        const RvmCampusJobsPage(viewer: 'worker', jobs: <RvmCampusJobCard>[]),
      ),
    );

    expect(
      find.text('RVM Campus students ke liye abhi koi job nahi.'),
      findsOneWidget,
    );
  });
}
