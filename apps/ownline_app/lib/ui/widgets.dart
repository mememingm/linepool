import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:path_drawing/path_drawing.dart';

import 'package:flutter/services.dart';

import '../core/i18n.dart';
import '../core/sender.dart';
import '../core/theme.dart';
import 'paint/brand_icons.dart';
import '../core/track.dart';

/// Shrinks a little under the finger and springs back: the basic "this is touchable" feel.
class Press extends StatefulWidget {
  const Press({super.key, required this.child, this.onTap, this.onDown, this.scale = .95});
  final Widget child;
  final VoidCallback? onTap;

  /// The finger has landed (before it is known to be a tap): a chance to start work the tap will need.
  final VoidCallback? onDown;
  final double scale;

  /// The rect of the control tapped last, and when.
  static (Rect, DateTime)? lastTapped;

  @override
  State<Press> createState() => _PressState();
}

class _PressState extends State<Press> {
  bool _down = false;

  /// Remembers where this control is on screen as it is tapped, so a page it opens can grow out of it (ZoomRoute).
  void _mark() {
    final box = context.findRenderObject();
    if (box is RenderBox && box.hasSize) Press.lastTapped = (box.localToGlobal(Offset.zero) & box.size, DateTime.now());
  }

  @override
  Widget build(BuildContext context) => GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (_) {
          _mark();
          widget.onDown?.call();
          setState(() => _down = true);
        },
        onTapCancel: () => setState(() => _down = false),
        onTapUp: (_) => setState(() => _down = false),
        onTap: widget.onTap,
        child: AnimatedScale(scale: _down ? widget.scale : 1, duration: _down ? const Duration(milliseconds: 90) : M.mid, curve: M.spring, child: widget.child),
      );
}

/// Digits roll into place like a slot machine, each column a little later than the one before.
class RollingText extends StatefulWidget {
  const RollingText(this.text, {super.key, required this.style, this.delay = Duration.zero, this.stagger = const Duration(milliseconds: 55), this.duration = const Duration(milliseconds: 1000)});
  final String text;
  final TextStyle style;
  final Duration delay, stagger, duration;
  @override
  State<RollingText> createState() => _RollingTextState();
}

class _RollingTextState extends State<RollingText> with SingleTickerProviderStateMixin {
  late final AnimationController _c;
  late List<List<int>> _strips;
  @override
  void initState() {
    super.initState();
    final total = widget.delay + widget.duration + widget.stagger * widget.text.length;
    _c = AnimationController(vsync: this, duration: total)..forward();
    _build();
  }

  void _build() {
    final r = math.Random();
    _strips = [
      for (var i = 0; i < widget.text.length; i++)
        if (RegExp(r'\d').hasMatch(widget.text[i])) [for (var k = 0; k < 9 + i; k++) r.nextInt(10), int.parse(widget.text[i])] else const <int>[]
    ];
  }

  @override
  void didUpdateWidget(RollingText old) {
    super.didUpdateWidget(old);
    if (old.text != widget.text) {
      _build();
      _c.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final h = (widget.style.fontSize ?? 20) * 1.12;
    final total = _c.duration!.inMicroseconds;
    return AnimatedBuilder(
      animation: _c,
      builder: (context, _) => Row(mainAxisSize: MainAxisSize.min, children: [
        for (var i = 0; i < widget.text.length; i++)
          if (_strips[i].isEmpty)
            Text(widget.text[i], style: widget.style.copyWith(height: 1.12))
          else
            Builder(builder: (_) {
              final start = (widget.delay + widget.stagger * i).inMicroseconds / total;
              final end = math.min(1.0, start + widget.duration.inMicroseconds / total);
              final t = const Cubic(.15, .85, .25, 1).transform(((_c.value - start) / (end - start)).clamp(0.0, 1.0));
              final n = _strips[i].length - 1;
              // A window one digit tall over a column of digits that slides up; soft vertical edge fade while rolling.
              final rolling = t > 0 && t < 1;
              Widget digit = ClipRect(
                child: Align(
                  alignment: Alignment.topCenter,
                  heightFactor: 1 / (n + 1),
                  child: Transform.translate(
                    offset: Offset(0, -t * n * h),
                    child: Column(mainAxisSize: MainAxisSize.min, children: [for (final d in _strips[i]) SizedBox(height: h, child: Text('$d', style: widget.style.copyWith(height: 1.12)))]),
                  ),
                ),
              );
              if (rolling) {
                digit = ShaderMask(
                  blendMode: BlendMode.dstIn,
                  shaderCallback: (r) => const LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [Color(0x00FFFFFF), Colors.white, Colors.white, Color(0x00FFFFFF)],
                    stops: [0.0, 0.18, 0.82, 1.0],
                  ).createShader(r),
                  child: digit,
                );
              }
              return digit;
            }),
      ]),
    );
  }
}

/// The breathing green "receiving" dot.
class LiveDot extends StatefulWidget {
  const LiveDot({super.key, this.color = C.live});
  final Color color;
  @override
  State<LiveDot> createState() => _LiveDotState();
}

class _LiveDotState extends State<LiveDot> with SingleTickerProviderStateMixin {
  // Two pulses when the dot appears say "live", then it rests. A pulse that never stops kept the whole screen
  // redrawing 60 times a second while nothing was happening.
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 2400))..repeat(count: 2);
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RepaintBoundary(
      child: AnimatedBuilder(
        animation: _c,
        builder: (_, _) {
          final t = Curves.easeOut.transform((_c.value / .7).clamp(0.0, 1.0));
          return Container(
            width: 7,
            height: 7,
            decoration: BoxDecoration(color: widget.color, shape: BoxShape.circle, boxShadow: [
              BoxShadow(color: widget.color.withValues(alpha: .6 * (1 - t)), spreadRadius: 9 * t),
            ]),
          );
        },
      ));
}

/// Letter avatar in the sender's colour.
class Ava extends StatelessWidget {
  const Ava(this.letter, this.color, {super.key, this.size = 40, this.service});

  /// The sender's own mark when we know the service (OpenAI, Instagram, …), its first letter otherwise.
  Ava.of(SenderLabel who, {Key? key, double size = 40}) : this(who.initial, who.color, key: key, size: size, service: who.service);
  final String letter;
  final Color color;
  final double size;
  final String? service;
  @override
  Widget build(BuildContext context) {
    final brand = brandIcons[service];
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: brand?.color ?? color, borderRadius: BorderRadius.circular(size * .32)),
      child: brand == null
          ? Text(letter, style: ts(size * .38, w: FontWeight.w800, c: Colors.white))
          : CustomPaint(size: Size.square(size * .56), painter: _GlyphPainter(brand)),
    );
  }
}

/// Parsed glyphs, kept: the same few senders repeat on every screen.
final _glyphs = <String, Path>{};

class _GlyphPainter extends CustomPainter {
  _GlyphPainter(this.icon);
  final BrandIcon icon;
  @override
  void paint(Canvas c, Size s) {
    final path = _glyphs.putIfAbsent(icon.path, () => parseSvgPathData(icon.path));
    c.scale(s.width / 24);
    c.drawPath(path, Paint()..color = icon.color.computeLuminance() > .6 ? const Color(0xFF111111) : Colors.white);
  }

  @override
  bool shouldRepaint(_GlyphPainter old) => old.icon != icon;
}

/// Frosted rounded panel used for tiles and list rows.
class Glass extends StatelessWidget {
  const Glass({super.key, required this.child, this.padding = const EdgeInsets.all(14), this.radius = 22, this.border});
  final Widget child;
  final EdgeInsets padding;
  final double radius;
  final Color? border;
  @override
  Widget build(BuildContext context) => AnimatedContainer(
        duration: M.slow,
        curve: M.ease,
        padding: padding,
        decoration: BoxDecoration(
          color: C.surface,
          borderRadius: BorderRadius.circular(radius),
          border: Border.all(color: border ?? const Color(0x08000000), width: border == null ? 1 : 2),
        ),
        child: child,
      );
}

/// Fades the page colour in under the status bar so scrolled content never collides with the clock and icons.
class TopScrim extends StatelessWidget {
  const TopScrim({super.key});
  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    return Positioned(
      left: 0,
      right: 0,
      top: 0,
      height: top + 12,
      child: IgnorePointer(
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [C.bg, C.bg.withValues(alpha: .85), C.bg.withValues(alpha: 0)], stops: const [0, .6, 1]),
          ),
        ),
      ),
    );
  }
}

/// 中 | EN: switches the whole app's language (saved on the phone). [dark] = on the dark sign-in stage.
class LangSwitch extends StatelessWidget {
  const LangSwitch({super.key, this.dark = false});
  final bool dark;
  @override
  Widget build(BuildContext context) {
    final on = dark ? Colors.white : C.ink;
    final off = dark ? const Color(0x99FFFFFF) : C.muted;
    Widget seg(String t, bool english) {
      final sel = Lang.en == english;
      return GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: sel
            ? null
            : () {
                HapticFeedback.selectionClick();
                Track.event('lang_set', {'lang': english ? 'en' : 'zh'});
                Lang.set(english);
              },
        child: AnimatedContainer(
          duration: M.fast,
          height: 30,
          padding: const EdgeInsets.symmetric(horizontal: 12),
          alignment: Alignment.center,
          decoration: BoxDecoration(color: sel ? on : Colors.transparent, borderRadius: BorderRadius.circular(99)),
          child: Text(t, style: ts(13, w: FontWeight.w800, c: sel ? (dark ? const Color(0xFF09090B) : C.onInk) : off)),
        ),
      );
    }

    return Semantics(
      label: 'Language',
      child: Container(
        padding: const EdgeInsets.all(3),
        decoration: BoxDecoration(color: dark ? const Color(0x1FFFFFFF) : C.hair, borderRadius: BorderRadius.circular(99)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [seg('中', false), seg('EN', true)]),
      ),
    );
  }
}

/// 深色模式 on/off (2026-11-26: the user preferred a plain switch to 自动 | 浅 | 深). Untouched, the app follows the
/// phone; the first flip fixes the choice.
class LookSwitch extends StatelessWidget {
  const LookSwitch({super.key});
  @override
  Widget build(BuildContext context) {
    final on = Look.dark;
    return Semantics(
      label: L('深色模式', 'Dark mode'),
      toggled: on,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () {
          HapticFeedback.selectionClick();
          Track.event('theme_set', {'dark': !on});
          Look.set(!on);
        },
        child: AnimatedContainer(
          duration: M.fast,
          curve: M.ease,
          width: 50,
          height: 30,
          padding: const EdgeInsets.all(3),
          decoration: BoxDecoration(color: on ? C.ink : C.line, borderRadius: BorderRadius.circular(99)),
          child: AnimatedAlign(
            duration: M.fast,
            curve: M.spring,
            alignment: on ? Alignment.centerRight : Alignment.centerLeft,
            child: Container(
              width: 24,
              height: 24,
              decoration: BoxDecoration(color: on ? C.onInk : Colors.white, shape: BoxShape.circle, boxShadow: const [BoxShadow(color: Color(0x22000000), blurRadius: 3, offset: Offset(0, 1))]),
              child: Icon(on ? Icons.dark_mode_rounded : Icons.light_mode_rounded, size: 14, color: on ? C.ink : C.muted),
            ),
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The shared component set (2026-11-24). Pages build from these instead of drawing their own look-alike copies, so a
// group, a row, a chip and a button are the same thing on every screen.

/// A rounded group of rows on the paper surface, hairlines between them (inset past the row icon).
class Group extends StatelessWidget {
  const Group({super.key, required this.children});
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => Container(
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
        child: Column(children: [
          for (var i = 0; i < children.length; i++) ...[
            if (i > 0) Padding(padding: EdgeInsets.only(left: 58), child: Divider(height: 1, thickness: 1, color: C.hair)),
            children[i],
          ],
        ]),
      );
}

/// One row of a [Group]: icon, title, an optional short detail, and a chevron (or the "opens outside" mark).
class ListRow extends StatelessWidget {
  const ListRow({super.key, required this.icon, required this.title, required this.onTap, this.detail, this.external = false, this.trailing});
  final IconData icon;
  final String title;
  final String? detail;
  final VoidCallback? onTap;
  final bool external;
  /// Replaces the detail and chevron (e.g. a switch that works in place).
  final Widget? trailing;
  @override
  Widget build(BuildContext context) => Press(
        scale: .98,
        onTap: onTap,
        child: SizedBox(
          height: 56,
          child: Row(children: [
            const SizedBox(width: 18),
            Icon(icon, size: 20, color: C.muted),
            const SizedBox(width: 20),
            Text(title, style: ts(15, w: FontWeight.w500)),
            const SizedBox(width: 12),
            if (trailing != null) ...[const Spacer(), trailing!, const SizedBox(width: 12)] else ...[
              Expanded(child: Text(detail ?? '', textAlign: TextAlign.right, style: ts(13, w: FontWeight.w500, c: C.muted), overflow: TextOverflow.ellipsis)),
              Padding(
                padding: const EdgeInsets.only(left: 4, right: 12),
                child: Icon(external ? Icons.open_in_new_rounded : Icons.chevron_right_rounded, size: 20, color: C.muted),
              ),
            ],
          ]),
        ),
      );
}

/// A small light chip at the top of a page: an optional icon and a label (pick a number, area, balance…).
class Pill extends StatelessWidget {
  const Pill({super.key, required this.label, this.icon, this.trailingIcon, this.onTap});
  final String label;
  final IconData? icon, trailingIcon;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Press(
        onTap: onTap,
        child: Container(
          height: 36,
          padding: EdgeInsets.only(left: 12, right: trailingIcon == null ? 12 : 8),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(99)),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            if (icon != null) ...[Icon(icon, size: 16, color: C.ink), const SizedBox(width: 6)],
            Text(label, style: ts(13)),
            if (trailingIcon != null) ...[const SizedBox(width: 2), Icon(trailingIcon, size: 16, color: C.muted)],
          ]),
        ),
      );
}

/// The page's one main action: a full-width ink pill. [onTap] null = disabled.
class InkButton extends StatelessWidget {
  const InkButton(this.label, {super.key, required this.onTap, this.icon});
  final String label;
  final IconData? icon;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Press(
        onTap: onTap,
        child: AnimatedOpacity(
          duration: M.fast,
          opacity: onTap == null ? .4 : 1,
          child: Container(
            height: 54,
            alignment: Alignment.center,
            decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              if (icon != null) ...[Icon(icon, size: 18, color: C.onInk), const SizedBox(width: 8)],
              Text(label, style: ts(15, c: C.onInk)),
            ]),
          ),
        ),
      );
}
