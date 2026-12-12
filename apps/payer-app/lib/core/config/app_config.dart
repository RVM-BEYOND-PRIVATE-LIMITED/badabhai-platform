import 'package:flutter/foundation.dart' show kReleaseMode;

import '../auth/payer_auth_api.dart';
import '../auth/payer_http.dart';
import '../auth/payer_token_store.dart';
import '../data/company_profile_api.dart';
import '../data/http_payer_api_client.dart';
import '../data/mock_payer_api_client.dart';
import '../data/payer_account_api.dart';
import '../data/payer_api_client.dart';

/// Single switch: REAL (live API) vs MOCK (canned, PII-free data).
///
/// REAL is the DEFAULT (matches the worker app) so the app runs against the live
/// payer API out of the box. Walk the UI with no backend via:
///   flutter run --dart-define=USE_MOCKS=true
///
/// In REAL mode NOTHING is canned: every surface the app renders is backed by a
/// live `/payer/*` route. Surfaces without one were REMOVED rather than faked.
const bool kUseMocks = bool.fromEnvironment('USE_MOCKS', defaultValue: false);

/// TEST-ONLY affordance: shows a "Delete account (test)" button in the Account
/// tab that immediately deletes the signed-in payer's own account (no DBA) so
/// QA can exercise the deletion flow end to end.
///
/// Mirrors the worker app's flag name, so ONE
/// `--dart-define=ENABLE_TEST_DELETE=true` covers both apps. It is compiled OUT
/// of a stock release: the default is a compile-time `const false`, so the
/// button subtree is tree-shaken from a normal build.
const bool kEnablePayerTestDelete =
    bool.fromEnvironment('ENABLE_TEST_DELETE', defaultValue: false);

/// The build-time API base URL OVERRIDE. Supply it to point a build at a
/// specific backend — notably the real PRODUCTION host for a store release:
///   flutter build apk --dart-define=API_BASE_URL=https://api.example.com
/// When empty, the app uses [_kDefaultBaseUrl].
const String _kApiBaseUrl = String.fromEnvironment('API_BASE_URL');

/// The backend the payer app uses when NO `API_BASE_URL` override is supplied,
/// so a plain `flutter run` / `flutter build apk` reaches a LIVE API with no
/// flags and no local server or `adb reverse`. Currently the shared test/staging
/// backend (TLS via sslip.io → the Lightsail host) — the SAME origin the worker
/// app defaults to.
///
/// It is an `https://` origin, so it is safe in a release build (the bearer
/// token never rides in the clear). PRODUCTION: a store build should still
/// OVERRIDE this with the real production host
/// (`--dart-define=API_BASE_URL=https://<prod-host>`) so it does not point at the
/// staging box.
const String _kDefaultBaseUrl = 'https://52-66-102-53.sslip.io';

/// Resolves the payer API base URL.
///
///  - An explicit `API_BASE_URL` always WINS. In a RELEASE build it must be a
///    well-formed `https://` origin — a plaintext or malformed override throws
///    [StateError] at startup (see `setupLocator`): a hard boot failure beats a
///    shipped app that silently fails every request or puts the bearer token on
///    the wire in the clear.
///  - With NO override, the app falls back to [_kDefaultBaseUrl] — a live
///    `https` origin, never localhost — in both debug and release, so a plain
///    build works out of the box.
///
/// [configuredUrl] and [isRelease] are injectable ONLY so the release rules can
/// be unit-tested (a test always runs in debug, and `API_BASE_URL` is fixed at
/// compile time). Production callers pass neither.
String resolvePayerApiBaseUrl({
  String? configuredUrl,
  bool? isRelease,
  bool? useMocks,
}) {
  final String configured = (configuredUrl ?? _kApiBaseUrl).trim();
  final bool release = isRelease ?? kReleaseMode;

  // A store build must never carry the mock/test affordances (P-10). Guard here
  // too so a caller that reaches the resolver first still fails closed.
  assertReleaseConfigurationSafe(isRelease: release, useMocks: useMocks);

  // No override: in DEBUG fall back to the shared default backend (https, never
  // localhost) so a plain build reaches a live API. In RELEASE the production
  // address is mandatory — silently using the staging default is exactly the
  // blocker P-10 describes.
  if (configured.isEmpty) {
    if (release) {
      throw StateError(
        'API_BASE_URL is required in a release build so the store app talks to '
        'the production API, not the staging default ($_kDefaultBaseUrl).',
      );
    }
    return _kDefaultBaseUrl;
  }

  // An explicit override in a release build must be a well-formed https origin.
  if (release) {
    final Uri? uri = Uri.tryParse(configured);
    if (uri == null || !uri.isAbsolute || uri.host.isEmpty) {
      throw StateError(
        'API_BASE_URL ("$configured") is not an absolute URL with a host.',
      );
    }
    // Plaintext transport would put the bearer token on the wire in the clear.
    if (uri.scheme != 'https') {
      throw StateError(
        'API_BASE_URL ("$configured") must use https in a release build; '
        'got scheme "${uri.scheme}".',
      );
    }
  }
  return configured;
}

/// Refuse a RELEASE build that would ship the mock/test affordances (P-10).
///
/// `USE_MOCKS=true` makes every call return canned data and any OTP/PIN work,
/// which must never reach the Play Store. Callers that skip
/// [resolvePayerApiBaseUrl] in mock mode (the DI locator does) still invoke this
/// at startup so the misbuild fails loudly instead of shipping.
///
/// [isRelease] and [useMocks] are injectable only for unit tests.
void assertReleaseConfigurationSafe({bool? isRelease, bool? useMocks}) {
  final bool release = isRelease ?? kReleaseMode;
  final bool mocks = useMocks ?? kUseMocks;
  if (release && mocks) {
    throw StateError(
      'USE_MOCKS must not be enabled in a release build: a store build must '
      'talk to the real API and must never accept any OTP or PIN.',
    );
  }
}

/// The payer/agency WEB portal origin (`apps/payer-web`), overridable at build
/// time with `--dart-define=PAYER_WEB_URL=https://…`.
///
/// The app uses it to build agency invite links. It is NOT a payment hand-off:
/// every money action — buying a plan, a boost, a quota top-up, credits — and
/// every pointer to one is absent from this app (#2589, owner ruling 4 Nov 2026:
/// no payment information of any kind); payment lives on payer-web only.
const String _kPayerWebUrl = String.fromEnvironment('PAYER_WEB_URL');

/// Default payer-web origin, matching the origin the server config already
/// documents for this app (`packages/config/src/server.ts` — the
/// `MEMBER_INVITE_ACCEPT_URL` / CORS examples). Overridable per build.
const String _kDefaultPayerWebUrl = 'https://app.badabhai.in';

/// Resolves the payer-web origin (the base of an agency invite link). Returns null when the configured value is not a usable absolute URL,
/// so the caller renders the honest text WITHOUT a broken link rather than
/// launching something that cannot resolve.
///
/// [configuredUrl] is injectable only so the rules can be unit-tested (the
/// dart-define is fixed at compile time). Production callers pass nothing.
String? resolvePayerWebUrl({String? configuredUrl}) {
  final String configured = (configuredUrl ?? _kPayerWebUrl).trim();
  final String candidate =
      configured.isEmpty ? _kDefaultPayerWebUrl : configured;
  final Uri? uri = Uri.tryParse(candidate);
  if (uri == null || !uri.isAbsolute || uri.host.isEmpty) return null;
  // Plaintext would send a signed-in payer to an unprotected origin.
  if (uri.scheme != 'https') return null;
  return candidate;
}

/// The single place that picks the data client. Screens resolve their client
/// through the locator, which calls this factory, so MOCK vs REAL is chosen in
/// exactly one spot.
///
/// In REAL mode the [PayerHttp] is supplied (wired in the locator with the token
/// store); in MOCK mode it is ignored.
PayerApiClient createPayerApiClient({PayerHttp? http}) {
  if (kUseMocks || http == null) {
    return MockPayerApiClient();
  }
  return HttpPayerApiClient(http);
}

/// Picks the auth API: the mock (any email/code signs in) vs the real `/payer/*`
/// auth over [PayerHttp].
PayerAuthApi createPayerAuthApi({PayerHttp? http}) {
  if (kUseMocks || http == null) {
    return MockPayerAuthApi();
  }
  return HttpPayerAuthApi(http);
}

/// Picks the Account (`/payer/me`) API: the MOCK (canned, role-aware, PII-free)
/// vs the real `/payer/me` over [PayerHttp]. Mirrors [createPayerApiClient] so
/// MOCK vs REAL is chosen in exactly one place. In MOCK mode the [tokens] role
/// drives the canned identity; in REAL mode [http] carries the bearer.
PayerAccountApi createPayerAccountApi({
  PayerHttp? http,
  required PayerTokenStore tokens,
}) {
  if (kUseMocks || http == null) {
    return MockPayerAccountApi(tokens);
  }
  return HttpPayerAccountApi(http);
}

/// Picks the company-registration (`/payer/company-profile`) API: the MOCK
/// (role-aware canned record) vs the real route over [PayerHttp]. Mirrors
/// [createPayerAccountApi] so MOCK vs REAL is chosen in exactly one place.
PayerCompanyProfileApi createPayerCompanyProfileApi({
  PayerHttp? http,
  required PayerTokenStore tokens,
}) {
  if (kUseMocks || http == null) {
    return MockPayerCompanyProfileApi(tokens);
  }
  return HttpPayerCompanyProfileApi(http);
}
