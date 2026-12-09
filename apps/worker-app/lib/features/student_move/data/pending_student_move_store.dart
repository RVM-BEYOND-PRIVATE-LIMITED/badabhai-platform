import 'package:shared_preferences/shared_preferences.dart';

import '../../../core/api/api_models.dart';

/// #3127 — remembers that this device opened the Campus nudge's link
/// (`badabhai://student-move/?for=campus_candidate`), and for which kind of
/// move, until the worker answers or closes the move consent screen.
///
/// Every link captures it, the signed-in path included. The link usually
/// arrives BEFORE sign-in: a Campus candidate new to the app still goes through
/// login, the OTP, the PIN and BadaBhai's own consent, and the home shell then
/// opens the screen. It is forgotten only when the screen is answered or closed
/// (its own buttons, or a pop of the shell's push), so a re-lock or an app kill
/// before he answers asks him again.
///
/// It holds only the kind's wire value, never an identity, so it lives in plain
/// prefs like the pending referral. Best-effort: a storage failure means the
/// screen does not open by itself, and the worker can tap the nudge again.
///
/// Deliberately NOT cleared when a session ends (`onSessionCleared`): that also
/// fires when an expired session sends the worker back to the phone code, and
/// the worker who tapped the nudge is the one signing back in. At worst another
/// worker on a shared phone sees the screen once and taps "Not now".
abstract interface class PendingStudentMoveStore {
  /// Remembers [kind], replacing any earlier one. Never throws.
  Future<void> capture(StudentMoveKind kind);

  /// The remembered kind, left in place; null when none. Never throws.
  Future<StudentMoveKind?> peek();

  /// Forgets the remembered kind (the worker answered or closed the screen).
  /// Never throws.
  Future<void> clear();
}

/// [PendingStudentMoveStore] over `shared_preferences`, resolved lazily on each
/// call so registering it never touches the platform channel.
class SharedPrefsPendingStudentMoveStore implements PendingStudentMoveStore {
  const SharedPrefsPendingStudentMoveStore();

  /// `bb_`-prefixed to match the other plain-prefs keys.
  static const String kKey = 'bb_pending_student_move';

  @override
  Future<void> capture(StudentMoveKind kind) async {
    try {
      final SharedPreferences prefs = await SharedPreferences.getInstance();
      await prefs.setString(kKey, kind.wire);
    } catch (_) {
      // Best-effort: the screen simply does not open by itself.
    }
  }

  @override
  Future<StudentMoveKind?> peek() async {
    try {
      final SharedPreferences prefs = await SharedPreferences.getInstance();
      final String? wire = prefs.getString(kKey);
      // A stored value this build does not know is nothing to open.
      return wire == null ? null : StudentMoveKind.fromQuery(wire);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> clear() async {
    try {
      final SharedPreferences prefs = await SharedPreferences.getInstance();
      await prefs.remove(kKey);
    } catch (_) {
      // Best-effort.
    }
  }
}

/// In-memory [PendingStudentMoveStore]: the seam tests inject.
class InMemoryPendingStudentMoveStore implements PendingStudentMoveStore {
  StudentMoveKind? _kind;

  @override
  Future<void> capture(StudentMoveKind kind) async => _kind = kind;

  @override
  Future<StudentMoveKind?> peek() async => _kind;

  @override
  Future<void> clear() async => _kind = null;
}
