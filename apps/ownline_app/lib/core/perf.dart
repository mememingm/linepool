

import 'package:flutter/scheduler.dart';

import '../ui/ambient.dart';

/// Frame-time log for tuning, only in builds made with --dart-define=PERF=1.
/// Every second with frames prints: frames, build avg/max, raster avg/max, frames over 16.7 ms.
class Perf {
  static const on = bool.fromEnvironment('PERF');
  static final _f = <FrameTiming>[];
  static DateTime _last = DateTime.now();

  static void start() {
    if (!on) return;
    SchedulerBinding.instance.addTimingsCallback((ts) {
      _f.addAll(ts);
      final now = DateTime.now();
      if (now.difference(_last).inMilliseconds < 1000 || _f.isEmpty) return;
      _last = now;
      double ms(Duration d) => d.inMicroseconds / 1000;
      final b = _f.map((t) => ms(t.buildDuration)).toList();
      final r = _f.map((t) => ms(t.rasterDuration)).toList();
      final jank = _f.where((t) => ms(t.totalSpan) > 16.7 || ms(t.buildDuration) > 16.7 || ms(t.rasterDuration) > 16.7).length;
      String avg(List<double> l) => (l.reduce((a, c) => a + c) / l.length).toStringAsFixed(1);
      String max(List<double> l) => l.reduce((a, c) => a > c ? a : c).toStringAsFixed(1);
      // ignore: avoid_print
      print('PERF n=${_f.length} build=${avg(b)}/${max(b)} raster=${avg(r)}/${max(r)} jank=$jank tilt=${Tilt.updates}');
      Tilt.updates = 0;
      _f.clear();
    });
  }
}

