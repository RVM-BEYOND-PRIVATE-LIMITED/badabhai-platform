/// India dial code. The app is India-only (Fast2SMS + DLT templates), so this is
/// fixed chrome on the phone fields rather than a country picker.
const String kIndiaDialCode = '+91';

/// Digits in an Indian national mobile number, i.e. what the worker types.
const int kNationalNumberDigits = 10;

/// Composes the E.164 number the auth contract expects from the [national]
/// digits the field holds.
///
/// The phone fields used to seed '+91' INTO the controller, so a worker could
/// backspace it away — and the raw text went to requestOtp() verbatim, which
/// sent a malformed number and quietly cost them an OTP. `+91` is now fixed
/// chrome the field renders, the controller holds only the 10 national digits,
/// and E.164 is composed here at submit.
///
/// Defensive strip: the field's formatters already permit digits only, but a
/// caller that ever passes formatted text must not produce '+91 98765 43210'.
/// A pasted `91` country prefix or `0` trunk prefix is shed here too, so
/// `+91 98765 43210` and `098765 43210` both compose the SAME number (W-10).
String toE164(String national) {
  var digits = national.replaceAll(RegExp(r'\D'), '');
  if (digits.length == kNationalNumberDigits + 2 && digits.startsWith('91')) {
    digits = digits.substring(2);
  } else if (digits.length == kNationalNumberDigits + 1 &&
      digits.startsWith('0')) {
    digits = digits.substring(1);
  }
  return '$kIndiaDialCode$digits';
}

/// True when [national] is a complete, reachable Indian mobile — ten digits
/// starting 6–9 — the CTA gate.
///
/// W-10: a number must start with 6, 7, 8 or 9 (the only series Indian mobile
/// operators allocate). Checking it here stops a pasted landline or a truncated
/// `9198765432` from being sent an OTP that can never arrive.
bool isCompleteNationalNumber(String national) =>
    RegExp(r'^[6-9]\d{9}$').hasMatch(national.replaceAll(RegExp(r'\D'), ''));

/// Reduce loosely-typed / pasted input to the 10 NATIONAL digits for the phone
/// FIELD: strip non-digits, drop a pasted `91` country prefix (12 digits) or a
/// leading trunk `0` (11 digits) FIRST, then cap at 10.
///
/// W-10: the field must not blindly cap at 10 raw digits. Pasting
/// `+91 98765 43210` digit-strips to `919876543210` (12); a naive 10-cap keeps
/// the FIRST ten (`9198765432`) — a wrong number that goes to a stranger. Shed
/// the prefix before the cap so the same paste lands on `9876543210`.
///
/// This CAPS for live display; [isCompleteNationalNumber] stays the gate.
String toNationalDigits(String raw) {
  var digits = raw.replaceAll(RegExp(r'\D'), '');
  if (digits.length == kNationalNumberDigits + 2 && digits.startsWith('91')) {
    digits = digits.substring(2);
  } else if (digits.length == kNationalNumberDigits + 1 &&
      digits.startsWith('0')) {
    digits = digits.substring(1);
  }
  return digits.length > kNationalNumberDigits
      ? digits.substring(0, kNationalNumberDigits)
      : digits;
}

/// DISPLAY ONLY: renders an Indian mobile the way the onboarding kit writes it,
/// `+91 98765 43210`. Accepts E.164 (`+919876543210`) or the bare 10 digits.
///
/// Anything that is not a recognisable Indian mobile comes back UNCHANGED —
/// an unfamiliar number shown as-is beats one silently reshaped into a
/// different number.
///
/// NEVER send the result anywhere. The wire format is [toE164]; this string has
/// spaces in it precisely because it is for human eyes.
String formatIndianPhoneForDisplay(String phone) {
  final String digits = phone.replaceAll(RegExp(r'\D'), '');
  final String national;
  if (digits.length == kNationalNumberDigits) {
    national = digits;
  } else if (digits.length == kNationalNumberDigits + 2 &&
      digits.startsWith('91')) {
    national = digits.substring(2);
  } else {
    return phone;
  }
  return '$kIndiaDialCode ${national.substring(0, 5)} ${national.substring(5)}';
}
