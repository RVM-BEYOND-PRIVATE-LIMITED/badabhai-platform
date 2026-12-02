import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import 'core/auth/payer_account_deleted_signal.dart';
import 'core/auth/company_profile_gate_signal.dart';
import 'core/config/app_config.dart';
import 'core/di/locator.dart';
import 'core/observability/crash_route_observer.dart';
import 'core/session/app_session.dart';
import 'core/session/app_session_cubit.dart';
import 'core/theme/app_page_transitions.dart';
import 'core/theme/app_system_ui.dart';
import 'core/theme/app_theme.dart';
import 'core/theme/theme_cubit.dart';
import 'core/update/app_update.dart';
import 'core/update/update_required_screen.dart';
import 'core/widgets/bb_alert_dialog.dart';
import 'features/auth/presentation/login_screen.dart';
import 'features/company_profile/presentation/company_profile_screen.dart';
import 'features/shell/presentation/app_shell.dart';

/// The payer-app root. A single [AppSessionCubit] (provided here) drives the
/// top-level switch: `null` session → Login; a signed-in session → the
/// role-aware [AppShell]. The role is fixed for the session — there is no
/// in-app switch, so re-mounting the shell on sign-in carries the locked role.
class PayerApp extends StatefulWidget {
  const PayerApp({super.key});

  @override
  State<PayerApp> createState() => _PayerAppState();
}

class _PayerAppState extends State<PayerApp> with WidgetsBindingObserver {
  /// Drives `MaterialApp.themeMode`. Null in the legacy widget-test graph that
  /// never wires DI, so those tests keep the light theme exactly.
  ThemeCubit? _themeCubit;

  @override
  void initState() {
    super.initState();
    // #2830 — read the server theme preference on start and flush an offline
    // choice on resume. Guarded for the DI-free legacy tests.
    if (locator.isRegistered<ThemeCubit>()) {
      _themeCubit = locator<ThemeCubit>();
      WidgetsBinding.instance.addObserver(this);
      unawaited(_themeCubit!.load());
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      final ThemeCubit? theme = _themeCubit;
      if (theme != null) unawaited(theme.flushPending());
      // #3049 — read the release policy again on return to the foreground.
      unawaited(AppUpdateController.instance.refresh());
    }
  }

  @override
  void dispose() {
    if (_themeCubit != null) WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ThemeCubit? theme = _themeCubit;
    final Widget app;
    if (theme == null) {
      app = _buildApp(ThemeState.closed);
    } else {
      app = BlocBuilder<ThemeCubit, ThemeState>(
        bloc: theme,
        builder: (BuildContext context, ThemeState state) => _buildApp(state),
      );
    }
    return BlocProvider<AppSessionCubit>.value(
      value: locator<AppSessionCubit>(),
      child: app,
    );
  }

  /// #3049 — the update gate sits OUTSIDE the session shell, so a build below
  /// the minimum sees only the update page. A failed config read leaves it false.
  Widget _buildApp(ThemeState themeState) {
    return ListenableBuilder(
      listenable: AppUpdateController.instance,
      builder: (BuildContext context, Widget? _) {
        final AppUpdateController update = AppUpdateController.instance;
        if (update.blocking) {
          return MaterialApp(
            title: 'BadaBhai · Payer',
            debugShowCheckedModeBanner: false,
            theme: AppTheme.light(),
            darkTheme: AppTheme.dark(),
            themeMode: themeState.themeMode,
            home: UpdateRequiredScreen(
              language: appUpdateLanguage(),
              storeUrl: update.storeUrl,
              onRetry: update.refresh,
            ),
          );
        }
        return _sessionApp(themeState);
      },
    );
  }

  Widget _sessionApp(ThemeState themeState) {
    return MaterialApp(
      title: 'BadaBhai · Payer',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(),
      darkTheme: AppTheme.dark(),
      themeMode: themeState.themeMode,
      // Tag every crash report with the pushed route name. No-op when
      // Crashlytics isn't ready (tests / non-GMS devices).
      navigatorObservers: <NavigatorObserver>[CrashNavigatorObserver()],
      home: const _Root(),
      builder: (BuildContext context, Widget? child) {
        Widget content = child ?? const SizedBox.shrink();
        // #3049 — a build below `latest_build` sees a dismissible notice once a
        // day, above every route and below the mock ribbon.
        if (AppUpdateController.instance.notice) {
          content = Column(
            children: <Widget>[
              UpdateNoticeBanner(
                language: appUpdateLanguage(),
                storeUrl: AppUpdateController.instance.storeUrl,
                onDismiss: AppUpdateController.instance.dismissNotice,
              ),
              Expanded(child: content),
            ],
          );
        }
        if (kUseMocks) {
          content = Banner(
            message: 'MOCK',
            location: BannerLocation.topEnd,
            color: Colors.deepOrange,
            child: content,
          );
        }
        // #2590 — app-wide status-bar fallback: a route with no region of its
        // own (every pushed page sits on the page canvas) gets the matching
        // icon brightness instead of keeping the previous surface's style. The
        // inner header regions (Home, Login, Sign-up) still win.
        final bool dark = Theme.of(context).brightness == Brightness.dark;
        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: dark ? AppSystemUi.onDark : AppSystemUi.onLight,
          // Hard-lock text scale to 1.0x, ignoring the OS accessibility
          // font-size setting entirely — every size on screen is controlled
          // only from code (explicit product decision, superseding the earlier
          // 1.3x clamp that mirrored the worker app, #1072/#1088).
          child: MediaQuery(
            data: MediaQuery.of(context)
                .copyWith(textScaler: TextScaler.noScaling),
            // Zero-duration routes when the OS disables animations (#2591).
            child: BbRouteMotionScope(child: content),
          ),
        );
      },
    );
  }
}

class _Root extends StatefulWidget {
  const _Root();

  @override
  State<_Root> createState() => _RootState();
}

class _RootState extends State<_Root> {
  /// Runs ONCE: cold-start rehydrate. Until it resolves the root shows a splash
  /// (never a Login flash) — then null→Login / session→AppShell. Mirrors the
  /// worker app's `bootstrap()` + `isReady` gate.
  Future<void>? _boot;

  /// Listens for the backend's "this payer's account is gone" signal (410
  /// PAYER_ACCOUNT_DELETED). One app-scoped subscription for the whole app life.
  StreamSubscription<void>? _accountDeletedSub;

  /// #3105 — listens for the compulsory company-registration gate (a 403 with
  /// `code: COMPANY_PROFILE_INCOMPLETE` from ANY route) and re-resolves
  /// `/payer/me`, whose `registration_complete` the root already renders from.
  StreamSubscription<void>? _companyProfileSub;

  /// Guards against parallel 410s (several in-flight calls fail at once) showing
  /// more than ONE dialog. Released after the dialog is dismissed + sign-out.
  bool _accountDeletedDialogShown = false;

  @override
  void initState() {
    super.initState();
    _boot = context.read<AppSessionCubit>().bootstrap();
    // Subscribe to the app-scoped signal fired by PayerHttp on a 410
    // { code: PAYER_ACCOUNT_DELETED }. Guarded by `isRegistered` so widget tests
    // that pump the app without wiring DI are unaffected.
    if (locator.isRegistered<AccountDeletedSignal>()) {
      _accountDeletedSub = locator<AccountDeletedSignal>()
          .stream
          .listen((_) => _onAccountDeleted());
    }
    // #3105 — a 403 `company_profile_incomplete` anywhere is a REDIRECT signal,
    // never a toast: re-read `/payer/me`; the root swaps to onboarding if the
    // company is still incomplete.
    if (locator.isRegistered<CompanyProfileGateSignal>()) {
      _companyProfileSub =
          locator<CompanyProfileGateSignal>().stream.listen((_) {
        if (!mounted) return;
        unawaited(
          context.read<AppSessionCubit>().refreshCompanyRegistration(),
        );
      });
    }
  }

  @override
  void dispose() {
    unawaited(_accountDeletedSub?.cancel());
    unawaited(_companyProfileSub?.cancel());
    super.dispose();
  }

  /// The backend has deleted this payer's account server-side. Show ONE
  /// non-dismissible dialog over whatever screen is showing, then hard-logout on
  /// OK — [AppSessionCubit.signOut] wipes the bearer and emits `null`, so the
  /// top-level BlocBuilder swaps to Login. Parallel 410s collapse to a single
  /// dialog via [_accountDeletedDialogShown].
  Future<void> _onAccountDeleted() async {
    if (_accountDeletedDialogShown) return;
    // `_Root` is mounted as `home:` for the whole app life, so its own context
    // carries the Overlay / Directionality / Localizations the dialog needs.
    // Defensive: if it is ever gone, the next authed call re-fires the signal.
    if (!mounted) return;
    _accountDeletedDialogShown = true;
    // A single OK button; copy stays honest + simple.
    await showBbAlert(
      context,
      title: 'Account nahi mila',
      message:
          'Hamein aapka account nahi mil raha hai. Kripya dobara login karein.',
    );
    // Hard logout: revoke the server session (best-effort), wipe the bearer, emit
    // null (→ Login), reset the shared CreditsCubit. Do this BEFORE releasing the
    // guard: a second in-flight 410 must not re-open the dialog in the window
    // between the OK tap and the wipe. Once signed out no further call can 410, so
    // it is then safe to release the guard.
    if (locator.isRegistered<AppSessionCubit>()) {
      await locator<AppSessionCubit>().signOut();
    }
    _accountDeletedDialogShown = false;
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<void>(
      future: _boot,
      builder: (BuildContext context, AsyncSnapshot<void> snap) {
        final bool booted = snap.connectionState == ConnectionState.done;
        return BlocBuilder<AppSessionCubit, AppSession?>(
          builder: (BuildContext context, AppSession? session) {
            // #2591 — ONE switcher for splash → login → app (and sign-out back
            // to login), so every hop fades + slides instead of hard-cutting.
            // Each state carries its own key so the switcher sees a new screen.
            final Widget screen;
            if (!booted) {
              screen =
                  const _SplashScreen(key: ValueKey<String>('root:splash'));
            } else if (session == null) {
              screen = const KeyedSubtree(
                key: ValueKey<String>('root:login'),
                child: LoginScreen(),
              );
            } else if (!session.registrationComplete) {
              // #3105 — compulsory company registration. Rendered as the ROOT,
              // not a pushed route: there is no tab bar and nothing to back out
              // to. Completing the form refreshes `/payer/me`; the root then
              // swaps to the shell.
              screen = KeyedSubtree(
                key: const ValueKey<String>('root:company-profile'),
                child: CompanyProfileScreen(
                  role: session.role,
                  onboarding: true,
                ),
              );
            } else {
              // Keyed by role so a fresh sign-in rebuilds the shell with the
              // right nav.
              screen = AppShell(
                  key: ValueKey<PayerRole>(session.role), session: session);
            }
            return BbFadeSlideSwitcher(child: screen);
          },
        );
      },
    );
  }
}

/// Neutral boot splash shown while [AppSessionCubit.bootstrap] resolves the
/// persisted session on cold start.
class _SplashScreen extends StatelessWidget {
  const _SplashScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      body: Center(child: CircularProgressIndicator()),
    );
  }
}
