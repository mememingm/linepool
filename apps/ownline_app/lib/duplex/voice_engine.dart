import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/native.dart';
import 'dx_api.dart';
import 'sip_qr_parser.dart';
import 'store.dart';

/// Device-local recent call entry for imported external SIP lines (`ext:`).
class DxExternalCallRecord {
  const DxExternalCallRecord({
    required this.id,
    required this.accountKey,
    required this.ownNumber,
    required this.peer,
    required this.direction,
    required this.answered,
    required this.durationSec,
    required this.startedAt,
  });

  factory DxExternalCallRecord.fromJson(Map<String, dynamic> j) => DxExternalCallRecord(
        id: (j['id'] ?? '').toString(),
        accountKey: (j['accountKey'] ?? '').toString(),
        ownNumber: (j['ownNumber'] ?? '').toString(),
        peer: (j['peer'] ?? '').toString(),
        direction: (j['direction'] ?? 'out').toString(),
        answered: j['answered'] == true,
        durationSec: (j['durationSec'] as num?)?.toInt() ?? 0,
        startedAt: DateTime.tryParse((j['startedAt'] ?? '').toString()) ?? DateTime.now(),
      );

  Map<String, Object?> toJson() => {
        'id': id,
        'accountKey': accountKey,
        'ownNumber': ownNumber,
        'peer': peer,
        'direction': direction,
        'answered': answered,
        'durationSec': durationSec,
        'startedAt': startedAt.toIso8601String(),
      };

  final String id, accountKey, ownNumber, peer, direction;
  final bool answered;
  final int durationSec;
  final DateTime startedAt;
}

enum DxSipRegPhase { idle, connecting, registered, failed }

enum DxCallPhase { none, incoming, dialing, ringing, active, ended }

/// Persisted native Android ringtone, vibration, and dialpad feedback settings.
class DxPhoneSoundSettings {
  const DxPhoneSoundSettings({
    this.ringtoneMode = 'system_default',
    this.ringtoneUri = '',
    this.ringtoneTitle = '',
    this.customFilePath = '',
    this.customFileName = '',
    this.customDurationMs = 0,
    this.ringtoneVolume = 100,
    this.ascendingRingtone = false,
    this.vibrateOnIncoming = true,
    this.vibrationPattern = 'standard',
    this.volumeKeySilencesRing = true,
    this.dialpadHapticEnabled = true,
    this.dialpadHapticStrength = 'medium',
    this.dialpadToneEnabled = true,
    this.callStateVibrate = true,
  });

  factory DxPhoneSoundSettings.fromNative(Map<Object?, Object?> m) => DxPhoneSoundSettings(
        ringtoneMode: (m['ringtone_mode'] ?? 'system_default').toString(),
        ringtoneUri: (m['ringtone_uri'] ?? '').toString(),
        ringtoneTitle: (m['ringtone_title'] ?? '').toString(),
        customFilePath: (m['custom_file_path'] ?? '').toString(),
        customFileName: (m['custom_file_name'] ?? '').toString(),
        customDurationMs: (m['custom_duration_ms'] as num?)?.toInt() ?? 0,
        ringtoneVolume: ((m['ringtone_volume'] as num?)?.toInt() ?? 100).clamp(0, 100),
        ascendingRingtone: m['ascending_ringtone'] == true,
        vibrateOnIncoming: m['vibrate_on_incoming'] != false,
        vibrationPattern: (m['vibration_pattern'] ?? 'standard').toString(),
        volumeKeySilencesRing: m['volume_key_silences_ring'] != false,
        dialpadHapticEnabled: m['dialpad_haptic_enabled'] != false,
        dialpadHapticStrength: (m['dialpad_haptic_strength'] ?? 'medium').toString(),
        dialpadToneEnabled: m['dialpad_tone_enabled'] != false,
        callStateVibrate: m['call_state_vibrate'] != false,
      );

  final String ringtoneMode, ringtoneUri, ringtoneTitle, customFilePath, customFileName;
  final int customDurationMs, ringtoneVolume;
  final bool ascendingRingtone, vibrateOnIncoming, volumeKeySilencesRing;
  final String vibrationPattern, dialpadHapticStrength;
  final bool dialpadHapticEnabled, dialpadToneEnabled, callStateVibrate;

  DxPhoneSoundSettings copyWith({
    String? ringtoneMode,
    String? ringtoneUri,
    String? ringtoneTitle,
    String? customFilePath,
    String? customFileName,
    int? customDurationMs,
    int? ringtoneVolume,
    bool? ascendingRingtone,
    bool? vibrateOnIncoming,
    String? vibrationPattern,
    bool? volumeKeySilencesRing,
    bool? dialpadHapticEnabled,
    String? dialpadHapticStrength,
    bool? dialpadToneEnabled,
    bool? callStateVibrate,
  }) =>
      DxPhoneSoundSettings(
        ringtoneMode: ringtoneMode ?? this.ringtoneMode,
        ringtoneUri: ringtoneUri ?? this.ringtoneUri,
        ringtoneTitle: ringtoneTitle ?? this.ringtoneTitle,
        customFilePath: customFilePath ?? this.customFilePath,
        customFileName: customFileName ?? this.customFileName,
        customDurationMs: customDurationMs ?? this.customDurationMs,
        ringtoneVolume: ringtoneVolume ?? this.ringtoneVolume,
        ascendingRingtone: ascendingRingtone ?? this.ascendingRingtone,
        vibrateOnIncoming: vibrateOnIncoming ?? this.vibrateOnIncoming,
        vibrationPattern: vibrationPattern ?? this.vibrationPattern,
        volumeKeySilencesRing: volumeKeySilencesRing ?? this.volumeKeySilencesRing,
        dialpadHapticEnabled: dialpadHapticEnabled ?? this.dialpadHapticEnabled,
        dialpadHapticStrength: dialpadHapticStrength ?? this.dialpadHapticStrength,
        dialpadToneEnabled: dialpadToneEnabled ?? this.dialpadToneEnabled,
        callStateVibrate: callStateVibrate ?? this.callStateVibrate,
      );

  Map<String, Object?> toNativeMap() => {
        'ringtone_mode': ringtoneMode,
        'ringtone_uri': ringtoneUri,
        'ringtone_title': ringtoneTitle,
        'custom_file_path': customFilePath,
        'custom_file_name': customFileName,
        'custom_duration_ms': customDurationMs,
        'ringtone_volume': ringtoneVolume,
        'ascending_ringtone': ascendingRingtone,
        'vibrate_on_incoming': vibrateOnIncoming,
        'vibration_pattern': vibrationPattern,
        'volume_key_silences_ring': volumeKeySilencesRing,
        'dialpad_haptic_enabled': dialpadHapticEnabled,
        'dialpad_haptic_strength': dialpadHapticStrength,
        'dialpad_tone_enabled': dialpadToneEnabled,
        'call_state_vibrate': callStateVibrate,
      };
}

class DxSoundEnvironment {
  const DxSoundEnvironment({
    this.supported = false,
    this.systemDefaultTitle = '系统默认铃声',
    this.ringerMode = 'normal',
    this.ringVolumePct = 100,
    this.hasVibrator = true,
  });

  factory DxSoundEnvironment.fromNative(Map<Object?, Object?> m) => DxSoundEnvironment(
        supported: m['supported'] == true,
        systemDefaultTitle: (m['system_default_ringtone_title'] ?? '系统默认铃声').toString(),
        ringerMode: (m['system_ringer_mode'] ?? 'normal').toString(),
        ringVolumePct: (m['system_ring_volume_pct'] as num?)?.toInt() ?? 100,
        hasVibrator: m['has_vibrator'] != false,
      );

  final bool supported, hasVibrator;
  final String systemDefaultTitle, ringerMode;
  final int ringVolumePct;
}

/// Snapshot of a user-imported external SIP account stored in native [PhoneAccountStore].
class DxExternalSipAccount {
  const DxExternalSipAccount({
    required this.accountKey,
    required this.username,
    required this.authUsername,
    required this.phoneNumber,
    required this.domain,
    required this.realm,
    required this.registrarUri,
    required this.transport,
    required this.srtp,
    required this.label,
    required this.group,
    required this.enabled,
    required this.registration,
    this.reason,
  });

  factory DxExternalSipAccount.fromNative(Map<Object?, Object?> m) => DxExternalSipAccount(
        accountKey: (m['account_key'] ?? '').toString(),
        username: (m['username'] ?? '').toString(),
        authUsername: (m['auth_username'] ?? '').toString(),
        phoneNumber: (m['phone_number'] ?? '').toString(),
        domain: (m['domain'] ?? '').toString(),
        realm: (m['realm'] ?? '').toString(),
        registrarUri: (m['registrar_uri'] ?? '').toString(),
        transport: (m['transport'] ?? 'udp').toString(),
        srtp: (m['srtp'] ?? 'disabled').toString(),
        label: (m['label'] ?? '').toString(),
        group: (m['group'] ?? '').toString(),
        enabled: m['enabled'] != false,
        registration: (m['registration'] ?? 'unregistered').toString(),
        reason: m['reason'] as String?,
      );

  final String accountKey, username, authUsername, phoneNumber, domain, realm, registrarUri, transport, srtp, label, group, registration;
  final bool enabled;
  final String? reason;

  String get displayNumber => phoneNumber.isNotEmpty ? phoneNumber : username;
  String get displayTitle => label.isNotEmpty ? label : displayNumber;
}

/// Lease-scoped account provisioning and UI state for the native PJSIP service.
class DxVoiceEngine extends ChangeNotifier {
  DxVoiceEngine._() {
    if (defaultTargetPlatform == TargetPlatform.android) {
      _events.receiveBroadcastStream().listen(_onEvent, onError: (Object _) {});
    }
    unawaited(_loadExternalCallLog());
  }

  static final instance = DxVoiceEngine._();
  static const _phone = MethodChannel('noonping/phone');
  static const _events = EventChannel('noonping/phone/events');
  static const _kExtCallLogKey = 'noonping_ext_call_log_v1';

  final _accounts = <String, Map<Object?, Object?>>{};
  final _externalCalls = <DxExternalCallRecord>[];
  List<DxExternalCallRecord> get externalCallLog => List.unmodifiable(_externalCalls);
  String _callDirection = 'out';
  DateTime? _callStartedAt;
  final _provisioning = <String, Future<void>>{};
  final _errors = <String, String>{};
  final _attemptedAt = <String, DateTime>{};
  final _paused = <String>{};
  Future<void>? _sync;
  bool _syncAgain = false;
  Object? _clearedSession;

  String? _callId, _dialRequest;
  String? callLeaseId, ownNumber, endReason;
  String peerNumber = '';
  String audioRoute = 'earpiece';
  bool muted = false, held = false, answering = false;
  bool ringSilenced = false, ringtonePreviewing = false;
  bool get speakerOn => audioRoute == 'speaker';
  DxCallPhase callPhase = DxCallPhase.none;
  Timer? _endTimer, _clock;
  DateTime? _answeredAt;

  String get formattedDuration {
    final elapsed = _answeredAt == null ? 0 : DateTime.now().difference(_answeredAt!).inSeconds;
    final seconds = elapsed < 0 ? 0 : elapsed;
    return '${(seconds ~/ 60).toString().padLeft(2, '0')}:${(seconds % 60).toString().padLeft(2, '0')}';
  }

  DxSipRegPhase regPhase(String leaseId) {
    if (_provisioning.containsKey(leaseId)) return DxSipRegPhase.connecting;
    if (_errors.containsKey(leaseId)) return DxSipRegPhase.failed;
    return switch (_accounts[leaseId]?['registration']) {
      'registered' => DxSipRegPhase.registered,
      'registering' => DxSipRegPhase.connecting,
      'failed' => DxSipRegPhase.failed,
      _ => DxSipRegPhase.idle,
    };
  }

  String? regError(String leaseId, {bool zh = true}) {
    final err = _errors[leaseId];
    if (err != null && err.isNotEmpty) return err;
    final raw = (_accounts[leaseId]?['reason'] as String?)?.trim();
    if (raw == null || raw.isEmpty) return null;
    return _humanizeNativeReason(raw, zh: zh);
  }

  String _humanizeNativeReason(String raw, {required bool zh}) {
    final low = raw.toLowerCase();
    if (low.contains('401') || low.contains('403') || low.contains('auth') || low.contains('forbidden')) {
      return zh ? '语音凭据校验失败，请点击重新连接或刷新凭据' : 'Voice credential check failed; reconnect or refresh credentials';
    }
    if (low.contains('408') || low.contains('timeout') || low.contains('timed out')) {
      return zh ? '连接语音服务器超时，请检查网络后重试' : 'Timed out reaching the voice server; check your network';
    }
    if (low.contains('503') || low.contains('unavailable') || low.contains('unreachable')) {
      return zh ? '语音网关暂时不可达，请稍后重试' : 'Voice gateway is temporarily unreachable; please retry';
    }
    if (low.contains('dns') || low.contains('resolve') || low.contains('network')) {
      return zh ? '网络连接异常，请检查网络后重试' : 'Network connection issue; check your network and retry';
    }
    if (!zh && (raw.contains('无法解析服务器地址') || raw.contains('解析服务器地址'))) {
      return 'Cannot resolve SIP server hostname; check network or LAN connection';
    }
    if (zh && !RegExp(r'[\u4e00-\u9fff]').hasMatch(raw)) {
      return '内置通话连接暂时中断，请点击重新连接';
    }
    return raw;
  }

  List<DxExternalSipAccount> get externalAccounts {
    final list = <DxExternalSipAccount>[];
    for (final entry in _accounts.entries) {
      if (entry.key.startsWith('ext:') || entry.value['external'] == true) {
        list.add(DxExternalSipAccount.fromNative(entry.value));
      }
    }
    list.sort((a, b) => a.displayTitle.compareTo(b.displayTitle));
    return list;
  }

  void _applyNativeAccounts(List<Object?>? rows) {
    if (rows == null) return;
    _accounts.clear();
    for (final row in rows.whereType<Map<Object?, Object?>>()) {
      if (row['account_key'] case final String key) _accounts[key] = row;
    }
    notifyListeners();
  }

  Future<void> refreshAccounts({bool reconnect = false}) async {
    if (defaultTargetPlatform != TargetPlatform.android) return;
    try {
      final rows = await _phone.invokeListMethod<Object?>('getAccounts', {'reconnect': reconnect});
      _applyNativeAccounts(rows);
    } catch (_) {}
  }

  Future<int> importExternalAccounts(List<DxExternalSipDraft> drafts) async {
    if (defaultTargetPlatform != TargetPlatform.android || drafts.isEmpty) return 0;
    final rows = await _phone.invokeListMethod<Object?>('upsertAccounts', {
      'accounts': [for (final d in drafts) d.toNativeMap()],
    });
    for (final d in drafts) {
      _errors.remove(d.accountKey);
      _paused.remove(d.accountKey);
    }
    _applyNativeAccounts(rows);
    return drafts.length;
  }

  Future<void> setExternalEnabled(String accountKey, bool enabled) async {
    if (defaultTargetPlatform != TargetPlatform.android) return;
    final rows = await _phone.invokeListMethod<Object?>('setAccountEnabled', {
      'account_key': accountKey,
      'enabled': enabled,
    });
    if (enabled) {
      _paused.remove(accountKey);
      _errors.remove(accountKey);
    } else {
      _paused.add(accountKey);
    }
    _applyNativeAccounts(rows);
  }

  Future<void> removeExternalAccount(String accountKey) async {
    if (defaultTargetPlatform != TargetPlatform.android) return;
    final rows = await _phone.invokeListMethod<Object?>('removeAccount', {'account_key': accountKey});
    _paused.remove(accountKey);
    _errors.remove(accountKey);
    _applyNativeAccounts(rows);
  }

  Future<void> _loadExternalCallLog() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_kExtCallLogKey);
      if (raw == null || raw.isEmpty) return;
      final list = jsonDecode(raw);
      if (list is! List) return;
      _externalCalls
        ..clear()
        ..addAll(list.whereType<Map>().map((m) => DxExternalCallRecord.fromJson(Map<String, dynamic>.from(m))).take(50));
      notifyListeners();
    } catch (_) {}
  }

  Future<void> _saveExternalCallLog() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_kExtCallLogKey, jsonEncode([for (final r in _externalCalls.take(50)) r.toJson()]));
    } catch (_) {}
  }

  Future<void> clearExternalCallLog() async {
    _externalCalls.clear();
    notifyListeners();
    await _saveExternalCallLog();
  }

  void _recordExternalCallIfApplicable() {
    final key = callLeaseId;
    if (key == null || !key.startsWith('ext:')) return;
    final peer = peerNumber.trim();
    if (peer.isEmpty) return;
    final dur = _answeredAt == null ? 0 : DateTime.now().difference(_answeredAt!).inSeconds.clamp(0, 86400);
    _externalCalls.insert(
      0,
      DxExternalCallRecord(
        id: dxUuid4(),
        accountKey: key,
        ownNumber: ownNumber ?? '',
        peer: peer,
        direction: _callDirection,
        answered: _answeredAt != null,
        durationSec: dur,
        startedAt: _callStartedAt ?? DateTime.now(),
      ),
    );
    if (_externalCalls.length > 50) _externalCalls.removeRange(50, _externalCalls.length);
    unawaited(_saveExternalCallLog());
  }

  DxLine? _activeLease(DxStore store, String leaseId) {
    final current = store.lineForLease(leaseId);
    if (store.user == null || current == null || current.status != 'ACTIVE' ||
        !current.canVoiceCall ||
        current.expiresAt?.isAfter(DateTime.now()) != true || dxNormalizeUsPhone(current.e164) == null) {
      return null;
    }
    return current;
  }

  Future<T> _onLease<T>(String id, Future<T> Function() run) async {
    final prev = _provisioning[id];
    final task = (prev ?? Future<void>.value()).then((_) => run());
    final completion = task.then<void>((_) {}, onError: (Object _) {});
    _provisioning[id] = completion;
    notifyListeners();
    try {
      return await task;
    } finally {
      if (identical(_provisioning[id], completion)) _provisioning.remove(id);
      notifyListeners();
    }
  }

  Future<DxVoiceCredentialsDto> provision(
    DxStore store,
    DxLine line, {
    bool rotateCredentials = false,
    bool forceReconnect = false,
    DxVoiceCredentialsDto? existingCreds,
  }) {
    final scope = store.api.session;
    return _onLease(line.id, () async {
      try {
        final current = _activeLease(store, line.id);
        if (scope != store.api.session) throw const DxSessionChanged();
        if (current == null) throw DxApiError(409, 'LEASE_NOT_ACTIVE', 'Voice lease is inactive');
        final creds = existingCreds ?? await store.api.voiceBindCredentials(line.id, rotateCredentials: rotateCredentials);
        if (scope != store.api.session) throw const DxSessionChanged();
        final latest = _activeLease(store, line.id);
        if (latest == null) throw DxApiError(409, 'LEASE_NOT_ACTIVE', 'Voice lease is inactive');
        if (creds.leaseId != line.id || dxNormalizeUsPhone(creds.number) != dxNormalizeUsPhone(latest.e164)) {
          throw StateError('Mismatched SIP lease');
        }
        try {
          if (creds.transport.toLowerCase() != 'tls' ||
              ((creds.ha1 ?? '').isEmpty && (creds.sipPassword ?? '').isEmpty)) {
            throw StateError('TLS SIP credentials unavailable');
          }
          final registrar = creds.sipProxy.trim();
          if (registrar.isEmpty || RegExp(r'[;?]transport=(?!tls(?:[;?]|$))', caseSensitive: false).hasMatch(registrar)) {
            throw StateError('TLS SIP registrar unavailable');
          }
          await _phone.invokeListMethod<Object?>('upsertAccount', {
            'account_key': line.id, 'username': creds.sipUsername,
            'auth_username': creds.authorizationUsername, 'phone_number': latest.e164,
            'domain': creds.domain, 'realm': creds.realm, 'registrar_uri': registrar,
            'transport': 'tls', 'srtp': 'mandatory', 'ha1': creds.ha1, 'password': creds.sipPassword,
            'registration_expires_sec': creds.registrationExpiresSeconds, 'label': creds.label,
            'enabled': !creds.suspended, 'lease_expires_ms': latest.expiresAt!.millisecondsSinceEpoch,
            'force_reconnect': forceReconnect || rotateCredentials || creds.credentialsRotated,
          });
          _paused.remove(line.id);
          _errors.remove(line.id);
        } catch (_) {
          _errors[line.id] = store.zh ? '内置 SIP 注册暂不可用' : 'Built-in SIP registration is unavailable';
          if (rotateCredentials || forceReconnect || existingCreds != null) {
            await _quiet('removeAccount', {'account_key': line.id});
          }
        }
        // External provisioning remains available when the native endpoint cannot start.
        return creds;
      } catch (error) {
        if (scope == store.api.session) _errors[line.id] = dxErrorText(error, zh: store.zh);
        rethrow;
      }
    });
  }

  Future<bool> connect(DxStore store, DxLine line, {
    DxVoiceCredentialsDto? existingCreds,
    bool forceReconnect = false,
    bool silent = false,
  }) async {
    if (defaultTargetPlatform != TargetPlatform.android) return false;
    if (existingCreds == null && !forceReconnect) {
      await _provisioning[line.id];
      final phase = regPhase(line.id);
      if (_accounts[line.id]?['enabled'] == true &&
          !_errors.containsKey(line.id) &&
          (phase == DxSipRegPhase.registered || phase == DxSipRegPhase.connecting)) {
        return true;
      }
      if (phase == DxSipRegPhase.failed) {
        forceReconnect = true;
      }
    }
    if (silent && _paused.contains(line.id)) return false;
    try {
      final creds = await provision(store, line, existingCreds: existingCreds, forceReconnect: forceReconnect);
      return !creds.suspended && !_errors.containsKey(line.id);
    } catch (_) {
      return false;
    }
  }

  Future<void> disconnect(String leaseId) async {
    _paused.add(leaseId);
    await _onLease(leaseId, () async {
      _paused.add(leaseId);
      _errors.remove(leaseId);
      await _quiet('setAccountEnabled', {'account_key': leaseId, 'enabled': false});
    });
  }

  Future<void> autoRegisterIfActive(DxStore store) {
    if (defaultTargetPlatform != TargetPlatform.android || store.booting) return Future.value();
    if (store.user == null) {
      final scope = store.api.session;
      if (_clearedSession == scope) return Future.value();
      _clearedSession = scope;
      if (callPhase != DxCallPhase.none && !(callLeaseId?.startsWith('ext:') ?? false)) hangup();
      _accounts.removeWhere((id, _) => !id.startsWith('ext:'));
      _attemptedAt.removeWhere((id, _) => !id.startsWith('ext:'));
      _errors.removeWhere((id, _) => !id.startsWith('ext:'));
      _paused.removeWhere((id) => !id.startsWith('ext:'));
      return _syncAccounts(store);
    }
    _clearedSession = null;
    if (_sync != null) {
      _syncAgain = true;
      return _sync!;
    }
    return _sync = _syncAccounts(store).whenComplete(() {
      _sync = null;
      if (_syncAgain) {
        _syncAgain = false;
        unawaited(autoRegisterIfActive(store));
      }
    });
  }

  Future<void> _syncAccounts(DxStore store) async {
    final scope = store.api.session;
    try {
      if (store.user != null && !store.leasesVerified) return;
      final lines = [for (final line in store.lines)
        if (_activeLease(store, line.id) != null) line];
      final known = await _phone.invokeListMethod<Object?>('syncLeases', {
        'expiries': {for (final line in lines) line.id: line.expiresAt!.millisecondsSinceEpoch},
      });
      if (scope != store.api.session) return;
      final storedIds = {
        for (final row in known ?? const [])
          if (row is Map && row['has_credential'] == true) row['account_key'],
      };
      final ids = lines.map((line) => line.id).toSet();
      _attemptedAt.removeWhere((id, _) => !id.startsWith('ext:') && !ids.contains(id));
      _errors.removeWhere((id, _) => !id.startsWith('ext:') && !ids.contains(id));
      _paused.removeWhere((id) => !id.startsWith('ext:') && !ids.contains(id));
      _applyNativeAccounts(known);
      final now = DateTime.now();
      for (final line in lines) {
        if (scope != store.api.session) break;
        final last = _attemptedAt[line.id];
        if (storedIds.contains(line.id) || _provisioning.containsKey(line.id) || _paused.contains(line.id) ||
            (last != null && now.difference(last) < const Duration(minutes: 1))) {
          continue;
        }
        _attemptedAt[line.id] = now;
        await connect(store, line, silent: true);
      }
    } catch (_) {
      // Phone availability is independent of the buyer session.
    }
  }

  Future<String?> dial(DxStore store, DxLine line, String rawTarget) async {
    final zh = store.zh;
    if (callPhase != DxCallPhase.none && callPhase != DxCallPhase.ended) {
      return zh ? '当前已有正在进行的通话' : 'Another call is already active';
    }
    final target = dxNormalizeUsPhone(rawTarget);
    if (target == null) return zh ? '请输入有效的美国号码' : 'Enter a valid US number';
    if (target == line.e164) return zh ? '不能拨打自己的号码' : 'Cannot call your own number';
    if (!line.canVoiceCall) {
      if (line.isHosted) {
        return zh ? '当前托管号码尚未开通 SIP 语音附加包，请先在 NoonPing 云托管页加购语音附加包' : 'SIP voice add-on is not active for this hosted line; enable it in Cloud Hosting';
      }
      return zh ? '当前线路档位不含语音通话，请在「续租 / 变更档位」升级至「全能通话」档' : 'Voice calling requires the Voice Call tier; upgrade in Renew / Plan';
    }
    if (_activeLease(store, line.id) == null) return zh ? '原线路已到期或移除' : 'The original line is unavailable';

    final request = dxUuid4(), scope = store.api.session;
    _endTimer?.cancel();
    _dialRequest = request;
    _callId = null;
    callLeaseId = line.id;
    ownNumber = line.e164;
    peerNumber = target;
    endReason = null;
    callPhase = DxCallPhase.dialing;
    notifyListeners();

    bool current() => _dialRequest == request && scope == store.api.session;
    String? fail(String message) {
      if (!current()) return null;
      _finish(message);
      return message;
    }

    try {
      final mic = await Native.askMic();
      if (!current()) return null;
      if (!mic) return fail(zh ? '请允许麦克风权限后拨打电话' : 'Microphone permission is required');
      final ok = await connect(store, line);
      if (!current()) return null;
      if (!ok || !await _waitRegistered(line.id, current)) {
        return fail(regError(line.id, zh: zh) ?? (zh ? '内置通话暂未就绪，请稍后重试' : 'Voice line is not ready yet'));
      }
      if (!current()) return null;
      if (_activeLease(store, line.id) == null) {
        return fail(zh ? '原线路已到期或移除' : 'The original line is unavailable');
      }
      await _phone.invokeMethod<void>('dial', {'request_id': request, 'account_key': line.id, 'number': target});
      return null;
    } catch (_) {
      return fail(zh ? '无法发起通话，请稍后重试' : 'Could not start the call');
    } finally {
      if (scope != store.api.session && _dialRequest == request) hangup();
    }
  }

  Future<String?> dialExternal(DxStore store, DxExternalSipAccount account, String rawTarget) async {
    final zh = store.zh;
    if (callPhase != DxCallPhase.none && callPhase != DxCallPhase.ended) {
      return zh ? '当前已有正在进行的通话' : 'Another call is already active';
    }
    final cleaned = rawTarget.trim().replaceAll(RegExp(r'[\s()-]'), '');
    if (cleaned.isEmpty || (!cleaned.startsWith('sip:') && !RegExp(r'^\+?[0-9*#]{2,24}$').hasMatch(cleaned))) {
      return zh ? '请输入有效的号码或分机号' : 'Enter a valid number or extension';
    }
    if (!account.enabled) {
      return zh ? '该外部 SIP 线路已暂停，请先开启上线' : 'This external SIP line is paused; enable it first';
    }

    final request = dxUuid4();
    _endTimer?.cancel();
    _dialRequest = request;
    _callId = null;
    callLeaseId = account.accountKey;
    ownNumber = account.displayNumber;
    peerNumber = cleaned;
    _callDirection = 'out';
    _callStartedAt = DateTime.now();
    endReason = null;
    callPhase = DxCallPhase.dialing;
    notifyListeners();

    bool current() => _dialRequest == request;
    String? fail(String message) {
      if (!current()) return null;
      _finish(message);
      return message;
    }

    try {
      final mic = await Native.askMic();
      if (!current()) return null;
      if (!mic) return fail(zh ? '请允许麦克风权限后拨打电话' : 'Microphone permission is required');
      if (regPhase(account.accountKey) != DxSipRegPhase.registered) {
        await setExternalEnabled(account.accountKey, true);
        if (!current()) return null;
        if (!await _waitRegistered(account.accountKey, current)) {
          return fail(regError(account.accountKey, zh: zh) ?? (zh ? '外部 SIP 线路尚未连接上线' : 'External SIP line is not connected'));
        }
      }
      if (!current()) return null;
      await _phone.invokeMethod<void>('dial', {
        'request_id': request,
        'account_key': account.accountKey,
        'number': cleaned,
      });
      return null;
    } catch (_) {
      return fail(zh ? '无法发起通话，请确认网关可达与注册状态' : 'Could not start the call; check gateway & registration');
    }
  }

  Future<bool> _waitRegistered(String leaseId, bool Function() current) async {
    final deadline = DateTime.now().add(const Duration(seconds: 12));
    while (current() && DateTime.now().isBefore(deadline)) {
      final phase = regPhase(leaseId);
      if (phase == DxSipRegPhase.registered) return true;
      if (phase == DxSipRegPhase.failed) return false;
      await Future<void>.delayed(const Duration(milliseconds: 150));
    }
    return false;
  }

  Future<String?> answer({bool zh = true}) async {
    final id = _callId;
    if (id == null || callPhase != DxCallPhase.incoming || answering) return null;
    answering = true;
    notifyListeners();
    try {
      final mic = await Native.askMic();
      if (_callId != id || callPhase != DxCallPhase.incoming) return null;
      if (!mic) return zh ? '请允许麦克风权限后接听电话' : 'Microphone permission is required';
      final accepted = await _phone.invokeMethod<bool>('answer', {'call_id': id});
      return accepted != true && _callId == id && callPhase == DxCallPhase.incoming
          ? (zh ? '来电已结束或接听失败' : 'The call ended or could not be answered') : null;
    } catch (_) {
      return _callId == id ? (zh ? '接听失败' : 'Could not answer the call') : null;
    } finally {
      if (_callId == id) {
        answering = false;
        notifyListeners();
      }
    }
  }

  void hangup() {
    final id = _callId, request = _dialRequest;
    if (id != null) unawaited(_quiet('hangup', {'call_id': id}));
    if (request != null) unawaited(_quiet('cancelDial', {'request_id': request}));
    _finish(null);
  }

  void toggleMute() => _callAction('setMute', {'muted': !muted});
  void toggleHold() => _callAction('setHold', {'held': !held});
  void sendDtmf(String digit) => _callAction('sendDtmf', {'digit': digit});
  void dialKeyFeedback(String digit) => unawaited(_quiet('dialKeyFeedback', {'digit': digit}));

  void _callAction(String method, Map<String, Object> args) {
    final id = _callId;
    if (id == null || callPhase != DxCallPhase.active) return;
    unawaited(_quiet(method, {'call_id': id, ...args}));
  }

  Future<List<Map<Object?, Object?>>> audioRoutes() async {
    try {
      return (await _phone.invokeListMethod<Object?>('getAudioRoutes') ?? const [])
          .whereType<Map<Object?, Object?>>().toList();
    } catch (_) { return []; }
  }

  Future<void> setAudioRoute(String route, int? deviceId) async {
    final id = _callId;
    if (id == null) return;
    try {
      if (route == 'bluetooth' && await _phone.invokeMethod<bool>('requestBluetooth') != true) return;
      if (id != _callId) return;
      await _quiet('setAudioRoute', {'call_id': id, 'route': route, 'device_id': deviceId});
    } catch (_) {}
  }

  Future<Map<Object?, Object?>?> backgroundReadiness() async {
    try {
      return await _phone.invokeMapMethod<Object?, Object?>('getBackgroundReadiness');
    } catch (_) { return null; }
  }

  Future<void> openBackgroundSetting(String target) => _quiet('openBackgroundSetting', {'target': target});

  Future<DxPhoneSoundSettings> loadSoundSettings() async {
    if (defaultTargetPlatform != TargetPlatform.android) return const DxPhoneSoundSettings();
    try {
      final raw = await _phone.invokeMapMethod<Object?, Object?>('getSoundSettings');
      if (raw != null) return DxPhoneSoundSettings.fromNative(raw);
    } catch (_) {}
    return const DxPhoneSoundSettings();
  }

  Future<DxPhoneSoundSettings> saveSoundSettings(DxPhoneSoundSettings settings) async {
    if (defaultTargetPlatform != TargetPlatform.android) return settings;
    try {
      final raw = await _phone.invokeMapMethod<Object?, Object?>('saveSoundSettings', settings.toNativeMap());
      if (raw != null) return DxPhoneSoundSettings.fromNative(raw);
    } catch (_) {}
    return settings;
  }

  Future<DxSoundEnvironment> soundEnvironment() async {
    if (defaultTargetPlatform != TargetPlatform.android) return const DxSoundEnvironment();
    try {
      final raw = await _phone.invokeMapMethod<Object?, Object?>('getSoundEnvironment');
      if (raw != null) return DxSoundEnvironment.fromNative(raw);
    } catch (_) {}
    return const DxSoundEnvironment();
  }

  Future<Map<Object?, Object?>?> pickSystemRingtone({String? currentUri}) async {
    if (defaultTargetPlatform != TargetPlatform.android) return null;
    try {
      return await _phone.invokeMapMethod<Object?, Object?>('pickSystemRingtone', {'current_uri': currentUri ?? ''});
    } catch (_) {
      return null;
    }
  }

  Future<Map<Object?, Object?>?> importCustomRingtone() async {
    if (defaultTargetPlatform != TargetPlatform.android) return null;
    try {
      return await _phone.invokeMapMethod<Object?, Object?>('importCustomRingtone');
    } catch (_) {
      return null;
    }
  }

  Future<void> deleteCustomRingtone() => _quiet('deleteCustomRingtone', const {});

  Future<Map<Object?, Object?>?> previewRingtone({bool loop = false, bool withVibration = false}) async {
    if (defaultTargetPlatform != TargetPlatform.android) return null;
    try {
      return await _phone.invokeMapMethod<Object?, Object?>('previewRingtone', {
        'loop': loop,
        'with_vibration': withVibration,
      });
    } catch (_) {
      return null;
    }
  }

  Future<void> stopRingtonePreview() => _quiet('stopRingtonePreview', const {});
  Future<void> updatePreviewVolume(int volume) => _quiet('updatePreviewVolume', {'volume': volume.clamp(0, 100)});
  Future<void> previewVibration(String pattern) => _quiet('previewVibration', {'pattern': pattern});
  Future<void> previewHaptic(String strength) => _quiet('previewHaptic', {'strength': strength});
  Future<void> silenceIncomingRing() => _quiet('silenceIncomingRing', const {});

  Future<void> _quiet(String method, Map<String, Object?> arguments) async {
    try { await _phone.invokeMethod<void>(method, arguments); } catch (_) {}
  }

  void _onEvent(Object? raw) {
    if (raw is! Map) return;
    if (raw['type'] == 'accounts') {
      final list = raw['accounts'];
      if (list is! List) return;
      _accounts.clear();
      for (final row in list.whereType<Map<Object?, Object?>>()) {
        if (row['account_key'] case final String key) _accounts[key] = row;
      }
      notifyListeners();
      return;
    }
    if (raw['type'] == 'audioRoute' && _callId != null && raw['route'] is String) {
      audioRoute = raw['route'] as String;
      notifyListeners();
      return;
    }
    if (raw['type'] == 'ringSilenced') {
      ringSilenced = raw['silenced'] == true;
      notifyListeners();
      return;
    }
    if (raw['type'] == 'ringtonePreview') {
      ringtonePreviewing = raw['playing'] == true;
      notifyListeners();
      return;
    }
    if (raw['type'] != 'call') return;
    final call = raw['call'];
    if (call is! Map) {
      final id = raw['ended_call_id'], request = raw['request_id'];
      if ((id != null && id == _callId) || (request != null && request == _dialRequest)) {
        _finish(null, code: raw['local_hangup'] == true ? null : raw['code']);
      }
      return;
    }
    final id = call['id'] as String;
    final request = call['request_id'] as String?;
    final incoming = call['direction'] == 'incoming';
    if (!incoming && _dialRequest != null && _dialRequest != request) return;
    if (_callId != null && _callId != id) return;
    if (!incoming && callPhase == DxCallPhase.ended && _dialRequest == null) return;
    _endTimer?.cancel();
    if (incoming) _dialRequest = null;
    if (_callId != id) {
      _callDirection = incoming ? 'in' : 'out';
      _callStartedAt = DateTime.tryParse(call['started_at'] as String? ?? '') ?? DateTime.now();
    }
    _callId = id;
    endReason = null;
    callLeaseId = call['account_key'] as String?;
    ownNumber = call['own_number'] as String?;
    peerNumber = call['peer'] as String? ?? '';
    muted = call['muted'] == true;
    held = call['held'] == true;
    audioRoute = call['audio_route'] as String? ?? (call['speaker_on'] == true ? 'speaker' : 'earpiece');
    callPhase = switch (call['phase']) {
      'incoming' => DxCallPhase.incoming,
      'ringing' => DxCallPhase.ringing,
      'active' => DxCallPhase.active,
      _ => DxCallPhase.dialing,
    };
    if (callPhase == DxCallPhase.active) {
      answering = false;
      _answeredAt = DateTime.tryParse(call['answered_at'] as String? ?? '') ?? DateTime.now();
      _clock ??= Timer.periodic(const Duration(seconds: 1), (_) => notifyListeners());
    }
    notifyListeners();
  }

  Object? _endCode;

  String? endReasonText({required bool zh}) {
    if (endReason != null && endReason!.isNotEmpty) return endReason;
    return switch (_endCode) {
      486 => zh ? '对方忙线' : 'Line busy',
      480 || 408 => zh ? '对方无人接听' : 'No answer',
      403 || 603 => zh ? '对方拒接或呼叫受限' : 'Call declined or restricted',
      404 => zh ? '号码不存在或暂不可达' : 'Number unreachable',
      _ => null,
    };
  }

  void _finish(String? reason, {Object? code}) {
    _recordExternalCallIfApplicable();
    _callId = _dialRequest = null;
    _clock?.cancel();
    _clock = null;
    answering = muted = held = ringSilenced = false;
    audioRoute = 'earpiece';
    _answeredAt = null;
    _callStartedAt = null;
    if (callPhase == DxCallPhase.none || callPhase == DxCallPhase.ended) return;
    callPhase = DxCallPhase.ended;
    endReason = reason;
    _endCode = code;
    notifyListeners();
    _endTimer?.cancel();
    _endTimer = Timer(const Duration(milliseconds: 1400), () {
      callPhase = DxCallPhase.none;
      peerNumber = '';
      callLeaseId = ownNumber = endReason = null;
      _endCode = null;
      notifyListeners();
    });
  }
}
