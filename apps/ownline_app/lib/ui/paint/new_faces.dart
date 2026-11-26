import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

import '../../core/app_state.dart';
import '../../core/areas.dart';
import '../../core/theme.dart';
import 'logo.dart';

part 'frost_face.dart';

// The 2026-11-24 card faces. Look, colour and timing come from the preview pages in
// D:\工作文档\ownline\卡面\2026-11-24\ (the HTML is the reference; shaders are ported line for line).
//
// Only the big card animates. Thumbnails (narrower than 200) show one fixed, good-looking frame. A face pauses with
// its Ticker: hidden tabs and covered routes turn tickers off (TickerMode), and a backgrounded app draws no frames.

/// The faces drawn by a fragment shader.
const shaderSkins = {Skin.tide, Skin.gilt, Skin.trail, Skin.eclipse, Skin.sunlit, Skin.tempest};

/// Everything added on 2026-11-24 (涂鸦 stays the old illustrated face).
const newSkins = {Skin.tide, Skin.gilt, Skin.trail, Skin.eclipse, Skin.shark, Skin.gate, Skin.airmail, Skin.frost, Skin.sunlit, Skin.tempest};

/// One clock for every face, so a face does not restart when its card is rebuilt or swiped back to.
final _clock = Stopwatch()..start();
double _shift = 0;
double get _now => _clock.elapsedMicroseconds / 1e6 + _shift;

/// Moves the shared clock (forward only) so that [inSeconds] from now a face on a [cycle]-second loop is at [target]:
/// the reveal lands the 日蚀 card on its diamond ring and the 云雷 card on its bolt. Every face on screen jumps with it,
/// which is fine: during a reveal only the revealed card is showing.
void alignFaceClock(double cycle, double target, double inSeconds) {
  final at = (_now + inSeconds) % cycle;
  _shift += (target - at) % cycle;
}

/// Seconds on the faces' shared clock (日蚀's number sheen keeps time with its shader).
double faceTime() => _now;

/// Seconds shown on a thumbnail (a frame that reads well standing still).
double _stillAt(Skin s) => switch (s) {
      Skin.tide => 12,
      Skin.gilt => 10,
      Skin.trail => 3, // between meteors
      Skin.eclipse => 3, // totality, the corona at rest
      Skin.frost => 6, // snow falling, between gusts
      Skin.tempest => 5.12, // the bolt
      _ => 4,
    };

/// 日蚀's gold sheen across the number, 0 → 1, on the shader's 10 s cycle: right after the diamond ring (7.1 s → 8.3 s).
double eclipseSheen(double t) {
  final s = ((t % 10 - 7.1) / 1.2).clamp(0.0, 1.0);
  return s < .5 ? 2 * s * s : 1 - math.pow(-2 * s + 2, 2) / 2;
}

/// Loads the shader programs once (call early; faces painted before it finishes show their base colour).
class Faces {
  static final _programs = <Skin, ui.FragmentProgram>{};
  static ui.FragmentProgram? _room;
  static Future<void>? _loading;
  static final ready = ValueNotifier(false);

  static Future<void> load() => _loading ??= () async {
        for (final s in shaderSkins) {
          try {
            _programs[s] = await ui.FragmentProgram.fromAsset('shaders/${s.name}.frag');
          } catch (_) {
            // A device whose GPU cannot run it keeps the plain base colour rather than crashing.
          }
        }
        try {
          _room = await ui.FragmentProgram.fromAsset('shaders/eclipse_room.frag');
        } catch (_) {}
        await _Noise.load();
        ready.value = true;
      }();
}

/// The card's base colour (also what shows before a shader is ready).
Color faceBase(Skin s) => switch (s) {
      Skin.tide => const Color(0xFF0A1630),
      Skin.gilt => const Color(0xFF0B0A09),
      Skin.trail => const Color(0xFF050712),
      Skin.eclipse => const Color(0xFF030305),
      Skin.shark => const Color(0xFFF6F5F1),
      Skin.gate => const Color(0xFF151D3A),
      Skin.airmail => const Color(0xFFF4EEE1),
      Skin.frost => const Color(0xFF0B1628),
      Skin.sunlit => const Color(0xFFEAE1D3),
      Skin.tempest => const Color(0xFF060810),
      _ => const Color(0xFF111111),
    };

/// The art layer of a new face (no text; the card draws its text on top).
class FaceArt extends StatelessWidget {
  const FaceArt({super.key, required this.skin, required this.areaCode, required this.still});
  final Skin skin;
  final String areaCode;
  final bool still;

  @override
  Widget build(BuildContext context) => switch (skin) {
        Skin.shark => _SharkArt(still: still),
        Skin.frost => _FrostArt(still: still),
        Skin.gate => const CustomPaint(painter: _GatePainter(), isComplex: true, willChange: false, child: SizedBox.expand()),
        Skin.airmail => CustomPaint(painter: _AirmailPainter(areaCode, _today()), isComplex: true, willChange: false, child: const SizedBox.expand()),
        _ => _ShaderArt(skin: skin, still: still),
      };
}

String _today() {
  final d = DateTime.now();
  return '${d.year}-${d.month}-${d.day}';
}

/// Each animated face reports its clock here after drawing a frame (日蚀's number sheen follows it).
final faceTick = ValueNotifier<double>(0);

/// Drives a face at most about 60 times a second. A ticker left running asks for every vsync, and on this phone's
/// 120 Hz screen that drew the whole app twice as often for nothing; so the ticker fires once, then rests ~12 ms.
/// A muted ticker (hidden tab, covered route) never fires, so the face stops there too.
/// All faces on screen (the front card and its neighbours) rest on one shared timer, so they wake in the same frame
/// instead of each asking for frames out of step.
mixin _Paced<T extends StatefulWidget> on State<T>, SingleTickerProviderStateMixin<T> {
  static final _resting = <_Paced>{};
  static Timer? _rest;

  late final Ticker _ticker = createTicker(_onTick);
  void frame(double t);
  void _onTick(Duration d) {
    _ticker.stop();
    final t = _now;
    frame(t);
    faceTick.value = t;
    _resting.add(this);
    _rest ??= Timer(const Duration(milliseconds: 12), () {
      _rest = null;
      final all = _resting.toList();
      _resting.clear();
      for (final f in all) {
        if (f.mounted && !f._ticker.isActive) f._ticker.start();
      }
    });
  }

  void startPacing() {
    if (!_ticker.isActive && !_resting.contains(this)) _ticker.start();
  }

  @override
  void dispose() {
    _resting.remove(this);
    _ticker.dispose();
    super.dispose();
  }
}

// ---------------------------------------------------------------- shader faces

/// Renders the shader into an image of its own and draws that image as the card. Drawing the shader straight onto the
/// card would hand it screen coordinates (the card moves, flips and scales), and an image lets us pick the resolution.
class _ShaderArt extends StatefulWidget {
  const _ShaderArt({required this.skin, required this.still});
  final Skin skin;
  final bool still;
  @override
  State<_ShaderArt> createState() => _ShaderArtState();
}

/// Thumbnails are the same frame every time: rendered once per face and size.
final _stills = <String, ui.Image>{};

class _ShaderArtState extends State<_ShaderArt> with SingleTickerProviderStateMixin<_ShaderArt>, _Paced<_ShaderArt> {
  ui.FragmentShader? _shader;
  ui.Image? _img;
  Size _size = Size.zero;
  double _dpr = 2;

  @override
  void initState() {
    super.initState();
    Faces.ready.addListener(_ready);
    Faces.load();
  }

  void _ready() => setState(() {});

  @override
  void didUpdateWidget(_ShaderArt old) {
    super.didUpdateWidget(old);
    if (old.skin != widget.skin) {
      _shader?.dispose();
      _shader = null;
      _drop();
    }
  }

  void _drop() {
    if (_img != null && !_stills.containsValue(_img)) _img!.dispose();
    _img = null;
  }

  @override
  void dispose() {
    Faces.ready.removeListener(_ready);
    _drop();
    _shader?.dispose();
    super.dispose();
  }

  ui.Image? _render(double t) {
    final program = Faces._programs[widget.skin];
    if (program == null || _size.isEmpty) return null;
    // Twice the card's size at most, like the previews (their canvases cap devicePixelRatio at 2).
    final k = math.min(_dpr, 2.0);
    final w = (_size.width * k).round(), h = (_size.height * k).round();
    final sh = _shader ??= program.fragmentShader();
    sh
      ..setFloat(0, w.toDouble())
      ..setFloat(1, h.toDouble())
      ..setFloat(2, t);
    final rec = ui.PictureRecorder();
    Canvas(rec).drawRect(Rect.fromLTWH(0, 0, w.toDouble(), h.toDouble()), Paint()..shader = sh);
    final pic = rec.endRecording();
    final img = pic.toImageSync(w, h);
    pic.dispose();
    return img;
  }

  @override
  void frame(double t) {
    final img = _render(t);
    if (img == null) return;
    setState(() {
      _drop();
      _img = img;
    });
  }

  @override
  Widget build(BuildContext context) {
    _dpr = MediaQuery.devicePixelRatioOf(context);
    return LayoutBuilder(builder: (context, c) {
      final size = c.biggest;
      if (size != _size) {
        _size = size;
        _drop();
      }
      if (widget.still) {
        final key = '${widget.skin.name}@${size.width.round()}x${size.height.round()}';
        final cached = _stills[key];
        if (cached != null) {
          _img = cached;
        } else if (Faces.ready.value) {
          final img = _render(_stillAt(widget.skin));
          if (img != null) _img = _stills[key] = img;
        }
      } else {
        if (_img == null && Faces.ready.value) _img = _render(_now);
        startPacing();
      }
      return CustomPaint(size: size, painter: _ImagePainter(_img, faceBase(widget.skin)));
    });
  }
}

class _ImagePainter extends CustomPainter {
  _ImagePainter(this.img, this.base);
  final ui.Image? img;
  final Color base;
  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final i = img;
    if (i == null) {
      canvas.drawRect(rect, Paint()..color = base);
      return;
    }
    canvas.drawImageRect(i, Rect.fromLTWH(0, 0, i.width.toDouble(), i.height.toDouble()), rect, Paint()..filterQuality = FilterQuality.low);
  }

  @override
  bool shouldRepaint(_ImagePainter old) => old.img != img || old.base != base;
}

// ---------------------------------------------------------------- 字符鲨鱼

/// 字符鲨鱼 (动态卡面-字符鲨鱼.html): a shark of glyph tiles swims across graph paper, a small one far behind.
/// Glyphs and tiles go through one drawRawAtlas call per frame; laying out text per cell would not keep up.
class _SharkArt extends StatefulWidget {
  const _SharkArt({required this.still});
  final bool still;
  @override
  State<_SharkArt> createState() => _SharkArtState();
}

class _SharkArtState extends State<_SharkArt> with SingleTickerProviderStateMixin<_SharkArt>, _Paced<_SharkArt> {
  final _t = ValueNotifier<double>(0);

  @override
  void initState() {
    super.initState();
    _t.value = widget.still ? _stillAt(Skin.shark) : _now;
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
  Widget build(BuildContext context) => CustomPaint(painter: _SharkPainter(_t, MediaQuery.devicePixelRatioOf(context)), child: const SizedBox.expand());
}

const _sharkCh = "':.otS%X8@\$"; // thin edge → dense spine
const _sharkTints = [
  [109.0, 104.0, 138.0],
  [95.0, 122.0, 106.0],
  [122.0, 104.0, 88.0],
  [88.0, 98.0, 128.0],
];

double _hash(double a, double b) {
  final s = math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - s.floorToDouble();
}

double _halfW(double u) {
  if (u < 0 || u > 1) return 0;
  final nose = math.sqrt(math.min(u / .16, 1));
  return .118 * nose * math.pow(math.max(0, 1 - u), .62) * (1 - .2 * u);
}

bool _inTri(double px, double py, double ax, double ay, double bx, double by, double cx, double cy) {
  final d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  final l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d, l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d;
  return l1 >= 0 && l2 >= 0 && l1 + l2 <= 1;
}

/// The cell's hit: density, 0 spine .. 1 edge, on the spine, a fin.
class _Hit {
  double d = 0, r = 0;
  bool spine = false, fin = false;
}

bool _sample(double u, double v, double t, double phase, _Hit o) {
  final sway = .055 * math.pow(math.max(u, 0), 1.6) * math.sin(2 * math.pi * (u * .85 - t * 1.1) + phase);
  final vv = v - sway, w = _halfW(u);
  if (w > 0 && vv.abs() < w * 1.08) {
    final r = vv.abs() / w;
    o
      ..d = r < 1 ? 1 : .35
      ..r = math.min(r, 1)
      ..spine = vv.abs() < w * .22
      ..fin = false;
    return true;
  }
  final flap = 1 + .12 * math.sin(t * 2.2 + phase);
  for (final s in const [-1.0, 1.0]) {
    if (_inTri(u, vv, .23, s * .07, .42, s * (.07 + .13 * flap), .37, s * .07)) {
      o
        ..d = .95
        ..r = .75
        ..spine = false
        ..fin = true;
      return true;
    }
    if (_inTri(u, vv, .62, s * .035, .71, s * .08, .69, s * .03)) {
      o
        ..d = .8
        ..r = .8
        ..spine = false
        ..fin = true;
      return true;
    }
  }
  final tu = u - .93, tv = v - .055 * math.sin(2 * math.pi * (.79 - t * 1.1) + phase);
  if (_inTri(tu, tv, 0, 0, .12, .07, .07, 0) || _inTri(tu, tv, 0, 0, .1, -.05, .07, 0)) {
    o
      ..d = .9
      ..r = .8
      ..spine = false
      ..fin = true;
    return true;
  }
  return false;
}

/// White glyphs (and one white square for the tiles) at device resolution, tinted per cell by the atlas colours.
class _SharkAtlas {
  _SharkAtlas(this.cs, this.dpr) {
    cell = (cs * dpr).ceilToDouble() + 2;
    final glyphs = '$_sharkCh-';
    final rec = ui.PictureRecorder();
    final c = Canvas(rec);
    for (var i = 0; i < glyphs.length; i++) {
      final tp = TextPainter(
        text: TextSpan(text: glyphs[i], style: TextStyle(fontFamily: F.mono, fontWeight: FontWeight.w700, fontSize: cs * .78 * dpr, color: const Color(0xFFFFFFFF), height: 1)),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(c, Offset(i * cell + (cell - tp.width) / 2, (cell - tp.height) / 2));
      tp.dispose();
    }
    final sq = (cs - 1.2) * dpr;
    c.drawRect(Rect.fromLTWH(glyphs.length * cell + 1, 1, sq, sq), Paint()..color = const Color(0xFFFFFFFF));
    square = Rect.fromLTWH(glyphs.length * cell + 1, 1, sq, sq);
    final pic = rec.endRecording();
    image = pic.toImageSync(((glyphs.length + 1) * cell).ceil() + 2, cell.ceil());
    pic.dispose();
  }
  final double cs, dpr;
  late final double cell;
  late final Rect square;
  late final ui.Image image;
  Rect glyph(int i) => Rect.fromLTWH(i * cell, 0, cell, cell);
  static _SharkAtlas? _cached;
  static _SharkAtlas of(double cs, double dpr) {
    final c = _cached;
    if (c != null && (c.cs - cs).abs() < .01 && c.dpr == dpr) return c;
    return _cached = _SharkAtlas(cs, dpr);
  }
}

class _Dust {
  _Dust(this.x, this.y, this.v, this.a);
  final double x, y, v, a;
}

final _dust = () {
  final r = math.Random(46);
  return [for (var i = 0; i < 46; i++) _Dust(r.nextDouble(), r.nextDouble(), (.004 + r.nextDouble() * .01) * (r.nextDouble() < .5 ? -1 : 1), .3 + r.nextDouble() * .4)];
}();

class _SharkPainter extends CustomPainter {
  _SharkPainter(this.t, this.dpr) : super(repaint: t);
  final ValueNotifier<double> t;
  final double dpr;

  static final _hit = _Hit();

  @override
  void paint(Canvas g, Size size) {
    final W = size.width, H = size.height, time = t.value;
    final cs = W / 54;
    final cols = (W / cs).ceil(), rows = (H / cs).ceil();
    g.drawRect(Offset.zero & size, Paint()..color = const Color(0xFFF6F5F1));
    // Faint graph paper.
    final grid = Path();
    for (var i = 1; i < cols; i++) {
      grid
        ..moveTo(i * cs, 0)
        ..lineTo(i * cs, H);
    }
    for (var j = 1; j < rows; j++) {
      grid
        ..moveTo(0, j * cs)
        ..lineTo(W, j * cs);
    }
    g.drawPath(grid, Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = .5
      ..color = const Color(0x0B000000));

    final atlas = _SharkAtlas.of(cs, dpr);
    final xf = <double>[], rects = <double>[], colors = <int>[];
    final inv = 1 / dpr, half = atlas.cell / 2;
    void glyph(int i, double x, double y, int r, int gr, int b, double a) {
      xf.addAll([inv, 0, x - half * inv, y - half * inv]);
      final rc = atlas.glyph(i);
      rects.addAll([rc.left, rc.top, rc.right, rc.bottom]);
      colors.add(Color.fromRGBO(r, gr, b, a.clamp(0.0, 1.0)).toARGB32());
    }

    for (final d in _dust) {
      final x = ((d.x + time * d.v) % 1 + 1) % 1;
      final ci = (x * cols).floor(), cj = (d.y * rows).floor();
      glyph(_sharkCh.length, (ci + .5) * cs, (cj + .5) * cs, 40, 40, 40, d.a * (.5 + .5 * math.sin(time * 1.1 + d.y * 30)));
    }

    // A swimmer's head on its path across the card; its tail points back along the way it came.
    (double, double, double, double, double) swimmer(double P, double off, double scale, int dir, double yA, double yB, double bend) {
      final L = W * scale, s = ((time + off) % P) / P;
      (double, double) pos(double s) {
        final x0 = dir > 0 ? -.12 * W : W + .12 * W + L, x1 = dir > 0 ? W + L : -L - .12 * W;
        return (x0 + (x1 - x0) * s, H * (yA + (yB - yA) * s) + H * bend * math.sin(math.pi * 2 * s * .9));
      }

      final p = pos(s), q = pos(s + .002);
      var hx = q.$1 - p.$1, hy = q.$2 - p.$2;
      final m = math.sqrt(hx * hx + hy * hy);
      hx /= m;
      hy /= m;
      return (p.$1, p.$2, -hx, -hy, L);
    }

    final sharks = [
      (swimmer(24, 9, .42, -1, .3, .16, .05), .32, 1.7), // far, small, swims left
      (swimmer(16, 0, .72, 1, .5, .2, .08), 1.0, 0.0), // near, big, swims right and up
    ];
    for (final ((sx, sy, tx, ty, L), alpha, phase) in sharks) {
      final pad = L * 1.15;
      final i0 = math.max(0, ((sx - pad) / cs).floor()), i1 = math.min(cols - 1, ((sx + pad) / cs).ceil());
      final j0 = math.max(0, ((sy - pad) / cs).floor()), j1 = math.min(rows - 1, ((sy + pad) / cs).ceil());
      for (var j = j0; j <= j1; j++) {
        for (var i = i0; i <= i1; i++) {
          final px = (i + .5) * cs - sx, py = (j + .5) * cs - sy;
          final u = (px * tx + py * ty) / L, v = (-px * ty + py * tx) / L;
          final hit = _hit;
          if (!_sample(u, v, time, phase, hit)) continue;
          // A white haze over the number: the shark fades as it passes behind the text.
          final fx = (i + .5) * cs / W - .3, fy = (j + .5) * cs / H - .74, yy = (j + .5) * cs / H;
          final veil = (1 - .7 * math.exp(-(fx * fx * 3.2 + fy * fy * 9))) * (1 - .55 * math.max(0, 1 - yy / .2));
          final a = alpha * veil * hit.d;
          final hh = _hash(i + (u * 24).floorToDouble() * 7, j + (v * 48).floorToDouble() * 13);
          var tone = hit.spine ? .82 : .25 + .55 * (1 - hit.r);
          tone *= 1 - .25 * u;
          if (hit.fin) tone *= .75;
          tone += (hh - .5) * .25;
          tone = tone.clamp(0.0, 1.0);
          var base = [226 - tone * 196, 225 - tone * 196, 220 - tone * 194];
          if (hh > .9) {
            final c = _sharkTints[(hh * 97).floor() % 4];
            base = [for (var k = 0; k < 3; k++) base[k] * .45 + c[k] * .55];
          }
          final edge = hit.r > .9 || hit.d < .5;
          if (!edge) {
            xf.addAll([inv, 0, i * cs + .6, j * cs + .6]);
            final q = atlas.square;
            rects.addAll([q.left, q.top, q.right, q.bottom]);
            colors.add(Color.fromRGBO(base[0].toInt(), base[1].toInt(), base[2].toInt(), a.clamp(0.0, 1.0)).toARGB32());
          }
          final ci = edge ? (hh * 3).floor() : math.min(_sharkCh.length - 1, 3 + (tone * (_sharkCh.length - 3) + hh * 1.5).floor());
          final ink = edge ? 120 : (tone > .45 ? 246 : 34);
          glyph(ci, (i + .5) * cs, (j + .52) * cs, ink, ink, ink - 2, a * (edge ? .8 : .95));
        }
      }
    }
    if (colors.isEmpty) return;
    g.drawRawAtlas(atlas.image, Float32List.fromList(xf), Float32List.fromList(rects), Int32List.fromList(colors), BlendMode.modulate, null,
        Paint()..filterQuality = FilterQuality.low);
  }

  @override
  bool shouldRepaint(_SharkPainter old) => old.t != t || old.dpr != dpr;
}

// ---------------------------------------------------------------- paper grain

/// A small tile of fine noise standing in for the previews' feTurbulence grain.
class _Noise {
  static ui.Image? image;
  static Future<void> load() async {
    if (image != null) return;
    const n = 256;
    final r = math.Random(4);
    final px = Uint8List(n * n * 4);
    for (var i = 0; i < n * n; i++) {
      final v = (r.nextDouble() * 255).round();
      px
        ..[i * 4] = v
        ..[i * 4 + 1] = v
        ..[i * 4 + 2] = v
        ..[i * 4 + 3] = 255;
    }
    final buf = await ui.ImmutableBuffer.fromUint8List(px);
    final desc = ui.ImageDescriptor.raw(buf, width: n, height: n, pixelFormat: ui.PixelFormat.rgba8888);
    final codec = await desc.instantiateCodec();
    image = (await codec.getNextFrame()).image;
  }

  /// Overlay the grain as a faint film of [tint] over [rect] (the noise picks where it is a touch stronger).
  static void paint(Canvas c, Rect rect, Color tint, double strength) {
    final img = image;
    if (img == null) return;
    c.drawRect(rect, Paint()
      ..shader = ui.ImageShader(img, TileMode.repeated, TileMode.repeated, Float64List.fromList([.6, 0, 0, 0, 0, .6, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), filterQuality: FilterQuality.none)
      ..colorFilter = ColorFilter.matrix([0, 0, 0, 0, tint.r * 255, 0, 0, 0, 0, tint.g * 255, 0, 0, 0, 0, tint.b * 255, strength * 2, 0, 0, 0, 0]));
  }
}

// ---------------------------------------------------------------- text helpers

TextPainter _tp(String s, double size, Color c, {double ls = 0, FontWeight w = FontWeight.w700}) => TextPainter(
      text: TextSpan(text: s, style: TextStyle(fontFamily: F.ui, fontWeight: w, fontSize: size, color: c, letterSpacing: ls, height: 1)),
      textDirection: TextDirection.ltr,
    )..layout();

/// SVG-style text: [y] is the baseline; [center] anchors the middle.
void _text(Canvas c, String s, double x, double y, double size, Color col, {double ls = 0, bool center = false}) {
  final tp = _tp(s, size, col, ls: ls);
  final base = tp.computeDistanceToActualBaseline(TextBaseline.alphabetic);
  // A trailing letter-spacing gap is not part of the visual width when centring.
  tp.paint(c, Offset(center ? x - (tp.width - ls) / 2 : x, y - base));
  tp.dispose();
}

/// Paints the 400 × 252 artboard of the previews scaled to cover [size] (SVG `xMidYMid slice`).
void _artboard(Canvas c, Size size, void Function(Canvas c) draw) {
  final k = math.max(size.width / 400, size.height / 252);
  c.save();
  c.clipRect(Offset.zero & size);
  c.translate((size.width - 400 * k) / 2, (size.height - 252 * k) / 2);
  c.scale(k);
  draw(c);
  c.restore();
}

// ---------------------------------------------------------------- 金门

/// 金门 (卡面-第三组.html): the Golden Gate at dusk as a travel poster. Stars and reflections use fixed seeds.
class _GatePainter extends CustomPainter {
  const _GatePainter();

  static double _qy(double x, double x0, double y0, double xc, double yc, double x1, double y1) {
    var lo = 0.0, hi = 1.0;
    for (var i = 0; i < 30; i++) {
      final m = (lo + hi) / 2, xm = (1 - m) * (1 - m) * x0 + 2 * (1 - m) * m * xc + m * m * x1;
      if ((xm < x) == (x0 < x1)) {
        lo = m;
      } else {
        hi = m;
      }
    }
    final m = (lo + hi) / 2;
    return (1 - m) * (1 - m) * y0 + 2 * (1 - m) * m * yc + m * m * y1;
  }

  static void _tower(Canvas c, double cx, double top, double s, double base) {
    final lw = 9 * s, gap = 26 * s;
    for (final sd in const [-1, 1]) {
      final x = cx + sd * gap / 2 - lw / 2;
      final leg = Path()
        ..moveTo(x, base)
        ..lineTo(x, top + 20 * s)
        ..lineTo(x + lw * .12, top + 20 * s)
        ..lineTo(x + lw * .12, top)
        ..lineTo(x + lw * .88, top)
        ..lineTo(x + lw * .88, top + 20 * s)
        ..lineTo(x + lw, top + 20 * s)
        ..lineTo(x + lw, base)
        ..close();
      c.drawPath(
          leg,
          Paint()
            ..shader = ui.Gradient.linear(Offset(x, 0), Offset(x + lw, 0), const [Color(0xFFE4573F), Color(0xFFC63E2F), Color(0xFF9B2D22)], const [0, .6, 1]));
      c.drawRect(Rect.fromLTWH(x + lw * .62, top, lw * .26, base - top), Paint()..color = const Color(0x8C7D2219));
    }
    for (final (yy, hh) in [(top + 6 * s, 7 * s), (top + 40 * s, 6 * s), (top + 72 * s, 6 * s), (top + 100 * s, 5 * s)]) {
      c.drawRect(Rect.fromLTWH(cx - gap / 2 + lw / 2, yy, gap - lw, hh), Paint()..color = const Color(0xFFB8352A));
      c.drawRect(Rect.fromLTWH(cx - gap / 2 + lw / 2, yy + hh * .7, gap - lw, hh * .3), Paint()..color = const Color(0x997D2219));
    }
  }

  @override
  void paint(Canvas canvas, Size size) => _artboard(canvas, size, (c) {
        const W = 400.0, H = 252.0, deck = 122.0;
        c.drawRect(
            const Rect.fromLTWH(0, 0, W, H),
            Paint()
              ..shader = ui.Gradient.linear(Offset.zero, const Offset(0, H), const [Color(0xFF151D3A), Color(0xFF4B3F6E), Color(0xFFC76A63), Color(0xFFF3A465)], const [0, .24, .38, .48]));
        final rs = math.Random(40);
        for (var i = 0; i < 40; i++) {
          final x = rs.nextDouble() * W, y = rs.nextDouble() * 60, r = rs.nextDouble() * .7 + .3, o = .3 + rs.nextDouble() * .5;
          c.drawCircle(Offset(x, y), r, Paint()..color = Color.fromRGBO(255, 255, 255, o));
        }
        c.drawCircle(
            const Offset(150, 112),
            46,
            Paint()
              ..shader = ui.Gradient.radial(const Offset(150, 112), 46, const [Color(0xFFFFE7B8), Color(0xE6FFC98A), Color(0x00FF9A5C)], const [0, .55, 1]));
        c.drawCircle(const Offset(150, 112), 17, Paint()..color = const Color(0xFFFFF1D2));
        c.drawPath(
            Path()
              ..moveTo(-5, 114)
              ..cubicTo(40, 96, 70, 102, 105, 106)
              ..cubicTo(150, 111, 190, 96, 240, 102)
              ..cubicTo(290, 108, 330, 86, 405, 92)
              ..lineTo(405, 128)
              ..lineTo(-5, 128)
              ..close(),
            Paint()..color = const Color(0xD95A456F));
        c.drawPath(
            Path()
              ..moveTo(230, 128)
              ..cubicTo(260, 96, 300, 74, 345, 70)
              ..cubicTo(370, 68, 390, 74, 405, 80)
              ..lineTo(405, 128)
              ..close(),
            Paint()..color = const Color(0xFF33284A));
        c.drawPath(
            Path()
              ..moveTo(-5, 128)
              ..cubicTo(10, 116, 30, 112, 55, 116)
              ..cubicTo(80, 120, 95, 126, 110, 128)
              ..close(),
            Paint()..color = const Color(0xFF3A2D52));
        // Fog bands.
        final fog = Paint()..maskFilter = const MaskFilter.blur(BlurStyle.normal, 3.5);
        c.drawOval(Rect.fromCenter(center: const Offset(90, 122), width: 220, height: 18), fog..color = const Color(0xBFE8C7D2));
        c.drawOval(Rect.fromCenter(center: const Offset(260, 125), width: 240, height: 14), fog..color = const Color(0xBFD8B4C8));
        c.drawRect(
            const Rect.fromLTWH(0, 126, W, H - 126),
            Paint()..shader = ui.Gradient.linear(const Offset(0, 126), const Offset(0, H), const [Color(0xFF2A2A4C), Color(0xFF161B36), Color(0xFF0B0F22)], const [0, .35, 1]));
        final rr = math.Random(34);
        for (var i = 0; i < 34; i++) {
          final y = deck + 14 + rr.nextDouble() * 110;
          final x = (i < 14 ? 110 + rr.nextDouble() * 60 : 285 + rr.nextDouble() * 40) - 20;
          final w = 8 + rr.nextDouble() * 30, o = .15 + rr.nextDouble() * .35;
          c.drawRRect(RRect.fromRectAndRadius(Rect.fromLTWH(x, y, w, 1.2), const Radius.circular(.6)),
              Paint()..color = (i < 14 ? const Color(0xFFF6B27A) : const Color(0xFFD0503C)).withValues(alpha: o));
        }
        const t1x = 300.0, t1top = 48.0, t2x = 70.0, t2top = 94.0;
        _tower(c, t2x, t2top, .34, deck + 7);
        final cable = Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.2
          ..color = const Color(0xFFC23B2E);
        final hanger = Paint()
          ..strokeWidth = .7
          ..color = const Color(0xBFC23B2E);
        for (final (x0, y0, xc, yc, x1, y1) in const [
          (t1x - 9, t1top + 2, 185.0, deck + 22, t2x - 4, t2top + 1),
          (t1x + 9, t1top + 2, 365.0, deck - 22, 430.0, deck - 4),
        ]) {
          c.drawPath(
              Path()
                ..moveTo(x0, y0)
                ..quadraticBezierTo(xc, yc, x1, y1),
              cable);
          final a = math.min(x0, x1) + 4, b = math.max(x0, x1) - 2;
          for (var x = a; x < b; x += 6.5) {
            final y = _qy(x, x0, y0, xc, yc, x1, y1);
            if (y < deck - 1) c.drawLine(Offset(x, y), Offset(x, deck), hanger);
          }
        }
        c.drawRect(const Rect.fromLTWH(-5, deck, W + 10, 5), Paint()..color = const Color(0xFFC23B2E));
        c.drawRect(const Rect.fromLTWH(-5, deck + 5, W + 10, 3), Paint()..color = const Color(0xFF7D2219));
        _tower(c, t1x, t1top, .7, deck + 15);
        c.drawRect(const Rect.fromLTWH(t1x - 16, deck + 13, 32, 7), Paint()..color = const Color(0xFF1C1730));
        _Noise.paint(c, const Rect.fromLTWH(0, 0, W, H), const Color(0xFF000000), .09);
      });

  @override
  bool shouldRepaint(_GatePainter old) => false;
}

// ---------------------------------------------------------------- 航空信

/// State for the postmark ring ("PORTLAND · OR · OWNLINE ·").
const _states = {
  'LOS ANGELES': 'CA', 'SAN FRANCISCO': 'CA', 'NEW YORK': 'NY', 'MIAMI': 'FL', 'CHICAGO': 'IL', 'LAS VEGAS': 'NV',
  'ATLANTA': 'GA', 'SEATTLE': 'WA', 'BOSTON': 'MA', 'HOUSTON': 'TX', 'HAWAII': 'HI',
};

/// 航空信 (卡面-第三组.html): an airmail envelope; the postmark carries the number's city and today's date.
class _AirmailPainter extends CustomPainter {
  _AirmailPainter(this.areaCode, this.day);
  final String areaCode;
  final String day; // repaint when the date changes

  @override
  void paint(Canvas canvas, Size size) => _artboard(canvas, size, (c) {
        const W = 400.0, H = 252.0, b = 9.0;
        const red = Color(0xFFC8202F), blue = Color(0xFF1F3A8A), paper = Color(0xFFF4EEE1), ink = Color(0xFF2B2F3A);
        c.drawRect(const Rect.fromLTWH(0, 0, W, H), Paint()..color = paper);
        // Red and blue slanted stripes on the border.
        c.save();
        c.clipPath(Path()
          ..fillType = PathFillType.evenOdd
          ..addRect(const Rect.fromLTWH(0, 0, W, H))
          ..addRect(const Rect.fromLTWH(b, b, W - 2 * b, H - 2 * b)));
        Path band(double x) => Path()
          ..moveTo(x, 0)
          ..lineTo(x + 12, 0)
          ..lineTo(x + 12 - H, H)
          ..lineTo(x - H, H)
          ..close();
        for (var x = -30.0; x < W + H * 2; x += 36) {
          c.drawPath(band(x), Paint()..color = red);
          c.drawPath(band(x + 18), Paint()..color = blue);
        }
        c.restore();
        c.drawRect(const Rect.fromLTWH(b, b, W - 2 * b, H - 2 * b), Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = const Color(0xFFE7DFCD));

        // The stamp, tilted 4°.
        const sx = 300.0, sy = 58.0, sw = 62.0, sh = 74.0;
        c.save();
        c.translate(sx + sw / 2, sy + sh / 2);
        c.rotate(4 * math.pi / 180);
        c.translate(-(sx + sw / 2), -(sy + sh / 2));
        c.drawRect(const Rect.fromLTWH(sx, sy, sw, sh), Paint()..color = const Color(0xFFFBF7EE));
        final hole = Paint()..color = paper;
        for (var x = sx + 3; x < sx + sw; x += 6.2) {
          c.drawCircle(Offset(x, sy), 2.2, hole);
          c.drawCircle(Offset(x, sy + sh), 2.2, hole);
        }
        for (var y = sy + 3; y < sy + sh; y += 6.2) {
          c.drawCircle(Offset(sx, y), 2.2, hole);
          c.drawCircle(Offset(sx + sw, y), 2.2, hole);
        }
        c.drawRect(const Rect.fromLTWH(sx + 6, sy + 6, sw - 12, sh - 12), Paint()..color = const Color(0xFFCFE0EE));
        c.drawRect(const Rect.fromLTWH(sx + 6, sy + 6 + (sh - 12) * .62, sw - 12, (sh - 12) * .38), Paint()..color = blue);
        c.save();
        c.translate(sx + sw / 2 - 15, sy + 12);
        c.drawPath(LogoPainter.tilePath(.117), Paint()..color = blue);
        c.restore();
        _text(c, 'USA', sx + sw / 2, sy + sh - 19, 7.5, const Color(0xFFFBF7EE), ls: 1, center: true);
        _text(c, 'AIR MAIL', sx + sw / 2, sy + sh - 10, 5.2, const Color(0xFFFBF7EE), ls: .8, center: true);
        c.restore();

        // The postmark: the number's city and today's date, tilted -9°, in slightly faded ink.
        const pmx = 262.0, pmy = 118.0;
        final city = areaInfo(areaCode).en;
        final st = _states[city];
        final ringText = st == null ? '$city · OWNLINE ·' : '$city · $st · OWNLINE ·';
        final now = DateTime.now();
        const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        c.saveLayer(const Rect.fromLTWH(0, 0, W, H), Paint()..color = const Color(0xB8000000));
        c.translate(pmx, pmy);
        c.rotate(-9 * math.pi / 180);
        c.translate(-pmx, -pmy);
        final stroke = Paint()
          ..style = PaintingStyle.stroke
          ..color = ink;
        c.drawCircle(const Offset(pmx, pmy), 38, stroke..strokeWidth = 1.6);
        c.drawCircle(const Offset(pmx, pmy), 23, stroke..strokeWidth = 1.2);
        // Text on the ring: from the left point, clockwise over the top (the SVG textPath, startOffset 2%).
        const rr = 30.0;
        var s = 2 * math.pi * rr * .02;
        // The preview's PORTLAND fills about two thirds of the ring; a longer city is set smaller so it never wraps
        // into itself.
        var size = 8.2, gap = 1.6;
        double length() => ringText.split('').fold(0.0, (a, ch) {
              final tp = _tp(ch, size, ink);
              final w = tp.width + gap;
              tp.dispose();
              return a + w;
            });
        final room = 2 * math.pi * rr * .74, used = length();
        if (used > room) {
          size *= room / used;
          gap *= room / used;
        }
        for (final ch in ringText.split('')) {
          final tp = _tp(ch, size, ink);
          final adv = tp.width + gap;
          final th = math.pi + (s + tp.width / 2) / rr;
          c.save();
          c.translate(pmx + rr * math.cos(th), pmy + rr * math.sin(th));
          c.rotate(th + math.pi / 2);
          tp.paint(c, Offset(-tp.width / 2, -tp.computeDistanceToActualBaseline(TextBaseline.alphabetic)));
          c.restore();
          tp.dispose();
          s += adv;
        }
        _text(c, '${months[now.month - 1]} ${now.day}', pmx, pmy - 2, 8.5, ink, center: true);
        _text(c, '${now.year}', pmx, pmy + 8, 7, ink, center: true);
        final wave = Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.6
          ..color = ink.withValues(alpha: .55);
        for (var i = 0; i < 5; i++) {
          final y = pmy - 22 + i * 11;
          final p = Path()..moveTo(pmx + 36, y);
          var x = pmx + 36;
          for (var k = 0; k < 6; k++) {
            p.quadraticBezierTo(x + 9, y + (k.isEven ? -5 : 5), x + 18, y);
            x += 18;
          }
          c.drawPath(p, wave);
        }
        c.restore();

        c.save();
        c.translate(24, 96);
        c.drawRect(const Rect.fromLTWH(0, 0, 78, 17), Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.1
          ..color = blue);
        _text(c, 'PAR AVION', 39, 11.6, 7.4, blue, ls: 1.3, center: true);
        c.restore();
        _Noise.paint(c, const Rect.fromLTWH(0, 0, W, H), const Color(0xFF73664D), .07);
      });

  @override
  bool shouldRepaint(_AirmailPainter old) => old.areaCode != areaCode || old.day != day;
}

// ---------------------------------------------------------------- the room behind a revealed card

/// The revealed face's own world filling the room behind the card (pack reveal, 2026-11-25): 云雷's storm clouds,
/// 日蚀's corona spilling out from behind the card, 斜阳's sunlit wall, 霜花's snowy night. [moon] is where the card's moon is on screen (centre and radius),
/// for 日蚀. Rendered at half resolution: it sits behind the card, dimmed, and a soft image reads better there.
class RoomArt extends StatefulWidget {
  const RoomArt({super.key, required this.skin, this.moon, this.cardHeight = 216});
  final Skin skin;
  final (Offset, double)? moon;
  final double cardHeight;

  /// Whether [skin] has a room of its own.
  static bool has(Skin s) => opacity(s) > 0;

  /// How strongly the room shows over the dark stage (斜阳's wall is bright, so it stays dim; white copy sits on it).
  static double opacity(Skin s) => switch (s) {
        Skin.tempest => .62,
        Skin.eclipse => .9,
        Skin.sunlit => .42,
        Skin.frost => .75,
        _ => 0,
      };

  @override
  State<RoomArt> createState() => _RoomArtState();
}

class _RoomArtState extends State<RoomArt> with SingleTickerProviderStateMixin<RoomArt>, _Paced<RoomArt> {
  ui.FragmentShader? _shader;
  ui.Image? _img;
  Size _size = Size.zero;

  @override
  void dispose() {
    _img?.dispose();
    _shader?.dispose();
    super.dispose();
  }

  ui.Image? _render(double t) {
    final program = widget.skin == Skin.eclipse ? Faces._room : Faces._programs[widget.skin];
    if (program == null || _size.isEmpty) return null;
    const k = .5;
    final w = (_size.width * k).round(), h = (_size.height * k).round();
    final sh = _shader ??= program.fragmentShader();
    sh
      ..setFloat(0, w.toDouble())
      ..setFloat(1, h.toDouble())
      ..setFloat(2, t);
    if (widget.skin == Skin.eclipse) {
      final (c, r) = widget.moon ?? (Offset(_size.width * .75, _size.height * .47), 55.0);
      sh
        ..setFloat(3, c.dx * k)
        ..setFloat(4, c.dy * k)
        ..setFloat(5, r * k)
        // The card's corona falls off per card height; out here it spreads about twice as far.
        ..setFloat(6, _size.height / widget.cardHeight / 2);
    }
    final rec = ui.PictureRecorder();
    Canvas(rec).drawRect(Rect.fromLTWH(0, 0, w.toDouble(), h.toDouble()), Paint()..shader = sh);
    final pic = rec.endRecording();
    final img = pic.toImageSync(w, h);
    pic.dispose();
    return img;
  }

  @override
  void frame(double t) {
    final img = _render(t);
    if (img == null) return;
    setState(() {
      _img?.dispose();
      _img = img;
    });
  }

  @override
  Widget build(BuildContext context) => widget.skin == Skin.frost ? const _FrostArt(still: false, dpr: 1) : LayoutBuilder(builder: (context, c) {
        _size = c.biggest;
        startPacing();
        return CustomPaint(size: _size, painter: _ImagePainter(_img, const Color(0x00000000)));
      });
}
