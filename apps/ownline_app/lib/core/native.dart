import 'package:flutter/services.dart';

/// The Android side of the app (MainActivity.kt / Waiting.kt): the background wait for a code, the code notification,
/// and the system share sheet. Every call is best-effort — a refusal never breaks the screen that asked.
class Native {
  static const _ch = MethodChannel('ownline/native');

  /// Android 13+: ask once for permission to show notifications (the system remembers a refusal).
  static Future<void> askNotify() => _call('askNotify');

  /// Keep the app alive in the background while it waits for a code to [number]; shows a quiet ongoing notification.
  static Future<void> waitStart(String number) => _call('waitStart', {'number': number});
  static Future<void> waitStop() => _call('waitStop');

  /// A heads-up notification for a code that arrived while the app was in the background, with a 复制 action.
  static Future<void> code({required String title, required String body, String? code}) => _call('code', {'title': title, 'body': body, 'code': code});

  /// The phone's own "share to…" sheet.
  static Future<void> share(String text) => _call('share', {'text': text});

  static Future<void> _call(String method, [Map<String, Object?>? args]) async {
    try {
      await _ch.invokeMethod<Object?>(method, args);
    } catch (_) {}
  }
}
