import 'dart:math' as math;

import 'package:flutter/widgets.dart';

import '../../core/theme.dart';

/// Logo A ("号卡"): a SIM tile with one clipped corner and a white ring with a dot.
/// [tile] 0..1 scales the tile in, [ring] 0..1 draws the ring, [dot] 0..1 pops the dot.
class LogoPainter extends CustomPainter {
  LogoPainter({this.tile = 1, this.ring = 1, this.dot = 1, this.mono = false});
  final double tile, ring, dot;
  final bool mono;

  static Path tilePath(double u) => Path()
    ..moveTo(15 * u, 4 * u)
    ..lineTo(41 * u, 4 * u)
    ..lineTo(60 * u, 23 * u)
    ..lineTo(60 * u, 49 * u)
    ..arcToPoint(Offset(49 * u, 60 * u), radius: Radius.circular(11 * u))
    ..lineTo(15 * u, 60 * u)
    ..arcToPoint(Offset(4 * u, 49 * u), radius: Radius.circular(11 * u))
    ..lineTo(4 * u, 15 * u)
    ..arcToPoint(Offset(15 * u, 4 * u), radius: Radius.circular(11 * u))
    ..close();

  @override
  void paint(Canvas canvas, Size size) {
    final u = size.width / 64;
    if (tile > 0) {
      canvas.save();
      canvas.translate(32 * u, 32 * u);
      canvas.scale(tile);
      canvas.translate(-32 * u, -32 * u);
      final p = tilePath(u);
      if (mono) {
        canvas.drawPath(p, Paint()..color = const Color(0x2EFFFFFF));
        canvas.drawPath(
            p,
            Paint()
              ..style = PaintingStyle.stroke
              ..strokeWidth = 2.5 * u
              ..color = const Color(0xFFFFFFFF));
      } else {
        canvas.drawPath(p, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [C.blueLight, C.blueDeep]).createShader(Offset.zero & size));
      }
      canvas.restore();
    }
    final c = Offset(30 * u, 35 * u);
    if (ring > 0) {
      canvas.drawArc(
          Rect.fromCircle(center: c, radius: 12 * u),
          -math.pi / 2,
          2 * math.pi * ring,
          false,
          Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 6 * u
            ..strokeCap = ring < 1 ? StrokeCap.round : StrokeCap.butt
            ..color = const Color(0xFFFFFFFF));
    }
    if (dot > 0) canvas.drawCircle(c, 3.8 * u * dot, Paint()..color = const Color(0xFFFFFFFF));
  }

  @override
  bool shouldRepaint(LogoPainter o) => o.tile != tile || o.ring != ring || o.dot != dot || o.mono != mono;
}

class Logo extends StatelessWidget {
  const Logo({super.key, this.size = 40, this.mono = false});
  final double size;
  final bool mono;
  @override
  Widget build(BuildContext context) => CustomPaint(size: Size.square(size), painter: LogoPainter(mono: mono));
}
