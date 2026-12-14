import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../../../core/data/models.dart';
import '../../../../core/data/payer_api_client.dart';

/// Drives the REAL Reveal screen: exchanges a granted `unlockId` for an in-app
/// relay handle (`POST /payer/unlocks/:id/reveal`) on open, and — on demand —
/// fetches a MASKED résumé URL (`POST /payer/resume-disclosures`). Both neutral
/// DENYs (`{status:"unavailable"}`) surface as typed states, never exceptions,
/// and NO fabricated name/phone is ever shown.
class RevealCubit extends Cubit<RevealState> {
  RevealCubit(this._api) : super(const RevealState());

  final PayerApiClient _api;

  Future<void> load(String unlockId) async {
    emit(state.copyWith(status: RevealStatus.loading));
    try {
      final RevealResult result = await _api.reveal(unlockId);
      if (!result.revealed) {
        emit(state.copyWith(status: RevealStatus.unavailable));
      } else {
        emit(state.copyWith(
          status: RevealStatus.ready,
          relayHandle: result.relayHandle,
          channel: result.channel,
          expiresAt: result.expiresAt,
        ));
      }
    } catch (_) {
      emit(state.copyWith(status: RevealStatus.error));
    }
    // #2747 — read what the credit opens on EVERY open of this screen. It spends no credit; a
    // 404 keeps today's relay + résumé screen; the neutral body shows nothing new. Never cached,
    // stored or logged (the response is no-store).
    try {
      final ContactReadResult contact = await _api.readContact(unlockId);
      if (isClosed) return;
      emit(state.copyWith(contact: contact));
    } on PayerApiException catch (e) {
      if (e.statusCode == 429 && !isClosed) emit(state.copyWith(contactLimited: true));
    } catch (_) {
      // An outage keeps today's opened screen.
    }
  }

  /// Fetch the signed MASKED-résumé URL for [workerId]. Returns the typed result
  /// so the screen can open/copy the URL on success or toast the neutral deny.
  ///
  /// A thrown [PayerApiException]/transport failure is an OUTAGE, not a deny —
  /// it emits [DisclosureStatus.error] (retryable copy), never `unavailable`
  /// (the neutral-deny copy is reserved for the genuine 200-deny).
  ///
  /// EXCEPT a 429 (review F3): the per-payer disclosure cap (XB-G — a
  /// harvest-VELOCITY limiter) returns 429 before the neutral-deny chokepoint;
  /// retry-inviting copy would actively encourage hammering it, so 429 maps to
  /// the distinct NON-retry [DisclosureStatus.limited]. (A Redis outage also
  /// surfaces as 429 by design — "try later" is the safe message for both.)
  Future<DisclosureResult> discloseResume({
    required String workerId,
    String? jobPostingId,
  }) async {
    emit(state.copyWith(disclosure: DisclosureStatus.loading));
    try {
      final DisclosureResult result = await _api.disclose(
        workerId: workerId,
        jobPostingId: jobPostingId,
      );
      emit(state.copyWith(
        disclosure: result.disclosed
            ? DisclosureStatus.ready
            : result.notAvailable
                ? DisclosureStatus.notAvailable
                : DisclosureStatus.unavailable,
        resumeUrl: result.resumeUrl,
        resumeSource: result.source,
        resumeContentType: result.contentType,
        resumeRetryable: result.retryable,
      ));
      return result;
    } on PayerApiException catch (e) {
      emit(state.copyWith(
        disclosure: e.statusCode == 429
            ? DisclosureStatus.limited
            : DisclosureStatus.error,
      ));
      return const DisclosureResult.unavailable();
    } catch (_) {
      emit(state.copyWith(disclosure: DisclosureStatus.error));
      return const DisclosureResult.unavailable();
    }
  }

  /// Load the caller's OWN masked-resume disclosure history
  /// (`GET /payer/resume-disclosures`, newest-first). PII-free rows. A failure
  /// surfaces as [DisclosureHistoryStatus.error] (the real reason — never a
  /// silent empty list).
  Future<void> loadDisclosures() async {
    emit(state.copyWith(historyStatus: DisclosureHistoryStatus.loading));
    try {
      final List<PayerDisclosure> rows = await _api.listDisclosures();
      emit(state.copyWith(
        historyStatus: DisclosureHistoryStatus.ready,
        disclosures: rows,
      ));
    } catch (_) {
      emit(state.copyWith(historyStatus: DisclosureHistoryStatus.error));
    }
  }
}

enum RevealStatus { initial, loading, ready, unavailable, error }

enum DisclosureStatus {
  idle,
  loading,
  ready,
  unavailable,
  error,
  limited,
  /// #3119 item 5 — Campus has no résumé link to give (`resume_not_available`).
  notAvailable,
}

enum DisclosureHistoryStatus { idle, loading, ready, error }

class RevealState extends Equatable {
  const RevealState({
    this.status = RevealStatus.initial,
    this.relayHandle,
    this.channel,
    this.expiresAt,
    this.disclosure = DisclosureStatus.idle,
    this.resumeUrl,
    this.resumeSource,
    this.resumeContentType,
    this.resumeRetryable = false,
    this.historyStatus = DisclosureHistoryStatus.idle,
    this.disclosures = const <PayerDisclosure>[],
    this.contact,
    this.contactLimited = false,
  });

  final RevealStatus status;
  final String? relayHandle;
  final String? channel;
  final String? expiresAt;
  final DisclosureStatus disclosure;
  final String? resumeUrl;

  /// #3119 item 5 — `campus_own` when the disclosed file is the student's own
  /// Campus upload (a Campus-only job), not a masked BadaBhai PDF.
  final String? resumeSource;

  /// #3119 item 5 — the uploaded file type Campus named (PDF or Word).
  final String? resumeContentType;

  /// #3119 item 5 — Campus could not be reached; "Try again later" is offered.
  final bool resumeRetryable;

  /// #3119 item 5 — the student's own Campus upload, not a masked PDF.
  bool get isCampusOwn => resumeSource == 'campus_own';

  /// The caller's own disclosure history (`GET /payer/resume-disclosures`).
  final DisclosureHistoryStatus historyStatus;
  final List<PayerDisclosure> disclosures;

  /// #2747 — the contact read for this unlock (display only; never stored or logged).
  final ContactReadResult? contact;

  /// The hourly disclosure cap (429) was hit while reading the contact.
  final bool contactLimited;

  /// Human channel label — the relay is an in-app address, never a raw phone.
  String get channelLabel => switch (channel) {
        'proxy_number' => 'Proxy number',
        _ => 'In-app relay',
      };

  RevealState copyWith({
    RevealStatus? status,
    String? relayHandle,
    String? channel,
    String? expiresAt,
    DisclosureStatus? disclosure,
    String? resumeUrl,
    String? resumeSource,
    String? resumeContentType,
    bool? resumeRetryable,
    DisclosureHistoryStatus? historyStatus,
    List<PayerDisclosure>? disclosures,
    ContactReadResult? contact,
    bool? contactLimited,
  }) {
    return RevealState(
      status: status ?? this.status,
      relayHandle: relayHandle ?? this.relayHandle,
      channel: channel ?? this.channel,
      expiresAt: expiresAt ?? this.expiresAt,
      disclosure: disclosure ?? this.disclosure,
      resumeUrl: resumeUrl ?? this.resumeUrl,
      resumeSource: resumeSource ?? this.resumeSource,
      resumeContentType: resumeContentType ?? this.resumeContentType,
      resumeRetryable: resumeRetryable ?? this.resumeRetryable,
      historyStatus: historyStatus ?? this.historyStatus,
      disclosures: disclosures ?? this.disclosures,
      contact: contact ?? this.contact,
      contactLimited: contactLimited ?? this.contactLimited,
    );
  }

  @override
  List<Object?> get props => <Object?>[
        status,
        relayHandle,
        channel,
        expiresAt,
        disclosure,
        resumeUrl,
        resumeSource,
        resumeContentType,
        resumeRetryable,
        historyStatus,
        disclosures,
        contact,
        contactLimited,
      ];
}
