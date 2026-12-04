import 'package:flutter_test/flutter_test.dart';

import 'package:payer_app/core/data/company_profile_api.dart';
import 'package:payer_app/core/data/models.dart';
import 'package:payer_app/features/company_profile/presentation/cubit/company_profile_cubit.dart';

/// #3105 — the company-profile cubit: a failed load/save is an honest error
/// state (never a blank profile shown as ready), and a duplicate GSTIN gets its
/// own actionable line at the field.

CompanyProfile _profile({bool employer = true}) => CompanyProfile(
      hasProfile: true,
      kind: employer ? 'employer' : 'agent',
      verificationStatus: 'pending',
      website: null,
      hqCity: 'Pune',
      hqState: 'Maharashtra',
      industry: employer ? 'Manufacturing' : null,
      companySize: employer ? '51-200' : null,
      hiringLocations: const <String>['Pune'],
      agencyType: employer ? null : 'placement_agency',
      operatingCities: employer ? const <String>[] : const <String>['Pune'],
      recruiterCount: employer ? null : 12,
      hasGstin: true,
      hasCompanyContact: true,
      profileUpdatedAt: '2026-12-01T00:00:00.000Z',
    );

const CompanyProfileInput _input = CompanyProfileInput(
  employer: true,
  gstNumber: '22AAAAA0000A1Z5',
  phone: '+919876543210',
  contactPerson: 'Asha Rao',
  hqCity: 'Pune',
  hqState: 'Maharashtra',
  industry: 'Manufacturing',
  companySize: '51-200',
);

class _FakeApi implements PayerCompanyProfileApi {
  _FakeApi({
    this.profile,
    this.loadError,
    this.submitError,
  });

  final CompanyProfile? profile;
  final Object? loadError;
  final Object? submitError;
  int loads = 0;
  int submits = 0;

  @override
  Future<CompanyLogo> fetchLogo() async => const CompanyLogo();

  @override
  Future<CompanyLogo> uploadLogo({
    required List<int> bytes,
    required String contentType,
  }) async =>
      const CompanyLogo();

  @override
  Future<void> deleteLogo() async {}

  @override
  Future<CompanyProfile> fetchProfile() async {
    loads++;
    if (loadError != null) throw loadError!;
    return profile!;
  }

  @override
  Future<CompanyProfile> submitProfile(CompanyProfileInput input) async {
    submits++;
    if (submitError != null) throw submitError!;
    return profile ?? _profile();
  }
}

void main() {
  group('CompanyProfileCubit.load', () {
    test('a successful read is ready with the profile', () async {
      final cubit = CompanyProfileCubit(_FakeApi(profile: _profile()));
      await cubit.load();
      expect(cubit.state.status, CompanyProfileStatus.ready);
      expect(cubit.state.profile?.hqCity, 'Pune');
      expect(cubit.state.error, isNull);
    });

    test('a failed read is an error — never a blank profile shown as ready',
        () async {
      final cubit = CompanyProfileCubit(
        _FakeApi(loadError: const PayerApiException(500)),
      );
      await cubit.load();
      expect(cubit.state.status, CompanyProfileStatus.error);
      expect(cubit.state.profile, isNull);
      expect(cubit.state.error, isNotNull);
    });
  });

  group('CompanyProfileCubit.save', () {
    test('a successful save returns true and stores the fresh profile',
        () async {
      final api = _FakeApi(profile: _profile());
      final cubit = CompanyProfileCubit(api);

      final bool ok = await cubit.save(_input);

      expect(ok, isTrue);
      expect(api.submits, 1);
      expect(cubit.state.status, CompanyProfileStatus.ready);
    });

    test('a duplicate GSTIN (409) is named at the GSTIN field', () async {
      final cubit = CompanyProfileCubit(
        _FakeApi(submitError: const PayerApiException(409)),
      );

      final bool ok = await cubit.save(_input);

      expect(ok, isFalse);
      expect(cubit.state.status, CompanyProfileStatus.error);
      expect(cubit.state.error, kCompanyProfileDuplicateGstin);
      expect(
          cubit.state.fieldErrors['gst_number'], kCompanyProfileDuplicateGstin);
    });

    test('a 400 field refusal is carried at its wire field', () async {
      final cubit = CompanyProfileCubit(
        _FakeApi(
          submitError: const PayerApiException(
            400,
            validationMessage: 'Enter a valid phone number.',
            fieldErrors: <String, String>{
              'phone': 'Enter a valid phone number.',
            },
          ),
        ),
      );

      final bool ok = await cubit.save(_input);

      expect(ok, isFalse);
      expect(cubit.state.error, 'Enter a valid phone number.');
      expect(cubit.state.fieldErrors['phone'], 'Enter a valid phone number.');
    });
  });
}
