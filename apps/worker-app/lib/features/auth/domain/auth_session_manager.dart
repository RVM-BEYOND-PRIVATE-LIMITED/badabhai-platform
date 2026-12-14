import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../../core/auth/auth_api.dart';
import '../../../core/auth/auth_failure.dart';
import '../../../core/auth/biometric_service.dart';
import '../../../core/auth/reauth_signal.dart';
import '../../../core/auth/secure_token_store.dart';
import '../../../core/config/app_config.dart';
import '../../../core/observability/crash_reporter.dart';
import '../../../core/push/push_token_service.dart';
import '../../../core/session/session_repository.dart';

/// The three states the whole app is ever in, from the router's point of view.
///
///  - [loggedOut] — no remembered worker; must start at phone login.
///  - [locked] — a refresh token is remembered but the app is locked; must
///    enter the PIN (the fast path on every cold start / re-lock).
///  - [authenticated] — unlocked, fresh tokens in hand; the shell is reachable.
enum AuthStatus { loggedOut, locked, authenticated }

/// The single source of truth for "am I logged in / locked", exposed as a
/// [Listenable] so go_router can drive its `redirect` off it
/// (`refreshListenable`).
///
/// It owns the persistent-auth orchestration on top of PASS 1's pieces:
///  - reads the [SecureTokenStore] on [bootstrap] to decide the cold-start state,
///  - runs the OTP / PIN / refresh / logout flows through [AuthApi],
///  - and — critically — BRIDGES every fresh access token into the existing
///    [SessionRepository] (`sessionToken` + `workerId`) so the app's
///    worker-scoped calls (chat / feed / resume), which still read
///    `SessionRepository.sessionToken` as their bearer, keep working unchanged.
///    This bridge is what fixes "the app forgets me": after a PIN unlock the
///    SessionRepository is repopulated from the refreshed tokens, so the worker
///    stays logged in and skips re-profiling.
///
/// The PIN gate (lock / unlock / cold-start lock / re-lock) and token persistence
/// across restarts are active whenever [persistentAuthEnabled] is true — which is
/// the DEFAULT in every build (`kPersistentAuth` = `kUseMocks ||
/// bool.fromEnvironment('PERSISTENT_AUTH', defaultValue: true)`, app_config.dart),
/// now that the ADR-0026 backend contract is live. So the DEFAULT cold start is
/// bootstrap → locked → [unlockWithPin] → authenticated; the OTP path is only the
/// FIRST login on a device.
///
/// The layer is OFF only when a build explicitly passes
/// `--dart-define=PERSISTENT_AUTH=false` (and never in mock mode, where it is
/// forced on). With it OFF, [bootstrap] always starts at phone login, OTP success
/// goes straight to authenticated, and [relock] is a no-op (there is no persisted
/// refresh token to unlock against). Note: `kPersistentAuth` is false under a
/// plain `flutter test` (no dart-define), so tests that walk the PIN flow must
/// pass `persistentAuthEnabled: true` explicitly.
///
/// Every path that reaches [AuthStatus.authenticated] must leave the SAME
/// observable state, including the ADR-0031 pending-deletion flag — see
/// [_syncDeletionState]. Anything that resumes a session without it would strand
/// a worker mid-grace with no way to reach "cancel".
///
/// SECURITY: the refresh token + device id live only in [SecureTokenStore]
/// (Keystore-backed); the access token is in memory only; the PIN is NEVER held
/// here — it is passed straight through to [AuthApi] and dropped. Nothing here
/// logs a token.
class AuthSessionManager extends ChangeNotifier {
  AuthSessionManager({
    required AuthApi authApi,
    required SecureTokenStore tokenStore,
    required SessionRepository session,
    required ReauthSignal reauthSignal,
    bool persistentAuthEnabled = kPersistentAuth,
    PushTokenService? pushTokenService,
    BiometricService? biometricService,
    this.onSessionCleared,
  })  : _authApi = authApi,
        _tokenStore = tokenStore,
        _session = session,
        _reauthSignal = reauthSignal,
        _persistentAuthEnabled = persistentAuthEnabled,
        _pushTokenService = pushTokenService,
        _biometric = biometricService {
    // A dead session (refresh failure / reuse / device revoke) bounces the
    // worker back to a fresh OTP login. PASS 1's interceptor already cleared the
    // store before firing, so we only flip the status + clear the bridge.
    _reauthSub = _reauthSignal.stream.listen((_) => _onReauthRequired());
  }

  final AuthApi _authApi;
  final SecureTokenStore _tokenStore;
  final SessionRepository _session;
  final ReauthSignal _reauthSignal;
  final bool _persistentAuthEnabled;
  final PushTokenService? _pushTokenService;

  /// #2451 — the injectable OS-biometric seam. Null in graphs that do not wire
  /// it (legacy widget tests); biometric unlock then reports [notEnabled] and
  /// the PIN path is completely unchanged.
  final BiometricService? _biometric;

  /// Teardown for user-scoped DI singletons that OUTLIVE a logout (photo URL,
  /// notifications badge/read-state, resume-edit name, the global image cache).
  /// Wired in the locator to a routine that clears them; called on BOTH sign-out
  /// paths right after the session is cleared, so the next worker inherits none
  /// of the previous worker's cached data. Null in tests that don't wire it.
  final VoidCallback? onSessionCleared;

  /// Whether the PIN / cold-start-lock / re-lock layer is active. Exposed so the
  /// lifecycle observer / router can skip lock UX when the layer is off.
  bool get persistentAuthEnabled => _persistentAuthEnabled;

  StreamSubscription<void>? _reauthSub;

  AuthStatus _status = AuthStatus.loggedOut;
  AuthStatus get status => _status;

  /// TD62 — the DPDP consent signal riding the OTP/PIN verify responses.
  ///
  /// TRI-STATE by design: `true`/`false` when the server sent a definitive
  /// `consent_accepted`; `null` when unknown (old server without the field, or
  /// no login yet). The router forces `/consent` ONLY on a definitive `false` —
  /// null passes through, so an older API can never brick routing.
  bool? _consentAccepted;
  bool? get consentAccepted => _consentAccepted;

  /// True while the backend has refused this worker as SUSPENDED. The router
  /// reads this FIRST and keeps the worker on the one suspended screen; it is
  /// never true after a successful sign-in, so a worker whose suspension was
  /// lifted can log in normally again (e.g. on the next app launch).
  bool _workerSuspended = false;
  bool get isSuspended => _workerSuspended;

  /// The OPTIONAL short-lived token a #2679 backend includes in the 403 body.
  /// Used by the suspended screen ONLY for account-delete and consent-withdraw;
  /// never stored as a session, never persisted, never used for push.
  String? _restrictedToken;
  String? get restrictedToken => _restrictedToken;

  /// Why the session ended, when the server said it was DEAD (expired /
  /// revoked refresh token) rather than the worker choosing to log out. Holds an
  /// [AuthErrorCode]; null means no notice. Lets the login screen explain why
  /// the worker is back here.
  String? _sessionEndReason;

  /// The pending session-end reason, read-and-clear so it is shown exactly
  /// once. Nullable by design: an unwired/mock manager simply has no notice.
  String? takeSessionEndReason() {
    final String? reason = _sessionEndReason;
    _sessionEndReason = null;
    return reason;
  }

  /// Marks consent as accepted CLIENT-SIDE right after a successful
  /// `consent.accepted` submit (ConsentCubit), so the router's consent gate
  /// releases without waiting for a re-login. Notifies the router's
  /// `refreshListenable` on change.
  void markConsentAccepted() {
    if (_consentAccepted == true) return;
    _consentAccepted = true;
    // Persist so a cold-start biometric unlock (whose refresh response carries
    // no consent field) does not re-open the gate after consent was submitted.
    unawaited(_persistConsentAccepted(true));
    notifyListeners();
  }

  /// Set true once [bootstrap] has resolved the cold-start state, so the router
  /// can hold on splash until the secure store has been read exactly once.
  bool _ready = false;
  bool get isReady => _ready;

  /// Whether this device has a PIN to unlock WITH (#352).
  ///
  /// [AuthStatus.locked] alone cannot tell "enter your PIN" apart from "choose
  /// your first PIN": a brand-new worker is locked between OTP verify and
  /// setPin. Persisted (SecureTokenStore `pin_set`, wiped by `clear()`) so a
  /// cold start knows the difference — without it, a worker who killed the app
  /// on the Set-PIN screen restarted into Enter-PIN and was asked for a PIN that
  /// never existed, with no way out but the forgot-PIN OTP.
  ///
  /// Server-sourced: written from `OtpVerifyResult.pinSet`, never a client
  /// guess.
  bool _pinSet = false;
  bool get pinSet => _pinSet;

  /// #2451 — the worker opted in to biometric unlock on this device.
  ///
  /// A LOCAL gate only: on success we still read the persisted refresh token and
  /// run the ordinary refresh path, so biometric never mints a token or bypasses
  /// the server. Persisted in [SecureTokenStore] and wiped by `clear()`.
  bool _biometricEnabled = false;
  bool get biometricEnabled => _biometricEnabled;

  /// Whether the after-set-PIN opt-in has already been shown, so the worker is
  /// not asked again on every PIN reset. Never gates unlocking.
  bool _biometricPromptSeen = false;
  bool get biometricPromptSeen => _biometricPromptSeen;

  /// Consecutive `pin/verify` 401s. The endpoint is deliberately a neutral
  /// no-oracle 401, so a dead session is INDISTINGUISHABLE from a wrong PIN;
  /// this counter is what stops the worker being trapped on the keypad by a
  /// cause the PIN cannot fix. See [unlockWithPin] for the full reasoning.
  /// Reset to 0 by a successful unlock and by a fresh OTP login.
  int _consecutivePinFailures = 0;

  /// True from a successful forgot-PIN reset until the NEXT unlock attempt
  /// resolves. The worker double-entered this PIN seconds ago via an OTP-verified
  /// reset, so if that very next unlock is rejected the PIN cannot be the cause —
  /// the stored refresh token is DEAD (the norm after the server DB is
  /// re-created / a session is revoked), and `confirmPinReset` deliberately kept
  /// that old token when it routed to [AuthStatus.locked]. Rather than trap the
  /// worker on the keypad (type the PIN you JUST set → "wrong" → forever), the
  /// first post-reset failure drops the dead session and routes to OTP login.
  /// In-memory (the reset→unlock happens in one run); cleared as soon as an
  /// attempt resolves either way. See [unlockWithPin] / [confirmPinReset].
  bool _pinJustReset = false;

  /// After this many consecutive neutral PIN failures, stop blaming the PIN:
  /// drop the unusable session and send the worker to OTP login. Chosen to sit
  /// ABOVE the 3-try client nudge toward "PIN bhool gaye?" (so a worker who
  /// simply mistypes still gets the gentler forgot-PIN hint first) and to be
  /// consistent with the server's own force-OTP ladder.
  /// Public so tests can drive the exact ladder without duplicating a magic
  /// number. Only the PIN path uses it: a neutral PIN rejection is ambiguous
  /// (the endpoint has no oracle), so it needs a bound. Biometric unlock does
  /// NOT — the refresh endpoint is explicit about dead vs transient, and
  /// counting transport failures there logged workers out on 2G.
  static const int unlockFailureBudget = 5;

  static const int _maxPinFailuresBeforeReauth = unlockFailureBudget;

  /// Where the worker was when the app re-locked, so unlocking returns them
  /// there instead of dumping them on the Resume tab (#349).
  ///
  /// Relock replaces the whole stack from ANY location, and post-unlock routing
  /// used to hardcode Routes.resume. A worker 10 questions into the profiling
  /// chat who took a >5-minute phone call came back to "Abhi resume nahi ban
  /// sakta", with consent + name to re-tap and no visible transcript — it looked
  /// like everything they had said was lost.
  ///
  /// PEEK + explicit [clearResumeLocation], not a consuming take: the router
  /// redirect and EnterPinScreen both resolve the post-unlock target, and a
  /// consuming read would let whichever ran first strand the other on the
  /// fallback. Cleared once the worker has actually landed off the auth surface.
  ///
  /// Deliberately does NOT notifyListeners — it is written from inside the
  /// router's redirect, and notifying there would re-enter it.
  String? _resumeLocation;
  String? get resumeLocation => _resumeLocation;

  /// The ADR-0026 session block from the last OTP/PIN verify or refresh (F5).
  ///
  /// Parsed and retained rather than dropped on the floor. [requiresOtpAfter] is
  /// the useful part: the server states when a refresh/PIN will STOP being
  /// enough, so the app can pre-empt a forced re-OTP instead of finding out by
  /// being rejected mid-action. Null on an older server that omits the block —
  /// callers must treat null as "unknown", never as "never".
  AuthSession? _authSession;
  AuthSession? get authSession => _authSession;

  /// When a full OTP re-login becomes mandatory, or null if unknown/not
  /// scheduled. Convenience over [authSession].
  DateTime? get requiresOtpAfter => _authSession?.requiresOtpAfter;

  /// Absolute expiry of the persisted refresh token, or null when the server did
  /// not say. Past it, the remembered device cannot silently re-auth.
  DateTime? _refreshExpiresAt;
  DateTime? get refreshExpiresAt => _refreshExpiresAt;

  void stashResumeLocation(String location) => _resumeLocation = location;

  void clearResumeLocation() => _resumeLocation = null;

  /// The onboarding step this device last saw the worker on, or null when
  /// onboarding is finished (or never started).
  ///
  /// #1470 — [_resumeLocation] is memory-only, so killing the app mid-onboarding
  /// lost the worker's place: the unlock fell back to the shell and dropped a
  /// half-registered worker on an empty Résumé tab with no way back into the
  /// flow. This one is read from disk in [bootstrap] and survives a cold start.
  String? _onboardingLocation;
  String? get onboardingLocation => _onboardingLocation;

  /// Record the onboarding step the worker is on. Cheap and idempotent — the
  /// router calls this on every redirect, so an unchanged value writes nothing.
  void rememberOnboardingLocation(String location) {
    if (_onboardingLocation == location) return;
    _onboardingLocation = location;
    unawaited(_tokenStore.writeOnboardingLocation(location));
  }

  /// Onboarding is done (or was never in progress) — forget the step.
  void clearOnboardingLocation() {
    if (_onboardingLocation == null) return;
    _onboardingLocation = null;
    unawaited(_tokenStore.clearOnboardingLocation());
  }

  void _setStatus(AuthStatus next) {
    if (_status == next && _ready) return;
    _status = next;
    _ready = true;
    notifyListeners();
    _registerPushTokenIfAuthenticated();
  }

  void _registerPushTokenIfAuthenticated() {
    if (_status == AuthStatus.authenticated) {
      unawaited(_pushTokenService?.registerCurrentToken());
    }
  }

  /// App open (cold start): read the persisted refresh token. Present → [locked]
  /// (needs PIN); absent → [loggedOut] (needs phone). Never auto-unlocks: a
  /// remembered device always goes through the PIN, never straight to the shell.
  ///
  /// With the persistent-auth layer OFF (only via an explicit
  /// `--dart-define=PERSISTENT_AUTH=false`; it is ON by default) there is no
  /// persisted refresh token and no PIN gate, so the app always starts at phone
  /// login — exactly as on main. We short-circuit BEFORE touching the store.
  Future<AuthStatus> bootstrap() async {
    if (!_persistentAuthEnabled) {
      _setStatus(AuthStatus.loggedOut);
      return AuthStatus.loggedOut;
    }
    final String? refresh;
    try {
      refresh = await _tokenStore.readRefreshToken();
      // #352: read the persisted PIN flag BEFORE the status flip, so the redirect
      // that fires on notify can route locked → set-PIN (no PIN yet) vs enter-PIN.
      _pinSet = await _tokenStore.readPinSet();
      // #1470: the onboarding step this device last saw, so the unlock can put
      // a worker who never finished back where they were instead of on an
      // empty Résumé tab. Read alongside the PIN flag, BEFORE the status flip.
      _onboardingLocation = await _tokenStore.readOnboardingLocation();
      // #2451: the biometric preference rides the session. Read BEFORE the
      // status flip so EnterPinScreen's first build already offers the prompt.
      _biometricEnabled = await _tokenStore.readBiometricEnabled();
      _biometricPromptSeen = await _tokenStore.readBiometricPromptSeen();
      // TD62: restore the last SERVER-sourced consent answer BEFORE the status
      // flip. The biometric refresh path carries no consent field, so without
      // this a cold-start Face ID/fingerprint unlock left the signal `null` and
      // let a never-consented worker into the shell.
      _consentAccepted = await _tokenStore.readConsentAccepted();
    } catch (_) {
      // #355 — FAIL SOFT, never wedge the boot.
      //
      // main() awaits bootstrap() BEFORE runApp, so anything thrown here escaped
      // main and runApp never executed: the worker sat on the native splash on
      // EVERY launch, with no way out but manually clearing app data — an
      // unrecoverable-looking break for a low-literacy worker.
      //
      // The realistic trigger is a restored Google backup: flutter_secure_storage
      // runs on EncryptedSharedPreferences, and a restore brings the prefs XML
      // across but NOT the Keystore master key, so every read throws
      // (BadPadding / keystore error). allowBackup=false stops new backups, but a
      // device restoring one made by an older install still lands here.
      //
      // An unreadable store is indistinguishable from an empty one, so treat it
      // as "no token": drop the unusable material and start at phone login. The
      // worker logs in again — annoying, but recoverable.
      await _discardUnreadableStore();
      _pinSet = false;
      _onboardingLocation = null;
      _biometricEnabled = false;
      _biometricPromptSeen = false;
      _consentAccepted = null;
      _setStatus(AuthStatus.loggedOut);
      return AuthStatus.loggedOut;
    }
    final AuthStatus next =
        (refresh != null && refresh.isNotEmpty) ? AuthStatus.locked : AuthStatus.loggedOut;
    _setStatus(next);
    return next;
  }

  /// Best-effort wipe of a store we could not read (#355).
  ///
  /// clear() goes through the same backing store that just threw, so it may
  /// throw too — swallow that. Failing to clear must not resurrect the boot
  /// wedge this exists to prevent; the worker still reaches phone login, and a
  /// successful login overwrites the bad entries anyway.
  Future<void> _discardUnreadableStore() async {
    try {
      await _tokenStore.clear();
    } catch (_) {
      // Nothing more we can do — deliberately ignored.
    }
    _session.clear();
    // THIS ADMITS A DIFFERENT WORKER, so it owes the same purge every other
    // session-ending path fires. A restored-backup handset lands here, drops to
    // phone login, and whoever logs in next inherits the session-scoped caches —
    // which now include queued voice clips, i.e. raw audio, not just a cached
    // name. Clearing the store without clearing them is the cross-worker leak
    // `onSessionCleared` exists to prevent.
    onSessionCleared?.call();
  }

  // --- OTP login ------------------------------------------------------------

  /// Request an OTP for [phoneE164]. Throws [AuthFailure] (e.g. OTP_RATE_LIMITED).
  Future<OtpRequestResult> requestOtp(String phoneE164) =>
      _authApi.otpRequest(phoneE164);

  /// Verify [otp] for [phoneE164]. On success the fresh access token is bridged
  /// into [SessionRepository]; with the persistent-auth layer ON the manager
  /// also persists the tokens + worker id into [SecureTokenStore] (GAP A) so a
  /// later cold start can reach the device-bound PIN fast path. Routing keys off
  /// the SERVER `result.pinSet` + `result.isNewUser` (NOT a client flag).
  ///
  /// Returns the routing flags `{isNewUser, pinSet}`. With the layer ON (the
  /// default) a new user / no PIN routes to set-PIN ([locked]) while an existing
  /// PIN goes straight to authenticated. With the layer OFF (explicit
  /// dart-define only) OTP success always goes straight to authenticated — the
  /// proven OTP→shell flow, exactly as on main. Throws [AuthFailure] on a bad /
  /// expired code.
  Future<OtpVerifyResult> verifyOtp(String phoneE164, String otp) async {
    final OtpVerifyResult result;
    try {
      result = await _authApi.otpVerify(phoneE164, otp);
    } on AuthFailure catch (failure) {
      if (failure.isWorkerSuspended) {
        await suspendAccount(restrictedToken: failure.restrictedToken);
      }
      rethrow;
    }
    // A successful verify clears any earlier suspension, so a worker whose
    // account an admin has reinstated can sign in normally again.
    _clearSuspension();
    // #2451 — an OTP login is a RE-AUTH from scratch: the previous session's
    // local biometric unlock must not carry into the new one. The worker can
    // re-enable it from Settings after the PIN exists. (Cancelling the OTP flow
    // never reaches here, so this only fires on a real login.)
    await _disableBiometricUnlock();
    // F5: retain the session view + refresh expiry the response carries — in
    // every build, not just the persistent-auth one.
    _captureSessionView(result.tokens);
    // GAP A: persist the freshly minted tokens on the REAL path so a later cold
    // start can find the refresh token and reach the device-bound PIN fast path.
    // (MockAuthApi also writes the store; this re-persists the same values.)
    // Gated on the layer being ON so the OFF/default build keeps no persisted
    // state, exactly as on main.
    if (_persistentAuthEnabled) {
      await _persistTokens(result.tokens);
      await _tokenStore.writeWorkerId(result.workerId);
      // #352: persist the SERVER's pin_set alongside the tokens. Only
      // MockAuthApi ever wrote this key, so on the real path a cold start could
      // not tell "has a PIN" from "never set one" and always sent the worker to
      // Enter-PIN.
      _pinSet = result.pinSet;
      await _tokenStore.writePinSet(result.pinSet);
    }
    // TD62: capture the server's consent signal BEFORE the status flip so the
    // router redirect that fires on the notify sees both together. Persist a
    // definitive answer so a later cold start (including a biometric unlock)
    // still enforces the gate.
    _consentAccepted = result.consentAccepted;
    await _persistConsentAccepted(result.consentAccepted);
    _bridge(
      accessToken: result.tokens.access,
      workerId: result.workerId,
      phone: phoneE164,
    );
    // ADR-0031 grace window: the login response is authoritative for the
    // pending-deletion flag — store it (or clear a stale one) so Settings and
    // the post-login prompt can offer the EXPLICIT cancel. Login itself never
    // auto-cancels a scheduled deletion.
    _session.setDeletionScheduledFor(result.deletionScheduledFor);
    // With the layer OFF, OTP success goes straight to the shell. With it ON, a
    // returning worker with a PIN is authenticated immediately after OTP (the OTP
    // itself is the strong factor); a new user must set a PIN before the shell, so
    // they stay "locked" until [setPin].
    if (!_persistentAuthEnabled || (result.pinSet && !result.isNewUser)) {
      _setStatus(AuthStatus.authenticated);
    } else {
      _setStatus(AuthStatus.locked);
    }
    return result;
  }

  // --- PIN ------------------------------------------------------------------

  /// Set the worker's PIN (new user / reset). On success the app is authenticated
  /// — the OTP that preceded it already minted tokens. Throws [AuthFailure].
  ///
  /// #2451 [beforeAuthenticate] runs AFTER the server accepted the PIN and the
  /// `pin_set` flag is persisted, but BEFORE the status flips to authenticated.
  /// The set-PIN screen uses it for the one-time biometric opt-in: the router
  /// only navigates on that final flip, so the dialog cannot race a route
  /// replacement (the #349 lesson). It is BEST-EFFORT — a UI failure must never
  /// turn a successful set-PIN into a failed one.
  Future<void> setPin(
    String pin, {
    Future<void> Function()? beforeAuthenticate,
  }) async {
    try {
      await _authApi.pinSet(pin);
    } on AuthFailure catch (failure) {
      if (failure.isWorkerSuspended) {
        await suspendAccount(restrictedToken: failure.restrictedToken);
      }
      rethrow;
    }
    _clearSuspension();
    // #352: the device now HAS a PIN — remember it, so a cold start routes to
    // enter-PIN rather than asking the worker to choose one all over again.
    _pinSet = true;
    if (_persistentAuthEnabled) await _tokenStore.writePinSet(true);
    try {
      await beforeAuthenticate?.call();
    } catch (_) {
      // Never block a successful set-PIN on the optional opt-in UI.
    }
    _setStatus(AuthStatus.authenticated);
  }

  // --- Optional biometric unlock (#2451) ------------------------------------

  /// Whether the device can present a biometric prompt right now. Best-effort:
  /// no service wired or a plugin failure reads as unavailable.
  Future<BiometricAvailability> biometricAvailability() async {
    if (!_persistentAuthEnabled || _biometric == null) {
      return BiometricAvailability.unavailable;
    }
    try {
      return await _biometric.availability();
    } catch (_) {
      return BiometricAvailability.unavailable;
    }
  }

  /// Turn biometric unlock ON, or OFF.
  ///
  /// ENABLING requires an authenticated worker WITH a PIN and an available,
  /// enrolled biometric — the opt-in is never offered to, or accepted from, an
  /// unauthenticated/state-less surface. Disabling is always accepted and takes
  /// effect immediately. Returns whether the requested state now holds.
  Future<bool> setBiometricEnabled(bool enabled) async {
    if (!enabled) {
      await _disableBiometricUnlock();
      return true;
    }
    if (!_persistentAuthEnabled || _status != AuthStatus.authenticated || !_pinSet) {
      return false;
    }
    if (await biometricAvailability() != BiometricAvailability.available) {
      return false;
    }
    _biometricEnabled = true;
    _biometricPromptSeen = true;
    try {
      await _tokenStore.writeBiometricEnabled(true);
      await _tokenStore.writeBiometricPromptSeen(true);
    } catch (_) {
      // The in-memory flag still gives the worker the feature this session; a
      // later cold start simply falls back to PIN. Fail SOFT, never wedge.
    }
    notifyListeners();
    return true;
  }

  /// Remember that the after-set-PIN opt-in was offered, so a worker who
  /// declined is not asked again on every PIN reset.
  Future<void> markBiometricPromptSeen() async {
    if (_biometricPromptSeen) return;
    _biometricPromptSeen = true;
    try {
      await _tokenStore.writeBiometricPromptSeen(true);
    } catch (_) {
      // Only affects whether we ask again — never a gate.
    }
  }

  /// The biometric entry point. It is a LOCAL gate ONLY: after the OS confirms
  /// the worker, we read the persisted refresh token and run the SAME
  /// [refresh] path as a PIN unlock (`/auth/token/refresh`), so no token is
  /// minted locally and server auth is never bypassed.
  ///
  /// Outcomes:
  ///  - [BiometricUnlockResult.success] — refresh succeeded and status is now
  ///    authenticated; the router redirects exactly as it does after a PIN.
  ///  - cancelled/failed — stay [AuthStatus.locked]. DOES NOT count as a PIN
  ///    attempt and does not disable the preference.
  ///  - unavailable/notEnrolled — the biometric disappeared since enrollment:
  ///    turn the preference off and fall back to the PIN. Never wedge.
  ///  - serverUnavailable — the OS passed but the refresh was a transport/5xx
  ///    failure. Stay locked, KEEP the preference and let the PIN take over.
  ///  - reauthRequired — the session is dead; the manager has already wiped it
  ///    and the router sends the worker to phone login.
  Future<BiometricUnlockResult> unlockWithBiometric() async {
    if (!_persistentAuthEnabled ||
        !_biometricEnabled ||
        !_pinSet ||
        _status != AuthStatus.locked ||
        _biometric == null) {
      return BiometricUnlockResult.notEnabled;
    }

    final BiometricAvailability available = await biometricAvailability();
    switch (available) {
      case BiometricAvailability.unavailable:
        await _disableBiometricUnlock();
        return BiometricUnlockResult.unavailable;
      case BiometricAvailability.notEnrolled:
        await _disableBiometricUnlock();
        return BiometricUnlockResult.notEnrolled;
      case BiometricAvailability.available:
        break;
    }

    final BiometricUnlockResult result = await _biometric.authenticate(
      reason: 'BadaBhai unlock karein',
    );
    switch (result) {
      case BiometricUnlockResult.cancelled:
      case BiometricUnlockResult.failed:
        // A local failure/cancel is NOT a PIN attempt and must not consume the
        // PIN failure budget or turn the preference off.
        return result;
      case BiometricUnlockResult.unavailable:
      case BiometricUnlockResult.notEnrolled:
        await _disableBiometricUnlock();
        return result;
      case BiometricUnlockResult.notEnabled:
      case BiometricUnlockResult.reauthRequired:
      case BiometricUnlockResult.serverUnavailable:
        return result;
      case BiometricUnlockResult.success:
        break;
    }

    // From here on this is exactly the PIN path's server contract: rotate the
    // refresh token and re-bridge. No local token is ever minted.
    try {
      await refresh();
      _consecutivePinFailures = 0;
      return BiometricUnlockResult.success;
    } on AuthFailure catch (failure) {
      // A dead token is TERMINAL and `refresh()` has already wiped the session
      // (status loggedOut). Report it so the caller does not pretend we are
      // still locked against a token that can never rotate.
      if (_status == AuthStatus.loggedOut ||
          failure.code == AuthErrorCode.reauthRequired) {
        return BiometricUnlockResult.reauthRequired;
      }
      // TRANSIENT: transport / 5xx / unknown. The local factor passed and the
      // session is not proven dead, so NEVER wipe it and never force a paid
      // OTP. Keep the preference and let the PIN keypad be the fallback.
      return BiometricUnlockResult.serverUnavailable;
    } catch (_) {
      // Same rule for an unexpected non-AuthFailure: treat it as transient.
      return BiometricUnlockResult.serverUnavailable;
    }
  }

  /// Best-effort wipe of the local unlock preference. Swallows a store failure:
  /// the in-memory flag is cleared regardless, and a failed write can only cost
  /// a future cold start one extra PIN entry.
  Future<void> _disableBiometricUnlock() async {
    _biometricEnabled = false;
    try {
      await _tokenStore.writeBiometricEnabled(false);
    } catch (_) {
      // See doc above.
    }
  }

  /// Unlock with the PIN: verifies against the persisted refresh token, mints a
  /// FRESH token pair, persists + bridges it into [SessionRepository], re-reads
  /// the ADR-0031 pending-deletion flag, and authenticates. On a failed PIN it
  /// throws the NEUTRAL [AuthErrorCode.pinVerifyFailed] (the backend gives one
  /// opaque 401, no attempts/countdown); the status stays [locked]. Throws
  /// [AuthFailure].
  Future<void> unlockWithPin(String pin) async {
    final String? refresh = await _tokenStore.readRefreshToken();
    if (refresh == null || refresh.isEmpty) {
      // Nothing to unlock against — force a fresh OTP login.
      _sessionEndReason = AuthErrorCode.reauthRequired;
      await _wipeAndLogOut();
      throw const AuthFailure(AuthErrorCode.reauthRequired);
    }
    final PinVerifyResult result;
    try {
      result = await _authApi.pinVerify(pin, refreshToken: refresh);
    } on AuthFailure catch (failure) {
      // A suspended account is NOT a wrong PIN and must never consume the PIN
      // failure budget: the account is refused before the PIN is even relevant.
      // Clear the session and let the app-level suspended screen take over.
      if (failure.isWorkerSuspended) {
        await suspendAccount(restrictedToken: failure.restrictedToken);
        rethrow;
      }
      // THE UNLOCK TRAP (#PIN-LOOP). `POST /auth/pin/verify` answers EVERY
      // negative path with ONE neutral 401 — deliberately, so it is not a
      // PIN oracle (ADR-0026 Phase 3). But only ONE of those paths is "wrong
      // PIN". The others are: an unresolvable/rotated refresh token, a revoked
      // or unknown device, no PIN set, force-OTP after the lockout ladder, and
      // revoked consent. In every one of those the PIN is IRRELEVANT — no PIN
      // can ever succeed — yet the client rendered all of them as
      // "PIN sahi nahi" and sent the worker back to the keypad forever.
      //
      // The reset path made it unescapable: `pinResetConfirm` returns VOID (no
      // session), so after a successful reset we fall back to the OLD stored
      // refresh token and go straight back to `locked`. If that token is the
      // thing that is dead, the worker resets their PIN, types the PIN they
      // JUST set, and is told it is wrong — forever. A dead token is the norm
      // after the server's DB is re-created or a session is revoked.
      //
      // We cannot tell the causes apart (that is the point of the neutral 401)
      // and must NOT probe with /auth/token/refresh — that rotates the token
      // and can trip reuse-detection, killing a session that was still good.
      // So we bound the trap instead: after [_maxPinFailuresBeforeReauth]
      // consecutive failures the PIN is almost certainly not the problem, so we
      // stop asserting it is, drop the unusable session, and route to OTP login
      // with the truthful "log in again" copy.
      //
      // This does NOT auto-send an OTP (no silent SMS spend) — it puts the
      // worker on the login screen where they choose to request one. It also
      // mirrors what the server already does on its own ladder (force_otp).
      if (failure.code == AuthErrorCode.pinVerifyFailed) {
        // JUST RESET → a rejection is a DEAD TOKEN, not a wrong PIN. The worker
        // double-entered this PIN seconds ago via an OTP-verified reset, so
        // don't make them fail 5 times (or restart, which resets the counter)
        // to escape the trap `confirmPinReset` leaves when it keeps the old
        // token — drop it and route to OTP login on the FIRST failure.
        if (_pinJustReset) {
          _pinJustReset = false;
          _consecutivePinFailures = 0;
          _sessionEndReason = AuthErrorCode.reauthRequired;
          await _wipeAndLogOut();
          throw const AuthFailure(AuthErrorCode.reauthRequired);
        }
        _consecutivePinFailures++;
        if (_consecutivePinFailures >= _maxPinFailuresBeforeReauth) {
          _consecutivePinFailures = 0;
          _sessionEndReason = AuthErrorCode.reauthRequired;
          await _wipeAndLogOut();
          throw const AuthFailure(AuthErrorCode.reauthRequired);
        }
      }
      rethrow;
    }
    // A verified PIN proves the session was alive — clear the trap counter (and
    // the post-reset flag) so a later genuine typo starts from zero. It also
    // clears any stale suspended state: the account is usable again.
    _clearSuspension();
    _consecutivePinFailures = 0;
    _pinJustReset = false;
    _captureSessionView(result.tokens); // F5
    // GAP A: persist the rotated tokens so the next cold start stays on the fast
    // path with the freshest refresh token.
    await _persistTokens(result.tokens);
    // TD62: capture the consent signal before the status flip (see verifyOtp).
    _consentAccepted = result.consentAccepted;
    await _persistConsentAccepted(result.consentAccepted);
    final String? workerId = await _tokenStore.readWorkerId();
    _bridge(accessToken: result.tokens.access, workerId: workerId);
    // ADR-0031: the PIN-verify response carries no pending-deletion field, so
    // re-read it BEFORE the status flip (see [_syncDeletionState]).
    await _syncDeletionState();
    _setStatus(AuthStatus.authenticated);
  }

  /// On-demand refresh (e.g. silent re-validate). Mints fresh tokens from the
  /// persisted refresh token, re-bridges, and re-reads the ADR-0031
  /// pending-deletion flag. Throws [AuthFailure] on a transport failure.
  ///
  /// A DEAD session (401/403 → [AuthErrorCode.reauthRequired]) is wiped HERE,
  /// not merely reported: this path bypasses [AuthedClient]'s interceptor, so
  /// nothing else clears the store or fires [ReauthSignal]. Leaving the wipe to
  /// callers stranded the biometric unlock on the PIN screen against a token
  /// that could never rotate.
  Future<void> refresh() async {
    final String? refresh = await _tokenStore.readRefreshToken();
    if (refresh == null || refresh.isEmpty) {
      _sessionEndReason = AuthErrorCode.reauthRequired;
      await _wipeAndLogOut();
      throw const AuthFailure(AuthErrorCode.reauthRequired);
    }
    final AuthTokens tokens;
    try {
      tokens = await _authApi.tokenRefresh(refresh);
    } on AuthFailure catch (failure) {
      if (failure.isWorkerSuspended) {
        await suspendAccount(restrictedToken: failure.restrictedToken);
        rethrow;
      }
      if (failure.code == AuthErrorCode.reauthRequired) {
        _sessionEndReason = AuthErrorCode.reauthRequired;
        await _wipeAndLogOut();
      }
      rethrow;
    }
    _clearSuspension();
    _captureSessionView(tokens); // F5
    // GAP A: persist the rotated tokens from the on-demand refresh too.
    await _persistTokens(tokens);
    final String? workerId = await _tokenStore.readWorkerId();
    _bridge(accessToken: tokens.access, workerId: workerId);
    // ADR-0031: a refresh can also be the first authenticated moment of a
    // process (silent re-validate), so it re-reads the flag too.
    await _syncDeletionState();
    _setStatus(AuthStatus.authenticated);
  }

  // --- Forgot-PIN (dedicated reset endpoints) -------------------------------

  /// Forgot-PIN step 1: start the dedicated PIN-reset OTP flow for [phoneE164]
  /// (POST /auth/pin/reset/request). Throws [AuthFailure] (e.g. otpRateLimited).
  Future<void> requestPinReset(String phoneE164) =>
      _authApi.pinResetRequest(phoneE164);

  /// Forgot-PIN step 2: confirm the OTP AND set the new [pin] in one call
  /// (POST /auth/pin/reset/confirm). On success, if a persisted refresh token
  /// survives the worker can unlock with the NEW PIN ([locked]); otherwise they
  /// must log in again ([loggedOut]). Throws [AuthFailure] on a bad OTP (401 →
  /// otpInvalid) or a weak/format PIN (400 → pinWeak).
  Future<void> confirmPinReset(String phoneE164, String otp, String pin) async {
    final OtpVerifyResult result;
    try {
      result = await _authApi.pinResetConfirm(phoneE164, otp, pin);
    } on AuthFailure catch (failure) {
      if (failure.isWorkerSuspended) {
        await suspendAccount(restrictedToken: failure.restrictedToken);
      }
      rethrow;
    }
    _clearSuspension();
    // #352: the reset just set a NEW PIN — record it, or the worker who resets
    // and then cold-starts would be sent to set-PIN again.
    _pinSet = true;
    if (_persistentAuthEnabled) await _tokenStore.writePinSet(true);
    // #2451 — a reset is OTP-verified re-auth from scratch; the old local
    // biometric unlock must not survive it. The worker re-enables it with the
    // new PIN once authenticated.
    await _disableBiometricUnlock();

    // A6/#998: the reset now returns a LIVE, device-bound session. When it carries
    // real tokens, CONSUME them directly — persist + bridge + AUTHENTICATE — so the
    // worker is not bounced to `locked` against the OLD (possibly dead) refresh
    // token. That fallback is the trap that looped "reset PIN → told it's wrong"
    // forever: the worker double-entered this PIN seconds ago via an OTP-verified
    // reset, so there is nothing left to prove.
    if (result.tokens.refresh.isNotEmpty && result.tokens.access.isNotEmpty) {
      _consecutivePinFailures = 0;
      _pinJustReset = false;
      _captureSessionView(result.tokens);
      if (_persistentAuthEnabled) {
        await _persistTokens(result.tokens);
        await _tokenStore.writeWorkerId(result.workerId);
      }
      _consentAccepted = result.consentAccepted;
      await _persistConsentAccepted(result.consentAccepted);
      _bridge(
        accessToken: result.tokens.access,
        workerId: result.workerId,
        phone: phoneE164,
      );
      _session.setDeletionScheduledFor(result.deletionScheduledFor);
      _setStatus(AuthStatus.authenticated);
      return;
    }

    // LEGACY back-compat: an older server that still answers 204 (empty body)
    // mints no session here, so keep the pre-A6 behaviour — unlock with the new
    // PIN when a token is on file (armed with the dead-token escape in
    // [unlockWithPin]), else a fresh OTP login.
    final String? refresh = await _tokenStore.readRefreshToken();
    if (refresh != null && refresh.isNotEmpty) {
      _pinJustReset = true;
      _setStatus(AuthStatus.locked);
    } else {
      _setStatus(AuthStatus.loggedOut);
    }
  }

  // --- Lifecycle re-lock ----------------------------------------------------

  /// Re-lock after the app has been backgrounded past the window: drop the
  /// in-memory access token and require the PIN again — but ONLY when a refresh
  /// token is remembered (otherwise the worker is logged out, not lockable).
  ///
  /// No-op when the persistent-auth layer is OFF: there is no PIN to re-lock to
  /// (and no persisted refresh token to unlock against), so re-locking would
  /// dead-end the worker.
  Future<void> relock() async {
    if (!_persistentAuthEnabled) return;
    final String? refresh = await _tokenStore.readRefreshToken();
    if (refresh == null || refresh.isEmpty) return;
    // Drop the live bearer so no authed call slips through while locked. The
    // refresh token + device id survive; the PIN re-mints a fresh access token.
    _tokenStore.accessToken = null;
    // #368: the token above is only AuthedClient's copy. The SAME token was
    // bridged into SessionRepository, and THAT is the bearer every legacy
    // worker-scoped call (feed/chat/resume/profile/voice) actually sends — so
    // an in-flight or queued request could still authenticate behind the PIN
    // screen, making "locked" not actually fence API access as documented.
    // Ids survive; unlockWithPin re-bridges a fresh token onto them.
    _session.clearSessionToken();
    _setStatus(AuthStatus.locked);
  }

  // --- Suspended account ----------------------------------------------------

  /// The backend refused this worker because an admin suspended the account.
  ///
  /// Clears EVERY piece of local session state (tokens, PIN unlock flags, the
  /// bridged SessionRepository ids, consent signal, biometric preference and
  /// the fresh-work caches) and flips to [AuthStatus.loggedOut] — but keeps
  /// [isSuspended] set so the router cannot bounce the worker into the login or
  /// consent screens. A restricted token, when the backend supplied one, is
  /// retained IN MEMORY ONLY for the DPDP exits on the suspended screen.
  ///
  /// Idempotent: parallel refusals from several in-flight calls collapse here.
  /// A later refusal WITHOUT a token never erases a token already captured.
  Future<void> suspendAccount({String? restrictedToken}) async {
    final String? token = (restrictedToken != null && restrictedToken.isNotEmpty)
        ? restrictedToken
        : null;
    final bool wasSuspended = _workerSuspended;
    final bool tokenChanged = token != null && token != _restrictedToken;
    _workerSuspended = true;
    if (token != null) _restrictedToken = token;

    if (!wasSuspended || tokenChanged || _status != AuthStatus.loggedOut) {
      try {
        await _tokenStore.clear();
      } catch (_) {
        // A failed wipe must not stop the suspended screen from rendering.
      }
      _session.clear();
      onSessionCleared?.call();
      CrashReporter.clearUser(); // W-54: a suspended account keeps no crash attribution
      _consentAccepted = null;
      _pinSet = false;
      _biometricEnabled = false;
      _biometricPromptSeen = false;
      _consecutivePinFailures = 0;
      _pinJustReset = false;
      _onboardingLocation = null; // W-44: do not resume a stale onboarding step
      unawaited(_tokenStore.clearOnboardingLocation());
      _resumeLocation = null;
      _sessionEndReason = null;
      _clearSessionView();
      // Set directly rather than through [_setStatus]: it early-returns when
      // the status did not change, and the router still needs a notify on the
      // FIRST suspension (and whenever a restricted token arrives late).
      _status = AuthStatus.loggedOut;
      _ready = true;
      notifyListeners();
    }
  }

  /// A successful sign-in ends the suspended state. Called on the verify/unlock
  /// success paths BEFORE the status flip, so the router never redirects an
  /// unsuspended worker back to /suspended.
  void _clearSuspension() {
    _workerSuspended = false;
    _restrictedToken = null;
  }

  // --- Logout / devices -----------------------------------------------------

  /// Best-effort logout: revoke this device server-side (ignored on failure —
  /// offline-safe), then wipe BOTH the secure store and the session bridge and
  /// route to phone login.
  Future<void> logout() async {
    try {
      await _authApi.logout();
    } catch (_) {
      // A failed/offline revoke must not block local sign-out. W-72: tell FCM
      // to drop this device token so the old worker's pushes stop arriving even
      // though the server still has the binding.
      await _pushTokenService?.revokeCurrentToken();
    }
    await _wipeAndLogOut();
  }

  /// LOCAL-ONLY sign-out for a session the server has already made useless.
  ///
  /// Today that is the under-18 sign-up: the server wrote no consent and
  /// deliberately did NOT revoke sessions (a minor must not get a
  /// "logged out everywhere" push), so there is nothing to revoke — only
  /// device state to clear. Wipes tokens + PIN unlock state and flips to
  /// [AuthStatus.loggedOut], which the router turns into phone login.
  Future<void> discardSession() => _wipeAndLogOut();

  /// "Log out of ALL devices" (the stolen/lost-handset panic button). Revokes
  /// every session server-side (POST /auth/logout-all) — which INCLUDES this
  /// device (session.service.ts:revokeAll) and every device's push token
  /// (ADR-0034) — then wipes BOTH the secure store and the session bridge and
  /// routes to phone login. Offline-safe like [logout]: a failed/queued revoke
  /// must never block the local sign-out (the current session is already dead
  /// server-side once this lands, so the app must not stay "logged in").
  Future<void> logoutAll() async {
    try {
      await _authApi.logoutAll();
    } catch (_) {
      // A failed/offline revoke must not block local sign-out. W-72: drop the
      // local FCM token so no old-worker pushes keep arriving.
      await _pushTokenService?.revokeCurrentToken();
    }
    await _wipeAndLogOut();
  }

  Future<List<AuthDevice>> listDevices() => _authApi.listDevices();

  Future<void> revokeDevice(String deviceId) => _authApi.revokeDevice(deviceId);

  // --- internals ------------------------------------------------------------

  /// How long the secondary [AuthApi.me] read may hold up an unlock before it is
  /// abandoned. The PIN/refresh call that precedes it has already proven the
  /// network, so this is a backstop, not a budget: a hung GET must never trap a
  /// worker on the PIN screen behind a spinner. Sized for a 2G round trip.
  static const Duration _deletionSyncTimeout = Duration(seconds: 10);

  /// ADR-0031: re-read the AUTHORITATIVE pending-deletion flag for the current
  /// session and mirror it into [SessionRepository], which seeds the Settings
  /// banner + its explicit "Delete cancel karein" action.
  ///
  /// The OTP-verify response carries this flag inline, but [unlockWithPin] and
  /// [refresh] have no such field — and since persistent auth is ON by default,
  /// PIN unlock is the DEFAULT cold-start path. Without this, a worker who
  /// scheduled a deletion and reopened the app would see the ordinary delete row
  /// and never reach cancel for the rest of the 7-day grace, while the shipped
  /// copy promises "Is dauraan aap kabhi bhi cancel kar sakte hain".
  ///
  /// It runs BEFORE the caller's [_setStatus] flip so the flag and the
  /// authenticated status land together — the same ordering the OTP path gets.
  /// Otherwise Settings could seed itself from a not-yet-populated session and
  /// render the wrong row.
  ///
  /// HONEST NULLS, and note the two different nulls:
  ///  - a SUCCESSFUL read is authoritative — a date sets the flag, an ABSENT
  ///    field CLEARS it (a cancelled deletion must not leave a stale banner);
  ///  - a FAILED read is UNKNOWN, not "nothing pending", so it leaves the
  ///    existing value untouched. Never fabricate a date, never clear a
  ///    known-pending one on a transport blip.
  ///
  /// Best-effort by design: this is a banner, not a gate. Cancel is always
  /// reachable later from Settings once a read succeeds, so a failure here must
  /// never block the unlock — a worker locked out of their own app is strictly
  /// worse than a late banner. Nothing here auto-cancels (ruling (a)); only the
  /// worker's explicit action does.
  Future<void> _syncDeletionState() async {
    try {
      final MeResult me = await _authApi.me().timeout(_deletionSyncTimeout);
      _session.setDeletionScheduledFor(me.deletionScheduledFor);
    } catch (_) {
      // Unknown → leave the flag exactly as it was. Swallowed deliberately: the
      // caller's unlock/refresh has already succeeded and must stand.
    }
  }

  /// GAP A: persist a freshly minted token set to [SecureTokenStore] so a cold
  /// start finds the refresh token (reaching the device-bound PIN fast path) and
  /// the proactive-refresh skew works off the real expiry. The access token is
  /// kept in memory only (the store never writes it to disk). No-op when the
  /// persistent-auth layer is OFF (an explicit `PERSISTENT_AUTH=false` build,
  /// which keeps no PIN gate and so persists nothing).
  /// Retains the ADR-0026 session view + refresh expiry from a freshly minted
  /// token set (F5). Separate from [_persistTokens] because that no-ops when the
  /// persistent-auth layer is OFF, whereas `requires_otp_after` is worth knowing
  /// in EVERY build. Absent fields leave the previous value alone rather than
  /// nulling it: a response that simply omits the block is "no news", not
  /// "cancelled".
  void _captureSessionView(AuthTokens tokens) {
    if (tokens.session != null) _authSession = tokens.session;
    if (tokens.refreshExpiresAt != null) {
      _refreshExpiresAt = tokens.refreshExpiresAt;
    }
  }

  /// Drops the retained session view — a new worker must not inherit the old
  /// one. Paired with every wipe/reauth path.
  void _clearSessionView() {
    _authSession = null;
    _refreshExpiresAt = null;
  }

  /// TD62 — persist the last KNOWN consent answer so a later cold start can
  /// enforce the gate without a verify response. A null server field is "no
  /// news", never "consent changed": it leaves the persisted value untouched
  /// (same honest-null posture as [_captureSessionView]). Fail-soft: a store
  /// error must not turn a granted login into a failed one.
  Future<void> _persistConsentAccepted(bool? value) async {
    if (value == null || !_persistentAuthEnabled) return;
    try {
      await _tokenStore.writeConsentAccepted(value);
    } catch (_) {
      // The in-memory signal still routes this run; a later cold start may
      // re-show the gate, which is the safe failure direction.
    }
  }

  Future<void> _persistTokens(AuthTokens tokens) async {
    if (!_persistentAuthEnabled) return;
    await _tokenStore.saveTokens(
      refreshToken: tokens.refresh,
      accessExpiresAt: tokens.accessExpiresAt,
      accessToken: tokens.access,
    );
  }

  /// Mirror the fresh access token into the legacy [SessionRepository] so every
  /// worker-scoped call keeps its bearer. The worker id / phone are set on the
  /// first bridge (OTP verify); a plain unlock only refreshes the token.
  void _bridge({
    required String accessToken,
    String? workerId,
    String? phone,
  }) {
    final String wid = workerId ?? _session.workerId ?? '';
    final String ph = phone ?? _session.phoneE164 ?? '';
    if (wid.isNotEmpty) {
      // W-14: if a DIFFERENT worker signs in on this shared handset, drop the
      // previous worker's singleton caches (photo URL, name, alerts, image
      // cache), saved onboarding step and crash attribution BEFORE the new
      // session is bridged. Otherwise the second worker inherits the first's
      // data for the life of the process.
      final String previousWorkerId = _session.workerId ?? '';
      if (previousWorkerId.isNotEmpty && previousWorkerId != wid) {
        onSessionCleared?.call();
        _onboardingLocation = null;
        unawaited(_tokenStore.clearOnboardingLocation());
        _resumeLocation = null;
        _clearSessionView();
        CrashReporter.clearUser();
      }
      _session.setWorker(phone: ph, workerId: wid, sessionToken: accessToken);
      // Attribute crash reports to this worker. workerId is an opaque UUID
      // (PII-free) — never the phone. Fail-closed no-op if Crashlytics is off.
      CrashReporter.setUser(wid);
    } else {
      _session.setSessionToken(accessToken);
    }
  }

  void _onReauthRequired() {
    // PASS 1's interceptor already cleared SecureTokenStore before firing.
    // A dead session, not a worker-chosen logout: explain it on the login screen.
    _sessionEndReason = AuthErrorCode.reauthRequired;
    _session.clear();
    onSessionCleared?.call(); // drop singleton-held user data (photo/notifs/name/imageCache)
    CrashReporter.clearUser(); // W-54: a dead session must not stay attributed
    _consentAccepted = null; // TD62: unknown again until the next login
    _pinSet = false; // #352: the store's pin_set went with the clear()
    // W-44: the next worker must not land on the previous worker's onboarding
    // step, in memory or in the persisted store.
    _onboardingLocation = null;
    unawaited(_tokenStore.clearOnboardingLocation());
    // #2458: a second worker in the same process must be offered the opt-in;
    // "don't re-ask on a PIN reset" is a per-session courtesy, not per-process.
    _biometricPromptSeen = false;
    // #2451: never inherit the dead session's unlock. The interceptor normally
    // cleared the store already; this also covers a signal fired by a path that
    // did not, and keeps the persisted flag in step either way.
    unawaited(_disableBiometricUnlock());
    _resumeLocation = null; // #349: a new login must not land on the old screen
    _clearSessionView(); // F5
    _setStatus(AuthStatus.loggedOut);
  }

  Future<void> _wipeAndLogOut() async {
    await _tokenStore.clear(); // also deletes pin_set
    _session.clear();
    onSessionCleared?.call(); // drop singleton-held user data (photo/notifs/name/imageCache)
    CrashReporter.clearUser(); // W-54: no crash after logout attributed to the old worker
    _consentAccepted = null; // TD62: unknown again until the next login
    _pinSet = false; // #352: keep the in-memory flag in step with the store
    _biometricEnabled = false; // #2451: clear() wiped it; keep memory in step
    _biometricPromptSeen = false; // #2458: the next worker gets the opt-in too
    _consecutivePinFailures = 0; // the trapped session is gone; start clean
    _onboardingLocation = null; // W-44: the next worker must not land on it
    _resumeLocation = null; // #349: a new login must not land on the old screen
    _clearSessionView(); // F5: a new worker must not inherit the old session view
    _setStatus(AuthStatus.loggedOut);
  }

  @override
  void dispose() {
    _reauthSub?.cancel();
    super.dispose();
  }
}
