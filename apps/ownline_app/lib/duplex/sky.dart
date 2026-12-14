import 'dart:async';
import 'dart:isolate';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/scheduler.dart';
import 'package:material_ui/material_ui.dart';

import 'sky_atmosphere.dart';
export 'sky_atmosphere.dart';

class SkyPalette {
  const SkyPalette({required this.zenith, required this.midSky, required this.horizon, required this.cloudLit, required this.cloudShade, required this.sunColor, required this.atmosphere});
  final Color zenith, midSky, horizon, cloudLit, cloudShade, sunColor;
  final SkyAtmosphereUniforms atmosphere;
  Color get top => zenith;
  bool get isLightUi => false;

  @override
  bool operator ==(Object other) => identical(this, other) || (other is SkyPalette && other.zenith == zenith && other.midSky == midSky && other.horizon == horizon && other.cloudLit == cloudLit && other.cloudShade == cloudShade && other.sunColor == sunColor && other.atmosphere == atmosphere);
  @override
  int get hashCode => Object.hash(zenith, midSky, horizon, cloudLit, cloudShade, sunColor, atmosphere);

  static SkyPalette forHour(double hour) {
    final a = SkyAtmosphereSolver.solve(hour: hour);
    return SkyPalette(zenith: a.zenithTint, midSky: Color.lerp(a.zenithTint, a.horizonTint, 0.45)!, horizon: a.horizonTint, cloudLit: a.cloudTint, cloudShade: Color.lerp(a.zenithTint, const Color(0xFF0E1320), 0.35)!, sunColor: a.sunTint, atmosphere: a);
  }

  static String moodLabel(double hour, {required bool zh}) {
    final h = ((hour % 24.0) + 24.0) % 24.0;
    if (h >= 5.2 && h < 8.8) return zh ? '清晨微光' : 'Morning Glow';
    if (h >= 8.8 && h < 16.5) return zh ? '流云浮空' : 'Drifting Clouds';
    if (h >= 16.5 && h < 19.3) return zh ? '黄昏暮霭' : 'Golden Dusk';
    if (h >= 19.3 && h < 22.8) return zh ? '夜幕微云' : 'Evening Mist';
    return zh ? '深夜星穹' : 'Starry Night';
  }
}

/// Off-thread 513x513 seamless periodic C2 Perlin FBM baker (period=8 -> 64 texels/unit; row/col 512 == 0).
Uint8List _bakeCloudTex513() {
  const n = 512, size = 513;
  final gx = Float64List(256), gy = Float64List(256);
  for (int i = 0; i < 256; i++) {
    final a = (i / 256.0) * math.pi * 2.0;
    gx[i] = math.cos(a); gy[i] = math.sin(a);
  }
  int hash(int x, int y, int s) {
    var h = (x * 374761393 + y * 668265263 + s * 1442695041) & 0x7fffffff;
    h = ((h ^ (h >> 13)) * 1274126177) & 0x7fffffff;
    return (h ^ (h >> 16)) & 255;
  }
  double pnoise(double x, double y, int mask, int s) {
    final ix = x.floor(), iy = y.floor(), fx = x - ix, fy = y - iy;
    final ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0), uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);
    final x0 = ix & mask, y0 = iy & mask, x1 = (x0 + 1) & mask, y1 = (y0 + 1) & mask;
    final h00 = hash(x0, y0, s), h10 = hash(x1, y0, s), h01 = hash(x0, y1, s), h11 = hash(x1, y1, s);
    final n00 = gx[h00] * fx + gy[h00] * fy, n10 = gx[h10] * (fx - 1.0) + gy[h10] * fy;
    final n01 = gx[h01] * fx + gy[h01] * (fy - 1.0), n11 = gx[h11] * (fx - 1.0) + gy[h11] * (fy - 1.0);
    final a0 = n00 + (n10 - n00) * ux, a1 = n01 + (n11 - n01) * ux;
    return ((a0 + (a1 - a0) * uy) * 0.68 + 0.5).clamp(0.0, 1.0);
  }
  final out = Uint8List(size * size * 4);
  for (int py = 0; py < n; py++) {
    final v = py / n, rowOff = py * size * 4;
    for (int px = 0; px < n; px++) {
      final u = px / n, idx = rowOff + px * 4;
      final r = 0.56 * pnoise(u * 8, v * 8, 7, 11) + 0.29 * pnoise(u * 16 + 0.37, v * 16 + 0.71, 15, 37) + 0.15 * pnoise(u * 32 + 0.61, v * 32 + 0.23, 31, 73);
      final g = 0.65 * pnoise(u * 8 + 0.53, v * 8 + 0.19, 7, 131) + 0.35 * pnoise(u * 16 + 0.17, v * 16 + 0.83, 15, 179);
      final b = 0.64 * pnoise(u * 8 + 0.29, v * 8 + 0.67, 7, 223) + 0.36 * pnoise(u * 16 + 0.79, v * 16 + 0.41, 15, 277);
      final a = 0.78 * pnoise(u * 4 + 0.41, v * 4 + 0.13, 3, 313) + 0.22 * pnoise(u * 8 + 0.87, v * 8 + 0.59, 7, 359);
      out[idx] = (r * 255 + 0.5).toInt().clamp(0, 255); out[idx + 1] = (g * 255 + 0.5).toInt().clamp(0, 255);
      out[idx + 2] = (b * 255 + 0.5).toInt().clamp(0, 255); out[idx + 3] = (a * 247 + 4.5).toInt().clamp(4, 251);
    }
    final dst = rowOff + n * 4;
    out[dst] = out[rowOff]; out[dst + 1] = out[rowOff + 1]; out[dst + 2] = out[rowOff + 2]; out[dst + 3] = out[rowOff + 3];
  }
  out.setRange(n * size * 4, size * size * 4, out, 0);
  return out;
}

class DxSkyEngine extends ChangeNotifier {
  DxSkyEngine._() {
    _lifecycle = AppLifecycleListener(
      onResume: () { _appResumed = true; _lastTick = Duration.zero; _lastNotify = Duration.zero; _syncTicker(); },
      onInactive: _pause, onPause: _pause, onHide: _pause,
    );
  }
  static final DxSkyEngine instance = DxSkyEngine._();

  ui.FragmentProgram? _program;
  ui.FragmentShader? _fullShader;
  ui.Image? _cloudTex;
  // CRITICAL: FilterQuality.low enables GPU hardware bilinear (GL_LINEAR) for silky clouds!
  final Paint _fullPaint = Paint()..filterQuality = FilterQuality.low;

  bool _loading = false, _keyboardOpen = false, _appResumed = true;
  double _lockedW = 0, _lockedH = 0, _revealAlpha = 0, _phase = 0, _speedMultiplier = 1.0;
  int _style = 0, _attachments = 0, _modalDepth = 0, _transitionDepth = 0;
  SkyPalette _targetPalette = SkyPalette.forHour(12.0);
  SkyAtmosphereUniforms _currentAtmo = SkyPalette.forHour(12.0).atmosphere;
  Offset _parallaxCurrent = Offset.zero, _parallaxTarget = Offset.zero, _breezeVelocity = Offset.zero;
  Ticker? _ticker;
  Duration _lastTick = Duration.zero, _lastNotify = Duration.zero;
  late final AppLifecycleListener _lifecycle;

  SkyPalette get palette => _targetPalette;
  bool get isTransitioning => _transitionDepth > 0;
  double get _dpr => ui.PlatformDispatcher.instance.views.isEmpty ? 2.5 : ui.PlatformDispatcher.instance.views.first.devicePixelRatio.clamp(1.0, 4.0);
  bool get _isFrozen => !_appResumed || _attachments <= 0 || _program == null || _cloudTex == null || _modalDepth > 0 || _transitionDepth > 0 || _keyboardOpen;

  void _pause() { _appResumed = false; _syncTicker(); }
  void setParallaxTarget({double? x, double? y}) {
    final ny = (y ?? _parallaxTarget.dy).clamp(-0.45, 0.45);
    if (ny != _parallaxTarget.dy) _parallaxTarget = Offset(0.0, ny);
  }
  void nudgeBreeze(Offset delta) { _breezeVelocity = Offset(0.0, (_breezeVelocity.dy + delta.dy).clamp(-0.45, 0.45)); }
  void setKeyboardOpen(bool open) { if (_keyboardOpen != open) { _keyboardOpen = open; _syncTicker(); } }
  void attach() { _attachments++; ensureLoaded(); _syncTicker(); }
  void detach() { if (_attachments > 0) _attachments--; _syncTicker(); }
  void beginModal() { _modalDepth++; _syncTicker(); }
  void endModal() { if (_modalDepth > 0) { _modalDepth--; _syncTicker(); } }
  void beginTransition() { final was = _transitionDepth > 0; _transitionDepth++; _syncTicker(); if (!was) notifyListeners(); }
  void endTransition() { if (_transitionDepth > 0) { _transitionDepth--; _syncTicker(); if (_transitionDepth == 0) notifyListeners(); } }

  Future<void> ensureLoaded() async {
    if ((_program != null && _cloudTex != null) || _loading) return;
    _loading = true;
    try {
      final progF = ui.FragmentProgram.fromAsset('shaders/duplex_sky.frag');
      final bytesF = Isolate.run(_bakeCloudTex513);
      final prog = await progF;
      final c = Completer<ui.Image>();
      ui.decodeImageFromPixels(await bytesF, 513, 513, ui.PixelFormat.rgba8888, c.complete);
      final tex = await c.future;
      _program = prog; _cloudTex = tex;
      _fullShader = prog.fragmentShader()..setImageSampler(0, tex);
      _fullPaint..filterQuality = FilterQuality.low..shader = _fullShader;
      _currentAtmo = _targetPalette.atmosphere; _revealAlpha = 0.08;
      _syncTicker(); notifyListeners();
    } catch (e) { debugPrint('DxSkyEngine load failed: $e'); } finally { _loading = false; }
  }

  void updateConfig({required SkyPalette palette, double speedMultiplier = 1.0, int style = 0, bool interactive = false}) {
    final changed = _targetPalette != palette || _style != style;
    _targetPalette = palette; _speedMultiplier = speedMultiplier; _style = style;
    if (changed) { if (_program == null || interactive) _currentAtmo = palette.atmosphere; notifyListeners(); }
  }

  void _syncTicker() {
    if (_isFrozen) {
      if (_ticker?.isActive ?? false) _ticker!.stop();
      _lastTick = Duration.zero;
      _lastNotify = Duration.zero;
    } else {
      _ticker ??= Ticker(_onTick);
      if (!_ticker!.isActive) { _lastTick = Duration.zero; _lastNotify = Duration.zero; _ticker!.start(); }
    }
  }

  static double _lerp(double a, double b, double t) => a + (b - a) * t;
  static Color _lerpC(Color a, Color b, double t) => Color.lerp(a, b, t)!;
  static double _ss(double e0, double e1, double x) { final t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
  static double _lin(double c) => math.pow(math.max(c, 1e-6), 2.2).toDouble();

  void _stepMorph(double dt) {
    final t = _targetPalette.atmosphere;
    if (_currentAtmo == t) return;
    final f = 1.0 - math.exp(-dt * 5.2);
    if (f > 0.96) { _currentAtmo = t; return; }
    final a = _currentAtmo;
    var sx = _lerp(a.sunX, t.sunX, f), sy = _lerp(a.sunY, t.sunY, f), sz = _lerp(a.sunZ, t.sunZ, f);
    final sL = math.sqrt(math.max(1e-5, sx * sx + sy * sy + sz * sz));
    var mx = _lerp(a.moonX, t.moonX, f), my = _lerp(a.moonY, t.moonY, f), mz = _lerp(a.moonZ, t.moonZ, f);
    final mL = math.sqrt(math.max(1e-5, mx * mx + my * my + mz * mz));
    _currentAtmo = SkyAtmosphereUniforms(
      sunX: sx / sL, sunY: sy / sL, sunZ: sz / sL, moonX: mx / mL, moonY: my / mL, moonZ: mz / mL,
      zenithTint: _lerpC(a.zenithTint, t.zenithTint, f), horizonTint: _lerpC(a.horizonTint, t.horizonTint, f),
      sunTint: _lerpC(a.sunTint, t.sunTint, f), cloudTint: _lerpC(a.cloudTint, t.cloudTint, f),
      cloudLow: _lerp(a.cloudLow, t.cloudLow, f), cloudMid: _lerp(a.cloudMid, t.cloudMid, f), cloudHigh: _lerp(a.cloudHigh, t.cloudHigh, f),
      windX: _lerp(a.windX, t.windX, f), windY: _lerp(a.windY, t.windY, f), aerosol: _lerp(a.aerosol, t.aerosol, f),
      humidity: _lerp(a.humidity, t.humidity, f), weatherRain: _lerp(a.weatherRain, t.weatherRain, f), skyglow: _lerp(a.skyglow, t.skyglow, f),
      exposure: _lerp(a.exposure, t.exposure, f), dayFactor: _lerp(a.dayFactor, t.dayFactor, f), twilightFactor: _lerp(a.twilightFactor, t.twilightFactor, f),
    );
    if (_currentAtmo == t) _currentAtmo = t;
  }

  void _onTick(Duration elapsed) {
    if (_lastTick == Duration.zero) { _lastTick = elapsed; _lastNotify = elapsed; notifyListeners(); return; }
    final dt = ((elapsed - _lastTick).inMicroseconds / 1000000.0).clamp(0.0, 0.05);
    _lastTick = elapsed;
    _phase = (_phase + dt * _speedMultiplier) % 100000.0;
    if (_revealAlpha < 1.0) _revealAlpha = (_revealAlpha + dt / 0.55).clamp(0.0, 1.0);
    _stepMorph(dt);
    final dyVel = _breezeVelocity.dy * math.exp(-dt * 2.8);
    _breezeVelocity = dyVel.abs() < 1e-3 ? Offset.zero : Offset(0.0, dyVel);
    final curY = _parallaxCurrent.dy + (_parallaxTarget.dy + _breezeVelocity.dy - _parallaxCurrent.dy) * (1.0 - math.exp(-dt * 7.5));
    _parallaxCurrent = (_breezeVelocity == Offset.zero && (curY - _parallaxTarget.dy).abs() < 1e-3) ? _parallaxTarget : Offset(0.0, curY);
    final steady = _revealAlpha >= 0.999 &&
        _currentAtmo == _targetPalette.atmosphere &&
        _breezeVelocity == Offset.zero &&
        (_parallaxCurrent - _parallaxTarget).distanceSquared < 1e-6 &&
        _speedMultiplier <= 1.01;
    if (steady && _lastNotify != Duration.zero && (elapsed - _lastNotify).inMilliseconds < 50) {
      return;
    }
    _lastNotify = elapsed;
    notifyListeners();
  }

  void _writeUniforms(ui.FragmentShader s, double hostW, double hostH, double alpha) {
    final a = _currentAtmo, driftT = (_phase * 0.42) % 8192.0;
    final sL = math.sqrt(math.max(1e-6, a.sunX * a.sunX + a.sunY * a.sunY + a.sunZ * a.sunZ));
    final sx = a.sunX / sL, sy = a.sunY / sL, sz = a.sunZ / sL;
    final mL = math.sqrt(math.max(1e-6, a.moonX * a.moonX + a.moonY * a.moonY + a.moonZ * a.moonZ));
    final mx = a.moonX / mL, my = a.moonY / mL, mz = a.moonZ / mL;
    final zR = _lin(a.zenithTint.r), zG = _lin(a.zenithTint.g), zB = _lin(a.zenithTint.b);
    final hR = _lin(a.horizonTint.r), hG = _lin(a.horizonTint.g), hB = _lin(a.horizonTint.b);
    final sR = _lin(a.sunTint.r), sG = _lin(a.sunTint.g), sB = _lin(a.sunTint.b);
    final cR = _lin(a.cloudTint.r), cG = _lin(a.cloudTint.g), cB = _lin(a.cloudTint.b);
    final dayF = _ss(-0.08, 0.26, sy), twilight = _ss(-0.22, 0.04, sy) * (1.0 - _ss(0.06, 0.34, sy));
    final nightM = (1.0 - _ss(-0.22, -0.02, sy)) * (1.0 - a.weatherRain * 0.75);
    final bWave = (0.5 - 0.5 * math.cos(driftT * 1.96)).clamp(0.0, 1.0);
    final breath = (math.pow(math.max(bWave, 1e-6), 1.45).toDouble() * 0.84 + (0.5 - 0.5 * math.cos(driftT * 0.98 + 0.8)) * 0.16).clamp(0.0, 1.0);
    final overcast = (a.cloudLow * 0.45 + a.cloudMid * 0.45 + a.cloudHigh * 0.10).clamp(0.0, 1.0);
    final sunVis = _ss(-0.10, 0.14, sy) * (1.0 - overcast * 0.60) * (1.0 - a.weatherRain * 0.82);
    final moonVis = _ss(-0.02, 0.22, my) * (1.0 - overcast * 0.75);
    final starVis = nightM * (1.0 - overcast * 0.85) * (1.0 - _ss(0.36, 0.88, a.skyglow));
    final mBst = 0.55 + 0.45 * _ss(-0.05, 0.25, my), dMix = _ss(0.02, 0.24, dayF), sBst = 0.98 + 0.50 * dayF, rAt = 1.0 - a.weatherRain * 0.52;
    final wdx = a.windX + 0.001, wdy = a.windY + 0.001, wL = math.sqrt(math.max(1e-6, wdx * wdx + wdy * wdy));
    final pitch = 0.40 - (_parallaxCurrent.dy * 0.06).clamp(-0.035, 0.035), shZ = math.max(sz, 0.05), shL = math.sqrt(math.max(1e-6, sx * sx + shZ * shZ));
    final v = <double>[
      hostW, hostH, driftT, _dpr, sx, sy, sz, sunVis, mx, my, mz, moonVis,
      zR, zG, zB, starVis, hR, hG, hB, _style.toDouble(), sR, sG, sB, a.exposure * (0.935 + 0.14 * breath),
      cR, cG, cB, alpha, _lerp(0.44 * mBst, sR * sBst, dMix) * rAt, _lerp(0.52 * mBst, sG * sBst, dMix) * rAt, _lerp(0.74 * mBst, sB * sBst, dMix) * rAt, dayF,
      _lerp(zR * 1.24, _lerp(zR, hR, 0.42), 0.58), _lerp(zG * 1.24, _lerp(zG, hG, 0.42), 0.58), _lerp(zB * 1.24, _lerp(zB, hB, 0.42), 0.58), twilight,
      a.cloudLow, a.cloudMid, a.cloudHigh, nightM, a.windX, a.windY, wdx / wL, wdy / wL,
      a.aerosol, a.humidity, a.weatherRain, a.skyglow, math.cos(pitch), math.sin(pitch), sx / shL, shZ / shL, breath, _parallaxCurrent.dy,
    ];
    for (int i = 0; i < v.length; i++) { s.setFloat(i, v[i]); }
  }

  Size _resolveHostSize(Size size) {
    if (size.width <= 0 || size.height <= 0) return const Size(400, 800);
    if ((size.width - _lockedW).abs() > 2.0) { _lockedW = size.width; _lockedH = size.height; }
    else if (size.height > _lockedH) { _lockedH = size.height; }
    return Size(size.width, size.height < _lockedH * 0.88 ? _lockedH : size.height);
  }

  void _paintPlaceholder(Canvas canvas, Size size) => canvas.drawRect(Offset.zero & size, Paint()..shader = LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, stops: const [0.0, 0.56, 1.0], colors: [_targetPalette.zenith, _targetPalette.midSky, _targetPalette.horizon]).createShader(Offset.zero & size));

  void paintFull(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final shader = _fullShader;
    if (shader == null || _cloudTex == null) { _paintPlaceholder(canvas, size); return; }
    final host = _resolveHostSize(size), rev = _revealAlpha < 0.999;
    if (rev) _paintPlaceholder(canvas, size);
    _writeUniforms(shader, host.width, host.height, rev ? Curves.easeOutCubic.transform(_revealAlpha) : 1.0);
    canvas.drawRect(Offset.zero & size, _fullPaint);
  }

  void paintSlice(Canvas canvas, Rect localDest, Rect screenRect, Size screenSize, {bool isTop = true}) {
    if (localDest.isEmpty) return;
    final c = isTop ? _targetPalette.zenith : _targetPalette.horizon;
    canvas.drawRect(localDest, Paint()..shader = LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: isTop ? [c, c.withValues(alpha: 0.0)] : [c.withValues(alpha: 0.0), c]).createShader(localDest));
  }

  @override
  void dispose() { _lifecycle.dispose(); _ticker?.dispose(); _fullShader?.dispose(); _cloudTex?.dispose(); _ticker = null; _fullShader = null; _cloudTex = null; _program = null; super.dispose(); }
}

class DxSkyKeyboardWatcher extends StatelessWidget {
  const DxSkyKeyboardWatcher({super.key});
  @override
  Widget build(BuildContext context) { DxSkyEngine.instance.setKeyboardOpen(MediaQuery.viewInsetsOf(context).bottom > 0.5); return const SizedBox.shrink(); }
}

class DuplexSkyBackground extends StatefulWidget {
  const DuplexSkyBackground({super.key, this.palette, this.paletteListenable, this.styleListenable, this.speedListenable, this.interactiveListenable, this.speedMultiplier = 1.0, this.interactive = false}) : assert(palette != null || paletteListenable != null);
  final SkyPalette? palette;
  final ValueListenable<SkyPalette>? paletteListenable;
  final ValueListenable<int>? styleListenable;
  final ValueListenable<double>? speedListenable;
  final ValueListenable<bool>? interactiveListenable;
  final double speedMultiplier;
  final bool interactive;
  @override
  State<DuplexSkyBackground> createState() => _DuplexSkyBackgroundState();
}

class _DuplexSkyBackgroundState extends State<DuplexSkyBackground> {
  final DxSkyEngine _engine = DxSkyEngine.instance;
  bool _attached = false;
  void _bind(DuplexSkyBackground w, bool add) { for (final l in [w.paletteListenable, w.styleListenable, w.speedListenable, w.interactiveListenable]) { if (l != null) add ? l.addListener(_pushConfig) : l.removeListener(_pushConfig); } }
  @override
  void initState() { super.initState(); _bind(widget, true); _pushConfig(); }
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final on = TickerMode.valuesOf(context).enabled;
    if (on && !_attached) { _attached = true; _engine.attach(); } else if (!on && _attached) { _attached = false; _engine.detach(); }
  }
  @override
  void didUpdateWidget(DuplexSkyBackground old) { super.didUpdateWidget(old); _bind(old, false); _bind(widget, true); _pushConfig(); }
  void _pushConfig() => _engine.updateConfig(palette: widget.paletteListenable?.value ?? widget.palette!, style: widget.styleListenable?.value ?? 0, speedMultiplier: widget.speedListenable?.value ?? widget.speedMultiplier, interactive: widget.interactiveListenable?.value ?? widget.interactive);
  @override
  void dispose() { _bind(widget, false); if (_attached) { _attached = false; _engine.detach(); } super.dispose(); }
  @override
  Widget build(BuildContext context) => RepaintBoundary(child: CustomPaint(isComplex: true, willChange: true, painter: _SkyBlitPainter(_engine), child: const SizedBox.expand()));
}

class _SkyBlitPainter extends CustomPainter {
  _SkyBlitPainter(this.engine) : super(repaint: engine);
  final DxSkyEngine engine;
  @override
  void paint(Canvas canvas, Size size) => engine.paintFull(canvas, size);
  @override
  bool shouldRepaint(covariant _SkyBlitPainter old) => old.engine != engine;
}
