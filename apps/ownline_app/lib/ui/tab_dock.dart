import 'dart:math' as math;

import 'package:flutter/physics.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import 'paint/tab_icons.dart';

/// The floating tab bar (2026-11-24, after the user's pick of FlClash's dock; written from scratch here).
///
/// One ink "lens" marks the current tab and springs from tab to tab — it stretches a little while it travels fast,
/// like a drop of ink. Icons and labels are drawn twice: muted on the bar, white on the lens, the white copy clipped to
/// the lens, so a tab turns white exactly where the lens passes over it.
///
/// Touching the bar lifts the lens off it (as in the user's FlClash recording): it grows past the bar's edges and turns
/// into a pale glass through which the tabs show magnified and in ink; dragging slides it under the finger, tabs
/// turning dark part by part as it passes, and letting go drops it back as the solid ink pill on the chosen tab.
class TabDock extends StatefulWidget {
  const TabDock({super.key, required this.index, required this.icons, required this.labels, required this.onSelect});
  final int index;
  final List<TabGlyph> icons;
  final List<String> labels;
  final ValueChanged<int> onSelect;
  @override
  State<TabDock> createState() => _TabDockState();
}

class _TabDockState extends State<TabDock> with TickerProviderStateMixin {
  static const _itemW = 74.0, _itemH = 54.0, _pad = 6.0;

  /// A soft spring: arrives in about half a second with a small overshoot.
  static final _spring = SpringDescription.withDampingRatio(mass: 1, stiffness: 190, ratio: .78);

  /// Lens position in tabs (0 = first tab), unbounded so the spring may overshoot.
  late final AnimationController _pos = AnimationController.unbounded(vsync: this, value: widget.index.toDouble());

  /// 0 = resting, 1 = pressed (bar swells, lens lifts).
  late final AnimationController _press = AnimationController(vsync: this, duration: const Duration(milliseconds: 140), reverseDuration: const Duration(milliseconds: 320));
  int? _dragFrom;

  /// While dragging: the finger's speed in tabs per second (smoothed), for the lens's stretch.
  double _dragV = 0;
  Duration? _lastMove;

  int get _n => widget.icons.length;

  @override
  void didUpdateWidget(TabDock old) {
    super.didUpdateWidget(old);
    if (old.index != widget.index && _dragFrom == null) _springTo(widget.index.toDouble());
  }

  @override
  void dispose() {
    _pos.dispose();
    _press.dispose();
    super.dispose();
  }

  void _springTo(double target, {double velocity = 0}) =>
      _pos.animateWith(SpringSimulation(_spring, _pos.value, target, velocity));

  double _tabAt(double dx) => ((dx - _pad) / _itemW - .5).clamp(0.0, _n - 1.0);

  void _up() => _press.reverse();

  void _tap(TapUpDetails d) {
    _up();
    final i = _tabAt(d.localPosition.dx).round();
    if (i != widget.index) {
      HapticFeedback.selectionClick();
      widget.onSelect(i);
    } else {
      _springTo(i.toDouble());
    }
  }

  void _dragStart(DragStartDetails d) {
    _pos.stop();
    _dragFrom = widget.index;
    _press.forward();
  }

  void _dragUpdate(DragUpdateDetails d) {
    final before = _pos.value.round();
    // Under the finger the lens is placed directly. (Restarting the spring on every move froze it: a restarted
    // simulation starts from zero elapsed time each frame, so it never advanced while the finger kept moving.)
    final at = _tabAt(d.localPosition.dx);
    final ms = _lastMove == null ? 16 : math.max(1, d.sourceTimeStamp == null ? 16 : (d.sourceTimeStamp! - _lastMove!).inMilliseconds);
    _lastMove = d.sourceTimeStamp;
    _dragV = (_dragV * .6) + ((at - _pos.value) / (ms / 1000)) * .4;
    _pos.value = at;
    if (_pos.value.round() != before) HapticFeedback.selectionClick();
  }

  void _dragEnd(DragEndDetails d) {
    _dragFrom = null;
    _dragV = 0;
    _lastMove = null;
    _up();
    // A flick carries on to the next tab in its direction, at most one past where it was let go.
    final v = d.velocity.pixelsPerSecond.dx / _itemW;
    var i = (_pos.value + (v.abs() > 4 ? v.sign * .5 : 0)).round().clamp(0, _n - 1);
    _springTo(i.toDouble(), velocity: v);
    if (i != widget.index) {
      HapticFeedback.selectionClick();
      widget.onSelect(i);
    }
  }

  @override
  Widget build(BuildContext context) {
    final w = _itemW * _n + _pad * 2;
    return Listener(
      onPointerDown: (_) => _press.forward(),
      onPointerUp: (_) => _up(),
      onPointerCancel: (_) => _up(),
      child: GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTapUp: _tap,
      onHorizontalDragStart: _dragStart,
      onHorizontalDragUpdate: _dragUpdate,
      onHorizontalDragEnd: _dragEnd,
      onHorizontalDragCancel: () {
        _dragFrom = null;
        _dragV = 0;
        _lastMove = null;
        _up();
        _springTo(widget.index.toDouble());
      },
      child: AnimatedBuilder(
        animation: Listenable.merge([_pos, _press]),
        builder: (context, _) {
          final p = Curves.easeOut.transform(_press.value);
          // Travelling fast stretches the lens along its path (up to a third wider), and thins it a little.
          // Lifted, it grows past the bar: a quarter wider, and taller than the bar itself.
          final speed = _dragFrom != null ? _dragV : _pos.velocity;
          final stretch = math.min(speed.abs() * .045, .34);
          final lensW = _itemW * (1 + stretch) * (1 + .22 * p);
          final lensH = _itemH * (1 - stretch * .18) * (1 + .32 * p);
          // Resting: solid ink, tabs on it white. Lifted: pale glass, tabs under it in ink.
          final lensColor = Color.lerp(C.ink, Look.dark ? const Color(0x24FFFFFF) : const Color(0x1F000000), p)!;
          final onLens = Color.lerp(C.onInk, C.ink, p)!;
          final cx = _pad + _itemW * (_pos.value + .5);
          final lens = Rect.fromCenter(center: Offset(cx, _pad + _itemH / 2), width: lensW, height: lensH);
          return Transform.scale(
            scale: 1 + .035 * p,
            child: Container(
              width: w,
              height: _itemH + _pad * 2,
              decoration: BoxDecoration(
                color: C.sheet, // opaque: rows scrolled underneath used to show through
                borderRadius: BorderRadius.circular(99),
                boxShadow: [
                  BoxShadow(color: Color.fromRGBO(0, 0, 0, .12 + .05 * p), blurRadius: 24 + 8 * p, offset: const Offset(0, 12)),
                  const BoxShadow(color: Color(0x0A000000), spreadRadius: 1),
                ],
              ),
              child: Stack(clipBehavior: Clip.none, children: [
                // The lens.
                Positioned.fromRect(
                  rect: lens,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: lensColor,
                      borderRadius: BorderRadius.circular(99),
                      border: p > 0 ? Border.all(color: Color.fromRGBO(255, 255, 255, .7 * p), width: 1) : null,
                      boxShadow: p > 0 ? [BoxShadow(color: Color.fromRGBO(0, 0, 0, .10 * p), blurRadius: 16 * p, offset: Offset(0, 6 * p))] : null,
                    ),
                  ),
                ),
                // Tabs as they look on the bar, everywhere but under the lens (else they would show through the glass
                // next to their magnified copy)…
                ClipPath(clipper: _OutsideLens(lens), child: _items(C.muted)),
                // …and as they look on the lens: the same tabs in white, clipped to the lens.
                // Lifted, the lens magnifies what is under it a little, around its own centre.
                ClipRRect(
                  clipper: _LensClip(lens),
                  child: Transform.scale(
                    scale: 1 + .12 * p,
                    origin: Offset(cx - (_itemW * _n + _pad * 2) / 2, 0),
                    child: _items(onLens),
                  ),
                ),
              ]),
            ),
          );
        },
      ),
    ),
    );
  }

  Widget _items(Color c) => Padding(
        padding: const EdgeInsets.all(_pad),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          for (var i = 0; i < _n; i++)
            SizedBox(
              width: _itemW,
              height: _itemH,
              child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                // The tab just chosen gives a small pop as the lens arrives.
                TweenAnimationBuilder<double>(
                  key: ValueKey('$i-${i == widget.index}'),
                  tween: Tween(begin: i == widget.index ? 1.2 : 1, end: 1),
                  duration: M.mid,
                  curve: M.spring,
                  builder: (_, v, child) => Transform.scale(scale: v, child: child),
                  child: TabIcon(widget.icons[i], size: 22, color: c),
                ),
                const SizedBox(height: 2),
                Text(widget.labels[i], style: ts(11, c: c)),
              ]),
            ),
        ]),
      );
}

class _OutsideLens extends CustomClipper<Path> {
  _OutsideLens(this.lens);
  final Rect lens;
  @override
  Path getClip(Size size) => Path()
    ..fillType = PathFillType.evenOdd
    ..addRect(Rect.fromLTWH(-40, -40, size.width + 80, size.height + 80))
    ..addRRect(RRect.fromRectAndRadius(lens, const Radius.circular(99)));
  @override
  bool shouldReclip(_OutsideLens old) => old.lens != lens;
}

class _LensClip extends CustomClipper<RRect> {
  _LensClip(this.lens);
  final Rect lens;
  @override
  RRect getClip(Size size) => RRect.fromRectAndRadius(lens, const Radius.circular(99));
  @override
  bool shouldReclip(_LensClip old) => old.lens != lens;
}
