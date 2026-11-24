import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/i18n.dart';
import '../core/models.dart';
import '../ui/number_card.dart';
import '../ui/paint/logo.dart';
import 'copy_number.dart';
import 'kit.dart';
import 'numbers.dart';
import 'renew_sheet.dart';
import 'tokens.dart';

/// Opening a number prints its receipt: a slot appears at the top and the receipt feeds out of it (a few soft ticks
/// while it prints); going back draws it back in. (Reference: the user's "Run Receipt" clip, adapted.)
Route<void> receiptRoute(AppState s, String leaseId) => PageRouteBuilder<void>(
      transitionDuration: Mo.ritual,
      reverseTransitionDuration: Mo.accent,
      pageBuilder: (_, a, _) => _ReceiptPage(state: s, leaseId: leaseId, anim: a),
      transitionsBuilder: (_, a, _, child) => FadeTransition(opacity: CurvedAnimation(parent: a, curve: const Interval(0, .2)), child: child),
    );

class _ReceiptPage extends StatefulWidget {
  const _ReceiptPage({required this.state, required this.leaseId, required this.anim});
  final AppState state;
  final String leaseId;
  final Animation<double> anim;
  @override
  State<_ReceiptPage> createState() => _ReceiptPageState();
}

class _ReceiptPageState extends State<_ReceiptPage> {
  static const _ticks = [.32, .46, .6, .74, .88];
  int _tick = 0;

  @override
  void initState() {
    super.initState();
    widget.anim.addListener(_onPrint);
  }

  @override
  void dispose() {
    widget.anim.removeListener(_onPrint);
    super.dispose();
  }

  /// Soft ticks while printing (not while it is drawn back in).
  void _onPrint() {
    if (widget.anim.status != AnimationStatus.forward) return;
    while (_tick < _ticks.length && widget.anim.value >= _ticks[_tick]) {
      _tick++;
      HapticFeedback.selectionClick();
    }
  }

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    final s = widget.state;
    final slotTop = pad.top + S.x3;
    return Scaffold(
      backgroundColor: V.bg,
      body: ListenableBuilder(
        listenable: s,
        builder: (context, _) {
          final found = s.leases.where((x) => x.id == widget.leaseId);
          if (found.isEmpty) return const SizedBox.shrink();
          final l = found.first;
          return Stack(children: [
            // The receipt, clipped at the slot so it seems to come out of it.
            Positioned(
              left: S.side + 4,
              right: S.side + 4,
              top: slotTop + 6,
              bottom: pad.bottom + 88,
              child: ClipRect(
                child: SingleChildScrollView(
                  physics: const BouncingScrollPhysics(),
                  child: AnimatedBuilder(
                    animation: widget.anim,
                    builder: (_, child) {
                      final t = const Interval(.12, 1, curve: Cubic(.25, .1, .25, 1)).transform(widget.anim.value);
                      return FractionalTranslation(translation: Offset(0, -(1 - t)), child: child);
                    },
                    child: _Receipt(state: s, l: l),
                  ),
                ),
              ),
            ),
            // The slot.
            Positioned(
              left: S.x3,
              right: S.x3,
              top: slotTop,
              height: 12,
              child: Container(decoration: BoxDecoration(color: V.ink, borderRadius: BorderRadius.circular(R.full))),
            ),
            Positioned(
              left: S.side,
              right: S.side,
              bottom: pad.bottom + S.x4,
              child: FadeTransition(
                opacity: CurvedAnimation(parent: widget.anim, curve: const Interval(.8, 1)),
                child: Row(children: [
                  SecondaryButton(L('返回', 'Back'), onTap: () => Navigator.pop(context)),
                  if (l.renewable) ...[
                    const SizedBox(width: S.x3),
                    Expanded(child: PrimaryButton(L('续费', 'Renew'), onTap: () => showRenewV2(context, s, l))),
                  ],
                ]),
              ),
            ),
          ]);
        },
      ),
    );
  }
}

class _Receipt extends StatelessWidget {
  const _Receipt({required this.state, required this.l});
  final AppState state;
  final Lease l;

  @override
  Widget build(BuildContext context) {
    final svc = state.servicesFor(l);
    final urgent = NumbersV2.urgent(l);
    const gap = SizedBox(height: S.x4);
    return ClipPath(
      clipper: _Zigzag(),
      child: Container(
        color: V.surface,
        padding: const EdgeInsets.fromLTRB(S.x6, S.x6, S.x6, S.x8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            CustomPaint(size: const Size.square(22), painter: LogoPainter()),
            const Spacer(),
            Text(L('收码回执', 'Number receipt'), style: T.cap.c(V.ink3)),
          ]),
          gap,
          const _Dashes(),
          gap,
          GestureDetector(
            onLongPress: () {
              Hx.snap();
              _showFace(context, state, l);
            },
            child: CopyNumber(l.number),
          ),
          const SizedBox(height: S.x1),
          Row(children: [
            Dot(l.active ? V.green : V.amber),
            const SizedBox(width: S.x2),
            Text('${l.active ? L('接收中', 'Receiving') : L('已过期', 'Expired')} · ${L('区号 ${l.area}', 'Area ${l.area}')}', style: T.cap),
          ]),
          gap,
          const _Dashes(),
          gap,
          _Expiry(l: l, urgent: urgent),
          gap,
          const _Dashes(),
          gap,
          Text(L('收过验证码的服务', 'Services that sent codes'), style: T.cap.c(V.ink3)),
          const SizedBox(height: S.x2),
          if (svc.isEmpty)
            Text(L('还没有服务给这个号码发过验证码，不续费也不会影响你的账号。', 'No service has sent this number a code yet — letting it go won\'t affect any account.'), style: T.cap)
          else
            for (final x in svc)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: S.x1),
                child: Row(children: [
                  Expanded(child: Text(x.who.label, style: T.body)),
                  Text(L('${x.msgs.length} 次 · ${ago(x.last.toLocal())}', '${x.msgs.length} · ${ago(x.last.toLocal())}'), style: T.cap.c(V.ink3)),
                ]),
              ),
          gap,
          const _Dashes(),
          Pressable(
            onTap: () => _rename(context, state, l),
            radius: R.sm,
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: S.x3),
              child: Row(children: [
                Expanded(child: Text(L('备注名', 'Name'), style: T.body)),
                Text(state.nickname(l) ?? L('未设置', 'None'), style: T.cap.c(V.ink3)),
                const SizedBox(width: S.x1),
                const VIcon(VI.right, size: 16, color: V.ink3),
              ]),
            ),
          ),
          const _Dashes(),
          gap,
          Center(child: Text('OWNLINE · ${fullDate(DateTime.now())}', style: T.cap.c(V.ink3))),
        ]),
      ),
    );
  }

  void _rename(BuildContext context, AppState s, Lease l) {
    final c = TextEditingController(text: s.nickname(l) ?? '');
    showVSheet<void>(
      context,
      title: L('备注名', 'Name'),
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(S.side, 0, S.side, S.x6 + MediaQuery.viewInsetsOf(ctx).bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(L('只存在这台手机上，比如「注册 OpenAI 用」。', 'Kept on this phone only, e.g. "for OpenAI".'), style: T.cap),
          const SizedBox(height: S.x3),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: S.x4),
            decoration: BoxDecoration(color: V.surface, borderRadius: BorderRadius.circular(R.md)),
            child: TextField(
              controller: c,
              autofocus: true,
              maxLength: 20,
              style: T.body,
              cursorColor: V.ink,
              decoration: InputDecoration(border: InputBorder.none, counterText: '', hintText: L('不填就显示区号', 'Empty shows the area code'), hintStyle: T.body.c(V.ink3)),
            ),
          ),
          const SizedBox(height: S.x4),
          PrimaryButton(L('保存', 'Save'), onTap: () {
            s.setNickname(l, c.text);
            Hx.select();
            Navigator.pop(ctx);
          }),
        ]),
      ),
    );
  }

  /// The hidden card face: rises from behind the number, leans with the finger, a tap puts it away.
  void _showFace(BuildContext context, AppState s, Lease l) {
    final w = (MediaQuery.sizeOf(context).width - S.side * 2).clamp(240.0, 360.0);
    final face = CardFace(national: l.national, area: l.area, skin: s.skinOf(l), name: s.titleOf(l), days: l.active ? l.daysLeft : 0, services: s.servicesFor(l));
    Navigator.of(context).push(PageRouteBuilder<void>(
      opaque: false,
      barrierDismissible: true,
      barrierColor: V.scrimDeep,
      transitionDuration: Mo.accent,
      reverseTransitionDuration: Mo.base,
      pageBuilder: (ctx, _, _) => _FaceStage(face: face, width: w),
      transitionsBuilder: (_, a, _, child) {
        final t = CurvedAnimation(parent: a, curve: Mo.spring, reverseCurve: Mo.out);
        return FadeTransition(
          opacity: CurvedAnimation(parent: a, curve: Mo.out),
          child: AnimatedBuilder(
            animation: t,
            builder: (_, c) => Transform.translate(offset: Offset(0, (1 - t.value) * 60), child: Transform.scale(scale: .9 + .1 * t.value, child: c)),
            child: child,
          ),
        );
      },
    ));
  }
}

/// A receipt's dashed rule.
class _Dashes extends StatelessWidget {
  const _Dashes();
  @override
  Widget build(BuildContext context) => CustomPaint(size: const Size(double.infinity, 1), painter: _DashPainter());
}

class _DashPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()
      ..color = V.rule
      ..strokeWidth = 1;
    for (var x = 0.0; x < size.width; x += 7) {
      canvas.drawLine(Offset(x, .5), Offset(x + 3.5, .5), p);
    }
  }

  @override
  bool shouldRepaint(_DashPainter o) => false;
}

/// Torn bottom edge.
class _Zigzag extends CustomClipper<Path> {
  @override
  Path getClip(Size size) {
    const w = 10.0, h = 6.0;
    final p = Path()
      ..moveTo(0, 0)
      ..lineTo(size.width, 0)
      ..lineTo(size.width, size.height - h);
    var x = size.width;
    var down = true;
    while (x > 0) {
      x -= w / 2;
      p.lineTo(x.clamp(0.0, size.width), down ? size.height : size.height - h);
      down = !down;
    }
    p.close();
    return p;
  }

  @override
  bool shouldReclip(_Zigzag o) => false;
}

class _FaceStage extends StatefulWidget {
  const _FaceStage({required this.face, required this.width});
  final CardFace face;
  final double width;
  @override
  State<_FaceStage> createState() => _FaceStageState();
}

class _FaceStageState extends State<_FaceStage> {
  Offset _tilt = Offset.zero;
  @override
  Widget build(BuildContext context) => GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => Navigator.pop(context),
        onPanUpdate: (d) => setState(() => _tilt = Offset((_tilt.dx + d.delta.dx / 300).clamp(-.35, .35), (_tilt.dy + d.delta.dy / 300).clamp(-.35, .35))),
        onPanEnd: (_) => setState(() => _tilt = Offset.zero),
        child: Center(
          child: TweenAnimationBuilder<Offset>(
            tween: Tween(end: _tilt),
            duration: Mo.base,
            curve: Mo.out,
            builder: (_, t, _) => Transform(
              alignment: Alignment.center,
              transform: Matrix4.identity()
                ..setEntry(3, 2, .0012)
                ..rotateY(t.dx)
                ..rotateX(-t.dy),
              child: NumberCard(face: widget.face, width: widget.width, tilt: t, eager: true),
            ),
          ),
        ),
      );
}

/// Days left as the one big number, and a thin bar of the paid period. After a renewal both run to their new values
/// (the bar grows back, the days count up) — the renewal's small reward.
class _Expiry extends StatelessWidget {
  const _Expiry({required this.l, required this.urgent});
  final Lease l;
  final bool urgent;
  @override
  Widget build(BuildContext context) {
    final days = l.active ? l.daysLeft.toDouble() : 0.0;
    final frac = l.active ? (l.expiresAt.difference(DateTime.now()).inMinutes / (l.spanDays * 1440)).clamp(0.0, 1.0) : 0.0;
    final tone = urgent ? V.amber : V.ink;
    return TweenAnimationBuilder<double>(
      tween: Tween(end: days),
      duration: Mo.count,
      curve: Mo.out,
      builder: (_, d, _) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (l.active)
          Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
            Text('${d.round()}', style: T.num.c(tone)),
            const SizedBox(width: S.x2),
            Text(L('天后到期', 'days left'), style: T.body.c(V.ink2)),
          ])
        else
          Text(L('已过期', 'Expired'), style: T.title.c(V.amber)),
        const SizedBox(height: S.x3),
        TweenAnimationBuilder<double>(
          tween: Tween(end: frac),
          duration: Mo.count,
          curve: Mo.out,
          builder: (_, f, _) => ClipRRect(
            borderRadius: BorderRadius.circular(R.full),
            child: SizedBox(
              height: 4,
              width: double.infinity,
              child: ColoredBox(
                color: V.line,
                child: Align(alignment: Alignment.centerLeft, child: FractionallySizedBox(widthFactor: f, heightFactor: 1, child: ColoredBox(color: tone))),
              ),
            ),
          ),
        ),
        const SizedBox(height: S.x2),
        Text(
          l.active
              ? L('起 ${l.startedAt.toLocal().month}/${l.startedAt.toLocal().day} · 到期 ${fullDate(l.expiresAt.toLocal())}', 'From ${monthName(l.startedAt.toLocal().month)} ${l.startedAt.toLocal().day} · until ${fullDate(l.expiresAt.toLocal())}')
              : L('保留到 ${fullDate(l.holdUntil.toLocal())}，之前续费号码还是你的', 'Held for you until ${fullDate(l.holdUntil.toLocal())} — renew before then to keep it'),
          style: T.cap.c(V.ink3),
        ),
      ]),
    );
  }
}
