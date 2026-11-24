import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 细节实验室: the few details still being chosen by feel on the phone. Each is a small set of candidates; once the
/// user picks one it becomes a fixed token and leaves the lab.
class Lab {
  /// Code arrival length, ms.
  static final arriveMs = ValueNotifier<int>(650);
  static const arriveOptions = [450, 650, 900];

  /// How the digits land in their slots: 0 drop, 1 roll, 2 fade.
  static final arriveStyle = ValueNotifier<int>(0);

  /// Haptic on copy: 0 none, 1 light, 2 medium.
  static final copyHaptic = ValueNotifier<int>(1);

  /// How far a pressed thing shrinks.
  static final pressScale = ValueNotifier<double>(.96);
  static const pressOptions = [1.0, .975, .96, .95];

  /// How a new number is handed over: 0 printed from a slot, 1 a sealed envelope to tear open.
  /// Both are kept until the team votes (user 2026-11-24).
  static final gotStyle = ValueNotifier<int>(1);

  /// How strong every motion is (distances, angles, bounces). 1.25 = the user's "25% more" (2026-11-24).
  static final amp = ValueNotifier<double>(1.25);
  static const ampOptions = [1.0, 1.25, 1.5];

  static Listenable get any => Listenable.merge([arriveMs, arriveStyle, copyHaptic, pressScale, gotStyle, amp]);

  static Future<void> load() async {
    try {
      final p = await SharedPreferences.getInstance();
      arriveMs.value = p.getInt('lab:arriveMs') ?? arriveMs.value;
      arriveStyle.value = p.getInt('lab:arriveStyle') ?? arriveStyle.value;
      copyHaptic.value = p.getInt('lab:copyHaptic') ?? copyHaptic.value;
      final ps = p.getDouble('lab:pressScale');
      if (ps != null && pressOptions.contains(ps)) pressScale.value = ps;
      gotStyle.value = p.getInt('lab:gotStyle') ?? gotStyle.value;
      amp.value = p.getDouble('lab:amp') ?? amp.value;
    } catch (_) {}
    for (final (k, n) in [('arriveMs', arriveMs), ('arriveStyle', arriveStyle), ('copyHaptic', copyHaptic), ('gotStyle', gotStyle)]) {
      n.addListener(() async => (await SharedPreferences.getInstance()).setInt('lab:$k', n.value));
    }
    pressScale.addListener(() async => (await SharedPreferences.getInstance()).setDouble('lab:pressScale', pressScale.value));
    amp.addListener(() async => (await SharedPreferences.getInstance()).setDouble('lab:amp', amp.value));
  }
}
