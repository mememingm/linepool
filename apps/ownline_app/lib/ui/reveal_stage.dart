import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/theme.dart';
import 'number_card.dart';
import 'paint/new_faces.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// The moment a pack opens (redone 2026-11-25, preview: D:\工作文档\ownline\卡面\2026-11-25\开包预览-撕开即蓄力.html).
///
/// The buyer tears the strip along the dashed line, as before. What a press-and-hold reference taught us is used inside
/// that same gesture, not instead of it:
/// - the grade climbs while you tear, it isn't announced at the end: light leaks from the slit, white first; about 40%
///   of the way it turns purple (稀有), about 75% gold (传说), each step one beat (colour, a pulse, a haptic, the word
///   above the pack swaps). A 普通 pack stays white all the way.
/// - the pack reacts more the higher it goes: it shakes harder and its foil lights up; the room dims as the strip comes
///   off, so the slit's light carries the scene.
/// - letting go early springs the strip back and the grade falls back with it.
/// - nothing cuts away: the card rises out of this pack's mouth standing up, turns to lie flat in the middle, confetti
///   comes out of the same mouth, and the empty pack sinks.
/// - then the face's own world takes the room: 云雷's storm with a bolt as the card lands, 日蚀's corona spilling out from
///   behind the card with the diamond ring on landing, 斜阳's sunlit wall, 霜花's snowy night; every other face a warm
///   lamp over a dark table.
/// No rays, no platform rings (rejected as generic).
class RevealStage extends StatefulWidget {
  const RevealStage({super.key, required this.pack, this.packRect, this.hint = false, required this.national, required this.days, required this.skin, required this.rare, this.faceNew = false, required this.onAgain, required this.onGo});

  /// The pack's art at a given size (the same pack the buyer chose).
  final Widget Function(double w, double h) pack;

  /// Where that pack is on screen (global), so the stage takes it over in place. Null centres it.
  final Rect? packRect;

  /// Show "tear along the line" under the pack (the packs page already says so in its swipe bar).
  final bool hint;
  final String national;
  final int? days;
  final Skin skin;
  final bool rare;

  /// The face is the first of its kind for this account (the gallery gains it).
  final bool faceNew;
  final VoidCallback onAgain, onGo;
  @override
  State<RevealStage> createState() => _RevealStageState();
}

/// 0 普通 (white-blue), 1 稀有 (purple), 2 传说 (gold): the face's tier.
int revealGrade(Skin s) => (faceTier(s) - 1).clamp(0, 2);

const _blue = [Color(0xFF7FA8FF), Color(0xFFCFE0FF)];
const _purple = [Color(0xFFA06BFF), Color(0xFFE7B8FF)];
const _gold = [Color(0xFFFFC24A), Color(0xFFFFE3A0)];
const _gradeColors = [_blue, _purple, _gold];
const _gradeWord = ['普通', '稀有', '传说'];
const _gradeWordEn = ['Common', 'Rare', 'Legendary'];

/// How far along the tear the grade climbs.
const _steps = [.4, .75];

/// The opening, in seconds from the moment the strip comes off.
const _openSecs = 3.0;
const _landAt = 1.35; // the card lies flat in the middle
const _settleAt = 2.1; // buttons are live

class _RevealStageState extends State<RevealStage> with TickerProviderStateMixin {
  late final int _grade = revealGrade(widget.skin);
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 3000));
  late final _spring = AnimationController(vsync: this, duration: const Duration(milliseconds: 350));
  late final _pop = AnimationController(vsync: this, duration: const Duration(milliseconds: 450));
  late final _back = AnimationController(vsync: this, duration: const Duration(milliseconds: 900));
  late final _clock = AnimationController(vsync: this, duration: const Duration(seconds: 60))..repeat();
  // A replay fades its room in first (it opens over the gallery, not over the pack it came from).
  late final _intro = AnimationController(vsync: this, duration: const Duration(milliseconds: 380), value: widget.hint ? 0 : 1)..forward();
  final _key = GlobalKey();
  Offset _drag = Offset.zero, _from = Offset.zero;
  final List<Timer> _haptics = [];
  double _tear = 0, _springFrom = 0;
  int _level = 0;
  bool _opened = false;
  Rect? _local;

  String get _areaCode => widget.national.length >= 3 ? widget.national.substring(0, 3) : widget.national;
  double get _secs => _clock.value * 60;
  double get _o => _c.value * _openSecs;

  @override
  void initState() {
    super.initState();
    _spring.addListener(() => _setTear(_springFrom * (1 - Curves.easeOut.transform(_spring.value)), dragging: false));
    _back.addListener(() => setState(() => _drag = Offset.lerp(_from, Offset.zero, Curves.elasticOut.transform(_back.value))!));
    // The pack's place on screen, in this stage's coordinates.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final r = widget.packRect;
      final box = _key.currentContext?.findRenderObject() as RenderBox?;
      if (r != null && box != null && box.hasSize && mounted) setState(() => _local = Rect.fromPoints(box.globalToLocal(r.topLeft), box.globalToLocal(r.bottomRight)));
    });
  }

  void _setTear(double v, {required bool dragging}) {
    if (_opened) return;
    if (dragging && (v * 10).floor() > (_tear * 10).floor()) HapticFeedback.selectionClick();
    final level = math.min(_grade, _steps.where((s) => v >= s).length);
    if (level > _level) {
      HapticFeedback.mediumImpact();
      _pop.forward(from: 0);
    }
    setState(() {
      _tear = v;
      _level = level;
    });
    if (dragging && v >= .985) _open();
  }

  void _open() {
    if (_opened) return;
    _tear = 1;
    _opened = true;
    HapticFeedback.heavyImpact();
    // Land the face's big moment with the card: 日蚀's diamond ring, 云雷's bolt.
    if (widget.skin == Skin.eclipse) alignFaceClock(10, 6.95, _landAt);
    if (widget.skin == Skin.tempest) alignFaceClock(8, 5.08, _landAt);
    _c.forward();
    _haptics.add(Timer(Duration(milliseconds: (_landAt * 1000).round() - 20), () {
      // The card lands with one beat for 普通, two for 稀有, three for 传说.
      for (var i = 0; i <= _grade; i++) {
        _haptics.add(Timer(Duration(milliseconds: i * 110), i == 0 && _grade == 0 ? HapticFeedback.mediumImpact : HapticFeedback.heavyImpact));
      }
    }));
    if (widget.skin == Skin.tempest) _haptics.add(Timer(const Duration(milliseconds: 1950), HapticFeedback.lightImpact));
  }

  @override
  void dispose() {
    for (final timer in _haptics) {
      timer.cancel();
    }
    _c.dispose();
    _spring.dispose();
    _pop.dispose();
    _back.dispose();
    _clock.dispose();
    _intro.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final info = areaInfo(_areaCode);
    return LayoutBuilder(key: _key, builder: (context, box) {
      final size = box.biggest;
      final w = size.width - 48, h = w / cardRatio;
      final ph = math.min(size.height * .5, size.width * .6 * 1.5), pw = ph / 1.5;
      final pack = _local ?? Rect.fromCenter(center: Offset(size.width / 2, size.height * .45), width: pw, height: ph);
      final centre = Offset(size.width / 2, size.height / 2);
      // Where the card's moon is (日蚀): its sun in the room sits right behind it.
      final moon = (Offset(centre.dx - w / 2 + w * .8, centre.dy - h / 2 + h * .37), h * .255);
      return AnimatedBuilder(
        animation: Listenable.merge([_c, _pop, _clock, _intro]),
        builder: (context, _) {
          final o = _o;
          final settled = o >= _settleAt;
          final world = _seg(o, 1.0, 1.8);
          // A replay (from the gallery) opens over the page it came from: its room is already dark.
          final intro = Curves.easeOut.transform(_intro.value);
          final lit = !_opened ? math.max(widget.hint ? intro : 0.0, _tear * .8) : .8 + .15 * _seg(o, 0, .6) + (widget.skin == Skin.eclipse || widget.hint ? .05 * _seg(o, .6, 1.2) : 0);
          final dark = widget.hint ? math.max(lit, intro) : lit;
          return AnnotatedRegion<SystemUiOverlayStyle>(
            value: dark > .4 ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
            child: Stack(children: [
              Positioned.fill(child: IgnorePointer(child: CustomPaint(painter: _RoomPainter(dark: dark, eclipse: widget.skin == Skin.eclipse, lamp: _opened && !RoomArt.has(widget.skin) ? world : 0, centre: centre, card: Size(w, h))))),
              if (_opened && RoomArt.has(widget.skin) && world > 0)
                Positioned.fill(child: IgnorePointer(child: Opacity(opacity: world * RoomArt.opacity(widget.skin), child: RoomArt(skin: widget.skin, moon: moon, cardHeight: h)))),
              if (_opened && o > .05) Positioned.fill(child: Center(child: _card(o, w, h, pack, centre, settled))),
              if (!_opened || o < 1) Positioned.fromRect(rect: pack, child: Opacity(opacity: intro, child: Transform.translate(offset: Offset(0, (1 - intro) * 24), child: _packView(o, pack)))),
              Positioned.fill(
                child: IgnorePointer(
                  child: CustomPaint(painter: _FxPainter(tear: _tear, level: _level, grade: _grade, opened: _opened, o: o, secs: _secs, pop: _pop.value, pack: pack, tempest: widget.skin == Skin.tempest, flakes: widget.skin == Skin.eclipse)),
                ),
              ),
              // The grade word above the pack, swapping in one step as it climbs.
              Positioned(
                left: 0,
                right: 0,
                top: pack.top - 52,
                child: IgnorePointer(child: Opacity(opacity: _seg(_tear, .05, .2) * (1 - _seg(o, 0, .3)), child: Center(child: _ClimbWord(level: _level, pop: _pop.value)))),
              ),
              if (widget.hint && !_opened)
                Positioned(
                  left: 0,
                  right: 0,
                  top: pack.bottom + 28,
                  child: IgnorePointer(child: Opacity(opacity: 1 - _seg(_tear, 0, .3), child: Text(L('沿虚线撕开', 'Tear along the line'), textAlign: TextAlign.center, style: ts(14, w: FontWeight.w600, c: C.onInkMuted)))),
                ),
              // Copy.
              Align(
                alignment: const Alignment(0, -.6),
                child: IgnorePointer(
                  child: Opacity(
                    opacity: _seg(o, 1.5, 1.9),
                    child: Transform.translate(
                      offset: Offset(0, (1 - _seg(o, 1.5, 1.95)) * -16),
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        _GradeWord(_grade),
                        const SizedBox(height: 8),
                        Text(widget.rare ? L('靓号', 'A lucky number') : L('你的新号码', 'Your new number'), style: ts(24, c: Colors.white)),
                        const SizedBox(height: 6),
                        Text(L('${info.kind == CityKind.generic ? '美国' : info.city} · 区号 $_areaCode${widget.days == null ? '' : ' · ${widget.days} 天'}', '${info.kind == CityKind.generic ? 'United States' : info.city} · area code $_areaCode${widget.days == null ? '' : ' · ${widget.days} days'}'), style: ts(13, w: FontWeight.w500, c: C.onInkMuted)),
                        const SizedBox(height: 14),
                        _FaceTag(skin: widget.skin, isNew: widget.faceNew),
                      ]),
                    ),
                  ),
                ),
              ),
              // Buttons.
              Positioned(
                left: 20,
                right: 20,
                bottom: 34 + MediaQuery.paddingOf(context).bottom,
                child: IgnorePointer(
                  ignoring: !settled,
                  child: Opacity(
                    opacity: _seg(o, 1.7, 2.1),
                    child: Transform.translate(
                      offset: Offset(0, (1 - Curves.easeOutBack.transform(_seg(o, 1.7, 2.15))) * 40),
                      child: Row(children: [
                        Expanded(child: _btn(L('再开一包', 'Open another'), false, settled ? widget.onAgain : null)),
                        const SizedBox(width: 10),
                        Expanded(child: _btn(L('去收验证码', 'Start receiving codes'), true, settled ? widget.onGo : null)),
                      ]),
                    ),
                  ),
                ),
              ),
            ]),
          );
        },
      );
    });
  }

  /// The pack, torn by dragging along its line. While tearing the strip lifts, the pack shakes and its foil lights up
  /// in the grade's colour; once open the strip flies off and the body sinks away.
  Widget _packView(double o, Rect r) {
    final pw = r.width, ph = r.height, stripH = ph * .18;
    final art = widget.pack(pw, ph);
    final col = _gradeColors[_level];
    final secs = _secs;
    final amp = _opened ? 0.0 : _tear * _tear * (1.2 + _level * 2.4);
    final glow = _opened ? (.3 + _level * .25) * (1 - _seg(o, .2, .7)) : _tear * (.08 + _level * .18);
    Widget foil(Widget child) => Stack(children: [
          child,
          if (glow > 0)
            Positioned.fill(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  backgroundBlendMode: BlendMode.screen,
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [col[1].withValues(alpha: glow), col[0].withValues(alpha: glow * .8), col[0].withValues(alpha: 0)],
                    stops: const [0, .4, 1],
                  ),
                ),
              ),
            ),
        ]);
    final fly = _seg(o, 0, .5), sink = Curves.easeIn.transform(_seg(o, .35, 1));
    final k = pw / 200;
    final strip = ClipRRect(
      borderRadius: const BorderRadius.vertical(top: Radius.circular(14)),
      child: SizedBox(width: pw, height: stripH, child: OverflowBox(alignment: Alignment.topCenter, maxHeight: ph, child: foil(art))),
    );
    final body = ClipRRect(
      borderRadius: const BorderRadius.vertical(bottom: Radius.circular(14)),
      child: SizedBox(width: pw, height: ph - stripH, child: OverflowBox(alignment: Alignment.bottomCenter, maxHeight: ph, child: foil(art))),
    );
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onHorizontalDragStart: _opened ? null : (_) => _spring.stop(),
      onHorizontalDragUpdate: _opened ? null : (d) => _setTear((_tear + d.delta.dx / (pw * .9)).clamp(0.0, 1.0), dragging: true),
      onHorizontalDragEnd: _opened
          ? null
          : (_) {
              // Let go early: the strip springs back and the grade falls back with it.
              _springFrom = _tear;
              _spring.forward(from: 0);
            },
      child: Opacity(
        opacity: 1 - _seg(o, .6, 1),
        child: Transform.translate(
          offset: Offset(math.sin(secs * 61) * amp, math.cos(secs * 47) * amp * .6),
          child: Transform.rotate(
            angle: _opened ? 0 : math.sin(secs * 53) * .012 * _tear * (1 + _level),
            child: Stack(clipBehavior: Clip.none, children: [
              Positioned(top: stripH, left: 0, child: Transform.translate(offset: Offset(0, sink * 420 * k), child: body)),
              Positioned(
                top: 0,
                left: 0,
                child: Opacity(
                  opacity: 1 - _seg(fly, .6, 1),
                  child: Transform.translate(
                    offset: _opened ? Offset(fly * 240 * k, (-fly * 260 + fly * fly * 120) * k) : Offset(0, -_tear * 14),
                    child: Transform.rotate(angle: _opened ? fly * 1.6 : -_tear * .16, alignment: Alignment.bottomRight, child: strip),
                  ),
                ),
              ),
            ]),
          ),
        ),
      ),
    );
  }

  /// The card: out of the pack's mouth standing up, then turning to lie flat in the middle (稀有 and 传说 also spin).
  Widget _card(double o, double w, double h, Rect pack, Offset centre, bool settled) {
    final rise = Curves.easeOutCubic.transform(_seg(o, .05, .75));
    final turn = _seg(o, .7, _landAt);
    final land = Curves.easeOutBack.transform(turn);
    final mouth = Offset(pack.center.dx, pack.top + pack.height * .18);
    final start = Offset(mouth.dx - centre.dx, mouth.dy + pack.height * .07 - centre.dy - pack.height * .5 * rise);
    final at = start * (1 - land) + Offset(0, settled ? math.sin(_secs * 1.6) * 3 : 0);
    final s0 = pack.width * .62 / h;
    final sc = s0 + (1 - s0) * land;
    final spin = _grade == 0 ? 0.0 : (1 - Curves.easeOutCubic.transform(turn)) * math.pi * 2 * _grade;
    final showBack = math.cos(spin) < 0;
    final card = showBack
        ? SizedBox(width: w, height: h, child: ClipRRect(borderRadius: BorderRadius.circular(24), child: const RevealBack()))
        : NumberCard(
            eager: true,
            width: w,
            tilt: settled ? Offset(_drag.dx.clamp(-1.0, 1.0), _drag.dy.clamp(-1.0, 1.0)) : Offset.zero,
            face: CardFace(national: widget.national, area: _areaCode, skin: widget.skin, name: L('新号码', 'New number'), days: widget.days, badge: widget.rare ? L('✦ 靓号', '✦ Lucky') : 'NEW', rollNumber: true),
          );
    return GestureDetector(
      onPanStart: settled ? (_) => _back.stop() : null,
      onPanUpdate: settled ? (d) => setState(() => _drag = Offset((_drag.dx + d.delta.dx / 140).clamp(-1.4, 1.4), (_drag.dy + d.delta.dy / 140).clamp(-1.4, 1.4))) : null,
      onPanEnd: settled
          ? (_) {
              _from = _drag;
              _back.forward(from: 0);
              HapticFeedback.selectionClick();
            }
          : null,
      child: Transform.translate(
        offset: at,
        child: Transform(
          alignment: Alignment.center,
          transform: Matrix4.identity()
            ..setEntry(3, 2, .0012)
            ..rotateY(spin + (settled ? _drag.dx * .5 : 0))
            ..rotateX(settled ? -_drag.dy * .4 : 0)
            ..rotateZ((1 - land) * math.pi / 2)
            ..multiply(Matrix4.diagonal3Values(sc, sc, 1)),
          child: showBack
              ? Transform(alignment: Alignment.center, transform: Matrix4.rotationY(math.pi), child: card)
              // 稀有 and 传说: a sheen crosses the card right after it lands.
              : _grade > 0
                  ? Stack(children: [card, Positioned.fill(child: IgnorePointer(child: _Sheen(_seg(o, _landAt, _landAt + .45), _grade == 2 ? const Color(0xFFFFE7A8) : const Color(0xFFE6C8FF))))])
                  : card,
        ),
      ),
    );
  }

  Widget _btn(String t, bool primary, VoidCallback? onTap) => Press(
        onTap: onTap,
        child: Container(
          height: 56,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: primary ? Colors.white : const Color(0x26FFFFFF), borderRadius: BorderRadius.circular(99)),
          child: Text(t, style: ts(15, c: primary ? C.ink : Colors.white)),
        ),
      );
}

double _seg(double t, double a, double b) => ((t - a) / (b - a)).clamp(0.0, 1.0);

/// Under everything: the room dimming, and for faces without a room of their own a warm lamp over a dark table with
/// the card's shadow on it.
class _RoomPainter extends CustomPainter {
  _RoomPainter({required this.dark, required this.eclipse, required this.lamp, required this.centre, required this.card});
  final double dark, lamp;
  final bool eclipse;
  final Offset centre;
  final Size card;

  @override
  void paint(Canvas c, Size s) {
    final full = Offset.zero & s;
    if (dark > 0) c.drawRect(full, Paint()..color = (eclipse && dark > .8 ? const Color(0xFF030306) : const Color(0xFF0C0B0A)).withValues(alpha: dark.clamp(0.0, 1.0)));
    if (lamp > 0) {
      final pool = Offset(centre.dx, centre.dy + 18);
      c.drawRect(full, Paint()..shader = RadialGradient(center: Alignment((pool.dx / s.width) * 2 - 1, (pool.dy / s.height) * 2 - 1), radius: 300 / s.shortestSide, colors: [const Color(0xFFFFD6A0).withValues(alpha: .26 * lamp), const Color(0x00FFD6A0)]).createShader(full));
      c.save();
      c.translate(centre.dx, centre.dy + card.height / 2 + 26);
      c.scale(1, .16);
      final r = card.width * .5;
      c.drawCircle(Offset.zero, r, Paint()..shader = RadialGradient(colors: [Colors.black.withValues(alpha: .5 * lamp), Colors.black.withValues(alpha: 0)]).createShader(Rect.fromCircle(center: Offset.zero, radius: r)));
      c.restore();
    }
  }

  @override
  bool shouldRepaint(_RoomPainter o) => o.dark != dark || o.lamp != lamp;
}

/// Over everything: light leaking from the slit, the pulse at each grade step, the flash as it opens, confetti out of
/// the mouth, 云雷's lightning in the room, 日蚀's gold flakes.
class _FxPainter extends CustomPainter {
  _FxPainter({required this.tear, required this.level, required this.grade, required this.opened, required this.o, required this.secs, required this.pop, required this.pack, required this.tempest, required this.flakes});
  final double tear, o, secs, pop;
  final int level, grade;
  final bool opened, tempest, flakes;
  final Rect pack;

  /// Paper squares out of the pack's mouth: angle (mostly up), speed, spin, size, colour pick, phase.
  static final _confetti = List.generate(150, (i) {
    final r = math.Random(i * 7919 + 3);
    return (-math.pi / 2 + (r.nextDouble() - .5) * 2.2, .5 + r.nextDouble() * .8, r.nextDouble() * 14 - 7, .6 + r.nextDouble() * .8, r.nextInt(6), r.nextDouble());
  });
  static const _paper = [
    [Color(0xFFFFFFFF), Color(0xFFF1EADB), Color(0xFFCFE0FF), Color(0xFF7FA8FF), Color(0xFFF1EADB), Color(0xFFFFFFFF)],
    [Color(0xFFE7B8FF), Color(0xFFA06BFF), Color(0xFFFFFFFF), Color(0xFF9DB8FF), Color(0xFFC9A6FF), Color(0xFFFFFFFF)],
    [Color(0xFFFFC24A), Color(0xFFFFE3A0), Color(0xFFE9A93A), Color(0xFFFFFFFF), Color(0xFFFFD77A), Color(0xFFC98A1E)],
  ];

  @override
  void paint(Canvas c, Size s) {
    final full = Offset.zero & s;
    final scale = pack.width / 200;
    final slitY = pack.top + pack.height * .18;
    final col = _gradeColors[opened ? grade : level];
    if (!opened) {
      if (tear > 0) {
        // The slit, and light spilling out of it in the grade's colour.
        final x0 = pack.left + pack.width * .07, x1 = x0 + tear * pack.width * .9;
        final spread = (10 + level * 8 + tear * 10) * scale;
        final glowRect = Rect.fromCenter(center: Offset((x0 + x1) / 2, slitY - 2), width: (x1 - x0) + spread * 2, height: spread * 2);
        c.drawOval(glowRect, Paint()
          ..blendMode = BlendMode.plus
          ..shader = RadialGradient(colors: [col[1].withValues(alpha: .3 + .3 * tear + .15 * level), col[0].withValues(alpha: (.3 + .3 * tear + .15 * level) * .6), col[0].withValues(alpha: 0)], stops: const [0, .25, 1]).createShader(glowRect));
        final line = Offset(x1, slitY - 1 - tear * 6);
        c.drawLine(Offset(x0, slitY - 1), line, Paint()
          ..strokeWidth = 5 + level * 3
          ..color = col[0]
          ..maskFilter = MaskFilter.blur(BlurStyle.normal, 6 + level * 4.0));
        c.drawLine(Offset(x0, slitY - 1), line, Paint()
          ..strokeWidth = 2 + level.toDouble()
          ..strokeCap = StrokeCap.round
          ..color = Colors.white);
        // Thin beams leaking up from the slit (more and longer at higher grades).
        final beams = 4 + level * 5;
        for (var i = 0; i < beams; i++) {
          final bx = x0 + (i + .5) / beams * (x1 - x0);
          final len = (40 + level * 50) * scale * tear * (.6 + .4 * math.sin(secs * 3 + i));
          final top = Offset(bx + math.sin(i.toDouble()) * 6, slitY - len);
          c.drawLine(Offset(bx, slitY - 2), top, Paint()
            ..strokeWidth = 2
            ..shader = LinearGradient(begin: Alignment.bottomCenter, end: Alignment.topCenter, colors: [col[1].withValues(alpha: .35), col[1].withValues(alpha: 0)]).createShader(Rect.fromPoints(top, Offset(bx + 1, slitY))));
        }
      }
      // Each step up: the room flashes in the new colour and a ring leaves the pack.
      if (pop > 0 && pop < 1) {
        final e = Curves.easeOutCubic.transform(pop);
        c.drawRect(full, Paint()..color = col[0].withValues(alpha: .22 * (1 - pop)));
        c.drawRRect(RRect.fromRectAndRadius(pack.inflate(e * 70 * scale), Radius.circular(14 + e * 30)), Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 5 * (1 - e) + 1
          ..color = col[1].withValues(alpha: .9 * (1 - pop)));
      }
      return;
    }

    // The opening flash, in the grade's colour.
    final fl = _seg(o, 0, const [.18, .24, .34][grade]);
    if (fl < 1) c.drawRect(full, Paint()..color = col[1].withValues(alpha: const [.25, .45, .75][grade] * (1 - fl)));

    // Confetti out of the mouth: a handful for 普通, a burst for 稀有, a fountain of gold for 传说.
    final cf = _seg(o, .05, .05 + const [1.1, 1.5, 2.2][grade]);
    if (cf > 0 && cf < 1) {
      final mouth = Offset(pack.center.dx, slitY);
      final e = Curves.easeOutCubic.transform(cf);
      final paint = Paint();
      for (final (a, v, spin, sz, ci, ph) in _confetti.take(const [24, 70, 150][grade])) {
        final d = v * (170 + grade * 60) * e;
        final p = mouth + Offset(math.cos(a) * d, math.sin(a) * d + cf * cf * 520 * (.6 + ph * .6));
        c.save();
        c.translate(p.dx, p.dy);
        c.rotate(spin * cf + ph * 6);
        c.scale(math.cos((cf * 7 + ph) * math.pi * 2 * (.5 + ph)), 1);
        paint.color = _paper[grade][ci].withValues(alpha: 1 - _seg(cf, .75, 1));
        c.drawRect(Rect.fromCenter(center: Offset.zero, width: 5 * sz + 2, height: 9 * sz + 3), paint);
        c.restore();
      }
    }

    // 云雷: the bolt as the card lands lights the whole room, twice, then a faint one.
    if (tempest) {
      for (final (at, a) in const [(1.33, .55), (1.47, .5), (1.95, .3)]) {
        final k = _seg(o, at, at + .18);
        if (k > 0 && k < 1) c.drawRect(full, Paint()..color = const Color(0xFFC8E1FF).withValues(alpha: a * (1 - k)));
      }
    }

    // 日蚀: gold flakes drift down slowly after the diamond ring.
    if (flakes && o > 1.4) {
      final a0 = _seg(o, 1.4, 2);
      final paint = Paint();
      for (final (_, _, spin, sz, _, ph) in _confetti.take(40)) {
        final y = ((ph + (secs * .05 * (1 + sz))) % 1) * s.height;
        final x = ph * s.width + math.sin(secs * 1.2 + spin) * 14;
        c.save();
        c.translate(x, y);
        c.rotate(secs * spin * .3);
        paint.color = const Color(0xFFFFD77A).withValues(alpha: .55 * a0 * (.5 + .5 * math.sin(secs * 4 + spin)));
        c.drawRect(const Rect.fromLTWH(-2, -3, 4, 6), paint);
        c.restore();
      }
    }
  }

  @override
  bool shouldRepaint(_FxPainter o) => true;
}

/// Above the pack while tearing: the grade reached so far; it pops each time it climbs.
class _ClimbWord extends StatelessWidget {
  const _ClimbWord({required this.level, required this.pop});
  final int level;
  final double pop;

  @override
  Widget build(BuildContext context) {
    final col = _gradeColors[level];
    final bounce = 1 + .35 * math.sin(pop * math.pi) * (1 - pop);
    return Transform.scale(
      scale: bounce,
      child: Text(
        L(_gradeWord[level], _gradeWordEn[level].toUpperCase()),
        style: ts(const [20.0, 22.0, 26.0][level], w: FontWeight.w800, c: col[1], ls: Lang.en ? 2 : 6).copyWith(shadows: [Shadow(color: col[0], blurRadius: 18)]),
      ),
    );
  }
}

/// Above the reveal copy: the grade in a word, 普通 / 稀有 / 传说, in its colour (gold's in a gold gradient).
class _GradeWord extends StatelessWidget {
  const _GradeWord(this.grade);
  final int grade;

  @override
  Widget build(BuildContext context) {
    final word = L(_gradeWord[grade], _gradeWordEn[grade].toUpperCase());
    final text = Text(grade == 2 ? '✦ $word ✦' : word, style: ts(const [13.0, 15.0, 20.0][grade], w: FontWeight.w800, c: grade == 0 ? _blue[1] : Colors.white, ls: grade == 2 ? 6 : 4));
    return switch (grade) {
      0 => Opacity(opacity: .8, child: text),
      1 => ShaderMask(shaderCallback: (r) => const LinearGradient(colors: [Color(0xFFC9A6FF), Color(0xFFF0B8FF)]).createShader(r), child: text),
      _ => ShaderMask(shaderCallback: (r) => const LinearGradient(colors: [Color(0xFFFFE7A8), Color(0xFFFFB648), Color(0xFFFFE7A8)]).createShader(r), child: text),
    };
  }
}

/// Under the reveal copy: which face this number got, with its tier in stars, in the grade's colour.
class _FaceTag extends StatelessWidget {
  const _FaceTag({required this.skin, required this.isNew});
  final Skin skin;
  final bool isNew;

  @override
  Widget build(BuildContext context) {
    final tier = faceTier(skin);
    final animated = isAnimatedFace(skin);
    final gold = tier == 3;
    final tint = _gradeColors[revealGrade(skin)][0];
    final label = animated ? L('动态卡面 · ${skinNames[skin]}', 'Animated face · ${skinNames[skin]}') : L('静态卡面 · ${skinNames[skin]}', 'Static face · ${skinNames[skin]}');
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: tint.withValues(alpha: .22),
          border: Border.all(color: tint.withValues(alpha: gold ? .8 : .5)),
          borderRadius: BorderRadius.circular(99),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (tier > 0) ...[
            Text('★' * tier, style: ts(12, c: gold ? _gold[0] : Colors.white)),
            const SizedBox(width: 6),
          ],
          Text(label, style: ts(12.5, w: FontWeight.w700, c: Colors.white)),
        ]),
      ),
      if (isNew) ...[
        const SizedBox(width: 8),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
          decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(99)),
          child: Text(L('新解锁', 'New'), style: ts(12, w: FontWeight.w800, c: C.ink)),
        ),
      ],
    ]);
  }
}

/// A band of light crossing the landed card once, [p] 0 → 1.
class _Sheen extends StatelessWidget {
  const _Sheen(this.p, this.color);
  final double p;
  final Color color;

  @override
  Widget build(BuildContext context) {
    if (p <= 0 || p >= 1) return const SizedBox.shrink();
    final x = -1.6 + Curves.easeInOutCubic.transform(p) * 3.2;
    return ClipRRect(
      borderRadius: BorderRadius.circular(24),
      child: DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment(x - .5, -1),
            end: Alignment(x + .5, 1),
            colors: [color.withValues(alpha: 0), color.withValues(alpha: .6), color.withValues(alpha: 0)],
          ),
        ),
      ),
    );
  }
}
