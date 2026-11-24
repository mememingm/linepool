import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'kit.dart';
import 'tokens.dart';

/// A phone number that copies itself when tapped: the gaps between its groups close (it is "picked up"), open again,
/// and the small copy mark at its end turns into a tick for a moment. No toast, no instructions.
///
/// Quiet guidance ([hint]): until this number has been copied once, it rehearses that motion by itself, softly and
/// once, shortly after it appears — the gaps breathe in and out and the copy mark nods. That is the whole hint.
class CopyNumber extends StatefulWidget {
  const CopyNumber(this.e164, {super.key, this.style = T.title, this.hint = false, this.onCopied});
  final String e164;
  final TextStyle style;
  final bool hint;
  final VoidCallback? onCopied;

  /// Numbers copied at least once on this phone (their hint never plays again).
  static final Set<String> copied = {};
  static bool _loaded = false;
  static Future<void> load() async {
    if (_loaded) return;
    _loaded = true;
    try {
      copied.addAll((await SharedPreferences.getInstance()).getStringList('v2:copied') ?? const []);
    } catch (_) {}
  }

  static Future<void> markCopied(String e164) async {
    if (!copied.add(e164)) return;
    try {
      await (await SharedPreferences.getInstance()).setStringList('v2:copied', copied.toList());
    } catch (_) {}
  }

  @override
  State<CopyNumber> createState() => _CopyNumberState();
}

class _CopyNumberState extends State<CopyNumber> with TickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: Mo.hold, value: 1);
  late final AnimationController _rehearse = AnimationController(vsync: this, duration: const Duration(milliseconds: 900), value: 1);
  Timer? _later;

  @override
  void initState() {
    super.initState();
    _scheduleHint();
  }

  @override
  void didUpdateWidget(CopyNumber old) {
    super.didUpdateWidget(old);
    if (old.e164 != widget.e164) _scheduleHint();
  }

  void _scheduleHint() {
    _later?.cancel();
    if (!widget.hint || CopyNumber.copied.contains(widget.e164)) return;
    _later = Timer(const Duration(milliseconds: 1100), () {
      if (mounted && !CopyNumber.copied.contains(widget.e164)) _rehearse.forward(from: 0);
    });
  }

  @override
  void dispose() {
    _later?.cancel();
    _c.dispose();
    _rehearse.dispose();
    super.dispose();
  }

  List<String> get _groups {
    final e = widget.e164;
    if (e.startsWith('+1') && e.length == 12) return ['+1', e.substring(2, 5), e.substring(5, 8), e.substring(8)];
    return [e];
  }

  void _copy() {
    _later?.cancel();
    _rehearse.value = 1;
    Clipboard.setData(ClipboardData(text: widget.e164));
    Hx.copy();
    CopyNumber.markCopied(widget.e164);
    _c.forward(from: 0);
    widget.onCopied?.call();
  }

  @override
  Widget build(BuildContext context) {
    final size = widget.style.fontSize ?? 16;
    final gap = size * .3;
    final g = _groups;
    return Semantics(
      label: '号码 ${g.join(' ')}，轻点复制',
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: _copy,
        child: AnimatedBuilder(
          animation: Listenable.merge([_c, _rehearse]),
          builder: (_, _) {
            // ms on the hold clock: gaps close in 120, reopen with a spring by 300; the tick fades out over the last 200.
            final ms = _c.value * Mo.hold.inMilliseconds;
            final copyClose = ms < 120 ? Mo.out.transform(ms / 120) : ms < 300 ? 1 - Mo.spring.transform((ms - 120) / 180) : 0.0;
            // The rehearsal: half the real motion, slower, no tick.
            final r = _rehearse.value;
            final rehearse = r < 1 ? .45 * Mo.amp * math.sin(math.pi * Curves.easeInOut.transform(r)) : 0.0;
            final close = math.max(copyClose, rehearse);
            final end = Mo.hold.inMilliseconds.toDouble();
            final tick = _c.value < 1 && ms > 160 ? (ms < end - 200 ? 1.0 : 1 - (ms - end + 200) / 200) : 0.0;
            final nod = r < 1 ? 1 + .18 * Mo.amp * math.sin(math.pi * ((r - .35) / .5).clamp(0.0, 1.0)) : 1.0;
            return Row(mainAxisSize: MainAxisSize.min, children: [
              for (var i = 0; i < g.length; i++) ...[
                if (i > 0) SizedBox(width: (gap * (1 - close)).clamp(0.0, gap * 1.2)),
                Text(g[i], style: widget.style),
              ],
              SizedBox(width: S.x2),
              SizedBox(
                width: size * .8,
                height: size * .8,
                child: Stack(children: [
                  Opacity(opacity: (1 - tick).clamp(0.0, 1.0), child: Transform.scale(scale: nod, child: VIcon(VI.copy, size: size * .8, color: V.ink3))),
                  Opacity(opacity: tick.clamp(0.0, 1.0), child: VIcon(VI.check, size: size * .8, color: V.green, bold: true)),
                ]),
              ),
            ]);
          },
        ),
      ),
    );
  }
}
