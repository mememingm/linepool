
import 'package:flutter/rendering.dart';

import '../../core/areas.dart';

/// Skyline silhouettes drawn in a 200×150 box anchored to the bottom (mirrors the prototype's SVG).
class CityArtPainter extends CustomPainter {
  CityArtPainter(this.kind, {this.color = const Color(0x8C0C0828), this.seed = 7});
  final CityKind kind;
  final Color color;
  final int seed;

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width / 200;
    canvas.save();
    canvas.translate(0, size.height - 150 * s);
    canvas.scale(s);
    final fill = Paint()..color = color;
    final stroke = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;
    var r = seed * 977 + 13;
    double rnd() => (r = (r * 9301 + 49297) % 233280) / 233280;

    if (kind == CityKind.mystery) {
      final star = Paint()..color = const Color(0xFFFFFFFF);
      for (var i = 0; i < 28; i++) {
        canvas.drawCircle(Offset(rnd() * 200, rnd() * 130), rnd() * 1.3 + .3, star);
      }
      canvas.restore();
      return;
    }
    final (mn, mx) = switch (kind) {
      CityKind.ny => (38.0, 110.0),
      CityKind.chicago => (30.0, 100.0),
      CityKind.miami => (14.0, 40.0),
      CityKind.sf => (10.0, 30.0),
      _ => (16.0, 52.0),
    };
    var x = 0.0;
    while (x < 200) {
      final w = 8 + rnd() * 13, h = mn + rnd() * (mx - mn);
      canvas.drawRect(Rect.fromLTWH(x, 150 - h, w - 1.2, h), fill);
      if ((kind == CityKind.ny || kind == CityKind.chicago) && rnd() < .25) canvas.drawRect(Rect.fromLTWH(x + w / 2 - 1, 150 - h - 14, 2, 14), fill);
      x += w;
    }
    void palm(double px, double sc) {
      canvas.save();
      canvas.translate(px, 150);
      canvas.scale(sc);
      stroke.strokeWidth = 3.2;
      canvas.drawPath(Path()..moveTo(0, 0)..quadraticBezierTo(-4, -40, 5, -78), stroke);
      stroke.strokeWidth = 2.6;
      for (final f in const [(-16.0, -6.0, -28.0, 6.0), (16.0, -9.0, 28.0, 3.0), (-7.0, -15.0, -21.0, -15.0), (9.0, -15.0, 23.0, -12.0), (2.0, -11.0, -3.0, -22.0)]) {
        canvas.drawPath(Path()..moveTo(5, -78)..relativeQuadraticBezierTo(f.$1, f.$2, f.$3, f.$4), stroke);
      }
      canvas.restore();
    }

    switch (kind) {
      case CityKind.la:
        palm(30, 1);
        palm(168, .8);
      case CityKind.miami:
        palm(150, 1.1);
        final wave = Path()..moveTo(0, 140);
        for (var i = 0; i < 8; i++) {
          wave.relativeQuadraticBezierTo(6.25, -7, 12.5, 0);
          wave.relativeQuadraticBezierTo(6.25, 7, 12.5, 0);
        }
        wave
          ..lineTo(200, 150)
          ..lineTo(0, 150)
          ..close();
        canvas.drawPath(wave, Paint()..color = const Color(0x59FFFFFF));
      case CityKind.sf:
        stroke.strokeWidth = 2;
        canvas.drawPath(Path()..moveTo(0, 92)..quadraticBezierTo(30, 84, 55, 58)..quadraticBezierTo(100, 128, 145, 58)..quadraticBezierTo(170, 84, 200, 92), stroke);
        stroke.strokeWidth = 4;
        canvas.drawLine(const Offset(0, 112), const Offset(200, 112), stroke);
        canvas.drawRect(const Rect.fromLTWH(52, 54, 6, 96), fill);
        canvas.drawRect(const Rect.fromLTWH(142, 54, 6, 96), fill);
      case CityKind.ny:
        canvas.drawCircle(const Offset(160, 30), 9, Paint()..color = const Color(0xBFFFFFFF));
      default:
        break;
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(CityArtPainter old) => old.kind != kind || old.color != color;
}

/// Soft sun/glow disc used behind skylines.
void paintSun(Canvas canvas, Offset c, double r) {
  canvas.drawCircle(
      c,
      r,
      Paint()
        ..shader = const RadialGradient(colors: [Color(0xF2FFFFFF), Color(0x59FFFFFF), Color(0x00FFFFFF)], stops: [0, .45, 1])
            .createShader(Rect.fromCircle(center: c, radius: r)));
}
