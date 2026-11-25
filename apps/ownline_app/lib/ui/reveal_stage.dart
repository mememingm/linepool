import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/theme.dart';
import 'number_card.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// The moment a pack opens, in four beats:
/// charge (light gathers, a few sparks are pulled in, three haptic ticks) → burst (one ring, the card turns once out
/// of the light) → land (number rolls in) → settle (the card stays in your hand: drag it).
/// Toned down 2026-11-24: no white flash, no rotating rays, one turn instead of three, about half the particles.
///
/// Since 2026-11-25 the face's tier sets the grade, the blue / purple / gold of draw games. Redone the same day after
/// "三个 level 没区别": the grade now shows in the whole room, not in details.
/// - blue 普通 (static faces), 1.8 s: a cool, dim room, one thin ring, one turn. Nothing else.
/// - purple 稀有 (潮汐 霜花 ★, 星轨 字符鲨鱼 ★★), 3.0 s: the seed turns purple with a beat, a purple pillar of light comes
///   down, the room floods purple, slow rays, two rings, two turns, a purple glow stays around the card.
/// - gold 传说 (日蚀 ★★★), 5.2 s: blue → purple → gold, each step a beat and a pulse; the screen shakes before it
///   breaks; white-gold flash, a full-height gold pillar, a gold room, rays that keep turning, three rings,
///   confetti, three turns, a sheen across the card, a breathing gold rim and halo, sparkles that keep twinkling.
class RevealStage extends StatefulWidget {
  const RevealStage({super.key, required this.national, required this.days, required this.skin, required this.rare, this.faceNew = false, required this.onAgain, required this.onGo});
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

/// 0 blue, 1 purple, 2 gold.
int revealGrade(Skin s) => switch (faceTier(s)) { 0 => 0, 3 => 2, _ => 1 };

const _blue = [Color(0xFF4F8BFF), Color(0xFF8FC0FF)];
const _purple = [Color(0xFF9B5CFF), Color(0xFFE08CFF)];
const _gold = [Color(0xFFFFC95A), Color(0xFFFF8A3D)];
const _gradeColors = [_blue, _purple, _gold];
const _gradeMs = [1800, 3000, 5200];
const _gradeWord = ['普通', '稀有', '传说'];
const _gradeWordEn = ['Common', 'Rare', 'Legendary'];

const _burst = .26; // where the light breaks
const _land = .6; // the card has stopped spinning
const _settle = .7; // copy and buttons arrive

class _RevealStageState extends State<RevealStage> with TickerProviderStateMixin {
  late final int _grade = revealGrade(widget.skin);
  late final int _total = _gradeMs[_grade];
  late final _c = AnimationController(vsync: this, duration: Duration(milliseconds: _total))..forward();
  late final _back = AnimationController(vsync: this, duration: const Duration(milliseconds: 900));
  late final _dust = AnimationController(vsync: this, duration: const Duration(seconds: 12))..repeat();
  Offset _drag = Offset.zero, _from = Offset.zero;
  final List<Timer> _haptics = [];

  String get _areaCode => widget.national.length >= 3 ? widget.national.substring(0, 3) : widget.national;

  @override
  void initState() {
    super.initState();
    // Charge: ticks that come closer and closer together (more of them the higher the grade), then the burst, then
    // the landing.
    final ticks = switch (_grade) { 0 => [0, 260, 440], 1 => [0, 240, 420, 560, 650], _ => [0, 300, 560, 760, 880, 960, 1020] };
    for (final ms in ticks) {
      _haptics.add(Timer(Duration(milliseconds: ms), HapticFeedback.selectionClick));
    }
    if (_grade > 0) {
      // Each colour step of the charge (blue → purple → gold) gets a beat.
      for (final f in _grade == 1 ? [.128] : [.092, .183]) {
        _haptics.add(Timer(Duration(milliseconds: (_total * f).round()), HapticFeedback.mediumImpact));
      }
    }
    _haptics.add(Timer(Duration(milliseconds: (_total * _burst).round()), HapticFeedback.heavyImpact));
    _haptics.add(Timer(Duration(milliseconds: (_total * _land).round()), () {
      // Lucky numbers and the top face land with a double beat; other animated faces with a firmer one.
      if (widget.rare || _grade > 0) {
        for (var i = 0; i < (_grade == 2 ? 3 : 2); i++) {
          _haptics.add(Timer(Duration(milliseconds: i * 110), HapticFeedback.mediumImpact));
        }
      } else {
        HapticFeedback.mediumImpact();
      }
    }));
    _back.addListener(() => setState(() => _drag = Offset.lerp(_from, Offset.zero, Curves.elasticOut.transform(_back.value))!));
  }

  @override
  void dispose() {
    for (final timer in _haptics) {
      timer.cancel();
    }
    _c.dispose();
    _back.dispose();
    _dust.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final info = areaInfo(_areaCode);
    final glow = _gradeColors[_grade];
    final size = MediaQuery.sizeOf(context);
    final w = size.width - 48;
    return AnimatedBuilder(
      animation: _c,
      builder: (context, _) {
        final t = _c.value;
        final settled = t >= _settle;
        // Gold: the room shakes harder and harder as the charge breaks.
        final quake = _grade == 2 ? _seg(t, _burst - .09, _burst) * (1 - _seg(t, _burst, _burst + .05)) : 0.0;
        final shake = quake == 0 ? Offset.zero : Offset(math.sin(t * 900) * 7 * quake, math.cos(t * 730) * 5 * quake);
        return Transform.translate(offset: shake, child: Stack(children: [
          Positioned.fill(child: AnimatedBuilder(animation: _dust, builder: (_, _) => CustomPaint(painter: _StagePainter(t, _dust.value, glow[0], glow[1], _grade, Size(w, w / cardRatio))))),
          // Copy.
          Align(
            alignment: const Alignment(0, -.6),
            child: Opacity(
              opacity: _seg(t, _settle - .04, _settle + .1),
              child: Transform.translate(
                offset: Offset(0, (1 - _seg(t, _settle - .04, _settle + .12)) * -16),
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
          if (t >= _burst) Center(child: _card(t, w, settled)),
          // Hint, then buttons.
          Positioned(
            left: 20,
            right: 20,
            bottom: 34 + MediaQuery.paddingOf(context).bottom,
            child: Opacity(
              opacity: _seg(t, _settle, _settle + .12),
              child: Transform.translate(
                offset: Offset(0, (1 - Curves.easeOutBack.transform(_seg(t, _settle, _settle + .16))) * 40),
                child: Row(children: [
                  Expanded(child: _btn(L('再开一包', 'Open another'), false, settled ? widget.onAgain : null)),
                  const SizedBox(width: 10),
                  Expanded(child: _btn(L('去收验证码', 'Start receiving codes'), true, settled ? widget.onGo : null)),
                ]),
              ),
            ),
          ),
        ]));
      },
    );
  }

  Widget _card(double t, double w, bool settled) {
    final u = _seg(t, _burst, _land);
    // One, two or three turns out of the light, braking at the end.
    final spin = (1 - Curves.easeOutCubic.transform(u)) * math.pi * (2 + _grade * 2);
    final scale = .15 + .85 * Curves.easeOutBack.transform(u);
    final lift = math.sin(u * math.pi) * -30;
    final face = spin % (math.pi * 2);
    final showBack = face > math.pi / 2 && face < math.pi * 1.5;
    final h = w / cardRatio;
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
      onPanUpdate: settled
          ? (d) => setState(() => _drag = Offset((_drag.dx + d.delta.dx / 140).clamp(-1.4, 1.4), (_drag.dy + d.delta.dy / 140).clamp(-1.4, 1.4)))
          : null,
      onPanEnd: settled
          ? (_) {
              _from = _drag;
              _back.forward(from: 0);
              HapticFeedback.selectionClick();
            }
          : null,
      child: Transform.translate(
        offset: Offset(0, lift),
        child: Transform(
          alignment: Alignment.center,
          transform: Matrix4.identity()
            ..setEntry(3, 2, .0012)
            ..rotateY(spin + (settled ? _drag.dx * .5 : 0))
            ..rotateX(settled ? -_drag.dy * .4 : 0)
            ..multiply(Matrix4.diagonal3Values(scale, scale, 1)),
          child: showBack
              ? Transform(alignment: Alignment.center, transform: Matrix4.rotationY(math.pi), child: card)
              // 日蚀: one gold sheen crosses the card right after it lands.
              : _grade == 2
                  ? Stack(children: [card, Positioned.fill(child: IgnorePointer(child: _Sheen(_seg(t, _land, _land + .16))))])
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

class _StagePainter extends CustomPainter {
  _StagePainter(this.t, this.d, this.c1, this.c2, this.grade, this.card);
  final double t, d;
  final Color c1, c2;
  final int grade;
  final Size card;

  /// The charge colour: purple and gold climb up from blue, the way draw games tease the result.
  Color _seed(double k) => switch (grade) {
        0 => _blue[0],
        1 => Color.lerp(_blue[0], _purple[0], _seg(k, .45, .6))!,
        _ => k < .5 ? Color.lerp(_blue[0], _purple[0], _seg(k, .3, .42))! : Color.lerp(_purple[0], _gold[0], _seg(k, .68, .8))!,
      };

  /// Where in the charge the colour steps up (each step sends out a pulse).
  List<double> get _steps => switch (grade) { 0 => const [], 1 => const [.45], _ => const [.3, .68] };

  static final _parts = List.generate(44, (i) {
    final r = math.Random(i * 977 + 13);
    return (r.nextDouble() * math.pi * 2, .35 + r.nextDouble() * .75, r.nextDouble(), r.nextDouble());
  });

  @override
  void paint(Canvas c, Size s) {
    final full = Offset.zero & s;
    final ctr = Offset(s.width / 2, s.height * .5);
    final big = s.longestSide;
    const clear = Color(0x00000000);
    // Stage darkens fast.
    c.drawRect(full, Paint()..color = Color.fromRGBO(9, 10, 14, _seg(t, 0, .08)));

    // Charge: the seed's colour seeps into the room, so purple and gold already feel different before the break.
    final k = _seg(t, .02, _burst);
    final seed = _seed(k);
    if (t < _burst + .06) {
      final fade = 1 - _seg(t, _burst, _burst + .06);
      c.drawRect(full, Paint()..shader = RadialGradient(radius: 1.0, colors: [seed.withValues(alpha: (.1 + .14 * grade) * k * fade), clear]).createShader(full));
    }
    // After the break the room fills with the grade's colour: barely for blue, strongly for purple, fully for gold.
    final amb = _seg(t, _burst, _land);
    if (amb > 0) {
      final a = const [.14, .42, .6][grade] * amb;
      c.drawRect(full, Paint()..shader = RadialGradient(radius: 1.15, colors: [c1.withValues(alpha: a), c2.withValues(alpha: a * .4), clear], stops: const [0, .45, 1]).createShader(full));
    }

    // Rays behind the card (purple and gold): purple's fade as the card settles, gold's keep turning.
    if (grade > 0) {
      final on = _seg(t, _burst, _burst + .1);
      final ra = grade == 2 ? on * (.3 + .08 * math.sin(d * math.pi * 6)) : on * (1 - _seg(t, _land, _settle + .2) * .6) * .2;
      if (ra > 0) {
        final n = grade == 2 ? 16 : 9;
        final rot = d * math.pi * 2 * (grade == 2 ? 1 : .5);
        final paint = Paint()..shader = RadialGradient(colors: [Color.lerp(c1, Colors.white, .3)!.withValues(alpha: ra), c1.withValues(alpha: 0)]).createShader(Rect.fromCircle(center: ctr, radius: big * .75));
        for (var i = 0; i < n; i++) {
          final a = rot + i * math.pi * 2 / n;
          final hw = math.pi / n * .5;
          c.drawPath(
              Path()
                ..moveTo(ctr.dx, ctr.dy)
                ..lineTo(ctr.dx + math.cos(a - hw) * big, ctr.dy + math.sin(a - hw) * big)
                ..lineTo(ctr.dx + math.cos(a + hw) * big, ctr.dy + math.sin(a + hw) * big)
                ..close(),
              paint);
        }
      }
    }

    // Charge: a seed of light growing, particles streaking inward, a pulse at each colour step.
    if (t < _burst + .02) {
      final r = 6 + k * k * (40 + grade * 26);
      c.drawCircle(ctr, r * 3, Paint()..color = seed.withValues(alpha: (.4 + grade * .15) * k)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * 1.5));
      c.drawCircle(ctr, r, Paint()..color = Colors.white.withValues(alpha: .9 * k)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * .4));
      for (final step in _steps) {
        final p = _seg(k, step, step + .18);
        if (p <= 0 || p >= 1) continue;
        c.drawCircle(ctr, r + p * s.width * .55, Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 3 + (1 - p) * 8
          ..color = _seed(step + .2).withValues(alpha: .7 * (1 - p)));
      }
      for (final (a, dist, phase, _) in _parts.take(16 + grade * 14)) {
        final p = ((k * (1.4 + grade * .4) + phase) % 1);
        final from = dist * big * .55 * (1 - p);
        final to = math.max(0.0, from - 26 - 40 * k);
        final dir = Offset(math.cos(a), math.sin(a));
        c.drawLine(ctr + dir * from, ctr + dir * to, Paint()
          ..strokeWidth = 1.6 + grade * .4
          ..strokeCap = StrokeCap.round
          ..color = Color.lerp(seed, Colors.white, .5)!.withValues(alpha: .55 * k * p));
      }
    }

    // Purple and gold: a pillar of light comes down at the break (gold's runs the full height and lingers).
    if (grade > 0) {
      final p = _seg(t, _burst - .03, _burst + (grade == 2 ? .26 : .16));
      if (p > 0 && p < 1) {
        final a = math.sin(p * math.pi);
        final pw = s.width * (grade == 2 ? .42 : .26) * (.5 + .5 * Curves.easeOut.transform(p));
        final bottom = grade == 2 ? s.height : ctr.dy + card.height * .3;
        final r = Rect.fromLTRB(ctr.dx - pw / 2, 0, ctr.dx + pw / 2, bottom);
        c.drawRect(r, Paint()
          ..shader = LinearGradient(colors: [clear, c2.withValues(alpha: .45 * a), Colors.white.withValues(alpha: .9 * a), c2.withValues(alpha: .45 * a), clear], stops: const [0, .3, .5, .7, 1]).createShader(r)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 10));
      }
    }

    // The flash at the break: none for blue, a soft one for purple, a white-gold one for gold.
    if (grade > 0) {
      final f = _seg(t, _burst - .01, _burst + (grade == 2 ? .1 : .06));
      if (f > 0 && f < 1) {
        final col = grade == 2 ? const Color(0xFFFFF1CC) : Color.lerp(_purple[1], Colors.white, .5)!;
        c.drawRect(full, Paint()..color = col.withValues(alpha: (grade == 2 ? .85 : .3) * (1 - f)));
      }
    }

    // Burst: shockwave rings, particles thrown outward.
    final b = _seg(t, _burst, _burst + .3);
    if (b > 0 && b < 1) {
      // One ring for blue, two for purple, three for gold, each a beat behind the last.
      for (var ring = 0; ring <= grade; ring++) {
        final rb = _seg(b, ring * .12, 1);
        if (rb <= 0) continue;
        final re = Curves.easeOutCubic.transform(rb);
        c.drawCircle(ctr, re * big * (.6 - ring * .08), Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = (1 - re) * (3 + grade * 5) + 1
          ..color = Color.lerp(c1, Colors.white, .6)!.withValues(alpha: (1 - re) * (.4 + grade * .2)));
      }
      final e = Curves.easeOutCubic.transform(b);
      if (grade > 0) {
        for (final (a, dist, _, sz) in _parts.take(grade == 2 ? 44 : 28)) {
          final dir = Offset(math.cos(a), math.sin(a));
          final pos = ctr + dir * (dist * big * .6 * e) + Offset(0, 120 * b * b);
          c.drawCircle(pos, (1.4 + sz * 2.4) * (1 - b), Paint()..color = (sz > .6 ? c2 : Color.lerp(c1, Colors.white, .5)!).withValues(alpha: .8 * (1 - b)));
        }
      }
      if (grade == 2) {
        for (final (a, dist, phase, sz) in _parts) {
          final dir = Offset(math.cos(a + 1), math.sin(a + 1));
          final pos = ctr + dir * (dist * big * .45 * e) + Offset(0, 260 * b * b);
          c.save();
          c.translate(pos.dx, pos.dy);
          c.rotate(phase * 12 * b);
          c.drawRect(Rect.fromCenter(center: Offset.zero, width: 6, height: 10), Paint()..color = [const Color(0xFFFFD27A), const Color(0xFFF7E7B6), const Color(0xFFFF8A3D)][(sz * 3).floor() % 3].withValues(alpha: 1 - b));
          c.restore();
        }
      }
    }

    // A glow in the grade's colour stays around the landed card: faint blue, a clear purple, a breathing gold rim.
    final q = _seg(t, _burst + .08, _land);
    if (q > 0) {
      final pulse = grade == 2 ? .75 + .25 * math.sin(d * math.pi * 8) : 1.0;
      final rr = RRect.fromRectAndRadius(Rect.fromCenter(center: ctr, width: card.width + 8, height: card.height + 8), const Radius.circular(28));
      c.drawRRect(rr, Paint()
        ..color = Color.lerp(c1, c2, .3)!.withValues(alpha: const [.18, .6, .85][grade] * q * pulse)
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, const [14.0, 26.0, 34.0][grade]));
      if (grade == 2) {
        c.drawRRect(rr, Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2
          ..color = _gold[1].withValues(alpha: .7 * q * pulse)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 3));
      }
    }

    // Gold: a halo that breathes around the settled card.
    if (grade == 2) {
      final h = _seg(t, _land, _settle + .1);
      if (h > 0) {
        final pulse = .5 + .5 * math.sin(d * math.pi * 8);
        c.drawCircle(ctr, s.width * .62, Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.4
          ..color = _gold[0].withValues(alpha: h * (.3 + .2 * pulse)));
        c.drawCircle(ctr, s.width * .62, Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 12
          ..color = _gold[0].withValues(alpha: h * .14 * pulse)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 10));
      }
    }

    // Settled: motes rising so the scene is not frozen (more, and coloured, the higher the grade); gold adds
    // four-point sparkles that keep twinkling around the card.
    final st = _seg(t, _land - .05, _settle + .1);
    if (st > 0) {
      for (final (a, dist, phase, sz) in _parts.take(const [10, 24, 40][grade])) {
        final y = ((phase - d * (1 + sz)) % 1) * s.height;
        final x = (a / (math.pi * 2)) * s.width + math.sin(d * math.pi * 2 * (1 + dist) + phase * 6) * 12;
        final col = grade == 0 || sz < .4 ? Colors.white : c2;
        c.drawCircle(Offset(x, y), .8 + sz * (1.2 + grade * .6), Paint()..color = col.withValues(alpha: (.1 + sz * .3) * st));
      }
      if (grade == 2) {
        final spark = Paint()..color = _gold[1];
        for (final (a, dist, phase, sz) in _parts.take(18)) {
          final tw = math.max(0.0, math.sin((d * 6 + phase) * math.pi * 2));
          if (tw < .05) continue;
          final p = ctr + Offset(math.cos(a) * (card.width * .45 + dist * 60), math.sin(a) * (card.height * .45 + dist * 70));
          final l = (4 + sz * 7) * tw;
          spark.color = Color.lerp(_gold[0], Colors.white, .5)!.withValues(alpha: tw * st);
          c.drawPath(
              Path()
                ..moveTo(p.dx, p.dy - l)
                ..lineTo(p.dx + l * .22, p.dy)
                ..lineTo(p.dx, p.dy + l)
                ..lineTo(p.dx - l * .22, p.dy)
                ..close()
                ..moveTo(p.dx - l, p.dy)
                ..lineTo(p.dx, p.dy + l * .22)
                ..lineTo(p.dx + l, p.dy)
                ..lineTo(p.dx, p.dy - l * .22)
                ..close(),
              spark);
        }
      }
    }
  }

  @override
  bool shouldRepaint(_StagePainter o) => o.t != t || o.d != d;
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

/// Under the reveal copy: which face this number got. Static faces get a quiet outline; animated faces a filled
/// pill with their tier in stars (潮汐/霜花 ★, 星轨/字符鲨鱼 ★★, 日蚀 ★★★).
class _FaceTag extends StatelessWidget {
  const _FaceTag({required this.skin, required this.isNew});
  final Skin skin;
  final bool isNew;

  @override
  Widget build(BuildContext context) {
    final tier = faceTier(skin);
    final animated = tier > 0;
    final gold = tier == 3;
    final tint = _gradeColors[revealGrade(skin)][0];
    final label = animated ? L('动态卡面 · ${skinNames[skin]}', 'Animated face · ${skinNames[skin]}') : L('静态卡面 · ${skinNames[skin]}', 'Static face · ${skinNames[skin]}');
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: tint.withValues(alpha: animated ? .22 : .12),
          border: Border.all(color: tint.withValues(alpha: gold ? .8 : .5)),
          borderRadius: BorderRadius.circular(99),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (animated) ...[
            Text('★' * tier, style: ts(12, c: gold ? _gold[0] : Colors.white)),
            const SizedBox(width: 6),
          ],
          Text(label, style: ts(12.5, w: FontWeight.w700, c: animated ? Colors.white : C.onInkMuted)),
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

/// 日蚀's landing: a band of gold light crossing the card once, [p] 0 → 1.
class _Sheen extends StatelessWidget {
  const _Sheen(this.p);
  final double p;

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
            colors: const [Color(0x00FFE7A8), Color(0x99FFE7A8), Color(0x00FFE7A8)],
          ),
        ),
      ),
    );
  }
}
