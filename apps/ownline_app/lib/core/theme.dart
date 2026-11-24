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
  /// Expired-but-held, and other "look at this soon" states (never red: red is for errors and imminent expiry).
  static const amber = Color(0xFFD97706);
  /// Hairline dividers inside a card.
  static const hair = Color(0x0F000000);
  /// Secondary text on ink or on dark art.
  static const onInkMuted = Color(0xB3FFFFFF);
}

/// Bundled fonts (OFL): Manrope for UI, Unbounded for display numbers, JetBrains Mono for codes.
class F {
  static const ui = 'Manrope';
  static const disp = 'Unbounded';
  static const mono = 'JetBrainsMono';
}

const _cjk = ['PingFang SC', 'Noto Sans CJK SC', 'Noto Sans SC', 'sans-serif'];

/// The type scale (2026-11-24): eight sizes and two weights for the whole app. Every text style goes through [ts], so
/// the scale is enforced here rather than at ~400 call sites that had drifted to 27 sizes and five weights:
/// a size is snapped to its step, a weight to regular (500) or bold (700). Sizes outside the UI range — the tiny
/// print on card and pack art, and display numbers above 40 — are artwork and keep their exact value.
double _step(double s) => switch (s) {
      < 10.5 => s,
      < 12 => 11,
      < 14 => 13,
      < 16 => 15,
      < 19 => 17,
      < 23 => 20,
      < 28 => 24,
      < 37 => 32,
      <= 40 => 40,
      _ => s,
    };

FontWeight _weight(FontWeight w) => w.value >= 700 ? FontWeight.w700 : FontWeight.w500;

TextStyle ts(double size, {FontWeight w = FontWeight.w700, Color? c, String f = F.ui, double? ls, double? h}) =>
    TextStyle(fontFamily: f, fontFamilyFallback: _cjk, fontSize: _step(size), fontWeight: _weight(w), color: c ?? C.ink, letterSpacing: ls, height: h);

/// One motion language for the whole app: a slightly overshooting spring and a soft ease.
class M {
  static const spring = Cubic(.2, .95, .25, 1.15);
  static const ease = Cubic(.22, .8, .2, 1);
  static const fast = Duration(milliseconds: 280);
  static const mid = Duration(milliseconds: 480);
  static const slow = Duration(milliseconds: 820);
}
