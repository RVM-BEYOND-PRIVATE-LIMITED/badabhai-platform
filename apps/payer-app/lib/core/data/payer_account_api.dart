import 'package:equatable/equatable.dart';

import '../auth/payer_http.dart';
import '../auth/payer_token_store.dart';
import 'models.dart';

/// The payer's own account, from `GET /payer/me`. PII-light: `orgName` + `email`
/// + the last 4 of the phone (never the full number). The token, not this body,
/// identifies the payer.
class PayerMe extends Equatable {
  const PayerMe({
    required this.id,
    required this.role,
    required this.status,
    required this.orgName,
    required this.email,
    required this.phoneLast4,
    this.orgRole,
    this.postingOrgName,
    this.registrationComplete = true,
    this.gstinMissing = false,
    this.profileMissingFields = const <String>[],
    this.movedFromCampus = false,
  });

  final String id;
  final String role;
  final String status;
  final String orgName;
  final String email;
  final String phoneLast4;

  /// #2079 — the caller's CURRENT org role (`owner` | `recruiter`), read by the
  /// server from `payer_members` on every call. `null` = no active membership, or
  /// an older API. FAIL-CLOSED: only an explicit `owner` grants Owner powers; treat
  /// `null`/anything else as a recruiter (BBF-AUTHZ-011).
  final String? orgRole;

  /// True only for an explicit `owner` membership.
  bool get isOwner => orgRole == 'owner';

  /// #3105 — has the caller's COMPANY (tenant) completed registration? `false`
  /// holds the payer at the compulsory onboarding screen (no tab bar, no skip).
  /// ADDITIVE: an older API that omits the field reads as `true`, so it never
  /// traps an existing payer at onboarding.
  final bool registrationComplete;

  /// #3122 — the never-blocking company-details reminder. The API names the compulsory
  /// registration fields still missing; an absent/empty list means nothing to ask for.
  final bool gstinMissing;
  final List<String> profileMissingFields;
  final bool movedFromCampus;

  /// ADR-0053 O-10 (#2189 / #2194) — the organisation name a posting this payer
  /// publishes carries: their TENANT's. Equals [orgName] for a solo payer and
  /// for everyone while tenancy is off; for a team member with tenancy on it is
  /// the FOUNDER's company name, which is the name the posting must go out
  /// under because the posting belongs to the team.
  ///
  /// `null` means either an older API that does not send the field, or tenancy
  /// refusing this payer (they can publish nothing). Both fall back to
  /// [orgName], which is what this app did before the field existed.
  final String? postingOrgName;

  factory PayerMe.fromJson(Map<String, dynamic> json) => PayerMe(
        id: json['id'] as String? ?? '',
        role: json['role'] as String? ?? '',
        status: json['status'] as String? ?? '',
        orgName: json['orgName'] as String? ?? '',
        email: json['email'] as String? ?? '',
        phoneLast4: json['phoneLast4'] as String? ?? '',
        // #2079 — addititive; absent on an older API reads as "recruiter".
        orgRole: json['orgRole'] as String?,
        // ADDITIVE: absent on an older API, and null when tenancy refuses.
        postingOrgName: json['postingOrgName'] as String?,
        // #3105 — absent on an older API → true (never force onboarding).
        registrationComplete: json['registration_complete'] as bool? ?? true,
        // #3122 — additive; an older API reads as "no reminder".
        gstinMissing: json['gstin_missing'] as bool? ?? false,
        profileMissingFields: (json['profile_missing_fields'] as List<dynamic>?)
                ?.whereType<String>()
                .toList(growable: false) ??
            const <String>[],
        movedFromCampus: json['moved_from_campus'] as bool? ?? false,
      );

  @override
  List<Object?> get props => <Object?>[
        id,
        role,
        status,
        orgName,
        email,
        phoneLast4,
        orgRole,
        postingOrgName,
        registrationComplete,
        gstinMissing,
        profileMissingFields,
        movedFromCampus,
      ];
}

/// The Account-screen data seam: `GET /payer/me`, `PATCH /payer/me`, and a
/// best-effort `POST /payer/logout`. Kept OFF the [PayerApiClient] interface (the
/// feed/credits seam carries no `/me`) so it is additive; picked MOCK vs REAL by
/// `createPayerAccountApi` behind `kUseMocks`, mirroring `createPayerApiClient`.
abstract interface class PayerAccountApi {
  /// `GET /payer/me` → the signed-in payer's PII-light account.
  Future<PayerMe> fetchMe();

  /// `PATCH /payer/me` — send ONLY changed fields (strict: ≥1 field, unknown key
  /// → 400). `phone` is E164 in, but the response only ever carries `phoneLast4`.
  Future<PayerMe> updateMe({String? orgName, String? phone});

  /// `POST /payer/logout` (204) — best-effort server-side session end.
  Future<void> logout();

  /// TEST-ONLY: immediately delete the signed-in payer's own account
  /// (`POST /payer/me/delete/immediate` — payer-scoped, empty body, no grace).
  /// Reachable only from the [kEnablePayerTestDelete] Account button.
  ///
  /// Contract: any 2xx = success (idempotent — an already-gone payer is still
  /// 200). A non-2xx (401, or a neutral 404 while the server's seam is off)
  /// throws [PayerApiException], which the caller collapses into one general
  /// failure message.
  Future<void> deleteAccountImmediatelyForTest();
}

/// Account get/update/logout over the real `/payer/*` surface.
class HttpPayerAccountApi implements PayerAccountApi {
  HttpPayerAccountApi(this._http);

  final PayerHttp _http;

  /// `GET /payer/me`.
  @override
  Future<PayerMe> fetchMe() async {
    final PayerResponse res = await _http.send(PayerMethod.get, '/payer/me');
    // A non-2xx must NOT decode into a blank [PayerMe] emitted as "ready" — a
    // 5xx/400 would silently blank the account. Surface it so AccountCubit shows
    // the real error state (mirrors HttpPayerAuthApi.refresh's guard).
    if (!res.isSuccess) throw PayerApiException(res.statusCode);
    return PayerMe.fromJson(res.body);
  }

  /// `PATCH /payer/me {orgName?, phone?}` — only the fields supplied are sent, so
  /// a caller passing exactly what changed keeps the body minimal (unknown keys
  /// / a no-op empty body would be a 400 server-side).
  @override
  Future<PayerMe> updateMe({String? orgName, String? phone}) async {
    final Map<String, dynamic> body = <String, dynamic>{};
    if (orgName != null) body['orgName'] = orgName;
    if (phone != null) body['phone'] = phone;
    final PayerResponse res =
        await _http.send(PayerMethod.patch, '/payer/me', body: body);
    // A rejected PATCH (400 unknown key / no-op, 5xx) must not parse into a
    // blank PayerMe that overwrites the shown account — throw so the caller
    // keeps the prior value and surfaces the error.
    if (!res.isSuccess) throw PayerApiException(res.statusCode);
    return PayerMe.fromJson(res.body);
  }

  /// `POST /payer/logout` (204). Best-effort server-side session end; the caller
  /// still clears the token store regardless of the result.
  @override
  Future<void> logout() async {
    await _http.send(PayerMethod.post, '/payer/logout');
  }

  /// TEST-ONLY `POST /payer/me/delete/immediate` with an empty JSON body. The
  /// server derives the payer from the bearer only. Any non-2xx throws so the
  /// caller can surface an honest failure (including the seam-disabled 404).
  @override
  Future<void> deleteAccountImmediatelyForTest() async {
    final PayerResponse res = await _http.send(
      PayerMethod.post,
      '/payer/me/delete/immediate',
      body: <String, dynamic>{},
    );
    if (!res.isSuccess) throw PayerApiException(res.statusCode);
  }
}

/// MOCK `/payer/me` — canned, PII-free account so the Account screen is walkable
/// with no backend. Reads the locked role from [PayerTokenStore] so the mock
/// identity matches the role chosen at login; `phoneLast4` is a masked stub and
/// `updateMe` echoes the edited fields back (never storing a full phone).
class MockPayerAccountApi implements PayerAccountApi {
  MockPayerAccountApi(this._tokens);

  final PayerTokenStore _tokens;

  PayerMe _me = const PayerMe(
    id: 'mock-payer-id',
    role: 'employer',
    status: 'active',
    orgName: 'Kalyani Industries',
    email: 'demo@badabhai.in',
    phoneLast4: '3210',
    postingOrgName: 'Kalyani Industries',
  );

  @override
  Future<PayerMe> fetchMe() async {
    final bool agent = _tokens.role == 'agent';
    _me = PayerMe(
      id: _me.id,
      role: agent ? 'agent' : 'employer',
      status: 'active',
      orgName: agent ? 'Apex Staffing' : 'Kalyani Industries',
      email: 'demo@badabhai.in',
      phoneLast4: _me.phoneLast4,
      // The mock payer is their own tenant, so the two names agree.
      postingOrgName: agent ? 'Apex Staffing' : 'Kalyani Industries',
    );
    return _me;
  }

  @override
  Future<PayerMe> updateMe({String? orgName, String? phone}) async {
    _me = PayerMe(
      id: _me.id,
      role: _me.role,
      status: _me.status,
      orgName: orgName ?? _me.orgName,
      email: _me.email,
      postingOrgName: orgName ?? _me.postingOrgName,
      // A full phone is never stored — only the masked last 4 is kept.
      phoneLast4:
          (phone != null && phone.length >= 4) ? phone.substring(phone.length - 4) : _me.phoneLast4,
    );
    return _me;
  }

  @override
  Future<void> logout() async {}

  /// No-op: the mock has no server-side account to erase. The Account screen's
  /// test-delete flow still runs its local sign-out teardown.
  @override
  Future<void> deleteAccountImmediatelyForTest() async {}
}
