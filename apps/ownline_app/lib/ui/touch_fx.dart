import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/scheduler.dart';

import '../core/app_state.dart';

/// A touch answered by the face itself: graffiti splashes paint, the cloud face puffs, stars twinkle, the
/// candle-lit room scatters its motes, the twin face cracks with lightning, the hill blows wind, silver glints,
/// guofeng drops petals. Uses a Listener, so taps, long-presses and swipes on the card keep working.
class TouchFx extends StatefulWidget {
  const TouchFx({super.key, required this.skin, required this.child, this.radius = 24, this.enabled = true});
  final Skin skin;
  final bool enabled;
  final Widget child;
  final double radius;
  @override
  State<TouchFx> createState() => _TouchFxState();
}

class _Burst {
  _Burst(this.at, this.born, this.seed);
  final Offset at;
  final Duration born;
  final int seed;
}

class _TouchFxState extends State<TouchFx> with SingleTickerProviderStateMixin {
  late final Ticker _ticker = createTicker(_tick);
  Duration _now = Duration.zero;
  final _bursts = <_Burst>[];
  static const _life = Duration(milliseconds: 900);

  void _tick(Duration d) {
    _now = d;
    _bursts.removeWhere((b) => d - b.born > _life);
    if (_bursts.isEmpty) _ticker.stop();
    setState(() {});
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Listener(
        onPointerDown: (e) {
          if (!widget.enabled) return;
          if (!_ticker.isActive) {
            _now = Duration.zero;
            _ticker.start();
          }
          _bursts.add(_Burst(e.localPosition, _now, e.pointer * 7919 + _bursts.length));
          if (_bursts.length > 6) _bursts.removeAt(0);
        },
        child: Stack(children: [
          widget.child,
          if (_bursts.isNotEmpty)
            Positioned.fill(
              child: IgnorePointer(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(widget.radius),
                  child: CustomPaint(painter: _FxPainter(widget.skin, [for (final b in _bursts) (b, ((_now - b.born).inMilliseconds / _life.inMilliseconds).clamp(0.0, 1.0))])),
                ),
              ),
            ),
        ]),
      );
}

class _FxPainter extends CustomPainter {
  _FxPainter(this.skin, this.items);
  final Skin skin;
  final List<(_Burst, double)> items;

  @override
  void paint(Canvas c, Size s) {
    for (final (b, t) in items) {
      final r = math.Random(b.seed);
      final e = Curves.easeOutCubic.transform(t);
      final fade = 1 - t;
      final o = b.at;
      switch (skin) {
        case Skin.street:
          // Paint splat: a blob with thrown droplets.
          final col = [const Color(0xFFC8F04A), const Color(0xFFE8322F), const Color(0xFF6A4BE0), const Color(0xFF3D8BFF)][b.seed % 4];
          final p = Paint()..color = col.withValues(alpha: .95 * (t < .7 ? 1 : (1 - t) / .3));
          c.drawCircle(o, 10 + 8 * Curves.easeOutBack.transform(math.min(1, t * 3)), p);
          for (var i = 0; i < 14; i++) {
            final a = r.nextDouble() * math.pi * 2, d = 14 + r.nextDouble() * 46;
            c.drawCircle(o + Offset(math.cos(a), math.sin(a)) * d * e, 1.5 + r.nextDouble() * 3.5, p);
          }
        case Skin.cloud:
          for (var i = 0; i < 6; i++) {
            final a = -math.pi / 2 + (r.nextDouble() - .5) * 2.4, d = 20 + r.nextDouble() * 40;
            final at = o + Offset(math.cos(a), math.sin(a)) * d * e - Offset(0, 20 * e);
            c.drawCircle(at, (8 + r.nextDouble() * 8) * (.5 + e * .5), Paint()..color = Colors.white.withValues(alpha: .7 * fade)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 4));
          }
          _sparkle(c, o - Offset(0, 30 * e), 10 + 8 * e, Colors.white.withValues(alpha: fade));
        case Skin.stars:
          for (var i = 0; i < 7; i++) {
            final a = r.nextDouble() * math.pi * 2, d = 18 + r.nextDouble() * 50;
            final tw = math.sin(t * math.pi * (2 + i % 3)).abs();
            _sparkle(c, o + Offset(math.cos(a), math.sin(a)) * d * e, 3 + 5 * tw, Colors.white.withValues(alpha: fade));
          }
          c.drawCircle(o, 6 + 30 * e, Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1
            ..color = const Color(0xFF9F7AEA).withValues(alpha: .6 * fade));
        case Skin.crimson:
          for (var i = 0; i < 22; i++) {
            final a = r.nextDouble() * math.pi * 2, d = 10 + r.nextDouble() * 70;
            final at = o + Offset(math.cos(a), math.sin(a)) * d * e;
            c.drawCircle(at, 3, Paint()..color = const Color(0x667FE3F0).withValues(alpha: .4 * fade)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 3));
            c.drawCircle(at, 1.1, Paint()..color = const Color(0xFFA0F0FA).withValues(alpha: fade));
          }
        case Skin.twin:
          if (t < .55) {
            final k = 1 - t / .55;
            for (var j = 0; j < 3; j++) {
              final path = Path()..moveTo(o.dx, o.dy);
              var p = o;
              final a = r.nextDouble() * math.pi * 2;
              for (var i = 0; i < 6; i++) {
                p += Offset(math.cos(a + (r.nextDouble() - .5) * 1.4), math.sin(a + (r.nextDouble() - .5) * 1.4)) * 12;
                path.lineTo(p.dx, p.dy);
              }
              c.drawPath(path, Paint()
                ..style = PaintingStyle.stroke
                ..strokeWidth = 4
                ..color = const Color(0x997FB2FF).withValues(alpha: .6 * k)
                ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 4));
              c.drawPath(path, Paint()
                ..style = PaintingStyle.stroke
                ..strokeWidth = 1.3
                ..color = Colors.white.withValues(alpha: k));
            }
          }
          c.drawCircle(o, 20 * e, Paint()..color = const Color(0xFFE0281F).withValues(alpha: .25 * fade)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 10));
        case Skin.hill:
          for (var i = 0; i < 6; i++) {
            final y = o.dy + (i - 2.5) * 8;
            final x0 = o.dx - 40 + 120 * e - r.nextDouble() * 20;
            c.drawLine(Offset(x0, y), Offset(x0 + 30 + r.nextDouble() * 30, y - 4), Paint()
              ..strokeWidth = 1.6
              ..strokeCap = StrokeCap.round
              ..color = Colors.white.withValues(alpha: .7 * fade));
          }
        case Skin.silver:
          _sparkle(c, o, 8 + 26 * Curves.easeOutBack.transform(math.min(1, t * 2)), Colors.white.withValues(alpha: fade), thin: .06);
          c.drawCircle(o, 30 * e, Paint()..color = const Color(0xFFF4C51E).withValues(alpha: .25 * fade)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 12));
        case Skin.guofeng:
          for (var i = 0; i < 9; i++) {
            final a = r.nextDouble() * math.pi * 2, d = 10 + r.nextDouble() * 40;
            final at = o + Offset(math.cos(a), math.sin(a)) * d * e + Offset(0, 40 * t * t);
            c.save();
            c.translate(at.dx, at.dy);
            c.rotate(a + t * 4);
            c.drawOval(const Rect.fromLTWH(-4, -2.4, 8, 4.8), Paint()..color = (i.isEven ? const Color(0xFFF49AB8) : const Color(0xFF7ADBBE)).withValues(alpha: fade));
            c.restore();
          }
        default:
          c.drawCircle(o, 40 * e, Paint()..color = Colors.white.withValues(alpha: .3 * fade)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 12));
      }
    }
  }

  void _sparkle(Canvas c, Offset o, double k, Color col, {double thin = .12}) {
    final t = k * thin;
    c.drawPath(
        Path()
          ..moveTo(o.dx, o.dy - k)
          ..quadraticBezierTo(o.dx + t, o.dy - t, o.dx + k * .75, o.dy)
          ..quadraticBezierTo(o.dx + t, o.dy + t, o.dx, o.dy + k)
          ..quadraticBezierTo(o.dx - t, o.dy + t, o.dx - k * .75, o.dy)
          ..quadraticBezierTo(o.dx - t, o.dy - t, o.dx, o.dy - k)
          ..close(),
        Paint()..color = col);
  }

  @override
  bool shouldRepaint(_FxPainter old) => true;
}
