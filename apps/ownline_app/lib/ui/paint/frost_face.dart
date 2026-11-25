part of 'new_faces.dart';

/// 霜花 (D:\工作文档\ownline\卡面\2026-11-25\新卡面-霜花与十字绣.html): a winter-night window. Fern-like frost feathers grow
/// in from the card's edges (the number's bottom-left corner stays clearest), snow falls behind and in front of the
/// glass, and about every 12 s a gust blows it sideways while a cold glint sweeps across the frost.
///
/// The frost is baked once per card size into an image; each frame draws the night, ~95 flakes, the frost and the
/// glint. Flake positions are worked out from the shared clock (not stepped), so a rebuilt card picks up where it was.
class _FrostArt extends StatefulWidget {
  const _FrostArt({required this.still, this.dpr});
  final bool still;

  /// Resolution of the baked frost; the reveal's room (full screen, dimmed) uses 1 to keep the bake quick.
  final double? dpr;
  @override
  State<_FrostArt> createState() => _FrostArtState();
}

class _FrostArtState extends State<_FrostArt> with SingleTickerProviderStateMixin<_FrostArt>, _Paced<_FrostArt> {
  final _t = ValueNotifier<double>(0);

  @override
  void initState() {
    super.initState();
    _t.value = widget.still ? _stillAt(Skin.frost) : _now;
    if (!widget.still) startPacing();
  }

  @override
  void frame(double t) => _t.value = t;

  @override
  void dispose() {
    _t.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => CustomPaint(painter: _FrostPainter(_t, widget.dpr ?? MediaQuery.devicePixelRatioOf(context)), isComplex: true, child: const SizedBox.expand());
}

/// The preview's random numbers (a 32-bit LCG), so the frost grows the same way as on the preview page.
class _Lcg {
  _Lcg(int seed) : _s = seed & 0xFFFFFFFF;
  int _s;
  double call() {
    _s = (_s * 1664525 + 1013904223) & 0xFFFFFFFF;
    return _s / 4294967296;
  }
}

class _Flake {
  _Flake(this.x, this.y, this.d, this.r, this.vy, this.ph, this.sw);
  final double x, y, d, r, vy, ph, sw; // x, y as fractions of the card; r, vy in units of the card's width / 460
}

final _flakes = () {
  final r = _Lcg(99);
  return [
    for (var i = 0; i < 95; i++)
      () {
        final d = r();
        final x = r(), y = r();
        final rad = d < .75 ? .6 + r() * 1.2 : 2.2 + r() * 3.2;
        return _Flake(x, y, d, rad, 8 + d * 30, r() * 6.28, .4 + r());
      }(),
  ];
}();

/// Baked frost layers, by card size (the big card and the thumbnails).
final _frostCache = <String, ui.Image>{};

ui.Image _frostFor(double w, double h, double dpr) {
  final key = '${w.round()}x${h.round()}@$dpr';
  final hit = _frostCache[key];
  if (hit != null) return hit;
  if (_frostCache.length > 4) _frostCache.remove(_frostCache.keys.first);
  final rec = ui.PictureRecorder();
  final g = Canvas(rec)..scale(dpr);
  _bakeFrost(g, w, h);
  return _frostCache[key] = rec.endRecording().toImageSync((w * dpr).round(), (h * dpr).round());
}

void _bakeFrost(Canvas g, double W, double H) {
  final r = _Lcg(7);
  final s = W / 460;
  final full = Rect.fromLTWH(0, 0, W, H);
  // Milky haze hugging the edges (heaviest top-left and right; the number's corner stays clear).
  for (final (x, y, rad, a) in [(0.0, H * .15, H * .75, .34), (W, H * .55, H * .7, .3), (W * .85, H, H * .55, .26), (W * .35, 0.0, H * .5, .2)]) {
    g.drawRect(full, Paint()..shader = ui.Gradient.radial(Offset(x, y), rad, [Color.fromRGBO(140, 190, 225, a), const Color.fromRGBO(140, 190, 225, 0)]));
  }
  double edge(double x, double y) => math.min(math.min(x, W - x), math.min(y * 1.15, (H - y) * 1.15));
  // The number sits bottom-left: keep it readable.
  double lim(double x, double y) => (x < W * .62 && y > H * .5) ? W * .07 : W * .2;

  // A fern-like feather: a stem with short paired barbs; barbs grow their own smaller barbs.
  void feather(double x, double y, double ang, double len, int depth) {
    final steps = math.max(3, (len / (4 * s)).round());
    var px = x, py = y, a = ang;
    final alpha = depth > 0 ? .16 + .16 * r() : .24 + .2 * r();
    final cr = 175 + (r() * 45).floor(), cg = 212 + (r() * 30).floor();
    final lw = (depth > 0 ? .55 : .9 + r() * .5) * s;
    final path = Path()..moveTo(px, py);
    final pts = <(double, double, double, double)>[];
    for (var i = 0; i < steps; i++) {
      a += (r() - .5) * .12;
      final nx = px + math.cos(a) * len / steps, ny = py + math.sin(a) * len / steps;
      if (edge(nx, ny) > lim(nx, ny)) break;
      px = nx;
      py = ny;
      path.lineTo(px, py);
      pts.add((px, py, a, i / steps));
    }
    g.drawPath(path, Paint()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..strokeWidth = lw
      ..color = Color.fromRGBO(cr, cg, 255, alpha));
    if (depth >= 2) return;
    for (final (bx, by, ba, u) in pts) {
      if (r() < .25) continue;
      final bl = len * (depth > 0 ? .22 : .3) * (1 - u * .8) * (.6 + r() * .6);
      for (final side in const [-1, 1]) {
        if (r() < .85) feather(bx, by, ba + side * (.95 + r() * .2), bl, depth + 1);
      }
    }
  }

  final seeds = <(double, double, double)>[
    for (var i = 0; i < 20; i++) (0, r() * H * .55, (r() - .5) * 1.1),
    for (var i = 0; i < 16; i++) (r() * W, 0, math.pi / 2 + (r() - .5) * 1.2),
    for (var i = 0; i < 16; i++) (W, r() * H, math.pi + (r() - .5) * 1.1),
    for (var i = 0; i < 12; i++) (W * .55 + r() * W * .45, H, -math.pi / 2 + (r() - .5) * 1.2),
  ];
  for (final (x, y, a) in seeds) {
    feather(x, y, a, (30 + r() * 70) * s, 0);
  }
  // Fine crystal dust near the edges.
  for (var i = 0; i < 1800; i++) {
    final x = r() * W, y = r() * H;
    if (edge(x, y) > lim(x, y) * 1.1 * r()) continue;
    final a = .12 + .3 * r();
    final d = (.4 + r() * .9) * s;
    g.drawRect(Rect.fromLTWH(x, y, d, d), Paint()..color = Color.fromRGBO(215, 235, 255, a));
  }
}

/// Seconds of gust blown up to [t]: the gust is sin-shaped from 8.5 s to 11 s of each 12 s cycle.
double _gustSoFar(double t) {
  const whole = 5 / math.pi; // ∫ sin over one gust (2.5 s long)
  final n = (t / 12).floor();
  final cyc = t - n * 12;
  final part = cyc < 8.5 ? 0.0 : cyc < 11 ? 2.5 / math.pi * (1 - math.cos(math.pi * (cyc - 8.5) / 2.5)) : whole;
  return n * whole + part;
}

class _FrostPainter extends CustomPainter {
  _FrostPainter(this.t, this.dpr) : super(repaint: t);
  final ValueNotifier<double> t;
  final double dpr;

  @override
  void paint(Canvas g, Size size) {
    final W = size.width, H = size.height, time = t.value;
    final s = W / 460;
    final full = Offset.zero & size;
    // Night through the glass.
    g.drawRect(full, Paint()..shader = ui.Gradient.linear(Offset.zero, Offset(W * .3, H), const [Color(0xFF0D1A2E), Color(0xFF0A1322), Color(0xFF14233D)], const [0, .55, 1]));
    g.drawRect(full, Paint()..shader = ui.Gradient.radial(Offset(W * .62, H * .38), W * .6, const [Color.fromRGBO(70, 110, 170, .28), Color.fromRGBO(70, 110, 170, 0)]));

    final cyc = time % 12;
    final gust = cyc > 8.5 && cyc < 11 ? math.sin((cyc - 8.5) / 2.5 * math.pi) : 0.0;
    final blown = _gustSoFar(time);
    Offset at(_Flake f) {
      final y = (f.y * H + f.vy * s * (time + .6 * blown)) % (H + 20) - 10;
      final x = (f.x * W + 10 * s * math.sin(time * f.sw + f.ph) / f.sw + (14 * time + 260 * blown) * s * (.4 + f.d)) % (W + 20) - 10;
      return Offset(x, y);
    }

    // Far flakes, behind the frost: small and sharp.
    final far = Paint();
    for (final f in _flakes) {
      if (f.d >= .75) continue;
      far.color = Color.fromRGBO(225, 236, 255, .35 + .5 * f.d);
      g.drawCircle(at(f), f.r * s, far);
    }
    // Frost on the glass.
    final frost = _frostFor(W, H, dpr);
    final src = Rect.fromLTWH(0, 0, frost.width.toDouble(), frost.height.toDouble());
    g.drawImageRect(frost, src, full, Paint()..filterQuality = FilterQuality.low);
    // The glint: a cold band sweeping across the crystals during the gust.
    if (gust > 0) {
      final p = (cyc - 8.5) / 2.5, bx = -W * .4 + p * W * 1.8;
      g.save();
      g.clipPath(Path()
        ..moveTo(bx, 0)
        ..lineTo(bx + W * .18, 0)
        ..lineTo(bx + W * .18 - H * .6, H)
        ..lineTo(bx - H * .6, H)
        ..close());
      g.drawImageRect(frost, src, full, Paint()
        ..filterQuality = FilterQuality.low
        ..blendMode = BlendMode.plus
        ..color = Color.fromRGBO(255, 255, 255, .55 * gust));
      g.restore();
    }
    // Near flakes, in front of the glass: big and soft.
    for (final f in _flakes) {
      if (f.d < .75) continue;
      final c = at(f), rr = f.r * s * 1.6;
      g.drawCircle(c, rr, Paint()
        ..shader = ui.Gradient.radial(c, rr, const [Color.fromRGBO(235, 242, 255, .75), Color.fromRGBO(235, 242, 255, .35), Color.fromRGBO(235, 242, 255, 0)], const [0, .5, 1]));
    }
    // Glass sheen.
    g.drawRect(full, Paint()..shader = ui.Gradient.linear(Offset.zero, Offset(W, H), const [Color.fromRGBO(255, 255, 255, .07), Color.fromRGBO(255, 255, 255, 0)], const [0, .4]));
  }

  @override
  bool shouldRepaint(_FrostPainter old) => old.t != t || old.dpr != dpr;
}
