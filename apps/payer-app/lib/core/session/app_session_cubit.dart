import 'package:flutter_bloc/flutter_bloc.dart';

import '../auth/payer_auth_api.dart';
import '../auth/payer_token_store.dart';
import '../config/app_config.dart';
import '../data/models.dart';
import '../data/payer_account_api.dart';
import '../observability/crash_reporter.dart';
import 'app_session.dart';

/// Holds the locked session (role + identity). `null` state = signed out.
///
/// The role is chosen ONCE at login and never changes while signed in — there is
/// no in-app switch. [signOut] revokes the server session (best-effort), wipes
/// the bearer from secure storage (guaranteed), and clears back to Login.
typedef _Resolved = ({
  PayerAccount account,
  bool registrationComplete,
  List<String> profileMissingFields,
  bool movedFromCampus,
});

class AppSessionCubit extends Cubit<AppSession?> {
  AppSessionCubit({
    PayerAuthApi? authApi,
    PayerAccountApi? accountApi,
    PayerTokenStore? tokenStore,
    void Function()? onSessionCleared,
  })  : _authApi = authApi,
        _accountApi = accountApi,
        _tokenStore = tokenStore,
        _onSessionCleared = onSessionCleared,
        super(null);

  /// Invoked by [signOut] AFTER the session is cleared, so app-wide singletons
  /// that outlive a session can drop the previous payer's data (#369 — the
  /// shared [CreditsCubit] balance). Optional so MOCK mode / unit tests can
  /// construct a bare cubit. Wired in the locator.
  final void Function()? _onSessionCleared;

  /// Optional so MOCK-mode / unit tests can construct a bare cubit. When wired
  /// (real app): [_authApi] revokes on [signOut], [_accountApi] resolves the
  /// real identity from `GET /payer/me`, and [_tokenStore] persists/hydrates the
  /// bearer for cold-start [bootstrap].
  final PayerAuthApi? _authApi;
  final PayerAccountApi? _accountApi;
  final PayerTokenStore? _tokenStore;

  bool get isSignedIn => state != null;

  /// MOCK boot: signs in with the chosen [role]; resolves the canned identity
  /// from the data seam. Kept for MOCK mode + existing tests.
  void signIn(PayerRole role) {
    emit(AppSession(role: role, account: accountFor(role)));
  }

  /// REAL boot from a verified [PayerLoginResult]. The role is server-decided
  /// (the wire `role` maps to [PayerRole]); the identity is now the REAL
  /// `GET /payer/me` projection (canned fallback on failure — see
  /// [_resolveAccount]).
  Future<void> signInFromLogin(PayerLoginResult result) async {
    final PayerRole role = result.payerRole;
    final _Resolved resolved = await _resolveAccount(role);
    _emitResolved(
      role,
      resolved.account,
      registrationComplete: resolved.registrationComplete,
      profileMissingFields: resolved.profileMissingFields,
      movedFromCampus: resolved.movedFromCampus,
    );
  }

  /// #3105 — re-read `GET /payer/me` after the company profile is saved (or
  /// after the API's gate 403 signals), so the root sees the authoritative
  /// `registration_complete`. Keeps the current session on ANY failure — a slow
  /// or dead read must not throw the payer out or invent a completed profile.
  Future<void> refreshCompanyRegistration() async {
    final AppSession? current = state;
    final PayerAccountApi? api = _accountApi;
    if (current == null || api == null || kUseMocks) return;
    try {
      final PayerMe me =
          await api.fetchMe().timeout(const Duration(seconds: 8));
      // The session may have ended (or changed) while the read was in flight.
      if (state == null || state!.role != current.role) return;
      _emitResolved(
        current.role,
        _accountFromMe(me),
        registrationComplete: me.registrationComplete,
        profileMissingFields: me.profileMissingFields,
        movedFromCampus: me.movedFromCampus,
      );
    } catch (_) {
      // Keep the current session untouched — the gate stays as it was.
    }
  }

  /// Cold-start rehydrate: if a bearer is persisted (survived an app kill),
  /// restore the session — role from the persisted `bb_payer_role`, identity via
  /// [_resolveAccount]. No persisted bearer → stay signed out (Login). Must be
  /// awaited after [PayerTokenStore.load]; the root shows a splash until it
  /// resolves.
  Future<void> bootstrap() async {
    final PayerTokenStore? store = _tokenStore;
    if (store == null || !store.hasSession) return; // stay null → Login
    final PayerRole role =
        store.role == 'agent' ? PayerRole.agency : PayerRole.company;
    final _Resolved resolved = await _resolveAccount(role);
    _emitResolved(
      role,
      resolved.account,
      registrationComplete: resolved.registrationComplete,
      profileMissingFields: resolved.profileMissingFields,
      movedFromCampus: resolved.movedFromCampus,
    );
  }

  /// Emits [account] as a live session for [role] — but ONLY if the bearer is
  /// still present. A 401 during identity resolution triggers PayerHttp's
  /// force-reauth, which clears the token store and starts [signOut]; emitting a
  /// logged-in shell over an already-empty store would flash a broken screen and
  /// fire a burst of doomed authed calls before signOut converges to Login. So
  /// when the session died mid-resolve, stay signed out and let Login render. A
  /// transient error / timeout leaves the token intact → resume normally. With
  /// no token store wired (mock / unit tests) it always emits.
  void _emitResolved(
    PayerRole role,
    PayerAccount account, {
    bool registrationComplete = true,
    List<String> profileMissingFields = const <String>[],
    bool movedFromCampus = false,
  }) {
    final PayerTokenStore? store = _tokenStore;
    if (store != null && !store.hasSession) return; // session died mid-resolve
    _tagCrashUser(store);
    emit(AppSession(
      role: role,
      account: account,
      registrationComplete: registrationComplete,
      profileMissingFields: profileMissingFields,
      movedFromCampus: movedFromCampus,
    ));
  }

  /// Tags crash reports with the payer's OPAQUE id so every crash for one
  /// affected account can be found.
  ///
  /// PII discipline (CLAUDE.md §2): the id is the server's opaque payer UUID
  /// from the token store — NEVER the email, phone, or org name. `PayerMe.email`
  /// / `phoneLast4` must never be passed here. No-ops when the reporter is not
  /// ready (tests / non-GMS devices) or before a bearer exists.
  void _tagCrashUser(PayerTokenStore? store) {
    final String? payerId = store?.payerId;
    if (payerId == null || payerId.isEmpty) return;
    CrashReporter.setUser(payerId);
  }

  /// REAL (`kUseMocks` false + an account api wired) → `GET /payer/me` mapped to
  /// the PII-light display identity; on ANY failure (network/5xx/401) the
  /// NEUTRAL [_unknownAccount]. In MOCK / when no account api is wired, the
  /// canned [accountFor] projection. Never throws: a session always resolves to
  /// a shown identity.
  Future<_Resolved> _resolveAccount(PayerRole role) async {
    if (kUseMocks || _accountApi == null) {
      return (
        account: accountFor(role),
        registrationComplete: true,
        profileMissingFields: const <String>[],
        movedFromCampus: false,
      );
    }
    try {
      // Bounded so a captive-portal / black-hole server can never pin the
      // cold-start splash open — a timeout falls through to the neutral identity.
      final PayerMe me =
          await _accountApi.fetchMe().timeout(const Duration(seconds: 8));
      return (
        account: _accountFromMe(me),
        // #3105 — only an EXPLICIT false holds the payer at onboarding.
        registrationComplete: me.registrationComplete,
        // #3122 — the never-blocking company-details reminder.
        profileMissingFields: me.profileMissingFields,
        movedFromCampus: me.movedFromCampus,
      );
    } catch (_) {
      // #356 — NEVER the canned demo identity here. accountFor() returns
      // hardcoded names ("Kalyani Industries" / "Apex Staffing"), so a real payer
      // whose /payer/me timed out was shown ANOTHER COMPANY's name as their own
      // signed-in account, for the whole session (the identity is never
      // re-resolved). That is fabricated data — the same class this codebase
      // already hardened the credits path against ("never a fabricated 0").
      return (
        account: _unknownAccount(role),
        // An unreadable `/me` must not invent an incomplete registration or a reminder.
        registrationComplete: true,
        profileMissingFields: const <String>[],
        movedFromCampus: false,
      );
    }
  }

  /// Signs out: `POST /payer/logout` to revoke the server session (best-effort —
  /// if it throws, e.g. offline, we still continue), THEN a guaranteed local
  /// wipe of the secure token store, THEN clears the session (→ Login). The
  /// local wipe is unconditional so a failed/offline logout can never leave a
  /// live bearer on the device.
  Future<void> signOut() async {
    try {
      await _authApi?.logout();
    } catch (_) {
      // Best-effort server revoke: a network failure must not block sign-out.
    }
    await _tokenStore?.clear();
    emit(null);
    // P-81: detach the crash-report user id so a later crash is not attributed
    // to the payer who just signed out, and the next payer is not linked to it.
    CrashReporter.clearUser();
    // #369 — drop app-wide singleton state that outlives the session (the shared
    // credit balance). Last, so a throwing listener can never strand a live
    // session: the bearer is already wiped and the state already cleared.
    _onSessionCleared?.call();
  }
}

/// The REAL-mode identity when `GET /payer/me` could not be resolved (#356).
///
/// Honest by construction: the ROLE is genuinely known (server-decided at login,
/// or persisted with the bearer), so the plan label is real — but the org name is
/// NOT known, so it is not invented. The header renders a neutral placeholder and
/// a "?" monogram instead of some other company's name.
PayerAccount _unknownAccount(PayerRole role) => PayerAccount(
      name: 'Your account',
      plan: role.isAgency ? 'Agency · supply + demand' : 'Company account',
      initials: '?',
    );

/// Maps the PII-light `GET /payer/me` body to the display identity. Deliberately
/// DROPS `email` + `phoneLast4` (PII, CLAUDE.md §2) — the header renders only an
/// org name, a plan label, and initials, never contact data.
PayerAccount _accountFromMe(PayerMe me) {
  final bool agent = me.role == 'agent';
  return PayerAccount(
    name: me.orgName,
    plan: agent ? 'Agency · supply + demand' : 'Company account',
    initials: _initialsFrom(me.orgName),
    // #2194 — carried separately from [name]: the header still shows the
    // person's OWN account, while a posting goes out under their tenant's.
    postingOrgName: me.postingOrgName,
  );
}

/// Up to two uppercased initials from the org name ("Kalyani Industries" → "KI",
/// "Apex" → "AP"). A blank name → "?" (never crashes / fabricates).
String _initialsFrom(String orgName) {
  final List<String> words = orgName
      .trim()
      .split(RegExp(r'\s+'))
      .where((String w) => w.isNotEmpty)
      .toList();
  if (words.isEmpty) return '?';
  if (words.length == 1) {
    final String w = words.first;
    return (w.length >= 2 ? w.substring(0, 2) : w).toUpperCase();
  }
  return (words[0][0] + words[1][0]).toUpperCase();
}
