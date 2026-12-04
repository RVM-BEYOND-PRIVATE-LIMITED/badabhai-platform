import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:image_picker/image_picker.dart';

import '../../../core/data/company_profile_api.dart';
import '../../../core/data/indian_locations.dart';
import '../../../core/di/locator.dart';
import '../../../core/session/app_session.dart';
import '../../../core/session/app_session_cubit.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/bb_palette.dart';
import '../../../core/util/phone_format.dart';
import '../../../core/widgets/bb_action_bar.dart';
import '../../../core/widgets/bb_button.dart';
import '../../../core/widgets/bb_card.dart';
import '../../../core/widgets/bb_chip_select.dart';
import '../../../core/widgets/bb_field.dart';
import '../../../core/widgets/bb_field_error.dart';
import '../../../core/widgets/bb_icon_button.dart';
import '../../../core/widgets/bb_status_view.dart';
import '../../../core/widgets/bb_toast.dart';
import 'cubit/company_profile_cubit.dart';

/// The company-registration screen (#3105), reused for BOTH the compulsory
/// onboarding step and the later edit path (Account → Company profile).
///
/// The same form either way: only the header and where a successful save goes
/// differ. Onboarding is rendered as the app root (no tab bar, no back-out, no
/// skip); editing is a normal pushed page with a back arrow.
class CompanyProfileScreen extends StatelessWidget {
  const CompanyProfileScreen({
    super.key,
    required this.role,
    this.onboarding = false,
  });

  /// The locked session role — decides the employer vs agency-only fields.
  final PayerRole role;

  /// True for the compulsory post-login step; false for the Account edit path.
  final bool onboarding;

  @override
  Widget build(BuildContext context) {
    return BlocProvider<CompanyProfileCubit>(
      create: (_) => locator<CompanyProfileCubit>()..load(),
      child: _CompanyProfileView(role: role, onboarding: onboarding),
    );
  }
}

class _CompanyProfileView extends StatelessWidget {
  const _CompanyProfileView({required this.role, required this.onboarding});

  final PayerRole role;
  final bool onboarding;

  @override
  Widget build(BuildContext context) {
    return BlocBuilder<CompanyProfileCubit, CompanyProfileState>(
      builder: (BuildContext context, CompanyProfileState state) {
        final bool firstLoad = state.profile == null;
        if (firstLoad && state.status == CompanyProfileStatus.loading) {
          return _CompanyProfileScaffold(
            onboarding: onboarding,
            child:
                const BbStatusView.loading(caption: 'Loading company profile'),
          );
        }
        if (firstLoad && state.status == CompanyProfileStatus.error) {
          return _CompanyProfileScaffold(
            onboarding: onboarding,
            child: BbStatusView(
              icon: Icons.cloud_off_rounded,
              title: 'Could not load company profile',
              subtitle: state.error ?? kCompanyProfileLoadError,
              action: BbButton(
                label: 'Retry',
                onPressed: () => context.read<CompanyProfileCubit>().load(),
              ),
            ),
          );
        }
        final CompanyProfile profile = state.profile!;
        return _CompanyProfileForm(
          role: role,
          onboarding: onboarding,
          profile: profile,
          saving: state.status == CompanyProfileStatus.saving,
          serverErrors: state.fieldErrors,
          serverError: state.error,
        );
      },
    );
  }
}

/// Page chrome: header + form. Kept separate so the loading/error states can
/// reuse the same frame.
class _CompanyProfileScaffold extends StatelessWidget {
  const _CompanyProfileScaffold({
    required this.onboarding,
    required this.child,
    this.bottomNavigationBar,
  });

  final bool onboarding;
  final Widget child;
  final Widget? bottomNavigationBar;

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    return Scaffold(
      backgroundColor: p.page,
      bottomNavigationBar: bottomNavigationBar,
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpacing.gutter,
                AppSpacing.s2,
                AppSpacing.gutter,
                AppSpacing.s3,
              ),
              child: Row(
                children: <Widget>[
                  if (!onboarding) ...<Widget>[
                    BbIconButton(
                      icon: Icons.arrow_back_rounded,
                      semanticLabel: 'Back',
                      onPressed: () => Navigator.of(context).pop(),
                    ),
                    const SizedBox(width: AppSpacing.s3),
                  ],
                  Expanded(
                    child: Text(
                      onboarding ? 'Company registration' : 'Company profile',
                      style: AppTypography.header(
                        size: AppTypography.sizeLg,
                        weight: FontWeight.w800,
                      ),
                    ),
                  ),
                  if (onboarding)
                    TextButton(
                      onPressed: () =>
                          context.read<AppSessionCubit>().signOut(),
                      child: Text(
                        'Sign out',
                        style: AppTypography.body(
                          size: AppTypography.sizeSm,
                          weight: FontWeight.w700,
                          color: p.textMuted,
                        ),
                      ),
                    ),
                ],
              ),
            ),
            Expanded(child: child),
          ],
        ),
      ),
    );
  }
}

class _CompanyProfileForm extends StatefulWidget {
  const _CompanyProfileForm({
    required this.role,
    required this.onboarding,
    required this.profile,
    required this.saving,
    required this.serverErrors,
    required this.serverError,
  });

  final PayerRole role;
  final bool onboarding;
  final CompanyProfile profile;
  final bool saving;
  final Map<String, String> serverErrors;
  final String? serverError;

  @override
  State<_CompanyProfileForm> createState() => _CompanyProfileFormState();
}

class _CompanyProfileFormState extends State<_CompanyProfileForm> {
  // PII is WRITE-ONLY: the API never echoes these back, so they always start
  // blank and must be re-entered to save (mirrors payer-web's form).
  final TextEditingController _gst = TextEditingController();
  final TextEditingController _phone = TextEditingController();
  final TextEditingController _contact = TextEditingController();
  final TextEditingController _address = TextEditingController();
  final TextEditingController _email = TextEditingController();
  late final TextEditingController _website =
      TextEditingController(text: widget.profile.website ?? '');
  late final TextEditingController _industry =
      TextEditingController(text: widget.profile.industry ?? '');
  late final TextEditingController _operatingCities =
      TextEditingController(text: widget.profile.operatingCities.join(', '));
  late final TextEditingController _recruiterCount = TextEditingController(
    text: widget.profile.recruiterCount == null
        ? ''
        : '${widget.profile.recruiterCount}',
  );

  late String? _companySize = _known(
    widget.profile.companySize,
    kCompanySizeBands,
  );
  late String? _agencyType = _known(widget.profile.agencyType, kAgencyTypes);

  // Head office is picked from closed lists, never typed. The state keeps its
  // stored value even if it predates the current list; the city list follows
  // the chosen state (and keeps a stored city that is not a suggestion).
  late String? _hqState = _storedState(widget.profile.hqState);
  late String? _hqCity = _nonBlank(widget.profile.hqCity);
  bool _termsAccepted = false;
  Map<String, String> _clientErrors = const <String, String>{};

  // #3116 — the company logo. Loaded separately from the profile (it has its own read), and
  // uploaded through the signed-link handshake before it is registered.
  final ImagePicker _picker = ImagePicker();
  CompanyLogo? _logo;
  Uint8List? _pickedLogo;
  String? _pickedLogoType;
  bool _logoBusy = false;

  @override
  void initState() {
    super.initState();
    _loadLogo();
  }

  Future<void> _loadLogo() async {
    try {
      final CompanyLogo logo =
          await locator<PayerCompanyProfileApi>().fetchLogo();
      if (mounted) setState(() => _logo = logo);
    } catch (_) {
      // The logo is optional and its store may be dormant; the form still works.
    }
  }

  Future<void> _pickLogo() async {
    try {
      final XFile? picked = await _picker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 1024,
        maxHeight: 1024,
        imageQuality: 90,
      );
      if (picked == null) return;
      final Uint8List bytes = await picked.readAsBytes();
      if (bytes.length > kCompanyLogoMaxBytes) {
        if (mounted) {
          showBbToast(
            context,
            title: 'Image too large',
            message: 'Choose a PNG, JPEG or WebP image up to 1 MB.',
            tone: BbToastTone.error,
            icon: Icons.error_rounded,
          );
        }
        return;
      }
      final String? type = picked.mimeType ?? _logoTypeFromName(picked.name);
      if (type == null || !kCompanyLogoContentTypes.contains(type)) {
        if (mounted) {
          showBbToast(
            context,
            title: 'Unsupported image',
            message: 'Choose a PNG, JPEG or WebP image.',
            tone: BbToastTone.error,
            icon: Icons.error_rounded,
          );
        }
        return;
      }
      setState(() {
        _pickedLogo = bytes;
        _pickedLogoType = type;
      });
    } catch (_) {
      if (mounted) {
        showBbToast(
          context,
          title: 'Could not open the image',
          message: 'Try choosing another image.',
          tone: BbToastTone.error,
          icon: Icons.error_rounded,
        );
      }
    }
  }

  static String? _logoTypeFromName(String name) {
    final String lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';
    return null;
  }

  Future<void> _uploadLogo() async {
    final Uint8List? bytes = _pickedLogo;
    final String? type = _pickedLogoType;
    if (bytes == null || type == null || _logoBusy) return;
    setState(() => _logoBusy = true);
    try {
      final CompanyLogo logo = await locator<PayerCompanyProfileApi>()
          .uploadLogo(bytes: bytes, contentType: type);
      if (!mounted) return;
      setState(() {
        _logo = logo;
        _pickedLogo = null;
        _pickedLogoType = null;
      });
      showBbToast(
        context,
        title: 'Logo saved',
        message: 'Your logo is now live on your job posts.',
      );
    } catch (_) {
      if (mounted) {
        showBbToast(
          context,
          title: 'Logo not saved',
          message: 'Use a PNG, JPEG or WebP image up to 1 MB and try again.',
          tone: BbToastTone.error,
          icon: Icons.error_rounded,
        );
      }
    } finally {
      if (mounted) setState(() => _logoBusy = false);
    }
  }

  Future<void> _removeLogo() async {
    if (_logoBusy) return;
    setState(() => _logoBusy = true);
    try {
      await locator<PayerCompanyProfileApi>().deleteLogo();
      if (!mounted) return;
      setState(() {
        _logo = const CompanyLogo();
        _pickedLogo = null;
        _pickedLogoType = null;
      });
    } catch (_) {
      if (mounted) {
        showBbToast(
          context,
          title: 'Logo not removed',
          message: 'Try again shortly.',
          tone: BbToastTone.error,
          icon: Icons.error_rounded,
        );
      }
    } finally {
      if (mounted) setState(() => _logoBusy = false);
    }
  }

  Widget _logoSection(BbPalette p) {
    final ImageProvider? image = _pickedLogo != null
        ? MemoryImage(_pickedLogo!)
        : (_logo?.hasLogo == true ? NetworkImage(_logo!.logoUrl!) : null);
    return _Section(
      title: 'Company logo',
      children: <Widget>[
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            CircleAvatar(
              radius: 32,
              backgroundColor: p.actionTint,
              backgroundImage: image,
              child: image == null
                  ? Icon(Icons.business_rounded, color: p.action, size: 28)
                  : null,
            ),
            const SizedBox(width: AppSpacing.s3),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text(
                    'PNG, JPEG or WebP, up to 1 MB. A square image looks best.',
                    style: AppTypography.body(
                      size: AppTypography.sizeXs,
                      color: p.textMuted,
                    ),
                  ),
                  const SizedBox(height: AppSpacing.s2),
                  Wrap(
                    spacing: AppSpacing.s2,
                    runSpacing: AppSpacing.s2,
                    children: <Widget>[
                      BbButton(
                        label: _pickedLogo == null
                            ? (_logo?.hasLogo == true ? 'Replace' : 'Upload')
                            : 'Choose again',
                        size: BbButtonSize.sm,
                        variant: BbButtonVariant.secondary,
                        onPressed: _logoBusy ? null : _pickLogo,
                      ),
                      if (_pickedLogo != null)
                        BbButton(
                          label: 'Save logo',
                          size: BbButtonSize.sm,
                          loading: _logoBusy,
                          onPressed: _logoBusy ? null : _uploadLogo,
                        ),
                      if (_logo?.hasLogo == true && _pickedLogo == null)
                        BbButton(
                          label: 'Remove',
                          size: BbButtonSize.sm,
                          variant: BbButtonVariant.ghost,
                          onPressed: _logoBusy ? null : _removeLogo,
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ],
    );
  }

  bool get _employer => widget.role != PayerRole.agency;

  static String? _known(String? value, List<String> allowed) =>
      value != null && allowed.contains(value) ? value : null;

  static String? _nonBlank(String? value) {
    final String? trimmed = value?.trim();
    return trimmed == null || trimmed.isEmpty ? null : trimmed;
  }

  static String? _storedState(String? value) {
    final String? trimmed = _nonBlank(value);
    return trimmed == null ? null : (canonicalIndianState(trimmed) ?? trimmed);
  }

  List<String> get _stateOptions => <String>[
        ...kIndianStates,
        if (_hqState != null && !kIndianStates.contains(_hqState)) _hqState!,
      ];

  List<String> get _cityOptions {
    final List<String> suggestions =
        _hqState == null ? const <String>[] : citiesForIndianState(_hqState!);
    return <String>[
      ...suggestions,
      if (_hqCity != null && !suggestions.contains(_hqCity)) _hqCity!,
    ];
  }

  /// Hiring locations are no longer a field of their own. Preserve a stored
  /// multi-city list; when the old list simply mirrored the old HQ city, follow
  /// the newly picked HQ city. An empty list lets the API default it to HQ.
  List<String> get _hiringLocationsForSave {
    final List<String> existing = widget.profile.hiringLocations;
    if (existing.isEmpty) return const <String>[];
    final String? oldHq = _nonBlank(widget.profile.hqCity);
    if (existing.length == 1 && existing.first == oldHq && _hqCity != null) {
      return <String>[_hqCity!];
    }
    return existing;
  }

  @override
  void dispose() {
    _gst.dispose();
    _phone.dispose();
    _contact.dispose();
    _address.dispose();
    _email.dispose();
    _website.dispose();
    _industry.dispose();
    _operatingCities.dispose();
    _recruiterCount.dispose();
    super.dispose();
  }

  String? _error(String wire) =>
      _clientErrors[wire] ?? widget.serverErrors[wire];

  void _clear(String wire) {
    if (!_clientErrors.containsKey(wire)) return;
    setState(() {
      final Map<String, String> next = Map<String, String>.of(_clientErrors)
        ..remove(wire);
      _clientErrors = next;
    });
  }

  Future<void> _submit() async {
    final Map<String, String> errors = _validate();
    setState(() => _clientErrors = errors);
    if (errors.isNotEmpty) {
      showBbToast(
        context,
        title: 'Check the details',
        message: 'A few fields need your attention before we can save.',
        icon: Icons.info_rounded,
        tone: BbToastTone.error,
      );
      return;
    }

    final CompanyProfileInput input = CompanyProfileInput(
      employer: _employer,
      gstNumber: _gst.text,
      phone: normalizeIndianMobileToE164(_phone.text) ?? _phone.text,
      contactPerson: _contact.text,
      hqCity: _hqCity ?? '',
      hqState: _hqState ?? '',
      address: _address.text,
      website: _website.text,
      email: _email.text,
      industry: _employer ? _industry.text : null,
      companySize: _employer ? _companySize : null,
      hiringLocations: _employer ? _hiringLocationsForSave : const <String>[],
      agencyType: _employer ? null : _agencyType,
      operatingCities:
          _employer ? const <String>[] : _cities(_operatingCities.text),
      recruiterCount:
          _employer ? null : int.tryParse(_recruiterCount.text.trim()),
    );

    final CompanyProfileCubit cubit = context.read<CompanyProfileCubit>();
    final bool ok = await cubit.save(input);
    if (!mounted) return;
    if (!ok) {
      showBbToast(
        context,
        title: "Couldn't save",
        message: cubit.state.error ?? kCompanyProfileSaveError,
        icon: Icons.info_rounded,
        tone: BbToastTone.error,
      );
      return;
    }
    showBbToast(
      context,
      title: 'Company profile saved',
      message: 'Your company details are up to date.',
      icon: Icons.check_circle_rounded,
    );
    if (widget.onboarding) {
      // The root swaps to the shell as soon as `/payer/me` reports complete.
      await context.read<AppSessionCubit>().refreshCompanyRegistration();
    } else {
      Navigator.of(context).pop();
    }
  }

  Map<String, String> _validate() {
    final Map<String, String> errors = <String, String>{};
    final String gst = _gst.text.trim().toUpperCase();
    if (!kGstinPattern.hasMatch(gst)) {
      errors['gst_number'] = 'Enter a valid 15-character GSTIN.';
    }
    if (normalizeIndianMobileToE164(_phone.text) == null) {
      errors['phone'] = 'Enter a valid 10-digit company phone number.';
    }
    final String contact = _contact.text.trim();
    if (_count(contact) < 2 || contact.length > 100) {
      errors['contact_person'] = 'Enter the contact person’s name.';
    }
    final String city = _hqCity?.trim() ?? '';
    if (_count(city) < 2 || city.length > 100) {
      errors['hq_city'] = 'Choose the head-office city.';
    }
    final String state = _hqState?.trim() ?? '';
    if (_count(state) < 2 || state.length > 100) {
      errors['hq_state'] = 'Choose the head-office state.';
    }
    final String website = _website.text.trim();
    if (website.isNotEmpty && !_isHttpUrl(website)) {
      errors['website'] = 'Enter a valid website URL starting with http(s)://.';
    }
    final String email = _email.text.trim();
    if (email.isNotEmpty && !_isEmail(email)) {
      errors['email'] = 'Enter a valid email address.';
    }
    if (_employer) {
      final String industry = _industry.text.trim();
      if (_count(industry) < 2 || industry.length > 100) {
        errors['industry'] = 'Enter your industry.';
      }
      if (_companySize == null) {
        errors['company_size'] = 'Choose your company size.';
      }
    } else {
      if (_agencyType == null) {
        errors['agency_type'] = 'Choose your agency type.';
      }
      final String recruiters = _recruiterCount.text.trim();
      if (recruiters.isNotEmpty) {
        final int? n = int.tryParse(recruiters);
        if (n == null || n < 0 || n > 100000) {
          errors['recruiter_count'] =
              'Enter a whole number of recruiters (0–100,000).';
        }
      }
    }
    if (!_termsAccepted) {
      errors['terms_accepted'] =
          'Accept the terms of service and privacy policy to continue.';
    }
    return errors;
  }

  @override
  Widget build(BuildContext context) {
    final BbPalette p = context.bb;
    return _CompanyProfileScaffold(
      onboarding: widget.onboarding,
      bottomNavigationBar: BbActionBar(
        child: BbButton(
          label:
              widget.onboarding ? 'Save and continue' : 'Save company profile',
          block: true,
          loading: widget.saving,
          iconLeft: Icons.check_rounded,
          onPressed: widget.saving ? null : _submit,
        ),
      ),
      child: ListView(
        padding: const EdgeInsets.fromLTRB(
          AppSpacing.gutter,
          AppSpacing.s2,
          AppSpacing.gutter,
          AppSpacing.s6,
        ),
        children: <Widget>[
          if (widget.onboarding) ...<Widget>[
            Text(
              'Complete your company details to continue.',
              style: AppTypography.body(
                size: AppTypography.sizeSm,
                color: p.textMuted,
              ),
            ),
            const SizedBox(height: AppSpacing.s4),
          ],
          _logoSection(p),
          const SizedBox(height: AppSpacing.s4),
          _Section(
            title: 'Registration',
            children: <Widget>[
              BbField(
                label: 'GSTIN',
                controller: _gst,
                hint: '15 characters',
                mono: true,
                suppressSuggestions: true,
                errorText: _error('gst_number'),
                onChanged: (_) => _clear('gst_number'),
              ),
              BbField(
                label: 'Company phone',
                controller: _phone,
                hint: '10-digit mobile number',
                mono: true,
                keyboardType: TextInputType.phone,
                prefixText: '$kIndiaDialCode ',
                inputFormatters: <TextInputFormatter>[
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
                errorText: _error('phone'),
                onChanged: (_) => _clear('phone'),
              ),
              BbField(
                label: 'Contact person',
                controller: _contact,
                hint: 'The HR or company contact we can reach',
                suppressSuggestions: true,
                errorText: _error('contact_person'),
                onChanged: (_) => _clear('contact_person'),
              ),
              BbSelect<String>(
                key: ValueKey<String>('hq-state-${_hqState ?? ''}'),
                label: 'Head-office state',
                value: _hqState ?? '',
                items: <String>['', ..._stateOptions],
                labelOf: (String value) =>
                    value.isEmpty ? 'Select state' : value,
                errorText: _error('hq_state'),
                onChanged: (String? selected) {
                  final String? next =
                      selected == null || selected.isEmpty ? null : selected;
                  setState(() {
                    _hqState = next;
                    // A city from the previous state is no longer valid.
                    final List<String> cities = next == null
                        ? const <String>[]
                        : citiesForIndianState(next);
                    if (_hqCity != null && !cities.contains(_hqCity)) {
                      _hqCity = null;
                    }
                  });
                  _clear('hq_state');
                },
              ),
              BbSelect<String>(
                key: ValueKey<String>(
                  'hq-city-${_hqState ?? ''}-${_hqCity ?? ''}',
                ),
                label: 'Head-office city',
                value: _hqCity ?? '',
                items: <String>['', ..._cityOptions],
                labelOf: (String value) => value.isEmpty
                    ? (_hqState == null ? 'Select state first' : 'Select city')
                    : value,
                errorText: _error('hq_city'),
                onChanged: (String? selected) {
                  if (selected == null || selected.isEmpty) return;
                  setState(() => _hqCity = selected);
                  _clear('hq_city');
                },
              ),
            ],
          ),
          if (_employer)
            _Section(
              title: 'Company hiring',
              children: <Widget>[
                BbField(
                  label: 'Industry',
                  controller: _industry,
                  errorText: _error('industry'),
                  onChanged: (_) => _clear('industry'),
                ),
                BbChipSelect<String>(
                  label: 'Company size',
                  value: _companySize,
                  options: kCompanySizeBands,
                  labelOf: (String band) => '$band employees',
                  errorText: _error('company_size'),
                  onSelected: (String band) {
                    setState(() => _companySize = band);
                    _clear('company_size');
                  },
                ),
              ],
            )
          else
            _Section(
              title: 'Agency operations',
              children: <Widget>[
                BbChipSelect<String>(
                  label: 'Agency type',
                  value: _agencyType,
                  options: kAgencyTypes,
                  labelOf: (String type) =>
                      type.replaceAll('_', ' ').toUpperCase(),
                  errorText: _error('agency_type'),
                  onSelected: (String type) {
                    setState(() => _agencyType = type);
                    _clear('agency_type');
                  },
                ),
                BbField(
                  label: 'Operating cities (optional)',
                  controller: _operatingCities,
                  hint: 'Comma-separated cities',
                  errorText: _error('operating_cities'),
                  onChanged: (_) => _clear('operating_cities'),
                ),
                BbField(
                  label: 'Recruiters (optional)',
                  controller: _recruiterCount,
                  keyboardType: TextInputType.number,
                  inputFormatters: <TextInputFormatter>[
                    FilteringTextInputFormatter.digitsOnly,
                    LengthLimitingTextInputFormatter(6),
                  ],
                  errorText: _error('recruiter_count'),
                  onChanged: (_) => _clear('recruiter_count'),
                ),
              ],
            ),
          _Section(
            title: 'Optional details',
            children: <Widget>[
              BbField(
                label: 'Website (optional)',
                controller: _website,
                hint: 'https://',
                keyboardType: TextInputType.url,
                errorText: _error('website'),
                onChanged: (_) => _clear('website'),
              ),
              BbField(
                label: 'Company email (optional)',
                controller: _email,
                keyboardType: TextInputType.emailAddress,
                errorText: _error('email'),
                onChanged: (_) => _clear('email'),
              ),
              BbField(
                label: 'Address (optional)',
                controller: _address,
                minLines: 1,
                maxLines: 3,
                errorText: _error('address'),
                onChanged: (_) => _clear('address'),
              ),
            ],
          ),
          CheckboxListTile(
            value: _termsAccepted,
            onChanged: (bool? value) {
              setState(() => _termsAccepted = value ?? false);
              _clear('terms_accepted');
            },
            controlAffinity: ListTileControlAffinity.leading,
            contentPadding: EdgeInsets.zero,
            activeColor: p.action,
            title: Text(
              'I accept BadaBhai’s terms of service and privacy policy.',
              style: AppTypography.body(
                size: AppTypography.sizeSm,
                color: p.textPrimary,
              ),
            ),
          ),
          BbFieldError(text: _error('terms_accepted')),
          if (widget.serverError != null &&
              widget.serverErrors.isEmpty) ...<Widget>[
            const SizedBox(height: AppSpacing.s2),
            Text(
              widget.serverError!,
              style: AppTypography.body(
                size: AppTypography.sizeSm,
                color: p.danger,
              ),
            ),
          ],
        ],
      ),
    );
  }

  static int _count(String value) => value.runes.length;

  static bool _isHttpUrl(String value) {
    final Uri? uri = Uri.tryParse(value);
    return uri != null &&
        (uri.scheme == 'http' || uri.scheme == 'https') &&
        uri.host.isNotEmpty;
  }

  static bool _isEmail(String value) =>
      RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(value);

  static List<String> _cities(String value) => value
      .split(RegExp(r'[,\n]'))
      .map((String part) => part.trim())
      .where((String part) => part.isNotEmpty)
      .toList(growable: false);
}

/// One labelled block of fields with a heading and consistent spacing.
class _Section extends StatelessWidget {
  const _Section({required this.title, required this.children});

  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.s4),
      child: BbCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            Text(
              title,
              style: AppTypography.header(
                size: AppTypography.sizeMd,
                weight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: AppSpacing.s3),
            for (int i = 0; i < children.length; i++) ...<Widget>[
              if (i > 0) const SizedBox(height: AppSpacing.s4),
              children[i],
            ],
          ],
        ),
      ),
    );
  }
}
