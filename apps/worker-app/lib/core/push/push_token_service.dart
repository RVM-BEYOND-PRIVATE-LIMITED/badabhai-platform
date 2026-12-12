import 'dart:async';
import 'package:flutter/services.dart';
import '../auth/auth_api.dart';

class PushTokenService {
  PushTokenService(this._authApi) {
    _channel.setMethodCallHandler(_handleMethodCall);
  }

  final AuthApi _authApi;
  final MethodChannel _channel = const MethodChannel('badabhai/push_token');

  static const Duration _retryDelay = Duration(seconds: 5);
  static const int _maxRetries = 3;

  Future<String?> getNativeToken() async {
    try {
      final String? token = await _channel.invokeMethod<String>('getToken');
      return token;
    } on MissingPluginException {
      return null;
    }
  }

  Future<String?> registerCurrentToken() async {
    final String? token = await getNativeToken();
    if (token == null || token.isEmpty) return null;
    return _sendToken(token, attempt: 0);
  }

  /// Drop this device's FCM registration locally (W-72).
  ///
  /// Called when a logout could not reach the server (offline): the backend
  /// still has the old worker bound to the push token, so deleting the token
  /// here stops delivery immediately instead of leaving the previous worker's
  /// notifications arriving on a signed-out shared handset. A later login mints
  /// and registers a fresh token for the new worker.
  Future<void> revokeCurrentToken() async {
    try {
      await _channel.invokeMethod<bool>('deleteToken');
    } on MissingPluginException {
      // Non-Android / test host: nothing to revoke.
    } catch (_) {
      // Best-effort; a failed delete must not block local sign-out.
    }
  }

  Stream<String> get tokenUpdates {
    return _tokenController.stream;
  }

  final StreamController<String> _tokenController =
      StreamController<String>.broadcast();

  Future<void> _handleMethodCall(MethodCall call) async {
    if (call.method == 'tokenUpdated') {
      final String token = call.arguments as String;
      _tokenController.add(token);
      _sendToken(token);
    }
  }

  Future<String?> _sendToken(String token, {int attempt = 0}) async {
    try {
      return await _authApi.updatePushToken(token);
    } catch (_) {
      if (attempt < _maxRetries) {
        await Future<void>.delayed(_retryDelay);
        return _sendToken(token, attempt: attempt + 1);
      }
      return null;
    }
  }

  void dispose() {
    _channel.setMethodCallHandler(null);
    _tokenController.close();
  }
}
