import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../ui/campaigns.dart';
import '../core/digest.dart';
import '../core/i18n.dart';
import '../core/models.dart';
import 'code_slots.dart';
import 'copy_number.dart';
import 'got_number.dart';
import 'kit.dart';
import 'lab_page.dart';
import 'logo_refresh.dart';
import 'tokens.dart';

/// 收件箱. Three states, one heavy thing each:
///  A no number yet → the 获取号码 button;  B waiting → the number itself;  C a code arrived → the code.
/// Older messages and the other numbers are always one tap away, never on this screen.
class InboxV2 extends StatefulWidget {
  const InboxV2({super.key, required this.state, required this.onGet});
  final AppState state;
  final VoidCallback onGet;
  @override
  State<InboxV2> createState() => _InboxV2State();
}

class _InboxV2State extends State<InboxV2> {
  /// A code counts as "the one you came for" for this long; after that the inbox goes back to waiting.
  static const _fresh = Duration(minutes: 30);

  String? _sel;
  Arrival? _live;
  int _play = 0;
  bool _copied = false;
  Timer? _copiedT, _clock;
  StreamSubscription<Arrival>? _sub;
  final Set<String> _marked = {};

  AppState get s => widget.state;

  @override
  void initState() {
    super.initState();
    _sub = s.arrivals.listen(_onArrival);
    Campaigns.load(s);
    s.focusLease.addListener(_onFocus);
    // "2 分钟前" and the fresh window move on by themselves.
    _clock = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    s.focusLease.removeListener(_onFocus);
    _copiedT?.cancel();
    _clock?.cancel();
    _pc.dispose();
    super.dispose();
  }

  void _onArrival(Arrival a) {
    if (!mounted) return;
    setState(() {
      _sel = a.lease.id;
      _live = a;
      _play++;
      _copied = false;
    });
  }

  void _onFocus() {
    final id = s.focusLease.value;
    if (id != null && mounted) setState(() => _sel = id);
  }

  /// The chosen number, else the one with the newest code, else the first.
  Lease? _lease() {
    final ls = s.visibleLeases;
    if (ls.isEmpty) return null;
    final chosen = ls.where((l) => l.id == _sel);
    if (chosen.isNotEmpty) return chosen.first;
    Lease? best;
    DateTime? at;
    for (final l in ls) {
      final m = latestCode(s.messages[l.id] ?? const []);
      if (m != null && (at == null || m.receivedAt.isAfter(at))) {
        best = l;
        at = m.receivedAt;
      }
    }
    return best ?? ls.first;
  }

  Msg? _hero(Lease l, List<Msg> msgs) {
    var m = latestCode(msgs);
    final live = _live;
    if (live != null && live.lease.id == l.id && (m == null || !live.msg.receivedAt.isBefore(m.receivedAt))) m = live.msg;
    if (m == null || DateTime.now().difference(m.receivedAt.toLocal()) > _fresh) return null;
    return m;
  }

  void _flashCopied() {
    setState(() => _copied = true);
    _copiedT?.cancel();
    _copiedT = Timer(Mo.hold, () {
      if (mounted) setState(() => _copied = false);
    });
  }

  final _pc = PageController();
  String? _shownId;

  /// Keeps the pager on the chosen number when the choice came from elsewhere (picker, arrival, another tab).
  void _syncPager(List<Lease> ls, Lease l) {
    if (_shownId == l.id) return;
    _shownId = l.id;
    final i = ls.indexWhere((x) => x.id == l.id);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_pc.hasClients || i < 0) return;
      if ((_pc.page ?? 0).round() == i) return;
      _pc.animateToPage(i, duration: Mo.base, curve: Mo.out);
    });
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: s,
      builder: (context, _) {
        final ls = s.visibleLeases;
        final l = _lease();
        final msgs = l == null ? const <Msg>[] : (s.messages[l.id] ?? const <Msg>[]);
        final hero = l == null ? null : _hero(l, msgs);
        if (l != null && l.unread > 0 && _marked.add('${l.id}:${l.unread}')) {
          WidgetsBinding.instance.addPostFrameCallback((_) => s.markSeen(l));
        }
        if (l != null) _syncPager(ls, l);
        final older = msgs.length - (hero != null && msgs.any((m) => m.id == hero.id) ? 1 : 0);
        final size = MediaQuery.sizeOf(context);
        final pad = MediaQuery.paddingOf(context);
        const side = EdgeInsets.symmetric(horizontal: S.side);
        return ColoredBox(
          color: V.bg,
          child: LogoRefresh(
            onRefresh: s.refresh,
            child: CustomScrollView(
              physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
              slivers: [
                SliverFillRemaining(
                  hasScrollBody: false,
                  child: Padding(
                    padding: EdgeInsets.fromLTRB(0, pad.top + S.x3, 0, pad.bottom + 104),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Padding(padding: side, child: SizedBox(height: 34, child: l == null ? null : _header(l))),
                      if (s.offline) Padding(padding: const EdgeInsets.fromLTRB(S.side, S.x2, S.side, 0), child: Text(L('连不上网络，显示的是上次的内容', 'Offline — showing what was here last'), style: T.cap.c(V.ink3))),
                      SizedBox(height: size.height * .11),
                      if (l == null)
                        Padding(padding: side, child: _noNumber())
                      else
                        // One page per number: swipe sideways to switch. While dragged a page leans a little, like
                        // paper being slid across a table; at rest everything is straight.
                        SizedBox(
                          height: 330,
                          child: PageView.builder(
                            controller: _pc,
                            itemCount: ls.length,
                            onPageChanged: (i) {
                              Hx.select();
                              _shownId = ls[i].id;
                              setState(() {
                                _sel = ls[i].id;
                                _copied = false;
                              });
                            },
                            itemBuilder: (context, i) => AnimatedBuilder(
                              animation: _pc,
                              builder: (context, child) {
                                final page = _pc.hasClients && _pc.position.haveDimensions ? (_pc.page ?? i.toDouble()) : i.toDouble();
                                final d = (i - page).clamp(-1.0, 1.0);
                                return Opacity(
                                  opacity: (1 - d.abs() * .6).clamp(0.0, 1.0),
                                  child: Transform.rotate(angle: d * .05 * Mo.amp, alignment: Alignment.bottomCenter, child: child),
                                );
                              },
                              child: Padding(padding: side, child: _page(ls[i])),
                            ),
                          ),
                        ),
                      const Spacer(),
                      if (l != null && ls.length > 1)
                        Padding(
                          padding: const EdgeInsets.only(bottom: S.x4),
                          // Up to five numbers: dots. More: just "3 / 22" — 22 dots would be noise.
                          child: Center(child: ls.length > 5 ? Text('${ls.indexWhere((x) => x.id == l.id) + 1} / ${ls.length}', style: T.cap.c(V.ink3)) : Row(mainAxisSize: MainAxisSize.min, children: [
                            for (final x in ls)
                              AnimatedContainer(
                                duration: Mo.base,
                                curve: Mo.out,
                                margin: const EdgeInsets.symmetric(horizontal: 3),
                                width: x.id == l.id ? 16 : 5,
                                height: 5,
                                decoration: BoxDecoration(color: x.id == l.id ? V.ink : V.line, borderRadius: BorderRadius.circular(R.full)),
                              ),
                          ])),
                        ),
                      if (l != null && older > 0)
                        Padding(
                          padding: side,
                          child: VGroup(children: [
                            VRow(title: Text(L('更早的短信', 'Earlier messages')), trailing: Text(L('$older 条', '$older')), onTap: () => _openAll(l)),
                          ]),
                        ),
                    ]),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _page(Lease x) {
    final hero = _hero(x, s.messages[x.id] ?? const <Msg>[]);
    return Align(alignment: Alignment.topLeft, child: hero != null ? _arrived(x, hero) : _waiting(x));
  }

  Widget _header(Lease l) {
    final ok = l.active;
    return Row(children: [
      VChip(
        onTap: () => _pickNumber(l),
        onLongPress: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => LabPage(state: s, lease: l))),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Dot(ok ? V.green : V.amber),
          const SizedBox(width: S.x2),
          Text('+1 ${formatNational(l.national)}', style: T.cap.c(V.ink)),
          const SizedBox(width: S.x1),
          const VIcon(VI.down, size: 16, color: V.ink3),
        ]),
      ),
    ]);
  }

  // C: the code is the only heavy thing.
  Widget _arrived(Lease x, Msg m) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(m.who.label, style: T.body.b),
        const SizedBox(height: S.x1),
        CodeSlots(code: m.code, play: _live?.lease.id == x.id ? _play : 0, onCopied: _flashCopied),
        const SizedBox(height: S.x2),
        Row(children: [
          Text(ago(m.receivedAt.toLocal()), style: T.cap.c(V.ink3)),
          const SizedBox(width: 6),
          AnimatedSwitcher(
            duration: Mo.base,
            child: _copied
                ? const VIcon(VI.check, key: ValueKey('ok'), size: 15, color: V.green, bold: true)
                : const VIcon(VI.copy, key: ValueKey('copy'), size: 15, color: V.ink3),
          ),
        ]),
        const SizedBox(height: S.x6),
        // The original SMS, as a faint bubble: it says "this came in as a text message" without saying it.
        Container(
          constraints: const BoxConstraints(maxWidth: 300),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: const BoxDecoration(
            color: V.surface,
            borderRadius: BorderRadius.only(topLeft: Radius.circular(R.md), topRight: Radius.circular(R.md), bottomRight: Radius.circular(R.md), bottomLeft: Radius.circular(R.sm)),
          ),
          child: Text(m.body, style: T.cap, maxLines: 4, overflow: TextOverflow.ellipsis),
        ),
      ]);

  // B: waiting — faint slots say "codes land here", the number is the heavy thing.
  Widget _waiting(Lease l) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(l.active ? L('等待验证码', 'Waiting for a code') : L('号码已过期', 'Number expired'), style: T.cap.c(V.ink3)),
        const SizedBox(height: S.x2),
        const CodeSlots(code: null),
        const SizedBox(height: S.x8),
        // No instructions: until it has been copied once, the number rehearses its own copy motion (see CopyNumber).
        CopyNumber(l.number, hint: l.active),
        if (!l.active) ...[
          const SizedBox(height: S.x1),
          Text(L('续费后才能继续收验证码', 'Renew it to receive codes again'), style: T.cap),
        ],
      ]);

  // A: no number yet. With the trial campaign on and this account eligible, the one button is the free number;
  // buying drops to a quiet text link. Without it, the button is 获取号码.
  bool _claiming = false;
  String? _claimErr;

  Future<void> _claimTrial() async {
    if (_claiming) return;
    setState(() {
      _claiming = true;
      _claimErr = null;
    });
    try {
      final order = await s.api.claimTrial();
      await s.refresh();
      await Campaigns.load(s, force: true);
      if (!mounted) return;
      final number = (order['number'] as String?) ?? '';
      final days = (order['planDays'] as num?)?.toInt();
      if (number.isNotEmpty) {
        await showGotNumber(context, e164: number, detail: days == null ? L('体验号', 'Trial number') : L('体验号 · $days 天', 'Trial · $days days'));
      }
    } catch (e) {
      Hx.error();
      if (mounted) setState(() => _claimErr = errorText(e));
    } finally {
      if (mounted) setState(() => _claiming = false);
    }
  }

  Widget _noNumber() => ValueListenableBuilder(
        valueListenable: Campaigns.notifier,
        builder: (context, _, _) {
          final trial = Campaigns.trial != null;
          return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const CodeSlots(code: null),
            const SizedBox(height: S.x8),
            Text(L('还没有号码', 'No number yet'), style: T.title),
            const SizedBox(height: S.x1),
            Text(trial ? L('先免费领一个美国号码，验证码会落在上面', 'Try a free US number — codes land above') : L('拿一个美国号码，验证码会落在上面', 'Get a US number — codes land above'), style: T.cap),
            const SizedBox(height: S.x6),
            if (trial) ...[
              PrimaryButton(_claiming ? L('正在领取…', 'Claiming…') : L('免费领一个号码', 'Get a free number'), onTap: _claiming ? null : _claimTrial),
              if (_claimErr != null) Padding(padding: const EdgeInsets.only(top: S.x2), child: Text(_claimErr!, style: T.cap.c(V.red))),
              const SizedBox(height: S.x2),
              Center(
                child: Pressable(
                  radius: R.full,
                  onTap: widget.onGet,
                  child: Padding(padding: const EdgeInsets.all(S.x2), child: Text(L('或者直接买一个', 'or buy one'), style: T.cap)),
                ),
              ),
            ] else
              PrimaryButton(L('获取号码', 'Get a number'), onTap: widget.onGet),
          ]);
        },
      );

  void _pickNumber(Lease current) {
    showVSheet<void>(
      context,
      title: L('选择号码', 'Numbers'),
      builder: (ctx) => SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(S.side, 0, S.side, S.x6),
        child: VGroup(children: [
          for (final l in s.visibleLeases)
            VRow(
              title: Text('+1 ${formatNational(l.national)}', style: T.body.b.c(l.id == current.id ? V.accent : V.ink)),
              sub: Text(_leaseLine(l)),
              trailing: Text(l.active ? L('${l.daysLeft} 天', '${l.daysLeft} d') : L('已过期', 'Expired'),
                  style: T.cap.c(!l.active || l.daysLeft <= 2 ? V.amber : V.ink3).copyWith(fontWeight: !l.active || l.daysLeft <= 2 ? FontWeight.w600 : null)),
              chevron: false,
              onTap: () {
                Hx.select();
                setState(() => _sel = l.id);
                Navigator.pop(ctx);
              },
            ),
        ]),
      ),
    );
  }

  String _leaseLine(Lease l) {
    final svc = s.servicesFor(l).take(2).map((e) => e.who.label).toList();
    final area = L('区号 ${l.area}', 'Area ${l.area}');
    return svc.isEmpty ? '$area · ${L('还没收过验证码', 'no codes yet')}' : '$area · ${L('收过', 'from')} ${svc.join(L('、', ', '))}';
  }

  void _openAll(Lease l) {
    final msgs = s.messages[l.id] ?? const <Msg>[];
    showVSheet<void>(
      context,
      title: L('全部短信', 'All messages'),
      builder: (ctx) => ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.fromLTRB(S.side, 0, S.side, S.x6),
        children: [VGroup(children: [for (final m in msgs) _MsgRow(m)])],
      ),
    );
  }
}

/// One message in the list: service and code (or the text), time on the right. Tap copies the code.
class _MsgRow extends StatefulWidget {
  const _MsgRow(this.m);
  final Msg m;
  @override
  State<_MsgRow> createState() => _MsgRowState();
}

class _MsgRowState extends State<_MsgRow> {
  bool _ok = false;
  @override
  Widget build(BuildContext context) {
    final m = widget.m;
    return VRow(
      title: Text(m.who.label),
      sub: Text(m.code ?? m.body),
      trailing: AnimatedSwitcher(
        duration: Mo.base,
        child: _ok ? const VIcon(VI.check, key: ValueKey('ok'), size: 16, color: V.green, bold: true) : Text(ago(m.receivedAt.toLocal()), key: const ValueKey('t')),
      ),
      chevron: false,
      onTap: () {
        Clipboard.setData(ClipboardData(text: m.code ?? m.body));
        Hx.copy();
        setState(() => _ok = true);
        Future.delayed(Mo.hold, () {
          if (mounted) setState(() => _ok = false);
        });
      },
    );
  }
}
