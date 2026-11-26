import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import 'paint/logo.dart';

/// Pull to refresh with the logo (from the v2 preview, 2026-11-24): as you pull, its two strokes part along the diagonal (following your finger);
/// past the threshold, letting go snaps them back together with a tick and starts the refresh — the same move as the
/// splash, in reverse. Wrap a scrollable whose physics allow overscroll at the top.
class LogoRefresh extends StatefulWidget {
  const LogoRefresh({super.key, required this.child, required this.onRefresh});
  final Widget child;
  final Future<void> Function() onRefresh;
  @override
  State<LogoRefresh> createState() => _LogoRefreshState();
}

class _LogoRefreshState extends State<LogoRefresh> with SingleTickerProviderStateMixin {
  static const _threshold = 72.0;
  final _pull = ValueNotifier<double>(0);
  late final AnimationController _snap = AnimationController(vsync: this, duration: const Duration(milliseconds: 250));
  bool _armed = false, _busy = false;

  @override
  void dispose() {
    _pull.dispose();
    _snap.dispose();
    super.dispose();
  }

  bool _onScroll(ScrollNotification n) {
    if (n.depth != 0) return false;
    final over = -n.metrics.pixels + n.metrics.minScrollExtent;
    if (n is ScrollUpdateNotification) {
      _pull.value = over > 0 ? over : 0;
      if (n.dragDetails != null) {
        final armed = over >= _threshold;
        if (armed != _armed) {
          _armed = armed;
          if (armed) HapticFeedback.selectionClick();
        }
      } else if (_armed && !_busy) {
        _release();
      }
    } else if (n is ScrollEndNotification && _armed && !_busy) {
      _release();
    }
    return false;
  }

  Future<void> _release() async {
    _armed = false;
    _busy = true;
    HapticFeedback.lightImpact();
    _snap.forward(from: 0);
    try {
      await widget.onRefresh();
    } catch (_) {
    } finally {
      _busy = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    return Stack(children: [
      NotificationListener<ScrollNotification>(onNotification: _onScroll, child: widget.child),
      Positioned(
        top: top + 4,
        left: 0,
        right: 0,
        child: IgnorePointer(
          child: AnimatedBuilder(
            animation: Listenable.merge([_pull, _snap]),
            builder: (_, _) {
              final pull = _pull.value;
              final shown = (pull / 40).clamp(0.0, 1.0);
              // Strokes part with the pull; once snapped they stay closed until the pull is gone.
              final snapped = _snap.isAnimating || _busy ? M.spring.transform(_snap.value) : 0.0;
              final part = (pull / _threshold).clamp(0.0, 1.3) * (1 - snapped);
              if (shown == 0) return const SizedBox.shrink();
              return Opacity(
                opacity: shown,
                child: Center(child: CustomPaint(size: const Size.square(36), painter: _PartedLogo(part))),
              );
            },
          ),
        ),
      ),
    ]);
  }
}

class _PartedLogo extends CustomPainter {
  _PartedLogo(this.part);
  final double part;
  @override
  void paint(Canvas canvas, Size size) {
    final u = size.width / 256;
    final d = 35 * u * part;
    final p = Paint()..color = C.ink;
    canvas.save();
    canvas.translate(-d, d);
    canvas.drawPath(LogoPainter.left(u), p);
    canvas.restore();
    canvas.save();
    canvas.translate(d, -d);
    canvas.drawPath(LogoPainter.right(u), p);
    canvas.restore();
  }

  @override
  bool shouldRepaint(_PartedLogo o) => o.part != part;
}
