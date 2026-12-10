import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import 'motion.dart';
import 'tokens.dart';

// ============================================================================
// WeChat-Style Hold-to-Talk Voice Button & Live Amplitude Overlay
// ============================================================================

/// Finger drag target while holding down the WeChat-style voice button.
enum DxVoiceHoldZone {
  /// Default zone (bottom): release to send immediately.
  send,

  /// Upper-left zone: release to cancel & discard recording.
  cancel,

  /// Upper-right zone: release to keep in composer staging card for preview/caption.
  preview,
}

/// Wide "Hold to Talk" pill that sits in place of the chat TextField when voice mode is active.
/// Handles press-down, slide-to-cancel, slide-to-preview, and release-to-send seamlessly.
class DxHoldToTalkButton extends StatefulWidget {
  const DxHoldToTalkButton({
    super.key,
    required this.colors,
    required this.zh,
    required this.recording,
    required this.zone,
    required this.onHoldStart,
    required this.onHoldMove,
    required this.onHoldEnd,
    required this.onHoldCancel,
  });

  final DxColors colors;
  final bool zh, recording;
  final DxVoiceHoldZone zone;
  final ValueChanged<Offset> onHoldStart;
  final ValueChanged<Offset> onHoldMove;
  final VoidCallback onHoldEnd;
  final VoidCallback onHoldCancel;

  @override
  State<DxHoldToTalkButton> createState() => _DxHoldToTalkButtonState();
}

class _DxHoldToTalkButtonState extends State<DxHoldToTalkButton> {
  int? _activePointer;

  @override
  Widget build(BuildContext context) {
    final c = widget.colors;
    final recording = widget.recording;
    final zone = widget.zone;
    final zh = widget.zh;
    final label = !recording
        ? (zh ? '按住 说话' : 'Hold to Talk')
        : switch (zone) {
            DxVoiceHoldZone.cancel => zh ? '松开 取消' : 'Release to Cancel',
            DxVoiceHoldZone.preview => zh ? '松开 试听' : 'Release to Preview',
            DxVoiceHoldZone.send => zh ? '松开 发送' : 'Release to Send',
          };
    final bg = !recording
        ? c.glassLight
        : switch (zone) {
            DxVoiceHoldZone.cancel => c.red.withValues(alpha: 0.24),
            DxVoiceHoldZone.preview => c.amber.withValues(alpha: 0.24),
            DxVoiceHoldZone.send => c.accent.withValues(alpha: 0.24),
          };
    final fg = !recording
        ? c.ink
        : switch (zone) {
            DxVoiceHoldZone.cancel => c.red,
            DxVoiceHoldZone.preview => c.amber,
            DxVoiceHoldZone.send => c.accent,
          };

    return Listener(
      behavior: HitTestBehavior.opaque,
      onPointerDown: (e) {
        if (_activePointer != null) return;
        _activePointer = e.pointer;
        widget.onHoldStart(e.position);
      },
      onPointerMove: (e) {
        if (e.pointer != _activePointer) return;
        widget.onHoldMove(e.position);
      },
      onPointerUp: (e) {
        if (e.pointer != _activePointer) return;
        _activePointer = null;
        widget.onHoldEnd();
      },
      onPointerCancel: (e) {
        if (e.pointer != _activePointer) return;
        _activePointer = null;
        widget.onHoldCancel();
      },
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 130),
        curve: DxM.smooth,
        height: 40,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(
            color: recording ? fg.withValues(alpha: 0.65) : c.rim,
            width: recording ? 1.2 : 1.0,
          ),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(
            recording ? Icons.graphic_eq_rounded : Icons.mic_none_rounded,
            size: 16,
            color: fg,
          ),
          const SizedBox(width: 6),
          Text(label, style: DxType.sub(fg, semi: true)),
        ]),
      ),
    );
  }
}

/// Full-screen WeChat-style translucent recording HUD with live microphone waveform,
/// 60s countdown warning, and tactile Cancel / Preview / Send zones.
class DxWeChatVoiceOverlay extends StatelessWidget {
  const DxWeChatVoiceOverlay({
    super.key,
    required this.colors,
    required this.zh,
    required this.seconds,
    required this.amplitudes,
    required this.zone,
  });

  final DxColors colors;
  final bool zh;
  final int seconds;
  final List<double> amplitudes;
  final DxVoiceHoldZone zone;

  String _fmt(int s) => '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) {
    final c = colors;
    final bot = MediaQuery.viewPaddingOf(context).bottom;
    final rem = (60 - seconds).clamp(0, 60);
    final nearLimit = rem <= 10;

    final bubbleColor = switch (zone) {
      DxVoiceHoldZone.cancel => const Color(0xFFEF4444),
      DxVoiceHoldZone.preview => const Color(0xFFF59E0B),
      DxVoiceHoldZone.send => const Color(0xFF22C55E),
    };
    final statusText = switch (zone) {
      DxVoiceHoldZone.cancel => zh ? '松开手指，取消发送' : 'Release to cancel',
      DxVoiceHoldZone.preview => zh ? '松开手指，先试听或配文字' : 'Release to preview or add caption',
      DxVoiceHoldZone.send => nearLimit
          ? (zh ? '还可以说 $rem 秒 · 松开发送' : '$rem s left · Release to send')
          : (zh ? '松开发送 · 上滑取消或试听' : 'Release to send · Slide up to cancel/preview'),
    };

    return AbsorbPointer(
      absorbing: true,
      child: Container(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              Colors.black.withValues(alpha: 0.42),
              Colors.black.withValues(alpha: 0.68),
              Colors.black.withValues(alpha: 0.88),
            ],
          ),
        ),
        child: SafeArea(
          bottom: false,
          child: Column(children: [
              const Spacer(flex: 3),
              // Central animated speech bubble
              AnimatedContainer(
                duration: const Duration(milliseconds: 160),
                curve: DxM.smooth,
                width: zone == DxVoiceHoldZone.send ? 236 : 210,
                padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 18),
                decoration: BoxDecoration(
                  color: bubbleColor,
                  borderRadius: BorderRadius.circular(26),
                  boxShadow: [
                    BoxShadow(
                      color: bubbleColor.withValues(alpha: 0.45),
                      blurRadius: 28,
                      spreadRadius: 2,
                    ),
                  ],
                ),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Text(
                    _fmt(seconds),
                    style: DxType.title(Colors.white, mono: true).copyWith(fontSize: 18),
                  ),
                  const SizedBox(height: 12),
                  SizedBox(
                    height: 36,
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        for (int i = 0; i < amplitudes.length; i++)
                          _WaveBar(
                            level: amplitudes[i],
                            centerWeight: 1.0 - ((i - (amplitudes.length - 1) / 2).abs() / (amplitudes.length / 2)) * 0.42,
                          ),
                      ],
                    ),
                  ),
                ]),
              ),
              // Speech bubble pointer triangle
              CustomPaint(
                size: const Size(18, 9),
                painter: _TrianglePainter(bubbleColor),
              ),
              const SizedBox(height: 16),
              Text(
                statusText,
                style: DxType.sub(Colors.white.withValues(alpha: 0.92), semi: true),
              ),
              const Spacer(flex: 2),
              // Dual tactile action orbs: Cancel (left) and Preview/Edit (right)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 38),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    _ActionZoneOrb(
                      active: zone == DxVoiceHoldZone.cancel,
                      activeBg: const Color(0xFFEF4444),
                      icon: Icons.close_rounded,
                      label: zh ? '取消' : 'Cancel',
                    ),
                    _ActionZoneOrb(
                      active: zone == DxVoiceHoldZone.preview,
                      activeBg: const Color(0xFFF59E0B),
                      icon: Icons.play_arrow_rounded,
                      label: zh ? '试听' : 'Preview',
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 24),
              // Bottom arc speaking dock
              Container(
                width: double.infinity,
                height: 108 + bot,
                padding: EdgeInsets.only(bottom: bot + 10),
                decoration: BoxDecoration(
                  color: zone == DxVoiceHoldZone.send
                      ? Colors.white.withValues(alpha: 0.16)
                      : Colors.white.withValues(alpha: 0.08),
                  borderRadius: const BorderRadius.vertical(top: Radius.elliptical(220, 44)),
                  border: Border(
                    top: BorderSide(
                      color: zone == DxVoiceHoldZone.send
                          ? Colors.white.withValues(alpha: 0.32)
                          : Colors.white.withValues(alpha: 0.12),
                    ),
                  ),
                ),
                alignment: Alignment.center,
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Icon(
                    Icons.graphic_eq_rounded,
                    size: 28,
                    color: zone == DxVoiceHoldZone.send ? Colors.white : c.inkMuted,
                  ),
                  const SizedBox(height: 6),
                  Text(
                    zone == DxVoiceHoldZone.send
                        ? (zh ? '松开 立即发送' : 'Release to Send')
                        : (zh ? '拖回此处发送' : 'Slide here to send'),
                    style: DxType.meta(
                      zone == DxVoiceHoldZone.send ? Colors.white : Colors.white.withValues(alpha: 0.55),
                      semi: zone == DxVoiceHoldZone.send,
                    ),
                  ),
                ]),
              ),
            ]),
          ),
        ),
    );
  }
}

class _WaveBar extends StatelessWidget {
  const _WaveBar({required this.level, required this.centerWeight});
  final double level;
  final double centerWeight;

  @override
  Widget build(BuildContext context) {
    final h = (5.0 + 30.0 * level.clamp(0.0, 1.0) * centerWeight).clamp(5.0, 35.0);
    return AnimatedContainer(
      duration: const Duration(milliseconds: 90),
      width: 3.4,
      height: h,
      margin: const EdgeInsets.symmetric(horizontal: 2.0),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.92),
        borderRadius: BorderRadius.circular(3),
      ),
    );
  }
}

class _ActionZoneOrb extends StatelessWidget {
  const _ActionZoneOrb({
    required this.active,
    required this.activeBg,
    required this.icon,
    required this.label,
  });

  final bool active;
  final Color activeBg;
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Column(mainAxisSize: MainAxisSize.min, children: [
      AnimatedScale(
        scale: active ? 1.20 : 1.0,
        duration: const Duration(milliseconds: 140),
        curve: DxM.spring,
        child: Container(
          width: 62,
          height: 62,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: active ? activeBg : Colors.white.withValues(alpha: 0.14),
            shape: BoxShape.circle,
            border: Border.all(
              color: active ? Colors.white.withValues(alpha: 0.85) : Colors.white.withValues(alpha: 0.22),
              width: active ? 1.6 : 1.0,
            ),
            boxShadow: active ? [BoxShadow(color: activeBg.withValues(alpha: 0.5), blurRadius: 20)] : null,
          ),
          child: Icon(icon, size: 28, color: Colors.white),
        ),
      ),
      const SizedBox(height: 8),
      Text(
        label,
        style: DxType.meta(active ? Colors.white : Colors.white.withValues(alpha: 0.65), semi: active),
      ),
    ]);
  }
}

class _TrianglePainter extends CustomPainter {
  _TrianglePainter(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final p = Path()
      ..moveTo(0, 0)
      ..lineTo(size.width, 0)
      ..lineTo(size.width / 2, size.height)
      ..close();
    canvas.drawPath(p, Paint()..color = color);
  }

  @override
  bool shouldRepaint(covariant _TrianglePainter old) => old.color != color;
}

/// Computes the hold-to-talk target zone from the pointer's global position and screen size.
DxVoiceHoldZone resolveVoiceHoldZone(Offset pointer, Offset startPos, Size screenSize) {
  final liftedY = startPos.dy - pointer.dy;
  if (liftedY < 76) return DxVoiceHoldZone.send;
  // Once finger lifts above the bottom dock, left half = Cancel, right half = Preview.
  return pointer.dx < screenSize.width * 0.5 ? DxVoiceHoldZone.cancel : DxVoiceHoldZone.preview;
}

/// Shifts the 19-bar live waveform buffer smoothly with the latest microphone sample.
List<double> pushAmplitudeSample(List<double> prev, double rawAmp, int tick) {
  final next = List<double>.of(prev);
  if (next.isEmpty) return List<double>.filled(19, 0.12);
  // Blend slight organic idle motion so quiet speech still feels alive.
  final jitter = 0.08 + 0.06 * math.sin(tick * 0.8);
  final sample = (rawAmp > 0.03 ? rawAmp : jitter).clamp(0.06, 1.0);
  next.removeAt(0);
  next.add(sample);
  return next;
}
