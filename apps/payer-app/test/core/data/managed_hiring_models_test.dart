import 'package:flutter_test/flutter_test.dart';
import 'package:payer_app/core/data/managed_hiring_models.dart';

/// #3226 — a Managed Hiring quote charged at 0% (BadaBhai not GST-registered) is the total with
/// no GST words; the registered rate keeps `noGst` false.
void main() {
  test('gst_rate_bps 0 means the price is the total (no GST)', () {
    final price = ManagedHiringPrice.fromJson(const {
      'price_inr': 4000,
      'taxable_paise': 400000,
      'gst_paise': 0,
      'total_paise': 400000,
      'gst_rate_bps': 0,
    });
    expect(price.gstRateBps, 0);
    expect(price.noGst, isTrue);
  });

  test('the registered rate (1800) keeps the GST wording', () {
    final price = ManagedHiringPrice.fromJson(const {
      'price_inr': 4000,
      'taxable_paise': 400000,
      'gst_paise': 72000,
      'total_paise': 472000,
      'gst_rate_bps': 1800,
    });
    expect(price.noGst, isFalse);
  });

  test('an older API with no gst_rate_bps keeps the GST wording', () {
    final price = ManagedHiringPrice.fromJson(const {
      'price_inr': 4000,
      'taxable_paise': 400000,
      'gst_paise': 72000,
      'total_paise': 472000,
    });
    expect(price.gstRateBps, isNull);
    expect(price.noGst, isFalse);
  });
}
