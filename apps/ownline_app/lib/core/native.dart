import 'dart:convert';

import 'package:flutter/services.dart';

/// The Android side of the app (MainActivity.kt / Waiting.kt): the background wait for a code, the code notification,
/// and the system share sheet. Every call is best-effort — a refusal never breaks the screen that asked.
class Native {
  static const _ch = MethodChannel('ownline/native');

  /// Android 13+: ask once for permission to show notifications (returns true if the system dialog was requested).
  static Future<bool> askNotify() async {
    try {
      return (await _ch.invokeMethod<bool>('askNotify')) == true;
    } catch (_) {
      return false;
    }
  }

  /// Opens this app's Android system notification settings (used when runtime permission was previously denied or disabled).
  static Future<bool> openNotifySettings() async {
    try {
      return (await _ch.invokeMethod<bool>('openNotifySettings')) == true;
    } catch (_) {
      return false;
    }
  }

  /// Once per install: ask to be exempt from battery optimisation. Without it ColorOS freezes the app about 5 s after it
  /// leaves the screen, foreground service or not, and a code waits until the app is opened again (2026-11-26).
  static Future<bool> askBackground() async {
    try {
      return (await _ch.invokeMethod<bool>('askBackground')) == true;
    } catch (_) {
      return false;
    }
  }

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
  /// Returns what Android actually did: [posted] is true only when the notification was accepted, and [outcome]
  /// is `posted`, `permission_denied`, `app_disabled`, `channel_disabled`, `post_failed` or `unavailable`.
  /// [account] is the account the notification belongs to, so a native copy can be recorded against it.
  static Future<({bool posted, String outcome})> code({
    required String title,
    required String body,
    required String copyLabel,
    String? sub,
    String? code,
    bool demo = false,
    String? account,
  }) async {
    try {
      final m = await _ch.invokeMethod<Map<Object?, Object?>>('code', {
        'title': title,
        'body': body,
        'sub': sub,
        'copyLabel': copyLabel,
        'code': code,
        'demo': demo,
        'account': account,
      });
      return (posted: m?['posted'] == true, outcome: (m?['outcome'] as String?) ?? 'unavailable');
    } catch (_) {
      return (posted: false, outcome: 'unavailable');
    }
  }

  /// Copies of codes made from the code notification, where no Flutter engine was alive: `[{id, name, at, account,
  /// props}]`, oldest first. Rows stay on the phone until [ackEvents] after they reach the analytics queue. Only the
  /// action and time are stored, never the code or the message. Never throws.
  static Future<List<Map<String, Object?>>> nativeEvents() async {
    try {
      final raw = await _ch.invokeMethod<String>('drainNativeEvents');
      if (raw == null || raw.isEmpty) return const [];
      final rows = jsonDecode(raw);
      return rows is List ? [for (final r in rows) if (r is Map) r.cast<String, Object?>()] : const [];
    } catch (_) {
      return const [];
    }
  }

  /// Drops native rows whose event is now in the analytics queue.
  static Future<void> ackEvents(List<String> ids) => _call('ackNativeEvents', {'ids': ids});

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

  /// For analytics: {notify: bool, battery: bool, maker: String} — notifications allowed, battery exemption granted,
  /// phone maker. Null when the Android side is unavailable.
  static Future<Map<String, Object?>?> health() async {
    try {
      return (await _ch.invokeMethod<Map<Object?, Object?>>('health'))?.cast<String, Object?>();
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
