import 'dart:io' show SocketException;

import 'package:flutter_test/flutter_test.dart';

import 'package:payer_app/core/data/job_posting_chat_models.dart';
import 'package:payer_app/core/data/models.dart';
import 'package:payer_app/core/error/payer_failure.dart';
import 'package:payer_app/features/job_posting_chat/domain/chat_message.dart';
import 'package:payer_app/features/job_posting_chat/domain/job_posting_chat_repository.dart';
import 'package:payer_app/features/job_posting_chat/presentation/bloc/job_posting_chat_bloc.dart';

/// Two of the 16 postable trades, as `GET /payer/posting-trades` serves them.
const List<PostingTradeForm> _trades = <PostingTradeForm>[
  PostingTradeForm(
    roleKind: 'cnc_turner',
    roleLabel: 'CNC Turner',
    packId: 'qp_cnc_turning',
    matchSkillId: 'mskill_cnc_turner',
  ),
  PostingTradeForm(
    roleKind: 'welder',
    roleLabel: 'Welder',
    packId: 'qp_welding_trade',
    matchSkillId: 'mskill_welder',
  ),
];

/// A scripted [JobPostingChatRepository] — no HTTP, no locator.
class _FakeRepo implements JobPostingChatRepository {
  _FakeRepo({
    this.opening,
    this.openThrows = false,
    this.transcript,
    this.turns = const <JobPostingChatTurn>[],
    this.sendThrows = false,
    this.publishError,
    this.unmappedFields = const <String>[],
    this.tradesThrowOnce,
  });

  final JobPostingChatTurn? opening;
  final bool openThrows;
  final JobPostingChatTranscript? transcript;
  final List<JobPostingChatTurn> turns;
  final bool sendThrows;
  final PayerApiException? publishError;
  final List<String> unmappedFields;

  /// When set, the FIRST catalogue read throws it (a retry then succeeds).
  Object? tradesThrowOnce;

  String? _sessionId;
  int _turn = 0;
  int openCalls = 0;
  int tradeLoads = 0;
  int publishCalls = 0;
  final List<String> sent = <String>[];
  String? publishedRoleKind;
  String? publishedArea;

  @override
  String? get sessionId => _sessionId;

  @override
  Future<JobPostingChatTurn?> openSession() async {
    openCalls++;
    if (openThrows) throw const PayerApiException(503);
    _sessionId = 'session-1';
    return opening;
  }

  @override
  void resumeSession(String id) => _sessionId = id;

  @override
  Future<JobPostingChatTurn> sendMessage(String text) async {
    sent.add(text);
    if (sendThrows) throw const PayerApiException(500);
    final JobPostingChatTurn turn =
        turns[_turn < turns.length ? _turn : turns.length - 1];
    _turn++;
    return turn;
  }

  @override
  Future<JobPostingChatTranscript?> loadTranscript() async => transcript;

  @override
  Future<List<JobPostingChatSessionSummary>> listSessions() async =>
      const <JobPostingChatSessionSummary>[];

  @override
  Future<List<PostingTradeForm>> loadPostingTrades() async {
    tradeLoads++;
    final Object? error = tradesThrowOnce;
    if (error != null) {
      tradesThrowOnce = null;
      throw error;
    }
    return _trades;
  }

  @override
  Future<PublishJobResult> publish({String? roleKind, String? area}) async {
    publishCalls++;
    publishedRoleKind = roleKind;
    publishedArea = area;
    final PayerApiException? err = publishError;
    if (err != null) throw err;
    return PublishJobResult(
        jobPostingId: 'job-9', unmappedFields: unmappedFields);
  }
}

/// The chat has opened AND its 16-trade catalogue has been read. Since #2635
/// the two run side by side, so a test that sends next waits for both (or the
/// catalogue's own emission would satisfy a later `!sending` wait early).
bool _settled(JobPostingChatState s) =>
    !s.initializing && !s.postingTradesLoading;

/// A bloc whose 16-trade catalogue has loaded — what the publish step needs.
Future<JobPostingChatBloc> _withTrades(_FakeRepo repo) async {
  final JobPostingChatBloc bloc = JobPostingChatBloc(repo);
  bloc.add(const JobPostingChatTradesRequested());
  await bloc.stream
      .firstWhere((JobPostingChatState s) => !s.postingTradesLoading);
  return bloc;
}

JobPostingChatTurn _turn({
  String reply = 'next?',
  JobPostingDraft? draft,
  bool ready = false,
  bool blocked = false,
  List<String> chips = const <String>[],
}) =>
    JobPostingChatTurn(
      sessionId: 'session-1',
      reply: reply,
      draft: draft,
      draftReady: ready,
      blocked: blocked,
      suggestedReplies: chips,
    );

JobPostingChatTranscript _transcript({
  List<JobPostingChatMessageRow> messages = const <JobPostingChatMessageRow>[],
  JobPostingDraft? draft,
  bool ready = false,
}) =>
    JobPostingChatTranscript(
      sessionId: 'web-session-7',
      draft: draft,
      draftReady: ready,
      messages: messages,
    );

void main() {
  group('JobPostingChatBloc — session lifecycle', () {
    test('opens with the canned line, then swaps in the SERVER opening turn',
        () async {
      final _FakeRepo repo = _FakeRepo(
        opening: _turn(reply: 'Kaunsa kaam?', chips: <String>['CNC Setter']),
      );
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);

      expect(bloc.state.messages.single.text, kJobPostingChatOpeningText);

      bloc.add(const JobPostingChatStarted());
      await bloc.stream.firstWhere(_settled);

      expect(bloc.state.messages.first.text, 'Kaunsa kaam?');
      expect(bloc.state.messages.length, 1,
          reason: 'the opener REPLACES bubble 0 — never a second greeting');
      expect(bloc.state.followups, <String>['CNC Setter']);
      await bloc.close();
    });

    test('a failed open SURFACES a banner instead of a silent dead session',
        () async {
      final _FakeRepo repo = _FakeRepo(openThrows: true);
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);

      bloc.add(const JobPostingChatStarted());
      await bloc.stream.firstWhere(_settled);

      expect(bloc.state.sessionFailed, isTrue);
      expect(bloc.state.messages.single.text, kJobPostingChatOpeningText);
      await bloc.close();
    });

    test(
        'CROSS-DEVICE resume binds the given session, hydrates the transcript '
        'AND the draft — no new session is opened', () async {
      // The web-started conversation, picked up on the phone. The draft must
      // come back with it: making the payer re-answer to see what they already
      // built is the failure this endpoint exists to prevent.
      final _FakeRepo repo = _FakeRepo(
        transcript: _transcript(
          messages: const <JobPostingChatMessageRow>[
            JobPostingChatMessageRow(
                fromPayer: false, bodyText: 'Kaunsa kaam?'),
            JobPostingChatMessageRow(fromPayer: true, bodyText: 'CNC Setter'),
          ],
          draft: const JobPostingDraft(
            roleTitle: 'CNC Setter',
            vacancyBand: '2-5',
          ),
          ready: true,
        ),
      );
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);

      bloc.add(const JobPostingChatStarted(resumeSessionId: 'web-session-7'));
      await bloc.stream
          .firstWhere((JobPostingChatState s) => s.messages.length > 1);

      expect(repo.openCalls, 0, reason: 'resuming must not open a new session');
      expect(repo.sessionId, 'web-session-7');
      expect(
        bloc.state.messages.map((ChatMessage m) => m.text),
        <String>['Kaunsa kaam?', 'CNC Setter'],
        reason: 'the stored transcript replaces the canned greeting',
      );
      expect(bloc.state.draft.roleTitle, 'CNC Setter');
      expect(bloc.state.draft.vacancyBand, '2-5');
      expect(bloc.state.draftReady, isTrue);
      await bloc.close();
    });
  });

  group('JobPostingChatBloc — turns', () {
    test('a send appends both bubbles and carries the server draft + chips',
        () async {
      final _FakeRepo repo = _FakeRepo(turns: <JobPostingChatTurn>[
        _turn(
          reply: 'Kitne log?',
          chips: <String>['1', '2-5'],
          draft: const JobPostingDraft(roleTitle: 'CNC Setter'),
        ),
      ]);
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);
      bloc.add(const JobPostingChatStarted());
      await bloc.stream.firstWhere(_settled);

      bloc.add(const JobPostingChatMessageSent('CNC Setter chahiye'));
      await bloc.stream.firstWhere((JobPostingChatState s) => !s.sending);

      expect(
          bloc.state.messages.map((ChatMessage m) => m.text).toList(), <String>[
        kJobPostingChatOpeningText,
        'CNC Setter chahiye',
        'Kitne log?'
      ]);
      expect(bloc.state.followups, <String>['1', '2-5']);
      expect(bloc.state.draft.roleTitle, 'CNC Setter');
      await bloc.close();
    });

    test('a BLOCKED turn keeps the draft it already had and flags the notice',
        () async {
      final _FakeRepo repo = _FakeRepo(turns: <JobPostingChatTurn>[
        _turn(draft: const JobPostingDraft(roleTitle: 'CNC Setter')),
        // The fail-closed fallback: no draft, no chips.
        _turn(reply: 'Dobara likhiye', blocked: true),
      ]);
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);
      bloc.add(const JobPostingChatStarted());
      await bloc.stream.firstWhere(_settled);

      bloc.add(const JobPostingChatMessageSent('CNC Setter'));
      await bloc.stream.firstWhere((JobPostingChatState s) => !s.sending);
      bloc.add(const JobPostingChatMessageSent('my number is …'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => !s.sending && s.lastReplyBlocked);

      expect(bloc.state.lastReplyBlocked, isTrue);
      expect(bloc.state.draft.roleTitle, 'CNC Setter',
          reason: 'a blocked turn must never blank a field already captured');
      await bloc.close();
    });

    test('a failed send marks the bubble FAILED and invents no reply',
        () async {
      final _FakeRepo failing = _FakeRepo(sendThrows: true);
      final JobPostingChatBloc bloc = JobPostingChatBloc(failing);
      bloc.add(const JobPostingChatStarted());
      await bloc.stream.firstWhere(_settled);

      bloc.add(const JobPostingChatMessageSent('CNC Setter'));
      await bloc.stream.firstWhere((JobPostingChatState s) => !s.sending);

      expect(bloc.state.messages.last.status, ChatSendStatus.failed);
      expect(bloc.state.messages.length, 2,
          reason:
              'no assistant bubble is invented for a send that never landed');
      await bloc.close();
    });

    // #1920 — #1911's re-ask: the server refuses a role_title / description and
    // answers with `draft_ready: false` on an otherwise-active turn. That false
    // is DELIBERATE and must un-ready Publish; only a blocked turn (nothing
    // processed) may keep the previous readiness.
    test('a non-blocked re-ask turn UN-readies the publish action (#1920)',
        () async {
      final _FakeRepo repo = _FakeRepo(turns: <JobPostingChatTurn>[
        _turn(
          ready: true,
          draft: const JobPostingDraft(
              roleTitle: 'CNC Setter', vacancyBand: '2-5'),
        ),
        // The re-ask fixture: active, draft_ready:false, the refused title nulled.
        _turn(
          ready: false,
          reply:
              "Workers see the job title, so it can't include a company name. "
              'What is the job title — for example CNC Operator, MIG Welder or Plumber?',
          draft: const JobPostingDraft(vacancyBand: '2-5'),
        ),
      ]);
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);
      bloc.add(const JobPostingChatStarted());
      await bloc.stream.firstWhere(_settled);

      bloc.add(const JobPostingChatMessageSent('ACME CNC Setter'));
      await bloc.stream.firstWhere((JobPostingChatState s) => s.draftReady);
      expect(bloc.state.draft.roleTitle, 'CNC Setter');

      bloc.add(const JobPostingChatMessageSent('CNC Setter'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.messages.length >= 5 && !s.sending);

      expect(bloc.state.draftReady, isFalse,
          reason:
              'the server re-asked a field; Publish must go back to disarmed');
      expect(bloc.state.draft.roleTitle, isNull,
          reason: 'the refused title is null in the re-ask draft');
      await bloc.close();
    });

    test('a BLOCKED turn is the one real transient false — it keeps readiness',
        () async {
      final _FakeRepo repo = _FakeRepo(turns: <JobPostingChatTurn>[
        _turn(
            ready: true, draft: const JobPostingDraft(roleTitle: 'CNC Setter')),
        _turn(reply: 'Dobara likhiye', blocked: true),
      ]);
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);
      bloc.add(const JobPostingChatStarted());
      await bloc.stream.firstWhere(_settled);

      bloc.add(const JobPostingChatMessageSent('CNC Setter'));
      await bloc.stream.firstWhere((JobPostingChatState s) => s.draftReady);

      bloc.add(const JobPostingChatMessageSent('my number is …'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => !s.sending && s.lastReplyBlocked);

      expect(bloc.state.draftReady, isTrue,
          reason: 'a blocked turn processed nothing; do not yank readiness');
      await bloc.close();
    });
  });

  // #2635 — the publish step's trade comes from the 16-trade catalogue.
  group('JobPostingChatBloc — the 16 trades', () {
    test('opening the chat reads the catalogue', () async {
      final _FakeRepo repo = _FakeRepo();
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);
      expect(bloc.state.postingTradesLoading, isTrue);

      bloc.add(const JobPostingChatStarted());
      await bloc.stream
          .firstWhere((JobPostingChatState s) => !s.postingTradesLoading);

      expect(repo.tradeLoads, 1);
      expect(bloc.state.postingTrades, _trades);
      expect(bloc.state.postingTradesFailure, isNull);
      await bloc.close();
    });

    test('a failed read is kept for the publish step, and a retry recovers',
        () async {
      final _FakeRepo repo =
          _FakeRepo(tradesThrowOnce: const SocketException('offline'));
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);

      bloc.add(const JobPostingChatStarted());
      await bloc.stream
          .firstWhere((JobPostingChatState s) => !s.postingTradesLoading);
      expect(bloc.state.postingTrades, isEmpty);
      expect(bloc.state.postingTradesFailure?.kind, PayerFailureKind.network);

      bloc.add(const JobPostingChatTradesRequested());
      await bloc.stream.firstWhere((JobPostingChatState s) =>
          !s.postingTradesLoading && s.postingTrades.isNotEmpty);
      expect(repo.tradeLoads, 2);
      expect(bloc.state.postingTradesFailure, isNull,
          reason: 'a good read clears the old failure');
      await bloc.close();
    });
  });

  group('JobPostingChatBloc — publish', () {
    test('success reports the created posting id', () async {
      final JobPostingChatBloc bloc = await _withTrades(_FakeRepo());
      bloc.add(const JobPostingChatPublishRequested(roleKind: 'welder'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

      expect(bloc.state.publishOutcome, PublishOutcome.success);
      expect(bloc.state.publishedJobId, 'job-9');
      expect(bloc.state.unmappedFields, isEmpty,
          reason: 'a clean publish carries no honesty notice');
      await bloc.close();
    });

    test('success carries the server unmapped_fields onto state for the notice',
        () async {
      final JobPostingChatBloc bloc = await _withTrades(
        _FakeRepo(
            unmappedFields: const <String>['pay_min', 'pay_max', 'shift']),
      );
      bloc.add(const JobPostingChatPublishRequested(roleKind: 'welder'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

      expect(bloc.state.publishOutcome, PublishOutcome.success);
      expect(bloc.state.publishedJobId, 'job-9');
      expect(bloc.state.unmappedFields,
          const <String>['pay_min', 'pay_max', 'shift'],
          reason: 'the screen maps + de-dupes these into a plain-words notice');
      await bloc.close();
    });

    test('400 → incomplete, 409 → conflict, 500 → failed (each honest)',
        () async {
      const Map<int, PublishOutcome> expected = <int, PublishOutcome>{
        400: PublishOutcome.incomplete,
        409: PublishOutcome.conflict,
        500: PublishOutcome.failed,
      };
      for (final MapEntry<int, PublishOutcome> e in expected.entries) {
        final JobPostingChatBloc bloc = await _withTrades(
          _FakeRepo(publishError: PayerApiException(e.key)),
        );
        bloc.add(const JobPostingChatPublishRequested(roleKind: 'welder'));
        await bloc.stream.firstWhere(
            (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);
        expect(bloc.state.publishOutcome, e.value, reason: '${e.key}');
        await bloc.close();
      }
    });

    test('carries the publish-step trade to the repository (#2490)', () async {
      final _FakeRepo repo = _FakeRepo();
      final JobPostingChatBloc bloc = await _withTrades(repo);
      bloc.add(const JobPostingChatPublishRequested(roleKind: 'cnc_turner'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

      expect(repo.publishedRoleKind, 'cnc_turner',
          reason: 'the trade rides the publish call as role_kind');
      await bloc.close();
    });

    // #2635 — the draft the chat creates could never go live without one of
    // the 16 trades (it used to publish with NO role_kind).
    test('no trade picked: refused before anything is sent (#2635)', () async {
      final _FakeRepo repo = _FakeRepo();
      final JobPostingChatBloc bloc = await _withTrades(repo);
      bloc.add(const JobPostingChatPublishRequested());
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

      expect(bloc.state.publishOutcome, PublishOutcome.tradeRequired);
      expect(repo.publishCalls, 0);
      expect(bloc.state.publishing, isFalse);
      await bloc.close();
    });

    test('a role that is not one of the 16 is refused the same way (#2635)',
        () async {
      final _FakeRepo repo = _FakeRepo();
      final JobPostingChatBloc bloc = await _withTrades(repo);
      bloc.add(const JobPostingChatPublishRequested(roleKind: 'plumber'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

      expect(bloc.state.publishOutcome, PublishOutcome.tradeRequired);
      expect(repo.publishCalls, 0);
      await bloc.close();
    });

    test('with the trades not loaded, nothing is sent either (#2635)',
        () async {
      final _FakeRepo repo = _FakeRepo();
      final JobPostingChatBloc bloc = JobPostingChatBloc(repo);
      bloc.add(const JobPostingChatPublishRequested(roleKind: 'welder'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

      expect(bloc.state.publishOutcome, PublishOutcome.tradeRequired);
      expect(repo.publishCalls, 0);
      await bloc.close();
    });

    test('a second refused tap is still heard by the screen (#2635)', () async {
      final JobPostingChatBloc bloc = await _withTrades(_FakeRepo());
      final List<PublishOutcome> outcomes = <PublishOutcome>[];
      final sub = bloc.stream
          .map((JobPostingChatState s) => s.publishOutcome)
          .listen(outcomes.add);

      bloc.add(const JobPostingChatPublishRequested());
      await bloc.stream.firstWhere((JobPostingChatState s) =>
          s.publishOutcome == PublishOutcome.tradeRequired);
      bloc.add(const JobPostingChatPublishRequested());
      await Future<void>.delayed(Duration.zero);
      await Future<void>.delayed(Duration.zero);

      expect(
        outcomes.where((PublishOutcome o) => o == PublishOutcome.tradeRequired),
        hasLength(2),
      );
      await sub.cancel();
      await bloc.close();
    });

    test('carries the publish-step area to the repository (#2493)', () async {
      final _FakeRepo repo = _FakeRepo();
      final JobPostingChatBloc bloc = await _withTrades(repo);
      bloc.add(
        const JobPostingChatPublishRequested(
            roleKind: 'welder', area: 'Chakan'),
      );
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

      expect(repo.publishedArea, 'Chakan');
      await bloc.close();
    });

    test('an empty area publishes with NO area (#2493)', () async {
      final _FakeRepo repo = _FakeRepo();
      final JobPostingChatBloc bloc = await _withTrades(repo);
      bloc.add(const JobPostingChatPublishRequested(roleKind: 'welder'));
      await bloc.stream.firstWhere(
          (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

      expect(repo.publishedArea, isNull);
      await bloc.close();
    });
  });

  group('#3290 — company approval gate on chat publish', () {
    for (final (String status, PublishOutcome outcome)
        in <(String, PublishOutcome)>[
      ('pending', PublishOutcome.approvalPending),
      ('rejected', PublishOutcome.approvalRejected),
      ('suspended', PublishOutcome.approvalSuspended),
    ]) {
      test('a $status company gets $outcome', () async {
        final JobPostingChatBloc bloc = await _withTrades(
          _FakeRepo(
            publishError: PayerApiException(
              403,
              code: kCompanyNotApprovedReason,
              reason: kCompanyNotApprovedReason,
              companyStatus: status,
            ),
          ),
        );
        bloc.add(const JobPostingChatPublishRequested(roleKind: 'welder'));
        await bloc.stream.firstWhere(
            (JobPostingChatState s) => s.publishOutcome != PublishOutcome.none);

        expect(bloc.state.publishOutcome, outcome);
        expect(bloc.state.publishing, isFalse);
        await bloc.close();
      });
    }
  });
}
