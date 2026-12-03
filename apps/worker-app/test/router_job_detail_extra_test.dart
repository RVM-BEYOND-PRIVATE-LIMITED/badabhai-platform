// #380 / #3120 — `/jobs/detail/:jobId` must work when it is reached WITHOUT
// the tapped row's `JobDetail` riding along as `extra`.
//
// The route is PATH-addressable and `extra` is in-memory only (go_router never
// serializes it), so a deep link, a notification tap, or state restoration lands
// on `/jobs/detail/<id>` with `extra == null`. The builder used to do
// `s.extra! as JobDetail`, which threw "Null check operator used on a null
// value" and red-screened; the first fix bounced to the feed, which made a job
// link impossible. The route now seeds a path-only placeholder and the screen
// fetches `GET /jobs/:jobId`, resolving the worker's decision before drawing
// the Apply bar.
//
// These tests drive the REAL app router (`buildAppRouter`), so they exercise the
// production route table — not a stand-in harness. Auth is deliberately NOT
// wired, which makes the auth redirect inert (see `_maybeAuth` in router.dart)
// and leaves the job-detail route as the only redirect in play.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:google_fonts/google_fonts.dart';

import 'package:badabhai_worker_app/core/api/mock_api_client.dart';
import 'package:badabhai_worker_app/core/di/locator.dart';
import 'package:badabhai_worker_app/core/session/session_repository.dart';
import 'package:badabhai_worker_app/features/swipe/domain/job_detail.dart';
import 'package:badabhai_worker_app/features/swipe/presentation/job_detail_screen.dart';
import 'package:badabhai_worker_app/router.dart';

/// Mounts the real router and returns it so a test can drive `go(...)` with and
/// without `extra` (a plain `context.go` from a widget cannot express "no extra"
/// as precisely).
Future<GoRouter> _pumpApp(WidgetTester tester) async {
  final GoRouter router = buildAppRouter();
  await tester.pumpWidget(MaterialApp.router(routerConfig: router));
  await tester.pump();
  return router;
}

void main() {
  setUp(() async {
    GoogleFonts.config.allowRuntimeFetching = false;
    await locator.reset();
    setupLocator(apiClient: MockApiClient());
  });

  testWidgets(
      'path-only navigation to /jobs/detail/:jobId opens the job and fetches '
      'it by id (#380 / #3120)', (WidgetTester tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);

    final GoRouter router = await _pumpApp(tester);
    // A path-only link arrives with a signed-in session in the real app; the
    // mock job-detail read is worker-scoped and needs the bearer.
    locator<SessionRepository>().setWorker(
      phone: '+910000000000',
      workerId: 'worker-1',
      sessionToken: 'test-token',
    );

    // Exactly what a deep link / notification tap / restored session produces:
    // the path, no `extra`. Before #380 this threw inside the route builder.
    router.go('${Routes.jobDetail}/mock-job-0001');
    await tester.pump();
    // The detail fetch (300ms mock latency) + the decision read (300ms) run in
    // sequence; pump in slices so each newly-scheduled timer fires.
    for (int i = 0; i < 6; i++) {
      await tester.pump(const Duration(milliseconds: 250));
    }

    expect(tester.takeException(), isNull,
        reason: 'an extra-less job-detail navigation must never throw');
    expect(find.byType(JobDetailScreen), findsOneWidget,
        reason: 'a path-only link lands on the job, not the feed');
    // The real wire title rendered after the fetch (never the empty placeholder).
    expect(find.text('CNC Operator'), findsWidgets);
  });

  testWidgets('a navigation carrying a real JobDetail still opens the detail '
      'screen (#380 regression guard)', (WidgetTester tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);

    final GoRouter router = await _pumpApp(tester);

    // The two production call-sites (feed row + applied row) always pass a
    // typed JobDetail — the guard must not break them.
    router.go(
      '${Routes.jobDetail}/job-abc',
      extra: const JobDetail(jobId: 'job-abc', title: 'CNC Operator'),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    expect(tester.takeException(), isNull);
    expect(find.byType(JobDetailScreen), findsOneWidget);
  });
}
