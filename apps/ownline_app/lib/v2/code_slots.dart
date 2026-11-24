import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'lab.dart';
import 'tokens.dart';

/// OwnLine's signature: the row of code slots everyone knows from typing verification codes.
/// Waiting: faint empty slots. Arrival ([play] changes): the digits land in their slots one by one, the slot lines
/// fade, one haptic on the last digit. Afterwards only the big digits stay. Tap: copy, the digits hop once.
class CodeSlots extends StatefulWidget {
  const CodeSlots({super.key, required this.code, this.play = 0, this.onCopied, this.waitingSlots = 6});
  final String? code;
  final int play;
  final int waitingSlots;
  final VoidCallback? onCopied;
  @override
  State<CodeSlots> createState() => _CodeSlotsState();
}

class _CodeSlotsState extends State<CodeSlots> with TickerProviderStateMixin {
  late final AnimationController _arrive = AnimationController(vsync: this, value: 1)
    ..addStatusListener((s) {
      if (s == AnimationStatus.completed && _landing) {
        _landing = false;
        Hx.arrive();
      }
    });
  late final AnimationController _hop = AnimationController(vsync: this, duration: Mo.accent, value: 1);
  bool _landing = false;
  final _rnd = math.Random();
  late List<int> _noise = [];

  @override
  void didUpdateWidget(CodeSlots old) {
    super.didUpdateWidget(old);
    if (widget.play != old.play && widget.code != null) {
      _noise = [for (var i = 0; i < widget.code!.length; i++) _rnd.nextInt(10)];
      _landing = true;
      _arrive.duration = Mo.hero;
      _arrive.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _arrive.dispose();
    _hop.dispose();
    super.dispose();
  }

  void _copy() {
    final c = widget.code;
    if (c == null || _arrive.isAnimating) return;
    Clipboard.setData(ClipboardData(text: c));
    Hx.copy();
    _hop.forward(from: 0);
    widget.onCopied?.call();
  }

  @override
  Widget build(BuildContext context) {
    final code = widget.code;
    final chars = code?.split('') ?? List.filled(widget.waitingSlots, '');
    final n = chars.length;
    final split = n >= 6 && n.isEven ? n ~/ 2 : -1;
    final tp = TextPainter(text: const TextSpan(text: '0', style: T.num), textDirection: TextDirection.ltr)..layout();
    final dw = tp.width;
    final lineH = tp.height;
    return Semantics(
      label: code == null ? '等待验证码' : '验证码 ${chars.join(' ')}，轻点复制',
      button: code != null,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: code == null ? null : _copy,
        child: AnimatedBuilder(
          animation: Listenable.merge([_arrive, _hop, Lab.arriveStyle]),
          builder: (context, _) {
            final a = code == null ? 0.0 : _arrive.value;
            final stagger = .55 / n;
            const len = .45;
            return SizedBox(
              height: lineH + 10,
              child: Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.end, children: [
                for (var i = 0; i < n; i++) ...[
                  if (i == split) const SizedBox(width: 14),
                  if (i > 0 && i != split) const SizedBox(width: 4),
                  _slot(chars[i], i, n, dw, lineH, code == null ? 0 : ((a - i * stagger) / len).clamp(0.0, 1.0)),
                ],
              ]),
            );
          },
        ),
      ),
    );
  }

  Widget _slot(String ch, int i, int n, double dw, double lineH, double p) {
    final waiting = widget.code == null;
    // Slot line: present while waiting, fades as the digit lands.
    final lineA = waiting ? .2 : .2 * (1 - Curves.easeOut.transform(p));
    // Copy hop: a small wave left to right.
    final h = _hop.value * Mo.accent.inMilliseconds - i * 32;
    final hop = h > 0 && h < 150 ? -4 * Mo.amp * math.sin(math.pi * h / 150) : 0.0;
    double dy = 0, op = waiting ? 0 : 1;
    var shown = ch;
    if (!waiting && p < 1) {
      switch (Lab.arriveStyle.value) {
        case 1: // roll: cycles through digits, slowing into the real one
          final steps = ((1 - Curves.easeOut.transform(p)) * 9).floor();
          if (steps > 0 && int.tryParse(ch) != null) shown = '${(int.parse(ch) + steps + _noise[i]) % 10}';
          op = p == 0 ? 0 : 1;
          dy = -(1 - Curves.easeOut.transform(p)) * 6 * Mo.amp;
        case 2: // fade
          op = Curves.easeOut.transform(p);
        default: // drop: falls into the slot with a slight overshoot
          dy = -(1 - Mo.spring.transform(p)) * 22 * Mo.amp;
          op = (p * 2.2).clamp(0.0, 1.0);
      }
    }
    return SizedBox(
      width: dw + 2,
      height: lineH + 10,
      child: Stack(clipBehavior: Clip.none, alignment: Alignment.bottomCenter, children: [
        Positioned(
          left: 1,
          right: 1,
          bottom: 0,
          child: Container(height: 2, decoration: BoxDecoration(color: V.ink.withValues(alpha: lineA), borderRadius: BorderRadius.circular(R.full))),
        ),
        Positioned(
          top: 0,
          left: 0,
          right: 0,
          child: Transform.translate(
            offset: Offset(0, dy + hop),
            child: Opacity(opacity: op, child: Text(shown, textAlign: TextAlign.center, style: T.num)),
          ),
        ),
      ]),
    );
  }
}
