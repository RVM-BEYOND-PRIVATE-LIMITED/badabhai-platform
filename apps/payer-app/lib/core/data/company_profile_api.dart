import 'package:equatable/equatable.dart';

import '../auth/payer_http.dart';
import '../auth/payer_token_store.dart';
import 'models.dart';

/// Company-size bands — mirrors the API's `ADMIN_COMPANY_SIZE_BANDS`. A closed
/// enum of wire values; the label shown is the value itself ("51-200 employees").
const List<String> kCompanySizeBands = <String>[
  '1-10',
  '11-50',
  '51-200',
  '201-500',
  '501-1000',
  '1000+',
];

/// Agency kinds — mirrors the API's `ADMIN_AGENCY_TYPES`.
const List<String> kAgencyTypes = <String>[
  'placement_agency',
  'contractor',
  'training_partner',
  'consultant',
];

/// GSTIN: 2-digit state code, PAN, entity digit, `Z`, check character. The API
/// normalises (trim + upper-case) before validating; the app does the same.
final RegExp kGstinPattern =
    RegExp(r'^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');

/// `GET` / `POST /payer/company-profile` — the caller's OWN company record.
///
/// Non-PII fields come back in full; PII (GSTIN, company phone, contact person,
/// address, company email) is WRITE-ONLY and only surfaces as presence flags
/// ([hasGstin], [hasCompanyContact]). `verificationStatus` is admin-owned.
class CompanyProfile extends Equatable {
  const CompanyProfile({
    required this.hasProfile,
    required this.kind,
    required this.verificationStatus,
    required this.website,
    required this.hqCity,
    required this.hqState,
    required this.industry,
    required this.companySize,
    required this.hiringLocations,
    required this.agencyType,
    required this.operatingCities,
    required this.recruiterCount,
    required this.hasGstin,
    required this.hasCompanyContact,
    required this.profileUpdatedAt,
  });

  final bool hasProfile;

  /// `employer` (company) | `agent` (agency) — the stored account role.
  final String kind;
  final String verificationStatus;
  final String? website;
  final String? hqCity;
  final String? hqState;
  final String? industry;
  final String? companySize;
  final List<String> hiringLocations;
  final String? agencyType;
  final List<String> operatingCities;
  final int? recruiterCount;
  final bool hasGstin;
  final bool hasCompanyContact;
  final String? profileUpdatedAt;

  bool get isEmployer => kind == 'employer';

  factory CompanyProfile.fromJson(Map<String, dynamic> json) => CompanyProfile(
        hasProfile: json['has_profile'] as bool? ?? false,
        kind: json['kind'] as String? ?? '',
        verificationStatus: json['verification_status'] as String? ?? 'pending',
        website: json['website'] as String?,
        hqCity: json['hq_city'] as String?,
        hqState: json['hq_state'] as String?,
        industry: json['industry'] as String?,
        companySize: json['company_size'] as String?,
        hiringLocations: _strings(json['hiring_locations']),
        agencyType: json['agency_type'] as String?,
        operatingCities: _strings(json['operating_cities']),
        recruiterCount: (json['recruiter_count'] as num?)?.toInt(),
        hasGstin: json['has_gstin'] as bool? ?? false,
        hasCompanyContact: json['has_company_contact'] as bool? ?? false,
        profileUpdatedAt: json['profile_updated_at'] as String?,
      );

  @override
  List<Object?> get props => <Object?>[
        hasProfile,
        kind,
        verificationStatus,
        website,
        hqCity,
        hqState,
        industry,
        companySize,
        hiringLocations,
        agencyType,
        operatingCities,
        recruiterCount,
        hasGstin,
        hasCompanyContact,
        profileUpdatedAt,
      ];
}

List<String> _strings(Object? value) => value is List
    ? value.whereType<String>().toList(growable: false)
    : const <String>[];

/// The write payload for `POST /payer/company-profile`. Exactly one role's shape
/// is sent — [employer] decides whether the employer-only or agency-only keys
/// ride along, matching the API's strict union body.
///
/// PII rides the body only; the response never echoes it back.
class CompanyProfileInput {
  const CompanyProfileInput({
    required this.gstNumber,
    required this.phone,
    required this.contactPerson,
    required this.hqCity,
    required this.hqState,
    required this.employer,
    this.address,
    this.website,
    this.email,
    this.industry,
    this.companySize,
    this.hiringLocations = const <String>[],
    this.agencyType,
    this.operatingCities = const <String>[],
    this.recruiterCount,
  });

  /// `employer` picks the company shape; `agent` picks the agency shape.
  final bool employer;

  final String gstNumber;
  final String phone;
  final String contactPerson;
  final String hqCity;
  final String hqState;
  final String? address;
  final String? website;
  final String? email;
  final String? industry;
  final String? companySize;
  final List<String> hiringLocations;
  final String? agencyType;
  final List<String> operatingCities;
  final int? recruiterCount;

  Map<String, dynamic> toJson() {
    final Map<String, dynamic> body = <String, dynamic>{
      'gst_number': gstNumber.trim().toUpperCase(),
      'phone': phone.trim(),
      'contact_person': contactPerson.trim(),
      'hq_city': hqCity.trim(),
      'hq_state': hqState.trim(),
      'terms_accepted': true,
      if (address != null && address!.trim().isNotEmpty)
        'address': address!.trim(),
      if (website != null && website!.trim().isNotEmpty)
        'website': website!.trim(),
      if (email != null && email!.trim().isNotEmpty) 'email': email!.trim(),
    };
    if (employer) {
      body['industry'] = industry?.trim() ?? '';
      body['company_size'] = companySize;
      if (hiringLocations.isNotEmpty) {
        body['hiring_locations'] = hiringLocations;
      }
    } else {
      body['agency_type'] = agencyType;
      if (operatingCities.isNotEmpty) {
        body['operating_cities'] = operatingCities;
      }
      if (recruiterCount != null) body['recruiter_count'] = recruiterCount;
    }
    return body;
  }
}

/// #3116 — the company's logo, as a short-lived signed link plus its stored type.
class CompanyLogo {
  const CompanyLogo({
    this.logoUrl,
    this.contentType,
    this.updatedAt,
  });

  final String? logoUrl;
  final String? contentType;
  final String? updatedAt;

  bool get hasLogo => logoUrl != null && logoUrl!.isNotEmpty;

  factory CompanyLogo.fromJson(Map<String, dynamic> json) => CompanyLogo(
        logoUrl: json['logo_url'] as String?,
        contentType: json['content_type'] as String?,
        updatedAt: json['updated_at'] as String?,
      );
}

/// The image types the API accepts; the same limits as the web upload (#3115).
const List<String> kCompanyLogoContentTypes = <String>[
  'image/png',
  'image/jpeg',
  'image/webp',
];
const int kCompanyLogoMaxBytes = 1048576;

/// The company-registration data seam: `GET` and `POST /payer/company-profile`.
/// Kept OFF [PayerApiClient] (that interface carries no company record) so it is
/// additive; picked MOCK vs REAL in the locator, mirroring the account seam.
abstract interface class PayerCompanyProfileApi {
  /// `GET /payer/company-profile` — the caller's OWN record. A missing profile is
  /// NOT an error: the API answers `has_profile: false` with null fields.
  Future<CompanyProfile> fetchProfile();

  /// `POST /payer/company-profile` — create-or-update the caller's OWN record.
  /// A duplicate GSTIN is a 409 ([PayerApiException.isConflict]); a field refusal
  /// is a 400 carrying [PayerApiException.fieldErrors].
  Future<CompanyProfile> submitProfile(CompanyProfileInput input);

  /// #3116 — the company's own logo. A missing/disabled logo store reads as an empty logo.
  Future<CompanyLogo> fetchLogo();

  /// Mint an upload link, PUT the bytes, then register the key.
  Future<CompanyLogo> uploadLogo({
    required List<int> bytes,
    required String contentType,
  });

  /// Remove the company's logo. Removing one that is not there is not an error.
  Future<void> deleteLogo();
}

/// REAL `GET/POST /payer/company-profile` over [PayerHttp].
class HttpPayerCompanyProfileApi implements PayerCompanyProfileApi {
  HttpPayerCompanyProfileApi(this._http);

  final PayerHttp _http;

  @override
  Future<CompanyProfile> fetchProfile() async {
    final PayerResponse res =
        await _http.send(PayerMethod.get, '/payer/company-profile');
    if (!res.isSuccess) throw _failure(res);
    return CompanyProfile.fromJson(res.body);
  }

  @override
  Future<CompanyProfile> submitProfile(CompanyProfileInput input) async {
    final PayerResponse res = await _http.send(
      PayerMethod.post,
      '/payer/company-profile',
      body: input.toJson(),
    );
    if (!res.isSuccess) throw _failure(res);
    return CompanyProfile.fromJson(res.body);
  }

  @override
  Future<CompanyLogo> fetchLogo() async {
    final PayerResponse res =
        await _http.send(PayerMethod.get, '/payer/company-profile/logo');
    if (!res.isSuccess) throw _failure(res);
    return CompanyLogo.fromJson(res.body);
  }

  @override
  Future<CompanyLogo> uploadLogo({
    required List<int> bytes,
    required String contentType,
  }) async {
    final PayerResponse signed = await _http.send(
      PayerMethod.post,
      '/payer/company-profile/logo/upload-url',
      body: <String, dynamic>{'content_type': contentType},
    );
    if (!signed.isSuccess) throw _failure(signed);
    final String? uploadUrl = signed.body['upload_url'] as String?;
    final String? storageKey = signed.body['storage_key'] as String?;
    if (uploadUrl == null || storageKey == null) {
      throw const PayerApiException(502);
    }
    await _http.uploadBytes(Uri.parse(uploadUrl), bytes, contentType);
    final PayerResponse registered = await _http.send(
      PayerMethod.put,
      '/payer/company-profile/logo',
      body: <String, dynamic>{'storage_key': storageKey},
    );
    if (!registered.isSuccess) throw _failure(registered);
    return CompanyLogo.fromJson(registered.body);
  }

  @override
  Future<void> deleteLogo() async {
    final PayerResponse res =
        await _http.send(PayerMethod.delete, '/payer/company-profile/logo');
    if (!res.isSuccess) throw _failure(res);
  }

  /// A refused call as a typed [PayerApiException]: the machine `code`/`reason`
  /// and the server's FIELD issues (never a value) when the body names them.
  static PayerApiException _failure(PayerResponse res) {
    final Map<String, String> fieldErrors = _fieldErrors(res.body);
    return PayerApiException(
      res.statusCode,
      code: _codeOf(res.body),
      validationMessage: fieldErrors.isEmpty ? null : fieldErrors.values.first,
      fieldErrors: fieldErrors,
    );
  }

  static String? _codeOf(Map<String, dynamic> body) {
    final Object? top = body['code'];
    if (top is String && top.isNotEmpty) return top;
    final Object? error = body['error'];
    if (error is Map) {
      final Object? nested = error['code'];
      if (nested is String && nested.isNotEmpty) return nested;
      final Object? reason = error['reason'];
      if (reason is String && reason.isNotEmpty) return reason;
    }
    return null;
  }

  /// Read `{ error: { issues: [{ path, message }] } }` (or a flat `issues`) into
  /// a field → message map. The API builds each message from a FIELD NAME and a
  /// fixed reason, never the refused value, so it is safe to render.
  static Map<String, String> _fieldErrors(Map<String, dynamic> body) {
    final Object? error = body['error'];
    final Object? raw = error is Map ? error['issues'] : null;
    final Object? flat = body['issues'];
    final Object? issues = raw ?? flat;
    if (issues is! List) return const <String, String>{};
    final Map<String, String> out = <String, String>{};
    for (final Object? item in issues) {
      if (item is! Map) continue;
      final Object? path = item['path'];
      final Object? message = item['message'];
      if (message is! String || message.isEmpty) continue;
      final String field = path is String ? path.split('.').first : '';
      if (field.isNotEmpty) out.putIfAbsent(field, () => message);
    }
    return out;
  }
}

/// MOCK `/payer/company-profile` — a role-aware canned record so the onboarding
/// and edit screens are walkable with no backend. PII is never stored beyond the
/// single submit: only the non-PII fields and presence flags are kept.
class MockPayerCompanyProfileApi implements PayerCompanyProfileApi {
  MockPayerCompanyProfileApi(this._tokens);

  final PayerTokenStore _tokens;

  CompanyProfile? _profile;

  @override
  Future<CompanyProfile> fetchProfile() async {
    final bool agent = _tokens.role == 'agent';
    _profile ??= CompanyProfile(
      hasProfile: true,
      kind: agent ? 'agent' : 'employer',
      verificationStatus: 'pending',
      website: agent ? null : 'https://kalyani.example',
      hqCity: 'Pune',
      hqState: 'Maharashtra',
      industry: agent ? null : 'Manufacturing',
      companySize: agent ? null : '51-200',
      hiringLocations: agent ? const <String>[] : const <String>['Pune'],
      agencyType: agent ? 'placement_agency' : null,
      operatingCities: agent ? const <String>['Pune'] : const <String>[],
      recruiterCount: agent ? 12 : null,
      hasGstin: true,
      hasCompanyContact: true,
      profileUpdatedAt: '2026-12-01T00:00:00.000Z',
    );
    return _profile!;
  }

  @override
  Future<CompanyProfile> submitProfile(CompanyProfileInput input) async {
    final bool agent = !input.employer;
    _profile = CompanyProfile(
      hasProfile: true,
      kind: input.employer ? 'employer' : 'agent',
      verificationStatus: 'pending',
      website: input.website,
      hqCity: input.hqCity,
      hqState: input.hqState,
      industry: agent ? null : input.industry,
      companySize: agent ? null : input.companySize,
      hiringLocations: agent ? const <String>[] : input.hiringLocations,
      agencyType: agent ? input.agencyType : null,
      operatingCities: agent ? input.operatingCities : const <String>[],
      recruiterCount: agent ? input.recruiterCount : null,
      hasGstin: true,
      hasCompanyContact: true,
      profileUpdatedAt: '2026-12-02T00:00:00.000Z',
    );
    return _profile!;
  }

  CompanyLogo _logo = const CompanyLogo();

  @override
  Future<CompanyLogo> fetchLogo() async => _logo;

  @override
  Future<CompanyLogo> uploadLogo({
    required List<int> bytes,
    required String contentType,
  }) async {
    _logo = const CompanyLogo(
      logoUrl: 'https://example.test/company-logo.png',
      contentType: 'image/png',
    );
    return _logo;
  }

  @override
  Future<void> deleteLogo() async {
    _logo = const CompanyLogo();
  }
}
