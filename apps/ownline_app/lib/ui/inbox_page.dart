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
import 'ambient.dart';
import 'island.dart';
import 'messages_sheet.dart';
import 'number_card.dart';
import 'paint/skins.dart';
import 'renew_sheet.dart';
import 'splash.dart';
import 'touch_fx.dart';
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

final _still = ValueNotifier<Offset>(Offset.zero);

class _InboxPageState extends State<InboxPage> {
  final _pc = PageController(viewportFraction: .86);
  int _cur = 0;
  Arrival? _showing;
  String? _highlight;
  String? _pendingFocus;
  Timer? _back;
  Timer? _bakeSoon;
  double _cardW = 0;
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
      for (final l in leases) {
        prebakeCard(_face(l), 60);
      }
    });
  }

  void _syncAmbient() {
    if (!mounted || !widget.active || leases.isEmpty) return;
    final l = leases[_cur.clamp(0, leases.length - 1)];
    Ambient.set(_showing != null ? [_showing!.msg.who.color, _showing!.msg.who.color] : skinAmbient(s.skinOf(l), areaInfo(l.area)));
  }

  Future<void> _onArrival(Arrival a) async {
    if (_showing != null) _settle(copied: false);
    final i = leases.indexWhere((l) => l.id == a.lease.id);
    if (i < 0) return;
    final who = a.msg.who;
    Island.show(
      IslandSize.big,
      Row(children: [
        Ava.of(who, size: 44),
        const SizedBox(width: 12),
        Expanded(
          child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(who.label, style: ts(14, c: Colors.white), overflow: TextOverflow.ellipsis),
            Text(L('发至 ${formatNational(a.lease.national)} · 刚刚${a.demo ? ' · 演示' : ''}', 'To ${formatNational(a.lease.national)} · just now${a.demo ? ' · demo' : ''}'), style: ts(11, w: FontWeight.w600, c: const Color(0xFF9A9A9A))),
          ]),
        ),
        Text(a.msg.code ?? '', style: ts(22, f: F.mono, c: Colors.white, ls: 1.5)),
      ]),
      hold: const Duration(milliseconds: 3400),
    );
    HapticFeedback.heavyImpact();
    Future.delayed(const Duration(milliseconds: 120), HapticFeedback.lightImpact);
    if (i != _cur && _pc.hasClients) {
      await _pc.animateToPage(i, duration: const Duration(milliseconds: 520), curve: M.ease);
    }
    if (!mounted) return;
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
      if (!mounted) return;
      setState(() => _showing = null);
      _syncAmbient();
    });
    Future.delayed(Duration(milliseconds: copied ? 650 : 300), () {
      if (!mounted) return;
      if (a.demo) s.insertLocal(a.lease, a.msg);
      setState(() => _highlight = a.msg.id);
      Future.delayed(const Duration(milliseconds: 2400), () {
        if (mounted) setState(() => _highlight = null);
      });
    });
  }

  /// A tap is play: the face answers with its own effect (TouchFx), and a side card comes to the front.
  /// Copying is deliberate, so it is a long press (user feedback 2026-11-23: a tap that copied felt wrong).
  void _tapCard(int i) {
    if (i != _cur) _pc.animateToPage(i, duration: M.mid, curve: M.ease);
  }

  /// Long press on the front card copies what the user needs next: the code while one is showing, otherwise the
  /// number itself (the first step of signing up somewhere). Changing the face lives on the number's own page.
  void _holdCard(int i) {
    if (i != _cur) return;
    if (_showing != null) {
      copyCode(_showing!.msg.code ?? '');
      _settle(copied: true);
    } else {
      _copyNumber(leases[i]);
    }
  }

  void _copyNumber(Lease l) {
    Clipboard.setData(ClipboardData(text: l.number));
    HapticFeedback.mediumImpact();
    Island.copied(formatNational(l.national));
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final vw = MediaQuery.sizeOf(context).width;
    final cardW = math.min(vw * .86 - 14, 420.0);
    _cardW = cardW;
    if (leases.isEmpty) return _empty(top);
    final lease = leases[_cur.clamp(0, leases.length - 1)];
    final msgs = s.messages[lease.id] ?? const <Msg>[];
    final latest = latestCode(msgs);
    if (widget.active && lease.unread > 0) WidgetsBinding.instance.addPostFrameCallback((_) => s.markSeen(lease));
    final services = servicesOf(msgs);
    final other = notices(msgs);
    return RefreshIndicator(
      color: C.ink,
      backgroundColor: C.sheet,
      displacement: top + 30,
      onRefresh: s.refresh,
      child: CustomScrollView(
        physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
        slivers: [
          SliverToBoxAdapter(child: SizedBox(height: top + 8)),
          SliverToBoxAdapter(child: Arrive(order: 0, from: -10, child: _header(lease))),
          SliverToBoxAdapter(
            child: AnimatedSize(
              duration: M.mid,
              curve: M.ease,
              child: s.offline
                  ? Padding(
                      padding: const EdgeInsets.fromLTRB(20, 6, 20, 0),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                        decoration: BoxDecoration(color: const Color(0x14D97706), borderRadius: BorderRadius.circular(14)),
                        child: Row(children: [
                          const Icon(Icons.cloud_off_rounded, size: 18, color: Color(0xFFB45309)),
                          const SizedBox(width: 10),
                          Expanded(child: Text(L('连不上服务器，显示的是上次的数据。下拉重试。', 'Can\'t reach the server; showing the last data. Pull down to retry.'), style: ts(13, w: FontWeight.w600, c: const Color(0xFF92400E)))),
                        ]),
                      ),
                    )
                  : const SizedBox(width: double.infinity),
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
              child: Arrive(order: 1, child: AnimatedSwitcher(
                duration: M.mid,
                switchInCurve: M.ease,
                transitionBuilder: (c, a) => FadeTransition(opacity: a, child: SlideTransition(position: Tween(begin: const Offset(0, .06), end: Offset.zero).animate(a), child: c)),
                child: Column(
                  key: ValueKey(lease.id),
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _LatestCode(
                      lease: lease,
                      // While the card is flipped, say the same thing below it (a demo code is only stored after it settles).
                      msg: _showing != null && _showing!.lease.id == lease.id ? _showing!.msg : latest,
                      highlight: latest != null && latest.id == _highlight,
                      error: msgs.isEmpty ? s.error : null,
                      onCopyNumber: () => _copyNumber(lease),
                      onRenew: () => showRenewSheet(context, s, lease),
                    ),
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
              padding: const EdgeInsets.fromLTRB(20, 24, 20, 140),
              child: Arrive(order: 3, child: _folders(lease, msgs, other)),
            ),
          ),
        ],
      ),
    );
  }

  Widget _header(Lease lease) => Padding(
        padding: const EdgeInsets.fromLTRB(22, 4, 20, 2),
        child: Row(children: [
          Press(
            onTap: () => showNumberPicker(context, s, lease.id, _jump),
            child: GestureDetector(
              onLongPress: () => s.demoArrival(lease),
              child: Container(
              height: 40,
              padding: const EdgeInsets.only(left: 14, right: 10),
              decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(99)),
              child: Row(children: [
                AnimatedSwitcher(
                  duration: M.fast,
                  transitionBuilder: (c, a) => FadeTransition(opacity: a, child: SlideTransition(position: Tween(begin: const Offset(0, .4), end: Offset.zero).animate(a), child: c)),
                  child: ConstrainedBox(
                    key: ValueKey(_cur),
                    constraints: const BoxConstraints(maxWidth: 170),
                    child: Text(s.titleOf(lease), style: ts(14, w: FontWeight.w800), maxLines: 1, overflow: TextOverflow.ellipsis),
                  ),
                ),
                Text('  ${_cur + 1} / ${leases.length}', style: ts(13, w: FontWeight.w600, c: C.muted)),
                const SizedBox(width: 4),
                const Icon(Icons.unfold_more_rounded, size: 18, color: C.muted),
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
                  child: TouchFx(
                    skin: s.skinOf(l),
                    // Only the front card follows the phone's tilt; side cards listen to a value that never changes,
                    // so they do not rebuild on every sensor tick. (Same widget shape either way, so a flip in progress survives.)
                    child: ValueListenableBuilder<Offset>(
                      valueListenable: i == _cur ? Tilt.notifier : _still,
                      builder: (_, t, _) => NumberCard(
                        // The front card is drawn at once (never its placeholder colours): it is what the splash
                        // lands on and what the user looks at. Neighbours are baked ahead in the background.
                        eager: i == _cur,
                        width: cardW,
                        tilt: i == _cur && _showing == null ? t : Offset.zero,
                        flipped: _showing != null && _showing!.lease.id == l.id,
                        back: _showing != null && _showing!.lease.id == l.id ? CodeBack(msg: _showing!.msg, lease: l, demo: _showing!.demo) : null,
                        face: _face(l),
                      ),
                    ),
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
          Text(t, style: ts(15, w: FontWeight.w800)),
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
            return TweenAnimationBuilder<double>(
              key: ValueKey('${lease.id}-${sv.who.label}'),
              tween: Tween(begin: 0, end: 1),
              duration: Duration(milliseconds: 420 + i * 70),
              curve: M.spring,
              builder: (_, v, child) => Opacity(opacity: v.clamp(0.0, 1.0), child: Transform.translate(offset: Offset((1 - v) * 30, 0), child: child)),
              child: Press(
                onTap: () => showMessagesSheet(context, title: sv.who.label, subtitle: L('发到 ${formatNational(lease.national)} 的 ${sv.msgs.length} 条验证码', '${sv.msgs.length} codes sent to ${formatNational(lease.national)}'), msgs: sv.msgs),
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
    return Container(
      decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
      child: Column(children: [
        _folderRow(
          icon: Icons.forum_rounded,
          title: L('全部短信', 'All messages'),
          detail: msgs.isEmpty ? L('暂无', 'None') : L('${msgs.length} 条', '${msgs.length}'),
          onTap: () => showMessagesSheet(context, title: L('全部短信', 'All messages'), subtitle: title, msgs: msgs, filterable: true,
              hasOlder: () => s.hasOlder(lease), loadOlder: () => s.loadOlder(lease)),
        ),
        if (other.isNotEmpty) ...[
          const Padding(padding: EdgeInsets.only(left: 62), child: Divider(height: 1, thickness: 1, color: Color(0x0F000000))),
          _folderRow(
            icon: Icons.notifications_none_rounded,
            title: L('通知和营销', 'Notices & promos'),
            detail: L('${other.length} 条', '${other.length}'),
            onTap: () => showMessagesSheet(context, title: L('通知和营销', 'Notices & promos'), subtitle: L('不含验证码的短信，已帮你收起来', 'Messages without a code, tucked away'), msgs: other),
          ),
        ],
      ]),
    );
  }

  Widget _folderRow({required IconData icon, required String title, required String detail, required VoidCallback onTap}) => Press(
        scale: .98,
        onTap: onTap,
        child: SizedBox(
          height: 60,
          child: Row(children: [
            const SizedBox(width: 18),
            Icon(icon, size: 22, color: C.muted),
            const SizedBox(width: 22),
            Expanded(child: Text(title, style: ts(15, w: FontWeight.w700))),
            Text(detail, style: ts(13.5, w: FontWeight.w500, c: C.muted)),
            const SizedBox(width: 6),
            const Icon(Icons.chevron_right_rounded, size: 22, color: C.muted),
            const SizedBox(width: 12),
          ]),
        ),
      );

  Widget _empty(double top) => Padding(
        padding: EdgeInsets.fromLTRB(24, top + 12, 24, 140),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Spacer(),
          // No sample card here (2026-11-23): new users took "your first card" for a number they had been given.
          Center(child: Icon(Icons.inbox_rounded, size: 44, color: C.muted)),
          const SizedBox(height: 16),
          Center(child: Text(L('还没有号码', 'No numbers yet'), style: ts(20, w: FontWeight.w800))),
          const SizedBox(height: 6),
          Center(child: Text(L('开一包，随机抽一个美国号码，验证码会出现在这里。', 'Open a pack to get a random US number; codes will show up here.'), textAlign: TextAlign.center, style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.5))),
          const SizedBox(height: 20),
          Center(
            child: Press(
              onTap: widget.onBuy,
              child: Container(padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 15), decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('去开卡包', 'Open a pack'), style: ts(15, w: FontWeight.w800, c: Colors.white))),
            ),
          ),
          TrialOffer(state: widget.state),
          const Spacer(),
        ]),
      );
}

/// What the selected number needs from the user right now:
/// a code from the last 10 minutes → that code, big, tap to copy;
/// otherwise → copy the number to go and sign up (the last code shrinks to one line);
/// expired → renew.
class _LatestCode extends StatefulWidget {
  const _LatestCode({required this.lease, required this.msg, required this.highlight, required this.onCopyNumber, required this.onRenew, this.error});
  final Lease lease;
  final Msg? msg;
  final bool highlight;
  final String? error;
  final VoidCallback onCopyNumber;
  final VoidCallback onRenew;
  @override
  State<_LatestCode> createState() => _LatestCodeState();
}

class _LatestCodeState extends State<_LatestCode> {
  bool _copied = false;
  bool _numCopied = false;

  @override
  Widget build(BuildContext context) {
    final m = widget.msg;
    final fresh = m != null && DateTime.now().difference(m.receivedAt.toLocal()).inMinutes < 10;
    if (!fresh) return _idle(m);
    final who = m.who;
    return Press(
      scale: .98,
      onTap: () {
        copyCode(m.code!);
        setState(() => _copied = true);
        Future.delayed(const Duration(milliseconds: 1500), () {
          if (mounted) setState(() => _copied = false);
        });
      },
      child: AnimatedContainer(
        duration: M.slow,
        curve: M.ease,
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
        decoration: BoxDecoration(
          color: C.sheet,
          borderRadius: BorderRadius.circular(26),
          border: Border.all(color: widget.highlight ? who.color : const Color(0x00000000), width: 2),
          boxShadow: [BoxShadow(color: widget.highlight ? who.color.withValues(alpha: .35) : const Color(0x12000000), blurRadius: widget.highlight ? 30 : 20, offset: const Offset(0, 10), spreadRadius: -6)],
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Ava.of(who, size: 32),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(who.label, style: ts(15, w: FontWeight.w800), overflow: TextOverflow.ellipsis),
                Text(L('刚收到的验证码 · ${ago(m.receivedAt.toLocal())}', 'New code · ${ago(m.receivedAt.toLocal())}'), style: ts(12.5, w: FontWeight.w500, c: C.muted)),
              ]),
            ),
            const LiveDot(),
          ]),
          const SizedBox(height: 14),
          Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Expanded(
              child: FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(_spaced(m.code!), style: ts(40, f: F.mono, ls: 2, h: 1.1)),
              ),
            ),
            const SizedBox(width: 12),
            AnimatedContainer(
              duration: M.fast,
              height: 40,
              padding: const EdgeInsets.symmetric(horizontal: 14),
              decoration: BoxDecoration(color: _copied ? C.green : C.ink, borderRadius: BorderRadius.circular(99)),
              child: Row(children: [
                Icon(_copied ? Icons.check_rounded : Icons.content_copy_rounded, size: 16, color: Colors.white),
                const SizedBox(width: 6),
                Text(_copied ? L('已复制', 'Copied') : L('复制', 'Copy'), style: ts(13.5, c: Colors.white)),
              ]),
            ),
          ]),
        ]),
      ),
    );
  }

  /// 384920 → 384 920: easier to read across to another app.
  String _spaced(String c) => c.length == 6 ? '${c.substring(0, 3)} ${c.substring(3)}' : c;

  /// No usable code: the next step is to use the number (or renew it). The previous code, if any, stays one tap away.
  Widget _idle(Msg? last) {
    final l = widget.lease;
    final canRenew = l.renewable || l.status == 'HELD';
    return Container(
      padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
      decoration: BoxDecoration(
        color: C.sheet,
        borderRadius: BorderRadius.circular(26),
        boxShadow: const [BoxShadow(color: Color(0x12000000), blurRadius: 20, offset: Offset(0, 10), spreadRadius: -6)],
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          if (l.active && widget.error == null) ...[const LiveDot(), const SizedBox(width: 10)],
          Expanded(child: Text(l.active ? L('用这个号码去注册', 'Sign up with this number') : L('这个号码已到期', 'This number has expired'), style: ts(16, w: FontWeight.w800))),
        ]),
        const SizedBox(height: 4),
        Text(
          widget.error != null
              ? L('暂时没取到短信：${widget.error}。下拉重试。', 'Couldn\'t load messages: ${widget.error}. Pull down to retry.')
              : l.active
                  ? L('复制后到要注册的 App 里粘贴。验证码到了，卡片会翻过来显示。', 'Copy it, paste it into the app you\'re signing up for. When the code arrives the card flips to show it.')
                  : canRenew
                      ? L('续费后继续接收验证码。', 'Renew to keep receiving codes.')
                      : L('这个号码已不能续费。', 'This number can no longer be renewed.'),
          style: ts(13, w: FontWeight.w500, c: C.muted, h: 1.5),
        ),
        if (l.active || canRenew) ...[
          const SizedBox(height: 14),
          Press(
            scale: .98,
            onTap: () {
              if (!l.active) return widget.onRenew();
              widget.onCopyNumber();
              setState(() => _numCopied = true);
              Future.delayed(const Duration(milliseconds: 1500), () {
                if (mounted) setState(() => _numCopied = false);
              });
            },
            child: AnimatedContainer(
              duration: M.fast,
              height: 52,
              decoration: BoxDecoration(color: _numCopied ? C.green : C.ink, borderRadius: BorderRadius.circular(99)),
              child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                Icon(!l.active ? Icons.autorenew_rounded : (_numCopied ? Icons.check_rounded : Icons.content_copy_rounded), size: 18, color: Colors.white),
                const SizedBox(width: 8),
                Flexible(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text(
                      !l.active ? L('续费', 'Renew') : (_numCopied ? L('已复制，去粘贴吧', 'Copied — go paste it') : L('复制号码  +1 ${formatNational(l.national)}', 'Copy  +1 ${formatNational(l.national)}')),
                      style: ts(15, w: FontWeight.w800, c: Colors.white),
                    ),
                  ),
                ),
              ]),
            ),
          ),
        ],
        if (last != null && last.code != null) ...[
          const SizedBox(height: 12),
          const Divider(height: 1, thickness: 1, color: Color(0x0F000000)),
          Press(
            scale: .98,
            onTap: () {
              copyCode(last.code!);
              setState(() => _copied = true);
              Future.delayed(const Duration(milliseconds: 1500), () {
                if (mounted) setState(() => _copied = false);
              });
            },
            child: Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Row(children: [
                Ava.of(last.who, size: 24),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(L('上一条 · ${last.who.label} · ${ago(last.receivedAt.toLocal())}', 'Last · ${last.who.label} · ${ago(last.receivedAt.toLocal())}'), style: ts(13, w: FontWeight.w600, c: C.muted), overflow: TextOverflow.ellipsis),
                ),
                Text(_copied ? L('已复制', 'Copied') : _spaced(last.code!), style: ts(15, f: _copied ? F.ui : F.mono, c: _copied ? C.green : C.ink)),
              ]),
            ),
          ),
        ],
      ]),
    );
  }
}
