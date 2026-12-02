import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:payer_app/core/auth/company_profile_gate_signal.dart';
import 'package:payer_app/core/auth/payer_http.dart';
import 'package:payer_app/core/auth/payer_token_store.dart';
import 'package:payer_app/core/data/company_profile_api.dart';
import 'package:payer_app/core/data/models.dart';
import 'package:payer_app/core/data/payer_account_api.dart';

/// #3105 — the company-registration seam and the gate's wire contract.

({HttpPayerCompanyProfileApi api, List<http.Request> seen}) _harness(
  http.Response Function(http.Request) handler, {
  String role = 'employer',
}) {
  final List<http.Request> seen = <http.Request>[];
  final MockClient client = MockClient((http.Request req) async {
    seen.add(req);
    return handler(req);
  });
  final PayerTokenStore tokens = PayerTokenStore(InMemoryKeyValueStore());
  // ignore: discarded_futures
  tokens.save(accessToken: 'tok-abc', payerId: 'p', role: role);
  final PayerHttp httpClient = PayerHttp(
    baseUrl: 'http://api.test',
    tokenStore: tokens,
    client: client,
  );
  return (api: HttpPayerCompanyProfileApi(httpClient), seen: seen);
}

http.Response _json(Object body, [int status = 200]) =>
    http.Response(jsonEncode(body), status,
        headers: <String, String>{'content-type': 'application/json'});

Map<String, dynamic> _profileBody() => <String, dynamic>{
      'has_profile': true,
      'kind': 'employer',
      'verification_status': 'pending',
      'website': 'https://acme.example',
      'hq_city': 'Pune',
      'hq_state': 'Maharashtra',
      'industry': 'Manufacturing',
      'company_size': '51-200',
      'hiring_locations': <String>['Pune', 'Mumbai'],
      'agency_type': null,
      'operating_cities': <String>[],
      'recruiter_count': null,
      'has_gstin': true,
      'has_company_contact': true,
      'profile_updated_at': '2026-12-01T00:00:00.000Z',
    };

const CompanyProfileInput _employerInput = CompanyProfileInput(
  employer: true,
  gstNumber: '22aaaaa0000a1z5',
  phone: '+919876543210',
  contactPerson: 'Asha Rao',
  hqCity: 'Pune',
  hqState: 'Maharashtra',
  website: 'https://acme.example',
  industry: 'Manufacturing',
  companySize: '51-200',
  hiringLocations: <String>['Pune', 'Mumbai'],
);

const CompanyProfileInput _agencyInput = CompanyProfileInput(
  employer: false,
  gstNumber: '22AAAAA0000A1Z5',
  phone: '+919876543210',
  contactPerson: 'Asha Rao',
  hqCity: 'Pune',
  hqState: 'Maharashtra',
  agencyType: 'placement_agency',
  operatingCities: <String>['Pune'],
  recruiterCount: 12,
);

void main() {
  group('PayerMe — registration_complete (#3105)', () {
    Map<String, dynamic> me([Object? value = true]) => <String, dynamic>{
          'id': 'p',
          'role': 'employer',
          'status': 'active',
          'orgName': 'Acme',
          'email': 'a@b.example',
          'phoneLast4': '3210',
          if (value != null) 'registration_complete': value,
        };

    test('parses an explicit false and an explicit true', () {
      expect(PayerMe.fromJson(me(false)).registrationComplete, isFalse);
      expect(PayerMe.fromJson(me(true)).registrationComplete, isTrue);
    });

    test('an older API that omits the field defaults to true (never gates)',
        () {
      expect(PayerMe.fromJson(me(null)).registrationComplete, isTrue);
    });
  });

  group('isCompanyProfileIncompleteResponse — only the exact 403 code', () {
    test('accepts nested and flat codes, case-insensitively', () {
      expect(
        isCompanyProfileIncompleteResponse(403, <String, dynamic>{
          'error': <String, dynamic>{'code': 'COMPANY_PROFILE_INCOMPLETE'},
        }),
        isTrue,
      );
      expect(
        isCompanyProfileIncompleteResponse(403, <String, dynamic>{
          'code': 'company_profile_incomplete',
        }),
        isTrue,
      );
    });

    test('rejects any other status or code', () {
      expect(
        isCompanyProfileIncompleteResponse(401, <String, dynamic>{
          'code': 'COMPANY_PROFILE_INCOMPLETE',
        }),
        isFalse,
      );
      expect(
        isCompanyProfileIncompleteResponse(403, <String, dynamic>{
          'error': <String, dynamic>{'code': 'OWNER_ONLY'},
        }),
        isFalse,
      );
      expect(isCompanyProfileIncompleteResponse(403, null), isFalse);
    });
  });

  group('HttpPayerCompanyProfileApi', () {
    test('GET parses the non-PII profile and presence flags', () async {
      final h = _harness((_) => _json(_profileBody()));

      final CompanyProfile profile = await h.api.fetchProfile();

      expect(profile.hasProfile, isTrue);
      expect(profile.isEmployer, isTrue);
      expect(profile.hiringLocations, <String>['Pune', 'Mumbai']);
      expect(profile.hasGstin, isTrue);
      expect(profile.hasCompanyContact, isTrue);
      final http.Request req = h.seen.single;
      expect(req.method, 'GET');
      expect(req.url.path, '/payer/company-profile');
      expect(req.headers['authorization'], 'Bearer tok-abc');
    });

    test('POST sends the employer shape, upper-cases GSTIN, omits blank PII',
        () async {
      final h = _harness((_) => _json(_profileBody()));

      await h.api.submitProfile(_employerInput);

      final http.Request req = h.seen.single;
      expect(req.method, 'POST');
      expect(req.url.path, '/payer/company-profile');
      final Map<String, dynamic> body =
          jsonDecode(req.body) as Map<String, dynamic>;
      expect(body['gst_number'], '22AAAAA0000A1Z5');
      expect(body['phone'], '+919876543210');
      expect(body['contact_person'], 'Asha Rao');
      expect(body['industry'], 'Manufacturing');
      expect(body['company_size'], '51-200');
      expect(body['hiring_locations'], <String>['Pune', 'Mumbai']);
      expect(body['terms_accepted'], isTrue);
      expect(body.containsKey('agency_type'), isFalse);
      expect(body.containsKey('address'), isFalse);
      expect(body.containsKey('email'), isFalse);
    });

    test('POST sends the agency shape', () async {
      final h = _harness(
        (_) => _json(<String, dynamic>{
          ..._profileBody(),
          'kind': 'agent',
          'industry': null,
          'company_size': null,
          'hiring_locations': <String>[],
          'agency_type': 'placement_agency',
          'operating_cities': <String>['Pune'],
          'recruiter_count': 12,
        }),
        role: 'agent',
      );

      await h.api.submitProfile(_agencyInput);

      final Map<String, dynamic> body =
          jsonDecode(h.seen.single.body) as Map<String, dynamic>;
      expect(body['agency_type'], 'placement_agency');
      expect(body['operating_cities'], <String>['Pune']);
      expect(body['recruiter_count'], 12);
      expect(body.containsKey('industry'), isFalse);
    });

    test('409 duplicate GSTIN is a typed conflict the form can name', () async {
      final h = _harness(
        (_) => _json(<String, dynamic>{
          'error': <String, dynamic>{
            'message': 'This GSTIN is already registered',
          },
        }, 409),
      );

      await expectLater(
        h.api.submitProfile(_employerInput),
        throwsA(isA<PayerApiException>().having(
            (PayerApiException e) => e.isConflict, 'isConflict', isTrue)),
      );
    });

    test('400 field issues are carried by wire field, never a value', () async {
      final h = _harness(
        (_) => _json(<String, dynamic>{
          'error': <String, dynamic>{
            'issues': <Map<String, dynamic>>[
              <String, dynamic>{
                'path': 'phone',
                'message': 'Enter a valid phone number.',
              },
            ],
          },
        }, 400),
      );

      await expectLater(
        h.api.submitProfile(_employerInput),
        throwsA(isA<PayerApiException>()
            .having((PayerApiException e) => e.fieldErrors['phone'],
                'phone error', 'Enter a valid phone number.')
            .having((PayerApiException e) => e.validationMessage,
                'validationMessage', 'Enter a valid phone number.')),
      );
    });
  });

  group('PayerHttp — the gate fires the app-scoped signal', () {
    ({PayerHttp http, List<int> fired}) signalHarness(
      http.Response res,
    ) {
      final List<int> fired = <int>[];
      final PayerTokenStore tokens = PayerTokenStore(InMemoryKeyValueStore());
      // ignore: discarded_futures
      tokens.save(accessToken: 'tok', payerId: 'p', role: 'employer');
      final PayerHttp client = PayerHttp(
        baseUrl: 'http://api.test',
        tokenStore: tokens,
        client: MockClient((_) async => res),
        onCompanyProfileIncomplete: () => fired.add(1),
      );
      return (http: client, fired: fired);
    }

    test('fires on 403 COMPANY_PROFILE_INCOMPLETE (nested wire envelope)',
        () async {
      final h = signalHarness(_json(<String, dynamic>{
        'statusCode': 403,
        'error': <String, dynamic>{
          'code': 'COMPANY_PROFILE_INCOMPLETE',
          'message': 'Complete your company profile to continue',
        },
      }, 403));

      final PayerResponse res =
          await h.http.send(PayerMethod.get, '/payer/credits');

      expect(res.statusCode, 403);
      expect(h.fired, hasLength(1));
    });

    test('does NOT fire for another 403 (owner-only / agency-only)', () async {
      final h = signalHarness(_json(<String, dynamic>{
        'statusCode': 403,
        'error': <String, dynamic>{'message': 'Owner only'},
      }, 403));

      await h.http.send(PayerMethod.get, '/payer/credits');

      expect(h.fired, isEmpty);
    });
  });
}
