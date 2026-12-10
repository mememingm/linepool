import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'sky.dart';
import 'tokens.dart';

/// Named motion tokens shared across Duplex.
class DxM {
  static const fast = Duration(milliseconds: 140), mid = Duration(milliseconds: 280);
  static const spring = Cubic(0.22, 1.14, 0.36, 1.0), smooth = Cubic(0.2, 0.85, 0.3, 1.0);
  /// Silky Manus/iOS exponential deceleration (fast launch, velvet settle, zero jitter).
  static const decel = Cubic(0.22, 1.0, 0.36, 1.0);
}

/// Pauses [DxSkyEngine] while a route animation is actively in flight (forward/reverse).
class DxSkyTransitionGate extends StatefulWidget {
  const DxSkyTransitionGate({super.key, required this.animation, required this.child});
  final Animation<double> animation;
  final Widget child;
  @override State<DxSkyTransitionGate> createState() => _DxSkyTransitionGateState();
}

class _DxSkyTransitionGateState extends State<DxSkyTransitionGate> {
  bool _holding = false;
  @override void initState() { super.initState(); widget.animation.addStatusListener(_sync); _sync(widget.animation.status); }
  @override
  void didUpdateWidget(DxSkyTransitionGate old) {
    super.didUpdateWidget(old);
    if (old.animation != widget.animation) {
      old.animation.removeStatusListener(_sync);
      widget.animation.addStatusListener(_sync);
      _sync(widget.animation.status);
    }
  }
  void _sync(AnimationStatus s) {
    final active = s == AnimationStatus.forward || s == AnimationStatus.reverse;
    if (active == _holding) return;
    _holding = active;
    active ? DxSkyEngine.instance.beginTransition() : DxSkyEngine.instance.endTransition();
  }
  @override void dispose() { widget.animation.removeStatusListener(_sync); if (_holding) DxSkyEngine.instance.endTransition(); super.dispose(); }
  @override Widget build(BuildContext context) => widget.child;
}

/// Tactile press wrapper recording its screen rect in [lastTapped] for anchored routes.
class DxPress extends StatefulWidget {
  const DxPress({super.key, required this.child, this.onTap, this.onTapDown, this.onLongPress, this.scale = 0.955});
  final Widget child;
  final VoidCallback? onTap, onTapDown, onLongPress;
  final double scale;
  static (Rect, DateTime)? lastTapped;
  @override State<DxPress> createState() => _DxPressState();
}

class _DxPressState extends State<DxPress> {
  bool _down = false;
  void _set(bool v) { if (_down != v) setState(() => _down = v); }
  void _mark() {
    final box = context.findRenderObject();
    if (box is RenderBox && box.hasSize) DxPress.lastTapped = (box.localToGlobal(Offset.zero) & box.size, DateTime.now());
  }
  @override
  Widget build(BuildContext context) => GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (_) { _mark(); _set(true); widget.onTapDown?.call(); },
        onTapCancel: () => _set(false),
        onTapUp: (_) => _set(false),
        onTap: widget.onTap,
        onLongPress: widget.onLongPress == null ? null : () { _mark(); _set(false); widget.onLongPress!(); },
        child: AnimatedScale(
          scale: _down ? widget.scale : 1.0,
          duration: _down ? const Duration(milliseconds: 90) : DxM.mid,
          curve: DxM.spring,
          child: widget.child,
        ),
      );
}

Rect? _recentTapRect() {
  final t = DxPress.lastTapped;
  return t != null && DateTime.now().difference(t.$2) < const Duration(seconds: 1) ? t.$1 : null;
}

typedef _MorphSpec = ({Rect from, DxColors colors, Size size, bool openBelow});

DateTime? _lastRoutePushAt;

/// Guards against rapid double-taps pushing duplicate routes onto the Navigator stack.
Future<T?> dxPushRoute<T>(BuildContext context, Route<T> route) {
  final modal = ModalRoute.of(context);
  if (modal != null && !modal.isCurrent) return Future<T?>.value(null);
  final now = DateTime.now();
  if (_lastRoutePushAt != null && now.difference(_lastRoutePushAt!) < const Duration(milliseconds: 180)) {
    return Future<T?>.value(null);
  }
  _lastRoutePushAt = now;
  return Navigator.of(context).push<T>(route);
}

Future<T?> _pushModal<T>(BuildContext context, PopupRoute<T> route) {
  final modal = ModalRoute.of(context);
  if (modal != null && !modal.isCurrent) return Future<T?>.value(null);
  final now = DateTime.now();
  if (_lastRoutePushAt != null && now.difference(_lastRoutePushAt!) < const Duration(milliseconds: 180)) {
    return Future<T?>.value(null);
  }
  _lastRoutePushAt = now;
  DxSkyEngine.instance.beginModal();
  return Navigator.of(context).push<T>(route).whenComplete(DxSkyEngine.instance.endModal);
}

/// Opens an anchored floating card from the last tapped control using pure GPU compositing.
Future<T?> showDxMorph<T>(
  BuildContext context, {
  required DxColors colors, required Widget closed, required Size size,
  bool openBelow = false, required WidgetBuilder builder,
}) {
  final from = _recentTapRect() ?? Rect.fromCenter(center: MediaQuery.sizeOf(context).center(Offset.zero), width: 120, height: 44);
  HapticFeedback.selectionClick();
  return _pushModal<T>(context, _DxPopupRoute<T>(
    builder: builder, barrierColorValue: colors.scrim, dismissible: true,
    avoidKeyboard: false, morph: (from: from, colors: colors, size: size, openBelow: openBelow),
  ));
}

/// 120Hz GPU-composited bottom sheet with isolated [DxKeyboardSpacer].
Future<T?> showDxFastSheet<T>({
  required BuildContext context, required WidgetBuilder builder,
  Color barrierColor = const Color(0x8F000000), bool barrierDismissible = true, bool avoidKeyboard = true,
}) => _pushModal<T>(context, _DxPopupRoute<T>(
      builder: builder, barrierColorValue: barrierColor, dismissible: barrierDismissible, avoidKeyboard: avoidKeyboard,
    ));

/// Unified hardware-composited popup/sheet route (0 per-frame layout churn).
class _DxPopupRoute<T> extends PopupRoute<T> {
  _DxPopupRoute({
    required this.builder, required this.barrierColorValue,
    required this.dismissible, required this.avoidKeyboard, this.morph,
  });
  final WidgetBuilder builder;
  final Color barrierColorValue;
  final bool dismissible, avoidKeyboard;
  final _MorphSpec? morph;

  static final _sheetSlide = Tween<Offset>(begin: const Offset(0, 0.22), end: Offset.zero).chain(CurveTween(curve: DxM.decel));
  static final _morphScale = Tween<double>(begin: 0.90, end: 1.0).chain(CurveTween(curve: DxM.decel));
  static final _fade = Tween<double>(begin: 0.0, end: 1.0).chain(CurveTween(curve: const Interval(0.0, 0.45, curve: Curves.easeOut)));

  @override Duration get transitionDuration => Duration(milliseconds: morph != null ? 210 : 260);
  @override Duration get reverseTransitionDuration => Duration(milliseconds: morph != null ? 160 : 195);
  @override bool get barrierDismissible => dismissible;
  @override Color? get barrierColor => barrierColorValue;
  @override String? get barrierLabel => 'close';

  @override
  Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation) {
    final body = RepaintBoundary(child: Material(type: MaterialType.transparency, child: builder(context)));
    if (morph != null) return body;
    return Align(
      alignment: Alignment.bottomCenter,
      child: Column(mainAxisSize: MainAxisSize.min, children: [Flexible(child: body), if (avoidKeyboard) const DxKeyboardSpacer()]),
    );
  }

  @override
  Widget buildTransitions(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) {
    final m = morph;
    if (m == null) {
      return DxSkyTransitionGate(
        animation: animation,
        child: FadeTransition(opacity: animation.drive(_fade), child: SlideTransition(position: animation.drive(_sheetSlide), child: child)),
      );
    }
    final screen = MediaQuery.sizeOf(context), pad = MediaQuery.paddingOf(context);
    const margin = 14.0;
    final w = math.min(m.size.width, screen.width - margin * 2);
    final h = math.min(m.size.height, screen.height - pad.top - pad.bottom - 32);
    final cxFrac = m.from.center.dx / screen.width;
    final rawLeft = cxFrac > 0.62 ? m.from.right - w : (cxFrac >= 0.38 ? m.from.center.dx - w / 2 : m.from.left);
    final left = rawLeft.clamp(margin, screen.width - margin - w);
    final anchorTop = m.openBelow ? (m.from.bottom + 8.0) : m.from.top;
    final top = (screen.height - pad.bottom - margin - anchorTop) >= h
        ? anchorTop
        : math.max(pad.top + margin, math.min(m.from.bottom - h, screen.height - pad.bottom - margin - h));
    final align = Alignment((((m.from.center.dx - left) / w) * 2 - 1).clamp(-1.0, 1.0), (((m.from.center.dy - top) / h) * 2 - 1).clamp(-1.0, 1.0));

    return DxSkyTransitionGate(
      animation: animation,
      child: Stack(children: [
        Positioned(
          left: left, top: top, width: w, height: h,
          child: FadeTransition(
            opacity: animation.drive(_fade),
            child: ScaleTransition(
              scale: animation.drive(_morphScale), alignment: align,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: m.colors.sheet, borderRadius: BorderRadius.circular(18),
                  border: Border.all(color: m.colors.rim, width: 0.6),
                  boxShadow: const [BoxShadow(color: Color(0x30000000), blurRadius: 24, offset: Offset(0, 8))],
                ),
                child: ClipRRect(borderRadius: BorderRadius.circular(18), child: child),
              ),
            ),
          ),
        ),
      ]),
    );
  }
}

/// Root route enabling secondaryAnimation transitions for custom [PageRoute]s with 0 steady-state RT.
class DxRootRoute<T> extends PageRoute<T> {
  DxRootRoute({required this.builder});
  final WidgetBuilder builder;
  bool _nextIsSlide = false;
  bool _nextIsTransparent = false;

  @override Duration get transitionDuration => Duration.zero;
  @override Duration get reverseTransitionDuration => Duration.zero;
  @override bool get opaque => true;
  @override bool get maintainState => true;
  @override Color? get barrierColor => null;
  @override String? get barrierLabel => null;
  @override
  bool canTransitionTo(TransitionRoute<dynamic> nextRoute) {
    _nextIsSlide = nextRoute is DxSlideRoute;
    _nextIsTransparent = (nextRoute is DxZoomRoute) || (nextRoute is DxSlideRoute && nextRoute.transparentContent);
    return nextRoute is PageRoute;
  }
  @override Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation) => builder(context);

  @override
  Widget buildTransitions(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) =>
      AnimatedBuilder(
        animation: secondaryAnimation,
        child: RepaintBoundary(child: child),
        builder: (_, cached) {
          final sec = secondaryAnimation.value;
          final bool hidden;
          final double rootOp, dx, sc, scrimAlpha;
          if (_nextIsTransparent) {
            final outT = (sec / 0.42).clamp(0.0, 1.0);
            final outC = DxM.decel.transform(outT);
            hidden = sec >= 0.45;
            rootOp = (1.0 - Curves.easeOut.transform(outT)).clamp(0.0, 1.0);
            dx = -0.045 * outC;
            sc = 1.0 - 0.03 * outC;
            scrimAlpha = 0.0;
          } else {
            hidden = sec >= 0.995;
            final t = sec <= 0.001 ? 0.0 : DxM.decel.transform(sec);
            rootOp = 1.0;
            dx = _nextIsSlide ? -0.22 * t : 0.0;
            sc = _nextIsSlide ? 1.0 : (1.0 - 0.045 * t);
            scrimAlpha = _nextIsSlide ? 0.18 * t : 0.22 * t;
          }
          return Offstage(
            offstage: hidden,
            child: IgnorePointer(
              ignoring: sec > 0.001,
              child: TickerMode(
                enabled: !hidden,
                child: Opacity(
                  opacity: rootOp,
                  child: FractionalTranslation(
                    translation: Offset(dx, 0),
                    child: Transform.scale(
                      scale: sc,
                      alignment: Alignment.center,
                      child: Stack(fit: StackFit.expand, children: [
                        cached!,
                        IgnorePointer(
                          child: ColoredBox(
                            color: scrimAlpha > 0.001 ? Colors.black.withValues(alpha: scrimAlpha) : Colors.transparent,
                          ),
                        ),
                      ]),
                    ),
                  ),
                ),
              ),
            ),
          );
        },
      );
}

/// Manus/iOS-grade opaque full-screen horizontal slide route with parallax & left-edge swipe back.
class DxSlideRoute<T> extends PageRoute<T> {
  DxSlideRoute({required this.builder, this.transparentContent = false});
  final WidgetBuilder builder;
  final bool transparentContent;

  @override Duration get transitionDuration => const Duration(milliseconds: 290);
  @override Duration get reverseTransitionDuration => const Duration(milliseconds: 245);
  @override bool get opaque => true;
  @override bool get barrierDismissible => false;
  @override Color? get barrierColor => null;
  @override String? get barrierLabel => null;
  @override bool get maintainState => true;
  @override bool canTransitionTo(TransitionRoute<dynamic> nextRoute) => nextRoute is PageRoute;
  @override Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation) => builder(context);

  @override
  Widget buildTransitions(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) {
    return DxSkyTransitionGate(
      animation: animation,
      child: AnimatedBuilder(
        animation: Listenable.merge([animation, secondaryAnimation]),
        child: RepaintBoundary(child: _DxEdgeSwipeBack(route: this, child: child)),
        builder: (_, cached) {
          final a = animation.value, sec = secondaryAnimation.value;
          final hidden = sec >= 0.995;
          final inCurve = a >= 0.999 ? 1.0 : (isActive && navigator?.userGestureInProgress == true ? a : DxM.decel.transform(a));
          final outCurve = sec <= 0.001 ? 0.0 : DxM.decel.transform(sec);
          final dx = (1.0 - inCurve) - 0.22 * outCurve;
          final shadowActive = a > 0.001 && a < 0.999;
          return Offstage(
            offstage: hidden,
            child: IgnorePointer(
              ignoring: sec > 0.001,
              child: TickerMode(
                enabled: !hidden,
                child: FractionalTranslation(
                  translation: Offset(dx, 0),
                  child: DecoratedBox(
                    decoration: shadowActive
                        ? BoxDecoration(
                            boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.24 * inCurve), blurRadius: 24, offset: const Offset(-6, 0))],
                          )
                        : const BoxDecoration(),
                    child: Stack(fit: StackFit.expand, children: [
                      cached!,
                      IgnorePointer(
                        child: ColoredBox(
                          color: outCurve > 0.001 ? Colors.black.withValues(alpha: 0.18 * outCurve) : Colors.transparent,
                        ),
                      ),
                    ]),
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
  void _updateSwipeBack(double deltaRatio) {
    final c = controller;
    if (c != null) c.value = (c.value - deltaRatio).clamp(0.0, 1.0);
  }

  void _finishSwipeBack(double velocity) {
    final nav = navigator, c = controller;
    if (nav == null || c == null) return;
    final shouldPop = velocity > 420.0 || (velocity >= -120.0 && c.value < 0.62);
    if (shouldPop) {
      HapticFeedback.selectionClick();
      nav.pop();
    } else {
      c.animateTo(1.0, duration: const Duration(milliseconds: 220), curve: DxM.decel);
    }
    nav.didStopUserGesture();
  }

  void _cancelSwipeBack() {
    controller?.animateTo(1.0, duration: const Duration(milliseconds: 200), curve: DxM.decel);
    navigator?.didStopUserGesture();
  }
}

class _DxEdgeSwipeBack extends StatefulWidget {
  const _DxEdgeSwipeBack({required this.route, required this.child});
  final DxSlideRoute<dynamic> route;
  final Widget child;
  @override State<_DxEdgeSwipeBack> createState() => _DxEdgeSwipeBackState();
}

class _DxEdgeSwipeBackState extends State<_DxEdgeSwipeBack> {
  bool _dragging = false;

  void _onDragStart(DragStartDetails d) {
    final nav = widget.route.navigator;
    if (nav == null || widget.route.popDisposition == RoutePopDisposition.doNotPop || !widget.route.isCurrent) return;
    _dragging = true;
    nav.didStartUserGesture();
  }

  void _onDragUpdate(DragUpdateDetails d) {
    if (!_dragging) return;
    final w = MediaQuery.sizeOf(context).width;
    if (w > 0) widget.route._updateSwipeBack(d.primaryDelta! / w);
  }

  void _onDragEnd(DragEndDetails d) {
    if (!_dragging) return;
    _dragging = false;
    widget.route._finishSwipeBack(d.primaryVelocity ?? 0.0);
  }

  void _onDragCancel() {
    if (!_dragging) return;
    _dragging = false;
    widget.route._cancelSwipeBack();
  }

  @override
  Widget build(BuildContext context) => Stack(fit: StackFit.expand, children: [
    widget.child,
    Positioned(
      left: 0, top: 0, bottom: 0, width: 24,
      child: GestureDetector(
        behavior: HitTestBehavior.translucent,
        onHorizontalDragStart: _onDragStart,
        onHorizontalDragUpdate: _onDragUpdate,
        onHorizontalDragEnd: _onDragEnd,
        onHorizontalDragCancel: _onDragCancel,
      ),
    ),
  ]);
}

/// Ghost-free directional relay route for transparent-sky pages (constant widget tree, 0 remounts).
class DxZoomRoute<T> extends PageRoute<T> {
  DxZoomRoute({required this.builder, this.backdropColor = Colors.transparent});
  final WidgetBuilder builder;
  final Color backdropColor;

  @override Duration get transitionDuration => const Duration(milliseconds: 240);
  @override Duration get reverseTransitionDuration => const Duration(milliseconds: 200);
  @override bool get opaque => true;
  @override bool get barrierDismissible => false;
  @override Color? get barrierColor => null;
  @override String? get barrierLabel => null;
  @override bool get maintainState => true;
  @override bool canTransitionTo(TransitionRoute<dynamic> nextRoute) => nextRoute is PageRoute;
  @override Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation) => builder(context);

  @override
  Widget buildTransitions(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) {
    return DxSkyTransitionGate(
      animation: animation,
      child: AnimatedBuilder(
        animation: Listenable.merge([animation, secondaryAnimation]),
        child: RepaintBoundary(child: child),
        builder: (_, cached) {
          final a = animation.value, sec = secondaryAnimation.value;
          final hidden = sec >= 0.995;
          final inT = ((a - 0.22) / 0.66).clamp(0.0, 1.0);
          final inC = inT >= 0.999 ? 1.0 : DxM.decel.transform(inT);
          final outC = sec <= 0.001 ? 0.0 : DxM.decel.transform(sec);
          final op = inT >= 0.999 ? 1.0 : Curves.easeOut.transform(inT);
          final sc = (0.985 + 0.015 * inC) * (1.0 - 0.04 * outC);
          final dx = (1.0 - inC) * 0.06;
          final scrimAlpha = outC > 0.001 ? 0.20 * outC : 0.0;
          return Offstage(
            offstage: hidden,
            child: IgnorePointer(
              ignoring: sec > 0.001,
              child: TickerMode(
                enabled: !hidden,
                child: FractionalTranslation(
                  translation: Offset(dx, 0),
                  child: Transform.scale(
                    scale: sc,
                    alignment: Alignment.center,
                    child: Opacity(
                      opacity: op,
                      child: Stack(fit: StackFit.expand, children: [
                        cached!,
                        IgnorePointer(
                          child: ColoredBox(
                            color: scrimAlpha > 0.001 ? Colors.black.withValues(alpha: scrimAlpha) : Colors.transparent,
                          ),
                        ),
                      ]),
                    ),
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

/// Isolated leaf widget that ONLY rebuilds itself during Android IME animations.
class DxKeyboardSpacer extends StatelessWidget {
  const DxKeyboardSpacer({super.key, this.minBottom = 0.0});
  final double minBottom;
  @override
  Widget build(BuildContext context) {
    final kb = MediaQuery.viewInsetsOf(context).bottom;
    return SizedBox(height: kb > minBottom ? kb : minBottom);
  }
}

/// Slot-machine staggered rolling digits for newly arrived verification codes.
class DxRollingDigits extends StatefulWidget {
  const DxRollingDigits(this.text, {super.key, required this.style});
  final String text;
  final TextStyle style;
  @override State<DxRollingDigits> createState() => _DxRollingDigitsState();
}

class _DxRollingDigitsState extends State<DxRollingDigits> with SingleTickerProviderStateMixin {
  static const _curve = Cubic(0.15, 0.85, 0.25, 1.0);
  late final AnimationController _c = AnimationController(vsync: this, duration: Duration(milliseconds: 680 + widget.text.length * 48));
  late List<int> _counts;
  late List<Widget> _cols;
  late double _lineH;

  @override void initState() { super.initState(); _buildStrips(); _c.forward(); }

  void _buildStrips() {
    _lineH = (widget.style.fontSize ?? 14) * 1.2;
    final style = widget.style.copyWith(height: 1.2);
    final r = math.Random();
    _counts = <int>[]; _cols = <Widget>[];
    for (int i = 0; i < widget.text.length; i++) {
      final cu = widget.text.codeUnitAt(i);
      if (cu >= 48 && cu <= 57) {
        final strip = [for (int k = 0; k < 6 + i; k++) r.nextInt(10), cu - 48];
        _counts.add(strip.length);
        _cols.add(Column(mainAxisSize: MainAxisSize.min, children: [for (final d in strip) SizedBox(height: _lineH, child: Text('$d', style: style))]));
      } else { _counts.add(0); _cols.add(Text(widget.text[i], style: style)); }
    }
  }

  @override
  void didUpdateWidget(DxRollingDigits old) {
    super.didUpdateWidget(old);
    if (old.text != widget.text || old.style != widget.style) {
      _c.duration = Duration(milliseconds: 680 + widget.text.length * 48);
      _buildStrips();
      if (old.text != widget.text) _c.forward(from: 0);
    }
  }

  @override void dispose() { _c.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final totalUs = _c.duration!.inMicroseconds;
    return RepaintBoundary(
      child: AnimatedBuilder(
        animation: _c,
        builder: (_, _) => Row(mainAxisSize: MainAxisSize.min, children: [
          for (int i = 0; i < widget.text.length; i++)
            if (_counts[i] == 0) _cols[i] else ClipRect(
              child: Align(
                alignment: Alignment.topCenter, heightFactor: 1.0 / _counts[i],
                child: Transform.translate(
                  offset: Offset(0, -_curve.transform(((_c.value - (i * 48000) / totalUs) / (math.min(1.0, (i * 48000 + 620000) / totalUs) - (i * 48000) / totalUs)).clamp(0.0, 1.0)) * (_counts[i] - 1) * _lineH),
                  child: _cols[i],
                ),
              ),
            ),
        ]),
      ),
    );
  }
}

/// Duplex-native pull-to-refresh with two opposing horizontal signal bars.
class DxDuplexRefresh extends StatefulWidget {
  const DxDuplexRefresh({super.key, required this.child, required this.color, required this.onRefresh});
  final Widget child;
  final Color color;
  final Future<void> Function() onRefresh;
  @override State<DxDuplexRefresh> createState() => _DxDuplexRefreshState();
}

class _DxDuplexRefreshState extends State<DxDuplexRefresh> with SingleTickerProviderStateMixin {
  static const _threshold = 68.0;
  final _pull = ValueNotifier<double>(0.0);
  late final AnimationController _snap = AnimationController(vsync: this, duration: const Duration(milliseconds: 280));
  late final Listenable _merged = Listenable.merge([_pull, _snap]);
  bool _armed = false, _busy = false;

  @override void dispose() { _pull.dispose(); _snap.dispose(); super.dispose(); }

  bool _onScroll(ScrollNotification n) {
    if (n.depth != 0) return false;
    final over = -n.metrics.pixels + n.metrics.minScrollExtent;
    if (n is ScrollUpdateNotification) {
      final next = over > 0 ? over : 0.0;
      if (_pull.value != next) _pull.value = next;
      if (n.dragDetails != null) {
        final armed = over >= _threshold;
        if (armed != _armed) { _armed = armed; if (armed) HapticFeedback.selectionClick(); }
      } else if (_armed && !_busy) { _release(); }
    } else if (n is ScrollEndNotification && _armed && !_busy) { _release(); }
    return false;
  }

  Future<void> _release() async {
    _armed = false; _busy = true; HapticFeedback.lightImpact(); _snap.forward(from: 0);
    try { await widget.onRefresh(); } finally { _busy = false; }
  }

  @override
  Widget build(BuildContext context) => Stack(children: [
        NotificationListener<ScrollNotification>(onNotification: _onScroll, child: widget.child),
        Positioned(
          top: 8, left: 0, right: 0,
          child: IgnorePointer(
            child: RepaintBoundary(
              child: AnimatedBuilder(
                animation: _merged,
                builder: (_, _) {
                  final pull = _pull.value, shown = (pull / 36.0).clamp(0.0, 1.0);
                  if (shown <= 0.01) return const SizedBox.shrink();
                  final spread = (pull / _threshold).clamp(0.0, 1.35) * (1.0 - (_snap.isAnimating || _busy ? DxM.spring.transform(_snap.value) : 0.0));
                  return Opacity(opacity: shown, child: Center(child: CustomPaint(size: const Size(48, 16), painter: _DuplexBarsPainter(widget.color, spread))));
                },
              ),
            ),
          ),
        ),
      ]);
}

class _DuplexBarsPainter extends CustomPainter {
  _DuplexBarsPainter(this.color, this.spread);
  final Color color;
  final double spread;
  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()..color = color..strokeWidth = 2.0..strokeCap = StrokeCap.round;
    final shift = spread * 10.0, half = size.width / 2;
    canvas.drawLine(Offset(half - 11 + shift, 5), Offset(half + 11 + shift, 5), p);
    canvas.drawLine(Offset(half - 11 - shift, 11), Offset(half + 11 - shift, 11), p);
  }
  @override bool shouldRepaint(covariant _DuplexBarsPainter old) => old.spread != spread || old.color != color;
}

class DxToastData {
  const DxToastData({required this.message, this.actionLabel, this.onAction, this.isError = false});
  final String message;
  final String? actionLabel;
  final VoidCallback? onAction;
  final bool isError;
}

class DxToast {
  static final notifier = ValueNotifier<DxToastData?>(null);
  static Timer? _timer;
  static void show(String message, {Duration hold = const Duration(milliseconds: 1650), String? actionLabel, VoidCallback? onAction, bool isError = false}) {
    _timer?.cancel();
    notifier.value = DxToastData(message: message, actionLabel: actionLabel, onAction: onAction, isError: isError);
    _timer = Timer(hold, () => notifier.value = null);
  }
  static void dismiss() { _timer?.cancel(); notifier.value = null; }
}

/// Zero-idle-cost toast overlay: unmounts completely when hidden.
class DxToastView extends StatefulWidget {
  const DxToastView({super.key, required this.colors, this.topOffset = 10});
  final DxColors colors;
  final double topOffset;
  @override State<DxToastView> createState() => _DxToastViewState();
}

class _DxToastViewState extends State<DxToastView> {
  DxToastData _last = const DxToastData(message: '');
  bool _mounted = false;

  @override
  void initState() {
    super.initState();
    final cur = DxToast.notifier.value;
    if (cur != null) { _last = cur; _mounted = true; }
    DxToast.notifier.addListener(_onToast);
  }

  void _onToast() {
    final data = DxToast.notifier.value;
    if (data != null) { setState(() { _last = data; _mounted = true; }); }
    else if (_mounted) { setState(() {}); }
  }

  @override void dispose() { DxToast.notifier.removeListener(_onToast); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final active = DxToast.notifier.value, open = active != null;
    if (!open && !_mounted) return const SizedBox.shrink();
    final data = active ?? _last, hasAction = open && data.actionLabel != null && data.onAction != null, c = widget.colors;
    return Positioned(
      top: MediaQuery.paddingOf(context).top + widget.topOffset, left: 24, right: 24,
      child: Align(
        alignment: Alignment.topCenter,
        child: IgnorePointer(
          ignoring: !hasAction,
          child: RepaintBoundary(
            child: AnimatedScale(
              duration: Duration(milliseconds: open ? 260 : 170), curve: open ? DxM.spring : Curves.easeIn, scale: open ? 1.0 : 0.86,
              child: AnimatedOpacity(
                duration: const Duration(milliseconds: 160), opacity: open ? 1.0 : 0.0,
                onEnd: () { if (DxToast.notifier.value == null && mounted && _mounted) setState(() => _mounted = false); },
                child: Container(
                  constraints: const BoxConstraints(minHeight: 42),
                  padding: EdgeInsets.fromLTRB(16, 10, hasAction ? 6 : 16, 10),
                  decoration: BoxDecoration(
                    color: c.focalBg, borderRadius: BorderRadius.circular(22),
                    boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.22), blurRadius: 18, offset: const Offset(0, 8))],
                  ),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: data.isError ? c.red : (hasAction ? c.accent : c.green), shape: BoxShape.circle)),
                    const SizedBox(width: 8),
                    Flexible(child: Text(data.message, maxLines: 2, overflow: TextOverflow.ellipsis, style: DxType.meta(c.focalInk, semi: true))),
                    if (data.actionLabel != null) ...[
                      const SizedBox(width: 10),
                      DxPress(
                        scale: 0.92,
                        onTap: () { final cb = data.onAction; DxToast.dismiss(); cb?.call(); },
                        child: Container(
                          height: 30, padding: const EdgeInsets.symmetric(horizontal: 12), alignment: Alignment.center,
                          decoration: BoxDecoration(color: c.focalInk, borderRadius: BorderRadius.circular(DxRadius.pill)),
                          child: Text(data.actionLabel!, style: DxType.meta(c.focalBg, semi: true)),
                        ),
                      ),
                    ],
                  ]),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
