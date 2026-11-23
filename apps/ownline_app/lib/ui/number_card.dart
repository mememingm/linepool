import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'paint/logo.dart';
import 'paint/layered_skins.dart';
import 'paint/skins.dart';
import 'widgets.dart';
import '../core/i18n.dart';

const cardRatio = 1.586;

/// What the card shows on its front.
class CardFace {
  const CardFace({required this.national, required this.area, required this.skin, required this.name, required this.days, this.badge, this.rollNumber = false, this.services = const [], this.issued});
  final List<ServiceStat> services;
  final DateTime? issued;
  final String national;
  final String area;
  final Skin skin;
  final String name;
  final int? days;
  final String? badge;
  final bool rollNumber;
}

/// Starts baking [face]'s illustration at [width] in the background, so swiping to it later costs nothing.
Future<void> prebakeCard(CardFace face, double width) => prebakeLayered(face.skin, Size(width, width / cardRatio), face.national, face.services);

/// The tactile number card: skin, chip, number; flips to show a code on its back.
class NumberCard extends StatelessWidget {
  const NumberCard({super.key, required this.face, this.tilt = Offset.zero, this.flipped = false, this.back, this.width = 340, this.eager = false});
  final CardFace face;
  /// Paint the illustrated face right away even if it is not baked yet (the pack reveal); elsewhere it is baked ahead.
  final bool eager;
  final Offset tilt;
  final bool flipped;
  final Widget? back;
  final double width;

  @override
  Widget build(BuildContext context) {
    final h = width / cardRatio;
    // Tilt and the flip repaint only the card, not the page around it.
    return RepaintBoundary(child: TweenAnimationBuilder<double>(
      tween: Tween(end: flipped ? math.pi : 0),
      duration: const Duration(milliseconds: 850),
      curve: M.spring,
      builder: (context, a, _) {
        final showBack = a > math.pi / 2;
        final m = Matrix4.identity()
          ..setEntry(3, 2, .0011)
          ..rotateX(-tilt.dy * .16)
          ..rotateY(a + tilt.dx * .22);
        return Transform(
          alignment: Alignment.center,
          transform: m,
          child: SizedBox(
            width: width,
            height: h,
            child: showBack ? Transform(alignment: Alignment.center, transform: Matrix4.rotationY(math.pi), child: _shell(back ?? const _PatternBack())) : _shell(_front(h)),
          ),
        );
      },
    ));
  }

  Widget _shell(Widget child) => DecoratedBox(
        decoration: BoxDecoration(borderRadius: BorderRadius.circular(width < 200 ? 10 : 24), boxShadow: width < 200
            // A thumbnail gets a shadow its own size; the big card's 34 px blur smeared below a 60 px row card.
            ? const [BoxShadow(color: Color(0x33000000), blurRadius: 6, offset: Offset(0, 3), spreadRadius: -2)]
            : const [
                BoxShadow(color: Color(0x40000000), blurRadius: 34, offset: Offset(0, 22), spreadRadius: -14),
                BoxShadow(color: Color(0x14000000), blurRadius: 10, offset: Offset(0, 4)),
              ]),
        child: ClipRRect(borderRadius: BorderRadius.circular(width < 200 ? 10 : 24), child: child),
      );

  Widget _front(double h) {
    final area = areaInfo(face.area);
    final ink = skinInk(face.skin);
    // Illustrated faces are busy; a shadow keeps light text readable wherever it lands. Unblurred on purpose: a blurred
    // text shadow costs an off-screen pass per line of text and doubled the frame time while swiping cards.
    final shadow = layeredSkins.contains(face.skin) && ink.computeLuminance() > .5 ? const [Shadow(color: Color(0x73000000), offset: Offset(0, 1)), Shadow(color: Color(0x33000000), offset: Offset(0, 2)), Shadow(color: Color(0x26000000), offset: Offset(0, -1))] : null;
    TextStyle sh(TextStyle t) => shadow == null ? t : t.copyWith(shadows: shadow);
    final numStyle = sh(ts(width * .062, w: FontWeight.w500, c: ink, f: face.skin == Skin.paper ? F.mono : F.disp, ls: .2));
    final numText = formatNational(face.national);
    if (width < 200) {
      // Thumbnail: just the material and the chip.
      return Stack(children: [
        Positioned.fill(child: CustomPaint(painter: SkinPainter(face.skin, area, tilt, national: face.national, areaCode: face.area, services: face.services, issued: face.issued, eager: eager))),
        if (!layeredSkins.contains(face.skin)) Positioned(left: width * .09, top: h * .3, child: Transform.scale(scale: width / 220, alignment: Alignment.topLeft, child: const _Chip())),
      ]);
    }
    return Stack(children: [
      Positioned.fill(child: CustomPaint(painter: SkinPainter(face.skin, area, tilt, national: face.national, areaCode: face.area, services: face.services, issued: face.issued, eager: eager))),
      if (face.skin == Skin.paper)
        Positioned(
          right: 18,
          bottom: h * .2,
          child: Transform.rotate(
            angle: -.14,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(border: Border.all(color: C.red, width: 2), borderRadius: BorderRadius.circular(4)),
              child: Text('OWNLINE', style: ts(11, w: FontWeight.w800, c: C.red, ls: 2.2)),
            ),
          ),
        ),
      Padding(
        padding: EdgeInsets.fromLTRB(width * .06, h * .085, width * .06, h * .08),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Text(face.name, style: sh(ts(14, w: FontWeight.w800, c: ink))),
            const Spacer(),
            if (face.badge != null)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
                decoration: BoxDecoration(color: const Color(0x2E000000), borderRadius: BorderRadius.circular(6)),
                child: Text(face.badge!, style: ts(10, w: FontWeight.w800, c: ink, ls: 1.4)),
              )
            else
              Text('${area.en} · ${face.area}', style: sh(ts(9.5, c: ink.withValues(alpha: .8), ls: 1.7))),
          ]),
          SizedBox(height: h * .09),
          if (!layeredSkins.contains(face.skin)) const _Chip(),
          const Spacer(),
          Row(children: [
            Text('+1  ', style: numStyle.copyWith(color: ink.withValues(alpha: .6))),
            face.rollNumber ? RollingText(numText, style: numStyle, delay: const Duration(milliseconds: 500)) : Text(numText, style: numStyle),
          ]),
          SizedBox(height: h * .07),
          Row(children: [
            const LiveDot(),
            const SizedBox(width: 7),
            Text(L('接收中', 'Receiving'), style: sh(ts(11.5, c: ink.withValues(alpha: .9)))),
            const Spacer(),
            if (face.days != null) Text(L('${face.days} 天', '${face.days} days'), style: sh(ts(11.5, c: ink.withValues(alpha: .9)))),
          ]),
        ]),
      ),
    ]);
  }
}

class _Chip extends StatelessWidget {
  const _Chip();
  @override
  Widget build(BuildContext context) => Container(
        width: 40,
        height: 30,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(7),
          gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFF7E9BC), Color(0xFFC9A24B), Color(0xFFEED690)], stops: [0, .55, 1]),
          boxShadow: const [BoxShadow(color: Color(0x40000000), blurRadius: 2, offset: Offset(0, 1))],
        ),
        child: CustomPaint(painter: _ChipLines()),
      );
}

class _ChipLines extends CustomPainter {
  @override
  void paint(Canvas c, Size s) {
    final p = Paint()
      ..color = const Color(0x66704E14)
      ..strokeWidth = 1;
    c.drawLine(Offset(0, s.height * .33), Offset(s.width, s.height * .33), p);
    c.drawLine(Offset(0, s.height * .67), Offset(s.width, s.height * .67), p);
    c.drawLine(Offset(s.width * .38, 0), Offset(s.width * .38, s.height), p);
    c.drawLine(Offset(s.width * .62, 0), Offset(s.width * .62, s.height), p);
  }

  @override
  bool shouldRepaint(_ChipLines oldDelegate) => false;
}

/// Card back while a code is showing.
class CodeBack extends StatelessWidget {
  const CodeBack({super.key, required this.msg, required this.lease, this.demo = false});
  final Msg msg;
  final Lease lease;
  final bool demo;
  @override
  Widget build(BuildContext context) {
    final who = msg.who;
    final code = msg.code ?? '';
    final big = code.length > 6 ? 34.0 : 44.0;
    return Container(
      color: const Color(0xFF0C0C0E),
      child: Stack(children: [
        Positioned(
          right: -80,
          top: -90,
          child: Container(width: 260, height: 260, decoration: BoxDecoration(shape: BoxShape.circle, gradient: RadialGradient(colors: [who.color.withValues(alpha: .6), who.color.withValues(alpha: 0)]))),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 18, 20, 16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Ava.of(who, size: 34),
              const SizedBox(width: 10),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(L('${who.label} 验证码', '${who.label} code'), style: ts(15, w: FontWeight.w800, c: Colors.white), overflow: TextOverflow.ellipsis),
                  Text(L('发至 +1 ${formatNational(lease.national)}', 'To +1 ${formatNational(lease.national)}'), style: ts(11, w: FontWeight.w600, c: const Color(0xFF8D8D93))),
                ]),
              ),
              if (demo) Text(L('演示', 'Demo'), style: ts(10, c: const Color(0xFF8D8D93))),
            ]),
            const Spacer(),
            FittedBox(child: RollingText(code, style: ts(big, f: F.mono, c: Colors.white, ls: 2), delay: const Duration(milliseconds: 250))),
            const Spacer(),
            Row(children: [
              Text(L('刚刚收到', 'Just arrived'), style: ts(12, c: const Color(0xFFA1A1A8))),
              const Spacer(),
              const LiveDot(color: Colors.white),
              const SizedBox(width: 6),
              Text(L('长按卡片复制', 'Long-press to copy'), style: ts(12, c: Colors.white)),
            ]),
          ]),
        ),
      ]),
    );
  }
}

class _PatternBack extends StatelessWidget {
  const _PatternBack();
  @override
  Widget build(BuildContext context) => Container(
        decoration: const BoxDecoration(
          gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF111111), Color(0xFF1C1C20), Color(0xFF111111)]),
        ),
        alignment: Alignment.center,
        child: const Logo(size: 70, mono: true),
      );
}

/// Back used during the pack reveal (logo on a dark weave).
class RevealBack extends StatelessWidget {
  const RevealBack({super.key});
  @override
  Widget build(BuildContext context) => const _PatternBack();
}
