import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'copilot_ui.dart';
import 'dx_api.dart';
import 'motion.dart';
import 'store.dart';
import 'tokens.dart';

// ============================================================================
// NoonPing Bird AI — Aurora FX, Living Bird Orb, Radial Tone Wheel,
// Swipeable Reply Deck, Voice Orb Bar & Call Cheat-Sheet UI
// ============================================================================

/// Flowing Apple-Intelligence-style aurora sweep border + subtle ambient halo.
/// Zero-cost when [active] is false (stops ticker completely).
class DxAiAuraBorder extends StatefulWidget {
  const DxAiAuraBorder({
    super.key,
    required this.child,
    required this.active,
    required this.colors,
    this.radius = 24,
    this.strokeWidth = 2.0,
    this.danger = false,
    this.showGlow = true,
  });

  final Widget child;
  final bool active;
  final DxColors colors;
  final double radius;
  final double strokeWidth;
  final bool danger;
  final bool showGlow;

  @override
  State<DxAiAuraBorder> createState() => _DxAiAuraBorderState();
}

class _DxAiAuraBorderState extends State<DxAiAuraBorder> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(vsync: this, duration: const Duration(milliseconds: 2400));
    if (widget.active) _ctrl.repeat();
  }

  @override
  void didUpdateWidget(DxAiAuraBorder old) {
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
    if (!widget.active) return widget.child;
    return RepaintBoundary(
      child: AnimatedBuilder(
        animation: _ctrl,
        builder: (_, child) {
          final pulse = 0.55 + 0.45 * math.sin(_ctrl.value * math.pi * 2);
          final baseGlow = widget.danger ? widget.colors.red : widget.colors.accent;
          return Container(
            decoration: widget.showGlow
                ? BoxDecoration(
                    borderRadius: BorderRadius.circular(widget.radius),
                    boxShadow: [
                      BoxShadow(
                        color: baseGlow.withValues(alpha: 0.14 + 0.14 * pulse),
                        blurRadius: 18,
                        spreadRadius: 0.5,
                      ),
                    ],
                  )
                : null,
            child: CustomPaint(
              foregroundPainter: _AuraRingPainter(
                progress: _ctrl.value,
                radius: widget.radius,
                strokeWidth: widget.strokeWidth,
                danger: widget.danger,
                accent: widget.colors.accent,
                red: widget.colors.red,
              ),
              child: child,
            ),
          );
        },
        child: widget.child,
      ),
    );
  }
}

class _AuraRingPainter extends CustomPainter {
  _AuraRingPainter({
    required this.progress,
    required this.radius,
    required this.strokeWidth,
    required this.danger,
    required this.accent,
    required this.red,
  });

  final double progress, radius, strokeWidth;
  final bool danger;
  final Color accent, red;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final rrect = RRect.fromRectAndRadius(rect.deflate(strokeWidth * 0.5), Radius.circular(radius));
    final colors = danger
        ? [red, const Color(0xFFF59E0B), red.withValues(alpha: 0.25), const Color(0xFFFB7185), red]
        : [accent, const Color(0xFF38BDF8), const Color(0xFFA78BFA), const Color(0xFF34D399), accent];
    final shader = SweepGradient(
      colors: colors,
      transform: GradientRotation(progress * math.pi * 2),
    ).createShader(rect);
    final paint = Paint()
      ..shader = shader
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth;
    canvas.drawRRect(rrect, paint);
  }

  @override
  bool shouldRepaint(covariant _AuraRingPainter old) =>
      old.progress != progress || old.danger != danger || old.radius != radius || old.strokeWidth != strokeWidth;
}

/// Smooth pseudo-streaming typewriter reveal with a glowing trailing dot.
class DxTypewriterReveal extends StatefulWidget {
  const DxTypewriterReveal({
    super.key,
    required this.text,
    required this.style,
    required this.accent,
    this.animate = true,
    this.charStepMs = 14,
  });

  final String text;
  final TextStyle style;
  final Color accent;
  final bool animate;
  final int charStepMs;

  @override
  State<DxTypewriterReveal> createState() => _DxTypewriterRevealState();
}

class _DxTypewriterRevealState extends State<DxTypewriterReveal> {
  Timer? _timer;
  int _shown = 0;

  int _totalChars = 0;

  @override
  void initState() {
    super.initState();
    _startReveal();
  }

  @override
  void didUpdateWidget(DxTypewriterReveal old) {
    super.didUpdateWidget(old);
    if (old.text != widget.text) _startReveal();
  }

  void _startReveal() {
    _timer?.cancel();
    final total = widget.text.characters.length;
    _totalChars = total;
    if (!widget.animate || total <= 2) {
      _shown = total;
      return;
    }
    _shown = 0;
    final stride = total > 140 ? 4 : (total > 70 ? 2 : 1);
    _timer = Timer.periodic(Duration(milliseconds: widget.charStepMs), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      setState(() {
        _shown = math.min(total, _shown + stride);
        if (_shown >= total) t.cancel();
      });
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final done = _shown >= _totalChars;
    final visible = done ? widget.text : widget.text.characters.take(_shown).toString();
    return Text.rich(
      TextSpan(
        text: visible,
        style: widget.style,
        children: done
            ? const []
            : [
                WidgetSpan(
                  alignment: PlaceholderAlignment.middle,
                  child: Container(
                    width: 6,
                    height: 6,
                    margin: const EdgeInsets.only(left: 4),
                    decoration: BoxDecoration(
                      color: widget.accent,
                      shape: BoxShape.circle,
                      boxShadow: [BoxShadow(color: widget.accent.withValues(alpha: 0.7), blurRadius: 6)],
                    ),
                  ),
                ),
              ],
      ),
    );
  }
}

/// Living Bird AI Orb button:
/// - Idle: gentle float & subtle ambient ring.
/// - Busy: fast aurora sweep + elastic pulse (no clunky spinner).
/// - Tap: refresh suggestions (empty) or inline polish (has text).
/// - Long-press (empty): triggers voice-to-English-draft dictation.
/// - Long-press + drag (has text): opens floating 4-way radial tone wheel
///   (Up = POLITE, Left = BRIEF, Right = NATURAL, Down = DECLINE).
class DxBirdOrb extends StatefulWidget {
  const DxBirdOrb({
    super.key,
    required this.colors,
    required this.zh,
    required this.hasText,
    required this.busy,
    required this.listeningVoice,
    required this.onTap,
    required this.onLongPressVoice,
    required this.onSelectRadialTone,
    this.size = 38,
  });

  final DxColors colors;
  final bool zh, hasText, busy, listeningVoice;
  final VoidCallback onTap;
  final VoidCallback onLongPressVoice;
  final ValueChanged<String> onSelectRadialTone;
  final double size;

  @override
  State<DxBirdOrb> createState() => _DxBirdOrbState();
}

class _DxBirdOrbState extends State<DxBirdOrb> with SingleTickerProviderStateMixin {
  late final AnimationController _pulseCtrl;
  OverlayEntry? _wheelEntry;
  Offset _wheelOrigin = Offset.zero;
  Offset _touchOrigin = Offset.zero;
  String? _hoveredTone;
  bool _down = false;

  static const _radialItems = [
    ('POLITE', '礼貌', 'Polite', Offset(0, -72), Icons.handshake_outlined),
    ('BRIEF', '极简', 'Brief', Offset(-80, -14), Icons.bolt_rounded),
    ('NATURAL', '地道', 'Natural', Offset(80, -14), Icons.auto_awesome_rounded),
    ('DECLINE', '婉拒', 'Decline', Offset(0, 56), Icons.front_hand_outlined),
  ];

  @override
  void initState() {
    super.initState();
    _pulseCtrl = AnimationController(vsync: this, duration: const Duration(milliseconds: 2200));
    _syncTicker();
  }

  @override
  void didUpdateWidget(DxBirdOrb old) {
    super.didUpdateWidget(old);
    if (widget.busy || !widget.hasText) _removeWheel();
    _syncTicker();
  }

  @override
  void deactivate() {
    _removeWheel();
    super.deactivate();
  }

  void _syncTicker() {
    final active = widget.busy || widget.listeningVoice || widget.hasText;
    if (active && !_pulseCtrl.isAnimating) {
      _pulseCtrl.repeat();
    } else if (!active && _pulseCtrl.isAnimating) {
      _pulseCtrl.stop();
    }
  }

  @override
  void dispose() {
    _removeWheel();
    _pulseCtrl.dispose();
    super.dispose();
  }

  void _removeWheel() {
    _wheelEntry?.remove();
    _wheelEntry = null;
    _hoveredTone = null;
  }

  void _openToneWheel(Offset globalPos) {
    _removeWheel();
    HapticFeedback.mediumImpact();
    final size = MediaQuery.sizeOf(context);
    // Keep visual wheel inside screen bounds (side pills extend ~132px from center),
    // while tracking gesture delta strictly relative to the actual touch press coordinate.
    final cx = globalPos.dx.clamp(136.0, math.max(136.0, size.width - 136.0)).toDouble();
    final cy = globalPos.dy.clamp(136.0, math.max(136.0, size.height - 136.0)).toDouble();
    _touchOrigin = globalPos;
    _wheelOrigin = Offset(cx, cy);
    _hoveredTone = null;
    final entry = OverlayEntry(builder: (_) => _buildWheelOverlay());
    Overlay.of(context, rootOverlay: true).insert(entry);
    _wheelEntry = entry;
  }

  void _updateToneWheel(Offset globalPos) {
    if (_wheelEntry == null) return;
    final delta = globalPos - _touchOrigin;
    String? next;
    if (delta.distance > 26) {
      if (delta.dy.abs() >= delta.dx.abs()) {
        next = delta.dy < 0 ? 'POLITE' : 'DECLINE';
      } else {
        next = delta.dx < 0 ? 'BRIEF' : 'NATURAL';
      }
    }
    if (next != _hoveredTone) {
      if (next != null) HapticFeedback.selectionClick();
      _hoveredTone = next;
      _wheelEntry?.markNeedsBuild();
    }
  }

  void _finishToneWheel() {
    final picked = _hoveredTone;
    _removeWheel();
    if (picked != null && !widget.busy && widget.hasText) {
      HapticFeedback.lightImpact();
      widget.onSelectRadialTone(picked);
    }
  }

  Widget _buildWheelOverlay() {
    final c = widget.colors;
    final zh = widget.zh;
    return IgnorePointer(
      child: Material(
        type: MaterialType.transparency,
        child: Stack(children: [
        Positioned.fill(child: Container(color: c.scrim.withValues(alpha: 0.42))),
        Positioned(
          left: _wheelOrigin.dx - 26,
          top: _wheelOrigin.dy - 26,
          child: Container(
            width: 52,
            height: 52,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: c.glassStrong,
              shape: BoxShape.circle,
              border: Border.all(color: c.accent.withValues(alpha: 0.75), width: 1.5),
              boxShadow: [BoxShadow(color: c.accent.withValues(alpha: 0.35), blurRadius: 20)],
            ),
            child: const DxBirdAvatar(size: 38),
          ),
        ),
        for (final item in _radialItems)
          Builder(builder: (_) {
            final selected = _hoveredTone == item.$1;
            final pos = _wheelOrigin + item.$4;
            return Positioned(
              left: pos.dx - 44,
              top: pos.dy - 20,
              child: AnimatedScale(
                scale: selected ? 1.16 : 0.96,
                duration: const Duration(milliseconds: 120),
                curve: DxM.spring,
                child: Container(
                  width: 88,
                  height: 40,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: selected ? c.accent : c.glassStrong,
                    borderRadius: BorderRadius.circular(DxRadius.pill),
                    border: Border.all(
                      color: selected ? Colors.white.withValues(alpha: 0.85) : c.rimStrong,
                      width: selected ? 1.4 : 1.0,
                    ),
                    boxShadow: [
                      BoxShadow(
                        color: (selected ? c.accent : Colors.black).withValues(alpha: selected ? 0.45 : 0.25),
                        blurRadius: selected ? 18 : 10,
                      ),
                    ],
                  ),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(item.$5, size: 14, color: selected ? Colors.white : c.ink),
                    const SizedBox(width: 5),
                    Text(
                      zh ? item.$2 : item.$3,
                      style: DxType.meta(selected ? Colors.white : c.ink, semi: true),
                    ),
                  ]),
                ),
              ),
            );
          }),
        Positioned(
          left: 24,
          right: 24,
          top: _wheelOrigin.dy - 122,
          child: Center(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
              decoration: BoxDecoration(
                color: c.glassStrong,
                borderRadius: BorderRadius.circular(DxRadius.pill),
                border: Border.all(color: c.rimStrong),
              ),
              child: Text(
                _hoveredTone == null
                    ? (zh ? '滑动选择语气 · 松手立即重写' : 'Slide to choose tone · release to rewrite')
                    : (zh ? '松手按所选语气重写英文' : 'Release to rewrite in selected tone'),
                style: DxType.meta(c.ink, semi: true),
              ),
            ),
          ),
        ),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTapDown: (_) => setState(() => _down = true),
      onTapCancel: () => setState(() => _down = false),
      onTapUp: (_) => setState(() => _down = false),
      onTap: widget.busy ? null : widget.onTap,
      onLongPressStart: widget.busy
          ? null
          : (d) {
              setState(() => _down = false);
              if (widget.hasText) {
                _openToneWheel(d.globalPosition);
              } else {
                HapticFeedback.mediumImpact();
                widget.onLongPressVoice();
              }
            },
      onLongPressMoveUpdate: (d) {
        if (_wheelEntry != null) _updateToneWheel(d.globalPosition);
      },
      onLongPressEnd: (_) {
        if (_wheelEntry != null) _finishToneWheel();
      },
      onLongPressCancel: _removeWheel,
      child: AnimatedScale(
        scale: _down ? 0.90 : 1.0,
        duration: const Duration(milliseconds: 110),
        curve: DxM.spring,
        child: RepaintBoundary(
          child: AnimatedBuilder(
            animation: _pulseCtrl,
            builder: (_, child) {
              final wave = math.sin(_pulseCtrl.value * math.pi * 2);
              final isGlow = widget.busy || widget.listeningVoice || widget.hasText;
              final haloColor = widget.listeningVoice ? c.red : c.accent;
              final scale = widget.busy ? (1.0 + 0.045 * wave) : 1.0;
              return Transform.scale(
                scale: scale,
                child: Container(
                  width: widget.size,
                  height: widget.size,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: widget.listeningVoice
                        ? c.red
                        : (widget.hasText ? c.accent.withValues(alpha: 0.22) : c.glassLight),
                    boxShadow: isGlow
                        ? [
                            BoxShadow(
                              color: haloColor.withValues(alpha: widget.busy || widget.listeningVoice ? (0.36 + 0.18 * wave) : 0.22),
                              blurRadius: widget.busy || widget.listeningVoice ? 14 : 8,
                            ),
                          ]
                        : null,
                  ),
                  child: CustomPaint(
                    foregroundPainter: (widget.busy || widget.listeningVoice)
                        ? _AuraRingPainter(
                            progress: _pulseCtrl.value,
                            radius: widget.size / 2,
                            strokeWidth: 2.2,
                            danger: widget.listeningVoice,
                            accent: c.accent,
                            red: c.red,
                          )
                        : null,
                    child: Center(child: child),
                  ),
                ),
              );
            },
            child: widget.listeningVoice
                ? const Icon(Icons.graphic_eq_rounded, size: 19, color: Colors.white)
                : DxBirdAvatar(
                    size: widget.size - 6,
                    borderColor: widget.hasText ? c.accent.withValues(alpha: 0.75) : c.rimStrong,
                    borderWidth: 1.0,
                  ),
          ),
        ),
      ),
    );
  }
}

/// Liquid audio waveform bar shown while Bird AI listens to spoken Chinese for EN drafting.
class DxVoiceDraftOrbBar extends StatefulWidget {
  const DxVoiceDraftOrbBar({
    super.key,
    required this.colors,
    required this.zh,
    required this.polishing,
    this.spokenPreview = '',
  });

  final DxColors colors;
  final bool zh, polishing;
  final String spokenPreview;

  @override
  State<DxVoiceDraftOrbBar> createState() => _DxVoiceDraftOrbBarState();
}

class _DxVoiceDraftOrbBarState extends State<DxVoiceDraftOrbBar> with SingleTickerProviderStateMixin {
  late final AnimationController _wave;

  @override
  void initState() {
    super.initState();
    _wave = AnimationController(vsync: this, duration: const Duration(milliseconds: 1100))..repeat();
  }

  @override
  void dispose() {
    _wave.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: DxAiAuraBorder(
        active: true,
        colors: c,
        radius: 18,
        strokeWidth: 1.8,
        danger: !widget.polishing,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
          decoration: BoxDecoration(color: c.glassStrong, borderRadius: BorderRadius.circular(18)),
          child: Row(children: [
            DxBirdAvatar(size: 24, borderColor: (widget.polishing ? c.accent : c.red).withValues(alpha: 0.6), borderWidth: 1),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text(
                  widget.polishing
                      ? (widget.zh ? '正在将口述转为地道美式英文…' : 'Turning your voice into US English…')
                      : (widget.zh ? '小鸟正在听你说中文… 说完自动出英文草稿' : 'Listening… speak naturally to draft English'),
                  style: DxType.meta(c.ink, semi: true),
                ),
                if (widget.spokenPreview.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    widget.spokenPreview,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: DxType.meta(c.inkMuted),
                  ),
                ],
              ]),
            ),
            const SizedBox(width: 10),
            RepaintBoundary(
              child: AnimatedBuilder(
                animation: _wave,
                builder: (_, _) => Row(
                  mainAxisSize: MainAxisSize.min,
                  children: List.generate(5, (i) {
                    final phase = (_wave.value * math.pi * 2) + i * 0.9;
                    final h = 6.0 + 11.0 * (0.5 + 0.5 * math.sin(phase));
                    return Container(
                      width: 3,
                      height: h,
                      margin: const EdgeInsets.symmetric(horizontal: 1.5),
                      decoration: BoxDecoration(
                        color: widget.polishing ? c.accent : c.red,
                        borderRadius: BorderRadius.circular(3),
                      ),
                    );
                  }),
                ),
              ),
            ),
          ]),
        ),
      ),
    );
  }
}

/// Physical swipeable semi-auto reply deck anchored above the chat composer:
/// - Swipe left/right to flip between suggested replies (with back-card peek & haptic click).
/// - Swipe up to launch & send immediately.
/// - Tap body to insert into composer for editing.
class DxSwipeReplyDeck extends StatefulWidget {
  const DxSwipeReplyDeck({
    super.key,
    required this.colors,
    required this.zh,
    required this.loading,
    required this.replies,
    required this.selectedIdx,
    required this.onCycle,
    required this.onFillToEdit,
    required this.onSendNow,
    required this.onDismiss,
  });

  final DxColors colors;
  final bool zh, loading;
  final List<DxCopilotSuggestedReplyDto> replies;
  final int selectedIdx;
  final ValueChanged<int> onCycle;
  final VoidCallback onFillToEdit, onSendNow, onDismiss;

  @override
  State<DxSwipeReplyDeck> createState() => _DxSwipeReplyDeckState();
}

class _DxSwipeReplyDeckState extends State<DxSwipeReplyDeck> {
  Offset _drag = Offset.zero;
  bool _dragging = false;

  void _onPanUpdate(DragUpdateDetails d) {
    setState(() {
      _dragging = true;
      _drag += d.delta;
    });
  }

  void _onPanEnd(DragEndDetails d) {
    final dx = _drag.dx;
    final dy = _drag.dy;
    setState(() {
      _dragging = false;
      _drag = Offset.zero;
    });

    if (dy < -52 && dy.abs() > dx.abs()) {
      HapticFeedback.mediumImpact();
      widget.onSendNow();
      return;
    }
    if (widget.replies.length > 1 && dx.abs() > 48) {
      HapticFeedback.selectionClick();
      widget.onCycle(dx < 0 ? 1 : -1);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors;
    if (widget.loading && widget.replies.isEmpty) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: DxAiAuraBorder(
          active: true,
          colors: c,
          radius: 18,
          strokeWidth: 1.6,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
            decoration: BoxDecoration(color: c.glassStrong, borderRadius: BorderRadius.circular(18)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              DxBirdAvatar(size: 20, borderColor: c.accent.withValues(alpha: 0.6), borderWidth: 0.9),
              const SizedBox(width: 9),
              Text(
                widget.zh ? '小鸟正在读消息并准备回复…' : 'Bird AI is crafting replies…',
                style: DxType.meta(c.ink, semi: true),
              ),
            ]),
          ),
        ),
      );
    }
    if (widget.replies.isEmpty) return const SizedBox.shrink();

    final count = widget.replies.length;
    final idx = ((widget.selectedIdx % count) + count) % count;
    final reply = widget.replies[idx];
    final nextReply = count > 1 ? widget.replies[(idx + 1) % count] : null;
    final upRatio = (-_drag.dy / 64).clamp(0.0, 1.0);
    final angle = (_drag.dx / 420).clamp(-0.08, 0.08);

    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          if (nextReply != null)
            Positioned(
              left: 10,
              right: 10,
              top: -5,
              bottom: 5,
              child: Opacity(
                opacity: 0.48 + (_drag.dx.abs() / 160).clamp(0.0, 0.35),
                child: Container(
                  decoration: BoxDecoration(
                    color: c.glassStrong,
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(color: c.rim),
                  ),
                ),
              ),
            ),
          GestureDetector(
            onPanUpdate: _onPanUpdate,
            onPanEnd: _onPanEnd,
            onPanCancel: () => setState(() {
              _dragging = false;
              _drag = Offset.zero;
            }),
            child: AnimatedContainer(
              duration: _dragging ? Duration.zero : const Duration(milliseconds: 240),
              curve: DxM.spring,
              transform: Matrix4.identity()
                ..translateByDouble(_drag.dx * 0.55, _drag.dy * 0.45, 0, 1)
                ..rotateZ(angle),
              transformAlignment: Alignment.center,
              child: DxAiAuraBorder(
                active: upRatio > 0.35,
                colors: c,
                radius: 18,
                strokeWidth: 1.8,
                child: Container(
                  padding: const EdgeInsets.fromLTRB(13, 10, 11, 10),
                  decoration: BoxDecoration(
                    color: c.glassStrong,
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(color: upRatio > 0.35 ? c.accent : c.rimStrong),
                  ),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                    Row(children: [
                      DxBirdAvatar(size: 20, borderColor: c.accent.withValues(alpha: 0.6), borderWidth: 0.9),
                      const SizedBox(width: 7),
                      Text(
                        upRatio > 0.45
                            ? (widget.zh ? '松手立即发送 ↑' : 'Release to send ↑')
                            : (widget.zh ? '小鸟建议' : 'Bird Reply'),
                        style: DxType.meta(upRatio > 0.45 ? c.accent : c.ink, semi: true),
                      ),
                      if (reply.labelZh.isNotEmpty) ...[
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1.5),
                          decoration: BoxDecoration(
                            color: c.accent.withValues(alpha: 0.16),
                            borderRadius: BorderRadius.circular(DxRadius.pill),
                          ),
                          child: Text(reply.labelZh, style: DxType.meta(c.accent, semi: true).copyWith(fontSize: 11)),
                        ),
                      ],
                      const Spacer(),
                      if (count > 1)
                        DxPress(
                          scale: 0.94,
                          onTap: () {
                            HapticFeedback.selectionClick();
                            widget.onCycle(1);
                          },
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                            child: Row(mainAxisSize: MainAxisSize.min, children: [
                              for (int i = 0; i < count; i++)
                                Container(
                                  width: i == idx ? 12 : 5,
                                  height: 5,
                                  margin: const EdgeInsets.symmetric(horizontal: 1.5),
                                  decoration: BoxDecoration(
                                    color: i == idx ? c.accent : c.inkFaint,
                                    borderRadius: BorderRadius.circular(4),
                                  ),
                                ),
                            ]),
                          ),
                        ),
                      DxPress(
                        onTap: () {
                          HapticFeedback.selectionClick();
                          widget.onDismiss();
                        },
                        child: Padding(
                          padding: const EdgeInsets.all(3),
                          child: Icon(Icons.close_rounded, size: 15, color: c.inkMuted),
                        ),
                      ),
                    ]),
                    const SizedBox(height: 7),
                    GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () {
                        HapticFeedback.selectionClick();
                        widget.onFillToEdit();
                      },
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        DxTypewriterReveal(
                          key: ValueKey('deck_${idx}_${reply.draftEn}'),
                          text: reply.draftEn,
                          style: DxType.body(c.ink),
                          accent: c.accent,
                        ),
                        if (reply.backTranslationZh.isNotEmpty) ...[
                          const SizedBox(height: 3),
                          Text(reply.backTranslationZh, style: DxType.meta(c.inkMuted)),
                        ],
                      ]),
                    ),
                    const SizedBox(height: 9),
                    Row(children: [
                      DxPress(
                        scale: 0.96,
                        onTap: () {
                          HapticFeedback.selectionClick();
                          widget.onFillToEdit();
                        },
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
                          decoration: BoxDecoration(
                            color: c.glassLight,
                            borderRadius: BorderRadius.circular(DxRadius.pill),
                            border: Border.all(color: c.rim),
                          ),
                          child: Text(widget.zh ? '填入修改' : 'Edit', style: DxType.meta(c.inkSoft, semi: true)),
                        ),
                      ),
                      const SizedBox(width: 8),
                      if (count > 1)
                        Expanded(
                          child: Text(
                            widget.zh ? '左右滑换句 · 上滑直发' : 'Swipe L/R · Up to send',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DxType.meta(c.inkFaint).copyWith(fontSize: 11),
                          ),
                        )
                      else
                        const Spacer(),
                      DxPress(
                        scale: 0.96,
                        onTap: () {
                          HapticFeedback.mediumImpact();
                          widget.onSendNow();
                        },
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6.5),
                          decoration: BoxDecoration(
                            color: c.focalBg,
                            borderRadius: BorderRadius.circular(DxRadius.pill),
                          ),
                          child: Row(mainAxisSize: MainAxisSize.min, children: [
                            Icon(Icons.send_rounded, size: 12.5, color: c.focalInk),
                            const SizedBox(width: 5),
                            Text(widget.zh ? '一键发送' : 'Send', style: DxType.meta(c.focalInk, semi: true)),
                          ]),
                        ),
                      ),
                    ]),
                  ]),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Post-call floating prompt card inviting a 1-tap follow-up confirmation SMS.
class DxPostCallFollowUpCard extends StatelessWidget {
  const DxPostCallFollowUpCard({
    super.key,
    required this.brief,
    required this.colors,
    required this.zh,
    required this.onFill,
    required this.onSendNow,
    required this.onDismiss,
  });

  final DxCopilotCallBriefDto brief;
  final DxColors colors;
  final bool zh;
  final VoidCallback onFill, onSendNow, onDismiss;

  @override
  Widget build(BuildContext context) {
    final c = colors;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: DxAiAuraBorder(
        active: true,
        colors: c,
        radius: 18,
        strokeWidth: 1.5,
        showGlow: false,
        child: Container(
          padding: const EdgeInsets.fromLTRB(13, 10, 11, 10),
          decoration: BoxDecoration(color: c.glassStrong, borderRadius: BorderRadius.circular(18)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Row(children: [
              Icon(Icons.phone_callback_rounded, size: 15, color: c.green),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  zh ? '刚通完电话 · 发条跟进确认短信？' : 'Just hung up · Send a follow-up SMS?',
                  style: DxType.meta(c.ink, semi: true),
                ),
              ),
              DxPress(
                onTap: onDismiss,
                child: Padding(padding: const EdgeInsets.all(3), child: Icon(Icons.close_rounded, size: 15, color: c.inkMuted)),
              ),
            ]),
            const SizedBox(height: 6),
            Text(brief.followUpDraftEn, style: DxType.body(c.ink)),
            const SizedBox(height: 3),
            Text(brief.followUpBackZh, style: DxType.meta(c.inkMuted)),
            const SizedBox(height: 9),
            Row(children: [
              DxPress(
                scale: 0.96,
                onTap: onFill,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
                  decoration: BoxDecoration(
                    color: c.glassLight,
                    borderRadius: BorderRadius.circular(DxRadius.pill),
                    border: Border.all(color: c.rim),
                  ),
                  child: Text(zh ? '填入编辑' : 'Edit', style: DxType.meta(c.inkSoft, semi: true)),
                ),
              ),
              const Spacer(),
              DxPress(
                scale: 0.96,
                onTap: onSendNow,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6.5),
                  decoration: BoxDecoration(color: c.focalBg, borderRadius: BorderRadius.circular(DxRadius.pill)),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.send_rounded, size: 12.5, color: c.focalInk),
                    const SizedBox(width: 5),
                    Text(zh ? '一键发送' : 'Send Now', style: DxType.meta(c.focalInk, semi: true)),
                  ]),
                ),
              ),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// Pre-call English Cheat-Sheet sheet: shows spoken opening + key lines before dialing.
Future<void> showDxCallBriefSheet({
  required BuildContext context,
  required DxStore store,
  required DxThread thread,
  required DxColors colors,
  required Future<void> Function(DxCopilotCallBriefDto? brief) onDialNow,
}) {
  return showDxFastSheet<void>(
    context: context,
    barrierColor: colors.scrim,
    builder: (ctx) => _DxCallBriefSheet(
      store: store,
      thread: thread,
      colors: colors,
      onDialNow: (brief) async {
        Navigator.pop(ctx);
        await onDialNow(brief);
      },
    ),
  );
}

class _DxCallBriefSheet extends StatefulWidget {
  const _DxCallBriefSheet({
    required this.store,
    required this.thread,
    required this.colors,
    required this.onDialNow,
  });

  final DxStore store;
  final DxThread thread;
  final DxColors colors;
  final Future<void> Function(DxCopilotCallBriefDto? brief) onDialNow;

  @override
  State<_DxCallBriefSheet> createState() => _DxCallBriefSheetState();
}

class _DxCallBriefSheetState extends State<_DxCallBriefSheet> {
  DxCopilotCallBriefDto? _brief;
  bool _loading = false;
  bool _dialed = false;
  int _reqSeq = 0;
  String? _error;
  final _checked = <int>{};

  @override
  void initState() {
    super.initState();
    _brief = widget.store.cachedCallBrief(widget.thread);
    // Respect REVIEW.md privacy opt-in: auto-load only when user explicitly opted into aiSemiAuto.
    if (_brief == null && widget.store.aiSemiAuto) {
      unawaited(_load());
    }
  }

  Future<void> _load({bool force = false}) async {
    if (_loading) return;
    final seq = ++_reqSeq;
    setState(() {
      _loading = true;
      _error = null;
      _checked.clear();
    });
    try {
      final res = await widget.store.fetchCallBrief(widget.thread, force: force);
      if (!mounted || seq != _reqSeq) return;
      setState(() {
        _brief = res;
        _loading = false;
      });
    } catch (e) {
      if (!mounted || seq != _reqSeq) return;
      setState(() {
        _loading = false;
        _error = dxErrorText(e, zh: widget.store.zh);
      });
    }
  }

  Future<void> _handleDial(DxCopilotCallBriefDto? brief) async {
    if (_dialed) return;
    _dialed = true;
    await widget.onDialNow(brief);
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors;
    final zh = widget.store.zh;
    final bot = MediaQuery.viewPaddingOf(context).bottom;
    final b = _brief;

    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.84),
      child: Container(
        padding: EdgeInsets.fromLTRB(20, 10, 20, bot + 18),
        decoration: BoxDecoration(color: c.sheet, borderRadius: const BorderRadius.vertical(top: Radius.circular(24))),
        child: SingleChildScrollView(
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
            Center(
              child: Container(
                width: 36,
                height: 4,
                margin: const EdgeInsets.only(bottom: 14),
                decoration: BoxDecoration(color: c.rimStrong, borderRadius: BorderRadius.circular(DxRadius.pill)),
              ),
            ),
            Row(children: [
              DxBirdAvatar(size: 28, borderColor: c.accent.withValues(alpha: 0.65), borderWidth: 1),
              const SizedBox(width: 9),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(zh ? '通话英文小抄' : 'Call Cheat-Sheet', style: DxType.title(c.ink)),
                  Text(
                    widget.thread.name(zh) == widget.thread.displayPeer
                        ? widget.thread.displayPeer
                        : '${widget.thread.name(zh)} · ${widget.thread.displayPeer}',
                    style: DxType.meta(c.inkMuted, mono: true),
                  ),
                ]),
              ),
              if (b != null)
                DxPress(
                  onTap: _loading ? null : () => _load(force: true),
                  child: Padding(padding: const EdgeInsets.all(6), child: Icon(Icons.refresh_rounded, size: 18, color: c.inkMuted)),
                ),
              DxPress(
                onTap: () { if (!_dialed) Navigator.pop(context); },
                child: Padding(padding: const EdgeInsets.all(6), child: Icon(Icons.close_rounded, size: 20, color: c.inkMuted)),
              ),
            ]),
            const SizedBox(height: 14),
            if (_loading)
              DxAiAuraBorder(
                active: true,
                colors: c,
                radius: 16,
                child: Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(color: c.field, borderRadius: BorderRadius.circular(16)),
                  child: Row(children: [
                    Icon(Icons.auto_awesome_rounded, size: 18, color: c.accent),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        zh ? '小鸟正在根据聊天记录生成开场白和口语提词…' : 'Preparing spoken English lines from this thread…',
                        style: DxType.meta(c.inkSoft),
                      ),
                    ),
                  ]),
                ),
              )
            else if (_error != null)
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: c.redBg, borderRadius: BorderRadius.circular(14)),
                child: Text(_error!, style: DxType.meta(c.red, semi: true)),
              )
            else if (b == null)
              Container(
                padding: const EdgeInsets.all(15),
                decoration: BoxDecoration(
                  color: c.field,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: c.rimStrong),
                ),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(
                    zh ? '按需生成本次通话的英文开场白和核心口语提词' : 'Generate spoken English opening & key lines on demand',
                    style: DxType.sub(c.ink, semi: true),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    zh ? '点击下方按钮后才会读取近期非验证码短信提交 AI 生成，绝不自动发送。' : 'Only analyzes recent non-OTP messages when you tap below.',
                    style: DxType.meta(c.inkMuted),
                  ),
                  const SizedBox(height: 12),
                  DxPress(
                    scale: 0.97,
                    onTap: () => _load(force: true),
                    child: Container(
                      height: 42,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(color: c.accent, borderRadius: BorderRadius.circular(DxRadius.pill)),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        const Icon(Icons.auto_awesome_rounded, size: 16, color: Colors.white),
                        const SizedBox(width: 6),
                        Text(zh ? '生成通话英文小抄' : 'Generate Call Cheat-Sheet', style: DxType.meta(Colors.white, semi: true)),
                      ]),
                    ),
                  ),
                ]),
              )
            else ...[
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: (b.riskFlagged ? c.red : c.accent).withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: (b.riskFlagged ? c.red : c.accent).withValues(alpha: 0.35)),
                ),
                child: Text(b.scenarioZh, style: DxType.meta(b.riskFlagged ? c.red : c.accent, semi: true)),
              ),
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: c.field,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: c.rimStrong),
                ),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(zh ? '开场白（照着念）' : 'Opening Line', style: DxType.meta(c.accent, semi: true)),
                  const SizedBox(height: 5),
                  Text(b.openingEn, style: DxType.body(c.ink, semi: true)),
                  const SizedBox(height: 4),
                  Text(b.openingZh, style: DxType.meta(c.inkMuted)),
                ]),
              ),
              const SizedBox(height: 10),
              Text(zh ? '核心口语提词（轻点标记已说）' : 'Key Lines (tap to check off)', style: DxType.meta(c.inkMuted, semi: true)),
              const SizedBox(height: 6),
              for (int i = 0; i < b.keyLines.length; i++)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: DxPress(
                    scale: 0.985,
                    onTap: () {
                      HapticFeedback.selectionClick();
                      setState(() {
                        if (!_checked.remove(i)) _checked.add(i);
                      });
                    },
                    child: AnimatedOpacity(
                      opacity: _checked.contains(i) ? 0.55 : 1.0,
                      duration: const Duration(milliseconds: 160),
                      child: Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: c.field,
                          borderRadius: BorderRadius.circular(14),
                          border: Border.all(color: _checked.contains(i) ? c.green.withValues(alpha: 0.5) : c.rim),
                        ),
                        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Padding(
                            padding: const EdgeInsets.only(top: 2),
                            child: Icon(
                              _checked.contains(i) ? Icons.check_circle_rounded : Icons.record_voice_over_outlined,
                              size: 16,
                              color: _checked.contains(i) ? c.green : c.accent,
                            ),
                          ),
                          const SizedBox(width: 9),
                          Expanded(
                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Text(b.keyLines[i].labelZh, style: DxType.meta(c.accent, semi: true).copyWith(fontSize: 11)),
                              const SizedBox(height: 2),
                              Text(b.keyLines[i].sayEn, style: DxType.body(c.ink)),
                              const SizedBox(height: 2),
                              Text(b.keyLines[i].meaningZh, style: DxType.meta(c.inkMuted)),
                            ]),
                          ),
                        ]),
                      ),
                    ),
                  ),
                ),
            ],
            const SizedBox(height: 14),
            Row(children: [
              Expanded(
                child: DxPress(
                  scale: 0.97,
                  onTap: _dialed ? null : () => _handleDial(null),
                  child: Container(
                    height: 46,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: c.field,
                      borderRadius: BorderRadius.circular(DxRadius.pill),
                      border: Border.all(color: c.rimStrong),
                    ),
                    child: Text(zh ? '直接拨打' : 'Dial Direct', style: DxType.sub(c.inkSoft, semi: true)),
                  ),
                ),
              ),
              if (b != null && !_loading) ...[
                const SizedBox(width: 10),
                Expanded(
                  flex: 2,
                  child: DxPress(
                    scale: 0.97,
                    onTap: _dialed ? null : () => _handleDial(b),
                    child: Container(
                      height: 46,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(color: c.green, borderRadius: BorderRadius.circular(DxRadius.pill)),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        const Icon(Icons.call_rounded, size: 17, color: Colors.white),
                        const SizedBox(width: 7),
                        Text(zh ? '带着小抄拨打' : 'Dial with Cheat-Sheet', style: DxType.sub(Colors.white, semi: true)),
                      ]),
                    ),
                  ),
                ),
              ],
            ]),
          ]),
        ),
      ),
    );
  }
}
