import '../../../core/api/api_models.dart';

/// Worker-facing "Applied jobs" boundary. Implementations read the worker's
/// session token (never a widget-supplied id) and return only APPLY decisions
/// — the underlying list mixes apply + skip. Throws a [Failure] on transport
/// error (mapped via the shared failure_mapper).
abstract interface class ApplicationsRepository {
  /// The worker's applied (`action == 'apply'`) jobs, oldest-first as the API
  /// returns them. The cubit reverses for newest-first display.
  Future<List<AppliedJob>> appliedJobs();

  /// The worker's recorded decision on ONE job (`'applied'` / `'skipped'`), or
  /// null when there is none. Used when a job detail is opened by PATH only
  /// (a deep link / restored route) and so arrived without the row's decision:
  /// the WA-2 applied-CTA gate must not mistake "unknown" for "not applied".
  Future<String?> decisionFor(String jobId);
}
