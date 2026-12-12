import 'package:flutter_test/flutter_test.dart';

import 'package:badabhai_worker_app/core/config/app_config.dart';

/// With no `API_BASE_URL` override, a DEBUG build falls back to the shared
/// default backend — a live `https` origin (never localhost) — so a plain build
/// reaches a real API. A RELEASE build must supply the production address and
/// must never enable mocks (W-03); a missing address fails LOUDLY at startup
/// instead of shipping a store app pointed at the staging box.
///
/// `isRelease`/`useMocks` are injected because a unit test always runs in debug
/// and the dart-defines are fixed at compile time.
const String _kDefault = 'https://52-66-102-53.sslip.io';

void main() {
  group('default backend (no override)', () {
    test('empty in release is refused (a store build needs the prod address)',
        () {
      expect(
        () => resolveApiBaseUrl(configuredUrl: '', isRelease: true),
        throwsA(isA<StateError>()
            .having((StateError e) => e.message, 'message',
                contains('API_BASE_URL'))),
      );
    });

    test('empty in debug uses the default so no flag is needed', () {
      expect(resolveApiBaseUrl(configuredUrl: '', isRelease: false), _kDefault);
    });
  });

  group('release refuses mock/test mode', () {
    test('USE_MOCKS in release fails closed', () {
      expect(
        () => assertReleaseConfigurationSafe(
            isRelease: true, useMocks: true),
        throwsA(isA<StateError>()),
      );
      expect(
        () => resolveApiBaseUrl(
            configuredUrl: 'https://api.example.com',
            isRelease: true,
            useMocks: true),
        throwsA(isA<StateError>()),
      );
    });

    test('mocks in debug are allowed; real release config is allowed', () {
      expect(
        () => assertReleaseConfigurationSafe(
            isRelease: false, useMocks: true),
        returnsNormally,
      );
      expect(
        () => assertReleaseConfigurationSafe(
            isRelease: true, useMocks: false),
        returnsNormally,
      );
    });
  });

  group('explicit override', () {
    test('plaintext http is rejected in release (token would ride in clear)',
        () {
      expect(
        () => resolveApiBaseUrl(
            configuredUrl: 'http://api.example.com', isRelease: true),
        throwsA(isA<StateError>()
            .having((StateError e) => e.message, 'message', contains('https'))),
      );
    });

    test('malformed url is rejected in release', () {
      expect(
        () => resolveApiBaseUrl(configuredUrl: 'not-a-url', isRelease: true),
        throwsA(isA<StateError>()),
      );
    });

    test('an https override is accepted and trimmed in release', () {
      expect(
        resolveApiBaseUrl(
            configuredUrl: '  https://api.example.com  ', isRelease: true),
        'https://api.example.com',
      );
    });

    test('an explicit value still wins in debug (incl. a LAN http dev API)', () {
      expect(
        resolveApiBaseUrl(
            configuredUrl: 'http://10.0.2.2:3001', isRelease: false),
        'http://10.0.2.2:3001',
      );
    });
  });
}
