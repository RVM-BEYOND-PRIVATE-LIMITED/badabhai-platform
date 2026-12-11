import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// #3127 — the Campus nudge's link (`badabhai://student-move/?for=…`) and the
/// referral link only reach the app while each platform declares them. Deleting
/// a declaration would leave every Dart test green, so they are pinned here.
void main() {
  test('Android hands badabhai:// links for both hosts to the Flutter router', () {
    final String manifest =
        File('android/app/src/main/AndroidManifest.xml').readAsStringSync();

    expect(
      RegExp(
        r'android:name="flutter_deeplinking_enabled"\s+android:value="true"',
      ).hasMatch(manifest),
      isTrue,
    );
    for (final String host in <String>['i', 'student-move', 'j']) {
      expect(
        RegExp(
          '<data\\s+android:scheme="badabhai"\\s+android:host="$host"\\s*/>',
        ).hasMatch(manifest),
        isTrue,
        reason: 'badabhai://$host must stay declared',
      );
    }
  });

  test('Android claims the /j/ job link on payer.badabhai.ai (#3196)', () {
    final String manifest =
        File('android/app/src/main/AndroidManifest.xml').readAsStringSync();

    expect(
      RegExp(
        r'<data\s+android:scheme="https"\s+'
        r'android:host="payer\.badabhai\.ai"\s+'
        r'android:pathPrefix="/j/"\s*/>',
      ).hasMatch(manifest),
      isTrue,
      reason: 'the Campus /j/<id> App Link must stay declared',
    );
  });

  test('iOS registers the badabhai scheme and routes it through Flutter', () {
    final String plist = File('ios/Runner/Info.plist').readAsStringSync();

    expect(
      RegExp(r'<key>FlutterDeepLinkingEnabled</key>\s*<true/>').hasMatch(plist),
      isTrue,
    );
    expect(
      RegExp(
        r'<key>CFBundleURLSchemes</key>\s*<array>\s*<string>badabhai</string>',
      ).hasMatch(plist),
      isTrue,
    );
  });
}
