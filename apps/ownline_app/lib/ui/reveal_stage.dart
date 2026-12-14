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

/// The moment a pack opens.
///
/// Gesture & pacing rules preserved:
/// - Horizontal tear along the perforated foil line (with expanded hit area + flick completion).
/// - Zero rarity spoilage while dragging: cool silver-white light and identical feel for every grade until the tear
///   completes; releasing early springs the strip back cleanly.
/// - No grade words or stars anywhere: tier is communicated purely through light, motion, particles, and haptics.
/// - Fixed charge duration for every grade (960 ms) so timing gives nothing away, while the strip launches off
///   immediately on tear completion and the open pouch visibly breathes, charges, and emits rising embers.
/// - Card emerges back-first cleanly within safe viewport bounds (never colliding with the status bar), then unfolds
///   and performs a silky 3D hero flip (with continuous shader mount) into the face's own room world.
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

/// 0 普通 (silver-ice), 1 稀有 (iris-violet), 2 传说 (champagne-gold): the face's tier.
int revealGrade(Skin s) => (faceTier(s) - 1).clamp(0, 2);

const _blue = [Color(0xFF8AB8FF), Color(0xFFE6F0FF)];
const _purple = [Color(0xFFA264FF), Color(0xFFF0C9FF)];
const _gold = [Color(0xFFFFBC3B), Color(0xFFFFEAB0)];
const _gradeColors = [_blue, _purple, _gold];

/// Fixed post-tear charge duration (same for every grade so timing reveals nothing).
const _chargeDuration = Duration(milliseconds: 960);

/// Opening sequence timeline (in seconds from the instant the card launches out of the mouth).
const _openSecs = 2.4;
const _landAt = 1.12; // card finishes 3D hero flip and locks into centre
const _settleAt = 1.56; // action buttons become live

class _RevealStageState extends State<RevealStage> with TickerProviderStateMixin {
  late final int _grade = revealGrade(widget.skin);
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 2400));
  late final _chargeCtrl = AnimationController(vsync: this, duration: _chargeDuration);
  late final _spring = AnimationController(vsync: this, duration: const Duration(milliseconds: 320));
  late final _finish = AnimationController(vsync: this, duration: const Duration(milliseconds: 120));
  late final _pop = AnimationController(vsync: this, duration: const Duration(milliseconds: 480));
  late final _back = AnimationController(vsync: this, duration: const Duration(milliseconds: 850));
  late final _clock = AnimationController(vsync: this, duration: const Duration(seconds: 60))..repeat();
  // A replay fades its room in first (it opens over the gallery, not over the pack it came from).
  late final _intro = AnimationController(vsync: this, duration: const Duration(milliseconds: 340), value: widget.hint ? 0 : 1)..forward();
  final _key = GlobalKey();
  Offset _drag = Offset.zero, _from = Offset.zero;
  final List<Timer> _haptics = [];
  double _tear = 0, _springFrom = 0, _finishFrom = 0;
  int _level = 0;
  bool _opened = false;
  bool _charging = false;
  bool _breathBeat = false;
  bool _rollActive = false;
  Rect? _local;

  String get _areaCode => widget.national.length >= 3 ? widget.national.substring(0, 3) : widget.national;
  double get _secs => _clock.value * 60;
  double get _o => _c.value * _openSecs;

  @override
  void initState() {
    super.initState();
    _spring.addListener(() {
      if (_charging || _opened) return;
      final t = Curves.easeOutCubic.transform(_spring.value);
      setState(() => _tear = _springFrom * (1 - t));
    });
    _finish.addListener(() {
      if (_charging || _opened) return;
      final t = Curves.easeOutCubic.transform(_finish.value);
      setState(() => _tear = _finishFrom + (1 - _finishFrom) * t);
    });
    _finish.addStatusListener((status) {
      if (status == AnimationStatus.completed && mounted && !_charging && !_opened) {
        _charge();
      }
    });
    _chargeCtrl.addListener(_onChargeTick);
    _chargeCtrl.addStatusListener((status) {
      if (status == AnimationStatus.completed && mounted && !_opened) {
        _open();
      }
    });
    _c.addListener(_onOpenTick);
    _back.addListener(() => setState(() => _drag = Offset.lerp(_from, Offset.zero, Curves.elasticOut.transform(_back.value))!));
    // The pack's place on screen, in this stage's coordinates.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final r = widget.packRect;
      final box = _key.currentContext?.findRenderObject() as RenderBox?;
      if (r != null && box != null && box.hasSize && mounted) {
        setState(() => _local = Rect.fromPoints(box.globalToLocal(r.topLeft), box.globalToLocal(r.bottomRight)));
      }
    });
  }

  void _onChargeTick() {
    if (!_charging || _opened) return;
    final ct = _chargeCtrl.value;
    // Beat 1 (~290 ms): climb to purple for 稀有/传说, or give 普通 a crisp luminous breath so it never feels frozen.
    if (ct >= .30 && !_breathBeat) {
      _breathBeat = true;
      if (_grade >= 1) {
        _level = 1;
        HapticFeedback.mediumImpact();
        _pop.forward(from: 0);
      } else {
        HapticFeedback.selectionClick();
        _pop.forward(from: 0);
      }
    }
    // Beat 2 (~600 ms): climb to molten gold for 传说.
    if (ct >= .62 && _grade >= 2 && _level < 2) {
      _level = 2;
      HapticFeedback.heavyImpact();
      _pop.forward(from: 0);
    }
  }

  void _onOpenTick() {
    if (!_opened || _rollActive) return;
    // Start rolling the digits right as the card nears face-forward on its final reveal turn.
    final spin = _spinAngle(_o);
    if (spin <= math.pi * .42) {
      setState(() => _rollActive = true);
    }
  }

  double _spinAngle(double o) {
    final turns = _grade == 0 ? 1 : (_grade == 1 ? 3 : 5); // π, 3π, 5π (always emerges back-first, lands front-first)
    final p = Curves.easeOutQuart.transform(_seg(o, .28, _landAt));
    return math.pi * turns * (1 - p);
  }

  /// Tearing looks and feels identical for every grade so stopping halfway reveals nothing.
  void _setTear(double v, {required bool dragging}) {
    if (_opened || _charging) return;
    final clamped = v.clamp(0.0, 1.0);
    if (dragging && (clamped * 12).floor() > (_tear * 12).floor()) {
      HapticFeedback.selectionClick();
    }
    setState(() => _tear = clamped);
    if (dragging && clamped >= .96) _charge();
  }

  void _onDragEnd(DragEndDetails d) {
    if (_opened || _charging) return;
    final vx = d.velocity.pixelsPerSecond.dx;
    if (_tear >= .68 || (_tear >= .26 && vx > 520)) {
      _finishFrom = _tear;
      _finish.forward(from: 0);
    } else {
      _springFrom = _tear;
      _spring.forward(from: 0);
    }
  }

  /// Strip snaps off immediately; the open pouch inhales and charges with rising light for a fixed 960 ms.
  void _charge() {
    if (_charging || _opened) return;
    _spring.stop();
    _finish.stop();
    setState(() {
      _tear = 1;
      _charging = true;
    });
    HapticFeedback.heavyImpact();
    _pop.forward(from: 0);
    _chargeCtrl.forward(from: 0);
  }

  void _open() {
    if (_opened) return;
    setState(() {
      _tear = 1;
      _opened = true;
      _level = _grade;
    });
    HapticFeedback.heavyImpact();
    // Land the face's signature moment right with the card: 日蚀's diamond ring, 云雷's lightning bolt.
    if (widget.skin == Skin.eclipse) alignFaceClock(10, 6.95, _landAt);
    if (widget.skin == Skin.tempest) alignFaceClock(8, 5.08, _landAt);
    _c.forward(from: 0);
    _haptics.add(Timer(Duration(milliseconds: (_landAt * 1000).round() - 25), () {
      if (!mounted) return;
      for (var i = 0; i <= _grade; i++) {
        _haptics.add(Timer(Duration(milliseconds: i * 95), () {
          if (!mounted) return;
          if (i == 0 && _grade == 0) {
            HapticFeedback.mediumImpact();
          } else {
            HapticFeedback.heavyImpact();
          }
        }));
      }
    }));
    if (widget.skin == Skin.tempest) {
      _haptics.add(Timer(const Duration(milliseconds: 1700), () {
        if (mounted) HapticFeedback.lightImpact();
      }));
    }
  }

  @override
  void dispose() {
    for (final timer in _haptics) {
      timer.cancel();
    }
    _c.dispose();
    _chargeCtrl.dispose();
    _spring.dispose();
    _finish.dispose();
    _pop.dispose();
    _back.dispose();
    _clock.dispose();
    _intro.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final info = areaInfo(_areaCode);
    final pad = MediaQuery.paddingOf(context);
    return LayoutBuilder(key: _key, builder: (context, box) {
      final size = box.biggest;
      final w = size.width - 48, h = w / cardRatio;
      final ph = math.min(size.height * .48, size.width * .58 * 1.5), pw = ph / 1.5;
      final pack = _local ?? Rect.fromCenter(center: Offset(size.width / 2, size.height * .46), width: pw, height: ph);
      final centre = Offset(size.width / 2, size.height * .51);
      // Where the card's moon is (日蚀): its sun in the room sits right behind it.
      final moon = (Offset(centre.dx - w / 2 + w * .8, centre.dy - h / 2 + h * .37), h * .255);
      return AnimatedBuilder(
        animation: Listenable.merge([_c, _chargeCtrl, _pop, _clock, _intro]),
        builder: (context, _) {
          final o = _o;
          final ct = _charging ? _chargeCtrl.value : 0.0;
          final settled = o >= _settleAt;
          final world = _seg(o, .72, 1.48);
          final intro = Curves.easeOutCubic.transform(_intro.value);
          final dragDim = !_opened
              ? (_charging ? .92 + .08 * Curves.easeOut.transform(ct) : math.max(widget.hint ? intro : 0.0, _tear * .84))
              : 1.0;
          final dark = widget.hint ? math.max(dragDim, intro) : dragDim;
          final cardRect = Rect.fromCenter(center: centre, width: w, height: h);
          return AnnotatedRegion<SystemUiOverlayStyle>(
            value: dark > .4 || Look.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
            child: Stack(children: [
              // 1. Darkened studio stage + subtle warm table lamp for non-RoomArt faces.
              Positioned.fill(
                child: IgnorePointer(
                  child: CustomPaint(
                    painter: _RoomPainter(
                      dark: dark,
                      eclipse: widget.skin == Skin.eclipse,
                      lamp: _opened && !RoomArt.has(widget.skin) ? world : 0,
                      centre: centre,
                      card: Size(w, h),
                      gradeTint: _gradeColors[_opened ? _grade : _level][0],
                      chargeGlow: _charging && !_opened ? (.14 + .22 * ct) * (1 + _level * .35) : 0,
                      packCenter: pack.center,
                    ),
                  ),
                ),
              ),
              // 2. Face-specific atmospheric room world (云雷 / 日蚀 / 斜阳 / 霜花).
              if (_opened && RoomArt.has(widget.skin) && world > 0)
                Positioned.fill(
                  child: IgnorePointer(
                    child: Opacity(
                      opacity: world * RoomArt.opacity(widget.skin),
                      child: RoomArt(skin: widget.skin, moon: moon, cardHeight: h),
                    ),
                  ),
                ),
              // 3. The emerging & landing card (sits behind the pack mouth during initial emergence so it glides out from inside).
              if (_opened)
                Positioned.fill(
                  child: Center(
                    child: _card(o, w, h, pack, centre, pad.top, settled),
                  ),
                ),
              // 4. The foil pack (present during tear, charge, and smoothly sinking away as the card emerges).
              if (!_opened || o < .78)
                Positioned.fromRect(
                  rect: pack,
                  child: Opacity(
                    opacity: intro,
                    child: Transform.translate(
                      offset: Offset(0, (1 - intro) * 20),
                      child: _packView(o, ct, pack),
                    ),
                  ),
                ),
              // 5. Generous tear-gesture hit overlay before charging (allows starting drag comfortably left of the pack).
              if (!_charging && !_opened)
                Positioned(
                  left: 0,
                  right: 0,
                  top: (pack.top - 48).clamp(0.0, size.height),
                  height: pack.height + 96,
                  child: GestureDetector(
                    behavior: HitTestBehavior.translucent,
                    onHorizontalDragStart: (_) {
                      _spring.stop();
                      _finish.stop();
                    },
                    onHorizontalDragUpdate: (d) => _setTear(_tear + d.delta.dx / (pack.width * .84), dragging: true),
                    onHorizontalDragEnd: _onDragEnd,
                    onHorizontalDragCancel: () {
                      if (!_charging && !_opened) {
                        _springFrom = _tear;
                        _spring.forward(from: 0);
                      }
                    },
                  ),
                ),
              // 6. Volumetric lighting, tear slit, sparks, rising embers, landing halo, and atmospheric motes.
              Positioned.fill(
                child: IgnorePointer(
                  child: CustomPaint(
                    painter: _FxPainter(
                      tear: _tear,
                      charging: _charging,
                      ct: ct,
                      level: _level,
                      grade: _grade,
                      opened: _opened,
                      o: o,
                      secs: _secs,
                      pop: _pop.value,
                      pack: pack,
                      cardRect: cardRect,
                      tempest: widget.skin == Skin.tempest,
                      flakes: widget.skin == Skin.eclipse,
                    ),
                  ),
                ),
              ),
              // 7. Tear affordance hint under pack.
              if (widget.hint && !_charging && !_opened)
                Positioned(
                  left: 0,
                  right: 0,
                  top: pack.bottom + 26,
                  child: IgnorePointer(
                    child: Opacity(
                      opacity: (1 - _seg(_tear, 0, .25)) * intro,
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Text(L('沿虚线向右撕开', 'Tear right along the line'), style: ts(14, w: FontWeight.w600, c: C.onInkMuted)),
                          const SizedBox(width: 6),
                          Transform.translate(
                            offset: Offset(math.sin(_secs * 3.4) * 3, 0),
                            child: Icon(Icons.double_arrow_rounded, size: 15, color: C.onInkMuted),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              // 8. Reveal headline & face badge.
              Positioned(
                left: 24,
                right: 24,
                top: pad.top + math.max(24.0, (centre.dy - h / 2 - pad.top - 118) * .54),
                child: IgnorePointer(
                  child: Opacity(
                    opacity: _seg(o, 1.18, 1.54),
                    child: Transform.translate(
                      offset: Offset(0, (1 - Curves.easeOutCubic.transform(_seg(o, 1.18, 1.58))) * 14),
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        Text(widget.rare ? L('靓号', 'A lucky number') : L('你的新号码', 'Your new number'), style: ts(24, c: Colors.white)),
                        const SizedBox(height: 6),
                        Text(
                          L(
                            '${info.kind == CityKind.generic ? '美国' : info.city} · 区号 $_areaCode${widget.days == null ? '' : ' · ${widget.days} 天'}',
                            '${info.kind == CityKind.generic ? 'United States' : info.city} · area code $_areaCode${widget.days == null ? '' : ' · ${widget.days} days'}',
                          ),
                          style: ts(13, w: FontWeight.w500, c: C.onInkMuted),
                        ),
                        const SizedBox(height: 14),
                        _FaceTag(skin: widget.skin, isNew: widget.faceNew),
                      ]),
                    ),
                  ),
                ),
              ),
              // 9. Action buttons.
              Positioned(
                left: 20,
                right: 20,
                bottom: 32 + pad.bottom,
                child: IgnorePointer(
                  ignoring: !settled,
                  child: Opacity(
                    opacity: _seg(o, 1.32, 1.66),
                    child: Transform.translate(
                      offset: Offset(0, (1 - Curves.easeOutCubic.transform(_seg(o, 1.32, 1.70))) * 28),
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

  /// Foil pack view: correct left-to-right clockwise upward strip peel, immediate strip launch on charge,
  /// squash-and-stretch inhale anticipation, glowing open mouth interior, and clean sink-away on release.
  Widget _packView(double o, double ct, Rect r) {
    final pw = r.width, ph = r.height, stripH = ph * .18;
    final art = widget.pack(pw, ph);
    final col = _gradeColors[_opened ? _grade : _level];
    final secs = _secs;
    final k = pw / 200;

    // Gentle idle float before touch; accelerating micro-tremor during tear & charge.
    final idleY = !_charging && !_opened && _tear < .01 ? math.sin(secs * 2.1) * 2.5 : 0.0;
    final amp = _opened
        ? 0.0
        : _charging
            ? (1.4 + _level * 2.2) * (.45 + .55 * ct)
            : _tear * _tear * 1.4;
    final shakeX = math.sin(secs * 58) * amp;
    final shakeY = math.cos(secs * 44) * amp * .6 + idleY;

    // Squash-and-stretch anticipation breath during charge + recoil pop on launch.
    double scaleX = 1.0, scaleY = 1.0, tiltX = 0.0;
    if (_charging && !_opened) {
      // Gentle swell then tight 15% inhale squeeze right before card launch.
      final swell = math.sin(ct * math.pi * .85) * (.018 + _level * .01);
      final squeeze = Curves.easeInCubic.transform(_seg(ct, .82, 1.0));
      scaleX = 1.0 + swell + squeeze * .035;
      scaleY = 1.0 - swell * .6 - squeeze * .055;
      tiltX = squeeze * .09;
    } else if (_opened) {
      final recoil = (1 - Curves.easeOutCubic.transform(_seg(o, 0, .14)));
      scaleX = 1.0 - recoil * .025;
      scaleY = 1.0 + recoil * .04;
    }

    // Foil sheen & grade overexposure glow.
    final foilGlow = _opened
        ? (.34 + _grade * .22) * (1 - _seg(o, .06, .48))
        : _charging
            ? (.18 + ct * .28 + _level * .16)
            : _tear * .14;
    // Periodic idle metallic catchlight gliding across the pack while waiting.
    final idleSheenPhase = (!_charging && !_opened && _tear == 0) ? ((secs % 3.6) / 1.1) : -1.0;

    Widget foilOverlay(Widget child) => Stack(children: [
          child,
          if (idleSheenPhase >= 0 && idleSheenPhase <= 1)
            Positioned.fill(
              child: IgnorePointer(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment(-1.8 + idleSheenPhase * 3.6, -1),
                      end: Alignment(-1.0 + idleSheenPhase * 3.6, 1),
                      colors: const [Color(0x00FFFFFF), Color(0x28FFFFFF), Color(0x00FFFFFF)],
                    ),
                  ),
                ),
              ),
            ),
          if (foilGlow > 0)
            Positioned.fill(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  backgroundBlendMode: BlendMode.screen,
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [col[1].withValues(alpha: foilGlow.clamp(0.0, .85)), col[0].withValues(alpha: (foilGlow * .7).clamp(0.0, .7)), col[0].withValues(alpha: 0)],
                    stops: const [0, .42, 1],
                  ),
                ),
              ),
            ),
        ]);

    final strip = ClipRRect(
      borderRadius: const BorderRadius.vertical(top: Radius.circular(14)),
      child: SizedBox(width: pw, height: stripH, child: OverflowBox(alignment: Alignment.topCenter, maxHeight: ph, child: foilOverlay(art))),
    );
    final body = ClipRRect(
      borderRadius: const BorderRadius.vertical(bottom: Radius.circular(14)),
      child: SizedBox(width: pw, height: ph - stripH, child: OverflowBox(alignment: Alignment.bottomCenter, maxHeight: ph, child: foilOverlay(art))),
    );

    // Strip launches IMMEDIATELY at the start of _charge (ct: 0 → 0.44), seamlessly continuing from its peeled angle.
    final fly = _charging ? _seg(ct, 0, .44) : 0.0;
    final flyEase = Curves.easeOutCubic.transform(fly);
    final sink = _opened ? Curves.easeInCubic.transform(_seg(o, .14, .74)) : 0.0;
    final packOpacity = _opened ? (1 - _seg(o, .38, .76)) : 1.0;

    // Strip transform: clockwise (+angle) around bottomRight lifts the LEFT torn edge UPWARD!
    final stripDx = _charging ? (4 * k + flyEase * 230 * k) : (_tear * 4 * k);
    final stripDy = _charging ? (-3 * k + (-flyEase * 195 + fly * fly * 115) * k) : (-_tear * 3 * k);
    final stripAngleZ = _charging ? (.21 + flyEase * 1.35) : (_tear * .21);
    final stripAngleX = _charging ? (-.30 - flyEase * .85) : (-_tear * .30);
    final stripOpacity = _charging ? (1 - _seg(fly, .52, 1)) : 1.0;

    return Opacity(
      opacity: packOpacity.clamp(0.0, 1.0),
      child: Transform(
        alignment: Alignment.bottomCenter,
        transform: Matrix4.identity()
          ..setEntry(3, 2, .0012)
          ..translateByDouble(shakeX, shakeY, 0, 1)
          ..rotateX(tiltX)
          ..rotateZ(_opened ? 0 : math.sin(secs * 50) * .009 * (_charging ? (.6 + _level * .5) : _tear))
          ..multiply(Matrix4.diagonal3Values(scaleX, scaleY, 1)),
        child: Stack(clipBehavior: Clip.none, children: [
          // Open dark pouch mouth cavity + glowing inner lip visible once tearing/charging opens the pack.
          if (_charging || _opened)
            Positioned(
              top: stripH - 5 + sink * 360 * k,
              left: 3,
              right: 3,
              height: 11,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: const Color(0xFF0A0A10),
                  borderRadius: BorderRadius.circular(99),
                  border: Border.all(color: col[1].withValues(alpha: _opened ? (1 - _seg(o, 0, .45)) * .85 : (.55 + ct * .4)), width: 1.2),
                  boxShadow: [BoxShadow(color: col[0].withValues(alpha: _opened ? (1 - _seg(o, 0, .45)) * .7 : (.45 + ct * .4)), blurRadius: 12, spreadRadius: 1)],
                ),
              ),
            ),
          // Pack body (sinks downward smoothly after card launches).
          Positioned(
            top: stripH,
            left: 0,
            child: Transform.translate(
              offset: Offset(0, sink * 360 * k),
              child: body,
            ),
          ),
          // Foil tear strip (peels clockwise upward left→right while tearing, whips cleanly off-screen on charge).
          if (stripOpacity > 0)
            Positioned(
              top: 0,
              left: 0,
              child: Opacity(
                opacity: stripOpacity.clamp(0.0, 1.0),
                child: Transform.translate(
                  offset: Offset(stripDx, stripDy),
                  child: Transform(
                    alignment: Alignment.bottomRight,
                    transform: Matrix4.identity()
                      ..setEntry(3, 2, .0014)
                      ..rotateX(stripAngleX)
                      ..rotateZ(stripAngleZ),
                    child: strip,
                  ),
                ),
              ),
            ),
        ]),
      ),
    );
  }

  /// Card emergence & 3D hero flip:
  /// - Slides smoothly out of the open pouch showing its sleek metallic back (never colliding with the status bar).
  /// - Unfolds from upright (90°) to horizontal (0°) while sweeping to centre and executing a silky 3D Y-axis flip.
  /// - Keeps NumberCard continuously mounted so fragment shaders never flash or drop frames mid-spin.
  Widget _card(double o, double w, double h, Rect pack, Offset centre, double topPad, bool settled) {
    final s0 = (pack.width * .76) / h; // fits cleanly inside pouch width while upright
    final emerge = Curves.easeOutCubic.transform(_seg(o, 0.0, .44));
    final flipT = _seg(o, .26, _landAt);
    final posT = Curves.easeOutCubic.transform(flipT);
    final rotZT = Curves.easeInOutCubic.transform(_seg(o, .24, .96));
    final scaleT = _softOvershoot(flipT);

    // Safe emergence height: stays comfortably inside the viewport below the status bar.
    final tuckedY = pack.top + pack.height * .56;
    final halfUprightH = (w * s0) * .5;
    final minSafeY = topPad + halfUprightH + 34;
    final peakY = math.max(minSafeY, tuckedY - pack.height * .38);
    final curEmergentY = tuckedY + (peakY - tuckedY) * emerge;
    final emergentOffset = Offset(pack.center.dx - centre.dx, curEmergentY - centre.dy);

    final floatY = settled ? math.sin(_secs * 1.65) * 3.0 : 0.0;
    final at = emergentOffset * (1 - posT) + Offset(0, floatY);
    final sc = s0 + (1 - s0) * scaleT;

    final spin = _spinAngle(o);
    final showBack = math.cos(spin) < 0;
    final pitch = settled ? -_drag.dy * .38 : math.sin(flipT * math.pi) * .16;
    final yaw = spin + (settled ? _drag.dx * .46 : 0);
    final col = _gradeColors[_grade];

    final frontCard = NumberCard(
      eager: true,
      width: w,
      tilt: settled ? Offset(_drag.dx.clamp(-1.0, 1.0), _drag.dy.clamp(-1.0, 1.0)) : Offset.zero,
      face: CardFace(
        national: widget.national,
        area: _areaCode,
        skin: widget.skin,
        name: L('新号码', 'New number'),
        days: widget.days,
        badge: widget.rare ? L('✦ 靓号', '✦ Lucky') : 'NEW',
        rollNumber: _rollActive,
      ),
    );

    final sheenP = _seg(o, _landAt - .05, _landAt + .55);
    final sheenColor = _grade == 2 ? const Color(0xFFFFECB3) : (_grade == 1 ? const Color(0xFFECD1FF) : const Color(0xFFF0F6FF));

    return GestureDetector(
      onPanStart: settled ? (_) => _back.stop() : null,
      onPanUpdate: settled
          ? (d) => setState(() => _drag = Offset((_drag.dx + d.delta.dx / 135).clamp(-1.35, 1.35), (_drag.dy + d.delta.dy / 135).clamp(-1.35, 1.35)))
          : null,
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
            ..setEntry(3, 2, .00125)
            ..rotateY(yaw)
            ..rotateX(pitch)
            ..rotateZ((1 - rotZT) * math.pi / 2)
            ..multiply(Matrix4.diagonal3Values(sc, sc, 1)),
          child: SizedBox(
            width: w,
            height: h,
            child: Stack(children: [
              // Keep front mounted continuously so GPU shader faces stay warm & stutter-free across the flip.
              Opacity(
                opacity: showBack ? 0.0 : 1.0,
                child: Stack(children: [
                  frontCard,
                  if (sheenP > 0 && sheenP < 1)
                    Positioned.fill(
                      child: IgnorePointer(child: _Sheen(sheenP, sheenColor, strength: _grade == 0 ? .36 : (_grade == 1 ? .55 : .72))),
                    ),
                  if (settled && _drag.distance > .04)
                    Positioned.fill(
                      child: IgnorePointer(child: _TiltGloss(_drag)),
                    ),
                ]),
              ),
              if (showBack)
                Positioned.fill(
                  child: Transform(
                    alignment: Alignment.center,
                    transform: Matrix4.rotationY(math.pi),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(24),
                      child: RevealBack(accent: col[0]),
                    ),
                  ),
                ),
            ]),
          ),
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
          child: Text(t, style: ts(15, c: primary ? C.black : Colors.white)),
        ),
      );
}

double _seg(double t, double a, double b) => ((t - a) / (b - a)).clamp(0.0, 1.0);

/// Controlled hero settle curve: smooth rise with a refined +3.5% lock-in overshoot (never rubbery).
double _softOvershoot(double t) {
  final x = t.clamp(0.0, 1.0);
  if (x <= 0 || x >= 1) return x;
  const c1 = 0.72;
  const c3 = c1 + 1;
  return 1 + c3 * math.pow(x - 1, 3) + c1 * math.pow(x - 1, 2);
}

/// Studio background: velvet dimming, charging ambient aura behind the pack, and warm table lamp + grounded shadow for settled cards.
class _RoomPainter extends CustomPainter {
  _RoomPainter({required this.dark, required this.eclipse, required this.lamp, required this.centre, required this.card, required this.gradeTint, required this.chargeGlow, required this.packCenter});
  final double dark, lamp, chargeGlow;
  final bool eclipse;
  final Offset centre, packCenter;
  final Size card;
  final Color gradeTint;

  @override
  void paint(Canvas c, Size s) {
    final full = Offset.zero & s;
    if (dark > 0) {
      c.drawRect(full, Paint()..color = (eclipse && dark > .8 ? const Color(0xFF030306) : const Color(0xFF0B0B0D)).withValues(alpha: dark.clamp(0.0, 1.0)));
    }
    if (chargeGlow > 0) {
      final r = s.shortestSide * .68;
      c.drawCircle(
        packCenter,
        r,
        Paint()
          ..shader = RadialGradient(
            colors: [gradeTint.withValues(alpha: chargeGlow.clamp(0.0, .42)), gradeTint.withValues(alpha: 0)],
          ).createShader(Rect.fromCircle(center: packCenter, radius: r)),
      );
    }
    if (lamp > 0) {
      final pool = Offset(centre.dx, centre.dy + 16);
      c.drawRect(
        full,
        Paint()
          ..shader = RadialGradient(
            center: Alignment((pool.dx / s.width) * 2 - 1, (pool.dy / s.height) * 2 - 1),
            radius: 310 / s.shortestSide,
            colors: [const Color(0xFFFFD8A8).withValues(alpha: .24 * lamp), const Color(0x00FFD8A8)],
          ).createShader(full),
      );
      c.save();
      c.translate(centre.dx, centre.dy + card.height / 2 + 28);
      c.scale(1, .16);
      final r = card.width * .52;
      c.drawCircle(
        Offset.zero,
        r,
        Paint()
          ..shader = RadialGradient(
            colors: [Colors.black.withValues(alpha: .52 * lamp), Colors.black.withValues(alpha: 0)],
          ).createShader(Rect.fromCircle(center: Offset.zero, radius: r)),
      );
      c.restore();
    }
  }

  @override
  bool shouldRepaint(_RoomPainter o) => o.dark != dark || o.lamp != lamp || o.chargeGlow != chargeGlow || o.gradeTint != gradeTint;
}

/// Atmospheric FX layer:
/// - Idle tear shimmer along perforation line.
/// - Progressive glowing slit & micro foil sparks while dragging.
/// - Volumetric mouth plume, rising embers, and refined radial bloom during charge.
/// - Soft luminous launch burst, drifting bokeh/foil motes (framing the card, not cluttering text),
///   landing rim halo, 云雷 lightning flashes, and 日蚀 drifting gold dust.
class _FxPainter extends CustomPainter {
  _FxPainter({required this.tear, required this.charging, required this.ct, required this.level, required this.grade, required this.opened, required this.o, required this.secs, required this.pop, required this.pack, required this.cardRect, required this.tempest, required this.flakes});
  final double tear, ct, o, secs, pop;
  final int level, grade;
  final bool charging, opened, tempest, flakes;
  final Rect pack, cardRect;

  /// Luminous particles: angle, speed, spin, size, colour pick, phase, isShard.
  static final _motes = List.generate(110, (i) {
    final r = math.Random(i * 7919 + 17);
    // Spread wider left/right so motes frame the rising card cleanly rather than obscuring its centre.
    final side = i.isEven ? -1.0 : 1.0;
    final spread = side * (.22 + r.nextDouble() * 1.15);
    return (-math.pi / 2 + spread, .48 + r.nextDouble() * .92, r.nextDouble() * 10 - 5, .55 + r.nextDouble() * 1.05, r.nextInt(5), r.nextDouble(), r.nextDouble() > .55);
  });

  static final _embers = List.generate(48, (i) {
    final r = math.Random(i * 3571 + 11);
    return (r.nextDouble(), .4 + r.nextDouble() * .9, .5 + r.nextDouble() * 1.1, r.nextDouble());
  });

  static const _palette = [
    [Color(0xFFFFFFFF), Color(0xFFE6F0FF), Color(0xFFA8CBFF), Color(0xFFF5EFE4), Color(0xFF7FA8FF)],
    [Color(0xFFFFFFFF), Color(0xFFF2D4FF), Color(0xFFB87CFF), Color(0xFF8C52FF), Color(0xFFBFD4FF)],
    [Color(0xFFFFFFFF), Color(0xFFFFF0C2), Color(0xFFFFC852), Color(0xFFE69D28), Color(0xFFFFDE8A)],
  ];

  @override
  void paint(Canvas c, Size s) {
    final full = Offset.zero & s;
    final scale = pack.width / 200;
    final slitY = pack.top + pack.height * .18;
    final col = _gradeColors[opened ? grade : level];

    if (!opened) {
      // 1. Subtle animated shimmer gliding along the tear line before the user begins dragging.
      if (!charging && tear < .03) {
        final sweep = (secs % 2.3) / 1.15;
        if (sweep <= 1) {
          final sx = pack.left + 12 + sweep * (pack.width - 24);
          final alpha = math.sin(sweep * math.pi) * .72;
          final glintRect = Rect.fromCenter(center: Offset(sx, slitY), width: 54 * scale, height: 10);
          c.drawOval(
            glintRect,
            Paint()
              ..blendMode = BlendMode.plus
              ..shader = RadialGradient(colors: [Colors.white.withValues(alpha: alpha), Colors.white.withValues(alpha: 0)]).createShader(glintRect),
          );
        }
      }

      // 2. Active tear slit (aligned cleanly to the progressive left→right opening, with sparks at the moving tear point).
      if (!charging && tear > 0) {
        final x0 = pack.left + 4;
        final x1 = x0 + tear * (pack.width - 8);
        final liftLeft = math.min(pack.width * math.sin(.21 * tear) + 3 * tear, pack.height * .16);
        final spread = (12 + tear * 14) * scale;
        final glowRect = Rect.fromCenter(center: Offset((x0 + x1) / 2, slitY - liftLeft * .25), width: (x1 - x0) + spread * 2.2, height: spread * 2.1);
        c.drawOval(
          glowRect,
          Paint()
            ..blendMode = BlendMode.plus
            ..shader = RadialGradient(
              colors: [col[1].withValues(alpha: .32 + .32 * tear), col[0].withValues(alpha: (.26 + .24 * tear) * .65), col[0].withValues(alpha: 0)],
              stops: const [0, .3, 1],
            ).createShader(glowRect),
        );
        // Incandescent tear core right along the opened perforation.
        c.drawLine(
          Offset(x0, slitY - 1),
          Offset(x1, slitY - 1),
          Paint()
            ..strokeWidth = 4.5
            ..color = col[0].withValues(alpha: .85)
            ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 7),
        );
        c.drawLine(
          Offset(x0, slitY - 1),
          Offset(x1, slitY - 1),
          Paint()
            ..strokeWidth = 1.8
            ..strokeCap = StrokeCap.round
            ..color = Colors.white,
        );
        // Bright point spark & micro glints popping off the live tear tip (x1, slitY).
        final tip = Offset(x1, slitY - 1);
        c.drawCircle(
          tip,
          10 * scale,
          Paint()
            ..blendMode = BlendMode.plus
            ..shader = RadialGradient(colors: [Colors.white.withValues(alpha: .9), col[0].withValues(alpha: 0)]).createShader(Rect.fromCircle(center: tip, radius: 10 * scale)),
        );
        final spPaint = Paint()..blendMode = BlendMode.plus;
        for (var i = 0; i < 5; i++) {
          final ph = (tear * 9 + i * .23) % 1;
          final a = -math.pi * .25 - i * .35;
          final dist = ph * 22 * scale;
          final p = tip + Offset(math.cos(a) * dist, math.sin(a) * dist);
          spPaint.color = Colors.white.withValues(alpha: (1 - ph) * .8);
          c.drawCircle(p, (1.6 - ph) * scale, spPaint);
        }
      }

      // 3. Post-tear charging phase: volumetric light plume pouring from the open mouth + rising embers!
      if (charging) {
        final mouth = Offset(pack.center.dx, slitY);
        final intensity = .55 + .45 * ct + level * .22;

        // Soft upward volumetric light spill from the open mouth (unclipped radial fade, zero hard oval edge).
        final plumeR = (135 + ct * 85 + level * 52) * scale;
        final plumeOrigin = Offset(mouth.dx, slitY - 14 * scale);
        c.drawCircle(
          plumeOrigin,
          plumeR,
          Paint()
            ..blendMode = BlendMode.plus
            ..shader = RadialGradient(
              colors: [
                col[1].withValues(alpha: (.54 * intensity).clamp(0.0, .85)),
                col[0].withValues(alpha: (.30 * intensity).clamp(0.0, .60)),
                col[0].withValues(alpha: 0),
              ],
              stops: const [0, .36, 1],
            ).createShader(Rect.fromCircle(center: plumeOrigin, radius: plumeR)),
        );

        // Incandescent mouth slit highlight.
        c.drawLine(
          Offset(pack.left + 8, slitY),
          Offset(pack.right - 8, slitY),
          Paint()
            ..blendMode = BlendMode.plus
            ..strokeWidth = 6 + level * 2.5
            ..color = col[0].withValues(alpha: .85)
            ..maskFilter = MaskFilter.blur(BlurStyle.normal, 9 + level * 4.0),
        );
        c.drawLine(
          Offset(pack.left + 10, slitY),
          Offset(pack.right - 10, slitY),
          Paint()
            ..strokeWidth = 2.2 + level * .5
            ..strokeCap = StrokeCap.round
            ..color = Colors.white,
        );

        // Rising luminous embers streaming smoothly out of the open mouth (soft Gaussian glow, no hard halo rings).
        final count = const [16, 30, 46][level];
        final corePaint = Paint()..blendMode = BlendMode.plus;
        final glowPaint = Paint()
          ..blendMode = BlendMode.plus
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5.5);
        for (final (rx, spd, sz, ph) in _embers.take(count)) {
          final life = (ct * (1.35 + spd * .85) + ph) % 1;
          final x = pack.left + 14 + rx * (pack.width - 28) + math.sin(life * 8 + ph * 12) * 10 * scale;
          final y = slitY - life * (115 + level * 48) * scale;
          final a = math.sin(life * math.pi) * (.72 + level * .14);
          final r = (.85 + sz * .95) * scale;
          glowPaint.color = col[0].withValues(alpha: (a * .55).clamp(0.0, .65));
          c.drawCircle(Offset(x, y), r * 2.5, glowPaint);
          corePaint.color = (ph > .45 ? Colors.white : col[1]).withValues(alpha: a.clamp(0.0, .95));
          c.drawCircle(Offset(x, y), r, corePaint);
        }
      }

      // 4. Grade-climb pulse: organic volumetric light surge from the open mouth (no boxy wireframe stroke).
      if (pop > 0 && pop < 1) {
        final e = Curves.easeOutCubic.transform(pop);
        final fade = (1 - pop) * (1 - pop * .3);
        final origin = Offset(pack.center.dx, slitY + pack.height * .08);
        final bloomR = pack.height * (.55 + e * 1.15);
        c.drawCircle(
          origin,
          bloomR,
          Paint()
            ..blendMode = BlendMode.plus
            ..shader = RadialGradient(
              colors: [
                Colors.white.withValues(alpha: (.28 + level * .14) * fade),
                col[1].withValues(alpha: (.26 + level * .12) * fade),
                col[0].withValues(alpha: (.12 + level * .08) * fade),
                col[0].withValues(alpha: 0),
              ],
              stops: const [0, .22, .52, 1],
            ).createShader(Rect.fromCircle(center: origin, radius: bloomR)),
        );
        // Subtle horizontal optical flare across the open mouth on grade escalation.
        final flareW = pack.width * (1.1 + e * .9);
        final flareRect = Rect.fromCenter(center: Offset(pack.center.dx, slitY), width: flareW, height: (14 + level * 6) * scale * (1 - e * .4));
        c.drawOval(
          flareRect,
          Paint()
            ..blendMode = BlendMode.plus
            ..shader = RadialGradient(
              colors: [Colors.white.withValues(alpha: (.65 + level * .15) * fade), col[1].withValues(alpha: .35 * fade), col[0].withValues(alpha: 0)],
              stops: const [0, .35, 1],
            ).createShader(flareRect),
        );
      }
      return;
    }

    // ---------------- OPENED PHASE ----------------
    final mouth = Offset(pack.center.dx, slitY);

    // 1. Soft radial launch bloom from the mouth (cinematic glow instead of harsh full-screen rectangle).
    final fl = _seg(o, 0, const [.26, .34, .44][grade]);
    if (fl < 1) {
      final fade = Curves.easeOutCubic.transform(1 - fl);
      final r = s.longestSide * (.48 + fl * .42);
      c.drawCircle(
        mouth,
        r,
        Paint()
          ..blendMode = BlendMode.plus
          ..shader = RadialGradient(
            colors: [
              Colors.white.withValues(alpha: const [.34, .48, .66][grade] * fade),
              col[1].withValues(alpha: const [.22, .36, .54][grade] * fade),
              col[0].withValues(alpha: 0),
            ],
            stops: const [0, .35, 1],
          ).createShader(Rect.fromCircle(center: mouth, radius: r)),
      );
    }

    // 2. Luminous atmospheric sparks, 4-point star glints & softly blurred light dust (no hard bullseye circles).
    final cf = _seg(o, .02, .02 + const [1.15, 1.55, 2.05][grade]);
    if (cf > 0 && cf < 1) {
      final e = Curves.easeOutCubic.transform(cf);
      final corePaint = Paint()..blendMode = BlendMode.plus;
      final glowPaint = Paint()
        ..blendMode = BlendMode.plus
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 6.0);
      final count = const [30, 62, 102][grade];
      for (final (a, v, spin, sz, ci, ph, isShard) in _motes.take(count)) {
        final d = v * (200 + grade * 65) * e;
        final driftX = math.sin(cf * 5 + ph * 9) * 14;
        final p = mouth + Offset(math.cos(a) * d + driftX, math.sin(a) * d + cf * cf * 220 * (.45 + ph * .55));
        final fade = (1 - _seg(cf, .55, 1)) * (.45 + .55 * math.sin((cf * 8 + ph * 6) * math.pi).abs());
        final baseColor = _palette[grade][ci];
        if (isShard) {
          // Crisp twinkling 4-point star glint / foil spark.
          c.save();
          c.translate(p.dx, p.dy);
          c.rotate(spin * cf * .5 + ph * 6);
          final shimmer = math.cos((cf * 5 + ph) * math.pi * 2).abs().clamp(.25, 1.0);
          final arm = (3.4 + sz * 3.2) * scale * shimmer;
          final thin = arm * .22;
          corePaint.color = baseColor.withValues(alpha: (fade * .92).clamp(0.0, .95));
          final star = Path()
            ..moveTo(0, -arm)
            ..quadraticBezierTo(thin * .4, -thin * .4, arm, 0)
            ..quadraticBezierTo(thin * .4, thin * .4, 0, arm)
            ..quadraticBezierTo(-thin * .4, thin * .4, -arm, 0)
            ..quadraticBezierTo(-thin * .4, -thin * .4, 0, -arm)
            ..close();
          c.drawPath(star, corePaint);
          c.restore();
        } else {
          // Soft Gaussian-blurred glowing dust mote.
          final r = (.95 + sz * 1.1) * scale;
          glowPaint.color = col[0].withValues(alpha: (fade * .48).clamp(0.0, .55));
          c.drawCircle(p, r * 2.8, glowPaint);
          corePaint.color = baseColor.withValues(alpha: (fade * .92).clamp(0.0, .95));
          c.drawCircle(p, r, corePaint);
        }
      }
    }

    // 3. Landing contact rim-halo breathing softly around the landed card border.
    final halo = _seg(o, _landAt - .06, _landAt + .68);
    if (halo > 0 && halo < 1) {
      final pulse = math.sin(halo * math.pi);
      final expand = Curves.easeOutCubic.transform(halo);
      final alpha = pulse * const [.30, .52, .74][grade];
      c.drawRRect(
        RRect.fromRectAndRadius(cardRect.inflate(2 + expand * 16), Radius.circular(24 + expand * 6)),
        Paint()
          ..blendMode = BlendMode.plus
          ..style = PaintingStyle.stroke
          ..strokeWidth = (2.4 + grade * .9) * (1 - expand * .6)
          ..maskFilter = MaskFilter.blur(BlurStyle.normal, 7 + grade * 3.0)
          ..color = col[1].withValues(alpha: alpha),
      );
    }

    // 4. 云雷: atmospheric lightning flash aligned cleanly to _landAt.
    if (tempest) {
      for (final (at, a) in const [(_landAt - .02, .48), (_landAt + .12, .42), (_landAt + .58, .26)]) {
        final k = _seg(o, at, at + .18);
        if (k > 0 && k < 1) {
          c.drawRect(full, Paint()..color = const Color(0xFFC8E1FF).withValues(alpha: a * (1 - k)));
        }
      }
    }

    // 5. 日蚀: drifting golden dust after the diamond ring lands.
    if (flakes && o > _landAt + .08) {
      final a0 = _seg(o, _landAt + .08, _landAt + .68);
      final paint = Paint()..blendMode = BlendMode.plus;
      for (final (_, _, spin, sz, _, ph, _) in _motes.take(36)) {
        final y = ((ph + (secs * .045 * (1 + sz))) % 1) * s.height;
        final x = ph * s.width + math.sin(secs * 1.2 + spin) * 14;
        final twinkle = .45 + .55 * math.sin(secs * 3.6 + spin);
        paint.color = const Color(0xFFFFDE8A).withValues(alpha: .58 * a0 * twinkle);
        c.drawCircle(Offset(x, y), 1.4 + sz * 1.1, paint);
      }
    }
  }

  @override
  bool shouldRepaint(_FxPainter o) => true;
}

/// Under the reveal copy: which face this number got, tinted in the grade's colour (no grade words or stars).
class _FaceTag extends StatelessWidget {
  const _FaceTag({required this.skin, required this.isNew});
  final Skin skin;
  final bool isNew;

  @override
  Widget build(BuildContext context) {
    final gold = revealGrade(skin) == 2;
    final tint = _gradeColors[revealGrade(skin)][0];
    final label = skinNames[skin] ?? '';
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 6),
        decoration: BoxDecoration(
          color: tint.withValues(alpha: .20),
          border: Border.all(color: tint.withValues(alpha: gold ? .82 : .52)),
          borderRadius: BorderRadius.circular(99),
        ),
        child: Text(label, style: ts(12.5, w: FontWeight.w700, c: Colors.white)),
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

/// Diagonal specular light band sweeping across the landed card, [p] 0 → 1.
class _Sheen extends StatelessWidget {
  const _Sheen(this.p, this.color, {this.strength = .55});
  final double p;
  final Color color;
  final double strength;

  @override
  Widget build(BuildContext context) {
    if (p <= 0 || p >= 1) return const SizedBox.shrink();
    final x = -1.7 + Curves.easeInOutCubic.transform(p) * 3.4;
    return ClipRRect(
      borderRadius: BorderRadius.circular(24),
      child: DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment(x - .45, -1),
            end: Alignment(x + .45, 1),
            colors: [color.withValues(alpha: 0), color.withValues(alpha: strength), color.withValues(alpha: 0)],
          ),
        ),
      ),
    );
  }
}

/// Live subtle specular reflection tracking finger tilt after the card settles.
class _TiltGloss extends StatelessWidget {
  const _TiltGloss(this.drag);
  final Offset drag;

  @override
  Widget build(BuildContext context) {
    final intensity = (drag.distance * .20).clamp(0.0, .24);
    return ClipRRect(
      borderRadius: BorderRadius.circular(24),
      child: DecoratedBox(
        decoration: BoxDecoration(
          gradient: RadialGradient(
            center: Alignment((-drag.dx * .75).clamp(-1.0, 1.0), (-drag.dy * .75).clamp(-1.0, 1.0)),
            radius: .9,
            colors: [Colors.white.withValues(alpha: intensity), const Color(0x00FFFFFF)],
          ),
        ),
      ),
    );
  }
}
