import 'package:flutter_test/flutter_test.dart';

import 'package:payer_app/core/config/app_config.dart';

/// With no `API_BASE_URL` override, a DEBUG build falls back to the shared
/// default backend — a live `https` origin (never localhost) — so a plain build
/// reaches a real API. A RELEASE build must supply the production address and
/// must never enable mocks (P-10); a missing address fails LOUDLY at startup
/// instead of shipping a store app pointed at the staging box.
const String _kDefault = 'https://52-66-102-53.sslip.io';

void main() {
  group('resolvePayerApiBaseUrl — default backend (no override)', () {
    test('empty in release is refused (a store build needs the prod address)',
        () {
      for (final String empty in <String>['', '   ']) {
        expect(
          () => resolvePayerApiBaseUrl(configuredUrl: empty, isRelease: true),
          throwsA(isA<StateError>()
              .having((StateError e) => e.message, 'message',
                  contains('API_BASE_URL'))),
          reason: '[$empty] must be refused in release',
        );
      }
    });

    test('empty in debug also uses the default so no flag / adb reverse needed',
        () {
      expect(
        resolvePayerApiBaseUrl(configuredUrl: '', isRelease: false),
        _kDefault,
      );
    });
  });

  group('resolvePayerApiBaseUrl — release refuses mock/test mode', () {
    test('USE_MOCKS in release fails closed', () {
      expect(
        () => assertReleaseConfigurationSafe(
            isRelease: true, useMocks: true),
        throwsA(isA<StateError>()),
      );
      expect(
        () => resolvePayerApiBaseUrl(
            configuredUrl: 'https://api.badabhai.in',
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

  group('resolvePayerApiBaseUrl — explicit override in release', () {
    test('non-https → StateError (a bearer must never ride plaintext)', () {
      for (final String url in <String>[
        'http://api.badabhai.in',
        'http://10.0.2.2:3001',
      ]) {
        expect(
          () => resolvePayerApiBaseUrl(configuredUrl: url, isRelease: true),
          throwsA(isA<StateError>()),
          reason: '$url must be rejected in release',
        );
      }
    });

    test('malformed / hostless → StateError', () {
      for (final String url in <String>['not a url', 'https://', '/payer']) {
        expect(
          () => resolvePayerApiBaseUrl(configuredUrl: url, isRelease: true),
          throwsA(isA<StateError>()),
          reason: '$url must be rejected in release',
        );
      }
    });

    test('a well-formed https origin is accepted (and trimmed)', () {
      expect(
        resolvePayerApiBaseUrl(
          configuredUrl: 'https://api.badabhai.in',
          isRelease: true,
        ),
        'https://api.badabhai.in',
      );
      expect(
        resolvePayerApiBaseUrl(
          configuredUrl: '  https://api.badabhai.in  ',
          isRelease: true,
        ),
        'https://api.badabhai.in',
      );
    });
  });

  group('resolvePayerApiBaseUrl — debug rules', () {
    test('a supplied URL wins, and plaintext is allowed in debug only', () {
      expect(
        resolvePayerApiBaseUrl(
          configuredUrl: 'http://192.168.1.5:3001',
          isRelease: false,
        ),
        'http://192.168.1.5:3001',
      );
    });
  });

  /// The payer-web origin (the base of an agency invite link). No payment
  /// pointer uses it any more (#2589 — no payment information in the app).
  group('resolvePayerWebUrl — the payer-web origin', () {
    test('defaults to the documented payer-web origin, over https', () {
      final String? url = resolvePayerWebUrl(configuredUrl: '');
      expect(url, isNotNull);
      expect(Uri.parse(url!).scheme, 'https');
    });

    test('a supplied https origin wins', () {
      expect(
        resolvePayerWebUrl(configuredUrl: '  https://portal.example.com  '),
        'https://portal.example.com',
      );
    });

    test('plaintext / malformed → null, so the UI shows the honest copy with '
        'NO broken link rather than launching a dead URL', () {
      for (final String bad in <String>[
        'http://portal.example.com',
        'portal.example.com',
        'not a url',
        '://nope',
      ]) {
        expect(resolvePayerWebUrl(configuredUrl: bad), isNull, reason: bad);
      }
    });
  });
}
