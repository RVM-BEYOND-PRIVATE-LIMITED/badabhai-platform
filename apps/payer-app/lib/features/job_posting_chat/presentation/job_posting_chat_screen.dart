import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../../core/data/models.dart'
    show kPostingTradeRequiredMessage, companyApprovalBlockedMessage;
import '../../../core/di/locator.dart';
import '../../../core/theme/app_motion.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/widgets/bb_chat_bubble.dart';
import '../../../core/widgets/bb_chip.dart';
import '../../../core/widgets/bb_icon_button.dart';
import '../../../core/widgets/bb_leave_guard.dart';
import '../../../core/widgets/bb_rise_in.dart';
import '../../../core/widgets/bb_skeleton.dart';
import '../../../core/widgets/bb_toast.dart';
import '../../../core/widgets/bb_typing_dots.dart';
import '../domain/chat_message.dart';
import 'bloc/job_posting_chat_bloc.dart';
import 'widgets/draft_preview.dart';
import '../../../core/theme/bb_palette.dart';

/// Banner copy when the chat session could not be opened. Honest about the
/// cause: the connection was not established, and sending retries it.
const String kJobChatSessionFailedLabel =
    'Could not reach the server — sending a message will try again.';

/// Shown when a turn was BLOCKED (pseudonymization failed closed, invariant #3):
/// the payer's last answer was NOT processed, so say so plainly rather than let
/// a canned fallback reply read as "understood".
const String kJobChatBlockedNotice =
    'That did not go through — please rephrase it and send again.';

const String kJobChatTypingLabel = 'Working on it…';

const String kJobChatTitle = 'AI job posting';

/// The composer's Send control — for widget tests (#2596: disabled while the
/// input is empty).
const Key kJobChatSendKey = Key('job_chat_send');

/// The base success copy — byte-identical to the pre-notice behaviour, used
/// whenever the whole draft mapped onto the live posting.
const String kJobChatPublishSuccessMessage =
    'Your job posting was created as a draft — publish it from My jobs.';

/// Friendly labels for the raw draft keys the server could not fold onto the
/// live posting (`PublishJobResult.unmappedFields`), so the honesty notice reads
/// in plain words. `pay_min` + `pay_max` deliberately collapse to one "pay
/// range"; camelCase spellings are accepted too since the wire allows both.
const Map<String, String> kJobChatUnmappedFieldLabels = <String, String>{
  'pay_min': 'pay range',
  'pay_max': 'pay range',
  'payMin': 'pay range',
  'payMax': 'pay range',
  'shift': 'shift',
  'benefits': 'benefits',
  'requirements': 'requirements',
  'city': 'location',
  'needed_by': 'start date',
  'neededBy': 'start date',
};

/// Maps raw unmapped keys to friendly labels, de-duplicated in first-seen order
/// (so `pay_min` + `pay_max` yield a single "pay range"). An unknown key is
/// humanized rather than dropped — the payer is never left guessing which field
/// slipped, even if the server adds one this build does not know yet.
List<String> jobChatFriendlyUnmappedLabels(List<String> raw) {
  final List<String> labels = <String>[];
  for (final String key in raw) {
    final String trimmed = key.trim();
    if (trimmed.isEmpty) continue;
    final String label = kJobChatUnmappedFieldLabels[trimmed] ??
        trimmed.replaceAll(RegExp(r'[_\-]+'), ' ').toLowerCase();
    if (!labels.contains(label)) labels.add(label);
  }
  return labels;
}

/// Natural-language join: `[a] → "a"`, `[a,b] → "a and b"`,
/// `[a,b,c] → "a, b and c"`.
String jobChatJoinLabels(List<String> labels) {
  if (labels.isEmpty) return '';
  if (labels.length == 1) return labels.first;
  final String head = labels.sublist(0, labels.length - 1).join(', ');
  return '$head and ${labels.last}';
}

/// Friendly labels for the worker-card columns the created posting holds NULL
/// (`PublishJobResult.unsetCardFields`, #1727). The two pay bounds and the two
/// experience bounds each collapse to one phrase, because that is how a payer
/// reads them on the card.
const Map<String, String> kJobChatCardFieldLabels = <String, String>{
  'city': 'city',
  'area': 'area',
  'pay_min': 'pay band',
  'pay_max': 'pay band',
  'pay_type': 'pay type',
  'min_experience_years': 'experience',
  'max_experience_years': 'experience',
  'shift': 'shift',
  'needed_by': 'joining time',
  'description': 'description',
  'requirements': 'requirements',
  'benefits': 'benefits',
};

/// Maps the raw card keys to friendly labels, de-duplicated in first-seen order.
/// An unknown key is humanized rather than dropped, on the same terms as
/// [jobChatFriendlyUnmappedLabels].
List<String> jobChatCardGapLabels(List<String> raw) {
  final List<String> labels = <String>[];
  for (final String key in raw) {
    final String trimmed = key.trim();
    if (trimmed.isEmpty) continue;
    final String label = kJobChatCardFieldLabels[trimmed] ??
        trimmed.replaceAll(RegExp(r'[_\-]+'), ' ').toLowerCase();
    if (!labels.contains(label)) labels.add(label);
  }
  return labels;
}

/// The publish-success copy, with up to TWO additive clauses.
///
/// THEY ARE NEVER MERGED, because they say different things. `unmappedFields` is
/// "the interview collected this and the posting had nowhere to put it" — a
/// carry-over failure. `unsetCardFields` is "this column on the worker's card is
/// empty" — nothing was lost, the topic was simply never answered, and publish
/// deliberately never refuses over it. Calling the second one a carry-over
/// failure would be a lie, and calling the first one an empty field would hide a
/// real one.
///
/// The gap clause points at My jobs because that is where the created draft sits
/// and where its edit form is reached — the same place the base message already
/// sends the payer.
String jobChatPublishSuccessMessage(
  List<String> unmappedFields, {
  List<String> unsetCardFields = const <String>[],
}) {
  final StringBuffer out = StringBuffer(kJobChatPublishSuccessMessage);
  final List<String> unmapped = jobChatFriendlyUnmappedLabels(unmappedFields);
  if (unmapped.isNotEmpty) {
    out.write(
      ' A few details did not carry over — add ${jobChatJoinLabels(unmapped)} '
      'on the posting.',
    );
  }
  final List<String> gaps = jobChatCardGapLabels(unsetCardFields);
  if (gaps.isNotEmpty) {
    out.write(
      ' Empty on the worker\'s card: ${jobChatJoinLabels(gaps)} — '
      'fill them in from My jobs before you publish it.',
    );
  }
  return out.toString();
}

/// The AI-assisted job-posting chat (ADR-0035).
///
/// The payer answers a DETERMINISTIC interview (topic bank + ordering + ask
/// bounds live server-side; the LLM only rephrases — invariant #4), and the
/// server builds a `JobPostingDraft`. Nothing is created until the payer taps
/// Publish, which validates that draft against the SAME
/// `PayerCreateJobPostingSchema` the manual form uses and calls the SAME
/// `createForPayer` path.
///
/// The chat NEVER asks for the payer's company/org name and there is no field
/// for it anywhere in this screen — it is auto-filled server-side at publish
/// time (§Decision 3).
///
/// [resumeSessionId] is the CROSS-DEVICE pickup: pass the id from
/// `GET /payer/job-posting-chat/sessions` and this screen binds that existing
/// conversation and hydrates its transcript instead of starting a new one.
class JobPostingChatScreen extends StatelessWidget {
  const JobPostingChatScreen({
    super.key,
    required this.onBack,
    this.resumeSessionId,
    this.onPublished,
    this.onPostedJob,
  });

  final VoidCallback onBack;
  final String? resumeSessionId;

  /// Called after a posting is created, so the host can refresh My-jobs.
  final VoidCallback? onPublished;

  /// Called with the created posting's id after a successful publish, IN PLACE
  /// of [onPublished] + [onBack] — the host lands on Jobs with that card
  /// highlighted (#2596). Unset (or no id on the result) keeps the old pair.
  final ValueChanged<String>? onPostedJob;

  @override
  Widget build(BuildContext context) {
    return BlocProvider<JobPostingChatBloc>(
      create: (_) => locator<JobPostingChatBloc>()
        ..add(JobPostingChatStarted(resumeSessionId: resumeSessionId)),
      child: _ChatView(
        onBack: onBack,
        onPublished: onPublished,
        onPostedJob: onPostedJob,
      ),
    );
  }
}

class _ChatView extends StatefulWidget {
  const _ChatView({required this.onBack, this.onPublished, this.onPostedJob});

  final VoidCallback onBack;
  final VoidCallback? onPublished;
  final ValueChanged<String>? onPostedJob;

  @override
  State<_ChatView> createState() => _ChatViewState();
}

class _ChatViewState extends State<_ChatView> {
  final TextEditingController _controller = TextEditingController();
  final ScrollController _scroll = ScrollController();

  /// True once the payer has opened the structured draft panel. It also opens
  /// itself the first time the engine reports the draft ready.
  bool _draftOpen = false;
  bool _autoOpenedDraft = false;

  /// The publish-step trade pick (#2490) — one of the 16 trades, or null until
  /// picked. Local to the publish step because the interview does not ask for
  /// one. #2635 — required: the draft is never published without it.
  String? _roleKind;

  /// The publish-step area/locality (#2493). Until the payer edits it, the input
  /// follows the interview draft (`draft.area`); after that the payer's value
  /// wins. Blank publishes with `area` absent (city-only card).
  String _area = '';
  bool _areaTouched = false;

  /// #2595 — what to ask before a leave would lose something.
  static const BbLeavePrompt _leavePrompt = BbLeavePrompt(
    title: 'Leave this chat?',
    message: 'Your unsent message and any role or area you picked will be '
        'lost. Messages already sent stay saved.',
    leaveLabel: 'Leave',
    stayLabel: 'Keep chatting',
  );

  /// #2596 — bubbles appended from here on rise in; the opener and a resumed
  /// transcript (already on screen when the chat opens) do not. Set at the
  /// payer's first send.
  int? _riseFrom;

  /// The highest bubble index already handed its entrance, so a bubble that
  /// scrolls out of the lazy list and back is never risen twice.
  int _risenThrough = -1;

  @override
  void dispose() {
    _scroll.dispose();
    _controller.dispose();
    super.dispose();
  }

  /// True when leaving would lose something the server does not have (#2595):
  /// a message typed but not sent, one that FAILED to send, or a role / area
  /// picked for the publish step. A sent conversation is stored server-side
  /// (and resumable from Jobs), so it never counts — and nothing does once the
  /// posting is published.
  bool get _hasUnsavedChanges {
    final JobPostingChatState state = context.read<JobPostingChatBloc>().state;
    if (state.publishOutcome == PublishOutcome.success) return false;
    return _controller.text.trim().isNotEmpty ||
        state.messages.any(
          (ChatMessage m) => m.fromPayer && m.status == ChatSendStatus.failed,
        ) ||
        _roleKind != null ||
        (_areaTouched && _area.trim() != (state.draft.area ?? '').trim());
  }

  /// The header's back arrow: leaves at once unless something would be lost,
  /// and asks first then (the shell asks the same for the system Back).
  void _leave() => _leavePrompt.guard(
        context,
        dirty: _hasUnsavedChanges,
        leave: widget.onBack,
      );

  void _send() {
    final String text = _controller.text;
    if (text.trim().isEmpty) return;
    _sendText(text);
    _controller.clear();
  }

  /// Send an answer from a tap-to-answer chip — the same path as typing it.
  ///
  /// THE CHIP LABEL BECOMES THE PAYER'S ANSWER OF RECORD, verbatim. Nothing here
  /// rewrites or filters it; if a chip is ever wrong, the fix belongs in the
  /// server-side question bank, not in this widget.
  void _sendText(String text) {
    if (text.trim().isEmpty) return;
    final JobPostingChatBloc bloc = context.read<JobPostingChatBloc>();
    _riseFrom ??= bloc.state.messages.length;
    bloc.add(JobPostingChatMessageSent(text));
  }

  void _retry(int index) {
    context.read<JobPostingChatBloc>().add(JobPostingChatRetryRequested(index));
  }

  void _publish() {
    final JobPostingChatState state = context.read<JobPostingChatBloc>().state;
    // Untouched → follow the interview draft; edited → the payer's value wins.
    // Blank stays null, so the body key is ABSENT (NULL area = city-only card).
    final String area =
        (_areaTouched ? _area : (state.draft.area ?? '')).trim();
    context.read<JobPostingChatBloc>().add(
          JobPostingChatPublishRequested(
            roleKind: _roleKind,
            area: area.isEmpty ? null : area,
          ),
        );
  }

  void _animateToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (!_scroll.hasClients) return;
      await _scroll.animateTo(
        _scroll.position.maxScrollExtent,
        duration: AppMotion.base,
        curve: AppMotion.easeOut,
      );
      // A freshly-appended bubble can still be growing maxScrollExtent on the
      // frame the animation starts, so converge on the real end in a few bounded
      // passes rather than parking short of (or past) the newest message.
      for (int step = 0; step < 5; step++) {
        if (!mounted || !_scroll.hasClients) return;
        final double end = _scroll.position.maxScrollExtent;
        if ((_scroll.position.pixels - end).abs() < 0.5) return;
        _scroll.jumpTo(end);
        await WidgetsBinding.instance.endOfFrame;
      }
    });
  }

  /// Surfaces the one-shot publish result and, on success, hands control back to
  /// the host (refresh My-jobs + close).
  void _onPublishOutcome(BuildContext context, JobPostingChatState state) {
    final (String title, String message, IconData icon) =
        switch (state.publishOutcome) {
      PublishOutcome.success => (
          'Posted',
          // Success stays a success toast; the honesty clause about any fields
          // that did not persist is folded in, non-blocking (see the helper).
          jobChatPublishSuccessMessage(
            state.unmappedFields,
            unsetCardFields: state.unsetCardFields,
          ),
          Icons.check_circle_rounded,
        ),
      PublishOutcome.incomplete => (
          'Not yet',
          'A few required details are still missing — keep chatting.',
          Icons.info_rounded,
        ),
      // A 409 means "already published" OR "not ready yet" — the wire does not
      // distinguish them, so this copy must not claim either.
      PublishOutcome.conflict => (
          'Not posted',
          'This chat is either already posted, or the draft is not ready yet.',
          Icons.info_rounded,
        ),
      PublishOutcome.failed => (
          'Not now',
          'Could not post right now. Please try again.',
          Icons.info_rounded,
        ),
      // #2635 — the picker says this inline first; this is the backstop.
      PublishOutcome.tradeRequired => (
          'Not yet',
          kPostingTradeRequiredMessage,
          Icons.info_rounded,
        ),
      // #3290 — the company approval gate refused the publish.
      PublishOutcome.approvalPending => (
          'Cannot publish yet',
          companyApprovalBlockedMessage('pending'),
          Icons.hourglass_bottom_rounded,
        ),
      PublishOutcome.approvalRejected => (
          'Cannot publish yet',
          companyApprovalBlockedMessage('rejected'),
          Icons.hourglass_bottom_rounded,
        ),
      PublishOutcome.approvalSuspended => (
          'Cannot publish yet',
          companyApprovalBlockedMessage('suspended'),
          Icons.hourglass_bottom_rounded,
        ),
      PublishOutcome.none => ('', '', Icons.info_rounded),
    };
    if (title.isEmpty) return;
    showBbToast(context, title: title, message: message, icon: icon);
    if (state.publishOutcome == PublishOutcome.success) {
      final String? jobId = state.publishedJobId;
      final ValueChanged<String>? onPostedJob = widget.onPostedJob;
      if (onPostedJob != null && jobId != null) {
        onPostedJob(jobId);
        return;
      }
      widget.onPublished?.call();
      widget.onBack();
    }
  }

  @override
  Widget build(BuildContext context) {
    return BbLeaveGuard(
      hasUnsavedChanges: () => _hasUnsavedChanges,
      prompt: _leavePrompt,
      child: _buildChat(context),
    );
  }

  Widget _buildChat(BuildContext context) {
    return MultiBlocListener(
      listeners: <BlocListener<JobPostingChatBloc, JobPostingChatState>>[
        BlocListener<JobPostingChatBloc, JobPostingChatState>(
          listenWhen: (JobPostingChatState p, JobPostingChatState c) =>
              c.messages.length > p.messages.length,
          listener: (_, __) => _animateToBottom(),
        ),
        BlocListener<JobPostingChatBloc, JobPostingChatState>(
          listenWhen: (JobPostingChatState p, JobPostingChatState c) =>
              c.publishOutcome != p.publishOutcome &&
              c.publishOutcome != PublishOutcome.none,
          listener: _onPublishOutcome,
        ),
        // The draft panel opens ITSELF the first time the engine says it is
        // ready, so a payer who never taps "View draft" still sees exactly what
        // is about to be created before anything is created.
        BlocListener<JobPostingChatBloc, JobPostingChatState>(
          listenWhen: (JobPostingChatState p, JobPostingChatState c) =>
              c.draftReady && !p.draftReady,
          listener: (_, __) {
            if (_autoOpenedDraft) return;
            setState(() {
              _autoOpenedDraft = true;
              _draftOpen = true;
            });
          },
        ),
      ],
      child: BlocBuilder<JobPostingChatBloc, JobPostingChatState>(
        builder: (BuildContext context, JobPostingChatState state) {
          return Column(
            children: <Widget>[
              _header(state),
              if (state.sessionFailed) _sessionBanner(),
              Expanded(
                child: state.initializing
                    // #2592 — bubble skeletons while the session opens.
                    ? const BbSkeletonList(
                        items: <Widget>[BbSkeletonChat()],
                        padding: EdgeInsets.symmetric(
                          horizontal: AppSpacing.s4,
                          vertical: AppSpacing.s2,
                        ),
                        semanticLabel: 'Opening the chat',
                      )
                    : ListView(
                        controller: _scroll,
                        padding: const EdgeInsets.symmetric(
                          horizontal: AppSpacing.s4,
                          vertical: AppSpacing.s2,
                        ),
                        children: <Widget>[
                          for (int i = 0; i < state.messages.length; i++)
                            _bubble(state.messages[i], i),
                          if (_draftOpen) ...<Widget>[
                            const SizedBox(height: AppSpacing.s3),
                            DraftPreview(
                              draft: state.draft,
                              ready: state.draftReady,
                              publishing: state.publishing,
                              roleKind: _roleKind,
                              onRoleKindChanged: (String? roleKind) =>
                                  setState(() => _roleKind = roleKind),
                              // #2635 — the 16 trades the pick comes from.
                              trades: state.postingTrades,
                              tradesLoading: state.postingTradesLoading,
                              tradesFailure: state.postingTradesFailure,
                              onRetryTrades: () => context
                                  .read<JobPostingChatBloc>()
                                  .add(const JobPostingChatTradesRequested()),
                              area: _areaTouched
                                  ? _area
                                  : (state.draft.area ?? ''),
                              onAreaChanged: (String area) => setState(() {
                                _area = area;
                                _areaTouched = true;
                              }),
                              onPublish: _publish,
                            ),
                          ],
                        ],
                      ),
              ),
              if (state.sending)
                _typingIndicator()
              else if (state.followups.isNotEmpty)
                _followups(state.followups),
              if (state.lastReplyBlocked)
                _notice(
                  icon: Icons.error_rounded,
                  color: context.bb.danger,
                  text: kJobChatBlockedNotice,
                ),
              // #2595 — the app's bottom nav no longer sits under the chat (a
              // full-screen task, like Post), so the composer clears the
              // system gesture inset itself; with no inset, the old gap stays.
              SafeArea(
                top: false,
                minimum: const EdgeInsets.only(bottom: AppSpacing.s2),
                child: _inputBar(),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _bubble(ChatMessage m, int i) {
    final bool failed = m.status == ChatSendStatus.failed;
    // #2596 — a bubble new since the first send rises in once (180ms). The
    // transcript is append-only, so the index is the bubble's identity.
    final int? riseFrom = _riseFrom;
    final bool rise = riseFrom != null && i >= riseFrom && i > _risenThrough;
    if (i > _risenThrough) _risenThrough = i;
    return BbRiseIn(
      key: ValueKey<int>(i),
      animate: rise,
      child: BbChatBubble(
        text: m.text,
        fromPayer: m.fromPayer,
        failed: failed,
        onRetry: failed ? () => _retry(i) : null,
      ),
    );
  }

  Widget _header(JobPostingChatState state) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.gutter,
        AppSpacing.s2,
        AppSpacing.gutter,
        AppSpacing.s2,
      ),
      child: Row(
        children: <Widget>[
          BbIconButton(
            icon: Icons.arrow_back_rounded,
            semanticLabel: 'Back',
            onPressed: _leave,
          ),
          const SizedBox(width: AppSpacing.s3),
          Expanded(
            child: Text(
              kJobChatTitle,
              style: AppTypography.header(
                size: AppTypography.sizeLg,
                weight: FontWeight.w800,
              ),
            ),
          ),
          // The draft is reviewable at ANY time, not only once the engine is
          // done — a payer must never have to guess what has been captured.
          TextButton(
            onPressed: () => setState(() => _draftOpen = !_draftOpen),
            child: Text(
              _draftOpen ? 'Hide draft' : 'View draft',
              style: AppTypography.body(
                size: AppTypography.sizeSm,
                weight: FontWeight.w700,
                color: context.bb.textBrand,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _sessionBanner() {
    return Container(
      width: double.infinity,
      color: context.bb.dangerBg,
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.s4,
        vertical: AppSpacing.s3,
      ),
      child: Row(
        children: <Widget>[
          Icon(Icons.cloud_off_rounded, size: 18, color: context.bb.danger),
          const SizedBox(width: AppSpacing.s2),
          Flexible(
            child: Text(
              kJobChatSessionFailedLabel,
              style: AppTypography.body(
                size: AppTypography.sizeSm,
                color: context.bb.danger,
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// A thin one-line notice above the composer. Additive — never replaces a
  /// bubble, and reads as calm context rather than an error screen.
  Widget _notice({
    required IconData icon,
    required Color color,
    required String text,
  }) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.s4,
        AppSpacing.s1,
        AppSpacing.s4,
        AppSpacing.s1,
      ),
      child: Row(
        children: <Widget>[
          Icon(icon, size: 16, color: color),
          const SizedBox(width: AppSpacing.s2),
          Flexible(
            child: Text(
              text,
              style:
                  AppTypography.body(size: AppTypography.sizeSm, color: color),
            ),
          ),
        ],
      ),
    );
  }

  /// Mounted ONLY while a reply is awaited (`state.sending`), so its dots —
  /// a progress indicator, the one motion allowed to loop — pulse only then
  /// (#2596). With animations disabled they stand still.
  Widget _typingIndicator() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.s4,
        AppSpacing.s1,
        AppSpacing.s4,
        AppSpacing.s2,
      ),
      child: Row(
        children: <Widget>[
          const BbTypingDots(),
          const SizedBox(width: AppSpacing.s2),
          Flexible(
            child: Text(
              kJobChatTypingLabel,
              overflow: TextOverflow.ellipsis,
              style: AppTypography.body(
                size: AppTypography.sizeSm,
                color: context.bb.textMuted,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _followups(List<String> followups) {
    return Container(
      alignment: Alignment.centerLeft,
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.s4,
        AppSpacing.s1,
        AppSpacing.s4,
        AppSpacing.s2,
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: <Widget>[
            for (final String f in followups) ...<Widget>[
              BbChip(label: f, onTap: () => _sendText(f)),
              const SizedBox(width: AppSpacing.s2),
            ],
          ],
        ),
      ),
    );
  }

  Widget _inputBar() {
    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.s4,
        vertical: AppSpacing.s1,
      ),
      child: Row(
        children: <Widget>[
          Expanded(
            child: TextField(
              controller: _controller,
              minLines: 1,
              maxLines: 4,
              textInputAction: TextInputAction.send,
              onSubmitted: (_) => _send(),
              style: AppTypography.body(size: AppTypography.sizeSm),
              // Kit §4: the chat composer is one of the two pill surfaces (with
              // chips). Hairline border, haldi focus ring — no shadow.
              decoration: InputDecoration(
                hintText: 'Type your answer…',
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: AppSpacing.s4,
                  vertical: AppSpacing.s2,
                ),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.chip),
                  borderSide:
                      BorderSide(color: context.bb.borderDefault, width: 1),
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.chip),
                  borderSide:
                      BorderSide(color: context.bb.borderDefault, width: 1),
                ),
                focusedBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.chip),
                  borderSide: BorderSide(color: context.bb.action, width: 1.5),
                ),
              ),
            ),
          ),
          const SizedBox(width: AppSpacing.s2),
          // Deep-blue send: the view's single haldi is the draft-panel Publish
          // CTA, so send is a navy action — and green stays money/WhatsApp only.
          // #2596 — disabled while the input is empty (the navy button's own
          // disabled tokens), so an empty tap can never look like a send.
          ValueListenableBuilder<TextEditingValue>(
            valueListenable: _controller,
            builder: (BuildContext context, TextEditingValue value, Widget? _) {
              final bool canSend = value.text.trim().isNotEmpty;
              return Semantics(
                button: true,
                enabled: canSend,
                label: 'Send',
                child: Material(
                  key: kJobChatSendKey,
                  color: canSend ? context.bb.textBrand : context.bb.disabledBg,
                  shape: const CircleBorder(),
                  child: InkWell(
                    customBorder: const CircleBorder(),
                    onTap: canSend ? _send : null,
                    child: SizedBox(
                      width: AppSpacing.tap,
                      height: AppSpacing.tap,
                      child: Icon(
                        Icons.send_rounded,
                        color: canSend
                            ? context.bb.onBrandSurface
                            : context.bb.textSecondary,
                        size: 22,
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ],
      ),
    );
  }
}
