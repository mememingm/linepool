import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'digest.dart';
import 'models.dart';
import 'i18n.dart';
import 'native.dart';
import 'theme.dart';
import 'track.dart';

// The older faces stay in the enum only so their drawing code compiles; since 2026-11-24 nothing offers or assigns them.
enum Skin { aurora, holo, noir, city, paper, glass, gold, print, stars, passport, sky, titanium, street, cloud, guofeng, crimson, twin, hill, silver, tide, gilt, trail, eclipse, shark, gate, airmail, frost, sunlit, tempest }

/// 日蚀 is meant to become a lucky-number face; until then everyone can pick it (2026-11-24). Set to false to take it
/// out of the picker and of ordinary numbers' pack draws (lucky numbers can still draw it).
const eclipseForEveryone = true;

/// Launch period (2026-11-25): every face can be used on any number, unlocked or not. Set to false and the picker only
/// offers faces this account has opened.
const facesFreeForNow = true;

/// Face tiers, the pack's three grades (2026-11-25, second pass): 1 普通 = 涂鸦 航空信 潮汐 星轨, 2 稀有 = 斜阳 云雷 霜花,
/// 3 传说 = 字符鲨鱼 日蚀. 金门 was retired the same day. 0 = an old face that is no longer offered.
int faceTier(Skin s) => switch (s) {
      Skin.street || Skin.airmail || Skin.tide || Skin.trail => 1,
      Skin.sunlit || Skin.tempest || Skin.frost => 2,
      Skin.shark || Skin.eclipse => 3,
      _ => 0,
    };

/// Static faces: what a number gets by default (self-pick, trial numbers, numbers from before the packs drew faces).
const staticSkins = [Skin.street, Skin.airmail];
bool isAnimatedFace(Skin s) => faceTier(s) > 0 && !staticSkins.contains(s);

const _tier1 = [Skin.street, Skin.airmail, Skin.tide, Skin.trail];
const _tier2 = [Skin.sunlit, Skin.tempest, Skin.frost];

/// The faces on offer, in picker and gallery order: tier by tier.
const currentSkins = [..._tier1, ..._tier2, Skin.shark, Skin.eclipse];

/// The same rule as the pack's gold reveal: a run of three or more, or 520 / 1314 / 8888 / 6666 after the area code.
bool isLuckyNumber(String national) {
  final rest = national.length > 3 ? national.substring(3) : national;
  return RegExp(r'(\d)\1{2,}|520|1314|8888|6666').hasMatch(rest);
}

/// The face a pack reveals for this number, and the face the number wears from then on (2026-11-25: every number,
/// also self-picked, trial and older numbers, wears what this draw gives it). Stable per number. Ordinary numbers:
/// 普通 72%, 稀有 22%, 传说 6%. Lucky numbers never get a static face and have better odds on the higher tiers. 日蚀 is
/// only drawn by lucky numbers once [eclipseForEveryone] is off. The odds are not shown anywhere (blind box, fixed price).
Skin packFaceFor(String leaseId, String national) {
  final h = leaseId.codeUnits.fold<int>(7, (a, b) => (a * 131 + b) & 0x7fffffff);
  final roll = h % 100;
  final pick = (h ~/ 100) % 2;
  final lucky = isLuckyNumber(national);
  final spin = h ~/ 100;
  final tier = lucky ? (roll < 30 ? 1 : roll < 75 ? 2 : 3) : (roll < 72 ? 1 : roll < 94 ? 2 : 3);
  return switch (tier) {
    1 => lucky ? (pick == 0 ? Skin.tide : Skin.trail) : _tier1[spin % _tier1.length],
    2 => _tier2[spin % _tier2.length],
    _ => pick == 0 && (lucky || eclipseForEveryone) ? Skin.eclipse : Skin.shark,
  };
}

/// Retired faces map to the face that took their place: 鎏金 → 霜花, 金门 → 航空信 (both 2026-11-25).
String? _retired(String? name) => switch (name) { 'gilt' => 'frost', 'gate' => 'airmail', _ => name };

Map<Skin, String> get skinNames => {
  Skin.aurora: L('极光', 'Aurora'), Skin.holo: L('镭射', 'Holo'), Skin.noir: L('黑金', 'Noir'), Skin.city: L('城市', 'City'), Skin.paper: L('回执', 'Receipt'), Skin.glass: L('冰川', 'Glacier'), Skin.gold: L('金卡', 'Gold'),
  Skin.print: L('指纹', 'Print'), Skin.stars: L('星图', 'Star map'), Skin.passport: L('护照', 'Passport'), Skin.sky: L('时区', 'Time zone'), Skin.titanium: L('钛金', 'Titanium'), Skin.street: L('涂鸦', 'Graffiti'), Skin.cloud: L('云海', 'Cloud sea'), Skin.guofeng: L('国风', 'Ink'), Skin.crimson: L('赤夜', 'Crimson night'), Skin.twin: L('双生', 'Twin'), Skin.hill: L('风丘', 'Wind hill'), Skin.silver: L('银冠', 'Silver crown'),
  Skin.tide: L('潮汐', 'Tide'), Skin.gilt: L('鎏金', 'Gilt'), Skin.trail: L('星轨', 'Star trails'), Skin.eclipse: L('日蚀', 'Eclipse'), Skin.shark: L('字符鲨鱼', 'ASCII shark'), Skin.gate: L('金门', 'Golden Gate'), Skin.airmail: L('航空信', 'Airmail'), Skin.frost: L('霜花', 'Frost'), Skin.sunlit: L('斜阳', 'Low sun'), Skin.tempest: L('云雷', 'Thunderhead'),
};

/// A new SMS that carries a code, raised while the app is open.
class Arrival {
  Arrival(this.lease, this.msg, {this.demo = false, this.background = false});
  final Lease lease;
  final Msg msg;
  final bool demo;

  /// True when the app found the message while it was in the background. The notification decision is taken from
  /// this snapshot, not from the app's state when the asynchronous post finishes (the user may have returned).
  final bool background;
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
  bool leasesLoaded = false;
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
  Timer? _messageExpiry;
  SharedPreferences? _prefs;

  /// How long the app keeps listening in the background after a number is copied: long enough to request a code
  /// in another app, short enough not to drain the battery.
  static const waitWindow = Duration(minutes: 10);
  Timer? _waitEnd;
  String? _waitingLeaseId;
  bool _background = false;

  // Analytics (core/track.dart): the last real wait for a code, and the last stretch in the background, so a code
  // that arrived while the system had frozen the app can be told apart from one whose notification showed. Both
  // records are scoped: a wait only counts for its own number and window, and a miss only inside a background stretch.
  ({String leaseId, DateTime start})? _lastWait;
  ({DateTime start, DateTime end})? _lastBackground;
  DateTime? _backgroundSince;
  final Set<String> _notified = {};
  bool _drainingNative = false;
  bool get _waiting => _waitEnd?.isActive ?? false;
  ({Future<void> future, bool full})? _sync;
  final Set<String> _pendingMessages = {};

  bool get isSyncing => _sync != null;
  bool isLoadingMessages(String leaseId) => _pendingMessages.contains(leaseId) && !messages.containsKey(leaseId);

  List<Lease> get visibleLeases => leases.where((l) => l.status != 'RELEASED').toList();

  Future<void> start() async {
    WidgetsBinding.instance.addObserver(this);
    _arrivals.stream.listen(_deliverArrival);
    final scope = session;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!_isCurrent(scope)) return;
      _prefs = prefs;
      for (final k in _prefs!.getKeys().where((k) => k.startsWith('skin:'))) {
        final v = _prefs!.getString(k);
        final s = Skin.values.where((e) => e.name == _retired(v));
        if (s.isNotEmpty) _skins[k.substring(5)] = s.first;
      }
      for (final k in _prefs!.getKeys().where((k) => k.startsWith('drawn:'))) {
        final v = _prefs!.getString(k);
        final s = Skin.values.where((e) => e.name == _retired(v));
        if (s.isNotEmpty) _drawn[k.substring(6)] = s.first;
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
        _setUser(jsonDecode(cached) as Map<String, dynamic>);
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
    unawaited(Track.opened(
      cold: true,
      signedIn: user != null,
      dark: Look.dark,
      leaseCount: visibleLeases.length,
      unreadCount: visibleLeases.fold<int>(0, (sum, l) => sum + l.unread),
    ));
    unawaited(_drainNative());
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

  final Set<String> _marking = {};
  final Map<String, Set<String>> _seenLocal = {};
  final Map<String, Set<String>> _pendingReads = {};
  final Map<String, DateTime> _markRetryAt = {};

  /// Queues only the unread message IDs presented by a view in the same session.
  void markSeen(String leaseId, Iterable<Msg> displayed, {required Object scope}) {
    if (!_isCurrent(scope) || user == null) return;
    final seen = _seenLocal[leaseId];
    for (final m in displayed) {
      if (m.readAt == null && !m.isDemo && !(seen?.contains(m.id) ?? false)) {
        (_pendingReads[leaseId] ??= {}).add(m.id);
      }
    }
    final pending = _pendingReads[leaseId];
    final retryAt = _markRetryAt[leaseId];
    if (pending == null || (retryAt != null && DateTime.now().isBefore(retryAt)) || !_marking.add(leaseId)) return;
    unawaited(_flushSeen(leaseId, pending, scope));
  }

  Future<void> _flushSeen(String leaseId, Set<String> pending, Object scope) async {
    try {
      while (pending.isNotEmpty && _isCurrent(scope)) {
        final index = leases.indexWhere((lease) => lease.id == leaseId);
        if (index < 0) {
          pending.clear();
          return;
        }
        final before = leases[index];
        final ids = pending.take(200).toList();
        final updated = await api.markRead(leaseId, ids: ids);
        if (!_isCurrent(scope)) return;
        pending.removeAll(ids);
        (_seenLocal[leaseId] ??= {}).addAll(ids);
        _markRetryAt.remove(leaseId);
        // A concurrent list refresh may already have counted the read.
        final current = leases.indexOf(before);
        if (updated > 0 && current >= 0) {
          leases[current] = Lease.fromJson({...before.raw, 'unread': (before.unread - updated).clamp(0, before.unread)});
          notifyListeners();
        }
      }
    } catch (_) {
      if (_isCurrent(scope)) _markRetryAt[leaseId] = DateTime.now().add(const Duration(seconds: 30));
    } finally {
      if (_isCurrent(scope)) {
        _marking.remove(leaseId);
        if (pending.isEmpty) _pendingReads.remove(leaseId);
      }
    }
  }

  String? get _accountId => user?.raw['id']?.toString();

  void _setUser(Map<String, dynamic> raw) {
    user = User.fromJson(raw);
    Track.setAccount(_accountId);
    _prefs?.setString('cache:user', jsonEncode(raw));
  }

  void _restoreCache() {
    try {
      final l = _prefs!.getString('cache:leases');
      if (l != null) {
        leases = [for (final x in jsonDecode(l) as List) Lease.fromJson(x as Map<String, dynamic>)];
        leasesLoaded = true;
      }
      const prefix = 'cache:msgs:';
      final visibleIds = visibleLeases.map((l) => l.id).toSet();
      for (final key in _prefs!.getKeys().where((k) => k.startsWith(prefix))) {
        final leaseId = key.substring(prefix.length);
        if (!visibleIds.contains(leaseId)) {
          _prefs!.remove(key);
          continue;
        }
        final m = _prefs!.getString(key);
        if (m == null) continue;
        try {
          final rows = [for (final y in jsonDecode(m) as List) Msg.fromJson(y as Map<String, dynamic>, cached: true)];
          messages[leaseId] = rows;
          _seen.addAll(rows.map((e) => e.id));
          _writeMessageCache(leaseId, rows);
        } catch (_) {
          _prefs!.remove(key);
        }
      }
    } catch (_) {/* a bad cache only costs the instant start */}
    _expireMessageContent();
  }

  void _writeMessageCache(String leaseId, List<Msg> rows) {
    _prefs?.setString('cache:msgs:$leaseId', jsonEncode([
      for (final m in rows.where((m) => !m.isDemo).take(40)) m.toCacheJson(),
    ]));
  }

  /// Keeps open views and the persisted first page current even if a refresh is unavailable.
  void _expireMessageContent({bool rebuild = false}) {
    _messageExpiry?.cancel();
    final now = DateTime.now();
    DateTime? next;
    var changed = false;
    for (final entry in messages.entries) {
      var leaseChanged = false;
      for (final m in entry.value) {
        final deadline = m.contentExpiresAt;
        if (deadline == null || !m.hasStoredContent) continue;
        if (!deadline.isAfter(now)) {
          m.discardContent();
          leaseChanged = true;
        } else if (next == null || deadline.isBefore(next)) {
          next = deadline;
        }
      }
      if (leaseChanged) {
        changed = true;
        if (leases.any((l) => l.id == entry.key && l.status != 'RELEASED')) _writeMessageCache(entry.key, entry.value);
      }
    }
    if (next != null) {
      _messageExpiry = Timer(next.difference(DateTime.now()), () => _expireMessageContent(rebuild: true));
    }
    if (rebuild || changed) notifyListeners();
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
    leasesLoaded = false;
    Track.setAccount(null);
    leases = [];
    _messageExpiry?.cancel();
    messages.clear();
    focusLease.value = null;
    _seen.clear();
    _older.clear();
    _pagedOlder.clear();
    _marking.clear();
    _seenLocal.clear();
    _pendingReads.clear();
    _markRetryAt.clear();
    _pendingMessages.clear();
    _sync = null;
    _lastWait = null;
    _lastBackground = null;
    _notified.clear();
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
    await _authenticate(() => api.login(email, password), mode: 'login');
  }

  Future<void> emailSignIn({required String email, required String emailCode}) async {
    await _authenticate(() => api.emailSignIn(email: email, emailCode: emailCode), mode: 'email_code');
  }

  Future<void> register({required String email, required String password, required String displayName, String? emailCode, String? invite}) async {
    await _authenticate(() async {
      if (invite != null) await api.setInvite(invite);
      return api.register(email: email, password: password, displayName: displayName, emailCode: emailCode);
    }, mode: 'register');
  }

  Future<void> _authenticate(Future<Map<String, dynamic>> Function() submit, {required String mode}) async {
    if (user != null || _authenticating) throw const SessionChanged();
    _authenticating = true;
    final clear = Future.wait<void>([api.clearSession(revoke: true), _clearCache()]);
    final scope = session;
    try {
      await Future.wait([clear, _sessionCleanup]);
      if (!_isCurrent(scope)) throw const SessionChanged();
      final Map<String, dynamic> raw;
      try {
        raw = await submit();
      } on ApiError catch (e) {
        Track.event('auth_fail', {'mode': mode, 'reason': e.code});
        rethrow;
      }
      Track.event('auth_submit', {'mode': mode, 'success': true});
      if (!_isCurrent(scope)) throw const SessionChanged();
      _setUser(raw);
      leasesLoaded = false;
      leases = [];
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

  Future<void> logout() async {
    await Track.flushBeforeLogout();
    await _dropSession(revoke: true);
  }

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
      leasesLoaded = true;
      _prefs?.setString('cache:leases', jsonEncode(raw));
      final visible = visibleLeases;
      _pendingMessages.retainAll(visible.map((l) => l.id));
      for (final l in visible) {
        final was = before[l.id];
        // The total count sees arrivals already read on the website. The unread count covers older servers.
        if (full || was == null || l.unread > was.unread ||
            (l.messageCount != null && l.messageCount != was.messageCount)) {
          _pendingMessages.add(l.id);
        }
      }
      notifyListeners();

      Object? failure;
      final unseen = <Arrival>[];
      final firstLeaseId = visible.isNotEmpty ? visible.first.id : null;
      Future<void> load(Lease l) async {
        try {
          final found = await _loadMessages(l, scope, announce: !full && before.containsKey(l.id));
          if (!_isCurrent(scope)) return;
          _pendingMessages.remove(l.id);
          if (full) {
            unseen.addAll(found.map((m) => Arrival(l, m)));
            if (l.id == firstLeaseId) notifyListeners();
          }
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
      final usable = unseen.where((a) => a.msg.code != null && DateTime.now().difference(a.msg.receivedAt.toLocal()).inMinutes < 10).toList()
        ..sort((a, b) => b.msg.receivedAt.compareTo(a.msg.receivedAt));
      if (usable.isNotEmpty) _arrivals.add(usable.first);
      if (full) {
        final visibleIds = visible.map((l) => l.id).toSet();
        _seenLocal.removeWhere((id, _) => !visibleIds.contains(id));
        _markRetryAt.removeWhere((id, _) => !visibleIds.contains(id));
        final prefs = _prefs;
        if (prefs != null) {
          const prefix = 'cache:msgs:';
          await Future.wait([
            for (final key in prefs.getKeys())
              if (key.startsWith(prefix) && !visibleIds.contains(key.substring(prefix.length))) prefs.remove(key),
          ]);
          if (!_isCurrent(scope)) return;
        }
      }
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
    final paged = _pagedOlder.contains(l.id);
    if (!paged) _older[l.id] = next;
    final fresh = paged ? {for (final m in items) m.id} : null;
    // Keep older pages already loaded and demo cards; the newest page replaces its own range.
    final merged = <Msg>[];
    for (final m in messages[l.id] ?? const <Msg>[]) {
      final demo = m.isDemo;
      if (!demo && (fresh == null || fresh.contains(m.id))) continue;
      if (!demo && m.contentExpiresAt == null) m.discardContent();
      merged.add(m);
    }
    messages[l.id] = merged..addAll(items)..sort((a, b) => b.receivedAt.compareTo(a.receivedAt));
    _writeMessageCache(l.id, items);
    _expireMessageContent();
    final quiet = <Msg>[];
    for (final m in items.reversed) {
      if (!_seen.add(m.id) || m.code == null) continue;
      _trackCode(l, m);
      // A full refresh only presents its newest code, but any new code for the waiting number ends its wait.
      if (_waitingLeaseId == l.id) _stopWaiting();
      if (announce) {
        _arrivals.add(Arrival(l, m, background: _background));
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
    final fresh = {for (final m in items) m.id};
    messages[l.id] = [
      for (final m in messages[l.id] ?? const <Msg>[]) if (!fresh.contains(m.id)) m,
      ...items,
    ]..sort((a, b) => b.receivedAt.compareTo(a.receivedAt));
    _expireMessageContent();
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
      final since = _backgroundSince;
      if (_background && since != null) {
        _lastBackground = (start: since, end: DateTime.now());
        unawaited(Track.opened(
          cold: false,
          signedIn: user != null,
          dark: Look.dark,
          leaseCount: visibleLeases.length,
          unreadCount: visibleLeases.fold<int>(0, (sum, l) => sum + l.unread),
        ));
      }
      _backgroundSince = null;
      _background = false;
      // Refresh notification/battery health in case the user just toggled system settings.
      unawaited(Track.refreshHealth());
      // Copies made from a notification while the process was gone wait on the phone until now.
      unawaited(_drainNative());
      _expireMessageContent(rebuild: true);
      // The balance too: a top-up made on the website meanwhile must not be refused here as "not enough".
      refreshUser();
      refresh();
      _startPolling();
    } else if (state == AppLifecycleState.paused) {
      if (!_background) {
        _backgroundSince = DateTime.now();
        Track.backgrounded();
      }
      _background = true;
      // While waiting for a code the poller keeps going (the foreground service keeps the process alive).
      if (!_waiting) _poll?.cancel();
    }
  }

  /// Guides the user to enable notifications: first requests the Android 13+ runtime dialog once;
  /// if already asked (or Android < 13 / OEM disabled), jumps straight to this app's system notification settings.
  Future<void> requestNotifyPermission() async {
    final prefs = _prefs;
    final alreadyAsked = prefs?.getBool('askedNotify') == true;
    if (!alreadyAsked) {
      await prefs?.setBool('askedNotify', true);
      final asked = await Native.askNotify();
      Track.event('permission_prompt', {'kind': 'notify', 'asked': asked});
      if (asked) {
        Future.delayed(const Duration(milliseconds: 600), () => unawaited(Track.refreshHealth()));
        return;
      }
    }
    final opened = await Native.openNotifySettings();
    Track.event('permission_prompt', {'kind': 'notify_settings', 'asked': opened});
  }

  /// Opens Android's battery-exemption prompt so OEM ROMs don't freeze background code polling.
  Future<void> requestBackgroundPermission() async {
    await _prefs?.setBool('askedBackground', true);
    final asked = await Native.askBackground();
    Track.event('permission_prompt', {'kind': 'battery', 'asked': asked});
  }

  /// The user copied [l]'s number to sign up somewhere: listen for its code for [waitWindow], in the background too.
  /// The service has to start now, while the app is on screen (Android refuses to start it from the background).
  /// [demo] starts the same service for a sample code but is not a real wait: it never scopes codes or misses.
  void waitForCode(Lease l, {bool demo = false}) {
    if (user == null) return;
    final prefs = _prefs;
    if (prefs != null && prefs.getBool('askedNotify') != true) {
      prefs.setBool('askedNotify', true);
      unawaited(Native.askNotify().then((asked) {
        Track.event('permission_prompt', {'kind': 'notify', 'asked': asked});
      }));
    } else {
      unawaited(Native.askNotify());
    }
    if (prefs != null && prefs.getBool('askedBackground') != true) {
      prefs.setBool('askedBackground', true);
      unawaited(Native.askBackground().then((asked) {
        Track.event('permission_prompt', {'kind': 'battery', 'asked': asked});
      }));
    }
    Native.waitStart(
      '+1 ${formatNational(l.national)}',
      title: L('等验证码中', 'Waiting for a code'),
      channelName: L('等验证码', 'Waiting for codes'),
    );
    _waitEnd?.cancel();
    _waitingLeaseId = l.id;
    _waitEnd = Timer(waitWindow, _stopWaiting);
    if (!demo) _lastWait = (leaseId: l.id, start: DateTime.now());
    Track.event('wait_start', {'lease_id': l.id, 'notify': Track.notifyOn, 'battery': Track.batteryExempt, 'demo': demo});
  }

  /// Copies [l]'s number, then waits for its code. Only a clipboard write the phone accepted is the user's action:
  /// it is what starts the wait and the only case that records `number_copy`.
  Future<bool> copyNumber(Lease l, {String from = 'unknown'}) async {
    try {
      await Clipboard.setData(ClipboardData(text: l.number));
    } catch (_) {
      return false;
    }
    Track.event('number_copy', {'kind': 'number', 'lease_id': l.id, 'from': from});
    waitForCode(l);
    return true;
  }

  void _stopWaiting() {
    _waitEnd?.cancel();
    _waitEnd = null;
    _waitingLeaseId = null;
    Native.waitStop();
    if (_background) _poll?.cancel();
  }

  /// A code found while the app was in the background: ask Android to post it and record what Android actually did.
  /// Called from the background snapshot on [Arrival]; a refused post is reported with its outcome and, during a real
  /// wait, counts as the miss it is. Each message is attempted once.
  Future<void> _deliverArrival(Arrival a) async {
    if (!a.background) return;
    final code = a.msg.code;
    if (code == null) return;
    if (!_notified.add(a.msg.id)) return;
    final waiting = !a.demo && _inWait(a.lease, a.msg);
    // Laid out like the phone's own code notifications (2026-11-26): who sent it on top, the code alone underneath,
    // and which of your numbers it went to as small print in the header ("发至 202…" read as part of the message).
    final tail = a.lease.national.length >= 4 ? a.lease.national.substring(a.lease.national.length - 4) : a.lease.national;
    final post = await Native.code(
      title: a.msg.who.label,
      body: code,
      sub: L('尾号 $tail${a.demo ? ' · 演示' : ''}', 'ending $tail${a.demo ? ' · demo' : ''}'),
      copyLabel: L('复制', 'Copy'),
      code: code,
      demo: a.demo,
      account: _accountId,
    );
    Track.event('notify_shown', {
      'posted': post.posted,
      'outcome': post.outcome,
      'delay_s': _late(a.msg.receivedAt),
      'demo': a.demo,
      'waiting': waiting,
      'battery': Track.batteryExempt,
    });
    if (!post.posted && waiting) {
      Track.event('notify_missed', {
        'delay_s': _late(a.msg.receivedAt),
        'waiting': true,
        'scoped': true,
        'outcome': post.outcome,
        'battery': Track.batteryExempt,
      });
    }
  }

  /// Seconds between a message's arrival on the server and now (never negative; phone clocks drift).
  static int _late(DateTime receivedAt) => math.max(0, DateTime.now().difference(receivedAt).inSeconds);

  /// Whether [m] belongs to the last real wait: its own number and a time inside that wait's window. The small
  /// slack before the start covers phone/server clock drift; nothing outside it counts as that wait.
  bool _inWait(Lease l, Msg m) {
    final wait = _lastWait;
    if (wait == null || wait.leaseId != l.id) return false;
    final at = m.receivedAt;
    return !at.isBefore(wait.start.subtract(const Duration(seconds: 30))) && at.difference(wait.start) <= waitWindow;
  }

  /// A real code this phone sees for the first time: one funnel arrival per code, and the code that arrived during
  /// the last background stretch for the waiting number without a notification (the app was frozen, found on return).
  void _trackCode(Lease l, Msg m) {
    final at = m.receivedAt;
    final wait = _lastWait;
    final inWait = _inWait(l, m);
    // A first full load also returns the newest page of old codes. Only a code that just arrived is a funnel arrival;
    // anything older was already received before this app could observe it.
    if (!at.isBefore(DateTime.now().subtract(waitWindow))) {
      final svc = m.who.label.toLowerCase().replaceAll(RegExp(r'[^a-z0-9_]+'), '_').replaceAll(RegExp(r'^_|_$'), '');
      Track.event('code_arrive', {
        'lease_id': l.id,
        'fg': !_background,
        if (svc.isNotEmpty) 'service': svc.length > 24 ? svc.substring(0, 24) : svc,
        if (inWait && wait != null) 'waited_s': math.max(0, at.difference(wait.start).inSeconds),
        if (inWait) 'seen_after_s': _late(at),
      });
    }
    final gone = _lastBackground;
    if (!inWait || _background || gone == null || _notified.contains(m.id)) return;
    if (at.isBefore(gone.start) || !at.isBefore(gone.end)) return;
    Track.event('notify_missed', {
      'delay_s': _late(at),
      'waiting': true,
      'scoped': true,
      'outcome': 'not_posted',
      'battery': Track.batteryExempt,
    });
  }

  /// Hands over copies made by Android while no Flutter engine was alive. Each stays tied to the account whose
  /// notification it came from, so it can only upload with that account's session; a row is dropped from the phone
  /// only after [Track.eventAt] wrote it to the analytics queue.
  Future<void> _drainNative() async {
    if (_drainingNative) return;
    _drainingNative = true;
    try {
      final acked = <String>[];
      for (final e in await Native.nativeEvents()) {
        final id = e['id'];
        if (id is! String) continue;
        final name = e['name'];
        final account = e['account'];
        final at = e['at'];
        if (name is! String || account is! String || account.isEmpty || at is! int) {
          acked.add(id); // malformed: it can never become an event
          continue;
        }
        final props = e['props'] is Map ? (e['props'] as Map).cast<String, Object?>() : const <String, Object?>{};
        try {
          await Track.eventAt(name, props, DateTime.fromMillisecondsSinceEpoch(at), accountId: account);
          acked.add(id);
        } catch (_) {
          // Leave it for the next drain.
        }
      }
      if (acked.isNotEmpty) await Native.ackEvents(acked);
    } catch (_) {
      // Analytics only; no screen depends on it.
    } finally {
      _drainingNative = false;
    }
  }

  Skin skinOf(Lease l) {
    final chosen = _skins[l.id];
    // A face that is no longer offered (or no longer free and not unlocked) falls back to the number's own face.
    if (chosen != null && currentSkins.contains(chosen) && canUseFace(chosen)) return chosen;
    return _drawn[l.id] ?? packFaceFor(l.id, l.national);
  }

  /// Static, stable per number; only for a reveal that has no number id yet.
  static Skin defaultSkinFor(String key) {
    final h = key.codeUnits.fold<int>(0, (a, b) => (a * 31 + b) & 0xfffffff);
    return staticSkins[h % staticSkins.length];
  }

  void setSkin(Lease l, Skin s) {
    if (_skins[l.id] != s) Track.event('face_set', {'face': s.name});
    _skins[l.id] = s;
    _prefs?.setString('skin:${l.id}', s.name);
    notifyListeners();
  }

  /// Faces drawn by pack reveals, per number; the number keeps the face it was opened with.
  final Map<String, Skin> _drawn = {};

  /// Faces this account has opened, kept on this phone (keyed by email, so another account on the same phone
  /// starts its own collection).
  final Set<Skin> _unlocked = {};
  String? _unlockedFor;

  String get _unlockKey => 'faces:${user?.email ?? ''}';

  void _loadUnlocked() {
    final key = _unlockKey;
    if (_unlockedFor == key) return;
    _unlockedFor = key;
    _unlocked
      ..clear()
      ..addAll((_prefs?.getStringList(key) ?? const <String>[]).map((n) => Skin.values.where((e) => e.name == _retired(n))).expand((e) => e));
  }

  /// What the gallery shows: faces opened from packs, plus the faces this account's numbers wear by default.
  Set<Skin> get unlockedFaces {
    _loadUnlocked();
    return {
      ..._unlocked,
      for (final l in leases) _drawn[l.id] ?? packFaceFor(l.id, l.national),
    };
  }

  bool canUseFace(Skin s) => facesFreeForNow || unlockedFaces.contains(s);

  /// Called when a pack reveals [leaseId]: records its face and unlocks it. Returns true when the face is new to
  /// this account.
  bool recordPackFace(String leaseId, Skin s) {
    final isNew = !unlockedFaces.contains(s);
    _drawn[leaseId] = s;
    _prefs?.setString('drawn:$leaseId', s.name);
    _unlocked.add(s);
    _prefs?.setStringList(_unlockKey, _unlocked.map((e) => e.name).toList());
    notifyListeners();
    return isNew;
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
  /// [later]: the sample arrives after 5 s, so it can be seen with the app in the background (system notification).
  void demoArrival(Lease l, {bool later = false}) {
    if (later) {
      // Like a real code: the waiting service keeps the app alive in the background, so the notification can show.
      waitForCode(l, demo: true);
      Timer(const Duration(seconds: 5), () => demoArrival(l));
      return;
    }
    const samples = [('Discord', 'Your Discord security code is 384920', '384920'), ('Google', 'G-662190 is your Google verification code', '662190'), ('Tinder', 'Your Tinder code is 1314', '1314')];
    final s = samples[DateTime.now().second % samples.length];
    final m = Msg(id: 'demo-${DateTime.now().microsecondsSinceEpoch}', sender: '22395', body: s.$2, code: s.$3, receivedAt: DateTime.now(), readAt: null);
    _arrivals.add(Arrival(l, m, demo: true, background: _background));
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
    _messageExpiry?.cancel();
    if (_waiting) _stopWaiting();
    _arrivals.close();
    super.dispose();
  }
}
