import 'dart:async';
import 'dart:ui' show lerpDouble;

import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/i18n.dart';
import '../core/theme.dart';
import 'number_card.dart';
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

/// The card the splash flies in, and the sign-in page keeps on its stage: 字符鲨鱼 (2026-11-25; was 涂鸦), whose
/// shark is already swimming when the card lands.
const splashFace = CardFace(national: '4155550199', area: '415', skin: Skin.shark, name: 'OwnLine', days: 30);

/// Card width on the splash and the sign-in page (the same on both, so the card doesn't jump at the handoff).
double splashCardWidth(Size screen) => (screen.width * .66).clamp(220.0, 340.0);

/// Only the very first launch plays the whole opening (card + a code arriving); every later launch just pulls the
/// logo apart and opens straight onto the first screen (user 2026-11-25: the full story every time felt stiff).
class SplashPace {
  static const _key = 'splash_seen';
  static double factor = 1;

  /// True on the first launch on this phone.
  static bool full = true;

  static Future<void> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      full = prefs.getBool(_key) != true;
      factor = full ? 1.15 : 1.0;
    } catch (_) {}
  }

  static Future<void> markSeen() async {
    try {
      await (await SharedPreferences.getInstance()).setBool(_key, true);
    } catch (_) {}
  }
}

/// Takes over from Android's own launch screen without a seam: it starts as the very same logo, at the same size
/// and spot (the system draws the symbol ~90 dp wide, centred), then:
///  1. the logo's two strokes pull apart along the diagonal and slide away, leaving the paper;
///  2. the flat number card fades and scales in at center;
///  3. a verification code arrives: the note rises out from behind the card, then its digits land one by one.
/// Once the account has loaded, the card moves into the front number card (signed in), or onto the sign-in page.
class Splash extends StatefulWidget {
  const Splash({super.key, required this.ready, required this.onDone});
  final bool ready;
  final VoidCallback onDone;
  @override
  State<Splash> createState() => _SplashState();
}

class _SplashState extends State<Splash> with TickerProviderStateMixin {
  /// The timeline below is written in these milliseconds; [SplashPace] stretches or shortens the real duration.
  static const _introMs = 2050.0;

  /// Later launches: the logo parts (120–680 ms of the timeline) and that is all.
  static const _shortMs = 700.0;
  final bool _full = SplashPace.full;
  late final double _ms = _full ? _introMs : _shortMs;
  late final AnimationController _intro = AnimationController(vsync: this, duration: Duration(milliseconds: (_ms * SplashPace.factor).round()))
    ..addStatusListener((s) {
      if (s == AnimationStatus.completed) _maybeLeave();
    })
    ..addListener(_beats)
    ..forward();
  int _beat = 0;

  /// One soft thump as the card appears, then a tick for each digit of the code as it lands.
  void _beats() {
    if (!_full) return;
    final i = _intro.value * _ms;
    if (_beat == 0 && i >= 450) {
      _beat = 1;
      HapticFeedback.mediumImpact();
    }
    // Digits land between 1300 and 2000 ms: one tick per digit.
    while (_beat >= 1 && _beat <= _code.length && i >= 1300 + (_beat - 1) * (700 / _code.length)) {
      _beat++;
      HapticFeedback.selectionClick();
    }
  }
  late final AnimationController _out = AnimationController(vsync: this, duration: Duration(milliseconds: _full ? 760 : 420));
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
    unawaited(SplashPace.markSeen());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Baking only matters for the layered faces (a no-op for the shark, which draws live); kept so a swap back works.
    unawaited(prebakeCard(splashFace, splashCardWidth(MediaQuery.sizeOf(context))));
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
      final t = _full ? Handoff.target?.call() : null;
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
    final cardW = splashCardWidth(size);
    final rest = Rect.fromCenter(center: size.center(Offset(0, -size.height * .03)), width: cardW, height: cardW / 1.586);
    return IgnorePointer(
      ignoring: _out.isAnimating || _out.isCompleted,
      child: RepaintBoundary(
        child: AnimatedBuilder(
          animation: Listenable.merge([_intro, _out]),
          builder: (context, _) {
            final i = _intro.value * _ms; // ms into the intro
            final o = _out.value;
            // 1. The logo's strokes part and slide away, uncovering the paper.
            final open = _seg(i, 120, 680, const Cubic(.7, 0, .2, 1));
            // 2. The flat number card fades and scales gently into place at center.
            final cardIn = _full ? _seg(i, 450, 750, Curves.easeOutCubic) : 0.0;
            final stageFade = 1 - (_full ? _seg(o, .05, .6) : _seg(o, 0, 1, Curves.easeOut));
            final move = M.spring.transform(_seg(o, 0, .82, Curves.linear));
            final to = _to;
            final cardRect = to == null ? rest : Rect.lerp(rest, to, move)!;
            final cardFade = cardIn * (to == null ? 1 - _seg(o, 0, .5) : 1 - _seg(o, .62, .95));
            final cardScale = .94 + .06 * cardIn + (to == null ? .04 * _seg(o, 0, .6) : 0);
            // 3. A code arrives: the note rises out from behind the card, then its digits land one by one.
            final noteIn = _full ? _seg(i, 900, 1350, Curves.easeOutCubic) : 0.0;
            final noteFade = noteIn * (1 - _seg(o, 0, .35));
            final noteTop = lerpDouble(rest.center.dy - 30, top + 14, noteIn)!;

            return Stack(children: [
              Positioned.fill(child: Opacity(opacity: stageFade, child: CustomPaint(painter: _StagePainter(open: open, logo: _logo)))),
              if (cardFade > 0)
                Positioned.fromRect(
                  rect: cardRect,
                  child: Opacity(
                    opacity: cardFade.clamp(0.0, 1.0),
                    child: Transform.scale(
                      scale: cardScale,
                      child: FittedBox(child: NumberCard(width: cardW, face: splashFace)),
                    ),
                  ),
                ),
              if (noteFade > 0)
                Positioned(
                  left: 20,
                  right: 20,
                  top: noteTop,
                  child: Opacity(
                    opacity: noteFade.clamp(0.0, 1.0),
                    child: Transform.scale(scale: .9 + .1 * noteIn, child: _CodeNote(code: _code, typed: _seg(i, 1300, 2000, Curves.linear))),
                  ),
                ),
            ]);
          },
        ),
      ),
    );
  }
}

/// Paper with the logo; its two strokes pull apart along the diagonal and slide off, leaving the paper.
class _StagePainter extends CustomPainter {
  _StagePainter({required this.open, required this.logo});
  final double open, logo;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = C.bg);
    final u = logo / 256;
    final origin = size.center(Offset.zero) - Offset(logo / 2, logo / 2);
    final cornerL = origin + Offset(49 * u, 205 * u), cornerR = origin + Offset(207 * u, 49 * u);
    // Each stroke grows a little about its outer corner and slides out along the diagonal, off the screen.
    final s = 1 + 1.2 * open;
    final d = size.longestSide * .75 * open;
    final ink = Paint()..color = LogoPainter.ink.withValues(alpha: 1 - Curves.easeIn.transform(open));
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

  @override
  bool shouldRepaint(_StagePainter o) => o.open != open || o.logo != logo;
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
