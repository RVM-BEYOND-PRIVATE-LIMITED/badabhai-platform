import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// Marks a screen as sensitive so the OS keeps it out of screenshots, screen
/// recording and the recent-apps thumbnail (BBF-SEC-007).
///
/// Android applies `FLAG_SECURE` while this widget is mounted and clears it on
/// dispose. iOS has no equivalent per-view flag, so the channel is a no-op there
/// (and on a test host) — the call fails soft and never throws.
///
/// Use it on the OTP and PIN screens (one-time secrets) and the reveal screen,
/// which shows a candidate's phone number.
class SecureScreen extends StatefulWidget {
  const SecureScreen({super.key, required this.child});

  final Widget child;

  @override
  State<SecureScreen> createState() => _SecureScreenState();
}

class _SecureScreenState extends State<SecureScreen> {
  static const MethodChannel _channel =
      MethodChannel('badabhai/screen_security');

  @override
  void initState() {
    super.initState();
    _set(true);
  }

  @override
  void dispose() {
    _set(false);
    super.dispose();
  }

  Future<void> _set(bool secure) async {
    try {
      await _channel.invokeMethod<void>('setSecure', secure);
    } on MissingPluginException {
      // Non-Android / test host: nothing to guard.
    } catch (_) {
      // Best-effort; a failed flag must never break the screen.
    }
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
