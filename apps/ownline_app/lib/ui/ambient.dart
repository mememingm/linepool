import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:sensors_plus/sensors_plus.dart';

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
            final inner = (w / 2 - spread) / rw;
            return DecoratedBox(
              decoration: BoxDecoration(
                gradient: RadialGradient(
                  colors: [k.withValues(alpha: .55), k.withValues(alpha: .55), k.withValues(alpha: .27), k.withValues(alpha: 0)],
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

/// Device tilt from the accelerometer, smoothed, in -1..1 on each axis. Drives card and pack reflections.
class Tilt {
  static final notifier = ValueNotifier<Offset>(Offset.zero);
  static StreamSubscription<AccelerometerEvent>? _sub;
  static Offset _v = Offset.zero;
  static int updates = 0;

  static void start() {
    _sub ??= accelerometerEventStream(samplingPeriod: SensorInterval.gameInterval).listen((e) {
      final target = Offset((-e.x / 4).clamp(-1.0, 1.0), ((e.y - 7) / 4).clamp(-1.0, 1.0));
      _v = Offset.lerp(_v, target, .12)!;
      if ((_v - notifier.value).distance > .01) {
        notifier.value = _v;
        updates++;
      }
    }, onError: (Object _) {}, cancelOnError: true);
  }

  static void stop() {
    _sub?.cancel();
    _sub = null;
  }
}
