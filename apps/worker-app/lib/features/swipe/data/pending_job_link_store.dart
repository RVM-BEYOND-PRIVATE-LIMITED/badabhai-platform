import 'package:shared_preferences/shared_preferences.dart';

/// #3196 — the posting id of a `/j/<id>` job link, remembered until the worker
/// is signed in past onboarding and can be shown the job.
///
/// The link usually arrives BEFORE sign-in (Campus sends a student, who may be
/// new to the app). Capturing it here lets the usual splash → login → PIN →
/// consent flow run first; the home shell then opens the job detail once. It is
/// forgotten only when that detail is opened, so a re-lock or an app kill in
/// between does not lose the job.
///
/// It holds only the posting id, never an identity, so it lives in plain prefs
/// like the pending referral. Best-effort: a storage failure means the job does
/// not open by itself, and the worker can tap the link again.
///
/// Deliberately NOT cleared when a session ends: an expired session also sends
/// the worker back to the phone code, and the worker who tapped the link is the
/// one signing back in.

/// The posting id shape: a UUID. Anything else is not a job this app can open.
final RegExp _kJobIdPattern = RegExp(
  r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
);

/// True only for a well-formed posting id. The router and every
/// [PendingJobLinkStore] implementation share it, so the shape check cannot
/// drift between capture and consume.
bool isWellFormedJobId(String? jobId) =>
    jobId != null && _kJobIdPattern.hasMatch(jobId);

abstract interface class PendingJobLinkStore {
  /// Remembers [jobId], replacing any earlier one. Ignores a malformed id.
  /// Never throws.
  Future<void> capture(String jobId);

  /// The remembered id, left in place; null when none. Never throws.
  Future<String?> peek();

  /// Forgets the remembered id (the job was opened). Never throws.
  Future<void> clear();
}

/// [PendingJobLinkStore] over `shared_preferences`, resolved lazily on each call
/// so registering it never touches the platform channel.
class SharedPrefsPendingJobLinkStore implements PendingJobLinkStore {
  const SharedPrefsPendingJobLinkStore();

  /// `bb_`-prefixed to match the other plain-prefs keys.
  static const String kKey = 'bb_pending_job_link';

  @override
  Future<void> capture(String jobId) async {
    if (!isWellFormedJobId(jobId)) return;
    try {
      final SharedPreferences prefs = await SharedPreferences.getInstance();
      await prefs.setString(kKey, jobId);
    } catch (_) {
      // Best-effort: the job simply does not open by itself.
    }
  }

  @override
  Future<String?> peek() async {
    try {
      final SharedPreferences prefs = await SharedPreferences.getInstance();
      final String? jobId = prefs.getString(kKey);
      return isWellFormedJobId(jobId) ? jobId : null;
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

/// In-memory [PendingJobLinkStore]: the seam tests inject.
class InMemoryPendingJobLinkStore implements PendingJobLinkStore {
  String? _jobId;

  @override
  Future<void> capture(String jobId) async {
    if (isWellFormedJobId(jobId)) _jobId = jobId;
  }

  @override
  Future<String?> peek() async => _jobId;

  @override
  Future<void> clear() async => _jobId = null;
}
