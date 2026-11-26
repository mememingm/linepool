import 'dart:math' as math;
import 'dart:ui' show ImageFilter, lerpDouble;

import 'package:flutter/physics.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import 'widgets.dart';

/// A control that turns into a small card in place — a menu or a short form — and back (2026-11-24, after the user's
/// FlClash recording of "添加配置"; written here from the frames, not its code).
///
/// Open (~0.25 s, a little overshoot): the control's pill swells from where it sits into the card. While it grows the
/// card's content is blurred and faint and the control's own label fades out; at full size the content comes sharp.
/// Close (~0.3 s): the content blurs again and the card shrinks back into the pill, the label fading back in. The blur
/// is what makes it read as one thing changing shape rather than one thing replaced by another.
///
/// [closed] is drawn as the control looked (usually the same widget); [size] is the card's size. The card grows from
/// the tapped control (Press.lastTapped) and opens downward, or upward when there is no room below.
Future<T?> showMorph<T>(BuildContext context, {required Widget closed, required Size size, required Widget Function(BuildContext context) builder}) {
  final t = Press.lastTapped;
  final from = t != null && DateTime.now().difference(t.$2) < const Duration(seconds: 1)
      ? t.$1
      : Rect.fromCenter(center: MediaQuery.sizeOf(context).center(Offset.zero), width: 120, height: 40);
  HapticFeedback.selectionClick();
  return Navigator.of(context).push<T>(_MorphRoute<T>(from: from, closed: closed, size: size, builder: builder));
}

class _MorphRoute<T> extends PopupRoute<T> {
  _MorphRoute({required this.from, required this.closed, required this.size, required this.builder});
  final Rect from;
  final Widget closed;
  final Size size;
  final WidgetBuilder builder;

  @override
  Duration get transitionDuration => const Duration(milliseconds: 300);
  @override
  Duration get reverseTransitionDuration => const Duration(milliseconds: 280);
  @override
  bool get barrierDismissible => true;
  @override
  Color? get barrierColor => const Color(0x14000000);
  @override
  String? get barrierLabel => 'close';

  static final _open = _Spring(SpringDescription.withDampingRatio(mass: 1, stiffness: 420, ratio: .72), .3);

  @override
  Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation) =>
      Material(type: MaterialType.transparency, child: builder(context)); // text fields need a Material above them

  @override
  Widget buildTransitions(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) {
    final mq = MediaQuery.of(context);
    final screen = mq.size;
    final keyboard = mq.viewInsets.bottom;
    const margin = 12.0;
    final w = math.min(size.width, screen.width - margin * 2);
    final h = size.height;
    // Anchor the card's top-left on the control, kept on screen; open upward when the room below is short.
    final left = from.left.clamp(margin, screen.width - margin - w);
    final roomBelow = screen.height - keyboard - margin - from.top;
    final top = roomBelow >= h ? from.top : math.max(mq.padding.top + margin, from.bottom - h);
    final to = Rect.fromLTWH(left, top, w, h);
    return AnimatedBuilder(
      animation: animation,
      builder: (context, _) {
        final closing = animation.status == AnimationStatus.reverse;
        final raw = animation.value;
        final t = closing ? Curves.easeInOutCubic.transform(raw) : _open.transform(raw);
        final rect = Rect.lerp(from, to, t)!;
        final radius = lerpDouble(from.height / 2, 22, t.clamp(0.0, 1.0))!;
        // Content: sharp only near full size. Label of the control: gone by a third of the way.
        final sharp = ((raw - .35) / .65).clamp(0.0, 1.0);
        final blur = 10 * (1 - sharp);
        final label = (1 - raw * 3).clamp(0.0, 1.0);
        return Stack(children: [
          Positioned.fromRect(
            rect: rect,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: C.sheet,
                borderRadius: BorderRadius.circular(radius),
                boxShadow: [BoxShadow(color: Color.fromRGBO(0, 0, 0, .16 * raw), blurRadius: 30 * raw, offset: Offset(0, 12 * raw))],
              ),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(radius),
                child: Stack(children: [
                  // The card's content, laid out at its final size from the top-left, revealed as the card grows.
                  OverflowBox(
                    alignment: Alignment.topLeft,
                    minWidth: w,
                    maxWidth: w,
                    minHeight: h,
                    maxHeight: h,
                    child: Opacity(
                      opacity: Curves.easeOut.transform(((raw - .15) / .6).clamp(0.0, 1.0)),
                      child: blur > .05 ? ImageFiltered(imageFilter: ImageFilter.blur(sigmaX: blur, sigmaY: blur), child: child) : child,
                    ),
                  ),
                  if (label > 0)
                    Positioned(
                      left: 0,
                      top: 0,
                      width: from.width,
                      height: from.height,
                      child: IgnorePointer(child: Opacity(opacity: label, child: closed)),
                    ),
                ]),
              ),
            ),
          ),
        ]);
      },
    );
  }
}

/// A spring over [seconds] of the animation's 0..1, its small remainder eased away so it ends exactly at 1.
class _Spring extends Curve {
  _Spring(SpringDescription s, this.seconds) : _sim = SpringSimulation(s, 0, 1, 0);
  final SpringSimulation _sim;
  final double seconds;
  late final double _rest = 1 - _sim.x(seconds);
  @override
  double transformInternal(double t) => _sim.x(t * seconds) + _rest * t;
}
