import 'dart:ui' show lerpDouble;

import 'package:material_ui/material_ui.dart';

import '../core/i18n.dart';
import '../core/theme.dart';
import 'paint/logo.dart';

/// How the splash hands over to the first screen. The first screen registers where its main object sits
/// ([target]: the front number card in the inbox, the small logo on the sign-in page); the splash card travels there
/// and becomes it. Everything else on that screen waits for [landed] and then settles in ([Arrive]).
class Handoff {
  static Rect? Function()? target;

  /// Heavy first-screen work to finish before the card moves (baking the front card's art), so the move itself
  /// gets every frame instead of stalling halfway.
  static Future<void> Function()? prepare;
  static final landed = ValueNotifier<bool>(false);

  /// True while the moving card stands in for the [target]; the target hides itself so it is not seen twice.
  static final covering = ValueNotifier<bool>(true);

  /// Global rect of the widget behind [key], once it is laid out.
  static Rect? rectOf(GlobalKey key) {
    final box = key.currentContext?.findRenderObject();
    if (box is! RenderBox || !box.hasSize || !box.attached) return null;
    return box.localToGlobal(Offset.zero) & box.size;
  }
}

/// Takes over from Android's own launch screen without a seam: it starts as the very same logo, at the same size
/// and spot (the system draws the symbol ~90 dp wide, centred), then opens (2026-11-23 rework, after the user's
/// reference keyframes):
///  1. the logo's two strokes pull apart along the diagonal — the L to the lower left, the hook to the upper right —
///     and the dark stage between their inner corners opens with them until it fills the screen;
///  2. inside, a tunnel of stacked, slightly turned squares, and the eSIM card flies in tilted and settles;
///  3. a verification code arrives (the one thing the app is for), its digits landing one by one.
/// Once the account has loaded, the card moves into the front number card (signed in), or the stage fades onto the
/// sign-in page.
class Splash extends StatefulWidget {
  const Splash({super.key, required this.ready, required this.onDone});
  final bool ready;
  final VoidCallback onDone;
  @override
  State<Splash> createState() => _SplashState();
}

class _SplashState extends State<Splash> with TickerProviderStateMixin {
  static const _introMs = 2100.0;
  late final AnimationController _intro = AnimationController(vsync: this, duration: Duration(milliseconds: _introMs.round()))
    ..addStatusListener((s) {
      if (s == AnimationStatus.completed) _maybeLeave();
    })
    ..forward();
  late final AnimationController _out = AnimationController(vsync: this, duration: const Duration(milliseconds: 760));
  Rect? _to;
  bool _leaving = false;
  Future<void>? _prep;

  /// Logo canvas size whose symbol (158/256 of it, ~90 dp) matches the system launch icon
  /// (`ic_launcher_foreground`: the symbol spans 34 of the 108 units, drawn ~2.65 dp per unit).
  static const _logo = 146.0;

  static const _code = '528731';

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
    if (!widget.ready) return;
    // The first screen lays out under the stage and bakes its card art while the intro still plays.
    _prep ??= Future(() async {
      await WidgetsBinding.instance.endOfFrame;
      try {
        await Handoff.prepare?.call().timeout(const Duration(milliseconds: 1500));
      } catch (_) {}
    });
    if (_leaving || !_intro.isCompleted) return;
    _leaving = true;
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      await _prep;
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted || _out.isAnimating || _out.isCompleted) return;
      final t = Handoff.target?.call();
      final card = t != null && !t.isEmpty && (t.width / t.height - 1).abs() > .2;
      setState(() => _to = card ? t : null);
      if (_to == null) Handoff.covering.value = false; // nothing for the card to stand in for
      Handoff.landed.value = true;
      _out.addListener(() {
        // The card has arrived and starts dissolving: show the real one under it.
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
    _intro.dispose();
    _out.dispose();
    super.dispose();
  }

  static double _seg(double v, double a, double b, [Curve c = M.ease]) => c.transform(((v - a) / (b - a)).clamp(0.0, 1.0));

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final top = MediaQuery.paddingOf(context).top;
    final cardW = (size.width * .66).clamp(220.0, 340.0);
    final rest = Rect.fromCenter(center: size.center(Offset(0, -size.height * .03)), width: cardW, height: cardW / 1.586);
    return IgnorePointer(
      ignoring: _out.isAnimating || _out.isCompleted,
      child: RepaintBoundary(
        child: AnimatedBuilder(
          animation: Listenable.merge([_intro, _out]),
          builder: (context, _) {
            final i = _intro.value * _introMs; // ms into the intro
            final o = _out.value;
            final open = _seg(i, 120, 760, const Cubic(.7, 0, .2, 1));
            final stageFade = 1 - _seg(o, .05, .6);
            // The card flies in from deep in the tunnel, turned and tilted back, and settles at a slight angle.
            final fly = _seg(i, 520, 1250, M.spring);
            final cardIn = _seg(i, 520, 820);
            final move = M.spring.transform(_seg(o, 0, .82, Curves.linear));
            final to = _to;
            final cardRect = to == null ? rest : Rect.lerp(rest, to, move)!;
            final settle = to == null ? 0.0 : move;
            final zTurn = (-.62 + .5 * fly) * (1 - settle);
            final xTilt = (.9 - .78 * fly) * (1 - settle);
            final scale = (.38 + .62 * fly) * (to == null ? 1 + .06 * _seg(o, 0, .6) : 1);
            final cardFade = to == null ? cardIn * (1 - _seg(o, 0, .5)) : cardIn * (1 - _seg(o, .62, .95));
            final noteIn = _seg(i, 1180, 1560, M.spring);
            final noteFade = noteIn * (1 - _seg(o, 0, .35));
            return Stack(children: [
              Positioned.fill(
                child: Opacity(
                  opacity: stageFade,
                  child: CustomPaint(painter: _StagePainter(open: open, spin: _intro.value + o * .3, logo: _logo)),
                ),
              ),
              if (cardFade > 0)
                Positioned.fromRect(
                  rect: cardRect,
                  child: Opacity(
                    opacity: cardFade.clamp(0.0, 1.0),
                    child: Transform(
                      alignment: Alignment.center,
                      transform: Matrix4.identity()
                        ..setEntry(3, 2, .0011)
                        ..rotateX(xTilt)
                        ..rotateZ(zTurn)
                        ..scaleByDouble(scale, scale, 1, 1),
                      child: _EsimCard(radius: lerpDouble(cardW * .07, 24, settle)!),
                    ),
                  ),
                ),
              if (noteFade > 0)
                Positioned(
                  left: 20,
                  right: 20,
                  top: top + 14 - (1 - noteIn) * 40,
                  child: Opacity(opacity: noteFade.clamp(0.0, 1.0), child: _CodeNote(code: _code, typed: _seg(i, 1300, 1900, Curves.linear))),
                ),
            ]);
          },
        ),
      ),
    );
  }
}

/// Paper with the logo; its two strokes pull apart diagonally and the dark stage between their inner corners opens
/// with them, holding a tunnel of stacked squares that turn a little further each layer.
class _StagePainter extends CustomPainter {
  _StagePainter({required this.open, required this.spin, required this.logo});
  final double open, spin, logo;

  static const _stage = Color(0xFF0B0B0D);

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = C.bg);
    final u = logo / 256;
    final origin = size.center(Offset.zero) - Offset(logo / 2, logo / 2);
    // Each stroke scales about its outer corner and slides out along the diagonal, far enough that the stage
    // between the inner corners covers the screen.
    final cornerL = origin + Offset(49 * u, 205 * u), cornerR = origin + Offset(207 * u, 49 * u);
    final s = 1 + 2.2 * open;
    const margin = 80.0;
    final need = [
      cornerL.dx + s * 45 * u + margin, // inner edge of the L past the left side
      size.height + margin - cornerL.dy + s * 44 * u, // and past the bottom
      size.width + margin - cornerR.dx + s * 44 * u, // the hook past the right side
      cornerR.dy + s * 44 * u + margin, // and past the top
    ].reduce((a, b) => a > b ? a : b);
    final d = need * open;
    Offset mapL(Offset p) => cornerL + (p - cornerL) * s + Offset(-d, d);
    Offset mapR(Offset p) => cornerR + (p - cornerR) * s + Offset(d, -d);
    final innerL = mapL(origin + Offset(94 * u, 161 * u));
    final innerR = mapR(origin + Offset(163 * u, 93 * u));
    final stage = Rect.fromLTRB(innerL.dx, innerR.dy, innerR.dx, innerL.dy);

    if (open > 0) {
      final rr = RRect.fromRectAndRadius(stage, Radius.circular((14 * u * s).clamp(0.0, 40.0)));
      canvas.save();
      canvas.clipRRect(rr);
      canvas.drawRect(stage, Paint()..color = _stage.withValues(alpha: (open * 6).clamp(0.0, 1.0)));
      _tunnel(canvas, size, (open * 2.5).clamp(0.0, 1.0));
      canvas.restore();
    }

    final ink = Paint()..color = LogoPainter.ink;
    void stroke(Path p, Offset corner, Offset slide) {
      canvas.save();
      canvas.translate(corner.dx + slide.dx, corner.dy + slide.dy);
      canvas.scale(s);
      canvas.translate(-corner.dx + origin.dx, -corner.dy + origin.dy);
      canvas.drawPath(p, ink);
      canvas.restore();
    }

    stroke(LogoPainter.left(u), cornerL, Offset(-d, d));
    stroke(LogoPainter.right(u), cornerR, Offset(d, -d));
  }

  /// Rounded squares from beyond the screen edge down to about the card's size, each turned a little more and lit
  /// along one edge, so the layers read as steps going into the screen.
  void _tunnel(Canvas canvas, Size size, double reveal) {
    if (reveal <= 0) return;
    final c = size.center(Offset(0, -size.height * .03));
    const layers = 11;
    var side = size.longestSide * 1.25;
    for (var k = 0; k < layers; k++) {
      final f = k / (layers - 1);
      canvas.save();
      canvas.translate(c.dx, c.dy);
      canvas.rotate(.12 * k + .22 * spin);
      final rect = Rect.fromCenter(center: Offset.zero, width: side, height: side);
      final rr = RRect.fromRectAndRadius(rect, Radius.circular(side * .12));
      canvas.drawRRect(rr, Paint()..color = Color.lerp(const Color(0xFF111114), const Color(0xFF1E1E23), f)!.withValues(alpha: reveal));
      canvas.drawRRect(
        rr,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.2
          ..shader = LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color.fromRGBO(255, 255, 255, .16 * reveal), Color.fromRGBO(255, 255, 255, .02 * reveal)],
          ).createShader(rect),
      );
      canvas.restore();
      side *= .8;
    }
  }

  @override
  bool shouldRepaint(_StagePainter o) => o.open != open || o.spin != spin || o.logo != logo;
}

/// The eSIM card as it flies in: brand gradient, chip, symbol and an eSIM mark.
class _EsimCard extends StatelessWidget {
  const _EsimCard({required this.radius});
  final double radius;
  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
        final w = box.maxWidth;
        return DecoratedBox(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(radius),
            gradient: const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFF2B5BFF), Color(0xFF7B4DFF), Color(0xFFFF3EA5)],
              stops: [0, .5, 1],
            ),
            boxShadow: const [BoxShadow(color: Color(0x66000000), blurRadius: 40, offset: Offset(0, 24))],
          ),
          child: Padding(
            padding: EdgeInsets.all(w * .07),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Logo(size: w * .13, mono: true),
                const Spacer(),
                Text('eSIM', style: ts(w * .06, w: FontWeight.w800, c: Colors.white, ls: .5)),
              ]),
              const Spacer(),
              Container(
                width: w * .15,
                height: w * .115,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(w * .022),
                  gradient: const LinearGradient(colors: [Color(0xFFF3DFA2), Color(0xFFC9A75A)], begin: Alignment.topLeft, end: Alignment.bottomRight),
                ),
              ),
              SizedBox(height: w * .05),
              Text('+1  •••  •••  0423', style: ts(w * .058, w: FontWeight.w700, c: const Color(0xE6FFFFFF), f: F.mono)),
            ]),
          ),
        );
      });
}

/// A verification code landing on the phone: a notification drops in and its digits arrive one by one.
class _CodeNote extends StatelessWidget {
  const _CodeNote({required this.code, required this.typed});
  final String code;
  final double typed;
  @override
  Widget build(BuildContext context) {
    final shown = (typed * code.length).floor().clamp(0, code.length);
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 12, 16, 12),
      decoration: BoxDecoration(color: const Color(0xF2232327), borderRadius: BorderRadius.circular(22), border: Border.all(color: const Color(0x1AFFFFFF))),
      child: Row(children: [
        Container(
          width: 34,
          height: 34,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: C.live, borderRadius: BorderRadius.circular(11)),
          child: const Icon(Icons.sms_rounded, size: 18, color: Color(0xFF0B0B0D)),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text(L('收到验证码', 'Code received'), style: ts(12.5, w: FontWeight.w700, c: const Color(0x99FFFFFF))),
            const SizedBox(height: 2),
            Row(children: [
              for (var k = 0; k < code.length; k++) ...[
                if (k == 3) const SizedBox(width: 8),
                Text(k < shown ? code[k] : '•', style: ts(19, w: FontWeight.w800, c: k < shown ? Colors.white : const Color(0x33FFFFFF), f: F.mono, ls: 1)),
              ],
            ]),
          ]),
        ),
      ]),
    );
  }
}

/// Holds a part of the first screen back until the splash has landed, then lets it rise into place, [order] steps
/// after the card. Anything built after that (sign-in, sign-out, a later rebuild) simply shows.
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
