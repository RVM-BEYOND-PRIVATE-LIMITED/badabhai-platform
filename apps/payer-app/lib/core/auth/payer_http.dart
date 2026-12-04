import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart' show compute;
import 'package:http/http.dart' as http;

import '../update/app_update.dart';
import 'company_profile_gate_signal.dart';
import 'payer_account_deleted_signal.dart';
import 'payer_token_store.dart';

/// Hard ceiling on any single HTTP request.
///
/// `package:http` has NO default timeout, so a stalled connection hangs the
/// future FOREVER — the screen spins with no error and no retry. Payers on a
/// weak link would sit on a dead spinner indefinitely. A [TimeoutException]
/// surfaces as a normal transport failure, so the UI can show an honest error
/// with a retry. 15s is generous for a slow link yet bounded.
const Duration kRequestTimeout = Duration(seconds: 15);

/// HTTP verbs [PayerHttp] speaks.
enum PayerMethod { get, post, put, patch, delete }

/// A decoded payer-API response: the HTTP status + the parsed JSON body (`{}`
/// when empty / non-object). Mirrors the worker app's `AuthResponse`.
class PayerResponse {
  const PayerResponse(this.statusCode, this.body);

  final int statusCode;
  final Map<String, dynamic> body;

  bool get isSuccess => statusCode >= 200 && statusCode < 300;
}

/// Thin authed wrapper over an [http.Client] for the payer API.
///
/// Responsibilities (kept deliberately small):
///  - prefixes [baseUrl], encodes/decodes JSON,
///  - attaches `Authorization: Bearer <token>` from [PayerTokenStore] when
///    [authed] is true,
///  - adopts the ROLLING session token the server hands back in the
///    `x-session-token` response header (see [_adoptRollingToken]) — the
///    proactive half of session upkeep, so a long-lived screen (the job-posting
///    chat) never has to fall through a 401 mid-flow,
///  - on a 401 for an authed call: attempts ONE silent token refresh via
///    [refreshToken] (`POST /payer/refresh`), persists the rotated bearer, and
///    RETRIES the original request once. Only if the refresh itself fails (or
///    the retry still 401s) does it clear the token store and invoke [onReauth]
///    (the app routes back to Login),
///  - NEVER logs a token and NEVER puts `payer_id` in a request body (the server
///    derives the payer from the bearer).
class PayerHttp {
  PayerHttp({
    required this.baseUrl,
    required PayerTokenStore tokenStore,
    http.Client? client,
    void Function()? onReauth,
    void Function()? onAccountDeleted,
    void Function()? onCompanyProfileIncomplete,
    void Function(bool online)? onConnectivityChanged,
    Future<String?> Function()? refreshToken,
  })  : _tokenStore = tokenStore,
        _client = client ?? http.Client(),
        _onReauth = onReauth,
        _onAccountDeleted = onAccountDeleted,
        _onCompanyProfileIncomplete = onCompanyProfileIncomplete,
        _onConnectivityChanged = onConnectivityChanged,
        _refreshToken = refreshToken;

  final String baseUrl;
  final PayerTokenStore _tokenStore;
  final http.Client _client;
  final void Function()? _onReauth;

  /// Fired when ANY response comes back on the RESERVED account-deleted contract
  /// — HTTP 410 `PAYER_ACCOUNT_DELETED` (see [isPayerAccountDeletedResponse]).
  /// Additive and SEPARATE from [_onReauth]: this is the irrecoverable "your row
  /// is gone" case, not the recoverable 401 refresh. Fired from [_decode] so it
  /// covers every verb + path through this single authed client, and never
  /// touches the 401 → refresh → retry dance below. The app root hard-logs-out.
  final void Function()? _onAccountDeleted;

  /// #3105 — fired when ANY response comes back on the compulsory
  /// company-registration gate: HTTP 403 with `code: COMPANY_PROFILE_INCOMPLETE`.
  /// The app root re-resolves `GET /payer/me` and shows onboarding when the
  /// company is still incomplete. Additive and separate from [_onReauth]: this
  /// is a redirect, never a session failure. Fired from [_decode], so every
  /// verb + path through this single authed client inherits it — no per-screen
  /// handler can miss it, and it is never rendered as a generic error toast.
  final void Function()? _onCompanyProfileIncomplete;

  /// #2690 — fired true after ANY response (even a 5xx: the server answered)
  /// and false on a transport failure, so the shell can show one offline
  /// banner without a polling dependency.
  final void Function(bool online)? _onConnectivityChanged;

  /// Mints a fresh access token from the current bearer (`POST /payer/refresh`),
  /// or `null` if refresh failed. Injected (not called at construction) so the
  /// auth API — which itself is built over this [PayerHttp] — can be wired in a
  /// second pass without a construction cycle.
  final Future<String?> Function()? _refreshToken;

  /// Single-flight guard: concurrent 401s share ONE in-flight refresh instead of
  /// each firing their own.
  Future<String?>? _pendingRefresh;

  /// Bounded auto-retry for a transient TRANSPORT failure on an IDEMPOTENT GET —
  /// a dropped socket on a weak link or a cold first-connection that never reached
  /// the server. This is what turns the "load failed → tap Retry → it works" dance
  /// into a self-healing first load.
  ///
  /// DELIBERATELY does NOT retry any server RESPONSE (incl. 5xx): a 5xx means the
  /// server answered, so retrying would amplify load on an already-struggling
  /// backend — with every client firing the same GET in synchronized waves, a brief
  /// blip becomes a thundering-herd outage. A 5xx surfaces at once with the honest
  /// "problem on our side" copy and a MANUAL retry the user paces themselves.
  /// Timeouts are not retried either (see the loop). Only GET is retried — a
  /// POST/PATCH/DELETE that failed AFTER the server saw it would double-submit.
  static const int _kGetRetries = 2;
  static const Duration _kRetryBackoff = Duration(milliseconds: 300);

  void dispose() => _client.close();

  /// The single entry point. Returns the decoded [PayerResponse]; the caller maps
  /// it to a typed result.
  ///
  /// On a 401 for an authed call it transparently refreshes + retries once (see
  /// the class doc). The refresh/logout calls themselves never trigger a nested
  /// refresh — that would loop.
  /// [idempotencyKey], when non-null, is sent as the `idempotency-key` request
  /// header. It lets the SERVER dedupe a repeated write (a user re-tap after a
  /// timeout) — it does NOT make this method auto-retry. Writes still run exactly
  /// once per call here; the key only makes a *caller-driven* retry safe.
  Future<PayerResponse> send(
    PayerMethod method,
    String path, {
    Map<String, dynamic>? body,
    bool authed = true,
    String? idempotencyKey,
    String? bearerOverride,
  }) async {
    final PayerResponse res = await _rawSend(method, path,
        body: body,
        authed: authed,
        idempotencyKey: idempotencyKey,
        bearerOverride: bearerOverride);

    // An explicit token (the signup-password step, before the session is
    // persisted) is a one-shot call: no refresh, no forced re-auth. The caller
    // owns that token and the session does not exist locally yet.
    if (bearerOverride != null) return res;

    // Only authed calls take part in the 401 → refresh → retry dance.
    if (!authed || res.statusCode != 401) return res;

    // Never refresh (or force-reauth on) the refresh/logout calls themselves —
    // doing so would loop. Surface their 401 to the caller untouched.
    if (_isNoRefreshPath(path)) return res;

    // Attempt a single token refresh (single-flight across concurrent 401s).
    final String? newToken =
        _refreshToken == null ? null : await _refreshOnce();
    if (newToken == null || newToken.isEmpty) {
      // Refresh unavailable or failed → the session is dead. Guaranteed local
      // wipe + bounce back to Login.
      await _forceReauth();
      return res; // the original 401
    }

    // Persist the rotated bearer and retry the original request exactly once.
    // The same [idempotencyKey] rides along so the post-refresh retry replays
    // (not re-grants) if the pre-refresh attempt had already reached the server.
    await _tokenStore.saveAccessToken(newToken);
    final PayerResponse retry = await _rawSend(method, path,
        body: body, authed: authed, idempotencyKey: idempotencyKey);
    if (retry.statusCode == 401) await _forceReauth();
    return retry;
  }

  /// One HTTP round-trip + decode, with the current bearer. No 401 handling —
  /// that lives in [send] so a retry can reuse this without recursing.
  Future<PayerResponse> _rawSend(
    PayerMethod method,
    String path, {
    Map<String, dynamic>? body,
    bool authed = true,
    String? idempotencyKey,
    String? bearerOverride,
  }) async {
    final Uri uri = Uri.parse('$baseUrl$path');
    final Map<String, String> headers = <String, String>{
      'accept': 'application/json',
    }..addAll(AppRequestIdentity.headers());
    if (body != null) headers['content-type'] = 'application/json';
    // A caller-supplied idempotency key lets the server collapse a repeated
    // write (reserve-before-grant, replay the original balance) — never a PII
    // value; a random, single-purchase token.
    if (idempotencyKey != null && idempotencyKey.isNotEmpty) {
      headers['idempotency-key'] = idempotencyKey;
    }
    if (authed) {
      final String? token = bearerOverride ?? _tokenStore.accessToken;
      if (token != null && token.isNotEmpty) {
        headers['authorization'] = 'Bearer $token';
      }
    }

    final String? encoded = body == null ? null : jsonEncode(body);

    // Idempotent GETs auto-retry a transient failure (see [_kGetRetries]); every
    // other verb runs exactly once so a write is never silently repeated.
    final bool retriable = method == PayerMethod.get;
    final int attempts = retriable ? _kGetRetries + 1 : 1;

    for (int attempt = 0; attempt < attempts; attempt++) {
      final bool lastAttempt = attempt == attempts - 1;
      try {
        // Every verb is bounded by kRequestTimeout — `package:http` has no default
        // timeout, so a stalled socket would hang the future forever (infinite
        // spinner, no error, no retry).
        final http.Response res = await switch (method) {
          PayerMethod.get => _client.get(uri, headers: headers),
          PayerMethod.post =>
            _client.post(uri, headers: headers, body: encoded),
          PayerMethod.put => _client.put(uri, headers: headers, body: encoded),
          PayerMethod.patch =>
            _client.patch(uri, headers: headers, body: encoded),
          PayerMethod.delete =>
            _client.delete(uri, headers: headers, body: encoded),
        }
            .timeout(kRequestTimeout);

        // The server ANSWERED — return it as-is (2xx/4xx/5xx). We never retry a
        // response: a 5xx retry would amplify load on a failing backend (see
        // [_kGetRetries]); a 4xx/2xx would not change on a retry.
        // Persist a rolling refresh BEFORE decoding, so the very next call already
        // signs with the fresh bearer even if this response is an error the caller
        // rethrows.
        // Never persist a rolling token from a call made with an EXPLICIT
        // bearer (the signup-password step): the session must not exist locally
        // until the password is set and the caller saves it deliberately.
        _onConnectivityChanged?.call(true);
        if (bearerOverride == null) {
          await _adoptRollingToken(path, res, authed: authed);
        }
        return await _decode(res);
      } on TimeoutException {
        _onConnectivityChanged?.call(false);
        // A timeout means the server ACCEPTED the request but did not answer inside
        // kRequestTimeout. Retrying would just multiply the wait (up to N×15s) on a
        // genuinely slow/hung server without helping — so surface it AT ONCE. This
        // is what keeps the worst case one timeout, never a ~45s spinner (the "late
        // out" the retry must not cause). The screen shows the honest 'server slow'
        // reason and a manual Retry.
        rethrow;
      } on Exception {
        _onConnectivityChanged?.call(false);
        // A FAST transport failure — connection refused/reset: a cold first-
        // connection or a dropped socket on a weak link. It fails in well under the
        // timeout, so retrying an idempotent GET is cheap and heals the common blip.
        if (!retriable || lastAttempt) rethrow;
        await Future<void>.delayed(_kRetryBackoff * (attempt + 1));
      }
    }
    // Unreachable: the loop always returns a response or rethrows on the last
    // attempt. Present so the analyzer sees a definite return.
    throw StateError('payer request retry loop exited without a result');
  }

  /// PUT raw bytes to a PRESIGNED storage URL (the company logo, #3116).
  ///
  /// Deliberately NOT [send]: a storage URL carries its own signature, so the payer Bearer
  /// token, the app-build headers and the idempotency key must not be sent to it. A non-2xx is
  /// a transport failure for the caller; the API re-checks what was uploaded when it registers
  /// the key.
  Future<void> uploadBytes(
    Uri url,
    List<int> bytes,
    String contentType,
  ) async {
    final http.Response res = await _client
        .put(
          url,
          headers: <String, String>{'content-type': contentType},
          body: bytes,
        )
        .timeout(kRequestTimeout);
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw http.ClientException('storage upload failed', url);
    }
  }

  /// Adopts the rolling session token `PayerAuthGuard` returns in the
  /// `x-session-token` response header once the current one is past its
  /// half-life (`apps/api/src/payers/payer-auth.guard.ts` — it re-mints and
  /// `res.setHeader("x-session-token", fresh.token)`).
  ///
  /// WHY THIS EXISTS: the client used to ignore that header entirely and only
  /// recover REACTIVELY, after a request had already come back 401. That is a
  /// visible failure for any screen that holds a long conversation open — the
  /// AI job-posting chat (ADR-0035) can sit past the half-life mid-draft, and
  /// the payer would eat a failed turn (and, if the refresh call itself failed,
  /// a bounce to Login with the draft on screen) for a session the server had
  /// already offered to renew. Reading the header keeps the session alive with
  /// no extra round trip; the 401 → refresh → retry path below stays as the
  /// last-resort recovery it always was.
  ///
  /// Deliberately narrow:
  ///  - only for [authed] calls (an anonymous call never carries one),
  ///  - never on `/payer/refresh` / `/payer/logout` ([_isNoRefreshPath]) — the
  ///    refresh response's own body token is what `send` persists, and adopting
  ///    a token on the way OUT of logout would re-seed a session being killed,
  ///  - a no-op when the header is absent, empty, or identical to what is
  ///    already stored (no pointless secure-storage write per request).
  ///
  /// NEVER logs the token (CLAUDE.md §2).
  Future<void> _adoptRollingToken(
    String path,
    http.Response res, {
    required bool authed,
  }) async {
    if (!authed) return;
    if (_isNoRefreshPath(path)) return;
    // `package:http` lower-cases response header names.
    final String? fresh = res.headers['x-session-token'];
    if (fresh == null || fresh.isEmpty) return;
    if (fresh == _tokenStore.accessToken) return;
    try {
      await _tokenStore.saveAccessToken(fresh);
    } catch (_) {
      // Best-effort: saveAccessToken updates the in-memory bearer BEFORE it writes,
      // so a secure-storage failure (Keystore error on a restored-backup / low-end
      // device) still leaves this and the next request correctly signed. Swallow it
      // — it must NOT bubble into the request's transport-error path (this runs
      // AFTER a successful response) and trigger a pointless re-GET or a false
      // "connection failed" on a call the server already answered.
    }
  }

  /// Wipes the local session and bounces to Login. Called only when refresh is
  /// impossible or has failed — never on a transient, recoverable 401.
  Future<void> _forceReauth() async {
    await _tokenStore.clear();
    _onReauth?.call();
  }

  /// Coalesces concurrent refreshes into one in-flight call.
  Future<String?> _refreshOnce() {
    final Future<String?>? existing = _pendingRefresh;
    if (existing != null) return existing;
    final Future<String?> future = _refreshToken!();
    _pendingRefresh = future;
    future.whenComplete(() {
      if (identical(_pendingRefresh, future)) _pendingRefresh = null;
    });
    return future;
  }

  /// The refresh + logout endpoints must never themselves trigger a refresh (a
  /// 401 there is terminal, not recoverable).
  static bool _isNoRefreshPath(String path) =>
      path == '/payer/refresh' || path == '/payer/logout';

  /// Above this raw-body size, JSON is parsed on a BACKGROUND isolate via
  /// [compute] so a large list payload (e.g. a big applicant feed) never blocks
  /// the UI isolate. Below it, decode inline — for the common small response an
  /// isolate hop would cost more than the parse it saves.
  static const int _kOffloadDecodeBytes = 64 * 1024;

  Future<PayerResponse> _decode(http.Response res) async {
    final Map<String, dynamic> body =
        res.body.isEmpty ? <String, dynamic>{} : await _parseBody(res.body);
    // RESERVED account-deletion contract: a call made with a VALID bearer whose
    // payer row is gone server-side comes back 410 { code: PAYER_ACCOUNT_DELETED }.
    // Fire the app-scoped signal here — the single decode choke point for every
    // verb + path — so the app root shows ONE dialog and hard-logs-out. Kept out
    // of the 401 path in `send`: a 410 returns straight to the caller (never
    // refreshed), so this fires exactly once per response, never a refresh.
    // #3049 — a 426 from any route shows the one update page. The single decode
    // choke point covers every verb + path.
    if (isAppUpdateRequiredResponse(res.statusCode, body)) {
      AppUpdateSignal.instance.fire(appUpdateConfigFromBody(body));
    }
    if (isPayerAccountDeletedResponse(res.statusCode, body)) {
      _onAccountDeleted?.call();
    }
    // #3105 — the compulsory company-registration gate is a REDIRECT signal, not
    // an error: fire the app-scoped signal from this single decode choke point
    // so every feature inherits it. Checked HERE (not in the 401 path) because a
    // 403 returns straight to the caller, exactly like the 410 above.
    if (isCompanyProfileIncompleteResponse(res.statusCode, body)) {
      _onCompanyProfileIncomplete?.call();
    }
    return PayerResponse(res.statusCode, body);
  }

  /// Parses [raw] into the stable `{...}` envelope, offloading a LARGE body to a
  /// background isolate (see [_kOffloadDecodeBytes]) so a big list payload does
  /// not parse on the UI isolate. A malformed body decodes to `{}` (unchanged).
  Future<Map<String, dynamic>> _parseBody(String raw) async {
    try {
      final dynamic decoded = raw.length > _kOffloadDecodeBytes
          ? await compute(jsonDecode, raw)
          : jsonDecode(raw);
      if (decoded is Map<String, dynamic>) return decoded;
      // Some payer routes return a top-level JSON array (e.g.
      // GET /payer/job-postings, GET /payer/agency/jobs). Wrap it under `items`
      // so the typed clients read a stable envelope.
      if (decoded is List<dynamic>) return <String, dynamic>{'items': decoded};
      return <String, dynamic>{};
    } catch (_) {
      return <String, dynamic>{};
    }
  }
}
