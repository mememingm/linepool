import 'dart:async';

import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/native.dart';
import 'dx_api.dart';

/// Exact allowlist matching `ownlineAppEventNames` in `packages/contracts/src/ownline.ts`.
const Set<String> _kAllowedEvents = {
  'app_install', 'app_open', 'app_background', 'screen_view', 'app_error',
  'auth_submit', 'auth_fail',
  'pack_swipe', 'pack_open', 'pack_fail', 'pick_hold', 'pick_area_filter', 'topup_prompt',
  'topup_method_select', 'topup_min_blocked', 'topup_submit', 'topup_external_open', 'topup_resume_check', 'topup_fail', 'topup_cancel',
  'renew_submit', 'renew_fail', 'quota_refresh',
  'wait_start', 'code_arrive', 'code_copy', 'number_copy', 'number_detail_open',
  'notify_shown', 'notify_missed', 'permission_prompt',
  'face_set', 'theme_set', 'lang_set',
  'invite_share', 'feedback_send', 'update_prompt', 'update_start', 'update_fail',
};

/// Privacy hard-blocklist: never allow PII-bearing prop keys into analytics payloads.
const Set<String> _kBlockedPropKeys = {
  'phone', 'number', 'mobile', 'tel', 'msisdn', 'sms', 'body', 'text', 'content',
  'message', 'msg', 'code', 'otp', 'otp_code', 'email', 'mail', 'password', 'pass',
  'pwd', 'token', 'secret', 'address', 'cookie',
};

final _rePropKey = RegExp(r'^[a-z][a-z0-9_]{0,23}$');
final _rePropStr = RegExp(r'^[A-Za-z0-9_.:+\-]{0,40}$');
final _rePhoneLike = RegExp(r'^\+?1?\d{10,}$');
final _reAppVersion = RegExp(r'^\d{1,3}\.\d{1,3}\.\d{1,3}(\+\d{1,6})?$');
final _reDeviceMaker = RegExp(r'^[a-z0-9_-]{1,20}$');
final _reUuid = RegExp(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');
final _reReasonUnsafe = RegExp(r'[^A-Za-z0-9_.:+\-]');

class _DxQueuedEvent {
  _DxQueuedEvent({required this.event, required this.sessionId, required this.atMs, required this.props});
  final String event, sessionId;
  final int atMs;
  final Map<String, Object?> props;
}

/// Converts an error into a safe, schema-compliant reason code (never leaks raw messages/PII).
String dxTrackReason(Object? e) {
  final raw = e is DxApiError ? e.code : (e is DxSessionChanged ? 'SESSION_CHANGED' : 'UNKNOWN');
  final clean = raw.replaceAll(_reReasonUnsafe, '_');
  if (clean.isEmpty) return 'UNKNOWN';
  return clean.length > 40 ? clean.substring(0, 40) : clean;
}

/// Lightweight, non-blocking, privacy-safe app analytics queue (`POST /api/ownline/events/app`).
///
/// Matches `ownlineAppAnalyticsBatchSchema` in `packages/contracts/src/ownline.ts`.
/// Swallows all network/HTTP errors silently — never retries in a loop, never shows toasts, never blocks UI.
class DxTrack {
  DxTrack._();
  static final DxTrack instance = DxTrack._();

  static const _kInstallTrackedPref = 'duplex_install_tracked';
  static const _kBatchTrigger = 8;
  static const _kMaxBatch = 50;
  static const _kMaxQueue = 100;
  static const _kMaxAgoMs = 3 * 86400000;
  static const _kFlushDelay = Duration(seconds: 3);
  static const _kSessionIdleReset = Duration(minutes: 30);

  DxApi? _api;
  String Function() _langProvider = () => 'zh';
  String? _installId, _deviceMaker;
  String _appVersion = '0.7.14';
  String _sessionId = dxUuid4();
  DateTime _sessionStartAt = DateTime.now();
  DateTime? _backgroundAt;
  bool _initialized = false, _flushing = false;

  final List<_DxQueuedEvent> _queue = [];
  Timer? _flushTimer;

  String? get installId => _installId;
  String get appVersion => _appVersion;

  Future<void> init({required DxApi api, required String Function() langProvider}) async {
    _api = api;
    _langProvider = langProvider;
    if (_initialized) {
      syncHeaders();
      return;
    }
    _initialized = true;
    try {
      final results = await Future.wait<dynamic>([
        SharedPreferences.getInstance().then<SharedPreferences?>((p) => p, onError: (_) => null),
        PackageInfo.fromPlatform().then<PackageInfo?>((p) => p, onError: (_) => null),
        Native.device().then<String?>((d) => d, onError: (_) => null),
      ]);
      final prefs = results[0] as SharedPreferences?;
      final pkg = results[1] as PackageInfo?;
      final rawDevice = results[2] as String?;

      var id = api.installId ?? prefs?.getString(DxApi.kInstallIdPref);
      if (id == null || !_reUuid.hasMatch(id)) {
        id = dxUuid4();
        try { await prefs?.setString(DxApi.kInstallIdPref, id); } catch (_) {}
      }
      _installId = id;

      if (pkg != null) {
        final v = pkg.version.trim();
        final b = pkg.buildNumber.trim();
        final candidate = b.isNotEmpty && RegExp(r'^\d{1,6}$').hasMatch(b) ? '$v+$b' : v;
        if (_reAppVersion.hasMatch(candidate)) {
          _appVersion = candidate;
        } else if (_reAppVersion.hasMatch(v)) {
          _appVersion = v;
        }
      }

      _deviceMaker = _parseDeviceMaker(rawDevice);
      syncHeaders();

      if (prefs != null && prefs.getBool(_kInstallTrackedPref) != true) {
        try { await prefs.setBool(_kInstallTrackedPref, true); } catch (_) {}
        log('app_install', const {'upgrade': false});
      }
      if (_queue.isNotEmpty) _scheduleFlush();
    } catch (_) {
      // Never propagate analytics init failures.
    }
  }

  void syncHeaders() {
    final api = _api;
    if (api == null) return;
    final lang = _langProvider() == 'en' ? 'en' : 'zh';
    api.setAnalyticsHeaders(
      installId: _installId,
      appVersion: _appVersion,
      device: _deviceMaker,
      lang: lang,
    );
  }

  void onAppOpen({required bool batteryExempt}) {
    final bg = _backgroundAt;
    if (bg != null && DateTime.now().difference(bg) >= _kSessionIdleReset) {
      _sessionId = dxUuid4();
    }
    _backgroundAt = null;
    _sessionStartAt = DateTime.now();
    log('app_open', {'battery': batteryExempt});
  }

  void onAppBackground() {
    final now = DateTime.now();
    _backgroundAt = now;
    final seconds = now.difference(_sessionStartAt).inSeconds.clamp(0, 86400);
    log('app_background', {'seconds': seconds});
    unawaited(flush());
  }

  /// Enqueues an analytics event synchronously without blocking UI.
  void log(String event, [Map<String, Object?> props = const {}]) {
    try {
      if (!_kAllowedEvents.contains(event)) return;
      final cleanProps = _sanitizeProps(props);
      if (_queue.length >= _kMaxQueue) _queue.removeAt(0);
      _queue.add(_DxQueuedEvent(
        event: event,
        sessionId: _sessionId,
        atMs: DateTime.now().millisecondsSinceEpoch,
        props: cleanProps,
      ));
      if (_queue.length >= _kBatchTrigger) {
        unawaited(flush());
      } else {
        _scheduleFlush();
      }
    } catch (_) {}
  }

  void _scheduleFlush() {
    if (_flushTimer != null || _queue.isEmpty) return;
    _flushTimer = Timer(_kFlushDelay, () {
      _flushTimer = null;
      unawaited(flush());
    });
  }

  /// Flushes up to 50 queued events once; silently drops on failure (no retry storms).
  Future<void> flush() async {
    _flushTimer?.cancel();
    _flushTimer = null;
    if (_flushing || _queue.isEmpty) return;
    final api = _api;
    final installId = _installId ?? api?.installId;
    if (api == null || installId == null || !_reUuid.hasMatch(installId) || !api.isConfigured) return;

    _flushing = true;
    try {
      final count = _queue.length > _kMaxBatch ? _kMaxBatch : _queue.length;
      final batchItems = _queue.sublist(0, count);
      _queue.removeRange(0, count);

      final nowMs = DateTime.now().millisecondsSinceEpoch;
      final lang = _langProvider() == 'en' ? 'en' : 'zh';
      final payload = <String, dynamic>{
        'install_id': installId,
        'app_version': _appVersion,
        'platform': api.appPlatform,
        if (_deviceMaker != null) 'device': _deviceMaker,
        'lang': lang,
        'events': [
          for (final item in batchItems)
            {
              'event': item.event,
              'session_id': item.sessionId,
              'ago_ms': (nowMs - item.atMs).clamp(0, _kMaxAgoMs),
              'props': item.props,
            },
        ],
      };

      final ok = await api.postAppEvents(payload);
      // On failure, intentionally drop the batch (zero retry storms, zero blocking).
      if (ok && _queue.isNotEmpty) _scheduleFlush();
    } catch (_) {
      // Swallow all errors silently.
    } finally {
      _flushing = false;
    }
  }

  static String? _parseDeviceMaker(String? raw) {
    if (raw == null || raw.trim().isEmpty) return null;
    final token = raw.trim().split(RegExp(r'[\s·/]+')).first.toLowerCase().replaceAll(RegExp(r'[^a-z0-9_-]'), '');
    if (token.isEmpty) return null;
    final clipped = token.length > 20 ? token.substring(0, 20) : token;
    return _reDeviceMaker.hasMatch(clipped) ? clipped : null;
  }

  static Map<String, Object?> _sanitizeProps(Map<String, Object?> raw) {
    if (raw.isEmpty) return const {};
    final out = <String, Object?>{};
    for (final entry in raw.entries) {
      if (out.length >= 12) break;
      final k = entry.key;
      if (_kBlockedPropKeys.contains(k) || !_rePropKey.hasMatch(k)) continue;
      final v = entry.value;
      if (v == null || v is bool) {
        out[k] = v;
      } else if (v is num) {
        if (v.isFinite) out[k] = v;
      } else if (v is String) {
        if (_rePhoneLike.hasMatch(v)) continue;
        if (_rePropStr.hasMatch(v)) out[k] = v;
      }
    }
    return out;
  }
}
