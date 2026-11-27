import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';

/// Two soft colour fields behind the page that follow the current card (or pack).
class Ambient {
  static final notifier = ValueNotifier<List<Color>>(const [Color(0xFF7457FF), Color(0xFFFF4FB8)]);
  static void set(List<Color> c) {
    if (notifier.value[0] != c[0] || notifier.value[1] != c[1]) notifier.value = c;
  }
}

/// Drawn as radial gradients rather than blurring two shapes: a full-screen blur had to be recomputed on every frame
/// the app drew, and was the single largest cost of a frame. The gradient falls off like the blur did.
class AmbientView extends StatelessWidget {
  const AmbientView({super.key});
  @override
  Widget build(BuildContext context) {
    final s = MediaQuery.sizeOf(context);
    return IgnorePointer(
      child: RepaintBoundary(
        child: ValueListenableBuilder<List<Color>>(
          valueListenable: Ambient.notifier,
          builder: (_, c, _) => Stack(clipBehavior: Clip.none, children: [
            _blob(c[0], Offset(-s.width * .1 + s.width * .375, s.height * .18), s.width * .75, s.height * .36),
            _blob(c[1], Offset(s.width * 1.15 - s.width * .325, s.height * .14 + s.height * .15), s.width * .65, s.height * .3),
          ]),
        ),
      ),
    );
  }

  /// An ellipse of [w]×[h] centred on [at], softened by about the 60 px the blur used to spread it.
  Widget _blob(Color c, Offset at, double w, double h) {
    const spread = 120.0;
    final rw = w / 2 + spread, rh = h / 2 + spread;
    return Positioned(
      left: at.dx - rw,
      top: at.dy - rh,
      width: rw * 2,
      height: rw * 2,
      child: Transform(
        alignment: Alignment.topCenter,
        transform: Matrix4.diagonal3Values(1, rh / rw, 1),
        child: TweenAnimationBuilder<Color?>(
          tween: ColorTween(end: c),
          duration: const Duration(milliseconds: 1100),
          curve: Curves.easeOutCubic,
          builder: (_, col, _) {
            final k = col ?? c;
            // On the dark page the same colour reads twice as loud: soften it.
            final f = Look.dark ? .55 : 1.0;
            final inner = (w / 2 - spread) / rw;
            return DecoratedBox(
              decoration: BoxDecoration(
                gradient: RadialGradient(
                  colors: [k.withValues(alpha: .55 * f), k.withValues(alpha: .55 * f), k.withValues(alpha: .27 * f), k.withValues(alpha: 0)],
                  stops: [0, inner.clamp(0.0, .6), (w / 2) / rw, 1],
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
