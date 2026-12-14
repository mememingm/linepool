import 'campaigns.dart';
import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import '../core/track.dart';
import 'ambient.dart';
import 'island.dart';
import 'messages_sheet.dart';
import 'number_card.dart';
import 'numbers_page.dart' show openNumber;
import 'paint/skins.dart';
import 'renew_sheet.dart';
import 'splash.dart';
import 'logo_refresh.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// 收件箱 answers one question: "has the code I'm waiting for arrived?"
/// The newest code is the hero; everything else is one tap away (services, full history, notices) instead of a long list.
class InboxPage extends StatefulWidget {
  const InboxPage({super.key, required this.state, required this.active, required this.onBuy});
  final AppState state;
  final bool active;
  final VoidCallback onBuy;
  @override
  State<InboxPage> createState() => _InboxPageState();
}

class _InboxPageState extends State<InboxPage> {
  final _pc = PageController(viewportFraction: .86);
  int _cur = 0;
  Arrival? _showing;
  String? _highlight;
  String? _pendingFocus;
  Timer? _back;
  Timer? _bakeSoon;
  double _cardW = 0;
  bool _dismissedHealth = false;
  final _cardsKey = GlobalKey();
  StreamSubscription<Arrival>? _sub;

  AppState get s => widget.state;
  List<Lease> get leases => s.visibleLeases;

  @override
  void initState() {
    super.initState();
    _sub = s.arrivals.listen(_onArrival);
    s.focusLease.addListener(_onFocus);
    Handoff.prepare = () async {
      if (leases.isEmpty || _cardW == 0) return;
      await prebakeCard(_face(leases[_cur.clamp(0, leases.length - 1)]), _cardW);
    };
    // The splash tile lands where the front card is: centred in the card strip.
    Handoff.target = () {
      final r = leases.isEmpty || _cardW == 0 ? null : Handoff.rectOf(_cardsKey);
      return r == null ? null : Rect.fromCenter(center: r.center, width: _cardW, height: _cardW / cardRatio);
    };
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _syncAmbient();
      _prebake();
    });
  }

  @override
  void didUpdateWidget(InboxPage old) {
    super.didUpdateWidget(old);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _syncAmbient();
      _prebake();
      // A number just bought may only now have arrived in the list.
      final id = _pendingFocus;
      final i = id == null ? -1 : leases.indexWhere((l) => l.id == id);
      if (i >= 0) {
        _pendingFocus = null;
        _jump(i);
      }
    });
  }

  @override
  void dispose() {
    s.focusLease.removeListener(_onFocus);
    _sub?.cancel();
    _back?.cancel();
    _bakeSoon?.cancel();
    _pc.dispose();
    super.dispose();
  }

  void _onFocus() {
    final id = s.focusLease.value;
    if (id == null) return;
    s.focusLease.value = null;
    final i = leases.indexWhere((l) => l.id == id);
    if (i >= 0) {
      _jump(i);
    } else {
      _pendingFocus = id;
    }
  }

  void _jump(int i) {
    if (!_pc.hasClients) return;
    if ((i - _cur).abs() > 2) {
      _pc.jumpToPage(i);
    } else {
      _pc.animateToPage(i, duration: M.mid, curve: M.ease);
    }
  }

  CardFace _face(Lease l) => CardFace(national: l.national, area: l.area, skin: s.skinOf(l), name: s.titleOf(l), days: l.active ? l.daysLeft : null, services: s.servicesFor(l), issued: l.startedAt.toLocal());

  /// Card art is baked into images the first time it is drawn. Doing that mid-swipe was the stutter, so once the
  /// cards come to rest, bake the neighbours (and the small copies the 号码 tab shows) in the background.
  void _prebake() {
    _bakeSoon?.cancel();
    // Not while the splash is landing: the bakes share the raster thread with that animation.
    _bakeSoon = Timer(Duration(milliseconds: Handoff.landed.value ? 350 : 1600), () {
      if (!mounted || _cardW == 0 || leases.isEmpty) return;
      final n = leases.length;
      for (final d in const [0, 1, -1, 2, -2]) {
        final i = _cur + d;
        if (i >= 0 && i < n) prebakeCard(_face(leases[i]), _cardW);
      }
    });
  }

  void _syncAmbient() {
    if (!mounted || !widget.active || leases.isEmpty) return;
    final l = leases[_cur.clamp(0, leases.length - 1)];
    Ambient.set(_showing != null ? [_showing!.msg.who.color, _showing!.msg.who.color] : skinAmbient(s.skinOf(l), areaInfo(l.area)));
  }

  Arrival? _arrivalFor(Lease lease) {
    final arrival = _showing;
    return arrival != null && arrival.lease.id == lease.id && arrival.msg.code != null ? arrival : null;
  }

  Future<void> _onArrival(Arrival a) async {
    if (_showing != null) _settle(copied: false);
    final i = leases.indexWhere((l) => l.id == a.lease.id);
    if (i < 0) return;
    final code = a.msg.code;
    if (code == null || code.isEmpty) return;
    final scope = s.session;
    // The island animates the arrival, then offers the same code as a tap-to-copy pill.
    Island.code(a.msg.who, code, demo: a.demo, contentExpiresAt: a.msg.contentExpiresAt, onTap: () async {
      if (!mounted || s.session != scope) return;
      if (!await copyCode(a.msg, leaseId: a.lease.id, via: 'island')) return;
      if (!mounted || !identical(_showing, a)) return;
      _settle(copied: true);
    });
    HapticFeedback.heavyImpact();
    Future.delayed(const Duration(milliseconds: 120), HapticFeedback.lightImpact);
    if (i != _cur && _pc.hasClients) {
      await _pc.animateToPage(i, duration: const Duration(milliseconds: 520), curve: M.ease);
    }
    if (!mounted || s.session != scope || a.msg.code == null) return;
    setState(() => _showing = a);
    _syncAmbient();
    _back?.cancel();
    _back = Timer(const Duration(seconds: 9), () => _settle(copied: false));
  }

  void _settle({required bool copied}) {
    final a = _showing;
    if (a == null) return;
    _back?.cancel();
    Future.delayed(Duration(milliseconds: copied ? 320 : 0), () {
      if (!mounted || !identical(_showing, a)) return;
      setState(() => _showing = null);
      _syncAmbient();
    });
    Future.delayed(Duration(milliseconds: copied ? 650 : 300), () {
      if (!mounted) return;
      if (a.demo) s.insertLocal(a.lease, a.msg);
      setState(() => _highlight = a.msg.id);
      Future.delayed(const Duration(milliseconds: 2400), () {
        if (mounted && _highlight == a.msg.id) setState(() => _highlight = null);
      });
    });
  }

  /// A tap on a side card brings it to the front (cards have no touch effects since 2026-11-24).
  /// While a fresh code is showing on the front card, a tap copies it.
  Future<void> _tapCard(int i) async {
    if (i != _cur) {
      _pc.animateToPage(i, duration: M.mid, curve: M.ease);
      return;
    }
    final a = _showing;
    if (a == null) return;
    final copied = await copyCode(a.msg, leaseId: a.lease.id, via: 'card');
    if (!mounted || !identical(_showing, a)) return;
    _settle(copied: copied);
  }

  /// Long press on the front card opens the number's own page (2026-11-25; it used to copy). Copying stays on the
  /// panel's 复制 / 复制号码 buttons.
  void _holdCard(int i) {
    if (i != _cur) return;
    openNumber(context, s, leases[i], (l) => s.focusLease.value = l.id);
  }

  /// Every demo entry (long-press the 等验证码 row, the code block, or the 1/28 pill) does the same thing: a sample code
  /// in 5 s with the waiting service started first, so switching away shows the system notification. (2026-11-26: after
  /// one demo the row turned into the code block for 10 minutes and the second long-press had nowhere to land.)
  void _demo(Lease l) {
    HapticFeedback.mediumImpact();
    s.demoArrival(l, later: true);
    Island.show(IslandSize.mid, Center(child: Text(L('5 秒后来一条演示验证码', 'A sample code in 5 s'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1600));
  }

  Future<void> _copyNumber(Lease l) async {
    if (!await s.copyNumber(l, from: 'inbox')) return;
    HapticFeedback.mediumImpact();
    Island.copied(formatNational(l.national));
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final vw = MediaQuery.sizeOf(context).width;
    final cardW = math.min(vw * .86 - 14, 420.0);
    _cardW = cardW;
    if (leases.isEmpty) return !s.leasesLoaded ? _loading(top) : _empty(top);
    final lease = leases[_cur.clamp(0, leases.length - 1)];
    final msgs = s.messages[lease.id] ?? const <Msg>[];
    final latest = latestCode(msgs);
    final presented = _arrivalFor(lease)?.msg ?? latest;
    if (widget.active && presented != null && ModalRoute.isCurrentOf(context) == true) {
      final scope = s.session;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && widget.active && ModalRoute.isCurrentOf(context) == true) {
          s.markSeen(lease.id, [presented], scope: scope);
        }
      });
    }
    final services = servicesOf(msgs);
    final other = notices(msgs);
    return LogoRefresh(
      onRefresh: s.refresh,
      child: CustomScrollView(
        physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
        slivers: [
          SliverToBoxAdapter(child: SizedBox(height: top + 8)),
          // One number: nothing to switch between, so no header. Several: only where you are among them (the card names it).
          SliverToBoxAdapter(child: leases.length > 1 ? Arrive(order: 0, from: -10, child: _header(lease)) : const SizedBox(height: 12)),
          SliverToBoxAdapter(
            child: AnimatedSize(
              duration: M.mid,
              curve: M.ease,
              child: s.offline
                  ? Padding(
                      padding: const EdgeInsets.fromLTRB(20, 6, 20, 0),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                        decoration: BoxDecoration(color: C.amber.withValues(alpha: .08), borderRadius: BorderRadius.circular(14)),
                        child: Row(children: [
                          Icon(Icons.cloud_off_rounded, size: 16, color: C.amber),
                          const SizedBox(width: 8),
                          Expanded(child: Text(L('连不上服务器 · 下拉重试', 'Offline · pull to retry'), style: ts(13, w: FontWeight.w500, c: C.amber))),
                        ]),
                      ),
                    )
                  : const SizedBox(width: double.infinity),
            ),
          ),
          SliverToBoxAdapter(
            child: ValueListenableBuilder<int>(
              valueListenable: Track.healthNotifier,
              builder: (_, _, _) => _healthBanner(),
            ),
          ),
          // Hidden while the splash tile is flying in to take its place (see Handoff.covering).
          SliverToBoxAdapter(
            child: ValueListenableBuilder<bool>(
              valueListenable: Handoff.covering,
              builder: (_, cover, child) => Opacity(opacity: cover ? 0 : 1, child: child),
              child: _cards(cardW),
            ),
          ),
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 0),
              // Switching cards: the old block is gone before the new one fades in, and both hang from the top, so two
              // blocks of different heights never show through each other (2026-11-26, the 叠影 on swipe).
              child: Arrive(order: 1, child: AnimatedSwitcher(
                duration: M.mid,
                reverseDuration: const Duration(milliseconds: 140),
                switchInCurve: const Interval(.3, 1, curve: Curves.easeOut),
                switchOutCurve: Curves.easeIn,
                layoutBuilder: (cur, prev) => Stack(alignment: Alignment.topCenter, children: [...prev, ?cur]),
                transitionBuilder: (c, a) => FadeTransition(opacity: a, child: c),
                child: Column(
                  key: ValueKey(lease.id),
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _LatestCode(
                      state: s,
                      lease: lease,
                      // While the card is flipped, say the same thing below it (a demo code is only stored after it settles).
                      msg: presented,
                      highlight: latest != null && latest.id == _highlight,
                      error: msgs.isEmpty ? s.error : null,
                      onCopyNumber: () => _copyNumber(lease),
                      onDemo: () => _demo(lease),
                      onRenew: () => showRenewSheet(context, s, lease),
                    ),
                    if (_expiringSoon(lease)) ...[
                      const SizedBox(height: 12),
                      _expiryNudge(lease),
                    ],
                    // With a single service the strip would only repeat the code above.
                    if (services.length > 1) ...[
                      const SizedBox(height: 28),
                      _sectionTitle(L('收过验证码的服务', 'Services that sent codes'), L('${services.length} 个', '${services.length}')),
                      const SizedBox(height: 12),
                    ],
                  ],
                ),
              )),
            ),
          ),
          if (services.length > 1) SliverToBoxAdapter(child: Arrive(order: 2, child: _serviceStrip(lease, services))),
          SliverToBoxAdapter(
            child: Padding(
              padding: EdgeInsets.fromLTRB(20, 24, 20, msgs.isEmpty ? 116 : 140),
              child: msgs.isEmpty ? null : Arrive(order: 3, child: _folders(lease, msgs, other)),
            ),
          ),
        ],
      ),
    );
  }

  bool _expiringSoon(Lease lease) {
    if (!lease.active || !lease.renewable) return false;
    final left = lease.expiresAt.difference(DateTime.now());
    return !left.isNegative && left.inHours <= 72;
  }

  Widget _expiryNudge(Lease lease) {
    final left = lease.expiresAt.difference(DateTime.now());
    final when = left.inHours < 24
        ? L('${math.max(1, left.inHours)} 小时后到期', 'Expires in ${math.max(1, left.inHours)}h')
        : L('${lease.daysLeft} 天后到期', 'Expires in ${lease.daysLeft}d');
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
      decoration: BoxDecoration(color: C.amber.withValues(alpha: .10), borderRadius: BorderRadius.circular(18)),
      child: Row(children: [
        Icon(Icons.schedule_rounded, size: 18, color: C.amber),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(when, style: ts(13.5, w: FontWeight.w700, c: C.ink)),
            Text(L('提前续费或低价保号，避免号码失效', 'Renew or hold early so you keep this number'), style: ts(12, w: FontWeight.w500, c: C.muted)),
          ]),
        ),
        const SizedBox(width: 8),
        Press(
          onTap: () => showRenewSheet(context, s, lease),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
            child: Text(L('续费/保号', 'Renew'), style: ts(12.5, w: FontWeight.w700, c: C.onInk)),
          ),
        ),
      ]),
    );
  }

  /// Slim, dismissible prompt for active number owners whose notifications or background polling are blocked.
  Widget _healthBanner() {
    if (_dismissedHealth || leases.isEmpty) return const SizedBox.shrink();
    final notifyOff = Track.notifyOn == false;
    final batteryOff = Track.notifyOn == true && Track.batteryExempt == false;
    if (!notifyOff && !batteryOff) return const SizedBox.shrink();
    final text = notifyOff
        ? L('通知未开启，切到后台可能收不到验证码提醒', 'Notifications are off — background codes won\'t alert')
        : L('允许后台运行，防止锁屏后漏收验证码', 'Allow background running so codes arrive on time');
    final action = notifyOff ? L('去开启', 'Enable') : L('去设置', 'Allow');
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 6, 20, 2),
      child: Container(
        padding: const EdgeInsets.fromLTRB(14, 10, 8, 10),
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(16)),
        child: Row(children: [
          Icon(notifyOff ? Icons.notifications_off_outlined : Icons.battery_alert_rounded, size: 17, color: C.amber),
          const SizedBox(width: 9),
          Expanded(child: Text(text, style: ts(12.5, w: FontWeight.w600, c: C.ink, h: 1.35))),
          const SizedBox(width: 8),
          Press(
            onTap: () => notifyOff ? s.requestNotifyPermission() : s.requestBackgroundPermission(),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
              decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
              child: Text(action, style: ts(12, w: FontWeight.w700, c: C.onInk)),
            ),
          ),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => setState(() => _dismissedHealth = true),
            child: Padding(
              padding: const EdgeInsets.all(6),
              child: Icon(Icons.close_rounded, size: 16, color: C.muted),
            ),
          ),
        ]),
      ),
    );
  }

  /// The island opens on this same line; while it is open the counter steps out of its way (2026-11-26: the code
  /// capsule sat on top of 「2 / 28」).
  Widget _header(Lease lease) => ValueListenableBuilder<IslandContent>(
        valueListenable: Island.notifier,
        builder: (_, v, child) {
          final away = v.size != IslandSize.hidden;
          return IgnorePointer(
            ignoring: away,
            child: AnimatedOpacity(
              duration: Duration(milliseconds: away ? 140 : 320),
              opacity: away ? 0 : 1,
              child: AnimatedSlide(duration: M.mid, curve: M.ease, offset: away ? const Offset(0, -.25) : Offset.zero, child: child),
            ),
          );
        },
        child: _headerRow(lease),
      );

  Widget _headerRow(Lease lease) => Padding(
        padding: const EdgeInsets.fromLTRB(22, 4, 20, 2),
        child: Row(children: [
          Press(
            onTap: () => showNumberPicker(context, s, lease.id, _jump),
            child: GestureDetector(
              onLongPress: () => _demo(lease),
              child: Container(
                height: 36,
                padding: const EdgeInsets.only(left: 14, right: 8),
                decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(99)),
                child: Row(children: [
                  AnimatedSwitcher(
                    duration: M.fast,
                    reverseDuration: const Duration(milliseconds: 100),
                    switchInCurve: const Interval(.35, 1, curve: Curves.easeOut),
                    transitionBuilder: (c, a) => FadeTransition(opacity: a, child: c),
                    child: Text('${_cur + 1} / ${leases.length}', key: ValueKey(_cur), style: ts(13, c: C.muted)),
                  ),
                  const SizedBox(width: 2),
                  Icon(Icons.unfold_more_rounded, size: 16, color: C.muted),
                ]),
              ),
            ),
          ),
          const Spacer(),
        ]),
      );

  Widget _cards(double cardW) => SizedBox(
        key: _cardsKey,
        height: cardW / cardRatio + 44,
        child: PageView.builder(
          controller: _pc,
          // The card's drop shadow reaches past the strip; clipping it left a hard line under the card (2026-11-26).
          clipBehavior: Clip.none,
          physics: const BouncingScrollPhysics(),
          itemCount: leases.length,
          onPageChanged: (i) {
            HapticFeedback.selectionClick();
            if (_showing != null) _settle(copied: false);
            setState(() => _cur = i);
            _syncAmbient();
            _prebake();
          },
          itemBuilder: (context, i) {
            final l = leases[i];
            final arrival = _arrivalFor(l);
            return AnimatedBuilder(
              animation: _pc,
              builder: (context, child) {
                final page = _pc.positions.length == 1 && _pc.position.haveDimensions ? _pc.page ?? _cur.toDouble() : _cur.toDouble();
                final d = i - page;
                final sc = 1 - math.min(d.abs(), 1.4) * .08;
                final m = Matrix4.identity()
                  ..setEntry(3, 2, .0012)
                  ..rotateY(-d * .38)
                  ..multiply(Matrix4.diagonal3Values(sc, sc, 1));
                return Transform(alignment: Alignment.center, transform: m, child: Opacity(opacity: (1 - math.max(0.0, d.abs() - 1) * .8).clamp(0.0, 1.0), child: child));
              },
              child: Center(
                child: GestureDetector(
                  onTap: () => _tapCard(i),
                  onLongPress: () => _holdCard(i),
                  child: NumberCard(
                        // The front card is drawn at once (never its placeholder colours): it is what the splash
                        // lands on and what the user looks at. Neighbours are baked ahead in the background.
                        eager: i == _cur,
                        width: cardW,
                        flipped: arrival != null,
                        back: arrival == null ? null : CodeBack(msg: arrival.msg, lease: l, demo: arrival.demo),
                        face: _face(l),
                      ),
                ),
              ),
            );
          },
        ),
      );

  Widget _sectionTitle(String t, String? trailing) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Row(children: [
          Text(t, style: ts(15)),
          const Spacer(),
          if (trailing != null) Text(trailing, style: ts(13, w: FontWeight.w500, c: C.muted)),
        ]),
      );

  /// One chip per service: who has been sending codes here, and how often. Tap to see that service's history.
  Widget _serviceStrip(Lease lease, List<ServiceStat> services) => SizedBox(
        height: 92,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          physics: const BouncingScrollPhysics(),
          padding: const EdgeInsets.symmetric(horizontal: 20),
          itemCount: services.length,
          separatorBuilder: (_, _) => const SizedBox(width: 10),
          itemBuilder: (context, i) {
            final sv = services[i];
            final label = sv.who.label;
            return TweenAnimationBuilder<double>(
              key: ValueKey('${lease.id}-${sv.who.label}'),
              tween: Tween(begin: 0, end: 1),
              duration: Duration(milliseconds: 420 + i * 70),
              curve: M.spring,
              builder: (_, v, child) => Opacity(opacity: v.clamp(0.0, 1.0), child: Transform.translate(offset: Offset((1 - v) * 30, 0), child: child)),
              child: Press(
                onTap: () => showMessagesSheet(context, state: s, lease: lease, title: label,
                  subtitle: L('发到 ${formatNational(lease.national)} 的 ${sv.msgs.length} 条验证码', '${sv.msgs.length} codes sent to ${formatNational(lease.national)}'),
                  select: (all) => all.where((m) => m.code != null && m.who.label == label).toList()),
                child: Container(
                  width: 112,
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(20)),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Row(children: [
                      Ava.of(sv.who, size: 30),
                      const Spacer(),
                      Text('${sv.msgs.length}', style: ts(15, w: FontWeight.w800)),
                    ]),
                    const Spacer(),
                    Text(sv.who.label, style: ts(13.5, w: FontWeight.w700), overflow: TextOverflow.ellipsis),
                    Text(ago(sv.last.toLocal()), style: ts(11.5, w: FontWeight.w500, c: C.muted)),
                  ]),
                ),
              ),
            );
          },
        ),
      );

  /// Everything else, folded: full history and non-code texts.
  Widget _folders(Lease lease, List<Msg> msgs, List<Msg> other) {
    final title = '${s.titleOf(lease)} · ${formatNational(lease.national)}';
    return Group(children: [
      ListRow(
        icon: Icons.forum_rounded,
        title: L('全部短信', 'All messages'),
        detail: L('${msgs.length} 条', '${msgs.length}'),
        onTap: () => showMessagesSheet(context, state: s, lease: lease, title: L('全部短信', 'All messages'),
            subtitle: title, filterable: true),
      ),
      if (other.isNotEmpty)
        ListRow(
          icon: Icons.notifications_none_rounded,
          title: L('通知和营销', 'Notices & promos'),
          detail: L('${other.length} 条', '${other.length}'),
          onTap: () => showMessagesSheet(context, state: s, lease: lease, title: L('通知和营销', 'Notices & promos'),
              subtitle: title, select: notices),
        ),
    ]);
  }

  Widget _loading(double top) {
    final err = !s.isSyncing ? s.error : null;
    return Padding(
      padding: EdgeInsets.fromLTRB(24, top + 12, 24, 140),
      child: Column(crossAxisAlignment: CrossAxisAlignment.center, children: [
        const Spacer(),
        if (err != null) ...[
          Icon(Icons.cloud_off_rounded, size: 38, color: C.muted),
          const SizedBox(height: 14),
          Text(L('暂时无法同步号码', 'Couldn\'t load numbers'), style: ts(18, w: FontWeight.w700)),
          const SizedBox(height: 6),
          Text(err, textAlign: TextAlign.center, style: ts(13.5, w: FontWeight.w500, c: C.muted, h: 1.5)),
          const SizedBox(height: 20),
          Press(
            onTap: () => unawaited(s.refresh()),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 26, vertical: 14),
              decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
              child: Text(L('重新加载', 'Retry'), style: ts(15, c: C.onInk)),
            ),
          ),
        ] else ...[
          SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.2, color: C.muted)),
          const SizedBox(height: 14),
          Text(L('正在同步号码与短信…', 'Syncing numbers & messages…'), style: ts(15, w: FontWeight.w600, c: C.muted)),
        ],
        const Spacer(),
      ]),
    );
  }

  Widget _empty(double top) => Padding(
        padding: EdgeInsets.fromLTRB(24, top + 12, 24, 140),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Spacer(),
          // No sample card here (2026-11-23): new users took "your first card" for a number they had been given.
          Center(child: Icon(Icons.inbox_rounded, size: 40, color: C.muted)),
          const SizedBox(height: 16),
          Center(child: Text(L('还没有号码', 'No numbers yet'), style: ts(20))),
          const SizedBox(height: 20),
          Center(
            child: Press(
              onTap: widget.onBuy,
              child: Container(padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 15), decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('去开卡', 'Get a number'), style: ts(15, c: C.onInk))),
            ),
          ),
          TrialOffer(state: widget.state),
          const Spacer(),
        ]),
      );
}

/// What the selected number needs from the user right now, in one block under the card:
/// a code from the last 10 minutes → that code, big, tap to copy;
/// otherwise → one row: its state on the left, the one action on the right (copy the number, or renew);
/// the previous code, if any, one quiet line below.
/// No instructions (2026-11-24): people come here to receive codes; the row says what is happening, the button what to do.
class _LatestCode extends StatefulWidget {
  const _LatestCode({required this.state, required this.lease, required this.msg, required this.highlight,
    required this.onCopyNumber, required this.onRenew, required this.onDemo, this.error});
  final AppState state;
  final Lease lease;
  final Msg? msg;
  final bool highlight;
  final String? error;
  final VoidCallback onCopyNumber;
  final VoidCallback onRenew;
  /// Long press on the state line plays a sample arrival (for showing the app to someone).
  final VoidCallback onDemo;
  @override
  State<_LatestCode> createState() => _LatestCodeState();
}

class _LatestCodeState extends State<_LatestCode> {
  bool _copied = false;
  bool _numCopied = false;

  static BoxDecoration get _panel => BoxDecoration(
    color: C.sheet,
    borderRadius: BorderRadius.all(Radius.circular(24)),
    boxShadow: [BoxShadow(color: Color(0x12000000), blurRadius: 20, offset: Offset(0, 10), spreadRadius: -6)],
  );

  void _flash(void Function(bool) set) {
    setState(() => set(true));
    Future.delayed(const Duration(milliseconds: 1500), () {
      if (mounted) setState(() => set(false));
    });
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(listenable: widget.state, builder: (context, _) => _panelContent());

  Widget _panelContent() {
    final m = widget.msg;
    final code = m?.code;
    if (m == null || code == null || DateTime.now().difference(m.receivedAt.toLocal()).inMinutes >= 10) return _idle(m);
    final who = m.who;
    return GestureDetector(
      onLongPress: widget.lease.active ? widget.onDemo : null,
      child: Press(
      scale: .98,
      onTap: () async {
        if (!await copyCode(m, leaseId: widget.lease.id, via: 'card') || !mounted) return;
        _flash((v) => _copied = v);
      },
      child: AnimatedContainer(
        duration: M.slow,
        curve: M.ease,
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
        decoration: BoxDecoration(
          color: C.sheet,
          borderRadius: BorderRadius.circular(24),
          border: Border.all(color: widget.highlight ? who.color : const Color(0x00000000), width: 2),
          boxShadow: [BoxShadow(color: widget.highlight ? who.color.withValues(alpha: .35) : const Color(0x12000000), blurRadius: widget.highlight ? 30 : 20, offset: const Offset(0, 10), spreadRadius: -6)],
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Ava.of(who, size: 28),
            const SizedBox(width: 10),
            Expanded(child: Text(who.label, style: ts(15), overflow: TextOverflow.ellipsis)),
            Text(ago(m.receivedAt.toLocal()), style: ts(13, w: FontWeight.w500, c: C.muted)),
          ]),
          const SizedBox(height: 14),
          Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Expanded(
              child: FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(_spaced(code), style: ts(40, f: F.mono, ls: 2, h: 1.1)),
              ),
            ),
            const SizedBox(width: 12),
            _pill(_copied ? Icons.check_rounded : Icons.content_copy_rounded, _copied ? L('已复制', 'Copied') : L('复制', 'Copy'), _copied),
          ]),
        ]),
      ),
    ));
  }

  /// The one action of the block: a small ink pill (it turns green for a moment once done).
  Widget _pill(IconData icon, String label, bool done) => AnimatedContainer(
        duration: M.fast,
        height: 40,
        padding: const EdgeInsets.symmetric(horizontal: 14),
        decoration: BoxDecoration(color: done ? C.green : C.ink, borderRadius: BorderRadius.circular(99)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 16, color: C.onInk),
          const SizedBox(width: 6),
          Text(label, style: ts(13, c: C.onInk)),
        ]),
      );

  /// 384920 → 384 920: easier to read across to another app.
  String _spaced(String c) => c.length == 6 ? '${c.substring(0, 3)} ${c.substring(3)}' : c;

  Widget _idle(Msg? last) {
    final l = widget.lease;
    final code = last?.code;
    final canRenew = !l.active && (l.renewable || l.status == 'HELD');
    final err = widget.error != null;
    final syncingMsgs = widget.state.isLoadingMessages(l.id) && last == null && !err;
    final (String state, Color tone) = err
        ? (L('短信没取到 · 下拉重试', 'Couldn\'t load · pull to retry'), C.red)
        : syncingMsgs
            ? (L('正在同步短信…', 'Syncing messages…'), C.muted)
            : l.active
                ? (L('等验证码', 'Waiting for a code'), C.muted)
                : (L('已到期', 'Expired'), C.amber);
    return Container(
      padding: const EdgeInsets.fromLTRB(18, 14, 14, 14),
      decoration: _panel,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        SizedBox(
          height: 40,
          child: Row(children: [
            Expanded(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onLongPress: l.active ? widget.onDemo : null,
                child: Row(children: [
                  if (l.active && !err) ...[const LiveDot(), const SizedBox(width: 10)],
                  Flexible(child: Text(state, style: ts(15, w: FontWeight.w500, c: tone), overflow: TextOverflow.ellipsis)),
                ]),
              ),
            ),
            if (l.active)
              Press(
                onTap: () {
                  widget.onCopyNumber();
                  _flash((v) => _numCopied = v);
                },
                child: _pill(_numCopied ? Icons.check_rounded : Icons.content_copy_rounded, _numCopied ? L('已复制', 'Copied') : L('复制号码', 'Copy number'), _numCopied),
              )
            else if (canRenew)
              Press(onTap: widget.onRenew, child: _pill(Icons.autorenew_rounded, L('续费', 'Renew'), false)),
          ]),
        ),
        if (last != null && code != null) ...[
          const SizedBox(height: 12),
          Divider(height: 1, thickness: 1, color: C.hair),
          Press(
            scale: .98,
            onTap: () async {
              if (!await copyCode(last, leaseId: widget.lease.id, via: 'card') || !mounted) return;
              _flash((v) => _copied = v);
            },
            child: Padding(
              padding: const EdgeInsets.only(top: 12, right: 4),
              child: Row(children: [
                Ava.of(last.who, size: 24),
                const SizedBox(width: 10),
                Expanded(
                  child: Text('${last.who.label} · ${ago(last.receivedAt.toLocal())}', style: ts(13, w: FontWeight.w500, c: C.muted), overflow: TextOverflow.ellipsis),
                ),
                Text(_copied ? L('已复制', 'Copied') : _spaced(code), style: ts(15, f: _copied ? F.ui : F.mono, c: _copied ? C.green : C.ink)),
              ]),
            ),
          ),
        ],
      ]),
    );
  }
}
