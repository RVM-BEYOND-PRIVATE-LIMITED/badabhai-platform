import 'dart:async';

/// #3105 — the wire code the compulsory company-registration gate answers a
/// gated route with. The API's guard throws `code: "COMPANY_PROFILE_INCOMPLETE"`
/// (the issue spells it lower-case); comparisons are case-insensitive.
const String kCompanyProfileIncompleteCode = 'COMPANY_PROFILE_INCOMPLETE';

/// True IFF a response is the company-registration gate: HTTP **403** AND a code
/// equal to [kCompanyProfileIncompleteCode] (case-insensitive).
///
/// The code is read from EITHER the top-level body OR the API's `{ error: { code
/// } }` envelope — the global `AllExceptionsFilter` nests every thrown exception
/// under `error`, so on the real wire the code lives at `body['error']['code']`.
/// Accepting both keeps this robust to the envelope without widening it: BOTH the
/// 403 status AND the exact code are required, so an ordinary forbidden response
/// (owner-only, agency-only) is never mistaken for a redirect signal.
bool isCompanyProfileIncompleteResponse(
  int statusCode,
  Map<String, dynamic>? body,
) {
  if (statusCode != 403 || body == null) return false;
  final Object? top = body['code'];
  final Object? error = body['error'];
  final Object? nested = error is Map ? error['code'] : null;
  return _isGateCode(top) || _isGateCode(nested);
}

bool _isGateCode(Object? value) =>
    value is String && value.toUpperCase() == kCompanyProfileIncompleteCode;

/// A one-way "the server is holding this payer at company registration" signal.
///
/// Fired by `PayerHttp` when ANY call comes back on the gate contract (403 +
/// `company_profile_incomplete`). The app root subscribes to [stream] and
/// re-resolves `GET /payer/me`, which carries the authoritative
/// `registration_complete`; a `false` swaps the shell for the onboarding screen.
/// Every feature inherits the redirect because this is fired from the single
/// decode choke point, never from a per-screen handler.
///
/// Implemented over a broadcast [Stream] so a late subscriber does not block
/// emission. App-scoped (one instance via DI); call [dispose] only at teardown.
class CompanyProfileGateSignal {
  final StreamController<void> _controller = StreamController<void>.broadcast();

  /// Emits whenever a call is refused by the company-registration gate.
  Stream<void> get stream => _controller.stream;

  /// Signals the gate. Safe to call repeatedly (parallel in-flight calls); the
  /// root listener coalesces by re-reading `/payer/me` and letting the session
  /// decide.
  void fire() {
    if (!_controller.isClosed) _controller.add(null);
  }

  void dispose() => _controller.close();
}
