import 'package:flutter/widgets.dart';

/// Logo A symbol (2026-11-23, `OwnLine_A_symbol.svg`): two interlocking strokes on a 256-unit canvas, ink on paper.
/// [tile] 0..1 scales the left stroke in and [ring] 0..1 the right one (kept from the old tile/ring/dot API so the
/// splash can still build it up in two beats); [dot] is no longer drawn. [mono] = white, for dark surfaces and cards.
class LogoPainter extends CustomPainter {
  LogoPainter({this.tile = 1, this.ring = 1, this.dot = 1, this.mono = false});
  final double tile, ring, dot;
  final bool mono;

  static const ink = Color(0xFF171717);

  /// The L-shaped stroke: down the left side, then along the bottom.
  static Path left(double u) => Path()
    ..moveTo(49 * u, 49 * u)
    ..lineTo(94 * u, 49 * u)
    ..lineTo(94 * u, 151 * u)
    ..quadraticBezierTo(94 * u, 161 * u, 105 * u, 161 * u)
    ..lineTo(207 * u, 161 * u)
    ..lineTo(207 * u, 205 * u)
    ..lineTo(96 * u, 205 * u)
    ..quadraticBezierTo(49 * u, 205 * u, 49 * u, 158 * u)
    ..close();

  /// The hook: along the top, then down the right side.
  static Path right(double u) => Path()
    ..moveTo(112 * u, 49 * u)
    ..lineTo(159 * u, 49 * u)
    ..quadraticBezierTo(207 * u, 49 * u, 207 * u, 97 * u)
    ..lineTo(207 * u, 142 * u)
    ..lineTo(163 * u, 142 * u)
    ..lineTo(163 * u, 101 * u)
    ..quadraticBezierTo(163 * u, 93 * u, 155 * u, 93 * u)
    ..lineTo(112 * u, 93 * u)
    ..close();

  /// Both strokes as one path (e.g. for clipping).
  static Path tilePath(double u) => Path()
    ..addPath(left(u), Offset.zero)
    ..addPath(right(u), Offset.zero);

  @override
  void paint(Canvas canvas, Size size) {
    final u = size.width / 256;
    final paint = Paint()..color = mono ? const Color(0xFFFFFFFF) : ink;
    void part(Path p, double t, Offset pivot) {
      if (t <= 0) return;
      canvas.save();
      canvas.translate(pivot.dx, pivot.dy);
      canvas.scale(t);
      canvas.translate(-pivot.dx, -pivot.dy);
      canvas.drawPath(p, paint);
      canvas.restore();
    }

    // Each stroke grows from its own corner, so the two meet in the middle.
    part(left(u), tile.clamp(0.0, 1.0), Offset(49 * u, 205 * u));
    part(right(u), ring.clamp(0.0, 1.0), Offset(207 * u, 49 * u));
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
