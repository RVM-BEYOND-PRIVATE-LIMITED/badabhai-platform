import '../../../core/api/api_models.dart';

/// #3126 — the student-move consent boundary (`/student-move/consent`).
///
/// The routes answer `404` while `STUDENT_MOVE_CONSENT_ENABLED` is off, so a
/// caller treats a 404 as "this feature is dormant", never as an error to show.
abstract interface class StudentMoveRepository {
  /// The current text version, the worker's live consent and when his Campus
  /// record was linked, for [kind] (#3127: an outside Campus candidate reads
  /// his own text).
  Future<StudentMoveConsentState> state({
    StudentMoveKind kind = StudentMoveKind.rvmStudent,
  });

  /// Agree. Only the current text version is accepted; "Not now" writes
  /// nothing and never calls this. The version names the kind.
  Future<void> accept(String textVersion);
}
