import 'package:flutter/animation.dart';
import 'package:flutter/painting.dart';

/// Colours from the approved v2 prototype (warm grey paper, one ink, one blue).
class C {
  static const bg = Color(0xFFECEAE6);
  static const surface = Color(0xC7FAF9F7);
  static const sheet = Color(0xFFFAF9F7);
  static const ink = Color(0xFF141414);
  static const muted = Color(0xFF6B6762); // 4.7:1 on bg (was 8B8782, 3.0:1)
  static const line = Color(0xFFD8D4CE);
  static const blue = Color(0xFF2563EB);
  static const blueLight = Color(0xFF5B8CFF);
  static const blueDeep = Color(0xFF1D4ED8);
  static const red = Color(0xFFC2353B); // 4.5:1 on bg for small text (was E5484D, 3.3:1)
  static const green = Color(0xFF22C55E);
  static const live = Color(0xFF4ADE80);
}

/// Bundled fonts (OFL): Manrope for UI, Unbounded for display numbers, JetBrains Mono for codes.
class F {
  static const ui = 'Manrope';
  static const disp = 'Unbounded';
  static const mono = 'JetBrainsMono';
}

const _cjk = ['PingFang SC', 'Noto Sans CJK SC', 'Noto Sans SC', 'sans-serif'];

TextStyle ts(double size, {FontWeight w = FontWeight.w700, Color? c, String f = F.ui, double? ls, double? h}) =>
    TextStyle(fontFamily: f, fontFamilyFallback: _cjk, fontSize: size, fontWeight: w, color: c ?? C.ink, letterSpacing: ls, height: h);

/// One motion language for the whole app: a slightly overshooting spring and a soft ease.
class M {
  static const spring = Cubic(.2, .95, .25, 1.15);
  static const ease = Cubic(.22, .8, .2, 1);
  static const fast = Duration(milliseconds: 280);
  static const mid = Duration(milliseconds: 480);
  static const slow = Duration(milliseconds: 820);
}
