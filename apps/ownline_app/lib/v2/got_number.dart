import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/digest.dart';
import '../core/i18n.dart';
import '../ui/paint/logo.dart';
import 'copy_number.dart';
import 'kit.dart';
import 'lab.dart';
import 'tokens.dart';

/// "Your number is here" — the app's second peak moment. Two versions are kept, switched in 细节实验室, until the
/// team votes (user 2026-11-24):
///  0 打印: the number prints out of a slot as a receipt;
///  1 开卡包: a sealed paper envelope; tear the strip along the perforation and the number slides out.
/// Either way the one button afterwards copies the number and goes back to the inbox to wait for the code.
Future<void> showGotNumber(BuildContext context, {required String e164, required String detail}) =>
    Navigator.of(context).push(PageRouteBuilder<void>(
      transitionDuration: Mo.base,
      reverseTransitionDuration: Mo.base,
      pageBuilder: (_, _, _) => _GotNumber(e164: e164, detail: detail, style: Lab.gotStyle.value),
      transitionsBuilder: (_, a, _, child) => FadeTransition(opacity: CurvedAnimation(parent: a, curve: Mo.out), child: child),
    ));

class _GotNumber extends StatefulWidget {
  const _GotNumber({required this.e164, required this.detail, required this.style});
  final String e164, detail;
  final int style;
  @override
  State<_GotNumber> createState() => _GotNumberState();
}

class _GotNumberState extends State<_GotNumber> {
  bool _done = false;

  void _copyAndGo() {
    Clipboard.setData(ClipboardData(text: widget.e164));
    Hx.copy();
    CopyNumber.markCopied(widget.e164);
    Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    return Scaffold(
      backgroundColor: V.bg,
      body: Stack(children: [
        Positioned.fill(
          child: widget.style == 0
              ? _Printed(e164: widget.e164, detail: widget.detail, onDone: () => setState(() => _done = true))
              : _Envelope(e164: widget.e164, detail: widget.detail, onDone: () => setState(() => _done = true)),
        ),
        Positioned(
          left: S.side,
          right: S.side,
          bottom: pad.bottom + S.x6,
          child: IgnorePointer(
            ignoring: !_done,
            child: AnimatedOpacity(
              opacity: _done ? 1 : 0,
              duration: Mo.accent,
              curve: Mo.out,
              child: AnimatedSlide(
                offset: _done ? Offset.zero : const Offset(0, .3),
                duration: Mo.accent,
                curve: Mo.out,
                child: PrimaryButton(L('复制号码，去注册', 'Copy the number'), onTap: _copyAndGo),
              ),
            ),
          ),
        ),
      ]),
    );
  }
}

String _pretty(String e164) => e164.startsWith('+1') && e164.length == 12 ? '+1 ${e164.substring(2, 5)} ${e164.substring(5, 8)} ${e164.substring(8)}' : e164;

// ----------------------------------------------------------------------------------------------- 0 打印

class _Printed extends StatefulWidget {
  const _Printed({required this.e164, required this.detail, required this.onDone});
  final String e164, detail;
  final VoidCallback onDone;
  @override
  State<_Printed> createState() => _PrintedState();
}

class _PrintedState extends State<_Printed> with SingleTickerProviderStateMixin {
  static const _ticks = [.3, .42, .54, .66, .78];
  int _tick = 0;
  late final AnimationController _c = AnimationController(vsync: this, duration: Mo.ritual * 1.3)
    ..addListener(() {
      while (_tick < _ticks.length && _c.value >= _ticks[_tick]) {
        _tick++;
        HapticFeedback.selectionClick();
      }
    })
    ..addStatusListener((s) {
      if (s == AnimationStatus.completed) {
        Hx.arrive();
        widget.onDone();
      }
    });

  @override
  void initState() {
    super.initState();
    Future.delayed(const Duration(milliseconds: 300), () {
      if (mounted) _c.forward();
    });
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top + S.x12;
    return Stack(children: [
      Positioned(
        left: S.side + 4,
        right: S.side + 4,
        top: top + 6,
        bottom: 0,
        child: ClipRect(
          child: Align(
            alignment: Alignment.topCenter,
            child: AnimatedBuilder(
              animation: _c,
              builder: (_, child) {
                final t = const Interval(.15, 1, curve: Cubic(.25, .1, .25, 1)).transform(_c.value);
                return FractionalTranslation(translation: Offset(0, -(1 - t)), child: child);
              },
              child: ClipPath(
                clipper: _Zigzag(),
                child: Container(
                  width: double.infinity,
                  color: V.surface,
                  padding: const EdgeInsets.fromLTRB(S.x6, S.x6, S.x6, S.x8),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                    Row(children: [
                      CustomPaint(size: const Size.square(22), painter: LogoPainter()),
                      const Spacer(),
                      Text(L('收码回执', 'Number receipt'), style: T.cap.c(V.ink3)),
                    ]),
                    const SizedBox(height: S.x4),
                    const _Dashes(),
                    const SizedBox(height: S.x6),
                    Text(_pretty(widget.e164), style: T.title),
                    const SizedBox(height: S.x1),
                    Row(children: [const Dot(V.green), const SizedBox(width: S.x2), Text(widget.detail, style: T.cap)]),
                    const SizedBox(height: S.x6),
                    const _Dashes(),
                    const SizedBox(height: S.x4),
                    Center(child: Text('OWNLINE · ${fullDate(DateTime.now())}', style: T.cap.c(V.ink3))),
                  ]),
                ),
              ),
            ),
          ),
        ),
      ),
      Positioned(
        left: S.x3,
        right: S.x3,
        top: top,
        height: 12,
        child: Container(decoration: BoxDecoration(color: V.ink, borderRadius: BorderRadius.circular(R.full))),
      ),
    ]);
  }
}

class _Dashes extends StatelessWidget {
  const _Dashes();
  @override
  Widget build(BuildContext context) => CustomPaint(size: const Size(double.infinity, 1), painter: _DashPainter(V.rule));
}

class _DashPainter extends CustomPainter {
  _DashPainter(this.color);
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()
      ..color = color
      ..strokeWidth = 1;
    for (var x = 0.0; x < size.width; x += 7) {
      canvas.drawLine(Offset(x, size.height / 2), Offset(x + 3.5, size.height / 2), p);
    }
  }

  @override
  bool shouldRepaint(_DashPainter o) => o.color != color;
}

class _Zigzag extends CustomClipper<Path> {
  @override
  Path getClip(Size size) {
    const w = 10.0, h = 6.0;
    final p = Path()
      ..moveTo(0, 0)
      ..lineTo(size.width, 0)
      ..lineTo(size.width, size.height - h);
    var x = size.width;
    var down = true;
    while (x > 0) {
      x -= w / 2;
      p.lineTo(x.clamp(0.0, size.width), down ? size.height : size.height - h);
      down = !down;
    }
    return p..close();
  }

  @override
  bool shouldReclip(_Zigzag o) => false;
}

// ----------------------------------------------------------------------------------------------- 1 开卡包

/// A sealed paper envelope. Tearing the strip follows the finger along the perforation (a soft tick every tenth);
/// let go past half and the strip comes off, the slip with the number slides up out of the envelope, the envelope
/// falls away. Quiet guidance: if nothing happens for a moment, the corner tab of the strip lifts once — no words.
class _Envelope extends StatefulWidget {
  const _Envelope({required this.e164, required this.detail, required this.onDone});
  final String e164, detail;
  final VoidCallback onDone;
  @override
  State<_Envelope> createState() => _EnvelopeState();
}

class _EnvelopeState extends State<_Envelope> with TickerProviderStateMixin {
  double _tear = 0;
  int _tenth = 0;
  bool _opened = false;
  late final AnimationController _settle = AnimationController(vsync: this, duration: Mo.base);
  late final AnimationController _open = AnimationController(vsync: this, duration: const Duration(milliseconds: 1500))
    ..addStatusListener((s) {
      if (s == AnimationStatus.completed) widget.onDone();
    });
  late final AnimationController _nudge = AnimationController(vsync: this, duration: const Duration(milliseconds: 700));
  int _nudges = 0;
  bool _touched = false;

  @override
  void initState() {
    super.initState();
    _scheduleNudge(const Duration(milliseconds: 1400));
  }

  void _scheduleNudge(Duration after) {
    Future.delayed(after, () {
      if (!mounted || _touched || _nudges >= 2) return;
      _nudges++;
      _nudge.forward(from: 0);
      _scheduleNudge(const Duration(milliseconds: 3500));
    });
  }

  @override
  void dispose() {
    _settle.dispose();
    _open.dispose();
    _nudge.dispose();
    super.dispose();
  }

  void _drag(DragUpdateDetails d, double w) {
    if (_opened) return;
    _touched = true;
    final v = (_tear + d.delta.dx / (w * .9)).clamp(0.0, 1.0);
    final tenth = (v * 10).floor();
    if (tenth > _tenth) HapticFeedback.selectionClick();
    _tenth = math.max(_tenth, tenth);
    setState(() => _tear = v);
  }

  void _release() {
    if (_opened) return;
    if (_tear > .5) {
      _opened = true;
      final from = _tear;
      _settle
        ..value = 0
        ..addListener(() => setState(() => _tear = from + (1 - from) * Mo.out.transform(_settle.value)));
      _settle.forward().whenComplete(() {
        Hx.snap();
        _open.forward();
        Future.delayed(const Duration(milliseconds: 900), Hx.arrive);
      });
    } else {
      final from = _tear;
      final back = AnimationController(vsync: this, duration: Mo.base);
      back.addListener(() => setState(() => _tear = from * (1 - Mo.spring.transform(back.value))));
      back.forward().whenComplete(back.dispose);
      _tenth = 0;
    }
  }

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final w = math.min(size.width - S.side * 2, 360.0);
    final h = w * .64;
    const strip = 34.0;
    return Center(
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () {
          if (!_opened) _nudge.forward(from: 0); // a tap is answered with the same hint
        },
        onHorizontalDragUpdate: (d) => _drag(d, w),
        onHorizontalDragEnd: (_) => _release(),
        child: AnimatedBuilder(
          animation: Listenable.merge([_open, _nudge]),
          builder: (_, _) {
            final o = _open.value;
            final fly = const Interval(0, .3, curve: Curves.easeIn).transform(o);
            final rise = const Interval(.2, .75, curve: Cubic(.2, 1.1, .4, 1)).transform(o);
            final drop = const Interval(.6, 1, curve: Curves.easeIn).transform(o);
            final nudge = math.sin(math.pi * _nudge.value) * (_nudge.isAnimating ? 1 : 0);
            return SizedBox(
              width: w,
              height: h + h * .8,
              child: Stack(clipBehavior: Clip.none, alignment: Alignment.bottomCenter, children: [
                // The slip with the number, inside the envelope until it rises out of the torn top.
                Positioned(
                  left: S.x3,
                  right: S.x3,
                  bottom: S.x3 + rise * h * .78 - drop * 0,
                  height: h - strip - S.x2,
                  child: ClipRect(
                    clipper: _AboveBottom(rise > 0 ? 9999 : 0),
                    child: Container(
                      padding: const EdgeInsets.all(S.x4),
                      decoration: BoxDecoration(color: V.surface, borderRadius: BorderRadius.circular(R.sm)),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Row(children: [
                          CustomPaint(size: const Size.square(18), painter: LogoPainter()),
                          const Spacer(),
                          Text(L('你的号码', 'Your number'), style: T.cap.c(V.ink3)),
                        ]),
                        const Spacer(),
                        FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(_pretty(widget.e164), style: T.title)),
                        const SizedBox(height: S.x1),
                        Row(children: [const Dot(V.green), const SizedBox(width: S.x2), Text(widget.detail, style: T.cap)]),
                      ]),
                    ),
                  ),
                ),
                // The envelope body (drawn over the slip's lower part), falling away at the end.
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: -drop * size.height * .6,
                  height: h - strip,
                  child: Opacity(
                    opacity: (1 - drop).clamp(0.0, 1.0),
                    child: Container(
                      decoration: const BoxDecoration(
                        color: V.envelope,
                        borderRadius: BorderRadius.vertical(bottom: Radius.circular(R.md)),
                      ),
                      child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                        Opacity(opacity: .55, child: CustomPaint(size: const Size.square(30), painter: LogoPainter())),
                        const SizedBox(height: S.x2),
                        Text('OWNLINE', style: T.cap.copyWith(letterSpacing: 4, color: V.ink3)),
                        const SizedBox(height: S.x1),
                        Text(widget.detail, style: T.cap.c(V.ink3)),
                      ]),
                    ),
                  ),
                ),
                // The tear strip: the part already torn lifts and curls with the finger; the rest stays sealed.
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: h - strip - drop * size.height * .6,
                  height: strip,
                  child: Opacity(
                    opacity: (1 - drop).clamp(0.0, 1.0),
                    child: LayoutBuilder(builder: (_, box) {
                      final cut = box.maxWidth * _tear;
                      return Stack(clipBehavior: Clip.none, children: [
                        // Still sealed.
                        Positioned(
                          left: cut,
                          right: 0,
                          top: 0,
                          bottom: 0,
                          child: Container(
                            decoration: BoxDecoration(
                              color: V.envelopeStrip,
                              borderRadius: BorderRadius.only(topRight: const Radius.circular(R.md), topLeft: Radius.circular(cut < 1 ? R.md : 0)),
                            ),
                            child: Align(alignment: Alignment.bottomCenter, child: _Perforation(width: box.maxWidth - cut)),
                          ),
                        ),
                        // Torn off: lifts with the tear, then flies.
                        if (cut > 0 || nudge > 0)
                          Positioned(
                            left: 0,
                            top: 0,
                            width: math.max(cut, 28),
                            height: strip,
                            child: Transform(
                              alignment: Alignment.bottomRight,
                              transform: Matrix4.identity()
                                ..translateByDouble(fly * box.maxWidth * .6, -fly * 180 - (_tear * 6 + nudge * 5) * Mo.amp, 0, 1)
                                ..rotateZ((-.05 * _tear - nudge * .08) * Mo.amp - fly * .5),
                              child: Opacity(
                                opacity: (1 - fly).clamp(0.0, 1.0),
                                child: Container(
                                  decoration: const BoxDecoration(
                                    color: V.envelopeStrip,
                                    borderRadius: BorderRadius.only(topLeft: Radius.circular(R.md)),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        // The tab: a small notch at the strip's start, where a finger naturally goes.
                        if (cut < 1)
                          Positioned(
                            left: 10,
                            top: strip / 2 - 5 - nudge * 5 * Mo.amp,
                            child: Container(width: 10, height: 10, decoration: const BoxDecoration(color: V.bg, shape: BoxShape.circle)),
                          ),
                      ]);
                    }),
                  ),
                ),
              ]),
            );
          },
        ),
      ),
    );
  }
}

/// Clips nothing while the slip rises (it must show above the envelope), everything while it is sealed inside.
class _AboveBottom extends CustomClipper<Rect> {
  _AboveBottom(this.extent);
  final double extent;
  @override
  Rect getClip(Size size) => extent == 0 ? Rect.zero : Rect.fromLTRB(0, -extent, size.width, size.height);
  @override
  bool shouldReclip(_AboveBottom o) => o.extent != extent;
}

class _Perforation extends StatelessWidget {
  const _Perforation({required this.width});
  final double width;
  @override
  Widget build(BuildContext context) => CustomPaint(size: Size(width, 1), painter: _DashPainter(V.rule));
}
