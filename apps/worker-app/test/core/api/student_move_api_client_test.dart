import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:badabhai_worker_app/core/api/api_client.dart';

/// #3127 — an outside Campus candidate reads his own consent text with
/// `?for=campus_candidate`; the RVM student's request is unchanged.
void main() {
  late http.Request captured;

  ApiClient api(String textVersion) => ApiClient(
    baseUrl: 'http://test',
    client: MockClient((http.Request req) async {
      captured = req;
      return http.Response(
        jsonEncode(<String, dynamic>{
          'text_version': textVersion,
          'consent': null,
          'linked_at': null,
        }),
        200,
      );
    }),
  );

  test('the candidate kind asks for its own text', () async {
    final StudentMoveConsentState state = await api(
      'campus_candidate_v1',
    ).studentMoveConsent(authToken: 'tok', kind: StudentMoveKind.campusCandidate);

    expect(captured.method, 'GET');
    expect(captured.url.path, '/student-move/consent');
    expect(captured.url.queryParameters, <String, String>{
      'for': 'campus_candidate',
    });
    expect(captured.headers['authorization'], 'Bearer tok');
    expect(state.textVersion, 'campus_candidate_v1');
  });

  test('the RVM student request carries no query, as before', () async {
    await api('student_move_v1').studentMoveConsent(authToken: 'tok');

    expect(captured.url.path, '/student-move/consent');
    expect(captured.url.hasQuery, isFalse);
  });

  test('Agree sends the version the server named', () async {
    await api(
      'campus_candidate_v1',
    ).acceptStudentMoveConsent(authToken: 'tok', textVersion: 'campus_candidate_v1');

    expect(captured.method, 'POST');
    expect(captured.url.path, '/student-move/consent');
    expect(jsonDecode(captured.body), <String, dynamic>{
      'text_version': 'campus_candidate_v1',
    });
  });
}
