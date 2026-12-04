import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../core/api/api_models.dart';
import '../../../core/di/locator.dart';
import '../../../core/error/failure.dart';
import '../../../core/theme/bb_palette.dart';
import '../../../core/util/pay_format.dart';
import '../../../core/util/trade_key_label.dart';
import '../domain/jobs_repository.dart';

/// #3120 — the greyed Campus-only cards (`GET /rvm-campus-jobs`).
///
/// A Campus-only job is shown to BadaBhai workers GREYED: no company name, no
/// description, no venue, and never an Apply, Unlock or Share. A normal worker
/// gets "Take our course" (https://rvmcad.org); a worker linked to an RVM
/// student gets "Apply on Campus" with the Campus job link. The API decides
/// which, and the button opens [RvmCampusJobAction.url].
///
/// Tapping a card shows the same "for RVM Campus students only" message — it
/// never opens an apply surface.
class CampusOnlyJobsScreen extends StatefulWidget {
  const CampusOnlyJobsScreen({super.key, this.repository});

  /// Test seam: inject a repository over a fake client.
  final JobsRepository? repository;

  @override
  State<CampusOnlyJobsScreen> createState() => _CampusOnlyJobsScreenState();
}

class _CampusOnlyJobsScreenState extends State<CampusOnlyJobsScreen> {
  RvmCampusJobsPage? _page;
  bool _loading = true;
  bool _failed = false;

  JobsRepository get _repository =>
      widget.repository ?? locator<JobsRepository>();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final RvmCampusJobsPage page = await _repository.rvmCampusJobs();
      if (!mounted) return;
      setState(() {
        _page = page;
        _loading = false;
      });
    } on Failure {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _failed = true;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    return Scaffold(
      backgroundColor: p.page,
      appBar: AppBar(
        backgroundColor: p.brandSurface,
        foregroundColor: p.onBrandSurface,
        title: const Text('RVM Campus jobs'),
      ),
      body: SafeArea(
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : _failed
            ? _ErrorState(onRetry: _load)
            : _body(context),
      ),
    );
  }

  Widget _body(BuildContext context) {
    final BbPalette p = context.bb;
    final List<RvmCampusJobCard> jobs =
        _page?.jobs ?? const <RvmCampusJobCard>[];
    if (jobs.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              Icon(Icons.school_outlined, size: 44, color: p.textMuted),
              const SizedBox(height: 12),
              Text(
                'RVM Campus students ke liye abhi koi job nahi.',
                textAlign: TextAlign.center,
                style: TextStyle(color: p.textSecondary, fontSize: 15),
              ),
            ],
          ),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.separated(
        padding: const EdgeInsets.all(14),
        itemCount: jobs.length,
        separatorBuilder: (_, __) => const SizedBox(height: 12),
        itemBuilder: (BuildContext context, int index) =>
            _CampusOnlyCard(card: jobs[index]),
      ),
    );
  }
}

class _ErrorState extends StatelessWidget {
  const _ErrorState({required this.onRetry});

  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Text(
              'Jobs load nahi ho paaye.',
              style: TextStyle(color: p.textSecondary, fontSize: 15),
            ),
            const SizedBox(height: 12),
            OutlinedButton(onPressed: onRetry, child: const Text('Try again')),
          ],
        ),
      ),
    );
  }
}

/// One greyed Campus-only card. Everything is muted on purpose: the job is not
/// shown to BadaBhai; it is a pointer to RVM Campus.
class _CampusOnlyCard extends StatelessWidget {
  const _CampusOnlyCard({required this.card});

  final RvmCampusJobCard card;

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    final String? pay = formatPayBandFull(card.payMin, card.payMax);
    final String? trade = card.roleKind == null
        ? null
        : tradeKeyLabel(card.roleKind!);
    final List<String> place = <String>[
      if (trade != null && trade.isNotEmpty) trade,
      if (card.city != null && card.city!.isNotEmpty) card.city!,
      if (card.state != null && card.state!.isNotEmpty) card.state!,
    ];

    return Opacity(
      opacity: 0.92,
      child: Card(
        color: p.sunken,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: p.borderDefault),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: () => _showMessage(context),
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Row(
                  children: <Widget>[
                    _Pill(label: 'RVM Campus only', color: p.textMuted),
                    const Spacer(),
                    Icon(Icons.lock_outline, size: 18, color: p.textMuted),
                  ],
                ),
                const SizedBox(height: 10),
                Text(
                  card.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: p.textSecondary,
                    fontSize: 17,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                if (place.isNotEmpty) ...<Widget>[
                  const SizedBox(height: 4),
                  Text(
                    place.join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.textMuted, fontSize: 13),
                  ),
                ],
                if (pay != null) ...<Widget>[
                  const SizedBox(height: 6),
                  Text(
                    pay,
                    style: TextStyle(
                      color: p.textMuted,
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
                const SizedBox(height: 10),
                Text(
                  card.message,
                  style: TextStyle(color: p.textSecondary, fontSize: 13.5),
                ),
                const SizedBox(height: 12),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.tonalIcon(
                    onPressed: () => _openAction(context),
                    icon: const Icon(Icons.open_in_new, size: 18),
                    label: Text(card.action.label),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _openAction(BuildContext context) async {
    final Uri? uri = Uri.tryParse(card.action.url);
    if (uri == null) {
      _showMessage(context);
      return;
    }
    final bool opened = await launchUrl(
      uri,
      mode: LaunchMode.externalApplication,
    );
    if (!opened && context.mounted) _showMessage(context);
  }

  void _showMessage(BuildContext context) {
    showDialog<void>(
      context: context,
      builder: (BuildContext context) => AlertDialog(
        title: const Text('RVM Campus students only'),
        content: Text(card.message),
        actions: <Widget>[
          TextButton(
            onPressed: () => context.pop(),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill({required this.label, required this.color});

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        style: TextStyle(
          color: color,
          fontSize: 11,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.2,
        ),
      ),
    );
  }
}
