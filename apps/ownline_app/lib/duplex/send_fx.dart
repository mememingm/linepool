import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'i18n.dart';
import 'motion.dart';
import 'tokens.dart';

// 1. GSM-7 (160/153) & UCS-2 (70/67 UTF-16) SMS Segmentation Calculator
enum SmsEncoding { gsm7, ucs2 }

class SmsSegmentInfo {
  const SmsSegmentInfo({required this.encoding, required this.units, required this.segments});
  final SmsEncoding encoding;
  final int units, segments;
  int get singleLimit => encoding == SmsEncoding.gsm7 ? 160 : 70;
  int get concatLimit => encoding == SmsEncoding.gsm7 ? 153 : 67;
  int get currentLimit => segments <= 1 ? singleLimit : concatLimit;
  bool get isMultiSegment => segments > 1;
  bool get showMeter => units > 0 && (segments >= 2 || (encoding == SmsEncoding.gsm7 ? units >= 120 : units >= 45));
  double get chargeProgress => units <= 0 ? 0.0 : (segments <= 1 ? (units / singleLimit).clamp(0.0, 1.0) : ((((units - 1) % concatLimit) + 1) / concatLimit).clamp(0.08, 1.0));
}

const _kGsm7Basic = '@£\$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
final _kGsm7BasicRunes = _kGsm7Basic.runes.toSet(), _kGsm7ExtRunes = r'^{}\[~]|€'.runes.toSet();

/// Counts GSM-7 septets or UCS-2 UTF-16 code units identically to backend `smsSegmentInfo`.
SmsSegmentInfo smsSegmentInfo(String text) {
  var septets = 0;
  for (final r in text.runes) {
    if (_kGsm7BasicRunes.contains(r)) { septets += 1; }
    else if (_kGsm7ExtRunes.contains(r)) { septets += 2; }
    else { final u = text.length; return SmsSegmentInfo(encoding: SmsEncoding.ucs2, units: u, segments: u <= 70 ? 1 : (u / 67).ceil()); }
  }
  return SmsSegmentInfo(encoding: SmsEncoding.gsm7, units: septets, segments: septets <= 160 ? 1 : (septets / 153).ceil());
}

const Map<String, String> _kSmartPunctuationMap = {
  '\u2018': "'", '\u2019': "'", '\u201A': "'", '\u2032': "'",
  '\u201C': '"', '\u201D': '"', '\u201E': '"', '\u2033': '"',
  '\u2013': '-', '\u2014': '-', '\u2212': '-',
  '\u2026': '...',
  '\uFF0C': ',', '\u3002': '.', '\uFF01': '!', '\uFF1F': '?',
  '\uFF1A': ':', '\uFF1B': ';', '\uFF08': '(', '\uFF09': ')',
  '\u00A0': ' ', '\u3000': ' ',
};

class DxSmartPunctuationFix {
  const DxSmartPunctuationFix({required this.cleaned, required this.before, required this.after});
  final String cleaned;
  final SmsSegmentInfo before, after;
  int get savedSegments => (before.segments - after.segments).clamp(0, 99);
}

/// Detects accidental typographic/fullwidth punctuation that silently downgrades an English SMS from GSM-7 (160) to UCS-2 (70).
DxSmartPunctuationFix? dxCheckSmartPunctuation(String text) {
  if (text.length < 24) return null;
  final before = smsSegmentInfo(text);
  if (before.encoding != SmsEncoding.ucs2) return null;
  final buf = StringBuffer();
  var changed = false;
  for (final r in text.runes) {
    final ch = String.fromCharCode(r);
    final rep = _kSmartPunctuationMap[ch];
    if (rep != null) {
      buf.write(rep);
      changed = true;
    } else {
      buf.write(ch);
    }
  }
  if (!changed) return null;
  final cleaned = buf.toString();
  final after = smsSegmentInfo(cleaned);
  if (after.encoding != SmsEncoding.gsm7) return null;
  if (before.segments <= after.segments && before.units < 40) return null;
  return DxSmartPunctuationFix(cleaned: cleaned, before: before, after: after);
}

class DxSmartPunctuationPill extends StatelessWidget {
  const DxSmartPunctuationPill({super.key, required this.fix, required this.colors, required this.zh, required this.onApply});
  final DxSmartPunctuationFix fix;
  final DxColors colors;
  final bool zh;
  final ValueChanged<String> onApply;

  @override
  Widget build(BuildContext context) {
    final c = colors, saved = fix.savedSegments;
    final label = saved > 0
        ? (zh ? '转英文标点 · 省 $saved 条短信' : 'Fix quotes · Save $saved SMS')
        : (zh ? '含全角标点 · 一键恢复 160 字' : 'Smart quotes · Restore 160-char');
    return DxPress(
      scale: 0.96,
      onTap: () {
        HapticFeedback.selectionClick();
        onApply(fix.cleaned);
      },
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4.5),
        decoration: BoxDecoration(
          color: c.amber.withValues(alpha: c.isLight ? 0.16 : 0.22),
          borderRadius: BorderRadius.circular(DxRadius.pill),
          border: Border.all(color: c.amber.withValues(alpha: 0.60)),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.auto_fix_high_rounded, size: 12.5, color: c.amber),
          const SizedBox(width: 5),
          Text(label, style: DxType.meta(c.amber, semi: true)),
        ]),
      ),
    );
  }
}

// 2. Composer Segment Micro-Meter Pill
class DxSegmentMeterPill extends StatefulWidget {
  const DxSegmentMeterPill({super.key, required this.info, required this.colors, required this.l});
  final SmsSegmentInfo info;
  final DxColors colors;
  final DxL l;
  @override State<DxSegmentMeterPill> createState() => _DxSegmentMeterPillState();
}

class _DxSegmentMeterPillState extends State<DxSegmentMeterPill> with SingleTickerProviderStateMixin {
  late final AnimationController _pop = AnimationController(vsync: this, duration: const Duration(milliseconds: 240));
  int _prevSeg = 1;

  @override
  void initState() {
    super.initState();
    _prevSeg = widget.info.segments;
    if (_prevSeg >= 2) { HapticFeedback.selectionClick(); _pop.forward(from: 0.0); }
  }

  @override
  void didUpdateWidget(DxSegmentMeterPill old) {
    super.didUpdateWidget(old);
    final next = widget.info.segments;
    if (next != _prevSeg) {
      if (next > _prevSeg && next >= 2) { HapticFeedback.selectionClick(); _pop.forward(from: 0.0); }
      _prevSeg = next;
    }
  }

  @override void dispose() { _pop.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final info = widget.info, c = widget.colors, visible = info.showMeter, multi = info.isMultiSegment;
    final label = multi ? widget.l.smsSegmentsTag(info.units, info.segments) : '${info.units}/${info.singleLimit}';
    return IgnorePointer(
      ignoring: !visible,
      child: AnimatedOpacity(
        duration: const Duration(milliseconds: 160), opacity: visible ? 1.0 : 0.0,
        child: AnimatedSlide(
          duration: const Duration(milliseconds: 180), curve: DxM.smooth, offset: visible ? Offset.zero : const Offset(0, 0.25),
          child: AnimatedBuilder(
            animation: _pop,
            builder: (_, child) => Transform.scale(scale: _pop.value == 0.0 || _pop.value == 1.0 ? 1.0 : 1.0 + 0.14 * math.sin(_pop.value * math.pi), child: child),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3.5),
              decoration: BoxDecoration(
                color: multi ? c.amber.withValues(alpha: c.isLight ? 0.18 : 0.22) : c.frostMid,
                borderRadius: BorderRadius.circular(DxRadius.pill),
                border: Border.all(color: multi ? c.amber.withValues(alpha: 0.65) : c.rimStrong),
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Container(width: 5, height: 5, decoration: BoxDecoration(color: multi ? c.amber : c.accent, shape: BoxShape.circle)),
                const SizedBox(width: 5),
                Text(label, style: DxType.meta(multi ? c.amber : c.inkSoft, semi: true, mono: true)),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

// 3. Skyward Send Button (Charge Arc + 180ms Arrow Launch, 0 FPS Idle)
class DxSendButtonController extends ChangeNotifier {
  int _launchSeq = 0;
  int get launchSeq => _launchSeq;
  void launch() { _launchSeq++; notifyListeners(); }
}

class DxSkywardSendButton extends StatefulWidget {
  const DxSkywardSendButton({
    super.key, required this.hasText, required this.segmentInfo, required this.colors,
    required this.onSend, this.onEmptyTap, this.controller, this.alwaysSendIcon = false,
  });
  final bool hasText, alwaysSendIcon;
  final SmsSegmentInfo segmentInfo;
  final DxColors colors;
  final VoidCallback onSend;
  final VoidCallback? onEmptyTap;
  final DxSendButtonController? controller;
  @override State<DxSkywardSendButton> createState() => _DxSkywardSendButtonState();
}

class _DxSkywardSendButtonState extends State<DxSkywardSendButton> with SingleTickerProviderStateMixin {
  late final AnimationController _launch = AnimationController(vsync: this, duration: const Duration(milliseconds: 180));
  int _seenSeq = 0;

  @override void initState() { super.initState(); _seenSeq = widget.controller?.launchSeq ?? 0; widget.controller?.addListener(_onCtrl); }

  @override
  void didUpdateWidget(DxSkywardSendButton old) {
    super.didUpdateWidget(old);
    if (old.controller != widget.controller) {
      old.controller?.removeListener(_onCtrl);
      _seenSeq = widget.controller?.launchSeq ?? 0;
      widget.controller?.addListener(_onCtrl);
    }
  }

  void _onCtrl() { final seq = widget.controller?.launchSeq ?? 0; if (seq != _seenSeq) { _seenSeq = seq; _launch.forward(from: 0.0); } }
  @override void dispose() { widget.controller?.removeListener(_onCtrl); _launch.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors, showSend = widget.alwaysSendIcon || widget.hasText;
    final progress = widget.hasText ? widget.segmentInfo.chargeProgress : 0.0;
    final arc = progress > 0.0 ? _SendChargeArcPainter(progress, widget.segmentInfo.isMultiSegment ? c.amber : c.accent, c.rim) : null;
    return DxPress(
      scale: 0.90,
      onTap: widget.hasText || widget.alwaysSendIcon ? widget.onSend : widget.onEmptyTap,
      child: AnimatedBuilder(
        animation: _launch,
        builder: (_, _) {
          final t = _launch.value, active = _launch.isAnimating && t > 0.0 && t < 1.0;
          final btnScale = !active ? 1.0 : (t < 0.35 ? 1.0 - 0.14 * (t / 0.35) : 0.86 + 0.14 * Curves.easeOutBack.transform((t - 0.35) / 0.65));
          double dy = 0.0, op = 1.0;
          if (active) {
            if (t < 0.52) { final p = Curves.easeInCubic.transform(t / 0.52); dy = -16.0 * p; op = (1.0 - p * 1.25).clamp(0.0, 1.0); }
            else { final p = Curves.easeOutCubic.transform((t - 0.52) / 0.48); dy = 12.0 * (1.0 - p); op = p.clamp(0.0, 1.0); }
          }
          return Transform.scale(
            scale: btnScale,
            child: SizedBox(
              width: 42, height: 42,
              child: CustomPaint(
                foregroundPainter: arc,
                child: Center(
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 160), width: 38, height: 38, alignment: Alignment.center, clipBehavior: Clip.antiAlias,
                    decoration: BoxDecoration(color: showSend ? c.focalBg : c.glassLight, shape: BoxShape.circle),
                    child: Opacity(opacity: op, child: Transform.translate(offset: Offset(0, dy), child: Icon(showSend ? Icons.arrow_upward_rounded : Icons.mic_none_rounded, size: 19, color: showSend ? c.focalInk : c.ink))),
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _SendChargeArcPainter extends CustomPainter {
  const _SendChargeArcPainter(this.progress, this.color, this.trackColor);
  final double progress;
  final Color color, trackColor;
  static final _track = Paint()..style = PaintingStyle.stroke..strokeWidth = 1.6;
  static final _arc = Paint()..style = PaintingStyle.stroke..strokeWidth = 1.8..strokeCap = StrokeCap.round;
  @override
  void paint(Canvas canvas, Size size) {
    final r = (Offset.zero & size).deflate(1.0);
    canvas.drawArc(r, 0, math.pi * 2, false, _track..color = trackColor.withValues(alpha: 0.45));
    canvas.drawArc(r, -math.pi / 2, (math.pi * 2 * progress).clamp(0.08, math.pi * 2), false, _arc..color = color.withValues(alpha: 0.92));
  }
  @override bool shouldRepaint(_SendChargeArcPainter old) => old.progress != progress || old.color != color || old.trackColor != trackColor;
}

// 4. Parabolic Skyward Flight Overlay (Forward + Return)
const BorderRadius kDxOutBubbleRadius = BorderRadius.only(
  topLeft: Radius.circular(20), topRight: Radius.circular(20), bottomLeft: Radius.circular(20), bottomRight: Radius.circular(6),
);

class DxSkywardFlight {
  static OverlayEntry? launchForward({
    required BuildContext context, required Rect startRect, required Rect endRect,
    required String text, required DxColors colors, required VoidCallback onLanded,
    Duration duration = const Duration(milliseconds: 240),
  }) => _launch(context, startRect, endRect, text, colors, duration, false, onLanded);

  static OverlayEntry? launchReturn({
    required BuildContext context, required Rect startRect, required Rect endRect,
    required String text, required DxColors colors, VoidCallback? onDone,
    Duration duration = const Duration(milliseconds: 200),
  }) => _launch(context, startRect, endRect, text, colors, duration, true, onDone);

  static OverlayEntry? _launch(BuildContext context, Rect start, Rect end, String text, DxColors colors, Duration duration, bool isReturn, VoidCallback? onComplete) {
    final overlay = Overlay.maybeOf(context);
    if (overlay == null) { onComplete?.call(); return null; }
    late final OverlayEntry entry;
    var removed = false;
    void finish() {
      if (removed) return;
      removed = true;
      if (!isReturn) onComplete?.call();
      if (entry.mounted) entry.remove();
      if (isReturn) onComplete?.call();
    }
    entry = OverlayEntry(builder: (_) => _DxParabolicCapsuleOverlay(start, end, text, colors, duration, isReturn, finish));
    overlay.insert(entry);
    return entry;
  }
}

class _DxParabolicCapsuleOverlay extends StatefulWidget {
  const _DxParabolicCapsuleOverlay(this.startRect, this.endRect, this.text, this.colors, this.duration, this.isReturn, this.onComplete);
  final Rect startRect, endRect;
  final String text;
  final DxColors colors;
  final Duration duration;
  final bool isReturn;
  final VoidCallback onComplete;
  @override State<_DxParabolicCapsuleOverlay> createState() => _DxParabolicCapsuleOverlayState();
}

class _DxParabolicCapsuleOverlayState extends State<_DxParabolicCapsuleOverlay> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl = AnimationController(vsync: this, duration: widget.duration);
  @override void initState() { super.initState(); _ctrl.addStatusListener((s) { if (s == AnimationStatus.completed) widget.onComplete(); }); _ctrl.forward(); }
  @override void dispose() { _ctrl.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors, s = widget.startRect, e = widget.endRect;
    final p0 = s.center, p3 = e.center, dx = p3.dx - p0.dx, dy = p3.dy - p0.dy, bow = widget.isReturn ? 18.0 : -22.0;
    final p1 = Offset(p0.dx + dx * 0.25 + bow, p0.dy + dy * 0.55), p2 = Offset(p0.dx + dx * 0.85 + bow * 0.35, p3.dy - (widget.isReturn ? -8.0 : 12.0));
    final bubble = Container(
      alignment: Alignment.centerLeft, padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
      decoration: BoxDecoration(
        color: c.bubbleOut, borderRadius: kDxOutBubbleRadius, border: Border.all(color: c.accent.withValues(alpha: 0.78), width: 1.4),
        boxShadow: [BoxShadow(color: c.accent.withValues(alpha: 0.24), blurRadius: 16, offset: const Offset(0, 4))],
      ),
      child: Text(widget.text, maxLines: 3, overflow: TextOverflow.ellipsis, style: DxType.body(c.focalInk)),
    );
    return IgnorePointer(
      child: Material(
        type: MaterialType.transparency,
        child: RepaintBoundary(
          child: AnimatedBuilder(
            animation: _ctrl, child: bubble,
            builder: (_, cached) {
              final t = (widget.isReturn ? Curves.easeInOutCubic : Curves.easeOutCubic).transform(_ctrl.value);
              final u = 1.0 - t, uu = u * u, tt = t * t;
              final px = uu * u * p0.dx + 3 * uu * t * p1.dx + 3 * u * tt * p2.dx + tt * t * p3.dx;
              final py = uu * u * p0.dy + 3 * uu * t * p1.dy + 3 * u * tt * p2.dy + tt * t * p3.dy;
              final w = s.width + (e.width - s.width) * t, h = s.height + (e.height - s.height) * t;
              final op = (widget.isReturn ? 1.0 - Curves.easeIn.transform(t) * 0.72 : 0.86 + 0.14 * t).clamp(0.0, 1.0);
              return Stack(children: [Positioned(
                left: px - w / 2, top: py - h / 2, width: w, height: h,
                child: Opacity(opacity: op, child: Transform.scale(scale: widget.isReturn ? 1.0 - 0.16 * t : 0.92 + 0.08 * t, child: cached)),
              )]);
            },
          ),
        ),
      ),
    );
  }
}

// 5. 2.5s Gliding Pending Sky-Glow Countdown Border
class DxGlidingPendingFrame extends StatefulWidget {
  const DxGlidingPendingFrame({
    super.key, required this.pendingUntil, required this.glowColor, required this.child,
    this.totalDuration = const Duration(milliseconds: 2500), this.borderRadius = kDxOutBubbleRadius,
  });
  final DateTime? pendingUntil;
  final Color glowColor;
  final Duration totalDuration;
  final BorderRadius borderRadius;
  final Widget child;
  @override State<DxGlidingPendingFrame> createState() => _DxGlidingPendingFrameState();
}

class _DxGlidingPendingFrameState extends State<DxGlidingPendingFrame> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;
  @override
  void initState() {
    super.initState();
    final totalMs = widget.totalDuration.inMilliseconds;
    final remMs = widget.pendingUntil == null ? totalMs : widget.pendingUntil!.difference(DateTime.now()).inMilliseconds.clamp(0, totalMs);
    final init = (1.0 - remMs / totalMs).clamp(0.0, 1.0);
    _ctrl = AnimationController(vsync: this, duration: widget.totalDuration, value: init);
    if (remMs > 0) _ctrl.forward(from: init);
  }
  @override void dispose() { _ctrl.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _ctrl, child: widget.child,
        builder: (_, child) {
          final rem = (1.0 - _ctrl.value).clamp(0.0, 1.0);
          return CustomPaint(foregroundPainter: rem > 0.005 ? _GlidingBorderPainter(rem, widget.glowColor, widget.borderRadius) : null, child: child);
        },
      );
}

class _GlidingBorderPainter extends CustomPainter {
  const _GlidingBorderPainter(this.remaining, this.color, this.borderRadius);
  final double remaining;
  final Color color;
  final BorderRadius borderRadius;
  static final _base = Paint()..style = PaintingStyle.stroke..strokeWidth = 1.4;
  static final _glow = Paint()..style = PaintingStyle.stroke..strokeWidth = 3.2..strokeCap = StrokeCap.round;
  static final _crisp = Paint()..style = PaintingStyle.stroke..strokeWidth = 1.8..strokeCap = StrokeCap.round;
  static final _headCore = Paint()..color = const Color(0xFFFFFFFF), _headHalo = Paint();

  @override
  void paint(Canvas canvas, Size size) {
    final rrect = borderRadius.toRRect((Offset.zero & size).deflate(1.0));
    canvas.drawRRect(rrect, _base..color = color.withValues(alpha: 0.20));
    for (final m in (Path()..addRRect(rrect)).computeMetrics()) {
      if (m.length <= 0) continue;
      final activeLen = m.length * remaining, sub = m.extractPath(0, activeLen);
      canvas.drawPath(sub, _glow..color = color.withValues(alpha: 0.28));
      canvas.drawPath(sub, _crisp..color = color.withValues(alpha: 0.95));
      final head = m.getTangentForOffset(activeLen);
      if (head != null) {
        canvas.drawCircle(head.position, 2.6, _headCore);
        canvas.drawCircle(head.position, 4.2, _headHalo..color = color.withValues(alpha: 0.45));
      }
    }
  }
  @override bool shouldRepaint(_GlidingBorderPainter old) => old.remaining != remaining || old.color != color;
}

// 6. Rubber-Band Pull-Down Gesture to Undo (>36px)
class DxPullToUndoBubble extends StatefulWidget {
  const DxPullToUndoBubble({super.key, required this.enabled, required this.colors, required this.l, required this.onPullUndo, required this.child});
  static const double undoThreshold = 36.0;
  final bool enabled;
  final DxColors colors;
  final DxL l;
  final ValueChanged<Rect?> onPullUndo;
  final Widget child;
  @override State<DxPullToUndoBubble> createState() => _DxPullToUndoBubbleState();
}

class _DxPullToUndoBubbleState extends State<DxPullToUndoBubble> with SingleTickerProviderStateMixin {
  late final AnimationController _snap = AnimationController(vsync: this, duration: const Duration(milliseconds: 180));
  double _rawDy = 0.0, _snapFrom = 0.0;
  bool _crossed = false;

  @override
  void didUpdateWidget(DxPullToUndoBubble old) {
    super.didUpdateWidget(old);
    if (!widget.enabled && _rawDy != 0.0) { _rawDy = 0.0; _crossed = false; _snap.stop(); }
  }
  @override void dispose() { _snap.dispose(); super.dispose(); }
  void _snapBack() { if (_rawDy <= 0.0) return; _snapFrom = _rawDy; _rawDy = 0.0; _crossed = false; _snap.forward(from: 0.0); }

  @override
  Widget build(BuildContext context) {
    if (!widget.enabled) return widget.child;
    final c = widget.colors;
    return GestureDetector(
      behavior: HitTestBehavior.translucent,
      onVerticalDragStart: (_) { _snap.stop(); _rawDy = 0.0; _crossed = false; },
      onVerticalDragUpdate: (d) {
        final next = (_rawDy + d.delta.dy).clamp(0.0, 140.0), reached = next >= DxPullToUndoBubble.undoThreshold;
        if (reached && !_crossed) HapticFeedback.selectionClick();
        setState(() { _rawDy = next; _crossed = reached; });
      },
      onVerticalDragEnd: (_) {
        if (_rawDy >= DxPullToUndoBubble.undoThreshold) {
          final box = context.findRenderObject();
          final rect = box is RenderBox && box.hasSize ? box.localToGlobal(Offset.zero) & box.size : null;
          setState(() { _rawDy = 0.0; _crossed = false; });
          widget.onPullUndo(rect);
        } else { _snapBack(); }
      },
      onVerticalDragCancel: _snapBack,
      child: AnimatedBuilder(
        animation: _snap, child: widget.child,
        builder: (_, child) {
          final raw = _snap.isAnimating ? _snapFrom * (1.0 - Curves.easeOutCubic.transform(_snap.value)) : _rawDy;
          final dy = raw <= 0.0 ? 0.0 : 52.0 * (1.0 - math.exp(-raw / 44.0));
          return Column(
            mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              if (dy > 2.0) Padding(
                padding: const EdgeInsets.only(bottom: 4, right: 6),
                child: Opacity(
                  opacity: (raw / DxPullToUndoBubble.undoThreshold).clamp(0.0, 1.0),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2.5),
                    decoration: BoxDecoration(
                      color: _crossed ? c.accent.withValues(alpha: 0.24) : c.glass,
                      borderRadius: BorderRadius.circular(DxRadius.pill),
                      border: Border.all(color: _crossed ? c.accent.withValues(alpha: 0.75) : c.rim),
                    ),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Icon(Icons.south_rounded, size: 11, color: _crossed ? c.accent : c.inkSoft),
                      const SizedBox(width: 4),
                      Text(_crossed ? widget.l.pullToUndoRelease : widget.l.pullToUndoHint, style: DxType.meta(_crossed ? c.accent : c.inkSoft, semi: true)),
                    ]),
                  ),
                ),
              ),
              Transform.translate(
                offset: Offset(0, dy),
                child: Transform.scale(scaleX: 1.0 - (dy / 52.0) * 0.015, scaleY: 1.0 + (dy / 52.0) * 0.035, alignment: Alignment.topCenter, child: child),
              ),
            ],
          );
        },
      ),
    );
  }
}

// 7. Bounded Sending Micro-Breath Dot (3 finite pulses -> 0 FPS Idle)
class DxBoundedSendingDot extends StatefulWidget {
  const DxBoundedSendingDot({super.key, required this.color, this.size = 6.5});
  final Color color;
  final double size;
  @override State<DxBoundedSendingDot> createState() => _DxBoundedSendingDotState();
}

class _DxBoundedSendingDotState extends State<DxBoundedSendingDot> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl = AnimationController(vsync: this, duration: const Duration(milliseconds: 2400))..forward();
  @override void dispose() { _ctrl.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _ctrl,
        builder: (_, _) {
          final t = _ctrl.value, wave = t >= 1.0 ? 0.85 : 0.48 + 0.52 * (0.5 - 0.5 * math.cos(t * 6.0 * math.pi));
          return Transform.scale(
            scale: t >= 1.0 ? 1.0 : 0.84 + 0.24 * wave,
            child: Container(
              width: widget.size, height: widget.size,
              decoration: BoxDecoration(
                color: widget.color.withValues(alpha: wave.clamp(0.45, 1.0)), shape: BoxShape.circle,
                boxShadow: [BoxShadow(color: widget.color.withValues(alpha: 0.45 * wave), blurRadius: 5)],
              ),
            ),
          );
        },
      );
}

// 8. One-Shot 350ms Delivered Specular Shimmer
class DxDeliveredShimmer extends StatefulWidget {
  const DxDeliveredShimmer({super.key, required this.trigger, required this.onPlayed, required this.tint, required this.child, this.borderRadius = kDxOutBubbleRadius});
  final bool trigger;
  final VoidCallback onPlayed;
  final Color tint;
  final BorderRadius borderRadius;
  final Widget child;
  @override State<DxDeliveredShimmer> createState() => _DxDeliveredShimmerState();
}

class _DxDeliveredShimmerState extends State<DxDeliveredShimmer> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl = AnimationController(vsync: this, duration: const Duration(milliseconds: 350));
  bool _played = false;
  @override void initState() { super.initState(); if (widget.trigger) _fireOnce(); }
  @override void didUpdateWidget(DxDeliveredShimmer old) { super.didUpdateWidget(old); if (widget.trigger && !_played) _fireOnce(); }
  void _fireOnce() { _played = true; widget.onPlayed(); HapticFeedback.selectionClick(); _ctrl.forward(from: 0.0); }
  @override void dispose() { _ctrl.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _ctrl, child: widget.child,
        builder: (_, child) {
          final v = _ctrl.value;
          if (!_ctrl.isAnimating || v <= 0.0 || v >= 1.0) return child!;
          return ClipRRect(
            borderRadius: widget.borderRadius,
            child: CustomPaint(foregroundPainter: _SpecularShimmerPainter(Curves.easeInOutCubic.transform(v), widget.tint), child: child),
          );
        },
      );
}

class _SpecularShimmerPainter extends CustomPainter {
  const _SpecularShimmerPainter(this.progress, this.tint);
  final double progress;
  final Color tint;
  static final _paint = Paint();
  @override
  void paint(Canvas canvas, Size size) {
    if (progress <= 0.0 || progress >= 1.0) return;
    final rect = Offset.zero & size, cx = -0.6 + 2.2 * progress;
    _paint.shader = LinearGradient(
      begin: Alignment(cx - 0.34, -1.0), end: Alignment(cx + 0.34, 1.0),
      colors: [const Color(0x00FFFFFF), tint.withValues(alpha: 0.32), const Color(0xB8FFFFFF), tint.withValues(alpha: 0.28), const Color(0x00FFFFFF)],
      stops: const [0.0, 0.30, 0.50, 0.72, 1.0],
    ).createShader(rect);
    canvas.drawRect(rect, _paint);
  }
  @override bool shouldRepaint(_SpecularShimmerPainter old) => old.progress != progress || old.tint != tint;
}
