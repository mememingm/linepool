import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// The code's arrival as a dot-matrix scene inside the island capsule (2026-11-25, from
/// D:\工作文档\ownline\卡面\2026-11-25\验证码通知-点阵灵动岛.html): a dim grid of dots lights up with stars, a little dot envelope flies left to right trailing green dots, and each digit it passes is stamped in
/// (a light tick per digit). At about 2.4 s the digits flash once. The island then folds it into a pill.
class DotMatrixCode extends StatefulWidget {
  const DotMatrixCode({super.key, required this.code});
  final String code;
  @override
  State<DotMatrixCode> createState() => _DotMatrixCodeState();
}

class _DotMatrixCodeState extends State<DotMatrixCode> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 3000))..forward();
  int _stamped = 0;

  @override
  void initState() {
    super.initState();
    _c.addListener(() {
      final n = _layout(widget.code, _last?.cols ?? 99).stampedAt(_c.value * 3);
      if (n > _stamped) {
        _stamped = n;
        HapticFeedback.selectionClick();
      }
    });
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RepaintBoundary(child: CustomPaint(painter: _MatrixPainter(_c, widget.code), child: const SizedBox.expand()));
}

const _pitch = 2.5; // dot spacing (logical px); the island is 42 high, so 16 rows

// 5 × 7 dot digits.
const _font = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

// The envelope, 8 × 5.
const _env = ['11111110', '11000110', '10101010', '10010010', '11111110'];

/// Where each glyph sits, and when the envelope passes it. Codes longer than 7 use single dots per font pixel.
class _Layout {
  _Layout(this.code, this.cols) {
    s = code.length > 7 ? 1 : 2;
    dw = 5 * s + 2;
    final gap = code.length >= 6 ? 4 : 0;
    final total = code.length * dw + gap;
    final ox = ((cols - total) / 2).floor();
    xs = [for (var i = 0; i < code.length; i++) ox + i * dw + (gap > 0 && i >= code.length ~/ 2 ? gap : 0)];
  }
  final String code;
  final int cols;
  late final int s, dw;
  late final List<int> xs;

  double envX(double t) => -10 + _seg(t, .6, 2.4) * (cols + 14);
  bool stamped(int i, double t) => envX(t) > xs[i] + 5 * s;
  int stampedAt(double t) => [for (var i = 0; i < code.length; i++) i].where((i) => stamped(i, t)).length;
}

_Layout? _last;
_Layout _layout(String code, int cols) {
  final l = _last;
  if (l != null && l.code == code && l.cols == cols) return l;
  return _last = _Layout(code, cols);
}

double _seg(double t, double a, double b) => ((t - a) / (b - a)).clamp(0.0, 1.0);

final _stars = [for (var i = 0; i < 40; i++) ((i * 37) % 90, (i * 53) % 14, i * 1.7)];

class _MatrixPainter extends CustomPainter {
  _MatrixPainter(this.a, this.code) : super(repaint: a);
  final Animation<double> a;
  final String code;

  @override
  void paint(Canvas g, Size size) {
    final t = a.value * 3;
    final show = _seg(t, .45, .8);
    if (show <= 0) return;
    final cols = (size.width / _pitch).floor(), rows = (size.height / _pitch).floor();
    // Centre the grid in the island.
    g.translate((size.width - cols * _pitch) / 2, (size.height - rows * _pitch) / 2);
    final dot = Paint()
      ..strokeCap = StrokeCap.round
      ..strokeWidth = _pitch * .72;
    final batch = <double>[];
    void add(num x, num y) {
      if (x < 0 || y < 0 || x >= cols || y >= rows) return;
      batch
        ..add(x * _pitch + _pitch / 2)
        ..add(y * _pitch + _pitch / 2);
    }

    void flush(Color c) {
      if (batch.isEmpty) return;
      dot.color = c;
      g.drawRawPoints(ui.PointMode.points, Float32List.fromList(batch), dot);
      batch.clear();
    }

    // The dim matrix.
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        add(x, y);
      }
    }
    flush(Color.fromRGBO(255, 255, 255, .05 * show));
    // Stars, each twinkling on its own.
    for (final (x, y, p) in _stars) {
      add(x % cols, y + 1);
      flush(Color.fromRGBO(255, 255, 255, (.25 + .35 * math.max(0, math.sin(t * 3 + p))) * show));
    }
    // The code, stamped as the envelope passes.
    final l = _layout(code, cols);
    final oy = ((rows - 7 * l.s) / 2).floor();
    final ex = l.envX(t);
    final glow = t > 2.4 && t < 2.9 ? 1.0 : 0.0;
    for (var i = 0; i < code.length; i++) {
      final glyph = _font[code[i]];
      if (glyph == null || !l.stamped(i, t)) continue;
      final fresh = math.min(1.0, (ex - (l.xs[i] + 5 * l.s)) / 6);
      for (var ry = 0; ry < 7; ry++) {
        for (var rx = 0; rx < 5; rx++) {
          if (glyph[ry][rx] != '1') continue;
          for (var u = 0; u < l.s; u++) {
            for (var v = 0; v < l.s; v++) {
              add(l.xs[i] + rx * l.s + u, oy + ry * l.s + v);
            }
          }
        }
      }
      // A digit brightens as it is stamped; all of them flash once at the end.
      flush(Color.fromRGBO(255, 255, 255, glow > 0 ? 1 : .55 + .35 * fresh));
    }

    // The envelope and its green trail.
    final fly = _seg(t, .6, 2.4);
    if (fly > 0 && fly < 1) {
      // The envelope flies along the digits' line, a little bob up and down.
      final ey = oy + 4 + (math.sin(fly * math.pi * 3) * 1.4).round();
      for (var k = 1; k < 18; k++) {
        add((ex - k * 1.6).round(), ey + 2 + (math.sin((fly * 40 - k) * .6)).round());
        flush(Color.fromRGBO(52, 211, 153, .75 * (1 - k / 18)));
      }
      for (var ry = 0; ry < _env.length; ry++) {
        for (var rx = 0; rx < _env[ry].length; rx++) {
          if (_env[ry][rx] == '1') add(ex.round() + rx, ey + ry);
        }
      }
      flush(const Color(0xFFFFFFFF));
    }
  }

  @override
  bool shouldRepaint(_MatrixPainter old) => old.code != code;
}
