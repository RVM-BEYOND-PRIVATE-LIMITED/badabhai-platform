import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_models.dart';
import '../../../core/di/locator.dart';
import '../../../core/error/failure.dart';
import '../../../core/theme/bb_palette.dart';
import '../../../router.dart';
import '../domain/student_move_repository.dart';

/// #3126 — the RVM student's consent to the move, from Campus into BadaBhai.
///
/// The text names what moves (the Campus profile and the student's own résumé)
/// and that BadaBhai builds an AI résumé from them. Agree records consent on
/// BadaBhai; Not now writes nothing and simply leaves the screen. Nothing moves
/// and no AI runs before Agree.
///
/// The route answers 404 while `STUDENT_MOVE_CONSENT_ENABLED` is off; the
/// screen then shows a neutral "not available" state rather than an error. It is
/// reached from the RVM nudge (phase 8) rather than greeting every worker, so it
/// never renders for a worker who is not a Campus student.
///
/// #3127 — the same screen serves a Campus candidate who is NOT an RVM student
/// ([StudentMoveKind.campusCandidate], opened from the Campus nudge after
/// sign-in). It reads that kind's own text (`campus_candidate_v1`), says
/// "Campus" rather than "RVM", and sends that version back on Agree.
class StudentMoveConsentScreen extends StatefulWidget {
  const StudentMoveConsentScreen({
    super.key,
    this.repository,
    this.kind = StudentMoveKind.rvmStudent,
  });

  /// Test seam: inject a repository over a fake client.
  final StudentMoveRepository? repository;

  /// Which move this consent is about.
  final StudentMoveKind kind;

  @override
  State<StudentMoveConsentScreen> createState() =>
      _StudentMoveConsentScreenState();
}

class _StudentMoveConsentScreenState extends State<StudentMoveConsentScreen> {
  StudentMoveConsentState? _state;
  bool _loading = true;
  bool _unavailable = false;
  bool _failed = false;
  bool _saving = false;

  StudentMoveRepository get _repository =>
      widget.repository ?? locator<StudentMoveRepository>();

  _MoveCopy get _copy => _MoveCopy.of(widget.kind);

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
      _unavailable = false;
    });
    try {
      final StudentMoveConsentState state =
          await _repository.state(kind: widget.kind);
      if (!mounted) return;
      setState(() {
        _state = state;
        _loading = false;
      });
    } on ServerFailure catch (failure) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _unavailable = failure.statusCode == 404;
        _failed = !_unavailable;
      });
    } on Failure {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _failed = true;
      });
    }
  }

  /// Leaves the screen with [result]. A link-opened consent may have nothing
  /// beneath it, so a bare `pop()` would throw "nothing to pop"; in that case we
  /// land on the Jobs tab instead.
  void _leave(bool result) {
    if (context.canPop()) {
      context.pop(result);
    } else {
      context.go(Routes.jobs);
    }
  }

  Future<void> _agree() async {
    final StudentMoveConsentState? state = _state;
    if (state == null || _saving) return;
    setState(() => _saving = true);
    try {
      await _repository.accept(state.textVersion);
      if (!mounted) return;
      setState(() => _saving = false);
      _leave(true);
    } on Failure {
      if (!mounted) return;
      setState(() => _saving = false);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Consent save nahi ho paayi. Dobara koshish karein.'),
        ),
      );
    }
  }

  void _notNow() => _leave(false);

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    return Scaffold(
      backgroundColor: p.page,
      appBar: AppBar(
        backgroundColor: p.page,
        foregroundColor: p.textPrimary,
        title: Text(_copy.title),
      ),
      body: SafeArea(child: _body(context)),
    );
  }

  Widget _body(BuildContext context) {
    final BbPalette p = context.bb;
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_unavailable) {
      return _MessageState(
        icon: Icons.hourglass_empty,
        title: 'Abhi available nahi',
        body: _copy.unavailable,
        action: TextButton(
          onPressed: () => _leave(false),
          child: const Text('Close'),
        ),
      );
    }
    if (_failed || _state == null) {
      return _MessageState(
        icon: Icons.error_outline,
        title: 'Load nahi ho paaya',
        body: 'Consent ki details load nahi ho paayin.',
        action: OutlinedButton(
          onPressed: _load,
          child: const Text('Try again'),
        ),
      );
    }
    if (_state!.hasConsented) {
      return _MessageState(
        icon: Icons.check_circle_outline,
        title: 'Aapki consent darj hai',
        body: _copy.consented,
        action: TextButton(
          onPressed: () => _leave(true),
          child: const Text('OK'),
        ),
      );
    }

    return Column(
      children: <Widget>[
        Expanded(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Icon(Icons.school_outlined, size: 40, color: p.textBrand),
                const SizedBox(height: 12),
                Text(
                  _copy.heading,
                  style: TextStyle(
                    color: p.textPrimary,
                    fontSize: 20,
                    fontWeight: FontWeight.w800,
                    height: 1.25,
                  ),
                ),
                const SizedBox(height: 16),
                for (final String bullet in _copy.bullets)
                  _Bullet(text: bullet),
              ],
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              FilledButton(
                onPressed: _saving ? null : _agree,
                child: _saving
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Agree'),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: _saving ? null : _notNow,
                child: const Text('Not now'),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

/// The words each kind of move shows. The text version the server names stands
/// for this wording: a change to it is a new version on the server (#3125).
/// The version itself is never printed: it is a token, not words.
class _MoveCopy {
  const _MoveCopy({
    required this.title,
    required this.heading,
    required this.bullets,
    required this.unavailable,
    required this.consented,
  });

  final String title;
  final String heading;
  final List<String> bullets;
  final String unavailable;
  final String consented;

  static _MoveCopy of(StudentMoveKind kind) => switch (kind) {
        StudentMoveKind.rvmStudent => _rvmStudent,
        StudentMoveKind.campusCandidate => _campusCandidate,
      };

  static const _MoveCopy _rvmStudent = _MoveCopy(
    title: 'RVM profile move',
    heading: 'RVM Campus se BadaBhai mein aapki profile move karna',
    bullets: <String>[
      'Aapki RVM Campus profile (naam, trade, experience aur baki details) BadaBhai mein aayegi.',
      'Aapki apni résumé bhi BadaBhai mein aayegi. BadaBhai usse ek AI résumé banata hai.',
      'Aapka Campus data tabhi move hoga jab aap "Agree" karte hain. "Not now" par kuch nahi hota.',
      'Move ke baad aap apni BadaBhai profile jaise chahein badal sakte hain.',
    ],
    unavailable: 'RVM Campus profile move abhi chalu nahi hai.',
    consented:
        'Aapke RVM Campus profile ko BadaBhai mein move karne ki consent darj hai.',
  );

  // #3127 — he is not an RVM student, so nothing here calls him one.
  static const _MoveCopy _campusCandidate = _MoveCopy(
    title: 'Campus profile move',
    heading: 'Campus se BadaBhai mein aapki profile move karna',
    bullets: <String>[
      'Aapki Campus profile (naam, trade, experience aur baki details) BadaBhai mein aayegi.',
      'Aapki apni résumé bhi BadaBhai mein aayegi. BadaBhai usse ek AI résumé banata hai.',
      'Aapka Campus data tabhi move hoga jab aap "Agree" karte hain. "Not now" par kuch nahi hota.',
      'Move ke baad aap apni BadaBhai profile jaise chahein badal sakte hain.',
    ],
    unavailable: 'Campus profile move abhi chalu nahi hai.',
    consented:
        'Aapke Campus profile ko BadaBhai mein move karne ki consent darj hai.',
  );
}

class _Bullet extends StatelessWidget {
  const _Bullet({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Padding(
            padding: const EdgeInsets.only(top: 6, right: 10),
            child: Icon(Icons.circle, size: 7, color: p.textBrand),
          ),
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                color: p.textSecondary,
                fontSize: 15,
                height: 1.4,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _MessageState extends StatelessWidget {
  const _MessageState({
    required this.icon,
    required this.title,
    required this.body,
    required this.action,
  });

  final IconData icon;
  final String title;
  final String body;
  final Widget action;

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Icon(icon, size: 44, color: p.textMuted),
            const SizedBox(height: 12),
            Text(
              title,
              textAlign: TextAlign.center,
              style: TextStyle(
                color: p.textPrimary,
                fontSize: 18,
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              body,
              textAlign: TextAlign.center,
              style: TextStyle(color: p.textSecondary, fontSize: 14),
            ),
            const SizedBox(height: 16),
            action,
          ],
        ),
      ),
    );
  }
}
