import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'topup_page.dart';
import 'widgets.dart';
import 'zoom_route.dart';
import '../core/i18n.dart';
import '../core/track.dart';

/// Opens self-pick; completes with the new lease id when a number was bought.
Future<String?> openPick(BuildContext context, AppState s) {
  HapticFeedback.selectionClick();
  return Navigator.of(context).push<String>(ZoomRoute<String>(builder: (_) => PickPage(state: s)));
}

/// Self-pick (the website's /buy/pick): choose an area code, type digits that must appear in the number, tap one to
/// buy it. The blind-box packs stay the quick way; this is for people who want a particular city or memorable digits.
class PickPage extends StatefulWidget {
  const PickPage({super.key, required this.state});
  final AppState state;
  @override
  State<PickPage> createState() => _PickPageState();
}

class _PickPageState extends State<PickPage> {
  final _digits = TextEditingController();
  final _sc = ScrollController();
  Timer? _debounce;
  List<AreaStock> _areas = const [];
  String? _area;
  String _query = '';
  final List<CatalogNumber> _items = [];
  String? _cursor, _err;
  bool _loading = false, _end = false;
  _BuySheetRoute? _buySheet;

  /// Bumped on every new search so a slow answer for an old query is dropped.
  int _gen = 0;

  @override
  void initState() {
    super.initState();
    Track.screen('pick');
    widget.state.api.areas().then((a) {
      if (mounted) setState(() => _areas = a.where((x) => x.available > 0).toList());
    }).catchError((Object _) {/* the area chip just offers 任意 */});
    _search();
    _sc.addListener(() {
      if (_sc.position.pixels > _sc.position.maxScrollExtent - 300) _more();
    });
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _digits.dispose();
    _sc.dispose();
    super.dispose();
  }

  void _typed(String v) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () {
      if (v != _query) _search();
    });
  }

  Future<void> _search() async {
    final gen = ++_gen;
    setState(() {
      _query = _digits.text;
      _items.clear();
      _cursor = null;
      _end = false;
      _err = null;
    });
    await _page(gen);
  }

  Future<void> _more() async {
    if (_loading || _end || _err != null) return;
    await _page(_gen);
  }

  Future<void> _page(int gen) async {
    setState(() => _loading = true);
    try {
      final (items, next) = await widget.state.api.catalogNumbers(area: _area, digits: _query, cursor: _cursor);
      if (!mounted || gen != _gen) return;
      setState(() {
        _items.addAll(items);
        _cursor = next;
        _end = next == null;
      });
    } catch (e) {
      if (mounted && gen == _gen) setState(() => _err = errorText(e));
    } finally {
      if (mounted && gen == _gen) setState(() => _loading = false);
    }
  }

  Future<void> _open(CatalogNumber n) async {
    final previous = _buySheet;
    if (previous?.isActive ?? false) return;
    HapticFeedback.selectionClick();
    final navigator = Navigator.of(context);
    final pickRoute = ModalRoute.of<String>(context);
    final localizations = MaterialLocalizations.of(context);
    final s = widget.state, digits = _query;
    final session = s.session;
    final after = previous?.settled;
    late final _BuySheetRoute route;
    route = _BuySheetRoute(
      builder: (_) => _BuySheet(s: s, n: n, digits: digits, route: route),
      capturedThemes: InheritedTheme.capture(from: context, to: navigator.context),
      barrierLabel: localizations.scrimLabel,
      barrierOnTapHint: localizations.scrimOnTapHint(localizations.bottomSheetLabel),
      after: after,
      hasSession: () => identical(s.session, session),
    );
    _buySheet = route;
    try {
      final leaseId = await navigator.push(route);
      if (leaseId != null && pickRoute != null && pickRoute.isActive && route.hasSession()) {
        if (pickRoute.isCurrent) {
          navigator.pop(leaseId);
        } else {
          navigator.removeRoute(pickRoute, leaseId);
        }
      } else if (mounted) {
        // Someone may have bought it meanwhile, or the price moved: show the list as it is now.
        _search();
      }
      await route.settled;
    } finally {
      if (identical(_buySheet, route)) _buySheet = null;
    }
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
            const SizedBox(height: 14),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final a in [null, ..._areas])
                Press(
                  onTap: () {
                    Navigator.pop(ctx);
                    Track.event('pick_area_filter', {'area': a?.code ?? 'any'});
                    setState(() => _area = a?.code);
                    _search();
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    decoration: BoxDecoration(color: _area == a?.code ? C.ink : C.surface, borderRadius: BorderRadius.circular(14)),
                    child: Text.rich(TextSpan(children: [
                      TextSpan(text: a == null ? L('任意', 'Any') : a.code, style: ts(15, w: FontWeight.w800, c: _area == a?.code ? C.onInk : C.ink)),
                      if (a != null) TextSpan(text: '  ${_city(a.code, a.city)}${a.available}${L(' 个', '')}', style: ts(12, w: FontWeight.w500, c: _area == a.code ? C.onInkSecondary : C.muted)),
                    ])),
                  ),
                ),
            ]),
          ]),
        ),
      ),
    );
  }

  static String _city(String code, String fallback) {
    final i = areaInfo(code);
    if (i.kind != CityKind.generic) return '${i.city} · ';
    return fallback.isNotEmpty ? '$fallback · ' : '';
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    return Scaffold(
      backgroundColor: C.bg,
      body: Stack(children: [
        CustomScrollView(controller: _sc, physics: const BouncingScrollPhysics(), slivers: [
          SliverPadding(
            padding: EdgeInsets.fromLTRB(20, top + 8, 20, 0),
            sliver: SliverToBoxAdapter(child: _head()),
          ),
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(20, 14, 20, 0),
            sliver: SliverList.builder(
              itemCount: _items.length,
              itemBuilder: (_, i) => _row(_items[i]),
            ),
          ),
          SliverToBoxAdapter(
            child: Padding(
              padding: EdgeInsets.fromLTRB(24, 20, 24, 40 + MediaQuery.paddingOf(context).bottom),
              child: Center(child: _foot()),
            ),
          ),
        ]),
        const TopScrim(),
      ]),
    );
  }

  Widget _head() => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Press(
            onTap: () => Navigator.pop(context),
            child: Container(width: 44, height: 44, decoration: BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
          ),
          const SizedBox(width: 14),
          Text(L('自选号码', 'Pick a number'), style: ts(24, w: FontWeight.w800, ls: -.4)),
        ]),
        const SizedBox(height: 18),
        Row(children: [
          Press(
            onTap: _areaSheet,
            child: Container(
              height: 52,
              padding: const EdgeInsets.symmetric(horizontal: 16),
              decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(16)),
              child: Row(children: [
                Text(_area == null ? L('选择区号 · 任意', 'Area code · Any') : L('区号 · $_area', 'Area code · $_area'), style: ts(14, w: FontWeight.w800, c: C.onInk)),
                const SizedBox(width: 4),
                Icon(Icons.expand_more_rounded, size: 18, color: C.onInk),
              ]),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: TextField(
              controller: _digits,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(3)],
              onChanged: _typed,
              style: ts(17, f: F.mono, ls: 2),
              decoration: InputDecoration(
                hintText: L('搜 3 位区号，如 213', '3-digit area code, e.g. 213'),
                hintStyle: ts(14, w: FontWeight.w500, c: C.muted),
                prefixIcon: Icon(Icons.search_rounded, color: C.muted),
                suffixIcon: _digits.text.isEmpty
                    ? null
                    : IconButton(
                        onPressed: () {
                          _digits.clear();
                          _search();
                        },
                        icon: Icon(Icons.close_rounded, size: 18, color: C.muted)),
                filled: true,
                fillColor: C.surface,
                contentPadding: const EdgeInsets.symmetric(vertical: 15),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide.none),
                focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: C.ink, width: 1.6)),
              ),
            ),
          ),
        ]),
        const SizedBox(height: 10),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4),
          child: Text(L('为保护号池隐私，付款前仅显示前 3 位区号，付款后立即显示完整号码。价格按号码剩余天数计算。', 'For number-pool privacy, only the 3-digit area code is shown before checkout; the full number reveals right after payment.'), style: ts(12.5, w: FontWeight.w500, c: C.muted, h: 1.5)),
        ),
      ]);

  Widget _foot() {
    if (_err != null) return Press(onTap: () => _search(), child: Text(L('$_err · 点这里重试', '$_err · tap to retry'), style: ts(13.5, w: FontWeight.w600, c: C.red)));
    if (_loading) return SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.2, color: C.ink));
    if (_items.isEmpty) {
      return Column(children: [
        Text(_query.isNotEmpty ? L('没有包含 $_query 的号码', 'No number contains $_query') : (_area != null ? L('这个区号暂时没有可选号码', 'No numbers in this area code right now') : L('暂时没有可选号码', 'No numbers available right now')), style: ts(15, w: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(_query.isNotEmpty ? L('少输几位，或者把区号改成「任意」试试', 'Try fewer digits, or set the area code to Any') : L('号码补货后会出现在这里', 'New numbers appear here once restocked'), style: ts(13, w: FontWeight.w500, c: C.muted)),
      ]);
    }
    return Text(_end ? L('就这些了', 'That\'s all') : '', style: ts(13, w: FontWeight.w500, c: C.muted));
  }

  Widget _row(CatalogNumber n) {
    final city = areaInfo(n.area).kind != CityKind.generic ? areaInfo(n.area).city : L('区号 ${n.area}', 'Area code ${n.area}');
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Press(
        scale: .98,
        onTap: () => _open(n),
        child: Container(
          padding: const EdgeInsets.fromLTRB(18, 14, 14, 14),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(20)),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                NumberDigits(national: n.national, digits: _query, size: 19),
                const SizedBox(height: 3),
                Text(city, style: ts(12.5, w: FontWeight.w500, c: C.muted)),
              ]),
            ),
            Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
              if (n.fromPoints != null) Text(usd(n.fromPoints!), style: ts(16, w: FontWeight.w800)),
              Text(n.firstDays != null ? L('剩 ${n.firstDays} 天', '${n.firstDays} days left') : n.planDays.map((d) => L('$d 天', '$d days')).join(' / '), style: ts(12.5, w: FontWeight.w600, c: C.muted)),
            ]),
            const SizedBox(width: 4),
            Icon(Icons.chevron_right_rounded, color: C.muted),
          ]),
        ),
      ),
    );
  }
}

/// `213 555 0142` with the first occurrence of [digits] in ink and the rest muted, so the match is what you see first.
class NumberDigits extends StatelessWidget {
  const NumberDigits({super.key, required this.national, required this.digits, this.size = 19});
  final String national, digits;
  final double size;
  @override
  Widget build(BuildContext context) {
    final at = digits.isEmpty ? -1 : national.indexOf(digits);
    final spans = <TextSpan>[];
    for (var i = 0; i < national.length; i++) {
      if (i == 3 || i == 6) spans.add(const TextSpan(text: ' '));
      final hit = at >= 0 && i >= at && i < at + digits.length;
      spans.add(TextSpan(
        text: national[i] == '*' ? '•' : national[i],
        style: hit ? ts(size, f: F.disp, w: FontWeight.w600, c: C.blue) : ts(size, f: F.disp, w: FontWeight.w500, c: at >= 0 ? C.muted : C.ink),
      ));
    }
    return Text.rich(TextSpan(children: spans), maxLines: 1);
  }
}

class _BuySheetRoute extends ModalBottomSheetRoute<String> {
  _BuySheetRoute({
    required super.builder,
    required super.capturedThemes,
    required super.barrierLabel,
    required super.barrierOnTapHint,
    required this.after,
    required this.hasSession,
  }) : super(
          isScrollControlled: true,
          backgroundColor: Colors.transparent,
          modalBarrierColor: const Color(0x4D0A0A0C),
        );

  final Future<void>? after;
  final bool Function() hasSession;
  bool _busy = false;
  bool _unknown = false;
  Future<void>? work;

  // The backend reuses a hold for the same number. Wait for the previous sheet's release before holding again.
  Future<void> get settled async {
    await completed;
    await after;
    await work;
  }

  bool get busy => _busy;
  bool get canStartPurchase => isCurrent && !_busy;
  bool get dismissible => !_busy && !_unknown;

  bool get unknown => _unknown;
  set unknown(bool value) {
    if (value == _unknown) return;
    _unknown = value;
    changedExternalState();
  }

  set busy(bool value) {
    if (value == _busy) return;
    _busy = value;
    changedExternalState();
    if (value) {
      // A drag that started before the sheet rebuilt may have moved the animation controller.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (isActive && _busy && !controller!.isAnimating && !controller!.isCompleted) controller!.forward();
      });
    }
  }

  @override
  bool get barrierDismissible => dismissible;

  @override
  bool get enableDrag => dismissible;

  @override
  bool didPop(String? result) {
    // The sheet's drag handler calls pop directly, including before the rebuilt sheet disables dragging.
    // Session expiry also pops the checkout stack directly.
    if (!dismissible && hasSession()) {
      if (!controller!.isCompleted) controller!.forward();
      return false;
    }
    return super.didPop(result);
  }
}

/// Hold the number, choose a length, pay from the balance. Pops with the lease id on success.
class _BuySheet extends StatefulWidget {
  const _BuySheet({required this.s, required this.n, required this.digits, required this.route});
  final AppState s;
  final CatalogNumber n;
  final String digits;
  final _BuySheetRoute route;
  @override
  State<_BuySheet> createState() => _BuySheetState();
}

class _BuySheetState extends State<_BuySheet> {
  NumberHold? _hold;
  int _sel = 0;
  bool _bought = false, _gone = false;
  String? _err;

  /// One key per held number and chosen price; kept after a lost answer so the retry replays instead of buying twice.
  String? _key;
  String? _keyFor;
  late final AppState _state;
  late final _BuySheetRoute _route;

  bool get _isOpen => mounted && _route.isActive;
  bool get _hasSession => _route.hasSession();
  bool get _busy => _route.busy;
  bool get _unknown => _route.unknown;

  int get _balance => widget.s.user?.pointsBalance ?? 0;
  Plan? get _plan => _hold == null || _hold!.plans.isEmpty ? null : _hold!.plans[_sel.clamp(0, _hold!.plans.length - 1)];

  @override
  void initState() {
    super.initState();
    _state = widget.s;
    _route = widget.route;
    _route.work = _lock(widget.n.id, after: _route.after);
  }

  @override
  void dispose() {
    if (!_busy) {
      final release = _releaseUnusedHold();
      if (release != null) _route.work = release;
    }
    super.dispose();
  }

  Future<void>? _releaseUnusedHold() {
    final h = _hold;
    if (h == null || _bought || _unknown) return null;
    _hold = null;
    if (!_hasSession) return null;
    return _state.api.releaseHold(h.id).catchError((_) {});
  }

  Future<void> _lock(String numberId, {Future<void>? after, String? note}) async {
    final api = _state.api;
    if (after != null) await after;
    if (!_isOpen || !_hasSession) return;
    final keepDays = _plan?.days;
    try {
      final h = await api.hold(numberId);
      Track.event('pick_hold', {'area': h.area, 'success': true});
      if (!_hasSession) return;
      if (!_isOpen) {
        _hold = null;
        await api.releaseHold(h.id).catchError((_) {});
        return;
      }
      final plans = [...h.plans]..sort((a, b) => a.days.compareTo(b.days));
      final i = keepDays == null ? -1 : plans.indexWhere((p) => p.days == keepDays);
      setState(() {
        _hold = NumberHold(h.id, h.number, h.area, plans, h.expiresAt);
        _sel = i >= 0 ? i : 0;
        _err = note;
      });
    } catch (e) {
      Track.event('pick_hold', {'area': widget.n.area, 'success': false, 'reason': e is ApiError ? e.code : 'ERROR'});
      if (!_isOpen || !_hasSession) return;
      setState(() {
        _gone = e is ApiError && (e.code == 'NUMBER_TAKEN' || e.code == 'NUMBER_NOT_FOUND');
        _err = _gone ? L('这个号码刚被别人买走了，换一个吧', 'Someone just bought this number — pick another') : errorText(e);
      });
    }
  }

  String _planLabel(Plan p) {
    if (p.firstDays == null) return L('${p.days} 天', '${p.days} days');
    final add = p.addDays ?? 0;
    return add > 0 ? L('剩余 ${p.firstDays} 天 + 续 $add 天', '${p.firstDays} days left + $add more') : L('剩余 ${p.firstDays} 天', '${p.firstDays} days left');
  }

  void _pay() {
    final h = _hold, p = _plan;
    if (h == null || p == null || !_hasSession || !_route.canStartPurchase) return;
    if (!_unknown && p.points > _balance) {
      Track.event('topup_prompt', {'from': 'pick'});
      Navigator.pop(context);
      openTopUp(context, widget.s);
      return;
    }
    final quote = '${h.id}:${p.days}:${p.quoteVersion}';
    if (_keyFor != quote) {
      _key = uuid4();
      _keyFor = quote;
    }
    setState(() {
      _route.busy = true;
      _err = null;
    });
    _route.work = _submit(h, p, widget.n.id, _key!);
  }

  Future<void> _submit(NumberHold h, Plan p, String numberId, String key) async {
    final api = _state.api;
    var pending = false;
    try {
      var o = await api.rent(h.id, p, key);
      pending = o.status == 'PENDING';
      for (var i = 0; i < 12 && pending && _isOpen && _hasSession; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 1500));
        if (!_isOpen || !_hasSession) break;
        o = await api.order(o.id);
        pending = o.status == 'PENDING';
      }
      if (!_hasSession) return;
      if (pending) {
        _route.unknown = true;
        if (_isOpen) setState(() => _err = L('号码还在开通中，稍后会出现在「号码」页。再点一次只会查询这一单，不会重复扣款。', 'The number is still being set up and will appear under Numbers. Tapping again only checks this order — no second charge.'));
        return;
      }
      _route.unknown = false;
      if (o.status != 'COMPLETED') throw ApiError(409, 'ORDER_FAILED', o.failureReason ?? L('号码没有开通成功，扣款已退回余额', 'The number couldn\'t be set up; the charge went back to your balance'));
      _bought = true;
      if (_isOpen) HapticFeedback.heavyImpact();
      unawaited(_state.refreshUser());
      await _state.refresh();
      if (_isOpen && _hasSession) {
        if (_route.isCurrent) {
          _route.busy = false;
          _route.navigator!.pop(o.leaseId);
        } else {
          _route.navigator!.removeRoute(_route, o.leaseId);
        }
      }
    } catch (e) {
      if (!_hasSession) return;
      if (_isOpen) HapticFeedback.heavyImpact();
      // The order throttle runs before replay lookup, so 429 cannot resolve an earlier ambiguous submission.
      final throttled = e is ApiError && e.status == 429;
      if (pending || (_unknown && throttled) || e is! ApiError || e.status == 0 || e.status >= 500) {
        _route.unknown = true;
        if (_isOpen) setState(() => _err = throttled ? errorText(e) : L('网络中断，暂时不确定是否已扣款。再点一次只会查询这一单的结果，不会重复扣款。', 'The connection dropped, so it\'s not clear yet whether you were charged. Tapping again only checks this order — no second charge.'));
      } else {
        _route.unknown = false;
        if (!_isOpen) return;
        if (e.code == 'PRICE_CHANGED') {
          _keyFor = null;
          await _lock(numberId, note: L('价格刚更新，已换成最新价格，确认后再付', 'The price just changed; here is the new one — confirm to pay'));
        } else if (e.code == 'HOLD_EXPIRED' || e.code == 'HOLD_NOT_FOUND') {
          _keyFor = null;
          await _lock(numberId, note: L('保留时间到了，已重新为你保留，确认后再付', 'The hold ran out; it\'s held again — confirm to pay'));
        } else {
          setState(() {
            _gone = e.code == 'NUMBER_TAKEN';
            _err = _gone ? L('这个号码刚被别人买走了，换一个吧', 'Someone just bought this number — pick another') : errorText(e);
          });
        }
      }
    } finally {
      if (_isOpen) {
        setState(() => _route.busy = false);
      } else if (_hasSession && _unknown) {
        unawaited(_state.refreshUser());
        unawaited(_state.refresh());
      } else {
        await _releaseUnusedHold();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final h = _hold, p = _plan;
    final short = p != null && !_unknown && p.points > _balance;
    final city = areaInfo(widget.n.area).kind != CityKind.generic ? L('${areaInfo(widget.n.area).city} · 区号 ${widget.n.area}', '${areaInfo(widget.n.area).city} · area code ${widget.n.area}') : L('区号 ${widget.n.area}', 'Area code ${widget.n.area}');
    final content = Container(
      margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      padding: EdgeInsets.fromLTRB(22, 14, 22, 20 + MediaQuery.paddingOf(context).bottom),
      decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Center(child: Container(width: 40, height: 5, decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3)))),
        const SizedBox(height: 18),
        NumberDigits(national: widget.n.national, digits: widget.digits, size: 26),
        const SizedBox(height: 4),
        Text(h?.expiresAt == null ? city : L('$city · 已为你保留到 ${_hm(h!.expiresAt!.toLocal())}', '$city · held for you until ${_hm(h.expiresAt!.toLocal())}'), style: ts(13, w: FontWeight.w500, c: C.muted)),
        const SizedBox(height: 18),
        if (h == null && _err == null)
          Padding(padding: EdgeInsets.symmetric(vertical: 24), child: Center(child: CircularProgressIndicator(strokeWidth: 2.4, color: C.ink)))
        else if (h != null) ...[
          for (var i = 0; i < h.plans.length; i++) ...[
            Press(
              scale: .98,
              onTap: _busy || _unknown ? null : () => setState(() => _sel = i),
              child: AnimatedContainer(
                duration: M.fast,
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                decoration: BoxDecoration(
                  color: i == _sel ? C.ink : C.surface,
                  borderRadius: BorderRadius.circular(18),
                ),
                child: Row(children: [
                  Expanded(child: Text(_planLabel(h.plans[i]), style: ts(15, w: FontWeight.w700, c: i == _sel ? C.onInk : C.ink))),
                  Text(usd(h.plans[i].points), style: ts(16, w: FontWeight.w800, c: i == _sel ? C.onInk : C.ink)),
                ]),
              ),
            ),
            const SizedBox(height: 8),
          ],
          if (h.plans.isEmpty) Text(L('这个号码现在买不了，换一个试试', 'This number can\'t be bought right now, try another'), style: ts(14, w: FontWeight.w600, c: C.muted)),
        ],
        if (_err != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_err!, style: ts(13.5, w: FontWeight.w600, c: _gone ? C.ink : C.red, h: 1.5))),
        const SizedBox(height: 16),
        if (_gone)
          InkButton(L('换一个', 'Pick another'), onTap: () => Navigator.pop(context))
        else if (p != null) ...[
          Press(
            onTap: _busy ? null : _pay,
            child: Container(
              height: 56,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
              child: _busy
                  ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: C.onInk))
                  : Text(_unknown ? L('查询这一单的结果', 'Check this order') : (short ? L('余额不足 · 去充值', 'Low balance · top up') : L('支付 ${usd(p.points)}', 'Pay ${usd(p.points)}')), style: ts(15.5, w: FontWeight.w800, c: C.onInk)),
            ),
          ),
          const SizedBox(height: 10),
          Center(child: Text(short ? L('余额 ${usd(_balance)}，还差 ${usd(p.points - _balance)}', 'Balance ${usd(_balance)}, short by ${usd(p.points - _balance)}') : L('从余额扣款，余额 ${usd(_balance)}', 'Paid from your balance (${usd(_balance)})'), style: ts(12.5, w: FontWeight.w500, c: C.muted))),
        ],
      ]),
    );
    return PopScope<String>(canPop: _route.dismissible, child: content);
  }

  static String _hm(DateTime t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
}
