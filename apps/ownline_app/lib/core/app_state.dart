import 'dart:async';
import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'digest.dart';
import 'models.dart';
import 'i18n.dart';
import 'native.dart';

enum Skin { aurora, holo, noir, city, paper, glass, gold, print, stars, passport, sky, titanium, street, cloud, guofeng, crimson, twin, hill, silver }

Map<Skin, String> get skinNames => {
  Skin.aurora: L('极光', 'Aurora'), Skin.holo: L('镭射', 'Holo'), Skin.noir: L('黑金', 'Noir'), Skin.city: L('城市', 'City'), Skin.paper: L('回执', 'Receipt'), Skin.glass: L('冰川', 'Glacier'), Skin.gold: L('金卡', 'Gold'),
  Skin.print: L('指纹', 'Print'), Skin.stars: L('星图', 'Star map'), Skin.passport: L('护照', 'Passport'), Skin.sky: L('时区', 'Time zone'), Skin.titanium: L('钛金', 'Titanium'), Skin.street: L('涂鸦', 'Graffiti'), Skin.cloud: L('云海', 'Cloud sea'), Skin.guofeng: L('国风', 'Ink'), Skin.crimson: L('赤夜', 'Crimson night'), Skin.twin: L('双生', 'Twin'), Skin.hill: L('风丘', 'Wind hill'), Skin.silver: L('银冠', 'Silver crown'),
};

/// A new SMS that carries a code, raised while the app is open.
class Arrival {
  Arrival(this.lease, this.msg, {this.demo = false});
  final Lease lease;
  final Msg msg;
  final bool demo;
}

/// App-wide state: session, numbers, their messages and per-number card skins.
/// New messages are found by polling while the app is in the foreground, and for [waitWindow] after the user copies a
/// number even when it is in the background (see [waitForCode]; push is a separate, unapproved item).
class AppState extends ChangeNotifier with WidgetsBindingObserver {
  AppState(this.api) {
    api.onSessionExpired = () {
      if (user != null) unawaited(_dropSession());
    };
  }
  final Api api;

  Object get session => api.session;
  bool _disposed = false;
  bool _authenticating = false;
  Future<void> _sessionCleanup = Future<void>.value();
  bool _isCurrent(Object scope) => !_disposed && scope == session;

  bool booting = true;
  User? user;
  List<Lease> leases = [];
  final Map<String, List<Msg>> messages = {};
  final Map<String, Skin> _skins = {};
  final Map<String, String> _names = {};

  /// Set by other screens to bring a number to the front of the inbox.
  final focusLease = ValueNotifier<String?>(null);
  final Set<String> _seen = {};
  String? error;

  /// True while the server can't be reached; screens keep showing the cached data and say so.
  bool offline = false;
  final _arrivals = StreamController<Arrival>.broadcast();
  Stream<Arrival> get arrivals => _arrivals.stream;
  Timer? _poll;
  SharedPreferences? _prefs;

  /// How long the app keeps listening in the background after a number is copied: long enough to request a code
  /// in another app, short enough not to drain the battery.
  static const waitWindow = Duration(minutes: 10);
  Timer? _waitEnd;
  bool _background = false;
  bool get _waiting => _waitEnd?.isActive ?? false;
  ({Future<void> future, bool full})? _sync;
  final Set<String> _pendingMessages = {};

  List<Lease> get visibleLeases => leases.where((l) => l.status != 'RELEASED').toList();

  Future<void> start() async {
    WidgetsBinding.instance.addObserver(this);
    _arrivals.stream.listen(_notifyInBackground);
    final scope = session;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!_isCurrent(scope)) return;
      _prefs = prefs;
      for (final k in _prefs!.getKeys().where((k) => k.startsWith('skin:'))) {
        final v = _prefs!.getString(k);
        final s = Skin.values.where((e) => e.name == v);
        if (s.isNotEmpty) _skins[k.substring(5)] = s.first;
      }
      for (final k in _prefs!.getKeys().where((k) => k.startsWith('name:'))) {
        final v = _prefs!.getString(k);
        if (v != null && v.isNotEmpty) _names[k.substring(5)] = v;
      }
      await api.init();
      final hasSession = await api.hasSession();
      if (!_isCurrent(scope)) return;
      // Open instantly with what this phone saw last time; the network refresh follows.
      final cached = _prefs!.getString('cache:user');
      if (cached != null && hasSession) {
        user = User.fromJson(jsonDecode(cached) as Map<String, dynamic>);
        _restoreCache();
      } else if (hasSession) {
        // Signed in before this cache existed: give the server a moment before showing the welcome screen.
        try {
          final raw = await api.meRaw().timeout(const Duration(seconds: 3));
          if (_isCurrent(scope) && raw != null) _setUser(raw);
        } catch (_) {}
      }
    } catch (e) {
      if (!_isCurrent(scope)) return;
      _fail(e);
    }
    if (!_isCurrent(scope)) return;
    booting = false;
    notifyListeners();
    unawaited(_revalidate(scope));
  }

  Future<void> _revalidate(Object scope) async {
    try {
      final raw = await api.meRaw();
      if (!_isCurrent(scope) || raw == null) return;
      if (user != null && raw['id'] != user!.raw['id']) {
        await _dropSession();
        return;
      }
      _setUser(raw);
      notifyListeners();
      await refresh();
    } catch (e) {
      if (!_isCurrent(scope)) return;
      _fail(e);
      notifyListeners();
    }
    if (_isCurrent(scope)) _startPolling();
  }

  void _fail(Object e) {
    offline = e is ApiError && e.code == 'NETWORK';
    error = errorText(e);
  }

  /// Tells the server the messages of [l] were seen (clears the unread count shown on the website too).
  final Set<String> _marking = {};
  /// Only the messages this phone has actually loaded are marked, never older ones it has not shown.
  Future<void> markSeen(Lease l) async {
    if (user == null || l.unread == 0) return;
    final scope = session;
    final ids = [for (final m in messages[l.id] ?? const <Msg>[]) if (m.readAt == null && !m.id.startsWith('demo-')) m.id].take(200).toList();
    if (ids.isEmpty || !_marking.add(l.id)) return;
    try {
      await api.markRead(l.id, ids: ids);
    } catch (_) {
      // Not important enough to bother the user; it is retried next time the number is opened.
    } finally {
      if (_isCurrent(scope)) _marking.remove(l.id);
    }
  }

  void _setUser(Map<String, dynamic> raw) {
    user = User.fromJson(raw);
    _prefs?.setString('cache:user', jsonEncode(raw));
  }

  void _restoreCache() {
    try {
      final l = _prefs!.getString('cache:leases');
      if (l != null) leases = [for (final x in jsonDecode(l) as List) Lease.fromJson(x as Map<String, dynamic>)];
      for (final x in leases) {
        final m = _prefs!.getString('cache:msgs:${x.id}');
        if (m == null) continue;
        messages[x.id] = [for (final y in jsonDecode(m) as List) Msg.fromJson(y as Map<String, dynamic>)];
        _seen.addAll(messages[x.id]!.map((e) => e.id));
      }
    } catch (_) {/* a bad cache only costs the instant start */}
  }

  Future<void> _clearCache() async {
    final prefs = _prefs;
    if (prefs == null) return;
    await Future.wait([for (final key in prefs.getKeys().where((k) => k.startsWith('cache:'))) prefs.remove(key)]);
  }

  Future<void> _dropSession({bool revoke = false}) async {
    if (user == null) return;
    final cookies = api.clearSession(revoke: revoke);
    final scope = session;
    user = null;
    leases = [];
    messages.clear();
    focusLease.value = null;
    _seen.clear();
    _older.clear();
    _pagedOlder.clear();
    _marking.clear();
    _pendingMessages.clear();
    _sync = null;
    offline = false;
    error = null;
    _poll?.cancel();
    if (_waiting) _stopWaiting();
    final cache = _clearCache();
    _sessionCleanup = Future.wait<void>([cookies, cache]).then<void>((_) {}, onError: (Object e) {
      if (_isCurrent(scope)) {
        _fail(e);
        notifyListeners();
      }
    });
    notifyListeners();
    await _sessionCleanup;
  }

  Future<void> login(String email, String password) async {
    await _authenticate(() => api.login(email, password));
  }

  Future<void> register({required String email, required String password, required String displayName, String? emailCode, String? invite}) async {
    await _authenticate(() async {
      if (invite != null) await api.setInvite(invite);
      return api.register(email: email, password: password, displayName: displayName, emailCode: emailCode);
    });
  }

  Future<void> _authenticate(Future<Map<String, dynamic>> Function() submit) async {
    if (user != null || _authenticating) throw const SessionChanged();
    _authenticating = true;
    final clear = Future.wait<void>([api.clearSession(revoke: true), _clearCache()]);
    final scope = session;
    try {
      await Future.wait([clear, _sessionCleanup]);
      if (!_isCurrent(scope)) throw const SessionChanged();
      final raw = await submit();
      if (!_isCurrent(scope)) throw const SessionChanged();
      _setUser(raw);
      offline = false;
      error = null;
      notifyListeners();
      await refresh();
      if (!_isCurrent(scope)) throw const SessionChanged();
      _startPolling();
    } finally {
      _authenticating = false;
    }
  }

  /// The official shop's support contact ('' = none entered; null = not loaded yet). Loaded once by 我的.
  String? supportContact;
  Future<void> loadSupport() async {
    if (supportContact != null) return;
    try {
      supportContact = await api.supportContact();
      notifyListeners();
    } catch (_) {/* the row stays hidden; tried again next time 我的 opens */}
  }

  /// Balance and profile, after buying, renewing or topping up.
  Future<void> refreshUser() async {
    if (user == null) return;
    final scope = session;
    try {
      final raw = await api.meRaw();
      if (!_isCurrent(scope) || raw == null) return;
      if (raw['id'] != user!.raw['id']) {
        await _dropSession();
        return;
      }
      _setUser(raw);
      notifyListeners();
    } catch (_) {}
  }

  Future<void> logout() => _dropSession(revoke: true);

  Future<void> refresh() => _syncLeases(full: true);

  Future<void> _syncLeases({required bool full}) async {
    if (user == null) return;
    final scope = session;
    final existing = _sync;
    if (existing != null) {
      await existing.future;
      if (!_isCurrent(scope) || !full || existing.full) return;
    }
    if (!_isCurrent(scope)) return;
    final record = (future: _loadLeases(scope, full: full), full: full);
    _sync = record;
    try {
      await record.future;
    } finally {
      if (identical(_sync, record)) _sync = null;
    }
  }

  Future<void> _loadLeases(Object scope, {required bool full}) async {
    try {
      final raw = await api.leasesRaw();
      if (!_isCurrent(scope)) return;
      final before = {for (final l in leases) l.id: l};
      leases = [for (final x in raw) Lease.fromJson(x)];
      _prefs?.setString('cache:leases', jsonEncode(raw));
      final visible = visibleLeases;
      _pendingMessages.retainAll(visible.map((l) => l.id));
      for (final l in visible) {
        final was = before[l.id];
        // The total count sees arrivals already read on the website. The unread count covers older servers.
        if (full || (l.active && (was == null || l.unread > was.unread ||
            (l.messageCount != null && l.messageCount != was.messageCount)))) {
          _pendingMessages.add(l.id);
        }
      }
      notifyListeners();

      Object? failure;
      final unseen = <Arrival>[];
      Future<void> load(Lease l) async {
        try {
          final found = await _loadMessages(l, scope, announce: !full && before.containsKey(l.id));
          if (!_isCurrent(scope)) return;
          _pendingMessages.remove(l.id);
          if (full) unseen.addAll(found.map((m) => Arrival(l, m)));
        } catch (e) {
          failure ??= e;
        }
      }

      final todo = visible.where((l) => _pendingMessages.contains(l.id)).toList();
      final batchSize = full ? 4 : 1;
      for (var i = 0; i < todo.length; i += batchSize) {
        if (!_isCurrent(scope)) return;
        await Future.wait([for (final l in todo.skip(i).take(batchSize)) load(l)]);
        if (!_isCurrent(scope)) return;
        if (full) notifyListeners();
      }
      // When returning from another app, present the newest code that is still usable.
      final usable = unseen.where((a) => DateTime.now().difference(a.msg.receivedAt.toLocal()).inMinutes < 10).toList()
        ..sort((a, b) => b.msg.receivedAt.compareTo(a.msg.receivedAt));
      if (usable.isNotEmpty) _arrivals.add(usable.first);
      final e = failure;
      if (e == null) {
        error = null;
        offline = false;
      } else {
        _fail(e);
      }
    } catch (e) {
      if (!_isCurrent(scope)) return;
      _fail(e);
    }
    if (_isCurrent(scope)) notifyListeners();
  }

  /// Returns the code messages this phone had not seen before and did not announce (the caller decides).
  Future<List<Msg>> _loadMessages(Lease l, Object scope, {required bool announce}) async {
    final (items, next) = await api.messages(l.id);
    if (!_isCurrent(scope)) return const [];
    // Until older pages were fetched, the newest page decides where "load older" continues from.
    if (!_pagedOlder.contains(l.id)) _older[l.id] = next;
    final fresh = {for (final m in items) m.id};
    // Keep older pages already loaded and demo cards; the newest page replaces its own range.
    final kept = _pagedOlder.contains(l.id)
        ? (messages[l.id] ?? const <Msg>[]).where((m) => !fresh.contains(m.id))
        : (messages[l.id] ?? const <Msg>[]).where((m) => m.id.startsWith('demo-'));
    messages[l.id] = [...kept, ...items]..sort((a, b) => b.receivedAt.compareTo(a.receivedAt));
    _prefs?.setString('cache:msgs:${l.id}', jsonEncode([for (final m in items.take(40)) m.raw]));
    final quiet = <Msg>[];
    for (final m in items.reversed) {
      if (!_seen.add(m.id) || m.code == null) continue;
      if (announce) {
        _arrivals.add(Arrival(l, m));
      } else {
        quiet.add(m);
      }
    }
    return quiet;
  }

  /// Where the next older page of each number's messages starts (null = all loaded).
  final Map<String, String?> _older = {};
  final Set<String> _pagedOlder = {};
  bool hasOlder(Lease l) => _older[l.id] != null;

  /// Fetches the next older page of [l]'s messages; returns the whole list, or null when there was nothing more.
  Future<List<Msg>?> loadOlder(Lease l) async {
    if (user == null) return null;
    final scope = session;
    final cursor = _older[l.id];
    if (cursor == null) return null;
    final (items, next) = await api.messages(l.id, cursor: cursor);
    if (!_isCurrent(scope)) return null;
    _pagedOlder.add(l.id);
    _older[l.id] = next;
    _seen.addAll(items.map((m) => m.id));
    final have = {for (final m in messages[l.id] ?? const <Msg>[]) m.id};
    messages[l.id] = [...?messages[l.id], ...items.where((m) => !have.contains(m.id))]..sort((a, b) => b.receivedAt.compareTo(a.receivedAt));
    notifyListeners();
    return messages[l.id];
  }

  /// One lease-list request per tick, with message requests only for changes or unfinished syncs.
  void _startPolling() {
    _poll?.cancel();
    if (user == null) return;
    final scope = session;
    _poll = Timer.periodic(const Duration(seconds: 6), (_) {
      if (_isCurrent(scope)) unawaited(_syncLeases(full: false));
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _background = false;
      // The balance too: a top-up made on the website meanwhile must not be refused here as "not enough".
      refreshUser();
      refresh();
      _startPolling();
    } else if (state == AppLifecycleState.paused) {
      _background = true;
      // While waiting for a code the poller keeps going (the foreground service keeps the process alive).
      if (!_waiting) _poll?.cancel();
    }
  }

  /// The user copied [l]'s number to sign up somewhere: listen for its code for [waitWindow], in the background too.
  /// The service has to start now, while the app is on screen (Android refuses to start it from the background).
  void waitForCode(Lease l) {
    if (user == null) return;
    Native.askNotify();
    Native.waitStart('+1 ${formatNational(l.national)}');
    _waitEnd?.cancel();
    _waitEnd = Timer(waitWindow, _stopWaiting);
  }

  void _stopWaiting() {
    _waitEnd?.cancel();
    _waitEnd = null;
    Native.waitStop();
    if (_background) _poll?.cancel();
  }

  void _notifyInBackground(Arrival a) {
    if (!_background || a.demo) return;
    final code = a.msg.code;
    Native.code(
      title: code == null ? a.msg.who.label : L('${a.msg.who.label} 验证码 $code', '${a.msg.who.label} code $code'),
      body: L('发至 ${formatNational(a.lease.national)}', 'To ${formatNational(a.lease.national)}'),
      code: code,
    );
    if (_waiting) _stopWaiting();
  }

  Skin skinOf(Lease l) {
    final chosen = _skins[l.id];
    // 国风 was retired (2026-11-23); a number someone had set to it falls back to its own default face.
    return chosen == null || chosen == Skin.guofeng ? defaultSkinFor(l.id) : chosen;
  }

  /// Stable per number (not by list position, which shifts every time a number is bought). The pack reveal uses it
  /// too, so the face you open is the face the number keeps.
  static Skin defaultSkinFor(String leaseId) {
    // Still eight slots, so every other number keeps the face it already had; the slot that was 国风 (retired
    // 2026-11-23) now picks one of the seven from the rest of the hash.
    const faces = [Skin.street, Skin.cloud, Skin.stars, Skin.crimson, Skin.twin, Skin.hill, Skin.silver];
    final h = leaseId.codeUnits.fold<int>(0, (a, b) => (a * 31 + b) & 0xfffffff);
    final slot = h % 8;
    return slot < faces.length ? faces[slot] : faces[(h ~/ 8) % faces.length];
  }

  void setSkin(Lease l, Skin s) {
    _skins[l.id] = s;
    _prefs?.setString('skin:${l.id}', s.name);
    notifyListeners();
  }

  /// The user's own label for a number ("注册 OpenAI 用"), kept on this device only.
  String? nickname(Lease l) => _names[l.id];

  void setNickname(Lease l, String? v) {
    final t = v?.trim() ?? '';
    if (t.isEmpty) {
      _names.remove(l.id);
      _prefs?.remove('name:${l.id}');
    } else {
      _names[l.id] = t;
      _prefs?.setString('name:${l.id}', t);
    }
    notifyListeners();
  }

  /// Services that have sent this number codes (drives the 星图 and 护照 faces).
  List<ServiceStat> servicesFor(Lease l) => servicesOf(messages[l.id] ?? const <Msg>[]);

  /// Card title: nickname, else 尾号 + last four digits — the way people already name bank cards. It must not
  /// depend on list position (that shifted every 号码 N whenever a number was bought or expired).
  String titleOf(Lease l) {
    final n = _names[l.id];
    if (n != null) return n;
    final d = l.national.replaceAll(RegExp(r'\D'), '');
    return L('尾号 ${d.length >= 4 ? d.substring(d.length - 4) : d}', 'Ending ${d.length >= 4 ? d.substring(d.length - 4) : d}');
  }

  /// Plays the arrival animation with a sample message (labelled 演示) so the effect can be seen without an SMS.
  void demoArrival(Lease l) {
    const samples = [('Discord', 'Your Discord security code is 384920', '384920'), ('Google', 'G-662190 is your Google verification code', '662190'), ('Tinder', 'Your Tinder code is 1314', '1314')];
    final s = samples[DateTime.now().second % samples.length];
    final m = Msg(id: 'demo-${DateTime.now().microsecondsSinceEpoch}', sender: '22395', body: s.$2, code: s.$3, receivedAt: DateTime.now(), readAt: null);
    _arrivals.add(Arrival(l, m, demo: true));
  }

  void insertLocal(Lease l, Msg m) {
    final list = messages[l.id] ?? [];
    if (!list.any((x) => x.id == m.id)) messages[l.id] = [m, ...list];
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    api.onSessionExpired = null;
    api.cancelRequests();
    WidgetsBinding.instance.removeObserver(this);
    _poll?.cancel();
    if (_waiting) _stopWaiting();
    _arrivals.close();
    super.dispose();
  }
}
