import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'ambient.dart';
import 'reveal_stage.dart';
import 'paint/city_art.dart';
import 'paint/logo.dart';
import 'pick_page.dart';
import 'topup_page.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// Buying a number as a blind box. Each pack is a real first-period tier (3–10 / 11–20 / 21–30 days left).
/// Swipe = pay: pick a random number in the tier → hold it → order it from the balance (the shake covers the wait)
/// → tear → the real number is revealed. Area code is optional.
class PacksPage extends StatefulWidget {
  const PacksPage({super.key, required this.state, required this.active, required this.onBack, required this.onImmersive, required this.onOpenLease});
  final AppState state;
  final bool active;
  final VoidCallback onBack;
  final ValueChanged<String> onOpenLease;

  /// True while a pack is being paid for, torn or revealed: the tab bar steps aside for that, and only that.
  final ValueChanged<bool> onImmersive;
  @override
  State<PacksPage> createState() => _PacksPageState();
}

enum _Phase { idle, paying, tear, open }

/// One purchase in progress: the held number, the price the buyer confirmed and the order's idempotency key.
/// It outlives a failed swipe and is saved before the order POST, so a restart can replay that same order
/// (the server returns the original one for the same key) instead of drawing and paying for a second number.
class _Attempt {
  _Attempt(NumberHold hold, this.plan, this.tier, this.area)
      : holdId = hold.id, expiresAt = hold.expiresAt, key = uuid4();

  _Attempt.restore(Map<String, dynamic> data)
      : holdId = data['holdId'] as String,
        plan = Plan.fromJson(data['plan'] as Map<String, dynamic>),
        tier = Tier.fromJson(data['tier'] as Map<String, dynamic>),
        area = data['area'] as String?,
        key = data['key'] as String,
        expiresAt = null {
    sent = true;
  }

  final String holdId;
  final DateTime? expiresAt;
  final Plan plan;
  final Tier tier;
  final String? area;
  final String key;

  /// The order request went out; until a replay answers, it may already have been charged.
  bool sent = false;

  Map<String, Object?> toJson() => {
    'holdId': holdId,
    'plan': {'days': plan.days, 'points': plan.points, 'quoteVersion': plan.quoteVersion},
    'tier': {'minDays': tier.minDays, 'maxDays': tier.maxDays, 'points': tier.points, 'available': tier.available},
    'area': area,
    'key': key,
  };

  bool matches(Tier t, String? a) => t.minDays == tier.minDays && t.maxDays == tier.maxDays && a == area;
  bool get expired => expiresAt != null && !expiresAt!.isAfter(DateTime.now());
}

class _PacksPageState extends State<PacksPage> with TickerProviderStateMixin {
  final _pc = PageController(viewportFraction: .52);
  int _cur = 0;
  _Phase _phase = _Phase.idle;
  double _tear = 0;
  bool _tornAway = false;
  late final AnimationController _shake = AnimationController(vsync: this, duration: const Duration(milliseconds: 450));
  String? _number;
  String? _leaseId;
  int _days = 30;
  bool _rare = false;
  int _round = 0;
  TierStock? _stock;
  List<AreaStock> _areas = const [];
  String? _area;
  String? _err;
  bool _loading = false;
  _Attempt? _attempt;
  late final Object _session;
  late final String? _attemptKey;
  final _attempts = SharedPreferencesAsync();
  bool _restored = false;
  int _catalogRequest = 0;

  bool get _current => mounted && _session == widget.state.session;

  List<Tier> get _tiers => _stock?.tiers ?? const [];
  Tier? get _tier => _tiers.isEmpty ? null : _tiers[_cur.clamp(0, _tiers.length - 1)];
  int get _balance => widget.state.user?.pointsBalance ?? 0;

  /// A sent order whose outcome is unknown: the next swipe only asks for that order's result.
  bool get _unresolved => _attempt?.sent == true;

  /// What the swipe charges: a price the buyer has been shown after locking, else the pack's listed price.
  int get _price {
    final a = _attempt, t = _tier!;
    return a != null && (a.sent || a.matches(t, _area)) ? a.plan.points : t.points;
  }

  @override
  void initState() {
    super.initState();
    _session = widget.state.session;
    final account = widget.state.user?.raw['id'];
    _attemptKey = account is String && account.isNotEmpty ? 'opening:${Api.base}:$account' : null;
    _restoreAttempt();
  }

  Future<void> _restoreAttempt() async {
    try {
      final key = _attemptKey;
      if (key == null) throw StateError('Missing account ID');
      final json = await _attempts.getString(key);
      _Attempt? attempt;
      if (json != null) {
        try {
          attempt = _Attempt.restore(jsonDecode(json) as Map<String, dynamic>);
        } catch (_) {
          try {
            await _attempts.remove(key);
          } catch (_) {}
        }
      }
      if (!_current) return;
      setState(() {
        _restored = true;
        _attempt = attempt;
        _err = null;
        if (attempt != null) {
          _area = attempt.area;
          _cur = 0;
          _stock = TierStock([Tier(attempt.tier.minDays, attempt.tier.maxDays, attempt.plan.points, attempt.tier.available)], null);
          _err = L('上一单的结果还没确认，滑动可查询这一单。', 'The last order isn\'t confirmed yet. Swipe to check that order.');
        }
      });
      if (attempt == null) _load();
    } catch (_) {
      if (_current) setState(() => _err = L('暂时无法读取上一单记录，请重试', 'Couldn\'t read the last order, please try again'));
    }
  }

  Future<void> _load() async {
    if (!_current || !_restored || _unresolved) return;
    final request = ++_catalogRequest;
    final area = _area;
    setState(() => _loading = true);
    try {
      final r = await Future.wait([widget.state.api.tiers(area: area), if (_areas.isEmpty) widget.state.api.areas()]);
      if (!_current || request != _catalogRequest) return;
      setState(() {
        _stock = r[0] as TierStock;
        if (r.length > 1) _areas = (r[1] as List<AreaStock>).where((a) => a.available > 0).toList();
        if (_attempt == null) _err = null;
      });
    } catch (e) {
      if (_current && request == _catalogRequest && _attempt == null) setState(() => _err = errorText(e));
    } finally {
      if (_current && request == _catalogRequest) setState(() => _loading = false);
    }
  }

  @override
  void didUpdateWidget(PacksPage old) {
    super.didUpdateWidget(old);
    if (_current && widget.active && !old.active) {
      _reset();
      _ambient();
      _load();
    }
  }

  @override
  void dispose() {
    final a = _attempt;
    if (_session == widget.state.session && a != null && !a.sent) {
      unawaited(widget.state.api.releaseHold(a.holdId).catchError((_) {}));
    }
    _shake.dispose();
    _pc.dispose();
    super.dispose();
  }

  /// Pack art: the chosen area's skyline, else one look per tier.
  AreaInfo _info(int i) {
    const looks = ['305', '917', '213'];
    final base = _area != null && areaInfo(_area!).kind != CityKind.generic ? areaInfo(_area!) : areaInfo(looks[i % looks.length]);
    final t = i < _tiers.length ? _tiers[i] : null;
    return AreaInfo(base.city, t == null ? base.en : '${t.minDays}–${t.maxDays} DAYS LEFT', base.kind, base.g);
  }

  String _packLabel(int i) => i < _tiers.length ? '${_tiers[i].maxDays}' : '?';
  void _ambient() => Ambient.set([_info(_cur).g[1], _info(_cur).g[2]]);

  @override
  void setState(VoidCallback fn) {
    super.setState(fn);
    widget.onImmersive(_phase != _Phase.idle);
  }

  void _reset() => setState(() {
        if (_phase == _Phase.open && _stock?.tiers.length == 1) _loadAfterReveal();
        _phase = _Phase.idle;
        _tear = 0;
        _tornAway = false;
        _number = null;
        _leaseId = null;
        _round++;
      });

  void _loadAfterReveal() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current) _load();
    });
  }

  /// Back to the idle pack with a note (the buyer has to act again).
  void _halt(String? note) {
    if (!_current) return;
    _shake.stop();
    _shake.value = 0;
    setState(() {
      _phase = _Phase.idle;
      _round++;
      _err = note;
    });
  }

  // These responses come from the original order POST, after the server checks for an idempotent replay.
  static bool _rejectedOrder(Object e) => e is ApiError && const {
    'HOLD_NOT_FOUND', 'HOLD_EXPIRED', 'NUMBER_TAKEN', 'PRICE_CHANGED', 'PLAN_UNAVAILABLE', 'INSUFFICIENT_POINTS',
  }.contains(e.code);

  /// No answer, or a server-side failure: the order may have been created and charged.
  static bool _outcomeUnknown(Object e) => e is! ApiError || e.status == 0 || e.status >= 500;

  Future<void> _forgetAttempt() async {
    if (_current) _attempt = null;
    try {
      await _attempts.remove(_attemptKey!);
    } catch (_) {
      // The order's outcome is already known; a stale saved key only replays it again.
    }
  }

  Future<void> _pay() async {
    if (!_current || !_restored || _phase != _Phase.idle) return;
    if (_attemptKey == null) {
      _halt(L('请重新登录后再试', 'Please sign in again and retry'));
      return;
    }
    final t = _tier;
    if (t == null) return;
    final api = widget.state.api;
    final area = _area;
    final replay = _unresolved;
    final confirmedPrice = _price;
    HapticFeedback.mediumImpact();
    setState(() {
      _phase = _Phase.paying;
      _err = null;
    });
    _shake.repeat();
    var a = _attempt;
    if (a != null && !a.sent && (!a.matches(t, area) || a.expired)) {
      unawaited(api.releaseHold(a.holdId).catchError((_) {}));
      a = _attempt = null;
    }

    var ordered = false;
    try {
      Order? order;
      for (var draw = 0; order == null; draw++) {
        try {
          if (a == null) {
            if (confirmedPrice > _balance) throw ApiError(409, 'INSUFFICIENT_POINTS', '');
            final number = await api.pick(t, area: area);
            if (!_current) return;
            final hold = await api.hold(number);
            if (!_current) return;
            final plan = hold.basePlan;
            if (plan == null) {
              unawaited(api.releaseHold(hold.id).catchError((_) {}));
              throw ApiError(409, 'PLAN_UNAVAILABLE', '');
            }
            a = _attempt = _Attempt(hold, plan, t, area);
            if (plan.points != confirmedPrice) {
              HapticFeedback.heavyImpact();
              _halt(L('这一包的价格刚更新为 ${usd(plan.points)}（之前显示 ${usd(confirmedPrice)}）。号码已为你锁定，确认的话再滑一次。', 'This pack\'s price just changed to ${usd(plan.points)} (was ${usd(confirmedPrice)}). The number is held for you — swipe again to confirm.'));
              _load();
              return;
            }
          }
          if (!a.sent) {
            if (a.plan.points > _balance) throw ApiError(409, 'INSUFFICIENT_POINTS', '');
            await _attempts.setString(_attemptKey, jsonEncode(a.toJson()));
            if (!_current) return;
            a.sent = true;
          }
          try {
            order = await api.rent(a.holdId, a.plan, a.key);
            ordered = true;
            if (!_current) return;
          } catch (e) {
            if (!_current) return;
            if (_rejectedOrder(e)) {
              await _forgetAttempt();
              if (!_current) return;
              unawaited(api.releaseHold(a.holdId).catchError((_) {}));
              a = null;
            }
            rethrow;
          }
        } on ApiError catch (e) {
          // A replay swipe is only ever for the saved attempt, even when the original hold was lost.
          if (replay || e.code != 'NUMBER_TAKEN' || draw > 0 || a != null) rethrow;
        }
      }
      var o = order;
      for (var i = 0; i < 12 && o.status == 'PENDING'; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 1500));
        if (!_current) return;
        o = await api.order(o.id);
        if (!_current) return;
      }
      if (o.status != 'COMPLETED' && o.status != 'FAILED') {
        HapticFeedback.heavyImpact();
        _halt(L('号码还在开通中，稍后会出现在「号码」页。再滑一次只会查询这一单，不会重复扣款。', 'The number is still being set up and will appear under Numbers. Swiping again only checks this order — no second charge.'));
        widget.state.refreshUser();
        widget.state.refresh();
        return;
      }
      await _forgetAttempt();
      if (!_current) return;
      if (o.status == 'FAILED') throw ApiError(409, 'ORDER_FAILED', o.failureReason ?? L('号码没有开通成功，扣款已退回余额', 'The number couldn\'t be set up; the charge went back to your balance'));
      _shake.stop();
      _shake.value = 0;
      HapticFeedback.lightImpact();
      _number = o.number.startsWith('+1') ? o.number.substring(2) : o.number;
      _leaseId = o.leaseId;
      _days = o.expiresAt == null ? t.maxDays : math.max(1, (o.expiresAt!.difference(DateTime.now()).inHours / 24).ceil());
      setState(() => _phase = _Phase.tear);
      widget.state.refreshUser();
      widget.state.refresh();
    } catch (e) {
      if (!_current) return;
      HapticFeedback.heavyImpact();
      final cur = _attempt;
      if (cur != null && cur.sent && (ordered || _outcomeUnknown(e))) {
        _halt(L('暂时无法确认这一单的结果。再滑一次只会查询这一单，不会重复扣款。', 'Couldn\'t confirm this order yet. Swiping again only checks it — no second charge.'));
        widget.state.refreshUser();
        return;
      }
      if (cur != null) {
        await _forgetAttempt();
        if (!_current) return;
        unawaited(api.releaseHold(cur.holdId).catchError((_) {}));
      }
      final short = e is ApiError && e.code == 'INSUFFICIENT_POINTS';
      _halt(short ? null : errorText(e));
      if (short) {
        _askTopUp(confirmedPrice);
      }
      if (_attempt == null) _load();
    }
  }

  /// Self-pick; a bought number opens in 号码 like a pack's reveal would.
  Future<void> _pickOwn() async {
    final leaseId = await openPick(context, widget.state);
    if (!mounted) return;
    _load();
    if (leaseId != null) widget.onOpenLease(leaseId);
  }

  void _askTopUp(int price) {
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: Colors.transparent,
      builder: (ctx) => Container(
        margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        padding: EdgeInsets.fromLTRB(22, 22, 22, 20 + MediaQuery.paddingOf(ctx).bottom),
        decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(L('余额不够开这一包', 'Not enough balance for this pack'), style: ts(22, w: FontWeight.w800)),
          const SizedBox(height: 6),
          Text(L('这一包 ${usd(price)}，你的余额 ${usd(_balance)}，还差 ${usd(math.max(0, price - _balance))}。', 'This pack is ${usd(price)}, your balance is ${usd(_balance)}, short by ${usd(math.max(0, price - _balance))}.'), style: ts(14.5, w: FontWeight.w500, c: C.muted, h: 1.5)),
          const SizedBox(height: 20),
          Press(
            onTap: () {
              Navigator.pop(ctx);
              openTopUp(context, widget.state);
            },
            child: Container(height: 56, alignment: Alignment.center, decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('去充值', 'Top up'), style: ts(15.5, w: FontWeight.w800, c: Colors.white))),
          ),
        ]),
      ),
    );
  }

  void _open() {
    final rest = _number!.substring(3);
    _rare = RegExp(r'(\d)\1{2,}|520|1314|8888|6666').hasMatch(rest);
    HapticFeedback.heavyImpact();
    setState(() => _tornAway = true);
    // Let the strip fly off and the pack drop before the stage takes over.
    Future.delayed(const Duration(milliseconds: 380), () {
      if (_current) setState(() => _phase = _Phase.open);
    });
  }

  void _areaSheet() {
    HapticFeedback.selectionClick();
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) => DraggableScrollableSheet(
        initialChildSize: .6,
        maxChildSize: .9,
        minChildSize: .35,
        expand: false,
        builder: (ctx, sc) => Container(
          margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
          decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
          child: ListView(controller: sc, padding: const EdgeInsets.fromLTRB(18, 14, 18, 30), children: [
            Center(child: Container(width: 40, height: 5, margin: const EdgeInsets.only(bottom: 14), decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3)))),
            Text(L('选区号', 'Area code'), style: ts(22, w: FontWeight.w800)),
            const SizedBox(height: 2),
            Text(L('不在意的话选「任意」，库存最多。', 'Not fussy? "Any" has the most numbers.'), style: ts(13.5, w: FontWeight.w500, c: C.muted)),
            const SizedBox(height: 14),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final a in [null, ..._areas])
                Press(
                  onTap: () {
                    Navigator.pop(ctx);
                    setState(() => _area = a?.code);
                    _ambient();
                    _load();
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    decoration: BoxDecoration(color: _area == a?.code ? C.ink : C.surface, borderRadius: BorderRadius.circular(14)),
                    child: Text.rich(TextSpan(children: [
                      TextSpan(text: a == null ? L('任意', 'Any') : a.code, style: ts(15, w: FontWeight.w800, c: _area == a?.code ? Colors.white : C.ink)),
                      if (a != null) TextSpan(text: '  ${areaInfo(a.code).kind != CityKind.generic ? '${areaInfo(a.code).city} · ' : a.city.isNotEmpty ? '${a.city} · ' : ''}${a.available}${L(' 个', '')}', style: ts(12, w: FontWeight.w500, c: _area == a.code ? const Color(0xB3FFFFFF) : C.muted)),
                    ])),
                  ),
                ),
            ]),
          ]),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final bottom = MediaQuery.paddingOf(context).bottom;
    return Stack(children: [
      Column(children: [
        SizedBox(height: top + 6),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 18),
          child: Row(children: [
            // The other way to buy: choose the exact number (city, memorable digits) instead of a random one.
            Press(
              onTap: _phase == _Phase.idle && !_unresolved ? _pickOwn : null,
              child: Container(
                height: 36,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(99)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  const Icon(Icons.search_rounded, size: 17),
                  const SizedBox(width: 5),
                  Text(L('自选号码', 'Pick a number'), style: ts(13.5, w: FontWeight.w800)),
                ]),
              ),
            ),
            const Spacer(),
            Press(
              onTap: _phase == _Phase.idle ? () => openTopUp(context, widget.state) : null,
              child: Container(
                height: 36,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(99)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  const Icon(Icons.account_balance_wallet_rounded, size: 16),
                  const SizedBox(width: 6),
                  Text(usd(_balance), style: ts(13.5, w: FontWeight.w800)),
                ]),
              ),
            ),
          ]),
        ),
        Expanded(
          child: LayoutBuilder(builder: (context, box) {
            // The pack takes the room it has (it used to stop at 330 and leave a blank band on tall phones).
            // …but no wider than its page slot allows, or the next pack is drawn over it.
            final ph = math.min(math.min(box.maxHeight - 24, 420.0), box.maxWidth * .6 * 1.5);
            final pw = ph / 1.5;
            return PageView.builder(
              controller: _pc,
              physics: _phase == _Phase.idle && !_unresolved ? const BouncingScrollPhysics() : const NeverScrollableScrollPhysics(),
              itemCount: _tiers.length,
              onPageChanged: (i) {
                HapticFeedback.selectionClick();
                setState(() => _cur = i);
                _ambient();
              },
              itemBuilder: (context, i) => AnimatedBuilder(
                animation: _pc,
                builder: (context, child) {
                  final page = _pc.positions.length == 1 && _pc.position.haveDimensions ? _pc.page ?? _cur.toDouble() : _cur.toDouble();
                  final d = i - page;
                  final away = _phase != _Phase.idle && i != _cur;
                  // Neighbours shrink and turn their inner edge away, so the pack in front is never covered
                  // (PageView paints later pages on top; z offsets don't change that).
                  final sc = 1 - math.min(d.abs(), 1.5) * .2;
                  final m = Matrix4.identity()
                    ..setEntry(3, 2, .001)
                    ..multiply(Matrix4.translationValues(away ? d.sign * 260 : d * pw * .06, 0, -d.abs() * 140))
                    ..rotateY(d * .45)
                    ..multiply(Matrix4.diagonal3Values(sc, sc, 1));
                  return AnimatedOpacity(duration: M.mid, opacity: away ? 0.0 : (1 - math.max(0.0, d.abs() - 1.4)).clamp(0.0, 1.0).toDouble(), child: Transform(alignment: Alignment.center, transform: m, child: child));
                },
                child: Center(child: _pack(i, pw, ph)),
              ),
            );
          }),
        ),
        AnimatedPadding(
          duration: M.mid,
          curve: M.ease,
          // Leaves room for the tab bar while browsing; the bar hides once a pack is opened.
          padding: EdgeInsets.fromLTRB(22, 0, 22, (_phase == _Phase.idle ? 92 : 18) + bottom),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (_tier == null)
              SizedBox(
                height: 150,
                child: Center(
                  child: _err != null
                      ? Column(mainAxisSize: MainAxisSize.min, children: [
                          Text(_err!, textAlign: TextAlign.center, style: ts(14, w: FontWeight.w600, c: C.red)),
                          const SizedBox(height: 10),
                          Press(onTap: _restored ? _load : _restoreAttempt, child: Text(L('重试', 'Retry'), style: ts(14, w: FontWeight.w800))),
                        ])
                      : const CircularProgressIndicator(strokeWidth: 2.4, color: C.ink),
                ),
              )
            else ...[
              // All tiers side by side, so they can be compared without swiping through the packs one by one.
              _tierBar(),
              const SizedBox(height: 12),
              // One short tip: how long it lasts and what keeping it costs (2026-11-23: the two explanatory lines went).
              AnimatedSwitcher(
                duration: M.fast,
                child: Row(key: ValueKey('$_cur-${_tier!.minDays}-${_stock?.monthly}'), children: [
                  const Icon(Icons.info_outline_rounded, size: 14, color: C.muted),
                  const SizedBox(width: 5),
                  Expanded(
                    child: Text(
                      [
                        L('可用 ${_tier!.minDays}–${_tier!.maxDays} 天', '${_tier!.minDays}–${_tier!.maxDays} days'),
                        if (_stock?.monthly != null) L('续费 ${usd(_stock!.monthly!)}/30 天', 'renew ${usd(_stock!.monthly!)}/30 days'),
                      ].join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: ts(12, w: FontWeight.w500, c: C.muted),
                    ),
                  ),
                ]),
              ),
              const SizedBox(height: 12),
              Row(children: [
                Press(
                  onTap: _phase == _Phase.idle && !_unresolved ? _areaSheet : null,
                  child: Container(
                    height: 36,
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
                    child: Row(children: [
                      Text(_area == null ? L('区号 · 任意', 'Area · any') : L('区号 · $_area', 'Area · $_area'), style: ts(13, w: FontWeight.w800, c: Colors.white)),
                      const SizedBox(width: 2),
                      const Icon(Icons.expand_more_rounded, size: 18, color: Colors.white),
                    ]),
                  ),
                ),
                const Spacer(),
                Text(_tier!.available > 0 ? L('这一档还剩 ${_tier!.available} 个', '${_tier!.available} left in this pack') : L('这一档暂时售罄', 'This pack is sold out'), style: ts(13, w: FontWeight.w700, c: _tier!.available > 0 ? C.muted : C.red)),
              ]),
              if (_err != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(_err!, style: ts(13, w: FontWeight.w600, c: C.red))),
              const SizedBox(height: 16),
              _SwipeToPay(
                key: ValueKey('swipe$_round'),
                label: switch (_phase) {
                  _Phase.idle when _unresolved => L('再滑一次 · 查询上一单结果', 'Swipe again · check the last order'),
                  _Phase.idle => _tier!.available == 0 ? L('这一档售罄了', 'Sold out') : (_price > _balance ? L('余额不足 · 滑动去充值', 'Low balance · swipe to top up') : L('滑动支付 ${usd(_price)} · 开包', 'Swipe to pay ${usd(_price)} · open')),
                  _Phase.paying when _unresolved => L('正在查询开通结果…', 'Checking the order…'),
                  _Phase.paying => L('正在扣款、分配号码…', 'Charging and picking your number…'),
                  _ => L('号码到了 · 沿虚线撕开', 'Your number is here · tear along the line'),
                },
                locked: _phase != _Phase.idle || (!_unresolved && (_tier!.available == 0 || _loading)),
                onDone: !_unresolved && _price > _balance
                    ? () {
                        setState(() => _round++);
                        _askTopUp(_price);
                      }
                    : _pay,
              ),
            ],
            // Only while a previous order is unconfirmed: the swipe then checks it instead of buying again.
            if (_unresolved) ...[
              const SizedBox(height: 12),
              Center(child: Text(L('继续查询上一单，不会重复扣款', 'Checks the last order again — no second charge'), style: ts(12, w: FontWeight.w500, c: C.muted))),
            ],
          ]),
        ),
      ]),
      if (_phase == _Phase.open) Positioned.fill(child: _reveal()),
    ]);
  }

  /// One cell per tier: days and price. Tapping a cell brings that pack to the front.
  Widget _tierBar() => Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(color: const Color(0x0F000000), borderRadius: BorderRadius.circular(18)),
        child: Row(children: [
          for (var i = 0; i < _tiers.length; i++)
            Expanded(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: _phase != _Phase.idle || _unresolved || i == _cur ? null : () => _pc.animateToPage(i, duration: M.mid, curve: M.ease),
                child: AnimatedContainer(
                  duration: M.fast,
                  curve: M.ease,
                  padding: const EdgeInsets.symmetric(vertical: 9),
                  decoration: BoxDecoration(
                    color: i == _cur ? C.ink : Colors.transparent,
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Opacity(
                    opacity: _tiers[i].available == 0 ? .4 : 1,
                    child: Column(children: [
                      Text(L('${_tiers[i].minDays}–${_tiers[i].maxDays} 天', '${_tiers[i].minDays}–${_tiers[i].maxDays} days'), style: ts(12.5, w: FontWeight.w700, c: i == _cur ? const Color(0xB3FFFFFF) : C.muted)),
                      const SizedBox(height: 1),
                      Text(_tiers[i].available == 0 ? L('售罄', 'Sold out') : usd(_tiers[i].points), style: ts(18, w: FontWeight.w800, ls: -.3, c: i == _cur ? Colors.white : C.ink)),
                    ]),
                  ),
                ),
              ),
            ),
        ]),
      );

  Widget _pack(int i, double pw, double ph) {
    final info = _info(i);
    final mine = i == _cur;
    final stripH = ph * .18;
    final art = ValueListenableBuilder<Offset>(
      valueListenable: Tilt.notifier,
      builder: (_, t, _) => _PackArt(info: info, code: _packLabel(i), w: pw, h: ph, tilt: mine ? t : Offset.zero),
    );
    Widget strip() => ClipRRect(
          borderRadius: const BorderRadius.vertical(top: Radius.circular(14)),
          child: SizedBox(width: pw, height: stripH, child: OverflowBox(alignment: Alignment.topCenter, maxHeight: ph, child: art)),
        );
    Widget body = Stack(clipBehavior: Clip.none, children: [
      Positioned(
        top: stripH,
        left: 0,
        child: ClipRRect(
          borderRadius: const BorderRadius.vertical(bottom: Radius.circular(14)),
          child: SizedBox(width: pw, height: ph - stripH, child: OverflowBox(alignment: Alignment.bottomCenter, maxHeight: ph, child: art)),
        ),
      ),
      if (!(mine && _tornAway))
        Positioned(
          top: 0,
          left: 0,
          child: GestureDetector(
            onHorizontalDragUpdate: mine && _phase == _Phase.tear
                ? (d) {
                    final v = (_tear + d.delta.dx / (pw * .9)).clamp(0.0, 1.0);
                    if ((v * 10).floor() != (_tear * 10).floor()) HapticFeedback.selectionClick();
                    setState(() => _tear = v);
                  }
                : null,
            onHorizontalDragEnd: mine && _phase == _Phase.tear
                ? (_) {
                    if (_tear > .6) {
                      _open();
                    } else {
                      setState(() => _tear = 0);
                    }
                  }
                : null,
            child: AnimatedContainer(
              duration: _tear == 0 ? M.mid : Duration.zero,
              curve: M.spring,
              transformAlignment: Alignment.bottomRight,
              transform: Matrix4.translationValues(0, -_tear * 10, 0)..rotateZ(-_tear * .14),
              child: strip(),
            ),
          ),
        ),
      if (mine && _tornAway)
        TweenAnimationBuilder<double>(
          tween: Tween(begin: 0, end: 1),
          duration: const Duration(milliseconds: 700),
          curve: M.ease,
          builder: (_, v, child) => Positioned(
            top: -v * 220,
            left: v * 260,
            child: Opacity(opacity: (1 - v).clamp(0.0, 1.0), child: Transform.rotate(angle: -v * .7, child: child)),
          ),
          child: strip(),
        ),
      if (mine) Positioned(top: stripH - 2, left: 0, child: Container(width: pw * (_tornAway ? 1 : _tear), height: 4, decoration: BoxDecoration(color: const Color(0xFF111111), borderRadius: BorderRadius.circular(2)))),
      if (mine && _phase == _Phase.tear && _tear == 0)
        Positioned(top: -30, left: 0, right: 0, child: Center(child: _Nudge(child: Text(L('沿虚线撕开 →', 'Tear along the line →'), style: ts(12, w: FontWeight.w800))))),
    ]);
    body = SizedBox(width: pw, height: ph, child: body);
    if (mine && _phase == _Phase.paying) {
      body = AnimatedBuilder(
        animation: _shake,
        builder: (_, child) {
          final a = math.sin(_shake.value * math.pi * 2);
          return Transform.translate(offset: Offset(0, -a.abs() * 3), child: Transform.rotate(angle: a * .028, child: child));
        },
        child: body,
      );
    }
    if (mine && _tornAway) {
      body = TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: 1),
        duration: const Duration(milliseconds: 650),
        curve: M.ease,
        builder: (_, v, child) => Opacity(opacity: (1 - v).clamp(0.0, 1.0), child: Transform.translate(offset: Offset(0, v * 320), child: child)),
        child: body,
      );
    }
    return Column(mainAxisSize: MainAxisSize.min, children: [
      body,
      const SizedBox(height: 10),
      // Contact shadow: a round soft spot stretched into a wide ellipse (a radial gradient alone stays a small dot).
      SizedBox(
        width: pw * .9,
        height: 18,
        child: Transform.scale(
          scaleX: pw * .9 / 18,
          child: const DecoratedBox(decoration: BoxDecoration(shape: BoxShape.circle, gradient: RadialGradient(colors: [Color(0x38000000), Color(0x00000000)]))),
        ),
      ),
    ]);
  }

  Widget _reveal() => AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle.light,
        child: RevealStage(
          national: _number!,
          days: _days,
          skin: _leaseId == null ? Skin.cloud : AppState.defaultSkinFor(_leaseId!),
          rare: _rare,
          onAgain: _reset,
          onGo: () {
            final id = _leaseId;
            _reset();
            if (id != null) {
              widget.onOpenLease(id);
            } else {
              widget.onBack();
            }
          },
        ),
      );
}

/// Pack face: sky gradient, sun, skyline, foil that shifts with tilt, crimped edges, outlined area code.
class _PackArt extends StatelessWidget {
  const _PackArt({required this.info, required this.code, required this.w, required this.h, required this.tilt});
  final AreaInfo info;
  final String code;
  final double w, h;
  final Offset tilt;
  @override
  Widget build(BuildContext context) {
    final big = h * .22;
    return SizedBox(
      width: w,
      height: h,
      child: Stack(children: [
        Positioned.fill(child: CustomPaint(painter: _PackPainter(info, tilt, h * .18))),
        Positioned(top: h * .075, left: 0, right: 0, child: Center(child: Text('OWNLINE', style: ts(10, f: F.disp, c: Colors.white, ls: 3.2)))),
        Positioned(
          top: h * .25,
          left: 0,
          right: 0,
          child: Center(
            child: Stack(children: [
              Transform.translate(offset: const Offset(3, 4), child: Text(code, style: ts(big, w: FontWeight.w800, f: F.disp, c: const Color(0x38FFFFFF)))),
              Text(
                code,
                style: ts(big, w: FontWeight.w800, f: F.disp).copyWith(
                  color: null,
                  foreground: Paint()
                    ..style = PaintingStyle.stroke
                    ..strokeWidth = 1.6
                    ..color = const Color(0xF2FFFFFF),
                ),
              ),
            ]),
          ),
        ),
        Positioned(top: h * .25 + big * 1.28, left: 0, right: 0, child: Center(child: Text(info.en, style: ts(10, c: Colors.white, ls: 3.4)))),
        Positioned(left: 16, bottom: h * .085, child: const Logo(size: 30, mono: true)),
        Positioned(right: 14, bottom: h * .08, child: Text('1 RANDOM NUMBER\nRECEIVE ONLY', textAlign: TextAlign.right, style: ts(7.5, c: Colors.white, ls: 1.1, h: 1.5))),
      ]),
    );
  }
}

class _PackPainter extends CustomPainter {
  _PackPainter(this.info, this.tilt, this.tearY);
  final AreaInfo info;
  final Offset tilt;
  final double tearY;
  @override
  void paint(Canvas c, Size s) {
    final r = Offset.zero & s;
    final mx = (tilt.dx + 1) / 2, my = (tilt.dy + 1) / 2;
    c.drawRect(r, Paint()..shader = LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: info.g, stops: const [0, .6, 1]).createShader(r));
    paintSun(c, Offset(s.width * .5, s.height * .6), s.width * .3);
    CityArtPainter(info.kind, color: const Color(0x990A061E), seed: info.en.length).paint(c, s);
    final line = Paint()
      ..color = const Color(0x1FFFFFFF)
      ..strokeWidth = 1;
    c.save();
    c.rotate(-.44);
    for (var x = -s.height; x < s.width * 2; x += 8) {
      c.drawLine(Offset(x, -s.height), Offset(x, s.height * 2), line);
    }
    c.restore();
    c.drawRect(
        r,
        Paint()
          ..blendMode = BlendMode.overlay
          ..shader = SweepGradient(
            center: Alignment(mx * 2 - 1, my * 2 - 1),
            transform: GradientRotation(mx * 5.6),
            colors: const [Color(0xFFFF9BE3), Color(0xFFFFE08A), Color(0xFF9DFFC8), Color(0xFF8EEAFF), Color(0xFFC2A8FF), Color(0xFFFF9BE3)],
          ).createShader(r));
    c.drawRect(r, Paint()..shader = const LinearGradient(colors: [Color(0x47000000), Color(0x00000000), Color(0x00000000), Color(0x47000000)], stops: [0, .1, .9, 1]).createShader(r));
    c.drawRect(r, Paint()..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0x40FFFFFF), Color(0x00FFFFFF), Color(0x00000000), Color(0x33000000)], stops: [0, .08, .92, 1]).createShader(r));
    final a = Paint()..color = const Color(0x2E000000), b = Paint()..color = const Color(0x47FFFFFF);
    for (var x = 0.0; x < s.width; x += 4) {
      c.drawRect(Rect.fromLTWH(x, 0, 2, 13), a);
      c.drawRect(Rect.fromLTWH(x + 2, 0, 2, 13), b);
      c.drawRect(Rect.fromLTWH(x, s.height - 13, 2, 13), a);
      c.drawRect(Rect.fromLTWH(x + 2, s.height - 13, 2, 13), b);
    }
    final dash = Paint()
      ..color = const Color(0xB3FFFFFF)
      ..strokeWidth = 1.5;
    for (var x = 22.0; x < s.width - 8; x += 7) {
      c.drawLine(Offset(x, tearY), Offset(x + 3.5, tearY), dash);
    }
    final tp = TextPainter(text: const TextSpan(text: '✂', style: TextStyle(fontSize: 13, color: Color(0xFFFFFFFF))), textDirection: TextDirection.ltr)..layout();
    tp.paint(c, Offset(6, tearY - tp.height / 2));
  }

  @override
  bool shouldRepaint(_PackPainter o) => o.tilt != tilt || o.info != info;
}

class _SwipeToPay extends StatefulWidget {
  const _SwipeToPay({super.key, required this.label, required this.locked, required this.onDone});
  final String label;
  final bool locked;
  final VoidCallback onDone;
  @override
  State<_SwipeToPay> createState() => _SwipeToPayState();
}

class _SwipeToPayState extends State<_SwipeToPay> {
  double _x = 0;
  bool _drag = false;
  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
        final max = box.maxWidth - 62;
        final x = widget.locked ? max : _x;
        return Container(
          width: box.maxWidth,
          height: 62,
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(99)),
          child: Stack(children: [
            AnimatedContainer(duration: _drag ? Duration.zero : M.mid, curve: M.spring, width: 62 + x, decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99))),
            Positioned.fill(
              child: Center(
                child: AnimatedSwitcher(
                  duration: M.fast,
                  child: Opacity(
                    key: ValueKey(widget.label),
                    opacity: widget.locked ? 1 : (1 - _x / max * 1.5).clamp(0.0, 1.0),
                    child: widget.locked ? Text(widget.label, style: ts(14, w: FontWeight.w800, c: Colors.white)) : _Shimmer(text: widget.label),
                  ),
                ),
              ),
            ),
            AnimatedPositioned(
              duration: _drag ? Duration.zero : M.mid,
              curve: M.spring,
              left: 5 + x,
              top: 5,
              child: GestureDetector(
                onHorizontalDragStart: widget.locked ? null : (_) => setState(() => _drag = true),
                onHorizontalDragUpdate: widget.locked ? null : (d) => setState(() => _x = (_x + d.delta.dx).clamp(0.0, max)),
                onHorizontalDragEnd: widget.locked
                    ? null
                    : (_) {
                        setState(() => _drag = false);
                        if (_x > max * .8) {
                          widget.onDone();
                        } else {
                          setState(() => _x = 0);
                        }
                      },
                child: Container(
                  width: 52,
                  height: 52,
                  decoration: BoxDecoration(color: widget.locked ? Colors.white : C.ink, shape: BoxShape.circle),
                  child: Icon(widget.locked ? Icons.check_rounded : Icons.arrow_forward_rounded, color: widget.locked ? C.ink : Colors.white),
                ),
              ),
            ),
          ]),
        );
      });
}

class _Shimmer extends StatefulWidget {
  const _Shimmer({required this.text});
  final String text;
  @override
  State<_Shimmer> createState() => _ShimmerState();
}

class _ShimmerState extends State<_Shimmer> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 2400))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _c,
        builder: (_, _) => ShaderMask(
          blendMode: BlendMode.srcIn,
          shaderCallback: (r) => LinearGradient(colors: const [C.ink, Color(0xFFBBBBBB), C.ink], stops: const [.4, .5, .6], transform: _Slide(_c.value)).createShader(r),
          child: Text(widget.text, style: ts(14, w: FontWeight.w800)),
        ),
      );
}

class _Slide extends GradientTransform {
  const _Slide(this.t);
  final double t;
  @override
  Matrix4 transform(Rect bounds, {TextDirection? textDirection}) => Matrix4.translationValues(bounds.width * (t * 2 - 1), 0, 0);
}

class _Nudge extends StatefulWidget {
  const _Nudge({required this.child});
  final Widget child;
  @override
  State<_Nudge> createState() => _NudgeState();
}

class _NudgeState extends State<_Nudge> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1500))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _c,
        builder: (_, child) => Transform.translate(offset: Offset(math.sin(_c.value * math.pi * 2) * 10, 0), child: child),
        child: widget.child,
      );
}
