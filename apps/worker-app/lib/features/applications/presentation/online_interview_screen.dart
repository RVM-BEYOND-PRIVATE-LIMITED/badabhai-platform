import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_models.dart';
import '../../../core/di/locator.dart';
import '../../../core/error/failure.dart';
import '../../../core/theme/bb_palette.dart';
import '../../../core/widgets/bb_status_view.dart';
import '../../../core/widgets/onboarding/shift_blue_header.dart';
import '../../../core/theme/onboarding_theme.dart';
import '../domain/applications_repository.dart';
import 'widgets/online_interview_card.dart';

/// #3294 — full-screen view of one Campus application's online interview.
///
/// Reached from the applied-jobs interview card. It reads the route freshly on
/// every open (no cache: the answer carries the Meet link). A neutral 404
/// (rollout off / not this worker's application) shows nothing; `interview:
/// null` says no interview is scheduled yet.
class OnlineInterviewScreen extends StatefulWidget {
  const OnlineInterviewScreen({
    super.key,
    required this.applicationId,
    this.openLink,
  });

  final String applicationId;
  final OnlineInterviewLinkOpener? openLink;

  @override
  State<OnlineInterviewScreen> createState() => _OnlineInterviewScreenState();
}

class _OnlineInterviewScreenState extends State<OnlineInterviewScreen> {
  bool _loading = true;
  bool _hidden = false;
  bool _failed = false;
  OnlineInterviewRead? _read;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _hidden = false;
      _failed = false;
    });
    try {
      final OnlineInterviewRead read = await locator<ApplicationsRepository>()
          .onlineInterview(widget.applicationId);
      if (!mounted) return;
      setState(() {
        _read = read;
        _hidden = read.hidden;
        _loading = false;
      });
    } on Failure catch (failure) {
      if (!mounted) return;
      if (failure is UnauthorizedFailure || failure is ConsentRequiredFailure) {
        setState(() {
          _hidden = true;
          _loading = false;
        });
        return;
      }
      setState(() {
        _failed = true;
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    return Scaffold(
      backgroundColor: p.page,
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          ShiftBlueHeader(
            title: 'Online interview',
            onBack: () => context.pop(),
            maxWidth: OnboardingLayout.maxTabContentWidth,
          ),
          Expanded(child: _body(context)),
        ],
      ),
    );
  }

  Widget _body(BuildContext context) {
    if (_loading) return const BbStatusView.loading();
    if (_hidden) return const SizedBox.shrink();
    if (_failed) {
      return BbStatusView(
        icon: Icons.error_outline,
        title: 'Online interview load nahi hui.',
        subtitle: 'Internet check karke dobara try karein.',
        action: FilledButton(onPressed: _load, child: const Text('Try again')),
      );
    }
    final WorkerOnlineInterview? interview = _read?.interview;
    if (interview == null) {
      return const BbStatusView(
        icon: Icons.videocam_off_outlined,
        title: 'Online interview abhi schedule nahi hui.',
      );
    }
    return ListView(
      padding: const EdgeInsets.all(16),
      children: <Widget>[
        Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(
              maxWidth: OnboardingLayout.maxTabContentWidth,
            ),
            child: OnlineInterviewDetails(
              interview: interview,
              opener: widget.openLink,
            ),
          ),
        ),
      ],
    );
  }
}
