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
import 'skin_sheet.dart';
import 'campaigns.dart';
import 'widgets.dart';
import '../core/i18n.dart';

bool _needsAttention(Lease l) => l.status == 'HELD' || (l.active && l.daysLeft <= 7);

/// 号码: what needs attention first, then the rest. Each row opens the number's own page.
class NumbersPage extends StatelessWidget {
  const NumbersPage({super.key, required this.state, required this.onOpenInbox, required this.onBuy});
  final AppState state;
  final ValueChanged<Lease> onOpenInbox;

  /// No numbers yet: go to 开卡.
  final VoidCallback onBuy;

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final all = state.visibleLeases;
    if (all.isEmpty) return _empty(top);
    final attention = all.where(_needsAttention).toList()..sort((a, b) => a.daysLeft.compareTo(b.daysLeft));
    final rest = all.where((l) => !_needsAttention(l)).toList()..sort((a, b) => a.daysLeft.compareTo(b.daysLeft));
    final held = all.where((l) => l.status == 'HELD').length;
    final soon = all.where((l) => l.active && l.daysLeft <= 7).length;
    final active = all.where((l) => l.active).length;
    return RefreshIndicator(
      color: C.ink,
      backgroundColor: C.sheet,
      displacement: top + 30,
      onRefresh: state.refresh,
      child: ListView(
      physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
      padding: EdgeInsets.fromLTRB(20, top + 12, 20, 140),
      children: [
        // The counts only repeated the groups below; a calm line is kept for when there is nothing to do.
        // With no number receiving there is nothing to reassure about ("0 numbers receiving" read as broken).
        if (attention.isEmpty && active > 0) _overview(all, active, soon, held),
        if (attention.isNotEmpty) ...[
          const SizedBox(height: 4),
          _title(L('需要处理', 'Needs attention'), L('看绑过的服务再决定续不续', 'Check which services use it before deciding to renew')),
          const SizedBox(height: 10),
          _group(context, attention, 0),
        ],
        if (rest.isNotEmpty) ...[
          const SizedBox(height: 28),
          _title(attention.isEmpty ? L('全部号码', 'All numbers') : L('使用中', 'Active'), L('按到期先后', 'By expiry')),
          const SizedBox(height: 10),
          _group(context, rest, attention.length),
        ],
      ],
    ),
    );
  }

  /// No numbers at all: say so once and offer the one way forward.
  // Full width, or the tab gives a loose box, the column shrinks to its longest line and sits off to the left.
  Widget _empty(double top) => SizedBox.expand(
        child: Padding(
        padding: EdgeInsets.fromLTRB(24, top + 12, 24, 140),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.center, children: [
          const Icon(Icons.credit_card_off_rounded, size: 44, color: C.muted),
          const SizedBox(height: 16),
          Text(L('还没有号码', 'No numbers yet'), style: ts(20, w: FontWeight.w800)),
          const SizedBox(height: 6),
          Text(L('开卡后，号码和到期时间都在这里。', 'Once you get a number, it and its expiry show up here.'), textAlign: TextAlign.center, style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.5)),
          const SizedBox(height: 20),
          Press(
            onTap: onBuy,
            child: Container(padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 15), decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('去开卡', 'Get a number'), style: ts(15, w: FontWeight.w800, c: Colors.white))),
          ),
          TrialOffer(state: state),
        ]),
      ),
      );

  /// When nothing needs attention a single calm line says so; otherwise the counts that matter.
  Widget _overview(List<Lease> all, int active, int soon, int held) {
    if (soon == 0 && held == 0) {
      final next = all.where((l) => l.active).fold<Lease?>(null, (a, b) => a == null || b.expiresAt.isBefore(a.expiresAt) ? b : a);
      return Container(
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
        child: Row(children: [
          const LiveDot(),
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(L('$active 个号码都在正常接收', 'All $active numbers are receiving'), style: ts(15, w: FontWeight.w800)),
              if (next != null) Text(L('最早 ${fullDate(next.expiresAt.toLocal())} 到期', 'First expiry ${fullDate(next.expiresAt.toLocal())}'), style: ts(12.5, w: FontWeight.w500, c: C.muted)),
            ]),
          ),
        ]),
      );
    }
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 16),
      decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
      child: Row(children: [
        _stat('$active', L('使用中', 'Active'), C.ink),
        _vline(),
        _stat('$soon', L('7 天内到期', 'Expiring in 7 days'), soon > 0 ? C.red : C.ink),
        _vline(),
        _stat('$held', L('已到期保留', 'Expired, on hold'), held > 0 ? const Color(0xFFD97706) : C.ink),
      ]),
    );
  }

  Widget _stat(String n, String label, Color c) => Expanded(
        child: Column(children: [
          Text(n, style: ts(26, w: FontWeight.w800, c: c, ls: -.4)),
          const SizedBox(height: 2),
          Text(label, style: ts(12, w: FontWeight.w500, c: C.muted)),
        ]),
      );

  Widget _vline() => Container(width: 1, height: 34, color: const Color(0x12000000));

  Widget _title(String t, String hint) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Row(children: [Text(t, style: ts(15, w: FontWeight.w800)), const Spacer(), Text(hint, style: ts(12.5, w: FontWeight.w500, c: C.muted))]),
      );

  Widget _group(BuildContext context, List<Lease> list, int offset) => Container(
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
        child: Column(children: [
          for (var i = 0; i < list.length; i++) ...[
            if (i > 0) const Padding(padding: EdgeInsets.only(left: 88), child: Divider(height: 1, thickness: 1, color: Color(0x0F000000))),
            _Row(state: state, l: list[i], index: offset + i, onOpen: () => openNumber(context, state, list[i], onOpenInbox)),
          ],
        ]),
      );
}

class _Row extends StatelessWidget {
  const _Row({required this.state, required this.l, required this.index, required this.onOpen});
  final AppState state;
  final Lease l;
  final int index;
  final VoidCallback onOpen;
  @override
  Widget build(BuildContext context) {
    final (label, color) = switch (l.status) {
      'ACTIVE' => (l.daysLeft <= 7 ? L('${l.daysLeft} 天后到期', 'Expires in ${l.daysLeft} days') : L('${l.daysLeft} 天', '${l.daysLeft} days'), l.daysLeft <= 7 ? C.red : C.muted),
      'HELD' => (L('保留到 ${l.holdUntil.toLocal().month}/${l.holdUntil.toLocal().day}', 'Held until ${l.holdUntil.toLocal().month}/${l.holdUntil.toLocal().day}'), const Color(0xFFD97706)),
      _ => (L('已释放', 'Released'), C.muted),
    };
    final warn = color != C.muted;
    // People tell numbers apart by what they used them for, so the services lead the second line.
    final services = state.servicesFor(l);
    final usage = services.isNotEmpty
        ? services.map((s) => s.who.label).take(3).join(L('、', ', ')) + (services.length > 3 ? L(' 等 ${services.length} 个', ' and ${services.length - 3} more') : '')
        : (_needsAttention(l) ? L('没收过验证码，可以不续', 'No codes yet — fine to let it go') : L('还没收过验证码', 'No codes yet'));
    final nick = state.nickname(l);
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: Duration(milliseconds: 420 + math.min(index, 8) * 60),
      curve: M.spring,
      builder: (_, v, child) => Opacity(opacity: v.clamp(0.0, 1.0), child: Transform.translate(offset: Offset(0, (1 - v) * 18), child: child)),
      child: Press(
        scale: .98,
        onTap: onOpen,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
          child: Row(children: [
            Hero(tag: 'card-${l.id}', flightShuttleBuilder: cardFlight, child: NumberCard(width: 60, face: CardFace(national: l.national, area: l.area, skin: state.skinOf(l), name: '', days: null, services: state.servicesFor(l), issued: l.startedAt.toLocal()))),
            const SizedBox(width: 14),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  // Shrinks instead of running into the days label when the system font is large.
                  Flexible(child: FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(formatNational(l.national), style: ts(15, f: F.disp, w: FontWeight.w500)))),
                  if (nick != null) ...[
                    const SizedBox(width: 8),
                    Flexible(child: Text(nick, style: ts(12, w: FontWeight.w700, c: C.muted), overflow: TextOverflow.ellipsis)),
                  ],
                ]),
                const SizedBox(height: 3),
                Text(usage, maxLines: 2, style: ts(12.5, w: FontWeight.w500, c: services.isEmpty ? C.muted : C.ink), overflow: TextOverflow.ellipsis),
              ]),
            ),
            const SizedBox(width: 8),
            Text(label, style: ts(12.5, w: warn ? FontWeight.w800 : FontWeight.w600, c: color)),
            // Copying the number is the first step of using it, so it sits on the row; the rest of the row opens it.
            Press(
              onTap: () {
                Clipboard.setData(ClipboardData(text: l.number));
                HapticFeedback.mediumImpact();
                Island.copied(formatNational(l.national));
              },
              child: const SizedBox(width: 44, height: 44, child: Icon(Icons.content_copy_rounded, size: 18, color: C.muted)),
            ),
          ]),
        ),
      ),
    );
  }
}

/// During the flight always draw the big card, scaled to the moving box (the thumbnail has no number on it).
Widget cardFlight(BuildContext _, Animation<double> _, HeroFlightDirection dir, BuildContext from, BuildContext to) =>
    FittedBox(child: ((dir == HeroFlightDirection.push ? to : from).widget as Hero).child);

void openNumber(BuildContext context, AppState s, Lease l, ValueChanged<Lease> onOpenInbox) {
  HapticFeedback.selectionClick();
  Navigator.of(context).push(PageRouteBuilder<void>(
    transitionDuration: const Duration(milliseconds: 520),
    reverseTransitionDuration: const Duration(milliseconds: 380),
    pageBuilder: (_, _, _) => NumberDetailPage(state: s, leaseId: l.id, onOpenInbox: onOpenInbox),
    transitionsBuilder: (_, a, _, child) => FadeTransition(opacity: CurvedAnimation(parent: a, curve: M.ease), child: child),
  ));
}

/// One number: its card, what it is tied to, how much time is left.
class NumberDetailPage extends StatelessWidget {
  const NumberDetailPage({super.key, required this.state, required this.leaseId, required this.onOpenInbox});
  final AppState state;
  final String leaseId;
  final ValueChanged<Lease> onOpenInbox;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: state,
        builder: (context, _) {
          final found = state.leases.where((x) => x.id == leaseId);
          if (found.isEmpty) return const Scaffold(backgroundColor: C.bg);
          return _detail(context, found.first);
        },
      );

  Widget _detail(BuildContext context, Lease l) {
    final top = MediaQuery.paddingOf(context).top;
    final vw = MediaQuery.sizeOf(context).width;
    final cardW = math.min(vw - 56, 400.0);
    final skin = state.skinOf(l);
    final glow = skinAmbient(skin, areaInfo(l.area));
    final msgs = state.messages[l.id] ?? const <Msg>[];
    final services = servicesOf(msgs);
    final days = perDay(msgs, 14);
    return Scaffold(
      backgroundColor: C.bg,
      body: Stack(children: [
        Positioned(
          left: -80,
          right: -80,
          top: -120,
          height: 520,
          child: DecoratedBox(decoration: BoxDecoration(gradient: RadialGradient(colors: [glow.first.withValues(alpha: .35), glow.last.withValues(alpha: 0)]))),
        ),
        ListView(
          physics: const BouncingScrollPhysics(),
          padding: EdgeInsets.fromLTRB(20, top + 8, 20, 40 + MediaQuery.paddingOf(context).bottom),
          children: [
            Row(children: [
              Press(
                onTap: () => Navigator.pop(context),
                child: Container(width: 44, height: 44, decoration: const BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
              ),
              const Spacer(),
              if (l.status == 'HELD')
                _pill(L('已到期 · 保留中', 'Expired · on hold'), const Color(0xFFD97706))
              else if (l.active && l.daysLeft <= 7)
                _pill(L('接收中 · ${l.daysLeft} 天后到期', 'Receiving · expires in ${l.daysLeft} days'), C.red)
              else if (l.active)
                _pill(L('接收中', 'Receiving'), C.green),
            ]),
            const SizedBox(height: 18),
            Center(
              child: GestureDetector(
                onTap: () {
                  Clipboard.setData(ClipboardData(text: l.number));
                  HapticFeedback.mediumImpact();
                  Island.copied(formatNational(l.national));
                },
                child: Hero(
                  tag: 'card-${l.id}',
                  flightShuttleBuilder: cardFlight,
                  child: ValueListenableBuilder<Offset>(
                    valueListenable: Tilt.notifier,
                    builder: (_, t, _) => NumberCard(eager: true, width: cardW, tilt: t, face: CardFace(national: l.national, area: l.area, skin: skin, name: state.titleOf(l), days: l.active ? l.daysLeft : null, services: state.servicesFor(l), issued: l.startedAt.toLocal())),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 22),
            // The heading is the user's own name for the number if they gave one, otherwise the number itself
            // (a generated name would be the biggest text on the page and say nothing).
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              child: Row(children: [
                Flexible(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: Alignment.centerLeft,
                    child: Text(state.nickname(l) ?? '+1 ${formatNational(l.national)}', style: ts(24, w: FontWeight.w800, ls: -.4)),
                  ),
                ),
                const SizedBox(width: 4),
                Press(
                  onTap: () => _rename(context, l),
                  child: SizedBox(
                    height: 44,
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      const Icon(Icons.edit_rounded, size: 16, color: C.muted),
                      if (state.nickname(l) == null) ...[const SizedBox(width: 4), Text(L('起名', 'Name'), style: ts(13, w: FontWeight.w700, c: C.muted))],
                      const SizedBox(width: 8),
                    ]),
                  ),
                ),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              child: Text(
                [
                  if (state.nickname(l) != null) '+1 ${formatNational(l.national)}',
                  areaInfo(l.area).kind == CityKind.generic ? L('区号 ${l.area}', 'Area code ${l.area}') : L('${areaInfo(l.area).city} · 区号 ${l.area}', '${areaInfo(l.area).city} · area code ${l.area}'),
                ].join(' · '),
                style: ts(14, w: FontWeight.w500, c: C.muted),
              ),
            ),
            const SizedBox(height: 18),
            Row(children: [
              _action(Icons.content_copy_rounded, L('复制号码', 'Copy number'), () {
                Clipboard.setData(ClipboardData(text: l.number));
                HapticFeedback.mediumImpact();
                Island.copied(formatNational(l.national));
              }),
              const SizedBox(width: 10),
              // Opens here instead of jumping to the inbox: leaving the page meant system back then quit the app.
              _action(Icons.forum_rounded, msgs.isEmpty ? L('短信 · 0', 'SMS · 0') : L('短信 · ${msgs.length}', 'SMS · ${msgs.length}'), () {
                showMessagesSheet(context, title: L('全部短信', 'All messages'), subtitle: '+1 ${formatNational(l.national)}', msgs: msgs, filterable: true,
                    hasOlder: () => state.hasOlder(l), loadOlder: () => state.loadOlder(l));
              }),
              const SizedBox(width: 10),
              _action(Icons.palette_rounded, L('换卡面', 'Card face'), () => showSkinSheet(context, state, l)),
            ]),
            const SizedBox(height: 28),
            _validity(context, l, unused: services.isEmpty),
            // When nothing is bound, the validity card already says so (and what it means for renewing).
            if (services.isNotEmpty || !(l.renewable || l.status == 'HELD')) ...[
              const SizedBox(height: 28),
              _head(L('绑定过的服务', 'Services using it'), services.isEmpty ? null : L('${services.length} 个', '${services.length}')),
              const SizedBox(height: 4),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: Text(
                  services.isEmpty ? L('这个号码还没有收到过验证码。', 'This number hasn\'t received any codes yet.') : L('这些服务给这个号码发过验证码。号码到期前，记得在这些账号里换绑。', 'These services sent codes to this number. Before it expires, switch those accounts to another number.'),
                  style: ts(13, w: FontWeight.w500, c: C.muted, h: 1.5),
                ),
              ),
            ],
            if (services.isNotEmpty) ...[
              const SizedBox(height: 12),
              Container(
                decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
                child: Column(children: [
                  for (var i = 0; i < services.length; i++) ...[
                    if (i > 0) const Padding(padding: EdgeInsets.only(left: 64), child: Divider(height: 1, thickness: 1, color: Color(0x0F000000))),
                    Press(
                      scale: .98,
                      onTap: () => showMessagesSheet(context, title: services[i].who.label, subtitle: L('发到 ${formatNational(l.national)} 的 ${services[i].msgs.length} 条验证码', '${services[i].msgs.length} codes sent to ${formatNational(l.national)}'), msgs: services[i].msgs),
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
                        child: Row(children: [
                          Ava.of(services[i].who, size: 36),
                          const SizedBox(width: 14),
                          Expanded(
                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Text(services[i].who.label, style: ts(15, w: FontWeight.w700)),
                              Text(L('最近 ${ago(services[i].last.toLocal())}', 'Last ${ago(services[i].last.toLocal())}'), style: ts(12.5, w: FontWeight.w500, c: C.muted)),
                            ]),
                          ),
                          Text(L('${services[i].msgs.length} 次', '${services[i].msgs.length}×'), style: ts(13.5, w: FontWeight.w600, c: C.muted)),
                          const Icon(Icons.chevron_right_rounded, size: 22, color: C.muted),
                        ]),
                      ),
                    ),
                  ],
                ]),
              ),
            ],
            // An empty chart says nothing the line above doesn't.
            if (days.any((d) => d > 0)) ...[
              const SizedBox(height: 28),
              _head(L('近 14 天收到', 'Received, last 14 days'), L('${days.fold<int>(0, (a, b) => a + b)} 条', '${days.fold<int>(0, (a, b) => a + b)}')),
              const SizedBox(height: 12),
              _activity(days),
            ],
          ],
        ),
        const TopScrim(),
      ]),
    );
  }

  Widget _pill(String t, Color c) => Container(
        height: 32,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(99)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 7, height: 7, decoration: BoxDecoration(color: c, shape: BoxShape.circle)),
          const SizedBox(width: 7),
          Text(t, style: ts(12.5, w: FontWeight.w700)),
        ]),
      );

  Widget _head(String t, String? trailing) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Row(children: [
          Text(t, style: ts(15, w: FontWeight.w800)),
          const Spacer(),
          if (trailing != null) Text(trailing, style: ts(13, w: FontWeight.w500, c: C.muted)),
        ]),
      );

  Widget _action(IconData icon, String label, VoidCallback onTap) => Expanded(
        child: Press(
          onTap: onTap,
          child: Container(
            height: 72,
            decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(20)),
            child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(icon, size: 22),
              const SizedBox(height: 6),
              Text(label, style: ts(12.5, w: FontWeight.w700)),
            ]),
          ),
        ),
      );

  /// [unused]: no service has ever sent this number a code, so letting it lapse costs nothing — say so, and don't
  /// make 续费 the loudest thing on the page.
  Widget _validity(BuildContext ctx, Lease l, {required bool unused}) {
    final warn = l.active && l.daysLeft <= 7 && !unused;
    final frac = l.active ? (l.daysLeft / math.max(30, l.spanDays)).clamp(0.0, 1.0) : 0.0;
    final c = l.status == 'HELD' ? const Color(0xFFD97706) : (warn ? C.red : C.ink);
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text(l.active ? '${l.daysLeft}' : '0', style: ts(36, w: FontWeight.w800, c: c, ls: -1, h: 1)),
          const SizedBox(width: 6),
          Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(l.active ? L('天后到期', 'days left') : L('天 · 已到期', 'days · expired'), style: ts(14, w: FontWeight.w600, c: C.muted))),
          const Spacer(),
          if (l.renewable || l.status == 'HELD')
            Press(
              onTap: () => showRenewSheet(ctx, state, l),
              child: Container(
                height: 40,
                padding: const EdgeInsets.symmetric(horizontal: 18),
                alignment: Alignment.center,
                decoration: BoxDecoration(color: warn || l.status == 'HELD' ? C.ink : const Color(0x0F000000), borderRadius: BorderRadius.circular(99)),
                child: Text(L('续费', 'Renew'), style: ts(14, w: FontWeight.w800, c: warn || l.status == 'HELD' ? Colors.white : C.ink)),
              ),
            ),
        ]),
        const SizedBox(height: 14),
        TweenAnimationBuilder<double>(
          tween: Tween(begin: 0, end: frac),
          duration: const Duration(milliseconds: 900),
          curve: M.ease,
          builder: (_, v, _) => Container(
            height: 8,
            decoration: BoxDecoration(color: const Color(0x12000000), borderRadius: BorderRadius.circular(4)),
            alignment: Alignment.centerLeft,
            child: FractionallySizedBox(widthFactor: math.max(v, .02), child: Container(decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(4)))),
          ),
        ),
        const SizedBox(height: 10),
        Row(children: [
          Text(L('起 ${l.startedAt.toLocal().month}/${l.startedAt.toLocal().day}', 'Since ${l.startedAt.toLocal().month}/${l.startedAt.toLocal().day}'), style: ts(12, w: FontWeight.w500, c: C.muted)),
          const Spacer(),
          Text(l.status == 'HELD' ? L('保留到 ${fullDate(l.holdUntil.toLocal())}', 'Held until ${fullDate(l.holdUntil.toLocal())}') : L('到期 ${fullDate(l.expiresAt.toLocal())}', 'Expires ${fullDate(l.expiresAt.toLocal())}'), style: ts(12, w: FontWeight.w500, c: C.muted)),
        ]),
        if (unused && (l.renewable || l.status == 'HELD')) ...[
          const SizedBox(height: 12),
          Text(L('还没有服务给这个号码发过验证码，不续也不会影响你的账号。', 'No service has sent this number a code yet, so letting it expire won\'t affect any account.'), style: ts(12.5, w: FontWeight.w500, c: C.muted, h: 1.5)),
        ],
      ]),
    );
  }

  Widget _activity(List<int> days) {
    final maxV = math.max(1, days.reduce(math.max));
    return Container(
      height: 130,
      padding: const EdgeInsets.fromLTRB(14, 16, 14, 10),
      decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
      child: Column(children: [
        Expanded(
          child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            for (var k = 0; k < days.length; k++)
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 3),
                  child: Column(mainAxisAlignment: MainAxisAlignment.end, children: [
                    if (days[k] > 0) Text('${days[k]}', style: ts(10, w: FontWeight.w700, c: k == days.length - 1 ? C.ink : C.muted)),
                    const SizedBox(height: 3),
                    Flexible(
                      child: TweenAnimationBuilder<double>(
                        tween: Tween(begin: 0, end: days[k] == 0 ? .04 : days[k] / maxV),
                        duration: Duration(milliseconds: 600 + k * 40),
                        curve: M.spring,
                        builder: (_, v, _) => FractionallySizedBox(
                          heightFactor: v.clamp(0.0, 1.0),
                          child: Container(decoration: BoxDecoration(color: k == days.length - 1 ? C.ink : const Color(0x29000000), borderRadius: BorderRadius.circular(4))),
                        ),
                      ),
                    ),
                  ]),
                ),
              ),
          ]),
        ),
        const SizedBox(height: 6),
        Row(children: [Text(L('14 天前', '14 days ago'), style: ts(11, w: FontWeight.w500, c: C.muted)), const Spacer(), Text(L('今天', 'Today'), style: ts(11, w: FontWeight.w500, c: C.muted))]),
      ]),
    );
  }

  Future<void> _rename(BuildContext context, Lease l) async {
    final ctl = TextEditingController(text: state.nickname(l) ?? '');
    final v = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: C.sheet,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(28)),
        title: Text(L('给号码起个名字', 'Name this number'), style: ts(18, w: FontWeight.w800)),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(L('比如「注册 OpenAI 用」。只保存在这台手机上。', 'For example "OpenAI sign-up". Saved on this phone only.'), style: ts(13, w: FontWeight.w500, c: C.muted, h: 1.5)),
          const SizedBox(height: 12),
          TextField(
            controller: ctl,
            autofocus: true,
            maxLength: 12,
            style: ts(16, w: FontWeight.w600),
            decoration: InputDecoration(
              hintText: state.titleOf(l),
              filled: true,
              fillColor: const Color(0x0A000000),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
            ),
            onSubmitted: (t) => Navigator.pop(ctx, t),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, ''), child: Text(L('恢复默认', 'Reset'), style: ts(14, c: C.muted))),
          TextButton(onPressed: () => Navigator.pop(ctx, ctl.text), child: Text(L('保存', 'Save'), style: ts(14, w: FontWeight.w800))),
        ],
      ),
    );
    if (v != null) state.setNickname(l, v);
  }
}
