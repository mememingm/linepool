import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/theme.dart';
import 'ambient.dart';
import 'number_card.dart';
import 'paint/skins.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// The moment a pack opens, in four beats:
/// charge (light gathers, particles are pulled in, haptic ticks speed up) → burst (flash, shockwave, the card
/// spins out of the light) → land (number rolls in) → settle (the card stays in your hand: tilt it, drag it).
class RevealStage extends StatefulWidget {
  const RevealStage({super.key, required this.national, required this.days, required this.skin, required this.rare, required this.onAgain, required this.onGo});
  final String national;
  final int? days;
  final Skin skin;
  final bool rare;
  final VoidCallback onAgain, onGo;
  @override
  State<RevealStage> createState() => _RevealStageState();
}

const _total = 2700;
const _burst = .26; // where the light breaks
const _land = .6; // the card has stopped spinning
const _settle = .7; // copy and buttons arrive

class _RevealStageState extends State<RevealStage> with TickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: _total))..forward();
  late final _back = AnimationController(vsync: this, duration: const Duration(milliseconds: 900));
  late final _dust = AnimationController(vsync: this, duration: const Duration(seconds: 12))..repeat();
  Offset _drag = Offset.zero, _from = Offset.zero;

  @override
  void initState() {
    super.initState();
    // Charge: ticks that come closer and closer together, then the burst, then the landing.
    for (final ms in [0, 220, 380, 490, 570, 630, 670]) {
      Future.delayed(Duration(milliseconds: ms), HapticFeedback.selectionClick);
    }
    Future.delayed(Duration(milliseconds: (_total * _burst).round()), HapticFeedback.heavyImpact);
    Future.delayed(Duration(milliseconds: (_total * _land).round()), () {
      if (widget.rare) {
        for (var i = 0; i < 4; i++) {
          Future.delayed(Duration(milliseconds: i * 90), HapticFeedback.heavyImpact);
        }
      } else {
        HapticFeedback.mediumImpact();
      }
    });
    _back.addListener(() => setState(() => _drag = Offset.lerp(_from, Offset.zero, Curves.elasticOut.transform(_back.value))!));
  }

  @override
  void dispose() {
    _c.dispose();
    _back.dispose();
    _dust.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final code = widget.national.substring(0, 3);
    final info = areaInfo(code);
    final glow = widget.rare ? const [Color(0xFFFFD27A), Color(0xFFFF8A3D)] : skinAmbient(widget.skin, info);
    final size = MediaQuery.sizeOf(context);
    final w = size.width - 48;
    return AnimatedBuilder(
      animation: _c,
      builder: (context, _) {
        final t = _c.value;
        final settled = t >= _settle;
        return Stack(children: [
          Positioned.fill(child: AnimatedBuilder(animation: _dust, builder: (_, _) => CustomPaint(painter: _StagePainter(t, _dust.value, glow[0], glow[1], widget.rare)))),
          // Copy.
          Align(
            alignment: const Alignment(0, -.6),
            child: Opacity(
              opacity: _seg(t, _settle - .04, _settle + .1),
              child: Transform.translate(
                offset: Offset(0, (1 - _seg(t, _settle - .04, _settle + .12)) * -16),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Text(widget.rare ? L('恭喜，开出靓号！', 'A lucky number!') : L('你的新号码', 'Your new number'), style: ts(26, w: FontWeight.w800, c: Colors.white)),
                  const SizedBox(height: 6),
                  Text(L('${info.kind == CityKind.generic ? '美国' : info.city} · 区号 $code${widget.days == null ? '' : ' · 有效 ${widget.days} 天'}', '${info.kind == CityKind.generic ? 'United States' : info.city} · area code $code${widget.days == null ? '' : ' · ${widget.days} days'}'), style: ts(13.5, w: FontWeight.w500, c: const Color(0xB3FFFFFF))),
                ]),
              ),
            ),
          ),
          if (t >= _burst) Center(child: _card(t, w, settled)),
          // Hint, then buttons.
          Positioned(
            left: 20,
            right: 20,
            bottom: 34 + MediaQuery.paddingOf(context).bottom,
            child: Opacity(
              opacity: _seg(t, _settle, _settle + .12),
              child: Transform.translate(
                offset: Offset(0, (1 - Curves.easeOutBack.transform(_seg(t, _settle, _settle + .16))) * 40),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Text(L('拖动或转动手机，看看你的卡', 'Drag or tilt the phone to look at your card'), style: ts(12.5, w: FontWeight.w600, c: const Color(0x80FFFFFF))),
                  const SizedBox(height: 14),
                  Row(children: [
                    Expanded(child: _btn(L('再开一包', 'Open another'), false, settled ? widget.onAgain : null)),
                    const SizedBox(width: 10),
                    Expanded(child: _btn(L('去收验证码', 'Start receiving codes'), true, settled ? widget.onGo : null)),
                  ]),
                ]),
              ),
            ),
          ),
        ]);
      },
    );
  }

  Widget _card(double t, double w, bool settled) {
    final u = _seg(t, _burst, _land);
    // Three fast turns out of the light, braking hard at the end.
    final spin = (1 - Curves.easeOutCubic.transform(u)) * math.pi * 6;
    final scale = .15 + .85 * Curves.easeOutBack.transform(u);
    final lift = math.sin(u * math.pi) * -30;
    final face = spin % (math.pi * 2);
    final showBack = face > math.pi / 2 && face < math.pi * 1.5;
    final h = w / cardRatio;
    final card = showBack
        ? SizedBox(width: w, height: h, child: ClipRRect(borderRadius: BorderRadius.circular(24), child: const RevealBack()))
        : ValueListenableBuilder<Offset>(
            valueListenable: Tilt.notifier,
            builder: (_, tilt, _) => NumberCard(
              eager: true,
              width: w,
              tilt: settled ? Offset((tilt.dx + _drag.dx).clamp(-1.0, 1.0), (tilt.dy + _drag.dy).clamp(-1.0, 1.0)) : Offset.zero,
              face: CardFace(national: widget.national, area: widget.national.substring(0, 3), skin: widget.skin, name: L('新号码', 'New number'), days: widget.days, badge: widget.rare ? L('✦ 靓号', '✦ Lucky') : 'NEW', rollNumber: true),
            ),
          );
    return GestureDetector(
      onPanStart: settled ? (_) => _back.stop() : null,
      onPanUpdate: settled
          ? (d) => setState(() => _drag = Offset((_drag.dx + d.delta.dx / 140).clamp(-1.4, 1.4), (_drag.dy + d.delta.dy / 140).clamp(-1.4, 1.4)))
          : null,
      onPanEnd: settled
          ? (_) {
              _from = _drag;
              _back.forward(from: 0);
              HapticFeedback.selectionClick();
            }
          : null,
      child: Transform.translate(
        offset: Offset(0, lift),
        child: Transform(
          alignment: Alignment.center,
          transform: Matrix4.identity()
            ..setEntry(3, 2, .0012)
            ..rotateY(spin + (settled ? _drag.dx * .5 : 0))
            ..rotateX(settled ? -_drag.dy * .4 : 0)
            ..multiply(Matrix4.diagonal3Values(scale, scale, 1)),
          child: showBack ? Transform(alignment: Alignment.center, transform: Matrix4.rotationY(math.pi), child: card) : card,
        ),
      ),
    );
  }

  Widget _btn(String t, bool primary, VoidCallback? onTap) => Press(
        onTap: onTap,
        child: Container(
          height: 56,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: primary ? Colors.white : const Color(0x26FFFFFF), borderRadius: BorderRadius.circular(99)),
          child: Text(t, style: ts(15, w: FontWeight.w800, c: primary ? C.ink : Colors.white)),
        ),
      );
}

double _seg(double t, double a, double b) => ((t - a) / (b - a)).clamp(0.0, 1.0);

class _StagePainter extends CustomPainter {
  _StagePainter(this.t, this.d, this.c1, this.c2, this.rare);
  final double t, d;
  final Color c1, c2;
  final bool rare;

  static final _parts = List.generate(90, (i) {
    final r = math.Random(i * 977 + 13);
    return (r.nextDouble() * math.pi * 2, .35 + r.nextDouble() * .75, r.nextDouble(), r.nextDouble());
  });

  @override
  void paint(Canvas c, Size s) {
    final ctr = Offset(s.width / 2, s.height * .5);
    final big = s.longestSide;
    // Stage darkens fast.
    c.drawRect(Offset.zero & s, Paint()..color = Color.fromRGBO(9, 10, 14, _seg(t, 0, .08)));
    // Ambient colour behind the card once it's out.
    final amb = _seg(t, _burst, _land);
    if (amb > 0) {
      c.drawCircle(ctr + Offset(-s.width * .2, -s.height * .1), s.width * .7, Paint()..color = c1.withValues(alpha: .35 * amb)..maskFilter = MaskFilter.blur(BlurStyle.normal, s.width * .3));
      c.drawCircle(ctr + Offset(s.width * .25, s.height * .12), s.width * .6, Paint()..color = c2.withValues(alpha: .3 * amb)..maskFilter = MaskFilter.blur(BlurStyle.normal, s.width * .3));
    }
    // Charge: a seed of light growing, particles streaking inward.
    if (t < _burst + .02) {
      final k = _seg(t, .02, _burst);
      final r = 6 + k * k * 46;
      c.drawCircle(ctr, r * 3, Paint()..color = c1.withValues(alpha: .35 * k)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * 1.5));
      c.drawCircle(ctr, r, Paint()..color = Colors.white.withValues(alpha: .9 * k)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * .4));
      for (final (a, dist, phase, _) in _parts) {
        final p = ((k * 1.6 + phase) % 1);
        final from = dist * big * .55 * (1 - p);
        final to = math.max(0.0, from - 26 - 40 * k);
        final dir = Offset(math.cos(a), math.sin(a));
        c.drawLine(ctr + dir * from, ctr + dir * to, Paint()
          ..strokeWidth = 1.6
          ..strokeCap = StrokeCap.round
          ..color = Color.lerp(c1, Colors.white, .5)!.withValues(alpha: .8 * k * p));
      }
    }
    // Burst: flash, shockwave rings, particles thrown outward.
    final b = _seg(t, _burst, _burst + .3);
    if (b > 0 && b < 1) {
      final e = Curves.easeOutCubic.transform(b);
      for (var i = 0; i < 2; i++) {
        final rr = e * big * (.6 + i * .25);
        c.drawCircle(ctr, rr, Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = (1 - e) * (14 - i * 6) + 1
          ..color = Color.lerp(c1, Colors.white, .6)!.withValues(alpha: (1 - e) * (.8 - i * .3)));
      }
      for (final (a, dist, _, sz) in _parts) {
        final dir = Offset(math.cos(a), math.sin(a));
        final pos = ctr + dir * (dist * big * .6 * e) + Offset(0, 120 * b * b);
        c.drawCircle(pos, (1.2 + sz * 3) * (1 - b), Paint()..color = (sz > .6 ? c2 : Color.lerp(c1, Colors.white, .5)!).withValues(alpha: 1 - b));
      }
      if (rare) {
        for (final (a, dist, phase, sz) in _parts) {
          final dir = Offset(math.cos(a + 1), math.sin(a + 1));
          final pos = ctr + dir * (dist * big * .45 * e) + Offset(0, 260 * b * b);
          c.save();
          c.translate(pos.dx, pos.dy);
          c.rotate(phase * 12 * b);
          c.drawRect(Rect.fromCenter(center: Offset.zero, width: 6, height: 10), Paint()..color = [const Color(0xFFFFD27A), const Color(0xFFF7E7B6), const Color(0xFFFF8A3D)][(sz * 3).floor() % 3].withValues(alpha: 1 - b));
          c.restore();
        }
      }
    }
    final f = _seg(t, _burst - .01, _burst + .09);
    if (f > 0 && f < 1) {
      final flash = f < .25 ? f / .25 : 1 - (f - .25) / .75;
      c.drawRect(Offset.zero & s, Paint()..color = Colors.white.withValues(alpha: .85 * flash));
    }
    // Settled: slow rays and drifting motes so the scene keeps breathing.
    final st = _seg(t, _land - .05, _settle + .1);
    if (st > 0) {
      final rp = Paint()..color = c1.withValues(alpha: .07 * st);
      for (var i = 0; i < 16; i++) {
        final a = d * math.pi * 2 + i * math.pi / 8;
        c.drawPath(
            Path()
              ..moveTo(ctr.dx, ctr.dy)
              ..lineTo(ctr.dx + math.cos(a) * big, ctr.dy + math.sin(a) * big)
              ..lineTo(ctr.dx + math.cos(a + .09) * big, ctr.dy + math.sin(a + .09) * big)
              ..close(),
            rp);
      }
      for (final (a, dist, phase, sz) in _parts.take(40)) {
        final y = ((phase - d * (1 + sz)) % 1) * s.height;
        final x = (a / (math.pi * 2)) * s.width + math.sin(d * math.pi * 2 * (1 + dist) + phase * 6) * 12;
        c.drawCircle(Offset(x, y), .8 + sz * 1.6, Paint()..color = Colors.white.withValues(alpha: (.15 + sz * .4) * st));
      }
    }
  }

  @override
  bool shouldRepaint(_StagePainter o) => o.t != t || o.d != d;
}
