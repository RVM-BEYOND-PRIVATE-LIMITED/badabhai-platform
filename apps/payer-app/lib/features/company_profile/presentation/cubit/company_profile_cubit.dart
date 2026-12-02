import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../../../core/data/company_profile_api.dart';
import '../../../../core/data/models.dart';
import '../../../../core/error/api_error_copy.dart';

/// Copy shown when the API refuses a GSTIN another company already registered
/// (`409 Conflict`). GSTINs are public registry data, so this is not an
/// oracle — it is the one fix the payer can act on.
const String kCompanyProfileDuplicateGstin =
    'This GSTIN is already registered to another company.';

/// Copy for the single neutral failure the app shows when nothing more specific
/// is known. Never the server's own sentence.
const String kCompanyProfileSaveError =
    'Could not save your company details. Check the details and retry.';

const String kCompanyProfileLoadError =
    'Could not load your company profile. Retry in a moment.';

/// Loads and saves the caller's OWN company record
/// (`GET/POST /payer/company-profile`). PII is write-only: the model only ever
/// carries the non-PII fields plus presence flags, never the GSTIN/phone/contact
/// values the payer typed.
class CompanyProfileCubit extends Cubit<CompanyProfileState> {
  CompanyProfileCubit(this._api) : super(const CompanyProfileState());

  final PayerCompanyProfileApi _api;

  /// `GET /payer/company-profile`.
  Future<void> load() async {
    emit(
        state.copyWith(status: CompanyProfileStatus.loading, clearError: true));
    try {
      final CompanyProfile profile = await _api.fetchProfile();
      emit(CompanyProfileState(
        status: CompanyProfileStatus.ready,
        profile: profile,
      ));
    } catch (e) {
      emit(CompanyProfileState(
        status: CompanyProfileStatus.error,
        error: ApiErrorCopy.forError(e, context: 'company.profile.load'),
      ));
    }
  }

  /// `POST /payer/company-profile` — create-or-update. Returns `true` only on a
  /// confirmed save; on ANY failure the typed reason is kept in state and the
  /// caller keeps the form (and typed values) so the payer can fix and retry.
  Future<bool> save(CompanyProfileInput input) async {
    emit(state.copyWith(
      status: CompanyProfileStatus.saving,
      clearError: true,
      clearFieldErrors: true,
    ));
    try {
      final CompanyProfile profile = await _api.submitProfile(input);
      emit(CompanyProfileState(
        status: CompanyProfileStatus.ready,
        profile: profile,
      ));
      return true;
    } on PayerApiException catch (e) {
      final bool duplicate = e.isConflict;
      emit(state.copyWith(
        status: CompanyProfileStatus.error,
        error: duplicate
            ? kCompanyProfileDuplicateGstin
            : (e.validationMessage ??
                ApiErrorCopy.forError(e, context: 'company.profile')),
        fieldErrors: duplicate
            ? const <String, String>{
                'gst_number': kCompanyProfileDuplicateGstin
              }
            : e.fieldErrors,
      ));
      return false;
    } catch (e) {
      emit(state.copyWith(
        status: CompanyProfileStatus.error,
        error: ApiErrorCopy.forError(e, context: 'company.profile'),
      ));
      return false;
    }
  }
}

enum CompanyProfileStatus { initial, loading, ready, saving, error }

class CompanyProfileState extends Equatable {
  const CompanyProfileState({
    this.status = CompanyProfileStatus.initial,
    this.profile,
    this.error,
    this.fieldErrors = const <String, String>{},
  });

  final CompanyProfileStatus status;
  final CompanyProfile? profile;
  final String? error;

  /// Server field-level refusals keyed by WIRE field (`gst_number`, `phone` …).
  /// Never a value — safe to render at the matching control.
  final Map<String, String> fieldErrors;

  bool get isBusy =>
      status == CompanyProfileStatus.loading ||
      status == CompanyProfileStatus.saving;

  CompanyProfileState copyWith({
    CompanyProfileStatus? status,
    CompanyProfile? profile,
    String? error,
    Map<String, String>? fieldErrors,
    bool clearError = false,
    bool clearFieldErrors = false,
  }) {
    return CompanyProfileState(
      status: status ?? this.status,
      profile: profile ?? this.profile,
      error: clearError ? null : (error ?? this.error),
      fieldErrors: clearFieldErrors
          ? const <String, String>{}
          : (fieldErrors ?? this.fieldErrors),
    );
  }

  @override
  List<Object?> get props => <Object?>[status, profile, error, fieldErrors];
}
