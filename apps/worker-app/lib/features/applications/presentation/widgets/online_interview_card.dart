import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../../core/api/api_models.dart';
import '../../../../core/di/locator.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/theme/bb_palette.dart';
import '../../../../core/theme/onboarding_theme.dart';
import '../../../../core/util/date_label.dart';
import '../../../../core/widgets/bb_button.dart';
import '../../../../core/widgets/kit/kit_card.dart';
import '../../../../core/widgets/kit/kit_micro_label.dart';
import '../../domain/applications_repository.dart';

/// Opens an external link (the Google Meet or recording URL). Injectable so
/// widget tests can observe the tap without a real browser plugin.
typedef OnlineInterviewLinkOpener = Future<bool> Function(Uri uri);

Future<bool> _launchExternal(Uri uri) =>
    launchUrl(uri, mode: LaunchMode.externalApplication);

/// Only an absolute HTTPS URL can become a Meet / recording button — a null,
/// empty or non-https value is treated as absent, never passed to the launcher.
Uri? safeInterviewUrl(String? raw) {
  final String value = (raw ?? '').trim();
  if (value.isEmpty) return null;
  final Uri? uri = Uri.tryParse(value);
  if (uri == null || uri.scheme != 'https' || uri.host.isEmpty) return null;
  return uri;
}

/// Opens [uri] in the browser and, if the phone cannot open it, tells the
/// worker in a snackbar rather than leaving a dead tap.
Future<void> openExternalLink(
  BuildContext context,
  Uri uri, {
  OnlineInterviewLinkOpener? opener,
}) async {
  bool opened = false;
  try {
    opened = await (opener ?? _launchExternal)(uri);
  } catch (_) {
    opened = false;
  }
  if (!opened && context.mounted) {
    ScaffoldMessenger.of(context)
      ..clearSnackBars()
      ..showSnackBar(
        const SnackBar(content: Text('Link open nahi hua. Dobara try karein.')),
      );
  }
}

/// The interview card shared by the applied-jobs row and the full screen.
///
/// Scheduled: the IST-local date + time, the duration, a Join Google Meet
/// button only when `meeting_url` is non-null, and the recording button only
/// once `recording_status == available` and `recording_url` is present.
/// Cancelled: a cancelled line and NEVER a Meet button (a recording link is
/// still shown if the server says it is available).
class OnlineInterviewDetails extends StatelessWidget {
  const OnlineInterviewDetails({
    super.key,
    required this.interview,
    this.opener,
    this.onOpenDetails,
  });

  final WorkerOnlineInterview interview;
  final OnlineInterviewLinkOpener? opener;

  /// When set, the header carries a 48dp button to the full-screen page.
  final VoidCallback? onOpenDetails;

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    final Uri? meet = interview.isScheduled
        ? safeInterviewUrl(interview.meetingUrl)
        : null;
    final Uri? recording = interview.hasRecording
        ? safeInterviewUrl(interview.recordingUrl)
        : null;
    final DateTime? when = interview.interviewAt;

    return KitCard(
      padding: const EdgeInsets.fromLTRB(14, 8, 8, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Row(
            children: <Widget>[
              Icon(Icons.videocam_outlined, size: 18, color: p.textBrand),
              const SizedBox(width: 8),
              const Expanded(child: KitMicroLabel('ONLINE INTERVIEW')),
              if (onOpenDetails != null)
                IconButton(
                  onPressed: onOpenDetails,
                  icon: const Icon(Icons.chevron_right),
                  color: p.textBrand,
                  tooltip: 'Open online interview',
                )
              else
                const SizedBox(height: 48),
            ],
          ),
          Padding(
            padding: const EdgeInsets.only(right: 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                if (interview.isCancelled)
                  Text(
                    'Online interview cancelled.',
                    style: OnboardingTypography.inter(
                      size: 15,
                      weight: FontWeight.w700,
                      color: p.textPrimary,
                    ),
                  )
                else if (interview.isScheduled) ...<Widget>[
                  Text(
                    when == null
                        ? 'Interview time to be confirmed'
                        : dateTimeLabel(when),
                    style: OnboardingTypography.inter(
                      size: 15,
                      weight: FontWeight.w700,
                      color: p.textPrimary,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    '${interview.durationMinutes} min',
                    style: OnboardingTypography.bodyMuted(
                      color: p.textSecondary,
                    ),
                  ),
                ],
                if (meet != null) ...<Widget>[
                  const SizedBox(height: 12),
                  BbButton(
                    label: 'Join Google Meet',
                    variant: BbButtonVariant.navy,
                    size: BbButtonSize.md,
                    block: true,
                    iconLeft: Icons.video_call_outlined,
                    onPressed: () =>
                        openExternalLink(context, meet, opener: opener),
                  ),
                ],
                if (recording != null) ...<Widget>[
                  const SizedBox(height: 8),
                  BbButton(
                    label: 'Recording dekhein',
                    variant: BbButtonVariant.outline,
                    size: BbButtonSize.md,
                    block: true,
                    iconLeft: Icons.play_circle_outline,
                    onPressed: () =>
                        openExternalLink(context, recording, opener: opener),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

enum _InterviewViewState { loading, hidden, none, found, failed }

/// #3294 — the inline online-interview section under a Campus application.
///
/// Reads `GET /worker/applications/:applicationId/online-interview` freshly
/// each time the row mounts (never cached: the answer carries the Meet link).
/// A 404 hides the section; a 200 with `interview: null` says none is
/// scheduled yet. Only errors other than 404 show a retry line.
class OnlineInterviewSection extends StatefulWidget {
  const OnlineInterviewSection({
    super.key,
    required this.applicationId,
    this.openLink,
    this.onOpenDetails,
  });

  final String applicationId;
  final OnlineInterviewLinkOpener? openLink;
  final VoidCallback? onOpenDetails;

  @override
  State<OnlineInterviewSection> createState() => _OnlineInterviewSectionState();
}

class _OnlineInterviewSectionState extends State<OnlineInterviewSection> {
  _InterviewViewState _view = _InterviewViewState.loading;
  WorkerOnlineInterview? _interview;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(OnlineInterviewSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.applicationId != widget.applicationId) {
      _load();
    }
  }

  Future<void> _load() async {
    setState(() {
      _view = _InterviewViewState.loading;
      _interview = null;
    });
    try {
      final OnlineInterviewRead read = await locator<ApplicationsRepository>()
          .onlineInterview(widget.applicationId);
      if (!mounted) return;
      if (read.hidden) {
        setState(() => _view = _InterviewViewState.hidden);
        return;
      }
      final WorkerOnlineInterview? interview = read.interview;
      if (interview == null) {
        setState(() => _view = _InterviewViewState.none);
        return;
      }
      setState(() {
        _interview = interview;
        _view = _InterviewViewState.found;
      });
    } on Failure catch (failure) {
      if (!mounted) return;
      // A dead session is handled app-wide; don't add a retry row under a row
      // that is about to leave the screen.
      if (failure is UnauthorizedFailure || failure is ConsentRequiredFailure) {
        setState(() => _view = _InterviewViewState.hidden);
        return;
      }
      setState(() => _view = _InterviewViewState.failed);
    }
  }

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    switch (_view) {
      case _InterviewViewState.loading:
      case _InterviewViewState.hidden:
        return const SizedBox.shrink();
      case _InterviewViewState.none:
        return Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Icon(Icons.videocam_off_outlined, size: 18, color: p.textMuted),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Online interview abhi schedule nahi hui.',
                  style: OnboardingTypography.bodyMuted(color: p.textSecondary),
                ),
              ),
            ],
          ),
        );
      case _InterviewViewState.failed:
        return Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Row(
            children: <Widget>[
              Icon(Icons.error_outline, size: 18, color: p.danger),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Online interview details load nahi hui.',
                  style: OnboardingTypography.bodyMuted(color: p.textSecondary),
                ),
              ),
              TextButton(onPressed: _load, child: const Text('Try again')),
            ],
          ),
        );
      case _InterviewViewState.found:
        return Padding(
          padding: const EdgeInsets.only(bottom: 4),
          child: OnlineInterviewDetails(
            interview: _interview!,
            opener: widget.openLink,
            onOpenDetails: widget.onOpenDetails,
          ),
        );
    }
  }
}
