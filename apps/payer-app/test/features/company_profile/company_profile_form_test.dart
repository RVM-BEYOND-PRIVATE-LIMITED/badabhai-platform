import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get_it/get_it.dart';

import 'package:payer_app/core/data/company_profile_api.dart';
import 'package:payer_app/core/di/locator.dart';
import 'package:payer_app/core/session/app_session.dart';
import 'package:payer_app/core/widgets/bb_field.dart';
import 'package:payer_app/features/company_profile/presentation/company_profile_screen.dart';
import 'package:payer_app/features/company_profile/presentation/cubit/company_profile_cubit.dart';

/// #3105 — the shared registration form: employer vs agency fields, non-PII
/// prefill (GSTIN/phone/contact stay blank because the API never echoes them),
/// and client validation before any save.

class _FakeProfileApi implements PayerCompanyProfileApi {
  _FakeProfileApi(this.profile);
  final CompanyProfile profile;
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
  Future<CompanyProfile> fetchProfile() async => profile;

  @override
  Future<CompanyProfile> submitProfile(CompanyProfileInput input) async {
    submits++;
    return profile;
  }
}

CompanyProfile _profile({bool employer = true}) => CompanyProfile(
      hasProfile: true,
      kind: employer ? 'employer' : 'agent',
      verificationStatus: 'pending',
      website: 'https://acme.example',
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

BbField _field(WidgetTester tester, String label) => tester
    .widgetList<BbField>(find.byType(BbField))
    .firstWhere((BbField f) => f.label == label);

BbSelect<String> _select(WidgetTester tester, String label) => tester
    .widgetList<BbSelect<String>>(find.byType(BbSelect<String>))
    .firstWhere((BbSelect<String> s) => s.label == label);

void main() {
  setUp(() async {
    await GetIt.instance.reset();
  });

  Future<_FakeProfileApi> pump(
    WidgetTester tester, {
    required PayerRole role,
    required bool employer,
  }) async {
    final _FakeProfileApi api = _FakeProfileApi(_profile(employer: employer));
    locator.registerFactory<CompanyProfileCubit>(
      () => CompanyProfileCubit(api),
    );
    tester.view.physicalSize = const Size(400, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(home: CompanyProfileScreen(role: role)),
    );
    await tester.pumpAndSettle();
    return api;
  }

  testWidgets('employer shows company fields and keeps write-only PII blank',
      (WidgetTester tester) async {
    await pump(tester, role: PayerRole.company, employer: true);

    expect(find.text('Company profile'), findsOneWidget);
    expect(find.text('Industry'), findsOneWidget);
    expect(find.text('Company size'), findsOneWidget);
    expect(find.text('Agency type'), findsNothing);

    // Non-PII prefill. Head office is a closed State → City picker, not text.
    expect(_select(tester, 'Head-office state').value, 'Maharashtra');
    expect(_select(tester, 'Head-office city').value, 'Pune');
    expect(_select(tester, 'Head-office state').items, contains('Karnataka'));
    expect(_select(tester, 'Head-office city').items, contains('Mumbai'));
    expect(find.text('Hiring locations (optional)'), findsNothing);
    expect(_field(tester, 'Industry').controller?.text, 'Manufacturing');
    // PII is never returned: these always start blank and must be re-entered.
    expect(_field(tester, 'GSTIN').controller?.text, isEmpty);
    expect(_field(tester, 'Company phone').controller?.text, isEmpty);
    expect(_field(tester, 'Contact person').controller?.text, isEmpty);
  });

  testWidgets('agency shows agency fields and no employer-only fields',
      (WidgetTester tester) async {
    await pump(tester, role: PayerRole.agency, employer: false);

    expect(find.text('Agency type'), findsOneWidget);
    expect(find.text('Recruiters (optional)'), findsOneWidget);
    expect(find.text('Industry'), findsNothing);
    expect(find.text('Company size'), findsNothing);
  });

  testWidgets('changing the state clears a city that no longer belongs to it',
      (WidgetTester tester) async {
    await pump(tester, role: PayerRole.company, employer: true);

    _select(tester, 'Head-office state').onChanged('Karnataka');
    await tester.pumpAndSettle();

    final BbSelect<String> city = _select(tester, 'Head-office city');
    expect(city.value, isEmpty);
    expect(city.items, contains('Bengaluru'));
  });

  testWidgets('an empty form is refused at its fields before any save',
      (WidgetTester tester) async {
    final _FakeProfileApi api =
        await pump(tester, role: PayerRole.company, employer: true);

    await tester.tap(find.text('Save company profile'));
    await tester.pumpAndSettle();

    expect(api.submits, 0);
    expect(find.text('Enter a valid 15-character GSTIN.'), findsOneWidget);
  });
}
