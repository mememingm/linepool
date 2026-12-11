import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart' show ValueNotifier;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'i18n.dart';
import 'native.dart';

/// Product analytics for the app (server: migration 076, `POST /ownline/events/app`, report under 后台 → App 数据).
///
/// What is sent: an event name, a few short values (screen, tier, face, seconds, reason codes), a random install id
/// made on this phone, the app version, the phone maker and the language. Never a phone number, a code, message text
/// or an email — the server also refuses free text. The account is taken from the session cookie on the server, so an
/// event is only uploaded while the cookie belongs to the account that was signed in when it was captured.
///
/// Every call is fire-and-forget: a failed upload is kept on the phone and retried later, and nothing here can break
/// or slow a screen. Events are batched and sent every 30 s, at 20 queued events, and when the app leaves the screen.
class Track {
  static const _installKey = 'track:install';
  static const _queueKey = 'track:queue';
  static const _firstKey = 'track:first';
  static const _hbKey = 'track:hb';
  static const _maxQueue = 300;
  static const _maxAge = Duration(days: 3);

  static Api? _api;
  static String? installId;
  static String? version;
  static String? maker;
  static String? model;
  static int? osSdk;
  static String _session = uuid4();
  static final List<_Event> _queue = [];
  static Timer? _timer;
  static Timer? _heartbeat;
  static bool _sending = false;
  static SharedPreferences? _prefs;
  static String? _account;
  static String? _verifiedAccount;
  static bool _verified = false;
  static String? _firstEventId;
  static Future<void> _writes = Future<void>.value();
  static final Completer<void> _ready = Completer<void>();

  /// Last known health of background notifications (refreshed on every app open / settings return).
  static bool? notifyOn;
  static bool? batteryExempt;
  static final ValueNotifier<int> healthNotifier = ValueNotifier<int>(0);
  static String? currentScreen;

  /// The account whose session cookie is on the wire, if any. An event keeps the account it was captured under, so a
  /// queue left by one sign-in is never uploaded with another account's cookie.
  static String? get accountId => _account;

  /// Request headers that let the server attribute business events (rental, first SMS…) to this install.
  static Map<String, String> get headers => {
        'X-Install-Id': ?installId,
        'X-App-Version': ?version,
        'X-App-Platform': 'android',
        'X-App-Device': ?maker,
        'X-App-Lang': Lang.en ? 'en' : 'zh',
      };

  /// Before the first request. Creates the install id on first launch and records `app_install` once.
  ///
  /// The install id and its first event are written together before the id is used: a process that dies before the
  /// queue reaches disk still finds both on the next launch, instead of skipping the install event forever.
  static Future<void> init() async {
    try {
      final prefs = _prefs = await SharedPreferences.getInstance();
      try {
        final p = await PackageInfo.fromPlatform();
        final v = p.buildNumber.isEmpty ? p.version : '${p.version}+${p.buildNumber}';
        if (RegExp(r'^\d{1,3}\.\d{1,3}\.\d{1,3}(\+\d{1,6})?$').hasMatch(v)) version = v;
      } catch (_) {}
      await _health();
      await _restore(prefs);
      _recoverKilledSession(prefs);
      final stored = prefs.getString(_installKey);
      final pending = _readFirst(prefs);
      if (stored == null) {
        final id = pending?.id ?? uuid4();
        installId = id;
        if (pending != null) {
          await prefs.setString(_installKey, id);
          await _restoreFirst(prefs, pending);
        } else {
          // An app that ran on this phone before analytics existed (0.7.5 and older) is an upgrade, not a new install.
          final upgrade = prefs.containsKey('device_id') || prefs.containsKey('splash_seen') || prefs.containsKey('cache:user');
          final invite = await Native.installInvite();
          final first = _Event('app_install', _session, DateTime.now(),
              _clean({'invite': invite != null, 'upgrade': upgrade}), account: _account);
          _firstEventId = first.id;
          _queue.insert(0, first);
          // The first record is the durable source for both the id and its event; the install key follows it before
          // the event can be uploaded, and the queue makes the event runnable.
          await prefs.setString(_firstKey, jsonEncode({'id': id, 'event': first.toJson()}));
          await prefs.setString(_installKey, id);
          await _save();
        }
      } else {
        installId = stored;
        if (pending != null) {
          if (pending.id == stored) {
            await _restoreFirst(prefs, pending);
          } else {
            // A record from a different install id cannot be attributed to this install; keep the established id.
            await prefs.remove(_firstKey);
          }
        }
      }
    } catch (_) {
      // Analytics must never stop the app from starting.
    } finally {
      if (!_ready.isCompleted) _ready.complete();
    }
  }

  /// Records the first-install event left by a process that ended before the install id was written.
  static Future<void> _restoreFirst(SharedPreferences prefs, _First pending) async {
    final age = DateTime.now().difference(pending.event.at);
    if (age.isNegative || age > _maxAge) {
      await prefs.remove(_firstKey);
      return;
    }
    _firstEventId = pending.event.id;
    if (!_queue.any((e) => e.id == pending.event.id)) _queue.insert(0, pending.event);
    await _save();
  }

  static _First? _readFirst(SharedPreferences prefs) {
    final raw = prefs.getString(_firstKey);
    if (raw == null) return null;
    try {
      final j = jsonDecode(raw) as Map<String, dynamic>;
      return _First(j['id'] as String, _Event.fromJson((j['event'] as Map).cast<String, dynamic>()));
    } catch (_) {
      return null;
    }
  }

  /// The Api to upload through (set once it is initialised).
  static void attach(Api api) => _api = api;

  static Future<void> refreshHealth() => _health();

  static Future<void> _health() async {
    final h = await Native.health();
    if (h == null) return;
    final prevNotify = notifyOn, prevBattery = batteryExempt;
    notifyOn = h['notify'] as bool?;
    batteryExempt = h['battery'] as bool?;
    final m = (h['maker'] as String?)?.toLowerCase().replaceAll(RegExp(r'[^a-z0-9_-]'), '');
    if (m != null && m.isNotEmpty) maker = m.length > 20 ? m.substring(0, 20) : m;
    final mdl = (h['model'] as String?)?.toLowerCase().replaceAll(RegExp(r'[^a-z0-9_.-]'), '');
    if (mdl != null && mdl.isNotEmpty) model = mdl.length > 24 ? mdl.substring(0, 24) : mdl;
    final sdk = h['sdk'];
    if (sdk is int && sdk > 0) osSdk = sdk;
    if (prevNotify != notifyOn || prevBattery != batteryExempt) {
      healthNotifier.value++;
    }
  }

  /// If a previous foreground session was force-killed before `app_background` ran, estimate its length from heartbeat.
  static void _recoverKilledSession(SharedPreferences prefs) {
    final raw = prefs.getString(_hbKey);
    if (raw == null) return;
    unawaited(prefs.remove(_hbKey));
    try {
      final j = jsonDecode(raw) as Map<String, dynamic>;
      final start = j['s'] as int?, last = j['l'] as int?, sid = j['i'] as String?;
      final acc = j['a'] as String?;
      if (start == null || last == null || sid == null || last <= start) return;
      final secs = ((last - start) / 1000).round().clamp(1, 14400);
      final at = DateTime.fromMillisecondsSinceEpoch(last);
      if (DateTime.now().difference(at) <= _maxAge) {
        _queue.add(_Event('app_background', sid, at, _clean({'seconds': secs, 'estimated': true}), account: acc));
      }
    } catch (_) {}
  }

  static void _writeHeartbeat() {
    final prefs = _prefs, opened = _openedAt;
    if (prefs == null || opened == null) return;
    unawaited(prefs.setString(_hbKey, jsonEncode({
      'i': _session,
      's': opened.millisecondsSinceEpoch,
      'l': DateTime.now().millisecondsSinceEpoch,
      'a': _account,
    })));
  }

  /// Binds new events to [account] (the user shown by the current UI). [verified] means the server just named this
  /// account for the stored cookie, or that the cookie jar is empty; only then may the queue upload, so a cached
  /// account from the last run can never send its events with another session's cookie.
  ///
  /// A verified sign-in adopts this install's signed-out events, matching the server's `linkInstall`.
  static void setAccount(String? account, {bool verified = false}) {
    final next = account == null || account.isEmpty ? null : account;
    final changed = next != _account;
    _account = next;
    if (changed) {
      _verifiedAccount = null;
      _verified = false;
    }
    if (verified) {
      _verified = true;
      _verifiedAccount = next;
      if (next != null) {
        for (final e in _queue) {
          if (e.account == null && !e.legacy) e.account = next;
        }
      }
      unawaited(_save().catchError((Object _) {}));
      unawaited(flush());
    }
  }

  /// App came to the screen. [cold] = a fresh process. Starts a new session.
  static Future<void> opened({
    required bool cold,
    required bool signedIn,
    required bool dark,
    int? leaseCount,
    int? unreadCount,
  }) async {
    if (!cold) {
      _session = uuid4();
      await _health();
    }
    _openedAt = DateTime.now();
    _writeHeartbeat();
    _heartbeat?.cancel();
    _heartbeat = Timer.periodic(const Duration(seconds: 60), (_) => _writeHeartbeat());
    event('app_open', {
      'cold': cold,
      'signed_in': signedIn,
      'notify': notifyOn,
      'battery': batteryExempt,
      'dark': dark,
      'os_sdk': ?osSdk,
      'model': ?model,
      'lease_cnt': ?leaseCount,
      'unread_cnt': ?unreadCount,
    });
  }

  static DateTime? _openedAt;

  /// App left the screen: closes the session and sends what is queued right away (the system may freeze us soon).
  static void backgrounded() {
    _heartbeat?.cancel();
    _heartbeat = null;
    unawaited(_prefs?.remove(_hbKey));
    final at = _openedAt;
    if (at != null) event('app_background', {'seconds': DateTime.now().difference(at).inSeconds});
    _openedAt = null;
    unawaited(flush());
  }

  /// Best-effort bounded flush right before logout clears the session cookie, so the last events aren't stranded.
  static Future<void> flushBeforeLogout() async {
    try {
      await flush().timeout(const Duration(milliseconds: 1500));
    } catch (_) {}
  }

  /// One of the screens in `ownlineAppScreens` (packages/contracts). Every entry counts, including opening the same
  /// sheet again right after closing it.
  static void screen(String name) {
    currentScreen = name;
    event('screen_view', {'screen': name});
  }

  /// Queues an event. Values must be bool, number, null or a short token ([A-Za-z0-9_.:+-], ≤ 40 chars).
  static void event(String name, [Map<String, Object?> props = const {}]) =>
      _enqueue(name, props, DateTime.now(), _account);

  /// Queues an event that happened at [at] and resolves after the queue has been written to disk. Callers such as the
  /// native notification bridge use that completion to acknowledge delivery only once the event can survive a restart.
  static Future<void> eventAt(String name, Map<String, Object?> props, DateTime at, {required String? accountId}) async {
    _enqueue(name, props, at, accountId);
    await _save();
  }

  static void _enqueue(String name, Map<String, Object?> props, DateTime at, String? accountId) {
    _queue.add(_Event(name, _session, at, _clean(props), account: accountId));
    _trim();
    if (_queue.length >= 20) {
      unawaited(flush());
    } else {
      _timer ??= Timer(const Duration(seconds: 30), () {
        _timer = null;
        unawaited(flush());
      });
    }
  }

  static Map<String, Object?> _clean(Map<String, Object?> props) {
    final clean = <String, Object?>{};
    props.forEach((k, v) {
      if (v == null || v is bool || v is num) {
        clean[k] = v is double ? (v.isFinite ? double.parse(v.toStringAsFixed(2)) : null) : v;
      } else {
        final s = v.toString();
        if (s.length <= 40 && RegExp(r'^[A-Za-z0-9_.:+\-]*$').hasMatch(s)) clean[k] = s;
      }
    });
    return clean;
  }

  static void _trim() {
    if (_queue.length <= _maxQueue) return;
    var excess = _queue.length - _maxQueue;
    for (var i = 0; i < _queue.length && excess > 0;) {
      // The first-install event is protected until it has been acknowledged, even in a burst that fills the queue.
      if (_queue[i].id == _firstEventId) {
        i++;
        continue;
      }
      _queue.removeAt(i);
      excess--;
    }
  }

  /// Sends queued events in batches of 50. On failure they stay queued (and saved) for the next try. A batch is removed
  /// by its event ids, never by its old length: new events may have been queued while the upload was in flight.
  static Future<void> flush() async {
    final api = _api, id = installId, v = version;
    final canSend = _verified && _account == _verifiedAccount;
    if (_sending || api == null || id == null || v == null || _queue.isEmpty || !canSend) {
      try {
        await _save();
      } catch (_) {}
      return;
    }
    _sending = true;
    try {
      final now = DateTime.now();
      final expired = {
        for (final e in _queue)
          if (now.difference(e.at) > _maxAge) e.id,
      };
      if (expired.isNotEmpty) {
        _queue.removeWhere((e) => expired.contains(e.id));
        if (_firstEventId != null && expired.contains(_firstEventId)) await _ackFirst();
      }
      while (_queue.isNotEmpty) {
        final account = _account;
        if (!_verified || account != _verifiedAccount) break;
        final batch = <_Event>[];
        for (final e in _queue) {
          // Authenticated events wait for the matching cookie; an event captured signed out is never sent under a
          // later account. Legacy events (queued before accounts were attached) are only sent signed out.
          if (e.account != account || (e.legacy && account != null)) continue;
          batch.add(e);
          if (batch.length >= 50) break;
        }
        if (batch.isEmpty) break;
        var accepted = false;
        try {
          await _send(api, id, v, batch);
          accepted = true;
        } on ApiError catch (e) {
          // A batch the server refuses as malformed would block the queue forever: drop it. Anything else waits.
          if (e.status != 400) rethrow;
          accepted = true;
        }
        if (accepted) {
          final sent = {for (final e in batch) e.id};
          _queue.removeWhere((e) => sent.contains(e.id));
          if (_firstEventId != null && sent.contains(_firstEventId)) await _ackFirst();
        }
      }
    } catch (_) {
      // Kept (and saved) for the next flush.
    } finally {
      _sending = false;
      try {
        await _save();
      } catch (_) {}
    }
  }

  static Future<void> _ackFirst() async {
    final prefs = _prefs;
    if (prefs == null) return;
    try {
      // A crash between the first event upload and the install write must not turn the next launch into a new install.
      final id = installId;
      if (id != null && prefs.getString(_installKey) == null) {
        if (!await prefs.setString(_installKey, id)) return;
      }
      await prefs.remove(_firstKey);
      _firstEventId = null;
    } catch (_) {
      // Keep the first record; the next launch retries the acknowledgement.
    }
  }

  static Future<void> _send(Api api, String id, String v, List<_Event> batch) => api.sendAppEvents({
          'install_id': id,
          'app_version': v,
          'platform': 'android',
          if (maker != null) 'device': maker,
          'lang': Lang.en ? 'en' : 'zh',
          'events': [
            for (final e in batch)
              {'event': e.name, 'session_id': e.session, 'ago_ms': DateTime.now().difference(e.at).inMilliseconds.clamp(0, _maxAge.inMilliseconds), 'props': e.props},
          ],
        });

  /// Writes a snapshot of the queue, serialised with earlier writes. The snapshot is taken before waiting so a slower
  /// older write cannot land after a newer one.
  static Future<void> _save() async {
    if (_prefs == null) {
      try {
        await _ready.future.timeout(const Duration(seconds: 5));
      } catch (_) {}
    }
    final prefs = _prefs;
    if (prefs == null) throw StateError('Analytics storage is unavailable');
    final payload = _queue.isEmpty ? null : jsonEncode([for (final e in _queue) e.toJson()]);
    final write = _writes.then((_) async {
      final written = payload == null ? await prefs.remove(_queueKey) : await prefs.setString(_queueKey, payload);
      if (!written) throw StateError('Analytics queue was not written');
    });
    _writes = write.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    await write;
  }

  static Future<void> _restore(SharedPreferences prefs) async {
    final raw = prefs.getString(_queueKey);
    if (raw == null) return;
    try {
      final list = jsonDecode(raw);
      if (list is! List) throw const FormatException();
      final now = DateTime.now();
      for (final x in list) {
        try {
          final e = _Event.fromJson((x as Map).cast<String, dynamic>());
          final age = now.difference(e.at);
          if (!age.isNegative && age <= _maxAge) _queue.add(e);
        } catch (_) {
          // Keep the events that can still be read; one bad record does not discard the queue.
        }
      }
    } catch (_) {
      try {
        await prefs.remove(_queueKey);
      } catch (_) {}
    }
  }
}

class _First {
  const _First(this.id, this.event);
  final String id;
  final _Event event;
}

class _Event {
  _Event(this.name, this.session, this.at, this.props, {String? id, this.account, this.legacy = false})
      : id = id ?? uuid4();
  final String id;
  final String name;
  final String session;
  final DateTime at;
  final Map<String, Object?> props;

  /// The account signed in when the event was captured; null for a signed-out event.
  String? account;

  /// Queued by an older app version, before events carried their account. Sent only while signed out.
  final bool legacy;

  Map<String, Object?> toJson() => {
        'i': id,
        'n': name,
        's': session,
        't': at.millisecondsSinceEpoch,
        'p': props,
        if (!legacy) 'a': account,
      };
  static _Event fromJson(Map<String, dynamic> j) {
    final legacy = !j.containsKey('a');
    return _Event(
      j['n'] as String,
      j['s'] as String,
      DateTime.fromMillisecondsSinceEpoch(j['t'] as int),
      (j['p'] as Map).cast<String, Object?>(),
      id: j['i'] as String?,
      account: legacy ? null : j['a'] as String?,
      legacy: legacy,
    );
  }
}
