import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'motion.dart';
import 'sky.dart';
import 'tokens.dart';

class DxSkyDialOverlay extends StatefulWidget {
  const DxSkyDialOverlay({
    super.key,
    required this.active,
    required this.hourListenable,
    required this.isLiveTime,
    required this.zh,
    required this.colors,
    required this.onHourChanged,
    required this.onRestoreLive,
    required this.onClose,
  });

  final bool active, isLiveTime, zh;
  final ValueListenable<double> hourListenable;
  final DxColors colors;
  final ValueChanged<double> onHourChanged;
  final VoidCallback onRestoreLive, onClose;

  @override
  State<DxSkyDialOverlay> createState() => _DxSkyDialOverlayState();
}

class _DxSkyDialOverlayState extends State<DxSkyDialOverlay> {
  static const _presets = <(String, String, double)>[
    ('清晨', 'Dawn', 7.0),
    ('正午', 'Noon', 12.5),
    ('黄昏', 'Dusk', 18.25),
    ('星夜', 'Night', 22.5),
  ];

  double _dragStartHour = 12.0, _dragStartX = 0.0;
  int _lastTickHour = -1;
  bool _mountedOverlay = false;

  @override
  void initState() { super.initState(); _mountedOverlay = widget.active; }

  @override
  void didUpdateWidget(DxSkyDialOverlay old) {
    super.didUpdateWidget(old);
    if (widget.active && !_mountedOverlay) _mountedOverlay = true;
  }

  void _emitHour(double h) {
    widget.onHourChanged(h);
    final w = h.floor();
    if (w != _lastTickHour) { _lastTickHour = w; HapticFeedback.selectionClick(); }
  }

  static bool _nearHour(double h, double target) {
    final d = (h - target).abs() % 24.0;
    return (d > 12.0 ? 24.0 - d : d) <= 1.6;
  }

  Widget _pill(DxColors c, String text, bool sel, VoidCallback onTap, {EdgeInsets padding = const EdgeInsets.symmetric(horizontal: 14, vertical: 7), bool strongRim = false}) => DxPress(
        scale: 0.95,
        onTap: onTap,
        child: Container(
          padding: padding,
          decoration: BoxDecoration(
            color: sel ? c.focalBg : c.glass,
            borderRadius: BorderRadius.circular(DxRadius.pill),
            border: Border.all(color: sel ? c.focalBg : (strongRim ? c.rimStrong : c.rim)),
          ),
          child: Text(text, style: DxType.meta(sel ? c.focalInk : (strongRim ? c.ink : c.inkSoft), semi: sel || strongRim)),
        ),
      );

  @override
  Widget build(BuildContext context) {
    if (!widget.active && !_mountedOverlay) return const SizedBox.shrink();
    final c = widget.colors;
    const rulerW = 264.0;
    return IgnorePointer(
      ignoring: !widget.active,
      child: AnimatedOpacity(
        duration: const Duration(milliseconds: 220), curve: Curves.easeOut, opacity: widget.active ? 1.0 : 0.0,
        onEnd: () { if (!widget.active && mounted && _mountedOverlay) setState(() => _mountedOverlay = false); },
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onHorizontalDragStart: (d) { _dragStartHour = widget.hourListenable.value; _dragStartX = d.globalPosition.dx; _lastTickHour = _dragStartHour.floor(); },
          onHorizontalDragUpdate: (d) => _emitHour(((_dragStartHour + ((d.globalPosition.dx - _dragStartX) / math.max(220.0, MediaQuery.sizeOf(context).width * 0.72)) * 24.0) % 24.0 + 24.0) % 24.0),
          child: SafeArea(
            child: Stack(children: [
              Positioned(
                top: 12, left: 16, right: 16,
                child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                  _pill(
                    c,
                    widget.zh ? '跟随实时' : 'Live Time',
                    widget.isLiveTime,
                    () { HapticFeedback.mediumImpact(); widget.onRestoreLive(); },
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                    strongRim: true,
                  ),
                  DxPress(
                    onTap: () { HapticFeedback.selectionClick(); widget.onClose(); },
                    child: Container(
                      width: 38, height: 38, alignment: Alignment.center,
                      decoration: BoxDecoration(color: c.glass, shape: BoxShape.circle, border: Border.all(color: c.rimStrong)),
                      child: Icon(Icons.close_rounded, size: 20, color: c.ink),
                    ),
                  ),
                ]),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 68, 20, 20),
                child: Center(
                  child: AnimatedScale(
                    duration: Duration(milliseconds: widget.active ? 300 : 220), curve: widget.active ? DxM.spring : Curves.easeIn, scale: widget.active ? 1.0 : 0.94,
                    child: ValueListenableBuilder<double>(
                      valueListenable: widget.hourListenable,
                      builder: (_, rawH, hintPill) {
                        final h = ((rawH % 24.0) + 24.0) % 24.0;
                        final hh = h.floor().toString().padLeft(2, '0'), mm = ((h - h.floor()) * 60).floor().toString().padLeft(2, '0');
                        return Column(mainAxisSize: MainAxisSize.min, children: [
                          RepaintBoundary(child: SizedBox(width: 240, height: 64, child: CustomPaint(painter: _CelestialArcPainter(h, c.ink, c.inkFaint, c.focalBg)))),
                          const SizedBox(height: 8),
                          Text('$hh:$mm', style: DxType.hero(c.ink).copyWith(fontSize: 46, letterSpacing: 1.2)),
                          const SizedBox(height: 4),
                          Text(SkyPalette.moodLabel(h, zh: widget.zh), style: DxType.body(c.inkSoft, semi: true)),
                          const SizedBox(height: 14),
                          GestureDetector(
                            behavior: HitTestBehavior.opaque,
                            onTapDown: (d) => _emitHour((d.localPosition.dx / rulerW).clamp(0.0, 0.999) * 24.0),
                            onHorizontalDragUpdate: (d) => _emitHour((d.localPosition.dx / rulerW).clamp(0.0, 0.999) * 24.0),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(vertical: 8),
                              child: Column(children: [
                                RepaintBoundary(child: SizedBox(width: rulerW, height: 20, child: CustomPaint(painter: _HourRulerPainter(h, c.ink, c.inkFaint)))),
                                const SizedBox(height: 6),
                                SizedBox(width: rulerW, child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [for (final mk in const ['00', '06', '12', '18', '24']) Text(mk, style: DxType.meta(c.inkFaint, mono: true))])),
                              ]),
                            ),
                          ),
                          const SizedBox(height: 14),
                          Row(mainAxisSize: MainAxisSize.min, children: [
                            for (int i = 0; i < _presets.length; i++) ...[
                              if (i > 0) const SizedBox(width: 8),
                              _pill(c, widget.zh ? _presets[i].$1 : _presets[i].$2, _nearHour(h, _presets[i].$3), () => _emitHour(_presets[i].$3)),
                            ],
                          ]),
                          const SizedBox(height: 14),
                          hintPill!,
                        ]);
                      },
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
                        decoration: BoxDecoration(color: c.glass, borderRadius: BorderRadius.circular(DxRadius.pill), border: Border.all(color: c.rimStrong)),
                        child: Text(widget.zh ? '左右滑动预览 24h 天色 · 点 × 保存' : 'Drag for 24h sky · Tap × to save', style: DxType.meta(c.inkSoft)),
                      ),
                    ),
                  ),
                ),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

class _CelestialArcPainter extends CustomPainter {
  _CelestialArcPainter(this.hour, this.ink, this.faint, this.accent);
  final double hour;
  final Color ink, faint, accent;
  @override
  void paint(Canvas canvas, Size size) {
    final cx = size.width / 2, cy = size.height + 34, r = size.width * 0.48;
    const start = -math.pi * 0.80, sweep = math.pi * 0.60;
    canvas.drawArc(Rect.fromCircle(center: Offset(cx, cy), radius: r), start, sweep, false, Paint()..color = faint..style = PaintingStyle.stroke..strokeWidth = 1.2..strokeCap = StrokeCap.round);
    final ang = start + sweep * (hour / 24.0).clamp(0.0, 1.0), pos = Offset(cx + r * math.cos(ang), cy + r * math.sin(ang));
    canvas.drawCircle(pos, 13, Paint()..color = accent.withValues(alpha: 0.24));
    canvas.drawCircle(pos, 5.2, Paint()..color = ink);
  }
  @override
  bool shouldRepaint(covariant _CelestialArcPainter old) => old.hour != hour || old.ink != ink;
}

class _HourRulerPainter extends CustomPainter {
  _HourRulerPainter(this.hour, this.ink, this.faint);
  final double hour;
  final Color ink, faint;
  @override
  void paint(Canvas canvas, Size size) {
    final minor = Paint()..color = faint..strokeWidth = 1.2..strokeCap = StrokeCap.round;
    final major = Paint()..color = ink.withValues(alpha: 0.68)..strokeWidth = 1.6..strokeCap = StrokeCap.round;
    for (int i = 0; i <= 24; i++) {
      final x = (i / 24.0) * size.width;
      canvas.drawLine(Offset(x, i % 6 == 0 ? 2.0 : 7.0), Offset(x, size.height - 2), i % 6 == 0 ? major : minor);
    }
    final nx = (hour / 24.0) * size.width;
    canvas.drawLine(Offset(nx, 0), Offset(nx, size.height), Paint()..color = ink..strokeWidth = 2.6..strokeCap = StrokeCap.round);
  }
  @override
  bool shouldRepaint(covariant _HourRulerPainter old) => old.hour != hour || old.ink != ink;
}
