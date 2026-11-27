import 'package:material_ui/material_ui.dart';

/// The four tab icons, drawn as one set (2026-11-26: the Material ones mixed filled and outlined shapes).
/// All outlines on a 24 grid with the same 1.9 stroke, round caps and joins, about 2.5 corner radius.
enum TabGlyph { inbox, numbers, packs, me }

class TabIcon extends StatelessWidget {
  const TabIcon(this.glyph, {super.key, this.size = 22, required this.color});
  final TabGlyph glyph;
  final double size;
  final Color color;

  @override
  Widget build(BuildContext context) => SizedBox.square(dimension: size, child: CustomPaint(painter: _TabIconPainter(glyph, color)));
}

class _TabIconPainter extends CustomPainter {
  _TabIconPainter(this.glyph, this.color);
  final TabGlyph glyph;
  final Color color;

  @override
  void paint(Canvas c, Size s) {
    c.scale(s.width / 24);
    final p = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.9
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    switch (glyph) {
      case TabGlyph.inbox:
        // A tray with a dip in its lip.
        c.drawRRect(RRect.fromLTRBR(3.5, 4.5, 20.5, 19.5, const Radius.circular(3)), p);
        c.drawPath(
          Path()
            ..moveTo(3.5, 13)
            ..lineTo(8, 13)
            ..quadraticBezierTo(8.8, 16, 12, 16)
            ..quadraticBezierTo(15.2, 16, 16, 13)
            ..lineTo(20.5, 13),
          p,
        );
      case TabGlyph.numbers:
        // A card: magnetic stripe and a short line.
        c.drawRRect(RRect.fromLTRBR(2.5, 5.5, 21.5, 18.5, const Radius.circular(2.8)), p);
        c.drawLine(const Offset(2.5, 10), const Offset(21.5, 10), p);
        c.drawLine(const Offset(6.5, 14.5), const Offset(10.5, 14.5), p);
      case TabGlyph.packs:
        // A sealed pack with its zigzag tear line near the top (what this tab does: tear one open).
        c.drawRRect(RRect.fromLTRBR(5.5, 2.5, 18.5, 21.5, const Radius.circular(2.8)), p);
        final z = Path()..moveTo(5.5, 8);
        for (var i = 0; i < 4; i++) {
          z.lineTo(5.5 + 3.25 * i + 1.625, i.isEven ? 6.4 : 9.6);
        }
        z.lineTo(18.5, 8);
        c.drawPath(z, p);
        // A small spark on the body.
        c.drawLine(const Offset(12, 13), const Offset(12, 17), p);
        c.drawLine(const Offset(10, 15), const Offset(14, 15), p);
      case TabGlyph.me:
        c.drawCircle(const Offset(12, 8.5), 3.6, p);
        c.drawPath(
          Path()
            ..moveTo(5, 20)
            ..cubicTo(5, 16, 8.2, 13.8, 12, 13.8)
            ..cubicTo(15.8, 13.8, 19, 16, 19, 20),
          p,
        );
    }
  }

  @override
  bool shouldRepaint(_TabIconPainter o) => o.glyph != glyph || o.color != color;
}
