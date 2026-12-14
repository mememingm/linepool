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
