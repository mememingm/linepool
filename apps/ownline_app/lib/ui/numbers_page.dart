import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'island.dart';
import 'messages_sheet.dart';
import 'number_card.dart';
import 'paint/skins.dart';
import 'renew_sheet.dart';
import 'skin_sheet.dart';
import 'campaigns.dart';
import 'logo_refresh.dart';
import 'morph.dart';
import 'zoom_route.dart';
import 'widgets.dart';
import '../core/i18n.dart';
import '../core/track.dart';

bool _needsAttention(Lease l) => l.status == 'HELD' || (l.active && l.daysLeft <= 7);

/// Copies the number and starts its wait; the confirmation follows only a successful clipboard write.
Future<void> _copyNumber(AppState state, Lease l, {String from = 'numbers'}) async {
  if (!await state.copyNumber(l, from: from)) return;
  HapticFeedback.mediumImpact();
  Island.copied(formatNational(l.national));
}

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
    if (all.isEmpty) return !state.leasesLoaded ? _loading(top) : _empty(top);
    final attention = all.where(_needsAttention).toList()..sort((a, b) => a.daysLeft.compareTo(b.daysLeft));
    final rest = all.where((l) => !_needsAttention(l)).toList()..sort((a, b) => a.daysLeft.compareTo(b.daysLeft));
    final held = all.where((l) => l.status == 'HELD').length;
    final soon = all.where((l) => l.active && l.daysLeft <= 7).length;
    final active = all.where((l) => l.active).length;
    return LogoRefresh(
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
          _title(L('需要处理', 'Needs attention')),
          const SizedBox(height: 10),
          _group(context, attention, 0),
        ],
        if (rest.isNotEmpty) ...[
          const SizedBox(height: 28),
          _title(attention.isEmpty ? L('全部号码', 'All numbers') : L('使用中', 'Active')),
          const SizedBox(height: 10),
          _group(context, rest, attention.length),
        ],
      ],
    ),
    );
  }

  Widget _loading(double top) {
    final err = !state.isSyncing ? state.error : null;
    return SizedBox.expand(
      child: Padding(
        padding: EdgeInsets.fromLTRB(24, top + 12, 24, 140),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.center, children: [
          if (err != null) ...[
            Icon(Icons.cloud_off_rounded, size: 38, color: C.muted),
            const SizedBox(height: 14),
            Text(L('暂时无法同步号码', 'Couldn\'t load numbers'), style: ts(18, w: FontWeight.w800)),
            const SizedBox(height: 6),
            Text(err, textAlign: TextAlign.center, style: ts(13.5, w: FontWeight.w500, c: C.muted, h: 1.5)),
            const SizedBox(height: 20),
            Press(
              onTap: () => state.refresh(),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 26, vertical: 14),
                decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
                child: Text(L('重新加载', 'Retry'), style: ts(15, w: FontWeight.w800, c: C.onInk)),
              ),
            ),
          ] else ...[
            SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.2, color: C.muted)),
            const SizedBox(height: 14),
            Text(L('正在同步号码…', 'Syncing numbers…'), style: ts(15, w: FontWeight.w600, c: C.muted)),
          ],
        ]),
      ),
    );
  }

  /// No numbers at all: say so once and offer the one way forward.
  // Full width, or the tab gives a loose box, the column shrinks to its longest line and sits off to the left.
  Widget _empty(double top) => SizedBox.expand(
        child: Padding(
        padding: EdgeInsets.fromLTRB(24, top + 12, 24, 140),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.center, children: [
          Icon(Icons.credit_card_off_rounded, size: 44, color: C.muted),
          const SizedBox(height: 16),
          Text(L('还没有号码', 'No numbers yet'), style: ts(20, w: FontWeight.w800)),
          const SizedBox(height: 6),
          Text(L('开卡后，号码和到期时间都在这里。', 'Once you get a number, it and its expiry show up here.'), textAlign: TextAlign.center, style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.5)),
          const SizedBox(height: 20),
          Press(
            onTap: onBuy,
            child: Container(padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 15), decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('去开卡', 'Get a number'), style: ts(15, w: FontWeight.w800, c: C.onInk))),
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
        _stat('$held', L('已到期保留', 'Expired, on hold'), held > 0 ? C.amber : C.ink),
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

  Widget _title(String t) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Text(t, style: ts(15)),
      );

  Widget _group(BuildContext context, List<Lease> list, int offset) => Container(
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
        child: Column(children: [
          for (var i = 0; i < list.length; i++) ...[
            if (i > 0) Padding(padding: EdgeInsets.only(left: 14), child: Divider(height: 1, thickness: 1, color: C.hair)),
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
    var (label, color) = switch (l.status) {
      'ACTIVE' => (l.daysLeft <= 7 ? L('${l.daysLeft} 天后到期', 'Expires in ${l.daysLeft} days') : L('${l.daysLeft} 天', '${l.daysLeft} days'), l.daysLeft <= 7 ? C.red : C.muted),
      'HELD' => (L('保留到 ${l.holdUntil.toLocal().month}/${l.holdUntil.toLocal().day}', 'Held until ${l.holdUntil.toLocal().month}/${l.holdUntil.toLocal().day}'), C.amber),
      _ => (L('已释放', 'Released'), C.muted),
    };
    // Quota trouble outranks the days: a number with no quota left receives nothing.
    final q = l.status == 'RELEASED' ? null : l.quota;
    if (q != null && q.known && (q.exhausted || q.low)) {
      (label, color) = q.exhausted ? (L('短信额度用完了', 'SMS quota used up'), C.red) : (L('$label · 额度剩 ${q.remaining} 条', '$label · ${q.remaining} SMS left'), color == C.red ? C.red : C.amber);
    }
    final warn = color != C.muted;
    // People tell numbers apart by what they used them for, so the services lead the second line.
    final services = state.servicesFor(l);
    // Nothing said when no service has used it yet (2026-11-24: "没收过验证码" on every new number was noise).
    final usage = services.isEmpty
        ? null
        : services.map((s) => s.who.label).take(3).join(L('、', ', ')) + (services.length > 3 ? L(' 等 ${services.length} 个', ' and ${services.length - 3} more') : '');
    final nick = state.nickname(l);
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: Duration(milliseconds: 420 + math.min(index, 8) * 60),
      curve: M.spring,
      builder: (_, v, child) => Opacity(opacity: v.clamp(0.0, 1.0), child: Transform.translate(offset: Offset(0, (1 - v) * 18), child: child)),
      child: Press(
        scale: .98,
        onDown: () => prebakeCard(CardFace(national: l.national, area: l.area, skin: state.skinOf(l), name: '', days: null, services: services, issued: l.startedAt.toLocal()), detailCardWidth(context)),
        onTap: onOpen,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  // Shrinks instead of running into the days label when the system font is large.
                  Text(formatNational(l.national), maxLines: 1, softWrap: false, style: ts(17, ls: .2).copyWith(fontFeatures: const [FontFeature.tabularFigures()])),
                  if (nick != null) ...[
                    const SizedBox(width: 8),
                    Expanded(child: Text(nick, maxLines: 1, style: ts(13, w: FontWeight.w500, c: C.muted), overflow: TextOverflow.ellipsis)),
                  ],
                ]),
                const SizedBox(height: 4),
                Text.rich(
                  TextSpan(children: [
                    TextSpan(text: label, style: ts(13, w: warn ? FontWeight.w700 : FontWeight.w500, c: color)),
                    if (usage != null) TextSpan(text: '  ·  $usage', style: ts(13, w: FontWeight.w500, c: C.muted)),
                  ]),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ]),
            ),
            const SizedBox(width: 4),
            // Copying the number is the first step of using it, so it sits on the row; the rest of the row opens it.
            Press(
              onTap: () => _copyNumber(state, l),
              child: SizedBox(width: 44, height: 44, child: Icon(Icons.content_copy_rounded, size: 18, color: C.muted)),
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

/// How wide a number's own page draws its card.
double detailCardWidth(BuildContext context) => math.min(MediaQuery.sizeOf(context).width - 56, 400.0);

Future<void> openNumber(BuildContext context, AppState s, Lease l, ValueChanged<Lease> onOpenInbox) async {
  Track.event('number_detail_open', {'lease_id': l.id});
  HapticFeedback.selectionClick();
  // The row started drawing this card when the finger landed; give it a moment to finish so the zoom never draws it.
  try {
    await prebakeCard(CardFace(national: l.national, area: l.area, skin: s.skinOf(l), name: '', days: null, services: s.servicesFor(l), issued: l.startedAt.toLocal()), detailCardWidth(context))
        .timeout(const Duration(milliseconds: 250));
  } catch (_) {}
  if (!context.mounted) return;
  // The row grows into the page (zoom_route.dart), the way the other pages open.
  Navigator.of(context).push(ZoomRoute<void>(builder: (_) => NumberDetailPage(state: s, leaseId: l.id, onOpenInbox: onOpenInbox)));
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
          if (found.isEmpty) return Scaffold(backgroundColor: C.bg);
          return _detail(context, found.first);
        },
      );

  Widget _detail(BuildContext context, Lease l) {
    final top = MediaQuery.paddingOf(context).top;
    final cardW = detailCardWidth(context);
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
                child: Container(width: 44, height: 44, decoration: BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
              ),
              const Spacer(),
              if (l.status == 'HELD')
                _pill(L('已到期 · 保留中', 'Expired · on hold'), C.amber)
              else if (l.active)
                _pill(L('接收中', 'Receiving'), C.green),
            ]),
            const SizedBox(height: 18),
            Center(
              child: GestureDetector(
                onTap: () => _copyNumber(state, l, from: 'detail'),
                child: Hero(
                  tag: 'card-${l.id}',
                  flightShuttleBuilder: cardFlight,
                  child: NumberCard(eager: true, width: cardW, face: CardFace(national: l.national, area: l.area, skin: skin, name: state.titleOf(l), days: l.active ? l.daysLeft : null, services: state.servicesFor(l), issued: l.startedAt.toLocal())),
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
                Press(onTap: () => _rename(context, l), child: _nameButton(l)),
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
              _action(Icons.content_copy_rounded, L('复制号码', 'Copy number'), () => _copyNumber(state, l, from: 'detail')),
              const SizedBox(width: 10),
              // Opens here instead of jumping to the inbox: leaving the page meant system back then quit the app.
              _action(Icons.forum_rounded, msgs.isEmpty ? L('短信 · 0', 'SMS · 0') : L('短信 · ${msgs.length}', 'SMS · ${msgs.length}'), () {
                showMessagesSheet(context, state: state, lease: l, title: L('全部短信', 'All messages'),
                    subtitle: '+1 ${formatNational(l.national)}', filterable: true);
              }),
              const SizedBox(width: 10),
              _action(Icons.palette_rounded, L('换卡面', 'Card face'), () => showSkinSheet(context, state, l)),
            ]),
            const SizedBox(height: 28),
            _validity(context, l, unused: services.isEmpty),
            if (l.status != 'RELEASED') ...[
              const SizedBox(height: 12),
              _QuotaCard(state: state, lease: l),
            ],
            // Nothing bound: the validity card already says so.
            if (services.isNotEmpty) ...[
              const SizedBox(height: 28),
              _head(L('绑定过的服务', 'Services using it'), L('到期前记得换绑', 'Rebind before it ends')),
              const SizedBox(height: 12),
              Container(
                decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
                child: Column(children: [
                  for (var i = 0; i < services.length; i++) ...[
                    if (i > 0) Padding(padding: EdgeInsets.only(left: 64), child: Divider(height: 1, thickness: 1, color: C.hair)),
                    Press(
                      scale: .98,
                      onTap: () {
                        final service = services[i];
                        final label = service.who.label;
                        showMessagesSheet(context, state: state, lease: l, title: label,
                          subtitle: L('发到 ${formatNational(l.national)} 的 ${service.msgs.length} 条验证码', '${service.msgs.length} codes sent to ${formatNational(l.national)}'),
                          select: (all) => all.where((m) => m.code != null && m.who.label == label).toList());
                      },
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
                          Icon(Icons.chevron_right_rounded, size: 22, color: C.muted),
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
              Icon(icon, size: 22, color: C.ink),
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
    final c = l.status == 'HELD' ? C.amber : (warn ? C.red : C.ink);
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
                decoration: BoxDecoration(color: warn || l.status == 'HELD' ? C.ink : C.hair, borderRadius: BorderRadius.circular(99)),
                child: Text(L('续费', 'Renew'), style: ts(14, w: FontWeight.w800, c: warn || l.status == 'HELD' ? C.onInk : C.ink)),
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
          Text(L('没收过验证码，不续不影响', 'No codes yet — fine to let it go'), style: ts(13, w: FontWeight.w500, c: C.muted)),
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

  Widget _nameButton(Lease l) => SizedBox(
        height: 44,
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.edit_rounded, size: 16, color: C.muted),
          if (state.nickname(l) == null) ...[const SizedBox(width: 4), Text(L('起名', 'Name'), style: ts(13, w: FontWeight.w500, c: C.muted))],
          const SizedBox(width: 8),
        ]),
      );

  /// The pencil grows into a one-field card (see morph.dart). Only saved on this phone.
  Future<void> _rename(BuildContext context, Lease l) async {
    final ctl = TextEditingController(text: state.nickname(l) ?? '');
    final v = await showMorph<String>(
      context,
      closed: _nameButton(l),
      size: const Size(300, 132),
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          TextField(
            controller: ctl,
            autofocus: true,
            maxLength: 12,
            style: ts(15, w: FontWeight.w500),
            decoration: InputDecoration(
              hintText: L('给号码起个名字', 'Name this number'),
              hintStyle: ts(15, w: FontWeight.w500, c: C.muted),
              counterText: '',
              isDense: true,
              filled: true,
              fillColor: C.hair,
              contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
            ),
            onSubmitted: (t) => Navigator.pop(ctx, t),
          ),
          const Spacer(),
          Row(children: [
            if (state.nickname(l) != null) TextButton(onPressed: () => Navigator.pop(ctx, ''), child: Text(L('恢复默认', 'Reset'), style: ts(13, w: FontWeight.w500, c: C.muted))),
            const Spacer(),
            TextButton(onPressed: () => Navigator.pop(ctx, ctl.text), child: Text(L('保存', 'Save'), style: ts(15))),
          ]),
        ]),
      ),
    );
    if (v != null) state.setNickname(l, v);
  }
}

/// SMS quota, as on the web's number page: what is left of the carrier's count, when it last synced, and a button
/// that asks the carrier again (the server allows one check per number every 30 seconds).
class _QuotaCard extends StatefulWidget {
  const _QuotaCard({required this.state, required this.lease});
  final AppState state;
  final Lease lease;
  @override
  State<_QuotaCard> createState() => _QuotaCardState();
}

class _QuotaCardState extends State<_QuotaCard> {
  bool _busy = false;
  String? _note;

  Future<void> _check() async {
    HapticFeedback.selectionClick();
    setState(() {
      _busy = true;
      _note = null;
    });
    String note;
    try {
      final r = await widget.state.api.refreshQuota(widget.lease.id);
      Track.event('quota_refresh', {'lease_id': widget.lease.id, 'status': r.toLowerCase()});
      note = switch (r) {
        'UPDATED' => L('已更新为最新额度', 'Quota updated'),
        'TOO_SOON' => L('刚查过，30 秒后可以再查', 'Just checked — try again in 30 s'),
        _ => L('运营商还没有返回这个号码的额度，稍后再试', 'No quota reported for this number yet — try later'),
      };
      await widget.state.refresh();
    } catch (e) {
      note = errorText(e);
    }
    if (mounted) {
      setState(() {
        _busy = false;
        _note = note;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final q = widget.lease.quota;
    final known = q != null && q.known;
    final c = !known ? C.muted : q.exhausted ? C.red : q.low ? C.amber : C.ink;
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          if (known) ...[
            Text('${q.remaining}', style: ts(36, w: FontWeight.w800, c: c, ls: -1, h: 1)),
            const SizedBox(width: 6),
            Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(L('/ ${q.total} 条短信额度', '/ ${q.total} SMS left'), style: ts(14, w: FontWeight.w600, c: C.muted))),
          ] else
            Text(L('短信额度暂时查不到', 'SMS quota unavailable'), style: ts(16, w: FontWeight.w800)),
          const Spacer(),
          Press(
            onTap: _busy ? null : _check,
            child: Container(
              height: 40,
              padding: const EdgeInsets.symmetric(horizontal: 16),
              alignment: Alignment.center,
              decoration: BoxDecoration(color: C.hair, borderRadius: BorderRadius.circular(99)),
              child: Text(_busy ? L('查询中…', 'Checking…') : L('查询额度', 'Check'), style: ts(14, w: FontWeight.w800)),
            ),
          ),
        ]),
        if (known) ...[
          const SizedBox(height: 14),
          TweenAnimationBuilder<double>(
            tween: Tween(begin: 0, end: q.share),
            duration: const Duration(milliseconds: 900),
            curve: M.ease,
            builder: (_, v, _) => Container(
              height: 8,
              decoration: BoxDecoration(color: const Color(0x12000000), borderRadius: BorderRadius.circular(4)),
              alignment: Alignment.centerLeft,
              child: FractionallySizedBox(widthFactor: math.max(v, .02), child: Container(decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(4)))),
            ),
          ),
        ],
        const SizedBox(height: 10),
        Text(
          _note ??
              (known && q.exhausted
                  ? L('额度用完了，号码收不到新短信，只会收到运营商的提示', 'Quota used up — no new messages except carrier notices')
                  : known && q.low
                      ? L('额度不多了', 'Running low')
                      : q?.updatedAt != null
                          ? L('运营商计数，${ago(q!.updatedAt!.toLocal())}更新', 'Counted by the carrier, updated ${ago(q.updatedAt!.toLocal())}')
                          : L('额度由运营商计数，定期同步', 'Counted by the carrier, synced periodically')),
          style: ts(12.5, w: FontWeight.w500, c: known && (q.exhausted || q.low) && _note == null ? c : C.muted, h: 1.4),
        ),
      ]),
    );
  }
}
