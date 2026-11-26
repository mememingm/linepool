import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';

import '../../core/app_state.dart';
import '../../core/digest.dart';
import '../../core/i18n.dart';

/// Illustrated faces, built on what the reference posters do (see 卡面美术-参考图学习笔记.md):
/// a quiet low-saturation field with one or two small loud accents, grain and dry brush instead of flat fills,
/// a soft foreground that frames the edge, and one clear light source.
/// Each face is three depth layers baked once into images; tilting the phone slides them against each other.
const layeredSkins = {Skin.street, Skin.cloud, Skin.stars, Skin.crimson, Skin.twin, Skin.hill, Skin.silver, Skin.guofeng};

const _padK = .07;
const _depth = [.22, .6, 1.2];

class _R {
  _R(this.s);
  int s;
  double n() => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  double r(double a, double b) => a + n() * (b - a);
}

int _seed(String s) => s.codeUnits.fold(7, (a, b) => (a * 31 + b) & 0x7fffffff);

class _Art {
  _Art(this.s, this.national, this.services, this.rnd);
  final Size s;
  final String national;
  final List<ServiceStat> services;
  final _R rnd;
  double get w => s.width;
  double get h => s.height;
  double get pad => s.width * _padK;
  bool get small => s.width < 200;
  Rect get full => Rect.fromLTWH(-pad, -pad, w + 2 * pad, h + 2 * pad);
  Offset p(double x, double y) => Offset(w * x, h * y);
}

typedef _Layer = void Function(Canvas c, _Art a);

final _cache = <String, List<ui.Image>>{};
final _pending = <String, Future<void>>{};
var _bytes = 0;

/// Baked faces are big (an inbox card is ~7 MB for its three layers), so the cache is bounded by memory, not count:
/// with a count limit, 19 numbers × (inbox size + list thumbnail) kept evicting each other and re-baking on every swipe.
const _budget = 160 << 20;

/// Bumped whenever a background bake finishes, so painters waiting on it repaint once.
final bakeTick = ValueNotifier<int>(0);

String _key(Skin skin, Size s, String national, List<ServiceStat> services) {
  final sig = services.map((e) => '${e.who.label}${e.msgs.length}').join(',');
  return '${skin.name}|$national|$sig|${s.width.round()}x${s.height.round()}';
}

int _size(List<ui.Image> l) => l.fold(0, (a, i) => a + i.width * i.height * 4);

void _put(String key, List<ui.Image> layers) {
  // A background bake can finish after the same face was baked on the spot; keep one copy.
  final old = _cache.remove(key);
  if (old != null) {
    _bytes -= _size(old);
    for (final i in old) {
      i.dispose();
    }
  }
  _cache[key] = layers;
  _bytes += _size(layers);
  while (_bytes > _budget && _cache.length > 1) {
    final k = _cache.keys.first;
    final old = _cache.remove(k)!;
    _bytes -= _size(old);
    for (final i in old) {
      i.dispose();
    }
  }
}

/// Bakes a face in the background (one layer per raster task) so it is ready before it scrolls into view.
/// Call it for the cards next to the one showing; painting a face that is not ready shows its colours for a frame or two.
/// A bake already under way is shared, so awaiting this always means "ready".
Future<void> prebakeLayered(Skin skin, Size s, String national, List<ServiceStat> services) {
  if (!layeredSkins.contains(skin) || s.isEmpty) return Future.value();
  final key = _key(skin, s, national, services);
  if (_cache.containsKey(key)) return Future.value();
  return _pending[key] ??= _bakeInBackground(key, skin, s, national, services);
}

Future<void> _bakeInBackground(String key, Skin skin, Size s, String national, List<ServiceStat> services) async {
  try {
    const k = 2.5;
    final a = _Art(s, national, services, _R(_seed(national) ^ (skin.index * 7919)));
    final out = <ui.Image>[];
    for (final layer in _faces[skin]!) {
      final rec = ui.PictureRecorder();
      final c = Canvas(rec);
      c.scale(k);
      c.translate(a.pad, a.pad);
      layer(c, a);
      final pic = rec.endRecording();
      out.add(await pic.toImage(((s.width + 2 * a.pad) * k).ceil(), ((s.height + 2 * a.pad) * k).ceil()));
      pic.dispose();
    }
    _put(key, out);
    bakeTick.value++;
  } finally {
    _pending.remove(key);
  }
}

/// Paints a layered face. [tilt] is -1..1 on each axis. With [eager] a face that is not baked yet is baked on the spot
/// (the pack reveal must never show a placeholder); otherwise it is baked in the background and its colours stand in.
void paintLayered(Canvas c, Size s, Skin skin, String national, List<ServiceStat> services, Offset tilt, {double pulse = 0, List<Color>? standIn, bool eager = false}) {
  final key = _key(skin, s, national, services);
  var layers = _cache.remove(key);
  if (layers != null) {
    _cache[key] = layers; // most recently used goes last
  } else if (eager) {
    layers = _bake(skin, s, national, services);
    _put(key, layers);
  } else {
    prebakeLayered(skin, s, national, services);
    final cols = standIn ?? const [Color(0xFF2A2D3A), Color(0xFF14161E)];
    final r = Offset.zero & s;
    c.drawRect(r, Paint()..shader = LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color.lerp(cols[0], const Color(0xFF000000), .35)!, Color.lerp(cols[1], const Color(0xFF000000), .5)!]).createShader(r));
    return;
  }
  final pad = s.width * _padK;
  final paint = Paint()..filterQuality = FilterQuality.medium;
  for (var i = 0; i < layers.length; i++) {
    final img = layers[i];
    final d = _depth[i];
    final shift = Offset(-tilt.dx * pad * .8 * d, -tilt.dy * pad * .8 * d);
    final dst = Rect.fromLTWH(-pad, -pad, s.width + 2 * pad, s.height + 2 * pad).shift(shift);
    c.drawImageRect(img, Rect.fromLTWH(0, 0, img.width.toDouble(), img.height.toDouble()), dst, paint);
  }
  _live(c, s, skin, tilt);
}

List<ui.Image> _bake(Skin skin, Size s, String national, List<ServiceStat> services) {
  const k = 2.5;
  final a = _Art(s, national, services, _R(_seed(national) ^ (skin.index * 7919)));
  final out = <ui.Image>[];
  for (final layer in _faces[skin]!) {
    final rec = ui.PictureRecorder();
    final c = Canvas(rec);
    c.scale(k);
    c.translate(a.pad, a.pad);
    layer(c, a);
    final pic = rec.endRecording();
    out.add(pic.toImageSync(((s.width + 2 * a.pad) * k).ceil(), ((s.height + 2 * a.pad) * k).ceil()));
    pic.dispose();
  }
  return out;
}

/// Things that must move every frame rather than be baked: specular sheen on silver, the drifting light cross on cloud.
void _live(Canvas c, Size s, Skin skin, Offset tilt) {
  final mx = (tilt.dx + 1) / 2, my = (tilt.dy + 1) / 2;
  switch (skin) {
    case Skin.silver:
      final x = s.width * (-.2 + mx * 1.4);
      final band = Rect.fromLTWH(x - s.width * .25, -s.height * .2, s.width * .5, s.height * 1.4);
      c.save();
      c.translate(band.center.dx, band.center.dy);
      c.rotate(.5);
      c.translate(-band.center.dx, -band.center.dy);
      c.drawRect(
          band,
          Paint()
            ..blendMode = BlendMode.softLight
            ..shader = const LinearGradient(colors: [Color(0x00FFFFFF), Color(0xCCFFFFFF), Color(0x00FFFFFF)], stops: [.2, .5, .8]).createShader(band));
      c.restore();
    case Skin.cloud:
      final lc = Offset(s.width * (.55 + mx * .14), s.height * (.38 + my * .1));
      c.drawCircle(lc, s.width * .09, Paint()..color = const Color(0x40FFFFFF)..maskFilter = MaskFilter.blur(BlurStyle.normal, s.width * .05));
      c.drawCircle(lc, 2.2, Paint()..color = const Color(0xFFFFFFFF));
    default:
      final g = Offset(s.width * (.15 + mx * .7), s.height * (.1 + my * .6));
      c.drawCircle(
          g,
          s.width * .55,
          Paint()
            ..blendMode = BlendMode.softLight
            ..shader = const RadialGradient(colors: [Color(0x66FFFFFF), Color(0x00FFFFFF)]).createShader(Rect.fromCircle(center: g, radius: s.width * .55)));
  }
}

// =====================================================================================================  toolkit

void _grain(Canvas c, Rect r, _R rnd, {double amount = 1, double light = .06, double dark = .08}) {
  final n = ((r.width * r.height / 8 * amount).round() ~/ 2) * 2;
  for (final (col, a) in [(const Color(0xFFFFFFFF), light), (const Color(0xFF000000), dark)]) {
    if (a <= 0) continue;
    for (var pass = 0; pass < 2; pass++) {
      final pts = Float32List(n);
      for (var i = 0; i < n; i += 2) {
        pts[i] = r.left + rnd.n() * r.width;
        pts[i + 1] = r.top + rnd.n() * r.height;
      }
      c.drawRawPoints(ui.PointMode.points, pts, Paint()
        ..color = col.withValues(alpha: a * (pass == 0 ? 1 : .6))
        ..strokeWidth = pass == 0 ? .7 : 1.3
        ..strokeCap = StrokeCap.round);
    }
  }
}

/// Airbrush speckle: dots thrown around a centre, dense in the middle.
void _spray(Canvas c, Offset o, double radius, Color col, int n, _R rnd, {double dot = 1.2}) {
  final p = Paint()..color = col;
  for (var i = 0; i < n; i++) {
    final a = rnd.n() * math.pi * 2, d = math.pow(rnd.n(), .7) * radius;
    c.drawCircle(o + Offset(math.cos(a), math.sin(a)) * d.toDouble(), rnd.r(.25, dot), p);
  }
}

/// Dry brush: a stroke made of bristles that thin out and break up, the way the posters paint skies and grass.
void _brush(Canvas c, Path path, double width, Color color, _R rnd, {int bristles = 12, double dry = .35, double taper = 1, double blur = 0}) {
  c.drawPath(
      _ribbonPath(path, (t, _) => width * (1 - taper * math.pow((2 * t - 1).abs(), 3)) * .9),
      Paint()
        ..color = color.withValues(alpha: color.a * .45)
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, width * .12 + blur));
  for (final m in path.computeMetrics()) {
    final len = m.length;
    final steps = math.max(2, (len / 3).ceil());
    final tg = [for (var i = 0; i <= steps; i++) m.getTangentForOffset(len * i / steps)!];
    final count = bristles * 2;
    for (var b = 0; b < count; b++) {
      final o = (rnd.n() - .5) * width;
      final paint = Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = width / bristles * rnd.r(.6, 2.6)
        ..strokeCap = StrokeCap.round
        ..color = color.withValues(alpha: color.a * rnd.r(.15, .75));
      if (blur > 0) paint.maskFilter = MaskFilter.blur(BlurStyle.normal, blur);
      final start = rnd.n() * dry * .3, end = 1 - rnd.n() * dry;
      final pp = Path();
      var pen = false;
      for (var i = 0; i <= steps; i++) {
        final t = i / steps;
        if (t < start) continue;
        if (t > end) break;
        final v = tg[i].vector;
        final nrm = Offset(-v.dy, v.dx);
        final k = 1 - taper * math.pow((2 * t - 1).abs(), 3);
        final pt = tg[i].position + nrm * o * k;
        if (!pen || rnd.n() < dry * .22) {
          pp.moveTo(pt.dx, pt.dy);
          pen = true;
        } else {
          pp.lineTo(pt.dx, pt.dy);
        }
      }
      c.drawPath(pp, paint);
    }
  }
}

/// A filled stroke whose width varies along the path: calligraphy, ribbons and hand-drawn marks.
Path _ribbonPath(Path path, double Function(double t, double angle) width) {
  final left = <Offset>[], right = <Offset>[];
  for (final m in path.computeMetrics()) {
    final len = m.length;
    final steps = math.max(2, (len / 1.5).ceil());
    for (var i = 0; i <= steps; i++) {
      final t = i / steps;
      final tg = m.getTangentForOffset(len * t)!;
      final v = tg.vector;
      final nrm = Offset(-v.dy, v.dx);
      final wv = width(t, math.atan2(v.dy, v.dx)) / 2;
      left.add(tg.position + nrm * wv);
      right.add(tg.position - nrm * wv);
    }
  }
  return Path()..addPolygon([...left, ...right.reversed], true);
}

double _taper(double t) => math.pow(math.sin(math.pi * t.clamp(0.0, 1.0)), .45).toDouble();

/// A quick hand-drawn mark: tapered ends, a little wobble.
void _mark(Canvas c, List<Offset> pts, double w, Color col, _R rnd) {
  final path = Path()..moveTo(pts.first.dx, pts.first.dy);
  for (var i = 1; i < pts.length; i++) {
    final a = pts[i - 1], b = pts[i];
    final mid = Offset.lerp(a, b, .5)! + Offset(rnd.r(-1, 1), rnd.r(-1, 1)) * (b - a).distance * .08;
    path.quadraticBezierTo(mid.dx, mid.dy, b.dx, b.dy);
  }
  c.drawPath(_ribbonPath(path, (t, _) => w * (.35 + .65 * _taper(t))), Paint()..color = col);
}

/// Four-pointed glint.
void _sparkle(Canvas c, Offset o, double k, Color col, {double thin = .12, double glow = 0, double wide = .75}) {
  if (glow > 0) c.drawCircle(o, k * glow, Paint()..color = col.withValues(alpha: .35)..maskFilter = MaskFilter.blur(BlurStyle.normal, k * glow * .6));
  final t = k * thin;
  final p = Path()
    ..moveTo(o.dx, o.dy - k)
    ..quadraticBezierTo(o.dx + t, o.dy - t, o.dx + k * wide, o.dy)
    ..quadraticBezierTo(o.dx + t, o.dy + t, o.dx, o.dy + k)
    ..quadraticBezierTo(o.dx - t, o.dy + t, o.dx - k * wide, o.dy)
    ..quadraticBezierTo(o.dx - t, o.dy - t, o.dx, o.dy - k)
    ..close();
  c.drawPath(p, Paint()..color = col);
}

Path _star5(Offset o, double r, double rot, {double inner = .45}) {
  final p = Path();
  for (var i = 0; i < 10; i++) {
    final a = rot - math.pi / 2 + i * math.pi / 5;
    final rr = i.isEven ? r : r * inner;
    final pt = o + Offset(math.cos(a), math.sin(a)) * rr;
    i == 0 ? p.moveTo(pt.dx, pt.dy) : p.lineTo(pt.dx, pt.dy);
  }
  return p..close();
}

Path _torn(Rect r, _R rnd, {double jag = 4, double step = 7}) {
  final p = Path();
  void edge(Offset a, Offset b, bool first) {
    final n = math.max(1, ((b - a).distance / step).ceil());
    final dir = (b - a) / (b - a).distance;
    final normal = Offset(-dir.dy, dir.dx);
    for (var i = 0; i <= n; i++) {
      final pt = Offset.lerp(a, b, i / n)! + normal * rnd.r(-jag, jag);
      first && i == 0 ? p.moveTo(pt.dx, pt.dy) : p.lineTo(pt.dx, pt.dy);
    }
  }

  edge(r.topLeft, r.topRight, true);
  edge(r.topRight, r.bottomRight, false);
  edge(r.bottomRight, r.bottomLeft, false);
  edge(r.bottomLeft, r.topLeft, false);
  return p..close();
}

/// A jagged line between two points (torn paper edge, lightning).
List<Offset> _jag(Offset a, Offset b, _R rnd, {double amp = 4, double step = 6}) {
  final n = math.max(1, ((b - a).distance / step).ceil());
  final dir = (b - a) / (b - a).distance;
  final normal = Offset(-dir.dy, dir.dx);
  return [for (var i = 0; i <= n; i++) Offset.lerp(a, b, i / n)! + normal * (i == 0 || i == n ? 0 : rnd.r(-amp, amp))];
}

void _text(Canvas c, String t, Offset at, double size, Color color, {FontWeight w = FontWeight.w800, double ls = 0, double angle = 0, double skew = 0, Paint? fg, String? f = 'Unbounded'}) {
  final tp = TextPainter(
    text: TextSpan(text: t, style: TextStyle(fontFamily: f, fontSize: size, fontWeight: w, color: fg == null ? color : null, foreground: fg, letterSpacing: ls, height: 1)),
    textDirection: TextDirection.ltr,
  )..layout();
  c.save();
  c.translate(at.dx, at.dy);
  c.rotate(angle);
  if (skew != 0) c.skew(skew, 0);
  tp.paint(c, Offset(-tp.width / 2, -tp.height / 2));
  c.restore();
}

/// Cloud: overlapping puffs with a shaded underside and a lit top.
void _puff(Canvas c, Offset o, double r, _R rnd, {required Color base, required Color shade, required Color light, double blur = 0, int n = 7, double flat = .3}) {
  final cs = [
    (o, r),
    for (var i = 0; i < n; i++) (o + Offset(rnd.r(-1.25, 1.25) * r, rnd.r(-.45, flat) * r), r * rnd.r(.45, .82)),
  ];
  MaskFilter? mf(double extra) => blur + extra > 0 ? MaskFilter.blur(BlurStyle.normal, blur + extra) : null;
  final sh = Paint()
    ..color = shade
    ..maskFilter = mf(r * .1);
  for (final (o2, r2) in cs) {
    c.drawCircle(o2 + Offset(r2 * .05, r2 * .16), r2, sh);
  }
  final bp = Paint()
    ..color = base
    ..maskFilter = mf(0);
  for (final (o2, r2) in cs) {
    c.drawCircle(o2, r2 * .94, bp);
  }
  final lp = Paint()
    ..color = light
    ..maskFilter = mf(r * .18);
  for (final (o2, r2) in cs) {
    c.drawCircle(o2 - Offset(r2 * .22, r2 * .32), r2 * .5, lp);
  }
}

/// The OwnLine cloud sprite: a soft bunny-shaped puff, sometimes carrying a letter (a message on its way).
void _sprite(Canvas c, Offset o, double k, {double angle = 0, bool letter = false, double blur = 0, double alpha = 1}) {
  c.save();
  c.translate(o.dx, o.dy);
  c.rotate(angle);
  final mf = blur > 0 ? MaskFilter.blur(BlurStyle.normal, blur) : null;
  Paint fill(Rect r) => Paint()
    ..maskFilter = mf
    ..shader = RadialGradient(center: const Alignment(-.35, -.45), radius: .95, colors: [
      const Color(0xFFFFFFFF).withValues(alpha: alpha),
      const Color(0xFFDDE8F3).withValues(alpha: alpha * .95),
      const Color(0xFF9DB4D2).withValues(alpha: alpha * .9),
    ], stops: const [0, .55, 1]).createShader(r);
  for (final sx in [-1.0, 1.0]) {
    c.save();
    c.translate(sx * k * .2, -k * .3);
    c.rotate(sx * .32);
    final er = Rect.fromCenter(center: Offset(0, -k * .3), width: k * .26, height: k * .66);
    c.drawRRect(RRect.fromRectAndRadius(er, Radius.circular(k * .13)), fill(er));
    c.restore();
  }
  final body = Rect.fromCenter(center: Offset.zero, width: k * 1.2, height: k * .95);
  c.drawOval(body, fill(body));
  if (blur == 0) {
    final eye = Paint()..color = const Color(0xFF22334A).withValues(alpha: alpha);
    c.drawOval(Rect.fromCenter(center: Offset(-k * .17, -k * .02), width: k * .07, height: k * .1), eye);
    c.drawOval(Rect.fromCenter(center: Offset(k * .17, -k * .02), width: k * .07, height: k * .1), eye);
    final blush = Paint()..color = const Color(0x66F49AB8);
    c.drawOval(Rect.fromCenter(center: Offset(-k * .28, k * .1), width: k * .14, height: k * .07), blush);
    c.drawOval(Rect.fromCenter(center: Offset(k * .28, k * .1), width: k * .14, height: k * .07), blush);
  }
  if (letter) {
    c.save();
    c.translate(k * .5, k * .22);
    c.rotate(-.25);
    final lr = Rect.fromCenter(center: Offset.zero, width: k * .5, height: k * .34);
    c.drawRect(lr.shift(const Offset(.8, 1.2)), Paint()..color = const Color(0x55223355));
    c.drawRect(lr, Paint()..color = const Color(0xFFFDFBF5));
    c.drawPath(
        Path()
          ..moveTo(lr.left, lr.top)
          ..lineTo(lr.center.dx, lr.center.dy + k * .02)
          ..lineTo(lr.right, lr.top),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = k * .025
          ..color = const Color(0xFF5A739C));
    c.drawCircle(lr.center + Offset(0, k * .06), k * .04, Paint()..color = const Color(0xFFE8322F));
    c.restore();
  }
  c.restore();
}

// =====================================================================================================  faces

final Map<Skin, List<_Layer>> _faces = {
  Skin.street: [_streetBack, _streetMid, _streetFront],
  Skin.cloud: [_cloudBack, _cloudMid, _cloudFront],
  Skin.stars: [_starsBack, _starsMid, _starsFront],
  Skin.crimson: [_crimsonBack, _crimsonMid, _crimsonFront],
  Skin.twin: [_twinBack, _twinMid, _twinFront],
  Skin.hill: [_hillBack, _hillMid, _hillFront],
  Skin.silver: [_silverBack, _silverMid, _silverFront],
  Skin.guofeng: [_guoBack, _guoMid, _guoFront],
};

// ----------------------------------------------------------------------------------------------- 涂鸦
void _streetBack(Canvas c, _Art a) {
  final f = a.full;
  c.drawRect(f, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF151827), Color(0xFF0A0B14), Color(0xFF111A2A)]).createShader(f));
  final haze = Paint()..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .12);
  c.drawCircle(a.p(.9, .25), a.w * .3, haze..color = const Color(0x803B3A7A));
  c.drawCircle(a.p(.15, .95), a.w * .25, haze..color = const Color(0x55224C9A));
  // Torn photo fragments in dull green.
  final rnd = a.rnd;
  for (final (x, y, ww, hh, ang, col) in [
    (-.06, -.04, .26, .46, -.06, const Color(0xFF2E5A4A)),
    (.62, -.08, .2, .26, .1, const Color(0xFF3B6E5A)),
    (.86, .5, .2, .3, -.12, const Color(0xFF2F5560)),
  ]) {
    c.save();
    final r = Rect.fromLTWH(a.w * x, a.h * y, a.w * ww, a.h * hh);
    c.translate(r.center.dx, r.center.dy);
    c.rotate(ang);
    final local = Rect.fromCenter(center: Offset.zero, width: r.width, height: r.height);
    final path = _torn(local, rnd, jag: 2.5);
    c.drawPath(path, Paint()..color = col);
    c.save();
    c.clipPath(path);
    _brush(c, Path()..moveTo(local.left + local.width * .3, local.top)..lineTo(local.left + local.width * .45, local.bottom), local.width * .35, const Color(0x66101A18), rnd, bristles: 8);
    c.restore();
    c.restore();
  }
  // Blue spray tag.
  _brush(c, Path()..moveTo(a.w * .05, a.h * .62)..quadraticBezierTo(a.w * .3, a.h * .5, a.w * .55, a.h * .58), a.h * .14, const Color(0x4D3D5BD9), rnd, bristles: 16, dry: .5);
  _grain(c, f, rnd, light: .05, dark: .1);
}

void _streetMid(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Hand-lettered banner.
  final banner = Path()
    ..moveTo(a.w * .46, a.h * .32)
    ..cubicTo(a.w * .62, a.h * .2, a.w * .84, a.h * .22, a.w * 1.1, a.h * .16)
    ..lineTo(a.w * 1.1, a.h * .46)
    ..cubicTo(a.w * .86, a.h * .5, a.w * .68, a.h * .44, a.w * .5, a.h * .54)
    ..close();
  c.drawPath(banner.shift(const Offset(2, 4)), Paint()..color = const Color(0x80000000)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 4));
  c.drawPath(banner, Paint()..shader = LinearGradient(begin: Alignment.centerLeft, end: Alignment.centerRight, colors: const [Color(0xFFDCE1F2), Color(0xFFF7F6F2), Color(0xFFBFC8E6)]).createShader(banner.getBounds()));
  _text(c, 'OWN YOUR', a.p(.73, .31), a.w * .032, const Color(0xFF3D5BD9), angle: -.1, skew: -.2, w: FontWeight.w900);
  _text(c, 'LINE', a.p(.8, .4), a.w * .075, const Color(0xFF3D5BD9), angle: -.08, skew: -.25, w: FontWeight.w900, ls: 1);
  // Speech bubbles.
  void bubble(Offset at, double rx, double ry, Offset tail, Color fill, String t, Color tc, double ang, {String? font}) {
    c.save();
    c.translate(at.dx, at.dy);
    c.rotate(ang);
    final oval = Path()..addOval(Rect.fromCenter(center: Offset.zero, width: rx * 2, height: ry * 2));
    final tl = Path()
      ..moveTo(-rx * .2, ry * .6)
      ..lineTo(tail.dx, tail.dy)
      ..lineTo(rx * .25, ry * .7)
      ..close();
    final shape = Path.combine(PathOperation.union, oval, tl);
    c.drawPath(shape.shift(const Offset(2, 3)), Paint()..color = const Color(0x99000000));
    c.drawPath(shape, Paint()..color = fill);
    c.drawPath(shape, Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.4
      ..color = const Color(0xFF0A0B14));
    _text(c, t, Offset.zero, ry * 1.0, tc, w: FontWeight.w900, f: font, skew: -.1);
    c.restore();
  }

  bubble(a.p(.36, .26), a.w * .06, a.h * .085, Offset(-a.w * .05, a.h * .14), const Color(0xFFC8F04A), '叮', const Color(0xFF2A1F5C), -.12, font: null);
  bubble(a.p(.56, .14), a.w * .045, a.h * .06, Offset(a.w * .04, a.h * .1), const Color(0xFF6A4BE0), '!!', const Color(0xFFE9FF7A), .15);
  // Polaroids: one per service that has sent a code (a NEW one while there are none).
  final list = a.services.take(3).toList();
  final shots = list.isEmpty ? [('N', 'NEW', const Color(0xFFFF8A3D))] : [for (final sv in list) (sv.who.initial, sv.who.label.toUpperCase(), sv.who.color)];
  const spots = [(.8, .72, -.12), (.94, .58, .14), (.34, .5, .08)];
  for (var i = 0; i < shots.length; i++) {
    final (ini, cap, tint) = shots[i];
    final (x, y, ang) = spots[i];
    final wd = a.w * .13;
    c.save();
    c.translate(a.w * x, a.h * y);
    c.rotate(ang);
    final r = Rect.fromCenter(center: Offset.zero, width: wd, height: wd * 1.2);
    c.drawRect(r.shift(const Offset(1.5, 3)), Paint()..color = const Color(0x88000000)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2.5));
    c.drawRect(r, Paint()..color = const Color(0xFFF1ECE2));
    final img = Rect.fromLTRB(r.left + wd * .08, r.top + wd * .08, r.right - wd * .08, r.top + wd * .9);
    c.drawRect(img, Paint()..shader = LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color.lerp(tint, const Color(0xFF000000), .2)!, Color.lerp(tint, const Color(0xFF000000), .65)!]).createShader(img));
    c.save();
    c.clipRect(img);
    c.drawCircle(img.center + Offset(wd * .14, -wd * .1), wd * .3, Paint()..color = Color.lerp(tint, const Color(0xFFFFFFFF), .55)!.withValues(alpha: .55)..maskFilter = MaskFilter.blur(BlurStyle.normal, wd * .1));
    c.restore();
    _text(c, ini, img.center, wd * .4, const Color(0xFFFFFFFF), w: FontWeight.w900);
    if (!a.small) _text(c, cap.length > 9 ? cap.substring(0, 9) : cap, Offset(0, r.bottom - wd * .15), wd * .11, const Color(0xFF1A1A22), w: FontWeight.w800, skew: -.15, f: 'Manrope');
    c.drawRect(Rect.fromCenter(center: Offset(0, r.top), width: wd * .45, height: wd * .13), Paint()..color = const Color(0xB3E9DFC2));
    c.restore();
  }
  // Outlined stars.
  final so = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = 1.6
    ..strokeJoin = StrokeJoin.round;
  c.drawPath(_star5(a.p(.62, .62), a.w * .028, .2), so..color = const Color(0xFF3D8BFF));
  c.drawPath(_star5(a.p(.2, .3), a.w * .02, -.3), so..color = const Color(0xFFC8F04A));
  _grain(c, a.full, rnd, amount: .3, light: .04, dark: .05);
}

void _streetFront(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Torn white paper framing the left edge and the top-left corner.
  final edge = _jag(Offset(a.w * .035, -a.pad), Offset(a.w * .025, a.h + a.pad), rnd, amp: 2.6, step: 5);
  final strip = Path()..moveTo(-a.pad, -a.pad);
  for (final p in edge) {
    strip.lineTo(p.dx, p.dy);
  }
  strip
    ..lineTo(-a.pad, a.h + a.pad)
    ..close();
  c.drawPath(strip.shift(const Offset(2, 0)), Paint()..color = const Color(0x99000000)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 3));
  c.drawPath(strip, Paint()..color = const Color(0xFFEDE8DE));
  final corner = Path()..moveTo(-a.pad, -a.pad);
  for (final p in _jag(Offset(a.w * .2, -a.pad), Offset(-a.pad, a.h * .2), rnd, amp: 3, step: 5)) {
    corner.lineTo(p.dx, p.dy);
  }
  corner.close();
  c.drawPath(corner.shift(const Offset(1.5, 2)), Paint()..color = const Color(0x99000000)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 3));
  c.drawPath(corner, Paint()..color = const Color(0xFFE4DED2));
  // Red marks: ticks, zigzags, vibration lines, a cross.
  const red = Color(0xFFE8322F);
  final sw = a.w * .009;
  void ticks(Offset o, double ang) {
    for (var i = 0; i < 3; i++) {
      final d = Offset(math.cos(ang), math.sin(ang)) * a.w * .03;
      final q = o + Offset(i * a.w * .014, i * a.w * .004);
      _mark(c, [q, q + d], sw * .9, red, rnd);
    }
  }

  ticks(a.p(.24, .12), -1.2);
  ticks(a.p(.74, .06), -1.1);
  _mark(c, [a.p(.46, .08), a.p(.49, .02), a.p(.52, .09), a.p(.55, .03)], sw, red, rnd);
  _mark(c, [a.p(.66, .9), a.p(.69, .84), a.p(.72, .91), a.p(.75, .85), a.p(.78, .92)], sw, red, rnd);
  for (var i = 0; i < 3; i++) {
    final r = a.w * (.025 + i * .014);
    final o = a.p(.44, .26);
    final arc = Path()..addArc(Rect.fromCircle(center: o, radius: r), -.6, 1.0);
    c.drawPath(_ribbonPath(arc, (t, _) => sw * .8 * _taper(t)), Paint()..color = red);
  }
  // Neon star breaking out of the corner.
  final st = _star5(a.p(1.0, 1.04), a.w * .075, .25, inner: .5);
  c.drawPath(st.shift(const Offset(2, 3)), Paint()..color = const Color(0xAA000000));
  c.drawPath(st, Paint()..color = const Color(0xFFC8F04A));
  c.drawPath(st, Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = 1.4
    ..color = const Color(0xFF0A0B14));
  c.drawPath(_star5(a.p(1.0, 1.04), a.w * .035, .25, inner: .5), Paint()..color = const Color(0xFF2BB37A));
}

// ----------------------------------------------------------------------------------------------- 云海
void _cloudBack(Canvas c, _Art a) {
  final f = a.full;
  c.drawRect(f, Paint()..shader = const RadialGradient(center: Alignment(.25, -.1), radius: 1.1, colors: [Color(0xFF4F7FD0), Color(0xFF2E5299), Color(0xFF1B2C55)], stops: [0, .5, 1]).createShader(f));
  final rnd = a.rnd;
  // Light cross.
  final lc = a.p(.62, .44);
  for (final ang in [.5, -1.1]) {
    final d = Offset(math.cos(ang), math.sin(ang)) * a.w * 1.2;
    c.drawLine(lc - d, lc + d, Paint()..strokeWidth = a.w * .02..color = const Color(0x22FFFFFF)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .012));
    c.drawLine(lc - d, lc + d, Paint()..strokeWidth = .9..color = const Color(0xCCFFFFFF));
  }
  c.drawCircle(lc, a.w * .1, Paint()..color = const Color(0x40FFFFFF)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .06));
  // Planet low on the left, moon on the right.
  final pc = a.p(.08, .98), pr = a.w * .34;
  c.drawCircle(pc, pr, Paint()..shader = RadialGradient(center: const Alignment(.4, -.6), colors: const [Color(0xFFB7CBE4), Color(0xFF6283B4), Color(0xFF2B4778)], stops: const [0, .5, 1]).createShader(Rect.fromCircle(center: pc, radius: pr)));
  c.save();
  c.clipPath(Path()..addOval(Rect.fromCircle(center: pc, radius: pr)));
  for (var i = 0; i < 9; i++) {
    c.drawCircle(pc + Offset(rnd.r(-.8, .8), rnd.r(-.9, .2)) * pr, pr * rnd.r(.05, .14), Paint()..color = const Color(0x262B4778)..maskFilter = MaskFilter.blur(BlurStyle.normal, pr * .04));
  }
  _grain(c, Rect.fromCircle(center: pc, radius: pr), rnd, light: .1, dark: .08);
  c.restore();
  c.drawCircle(pc, pr, Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = 1.6
    ..color = const Color(0x99E4EEFF)
    ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2.5));
  final mc = a.p(.97, .44), mr = a.w * .1;
  c.drawCircle(mc, mr, Paint()..shader = RadialGradient(center: const Alignment(-.4, -.3), colors: const [Color(0xFFF1F4F7), Color(0xFFBFCAD8)]).createShader(Rect.fromCircle(center: mc, radius: mr)));
  c.save();
  c.clipPath(Path()..addOval(Rect.fromCircle(center: mc, radius: mr)));
  _spray(c, mc + Offset(mr * .2, mr * .1), mr * .8, const Color(0x337A8CA8), 90, rnd, dot: 1.4);
  c.restore();
  // Distant glints.
  for (var i = 0; i < 14; i++) {
    final o = a.p(rnd.r(.25, .95), rnd.r(.15, .6));
    c.drawCircle(o, rnd.r(.4, 1.1), Paint()..color = Color.fromRGBO(255, 255, 255, rnd.r(.4, .9)));
  }
  _grain(c, f, rnd, light: .05, dark: .06);
}

void _cloudMid(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Branch sweeping across the top.
  final branch = Path()
    ..moveTo(-a.pad, a.h * .24)
    ..cubicTo(a.w * .2, a.h * .02, a.w * .55, a.h * .0, a.w + a.pad, a.h * .1);
  c.drawPath(_ribbonPath(branch, (t, _) => a.h * (.09 - .05 * t)), Paint()..color = const Color(0xFF16213A));
  _brush(c, branch.shift(Offset(0, a.h * .02)), a.h * .02, const Color(0x996D8BBF), rnd, bristles: 5, dry: .6);
  final twig = Path()
    ..moveTo(a.w * .62, a.h * .02)
    ..quadraticBezierTo(a.w * .7, a.h * .12, a.w * .66, a.h * .22);
  c.drawPath(_ribbonPath(twig, (t, _) => a.h * .03 * (1 - t * .8)), Paint()..color = const Color(0xFF16213A));
  // Sprites, one carrying a letter.
  _sprite(c, a.p(.74, .5), a.w * .1, angle: .15, letter: true);
  _sprite(c, a.p(.86, .7), a.w * .055, angle: -.3);
  _sprite(c, a.p(.46, .32), a.w * .04, angle: .4, alpha: .85);
  // Big glints.
  _sparkle(c, a.p(.86, .26), a.w * .05, const Color(0xF2FFFFFF), glow: 1.4);
  _sparkle(c, a.p(.3, .4), a.w * .025, const Color(0xE6FFFFFF), glow: 1.2);
  _sparkle(c, a.p(.56, .66), a.w * .018, const Color(0xCCFFFFFF));
}

void _cloudFront(Canvas c, _Art a) {
  final rnd = a.rnd;
  const base = Color(0xFFF2F3EC), shade = Color(0xFFA6B6C8), light = Color(0xFFFFFFFF);
  _puff(c, a.p(.6, 1.14), a.w * .11, rnd, base: base, shade: shade, light: light, blur: 1.5, n: 8);
  _puff(c, a.p(1.04, .58), a.w * .09, rnd, base: base, shade: shade, light: light, blur: 2);
  _puff(c, a.p(-.02, -.02), a.w * .09, rnd, base: base.withValues(alpha: .9), shade: shade.withValues(alpha: .8), light: light, blur: 5);
  _spray(c, a.p(.62, 1.02), a.w * .16, const Color(0x99FFFFFF), 120, rnd, dot: 1);
  _spray(c, a.p(1.0, .56), a.w * .12, const Color(0x80FFFFFF), 70, rnd, dot: 1);
  _spray(c, a.p(.02, .08), a.w * .12, const Color(0x80FFFFFF), 60, rnd, dot: 1);
  // An out-of-focus sprite drifting past the lens.
  _sprite(c, a.p(1.02, .2), a.w * .16, angle: -.5, blur: a.w * .02, alpha: .75);
}

// ----------------------------------------------------------------------------------------------- 星图
void _starsBack(Canvas c, _Art a) {
  final f = a.full;
  final rnd = a.rnd;
  c.drawRect(f, Paint()..shader = const RadialGradient(center: Alignment(.6, -.4), radius: 1.3, colors: [Color(0xFF18234F), Color(0xFF070A18)]).createShader(f));
  _brush(c, Path()..moveTo(-a.pad, a.h * .9)..quadraticBezierTo(a.w * .4, a.h * .5, a.w + a.pad, a.h * .1), a.h * .5, const Color(0x403B2E8E), rnd, bristles: 22, dry: .5, blur: 3);
  _brush(c, Path()..moveTo(a.w * .2, a.h * 1.1)..quadraticBezierTo(a.w * .6, a.h * .7, a.w + a.pad, a.h * .5), a.h * .3, const Color(0x3322A0B8), rnd, bristles: 16, dry: .5, blur: 3);
  final grid = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = .5
    ..color = const Color(0x1AFFFFFF);
  final pole = Offset(a.w * 1.05, -a.h * .2);
  for (var r = a.w * .3; r < a.w * 1.6; r += a.w * .16) {
    c.drawCircle(pole, r, grid);
  }
  for (var ang = 1.6; ang < 3.2; ang += .22) {
    c.drawLine(pole, pole + Offset(math.cos(ang), math.sin(ang)) * a.w * 1.7, grid);
  }
  _grain(c, f, rnd, light: .05, dark: .08);
}

int _hash(String s) => s.codeUnits.fold(5381, (h, c) => ((h << 5) + h + c) & 0x7fffffff);

void _starsMid(Canvas c, _Art a) {
  final rnd = a.rnd;
  final dust = Paint();
  for (var i = 0; i < 140; i++) {
    dust.color = Color.fromRGBO(255, 255, 255, rnd.r(.12, .6));
    c.drawCircle(Offset(rnd.n() * a.w, rnd.n() * a.h), rnd.r(.25, 1.0), dust);
  }
  final chron = a.services.toList()..sort((x, y) => x.msgs.last.receivedAt.compareTo(y.msgs.last.receivedAt));
  Offset place(ServiceStat sv) {
    final h = _hash(sv.who.label);
    return Offset(a.w * (.36 + (h % 1000) / 1000 * .5), a.h * (.24 + ((h ~/ 1000) % 1000) / 1000 * .26));
  }

  if (chron.isEmpty) {
    final at = a.p(.72, .3);
    c.drawCircle(at, 7, Paint()..color = const Color(0x40FFFFFF)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5));
    c.drawCircle(at, 1.6, Paint()..color = const Color(0x99FFFFFF));
    if (!a.small) _text(c, L('等待第一颗星', 'Waiting for the first star'), at + const Offset(30, -6), 7.5, const Color(0x80FFFFFF), w: FontWeight.w600, f: null);
    return;
  }
  for (var i = 1; i < chron.length; i++) {
    final p0 = place(chron[i - 1]), p1 = place(chron[i]);
    for (final off in [Offset.zero, const Offset(.6, .5)]) {
      final path = Path()..moveTo(p0.dx + off.dx, p0.dy + off.dy);
      final mid = Offset.lerp(p0, p1, .5)! + Offset(rnd.r(-2, 2), rnd.r(-2, 2));
      path.quadraticBezierTo(mid.dx, mid.dy, p1.dx + off.dx, p1.dy + off.dy);
      c.drawPath(path, Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = .6
        ..color = const Color(0x66FFFFFF));
    }
  }
  final taken = <Rect>[];
  for (final sv in chron) {
    final at = place(sv);
    final n = sv.msgs.length;
    final r = 1.6 + math.min(n, 12) * .32;
    final col = Color.lerp(sv.who.color, const Color(0xFFFFFFFF), .45)!;
    // Chromatic halo: pink and cyan split around the star, as the posters do with their suns.
    c.drawCircle(at + Offset(-r * .8, 0), r * 3.4, Paint()..color = const Color(0x40FF7AB6)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * 2));
    c.drawCircle(at + Offset(r * .8, 0), r * 3.4, Paint()..color = const Color(0x405EE6FF)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * 2));
    c.drawCircle(at, r * 4, Paint()..color = col.withValues(alpha: .35)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * 2.4));
    _sparkle(c, at, r * 3.6, col.withValues(alpha: .85), thin: .07, wide: 1);
    c.drawCircle(at, r, Paint()..color = const Color(0xFFFFFFFF));
    if (!a.small) {
      final tp = TextPainter(
        text: TextSpan(text: sv.who.label.toUpperCase(), style: const TextStyle(fontFamily: 'Manrope', fontSize: 6.8, fontWeight: FontWeight.w800, color: Color(0xB3FFFFFF), letterSpacing: 1)),
        textDirection: TextDirection.ltr,
      )..layout();
      final right = Rect.fromLTWH(at.dx + r + 4, at.dy - tp.height - 1, tp.width, tp.height);
      final left = right.shift(Offset(-tp.width - (r + 4) * 2, 0));
      final below = right.shift(Offset(-tp.width / 2 - r - 4, tp.height + r * 2 + 4));
      for (final box in [right, left, below]) {
        if (box.left < 4 || box.right > a.w - 4 || taken.any((t) => t.overlaps(box.inflate(2)))) continue;
        taken.add(box);
        tp.paint(c, box.topLeft);
        break;
      }
    }
  }
}

void _starsFront(Canvas c, _Art a) {
  c.drawCircle(a.p(.02, .1), a.w * .07, Paint()..color = const Color(0x339F7AEA)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .03));
  c.drawCircle(a.p(1.0, .92), a.w * .09, Paint()..color = const Color(0x2622D3EE)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .04));
  _sparkle(c, a.p(.94, .66), a.w * .03, const Color(0xCCFFFFFF), glow: 1.5, thin: .08);
  _sparkle(c, a.p(.2, .26), a.w * .016, const Color(0x99FFFFFF), thin: .08);
}

// ----------------------------------------------------------------------------------------------- 赤夜
void _crimsonBack(Canvas c, _Art a) {
  final f = a.full;
  final rnd = a.rnd;
  c.drawRect(f, Paint()..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFF1C2B31), Color(0xFF121A1D), Color(0xFF0B1012)]).createShader(f));
  // Gothic windows glowing red.
  for (final (cx, ww) in [(.5, .12), (.72, .13), (.92, .1)]) {
    final x0 = a.w * (cx - ww / 2), x1 = a.w * (cx + ww / 2), top = a.h * .1, bottom = a.h * .8;
    final arch = Path()
      ..moveTo(x0, bottom)
      ..lineTo(x0, top + (x1 - x0) * .7)
      ..quadraticBezierTo(x0, top + (x1 - x0) * .1, (x0 + x1) / 2, top)
      ..quadraticBezierTo(x1, top + (x1 - x0) * .1, x1, top + (x1 - x0) * .7)
      ..lineTo(x1, bottom)
      ..close();
    final b = arch.getBounds();
    c.drawPath(arch, Paint()..color = const Color(0x66C2412F)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .05));
    c.drawPath(arch, Paint()..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFF7A2318), Color(0xFFD4492F), Color(0xFF8E2A1C)], stops: [0, .55, 1]).createShader(b));
    c.save();
    c.clipPath(arch);
    _brush(c, Path()..moveTo(b.left, b.bottom)..quadraticBezierTo(b.center.dx, b.center.dy, b.right, b.top + b.height * .3), b.width * .5, const Color(0x55220806), rnd, bristles: 8, dry: .6);
    final mull = Paint()
      ..color = const Color(0xFF0E1517)
      ..strokeWidth = a.w * .008;
    c.drawLine(Offset(b.center.dx, b.top + b.height * .12), Offset(b.center.dx, b.bottom), mull);
    for (final t in [.42, .66]) {
      c.drawLine(Offset(b.left, b.top + b.height * t), Offset(b.right, b.top + b.height * t), mull);
    }
    c.restore();
    c.drawPath(arch, Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = a.w * .012
      ..color = const Color(0xFF0E1517));
  }
  // Round mirrors between the windows.
  for (final x in [.61, .83]) {
    final o = a.p(x, .3);
    c.drawCircle(o, a.w * .03, Paint()..color = const Color(0xFF0D1416));
    c.drawCircle(o, a.w * .03, Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2
      ..color = const Color(0x664A8B96));
  }
  _grain(c, f, rnd, light: .04, dark: .1);
}

void _crimsonMid(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Table with a red cloth.
  final cloth = Path()
    ..moveTo(-a.pad, a.h * .8)
    ..quadraticBezierTo(a.w * .5, a.h * .74, a.w + a.pad, a.h * .78)
    ..lineTo(a.w + a.pad, a.h + a.pad)
    ..lineTo(-a.pad, a.h + a.pad)
    ..close();
  c.drawPath(cloth, Paint()..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFA12A1E), Color(0xFF5A130C)]).createShader(cloth.getBounds()));
  c.save();
  c.clipPath(cloth);
  for (var i = 0; i < 4; i++) {
    final x = a.w * rnd.r(.1, .95);
    _brush(c, Path()..moveTo(x, a.h * .78)..lineTo(x + a.w * .04, a.h * 1.05), a.w * .03, const Color(0x55300805), rnd, bristles: 6);
  }
  c.drawLine(Offset(-a.pad, a.h * .8), Offset(a.w + a.pad, a.h * .77), Paint()..strokeWidth = 1.2..color = const Color(0x80FF8A6A));
  c.restore();
  // Plate.
  final plate = Rect.fromCenter(center: a.p(.72, .9), width: a.w * .2, height: a.h * .07);
  c.drawOval(plate, Paint()..color = const Color(0xFFE7E2DA));
  c.drawOval(plate.deflate(a.w * .015), Paint()..color = const Color(0xFFCFC8BE));
  // Candles on the right.
  for (final (x, top) in [(.86, .4), (.94, .48)]) {
    final r = Rect.fromLTRB(a.w * (x - .018), a.h * top, a.w * (x + .018), a.h * .79);
    c.drawRect(r, Paint()..shader = const LinearGradient(colors: [Color(0xFFBDB4A8), Color(0xFFF7F1E6), Color(0xFFCFC6B8)]).createShader(r));
    c.drawPath(Path()..moveTo(r.left, r.top)..quadraticBezierTo(r.left - 1, r.top + a.h * .06, r.left + 1.5, r.top + a.h * .08)..lineTo(r.left + 3, r.top), Paint()..color = const Color(0xFFF7F1E6));
    final fl = Offset(r.center.dx, r.top - a.h * .045);
    c.drawCircle(fl, a.w * .09, Paint()..color = const Color(0x40FFB45A)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .06));
    c.drawCircle(fl, a.w * .03, Paint()..color = const Color(0x80FFD27A)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .015));
    final flame = Path()
      ..moveTo(fl.dx, fl.dy - a.h * .04)
      ..quadraticBezierTo(fl.dx + a.w * .014, fl.dy + a.h * .01, fl.dx, fl.dy + a.h * .028)
      ..quadraticBezierTo(fl.dx - a.w * .014, fl.dy + a.h * .01, fl.dx, fl.dy - a.h * .04);
    c.drawPath(flame, Paint()..color = const Color(0xFFFFF4D6));
    c.drawLine(Offset(fl.dx, r.top), Offset(fl.dx, r.top - a.h * .01), Paint()..strokeWidth = 1..color = const Color(0xFF2A1A12));
  }
  // Cyan motes in the air.
  for (var i = 0; i < 46; i++) {
    final o = a.p(rnd.r(0, 1), rnd.r(0, .8));
    final r = rnd.r(.4, 1.5);
    if (r > 1.1) c.drawCircle(o, r * 3, Paint()..color = const Color(0x337FE3F0)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * 2));
    c.drawCircle(o, r * .6, Paint()..color = Color.fromRGBO(160, 240, 250, rnd.r(.4, .9)));
  }
}

void _crimsonFront(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Velvet curtains: top-left swag and a fall down the left edge.
  Shader folds(Rect r, bool vertical) => LinearGradient(
        begin: vertical ? Alignment.centerLeft : Alignment.topLeft,
        end: vertical ? Alignment.centerRight : Alignment.bottomRight,
        colors: const [Color(0xFF5E120C), Color(0xFFC0321F), Color(0xFF7A170F), Color(0xFFD9452B), Color(0xFF6A140D), Color(0xFFB12B1B), Color(0xFF4E0E09)],
      ).createShader(r);
  final swag = Path()
    ..moveTo(-a.pad, -a.pad)
    ..lineTo(a.w * .38, -a.pad)
    ..cubicTo(a.w * .3, a.h * .1, a.w * .12, a.h * .16, a.w * .06, a.h * .3)
    ..cubicTo(a.w * .04, a.h * .5, a.w * .05, a.h * .7, a.w * .02, a.h + a.pad)
    ..lineTo(-a.pad, a.h + a.pad)
    ..close();
  c.drawPath(swag.shift(Offset(a.w * .01, a.h * .02)), Paint()..color = const Color(0xAA000000)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .02));
  c.drawPath(swag, Paint()
    ..shader = folds(swag.getBounds(), true)
    ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 1.2));
  c.save();
  c.clipPath(swag);
  _brush(c, Path()..moveTo(a.w * .3, -a.pad)..cubicTo(a.w * .22, a.h * .12, a.w * .08, a.h * .2, a.w * .02, a.h * .5), a.w * .04, const Color(0x66FF8A6A), rnd, bristles: 7, dry: .5, blur: 1.5);
  c.restore();
  // Tassel.
  final t0 = a.p(.07, .34);
  c.drawLine(t0, t0 + Offset(0, a.h * .08), Paint()..strokeWidth = 1.2..color = const Color(0xFFC9A24B));
  c.drawOval(Rect.fromCenter(center: t0 + Offset(0, a.h * .1), width: a.w * .02, height: a.h * .05), Paint()..color = const Color(0xFFC9A24B));
  // Out-of-focus grass in the right corner.
  for (var i = 0; i < 7; i++) {
    final x = a.w * rnd.r(.92, 1.06);
    final blade = Path()
      ..moveTo(x, a.h + a.pad)
      ..quadraticBezierTo(x - a.w * rnd.r(.02, .08), a.h * .8, x - a.w * rnd.r(.04, .14), a.h * rnd.r(.55, .72));
    c.drawPath(_ribbonPath(blade, (t, _) => a.w * .014 * (1 - t)), Paint()..color = const Color(0xCC1E3A2A)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .006));
  }
}

// ----------------------------------------------------------------------------------------------- 双生
void _twinBack(Canvas c, _Art a) {
  final f = a.full;
  final rnd = a.rnd;
  c.drawRect(f, Paint()..color = const Color(0xFF171C21));
  _brush(c, Path()..moveTo(-a.pad, a.h * .3)..quadraticBezierTo(a.w * .25, a.h * .1, a.w * .55, a.h * .2), a.h * .4, const Color(0x66283647), rnd, bristles: 18, dry: .5);
  _brush(c, Path()..moveTo(-a.pad, a.h * .95)..quadraticBezierTo(a.w * .3, a.h * .7, a.w * .6, a.h * .85), a.h * .3, const Color(0x557C2F2B), rnd, bristles: 14, dry: .55);
  // Cold half.
  final cold = Path()
    ..moveTo(a.w * .56, -a.pad)
    ..lineTo(a.w + a.pad, -a.pad)
    ..lineTo(a.w + a.pad, a.h + a.pad)
    ..lineTo(a.w * .7, a.h + a.pad)
    ..close();
  c.drawPath(cold, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF6E8BB8), Color(0xFF41608F), Color(0xFF2B4369)]).createShader(cold.getBounds()));
  c.save();
  c.clipPath(cold);
  for (var i = 0; i < 4; i++) {
    final y = a.h * rnd.r(.1, .9);
    _brush(c, Path()..moveTo(a.w * .55, y)..quadraticBezierTo(a.w * .8, y - a.h * .1, a.w + a.pad, y + a.h * .05), a.h * rnd.r(.08, .18), const Color(0x55C9D6F0), rnd, bristles: 12, dry: .6);
  }
  c.restore();
  _grain(c, f, rnd, amount: 1.3, light: .07, dark: .1);
}

void _twinMid(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Lightning along the seam.
  final bolt = _jag(a.p(.56, -.05), a.p(.7, 1.05), rnd, amp: a.w * .02, step: a.h * .06);
  final bp = Path()..addPolygon(bolt, false);
  c.drawPath(bp, Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = a.w * .03
    ..color = const Color(0x667FB2FF)
    ..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .02));
  c.drawPath(bp, Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = 1.6
    ..strokeJoin = StrokeJoin.round
    ..color = const Color(0xFFF4F8FF));
  for (final i in [3, 6, 10]) {
    if (i >= bolt.length) continue;
    final fork = _jag(bolt[i], bolt[i] + Offset(a.w * rnd.r(.04, .1), a.h * rnd.r(-.05, .12)), rnd, amp: 2, step: 5);
    c.drawPath(Path()..addPolygon(fork, false), Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = .8
      ..color = const Color(0xCCE6F0FF));
  }
  // Red calligraphic ribbon on the dark half, white mirror on the cold half.
  double calli(double t, double ang, double w0, double w1) => (w0 + (w1 - w0) * math.sin(ang - math.pi / 4).abs()) * (.25 + .75 * _taper(t));
  final red = Path()
    ..moveTo(a.w * .06, a.h * .52)
    ..cubicTo(a.w * .02, a.h * .2, a.w * .28, a.h * .08, a.w * .3, a.h * .26)
    ..cubicTo(a.w * .32, a.h * .42, a.w * .12, a.h * .44, a.w * .16, a.h * .3)
    ..cubicTo(a.w * .2, a.h * .14, a.w * .44, a.h * .06, a.w * .5, a.h * .16);
  final redShape = _ribbonPath(red, (t, ang) => calli(t, ang, a.w * .006, a.w * .05));
  c.drawPath(redShape.shift(const Offset(1.5, 2.5)), Paint()..color = const Color(0x99000000)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2));
  c.drawPath(redShape, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFE0281F), Color(0xFFA0140F)]).createShader(redShape.getBounds()));
  final white = Path()
    ..moveTo(a.w * .97, a.h * .36)
    ..cubicTo(a.w * 1.0, a.h * .62, a.w * .78, a.h * .7, a.w * .78, a.h * .56)
    ..cubicTo(a.w * .78, a.h * .44, a.w * .94, a.h * .46, a.w * .9, a.h * .6)
    ..cubicTo(a.w * .86, a.h * .76, a.w * .74, a.h * .84, a.w * .78, a.h * .94);
  final whiteShape = _ribbonPath(white, (t, ang) => calli(t, ang, a.w * .005, a.w * .04));
  c.drawPath(whiteShape, Paint()..color = const Color(0xFFF1F4FB));
  c.save();
  c.clipPath(whiteShape);
  _grain(c, whiteShape.getBounds(), rnd, amount: 2, light: 0, dark: .18);
  c.restore();
}

void _twinFront(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Rusted torn paper in two corners.
  void rust(Path p) {
    c.drawPath(p.shift(const Offset(1.5, 2)), Paint()..color = const Color(0x99000000)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2.5));
    c.drawPath(p, Paint()..color = const Color(0xFF5E4237));
    c.save();
    c.clipPath(p);
    final b = p.getBounds();
    _spray(c, b.center, b.longestSide * .7, const Color(0x99B0643E), 260, rnd, dot: 1.4);
    _spray(c, b.center, b.longestSide * .7, const Color(0x99201510), 260, rnd, dot: 1.2);
    c.restore();
  }

  final tr = Path()..moveTo(a.w * .74, -a.pad);
  for (final p in _jag(a.p(.74, -.06), a.p(1.08, .3), rnd, amp: 3, step: 5)) {
    tr.lineTo(p.dx, p.dy);
  }
  tr
    ..lineTo(a.w + a.pad, -a.pad)
    ..close();
  rust(tr);
  final bl = Path()..moveTo(-a.pad, a.h * .58);
  for (final p in _jag(a.p(-.05, .58), a.p(.035, a.h > 0 ? 1.08 : 1), rnd, amp: 3, step: 5)) {
    bl.lineTo(p.dx, p.dy);
  }
  bl
    ..lineTo(-a.pad, a.h + a.pad)
    ..close();
  rust(bl);
  // Red paint torn across the top right.
  final splash = Path()..moveTo(a.w * .86, -a.pad);
  for (final p in _jag(a.p(.86, -.06), a.p(1.08, .12), rnd, amp: 4, step: 4)) {
    splash.lineTo(p.dx, p.dy);
  }
  splash
    ..lineTo(a.w + a.pad, -a.pad)
    ..close();
  c.drawPath(splash, Paint()..color = const Color(0xFFB3201A));
  _spray(c, a.p(.86, .12), a.w * .06, const Color(0xCCB3201A), 30, rnd, dot: 1.6);
}

// ----------------------------------------------------------------------------------------------- 风丘
void _hillBack(Canvas c, _Art a) {
  final f = a.full;
  final rnd = a.rnd;
  c.drawRect(f, Paint()..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFF3B6E7D), Color(0xFF7DB2C2), Color(0xFFCFE7EB)], stops: [0, .45, .7]).createShader(f));
  // Brushed sky, curving like a wide lens.
  for (final (x, y, r) in [(.2, .22, .22), (.55, .1, .18), (.42, .4, .2)]) {
    c.drawOval(Rect.fromCenter(center: a.p(x, y), width: a.w * r * 2.4, height: a.w * r * .7), Paint()..color = const Color(0x55E3F2F4)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .05));
  }
  for (var i = 0; i < 5; i++) {
    final y = a.h * rnd.r(.05, .55);
    final col = [const Color(0x80AECBD2), const Color(0x66D4EBEE), const Color(0x554A8191)][i % 3];
    _brush(c, Path()..moveTo(-a.pad, y + a.h * .06)..quadraticBezierTo(a.w * .5, y - a.h * .06, a.w + a.pad, y + a.h * .05), a.h * rnd.r(.1, .2), col, rnd, bristles: 9, dry: .6, blur: 1.5);
  }
  _brush(c, Path()..moveTo(a.w * .6, a.h * .02)..quadraticBezierTo(a.w * .8, a.h * .12, a.w + a.pad, a.h * .04), a.h * .16, const Color(0x8823525A), rnd, bristles: 16, dry: .5);
  // Far castle on the ridge.
  final base = a.h * .6;
  final castle = Paint()..color = const Color(0xFFDDEEF1);
  for (final (x, ww, hh) in [(.8, .03, .16), (.84, .05, .1), (.88, .025, .2), (.91, .04, .12), (.95, .02, .14)]) {
    final r = Rect.fromLTWH(a.w * x, base - a.h * hh, a.w * ww, a.h * hh);
    c.drawRect(r, castle);
    c.drawPath(Path()..moveTo(r.left - 1, r.top)..lineTo(r.center.dx, r.top - a.h * .06)..lineTo(r.right + 1, r.top)..close(), Paint()..color = const Color(0xFFB9D6DE));
  }
  final trees = Paint()..color = const Color(0xFF2E5F69);
  for (var i = 0; i < 14; i++) {
    final x = a.w * rnd.r(.74, 1.02);
    c.drawPath(Path()..moveTo(x - a.w * .012, base + 2)..lineTo(x, base - a.h * rnd.r(.04, .09))..lineTo(x + a.w * .012, base + 2)..close(), trees);
  }
  _grain(c, f, rnd, light: .05, dark: .05);
}

void _hillMid(Canvas c, _Art a) {
  final rnd = a.rnd;
  final hill = Path()
    ..moveTo(-a.pad, a.h * .66)
    ..quadraticBezierTo(a.w * .45, a.h * .5, a.w + a.pad, a.h * .7)
    ..lineTo(a.w + a.pad, a.h + a.pad)
    ..lineTo(-a.pad, a.h + a.pad)
    ..close();
  c.drawPath(hill, Paint()..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFF2B6470), Color(0xFF123238), Color(0xFF0B1F23)]).createShader(hill.getBounds()));
  c.save();
  c.clipPath(hill);
  for (var i = 0; i < 3; i++) {
    final y = a.h * (.62 + i * .1);
    _brush(c, Path()..moveTo(-a.pad, y + a.h * .04)..quadraticBezierTo(a.w * .45, y - a.h * .1, a.w + a.pad, y + a.h * .06), a.h * .05, i < 2 ? const Color(0x99A8D8E0) : const Color(0x4D5FA3AE), rnd, bristles: 12, dry: .7);
  }
  c.restore();
  // Ruined pillars.
  void pillar(Offset foot, double ww, double hh, double ang) {
    c.save();
    c.translate(foot.dx, foot.dy);
    c.rotate(ang);
    final r = Rect.fromLTWH(-ww / 2, -hh, ww, hh);
    final top = _jag(r.topLeft, r.topRight, rnd, amp: ww * .12, step: ww / 4);
    final body = Path()..moveTo(r.left, r.bottom);
    for (final p in top) {
      body.lineTo(p.dx, p.dy);
    }
    body
      ..lineTo(r.right, r.bottom)
      ..close();
    c.drawPath(body.shift(Offset(ww * .3, 0)), Paint()..color = const Color(0x40091A1E)..maskFilter = MaskFilter.blur(BlurStyle.normal, ww * .2));
    c.drawPath(body, Paint()..shader = const LinearGradient(colors: [Color(0xFFF4FAFB), Color(0xFFDCEBEE), Color(0xFF9CC0C8)], stops: [0, .6, 1]).createShader(r));
    final crack = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = .7
      ..color = const Color(0x80527F88);
    c.drawPath(Path()..addPolygon(_jag(Offset(r.left + ww * .3, r.top + hh * .2), Offset(r.left + ww * .6, r.top + hh * .5), rnd, amp: 2, step: 4), false), crack);
    c.restore();
  }

  pillar(a.p(.72, .63), a.w * .06, a.h * .5, .12);
  pillar(a.p(.6, .6), a.w * .045, a.h * .26, -.14);
  // Stones scattered on the slope.
  for (final (x, y, k) in [(.5, .62, .022), (.8, .72, .03), (.9, .66, .018)]) {
    final o = a.p(x, y), r = a.w * k;
    final rock = Path()..addPolygon([for (var i = 0; i < 7; i++) o + Offset(math.cos(math.pi + i * math.pi / 6) * r * rnd.r(.8, 1.3), math.sin(math.pi + i * math.pi / 6) * r * rnd.r(.5, .9))], true);
    c.drawPath(rock.shift(Offset(r * .3, r * .2)), Paint()..color = const Color(0x66091A1E));
    c.drawPath(rock, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFF2F8F9), Color(0xFF9CC0C8)]).createShader(rock.getBounds()));
  }
}

void _hillFront(Canvas c, _Art a) {
  final rnd = a.rnd;
  // A huge tilted column close to the lens.
  c.save();
  c.translate(a.w * .99, a.h * 1.1);
  c.rotate(.24);
  final r = Rect.fromLTWH(-a.w * .06, -a.h * 1.3, a.w * .12, a.h * 1.3);
  c.drawRect(r, Paint()
    ..shader = const LinearGradient(colors: [Color(0xFFF7FBFC), Color(0xFFC8DDE2), Color(0xFF86AEB8)], stops: [0, .55, 1]).createShader(r)
    ..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .006));
  c.restore();
  // Grass close to the lens along the bottom.
  for (var i = 0; i < 18; i++) {
    final x = a.w * rnd.r(-.05, .9);
    final blade = Path()
      ..moveTo(x, a.h + a.pad)
      ..quadraticBezierTo(x + a.w * rnd.r(-.02, .03), a.h * .97, x + a.w * rnd.r(-.03, .05), a.h * rnd.r(.86, .93));
    c.drawPath(_ribbonPath(blade, (t, _) => a.w * .01 * (1 - t)), Paint()..color = const Color(0xE6081619)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .004));
  }
}

// ----------------------------------------------------------------------------------------------- 银冠
void _silverBack(Canvas c, _Art a) {
  final f = a.full;
  final rnd = a.rnd;
  c.drawRect(f, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFF6F3F5), Color(0xFFE4DDE7), Color(0xFFCBC2CE)]).createShader(f));
  // Soft satin folds low on the left, kept quiet so the number reads.
  for (final (y, k) in [(.82, .3), (.98, .26)]) {
    final fold = Path()
      ..moveTo(-a.pad, a.h * y)
      ..quadraticBezierTo(a.w * .4, a.h * (y - .14), a.w * .9, a.h * (y + .04));
    c.drawPath(_ribbonPath(fold, (t, _) => a.h * k * _taper(t)), Paint()..color = const Color(0x40A9A2B4)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.h * .05));
    c.drawPath(_ribbonPath(fold.shift(Offset(0, -a.h * .03)), (t, _) => a.h * .012 * _taper(t)), Paint()..color = const Color(0xCCFFFFFF)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 1.2));
  }
  _grain(c, f, rnd, light: .08, dark: .05);
}

/// Silver hair: locks made of many fine strands, darker at the edges of each lock, with a sharp sheen across the middle.
void _lock(Canvas c, _Art a, Path base, double width, {int strands = 34}) {
  final rnd = a.rnd;
  final m = base.computeMetrics().first;
  final len = m.length;
  final steps = math.max(8, (len / 4).ceil());
  final tg = [for (var i = 0; i <= steps; i++) m.getTangentForOffset(len * i / steps)!];
  Offset at(int i, double o) {
    final v = tg[i].vector;
    final t = i / steps;
    return tg[i].position + Offset(-v.dy, v.dx) * (o * (1 - .75 * t));
  }

  // Body shadow under the lock.
  c.drawPath(_ribbonPath(base.shift(Offset(width * .08, width * .12)), (t, _) => width * (1 - .75 * t)), Paint()..color = const Color(0x334A4252)..maskFilter = MaskFilter.blur(BlurStyle.normal, width * .18));
  c.drawPath(_ribbonPath(base, (t, _) => width * (1 - .75 * t) * .92), Paint()..color = const Color(0xFFB8B1C2));
  for (var j = 0; j < strands; j++) {
    final o = (rnd.n() - .5) * width;
    final edge = (o.abs() / (width / 2)).clamp(0.0, 1.0);
    final tone = Color.lerp(const Color(0xFFF8F6FA), const Color(0xFF6A6474), math.pow(edge, 1.6).toDouble() * .85 + rnd.n() * .15)!;
    final wave = rnd.r(0, math.pi * 2), amp = width * rnd.r(.01, .05);
    final start = rnd.n() * .12, end = 1 - rnd.n() * .2;
    final path = Path();
    var first = true;
    for (var i = 0; i <= steps; i++) {
      final t = i / steps;
      if (t < start || t > end) continue;
      final pt = at(i, o + math.sin(t * math.pi * 3 + wave) * amp);
      first ? path.moveTo(pt.dx, pt.dy) : path.lineTo(pt.dx, pt.dy);
      first = false;
    }
    c.drawPath(path, Paint()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeWidth = rnd.r(.5, 1.8)
      ..color = tone);
  }
  // Sheen: a few hard white strokes in a band across the lock.
  for (var j = 0; j < 5; j++) {
    final o = rnd.r(-.25, .1) * width;
    final s0 = rnd.r(.18, .3), s1 = s0 + rnd.r(.12, .22);
    final path = Path();
    var first = true;
    for (var i = 0; i <= steps; i++) {
      final t = i / steps;
      if (t < s0 || t > s1) continue;
      final pt = at(i, o);
      first ? path.moveTo(pt.dx, pt.dy) : path.lineTo(pt.dx, pt.dy);
      first = false;
    }
    c.drawPath(path, Paint()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeWidth = rnd.r(1.2, 2.4)
      ..color = const Color(0xF2FFFFFF));
  }
}

void _silverMid(Canvas c, _Art a) {
  _lock(c, a, Path()..moveTo(a.w * .5, -a.pad)..cubicTo(a.w * .62, a.h * .3, a.w * .9, a.h * .3, a.w * 1.04, a.h * .62), a.w * .2);
  _lock(c, a, Path()..moveTo(a.w * .34, -a.pad)..cubicTo(a.w * .4, a.h * .34, a.w * .62, a.h * .5, a.w * .8, a.h * .58), a.w * .14, strands: 26);
  _lock(c, a, Path()..moveTo(a.w * .74, -a.pad)..cubicTo(a.w * .8, a.h * .2, a.w * .96, a.h * .2, a.w + a.pad, a.h * .3), a.w * .12, strands: 22);
  // Gold circlet with a faceted stone and pearl drops.
  final cc = a.p(.5, .42);
  final ring = Rect.fromCenter(center: cc, width: a.w * .3, height: a.h * .2);
  c.drawArc(ring.shift(const Offset(1, 2)), math.pi * 1.05, math.pi * .9, false, Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = a.w * .014
    ..color = const Color(0x55403020)
    ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2));
  c.drawArc(ring, math.pi * 1.05, math.pi * .9, false, Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = a.w * .012
    ..shader = const LinearGradient(colors: [Color(0xFF8A6A1E), Color(0xFFF6DA86), Color(0xFFB8913C), Color(0xFFFFF2C8), Color(0xFF8A6A1E)]).createShader(ring));
  final top = Offset(cc.dx, ring.top);
  for (final dx in [-.1, -.05, .05, .1]) {
    final o = Offset(cc.dx + a.w * dx, ring.center.dy - ring.height / 2 * math.sqrt(math.max(0, 1 - math.pow(dx * a.w / (ring.width / 2), 2))));
    c.drawLine(o, o + Offset(0, a.h * .05), Paint()..strokeWidth = .7..color = const Color(0xFFB8913C));
    final pr = a.w * .008;
    final po = o + Offset(0, a.h * .05 + pr);
    c.drawCircle(po, pr, Paint()..shader = RadialGradient(center: const Alignment(-.4, -.4), colors: const [Color(0xFFFFFFFF), Color(0xFFCFC4CD), Color(0xFF8D8696)]).createShader(Rect.fromCircle(center: po, radius: pr)));
  }
  final gem = Path()
    ..moveTo(top.dx, top.dy - a.h * .07)
    ..lineTo(top.dx + a.w * .022, top.dy)
    ..lineTo(top.dx, top.dy + a.h * .06)
    ..lineTo(top.dx - a.w * .022, top.dy)
    ..close();
  c.drawPath(gem, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFFFFFFF), Color(0xFFB9B3C4), Color(0xFFF4F2F7), Color(0xFF7E7790)], stops: [0, .4, .55, 1]).createShader(gem.getBounds()));
  c.drawPath(gem, Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = 1
    ..color = const Color(0xFFC9A24B));
  final drop = top + Offset(0, a.h * .1);
  c.drawPath(
      Path()
        ..moveTo(drop.dx, drop.dy - a.h * .025)
        ..quadraticBezierTo(drop.dx + a.w * .014, drop.dy + a.h * .01, drop.dx, drop.dy + a.h * .02)
        ..quadraticBezierTo(drop.dx - a.w * .014, drop.dy + a.h * .01, drop.dx, drop.dy - a.h * .025),
      Paint()..color = const Color(0xFF2449D8));
  _sparkle(c, a.p(.86, .1), a.w * .03, const Color(0xFFFFFFFF), glow: 1.6);
  _sparkle(c, a.p(.44, .44), a.w * .018, const Color(0xF2FFFFFF), glow: 1.4);
  _sparkle(c, a.p(.9, .86), a.w * .03, const Color(0xFF2F5BEA));
  _sparkle(c, a.p(.3, .12), a.w * .016, const Color(0xFFF4C51E));
}

void _silverFront(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Black wing on the right with the two loud accents.
  final wing = Path()..moveTo(a.w + a.pad, a.h * .5);
  for (final p in [a.p(.94, .56), a.p(.97, .64), a.p(.88, .66), a.p(.93, .74), a.p(.84, .8), a.p(.92, .84), a.p(1.08, 1.0)]) {
    wing.lineTo(p.dx, p.dy);
  }
  wing.close();
  c.drawPath(wing.shift(const Offset(-1, 2)), Paint()..color = const Color(0x55000000)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 3));
  c.drawPath(wing, Paint()..color = const Color(0xFF1C1D23));
  c.save();
  c.clipPath(wing);
  c.drawRect(Rect.fromLTWH(a.w * .95, a.h * .58, a.w * .1, a.h * .12), Paint()..color = const Color(0xFFF4C51E));
  _brush(c, Path()..moveTo(a.w * .86, a.h * .9)..lineTo(a.w * 1.05, a.h * .74), a.h * .04, const Color(0xFF2449D8), rnd, bristles: 6, dry: .2);
  c.restore();
  // Out-of-focus strands crossing the top-left corner, close to the lens.
  for (var i = 0; i < 6; i++) {
    final x = a.w * rnd.r(-.06, .12);
    final strand = Path()
      ..moveTo(x, -a.pad)
      ..quadraticBezierTo(x + a.w * .06, a.h * .2, x - a.w * .02, a.h * .42);
    c.drawPath(strand, Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = rnd.r(2, 5)
      ..color = Color.lerp(const Color(0xFFFFFFFF), const Color(0xFF9D98A6), rnd.n())!.withValues(alpha: .7)
      ..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .008));
  }
}

// ----------------------------------------------------------------------------------------------- 国风
void _guoBack(Canvas c, _Art a) {
  final f = a.full;
  final rnd = a.rnd;
  c.drawRect(f, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFD3ECF2), Color(0xFFEFF6EE), Color(0xFFF8E6EA)], stops: [0, .5, 1]).createShader(f));
  _brush(c, Path()..moveTo(-a.pad, a.h * .1)..quadraticBezierTo(a.w * .1, -a.h * .02, a.w * .24, -a.pad), a.h * .2, const Color(0xCC2F7BE0), rnd, bristles: 14, dry: .4);
  _brush(c, Path()..moveTo(a.w * .7, -a.h * .02)..quadraticBezierTo(a.w * .85, a.h * .06, a.w + a.pad, a.h * .02), a.h * .1, const Color(0x993FA0E8), rnd, bristles: 10, dry: .5);
  // Isometric city fragments in pale lines.
  final line = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = .7;
  for (var i = 0; i < 16; i++) {
    final o = a.p(rnd.r(.25, .8), rnd.r(.45, .95));
    final ww = a.w * rnd.r(.03, .09), hh = a.h * rnd.r(.04, .12);
    line.color = (i.isEven ? const Color(0xFFB9A8E6) : const Color(0xFF8FD3E3)).withValues(alpha: .55);
    c.drawPath(
        Path()
          ..moveTo(o.dx, o.dy)
          ..lineTo(o.dx + ww, o.dy - ww * .5)
          ..lineTo(o.dx + ww, o.dy - ww * .5 - hh)
          ..lineTo(o.dx, o.dy - hh)
          ..close()
          ..moveTo(o.dx, o.dy - hh)
          ..lineTo(o.dx - ww * .6, o.dy - hh - ww * .3),
        line);
  }
  // Pink clouds, airbrushed.
  for (final (x, y, r) in [(.1, .95, .2), (.95, .62, .16), (.5, 1.05, .14), (.2, .45, .08)]) {
    c.drawCircle(a.p(x, y), a.w * r, Paint()..color = const Color(0xB3F2B4C8)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * r * .35));
    _spray(c, a.p(x, y), a.w * r * 1.1, const Color(0x66F49AB8), 80, rnd, dot: 1);
  }
  _grain(c, f, rnd, light: .08, dark: .04);
}

void _guoMid(Canvas c, _Art a) {
  final rnd = a.rnd;
  // Sun with a chromatic halo.
  final sc = a.p(.34, .34), sr = a.w * .1;
  c.drawCircle(sc + Offset(-sr * .08, 0), sr * 1.22, Paint()..color = const Color(0xCC8EE07A)..maskFilter = MaskFilter.blur(BlurStyle.normal, sr * .18));
  c.drawCircle(sc + Offset(sr * .08, sr * .04), sr * 1.12, Paint()..color = const Color(0xCCF7A8C2)..maskFilter = MaskFilter.blur(BlurStyle.normal, sr * .12));
  c.drawCircle(sc, sr, Paint()..shader = const RadialGradient(center: Alignment(-.3, -.3), colors: [Color(0xFFFFFFFF), Color(0xFFF4F7E8)]).createShader(Rect.fromCircle(center: sc, radius: sr)));
  _spray(c, sc, sr * .95, const Color(0x33C9D9A8), 120, rnd, dot: .9);
  // Mint smoke.
  for (var i = 0; i < 3; i++) {
    final y = a.h * (.5 + i * .07);
    final smoke = Path()
      ..moveTo(a.w * .44, y)
      ..cubicTo(a.w * .55, y - a.h * .12, a.w * .62, y + a.h * .08, a.w * .74, y - a.h * .04)
      ..quadraticBezierTo(a.w * .8, y - a.h * .1, a.w * .76, y - a.h * .14);
    c.drawPath(_ribbonPath(smoke, (t, _) => a.w * (.016 - i * .004) * _taper(t)), Paint()..color = const Color(0xB37ADBBE));
  }
  // Jade bangle.
  c.drawOval(Rect.fromCenter(center: a.p(.6, .3), width: a.w * .07, height: a.w * .05), Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = a.w * .01
    ..color = const Color(0xFF3FC1A8));
  // Pine reaching in from the right: bark, then flat needle pads lit from above.
  final branch = Path()
    ..moveTo(a.w + a.pad, a.h * .22)
    ..cubicTo(a.w * .9, a.h * .32, a.w * .8, a.h * .2, a.w * .66, a.h * .28);
  c.drawPath(_ribbonPath(branch, (t, _) => a.w * .022 * (1 - t * .6)), Paint()..color = const Color(0xFF3A4A3E));
  _brush(c, branch, a.w * .012, const Color(0x99586E5A), rnd, bristles: 4, dry: .6);
  final twig = Path()
    ..moveTo(a.w * .86, a.h * .27)
    ..quadraticBezierTo(a.w * .84, a.h * .4, a.w * .9, a.h * .48);
  c.drawPath(_ribbonPath(twig, (t, _) => a.w * .012 * (1 - t * .7)), Paint()..color = const Color(0xFF3A4A3E));
  // Needle pads as in the poster: flat clusters, lit lime on top, stippled dark green underneath.
  void pad(Offset o, double k) {
    final blob = Path();
    for (var i = 0; i < 7; i++) {
      blob.addOval(Rect.fromCenter(center: o + Offset(rnd.r(-1, 1) * k, rnd.r(-.16, .1) * k), width: k * rnd.r(.9, 1.4), height: k * rnd.r(.2, .3)));
    }
    final b = blob.getBounds();
    c.drawPath(blob.shift(Offset(k * .05, k * .12)), Paint()..color = const Color(0x55235A3A)..maskFilter = MaskFilter.blur(BlurStyle.normal, k * .06));
    c.drawPath(blob, Paint()..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFC4F58A), Color(0xFF5CC25A), Color(0xFF2E8A4A)], stops: [0, .45, 1]).createShader(b));
    c.save();
    c.clipPath(blob);
    _spray(c, Offset(o.dx, b.bottom), k * 1.1, const Color(0x80165A2E), 110, rnd, dot: .9);
    _spray(c, Offset(o.dx, b.top), k * .9, const Color(0x80E9FFC2), 60, rnd, dot: .5);
    final hatch = Paint()
      ..strokeWidth = .6
      ..color = const Color(0x662E7A45);
    for (var i = 0; i < 14; i++) {
      final x = b.left + b.width * rnd.n(), y = b.top + b.height * rnd.r(.35, .95);
      c.drawLine(Offset(x, y), Offset(x + k * .22, y + k * .02), hatch);
    }
    c.restore();
  }

  for (final (x, y, k) in [(1.0, .16, .1), (.88, .22, .09), (.76, .2, .08), (.67, .29, .065), (.92, .3, .07), (.9, .47, .08), (.8, .44, .05)]) {
    pad(a.p(x, y), a.w * k);
  }
}

void _guoFront(Canvas c, _Art a) {
  // Eclipse: black disc, gold crescent, blue corona.
  final ec = a.p(.9, .8), er = a.w * .075;
  c.drawCircle(ec, er * 1.25, Paint()..color = const Color(0xAA3B6FE0)..maskFilter = MaskFilter.blur(BlurStyle.normal, er * .25));
  c.drawCircle(ec, er * 1.06, Paint()..color = const Color(0xFFF2B53A));
  c.drawCircle(ec + Offset(-er * .12, -er * .1), er, Paint()..color = const Color(0xFF0F1116));
  // Out-of-focus pink cloud and a pine tip near the lens.
  c.drawCircle(a.p(.02, 1.02), a.w * .14, Paint()..color = const Color(0x99F49AB8)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .05));
  c.drawOval(Rect.fromCenter(center: a.p(1.02, .02), width: a.w * .22, height: a.h * .14), Paint()..color = const Color(0xB34FBF5C)..maskFilter = MaskFilter.blur(BlurStyle.normal, a.w * .02));
}
