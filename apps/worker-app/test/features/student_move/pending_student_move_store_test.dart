import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:badabhai_worker_app/core/api/api_models.dart';
import 'package:badabhai_worker_app/features/student_move/data/pending_student_move_store.dart';

/// #3127 — the Campus nudge's kind survives a cold start until the shell opens
/// the screen, and then it is gone.
void main() {
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

  const SharedPrefsPendingStudentMoveStore store =
      SharedPrefsPendingStudentMoveStore();

  test('nothing is remembered by default', () async {
    expect(await store.peek(), isNull);
  });

  test('capture, peek leaves it, clear forgets it', () async {
    await store.capture(StudentMoveKind.campusCandidate);

    expect(await store.peek(), StudentMoveKind.campusCandidate);
    expect(await store.peek(), StudentMoveKind.campusCandidate);
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    expect(
      prefs.getString(SharedPrefsPendingStudentMoveStore.kKey),
      'campus_candidate',
      reason: 'only the kind is stored, never an identity',
    );

    await store.clear();
    expect(await store.peek(), isNull);
  });

  test('a later link replaces an earlier one', () async {
    await store.capture(StudentMoveKind.rvmStudent);
    await store.capture(StudentMoveKind.campusCandidate);

    expect(await store.peek(), StudentMoveKind.campusCandidate);
  });

  test('a stored value this build does not know opens nothing', () async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      SharedPrefsPendingStudentMoveStore.kKey: 'something_new',
    });

    expect(await store.peek(), isNull);
  });
}
