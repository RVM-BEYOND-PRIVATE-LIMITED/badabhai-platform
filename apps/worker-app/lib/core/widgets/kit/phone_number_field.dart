import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../auth/phone_format.dart';
import '../../theme/bb_palette.dart';
import '../../theme/onboarding_theme.dart';

/// The phone input (spec §3.2): a 54dp white box with a fixed `+91`, a hairline
/// divider, then the digits in tabular mono.
///
/// The dial code is drawn BESIDE the field, never inside its controller, so it
/// cannot be selected, backspaced away, or sent twice. The field itself holds
/// digits only, capped at [kNationalNumberDigits] — so there is nothing to
/// strip and nothing malformed can reach the E.164 boundary.
///
/// A FOCUSED field rings navy at 1.8 (spec §3.3's one focus rule), not yellow:
/// yellow means SELECTED in v3, and an input is never "selected".
class PhoneNumberField extends StatelessWidget {
  const PhoneNumberField({
    super.key,
    required this.controller,
    required this.focusNode,
    this.autofocus = false,
    this.fieldKey,
    this.semanticLabel,
  });

  final TextEditingController controller;
  final FocusNode focusNode;
  final bool autofocus;
  final Key? fieldKey;

  /// The persistent accessible name — TalkBack has nothing else to call this
  /// box once the hint is hidden behind typed digits.
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    // The border colour depends on focus, so the box has to REBUILD when focus
    // changes — reading `focusNode.hasFocus` in build alone would leave the
    // ring stale until something else happened to rebuild the screen.
    return ListenableBuilder(
      listenable: focusNode,
      builder: (BuildContext context, _) {
        final BbPalette p = context.bb;
        final bool focused = focusNode.hasFocus;
        return GestureDetector(
          // The whole box is the target, not only the text run inside it.
          onTap: focusNode.requestFocus,
          child: Container(
            height: 54,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            decoration: BoxDecoration(
              color: p.card,
              borderRadius: BorderRadius.circular(OnboardingRadii.phoneField),
              border: Border.all(
                color: focused ? p.focusRing : p.borderDefault,
                width: focused ? 1.8 : 1.2,
              ),
            ),
            child: MediaQuery.withClampedTextScaling(
              maxScaleFactor: OnboardingLayout.chromeMaxTextScale,
              child: Row(
                children: <Widget>[
                  Text(
                    kIndiaDialCode,
                    style: OnboardingTypography.subheadBold(
                      color: p.textBrand,
                    ),
                  ),
                  Container(
                    width: 1,
                    height: 24,
                    margin: const EdgeInsets.symmetric(horizontal: 14),
                    color: p.borderDefault,
                  ),
                  Expanded(
                    child: Semantics(
                      label: semanticLabel,
                      textField: true,
                      child: TextField(
                        key: fieldKey,
                        controller: controller,
                        focusNode: focusNode,
                        autofocus: autofocus,
                        keyboardType: TextInputType.phone,
                        autofillHints: const <String>[
                          AutofillHints.telephoneNumberNational,
                        ],
                        style: OnboardingTypography.mono(
                          size: 16,
                          weight: FontWeight.w600,
                          color: p.textPrimary,
                        ),
                        inputFormatters: <TextInputFormatter>[
                          // W-10: shed a pasted `91`/`0` prefix BEFORE the
                          // 10-digit cap, so `+91 98765 43210` lands on
                          // `9876543210`, not `9198765432`.
                          const _NationalPhoneDigitsFormatter(),
                        ],
                        decoration: InputDecoration(
                          // A real 10-digit example, not a wall of X's — it reads
                          // as "type your number like this" and matches exactly
                          // what the field holds (digits only, no grouping).
                          hintText: '9876543210',
                          hintStyle: OnboardingTypography.mono(
                            size: 16,
                            weight: FontWeight.w600,
                            color: p.textMuted,
                          ),
                          counterText: '',
                          filled: false,
                          isCollapsed: true,
                          border: InputBorder.none,
                          enabledBorder: InputBorder.none,
                          focusedBorder: InputBorder.none,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Keeps the field to at most [kNationalNumberDigits] national digits, and
/// normalises pasted chrome first (W-10). Digits-only + prefix stripping + cap
/// in one pass so a paste cannot lose its leading digits to a naive truncation.
class _NationalPhoneDigitsFormatter extends TextInputFormatter {
  const _NationalPhoneDigitsFormatter();

  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    final String digits = toNationalDigits(newValue.text);
    if (digits == newValue.text) return newValue;
    return TextEditingValue(
      text: digits,
      selection: TextSelection.collapsed(offset: digits.length),
    );
  }
}
