import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get_it/get_it.dart';

import 'package:payer_app/app.dart';
import 'package:payer_app/core/auth/payer_token_store.dart';
import 'package:payer_app/core/data/mock_payer_api_client.dart';
import 'package:payer_app/core/data/payer_account_api.dart';
import 'package:payer_app/core/di/locator.dart';
import 'package:payer_app/core/widgets/bb_bottom_nav.dart';

/// #3105 — when `GET /payer/me` says the company is incomplete, the app ROOT is
/// the registration screen: no tab bar, no back-out, no skip. The same session
/// with `registration_complete: true` keeps the normal shell.
class _FakeAccountApi implements PayerAccountApi {
  _FakeAccountApi(this.me);
  final PayerMe me;

  @override
  Future<PayerMe> fetchMe() async => me;

  @override
  Future<PayerMe> updateMe({String? orgName, String? phone}) async => me;

  @override
  Future<void> logout() async {}

  @override
  Future<void> deleteAccountImmediatelyForTest() async {}
}

PayerMe _me({required bool complete}) => PayerMe(
      id: 'p1',
      role: 'employer',
      status: 'active',
      orgName: 'Kalyani Industries',
      email: 'demo@badabhai.in',
      phoneLast4: '3210',
      registrationComplete: complete,
    );

void main() {
  setUp(() async {
    await GetIt.instance.reset();
  });

  Future<void> bootIncomplete(WidgetTester tester) async {
    setupLocator(
      apiClient: MockPayerApiClient(),
      accountApi: _FakeAccountApi(_me(complete: false)),
      secureStore: InMemoryKeyValueStore(),
    );
    // A persisted bearer makes bootstrap resolve `/payer/me` immediately.
    await locator<PayerTokenStore>()
        .save(accessToken: 't', payerId: 'p1', role: 'employer');
    await tester.pumpWidget(const PayerApp());
    await tester.pumpAndSettle();
  }

  testWidgets('an incomplete company lands on onboarding as the ROOT — no tabs',
      (WidgetTester tester) async {
    tester.view.physicalSize = const Size(400, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await bootIncomplete(tester);

    expect(find.text('Company registration'), findsOneWidget);
    expect(
        find.textContaining('Complete your company details'), findsOneWidget);
    expect(find.byType(BbBottomNav), findsNothing);
    // No back affordance: onboarding is the root, not a pushed page.
    expect(find.byIcon(Icons.arrow_back_rounded), findsNothing);
    // The form is the shared company-profile form.
    expect(find.text('GSTIN'), findsOneWidget);
    expect(find.text('Company size'), findsOneWidget);
    // ...and there is no skip.
    expect(find.textContaining('Skip'), findsNothing);
  });

  testWidgets('a completed company keeps the normal shell', (
    WidgetTester tester,
  ) async {
    tester.view.physicalSize = const Size(400, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    setupLocator(
      apiClient: MockPayerApiClient(),
      accountApi: _FakeAccountApi(_me(complete: true)),
      secureStore: InMemoryKeyValueStore(),
    );
    await locator<PayerTokenStore>()
        .save(accessToken: 't', payerId: 'p1', role: 'employer');
    await tester.pumpWidget(const PayerApp());
    await tester.pumpAndSettle();

    expect(find.text('Company registration'), findsNothing);
    expect(find.byType(BbBottomNav), findsOneWidget);
  });
}
