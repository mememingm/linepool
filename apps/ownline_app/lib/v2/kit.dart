import 'package:material_ui/material_ui.dart';
import 'package:path_drawing/path_drawing.dart';

import 'lab.dart';
import 'tokens.dart';

/// The v2 component set. Pages compose these; they do not draw their own buttons, rows or cards.

// ---------------------------------------------------------------- icons

/// One line-icon family: 24-unit grid, 1.5 stroke, round caps and joins (selected: 2.0).
enum VI { inbox, phone, plus, user, down, right, back, copy, check, close }

const _iconPaths = {
  VI.inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.7 4H7.3a2 2 0 0 0-1.8 1.1z'],
  VI.phone: ['M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z', 'M12 18h.01'],
  VI.plus: ['M12 5v14', 'M5 12h14'],
  VI.user: ['M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0z', 'M4 21a8 8 0 0 1 16 0'],
  VI.down: ['m6 9 6 6 6-6'],
  VI.right: ['m9 6 6 6-6 6'],
  VI.back: ['m15 18-6-6 6-6'],
  VI.copy: ['M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z', 'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2'],
  VI.check: ['M20 6 9 17l-5-5'],
  VI.close: ['M18 6 6 18', 'm6 6 12 12'],
};

final _parsed = {for (final e in _iconPaths.entries) e.key: [for (final d in e.value) parseSvgPathData(d)]};

class VIcon extends StatelessWidget {
  const VIcon(this.icon, {super.key, this.size = 20, this.color, this.bold = false});
  final VI icon;
  final double size;
  final Color? color;
  final bool bold;
  @override
  Widget build(BuildContext context) => CustomPaint(
      size: Size.square(size), painter: _IconPainter(_parsed[icon]!, color ?? DefaultTextStyle.of(context).style.color ?? V.ink, bold ? 2.0 : 1.5));
}

class _IconPainter extends CustomPainter {
  _IconPainter(this.paths, this.color, this.stroke);
  final List<Path> paths;
  final Color color;
  final double stroke;
  @override
  void paint(Canvas canvas, Size size) {
    final k = size.width / 24;
    canvas.scale(k);
    final p = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = stroke
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    for (final path in paths) {
      canvas.drawPath(path, p);
    }
  }

  @override
  bool shouldRepaint(_IconPainter o) => o.color != color || o.stroke != stroke || o.paths != paths;
}

// ---------------------------------------------------------------- press

/// Everything tappable presses the same way: shrinks a little and darkens a touch, at once (no ripple).
class Pressable extends StatefulWidget {
  const Pressable({super.key, required this.child, this.onTap, this.onLongPress, this.radius = R.md, this.haptic = false});
  final Widget child;
  final VoidCallback? onTap, onLongPress;
  final double radius;
  final bool haptic;
  @override
  State<Pressable> createState() => _PressableState();
}

class _PressableState extends State<Pressable> {
  bool _down = false;
  void _set(bool v) {
    if (v != _down) setState(() => _down = v);
  }

  @override
  Widget build(BuildContext context) {
    final enabled = widget.onTap != null || widget.onLongPress != null;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTapDown: enabled ? (_) => _set(true) : null,
      onTapUp: enabled ? (_) => _set(false) : null,
      onTapCancel: enabled ? () => _set(false) : null,
      onTap: widget.onTap == null
          ? null
          : () {
              if (widget.haptic) Hx.select();
              widget.onTap!();
            },
      onLongPress: widget.onLongPress,
      child: ValueListenableBuilder<double>(
        valueListenable: Lab.pressScale,
        builder: (_, scale, child) => AnimatedScale(
          scale: _down ? scale : 1,
          duration: Mo.press,
          curve: Mo.out,
          child: AnimatedContainer(
            duration: Mo.press,
            foregroundDecoration: BoxDecoration(
                color: _down ? V.pressTint : V.clear, borderRadius: BorderRadius.circular(widget.radius)),
            child: child,
          ),
        ),
        child: widget.child,
      ),
    );
  }
}

// ---------------------------------------------------------------- containers

/// The one card: medium radius, a little lighter than the page, no shadow, no border.
class VCard extends StatelessWidget {
  const VCard({super.key, required this.child, this.padding = EdgeInsets.zero});
  final Widget child;
  final EdgeInsets padding;
  @override
  Widget build(BuildContext context) => Container(
        padding: padding,
        decoration: BoxDecoration(color: V.surface, borderRadius: BorderRadius.circular(R.md)),
        child: child,
      );
}

/// A card of rows with inset hairlines between them.
class VGroup extends StatelessWidget {
  const VGroup({super.key, required this.children});
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => VCard(
        child: Column(children: [
          for (var i = 0; i < children.length; i++) ...[
            if (i > 0) const Padding(padding: EdgeInsets.only(left: S.x4), child: SizedBox(height: .5, width: double.infinity, child: ColoredBox(color: V.line))),
            children[i],
          ],
        ]),
      );
}

/// Left: main line + optional light line. Right: a value or a chevron, right-aligned.
class VRow extends StatelessWidget {
  const VRow({super.key, required this.title, this.sub, this.trailing, this.onTap, this.chevron = true});
  final Widget title;
  final Widget? sub, trailing;
  final VoidCallback? onTap;
  final bool chevron;
  @override
  Widget build(BuildContext context) => Pressable(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: S.x4, vertical: 14),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                DefaultTextStyle(style: T.body, child: title),
                if (sub != null) DefaultTextStyle(style: T.cap, maxLines: 2, overflow: TextOverflow.ellipsis, child: sub!),
              ]),
            ),
            if (trailing != null) ...[const SizedBox(width: S.x3), DefaultTextStyle(style: T.cap.c(V.ink3), child: trailing!)],
            if (onTap != null && chevron) ...[const SizedBox(width: S.x1), const VIcon(VI.right, size: 16, color: V.ink3)],
          ]),
        ),
      );
}

// ---------------------------------------------------------------- buttons

/// Primary: solid ink, at most one per screen.
class PrimaryButton extends StatelessWidget {
  const PrimaryButton(this.label, {super.key, this.onTap});
  final String label;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Pressable(
        onTap: onTap,
        radius: R.full,
        haptic: true,
        child: AnimatedOpacity(
          opacity: onTap == null ? .4 : 1,
          duration: Mo.base,
          child: Container(
            height: 52,
            alignment: Alignment.center,
            decoration: BoxDecoration(color: V.ink, borderRadius: BorderRadius.circular(R.full)),
            child: Text(label, style: T.body.b.c(V.onInk)),
          ),
        ),
      );
}

/// Secondary: light fill, ink text.
class SecondaryButton extends StatelessWidget {
  const SecondaryButton(this.label, {super.key, this.onTap});
  final String label;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Pressable(
        onTap: onTap,
        radius: R.full,
        haptic: true,
        child: Container(
          height: 44,
          padding: const EdgeInsets.symmetric(horizontal: S.x6),
          alignment: Alignment.center,
          decoration: BoxDecoration(color: V.surface, borderRadius: BorderRadius.circular(R.full)),
          child: Text(label, style: T.body.b),
        ),
      );
}

/// A small pill: the number switcher, filters.
class VChip extends StatelessWidget {
  const VChip({super.key, required this.child, this.onTap, this.onLongPress});
  final Widget child;
  final VoidCallback? onTap, onLongPress;
  @override
  Widget build(BuildContext context) => Pressable(
        onTap: onTap,
        onLongPress: onLongPress,
        radius: R.full,
        haptic: true,
        child: Container(
          height: 34,
          padding: const EdgeInsets.symmetric(horizontal: S.x3),
          decoration: BoxDecoration(color: V.surface, borderRadius: BorderRadius.circular(R.full)),
          child: DefaultTextStyle(style: T.cap, child: Row(mainAxisSize: MainAxisSize.min, children: [child])),
        ),
      );
}

/// Status dot. Always next to words, never colour alone.
class Dot extends StatelessWidget {
  const Dot(this.color, {super.key});
  final Color color;
  @override
  Widget build(BuildContext context) => Container(width: 7, height: 7, decoration: BoxDecoration(color: color, shape: BoxShape.circle));
}

// ---------------------------------------------------------------- sheet

/// Every secondary flow opens in this bottom sheet (the only thing allowed a soft shadow).
Future<X?> showVSheet<X>(BuildContext context, {required String title, required Widget Function(BuildContext) builder}) {
  return showModalBottomSheet<X>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierColor: V.scrim,
    builder: (ctx) => Container(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * .82),
      decoration: const BoxDecoration(
        color: V.bg,
        borderRadius: BorderRadius.vertical(top: Radius.circular(R.md)),
        boxShadow: Elev.float,
      ),
      child: SafeArea(
        top: false,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const SizedBox(height: S.x2),
          Center(child: Container(width: 36, height: 4, decoration: BoxDecoration(color: V.line, borderRadius: BorderRadius.circular(R.full)))),
          Padding(padding: const EdgeInsets.fromLTRB(S.side, S.x4, S.side, S.x3), child: Text(title, style: T.title)),
          Flexible(child: builder(ctx)),
        ]),
      ),
    ),
  );
}
