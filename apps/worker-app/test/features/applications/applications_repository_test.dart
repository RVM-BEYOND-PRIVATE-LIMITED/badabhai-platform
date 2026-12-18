import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:badabhai_worker_app/core/api/api_client.dart';
import 'package:badabhai_worker_app/core/error/failure.dart';
import 'package:badabhai_worker_app/core/session/session_repository.dart';
import 'package:badabhai_worker_app/features/applications/data/applications_repository_impl.dart';

SessionRepository _session({String? token = 'tok'}) {
  final SessionRepository s = SessionRepository();
  if (token != null) {
    s.setWorker(phone: '+910000000000', workerId: 'w1', sessionToken: token);
  }
  return s;
}

ApplicationsRepositoryImpl _repo(MockClient client, {String? token = 'tok'}) =>
    ApplicationsRepositoryImpl(
      ApiClient(baseUrl: 'http://test', client: client),
      _session(token: token),
    );

Map<String, dynamic> _row({
  String applicationId = 'app-1',
  required String jobId,
  required String action,
  String? area = 'Pimpri',
  String? reason,
  Object? rank = 1,
}) =>
    <String, dynamic>{
      'application_id': applicationId,
      'job_id': jobId,
      'trade_key': 'cnc_operator',
      'title': 'CNC Operator',
      'city': 'Pune',
      'area': area,
      'action': action,
      'reason': reason,
      'source_surface': 'feed',
      'rank': rank,
      'created_at': '2026-06-01T10:00:00.000Z',
      'updated_at': '2026-06-01T10:00:00.000Z',
    };

void main() {
  test(
      'GETs /workers/me/applications with the bearer; drops skips; keeps nullables',
      () async {
    late http.Request captured;
    final ApplicationsRepositoryImpl repo =
        _repo(MockClient((http.Request req) async {
      captured = req;
      return http.Response(
        jsonEncode(<String, dynamic>{
          'worker_id': 'w1',
          'applications': <Map<String, dynamic>>[
            _row(jobId: 'a1', action: 'applied'),
            _row(jobId: 's1', action: 'skipped', reason: 'too_far'), // dropped
            _row(
                jobId: 'a2',
                action: 'applied',
                area: null,
                reason: null,
                rank: null), // nullables
          ],
        }),
        200,
      );
    }));

    final List<dynamic> result = await repo.appliedJobs();

    // Worker-scoped GET, token-derived (no workerId param), bearer attached.
    expect(captured.method, 'GET');
    expect(captured.url.path, '/workers/me/applications');
    expect(captured.url.queryParameters, isEmpty); // no filter params
    expect(captured.headers['authorization'], 'Bearer tok');

    // The mixed list filters to apply-only, preserving API (oldest-first) order.
    expect(result.map((dynamic a) => a.jobId).toList(), <String>['a1', 'a2']);
    // First row has area/reason... ; second exercises the nullables.
    expect(result.first.applicationId, 'app-1');
    expect(result.first.area, 'Pimpri');
    expect(result[1].area, isNull);
    expect(result[1].reason, isNull);
    expect(result[1].rank, isNull);
  });

  test('no session token fails closed with UnauthorizedFailure', () {
    final ApplicationsRepositoryImpl repo = _repo(
      MockClient((http.Request req) async => http.Response('{}', 200)),
      token: null,
    );
    expect(repo.appliedJobs(), throwsA(isA<UnauthorizedFailure>()));
  });

  test('a transport drop maps to a Failure (not a raw exception)', () {
    final ApplicationsRepositoryImpl repo =
        _repo(MockClient((http.Request req) async {
      throw Exception('no network');
    }));
    expect(repo.appliedJobs(), throwsA(isA<Failure>()));
  });

  test('missing applications array -> empty list', () async {
    final ApplicationsRepositoryImpl repo = _repo(MockClient(
        (http.Request req) async =>
            http.Response(jsonEncode(<String, dynamic>{'worker_id': 'w1'}), 200)));
    expect(await repo.appliedJobs(), isEmpty);
  });

  test('decisionFor returns the recorded action for one job (applied/skipped)',
      () async {
    final ApplicationsRepositoryImpl repo = _repo(MockClient(
        (http.Request req) async => http.Response(
              jsonEncode(<String, dynamic>{
                'worker_id': 'w1',
                'applications': <Map<String, dynamic>>[
                  _row(jobId: 'a1', action: 'applied'),
                  _row(jobId: 's1', action: 'skipped', reason: 'too_far'),
                ],
              }),
              200,
            )));

    // Unfiltered on purpose: the CTA gate needs to know an APPLY, and a skip is
    // still a recorded decision (the caller renders only `applied` as status).
    expect(await repo.decisionFor('a1'), 'applied');
    expect(await repo.decisionFor('s1'), 'skipped');
    expect(await repo.decisionFor('never-seen'), isNull);
  });

  test('decisionFor without a session token fails closed', () {
    final ApplicationsRepositoryImpl repo = _repo(
      MockClient((http.Request req) async => http.Response('{}', 200)),
      token: null,
    );
    expect(repo.decisionFor('a1'), throwsA(isA<UnauthorizedFailure>()));
  });

  test('onlineInterview: GETs the worker route with the application id and bearer',
      () async {
    late http.Request captured;
    final ApplicationsRepositoryImpl repo =
        _repo(MockClient((http.Request req) async {
      captured = req;
      return http.Response(
        jsonEncode(<String, dynamic>{
          'interview': <String, dynamic>{
            'id': 'iv1',
            'status': 'scheduled',
            'interview_at': '2026-12-30T15:30:00+05:30',
            'duration_minutes': 45,
            'meeting_url': 'https://meet.google.com/abc-defg-hij',
            'recording_status': 'available',
            'recording_url': 'https://drive.google.com/file/d/rec/view',
          },
        }),
        200,
      );
    }));

    final OnlineInterviewRead read = await repo.onlineInterview('app-9');

    expect(captured.method, 'GET');
    expect(captured.url.path, '/worker/applications/app-9/online-interview');
    expect(captured.headers['authorization'], 'Bearer tok');
    expect(read.hidden, isFalse);
    expect(read.interview?.id, 'iv1');
    expect(read.interview?.isScheduled, isTrue);
    expect(read.interview?.durationMinutes, 45);
    expect(read.interview?.meetingUrl, 'https://meet.google.com/abc-defg-hij');
    expect(read.interview?.hasRecording, isTrue);
  });

  test('onlineInterview: 404 reads as hidden (not an error)', () async {
    final ApplicationsRepositoryImpl repo = _repo(MockClient(
        (http.Request req) async => http.Response('{}', 404)));
    final OnlineInterviewRead read = await repo.onlineInterview('app-9');
    expect(read.hidden, isTrue);
    expect(read.interview, isNull);
  });

  test('onlineInterview: 200 interview null reads as none', () async {
    final ApplicationsRepositoryImpl repo = _repo(MockClient(
        (http.Request req) async => http.Response('{"interview":null}', 200)));
    final OnlineInterviewRead read = await repo.onlineInterview('app-9');
    expect(read.hidden, isFalse);
    expect(read.interview, isNull);
  });

  test('onlineInterview: empty application id never calls the API', () async {
    final ApplicationsRepositoryImpl repo = _repo(MockClient((http.Request req) async {
      fail('no HTTP call expected for an empty application id');
    }));
    final OnlineInterviewRead read = await repo.onlineInterview('');
    expect(read.hidden, isTrue);
  });

  test('onlineInterview: missing token fails closed', () {
    final ApplicationsRepositoryImpl repo = _repo(
      MockClient((http.Request req) async => http.Response('{}', 200)),
      token: null,
    );
    expect(repo.onlineInterview('app-9'), throwsA(isA<UnauthorizedFailure>()));
  });

  test('onlineInterview: a 500 maps to a Failure', () {
    final ApplicationsRepositoryImpl repo = _repo(MockClient(
        (http.Request req) async => http.Response('{"message":"boom"}', 500)));
    expect(repo.onlineInterview('app-9'), throwsA(isA<Failure>()));
  });
}
