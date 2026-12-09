import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/scheduler.dart';

/// Lightweight frame-timing monitor (`--dart-define=PERF=1`, 0 overhead when disabled).
class DxPerfMonitor {
  DxPerfMonitor._();

  static const bool enabled = bool.fromEnvironment('PERF', defaultValue: false);
  static bool _installed = false;
  static Timer? _reportTimer;
  static final _totalMs = <double>[], _buildMs = <double>[], _rasterMs = <double>[];
  static int _jankCount = 0;

  static void install() {
    if (!enabled || _installed) return;
    _installed = true;
    SchedulerBinding.instance.addTimingsCallback(_onTimings);
    _reportTimer = Timer.periodic(const Duration(seconds: 1), (_) => _flush());
  }

  static void _onTimings(List<ui.FrameTiming> timings) {
    final views = ui.PlatformDispatcher.instance.views;
    final hz = views.isEmpty ? 60.0 : views.first.display.refreshRate;
    final budget = (1000.0 / (hz > 10.0 ? hz : 60.0)) * 1.05;
    for (final t in timings) {
      final total = t.totalSpan.inMicroseconds / 1000.0;
      _totalMs.add(total);
      _buildMs.add(t.buildDuration.inMicroseconds / 1000.0);
      _rasterMs.add(t.rasterDuration.inMicroseconds / 1000.0);
      if (total > budget) _jankCount++;
    }
  }

  static double _pct(List<double> s, double p) =>
      s.isEmpty ? 0.0 : s[((s.length - 1) * p).round().clamp(0, s.length - 1)];

  static void _flush() {
    final n = _totalMs.length;
    if (n == 0) { debugPrint('[DxPerf] 0 frames/s (idle)'); return; }
    _totalMs.sort(); _buildMs.sort(); _rasterMs.sort();
    debugPrint(
      '[DxPerf] ${n}fps | total p50=${_pct(_totalMs, 0.50).toStringAsFixed(2)}ms '
      'p95=${_pct(_totalMs, 0.95).toStringAsFixed(2)}ms '
      '(build95=${_pct(_buildMs, 0.95).toStringAsFixed(2)}ms '
      'raster95=${_pct(_rasterMs, 0.95).toStringAsFixed(2)}ms) | '
      'jank=$_jankCount/$n (${((_jankCount * 100.0) / n).toStringAsFixed(1)}%)',
    );
    _totalMs.clear(); _buildMs.clear(); _rasterMs.clear(); _jankCount = 0;
  }

  static void dispose() {
    if (!_installed) return;
    _installed = false;
    _reportTimer?.cancel();
    _reportTimer = null;
    SchedulerBinding.instance.removeTimingsCallback(_onTimings);
  }
}
