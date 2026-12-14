# BBF-SEC-007 release shrinking/obfuscation (R8).
#
# Flutter's Gradle plugin and each plugin AAR contribute their own consumer
# rules; these are the engine keeps the Flutter template ships to be safe.
-keep class io.flutter.** { *; }
-keep class io.flutter.plugins.** { *; }
