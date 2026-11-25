import 'package:flutter/services.dart';

/// The Android side of the app (MainActivity.kt / Waiting.kt): the background wait for a code, the code notification,
/// and the system share sheet. Every call is best-effort — a refusal never breaks the screen that asked.
class Native {
  static const _ch = MethodChannel('ownline/native');

  /// Android 13+: ask once for permission to show notifications (the system remembers a refusal).
  static Future<void> askNotify() => _call('askNotify');

  /// Keep the app alive in the background while it waits for a code to [number]; shows a quiet ongoing notification.
  static Future<void> waitStart(
    String number, {
    required String title,
    required String channelName,
  }) => _call('waitStart', {
    'number': number,
    'title': title,
    'channelName': channelName,
  });
  static Future<void> waitStop() => _call('waitStop');

  /// A heads-up notification for a code that arrived while the app was in the background, with a copy action.
  static Future<void> code({
    required String title,
    required String body,
    required String copyLabel,
    String? code,
  }) => _call('code', {
    'title': title,
    'body': body,
    'copyLabel': copyLabel,
    'code': code,
  });

  /// The phone's own "share to…" sheet.
  static Future<void> share(String text) => _call('share', {'text': text});

  /// The invite code written into this app's own install package (APK signing block) by the /d/CODE download link,
  /// or null for a plain install. Never throws.
  static Future<String?> installInvite() async {
    try {
      final v = await _ch.invokeMethod<String>('installInvite');
      return (v == null || v.isEmpty) ? null : v;
    } catch (_) {
      return null;
    }
  }

  /// The phone's maker, model and Android version, e.g. "realme RMX3709 · Android 15" (sent with feedback).
  static Future<String?> device() async {
    try {
      return await _ch.invokeMethod<String>('device');
    } catch (_) {
      return null;
    }
  }

  static Future<void> _call(String method, [Map<String, Object?>? args]) async {
    try {
      await _ch.invokeMethod<Object?>(method, args);
    } catch (_) {}
  }
}
