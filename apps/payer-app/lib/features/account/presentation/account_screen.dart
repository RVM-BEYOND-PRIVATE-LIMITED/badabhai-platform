import 'package:flutter/foundation.dart' show kReleaseMode;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../../core/config/app_config.dart';
import '../../../core/data/payer_account_api.dart';
import '../../../core/util/phone_format.dart';
import '../../../core/di/locator.dart';
import '../../../core/session/app_session.dart';
import '../../../core/theme/app_motion.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/bb_palette.dart';
import '../../../core/theme/theme_cubit.dart';
import '../../../core/widgets/bb_alert_dialog.dart';
import '../../../core/widgets/bb_avatar.dart';
import '../../../core/widgets/bb_button.dart';
import '../../../core/widgets/bb_card.dart';
import '../../../core/widgets/bb_chip.dart';
import '../../../core/widgets/bb_field.dart';
import '../../../core/widgets/bb_skeleton.dart';
import '../../../core/widgets/bb_tab_scope.dart';
import '../../../core/widgets/bb_toast.dart';
import '../../../core/widgets/payer_role_badge.dart';
import '../../capacity/presentation/capacity_screen.dart';
import '../../company_profile/presentation/company_profile_screen.dart';
import '../../org/presentation/team_screen.dart';
import '../../referral/presentation/referral_screen.dart';
import '../domain/display_prefs.dart';
import 'cubit/account_cubit.dart';

/// Account — the real `GET /payer/me` identity (org · email · role · status ·
/// masked phone), an edit affordance (`PATCH /payer/me`, changed fields only),
/// and a danger-red Sign out that runs the C1 revoke-and-wipe path.
///
/// PII discipline: only `phoneLast4` is ever rendered or held — a full phone is
/// accepted transiently in the edit sheet and handed straight to the PATCH.
/// The sign-out confirm's body (M9, #2597). Public so a test can pin it.
const String kSignOutConfirmMessage =
    "You'll need your password, or a sign-in code sent to your work email or "
    'phone, to sign back in.';

class AccountScreen extends StatelessWidget {
  const AccountScreen({
    super.key,
    required this.session,
    required this.onSignOut,
    this.testDeleteOverride,
  });

  final AppSession session;
  final VoidCallback onSignOut;

  /// Test-only escape hatch: forces the QA delete affordance on in a debug
  /// test binary without changing the compile-time [kEnablePayerTestDelete].
  /// Release builds IGNORE it, so the button stays tree-shaken from a stock
  /// store build precisely as the flag intends.
  @visibleForTesting
  final bool? testDeleteOverride;

  bool get _showTestDelete =>
      kEnablePayerTestDelete || (!kReleaseMode && testDeleteOverride == true);

  @override
  Widget build(BuildContext context) {
    return BlocProvider<AccountCubit>(
      create: (_) => locator<AccountCubit>()..load(),
      // #2592 — a return to the tab re-reads the account; the cards on screen
      // stay put while it does (the view only waits when it has nothing).
      child: BbTabRefreshListener(
        onRefresh: (BuildContext context) =>
            context.read<AccountCubit>().load(),
        child: _AccountView(
          session: session,
          onSignOut: onSignOut,
          showTestDelete: _showTestDelete,
        ),
      ),
    );
  }
}

class _AccountView extends StatelessWidget {
  const _AccountView({
    required this.session,
    required this.onSignOut,
    required this.showTestDelete,
  });

  final AppSession session;
  final VoidCallback onSignOut;
  final bool showTestDelete;

  @override
  Widget build(BuildContext context) {
    return BlocBuilder<AccountCubit, AccountState>(
      builder: (BuildContext context, AccountState state) {
        return ListView(
          padding: const EdgeInsets.fromLTRB(
            AppSpacing.gutter,
            AppSpacing.s3,
            AppSpacing.gutter,
            AppSpacing.s6,
          ),
          children: <Widget>[
            Row(
              children: <Widget>[
                Text(
                  'Account',
                  style: AppTypography.header(
                    size: AppTypography.sizeXl,
                    weight: FontWeight.w800,
                  ),
                ),
                const Spacer(),
                // Which portal you're signed into — COMPANY or AGENCY.
                PayerRoleBadge(role: session.role),
              ],
            ),
            const SizedBox(height: AppSpacing.s4),
            if (state.status == AccountStatus.loading && state.me == null)
              _LoadingCard()
            else if (state.status == AccountStatus.error && state.me == null)
              _ErrorCard(
                message: state.error ??
                    'Could not load your account. Retry in a moment.',
                onRetry: () => context.read<AccountCubit>().load(),
              )
            else ...<Widget>[
              _IdentityCard(me: state.me, fallback: session.account),
              const SizedBox(height: AppSpacing.s3),
              _DetailsCard(me: state.me),
              if (state.status == AccountStatus.error && state.error != null)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.s2),
                  child: Text(
                    state.error!,
                    style: AppTypography.body(
                      size: AppTypography.sizeSm,
                      color: context.bb.danger,
                    ),
                  ),
                ),
            ],
            const SizedBox(height: AppSpacing.s3),
            BbCard(
              padding: const EdgeInsets.symmetric(horizontal: AppSpacing.s4),
              child: Column(
                children: <Widget>[
                  _SettingsRow(
                    icon: Icons.edit_rounded,
                    label: 'Edit account',
                    onTap: state.me == null
                        ? null
                        : () => _openEdit(context, state.me!),
                  ),
                  // #3105 — the company-registration form's later EDIT path.
                  // The same screen as the compulsory onboarding step.
                  _SettingsRow(
                    icon: Icons.business_rounded,
                    label:
                        session.isAgency ? 'Agency profile' : 'Company profile',
                    onTap: () => _openCompanyProfile(context),
                  ),
                  // BBF-AUTHZ-011: Team management is Owner-only on the server
                  // (a recruiter gets a neutral 404). Only offer the door when
                  // /payer/me explicitly says owner; null/unknown is least privilege.
                  if (state.me?.isOwner ?? false)
                    _SettingsRow(
                      icon: Icons.groups_rounded,
                      label: 'Team',
                      onTap: () => _openTeam(context),
                    ),
                  _SettingsRow(
                    icon: Icons.tune_rounded,
                    label: 'Hiring capacity',
                    onTap: () => _openCapacity(context),
                  ),
                  const _AppearanceRow(),
                  // Agency-only supply surface — the referral link + funnel are
                  // agent-gated routes (they 403 for a company session).
                  if (session.isAgency)
                    _SettingsRow(
                      icon: Icons.campaign_rounded,
                      label: 'Refer & earn',
                      onTap: () => _openReferral(context),
                    ),
                  // No screen behind this yet (production DPDP legal copy is
                  // deferred, CLAUDE.md §8) — so it does NOT render a chevron and
                  // is not tappable, rather than looking like a dead affordance.
                  const _SettingsRow(
                    icon: Icons.verified_user_rounded,
                    label: 'Privacy & DPDP consent',
                    showChevron: false,
                  ),
                  const _DebugInkPreviewRow(),
                  _SettingsRow(
                    icon: Icons.logout_rounded,
                    label: 'Sign out',
                    danger: true,
                    showBorder: false,
                    showChevron: false,
                    onTap: () => _confirmSignOut(context),
                  ),
                ],
              ),
            ),
            // TEST-ONLY (kEnablePayerTestDelete): compiled out of a normal
            // build. Sits directly below the Sign out row for QA, for BOTH a
            // company and an agency session.
            if (showTestDelete) ...<Widget>[
              const SizedBox(height: AppSpacing.s3),
              BbButton(
                label: 'Delete account (test)',
                block: true,
                size: BbButtonSize.md,
                variant: BbButtonVariant.danger,
                iconLeft: Icons.delete_forever_rounded,
                onPressed: () => _confirmDeleteAccount(context),
              ),
            ],
          ],
        );
      },
    );
  }

  /// Company/agency registration (#3105) — the same form as the compulsory
  /// onboarding step, opened as a normal pushed page with its own back.
  void _openCompanyProfile(BuildContext context) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        settings: const RouteSettings(name: 'payer/company-profile'),
        builder: (_) => CompanyProfileScreen(role: session.role),
      ),
    );
  }

  /// Team / org members (ADR-0027) — pushed as a full page with its own back.
  void _openTeam(BuildContext context) {
    Navigator.of(context).push(
      // Named so the crash reporter's NavigatorObserver tags the screen (else a
      // crash here is mis-attributed to the underlying tab, e.g. payer/account).
      MaterialPageRoute<void>(
        settings: const RouteSettings(name: 'payer/team'),
        builder: (_) => const TeamScreen(),
      ),
    );
  }

  /// Hiring capacity (ADR-0016) — pushed as a full page with its own back.
  void _openCapacity(BuildContext context) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        settings: const RouteSettings(name: 'payer/capacity'),
        builder: (_) => const CapacityScreen(),
      ),
    );
  }

  /// Agency Refer-&-earn (ADR-0022 supply) — pushed as a full page with its own
  /// back. Only reachable for an agency session (the row is agency-gated).
  void _openReferral(BuildContext context) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        settings: const RouteSettings(name: 'payer/referral'),
        builder: (_) => const ReferralScreen(),
      ),
    );
  }

  /// Confirm before the C1 revoke-and-wipe sign-out — a themed two-button modal
  /// (tap-outside reads as cancel) so a mis-tap on the danger row never ends the
  /// session. Only a confirm runs [onSignOut].
  Future<void> _confirmSignOut(BuildContext context) async {
    final bool confirmed = await showBbConfirm(
      context,
      title: 'Sign out?',
      // M9 (#2597): the app signs in with a password or a one-time code sent
      // to the work email or phone.
      message: kSignOutConfirmMessage,
      confirmLabel: 'Sign out',
      destructive: true,
    );
    if (confirmed) onSignOut();
  }

  /// TEST-ONLY: confirm, then immediately delete this payer's own account. On
  /// success the account is gone, so the session is torn down through the same
  /// [onSignOut] path as Sign out (best-effort revoke + wipe the bearer) and the
  /// app lands on Login. Any failure — including the neutral 404 returned while
  /// the server's seam is disabled — keeps the session and shows the honest,
  /// general line (the client cannot distinguish the causes).
  Future<void> _confirmDeleteAccount(BuildContext context) async {
    final AccountCubit cubit = context.read<AccountCubit>();
    final bool confirmed = await showBbConfirm(
      context,
      title: 'Account delete karein?',
      message: 'Yeh aapka account turant delete kar dega.',
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      destructive: true,
    );
    if (!confirmed) return;

    final bool deleted = await cubit.deleteAccountForTest();
    if (!context.mounted) return;
    if (deleted) {
      onSignOut();
      return;
    }
    showBbToast(
      context,
      title: "Couldn't delete account",
      message: 'Test delete is not enabled on this server.',
      icon: Icons.info_rounded,
      tone: BbToastTone.error,
    );
  }

  Future<void> _openEdit(BuildContext context, PayerMe me) async {
    final AccountCubit cubit = context.read<AccountCubit>();
    await showModalBottomSheet<void>(
      context: context,
      sheetAnimationStyle: AppMotion.sheetStyle(context),
      isScrollControlled: true,
      backgroundColor: context.bb.card,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xxl)),
      ),
      builder: (BuildContext sheetContext) =>
          _EditSheet(me: me, cubit: cubit),
    );
  }
}

/// The edit sheet — `PATCH /payer/me` with ONLY changed fields. Org name is
/// prefilled; phone is a fresh E164 entry (never prefilled, never stored — only
/// the masked last-4 is ever shown, so we cannot reconstruct the current phone).
class _EditSheet extends StatefulWidget {
  const _EditSheet({required this.me, required this.cubit});

  final PayerMe me;
  final AccountCubit cubit;

  @override
  State<_EditSheet> createState() => _EditSheetState();
}

class _EditSheetState extends State<_EditSheet> {
  late final TextEditingController _org =
      TextEditingController(text: widget.me.orgName);
  final TextEditingController _phone = TextEditingController();
  bool _saving = false;
  String? _phoneError;

  @override
  void dispose() {
    _org.dispose();
    _phone.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final String org = _org.text.trim();
    final String phoneInput = _phone.text.trim();
    // Send ONLY what actually changed — an empty/no-op PATCH is a 400.
    final String? orgChanged =
        (org.isNotEmpty && org != widget.me.orgName) ? org : null;

    // Compose E.164 from the national digits: the backend `e164PhoneSchema`
    // rejects a bare `8946991002` with a 400, and the payer never types `+91`.
    // An unparseable non-empty entry is caught HERE as an inline error rather
    // than sent for the server to reject with a generic message.
    String? phoneChanged;
    if (phoneInput.isNotEmpty) {
      phoneChanged = normalizeIndianMobileToE164(phoneInput);
      if (phoneChanged == null) {
        setState(() => _phoneError = 'Enter a valid 10-digit mobile number.');
        return;
      }
    }

    if (orgChanged == null && phoneChanged == null) {
      Navigator.of(context).pop();
      return;
    }
    setState(() {
      _saving = true;
      _phoneError = null;
    });
    await widget.cubit.updateMe(orgName: orgChanged, phone: phoneChanged);
    if (!mounted) return;
    // Only close on success — a failed save keeps the sheet (and the typed
    // values) so the payer sees the cubit's error and can retry.
    if (widget.cubit.state.status == AccountStatus.error) {
      setState(() => _saving = false);
      showBbToast(
        context,
        title: "Couldn't save",
        message: widget.cubit.state.error ??
            'Could not save your changes. Check the details and retry.',
        icon: Icons.info_rounded,
        tone: BbToastTone.error,
      );
      return;
    }
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final double bottomInset = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(
        AppSpacing.gutter,
        AppSpacing.s5,
        AppSpacing.gutter,
        AppSpacing.s5 + bottomInset,
      ),
      // Scrollable so the keyboard (or a large accessibility text scale) on a
      // small/cheap screen can't push the Save button off-screen into a RenderFlex
      // overflow — the sheet content simply scrolls instead.
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(
            'Edit account',
            style: AppTypography.header(
              size: AppTypography.sizeLg,
              weight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: AppSpacing.s4),
          BbField(
            label: 'Company / org name',
            controller: _org,
            hint: 'Your organisation',
            // Same as signup: don't let the keyboard resurface an org name typed
            // in a different app over the real account value.
            suppressSuggestions: true,
          ),
          const SizedBox(height: AppSpacing.s4),
          BbField(
            label: 'New phone (optional)',
            controller: _phone,
            hint: '10-digit mobile number',
            mono: true,
            keyboardType: TextInputType.phone,
            prefixText: '$kIndiaDialCode ',
            inputFormatters: <TextInputFormatter>[
              // Reduce to the 10 NATIONAL digits — strips a pasted 91/+91/0 prefix
              // BEFORE capping, so pasting a full '+91 8946991002' lands on the
              // correct '8946991002' instead of a truncated, valid-looking WRONG
              // number. Plain digits-only + a 10-cap would corrupt that paste.
              TextInputFormatter.withFunction(
                (TextEditingValue _, TextEditingValue next) {
                  final String digits = toNationalDigits(next.text);
                  return TextEditingValue(
                    text: digits,
                    selection:
                        TextSelection.collapsed(offset: digits.length),
                  );
                },
              ),
            ],
          ),
          if (_phoneError != null) ...<Widget>[
            const SizedBox(height: AppSpacing.s2),
            Text(
              _phoneError!,
              style: AppTypography.body(
                size: AppTypography.sizeXs,
                color: context.bb.danger,
              ),
            ),
          ],
          const SizedBox(height: AppSpacing.s2),
          Text(
            'Enter 10 digits — +91 is added automatically. We only ever show '
            'the last 4 digits.',
            style: AppTypography.body(
              size: AppTypography.sizeXs,
              color: context.bb.textMuted,
            ),
          ),
          const SizedBox(height: AppSpacing.s5),
          BbButton(
            label: 'Save changes',
            block: true,
            loading: _saving,
            onPressed: _saving ? null : _save,
          ),
        ],
        ),
      ),
    );
  }
}

class _IdentityCard extends StatelessWidget {
  const _IdentityCard({required this.me, required this.fallback});

  final PayerMe? me;
  final PayerAccount fallback;

  @override
  Widget build(BuildContext context) {
    final String orgName = me?.orgName.isNotEmpty == true
        ? me!.orgName
        : fallback.name;
    final String subline = me == null
        ? fallback.plan
        : '${_roleLabel(me!.role)} · ${_statusLabel(me!.status)}';
    return BbCard(
      child: Row(
        children: <Widget>[
          BbAvatar(initials: _initials(orgName), size: 54),
          const SizedBox(width: AppSpacing.s3),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(
                  orgName,
                  style: AppTypography.heading(
                    size: AppTypography.sizeMd,
                    weight: FontWeight.w700,
                  ),
                ),
                Text(
                  subline,
                  style: AppTypography.body(
                    size: AppTypography.sizeSm,
                    color: context.bb.textMuted,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _DetailsCard extends StatelessWidget {
  const _DetailsCard({required this.me});

  final PayerMe? me;

  @override
  Widget build(BuildContext context) {
    final PayerMe? m = me;
    return BbCard(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.s4),
      child: Column(
        children: <Widget>[
          _InfoRow(
            icon: Icons.mail_rounded,
            label: 'Email',
            value: m?.email.isNotEmpty == true ? m!.email : '—',
          ),
          _InfoRow(
            icon: Icons.phone_rounded,
            label: 'Phone',
            value: _maskedPhone(m?.phoneLast4),
            mono: true,
          ),
          _InfoRow(
            icon: Icons.badge_rounded,
            label: 'Status',
            value: m == null ? '—' : _statusLabel(m.status),
            showBorder: false,
          ),
        ],
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({
    required this.icon,
    required this.label,
    required this.value,
    this.mono = false,
    this.showBorder = true,
  });

  final IconData icon;
  final String label;
  final String value;
  final bool mono;
  final bool showBorder;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        border: showBorder
            ? Border(bottom: BorderSide(color: context.bb.borderSubtle))
            : null,
      ),
      constraints: const BoxConstraints(minHeight: AppSpacing.tap),
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.s3),
      child: Row(
        children: <Widget>[
          Icon(icon, size: 22, color: context.bb.textMuted),
          const SizedBox(width: AppSpacing.s3),
          Text(
            label,
            style: AppTypography.body(
              size: AppTypography.sizeBase,
              color: context.bb.textSecondary,
            ),
          ),
          const Spacer(),
          Flexible(
            child: Text(
              value,
              textAlign: TextAlign.right,
              overflow: TextOverflow.ellipsis,
              style: mono
                  ? AppTypography.mono(size: AppTypography.sizeSm)
                  : AppTypography.body(
                      size: AppTypography.sizeSm,
                      weight: FontWeight.w600,
                    ),
            ),
          ),
        ],
      ),
    );
  }
}

/// #2592 — the account cards' skeleton (it used to be a spinner in a card).
class _LoadingCard extends StatelessWidget {
  const _LoadingCard();

  @override
  Widget build(BuildContext context) => Semantics(
        label: 'Loading your account',
        container: true,
        child: const ExcludeSemantics(
          child: BbShimmer(child: BbSkeletonPanel()),
        ),
      );
}

class _ErrorCard extends StatelessWidget {
  const _ErrorCard({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => BbCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(
              message,
              style: AppTypography.body(
                size: AppTypography.sizeBase,
                color: context.bb.textPrimary,
              ),
            ),
            const SizedBox(height: AppSpacing.s3),
            BbButton(
              label: 'Retry',
              variant: BbButtonVariant.secondary,
              size: BbButtonSize.md,
              onPressed: onRetry,
            ),
          ],
        ),
      );
}

/// The payer's Light / Dark / System choice (#2832).
///
/// Renders only while the rollout switch is open for this person
/// ([ThemeState.canChoose]); a closed switch shows no row and the app stays on
/// Light. A tap applies at once through [ThemeCubit.choose], which saves it.
class _AppearanceRow extends StatelessWidget {
  const _AppearanceRow();

  @override
  Widget build(BuildContext context) {
    if (!locator.isRegistered<ThemeCubit>()) return const SizedBox.shrink();
    final ThemeCubit cubit = locator<ThemeCubit>();
    return BlocBuilder<ThemeCubit, ThemeState>(
      bloc: cubit,
      builder: (BuildContext context, ThemeState state) {
        if (!state.canChoose) return const SizedBox.shrink();
        final BbPalette p = context.bb;
        return Container(
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: p.borderSubtle)),
          ),
          constraints: const BoxConstraints(minHeight: AppSpacing.tap),
          padding: const EdgeInsets.symmetric(vertical: AppSpacing.s3),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Row(
                children: <Widget>[
                  Icon(Icons.brightness_6_rounded,
                      size: 22, color: p.textMuted),
                  const SizedBox(width: AppSpacing.s3),
                  Expanded(
                    child: Text(
                      'Appearance',
                      style: AppTypography.body(
                        size: AppTypography.sizeBase,
                        color: p.textPrimary,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: AppSpacing.s2),
              Wrap(
                spacing: AppSpacing.s2,
                runSpacing: AppSpacing.s2,
                children: <Widget>[
                  BbChip(
                    label: 'Light',
                    selected: state.choice == DisplayTheme.light,
                    onTap: () => cubit.choose(DisplayTheme.light),
                  ),
                  BbChip(
                    label: 'Dark',
                    selected: state.choice == DisplayTheme.dark,
                    onTap: () => cubit.choose(DisplayTheme.dark),
                  ),
                  BbChip(
                    label: 'System',
                    selected: state.choice == DisplayTheme.system,
                    onTap: () => cubit.choose(DisplayTheme.system),
                  ),
                ],
              ),
              if (state.choice == DisplayTheme.system)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.s1),
                  child: Text(
                    "Follows your phone's setting",
                    style: AppTypography.body(
                      size: AppTypography.sizeXs,
                      color: p.textMuted,
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

/// Debug-only preview of the ink theme (#2830 item 6).
///
/// Compiled in only as a guard: a release build renders nothing and
/// [ThemeCubit.debugSetDark] refuses to change state, so no payer ever sees it.
class _DebugInkPreviewRow extends StatelessWidget {
  const _DebugInkPreviewRow();

  @override
  Widget build(BuildContext context) {
    if (kReleaseMode) return const SizedBox.shrink();
    if (!locator.isRegistered<ThemeCubit>()) return const SizedBox.shrink();
    final ThemeCubit cubit = locator<ThemeCubit>();
    return BlocBuilder<ThemeCubit, ThemeState>(
      bloc: cubit,
      builder: (BuildContext context, ThemeState state) {
        final BbPalette bb = context.bb;
        return Container(
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: bb.borderSubtle)),
          ),
          constraints: const BoxConstraints(minHeight: AppSpacing.tap),
          padding: const EdgeInsets.symmetric(vertical: AppSpacing.s3),
          child: Row(
            children: <Widget>[
              Icon(Icons.brightness_6_rounded, size: 22, color: bb.textMuted),
              const SizedBox(width: AppSpacing.s3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Text(
                      'DEVELOPER · ink preview',
                      style: AppTypography.body(
                        size: AppTypography.sizeBase,
                        color: bb.textPrimary,
                      ),
                    ),
                    Text(
                      'Debug builds only',
                      style: AppTypography.body(
                        size: AppTypography.sizeSm,
                        color: bb.textMuted,
                      ),
                    ),
                  ],
                ),
              ),
              Switch.adaptive(
                value: state.debugDark,
                onChanged: cubit.debugSetDark,
              ),
            ],
          ),
        );
      },
    );
  }
}

class _SettingsRow extends StatelessWidget {
  const _SettingsRow({
    required this.icon,
    required this.label,
    this.danger = false,
    this.showBorder = true,
    this.showChevron = true,
    this.onTap,
  });

  final IconData icon;
  final String label;
  final bool danger;
  final bool showBorder;
  final bool showChevron;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final Color color = danger ? context.bb.danger : context.bb.textPrimary;
    final Color iconColor = danger ? context.bb.danger : context.bb.textMuted;

    final Widget row = Container(
      decoration: BoxDecoration(
        border: showBorder
            ? Border(bottom: BorderSide(color: context.bb.borderSubtle))
            : null,
      ),
      constraints: const BoxConstraints(minHeight: AppSpacing.tap),
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.s3),
      child: Row(
        children: <Widget>[
          Icon(icon, size: 22, color: iconColor),
          const SizedBox(width: AppSpacing.s3),
          Expanded(
            child: Text(
              label,
              style: AppTypography.body(
                size: AppTypography.sizeBase,
                color: color,
              ),
            ),
          ),
          if (showChevron)
            Icon(Icons.chevron_right_rounded,
                size: 20, color: context.bb.textMuted),
        ],
      ),
    );

    if (onTap == null) return row;
    return Material(
      type: MaterialType.transparency,
      child: InkWell(onTap: onTap, child: row),
    );
  }
}

/// Initials for the avatar — first letter of the first two words of the org.
String _initials(String orgName) {
  final List<String> parts =
      orgName.trim().split(RegExp(r'\s+')).where((String p) => p.isNotEmpty).toList();
  if (parts.isEmpty) return '?';
  // First GRAPHEME (not UTF-16 code unit) of each word — an org whose name starts
  // with an emoji / non-BMP glyph must not render a broken half-surrogate.
  if (parts.length == 1) {
    return parts.first.characters.first.toUpperCase();
  }
  return (parts[0].characters.first + parts[1].characters.first).toUpperCase();
}

/// `employer` → Company, `agent` → Agency (matches the wire role).
String _roleLabel(String role) => role == 'agent' ? 'Agency' : 'Company';

String _statusLabel(String status) => status.isEmpty
    ? '—'
    : status[0].toUpperCase() + status.substring(1);

/// Renders ONLY the masked last-4 — never a full phone.
String _maskedPhone(String? last4) =>
    (last4 != null && last4.isNotEmpty) ? '•••• $last4' : '—';
