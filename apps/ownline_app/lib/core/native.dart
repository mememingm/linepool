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

  /// Opens the Android system photo picker without storage permission and returns `{fileName, contentType, base64, bytes}`.
  static Future<Map<String, dynamic>?> pickImage() async {
    try {
      final res = await _ch.invokeMethod<Map<Object?, Object?>>('pickImage');
      if (res == null) return null;
      return res.map((k, v) => MapEntry(k.toString(), v));
    } catch (_) {
      return null;
    }
  }

  /// Opens the Android system audio picker without storage permission and returns
  /// `{fileName, contentType, base64, bytes, durationSec}` or `{error: 'TOO_LARGE' | 'UNSUPPORTED_TYPE'}`.
  static Future<Map<String, dynamic>?> pickAudio() async {
    try {
      final res = await _ch.invokeMethod<Map<Object?, Object?>>('pickAudio');
      if (res == null) return null;
      return res.map((k, v) => MapEntry(k.toString(), v));
    } catch (_) {
      return null;
    }
  }

  /// Opens the Android system MP4 video picker (<= 5MB) and returns
  /// `{fileName, contentType, base64, bytes, durationSec}` or `{error: 'TOO_LARGE' | 'UNSUPPORTED_TYPE'}`.
  static Future<Map<String, dynamic>?> pickVideo() async {
    try {
      final res = await _ch.invokeMethod<Map<Object?, Object?>>('pickVideo');
      if (res == null) return null;
      return res.map((k, v) => MapEntry(k.toString(), v));
    } catch (_) {
      return null;
    }
  }

  /// Launches Android system speech-to-text recognition; returns text, `'__NO_RECOGNIZER__'`, or null on cancel.
  static Future<String?> speechInput({String? prompt, String? locale}) async {
    try {
      return await _ch.invokeMethod<String>('speechInput', {'prompt': prompt, 'locale': locale});
    } catch (_) {
      return '__NO_RECOGNIZER__';
    }
  }

  /// Requests Android runtime `RECORD_AUDIO` permission for built-in VoIP calling.
  static Future<bool> askMic() async {
    try {
      return (await _ch.invokeMethod<bool>('askMic')) ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Launches the native Camera2 + ZXing QR scanner (NoonPing only); returns decoded text or null on cancel.
  static Future<String?> scanQr({bool zh = true}) async {
    try {
      final res = await _ch.invokeMethod<String>('scanQr', {'zh': zh});
      return (res == null || res.trim().isEmpty) ? null : res.trim();
    } catch (_) {
      return null;
    }
  }

  static void Function(String id)? _onVoicePlayDone;
  static final Set<void Function(String id)> _voicePlayDoneListeners = {};
  static bool _handlerBound = false;

  static void _ensureVoiceHandlerBound() {
    if (_handlerBound) return;
    _handlerBound = true;
    _ch.setMethodCallHandler((call) async {
      if (call.method == 'voicePlayDone') {
        final args = call.arguments;
        final id = args is Map ? (args['id']?.toString() ?? '') : '';
        if (id.isNotEmpty) {
          _onVoicePlayDone?.call(id);
          for (final listener in List<void Function(String)>.of(_voicePlayDoneListeners)) {
            listener(id);
          }
        }
      }
    });
  }

  static void setVoicePlayDoneListener(void Function(String id)? cb) {
    _onVoicePlayDone = cb;
    _ensureVoiceHandlerBound();
  }

  static void addVoicePlayDoneListener(void Function(String id) cb) {
    _voicePlayDoneListeners.add(cb);
    _ensureVoiceHandlerBound();
  }

  static void removeVoicePlayDoneListener(void Function(String id) cb) {
    _voicePlayDoneListeners.remove(cb);
  }

  /// Starts native AAC MPEG-4 voice recording (NoonPing MMS_VOICE, max 60s). Requires `RECORD_AUDIO`.
  static Future<bool> startVoiceRecord() async {
    try {
      return (await _ch.invokeMethod<bool>('voiceRecStart')) ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Stops voice recording and returns `{fileName, contentType, base64, bytes, durationSec}` or null.
  static Future<Map<String, dynamic>?> stopVoiceRecord() async {
    try {
      final res = await _ch.invokeMethod<Map<Object?, Object?>>('voiceRecStop');
      if (res == null) return null;
      return res.map((k, v) => MapEntry(k.toString(), v));
    } catch (_) {
      return null;
    }
  }

  static Future<void> cancelVoiceRecord() => _call('voiceRecCancel');

  /// Polls live normalized microphone amplitude (`0.0..1.0`) while recording.
  static Future<double> voiceRecordAmplitude() async {
    try {
      return ((await _ch.invokeMethod<num>('voiceRecAmp')) ?? 0).toDouble().clamp(0.0, 1.0);
    } catch (_) {
      return 0.0;
    }
  }

  /// Plays base64-encoded audio bytes natively via Android MediaPlayer.
  static Future<bool> playVoiceBase64({required String id, required String base64, String ext = 'm4a'}) async {
    try {
      return (await _ch.invokeMethod<bool>('voicePlay', {'id': id, 'base64': base64, 'ext': ext})) ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<void> stopVoicePlay() => _call('voiceStop');

  /// Starts/stops the system ringtone for incoming in-app SIP calls.
  static Future<void> ringStart() => _call('ringStart');
  static Future<void> ringStop() => _call('ringStop');

  /// Plays a crisp native DTMF tone for dialpad presses (`0`-`9`, `*`, `#`).
  static Future<void> dtmfTone(String digit) => _call('dtmfTone', {'digit': digit});
  static Future<void> _call(String method, [Map<String, Object?>? args]) async {
    try {
      await _ch.invokeMethod<Object?>(method, args);
    } catch (_) {}
  }
}
