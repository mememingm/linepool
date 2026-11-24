import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import '../core/i18n.dart';
import '../core/models.dart';
import 'kit.dart';
import 'number_detail.dart';
import 'tokens.dart';

/// 号码: the numbers as a stack of paper sheets. The front sheet is whole; the ones behind it show only their top
/// line (number, days left), each a little higher, smaller and greyer — further away. Swipe up or down to leaf
/// through; tap the front sheet to print its receipt. (Reference: the user's "Tesseract" clip, adapted.)
class NumbersV2 extends StatefulWidget {
  const NumbersV2({super.key, required this.state, required this.onGet});
  final AppState state;
  final VoidCallback onGet;

  static List<Lease> sorted(List<Lease> ls) => [...ls]..sort((a, b) {
        // Expired (still renewable) first, then the soonest to expire.
        if (a.active != b.active) return a.active ? 1 : -1;
        return a.expiresAt.compareTo(b.expiresAt);
      });

  static bool urgent(Lease l) => !l.active || l.daysLeft <= 2;

  static String line(AppState s, Lease l) {
    final svc = s.servicesFor(l).take(2).map((e) => e.who.label).toList();
    final head = s.nickname(l) ?? L('区号 ${l.area}', 'Area ${l.area}');
    return svc.isEmpty ? '$head · ${L('还没收过验证码', 'no codes yet')}' : '$head · ${L('收过', 'from')} ${svc.join(L('、', ', '))}';
  }

  @override
  State<NumbersV2> createState() => _NumbersV2State();
}

class _NumbersV2State extends State<NumbersV2> {
  // A short pull turns one sheet (a page is 40% of the deck's height).
  final _pc = PageController(viewportFraction: .4);
  int _front = 0;

  /// Height of the visible strip of each sheet behind the front one.
  static const _strip = 54.0;
  static const _sheetH = 236.0;

  @override
  void dispose() {
    _pc.dispose();
    super.dispose();
  }

  void _open(Lease l) => Navigator.of(context).push(receiptRoute(widget.state, l.id));

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    return ListenableBuilder(
      listenable: widget.state,
      builder: (context, _) {
        final ls = NumbersV2.sorted(widget.state.visibleLeases);
        // The last sheet of the stack is a blank one: "another number". No title, no summary line, no button over the
        // tab bar (user 2026-11-24: they repeated the tab bar and stacked black on black).
        final count = ls.length + 1;
        if (_front >= count) _front = count - 1;
        final behind = math.min(3, count - 1);
        final deckTop = pad.top + S.x12;
        return Stack(fit: StackFit.expand, children: [
          Positioned(
            left: S.side,
            right: S.side,
            top: deckTop,
            height: _sheetH + behind * _strip + 40,
            child: LayoutBuilder(builder: (context, box) {
              final frontTop = behind * _strip;
              return AnimatedBuilder(
                animation: _pc,
                builder: (context, _) {
                  final p = _pc.hasClients && _pc.position.haveDimensions ? (_pc.page ?? 0) : _front.toDouble();
                  // Back to front: the furthest sheets first, the front one, then the ones already leafed past.
                  final order = [for (var i = 0; i < count; i++) i]..sort((a, b) {
                      double k(int i) => i - p >= 0 ? -(i - p) : 10 + (p - i);
                      return k(a).compareTo(k(b));
                    });
                  return Stack(clipBehavior: Clip.none, children: [
                    for (final i in order) i < ls.length ? _sheet(ls[i], i - p, frontTop, box.maxWidth) : _blank(i - p, frontTop, box.maxWidth, ls.isEmpty),
                    // The gesture layer: a vertical pager on top, its pages transparent.
                    Positioned.fill(
                      child: GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: () {
                          final i = _front.clamp(0, count - 1);
                          if (i < ls.length) {
                            _open(ls[i]);
                          } else {
                            Hx.select();
                            widget.onGet();
                          }
                        },
                        child: PageView.builder(
                          controller: _pc,
                          scrollDirection: Axis.vertical,
                          // Pull down: the sheet behind drops into front, the front one falls away below.
                          reverse: true,
                          itemCount: count,
                          onPageChanged: (i) {
                            Hx.select();
                            setState(() => _front = i);
                          },
                          itemBuilder: (_, _) => const SizedBox.expand(),
                        ),
                      ),
                    ),
                  ]);
                },
              );
            }),
          ),
          if (ls.length > 1 && _front < ls.length)
            Positioned(
              left: 0,
              right: 0,
              top: deckTop + _sheetH + behind * _strip + 52,
              child: Center(child: Text('${_front + 1} / ${ls.length}', style: T.cap.c(V.ink3))),
            ),
        ]);
      },
    );
  }

  /// The blank sheet at the end of the stack: a fresh page with a plus. Tapping it goes to 获取.
  Widget _blank(double d, double frontTop, double width, bool only) => _place(
        d,
        frontTop,
        width,
        Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(
            height: _strip - S.x3,
            child: Row(children: [
              Expanded(child: Text(only ? L('还没有号码', 'No number yet') : L('再拿一个号码', 'Another number'), style: T.title.c(V.ink2))),
              const VIcon(VI.plus, color: V.ink3),
            ]),
          ),
          Text(L('美国号码，拿到马上能收验证码', 'A US number, ready for codes'), style: T.cap.c(V.ink3)),
        ]),
      );

  /// [d] > 0: behind the front sheet (d sheets back); 0: front; < 0: already leafed past, sliding down and away.
  Widget _sheet(Lease l, double d, double frontTop, double width) {
    final urgent = NumbersV2.urgent(l);
    return _place(d, frontTop, width, Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      SizedBox(
        height: _strip - S.x3,
        child: Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
          Expanded(child: Text('+1 ${formatNational(l.national)}', style: T.title, maxLines: 1)),
          Text(l.active ? L('${l.daysLeft} 天', '${l.daysLeft} d') : L('已过期', 'Expired'), style: urgent ? T.cap.b.c(V.amber) : T.cap.c(V.ink3)),
        ]),
      ),
      Text(NumbersV2.line(widget.state, l), style: T.cap, maxLines: 1, overflow: TextOverflow.ellipsis),
      const Spacer(),
      Row(children: [
        Dot(l.active ? V.green : V.amber),
        const SizedBox(width: S.x2),
        Text(l.active ? L('接收中', 'Receiving') : L('已过期，可续费', 'Expired — renewable'), style: T.cap),
        const Spacer(),
        const VIcon(VI.right, size: 16, color: V.ink3),
      ]),
      const SizedBox(height: S.x3),
      _Bar(l: l, urgent: urgent),
    ]));
  }

  Widget _place(double d, double frontTop, double width, Widget content) {
    if (d > 3.6 || d < -1) return const SizedBox.shrink();
    double top, scale, op, tilt;
    if (d >= 0) {
      top = frontTop - d * _strip;
      scale = 1 - d * .045;
      op = d > 3 ? (3.6 - d) / .6 : 1;
      tilt = d * .05 * Mo.amp;
    } else {
      top = frontTop + (-d) * (_sheetH * .9);
      scale = 1 + d * .04;
      op = 1 + d;
      tilt = d * .12 * Mo.amp;
    }
    // Further away = a shade darker (closer things are lighter).
    final shade = Color.lerp(V.surface, V.paperFar, (d.clamp(0.0, 3.0)) / 3)!;
    return Positioned(
      left: 0,
      top: top,
      width: width,
      height: _sheetH,
      child: Opacity(
        opacity: op.clamp(0.0, 1.0),
        child: Transform(
          alignment: Alignment.topCenter,
          transform: Matrix4.identity()
            ..setEntry(3, 2, .0012)
            ..rotateX(tilt)
            ..scaleByDouble(scale, scale, 1, 1),
          child: Container(
            padding: const EdgeInsets.fromLTRB(S.x4, S.x3, S.x4, S.x4),
            decoration: BoxDecoration(
              color: shade,
              borderRadius: BorderRadius.circular(R.md),
              border: const Border(top: BorderSide(color: V.edge, width: .5)),
            ),
            child: content,
          ),
        ),
      ),
    );
  }
}

class _Bar extends StatelessWidget {
  const _Bar({required this.l, required this.urgent});
  final Lease l;
  final bool urgent;
  @override
  Widget build(BuildContext context) {
    final f = l.active ? (l.expiresAt.difference(DateTime.now()).inMinutes / (l.spanDays * 1440)).clamp(0.0, 1.0) : 0.0;
    return ClipRRect(
      borderRadius: BorderRadius.circular(R.full),
      child: SizedBox(
        height: 3,
        width: double.infinity,
        child: ColoredBox(
          color: V.line,
          child: Align(alignment: Alignment.centerLeft, child: FractionallySizedBox(widthFactor: f, heightFactor: 1, child: ColoredBox(color: urgent ? V.amber : V.ink))),
        ),
      ),
    );
  }
}
