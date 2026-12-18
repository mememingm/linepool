import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/areas.dart';
import '../core/native.dart';
import '../core/sender.dart';
import 'dx_api.dart';
import 'dx_track.dart';
import 'i18n.dart';
import 'motion.dart';
import 'sky.dart';

enum DxTier { recvOnly, smsBoth, mms, mmsVoice, voice }
enum DxMsgStatus { glidingPending, sending, sent, delivered, uncertain, failed }
enum DxMsgKind { text, mmsPhoto, voiceNote }

DxTier dxTierFromCode(String? code) => switch (code?.toUpperCase()) {
  'VOICE' => DxTier.voice,
  'MMS_VOICE' => DxTier.mmsVoice,
  'MMS' => DxTier.mms,
  'SEND' => DxTier.smsBoth,
  _ => DxTier.recvOnly,
};

String dxCodeFromTier(DxTier tier) => switch (tier) {
  DxTier.voice => 'VOICE',
  DxTier.mmsVoice => 'MMS_VOICE',
  DxTier.mms => 'MMS',
  DxTier.smsBoth => 'SEND',
  DxTier.recvOnly => 'RECEIVE',
};

class DxMessage {
  DxMessage({
    required this.id, required this.isOut, required this.text, required this.time, this.at,
    this.status = DxMsgStatus.sent, this.kind = DxMsgKind.text, this.mediaId, this.mediaLabel, this.mediaUrl, this.mmsSubject, this.voiceDuration, this.mediaType, this.mediaUrls = const [],
    this.idempotencyKey, this.retrySameKey = false, this.isUncertain = false, this.errorText, this.readAt, this.pendingUntil,
  });
  String id, time;
  final bool isOut;
  final String text;
  final DateTime? at;
  DxMsgStatus status;
  final DxMsgKind kind;
  final String? mediaId, mediaLabel, mediaUrl, mmsSubject, voiceDuration, mediaType;
  final List<String> mediaUrls;
  String? idempotencyKey, errorText;
  bool retrySameKey, isUncertain;
  DateTime? readAt, pendingUntil;
}

class DxThread {
  DxThread({
    required this.id, required this.leaseId, required this.nameZh, required this.nameEn, required this.peer,
    required this.timeZh, required this.timeEn, required this.contextZh, required this.contextEn,
    required this.messages, this.lastAt, this.lastPreview, this.lastDirection = 'IN', this.lastStatus,
    this.unread = false, this.unreadCount = 0, this.stopped = false, this.canReply = true, this.loadedFull = false,
  });
  final String id, leaseId, peer, contextZh, contextEn;
  String nameZh, nameEn, timeZh, timeEn, lastDirection;
  final List<DxMessage> messages;
  DateTime? lastAt;
  String? lastPreview, lastStatus;
  bool unread, stopped, canReply, loadedFull;
  int unreadCount;
  String name(bool zh) => zh ? nameZh : nameEn;
  String time(bool zh) => zh ? timeZh : timeEn;
  String contextLabel(bool zh) => zh ? contextZh : contextEn;
  String get displayPeer => dxFormatUsPhone(peer);
  bool get lastIsFailed => messages.isNotEmpty
      ? (messages.last.isOut && messages.last.status == DxMsgStatus.failed)
      : (lastDirection == 'OUT' && (lastStatus == 'FAILED' || lastStatus == 'UNDELIVERABLE'));
  String preview({bool zh = true}) {
    if (messages.isNotEmpty) {
      final last = messages.last;
      final clean = last.text.trim();
      if (clean.isNotEmpty) return clean;
      if (last.kind == DxMsgKind.voiceNote) return zh ? '[语音]' : '[Voice]';
      if (last.kind == DxMsgKind.mmsPhoto) return zh ? '[图片]' : '[Photo]';
    }
    return (lastPreview ?? '').trim();
  }
  String get previewText => preview(zh: true);
}

class DxCodeItem {
  const DxCodeItem({required this.id, required this.sender, required this.body, required this.time, this.at, this.code, this.read = true});
  final String id, sender, body, time;
  final DateTime? at;
  final String? code;
  final bool read;
}

class DxLiveOtp {
  DxLiveOtp({required this.id, required this.sender, required this.code, required this.agoZh, required this.agoEn, this.receivedAt, this.copied = false});
  final String id, sender, code;
  String agoZh, agoEn;
  final DateTime? receivedAt;
  bool copied;
}

class DxOrderRecord {
  const DxOrderRecord({required this.id, required this.number, required this.tier, required this.amountUsd, required this.timeZh, required this.timeEn, this.kind = 'RENT', this.status = 'COMPLETED', this.planDays});
  final String id, number, timeZh, timeEn, kind, status;
  final DxTier tier;
  final double amountUsd;
  final int? planDays;
}

class DxWalletTx {
  const DxWalletTx({required this.id, required this.titleZh, required this.titleEn, required this.subtitle, required this.deltaUsd, required this.timeZh, required this.timeEn, required this.kind});
  final String id, titleZh, titleEn, subtitle, timeZh, timeEn, kind;
  final double deltaUsd;
}

class DxLine {
  DxLine({
    required this.id, required this.tail, required this.full, required this.e164, required this.city,
    required this.tier, required this.daysLeft, required this.daysTotal, required this.quotaRem, required this.quotaTotal,
    required this.threads, required this.codes, this.otp, this.status = 'ACTIVE', this.renewable = true, this.canSendNow, this.expiresAt,
    this.leaseSource = 'PURCHASE', this.mmsEnabledOverride, this.mmsAudioEnabledOverride, this.voiceEnabledOverride,
  });
  final String id, tail, full, e164, city, status, leaseSource;
  final DxTier tier;
  final int daysLeft, daysTotal, quotaTotal;
  int quotaRem;
  final List<DxThread> threads;
  final List<DxCodeItem> codes;
  DxLiveOtp? otp;
  final bool renewable;
  final bool? mmsEnabledOverride, mmsAudioEnabledOverride, voiceEnabledOverride;
  bool? canSendNow;
  final DateTime? expiresAt;
  bool get isHosted => leaseSource == 'USIMBOX_HOSTING';
  bool get isRecvOnly => tier == DxTier.recvOnly;
  bool get canSend => !isRecvOnly && (canSendNow ?? (status == 'ACTIVE'));
  bool get canMms => (mmsEnabledOverride ?? (tier == DxTier.mms || tier == DxTier.mmsVoice || tier == DxTier.voice)) && canSend;
  bool get canMmsVoice => (mmsAudioEnabledOverride ?? (tier == DxTier.mmsVoice || tier == DxTier.voice)) && canSend;
  bool get canVoiceCall => (voiceEnabledOverride ?? (tier == DxTier.voice)) && status == 'ACTIVE' && (expiresAt?.isAfter(DateTime.now()) ?? true);
  bool get isExpiring => daysLeft <= 5;
}

/// Unified Duplex App Store (Live Backend Mode + 120Hz isolated sky & 6-slice notifiers).
class DxStore extends ChangeNotifier with WidgetsBindingObserver {
  DxStore({DxApi? api}) : api = api ?? DxApi() {
    final h = _computeEffectiveHour();
    skyHourNotifier = ValueNotifier<double>(h);
    skyPaletteNotifier = ValueNotifier<SkyPalette>(SkyPalette.forHour(h));
    this.api.onSessionExpired = () { if (user != null) unawaited(_handleSessionExpired()); };
    _clockTimer = Timer.periodic(const Duration(minutes: 1), (_) {
      if (_disposed || _background) return;
      if (_overrideHour == null && !lockDusk) _syncSkyNotifiers();
      _refreshRelativeTimestamps();
    });
  }

  final DxApi api;
  static const _kSkyHour = 'duplex_custom_sky_hour', _kLockDusk = 'duplex_lock_dusk', _kSkyStyle = 'duplex_sky_style',
      _kLangZh = 'duplex_lang_zh', _kAiSemiAuto = 'duplex_ai_semi_auto_opt_in', _kCacheUser = 'duplex_cache_user',
      _kCacheLeases = 'duplex_cache_leases', _kCacheAiSummaries = 'duplex_cache_ai_summaries_v1',
      _kLastActiveLineId = 'duplex_last_active_line_id', _kDrafts = 'duplex_drafts_v1', _kDraftsOwnerId = 'duplex_drafts_owner_id',
      _kCatalogCacheTtl = Duration(seconds: 30), _lZh = DxL(true), _lEn = DxL(false);
  static final _reNonDigit = RegExp(r'\D'), _reWhitespace = RegExp(r'\s+'), _reSixDigits = RegExp(r'^\d{6}$');

  late final ValueNotifier<double> skyHourNotifier;
  late final ValueNotifier<SkyPalette> skyPaletteNotifier;
  final skyStyleNotifier = ValueNotifier<int>(0), skySpeedNotifier = ValueNotifier<double>(1.0),
      skyInteractiveNotifier = ValueNotifier<bool>(false), shellVersion = ValueNotifier<int>(0),
      inboxVersion = ValueNotifier<int>(0), linesVersion = ValueNotifier<int>(0),
      walletVersion = ValueNotifier<int>(0), activeThreadVersion = ValueNotifier<int>(0);
  final lastStripeCheckResult = ValueNotifier<DxRechargeOrderDto?>(null);

  String _fpUser = '', _fpPoints = '', _fpOrders = '', _fpLeases = '';
  final Map<String, String> _fpLineThreads = {}, _fpLineInbound = {}, _fpThreadDetail = {},
      _lastLeaseMsgSig = {}, _lastSyncedOpenThreadSummary = {}, _contactRemarks = {}, _drafts = {};
  final Set<String> _lineInboundSynced = {}, _lineThreadsSynced = {}, _prefetchingThreadKeys = {},
      _deliveredShimmerEligibleIds = {}, _deliveredShimmerPlayedIds = {}, _copiedOtpIds = {};
  bool isLineThreadsSynced(String leaseId) => _lineThreadsSynced.contains(leaseId);
  final Map<String, Timer> _pendingSendTimers = {};
  final Map<String, (String, String)> _prevThreadTimes = {};
  final Map<String, DxMsgStatus> _knownOutboundStatus = {};
  final Map<String, DateTime> _sentTransitionAt = {};
  final Map<String, DxCopilotSummaryDto> _copilotSummaries = {};
  final Map<String, ({String? latestInboundId, int lastAtMs, int savedAtMs})> _copilotSummaryMeta = {};
  final Map<String, Future<DxCopilotSummaryDto>> _inflightSummaries = {};
  final List<DxThread> _aiPrefetchQueue = [];
  final Set<String> _aiPrefetchQueuedKeys = {};
  final Map<String, DateTime> _aiPrefetchFailedAt = {};
  int _aiPrefetchActiveCount = 0;
  final Map<String, DxCopilotSummaryDto> _copilotVisionByMsg = {};
  final Map<String, List<DxCopilotSuggestedReplyDto>> _visionQuickReplies = {};
  final Map<String, DxCopilotCallBriefDto> _copilotCallBriefs = {};
  final Map<String, List<DxBatchJobDto>> _batchJobsByLease = {};
  DxCopilotCallBriefDto? activeCallBrief;
  String? activeCallBriefLeaseId;
  String? activeCallBriefPeer;
  String? pendingPostCallFollowUpKey;
  final Map<String, (List<DxCatalogNumberDto>, DateTime)> _cachedNumbers = {};
  final Map<String, Future<List<DxCatalogNumberDto>>> _inflightNumbers = {};

  Future<void>? _refreshInFlight;
  bool _refreshQueued = false, _refreshQueuedForceAccount = false, _skyDialOpen = false, _disposed = false, _started = false, _background = false, _checkingPendingStripe = false, _topupSheetOpen = false;
  DateTime? _lastAccountFetchAt, _cachedAreasAt;
  List<DxAreaStockDto>? _cachedAreas;
  Timer? _cacheWriteTimer, _clockTimer, _pollTimer;
  String? _pendingCacheUserJson, _pendingCacheLeasesJson, _pendingCacheAiSummariesJson, _pendingCacheDraftsJson,
      _savedActiveLineId, _draftsOwnerId, _pendingSelectLeaseId, _pendingStripeOrderId, lastError, supportContact;
  (String, String)? _activeOpenThread;
  Duration? _pollInterval;
  DxUserDto? user;
  bool leasesVerified = false;
  SharedPreferences? _prefs;
  double? _overrideHour;

  bool booting = true, syncing = false, offline = false, zh = true, lockDusk = false, fastClouds = false, batteryExempt = false, renewDismissed = false, aiSemiAuto = false;
  double balanceCash = 0.0, balanceBonus = 0.0;
  int activeLineIdx = 0, topTab = 0, navTab = 0, filterIdx = 0;

  final List<DxOrderRecord> orders = [];
  final List<DxWalletTx> walletHistory = [];
  final List<DxLine> lines = [];

  double get balanceTotal => balanceCash + balanceBonus;
  int get orderCount => orders.length;
  bool get needsAuth => !booting && user == null;
  DxL get l => zh ? _lZh : _lEn;
  DxLine? get activeLineOrNull => lines.isEmpty ? null : lines[activeLineIdx.clamp(0, lines.length - 1)];
  DxLine get activeLine => activeLineOrNull!;
  DxLine? lineForLease(String leaseId) => lines.where((line) => line.id == leaseId).firstOrNull;
  double get effectiveHour => skyHourNotifier.value;
  bool get isFollowingLiveTime => !lockDusk && _overrideHour == null;
  SkyPalette get skyPalette => skyPaletteNotifier.value;
  String get skyMood => SkyPalette.moodLabel(effectiveHour, zh: zh);
  int get skyStyle => skyStyleNotifier.value;
  String get formattedSkyClock {
    final h = ((effectiveHour % 24) + 24) % 24;
    return '${h.floor().toString().padLeft(2, '0')}:${((h - h.floor()) * 60).floor().toString().padLeft(2, '0')}';
  }
  String get accountBadge => user == null ? '' : (user!.publicNo.isNotEmpty ? '${user!.publicNo} · ${user!.email}' : user!.email);
  String get userDisplayName => user?.displayName ?? '';
  String get userEmail => user?.email ?? '';
  String get userPublicNo => user?.publicNo ?? '';
  bool get isTeamMember => user?.isTeamMember == true;
  String get teamName => (user?.teamName ?? '').trim();
  bool get _hasInboxBadge => lines.any((ln) => ln.threads.any((t) => t.unread) || (ln.otp != null && !ln.otp!.copied));
  bool get _hasExpiringLine => lines.any((ln) => ln.isExpiring);

  String _fp<T>(Object head, Iterable<T> items, String Function(T) row) {
    final b = StringBuffer()..write(zh ? '1|' : '0|')..write(head);
    for (final x in items) { b..write(';')..write(row(x)); }
    return b.toString();
  }

  String? _errFromCode(String? code) => code == null ? null : dxErrorText(DxApiError(0, code, code), zh: zh);

  void _emit({bool shell = false, bool inbox = false, bool lines = false, bool wallet = false, bool thread = false, bool all = false, bool legacy = true}) {
    if (_disposed) return;
    final s = all || shell, i = all || inbox, l = all || lines, w = all || wallet, t = all || thread;
    if (!s && !i && !l && !w && !t) return;
    if (s) shellVersion.value++;
    if (i) inboxVersion.value++;
    if (l) linesVersion.value++;
    if (w) walletVersion.value++;
    if (t) activeThreadVersion.value++;
    if (legacy) notifyListeners();
  }

  void _clearFingerprints() {
    _fpUser = _fpPoints = _fpOrders = _fpLeases = '';
    _fpLineThreads.clear(); _fpLineInbound.clear(); _fpThreadDetail.clear();
    _lastAccountFetchAt = null; _lastLeaseMsgSig.clear(); _lineInboundSynced.clear(); _lineThreadsSynced.clear(); _lastSyncedOpenThreadSummary.clear();
  }

  void _scheduleCacheWrite({String? userJson, String? leasesJson, String? aiSummariesJson, String? draftsJson}) {
    if (userJson != null) _pendingCacheUserJson = userJson;
    if (leasesJson != null) _pendingCacheLeasesJson = leasesJson;
    if (aiSummariesJson != null) _pendingCacheAiSummariesJson = aiSummariesJson;
    if (draftsJson != null) _pendingCacheDraftsJson = draftsJson;
    _cacheWriteTimer?.cancel();
    _cacheWriteTimer = Timer(const Duration(milliseconds: 1200), _flushCacheWrites);
  }

  void _flushCacheWrites() {
    _cacheWriteTimer?.cancel(); _cacheWriteTimer = null;
    final prefs = _prefs;
    if (_disposed || prefs == null) return;
    if (_pendingCacheUserJson case final u?) { _pendingCacheUserJson = null; prefs.setString(_kCacheUser, u); }
    if (_pendingCacheLeasesJson case final l?) { _pendingCacheLeasesJson = null; prefs.setString(_kCacheLeases, l); }
    if (_pendingCacheAiSummariesJson case final a?) { _pendingCacheAiSummariesJson = null; prefs.setString(_kCacheAiSummaries, a); }
    if (_pendingCacheDraftsJson case final d?) { _pendingCacheDraftsJson = null; prefs.setString(_kDrafts, d); }
  }

  String draftKeyForThread(String leaseId, String peer) => '$leaseId:$peer';
  String? draftForThread(DxThread th) => _drafts[draftKeyForThread(th.leaseId, th.peer)];
  String? draftForKey(String key) => _drafts[key];

  void saveDraft(String key, String text, {bool notifyInbox = true}) {
    final clean = text.trim().isEmpty ? '' : (text.length > 2000 ? text.substring(0, 2000) : text);
    final prev = _drafts[key] ?? '';
    if (prev == clean) return;
    if (clean.isEmpty) {
      _drafts.remove(key);
    } else {
      _drafts.remove(key);
      _drafts[key] = clean;
      while (_drafts.length > 40) {
        _drafts.remove(_drafts.keys.first);
      }
      if (user != null && _draftsOwnerId != user!.id) {
        _draftsOwnerId = user!.id;
        _prefs?.setString(_kDraftsOwnerId, user!.id);
      }
    }
    _scheduleCacheWrite(draftsJson: jsonEncode(_drafts));
    if (notifyInbox) _emit(inbox: true, legacy: false);
  }

  void clearDraft(String key, {bool notifyInbox = true}) => saveDraft(key, '', notifyInbox: notifyInbox);

  Future<void> _clearDraftStorage() async {
    _drafts.clear();
    _pendingCacheDraftsJson = null;
    _savedActiveLineId = null;
    _draftsOwnerId = null;
    try {
      await _prefs?.remove(_kDrafts);
      await _prefs?.remove(_kDraftsOwnerId);
      await _prefs?.remove(_kLastActiveLineId);
    } catch (_) {}
  }

  void _refreshRelativeTimestamps() {
    final otp = activeLineOrNull?.otp, at = otp?.receivedAt;
    if (otp == null || at == null) return;
    final nZh = _formatAgo(at, zh: true), nEn = _formatAgo(at, zh: false);
    if (otp.agoZh != nZh || otp.agoEn != nEn) { otp..agoZh = nZh..agoEn = nEn; _emit(inbox: true, legacy: false); }
  }

  void setSkyDialOpen(bool open) {
    if (_skyDialOpen == open) return;
    _skyDialOpen = open; skyInteractiveNotifier.value = open; _syncSkySpeed();
  }
  void _syncSkySpeed() => skySpeedNotifier.value = _skyDialOpen ? 2.2 : (fastClouds ? 4.0 : 1.0);

  // ==========================================================================
  // Boot & Session Lifecycle
  // ==========================================================================

  Future<void> start() async {
    if (_started) return;
    _started = true;
    WidgetsBinding.instance.addObserver(this);
    try {
      _prefs = await SharedPreferences.getInstance();
      if (_disposed) return;
      _loadPrefsSync();
      await api.init();
      if (_disposed) return;
      api.setAnalyticsHeaders(lang: zh ? 'zh' : 'en');
      unawaited(DxTrack.instance.init(api: api, langProvider: () => zh ? 'zh' : 'en').then((_) {
        if (!_disposed) DxTrack.instance.onAppOpen(batteryExempt: batteryExempt);
      }));
      final hasCookie = await api.hasSession();
      if (_disposed) return;
      if (hasCookie) _restoreLiveCache();
      booting = false;
      _emit(all: true);
      if (hasCookie) unawaited(_revalidateSession());
    } catch (e) {
      if (_disposed) return;
      lastError = dxErrorText(e, zh: zh); booting = false; _emit(all: true);
    }
  }

  Future<void> _revalidateSession() async {
    final scope = api.session;
    try {
      final me = await api.me();
      if (_disposed || scope != api.session) return;
      if (me == null) { await _handleSessionExpired(); return; }
      final userChanged = _applyUser(me), errChanged = offline || lastError != null;
      offline = false; lastError = null;
      if (userChanged || errChanged) _emit(shell: true, wallet: userChanged);
      await refreshAll(forceAccount: true, skipMe: true);
      if (!_disposed && scope == api.session) _startPolling();
    } catch (e) {
      if (_disposed || scope != api.session) return;
      offline = e is DxApiError && e.code.startsWith('NETWORK');
      lastError = dxErrorText(e, zh: zh);
      _emit(shell: true, inbox: true);
      if (user != null) _startPolling();
    }
  }

  void _clearAiSessionCaches() {
    _copilotSummaries.clear();
    _copilotSummaryMeta.clear();
    _inflightSummaries.clear();
    _aiPrefetchQueue.clear();
    _aiPrefetchQueuedKeys.clear();
    _aiPrefetchFailedAt.clear();
    _copilotVisionByMsg.clear();
    _visionQuickReplies.clear();
    _copilotCallBriefs.clear();
    _batchJobsByLease.clear();
    activeCallBrief = null;
    activeCallBriefLeaseId = null;
    activeCallBriefPeer = null;
    pendingPostCallFollowUpKey = null;
  }

  void _resetSessionState({bool clearError = false}) {
    _clearFingerprints();
    leasesVerified = false;
    _activeOpenThread = null;
    _clearAiSessionCaches();
    _pendingStripeOrderId = null;
    user = null; lines.clear(); orders.clear(); walletHistory.clear();
    balanceCash = balanceBonus = 0; activeLineIdx = navTab = filterIdx = 0;
    if (clearError) lastError = null;
  }

  Future<void> _handleSessionExpired() async {
    _stopPolling(); _cancelAllPendingSends();
    await api.clearSession(revoke: false);
    if (_disposed) return;
    _resetSessionState();
    await _clearLiveCache();
    _emit(all: true);
  }

  bool _applyUser(DxUserDto dto) {
    if (_draftsOwnerId != null && _draftsOwnerId != dto.id) {
      unawaited(_clearDraftStorage());
    }
    _draftsOwnerId = dto.id;
    _prefs?.setString(_kDraftsOwnerId, dto.id);
    final fp = '${dto.id}|${dto.publicNo}|${dto.email}|${dto.displayName}|${dto.balanceCents}|${dto.bonusCents}|${dto.role}';
    if (fp == _fpUser && user != null) return false;
    _fpUser = fp; user = dto; balanceCash = dto.cashUsd; balanceBonus = dto.bonusUsd;
    _scheduleCacheWrite(userJson: jsonEncode(dto.raw));
    return true;
  }

  void _restoreLiveCache() {
    try {
      if (_prefs?.getString(_kCacheUser) case final rawUser?) {
        final dto = DxUserDto.fromJson(jsonDecode(rawUser) as Map<String, dynamic>);
        user = dto; balanceCash = dto.cashUsd; balanceBonus = dto.bonusUsd;
      }
      if (_prefs?.getString(_kCacheLeases) case final rawLeases?) {
        _mergeLeases([for (final x in (jsonDecode(rawLeases) as List)) DxLeaseDto.fromJson(x as Map<String, dynamic>)]);
      }
      if (_prefs?.getString(_kCacheAiSummaries) case final rawAi?) {
        final decoded = jsonDecode(rawAi);
        if (decoded is Map<String, dynamic>) {
          for (final entry in decoded.entries) {
            final v = entry.value;
            if (v is! Map<String, dynamic>) continue;
            final summaryJson = v['summary'];
            if (summaryJson is! Map<String, dynamic>) continue;
            _copilotSummaries[entry.key] = DxCopilotSummaryDto.fromJson(summaryJson);
            _copilotSummaryMeta[entry.key] = (
              latestInboundId: v['latestInboundId'] as String?,
              lastAtMs: (v['lastAtMs'] as num?)?.toInt() ?? 0,
              savedAtMs: (v['savedAtMs'] as num?)?.toInt() ?? 0,
            );
          }
        }
      }
    } catch (_) {}
  }

  Future<void> _clearLiveCache() async {
    _cacheWriteTimer?.cancel(); _cacheWriteTimer = null;
    _pendingCacheUserJson = _pendingCacheLeasesJson = _pendingCacheAiSummariesJson = null;
    try {
      await _prefs?.remove(_kCacheUser);
      await _prefs?.remove(_kCacheLeases);
      await _prefs?.remove(_kCacheAiSummaries);
    } catch (_) {}
  }

  Future<void> configureServerUrl(String url) async { await api.setServerUrl(url); _emit(shell: true); }

  Future<void> _authenticate(Future<DxUserDto> Function() request) async {
    if (!api.isConfigured) throw DxApiError(0, 'NOT_CONFIGURED', 'Server address is not configured');
    await api.clearSession(revoke: false); await _clearLiveCache(); _clearFingerprints(); _clearAiSessionCaches();
    leasesVerified = false;
    lines.clear();
    final me = await request();
    if (_disposed) return;
    _applyUser(me); offline = false; lastError = null; syncing = true; _emit(all: true);
    await refreshAll(skipMe: true);
    if (!_disposed) _startPolling();
  }

  Future<void> login(String email, String password) async {
    DxTrack.instance.log('auth_submit', const {'mode': 'login'});
    try {
      await _authenticate(() => api.login(email, password));
    } catch (e) {
      DxTrack.instance.log('auth_fail', {'mode': 'login', 'reason': dxTrackReason(e)});
      rethrow;
    }
  }

  Future<void> register({required String email, required String password, required String displayName, String? emailCode}) async {
    DxTrack.instance.log('auth_submit', const {'mode': 'register'});
    try {
      await _authenticate(() => api.register(email: email, password: password, displayName: displayName, emailCode: emailCode));
    } catch (e) {
      DxTrack.instance.log('auth_fail', {'mode': 'register', 'reason': dxTrackReason(e)});
      rethrow;
    }
  }

  Future<void> logout() async {
    _stopPolling(); _cancelAllPendingSends();
    await api.clearSession(revoke: true); await _clearLiveCache(); await _clearDraftStorage();
    _resetSessionState(clearError: true); _emit(all: true);
  }

  // ==========================================================================
  // Live Sync & Polling (concurrency lock, 60s tiered account, summary-fp skip)
  // ==========================================================================

  Future<void> refreshAll({bool quiet = false, bool forceAccount = false, bool skipMe = false}) {
    if (user == null || _disposed) return Future<void>.value();
    if (_refreshInFlight case final inflight?) {
      if (!quiet || forceAccount) { _refreshQueued = true; _refreshQueuedForceAccount = true; }
      return inflight;
    }
    final fut = _runRefreshAll(quiet: quiet, forceAccount: forceAccount, skipMe: skipMe);
    _refreshInFlight = fut;
    fut.whenComplete(() {
      if (identical(_refreshInFlight, fut)) _refreshInFlight = null;
      if (_refreshQueued && !_disposed && user != null) {
        final nextForce = _refreshQueuedForceAccount;
        _refreshQueued = _refreshQueuedForceAccount = false;
        unawaited(refreshAll(quiet: true, forceAccount: nextForce));
      }
    });
    return fut;
  }

  Future<({bool expired, DxUserDto? user})> _fetchMeQuietly() async {
    try {
      final u = await api.me();
      return (expired: u == null, user: u);
    } catch (_) {
      return (expired: false, user: null);
    }
  }

  void _syncAccountInBackground(Object scope, {required bool skipMe}) {
    final skipRetailFinance = isTeamMember;
    if (skipMe && skipRetailFinance) return;
    unawaited(Future.wait<dynamic>([
      skipMe ? Future<({bool expired, DxUserDto? user})>.value((expired: false, user: null)) : _fetchMeQuietly(),
      skipRetailFinance ? Future<(List<DxOrderDto>, String?)?>.value(null) : api.orders().then<(List<DxOrderDto>, String?)?>((o) => o, onError: (_) => null),
      skipRetailFinance ? Future<DxPointsPageDto?>.value(null) : api.points().then<DxPointsPageDto?>((p) => p, onError: (_) => null),
    ]).then((res) async {
      if (_disposed || scope != api.session) return;
      var walletDirty = false, shellDirty = false;
      if (!skipMe) {
        final meRes = res[0] as ({bool expired, DxUserDto? user});
        if (meRes.expired) { await _handleSessionExpired(); return; }
        if (meRes.user case final DxUserDto me when _applyUser(me)) { walletDirty = true; shellDirty = true; }
      }
      if (res[2] case final DxPointsPageDto p when _applyPoints(p)) walletDirty = true;
      if (res[1] case final (List<DxOrderDto>, String?) o when _applyOrders(o.$1)) walletDirty = true;
      if (walletDirty || shellDirty) _emit(wallet: walletDirty, shell: shellDirty, legacy: false);
    }));
  }

  Future<void> _runRefreshAll({required bool quiet, required bool forceAccount, required bool skipMe}) async {
    if (user == null) return;
    final scope = api.session, prevBadge = _hasInboxBadge, prevExpiring = _hasExpiringLine, prevOffline = offline, prevErr = lastError;
    var shellDirty = false, inboxDirty = false, linesDirty = false, threadDirty = false, wasSyncing = false;
    final needAccount = !quiet || forceAccount || _lastAccountFetchAt == null ||
        DateTime.now().difference(_lastAccountFetchAt!) >= const Duration(seconds: 60);

    if (!quiet && !syncing) { syncing = wasSyncing = true; _emit(inbox: true, lines: true, legacy: false); }
    // Keep non-inbox account data (orders, points, redundant /me) off the critical login-to-messages path.
    if (needAccount) {
      _lastAccountFetchAt = DateTime.now();
      _syncAccountInBackground(scope, skipMe: skipMe);
    }
    try {
      final cachedActiveId = activeLineOrNull?.id;
      final cachedFirstSync = cachedActiveId != null && !_lineThreadsSynced.contains(cachedActiveId);
      final results = await Future.wait<dynamic>([
        api.leases(),
        if (cachedActiveId != null)
          api.threads(cachedActiveId, limit: cachedFirstSync ? 100 : 1000).then<DxThreadsResponseDto?>((t) => t, onError: (_) => null)
        else
          Future<DxThreadsResponseDto?>.value(null),
      ]);
      if (_disposed || scope != api.session) return;

      final leaseDtos = results[0] as List<DxLeaseDto>, changedLeaseIds = <String>{};
      for (final d in leaseDtos) {
        final sig = '${d.messageCount}:${d.unread}';
        if (_lastLeaseMsgSig[d.id] != sig) { _lastLeaseMsgSig[d.id] = sig; changedLeaseIds.add(d.id); }
      }
      final wasUnverified = !leasesVerified;
      if (wasUnverified) {
        leasesVerified = true;
        linesDirty = true;
      }
      final leasesChanged = _mergeLeases(leaseDtos);
      if (leasesChanged) {
        _scheduleCacheWrite(leasesJson: jsonEncode([for (final l in leaseDtos) l.raw]));
        linesDirty = inboxDirty = threadDirty = true;
      }
      // Paint verified line headers immediately instead of holding the UI until threads & inbound finish.
      if (wasUnverified || leasesChanged) {
        _emit(shell: true, inbox: true, lines: true, thread: threadDirty);
        shellDirty = inboxDirty = linesDirty = threadDirty = false;
      }
      final prefetchedThreads = results[1] as DxThreadsResponseDto?;
      if (activeLineOrNull case final current?) {
        final r = await _syncLineMessages(
          current,
          scope,
          leaseCountChanged: changedLeaseIds.contains(current.id),
          forceSync: !quiet,
          prefetchedThreads: current.id == cachedActiveId ? prefetchedThreads : null,
          prefetchedWasFast: current.id == cachedActiveId && cachedFirstSync,
        );
        if (r.inboxChanged) inboxDirty = true;
        if (r.threadChanged) threadDirty = true;
      }
      offline = false; lastError = null;
    } catch (e) {
      if (_disposed || scope != api.session || e is DxSessionChanged) return;
      offline = e is DxApiError && e.code.startsWith('NETWORK'); lastError = dxErrorText(e, zh: zh);
    } finally {
      if (!_disposed) {
        final syncingCleared = syncing || wasSyncing; syncing = false;
        if (_hasInboxBadge != prevBadge || _hasExpiringLine != prevExpiring || offline != prevOffline || lastError != prevErr) shellDirty = true;
        if (syncingCleared) inboxDirty = linesDirty = true;
        if (shellDirty || inboxDirty || linesDirty || threadDirty) {
          _emit(shell: shellDirty, inbox: inboxDirty, lines: linesDirty, thread: threadDirty);
        }
        _adjustPollingCadence();
      }
    }
  }

  bool _mergeLeases(List<DxLeaseDto> dtos) {
    final visible = dtos.where((d) => d.status != 'RELEASED').toList();
    final fp = _fp(_pendingSelectLeaseId ?? '', visible, (d) =>
      '${d.id}:${d.number}:${d.status}:${d.leaseSource}:${d.capability}:${d.mmsEnabled}:${d.mmsAudioEnabled}:${d.voiceEnabled}:${d.expiresAt.millisecondsSinceEpoch}:${d.renewable ? 1 : 0}:${d.quotaRemaining}/${d.quotaTotal}');
    if (fp == _fpLeases && lines.length == visible.length) return false;
    _fpLeases = fp;

    final prevById = {for (final l in lines) l.id: l}, prevActiveId = activeLineOrNull?.id, now = DateTime.now();
    lines..clear()..addAll(visible.map((d) {
      final prev = prevById[d.id], remMs = d.expiresAt.difference(now).inMilliseconds, digits = d.number.replaceAll(_reNonDigit, '');
      final info = areaInfo(d.area.isNotEmpty ? d.area : (digits.length >= 4 ? digits.substring(1, 4) : ''));
      return DxLine(
        id: d.id, tail: digits.length >= 4 ? digits.substring(digits.length - 4) : digits,
        full: dxFormatUsPhone(d.number), e164: d.number, city: zh ? info.zh : info.city,
        tier: dxTierFromCode(d.capability), daysLeft: remMs <= 0 ? 0 : (remMs / 86400000).ceil(),
        daysTotal: max(1, d.expiresAt.difference(d.startedAt).inDays.clamp(1, 365)),
        quotaRem: d.quotaRemaining ?? prev?.quotaRem ?? 0, quotaTotal: d.quotaTotal ?? prev?.quotaTotal ?? 100,
        threads: prev?.threads ?? <DxThread>[], codes: prev?.codes ?? <DxCodeItem>[], otp: prev?.otp,
        status: d.status, renewable: d.renewable, canSendNow: prev?.canSendNow, expiresAt: d.expiresAt,
        leaseSource: d.leaseSource, mmsEnabledOverride: d.mmsEnabled, mmsAudioEnabledOverride: d.mmsAudioEnabled, voiceEnabledOverride: d.voiceEnabled,
      );
    }));

    if (lines.isEmpty) {
      activeLineIdx = 0;
    } else if (_pendingSelectLeaseId != null) {
      final idx = lines.indexWhere((l) => l.id == _pendingSelectLeaseId);
      if (idx >= 0) { activeLineIdx = idx; _pendingSelectLeaseId = null; } else { activeLineIdx = activeLineIdx.clamp(0, lines.length - 1); }
    } else if (prevActiveId != null) {
      final idx = lines.indexWhere((l) => l.id == prevActiveId);
      activeLineIdx = idx >= 0 ? idx : 0;
    } else if (_savedActiveLineId != null) {
      final idx = lines.indexWhere((l) => l.id == _savedActiveLineId);
      activeLineIdx = idx >= 0 ? idx : 0;
    } else {
      activeLineIdx = activeLineIdx.clamp(0, lines.length - 1);
    }
    return true;
  }

  bool _applyPoints(DxPointsPageDto page) {
    final fp = _fp('${page.balanceCents}|${page.bonusCents}', page.items, (e) => '${e.id}:${e.points}:${e.kind}');
    if (fp == _fpPoints) return false;
    _fpPoints = fp; balanceCash = page.balanceCents / 100.0; balanceBonus = page.bonusCents / 100.0;
    walletHistory..clear()..addAll(page.items.map((e) {
      final local = e.createdAt.toLocal();
      final (zhT, enT, kind) = switch (e.kind) {
        'RECHARGE' => ('订单支付', 'Order payment', 'PAYMENT'), 'COMPENSATION' => ('平台账单调整', 'Billing adjustment', 'BONUS'),
        'REFUND' => ('订单退款', 'Refund', 'TOPUP'), 'BONUS' || 'REFERRAL_REWARD' => ('活动赠送', 'Bonus credit', 'BONUS'),
        'RENEW' => ('号码续费', 'Line renewal', 'RENEW'),
        _ => e.points >= 0 ? ('余额入账', 'Credit', 'TOPUP') : ('号码消费', 'Order charge', 'RENT'),
      };
      return DxWalletTx(id: e.id, titleZh: zhT, titleEn: enT, subtitle: e.orderNo ?? e.description,
          deltaUsd: e.points / 100.0, timeZh: '${local.month}月${local.day}日', timeEn: _monthEn(local.month, local.day), kind: kind);
    }));
    return true;
  }

  bool _applyOrders(List<DxOrderDto> dtos) {
    final fp = _fp('', dtos, (o) => '${o.id}:${o.status}:${o.points}:${o.planDays}');
    if (fp == _fpOrders) return false;
    _fpOrders = fp;
    orders..clear()..addAll(dtos.map((o) {
      final local = o.createdAt.toLocal();
      return DxOrderRecord(
        id: o.orderNo.isNotEmpty ? o.orderNo : o.id.substring(0, 8), number: dxFormatUsPhone(o.number),
        tier: DxTier.smsBoth, amountUsd: o.points / 100.0, timeZh: '${local.month}月${local.day}日',
        timeEn: _monthEn(local.month, local.day), kind: o.kind, status: o.status, planDays: o.planDays,
      );
    }));
    return true;
  }

  DxMessage _summaryMsg(DxThreadSummaryDto s, String preview) => DxMessage(
    id: 'summary_${s.peer}_${s.lastAt.millisecondsSinceEpoch}', isOut: s.lastDirection == 'OUT', text: preview,
    time: _formatShortTime(s.lastAt, zh: zh), at: s.lastAt, status: _mapOutboundStatus(s.lastStatus), isUncertain: s.lastStatus == 'UNCERTAIN',
  );

  void _syncThreadPreview(DxThread th) {
    if (th.messages.isEmpty) return;
    final last = th.messages.last;
    th
      ..lastPreview = th.preview(zh: zh)
      ..lastDirection = last.isOut ? 'OUT' : 'IN';
  }

  void _trackOutbound(String id, DxMsgStatus mapped, DateTime now, {bool fromSend = false}) {
    final prev = _knownOutboundStatus[id];
    if (mapped == DxMsgStatus.delivered && !_deliveredShimmerPlayedIds.contains(id) && (fromSend || (prev != null && prev != DxMsgStatus.delivered))) {
      _deliveredShimmerEligibleIds.add(id);
    }
    if (mapped == DxMsgStatus.sent) {
      if (fromSend || (prev != null && prev != DxMsgStatus.sent)) _sentTransitionAt[id] = now;
    } else {
      _sentTransitionAt.remove(id);
    }
    _knownOutboundStatus[id] = mapped;
  }

  bool _applyThreadsResponse(DxLine line, DxThreadsResponseDto threadsResp) {
    final threadsFp = _fp(threadsResp.canSend ? 1 : 0, threadsResp.threads, (s) =>
      '${s.peer}:${s.lastAt.millisecondsSinceEpoch}:${s.lastDirection}:${s.lastStatus}:${s.lastErrorCode}:${s.unread}:${s.stopped ? 1 : 0}:${s.canReply ? 1 : 0}:${s.lastText.length}');
    final threadsChanged = _fpLineThreads[line.id] != threadsFp || (line.threads.isEmpty && threadsResp.threads.isNotEmpty);
    if (!threadsChanged) return false;
    _fpLineThreads[line.id] = threadsFp; line.canSendNow = threadsResp.canSend;
    final existingByPeer = {for (final t in line.threads) t.peer: t}, merged = <DxThread>[];
    for (final s in threadsResp.threads) {
      if (!s.canReply && s.lastDirection == 'IN') continue;
      final prev = existingByPeer.remove(s.peer);
      final preview = s.lastText.isEmpty ? (zh ? '（历史正文已过保留期）' : '(Expired message)') : s.lastText;
      final tZh = _formatShortTime(s.lastAt, zh: true), tEn = _formatShortTime(s.lastAt, zh: false);
      if (prev != null) {
        prev..timeZh = tZh..timeEn = tEn..lastAt = s.lastAt..lastPreview = preview..lastDirection = s.lastDirection
            ..lastStatus = s.lastStatus..unread = s.unread > 0..unreadCount = s.unread..stopped = s.stopped..canReply = s.canReply;
        if (!prev.loadedFull) prev.messages..clear()..add(_summaryMsg(s, preview));
        merged.add(prev);
      } else {
        final label = _contactRemarks[s.peer] ?? dxFormatUsPhone(s.peer);
        merged.add(DxThread(
          id: 'peer_${s.peer}', leaseId: line.id, nameZh: label, nameEn: label, peer: s.peer, timeZh: tZh, timeEn: tEn,
          contextZh: '经由尾号 ${line.tail}', contextEn: 'Via ·${line.tail}', lastAt: s.lastAt, lastPreview: preview,
          lastDirection: s.lastDirection, lastStatus: s.lastStatus, unread: s.unread > 0, unreadCount: s.unread,
          stopped: s.stopped, canReply: s.canReply, loadedFull: false, messages: [_summaryMsg(s, preview)],
        ));
      }
    }
    for (final orphan in existingByPeer.values) {
      if (orphan.messages.any(_isLocalProtectedMessage)) merged.insert(0, orphan);
    }
    line.threads..clear()..addAll(merged);
    return true;
  }

  Future<({bool inboxChanged, bool threadChanged})> _syncLineMessages(
    DxLine line, Object scope, {
    required bool leaseCountChanged, required bool forceSync,
    DxThreadsResponseDto? prefetchedThreads, bool prefetchedWasFast = false,
  }) async {
    final fetchInbound = forceSync || leaseCountChanged || !_lineInboundSynced.contains(line.id);
    final isFirstThreads = !_lineThreadsSynced.contains(line.id);
    final usedFastLimit = prefetchedThreads != null ? prefetchedWasFast : isFirstThreads;

    // Launch threads and inbound concurrently, but render threads immediately without blocking on inbound codes.
    final threadsFut = prefetchedThreads != null
        ? Future<DxThreadsResponseDto>.value(prefetchedThreads)
        : api.threads(line.id, limit: usedFastLimit ? 100 : 1000);
    final inboundFut = fetchInbound
        ? api.inboundMessages(line.id, limit: 60).then<((List<DxInboundMsgDto>, String?)?, Object?)>(
            (v) => (v, null),
            onError: (Object e) => (null, e),
          )
        : Future<((List<DxInboundMsgDto>, String?)?, Object?)>.value((null, null));

    final threadsResp = await threadsFut;
    if (_disposed || scope != api.session) return (inboxChanged: false, threadChanged: false);

    final firstThreadsSync = _lineThreadsSynced.add(line.id);
    final threadsChanged = _applyThreadsResponse(line, threadsResp);
    var emittedEarly = false;
    if (threadsChanged || firstThreadsSync) {
      _emit(inbox: true, shell: true);
      emittedEarly = true;
    }

    // If the fast first-paint batch hit 100 conversations, silently backfill the rest (up to 1000).
    if (usedFastLimit && threadsResp.threads.length >= 100) {
      unawaited(api.threads(line.id, limit: 1000).then((fullResp) {
        if (_disposed || scope != api.session) return;
        final liveLine = lineForLease(line.id);
        if (liveLine != null && _applyThreadsResponse(liveLine, fullResp)) {
          _emit(inbox: true, shell: true, legacy: false);
        }
      }, onError: (_) {}));
    }

    final (inboundResult, inboundErr) = await inboundFut;
    if (_disposed || scope != api.session) return (inboxChanged: false, threadChanged: false);
    if (inboundErr != null) throw inboundErr;

    final inboundList = inboundResult?.$1;
    if (inboundList != null) _lineInboundSynced.add(line.id);

    var inboundChanged = false;
    if (inboundList != null) {
      final inboundFp = _fp('', inboundList, (m) => '${m.id}:${m.receivedAt.millisecondsSinceEpoch}:${m.readAt != null ? 1 : 0}:${m.code}:${m.body.length}');
      if (_fpLineInbound[line.id] != inboundFp) {
        inboundChanged = true; _fpLineInbound[line.id] = inboundFp;
        final codeItems = <DxCodeItem>[];
        DxInboundMsgDto? newestOtp; String? newestCode, newestSender;
        for (final m in inboundList) {
          final extracted = m.code ?? matchCode(m.body);
          if (dxNormalizeUsPhone(m.sender) != null && extracted == null) continue;
          final who = senderLabel(m.sender, m.body), fmtCode = extracted == null ? null : _formatOtpDigits(extracted);
          codeItems.add(DxCodeItem(
            id: m.id, sender: who.label, body: m.body.isEmpty ? (zh ? '（短信正文已超过保留期）' : '(Message content expired)') : m.body,
            time: _formatShortTime(m.receivedAt, zh: zh), at: m.receivedAt, code: fmtCode, read: m.readAt != null,
          ));
          if (newestOtp == null && extracted != null && fmtCode != null && (DateTime.now().difference(m.receivedAt.toLocal()).inMinutes <= 30 || m.readAt == null)) {
            newestOtp = m; newestCode = fmtCode; newestSender = who.label;
          }
        }
        line.codes..clear()..addAll(codeItems);
        line.otp = (newestOtp != null && newestCode != null && newestSender != null)
            ? DxLiveOtp(id: newestOtp.id, sender: newestSender, code: newestCode,
                agoZh: _formatAgo(newestOtp.receivedAt, zh: true), agoEn: _formatAgo(newestOtp.receivedAt, zh: false),
                receivedAt: newestOtp.receivedAt, copied: _copiedOtpIds.contains(newestOtp.id))
            : null;
      }
    }

    var threadChanged = false;
    if (_activeOpenThread case (final leaseId, final openPeer) when leaseId == line.id) {
      final openThread = line.threads.where((t) => t.peer == openPeer).firstOrNull;
      if (openThread != null) {
        final s = threadsResp.threads.where((x) => x.peer == openPeer).firstOrNull, key = '${line.id}:$openPeer';
        final sig = s == null ? 'none|${threadsResp.canSend}'
            : '${s.lastAt.millisecondsSinceEpoch}|${s.lastDirection}|${s.lastStatus}|${s.lastErrorCode}|${s.unread}|${s.stopped}|${s.lastText.length}|${threadsResp.canSend}';
        if (forceSync || !openThread.loadedFull || _threadHasActiveOutbound(openThread) || _lastSyncedOpenThreadSummary[key] != sig) {
          threadChanged = await loadThreadDetail(openThread, silent: true);
          _lastSyncedOpenThreadSummary[key] = sig;
        }
      }
    }
    if (aiSemiAuto) _scheduleAiPrefetch(line);
    return (inboxChanged: inboundChanged || (!emittedEarly && (threadsChanged || firstThreadsSync)), threadChanged: threadChanged);
  }

  bool _threadHasActiveOutbound(DxThread th) {
    final now = DateTime.now();
    for (final m in th.messages) {
      if (!m.isOut) continue;
      if (m.status == DxMsgStatus.sending && !_pendingSendTimers.containsKey(m.id)) return true;
      if (m.status == DxMsgStatus.sent) {
        final sentAt = _sentTransitionAt[m.id] ?? m.at;
        if (sentAt != null && now.difference(sentAt) < const Duration(seconds: 30)) return true;
      }
    }
    return false;
  }

  void prefetchThreadDetail(DxThread th) {
    final line = lineForLease(th.leaseId);
    if (line == null || user == null || th.loadedFull) return;
    final key = '${line.id}:${th.peer}';
    if (!_prefetchingThreadKeys.add(key)) return;
    unawaited(loadThreadDetail(th, silent: true, markOpen: false).whenComplete(() => _prefetchingThreadKeys.remove(key)));
  }

  Future<bool> loadThreadDetail(DxThread th, {bool silent = false, bool markOpen = true}) async {
    if (markOpen) _activeOpenThread = (th.leaseId, th.peer);
    final line = lineForLease(th.leaseId);
    if (line == null || user == null) return false;
    final scope = api.session;
    try {
      final detail = await api.thread(line.id, th.peer);
      if (_disposed || scope != api.session) return false;
      final fpKey = '${line.id}:${th.peer}';
      final fp = _fp('${detail.canSend ? 1 : 0}${detail.canReply ? 1 : 0}${detail.stopped ? 1 : 0}', detail.items,
          (i) => '${i.id}:${i.direction}:${i.messageKind}:${i.status}:${i.errorCode}:${i.readAt != null ? 1 : 0}:${i.text.length}:${i.attachments.length}:${i.mediaUrls.length}');
      if (th.loadedFull && _fpThreadDetail[fpKey] == fp) return false;
      _fpThreadDetail[fpKey] = fp;

      line.canSendNow = detail.canSend;
      th..canReply = detail.canReply..stopped = detail.stopped..loadedFull = true;
      final localDrafts = [for (final m in th.messages) if (_isLocalProtectedMessage(m)) m];
      final unreadIds = <String>[], mapped = <DxMessage>[], now = DateTime.now();
      for (final item in detail.items) {
        final isOut = item.direction == 'OUT';
        if (!isOut && item.readAt == null) unreadIds.add(item.id);
        final status = isOut ? _mapOutboundStatus(item.status) : DxMsgStatus.sent;
        if (isOut) _trackOutbound(item.id, status, now);
        final isMms = item.messageKind == 'MMS' || item.attachments.isNotEmpty || item.mediaUrls.isNotEmpty;
        final primaryAtt = item.attachments.where((a) {
          final ct = a.contentType.toLowerCase();
          return ct.startsWith('image/') || ct.startsWith('audio/');
        }).firstOrNull ?? (item.attachments.isNotEmpty ? item.attachments.first : null);
        final attUrl = (primaryAtt?.url != null && primaryAtt!.url!.isNotEmpty)
            ? primaryAtt.url
            : item.attachments.where((a) => a.url != null && a.url!.isNotEmpty).map((a) => a.url!).firstOrNull;
        final mediaUrl = attUrl ?? (item.mediaUrls.isNotEmpty ? item.mediaUrls.first : null);
        final mediaId = primaryAtt?.mediaId;
        final mediaLabel = primaryAtt?.fileName ?? (item.mediaType ?? (isMms ? 'MMS' : null));
        final isAudioMms = isMms && (
          item.mediaType == 'audio' ||
          item.attachments.any((a) => a.contentType.toLowerCase().startsWith('audio/')) ||
          (mediaUrl != null && RegExp(r'\.(m4a|mp3|ogg|wav|amr)(\?|$)', caseSensitive: false).hasMatch(mediaUrl))
        );
        final displayText = item.text.isNotEmpty
            ? item.text
            : (isMms ? '' : (zh ? '（历史正文已过保留期）' : '(Expired message)'));
        mapped.add(DxMessage(
          id: item.id, isOut: isOut, text: displayText,
          kind: isAudioMms ? DxMsgKind.voiceNote : (isMms ? DxMsgKind.mmsPhoto : DxMsgKind.text),
          mediaId: mediaId, mediaUrl: mediaUrl, mediaLabel: mediaLabel, mmsSubject: item.subject,
          mediaType: item.mediaType ?? (isAudioMms ? 'audio' : null), mediaUrls: item.mediaUrls,
          time: _formatShortTime(item.at, zh: zh), at: item.at, status: status,
          isUncertain: status == DxMsgStatus.uncertain, errorText: _errFromCode(item.errorCode), readAt: item.readAt,
        ));
      }
      th.messages..clear()..addAll(mapped)..addAll(localDrafts);
      _syncThreadPreview(th);
      _reconcileSummaryMetaAfterDetailLoad(th);

      final badgeCleared = th.unread;
      if (unreadIds.isNotEmpty || th.unread) {
        th..unread = false..unreadCount = 0;
        if (unreadIds.isNotEmpty) unawaited(api.markRead(line.id, ids: unreadIds.take(200).toList()).catchError((Object _) => 0));
      }
      if (!silent) _emit(thread: true, inbox: badgeCleared, shell: badgeCleared);
      _adjustPollingCadence();
      return true;
    } catch (e) {
      if (!silent && !_disposed) { lastError = dxErrorText(e, zh: zh); _emit(thread: true); }
      return false;
    }
  }

  void closeThreadDetail(DxThread thread) {
    if (_activeOpenThread == (thread.leaseId, thread.peer)) _activeOpenThread = null;
  }
  bool _isLocalProtectedMessage(DxMessage m) => m.id.startsWith('local_') &&
      (_pendingSendTimers.containsKey(m.id) || m.status == DxMsgStatus.glidingPending ||
          m.status == DxMsgStatus.sending || (m.status == DxMsgStatus.failed && m.retrySameKey));
  bool shouldPlayDeliveredShimmer(String msgId) => _deliveredShimmerEligibleIds.contains(msgId) && !_deliveredShimmerPlayedIds.contains(msgId);
  void consumeDeliveredShimmer(String msgId) { _deliveredShimmerEligibleIds.remove(msgId); _deliveredShimmerPlayedIds.add(msgId); }

  bool get _hasInFlightOutbound {
    final line = activeLineOrNull;
    if (line == null) return false;
    for (final th in line.threads) {
      if (th.lastDirection == 'OUT' && const {'PENDING', 'SUBMITTING', 'QUEUED', 'SENDING'}.contains(th.lastStatus)) return true;
      final isOpen = _activeOpenThread == (th.leaseId, th.peer);
      if (isOpen && _threadHasActiveOutbound(th)) return true;
      if (!isOpen && th.messages.any((m) => m.isOut && m.status == DxMsgStatus.sending && !_pendingSendTimers.containsKey(m.id))) return true;
    }
    return false;
  }

  void _startPolling() {
    if (user == null || _background) { _stopPolling(); return; }
    final interval = _hasInFlightOutbound ? const Duration(seconds: 3) : const Duration(seconds: 6);
    if (_pollTimer != null && _pollInterval == interval) return;
    _pollTimer?.cancel(); _pollInterval = interval;
    _pollTimer = Timer.periodic(interval, (_) { if (!_disposed && user != null && !_background) unawaited(refreshAll(quiet: true)); });
  }
  void _adjustPollingCadence() { if (user != null && !_background) _startPolling(); }
  void _stopPolling() { _pollTimer?.cancel(); _pollTimer = null; _pollInterval = null; }

  void setTopupSheetOpen(bool open) { _topupSheetOpen = open; }
  void trackPendingStripeOrder(String orderId) { _pendingStripeOrderId = orderId; }
  void clearPendingStripeOrder([String? orderId]) {
    if (orderId == null || _pendingStripeOrderId == orderId) _pendingStripeOrderId = null;
  }

  Future<DxRechargeOrderDto?> checkPendingStripeOrder({String trigger = 'resume'}) async {
    final id = _pendingStripeOrderId;
    if (id == null || user == null || _disposed || _checkingPendingStripe) return null;
    _checkingPendingStripe = true;
    try {
      final u = await api.refreshRecharge(id);
      if (_disposed) return null;
      DxTrack.instance.log('topup_resume_check', {
        'method': u.isStripe ? 'stripe' : 'usdt',
        'trigger': trigger,
        'status': u.status,
      });
      if (u.isCredited) {
        clearPendingStripeOrder(id);
        await refreshAll(quiet: true, forceAccount: true);
        if (!_disposed && !_topupSheetOpen) {
          HapticFeedback.heavyImpact();
          final usd = '\$${(u.points / 100.0).toStringAsFixed(2)}';
          DxToast.show(zh ? '充值已到账 +$usd' : 'Top-up credited +$usd');
        }
      } else if (u.isClosed) {
        clearPendingStripeOrder(id);
      }
      lastStripeCheckResult.value = u;
      return u;
    } catch (_) {
      return null;
    } finally {
      _checkingPendingStripe = false;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      final wasBg = _background;
      _background = false;
      if (wasBg) DxTrack.instance.onAppOpen(batteryExempt: batteryExempt);
      if (user != null) {
        if (_pendingStripeOrderId != null) {
          unawaited(checkPendingStripeOrder(trigger: 'resume'));
        }
        unawaited(refreshAll(quiet: true));
        _startPolling();
      }
    } else if (state == AppLifecycleState.inactive || state == AppLifecycleState.hidden || state == AppLifecycleState.paused) {
      if (!_background) {
        _background = true;
        _stopPolling();
        _flushCacheWrites();
        DxTrack.instance.onAppBackground();
      }
    }
  }

  // ==========================================================================
  // Messaging (Optimistic UI + 2.5s Coyote Time Undo + Audited Idempotency)
  // ==========================================================================

  DxLine _requireSendingLine(String leaseId, {bool mms = false, bool mmsVoice = false}) {
    final line = lineForLease(leaseId);
    if (line == null || line.status != 'ACTIVE' || line.expiresAt?.isAfter(DateTime.now()) == false) {
      throw DxApiError(409, 'LEASE_NOT_ACTIVE', zh ? '原线路已到期或移除' : 'The original line has expired or been removed');
    }
    if (!line.canSend || (mms && !line.canMms) || (mmsVoice && !line.canMmsVoice)) {
      throw DxApiError(403, 'CAPABILITY_REQUIRED', zh ? '原线路档位暂不支持此发送方式' : 'Sending is unavailable on the original line');
    }
    return line;
  }

  DxLine? _sendingLine(DxThread thread, void Function(String)? onError, {bool mms = false, bool mmsVoice = false}) {
    try {
      final line = _requireSendingLine(thread.leaseId, mms: mms, mmsVoice: mmsVoice);
      if (thread.stopped) throw DxApiError(409, 'RECIPIENT_OPTED_OUT', 'Recipient opted out with STOP');
      if (!thread.canReply) throw DxApiError(400, 'VALIDATION_ERROR', 'Recipient cannot receive messages');
      return line;
    } catch (error) {
      onError?.call(dxErrorText(error, zh: zh));
      return null;
    }
  }

  DxMessage? sendMessage(DxThread th, String text, {VoidCallback? onCommitted, void Function(String err)? onError}) {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return null;
    final line = _sendingLine(th, onError);
    if (line == null) return null;
    if (dxNormalizeUsPhone(th.peer) == null) { onError?.call(zh ? '仅支持发送给美国 10 位号码' : 'Only US 10-digit numbers are supported'); return null; }
    final now = DateTime.now();
    final msg = DxMessage(
      id: 'local_${now.microsecondsSinceEpoch}', isOut: true, text: trimmed, time: zh ? '刚刚' : 'Now', at: now,
      status: DxMsgStatus.glidingPending, idempotencyKey: dxUuid4(), pendingUntil: now.add(const Duration(milliseconds: 2500)),
    );
    _prevThreadTimes[msg.id] = (th.timeZh, th.timeEn);
    th.messages.add(msg);
    th..lastPreview = trimmed..lastDirection = 'OUT'..timeZh = '刚刚'..timeEn = 'Now';
    final idx = line.threads.indexOf(th);
    if (idx > 0) line.threads..removeAt(idx)..insert(0, th);
    _emit(inbox: true, thread: true);

    _pendingSendTimers[msg.id] = Timer(const Duration(milliseconds: 2500), () {
      _pendingSendTimers.remove(msg.id); _prevThreadTimes.remove(msg.id);
      if (_disposed) return;
      msg..status = DxMsgStatus.sending..pendingUntil = null;
      _emit(inbox: true, thread: true);
      unawaited(_commitOutboundSms(line, th, msg, onCommitted: onCommitted, onError: onError));
    });
    return msg;
  }

  Future<void> _commitOutboundSms(DxLine line, DxThread th, DxMessage msg, {VoidCallback? onCommitted, void Function(String err)? onError}) async {
    final to = dxNormalizeUsPhone(th.peer);
    if (to == null) { msg..status = DxMsgStatus.failed..pendingUntil = null..retrySameKey = false; _emit(inbox: true, thread: true); return; }
    final key = msg.idempotencyKey ??= dxUuid4(), scope = api.session;
    try {
      _requireSendingLine(th.leaseId);
      final out = await api.sendSms(leaseId: line.id, to: to, content: msg.text, idempotencyKey: key);
      if (_disposed || scope != api.session) return;
      final mapped = _mapOutboundStatus(out.status);
      msg..id = out.id..status = mapped..pendingUntil = null..isUncertain = mapped == DxMsgStatus.uncertain
         ..retrySameKey = false..errorText = _errFromCode(out.errorCode);
      th.lastStatus = out.status;
      _trackOutbound(out.id, mapped, DateTime.now(), fromSend: true);
      _fpLineThreads.remove(line.id);
      final k = '${line.id}:${th.peer}';
      _fpThreadDetail.remove(k); _lastSyncedOpenThreadSummary.remove(k);
      if (_copilotSummaries[k] case final prev? when _isEmptyPlaceholderSummary(prev)) {
        _copilotSummaries.remove(k);
        _copilotSummaryMeta.remove(k);
      }
      _emit(inbox: true, thread: true);
      onCommitted?.call();
      _scheduleAiPrefetch(line);
      _adjustPollingCadence();
    } catch (e) {
      if (_disposed || scope != api.session) return;
      final errMsg = dxErrorText(e, zh: zh);
      msg..status = DxMsgStatus.failed..pendingUntil = null..retrySameKey = e is DxApiError && e.status == 0..errorText = errMsg;
      if (e is DxApiError && e.code == 'RECIPIENT_OPTED_OUT') th.stopped = true;
      _emit(inbox: true, thread: true);
      onError?.call(errMsg);
    }
  }

  bool cancelPendingMessage(DxThread th, DxMessage msg) {
    if (msg.status != DxMsgStatus.glidingPending) return false;
    final timer = _pendingSendTimers.remove(msg.id);
    if (timer == null) return false;
    timer.cancel(); msg.pendingUntil = null; th.messages.removeWhere((m) => m.id == msg.id);
    if (_prevThreadTimes.remove(msg.id) case final prev?) th..timeZh = prev.$1..timeEn = prev.$2;
    _syncThreadPreview(th); _emit(inbox: true, thread: true);
    return true;
  }

  Future<void> retryMessage(DxMessage msg, {required DxThread thread, void Function(String err)? onError}) async {
    if (msg.id.startsWith('summary_')) {
      await loadThreadDetail(thread, silent: true, markOpen: false);
      if (!thread.loadedFull) {
        onError?.call(zh ? '无法读取原消息，请打开会话后重试' : 'Could not load the original message. Open the conversation and try again.');
        return;
      }
      final original = thread.messages.where((m) => m.isOut && m.at == msg.at).lastOrNull;
      if (original == null) return;
      msg = original;
    }
    if (!msg.isOut || msg.status != DxMsgStatus.failed) return;
    if (msg.kind == DxMsgKind.mmsPhoto || msg.kind == DxMsgKind.voiceNote) {
      await sendMmsMessage(thread, content: msg.text, subject: msg.mmsSubject,
        mediaType: msg.mediaType ?? (msg.kind == DxMsgKind.voiceNote ? 'audio' : 'image_text'),
        mediaUrls: msg.mediaUrls.isNotEmpty ? msg.mediaUrls : [?msg.mediaUrl],
        mediaLabel: msg.mediaLabel, voiceDuration: msg.voiceDuration, onError: onError, retry: msg);
      return;
    }
    final line = _sendingLine(thread, onError);
    if (line == null) return;
    if (!msg.retrySameKey) msg.idempotencyKey = dxUuid4();
    msg..status = DxMsgStatus.sending..errorText = null..isUncertain = false;
    _emit(inbox: true, thread: true);
    await _commitOutboundSms(line, thread, msg, onError: onError);
  }

  DxThread? ensureThread(String peer, {required String? leaseId, void Function(String err)? onError}) {
    final line = leaseId == null ? null : lineForLease(leaseId);
    if (line == null) {
      onError?.call(zh ? '原线路已移除' : 'The original line is unavailable');
      return null;
    }
    final cleanPeer = dxNormalizeUsPhone(peer);
    if (cleanPeer == null) { onError?.call(zh ? '请输入有效的 10 位美国号码（如 +1 415 555 0100）' : 'Enter a valid 10-digit US number'); return null; }
    if (cleanPeer == line.e164) { onError?.call(zh ? '不能给自己当前号码发短信' : 'Cannot send to your own number'); return null; }
    final peerDigits = cleanPeer.replaceAll(_reNonDigit, '');
    final idx = line.threads.indexWhere((t) => t.peer == cleanPeer || (peerDigits.length >= 10 && t.peer.replaceAll(_reNonDigit, '') == peerDigits));
    final target = idx != -1 ? line.threads.removeAt(idx) : DxThread(
      id: 'peer_$cleanPeer', leaseId: line.id, nameZh: _contactRemarks[cleanPeer] ?? dxFormatUsPhone(cleanPeer),
      nameEn: _contactRemarks[cleanPeer] ?? dxFormatUsPhone(cleanPeer), peer: cleanPeer, timeZh: '刚刚', timeEn: 'Now',
      contextZh: '经由尾号 ${line.tail} · 新建对话', contextEn: 'Via ·${line.tail} · New chat', messages: [], loadedFull: true,
    );
    line.threads.insert(0, target);
    _emit(inbox: true);
    return target;
  }

  DxThread? createThread(String peer, String text, {required String? leaseId, void Function(String err)? onError}) {
    final cleanText = text.trim();
    if (cleanText.isEmpty) return null;
    final target = ensureThread(peer, leaseId: leaseId, onError: onError);
    if (target == null) return null;
    return sendMessage(target, cleanText, onError: onError) == null ? null : target;
  }

  void renameThread(DxThread th, String remark) {
    final clean = remark.trim(), key = 'duplex_contact:${th.peer}';
    if (clean.isEmpty) { _contactRemarks.remove(th.peer); _prefs?.remove(key); th..nameZh = th.displayPeer..nameEn = th.displayPeer; }
    else { _contactRemarks[th.peer] = clean; _prefs?.setString(key, clean); th..nameZh = clean..nameEn = clean; }
    _emit(inbox: true, thread: true);
  }

  // ==========================================================================
  // Catalog, Buying, Renewal, Quota & Recharge (30s Prefetch Cache)
  // ==========================================================================

  List<DxAreaStockDto>? peekCachedAreas() =>
      (_cachedAreas != null && _cachedAreasAt != null && DateTime.now().difference(_cachedAreasAt!) <= _kCatalogCacheTtl) ? _cachedAreas : null;

  List<DxCatalogNumberDto>? peekCachedNumbers(String area) {
    final e = _cachedNumbers[area];
    return (e != null && DateTime.now().difference(e.$2) <= _kCatalogCacheTtl) ? e.$1 : null;
  }

  void invalidateCatalogCache() { _cachedAreas = null; _cachedAreasAt = null; _cachedNumbers.clear(); }

  Future<List<DxAreaStockDto>> loadAreas({bool force = false}) async {
    if (!force) { if (peekCachedAreas() case final c?) return c; }
    final list = await api.areas();
    _cachedAreas = list; _cachedAreasAt = DateTime.now();
    for (final a in list.where((x) => x.available > 0).take(2)) { prefetchNumbersForArea(a.code); }
    return list;
  }

  void prefetchNumbersForArea(String area) {
    if (area.isEmpty || peekCachedNumbers(area) != null || _inflightNumbers.containsKey(area)) return;
    unawaited(loadNumbersForArea(area).catchError((_) => const <DxCatalogNumberDto>[]));
  }

  Future<List<DxCatalogNumberDto>> loadNumbersForArea(String area, {String digits = '', bool mmsOnly = false, bool force = false}) async {
    final cleanDigits = digits.trim();
    final cacheKey = mmsOnly ? '$area|mms' : area;
    if (cleanDigits.isEmpty && !force) {
      if (peekCachedNumbers(cacheKey) case final c?) return c;
      if (_inflightNumbers[cacheKey] case final f?) return f;
    }
    final fut = api.catalogNumbers(area: area, digits: cleanDigits, mmsOnly: mmsOnly).then((res) {
      if (cleanDigits.isEmpty) _cachedNumbers[cacheKey] = (res.$1, DateTime.now());
      return res.$1;
    });
    if (cleanDigits.isEmpty) { _inflightNumbers[cacheKey] = fut; fut.whenComplete(() => _inflightNumbers.remove(cacheKey)); }
    return fut;
  }

  Future<DxHoldDto> holdCatalogNumber(DxCatalogNumberDto number) => api.holdNumber(number.id);
  Future<void> releaseHold(String holdId) => api.releaseHold(holdId);
  Future<DxRenewalOptionsDto> loadRenewalOptions(DxLine line) {
    DxTrack.instance.log('screen_view', const {'screen': 'renew'});
    return api.renewalOptions(line.id);
  }

  Future<DxOrderDto> rentHeldNumber({required DxHoldDto hold, required DxPlanOptionDto plan, required DxCapabilityOfferDto capability, required String idempotencyKey}) async {
    final order = await api.rentNumber(holdId: hold.id, planDays: plan.days, quoteVersion: plan.quoteVersion,
        capability: capability.code, capabilitySurcharge: capability.surchargeForDays(plan.days), idempotencyKey: idempotencyKey);
    invalidateCatalogCache(); _pendingSelectLeaseId = order.leaseId;
    unawaited(refreshAll(quiet: true, forceAccount: true));
    return order;
  }

  Future<DxOrderDto> renewLine({required DxLine line, required DxPlanOptionDto plan, required DxCapabilityOfferDto capability, required String idempotencyKey}) async {
    DxTrack.instance.log('renew_submit', {'days': plan.days, 'tier': capability.code});
    try {
      final order = await api.renewLease(leaseId: line.id, planDays: plan.days, quoteVersion: plan.quoteVersion,
          capability: capability.code, capabilitySurcharge: capability.surchargeForDays(plan.days), idempotencyKey: idempotencyKey);
      await refreshAll();
      return order;
    } catch (e) {
      DxTrack.instance.log('renew_fail', {'reason': dxTrackReason(e)});
      rethrow;
    }
  }

  Future<String> refreshLineQuota(DxLine line) async {
    final res = await api.refreshQuota(line.id);
    DxTrack.instance.log('quota_refresh', {'result': res});
    if (res == 'UPDATED') await refreshAll(quiet: true);
    return res;
  }
  Future<String> refreshActiveQuota() async => activeLineOrNull == null ? 'UPDATED' : refreshLineQuota(activeLineOrNull!);

  // ==========================================================================
  // Sky, Language, UI Helpers & AI Copilot
  // ==========================================================================

  void _loadPrefsSync() {
    final prefs = _prefs;
    if (prefs == null) return;
    if (prefs.getBool(_kLangZh) case final savedZh?) zh = savedZh;
    for (final k in prefs.getKeys()) {
      if (k.startsWith('duplex_contact:')) {
        if (prefs.getString(k) case final v? when v.isNotEmpty) _contactRemarks[k.substring('duplex_contact:'.length)] = v;
      }
    }
    _overrideHour = prefs.getDouble(_kSkyHour); lockDusk = prefs.getBool(_kLockDusk) ?? false;
    aiSemiAuto = prefs.getBool(_kAiSemiAuto) ?? false;
    _savedActiveLineId = prefs.getString(_kLastActiveLineId);
    _draftsOwnerId = prefs.getString(_kDraftsOwnerId);
    try {
      if (prefs.getString(_kDrafts) case final rawDrafts?) {
        final decoded = jsonDecode(rawDrafts);
        if (decoded is Map<String, dynamic>) {
          for (final entry in decoded.entries) {
            if (entry.value is String && (entry.value as String).trim().isNotEmpty) {
              _drafts[entry.key] = entry.value as String;
            }
          }
        }
      }
    } catch (_) {}
    skyStyleNotifier.value = (prefs.getInt(_kSkyStyle) ?? 0) == 1 ? 1 : 0;
    _syncSkyNotifiers();
  }

  Future<void> _saveSkyPrefs() async {
    try {
      final p = _prefs ?? await SharedPreferences.getInstance();
      await (_overrideHour == null ? p.remove(_kSkyHour) : p.setDouble(_kSkyHour, _overrideHour!));
      await p.setBool(_kLockDusk, lockDusk); await p.setInt(_kSkyStyle, skyStyleNotifier.value);
      await p.setBool(_kLangZh, zh);
    } catch (_) {}
  }

  void _updateSky(void Function() fn) { fn(); _syncSkyNotifiers(); _emit(wallet: true, shell: _skyDialOpen); _saveSkyPrefs(); }
  void toggleSkyStyle() => _updateSky(() => skyStyleNotifier.value = skyStyleNotifier.value == 0 ? 1 : 0);
  void toggleLockDusk() => _updateSky(() => lockDusk = !lockDusk);

  double _computeEffectiveHour() => lockDusk ? 21.15 : (_overrideHour ?? DateTime.now().hour + DateTime.now().minute / 60.0);

  void _syncSkyNotifiers() {
    if (_disposed) return;
    final h = _computeEffectiveHour();
    skyHourNotifier.value = h;
    skyPaletteNotifier.value = SkyPalette.forHour(h);
  }

  void setOverrideHour(double? hour, {bool persist = true}) {
    final wasLocked = lockDusk, wasFollowing = isFollowingLiveTime;
    lockDusk = false;
    _overrideHour = hour == null ? null : ((hour % 24.0) + 24.0) % 24.0;
    _syncSkyNotifiers();
    if (wasLocked || wasFollowing != isFollowingLiveTime) _emit(wallet: true, shell: _skyDialOpen);
    if (persist) _saveSkyPrefs();
  }

  void persistSkyPrefs() => _saveSkyPrefs();
  void toggleFastClouds() { fastClouds = !fastClouds; _syncSkySpeed(); _emit(wallet: true); }
  void toggleLang() {
    zh = !zh;
    _clearFingerprints();
    _emit(all: true);
    _saveSkyPrefs();
    DxTrack.instance.syncHeaders();
    DxTrack.instance.log('lang_set', {'lang': zh ? 'zh' : 'en'});
  }
  void setTopTab(int idx) { if (topTab != idx) { topTab = idx; _emit(inbox: true); } }
  void setFilter(int idx) { if (filterIdx != idx) { filterIdx = idx; _emit(inbox: true, legacy: false); } }

  void setAiSemiAuto(bool enabled) {
    if (aiSemiAuto == enabled) return;
    aiSemiAuto = enabled;
    _emit(thread: true, inbox: true);
    unawaited(_saveAiPreference(enabled));
    if (enabled) {
      _scheduleAiPrefetch(activeLineOrNull);
    } else {
      _aiPrefetchQueue.clear();
      _aiPrefetchQueuedKeys.clear();
    }
  }

  Future<void> _saveAiPreference(bool enabled) async {
    try {
      final prefs = _prefs ?? await SharedPreferences.getInstance();
      await prefs.setBool(_kAiSemiAuto, enabled);
    } catch (_) {}
  }


  void setNavTab(int idx) {
    final next = idx.clamp(0, 3);
    if (navTab == next) return;
    navTab = next;
    _emit(shell: true, legacy: false);
    const screens = ['inbox', 'assistant', 'numbers', 'me'];
    const tabs = ['inbox', 'assistant', 'lines', 'account'];
    DxTrack.instance.log('screen_view', {'screen': screens[next], 'tab': tabs[next]});
    if (next == 3 && user != null && (_lastAccountFetchAt == null || DateTime.now().difference(_lastAccountFetchAt!) >= const Duration(seconds: 20))) {
      unawaited(refreshAll(quiet: true, forceAccount: true));
    }
  }

  void switchLine(int idx) {
    if (idx < 0 || idx >= lines.length || (activeLineIdx == idx && topTab == 0 && navTab == 0)) return;
    activeLineIdx = idx; topTab = navTab = 0;
    _savedActiveLineId = lines[idx].id;
    _prefs?.setString(_kLastActiveLineId, lines[idx].id);
    _emit(shell: true, inbox: true, lines: true);
    if (user != null) unawaited(refreshAll(quiet: true));
    if (aiSemiAuto) _scheduleAiPrefetch(activeLineOrNull);
  }

  void trackCodeCopy() => DxTrack.instance.log('code_copy', const {'kind': 'otp'});
  void trackNumberCopy() => DxTrack.instance.log('number_copy', const {'kind': 'line'});

  void markOtpCopied() {
    trackCodeCopy();
    final line = activeLineOrNull;
    if (line?.otp case final otp? when !otp.copied) {
      otp.copied = true; _copiedOtpIds.add(otp.id);
      unawaited(api.markRead(line!.id, ids: [otp.id]).catchError((Object _) => 0));
      _emit(shell: true, inbox: true);
    }
  }

  void markThreadRead(DxThread th) { if (th.unread) { th..unread = false..unreadCount = 0; _emit(shell: true, inbox: true, thread: true); } }
  Future<void> enableBatteryExempt() async { await Native.askNotify(); batteryExempt = true; _emit(wallet: true); }
  void dismissRenewCard() { renewDismissed = true; _emit(inbox: true, lines: true); }

  void _cancelAllPendingSends() {
    for (final t in _pendingSendTimers.values) { t.cancel(); }
    _pendingSendTimers.clear(); _prevThreadTimes.clear(); _knownOutboundStatus.clear();
    _deliveredShimmerEligibleIds.clear(); _deliveredShimmerPlayedIds.clear(); _sentTransitionAt.clear();
  }

  bool get aiAuto => aiSemiAuto;
  String _copilotKey(DxThread thread) => '${thread.leaseId}:${thread.peer}';
  DxCopilotSummaryDto? cachedCopilotSummary(DxThread thread) => _copilotSummaries[_copilotKey(thread)];
  bool isCopilotSummarizing(DxThread thread) => _inflightSummaries.containsKey(_copilotKey(thread));
  DxCopilotSummaryDto? cachedVisionResult(String messageId) => _copilotVisionByMsg[messageId];
  DxCopilotCallBriefDto? cachedCallBrief(DxThread thread) => _copilotCallBriefs[_copilotKey(thread)];

  String? _latestInboundMsgId(DxThread thread) {
    if (!thread.loadedFull) return null;
    for (int i = thread.messages.length - 1; i >= 0; i--) {
      final m = thread.messages[i];
      if (!m.isOut && !m.id.startsWith('summary_')) return m.id;
    }
    return null;
  }

  bool _isEmptyPlaceholderSummary(DxCopilotSummaryDto summary) =>
      summary.model == 'l0-filter' && summary.category == 'SYSTEM_NOTICE' && summary.filteredOtpCount == 0;

  bool _threadHasServerSyncedContent(DxThread thread) {
    if (thread.messages.isNotEmpty) {
      return thread.messages.any((m) =>
          !m.id.startsWith('local_') &&
          m.status != DxMsgStatus.glidingPending &&
          m.status != DxMsgStatus.sending &&
          m.status != DxMsgStatus.failed);
    }
    return thread.lastPreview?.trim().isNotEmpty == true;
  }

  /// Returns true when the thread has no cached summary or a newer inbound message arrived since caching.
  bool isCopilotSummaryStale(DxThread thread) {
    final key = _copilotKey(thread);
    final cached = _copilotSummaries[key];
    if (cached == null) return true;
    if (_isEmptyPlaceholderSummary(cached) && _threadHasServerSyncedContent(thread)) return true;
    final meta = _copilotSummaryMeta[key];
    if (meta == null) return true;
    final latestInId = _latestInboundMsgId(thread);
    if (latestInId != null && meta.latestInboundId != null && meta.latestInboundId != latestInId) {
      return true;
    }
    if (thread.lastDirection == 'IN' && thread.lastAt != null && meta.lastAtMs > 0) {
      if (thread.lastAt!.millisecondsSinceEpoch > meta.lastAtMs) return true;
    }
    return false;
  }

  void _reconcileSummaryMetaAfterDetailLoad(DxThread th) {
    final key = _copilotKey(th);
    final meta = _copilotSummaryMeta[key];
    final latestInId = _latestInboundMsgId(th);
    if (meta != null && meta.latestInboundId == null && latestInId != null) {
      _copilotSummaryMeta[key] = (
        latestInboundId: latestInId,
        lastAtMs: max(meta.lastAtMs, th.lastAt?.millisecondsSinceEpoch ?? 0),
        savedAtMs: meta.savedAtMs,
      );
      _persistAiSummariesDebounced();
    }
  }

  void _persistAiSummariesDebounced() {
    if (_copilotSummaries.isEmpty) return;
    final entries = _copilotSummaries.entries.toList()
      ..sort((a, b) => (_copilotSummaryMeta[b.key]?.savedAtMs ?? 0).compareTo(_copilotSummaryMeta[a.key]?.savedAtMs ?? 0));
    final payload = <String, dynamic>{};
    for (final e in entries.take(25)) {
      final meta = _copilotSummaryMeta[e.key];
      payload[e.key] = {
        'summary': e.value.toJson(),
        'latestInboundId': meta?.latestInboundId,
        'lastAtMs': meta?.lastAtMs ?? 0,
        'savedAtMs': meta?.savedAtMs ?? 0,
      };
    }
    _scheduleCacheWrite(aiSummariesJson: jsonEncode(payload));
  }

  void _scheduleAiPrefetch(DxLine? line) {
    if (!aiSemiAuto || _disposed || user == null || line == null) return;
    final now = DateTime.now();
    final candidates = line.threads
        .where((th) => th.canReply && !th.stopped && _threadHasServerSyncedContent(th))
        .take(8)
        .toList();
    for (final th in candidates) {
      final key = _copilotKey(th);
      if (!isCopilotSummaryStale(th)) continue;
      if (_inflightSummaries.containsKey(key) || _aiPrefetchQueuedKeys.contains(key)) continue;
      final failedAt = _aiPrefetchFailedAt[key];
      if (failedAt != null && now.difference(failedAt) < const Duration(seconds: 45)) continue;
      _aiPrefetchQueuedKeys.add(key);
      _aiPrefetchQueue.add(th);
    }
    _pumpAiPrefetch();
  }

  void _pumpAiPrefetch() {
    while (aiSemiAuto && !_disposed && user != null && _aiPrefetchActiveCount < 2 && _aiPrefetchQueue.isNotEmpty) {
      final th = _aiPrefetchQueue.removeAt(0);
      final key = _copilotKey(th);
      _aiPrefetchQueuedKeys.remove(key);
      if (!isCopilotSummaryStale(th) || _inflightSummaries.containsKey(key)) continue;
      _aiPrefetchActiveCount++;
      unawaited(
        summarizeThread(th, force: true, background: true).catchError((Object _) {
          _aiPrefetchFailedAt[key] = DateTime.now();
          return DxCopilotSummaryDto.fromJson(const {});
        }).whenComplete(() {
          _aiPrefetchActiveCount = max(0, _aiPrefetchActiveCount - 1);
          if (!_disposed && aiSemiAuto) _pumpAiPrefetch();
        }),
      );
    }
  }

  List<DxCopilotSuggestedReplyDto> suggestedRepliesForThread(DxThread thread) {
    final key = _copilotKey(thread);
    final vision = _visionQuickReplies[key];
    if (vision != null && vision.isNotEmpty) return vision;
    return _copilotSummaries[key]?.suggestedReplies ?? const [];
  }

  void attachActiveCallBrief(DxThread thread, DxCopilotCallBriefDto brief) {
    activeCallBrief = brief;
    activeCallBriefLeaseId = thread.leaseId;
    activeCallBriefPeer = thread.peer;
    _copilotCallBriefs[_copilotKey(thread)] = brief;
    _emit(thread: true, shell: true);
  }

  void clearActiveCallBrief() {
    if (activeCallBrief == null && activeCallBriefLeaseId == null && activeCallBriefPeer == null) return;
    activeCallBrief = null;
    activeCallBriefLeaseId = null;
    activeCallBriefPeer = null;
    _emit(shell: true);
  }

  void armPostCallFollowUp({required String leaseId, required String peer}) {
    final key = '$leaseId:$peer';
    final brief = _copilotCallBriefs[key];
    if (brief == null || brief.riskFlagged || brief.followUpDraftEn.trim().isEmpty) return;
    pendingPostCallFollowUpKey = key;
    _emit(thread: true);
  }

  void clearPendingPostCallFollowUp(DxThread thread) {
    if (pendingPostCallFollowUpKey == _copilotKey(thread)) {
      pendingPostCallFollowUpKey = null;
      _emit(thread: true);
    }
  }

  bool hasPendingPostCallFollowUp(DxThread thread) {
    final key = _copilotKey(thread);
    final brief = _copilotCallBriefs[key];
    return pendingPostCallFollowUpKey == key &&
        brief != null &&
        !brief.riskFlagged &&
        brief.followUpDraftEn.trim().isNotEmpty;
  }

  Future<DxCopilotSummaryDto> analyzeMessageMedia(
    DxThread thread,
    DxMessage msg, {
    bool force = false,
    String? questionZh,
  }) async {
    if (lineForLease(thread.leaseId) == null) throw DxApiError(404, 'LEASE_NOT_FOUND', 'Line not found');
    final scope = api.session;
    if (!force && _copilotVisionByMsg.containsKey(msg.id)) return _copilotVisionByMsg[msg.id]!;
    final res = await api.analyzeMmsMedia(
      thread.leaseId,
      thread.peer,
      messageId: msg.id,
      mediaId: msg.mediaId,
      questionZh: questionZh,
    );
    if (_disposed || scope != api.session) throw const DxSessionChanged();
    _copilotVisionByMsg[msg.id] = res;
    final key = _copilotKey(thread);
    if (res.suggestedReplies.isNotEmpty) {
      _visionQuickReplies[key] = res.suggestedReplies;
      String? latestInId;
      for (int i = thread.messages.length - 1; i >= 0; i--) {
        if (!thread.messages[i].isOut) {
          latestInId = thread.messages[i].id;
          break;
        }
      }
      if (latestInId == msg.id) {
        _copilotSummaries[key] = res;
      }
    } else {
      _visionQuickReplies.remove(key);
    }
    _emit(thread: true);
    return res;
  }

  Future<DxCopilotCallBriefDto> fetchCallBrief(
    DxThread thread, {
    bool force = false,
    String? goalZh,
  }) async {
    if (lineForLease(thread.leaseId) == null) throw DxApiError(404, 'LEASE_NOT_FOUND', 'Line not found');
    final scope = api.session;
    final key = _copilotKey(thread);
    if (!force && (goalZh == null || goalZh.trim().isEmpty) && _copilotCallBriefs.containsKey(key)) {
      return _copilotCallBriefs[key]!;
    }
    final res = await api.fetchCallBrief(thread.leaseId, thread.peer, goalZh: goalZh);
    if (_disposed || scope != api.session) throw const DxSessionChanged();
    _copilotCallBriefs[key] = res;
    _emit(thread: true);
    return res;
  }

  Future<DxCopilotSummaryDto> summarizeThread(DxThread thread, {bool force = false, bool background = false}) async {
    if (lineForLease(thread.leaseId) == null) throw DxApiError(404, 'LEASE_NOT_FOUND', 'Line not found');
    final scope = api.session;
    final key = _copilotKey(thread);
    if (!force && !isCopilotSummaryStale(thread) && _copilotSummaries.containsKey(key)) {
      return _copilotSummaries[key]!;
    }
    if (_inflightSummaries[key] case final existing?) return existing;
    if (!background) {
      DxTrack.instance.log('screen_view', const {'screen': 'messages', 'panel': 'copilot_summary'});
    }
    final fut = () async {
      final res = await api.summarizeThread(thread.leaseId, thread.peer);
      if (_disposed || scope != api.session) throw const DxSessionChanged();
      if (_isEmptyPlaceholderSummary(res) && !_threadHasServerSyncedContent(thread)) {
        return res;
      }
      _visionQuickReplies.remove(key);
      _copilotSummaries[key] = res;
      _aiPrefetchFailedAt.remove(key);
      _copilotSummaryMeta[key] = (
        latestInboundId: _latestInboundMsgId(thread) ?? _copilotSummaryMeta[key]?.latestInboundId,
        lastAtMs: thread.lastAt?.millisecondsSinceEpoch ?? DateTime.now().millisecondsSinceEpoch,
        savedAtMs: DateTime.now().millisecondsSinceEpoch,
      );
      _persistAiSummariesDebounced();
      _emit(thread: true, inbox: true);
      return res;
    }();
    _inflightSummaries[key] = fut;
    _emit(thread: true, legacy: false);
    fut.whenComplete(() {
      if (identical(_inflightSummaries[key], fut)) {
        _inflightSummaries.remove(key);
        if (!_disposed) _emit(thread: true, legacy: false);
      }
    });
    return fut;
  }

  Future<DxMmsUploadDto> uploadMmsMedia({
    required String leaseId,
    required String fileName,
    required String contentType,
    required String dataBase64,
  }) async {
    final line = _requireSendingLine(leaseId, mms: true);
    return api.uploadMmsMedia(
      leaseId: line.id,
      fileName: fileName,
      contentType: contentType,
      dataBase64: dataBase64,
    );
  }

  Future<DxMessage?> sendMmsMessage(
    DxThread th, {
    String content = '',
    String? subject,
    String mediaType = 'image_text',
    List<String> mediaUrls = const [],
    String? mediaLabel,
    String? voiceDuration,
    void Function(String err)? onError,
    DxMessage? retry,
  }) async {
    final isAudio = mediaType == 'audio';
    final line = _sendingLine(th, onError, mms: true, mmsVoice: isAudio);
    if (line == null) return null;
    final cleanText = content.trim();
    if (cleanText.isEmpty && mediaUrls.isEmpty) {
      onError?.call(zh ? '原彩信正文和附件不可用' : 'The original MMS content and attachment are unavailable');
      return null;
    }
    final idem = retry?.retrySameKey == true ? (retry!.idempotencyKey ?? dxUuid4()) : dxUuid4();
    final scope = api.session;
    final msg = retry ?? DxMessage(
      id: 'local_${DateTime.now().microsecondsSinceEpoch}',
      isOut: true,
      text: cleanText,
      kind: isAudio ? DxMsgKind.voiceNote : DxMsgKind.mmsPhoto,
      mediaUrl: mediaUrls.firstOrNull,
      mediaUrls: List.unmodifiable(mediaUrls),
      mediaLabel: mediaLabel ?? (isAudio ? 'voice.m4a' : 'MMS'),
      voiceDuration: voiceDuration,
      mmsSubject: subject,
      mediaType: mediaType,
      time: zh ? '刚刚' : 'Now',
      at: DateTime.now(),
    );
    msg..status = DxMsgStatus.sending..idempotencyKey = idem..errorText = null..isUncertain = false;
    if (retry == null) th.messages.add(msg);
    th..lastDirection = 'OUT'..lastStatus = 'PENDING'..lastAt = msg.at..lastPreview = cleanText.isEmpty ? (isAudio ? (zh ? '[语音消息]' : '[Voice]') : '[MMS]') : cleanText;
    _emit(thread: true, inbox: true);
    try {
      final out = await api.sendMms(
        leaseId: line.id,
        to: th.peer,
        idempotencyKey: idem,
        content: cleanText,
        subject: subject,
        mediaType: mediaType,
        mediaUrls: mediaUrls,
      );
      if (_disposed || scope != api.session) return null;
      final st = _mapOutboundStatus(out.status);
      th.lastStatus = out.status;
      _trackOutbound(out.id, st, DateTime.now(), fromSend: true);
      _fpLineThreads.remove(line.id);
      final key = '${line.id}:${th.peer}';
      _fpThreadDetail.remove(key);
      _lastSyncedOpenThreadSummary.remove(key);
      if (_copilotSummaries[key] case final prev? when _isEmptyPlaceholderSummary(prev)) {
        _copilotSummaries.remove(key);
        _copilotSummaryMeta.remove(key);
      }
      msg
        ..id = out.id
        ..status = st
        ..isUncertain = st == DxMsgStatus.uncertain
        ..retrySameKey = false
        ..errorText = _errFromCode(out.errorCode);
      _emit(thread: true, inbox: true);
      _adjustPollingCadence();
      return msg;
    } catch (e) {
      if (_disposed || scope != api.session) return null;
      final errMsg = dxErrorText(e, zh: zh);
      msg
        ..status = DxMsgStatus.failed
        ..retrySameKey = e is DxApiError && e.status == 0
        ..errorText = errMsg;
      _emit(thread: true, inbox: true);
      if (e is DxApiError && e.code == 'RECIPIENT_OPTED_OUT') th.stopped = true;
      onError?.call(errMsg);
      return msg;
    }
  }

  Future<DxCopilotDraftDto> draftReply(DxThread thread, {required String intentZh, String tone = 'NATURAL'}) =>
      draftForPeer(thread.peer, leaseId: thread.leaseId, intentZh: intentZh, tone: tone);

  /// Drafts an English SMS for any US peer (works even before any prior conversation exists).
  Future<DxCopilotDraftDto> draftForPeer(String peer, {String? leaseId, required String intentZh, String tone = 'NATURAL'}) async {
    final line = leaseId == null ? activeLineOrNull : lineForLease(leaseId);
    if (line == null) throw DxApiError(404, 'LEASE_NOT_FOUND', 'Line not found');
    final clean = dxNormalizeUsPhone(peer) ?? (peer.trim().isNotEmpty ? peer.trim() : '+10000000000');
    return api.draftReply(line.id, clean, intentZh: intentZh, tone: tone);
  }

  Future<void> loadSupport({bool force = false}) async {
    if (!force && supportContact != null) return;
    try {
      final v = await api.supportContact();
      if (_disposed) return;
      supportContact = v;
      _emit(wallet: true);
    } catch (_) {
      if (force) rethrow;
    }
  }

  Future<void> updateDisplayName(String name) async {
    await api.updateDisplayName(name);
    final u = await api.me();
    if (_disposed || u == null) return;
    _applyUser(u);
    _emit(wallet: true, shell: true);
  }

  Future<void> sendFeedback({required String body, String? contact, String? appVersion}) async {
    String? dev;
    try { dev = await Native.device(); } catch (_) {}
    await api.sendFeedback(body: body, contact: contact, appVersion: appVersion, device: dev, lang: zh ? 'zh' : 'en');
    DxTrack.instance.log('feedback_send', {'has_contact': contact != null && contact.trim().isNotEmpty});
  }

  List<DxBatchJobDto> batchJobsForLease(String leaseId) => _batchJobsByLease[leaseId] ?? const [];

  Future<List<DxBatchJobDto>> refreshBatchJobs(String leaseId) async {
    if (lineForLease(leaseId) == null) return const [];
    final scope = api.session;
    try {
      final list = await api.listBatchJobs(leaseId);
      if (_disposed || scope != api.session) return const [];
      _batchJobsByLease[leaseId] = list;
      _emit(inbox: true, legacy: false);
      return list;
    } catch (_) {
      return _batchJobsByLease[leaseId] ?? const [];
    }
  }

  Future<DxBatchJobDto> createBatchJob({
    required String leaseId,
    required String kind,
    String? title,
    int intervalSec = 3,
    required List<Map<String, dynamic>> items,
  }) async {
    _requireSendingLine(leaseId);
    final job = await api.createBatchJob(leaseId, kind: kind, title: title, intervalSec: intervalSec, items: items);
    final prev = List<DxBatchJobDto>.of(_batchJobsByLease[leaseId] ?? const []);
    prev.removeWhere((j) => j.id == job.id);
    prev.insert(0, job);
    _batchJobsByLease[leaseId] = prev;
    _emit(inbox: true);
    return job;
  }

  Future<DxBatchJobDto> pauseBatchJob(String leaseId, String jobId) async {
    final job = await api.pauseBatchJob(leaseId, jobId);
    _upsertBatchJob(leaseId, job);
    return job;
  }

  Future<DxBatchJobDto> resumeBatchJob(String leaseId, String jobId) async {
    final job = await api.resumeBatchJob(leaseId, jobId);
    _upsertBatchJob(leaseId, job);
    return job;
  }

  Future<DxBatchJobDto> cancelBatchJob(String leaseId, String jobId) async {
    final job = await api.cancelBatchJob(leaseId, jobId);
    _upsertBatchJob(leaseId, job);
    return job;
  }

  void _upsertBatchJob(String leaseId, DxBatchJobDto job) {
    final list = List<DxBatchJobDto>.of(_batchJobsByLease[leaseId] ?? const []);
    final idx = list.indexWhere((j) => j.id == job.id);
    if (idx >= 0) {
      list[idx] = job;
    } else {
      list.insert(0, job);
    }
    _batchJobsByLease[leaseId] = list;
    _emit(inbox: true);
  }

  Future<DxCopilotBatchReplyDto> batchReplyCopilot({
    required String leaseId,
    required List<String> peers,
    String instructionZh = '',
    String tone = 'NATURAL',
  }) async {
    if (lineForLease(leaseId) == null) throw DxApiError(404, 'LEASE_NOT_FOUND', 'Line not found');
    return api.batchReplyCopilot(leaseId, peers: peers, instructionZh: instructionZh, tone: tone);
  }

  @override
  void dispose() {
    _disposed = true;
    WidgetsBinding.instance.removeObserver(this);
    api.onSessionExpired = null; api.cancelRequests();
    _clockTimer?.cancel(); _pollTimer?.cancel(); _cacheWriteTimer?.cancel();
    _cancelAllPendingSends();
    for (final n in <ChangeNotifier>[
      skyHourNotifier, skyPaletteNotifier, skyStyleNotifier, skySpeedNotifier, skyInteractiveNotifier,
      shellVersion, inboxVersion, linesVersion, walletVersion, activeThreadVersion, lastStripeCheckResult,
    ]) { n.dispose(); }
    super.dispose();
  }
}

DxMsgStatus _mapOutboundStatus(String? status) => switch (status?.toUpperCase()) {
  'PENDING' || 'SUBMITTING' || 'QUEUED' || 'SENDING' => DxMsgStatus.sending,
  'SENT' => DxMsgStatus.sent, 'DELIVERED' => DxMsgStatus.delivered,
  'UNCERTAIN' => DxMsgStatus.uncertain, 'FAILED' || 'UNDELIVERABLE' => DxMsgStatus.failed, _ => DxMsgStatus.sent,
};

String _formatOtpDigits(String raw) {
  final c = raw.replaceAll(DxStore._reWhitespace, '');
  return (c.length == 6 && DxStore._reSixDigits.hasMatch(c)) ? '${c.substring(0, 3)} ${c.substring(3)}' : c;
}

String _formatShortTime(DateTime dt, {required bool zh}) {
  final l = dt.toLocal(), now = DateTime.now();
  if (l.year == now.year && l.month == now.month && l.day == now.day) return '${l.hour.toString().padLeft(2, '0')}:${l.minute.toString().padLeft(2, '0')}';
  final y = now.subtract(const Duration(days: 1));
  if (l.year == y.year && l.month == y.month && l.day == y.day) return zh ? '昨天' : 'Yesterday';
  return zh ? '${l.month}/${l.day}' : _monthEn(l.month, l.day);
}

String _formatAgo(DateTime dt, {required bool zh}) {
  final d = DateTime.now().difference(dt.toLocal());
  if (d.inSeconds < 60) return zh ? '刚刚' : 'Just now';
  if (d.inMinutes < 60) return zh ? '${d.inMinutes} 分钟前' : '${d.inMinutes}m ago';
  if (d.inHours < 24) return zh ? '${d.inHours} 小时前' : '${d.inHours}h ago';
  return _formatShortTime(dt, zh: zh);
}

String _monthEn(int m, int d) {
  const names = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${names[m.clamp(1, 12)]} $d';
}
