import 'dart:ui' show lerpDouble;

import 'package:flutter/physics.dart';
import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import 'widgets.dart';

/// Opens a page by growing it out of the control that was tapped (2026-11-24, after FlClash's "add profile";
/// written here from the idea, not its code): the page is laid out at full size once and drawn scaled into a rounded
/// card that travels from the control's rect to the whole screen on a critically damped spring. The page fades in over
/// the first two thirds of the way, the screen behind dims, and closing plays it back into the control.
/// With no recent tap to grow from (e.g. opened from code), it rises from the bottom centre instead.
class ZoomRoute<T> extends PageRoute<T> {
  ZoomRoute({required this.builder}) : _from = _origin();
  final WidgetBuilder builder;
  final Rect? _from;

  static Rect? _origin() {
    final t = Press.lastTapped;
    if (t == null || DateTime.now().difference(t.$2) > const Duration(seconds: 1)) return null;
    return t.$1;
  }

  @override
  Duration get transitionDuration => const Duration(milliseconds: 420);
  @override
  Duration get reverseTransitionDuration => const Duration(milliseconds: 340);
  @override
  bool get opaque => false; // the page behind stays drawn while the card grows over it
  @override
  bool get barrierDismissible => false;
  @override
  Color? get barrierColor => null;
  @override
  String? get barrierLabel => null;
  @override
  bool get maintainState => true;

  @override
  Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation) => builder(context);

  /// Open: no bounce, settled at ~85% of the time; close: the same, a touch quicker (set by the durations).
  static final _curve = _SpringCurve(SpringDescription.withDampingRatio(mass: 1, stiffness: 260, ratio: 1));

  @override
  Widget buildTransitions(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) {
    final size = MediaQuery.sizeOf(context);
    final full = Offset.zero & size;
    final from = _from ?? Rect.fromCenter(center: Offset(size.width / 2, size.height * .9), width: size.width * .5, height: 56);
    return AnimatedBuilder(
      animation: animation,
      builder: (context, _) {
        final raw = animation.value;
        final t = _curve.transform(raw);
        final rect = Rect.lerp(from, full, t)!;
        final radius = lerpDouble(28, 0, Curves.easeIn.transform(t))!;
        // The page is laid out at full size and scaled to the card's width; the card clips what does not fit yet.
        final scale = rect.width / size.width;
        final fadeIn = (raw / .65).clamp(0.0, 1.0);
        return Stack(children: [
          Positioned.fill(child: IgnorePointer(child: ColoredBox(color: Color.fromRGBO(0, 0, 0, .28 * t)))),
          Positioned.fromRect(
            rect: rect,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(radius),
              child: ColoredBox(
                color: C.bg,
                child: OverflowBox(
                  alignment: Alignment.topCenter,
                  minWidth: size.width,
                  maxWidth: size.width,
                  minHeight: size.height,
                  maxHeight: size.height,
                  child: Transform.scale(
                    scale: scale,
                    alignment: Alignment.topCenter,
                    // The page is painted once into its own layer; each frame only moves, scales and fades that layer.
                    child: Opacity(opacity: Curves.easeOut.transform(fadeIn), child: RepaintBoundary(child: child)),
                  ),
                ),
              ),
            ),
          ),
        ]);
      },
    );
  }
}

/// A spring played over the animation's 0..1, its tiny remainder eased away so it ends exactly at 1.
class _SpringCurve extends Curve {
  _SpringCurve(SpringDescription spring) : _sim = SpringSimulation(spring, 0, 1, 0);
  final SpringSimulation _sim;
  static const _seconds = .42;
  late final double _rest = 1 - _sim.x(_seconds);
  @override
  double transformInternal(double t) => _sim.x(t * _seconds) + _rest * t;
}
