import 'dart:ui' show lerpDouble;

import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import 'paint/logo.dart';

/// How the splash hands over to the first screen. The first screen registers where its main object sits
/// ([target]: the front number card in the inbox, the small logo on the sign-in page); the splash tile travels there
/// and becomes it. Everything else on that screen waits for [landed] and then settles in ([Arrive]).
class Handoff {
  static Rect? Function()? target;

  /// Heavy first-screen work to finish before the tile moves (baking the front card's art), so the move itself
  /// gets every frame instead of stalling halfway.
  static Future<void> Function()? prepare;
  static final landed = ValueNotifier<bool>(false);

  /// True while the moving tile stands in for the [target]; the target hides itself so it is not seen twice.
  static final covering = ValueNotifier<bool>(true);

  /// Global rect of the widget behind [key], once it is laid out.
  static Rect? rectOf(GlobalKey key) {
    final box = key.currentContext?.findRenderObject();
    if (box is! RenderBox || !box.hasSize || !box.attached) return null;
    return box.localToGlobal(Offset.zero) & box.size;
  }
}

/// Takes over from Android's own launch screen without a seam: it starts as the very same logo, at the same size
/// and spot (measured: the system draws the tile ~130 dp wide, centred on the screen), so nothing is drawn twice.
/// As soon as the account has loaded, the tile moves into the first screen instead of performing on its own:
/// it grows into the front number card (signed in) or shrinks into the sign-in page's logo.
/// (Before 2026-11-23 it replayed a logo animation after the system one, which read as two unrelated intros.)
class Splash extends StatefulWidget {
  const Splash({super.key, required this.ready, required this.onDone});
  final bool ready;
  final VoidCallback onDone;
  @override
  State<Splash> createState() => _SplashState();
}

class _SplashState extends State<Splash> with SingleTickerProviderStateMixin {
  late final AnimationController _out = AnimationController(vsync: this, duration: const Duration(milliseconds: 760));
  Rect? _to;
  bool _leaving = false;

  /// Logo canvas size whose tile (56/64 of it) matches the system launch icon.
  static const _logo = 148.0;

  @override
  void initState() {
    super.initState();
    _maybeLeave();
  }

  @override
  void didUpdateWidget(Splash old) {
    super.didUpdateWidget(old);
    _maybeLeave();
  }

  void _maybeLeave() {
    if (_leaving || !widget.ready) return;
    _leaving = true;
    // Let the first screen lay out and finish its heavy work while the logo still stands, then read where its
    // card or logo is and move.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      try {
        await Handoff.prepare?.call().timeout(const Duration(milliseconds: 1500));
      } catch (_) {}
      await WidgetsBinding.instance.endOfFrame;
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted || _out.isAnimating || _out.isCompleted) return;
      final t = Handoff.target?.call();
      setState(() => _to = t != null && !t.isEmpty ? t : null);
      if (_to == null) Handoff.covering.value = false; // nothing to stand in for
      Handoff.landed.value = true;
      _out.addListener(() {
        // The tile has arrived and starts dissolving: show the real card under it.
        if (_out.value >= .62 && Handoff.covering.value) Handoff.covering.value = false;
      });
      _out.forward().whenComplete(() {
        Handoff.covering.value = false;
        widget.onDone();
      });
    });
  }

  @override
  void dispose() {
    _out.dispose();
    super.dispose();
  }

  double _seg(double v, double a, double b, [Curve c = M.ease]) => c.transform(((v - a) / (b - a)).clamp(0.0, 1.0));

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final from = Rect.fromCenter(center: size.center(Offset.zero), width: _logo, height: _logo);
    return IgnorePointer(
      ignoring: _out.isAnimating || _out.isCompleted,
      child: AnimatedBuilder(
        animation: _out,
        builder: (context, _) {
          final o = _out.value;
          final to = _to;
          // The page shows through as the tile starts moving; the tile itself fades only once it has arrived.
          final bg = 1 - _seg(o, .05, .6);
          final move = M.spring.transform(_seg(o, 0, .82, Curves.linear));
          final tileFade = to == null ? 1 - _seg(o, 0, .7) : 1 - _seg(o, .62, .95);
          final toCard = to != null && (to.width / to.height - 1).abs() > .2;
          // A card target is the tile's filled area, so aim the tile (not its padded canvas) at it.
          final start = toCard ? from.deflate(_logo * 4 / 64) : from;
          final rect = to == null
              ? from.shift(Offset(0, -size.height * .25 * _seg(o, 0, 1))) // nothing to land on: lift away
              : Rect.lerp(start, to, move)!;
          return Stack(children: [
            Positioned.fill(child: ColoredBox(color: C.bg.withValues(alpha: bg))),
            Positioned.fromRect(
              rect: rect,
              child: Opacity(
                opacity: tileFade.clamp(0.0, 1.0),
                child: toCard ? _cardMorph(_seg(o, 0, .35), lerpDouble(_logo * 11 / 64, 24, move)!) : CustomPaint(painter: LogoPainter()),
              ),
            ),
          ]);
        },
      ),
    );
  }

  /// The SIM tile stretching into a card: the tile's blue fill keeps its gradient, the ring and dot fade as it grows.
  Widget _cardMorph(double glyphOut, double radius) => DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(radius),
          gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [C.blueLight, C.blueDeep]),
        ),
        child: Opacity(
          opacity: 1 - glyphOut,
          child: Center(child: AspectRatio(aspectRatio: 1, child: CustomPaint(painter: LogoPainter(tile: 0)))),
        ),
      );
}

/// Holds a part of the first screen back until the splash has landed, then lets it rise into place, [order] steps
/// after the tile. Anything built after that (sign-in, sign-out, a later rebuild) simply shows.
class Arrive extends StatefulWidget {
  const Arrive({super.key, required this.order, required this.child, this.from = 18});
  final int order;
  final double from;
  final Widget child;
  @override
  State<Arrive> createState() => _ArriveState();
}

class _ArriveState extends State<Arrive> {
  late final bool _already = Handoff.landed.value;

  @override
  Widget build(BuildContext context) {
    if (_already) return widget.child;
    final ms = 520 + widget.order * 90;
    return ValueListenableBuilder<bool>(
      valueListenable: Handoff.landed,
      builder: (_, landed, child) => landed
          ? TweenAnimationBuilder<double>(
              tween: Tween(begin: 0, end: 1),
              duration: Duration(milliseconds: ms),
              curve: Interval((.25 + widget.order * 90 / ms).clamp(0.0, .9), 1, curve: M.spring),
              builder: (_, v, child) => Opacity(opacity: v.clamp(0.0, 1.0), child: Transform.translate(offset: Offset(0, (1 - v) * widget.from), child: child)),
              child: child,
            )
          : Opacity(opacity: 0, child: child),
      child: widget.child,
    );
  }
}
