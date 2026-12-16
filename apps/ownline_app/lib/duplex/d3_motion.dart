import 'dart:math' as math;

import 'package:flutter/physics.dart';
import 'package:flutter/scheduler.dart';
import 'package:material_ui/material_ui.dart';

import 'motion.dart';
import 'tokens.dart';

/// D3 Motion Pro spring presets (stiffness, damping) ported to Flutter physics.
class DxD3Spring {
  static const follow = SpringDescription(mass: 1.0, stiffness: 900.0, damping: 50.0);
  static const settle = SpringDescription(mass: 1.0, stiffness: 280.0, damping: 22.0);
  static const soft = SpringDescription(mass: 1.0, stiffness: 260.0, damping: 24.0);
  static const pop = SpringDescription(mass: 1.0, stiffness: 520.0, damping: 16.0);
}

/// D3 Motion Pro Live Activity progress button for AI drafting:
/// - Smoothly crossfades (`xswap`) between idle CTA and active progress bar.
/// - Drives fill width via a real damped spring (`settle` 280/22) plus an
///   asymptotic in-flight creep so `0/1` visibly breathes instead of freezing.
/// - Sweeps a 110deg diagonal specular shimmer across the active progress track.
/// - Enforces tabular numerals (`tnum`) to guarantee zero horizontal jitter.
class DxMotionDraftButton extends StatefulWidget {
  const DxMotionDraftButton({
    super.key,
    required this.colors,
    required this.active,
    required this.done,
    required this.total,
    required this.idleLabel,
    required this.activeLabel,
    required this.stopLabel,
    this.cancelling = false,
    this.cancellingLabel,
    this.onStart,
    this.onStop,
    this.height = 50,
    this.radius = 14,
  });

  final DxColors colors;
  final bool active;
  final int done;
  final int total;
  final String idleLabel;
  final String activeLabel;
  final String stopLabel;
  final bool cancelling;
  final String? cancellingLabel;
  final VoidCallback? onStart;
  final VoidCallback? onStop;
  final double height;
  final double radius;

  @override
  State<DxMotionDraftButton> createState() => _DxMotionDraftButtonState();
}

class _DxMotionDraftButtonState extends State<DxMotionDraftButton> with TickerProviderStateMixin {
  late final AnimationController _fillCtrl = AnimationController.unbounded(vsync: this, value: 0.0);
  late final AnimationController _shimmerCtrl = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1650),
  );
  Ticker? _creepTicker;
  DateTime _sliceStartedAt = DateTime.now();
  double _inFlightCreep = 0.0;

  double get _baseProgress => widget.total <= 0 ? 0.0 : (widget.done / widget.total).clamp(0.0, 1.0);

  double get _targetProgress {
    if (!widget.active || widget.total <= 0) return 0.0;
    if (widget.done >= widget.total) return 1.0;
    final slice = 1.0 / widget.total;
    return (_baseProgress + slice * _inFlightCreep).clamp(0.04, 0.985);
  }

  @override
  void initState() {
    super.initState();
    if (widget.active) {
      _startActiveLoops();
    }
  }

  void _startActiveLoops() {
    _sliceStartedAt = DateTime.now();
    _inFlightCreep = 0.06;
    if (!_shimmerCtrl.isAnimating) _shimmerCtrl.repeat();
    _creepTicker ??= createTicker(_onCreepTick);
    if (!_creepTicker!.isActive) _creepTicker!.start();
    _springFillTo(_targetProgress);
  }

  void _stopActiveLoops() {
    _creepTicker?.stop();
    _shimmerCtrl.stop();
    _shimmerCtrl.value = 0.0;
    _inFlightCreep = 0.0;
    _fillCtrl.value = 0.0;
  }

  void _onCreepTick(Duration _) {
    if (!widget.active || widget.done >= widget.total) return;
    final elapsedSec = DateTime.now().difference(_sliceStartedAt).inMilliseconds / 1000.0;
    // Asymptotic curve: glides fast early so 0/1 feels alive, plateaus at ~84% of current slice.
    final nextCreep = 0.06 + 0.78 * (1.0 - math.exp(-elapsedSec / 2.6));
    if ((nextCreep - _inFlightCreep).abs() >= 0.004) {
      _inFlightCreep = nextCreep;
      final target = _targetProgress;
      if (!_fillCtrl.isAnimating && target > _fillCtrl.value) {
        _fillCtrl.value = target;
      } else if (target > _fillCtrl.value + 0.035) {
        _springFillTo(target);
      }
    }
  }

  void _springFillTo(double target) {
    final clamped = target.clamp(0.0, 1.0);
    final sim = SpringSimulation(DxD3Spring.settle, _fillCtrl.value, clamped, _fillCtrl.velocity);
    _fillCtrl.animateWith(sim);
  }

  @override
  void didUpdateWidget(covariant DxMotionDraftButton old) {
    super.didUpdateWidget(old);
    if (widget.active && !old.active) {
      _fillCtrl.value = 0.0;
      _startActiveLoops();
    } else if (!widget.active && old.active) {
      _stopActiveLoops();
    } else if (widget.active && (widget.done != old.done || widget.total != old.total)) {
      _sliceStartedAt = DateTime.now();
      _inFlightCreep = widget.done >= widget.total ? 0.0 : 0.06;
      _springFillTo(_targetProgress);
    }
  }

  @override
  void dispose() {
    _creepTicker?.dispose();
    _fillCtrl.dispose();
    _shimmerCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors;
    final active = widget.active;
    final r = widget.radius;
    final innerR = math.max(4.0, r - 6.0);
    final accent = c.isLight ? const Color(0xFF2563EB) : const Color(0xFF3B82F6);
    final surfaceBg = c.isLight ? const Color(0xFFEEEEEC) : const Color(0xFF141417);
    final borderCol = c.isLight ? const Color(0x16000000) : const Color(0x18FFFFFF);
    final tapCb = active ? (widget.cancelling ? null : widget.onStop) : widget.onStart;

    return DxPress(
      scale: tapCb == null ? 1.0 : 0.975,
      onTap: tapCb,
      child: RepaintBoundary(
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 240),
          curve: DxM.decel,
          height: widget.height,
          decoration: BoxDecoration(
            color: active ? surfaceBg : c.focalBg,
            borderRadius: BorderRadius.circular(r),
            border: Border.all(
              color: active ? borderCol : Colors.transparent,
              width: active ? 1.0 : 0.0,
            ),
          ),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(math.max(0.0, r - 0.5)),
            child: Stack(
              fit: StackFit.expand,
              children: [
                // Active Progress Fill + Specular Shimmer + Bottom Accent Rail
                AnimatedOpacity(
                  duration: const Duration(milliseconds: 220),
                  curve: Curves.easeOut,
                  opacity: active ? 1.0 : 0.0,
                  child: AnimatedBuilder(
                    animation: Listenable.merge([_fillCtrl, _shimmerCtrl]),
                    builder: (context, _) {
                      final p = _fillCtrl.value.clamp(0.0, 1.0);
                      return CustomPaint(
                        painter: _D3ProgressTrackPainter(
                          progress: p,
                          shimmerPhase: _shimmerCtrl.value,
                          accent: accent,
                          isLight: c.isLight,
                        ),
                      );
                    },
                  ),
                ),

                // Idle CTA layer (xswap out when active)
                IgnorePointer(
                  ignoring: active,
                  child: AnimatedOpacity(
                    duration: const Duration(milliseconds: 180),
                    curve: Curves.easeOut,
                    opacity: active ? 0.0 : 1.0,
                    child: Center(
                      child: Text(
                        widget.idleLabel,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DxType.sub(c.focalInk, semi: true),
                      ),
                    ),
                  ),
                ),

                // Active Live Activity layer (xswap in when active)
                IgnorePointer(
                  ignoring: !active,
                  child: AnimatedOpacity(
                    duration: const Duration(milliseconds: 200),
                    curve: Curves.easeOut,
                    opacity: active ? 1.0 : 0.0,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      child: AnimatedBuilder(
                        animation: _fillCtrl,
                        builder: (context, _) {
                          final pct = (_fillCtrl.value.clamp(0.0, 1.0) * 100).round();
                          final countText = '${widget.done}/${widget.total}';
                          return Row(
                            children: [
                              _LivePulseDot(color: accent, active: active && !widget.cancelling),
                              const SizedBox(width: 9),
                              Expanded(
                                child: Text(
                                  widget.cancelling
                                      ? (widget.cancellingLabel ?? widget.stopLabel)
                                      : widget.activeLabel,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: DxType.sub(c.ink, semi: true),
                                ),
                              ),
                              const SizedBox(width: 8),
                              Text(
                                '$countText · $pct%',
                                style: DxType.meta(c.inkSoft, semi: true, mono: true),
                              ),
                              const SizedBox(width: 9),
                              Container(
                                height: 28,
                                padding: const EdgeInsets.symmetric(horizontal: 10),
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                  color: c.isLight
                                      ? const Color(0x12000000)
                                      : const Color(0x18FFFFFF),
                                  borderRadius: BorderRadius.circular(innerR),
                                ),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Icon(Icons.stop_rounded, size: 13, color: c.ink),
                                    const SizedBox(width: 3),
                                    Text(
                                      widget.stopLabel,
                                      style: DxType.meta(c.ink, semi: true).copyWith(fontSize: 11.5),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          );
                        },
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Reusable D3 Motion linear progress bar with spring settle, glowing tip, and 110deg shimmer.
class DxMotionProgressBar extends StatefulWidget {
  const DxMotionProgressBar({
    super.key,
    required this.value,
    required this.color,
    required this.trackColor,
    this.height = 6,
    this.shimmer = true,
  });

  final double value;
  final Color color;
  final Color trackColor;
  final double height;
  final bool shimmer;

  @override
  State<DxMotionProgressBar> createState() => _DxMotionProgressBarState();
}

class _DxMotionProgressBarState extends State<DxMotionProgressBar> with TickerProviderStateMixin {
  late final AnimationController _fillCtrl = AnimationController.unbounded(
    vsync: this,
    value: widget.value.clamp(0.0, 1.0),
  );
  late final AnimationController _shimmerCtrl = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1600),
  );

  @override
  void initState() {
    super.initState();
    if (widget.shimmer) _shimmerCtrl.repeat();
  }

  @override
  void didUpdateWidget(covariant DxMotionProgressBar old) {
    super.didUpdateWidget(old);
    final next = widget.value.clamp(0.0, 1.0);
    if ((next - old.value.clamp(0.0, 1.0)).abs() > 0.001) {
      final sim = SpringSimulation(DxD3Spring.settle, _fillCtrl.value, next, _fillCtrl.velocity);
      _fillCtrl.animateWith(sim);
    }
    if (widget.shimmer && !_shimmerCtrl.isAnimating) {
      _shimmerCtrl.repeat();
    } else if (!widget.shimmer && _shimmerCtrl.isAnimating) {
      _shimmerCtrl.stop();
    }
  }

  @override
  void dispose() {
    _fillCtrl.dispose();
    _shimmerCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return RepaintBoundary(
      child: ClipRRect(
        borderRadius: BorderRadius.circular(widget.height),
        child: SizedBox(
          height: widget.height,
          width: double.infinity,
          child: AnimatedBuilder(
            animation: Listenable.merge([_fillCtrl, _shimmerCtrl]),
            builder: (_, _) {
              final p = _fillCtrl.value.clamp(0.0, 1.0);
              return CustomPaint(
                painter: _D3BarOnlyPainter(
                  progress: p,
                  shimmerPhase: widget.shimmer ? _shimmerCtrl.value : -1.0,
                  color: widget.color,
                  trackColor: widget.trackColor,
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}

/// D3 Motion expanding radar pulse ring (used for incoming / ringing call avatar and live AI dot).
class DxRadarPulse extends StatefulWidget {
  const DxRadarPulse({
    super.key,
    required this.color,
    required this.size,
    required this.child,
    this.active = true,
  });

  final Color color;
  final double size;
  final Widget child;
  final bool active;

  @override
  State<DxRadarPulse> createState() => _DxRadarPulseState();
}

class _DxRadarPulseState extends State<DxRadarPulse> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2200),
  );

  @override
  void initState() {
    super.initState();
    if (widget.active) _ctrl.repeat();
  }

  @override
  void didUpdateWidget(covariant DxRadarPulse old) {
    super.didUpdateWidget(old);
    if (widget.active && !_ctrl.isAnimating) {
      _ctrl.repeat();
    } else if (!widget.active && _ctrl.isAnimating) {
      _ctrl.stop();
      _ctrl.value = 0.0;
    }
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final outer = widget.size * 1.65;
    return SizedBox(
      width: outer,
      height: outer,
      child: Stack(
        alignment: Alignment.center,
        children: [
          if (widget.active)
            RepaintBoundary(
              child: AnimatedBuilder(
                animation: _ctrl,
                builder: (_, _) => CustomPaint(
                  size: Size.square(outer),
                  painter: _RadarPainter(
                    phase: _ctrl.value,
                    color: widget.color,
                    innerRadius: widget.size * 0.48,
                  ),
                ),
              ),
            ),
          widget.child,
        ],
      ),
    );
  }
}

class _LivePulseDot extends StatefulWidget {
  const _LivePulseDot({required this.color, required this.active});
  final Color color;
  final bool active;
  @override
  State<_LivePulseDot> createState() => _LivePulseDotState();
}

class _LivePulseDotState extends State<_LivePulseDot> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1400),
  );

  @override
  void initState() {
    super.initState();
    if (widget.active) _ctrl.repeat();
  }

  @override
  void didUpdateWidget(covariant _LivePulseDot old) {
    super.didUpdateWidget(old);
    if (widget.active && !_ctrl.isAnimating) {
      _ctrl.repeat();
    } else if (!widget.active && _ctrl.isAnimating) {
      _ctrl.stop();
    }
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 14,
      height: 14,
      child: AnimatedBuilder(
        animation: _ctrl,
        builder: (_, _) {
          final p = Curves.easeOut.transform(_ctrl.value);
          return Stack(
            alignment: Alignment.center,
            children: [
              if (widget.active)
                Container(
                  width: 7 + 7 * p,
                  height: 7 + 7 * p,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: widget.color.withValues(alpha: (1.0 - p) * 0.42),
                  ),
                ),
              Container(
                width: 7,
                height: 7,
                decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _D3ProgressTrackPainter extends CustomPainter {
  _D3ProgressTrackPainter({
    required this.progress,
    required this.shimmerPhase,
    required this.accent,
    required this.isLight,
  });

  final double progress;
  final double shimmerPhase;
  final Color accent;
  final bool isLight;

  @override
  void paint(Canvas canvas, Size size) {
    final fillW = (size.width * progress).clamp(0.0, size.width);
    if (fillW <= 0.5) return;

    // 1. Subtle translucent accent fill wash across the pill body
    final fillRect = Rect.fromLTWH(0, 0, fillW, size.height);
    final fillPaint = Paint()
      ..shader = LinearGradient(
        begin: Alignment.centerLeft,
        end: Alignment.centerRight,
        colors: [
          accent.withValues(alpha: isLight ? 0.11 : 0.16),
          accent.withValues(alpha: isLight ? 0.22 : 0.30),
        ],
      ).createShader(fillRect);
    canvas.drawRect(fillRect, fillPaint);

    // 2. Diagonal 110deg specular shimmer sweeping inside the filled area
    final sweepSpan = size.width * 0.42;
    final sweepCenter = -sweepSpan + (size.width + sweepSpan * 2.0) * shimmerPhase;
    canvas.save();
    canvas.clipRect(fillRect);
    final shimmerPaint = Paint()
      ..shader = LinearGradient(
        begin: const Alignment(-1.0, -0.36),
        end: const Alignment(1.0, 0.36),
        colors: [
          Colors.white.withValues(alpha: 0.0),
          Colors.white.withValues(alpha: isLight ? 0.26 : 0.14),
          Colors.white.withValues(alpha: 0.0),
        ],
        stops: const [0.0, 0.5, 1.0],
      ).createShader(Rect.fromLTWH(sweepCenter - sweepSpan / 2, 0, sweepSpan, size.height));
    canvas.drawRect(fillRect, shimmerPaint);
    canvas.restore();

    // 3. Crisp glowing leading vertical hairline at the progress front
    if (progress < 0.995) {
      final edgePaint = Paint()
        ..color = accent.withValues(alpha: isLight ? 0.45 : 0.65)
        ..strokeWidth = 1.5;
      canvas.drawLine(Offset(fillW, 0), Offset(fillW, size.height), edgePaint);
    }

    // 4. Crisp 3px bottom progress rail with bright tip
    const railH = 3.0;
    final railRect = Rect.fromLTWH(0, size.height - railH, fillW, railH);
    final railPaint = Paint()
      ..shader = LinearGradient(
        colors: [accent.withValues(alpha: 0.72), accent],
      ).createShader(railRect);
    canvas.drawRect(railRect, railPaint);
  }

  @override
  bool shouldRepaint(covariant _D3ProgressTrackPainter old) =>
      old.progress != progress || old.shimmerPhase != shimmerPhase || old.accent != accent || old.isLight != isLight;
}

class _D3BarOnlyPainter extends CustomPainter {
  _D3BarOnlyPainter({
    required this.progress,
    required this.shimmerPhase,
    required this.color,
    required this.trackColor,
  });

  final double progress;
  final double shimmerPhase;
  final Color color;
  final Color trackColor;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = trackColor);
    final fillW = (size.width * progress).clamp(0.0, size.width);
    if (fillW <= 0.5) return;
    final fillRect = Rect.fromLTWH(0, 0, fillW, size.height);
    canvas.drawRect(fillRect, Paint()..color = color);

    if (shimmerPhase >= 0) {
      final span = size.width * 0.36;
      final cx = -span + (size.width + span * 2) * shimmerPhase;
      canvas.save();
      canvas.clipRect(fillRect);
      final p = Paint()
        ..shader = LinearGradient(
          colors: [
            Colors.white.withValues(alpha: 0.0),
            Colors.white.withValues(alpha: 0.38),
            Colors.white.withValues(alpha: 0.0),
          ],
        ).createShader(Rect.fromLTWH(cx - span / 2, 0, span, size.height));
      canvas.drawRect(fillRect, p);
      canvas.restore();
    }
  }

  @override
  bool shouldRepaint(covariant _D3BarOnlyPainter old) =>
      old.progress != progress || old.shimmerPhase != shimmerPhase || old.color != color || old.trackColor != trackColor;
}

class _RadarPainter extends CustomPainter {
  _RadarPainter({required this.phase, required this.color, required this.innerRadius});
  final double phase;
  final Color color;
  final double innerRadius;

  @override
  void paint(Canvas canvas, Size size) {
    final center = size.center(Offset.zero);
    final maxR = size.width * 0.5;
    for (int i = 0; i < 2; i++) {
      final p = (phase + i * 0.5) % 1.0;
      final eased = Curves.easeOutCubic.transform(p);
      final r = innerRadius + (maxR - innerRadius) * eased;
      final alpha = (1.0 - eased) * 0.38;
      if (alpha <= 0.01) continue;
      final paint = Paint()
        ..color = color.withValues(alpha: alpha)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.0 * (1.0 - eased * 0.5);
      canvas.drawCircle(center, r, paint);
    }
  }

  @override
  bool shouldRepaint(covariant _RadarPainter old) =>
      old.phase != phase || old.color != color || old.innerRadius != innerRadius;
}
